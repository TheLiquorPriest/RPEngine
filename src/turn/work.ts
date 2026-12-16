// §5.delegation. An authenticated admission has one bridge, even when the
// backing Pi seat serves several assignments, conversations and readers.
import type { Start, TrustedScope, WorkLimits, WorkPort, WorkRef } from "rp-harness/contract";
import type { WorkAddress, WorkPress } from "../shared/api/work";
import { current, digest, fits, requireWork, WorkError, type WorkBinding, type WorkHost } from "./work/authority";
import { WorkCommands } from "./work/commands";
import { status, watermark, workEvidence } from "./work/intake";
import { WorkReads } from "./work/reads";

export { WorkError };
export { assistantWork } from "./work/assistant";
export { registerWork, type WorkService } from "./work/issuer";
export type { WorkSelection } from "./work/issuance";
export { mountWork, type DependencyWork, type MountedWork, type WorkCurrent, type WorkMount, type WorkRecord } from "./work/mount";
export type { WorkBinding, WorkBounds, WorkClaim, WorkDisclosure, WorkEvidence, WorkHost, WorkInvocation, WorkOrder,
  WorkOutcome, WorkPermit, WorkProjection, WorkTarget } from "./work/authority";
export type { WorkQuery, WorkRange } from "./work/reads";

function intersect(request: WorkLimits, ceiling: WorkLimits) {
  requireWork(request.lifetime === ceiling.lifetime);
  const budgetLimit: WorkLimits["budgetLimit"] = {};
  for (const key of ["calls", "tokensIn", "tokensOut", "tokens", "time", "askAt", "cost", "depth", "atOnce"] as const) {
    const a = request.budgetLimit[key], b = ceiling.budgetLimit[key];
    if (a === undefined && b === undefined) continue;
    const value = Math.min(a ?? Infinity, b ?? Infinity);
    requireWork(Number.isFinite(value) && value >= 0);
    budgetLimit[key] = value;
  }
  const rights = new Set(ceiling.rightsLimit);
  return { lifetime: request.lifetime, budgetLimit, rightsLimit: request.rightsLimit.filter(r => rights.has(r)) };
}

export class WorkBridge {
  readonly port: WorkPort;
  readonly reads: WorkReads;
  readonly commands: WorkCommands;
  private readonly binding: WorkBinding;

  constructor(private host: WorkHost, admitted: WorkBinding) {
    const binding = this.binding = structuredClone(admitted);
    const { scope } = binding;
    const evidence = workEvidence(host, binding);
    this.commands = new WorkCommands(host, binding, evidence);
    this.reads = new WorkReads(host, binding);
    const matches = (caller: TrustedScope) => Object.hasOwn(caller, "chat") && digest(scope) === digest(caller);
    this.port = {
      authorize: async (caller, edge, action, requested) => {
        try {
          const b = current(host, binding, action);
          requireWork(matches(caller) && edge.target && fits([edge, requested], b.inputBytes));
          const ceiling = host.edge(host.db, edge, action);
          requireWork(ceiling && digest(edge.basis.scope) === digest(scope.path));
          if (action === "start") requireWork(digest(edge.origin) === digest(binding.origin));
          if (edge.recipient !== undefined) {
            const result = host.recipient(host.db, edge.recipient);
            requireWork(result.resolved && result.recipient === edge.recipient && result.generation);
          }
          if (!["cancel", "detach", "unsubscribe", "list", "read", "events", "check", "details", "result"].includes(action)) {
            requireWork(evidence.compare(edge.basis).status === "current", "stale");
          }
          return { allowed: true, grant: structuredClone(scope.grant), limits: intersect(requested, ceiling) };
        } catch (error) {
          return { allowed: false, reason: error instanceof WorkError ? error.code : "unavailable" };
        }
      },
      resolveRecipient: async (caller, id) => {
        try {
          const b = current(host, binding, "recipient");
          requireWork(matches(caller) && id && fits(id, b.inputBytes));
          const found = host.recipient(host.db, id);
          requireWork(found.resolved && found.recipient && found.generation);
          return structuredClone(found);
        } catch { return { resolved: false, reason: "unavailable" }; }
      },
      checkBasis: async (caller, basis) => {
        try {
          const b = current(host, binding, "basis");
          requireWork(matches(caller) && digest(basis.scope) === digest(scope.path) && fits(basis, b.inputBytes));
          return evidence.compare(basis);
        } catch { return { status: "forbidden", cause: "scope" }; }
      },
      record: async (caller, event) => {
        const b = current(host, binding, "record");
        requireWork(matches(caller) && event.sourceStore === binding.store && event.generation === scope.generation &&
          digest(event.scope) === digest(scope.path) && fits(event, b.inputBytes));
        return evidence.publish(scope, structuredClone(event));
      },
    };
  }

  matches(user: string, address: WorkAddress) {
    const { scope, session } = this.binding;
    return scope.user === user && scope.chat === address.chat && scope.path.space === address.space &&
      scope.principal === address.owner && session === address.session;
  }

  start(start: Start, signal: AbortSignal) {
    return this.commands.run({ start }, signal);
  }

  command(assignment: string, press: WorkPress, signal: AbortSignal) {
    return this.commands.run({ assignment, press }, signal);
  }

  // Private reconciliation only. Never send the shared clock to a page.
  watermark() {
    current(this.host, this.binding, "read");
    return watermark(this.host.db, this.binding);
  }

  status(work: WorkRef) {
    return status(this.host, this.binding, work);
  }
}
