// §4.6, 5.resiliency. The owner-only Unix socket answers readiness independently
// of the periodic pulse. The runtime itself must advance both on its main thread.
import { isRecord } from "../../shared/json";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { sha256 } from "../build-statement";
import type { AppConfig } from "../config";
import { commandSocketPath, type LockHolder } from "../data-folder";
import { writeWhole } from "../disk";
import { RECOVERY_KEY, rotateRecovery, type SecretsFile } from "../secrets";
import type { Builds } from "../update";
import { activeOwner, operationRoot, sameOwner } from "./operation";
import { deniedFile, eraseId } from "./lease";
import { existsSync } from "node:fs";
import { requireFact } from "./unit";

export const controlPath = "/_local/recovery";
export const pulseFile = (data: string) => join(operationRoot(data), "pulse");
export const target = (config: AppConfig) => sha256(JSON.stringify([config.lumiverse.user, config.lumiverse.url, config.lumiverse.database, config.port, config.address]));
export const newId = () => randomBytes(16).toString("hex");

export interface Pulse {
  boot: string;
  invocation: string;
  pid: number;
  build: string;
  target: string;
  sequence: number;
}
export type Health = Pulse & { work: "unknown" | "busy" | "idle"; updating: boolean; returning?: boolean };

export class RuntimeControl {
  private readonly pulse: Pulse;
  private active = false;
  private checking = false;
  private outside?: { id: string; owner: LockHolder };

  async outsideStop(): Promise<boolean> {
    const held = this.outside;
    if (!held) return false;
    const owner = await activeOwner(this.data);
    return sameOwner(held.owner, owner) && this.builds.held(held.id);
  }
  private writing?: Promise<void>;
  private written = false;
  private advanced = Promise.withResolvers<void>();
  private mutations = new Set<Promise<Response>>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private data: string, private config: AppConfig, version: string, private builds: Builds, private secrets: SecretsFile) {
    this.pulse = { boot: newId(), invocation: process.env.INVOCATION_ID ?? "", pid: process.pid, build: version, target: target(config), sequence: 0 };
  }

  async start() {
    if (!this.pulse.invocation || this.builds.stopping.aborted) return;
    this.active = true;
    this.builds.stopping.addEventListener("abort", () => {
      this.active = false;
      clearTimeout(this.timer);
    }, { once: true });
    const tick = async () => {
      const next = { ...this.pulse, sequence: this.pulse.sequence + 1 };
      try {
        await writeWhole(pulseFile(this.data), JSON.stringify(next));
        this.pulse.sequence = next.sequence;
        this.written = true;
        this.advanced.resolve();
        this.advanced = Promise.withResolvers<void>();
      } catch {
        // Missing storage does not prove a frozen runtime. Keep the control
        // path responsive and retry the pulse on its configured cadence.
        this.written = false;
      }
      if (this.active) this.timer = setTimeout(() => { this.writing = tick(); }, this.config.service.heartbeatMs);
    };
    this.writing = tick();
    await this.writing;
  }

  identity(): Pulse {
    if (!this.active || !this.written) throw new Error("Missing runtime pulse.");
    return { ...this.pulse };
  }

  /** A successful listen alone must not clear the swap marker. Check a
   * second committed pulse and challenge the owner socket on this same boot. */
  async returned(signal: AbortSignal): Promise<Pulse> {
    const deadline = AbortSignal.timeout(this.config.commandLine.startMs);
    const stop = AbortSignal.any([signal, deadline, this.builds.stopping]);
    const stopped = Promise.withResolvers<void>();
    const wake = () => stopped.resolve();
    stop.addEventListener("abort", wake, { once: true });
    try {
      while (!this.written || this.pulse.sequence < 2) {
        stop.throwIfAborted();
        await Promise.race([this.advanced.promise, stopped.promise]);
      }
      stop.throwIfAborted();
      const pulse = this.identity();
      const id = newId();
      const reply: unknown = await control(this.data, this.config.commandLine.waitMs, "ready", id, 0, stop);
      stop.throwIfAborted();
      const latest = this.identity();
      requireFact(isRecord(reply) && reply.id === id && reply.invocation === pulse.invocation &&
        reply.boot === pulse.boot && reply.build === pulse.build && reply.target === pulse.target &&
        reply.pid === pulse.pid && typeof reply.sequence === "number" && reply.sequence >= pulse.sequence && reply.sequence <= latest.sequence);
      return latest;
    } finally {
      stop.removeEventListener("abort", wake);
    }
  }

  async drained() {
    await Promise.all([this.writing, ...this.mutations]);
  }

  async answer(request: Request): Promise<Response> {
    const no = () => new Response(null, { status: 409 });
    if (!this.active || request.method !== "POST" || this.builds.stopping.aborted) return no();
    const op = request.headers.get("x-operation");
    const id = request.headers.get("x-id") ?? "";
    if (!/^[a-f0-9]{32}$/.test(id)) return no();
    if (op === "rotate" || op === "erase") {
      if (this.mutations.size) return no();
      const change = async () => {
        const owner = await activeOwner(this.data);
        if (!this.active) return no();
        if (op === "rotate") {
          if (owner?.what !== "enroll" || this.builds.barred || this.builds.maintenance) return no();
          return Response.json({ publicKey: await rotateRecovery(this.secrets) });
        }
        if (!owner || !["enroll", "deny", "remove"].includes(owner.what)) return no();
        const part = await this.secrets.read(RECOVERY_KEY);
        if (!isRecord(part) || typeof part.publicKey !== "string" || !this.active ||
            !sameOwner(owner, await activeOwner(this.data)) ||
            (owner.what !== "enroll" && !existsSync(deniedFile(this.data))) ||
            eraseId(this.data, part.publicKey) !== id) return no();
        await this.secrets.write(RECOVERY_KEY, null);
        return Response.json(true);
      };
      const work = change();
      this.mutations.add(work);
      try {
        return await work;
      } finally {
        this.mutations.delete(work);
      }
    }
    if (op === "release") {
      if (this.outside?.id === id) this.outside = undefined;
      this.builds.release(id);
      return Response.json(true);
    }
    if (!this.written || (op !== "hold" && op !== "ready")) return no();
    const until = Number(request.headers.get("x-until"));
    if (op === "hold" && (!Number.isSafeInteger(until) || until <= Date.now() || until > Date.now() + this.config.service.managerStopMs)) return no();
    const owner = op === "hold" ? await activeOwner(this.data) : null;
    if (op === "hold") {
      if (!owner || !["recovery", "update", "migration"].includes(owner.what)) return no();
    }
    // A blocked activity provider must not accumulate more unresolved calls.
    if (this.checking || this.mutations.size) return Response.json({ ...this.pulse, work: "unknown", updating: this.builds.maintenance, returning: this.builds.returning, id });
    this.checking = true;
    try {
      const work = await this.builds.recoveryWork(op === "hold" ? { id, until } : undefined);
      if (owner && work === "idle") {
        if (!sameOwner(owner, await activeOwner(this.data)) || !this.builds.held(id) || !this.active || !this.written) {
          this.builds.release(id);
          return no();
        }
        this.outside = { id, owner };
      }
      return this.active && this.written ? Response.json({ ...this.pulse, work, updating: this.builds.maintenance, returning: this.builds.returning, id }) : no();
    } finally {
      this.checking = false;
    }
  }
}

export async function control(data: string, wait: number, op: "rotate" | "erase" | "ready" | "hold" | "release", id = newId(), until = 0, signal?: AbortSignal) {
  const unix = commandSocketPath(data);
  const st = await lstat(unix);
  requireFact(st.isSocket() && st.uid === process.getuid?.() && !(st.mode & 0o077));
  const res = await fetch("http://rpe.local" + controlPath, {
    unix, method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(wait)]) : AbortSignal.timeout(wait),
    headers: { "x-operation": op, "x-id": id, "x-until": String(until) },
  });
  requireFact(res.ok);
  return await res.json();
}
