// The signed assignment precedes the run. Only the mounted Harness can
// deliver the effective agent and the committed session to this operation.
import type { AsyncLocalStorage } from "node:async_hooks";
import type { AuthorityLease, ProducerTurn, ProducerTurnAdmission } from "rp-harness/contract";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Operation } from "./operation";
import type { Producer, ProducerPort } from "./types";

type Enter = (producer: Producer, signal: AbortSignal, check: (placing?: string) => boolean,
  play: (op: Operation) => Promise<void>, pending: Operation) => Promise<void>;

export function freshTurn(local: AsyncLocalStorage<Operation>, enter: Enter, bind: (op: Operation) => Promise<void>): NonNullable<ProducerPort["turn"]> {
  const offered = new WeakSet<Operation>();
  return async (input: ProducerTurn, signal) => {
    const parent = local.getStore();
    if (!parent?.open || offered.has(parent) || !parent.current() || signal.aborted) return;
    const { request, scope, run, agent } = structuredClone(input);
    const { use, origin, store, root, basis, limits } = parent.facts;
    const { user, chat, session, turn } = scope;
    if ("root" in origin || parent.facts.producer || !same(scope, parent.scope) || !same(request.scope, { user, chat, session, turn })
      || !nonblank(run) || !nonblank(agent.id) || !nonblank(agent.key) || agent.job || agent.definition !== agent.key
      || use.kind !== "evidence" || use.action !== "record" || !same(use.target, {
        kind: "turn", space: scope.path.space, id: turn, rev: scope.generation, digest: digest([request]),
      })) return;
    offered.add(parent);
    const admit = parent.held.admitLead;
    const ticket = await parent.held.admitLead?.(structuredClone(input), signal);
    if (!ticket) return;
    const { current: issued, enroll, release: retire } = ticket;
    let entered: Operation | undefined;
    let leases: { pending: AuthorityLease; writer: AuthorityLease; bound: AuthorityLease } | undefined;
    let consumed = false;
    let closed = false;
    let lost = false;
    function current(placing?: string) {
      if (lost || closed) return false;
      try {
        if (!signal.aborted && parent?.open && ticket?.current() && (placing ? parent.valid(placing) : parent.current())) return true;
      } catch { /* Revocation is terminal for this offer. */ }
      lost = true;
      return false;
    }
    function release() {
      if (closed) return;
      closed = true;
      ticket?.release();
    }
    if (!current()) { release(); return; }
    const live = () => current();
    const admission: ProducerTurnAdmission = {
      current: live, release,
      currentWith(pending, writer, bound) {
        const op = entered;
        const held = () => !lost && !closed && !signal.aborted && entered === op && op?.open && parent.open
          && admission.current === live && admission.release === release && admission.enter === open && admission.currentWith === compare
          && parent.held.admitLead === admit && ticket.current === issued && ticket.enroll === enroll && ticket.release === retire
          && (!leases || leases.pending === pending && leases.writer === writer && leases.bound === bound);
        try {
          if (op && held() && op.currentTurn(parent, current, pending, writer, bound) && held()) {
            leases ??= { pending, writer, bound };
            return true;
          }
        } catch { /* Loss ends this admission, just as in current(). */ }
        lost = true;
        return false;
      },
      async enter(opened, play) {
        const lead = structuredClone(opened);
        requireEvidence(!consumed && local.getStore() === parent && current() && lead.key === session
          && nonblank(lead.incarnation) && nonblank(lead.turnId)
          && [lead.conversation, lead.firstEntry].every(n => Number.isSafeInteger(n) && n > 0), "forbidden");
        const actor = lead.standing ?? lead;
        if (lead.standing) requireEvidence(actor.key === agent.key && nonblank(lead.standing.session)
          && nonblank(actor.incarnation) && Number.isSafeInteger(actor.conversation)
          && actor.conversation > 0 && actor.conversation !== lead.conversation, "forbidden");
        consumed = true;
        const producer = await ticket.enroll(structuredClone(lead), signal);
        requireEvidence(current() && producer?.run === run, "forbidden");
        await enter(structuredClone(producer), signal, current, async op => {
          const a = op.facts;
          const record = a.enrollment?.record;
          requireEvidence(current() && op.current() && a.leadAccess?.member.incarnation === actor.incarnation
            && a.root === root && a.store === store && a.run === run && same(a.agent, agent)
            && same(a.scope, { ...scope, grant: a.scope.grant }) && same(a.basis, basis) && same(a.limits, limits)
            && same(a.origin, { ...origin, run, conversation: String(actor.conversation) })
            && same(a.use, { ...use, target: { ...use.target, rev: run } })
            && record && same(record.lead, lead) && !record.withdrawn.includes(origin.assignment)
            && !record.withdrawn.includes(producer.submission), "forbidden");
          await bind(op);
          requireEvidence(current() && op.current(), "forbidden");
          entered = op;
          try { await play(); }
          finally { entered = undefined; leases = undefined; }
        }, parent);
      },
    };
    const { currentWith: compare, enter: open } = admission;
    return admission;
  };
}
