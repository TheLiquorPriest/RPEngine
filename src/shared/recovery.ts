import { sha256Hex } from "./page-proof";
import { isRecord } from "./json";

/** One local enrollment. The public key is the lowercase hex encoding of an Ed25519 raw public key. */
export interface RecoveryBinding {
  base: string;
  user: string;
  installation: string;
  scope: "operator" | "user";
  publicKey: string;
}

export type RecoveryAction = "start" | "restart" | "interrupt";

export interface RecoveryObservation {
  /** Opaque stable id of the service state and risk, changed on any material transition. */
  revision: string;
  boot: string | null;
  service: "stopped" | "starting" | "running" | "failed" | "unknown";
  heartbeat: "advancing" | "missed" | "lost" | "unknown";
  readiness: "ready" | "missed" | "lost" | "unknown";
  work: "idle" | "busy" | "unknown";
  maintenance: "update" | "migration" | "backup" | "none" | "unknown";
  issue?: "pulse" | "control" | "startup" | "job" | "timeout" | "unverified" | "limit";
  checkedAt: number;
  /** Local policy permits a particular operation only after all required checks and grace periods. */
  action: RecoveryAction | null;
}

export type RecoveryOutcome = "pending" | "recovered" | "fallback" | "refused" | "failed" | "unknown";

export function hex(raw: ArrayBuffer): string {
  return Array.from(new Uint8Array(raw), (v) => v.toString(16).padStart(2, "0")).join("");
}

export function recoverySubject({ base, user, installation }: Pick<RecoveryBinding, "base" | "user" | "installation">) {
  return sha256Hex(JSON.stringify([base, user, installation]));
}

/** An address, never an enrollment. Only the live manifest authenticates a reply. */
export function recoveryAddress(subject: string, scope: string, publicKey: string) {
  return sha256Hex(JSON.stringify([subject, scope, publicKey]));
}

export async function recoveryPin({ base, user, installation, scope, publicKey }: RecoveryBinding) {
  const subject = await recoverySubject({ base, user, installation });
  return { subject, scope, publicKey };
}

export async function pinned(manifest: unknown, binding: RecoveryBinding): Promise<boolean> {
  if (!isRecord(manifest) || !Array.isArray(manifest.rpeRecovery)) return false;
  const pin = await recoveryPin(binding);
  const matches = manifest.rpeRecovery.filter((entry) => isRecord(entry) && entry.subject === pin.subject);
  return matches.length === 1 && matches[0].publicKey === pin.publicKey && matches[0].scope === pin.scope;
}

export function permitted(state: RecoveryObservation): RecoveryAction | null {
  if (state.maintenance !== "none") return null;
  if (state.issue === "limit") return (state.service === "failed" || state.service === "stopped") &&
    !state.boot && state.action === "start" && state.work !== "busy" ? "start" : null;
  if (state.issue && state.issue !== "timeout") return null;
  if (state.service === "stopped" && state.action === "start" && state.work !== "busy") return "start";
  if (state.service !== "running" || !state.boot) return null;
  if (state.action === "restart" && state.heartbeat === "advancing" && state.readiness === "ready" && state.work === "idle") return "restart";
  if (state.action === "interrupt" && state.heartbeat === "lost" && state.readiness === "lost") return "interrupt";
  return null;
}
