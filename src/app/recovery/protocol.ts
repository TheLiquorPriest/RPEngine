import { RECOVERY_LIFE_MS, isId, recoveryId, verifyRecovery, type RecoveryChallenge, type RecoveryFault, type RecoveryRequest, type RecoveryResult, type RecoveryRoute } from "../../shared/recovery-wire";
import { safeKey } from "../../shared/json";
import { permitted, type RecoveryObservation } from "../../shared/recovery";
import type { RecoveryService } from "./transport-port";

export interface RecoveryChecks {
  authority(): Promise<RecoveryFault | null>;
  connected(document: string, id: string): Promise<boolean>;
  now(): number;
  requestsPerSecond?: number;
}

const error = (reason: RecoveryFault): RecoveryResult => ({ kind: "error", reason });

/** Time of observation can advance. A change in any other fact needs a new confirmation. */
function matchesObservation(before: RecoveryObservation, now: RecoveryObservation): boolean {
  return before.issue === now.issue && before.revision === now.revision && before.action === now.action && before.boot === now.boot &&
    before.service === now.service && before.maintenance === now.maintenance && before.work === now.work &&
    before.heartbeat === now.heartbeat && before.readiness === now.readiness && now.checkedAt >= before.checkedAt;
}

// An admitted perform can outlive its socket. A replacement registration must not
// interpret a missing journal row while its predecessor still owns the service.
const performing = new WeakSet<RecoveryService>();

/** One protocol instance per verified registration. Losing a connection invalidates even in-flight checks. */
export class RecoveryProtocol {
  private pending: RecoveryChallenge | null = null;
  private active: { document: string; valid: boolean } | null = null;
  private closed = false;
  private window = 0;
  private requests = 0;

  constructor(private route: RecoveryRoute, private service: RecoveryService, private checks: RecoveryChecks) {}

  drop(document?: string) {
    if (!document) this.closed = true;
    if (!document || document === this.pending?.document) this.pending = null;
    if (this.active && (!document || this.active.document === document)) this.active.valid = false;
  }

  private async accountActive() {
    const verdict = await this.service.activeSession(this.route.user);
    return verdict === "active" || verdict === "unavailable";
  }

  /** Project only wire fields, even when a service returns a richer internal observation. */
  private async observe(): Promise<RecoveryObservation> {
    const { revision, boot, service, heartbeat, readiness, work, maintenance, issue, checkedAt, action } = await this.service.observe();
    return { revision, boot, service, heartbeat, readiness, work, maintenance, issue, checkedAt, action };
  }

  private fresh(state: RecoveryObservation) {
    const age = this.checks.now() - state.checkedAt;
    return Number.isSafeInteger(state.checkedAt) && age >= 0 && age < RECOVERY_LIFE_MS && safeKey(state.revision) && (state.boot === null || safeKey(state.boot));
  }

  async handle(document: string, request: RecoveryRequest): Promise<RecoveryResult> {
    if (this.closed || !isId(document) || document === this.route.monitor) return error("stale");
    const now = this.checks.now();
    if (this.pending && now >= this.pending.expires) this.pending = null;
    if (now - this.window >= 1000) { this.window = now; this.requests = 0; }
    // Bound host lookups across tabs. Never queue a press behind another operation.
    const limit = this.checks.requestsPerSecond ?? 4;
    if (this.active || !Number.isSafeInteger(limit) || ++this.requests > limit) return error("busy");
    const active = { document, valid: true };
    this.active = active;
    const { key, command } = request;
    let ownsAdmission = false;
    try {
      const problem = await this.checks.authority();
      if (problem || !active.valid) {
        this.pending = null;
        return error(problem ?? "stale");
      }
      if (command.op === "outcome") {
        if (performing.has(this.service)) return { kind: "outcome", outcome: "pending" };
        const outcome = await this.service.outcome(command.id);
        if (!active.valid) return error("stale");
        if (outcome !== null) return { kind: "outcome", outcome };
        if (this.pending?.id === command.id || performing.has(this.service)) return { kind: "outcome", outcome: "pending" };
        return { kind: "absent", checkedAt: this.checks.now() };
      }
      if (command.op === "status") {
        const observed = await this.observe();
        return { kind: "status", observed, verified: this.fresh(observed) };
      }
      if (performing.has(this.service)) return error("busy");
      if (!(await this.accountActive())) {
        this.drop(document);
        return error("authentication");
      }
      if (command.op === "prepare") {
        if (this.pending && (this.pending.document !== document || this.pending.key !== key)) return error("busy");
        this.pending = null;
        if (command.worker !== this.route.worker || await this.service.outcome(command.id) !== null) return error("stale");
        const observed = await this.observe();
        if (await this.checks.authority() || !(await this.accountActive())) return error("authentication");
        if (!active.valid || !this.fresh(observed) || command.boot !== observed.boot || command.revision !== observed.revision || command.action !== permitted(observed)) return error("stale");
        const challenge = { route: this.route, document, key, id: command.id, observed, nonce: recoveryId(), expires: this.checks.now() + RECOVERY_LIFE_MS };
        this.pending = challenge;
        return { kind: "prepared", challenge };
      }

      const challenge = this.pending;
      if (!challenge || document !== challenge.document || command.id !== challenge.id) return error("stale");
      this.pending = null;
      const { id, expires, observed } = challenge;
      const action = permitted(observed);
      const current = () => active.valid && this.checks.now() < expires;
      if (!action || !current() || challenge.key !== key || challenge.nonce !== command.challenge ||
        !(await verifyRecovery(key, challenge, command.proof)) || await this.service.outcome(id) !== null || !current()) return error("stale");

      let tried = false;
      let admitted = false;
      if (performing.has(this.service)) return error("busy");
      performing.add(this.service);
      ownsAdmission = true;
      const outcome = await this.service.perform({
        id, action, observed, expires, valid: current,
        admit: async (state) => {
          if (tried || !current()) return false;
          tried = true;
          if (!matchesObservation(observed, state) || permitted(state) !== action || !this.fresh(state)) return false;
          if (await this.checks.authority() || !current()) return false;
          if (!(await this.accountActive()) || !(await this.checks.connected(document, id)) || !current() || !this.fresh(state)) return false;
          admitted = true;
          return true;
        },
      });
      return admitted ? { kind: "outcome", outcome } : error("stale");
    } catch {
      this.pending = null;
      return error("unavailable");
    } finally {
      if (ownsAdmission) performing.delete(this.service);
      active.valid = false;
      this.active = null;
    }
  }
}
