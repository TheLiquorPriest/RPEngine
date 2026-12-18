// §5.contracts. Private participants only. R holds local pins while H owns a
// mutation. When R owns it, the H pin survives until R's durable decision is known.
import { createHash } from "node:crypto";
import type { PgQueryable, PgTx } from "../../app";
import type {
  AcceptedPart, Span, ContractFences, EffectIntent, Fence, FenceDecision, TrustedScope,
} from "../../app/host-contracts";
import { Journal, checkDecision, checksFor, nonblank, type Entry, type Request } from "./journal";
import { digest, EvidenceError, requireEvidence, same } from "./scope";

type Prepared = Awaited<ReturnType<ContractFences["prepare"]>>;
type Proof = Parameters<ContractFences["prepare"]>[3];

function matches(fence: Fence, pin: Fence): boolean {
  return Array.isArray(fence?.pinned) && Object.keys(fence).length === 9
    && same({ ...fence, pinned: [] }, { ...pin, pinned: [] });
}

export class Participants extends Journal implements ContractFences {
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
    await this.evidence.check("read", scope);
    const registry = await this.policy.registry(this.evidence.scope);
    await this.evidence.check("read", scope);
    return registry;
  }

  private async checkProof(scope: TrustedScope, request: Request, proof: Proof, db: PgQueryable = this.db): Promise<Fence> {
    const e = this.evidence;
    requireEvidence(proof && !Array.isArray(proof) && nonblank(proof.bindingRev), "conflict");
    e.bounded([scope, request.intent, request.action, proof]);
    await e.check("recover", scope, undefined, undefined, db);
    const fence = this.fence(request, proof.bindingRev);
    if (Object.hasOwn(proof, "decision")) {
      const d = proof.decision;
      requireEvidence(Object.keys(proof).length === 2 && !Array.isArray(d) && d?.state === "aborted" && nonblank(d.cause)
        && Object.keys(d).length === 3 && d.fence === fence.id, "conflict");
    } else requireEvidence(Object.keys(proof).length === 1, "conflict");
    return fence;
  }

  async prepare(scope: TrustedScope, intent: EffectIntent, action: string, supplied: Proof): Promise<Prepared> {
    const caller = structuredClone(scope);
    const request: Request = { intent: structuredClone(intent), action, mode: "peer" };
    const peer = this.connected();
    const e = this.evidence;
    const proof = structuredClone(supplied);
    const expected = await this.checkProof(caller, request, proof);
    if (proof.decision) {
      const remote = await this.lookup(peer, expected);
      requireEvidence(remote?.state === "aborted", "unresolved");
      requireEvidence(same(remote, proof.decision), "conflict");
    }
    return await e.host.writes.run(async (db) => {
      const fence = await this.checkProof(caller, request, proof, db);
      requireEvidence(peer === this.connected() && same(fence, expected), "unresolved");
      const old = await this.original(request.intent, db);
      if (old) {
        // A racing affirmative is never a refusal. Only finish may release it.
        requireEvidence(same(old.request, request) && !old.decision && !old.settled && matches(old.pin, fence), "conflict");
        if (!proof.decision) {
          // Replaying an acknowledgement does not authorize another effect.
          // An inconsistent ordinary checkpoint still blocks the replay.
          const checkpoint = await this.policy.approve(db, e.scope, request);
          requireEvidence(checkpoint?.bindingRev === fence.bindingRev, "unresolved");
          e.bounded(checkpoint, checkpoint.checks.length);
          checksFor(checkpoint.checks, fence, request.intent);
        }
        return { prepared: true, fence, checks: [] };
      }
      const denied = fence.id;
      if (proof.decision) {
        await this.refuse(db, request, denied, digest(proof.decision));
        return { prepared: false, denied, checks: [] };
      }
      if (await this.refusal(request, denied, db)) return { prepared: false, denied, checks: [] };

      // A caller's binding cannot authenticate even an early denial. Obtain
      // the independently admitted revision before any irreversible exclusion.
      await e.write(db);
      const admitted = await this.policy.approve(db, e.scope, request);
      requireEvidence(admitted && admitted.bindingRev === fence.bindingRev, "unresolved");
      e.bounded(admitted, admitted.checks.length + admitted.pinned.length + admitted.resources.length);
      checksFor(admitted.checks, fence, request.intent);
      if (admitted.checks.some(c => c.status !== "satisfied")) {
        await this.refuse(db, request, denied);
        return { prepared: false, denied, checks: admitted.checks };
      }
      let approval;
      try {
        approval = await this.assess(db, request, undefined, admitted);
      } catch (error) {
        if (!(error instanceof EvidenceError && error.code === "stale")) throw error;
        await this.refuse(db, request, denied);
        return { prepared: false, denied, checks: [] };
      }
      await this.insert(db, request, approval);
      return { prepared: true, fence, checks: approval.checks };
    }, "fence prepare", undefined, `evidence:${this.user}:${e.path}`);
  }

  // Absence on this authenticated channel has exactly one representation.
  private async lookup(peer: ContractFences, fence: Fence): Promise<FenceDecision | undefined> {
    const e = this.evidence;
    await e.check("recover");
    requireEvidence(!this.db.inTransaction && peer === this.connected(), "unresolved");
    const value = structuredClone(await peer.decision(e.scope, fence.op, fence.index));
    await e.check("recover");
    requireEvidence(peer === this.connected(), "unresolved");
    if (value === undefined) return;
    e.bounded(value);
    checkDecision(value, fence);
    return value;
  }

  async decision(scope: TrustedScope, op: string, index: number): Promise<FenceDecision | undefined> {
    await this.evidence.check("recover", scope);
    const entry = await this.original({ op, index });
    if (!entry || entry.request.mode === "local" || entry.request.mode === "external") return;
    return entry.decision ?? { state: "unresolved", fence: entry.pin.id };
  }

  // H calls this under its actual effect lock. Its proof is private to H. Here
  // verify the durable R reservation and current R authority for that exact work.
  async held(fence: Fence, db: PgQueryable = this.db): Promise<boolean> {
    const e = this.evidence;
    this.connected();
    await e.check("write", e.scope, undefined, undefined, db);
    e.bounded(fence);
    const entry = await this.original(fence, db);
    if (!entry || entry.request.mode !== "peer" || entry.decision || entry.settled || !matches(fence, entry.pin)) return false;
    const approval = await this.approval(db, entry.request);
    checksFor(approval.checks, entry.pin, entry.request.intent);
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
    await e.check("recover", caller);
    e.bounded(answer);
    const old = await this.original({ op, index });
    requireEvidence(old && old.request.mode === "peer" && answer?.fence === old.pin.id, "conflict");
    checkDecision(answer, old.pin);
    if (answer.state === "unresolved") return old.decision ?? answer;
    if (old.decision) {
      requireEvidence(same(old.decision, answer), "conflict");
      return old.decision;
    }
    const remote = await this.lookup(peer, old.pin);
    requireEvidence(remote && same(remote, answer), "conflict");
    return await this.confirm(peer, op, index, answer);
  }

  private async confirm(peer: ContractFences, op: string, index: number, answer: FenceDecision): Promise<FenceDecision> {
    return await this.evidence.host.writes.run(async (db) => {
      await this.evidence.check("recover", this.evidence.scope, undefined, undefined, db);
      requireEvidence(peer === this.connected(), "unresolved");
      const entry = await this.original({ op, index }, db);
      requireEvidence(entry && entry.request.mode === "peer" && answer.fence === entry.pin.id, "conflict");
      if (entry.decision) {
        requireEvidence(same(entry.decision, answer), "conflict");
        return entry.decision;
      }
      if (answer.state === "committed") {
        const { receipt } = answer;
        requireEvidence(receipt.state === "committed" && (await this.attributed(entry, receipt, db)), "conflict");
        await this.record(db, entry, { ...entry.outcome, receipt });
      } else {
        requireEvidence(answer.state === "aborted" && nonblank(answer.cause));
        await this.record(db, entry, { ...entry.outcome, receipt: { ...entry.outcome.receipt, state: "refused", cause: answer.cause } });
      }
      await this.decide(db, entry, answer);
      await this.settle(db, entry);
      return answer;
    }, "fence confirm", undefined, `evidence:${this.user}:${this.evidence.path}`);
  }

  // The placement writer calls this inside its own idempotent write. Only the
  // verified whole UTF-16 span can be placed, once per decision and order.
  async verifyRelease(db: PgTx, accepted: AcceptedPart, span: Span, text: string): Promise<void> {
    const e = this.evidence;
    await e.write(db);
    e.bounded(accepted);
    const { decision, part, work, order } = accepted;
    const entry = await this.original(decision.receipt, db);
    requireEvidence(text.length <= e.host.bytes && Buffer.byteLength(text) <= e.host.bytes, "unavailable");
    requireEvidence(entry?.settled && entry.request.mode === "peer" && entry.release
      && same(entry.release, { part, order }) && same(decision, entry.decision)
      && same(accepted.scope, entry.scope.path) && accepted.generation === entry.scope.generation
      && same(work, entry.request.intent.origin) && accepted.run === work.run && (await e.visible(part, e.host.recipient, db))
      && span.from === 0 && span.to === text.length && text.isWellFormed()
      && createHash("sha256").update(text).digest("hex") === part.digest, "conflict");
  }

  protected async acquire(entry: Entry): Promise<void> {
    const peer = this.connected();
    const e = this.evidence;
    const { intent, action } = entry.request;
    const { bindingRev } = entry.pin;
    const abort = entry.decision;
    const proof: Proof = { bindingRev };
    if (abort) {
      requireEvidence(abort.state === "aborted" && !entry.peer && !entry.settled, "conflict");
      proof.decision = abort;
    } else await e.check("write");
    const fence = await this.checkProof(entry.scope, entry.request, proof);
    requireEvidence(!this.db.inTransaction && matches(entry.pin, fence), "conflict");
    const result = structuredClone(await peer.prepare(e.scope, structuredClone(intent), action, structuredClone(proof)));
    requireEvidence(peer === this.connected() && result && !Array.isArray(result) && Object.keys(result).length === 3
      && (result.prepared === true || result.prepared === false), "unresolved");
    e.bounded(result, result.checks?.length);
    checksFor(result.checks, fence, intent);
    if (result.prepared === false) {
      requireEvidence(nonblank(result.denied) && result.denied === fence.id && (!result.checks.length
        || !abort && result.checks.some(c => c.status !== "satisfied")), "unresolved");
      requireEvidence((await this.lookup(peer, fence)) === undefined, "unresolved");
    } else {
      requireEvidence(matches(result.fence, fence) && result.checks.every(c => c.status === "satisfied"), "conflict");
    }
    await e.host.writes.run(async (db) => {
      await e.check("recover", e.scope, undefined, undefined, db);
      requireEvidence(peer === this.connected(), "unresolved");
      const current = await this.original(intent, db);
      requireEvidence(current && current.id === entry.id && current.request.mode === "paired"
        && same(current.request, entry.request) && matches(current.pin, fence), "conflict");
      if (abort) requireEvidence(same(current.decision, abort), "conflict");
      if (result.prepared === false) {
        requireEvidence(!current.peer && current.decision?.state !== "committed", "conflict");
        if (current.settled) return;
        if (!current.decision) {
          await this.record(db, current, { ...current.outcome, receipt: { ...current.outcome.receipt, state: "refused", cause: "contract" } });
          await this.decide(db, current, { state: "aborted", fence: current.pin.id, cause: "contract" });
        }
        await this.settle(db, current);
        return;
      }
      if (current.settled || current.decision?.state === "committed") return;
      await db.run('UPDATE effect_fence SET peer = 1 WHERE "user" = $1 AND intent = $2', [this.user, entry.id]);
    }, "fence acquire", undefined, `evidence:${this.user}:${e.path}`);
  }

  async recover(op: string, index: number): Promise<FenceDecision | undefined> {
    await this.evidence.check("recover");
    const current = await this.original({ op, index });
    if (!current) return;
    const { scope, request, decision } = current;
    if (current.settled) return decision;
    if (request.mode === "peer") {
      const peer = this.connected();
      const answer = await this.lookup(peer, current.pin);
      if (answer && answer.state !== "unresolved") return await this.confirm(peer, op, index, answer);
    } else if (request.mode === "paired") {
      if (decision) {
        const peer = this.connected();
        let found = await this.lookup(peer, current.pin);
        requireEvidence(peer === this.connected(), "unresolved");
        if (found === undefined && !current.peer) {
          // Cancellation can precede a lost prepare answer. Only an exact
          // durable negative can settle without the peer acknowledging our abort.
          requireEvidence(decision.state === "aborted", "conflict");
          await this.evidence.check("recover");
          const latest = await this.original({ op, index });
          requireEvidence(latest && latest.id === current.id && same(latest.decision, decision), "conflict");
          if (!latest.peer && !latest.settled) await this.acquire(latest);
          if ((await this.original({ op, index }))?.settled) return decision;
          requireEvidence(peer === this.connected(), "unresolved");
          found = await this.lookup(peer, current.pin);
        }
        if (found === undefined || found.state === "unresolved") {
          requireEvidence(peer === this.connected(), "unresolved");
          const answer = await peer.finish(scope, op, index, structuredClone(decision));
          requireEvidence(peer === this.connected() && same(answer, decision), "unresolved");
          found = await this.lookup(peer, current.pin);
        }
        requireEvidence(found && same(found, decision), "unresolved");
        await this.evidence.host.writes.run(async (db) => {
          await this.evidence.check("recover", this.evidence.scope, undefined, undefined, db);
          requireEvidence(peer === this.connected(), "unresolved");
          const latest = await this.original({ op, index }, db);
          requireEvidence(latest && latest.id === current.id && same(latest.decision, decision), "conflict");
          if (!latest.settled) await this.settle(db, latest);
        }, "fence settle", undefined, `evidence:${this.user}:${this.evidence.path}`);
      } else if (!current.peer) {
        // A pending owner still needs the original binding and current admission.
        const retry = await this.evidence.host.writes.run(async (db) => {
          const latest = await this.original({ op, index }, db);
          requireEvidence(latest && latest.id === current.id, "conflict");
          if (latest.peer || latest.decision || latest.settled) return;
          const approval = await this.assess(db, latest.request, latest.id);
          requireEvidence(approval.bindingRev === latest.pin.bindingRev && approval.checks.every(c => c.status === "satisfied")
            && same(approval.pinned, latest.pin.pinned) && same(approval.resources, latest.resources), "unresolved");
          return latest;
        }, "fence retry", undefined, `evidence:${this.user}:${this.evidence.path}`);
        if (retry) await this.acquire(retry);
      }
    }
    return await this.decision(scope, op, index);
  }

  // A lost external answer or a peer-owned mutation cannot be aborted here.
  async abort(op: string, index: number, cause: string): Promise<void> {
    await this.evidence.host.writes.run(async (db) => {
      await this.evidence.check("recover", this.evidence.scope, undefined, undefined, db);
      const entry = await this.original({ op, index }, db);
      requireEvidence(entry && (entry.request.mode === "local" || entry.request.mode === "paired"), "unresolved");
      if (entry.decision) {
        requireEvidence(entry.decision.state === "aborted" && entry.decision.cause === cause, "conflict");
        return;
      }
      requireEvidence(entry.outcome.receipt.state === "pending" && nonblank(cause), "conflict");
      this.evidence.bounded(cause);
      await this.record(db, entry, { ...entry.outcome, receipt: { ...entry.outcome.receipt, state: "refused", cause } });
      await this.decide(db, entry, { state: "aborted", fence: entry.pin.id, cause });
      if (entry.request.mode === "local") await this.settle(db, entry);
    }, "fence abort", undefined, `evidence:${this.user}:${this.evidence.path}`);
  }
}
