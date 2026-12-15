import { hex } from "./recovery";
import { isRecord, safeKey } from "./json";
import type { RecoveryAction, RecoveryBinding, RecoveryObservation, RecoveryOutcome } from "./recovery";

/** No offer or status used for an offer lasts longer than the host ticket lifetime. */
export const RECOVERY_LIFE_MS = 30_000;
export const RECOVERY = "rpe-recovery-v1";
export { newNonce as recoveryId } from "./page-proof";
export const isId = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{32}$/.test(s);
export const isKey = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export const isSignature = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{128}$/.test(s);
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface RecoveryRoute extends RecoveryBinding {
  worker: string;
  monitor: string;
  epoch: string;
}

export type RecoveryCommand =
  | { op: "status" }
  | { op: "outcome"; id: string }
  | { op: "prepare"; id: string; action: RecoveryAction; boot: string | null; revision: string; worker: string }
  | { op: "confirm"; id: string; challenge: string; proof: string };

export interface RecoveryRequest {
  rid: string;
  key: string;
  command: RecoveryCommand;
}

export type RecoveryFault = "unenrolled" | "unpaired" | "routing" | "permission" | "monitor" | "authentication" | "stale" | "busy" | "unavailable";

export interface RecoveryChallenge {
  route: RecoveryRoute;
  document: string;
  key: string;
  id: string;
  observed: RecoveryObservation;
  nonce: string;
  expires: number;
}

export type RecoveryResult =
  | { kind: "error"; reason: RecoveryFault }
  | { kind: "status"; observed: RecoveryObservation; verified: boolean }
  | { kind: "prepared"; challenge: RecoveryChallenge }
  | { kind: "absent"; checkedAt: number }
  | { kind: "outcome"; outcome: RecoveryOutcome };

export interface RecoveryAnswer {
  kind: "answer";
  route: RecoveryRoute;
  document: string;
  request: RecoveryRequest;
  result: RecoveryResult;
}

export type MonitorBody = RecoveryAnswer | { kind: "register"; route: RecoveryRoute } | { kind: "check"; route: RecoveryRoute; document: string; nonce: string; id: string };
export type WorkerMessage =
  | { kind: "challenge" | "ready" | "renew" | "wake"; route: RecoveryRoute; stated?: string; instance?: string }
  | { kind: "checked"; route: RecoveryRoute; nonce: string }
  | { kind: "gone"; route: RecoveryRoute; document: string }
  | { kind: "request"; route: RecoveryRoute; document: string; request: RecoveryRequest };

export function readRecoveryRequest(x: unknown): RecoveryRequest | null {
  if (!isRecord(x) || !isId(x.rid) || !isKey(x.key) || !isRecord(x.command)) return null;
  const { rid, key } = x;
  const { op, id, action, revision, boot, worker, challenge, proof } = x.command;
  const wrap = (command: RecoveryCommand) => ({ rid, key, command });
  if (op === "status") return wrap({ op });
  if (!isId(id)) return null;
  if (op === "outcome") return wrap({ op, id });
  if (op === "prepare" && (action === "start" || action === "restart" || action === "interrupt") && safeKey(revision) && (boot === null || safeKey(boot)) && isId(worker)) return wrap({ op, id, action, boot, revision, worker });
  if (op === "confirm" && isId(challenge) && isSignature(proof)) return wrap({ op, id, challenge, proof });
  return null;
}

export function recoveryRoute(x: unknown): x is RecoveryRoute {
  return isRecord(x) && safeKey(x.base) && safeKey(x.user) && safeKey(x.installation) && (x.scope === "user" || x.scope === "operator") && isKey(x.publicKey) && isId(x.worker) && isId(x.monitor) && isId(x.epoch);
}

const bytes = (raw: string) => Uint8Array.from(raw.match(/../g) ?? [], (v) => parseInt(v, 16));
const encoded = (body: unknown) => new TextEncoder().encode(JSON.stringify([RECOVERY, body]));
export async function signRecovery(key: CryptoKey, body: MonitorBody | RecoveryChallenge): Promise<string> {
  return hex(await crypto.subtle.sign("Ed25519", key, encoded(body)));
}

export async function verifyRecovery(key: string, body: unknown, signature: unknown): Promise<boolean> {
  if (!isKey(key) || !isSignature(signature)) return false;
  const verifier = await crypto.subtle.importKey("raw", bytes(key), "Ed25519", false, ["verify"]);
  return crypto.subtle.verify("Ed25519", verifier, bytes(signature), encoded(body));
}

export type RecoveryIntent = "status" | "prepare" | "confirm" | "outcome";
export interface RecoveryLink {
  pending(): boolean;
  ordinary(timeout: number): Promise<boolean>;
  ask(intent: RecoveryIntent, timeout: number, signal: AbortSignal): Promise<RecoveryResult>;
  cancel(): void;
}
