// 5.resiliency. Serialize a single confirmed action through its return check.
// Never dispatch from a receipt, even if the recording process died mid-action.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { RecoveryObservation, RecoveryOutcome } from "../../shared/recovery";
import { permitted } from "../../shared/recovery";
import type { AppConfig } from "../config";
import { lockHolder } from "../data-folder";
import { acquire, operationRoot } from "./operation";
import { HealthHistory, type Sample } from "./health";
import type { RecoveryAdmission, RecoveryService } from "./transport-port";

export interface Manager {
  data: string;
  config: AppConfig;
  user: string;
  publicKey: string;
  allowed(): Promise<boolean>;
  activeSession(user: string): ReturnType<RecoveryService["activeSession"]>;
  sample(hold?: { id: string; until: number }): Promise<Sample>;
  release(id: string): Promise<void>;
  execute(command: "start" | "restart"): Promise<boolean>;
  fallback(from: string, to: string): Promise<boolean>;
}

type Receipt = { id: string; result: RecoveryOutcome; invocation: string; boot: string | null; build: string; at: number };

// One private database per installation. Rotation cuts off old signed requests,
// so only then can we forget their ids. At capacity refuse instead of evicting.
class Journal {
  readonly db: Database;
  constructor(data: string, private key: string, private capacity: number) {
    this.db = new Database(join(operationRoot(data), "operations.db"), { create: true });
    this.db.run("PRAGMA synchronous = FULL");
    this.db.run("CREATE TABLE IF NOT EXISTS receipts (owner TEXT, id TEXT, result TEXT, invocation TEXT, boot TEXT, build TEXT, at INTEGER, PRIMARY KEY(owner, id))");
  }
  read(id: string) {
    return this.db.query<Receipt, [string, string]>("SELECT * FROM receipts WHERE owner=? AND id=?").get(this.key, id);
  }
  blocked(cooldown: number, limit: number, window: number) {
    const now = Date.now();
    const counts = this.db.query<{ total: number; recent: number; last: number; open: number }, [number, string]>(
      "SELECT count(*) total, sum(at>=?) recent, max(at) last, sum(result IN ('unknown','pending')) open FROM receipts WHERE owner=?"
    ).get(now - window, this.key)!;
    return counts.total >= this.capacity || counts.open > 0 || counts.recent >= limit || (counts.total > 0 && now - counts.last < cooldown);
  }
  record(request: RecoveryAdmission, sample: Sample) {
    this.db.transaction(() => {
      this.db.run("DELETE FROM receipts WHERE owner<>?", [this.key]);
      this.db.run("INSERT INTO receipts VALUES (?,?, 'pending', ?,?,?,?)", [
        this.key, request.id, sample.invocation, request.observed.boot, sample.build, Date.now(),
      ]);
    }).immediate();
  }
  done(id: string, result: RecoveryOutcome) {
    this.db.run("UPDATE receipts SET result=?, at=? WHERE owner=? AND id=? AND result='pending'", [result, Date.now(), this.key, id]);
  }
}

export function returned(previous: Pick<Receipt, "invocation" | "boot">, next: Sample, view: RecoveryObservation) {
  return view.service === "running" && view.boot && next.invocation && previous.invocation !== next.invocation &&
    previous.boot !== view.boot && view.maintenance === "none" && view.heartbeat === "advancing" && view.readiness === "ready";
}

export class LocalRecovery implements RecoveryService {
  private journal: Journal;
  private history: HealthHistory;
  private inFlight: HealthHistory;
  private active?: Promise<void>;
  private sampling?: Promise<RecoveryObservation>;
  private stopped = false;

  constructor(private manager: Manager, private burst: { startTries: number; startWindowMs: number }) {
    this.journal = new Journal(manager.data, manager.publicKey, manager.config.service.receipts);
    this.history = new HealthHistory(manager.config);
    this.inFlight = new HealthHistory(manager.config);
  }

  async settled() {
    await this.active;
  }

  async close() {
    this.stopped = true;
    await Promise.allSettled([this.active, this.sampling]);
    this.journal.db.close();
  }

  async allowed() {
    return !this.stopped && await this.manager.allowed();
  }

  async activeSession(user: string) {
    if (this.stopped || this.manager.user !== user) return "inactive" as const;
    return await this.manager.activeSession(user);
  }

  private blocked() {
    return this.journal.blocked(this.manager.config.service.cooldownMs, this.burst.startTries, this.burst.startWindowMs);
  }

  observe() {
    return this.sampling ??= this.read().finally(() => { this.sampling = undefined; });
  }

  private async read() {
    // A stalled socket must not keep a local administrator from revoking.
    const sample = await this.manager.sample();
    const allowed = await this.allowed();
    const holder = await lockHolder(operationRoot(this.manager.data));
    // A holder file can survive a crash. Only a failed attempt to take the
    // real lock indicates maintenance. A confirmation always takes that lock.
    const lock = holder ? await acquire(this.manager.data, "status").catch(() => undefined) : undefined;
    if (holder && !lock) {
      const why = holder.what;
      sample.maintenance = why === "backup" || why === "migration" || why === "update" ? why : "unknown";
      // Do not disturb the ongoing confirmation or return's continuity.
      return (why === "recovery" ? this.inFlight : this.history).observe(sample, true);
    }
    try {
      return this.history.observe(sample, this.blocked() || !allowed);
    } finally {
      lock?.release();
    }
  }

  async outcome(id: string): Promise<RecoveryOutcome | null> {
    const receipt = this.journal.read(id);
    if (!receipt || receipt.result !== "pending" || this.active) return receipt?.result ?? null;
    const lock = await acquire(this.manager.data, "rejoin").catch(() => undefined);
    if (!lock) return "pending";
    try {
      // There is no job receipt proving attribution after this process died.
      // A later healthy boot alone cannot turn that into success.
      await this.manager.sample().catch(() => null);
      this.journal.done(id, "unknown");
      return this.journal.read(id)?.result ?? "unknown";
    } finally {
      lock.release();
    }
  }

  async perform(request: RecoveryAdmission): Promise<RecoveryOutcome> {
    const { id, action, observed, expires } = request;
    const m = this.manager;
    if (!/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(expires) || !await this.allowed()) return "refused";
    const joined = await this.outcome(id);
    if (joined) return joined;
    if (this.active || this.blocked() || Date.now() >= expires || permitted(observed) !== action) return "refused";
    const lock = await acquire(m.data, "recovery").catch(() => undefined);
    if (!lock) return "refused";
    let transferred = false;
    const until = Date.now() + m.config.service.managerStopMs;
    const release = async () => {
      try {
        if (action === "restart") await m.release(id).catch(() => {});
      } finally {
        lock.release();
      }
    };
    try {
      const prior = this.journal.read(id);
      if (prior) return prior.result;
      if (this.blocked() || !await this.allowed() || await this.activeSession(m.user) === "inactive") return "refused";
      const sample = await m.sample(action === "restart" ? { id, until } : undefined);
      const current = this.history.observe(sample, false);
      if (current.revision !== observed.revision || current.boot !== observed.boot || permitted(current) !== action ||
          Date.now() >= expires || !await request.admit(current)) return "refused";
      if (this.stopped || Date.now() >= Math.min(until, expires)) return "refused";
      this.journal.record(request, sample);
      transferred = true;
      this.active = this.finish(request, sample, until).catch(() => {
        this.journal.done(id, "unknown");
      }).finally(async () => {
        await release();
        this.active = undefined;
      });
      return "pending";
    } finally {
      if (!transferred) await release();
    }
  }

  private async finish(request: RecoveryAdmission, before: Sample, until: number) {
    const { id, action } = request;
    const m = this.manager;
    const { commandLine, service } = m.config;
    if (Date.now() >= Math.min(request.expires, until)) return this.journal.done(id, "refused");
    const fresh = await m.sample(action === "restart" ? { id, until } : undefined);
    const view = this.history.observe(fresh, false);
    if (view.revision !== request.observed.revision || permitted(view) !== action ||
        !await this.allowed() || await this.activeSession(m.user) === "inactive" ||
        this.stopped || Date.now() >= Math.min(request.expires, until)) return this.journal.done(id, "refused");
    const end = performance.now() + service.managerStopMs + commandLine.startMs;
    const accepted = await m.execute(action === "start" ? "start" : "restart");
    // A command error can also mean a lost reply. Check the same manager, never issue it again.
    while (!this.stopped && performance.now() < end) {
      const next = await m.sample().catch(() => null);
      if (!next) {
        await Bun.sleep(commandLine.askEveryMs);
        continue;
      }
      const view = this.history.observe(next, true);
      if (returned({ invocation: before.invocation, boot: request.observed.boot }, next, view) && await this.allowed()) {
        if (next.build === before.build) return this.journal.done(id, "recovered");
        if (await m.fallback(before.build, next.build)) return this.journal.done(id, "fallback");
      }
      if (!accepted && next.state === "failed" && next.invocation !== before.invocation) return this.journal.done(id, "failed");
      await Bun.sleep(Math.min(service.heartbeatMs, Math.max(1, end - performance.now())));
    }
    this.journal.done(id, "unknown");
  }
}
