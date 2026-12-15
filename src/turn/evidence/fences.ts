// §5.contracts. Private participants only. R holds local pins while H owns a
// mutation. When R owns it, the H pin survives until R's durable decision is known.
import type {
  ContractFences, ContractsPort, EffectIntent, FenceDecision, TrustedScope,
} from "rp-harness/contract";
import { Journal, type Entry, type Request } from "./journal";
import { encode, EvidenceError, requireEvidence, same, validSequence } from "./scope";

type Prepared = Awaited<ReturnType<ContractFences["prepare"]>>;

export class Participants extends Journal implements ContractsPort {
  #peer?: ContractFences;

  connect(harness: ContractFences): void {
    requireEvidence(!this.#peer, "conflict");
    this.#peer = harness;
  }

  disconnect(): void {
    this.#peer = undefined;
  }

  private connected(): ContractFences {
    requireEvidence(this.#peer, "unresolved");
    return this.#peer;
  }

  async registry(scope: TrustedScope) {
    this.evidence.check("read", scope);
    const registry = await this.policy.registry(this.evidence.scope);
    this.evidence.check("read", scope);
    return registry;
  }

  async prepare(scope: TrustedScope, intent: EffectIntent, action: string): Promise<Prepared> {
    const caller = structuredClone(scope);
    const request: Request = { intent: structuredClone(intent), action, mode: "peer" };
    const peer = this.connected();
    return this.evidence.host.writes.run(() => {
      this.evidence.check("write", caller);
      requireEvidence(peer === this.connected(), "unresolved");
      this.evidence.bounded(request);
      const old = this.entry(request.intent);
      if (old) requireEvidence(same(old.request, request) && same(old.scope, caller), "conflict");
      if (old?.decision) return { prepared: false, checks: [] };
      let approval;
      try {
        approval = this.assess(request, old?.id);
        const checks = approval.checks;
        if (checks.some(c => c.status !== "satisfied")) return { prepared: false, checks };
        if (old) requireEvidence(old.pin.bindingRev === approval.bindingRev && same(old.pin.pinned, approval.pinned) && same(old.resources, approval.resources), "stale");
      } catch (error) {
        if (error instanceof EvidenceError) return { prepared: false, checks: [] };
        throw error;
      }
      const entry = old ?? this.insert(request, approval);
      return { prepared: true, fence: entry.pin, checks: approval.checks };
    });
  }

  async decision(scope: TrustedScope, op: string, index: number): Promise<FenceDecision | undefined> {
    this.evidence.check("recover", scope);
    const entry = this.entry({ op, index });
    if (!entry) return;
    requireEvidence(same(entry.scope, scope), "forbidden");
    if (entry.request.mode === "local" || entry.request.mode === "external") return;
    if (entry.decision) return entry.decision;
    return { state: "unresolved", fence: entry.peer?.id ?? entry.pin.id };
  }

  async finish(scope: TrustedScope, op: string, index: number, decision: FenceDecision): Promise<FenceDecision> {
    const caller = structuredClone(scope);
    const answer = structuredClone(decision);
    const peer = this.connected();
    return this.evidence.host.writes.run(db => {
      this.evidence.check("recover", caller);
      requireEvidence(peer === this.connected(), "unresolved");
      const entry = this.entry({ op, index });
      requireEvidence(entry && same(entry.scope, caller) && entry.request.mode === "peer" && answer.fence === entry.pin.id, "conflict");
      if (entry.decision) {
        requireEvidence(same(entry.decision, answer), "conflict");
        return entry.decision;
      }
      if (answer.state === "unresolved") return answer;
      if (answer.state === "committed") {
        const receipt = answer.receipt;
        requireEvidence(receipt.op === op && receipt.index === index && receipt.attempt === entry.request.intent.origin.attempt
          && receipt.state === "committed" && validSequence(receipt.seq) && this.policy.confirmed(db, entry.request, receipt) === true, "conflict");
        this.record(entry, { ...entry.outcome, receipt });
      } else {
        requireEvidence(answer.state === "aborted" && answer.cause);
        this.record(entry, { ...entry.outcome, receipt: { ...entry.outcome.receipt, state: "refused", cause: answer.cause } });
      }
      this.decide(entry, answer);
      this.settle(entry);
      return answer;
    });
  }

  // A lost prepare answer can only be recovered by the same idempotent prepare.
  // Never interpret a transport exception as a refusal.
  protected async acquire(entry: Entry): Promise<void> {
    const peer = this.connected();
    const { intent, action } = entry.request;
    const result = await peer.prepare(entry.scope, intent, action);
    await this.evidence.host.writes.run(db => {
      this.evidence.check("recover");
      requireEvidence(peer === this.connected(), "unresolved");
      const current = this.entry(intent);
      requireEvidence(current && current.id === entry.id && current.request.mode === "paired", "conflict");
      if (current.decision) return;
      if (!result.prepared) {
        requireEvidence(!current.peer, "conflict");
        this.record(current, { ...current.outcome, receipt: { ...current.outcome.receipt, state: "refused", cause: "contract" } });
        this.decide(current, { state: "aborted", fence: current.pin.id, cause: "contract" });
        this.settle(current);
        return;
      }
      const f = result.fence;
      requireEvidence(f.id && f.action === action && f.op === intent.op && f.index === intent.index
        && same(f.scope, current.scope.path) && same(f.grant, current.scope.grant) && same(f.basis, intent.basis)
        && f.bindingRev === current.pin.bindingRev && result.checks.every(c => c.status === "satisfied")
        && (!current.peer || same(current.peer, f)), "conflict");
      db.run("UPDATE effect_fence SET peer=? WHERE user=? AND intent=?", [encode(f), this.user, entry.id]);
    });
  }

  async recover(op: string, index: number): Promise<FenceDecision | undefined> {
    this.evidence.check("recover");
    const current = this.entry({ op, index });
    if (!current) return;
    const { scope, request, decision } = current;
    requireEvidence(same(scope, this.evidence.scope), "forbidden");
    if (current.settled) return decision;
    if (request.mode === "peer") {
      const peer = this.connected();
      const answer = await peer.decision(scope, op, index);
      requireEvidence(peer === this.connected(), "unresolved");
      if (answer && answer.state !== "unresolved") return this.finish(scope, op, index, answer);
    } else if (request.mode === "paired") {
      if (decision) {
        const peer = this.connected();
        // A prior finish may already have committed before the acknowledgement was lost.
        const found = await peer.decision(scope, op, index);
        requireEvidence(peer === this.connected(), "unresolved");
        requireEvidence(!found || found.fence === decision.fence, "conflict");
        const answer = found && found.state !== "unresolved" ? found : await peer.finish(scope, op, index, decision);
        requireEvidence(same(answer, decision), "unresolved");
        await this.evidence.host.writes.run(() => {
          this.evidence.check("recover");
          requireEvidence(peer === this.connected(), "unresolved");
          this.settle(current);
        });
      } else if (!current.peer) {
        await this.acquire(current);
      }
    }
    return this.decision(scope, op, index);
  }

  // Explicit refusal of an uncommitted local write, including cancellation. A lost
  // external answer or a peer-owned intent cannot be aborted by the host.
  async abort(op: string, index: number, cause: string): Promise<void> {
    await this.evidence.host.writes.run(() => {
      this.evidence.check("recover");
      const entry = this.entry({ op, index });
      requireEvidence(entry && same(entry.scope, this.evidence.scope) && (entry.request.mode === "local" || entry.request.mode === "paired" && entry.peer), "unresolved");
      if (entry.decision) return;
      requireEvidence(entry.outcome.receipt.state === "pending" && cause, "conflict");
      this.record(entry, { ...entry.outcome, receipt: { ...entry.outcome.receipt, state: "refused", cause } });
      this.decide(entry, { state: "aborted", fence: entry.peer?.id ?? entry.pin.id, cause });
      if (!entry.peer) this.settle(entry);
    });
  }
}
