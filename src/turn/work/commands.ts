// §5.delegation, §5.recovery. R reserves dispatch. The Pi writer owns
// command execution, CAS, the memo and the authoritative outcome.
import { randomUUID } from "node:crypto";
import type { Basis, Command, Start, TrustedScope, WatchSpec, WorkAction, WorkApi } from "rp-harness/contract";
import type { WorkDecision, WorkPress } from "../../shared/api/work";
import { current, digest, fits, limits, requireWork, WorkError, type WorkBinding, type WorkClaim,
  type WorkEvidence, type WorkHost, type WorkOutcome, type WorkPermit } from "./authority";

type Request = { start: Start } | { press: WorkPress; assignment: string };

function invoke(api: WorkApi, scope: TrustedScope, permit: WorkPermit) {
  const { order, observed: at, op } = permit;
  if (order.action === "start") return { start: true as const, command: order.start, args: null, send: () => api.start(scope, order.start) };
  requireWork(at);
  const { assignment, revision: expectedRev, piece, generation, attempt, submission } = at;
  const command: Command = { op, assignment, expectedRev, generation, piece };
  switch (order.action) {
    case "join": return { command, args: order.selector, send: () => api.join(scope, command, order.selector) };
    case "detach": return { command, args: order.join, send: () => api.detach(scope, command, order.join) };
    case "subscribe": return { command, args: order.spec, send: () => api.subscribe(scope, command, order.spec) };
    case "unsubscribe": return { command, args: order.subscription, send: () => api.unsubscribe(scope, command, order.subscription) };
    case "transfer": return { command, args: [order.to, order.limits], send: () => api.transfer(scope, command, order.to, order.limits) };
    case "steer":
      requireWork(piece);
      return { command, args: [order.recipient, order.body, order.priority],
        send: () => api.steer(scope, command, order.recipient, order.body, order.priority) };
    case "answer":
      requireWork(piece);
      return { command, args: [order.question, order.choice], send: () => api.answer(scope, command, order.question, order.choice) };
    case "resume": return { command, args: order.cut, send: () => api.resume(scope, command, order.cut) };
    case "retry":
      requireWork(piece);
      return { command, args: order.basis, send: () => api.retry(scope, { ...command, piece }, order.basis) };
    case "cancel": {
      const target = order.target;
      if (target === "assignment") {
        requireWork(!piece);
        const cancel = { op, assignment, expectedRev, generation, target };
        return { command: cancel, args: null, send: () => api.cancel(scope, cancel) };
      }
      requireWork(piece);
      if (target === "piece") {
        const cancel = { ...command, piece, target };
        return { command: cancel, args: null, send: () => api.cancel(scope, cancel) };
      }
      requireWork(attempt && submission);
      const cancel = { ...command, piece, target, attempt, submission, generation };
      return { command: cancel, args: null, send: () => api.cancel(scope, cancel) };
    }
  }
}

export class WorkCommands {
  constructor(private host: WorkHost, private binding: WorkBinding, private evidence: WorkEvidence) {}

  private get owner() {
    const { user, host, principal, path, chat } = this.binding.scope;
    return digest([host, user, chat, path.space, principal]);
  }

  private permit(op: string) {
    const { host, binding } = this;
    const p = host.permit(host.db, op);
    requireWork(p && p.op === op && op && fits(p, limits(host).inputBytes) &&
      Object.hasOwn(p.binding.scope, "chat") && digest(binding) === digest(p.binding));
    current(host, binding, p.order.action);
    return structuredClone(p);
  }

  private prior(p: WorkPermit) {
    const { host, binding } = this;
    const claim = host.db.query<WorkClaim, string[]>(
      "SELECT op,identity,claim FROM work_claim WHERE user=? AND owner=? AND op=?"
    ).get(binding.scope.user, this.owner, p.op);
    requireWork(!claim || claim.identity === digest(p), "conflict");
    return claim?.claim ? claim : null;
  }

  private validate(p: WorkPermit) {
    const { host, binding, evidence } = this;
    const { db } = host;
    const { order, observed, authority } = p;
    const b = current(host, binding, order.action);
    const basis = (value: Basis) => requireWork(digest(value.scope) === digest(binding.scope.path) &&
      evidence.compare(value).status === "current", "stale");
    const watch = (spec: WatchSpec) => {
      const ms = spec.checkEveryMs;
      requireWork(spec.changes.length && spec.changes.length <= b.scan &&
        (ms === undefined || (Number.isSafeInteger(ms) && ms >= b.minCheckMs && ms <= b.maxCheckMs)), "invalid");
    };
    requireWork(host.approved(db, p) === true);
    basis(p.basis);
    const proof = authority.kind === "delegator" ? authority.custody : authority.intent;
    basis({ ...p.basis, sources: [...p.basis.sources, proof] });
    if (order.action === "start") {
      const s = order.start;
      requireWork(!observed && s.op === p.op && digest(p.parent) === digest(binding.origin) &&
        digest(s.origin) === digest(binding.origin) && digest(s.basis) === digest(p.basis));
      requireWork(s.pieces.length && s.pieces.length <= b.scan, "overloaded");
      if (s.notice) watch(s.notice);
      basis({ ...p.basis, sources: [...p.basis.sources, ...("root" in s.origin ? [s.origin.root] : []),
        ...s.pieces.flatMap(piece => [piece.briefRef, ...piece.material])] });
      return;
    }
    requireWork(observed && observed.op === p.op && observed.action === order.action);
    const { assignment, piece, revision, generation, attempt, submission, recipient, recipientGeneration } = observed;
    const target = host.target(db, assignment, piece);
    requireWork(target && target.assignment === assignment && target.piece === piece && target.revision === revision &&
      digest(target.parent) === digest(p.parent) && generation === (target.current?.generation ?? binding.scope.generation) &&
      target.current?.attempt === attempt && target.current?.submission === submission &&
      (!target.current || target.current.piece === piece), "stale");
    if (authority.kind === "delegator") {
      requireWork(target.custodian === binding.scope.principal && digest(authority.custody) === digest(target.custody)
        && digest(binding.origin) === digest(p.parent));
    }
    if (recipient !== undefined) {
      const resolved = host.recipient(db, recipient);
      requireWork(resolved.resolved && resolved.recipient === recipient && resolved.generation === recipientGeneration, "stale");
    } else requireWork(!recipientGeneration && order.action !== "answer");
    if (order.action === "steer") requireWork(recipient === order.recipient);
    if (order.action === "answer") requireWork(recipient === target.executor, "stale");
    if (order.action === "transfer") requireWork(recipient === order.to);
    if (order.action === "subscribe") {
      requireWork(recipient === order.spec.recipient);
      watch(order.spec);
    }
    if (order.action === "retry") basis(order.basis);
    const refs = order.action === "steer" ? [order.body] : order.action === "answer" ? [order.question, order.choice]
      : order.action === "transfer" ? [order.limits.acceptance] : order.action === "resume" ? [order.cut] : [];
    if (refs.length) basis({ ...p.basis, sources: refs });
  }

  // Private WorkHost.caller check at Pi commit, before using the operator
  // override. The host still checks the submission and its own write fence.
  atEffect(scope: TrustedScope, action: WorkAction, input: unknown) {
    requireWork(input && typeof input === "object" && "command" in input && input.command &&
      typeof input.command === "object" && "op" in input.command && typeof input.command.op === "string");
    const p = this.permit(input.command.op);
    requireWork(Object.hasOwn(scope, "chat") && this.prior(p) && digest(scope) === digest(this.binding.scope) && p.order.action === action);
    const { command, args } = invoke(this.host.harness.work, scope, p);
    requireWork(digest(input) === digest({ command, args }));
    this.validate(p);
    return { control: p.authority.kind !== "delegator", session: this.binding.session, parent: p.parent };
  }

  private decision(p: WorkPermit, result: WorkOutcome | "pending" | "uncertain"): WorkDecision {
    const { host, binding } = this;
    const b = current(host, binding, p.order.action);
    const { op } = p;
    if (typeof result === "string") return { op, state: result };
    requireWork(result.receipt.op === op && fits(result, b.bytes) && (result.survivors?.length ?? 0) <= b.scan &&
      host.visible(host.db, p.order.action, result) === true);
    const { receipt, message, join, subscription, survivors, assignment } = result;
    const out: WorkDecision = { op, state: receipt.state, attempt: receipt.attempt, assignment,
      message: message?.id, delivery: message?.state, join: join?.id, subscription: subscription?.id,
      survivors: survivors?.map(({ assignment, piece, attempt }) => ({ assignment, piece, attempt })) };
    requireWork(fits(out, b.bytes), "overloaded");
    return out;
  }

  async run(request: Request, signal: AbortSignal): Promise<WorkDecision> {
    const { host, binding } = this;
    requireWork(!signal.aborted, "cancelled");
    requireWork(fits(request, limits(host).inputBytes), "overloaded");
    const op = "start" in request ? request.start.op : request.press.op;
    const p = this.permit(op);
    if ("start" in request) requireWork(p.order.action === "start" && digest(request.start) === digest(p.order.start), "conflict");
    else requireWork(digest(p.observed) === digest({ ...request.press, assignment: request.assignment }), "conflict");
    const prior = this.prior(p);
    if (prior) return this.decision(p, host.receipt(host.db, prior));
    this.validate(p);
    const call = invoke(host.harness.work, binding.scope, p);
    const reserved = randomUUID();
    const identity = digest(p);
    const other = await host.writes.run(db => {
      requireWork(db === host.db && db.inTransaction && digest(this.permit(op)) === identity, "conflict");
      const found = this.prior(p);
      if (found) return found;
      this.validate(p);
      requireWork(!signal.aborted, "cancelled");
      const result = db.run(`INSERT INTO work_claim VALUES(?,?,?,?,?)
        ON CONFLICT(user,owner,op) DO UPDATE SET claim=excluded.claim
        WHERE work_claim.identity=excluded.identity AND work_claim.claim=''`,
        [binding.scope.user, this.owner, op, identity, reserved]);
      requireWork(result.changes === 1, "conflict");
      // An unused reservation can be reclaimed by UPDATE. last_insert_rowid
      // would name the previous insertion in that case.
      const claim = db.query<{ rowid: number }, string[]>(
        "SELECT rowid FROM work_claim WHERE user=? AND owner=? AND op=? AND claim=?"
      ).get(binding.scope.user, this.owner, op, reserved);
      requireWork(claim, "unavailable");
      this.evidence.retain(db, { table: "work_claim", value: p, claim: reserved }, claim.rowid);
      return null;
    }, "work", signal);
    if (other) return this.decision(p, host.receipt(host.db, other));
    try {
      requireWork(!signal.aborted, "cancelled");
      requireWork(digest(this.permit(op)) === identity, "conflict");
      this.validate(p);
    } catch (e) {
      // We have not called Pi. Preserve the operation identity but release
      // this exact reservation so an identical authorized call can try again.
      await host.writes.run(db => {
        requireWork(db === host.db && db.inTransaction);
        db.run("UPDATE work_claim SET claim='' WHERE user=? AND owner=? AND op=? AND identity=? AND claim=?",
          [binding.scope.user, this.owner, op, identity, reserved]);
      }, "work");
      throw e;
    }
    try {
      if (!call.start) return this.decision(p, await call.send());
      const result = await call.send();
      const decision = this.decision(p, result);
      if (result.ok && decision.state === "committed")
        host.started?.(structuredClone(result));
      return decision;
    } catch (e) {
      if (e instanceof WorkError) throw e;
      // Never retry a send after losing the reply. Consult its independent memo.
      const claim = this.prior(p);
      requireWork(claim, "unavailable");
      return this.decision(p, host.receipt(host.db, claim));
    }
  }
}
