// 5.resiliency. Serialize a single confirmed action through its return check.
// Never dispatch from a receipt, even if the recording process died mid-action.
import { Journal, type JournalRef, type Receipt } from "./enrollment-journal";
import type { RecoveryObservation, RecoveryOutcome } from "../../shared/recovery";
import { permitted } from "../../shared/recovery";
import type { AppConfig } from "../config";
import { lockHolder } from "../data-folder";
import { acquire, operationRoot, pendingOperation } from "./operation";
import { HealthHistory, identity, type Sample } from "./health";
import type { RecoveryAdmission, RecoveryService } from "./transport-port";

export interface Guard {
  restarts: number;
  interrupt?(): boolean;
  close(): void;
}

export interface Dispatch {
  guard?: Guard;
  id: string;
  action: RecoveryAdmission["action"];
  until: number;
  sample: Sample;
  valid(): boolean;
}

export interface Manager {
  data: string;
  config: AppConfig;
  user: string;
  publicKey: string;
  journal: JournalRef;
  /** Synchronous fence, immediately before dispatch. */
  authorized(): boolean;
  allowed(): Promise<boolean>;
  /** A submitted job can still be reconciled after disconnection or deny. */
  returning?(expected: Sample): Promise<boolean>;
  activeSession(user: string): ReturnType<RecoveryService["activeSession"]>;
  sample(hold?: { id: string; until: number; recheck?: boolean }): Promise<Sample>;
  release(id: string): Promise<void>;
  arm?(action: Dispatch["action"], sample: Sample): Promise<Guard>;
  execute(command: Dispatch["action"], admission: Dispatch): Promise<{ invocation: string; pid?: number } | "unknown" | "refused" | "failed">;
  fallback(from: string, to: string): Promise<boolean>;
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
    this.journal = new Journal(manager.data, manager.publicKey, manager.journal, manager.config.service.receipts);
    this.history = new HealthHistory(manager.config);
    this.inFlight = new HealthHistory(manager.config);
  }

  async settled() {
    await this.active;
  }

  async close() {
    this.stopped = true;
    await Promise.allSettled([this.active, this.sampling]);
    this.journal.close();
  }

  async allowed() {
    this.journal.check();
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
    if (holder && !lock || !holder && pendingOperation(this.manager.data)) {
      const why = holder?.what ?? "update";
      sample.maintenance = why === "backup" || why === "migration" || why === "update" ? why : "unknown";
      // Do not disturb the ongoing confirmation or return's continuity.
      return (why === "recovery" || why === "rejoin" ? this.inFlight : this.history).observe(sample, true);
    }
    try {
      return this.history.observe(sample, this.blocked() || !allowed);
    } finally {
      lock?.release();
    }
  }

  async outcome(id: string): Promise<RecoveryOutcome | null> {
    const known = this.journal.read(id);
    if (known && (known.result !== "pending" || this.active)) return known.result;
    const lock = await acquire(this.manager.data, "rejoin").catch(error => {
      if (known) return null;
      throw error;
    });
    if (!lock) return "pending";
    try {
      const receipt = this.journal.read(id);
      if (!receipt || receipt.result !== "pending") return receipt?.result ?? null;
      if (receipt.returned) {
        const { service, commandLine } = this.manager.config;
        const left = receipt.at + service.managerStopMs + commandLine.startMs - Date.now();
        if (left > 0) await this.reconcile(receipt, performance.now() + Math.min(left, commandLine.startMs)).catch(() => {});
      }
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
    const joined = this.journal.read(id);
    if (joined) return await this.outcome(id) ?? "unknown";
    if (this.active || this.blocked() || Date.now() >= expires || permitted(observed) !== action) return "refused";
    const lock = await acquire(m.data, "recovery").catch(() => undefined);
    if (!lock) return "refused";
    let transferred = false;
    let guard: Guard | undefined;
    const until = Math.min(expires, Date.now() + m.config.service.managerStopMs);
    const deadline = performance.now() + (until - Date.now());
    const release = async () => {
      try {
        if (action === "restart") await m.release(id).catch(() => {});
      } finally {
        try { guard?.close(); } finally { lock.release(); }
      }
    };
    try {
      const prior = this.journal.read(id);
      if (prior) return prior.result;
      if (this.blocked() || !await this.allowed() || await this.activeSession(m.user) === "inactive") return "refused";
      const hold = action === "restart" ? { id, until } : undefined;
      const sample = await m.sample(hold);
      const current = this.history.observe(sample, false);
      if (current.revision !== observed.revision || current.boot !== observed.boot || permitted(current) !== action ||
          !await this.allowed() || await this.activeSession(m.user) === "inactive" ||
          Date.now() >= expires || !await request.admit(current)) return "refused";
      const valid = () => !this.stopped && m.authorized() && (request.valid?.() ?? true) &&
        Date.now() < until && performance.now() < deadline;
      // A host challenge can outlive the sampled invocation or idle epoch.
      // Rechallenge the original hold without extending its deadline.
      if (!valid() || !await this.allowed() || await this.activeSession(m.user) === "inactive") return "refused";
      if (m.arm) {
        guard = await m.arm(action, sample).catch(() => undefined);
        if (!guard) return "refused";
      }
      const final = await m.sample(hold && { ...hold, recheck: true });
      const view = this.history.observe(final, false);
      if (view.revision !== current.revision || permitted(view) !== action ||
          identity(final) !== identity(sample) || !valid()) return "refused";
      this.journal.record(id, final);
      if (!valid()) {
        this.journal.done(id, "refused");
        return "refused";
      }
      const end = performance.now() + m.config.service.managerStopMs + m.config.commandLine.startMs;
      const submission = m.execute(action, { id, action, until, sample: final, guard, valid });
      transferred = true;
      this.active = submission.then(async result => {
        if (typeof result === "string") return this.journal.done(id, result);
        this.journal.completed(id, result.invocation, result.pid);
        await this.reconcile(this.journal.read(id)!, end);
      }).catch(() => {
        // Storage loss is not a negative receipt. All subsequent reads check continuity.
        try { this.journal.done(id, "unknown"); } catch {}
      }).finally(async () => {
        await release();
        this.active = undefined;
      });
      return "pending";
    } finally {
      if (!transferred) await release();
    }
  }

  private async reconcile(before: Receipt, end: number) {
    const { id } = before;
    const m = this.manager;
    const { service, commandLine } = m.config;
    const history = new HealthHistory(m.config);
    // Only the invocation attributed to this action can return.
    // Closing the channel cancels admission, not a submitted manager job.
    while (performance.now() < end) {
      const next = await m.sample().catch(() => null);
      if (!next) {
        await Bun.sleep(Math.min(commandLine.askEveryMs, Math.max(1, end - performance.now())));
        continue;
      }
      const view = history.observe(next, true);
      if (next.invocation === before.returned && returned(before, next, view)) {
        if (before.returnedPid !== null && before.returnedPid !== next.pid) break;
        const same = next.build === before.build;
        if (same && (before.statement !== (next.statement ?? null) || before.unit !== (next.unit ?? null))) break;
        if (next.target !== before.target || (!same && !await m.fallback(before.build, next.build)) ||
            !await (m.returning?.(next) ?? this.allowed()) || performance.now() >= end) break;
        // Verification and fallback can both block. Close on a fresh
        // observation of the very same responding process after both.
        const last = await m.sample();
        if (performance.now() >= end || identity(last) !== identity(next) ||
            !returned(before, last, history.observe(last, true))) break;
        return this.journal.done(id, same ? "recovered" : "fallback");
      }
      if (next.invocation && next.invocation !== before.returned) break;
      await Bun.sleep(Math.min(service.heartbeatMs, Math.max(1, end - performance.now())));
    }
    this.journal.done(id, "unknown");
  }
}
