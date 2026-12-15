import type { RecoveryAction, RecoveryBinding, RecoveryObservation, RecoveryOutcome } from "../../shared/recovery";

export interface RecoveryAdmission {
  id: string;
  action: RecoveryAction;
  observed: RecoveryObservation;
  /** Milliseconds since epoch. Check again before recording the intent. */
  expires: number;
  /** Cancellation fence, also checked synchronously after recording. */
  valid?(): boolean;
  /** Call once under the service lock, after draining and observing again, immediately before durable admission. */
  admit(current: RecoveryObservation): Promise<boolean>;
}

/** Local policy and durable operations stay with the service manager. Never pass client arguments to a command. */
export interface RecoveryService {
  /** Re-read local consent, binding, key and effective installation. Throw or return false on drift. */
  allowed(): Promise<boolean>;
  /** A read-only account-level check. Unavailable is allowed only when the local session table cannot be read. */
  activeSession(user: string): Promise<"active" | "inactive" | "unavailable">;
  observe(): Promise<RecoveryObservation>;
  /** Look up only this enrollment's durable operation. Null certifies absence under lock. Throw on lost continuity. Never retry a missing operation. */
  outcome(id: string): Promise<RecoveryOutcome | null>;
  /** Under the shared lock check local consent, maintenance and idempotency, then call admit.
   * Record the intent before acting and expose the durable outcome even if delivery fails. */
  perform(request: RecoveryAdmission): Promise<RecoveryOutcome>;
}

export interface RecoveryTransportOptions {
  binding: RecoveryBinding;
  signIn: { username: string; token: string; user: string; savedAt: number };
  privateKey: CryptoKey;
  service: RecoveryService;
  /** Provisional access authorizes only the host-verified installation challenge. */
  linked?(): Promise<boolean>;
  refresh?(hash: string, manifest: unknown, current: () => boolean, instance: string): Promise<void>;
  registered?(ready: boolean): void;
  requestsPerSecond?: number;
  timing?: {
    sessionCheckMs: number;
    socket: { pingMs: number; pongMs: number; openMs: number; retryMs: number; retryMaxMs: number };
  };
}
