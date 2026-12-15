// §4.6, 5.resiliency. The owner-only Unix socket answers readiness independently
// of the periodic pulse. The runtime itself must advance both on its main thread.
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { sha256 } from "../build-statement";
import type { AppConfig } from "../config";
import { commandSocketPath, lockHolder } from "../data-folder";
import { writeWhole } from "../disk";
import { RECOVERY_KEY, rotateRecovery, type SecretsFile } from "../secrets";
import type { Builds } from "../update";
import { operationRoot } from "./operation";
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
export type Health = Pulse & { work: "unknown" | "busy" | "idle"; updating: boolean };

export class RuntimeControl {
  private readonly pulse: Pulse;
  private active = false;
  private checking = false;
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
      this.pulse.sequence++;
      await writeWhole(pulseFile(this.data), JSON.stringify(this.pulse));
      if (this.active) this.timer = setTimeout(() => void tick().catch(() => { this.active = false; }), this.config.service.heartbeatMs);
    };
    await tick();
  }

  async answer(request: Request): Promise<Response> {
    const no = () => new Response(null, { status: 409 });
    if (!this.active || request.method !== "POST" || this.builds.stopping.aborted) return no();
    const op = request.headers.get("x-operation");
    const id = request.headers.get("x-id") ?? "";
    if (!/^[a-f0-9]{32}$/.test(id)) return no();
    if (op === "rotate" || op === "erase") {
      const owner = await lockHolder(operationRoot(this.data));
      if (op === "rotate") {
        if (owner?.what !== "enroll" || this.builds.barred || this.builds.maintenance) return no();
        return Response.json({ publicKey: await rotateRecovery(this.secrets) });
      }
      if (!owner || !["enroll", "deny", "remove"].includes(owner.what)) return no();
      await this.secrets.write(RECOVERY_KEY, null);
      return Response.json(true);
    }
    if (op === "release") {
      this.builds.release(id);
      return Response.json(true);
    }
    if (op !== "hold" && op !== "ready") return no();
    const until = Number(request.headers.get("x-until"));
    if (op === "hold" && (!Number.isSafeInteger(until) || until <= Date.now() || until > Date.now() + this.config.service.managerStopMs)) return no();
    if (op === "hold") {
      const owner = await lockHolder(operationRoot(this.data));
      if (!owner || !["recovery", "update", "migration"].includes(owner.what)) return no();
    }
    // A blocked activity provider must not accumulate more unresolved calls.
    if (this.checking) return Response.json({ ...this.pulse, work: "unknown", updating: this.builds.maintenance, id });
    this.checking = true;
    try {
      const work = await this.builds.recoveryWork(op === "hold" ? { id, until } : undefined);
      return this.active ? Response.json({ ...this.pulse, work, updating: this.builds.maintenance, id }) : no();
    } finally {
      this.checking = false;
    }
  }
}

export async function control(data: string, wait: number, op: "rotate" | "erase" | "ready" | "hold" | "release", id = newId(), until = 0) {
  const unix = commandSocketPath(data);
  const st = await lstat(unix);
  requireFact(st.isSocket() && st.uid === process.getuid?.() && !(st.mode & 0o077));
  const res = await fetch("http://rpe.local" + controlPath, {
    unix, method: "POST", redirect: "error", signal: AbortSignal.timeout(wait),
    headers: { "x-operation": op, "x-id": id, "x-until": String(until) },
  });
  requireFact(res.ok);
  return await res.json();
}
