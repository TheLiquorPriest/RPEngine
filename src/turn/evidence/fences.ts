// §5.contracts. Private participants only. R holds local pins while H owns a
// mutation. When R owns it, the H pin survives until R's durable decision is known.
import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import type {
  AcceptedPart, Span, ContractFences, ContractsPort, EffectIntent, Fence, FenceDecision, TrustedScope,
} from "rp-harness/contract";
import { Journal, type Entry, type Request } from "./journal";
import { digest, EvidenceError, requireEvidence, same } from "./scope";

type Prepared = Awaited<ReturnType<ContractFences["prepare"]>>;
type AbortProof = NonNullable<Parameters<ContractFences["prepare"]>[3]>;

function matches(fence: Fence, pin: Fence): boolean {
  return Array.isArray(fence.pinned) && same({ ...fence, pinned: pin.pinned }, pin);
}

export class Participants extends Journal implements ContractsPort {
  #peer?: ContractFences;

  connect(harness: ContractFences): void {
    requireEvidence(!this.#peer, "conflict");
    // A reconnect invalidates outstanding lookups even if the adapter is reused.
    this.#peer = {
      prepare: (...args) => harness.prepare(...args),
      decision: (...args) => harness.decision(...args),
      finish: (...args) => harness.finish(...args),
    };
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

  private checkAbort(scope: TrustedScope, request: Request, abort: AbortProof): void {
    const e = this.evidence;
    const { intent, action } = request;
    const { basis, origin } = intent;
    e.bounded([scope, request, abort], basis.sources.length + basis.contracts.length + 3 * basis.reads.length);
    e.check("recover", scope);
    e.intentKey(intent);
    requireEvidence(abort && abort.decision?.state === "aborted" && intent.actor === scope.principal
      && [action, intent.op, intent.kind, intent.target, intent.argsDigest, origin.assignment, origin.attempt,
        abort.bindingRev, abort.decision.cause].every(v => typeof v === "string" && v.trim().length)
      && same(basis.scope, scope.path) && basis.reads.every(r => same(r.scope, scope.path))
      && abort.decision.fence === digest([scope, intent, action, abort.bindingRev]), "conflict");
  }

  async prepare(scope: TrustedScope, intent: EffectIntent, action: string, abort?: AbortProof): Promise<Prepared> {
    const caller = structuredClone(scope);
    const request: Request = { intent: structuredClone(intent), action, mode: "peer" };
    const peer = this.connected();
    const e = this.evidence;
    const proof = structuredClone(abort);
    if (proof !== undefined) {
      this.checkAbort(caller, request, proof);
      requireEvidence(!this.db.inTransaction, "unresolved");
      const remote = await peer.decision(e.scope, request.intent.op, request.intent.index);
      requireEvidence(remote?.state === "aborted", "unresolved");
      e.bounded(remote);
      requireEvidence(same(remote, proof.decision), "conflict");
    }
    return e.host.writes.run(() => {
      if (proof !== undefined) this.checkAbort(caller, request, proof);
      else e.check("recover", caller);
      requireEvidence(peer === this.connected(), "unresolved");
      e.bounded(request);
      const old = this.original(request.intent);
      if (old) {
        // An ordinary prepare won the race. The coordinator must use finish.
        requireEvidence(same(old.request, request) && !old.decision && !old.settled
          && (!proof || old.pin.id === proof.decision.fence && old.pin.bindingRev === proof.bindingRev), "conflict");
        return { prepared: true, fence: old.pin, checks: [] };
      }
      if (proof) {
        this.refuse(request, digest([proof.bindingRev, proof.decision]));
        return { prepared: false, checks: [] };
      }
      if (this.refused(request)) return { prepared: false, checks: [] };
      // Serialize the negative with every admission for this key. Transport,
      // contention, identity conflicts and incomplete proofs never count as denial.
      let approval;
      try {
        approval = this.assess(request);
      } catch (error) {
        if (!(error instanceof EvidenceError && (error.code === "forbidden" || error.code === "stale"))) throw error;
      }
      if (!approval || approval.checks.some(c => c.status !== "satisfied")) {
        requireEvidence(!approval?.checks.some(c => c.status === "unresolved"), "unresolved");
        this.refuse(request);
        return { prepared: false, checks: approval?.checks ?? [] };
      }
      const entry = this.insert(request, approval);
      return { prepared: true, fence: entry.pin, checks: approval.checks };
    });
  }

  async decision(scope: TrustedScope, op: string, index: number): Promise<FenceDecision | undefined> {
    this.evidence.check("recover", scope);
    const entry = this.original({ op, index });
    if (!entry || entry.request.mode === "local" || entry.request.mode === "external") return;
    return entry.decision ?? { state: "unresolved", fence: entry.pin.id };
  }

  // H calls this under its actual effect lock. Its proof is private to H. Here
  // verify the durable R reservation and current R authority for that exact work.
  held(fence: Fence): boolean {
    const e = this.evidence;
    this.connected();
    e.check("write");
    e.bounded(fence);
    const entry = this.original(fence);
    if (!entry || entry.request.mode !== "peer" || entry.decision || entry.settled || !matches(fence, entry.pin)) return false;
    const approval = this.approval(entry.request);
    return approval.bindingRev === entry.pin.bindingRev && same(approval.release, entry.release)
      && approval.checks.every(c => c.status === "satisfied")
      && same(approval.resources, entry.resources) && same(approval.pinned, entry.pin.pinned);
  }

  // Verify H's durable decision. A message, including a matching abort, is
  // insufficient by itself. The host never changes a decision it already recorded.
  async finish(scope: TrustedScope, op: string, index: number, decision: FenceDecision): Promise<FenceDecision> {
    const caller = structuredClone(scope);
    const answer = structuredClone(decision);
    const peer = this.connected();
    const e = this.evidence;
    e.check("recover", caller);
    e.bounded(answer);
    const old = this.original({ op, index });
    requireEvidence(old && old.request.mode === "peer" && answer.fence === old.pin.id, "conflict");
    if (answer.state === "unresolved") return old.decision ?? answer;
    if (old.decision) {
      requireEvidence(same(old.decision, answer), "conflict");
      return old.decision;
    }
    const remote = await peer.decision(caller, op, index);
    requireEvidence(remote && same(remote, answer), "conflict");
    return this.confirm(peer, op, index, answer);
  }

  private confirm(peer: ContractFences, op: string, index: number, answer: FenceDecision): Promise<FenceDecision> {
    return this.evidence.host.writes.run(() => {
      this.evidence.check("recover");
      requireEvidence(peer === this.connected(), "unresolved");
      const entry = this.original({ op, index });
      requireEvidence(entry && entry.request.mode === "peer" && answer.fence === entry.pin.id, "conflict");
      if (entry.decision) {
        requireEvidence(same(entry.decision, answer), "conflict");
        return entry.decision;
      }
      if (answer.state === "committed") {
        const { receipt } = answer;
        requireEvidence(receipt.state === "committed" && this.attributed(entry, receipt), "conflict");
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

  // The placement writer calls this inside its own idempotent write. Only the
  // verified whole UTF-16 span can be placed, once per decision and order.
  verifyRelease(db: Database, accepted: AcceptedPart, span: Span, text: string): void {
    const e = this.evidence;
    e.write(db);
    e.bounded(accepted);
    const { decision, part, work, order } = accepted;
    const entry = this.original(decision.receipt);
    requireEvidence(text.length <= e.host.bytes && Buffer.byteLength(text) <= e.host.bytes, "unavailable");
    requireEvidence(entry?.settled && entry.request.mode === "peer" && entry.release
      && same(entry.release, { part, order }) && same(decision, entry.decision)
      && same(accepted.scope, entry.scope.path) && accepted.generation === entry.scope.generation
      && same(work, entry.request.intent.origin) && accepted.run === work.run && e.visible(part)
      && span.from === 0 && span.to === text.length && text.isWellFormed()
      && createHash("sha256").update(text).digest("hex") === part.digest, "conflict");
  }

  // Only the recovery of an aborted owner with no known peer reservation sends
  // the fourth argument. All undecided work still needs ordinary admission.
  protected async acquire(entry: Entry): Promise<void> {
    const peer = this.connected();
    const { intent, action } = entry.request;
    const abort = entry.decision;
    const args: [TrustedScope, EffectIntent, string] = [this.evidence.scope, structuredClone(intent), action];
    let result: Prepared;
    if (abort) {
      requireEvidence(abort.state === "aborted" && !entry.peer && !entry.settled, "conflict");
      result = structuredClone(await peer.prepare(...args, { bindingRev: entry.pin.bindingRev, decision: structuredClone(abort) }));
    } else {
      result = structuredClone(await peer.prepare(...args));
    }
    this.evidence.bounded(result);
    requireEvidence(peer === this.connected(), "unresolved");
    if (result.prepared === false) {
      requireEvidence(!result.checks.some(c => c.status === "unresolved")
        && !await peer.decision(entry.scope, intent.op, intent.index), "unresolved");
    }
    await this.evidence.host.writes.run(db => {
      this.evidence.check("recover");
      requireEvidence(peer === this.connected(), "unresolved");
      const current = this.original(intent);
      requireEvidence(current && current.id === entry.id && current.request.mode === "paired", "conflict");
      if (abort) requireEvidence(same(current.decision, abort), "conflict");
      if (current.settled || current.decision?.state === "committed") return;
      if (result.prepared === false) {
        requireEvidence(!current.peer, "conflict");
        if (!current.decision) {
          this.record(current, { ...current.outcome, receipt: { ...current.outcome.receipt, state: "refused", cause: "contract" } });
          this.decide(current, { state: "aborted", fence: current.pin.id, cause: "contract" });
        }
        this.settle(current);
        return;
      }
      const f = result.fence;
      requireEvidence(result.prepared === true && matches(f, current.pin)
        && result.checks.every(c => c.status === "satisfied" && c.bindingRev === f.bindingRev
          && c.action === f.action && same(c.work, intent.origin) && (!c.fence || c.fence === f.id)), "conflict");
      db.run("UPDATE effect_fence SET peer=1 WHERE user=? AND intent=?", [this.user, entry.id]);
    });
  }

  async recover(op: string, index: number): Promise<FenceDecision | undefined> {
    this.evidence.check("recover");
    const current = this.original({ op, index });
    if (!current) return;
    const { scope, request, decision } = current;
    if (current.settled) return decision;
    if (request.mode === "peer") {
      const peer = this.connected();
      const answer = structuredClone(await peer.decision(scope, op, index));
      requireEvidence(peer === this.connected(), "unresolved");
      if (answer) {
        this.evidence.bounded(answer);
        requireEvidence(answer.fence === current.pin.id, "conflict");
        if (answer.state !== "unresolved") return this.confirm(peer, op, index, answer);
      }
    } else if (request.mode === "paired") {
      if (decision) {
        const peer = this.connected();
        let found = await peer.decision(scope, op, index);
        requireEvidence(peer === this.connected(), "unresolved");
        if (!found && !current.peer) {
          // Cancellation can precede a lost prepare answer. Only an exact
          // durable negative can settle without the peer acknowledging our abort.
          requireEvidence(decision.state === "aborted", "conflict");
          this.evidence.check("recover");
          const latest = this.original({ op, index });
          requireEvidence(latest && latest.id === current.id && same(latest.decision, decision), "conflict");
          if (!latest.peer && !latest.settled) await this.acquire(latest);
          if (this.original({ op, index })?.settled) return decision;
          requireEvidence(peer === this.connected(), "unresolved");
          found = await peer.decision(scope, op, index);
        }
        requireEvidence(!found || found.fence === decision.fence, "conflict");
        if (!found || found.state === "unresolved") {
          requireEvidence(peer === this.connected(), "unresolved");
          const answer = await peer.finish(scope, op, index, structuredClone(decision));
          requireEvidence(peer === this.connected() && same(answer, decision), "unresolved");
          found = await peer.decision(scope, op, index);
        }
        requireEvidence(found && same(found, decision), "unresolved");
        await this.evidence.host.writes.run(() => {
          this.evidence.check("recover");
          requireEvidence(peer === this.connected(), "unresolved");
          const latest = this.original({ op, index });
          requireEvidence(latest && latest.id === current.id && same(latest.decision, decision), "conflict");
          if (!latest.settled) this.settle(latest);
        });
      } else if (!current.peer) {
        await this.acquire(current);
      }
    }
    return this.decision(scope, op, index);
  }

  // A lost external answer or a peer-owned mutation cannot be aborted here.
  async abort(op: string, index: number, cause: string): Promise<void> {
    await this.evidence.host.writes.run(() => {
      this.evidence.check("recover");
      const entry = this.original({ op, index });
      requireEvidence(entry && (entry.request.mode === "local" || entry.request.mode === "paired"), "unresolved");
      if (entry.decision) {
        requireEvidence(entry.decision.state === "aborted" && entry.decision.cause === cause, "conflict");
        return;
      }
      requireEvidence(entry.outcome.receipt.state === "pending" && cause, "conflict");
      this.record(entry, { ...entry.outcome, receipt: { ...entry.outcome.receipt, state: "refused", cause } });
      this.decide(entry, { state: "aborted", fence: entry.pin.id, cause });
      if (entry.request.mode === "local") this.settle(entry);
    });
  }
}
