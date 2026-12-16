// §5.1. Project the issuer's original observation at the page boundary.
// Harness holds the physical runner and the Pi writer. The lane keeps the
// independent producer and the authenticated owner separate throughout.
import type { ApprovalAsk, LiveAuthority, RunScope, LiveSelection, OwnerCandidate, RunOnChange, TrustedRunScope, TrustedScope } from "rp-harness/contract";
import type { BoardObserver } from "../board/observations";
import type { App } from "../../app";
import { steerPlan } from "../steer";
import type { SteerChoice, SteerSource } from "../steer-binding";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import type { jobApprovals } from "./job-approval";
import type { Operation } from "./operation";
import { authenticated, sameScope } from "./owner";
import type { AuthorityMount, AuthoritySource, LiveRecord, Original, PressRequest } from "./types";

function memberScope(member: LiveSelection, s: TrustedRunScope) {
  return member.generation === s.generation && member.scope.user === s.user && member.scope.chat === s.chat
    && member.scope.session === s.session && member.scope.turn === s.turn;
}

function addressed(live: LiveRecord, id: string) {
  const matches = live.head.members.filter(m => m.run === live.head.run && m.agent.id === id);
  const selected = matches[0];
  if (matches.length === 1 && memberScope(selected, live.scope)
    && (!selected.agent.key || selected.incarnation === live.head.sessionIncarnation)) return selected;
}

function leads({ head, action, scope }: LiveRecord) {
  return head.members.filter(member => {
    if (member.kind !== "lead" || !memberScope(member, scope) || member.run !== head.run) return false;
    switch (action.kind) {
      case "stopSession": case "stopStretch":
        return member.agent.key === action.key && member.incarnation === head.sessionIncarnation;
      case "stopLane": return member.agent.agentLane === action.lane;
      case "stopTurn": return member.tag === head.turn;
      default: return false;
    }
  });
}

function projection(live: LiveRecord, witness?: string): SteerChoice {
  const { head, scope, view, recipient, lead } = live;
  const { generation, epoch, rev, run, turn, attempt, sessionIncarnation, job } = head;
  return {
    user: scope.user, session: scope.session, witness, adapterGeneration: live.adapterGeneration, live: view, recipient, lead,
    observed: { chat: scope.chat ?? null, generation, epoch, rev, run, turn, attempt, sessionIncarnation },
    leads: leads(live).flatMap(m => m.tag ? [{ run: m.run, turn: m.tag }] : []),
    approval: head.approval, job, jobStamp: live.jobStamp, threshold: job && "question" in job ? job : undefined,
  };
}

export function observation(original: Original, scan: number, bytes: number) {
  const { live, control, target, variant } = original;
  requireEvidence(Number.isSafeInteger(scan) && scan > 0 && Number.isSafeInteger(bytes) && bytes > 0
    && live && live.head.members.length <= scan && (live.head.items?.length ?? 0) <= scan
    && (live.view?.agents.length ?? 0) <= scan && (live.view?.sessions.length ?? 0) <= scan
    && (live.view?.asking?.length ?? 0) <= scan && (live.view?.holds?.length ?? 0) <= scan
    && (live.view?.waits?.length ?? 0) <= scan && Buffer.byteLength(encode(original)) <= bytes, "unavailable");
  const { scope, head, action, confirmTurn } = live;
  requireEvidence(Object.hasOwn(scope, "chat") && head.generation === scope.generation && head.epoch === scope.path.epoch
    && target.generation === head.generation && target.rev === head.rev && target.id === head.target
    && target.chat === (scope.chat ?? null) && target.session === scope.session && target.turn === scope.turn
    && target.run === head.run && head.turn === scope.turn && head.turn === control.turn && head.run === control.run
    && control.expectedRev === head.rev && control.epoch === head.epoch && head.attempt === control.attempt
    && control.sessionIncarnation === head.sessionIncarnation && nonblank(control.op), "stale");
  const ids = new Set<string>();
  const actors = new Set<string>();
  for (const m of head.members) {
    const actor = digest([m.run, m.agent.id]);
    requireEvidence([m.id, m.run, m.agent.id, m.agent.definition, m.generation, m.scope.session].every(nonblank)
      && m.scope.user === scope.user && m.scope.chat === scope.chat && !ids.has(m.id) && !actors.has(actor)
      && (m.run !== head.run || memberScope(m, scope))
      && (!m.agent.key || nonblank(m.incarnation)) && (!m.tag || m.scope.turn === m.tag)
      && (!m.agent.job || m.agent.job === m.job) && (m.kind !== "job" || m.job === m.run), "stale");
    ids.add(m.id);
    actors.add(actor);
  }
  if ("agent" in variant) {
    const selected = addressed(live, variant.agent);
    requireEvidence(selected && live.view?.agents.some(agent => same(agent, selected.agent)), "stale");
  }
  if (variant.kind === "pause" || variant.kind === "letGo") {
    requireEvidence(head.members.some(m => m.run === variant.run), "stale");
  }
  if (variant.kind === "stopTalk") {
    const [actor] = head.members;
    requireEvidence(!scope.turn && variant.session === scope.session && variant.run === head.run && head.members.length <= 1
      && (!actor || actor.run === variant.run && actor.kind === "talk" && !actor.agent.job && !actor.job && !actor.tag)
      && live.custody?.origin.talk === scope.session && live.custody.origin.run === variant.run, "stale");
  }
  if ("target" in variant && "job" in variant.target) requireEvidence(same(head.job, variant.target), "stale");
  if (variant.kind === "approval") requireEvidence(same(head.approval, variant.target), "stale");
  if (variant.kind === "retry" || variant.kind === "runOn" || variant.kind === "approval"
    || variant.kind === "cancelJob" || variant.kind === "answerJob" || variant.kind === "stopTalk") {
    const proof = live.custody;
    requireEvidence(proof && [proof.actor, proof.checkpoint, proof.origin.assignment, proof.origin.attempt].every(nonblank)
      && proof.origin.attempt === scope.path.attempt && proof.origin.session === scope.session
      && proof.origin.job === ("job" in action ? action.job : live.view?.what === "job" ? head.run : undefined)
      && same(proof.basis.scope, scope.path)
      && proof.basis.sources.length + proof.basis.contracts.length + proof.basis.reads.length <= scan, "forbidden");
    const { origin, actor } = proof;
    const member = addressed(live, actor);
    const parked = variant.kind === "stopTalk" && !head.members.length;
    requireEvidence(origin.conversation ? /^[1-9][0-9]*$/.test(origin.conversation)
      : (parked || member?.kind === "talk") && origin.talk === scope.session, "forbidden");
    requireEvidence(parked || (head.run ? member && origin.run === head.run && origin.job === member.agent.job
      : variant.kind === "cancelJob" && !member && !head.members.length), "forbidden");
    if (variant.kind === "approval") requireEvidence(variant.target.agent === actor, "forbidden");
    else if ("agent" in variant) requireEvidence(variant.agent === actor, "forbidden");
    else if (variant.kind !== "stopTalk") requireEvidence(origin.run === variant.target.job && (head.run === undefined || head.run === variant.target.job), "forbidden");
  } else requireEvidence(!live.custody, "forbidden");
  if (variant.kind === "stopTurn" || variant.kind === "stopLane" || variant.kind === "stopSession") {
    const selected = leads(live);
    requireEvidence(!head.members.some(m => m.kind === "lead" && (!control.run || m.run === control.run)
      && (!control.turn || m.tag === control.turn) && (variant.kind === "stopLane" ? m.agent.agentLane === variant.lane
        : variant.kind === "stopTurn" ? m.tag === variant.turn : "key" in variant && m.agent.key === variant.key
          && m.incarnation === variant.incarnation) && !selected.includes(m)), "forbidden");
    if (variant.kind === "stopTurn" || selected.length) requireEvidence(selected.length === 1 && head.turn
      && confirmTurn === head.turn && selected[0].tag === head.turn && head.run && nonblank(live.adapterGeneration), "forbidden");
  }
  if (action.kind === "tell") requireEvidence(live.recipient?.address === action.to, "stale");
  const choice = projection(live);
  const requested = action.kind === "answerJob" && !action.question && !action.questionRev && choice.threshold
    ? { ...action, question: choice.threshold.question, questionRev: choice.threshold.questionRev } : action;
  const planned = steerPlan(requested, choice, { ...choice.observed, op: control.op, confirmTurn });
  requireEvidence(same(planned.target, target) && same(planned.variant, variant) && same(planned.control, control), "conflict");
  return live;
}

export function steering(app: App, input: AuthorityMount, available: () => boolean, issue = input.original): SteerSource & BoardObserver {
  const board = input.live?.board;
  const valid = (call: PressRequest) => !call.signal.aborted && available() && call.user === call.auth.user
    && authenticated(app, call.auth);
  async function read(call: PressRequest, op: string) {
    requireEvidence(valid(call) && nonblank(op), "forbidden");
    const hold = await issue?.call(input, call, op);
    if (!hold || hold === "ambiguous") {
      requireEvidence(valid(call), "forbidden");
      return hold;
    }
    try {
      const original = hold.current();
      requireEvidence(valid(call) && original && original.control.op === op, "forbidden");
      const { scan, bytes } = input.limits();
      const live = observation(original, scan, bytes);
      requireEvidence(live.scope.user === call.user, "forbidden");
      return structuredClone({ original, live, witness: digest(original) });
    } finally { hold.release(); }
  }
  return {
    board(call, catalog, budget) {
      if (!board || !input.original || !valid(call) || catalog.user !== call.user || input.live?.board !== board) return;
      const cut = board(structuredClone(catalog), budget);
      if (!cut) return;
      return {
        rev: cut.rev, waitingRev: cut.waitingRev, idle: cut.idle, jobs: cut.jobs,
        current: () => valid(call) && input.live?.board === board && cut.current(),
        read: (scope, run, signal) => cut.read(structuredClone(scope), run, signal),
      };
    },
    async choice(call, action, op, press, mandate) {
      const item = await read({ ...call, selection: structuredClone({ action, press, mandate }) }, op);
      if (!item || item === "ambiguous") return item;
      const { live, witness } = item;
      requireEvidence(same(live.action, action) && same(live.mandate, mandate)
        && live.confirmTurn === press?.confirmTurn, "forbidden");
      return { ...projection(live, witness), bytes: input.limits().documentBytes };
    },
    async original(call, op) {
      const item = await read(call, op);
      if (!item) return;
      requireEvidence(item !== "ambiguous", "conflict");
      const { target, control, variant } = item.original;
      return { target, control, variant, witness: item.witness };
    },
    async mandate(user, ref, action, press) {
      const verified = await input.live?.mandate?.(user, structuredClone(ref), structuredClone(action), structuredClone(press));
      if (verified && verified.user === user && valid(verified)) return verified;
    },
  };
}

function retained(op: Operation, c: OwnerCandidate, on?: Required<RunOnChange>, command?: Operation) {
  const { facts } = op;
  if (!facts.producer || !facts.agent || !op.current()) return false;
  const approval = op.held.liveActor?.retained(c.control.op);
  if (!approval) return false;
  const { original } = approval;
  const live = observation(original, facts.limits.scan, facts.limits.bytes);
  const { scope, head } = live;
  const { control, variant } = original;
  if (variant.kind === "approval" && facts.agent.job && (!command?.current()
    || !same(command.candidate, c) || !same(command.facts.live, live))) return false;
  const intent = { space: scope.path.space, kind: "command", id: control.op, rev: control.expectedRev,
    digest: digest([scope, control, variant]) };
  const expected = { ...scope, intent };
  const member = op.held.liveActor?.member();
  if (!member || !sameScope(scope, facts.scope) || !sameScope(c.scope, expected)
    || live.store !== facts.store || live.writer !== facts.enrollment?.request.writer
    || live.custody && !same(live.custody, { actor: facts.actor, origin: facts.origin, basis: facts.basis, checkpoint: facts.checkpoint })
    || !same(c.control, control) || !same(c.variant, variant)
    || c.argsDigest !== digest({ scope: c.scope, control, variant })
    || !head.members.some(m => same(m, member)) || !same(member.agent, facts.agent) || member.run !== facts.run
    || "agent" in variant && !same(member, addressed(live, variant.agent))) return false;
  if (variant.kind === "runOn") {
    const approved = approval.on;
    if (!approved || on && !same(on, approved) || !same({ ...approved, ...variant.on }, approved)) return false;
  }
  return op.current();
}

// Only the actual producer can retain the target presented by the gate.
// Its page representation and the approval table do not carry this proof.
export function presented(op: Operation | undefined, scope: RunScope, ask: ApprovalAsk) {
  const t = ask.target;
  const actor = op?.held.liveActor;
  const m = actor?.member();
  requireEvidence(op && op.current() && op.facts.enrollment && actor && m && t
    && same(m.scope, scope) && memberScope(m, op.facts.scope) && same(m.agent, ask.agent)
    && same(op.facts.agent, m.agent) && op.facts.run === m.run && m.run === t.run
    && m.generation === t.generation && m.agent.id === t.agent && t.id === ask.id
    && ask.tool === t.tool && ask.callId === t.callId && ask.lane === t.lane && nonblank(t.rev)
    && Buffer.byteLength(encode(ask)) <= op.facts.limits.documentBytes && digest(ask.args) === t.argsDigest
    && actor.approval?.(structuredClone(t), ask.at) && op.current(), "forbidden");
  return { actor, ...structuredClone({ member: m, target: t, at: ask.at }) };
}

export function deferred(op: Operation, c: OwnerCandidate) {
  return (c.variant.kind === "retry" || c.variant.kind === "runOn") && retained(op, c);
}

// Compare the complete set pinned by the writer to the independently
// observed roots and owned descendants. An independent job never follows.
function selectedStop(live: LiveRecord, candidate: OwnerCandidate, selected: readonly LiveSelection[]) {
  const { variant, control } = candidate;
  if (variant.kind !== "stopTurn" && variant.kind !== "stopLane") return false;
  const chosen = new Set<LiveSelection>();
  const children = new Map<string, LiveSelection[]>();
  for (const m of live.head.members) {
    if (m.run === control.run && m.tag === control.turn && (variant.kind === "stopTurn"
      || "lane" in variant && (m.kind === "lead" || m.kind === "stretch") && m.agent.agentLane === variant.lane)) chosen.add(m);
    if (m.ownedBy && (m.kind === "helper" || m.kind === "stretch")) {
      const list = children.get(m.ownedBy) ?? [];
      list.push(m);
      children.set(m.ownedBy, list);
    }
  }
  for (const m of chosen) {
    if (m.kind === "job" || m.kind === "talk") return false;
    for (const child of children.get(m.id) ?? []) chosen.add(child);
  }
  return chosen.size === selected.length && same([...chosen], selected);
}

export function liveAuthority(source: AuthoritySource, current: () => Operation | undefined, key: Uint8Array,
  active: () => boolean, questions: Pick<ReturnType<typeof jobApprovals>, "allowed">) {
  // Stock seats a kept runner after capture returns to the signed Talk.
  // Only the original capture can supply the helper's separate record lease.
  // Harness keeps one hold per run. Remember the actual signed run pin,
  // independently of each runner's evidence grant and attachment lifetime.
  type RunPin = NonNullable<ReturnType<LiveAuthority["activation"]>>;
  const runs = new WeakMap<Operation, RunPin>();
  const helpers = new Map<string, {
    parent: Operation; child: Operation; runPin: RunPin; signal: AbortSignal; valid(): boolean; attached: boolean;
  }>();
  function helper(parent: Operation, run: string, agent: LiveSelection["agent"]): ReturnType<LiveAuthority["actor"]> {
    const { enrollment, limits } = parent.facts;
    const owner = parent.held.liveActor?.member();
    const runPin = runs.get(parent);
    if (!runPin || !source.tasks || !enrollment?.authorization || !owner || owner.kind !== "talk" || owner.run !== run
      || owner.agent.id !== agent.parent || !memberScope(owner, parent.facts.scope)
      || parent.children.size > limits.scan || helpers.size >= limits.scan) return;
    const actor = agent.id;
    const matches = () => [...parent.children].filter(([, child]) => child.facts.run === run && child.facts.actor === actor);
    const found = matches();
    if (found.length !== 1) return;
    const [address, child] = found[0];
    const { deliveryProof, use, scope } = child.facts;
    const pin = deliveryProof?.child;
    if (!pin || deliveryProof?.admission !== null || use.kind !== "evidence" || use.action !== "record" || use.target.kind !== "task"
      || !same(pin.parent, enrollment) || !same(pin.enrollment, child.facts.enrollment)
      || pin.enrollment.request.writer !== enrollment.request.writer || scope.generation !== owner.generation
      || scope.principal !== agent.id || same(scope.grant, parent.scope.grant) || helpers.has(scope.grant.digest)
      || !same(pin.launch.agent, agent) || pin.launch.run !== run || !pin.launch.kept || pin.launch.fork
      || pin.launch.role !== "task" || address !== digest([pin.approval.call.invocation, pin.launch.slot])) return;

    const lease = child.lease(key);
    const stop = new AbortController();
    const binding = { parent, child, runPin, signal: AbortSignal.any([runPin.signal, stop.signal]), valid, attached: false };
    helpers.set(scope.grant.digest, binding);
    function release() {
      if (helpers.get(scope.grant.digest) === binding) helpers.delete(scope.grant.digest);
      stop.abort();
      lease.release();
    }
    function valid(): boolean {
      // The captured lease checks the signed parent, writer, dispatch, child
      // issuer and the child's own grant and sources on every current check.
      try {
        if (!binding.signal.aborted && active() && runs.get(parent) === binding.runPin
          && parent.children.get(address) === child && matches().length === 1
          && lease.current() && same(owner, parent.held.liveActor?.member())) return true;
      } catch { /* Lost proof retires this attachment. */ }
      release();
      return false;
    }
    if (!valid()) return;
    return {
      member: { id: digest([owner.id, address, lease.checkpoint]), kind: "helper", ownedBy: owner.id,
        run, agent: structuredClone(agent), generation: scope.generation, scope: structuredClone(pin.launch.scope) },
      lease: { ...lease, current: valid, release },
      observe() {
        requireEvidence(!binding.attached && valid(), "stale");
        binding.attached = true;
        return release;
      },
      approved: () => false,
    };
  }

  const live: LiveAuthority = {
    activation(scope, selector) {
      if (!active()) return;
      const binding = helpers.get(scope.grant.digest);
      if (binding) {
        const { child, signal } = binding;
        if (!sameScope(scope, child.scope) || selector && (selector.kind !== "run"
          || selector.generation !== scope.generation || selector.id !== child.facts.run) || !binding.valid()) return;
        return selector ? { ...binding.runPin } : { signal, lifetime: digest([scope.grant, child.facts.checkpoint]) };
      }
      const pin = source.activation?.(scope, selector);
      if (!pin || pin.signal.aborted || !nonblank(pin.lifetime)) return;
      const parent = current();
      if (source.tasks && parent?.facts.enrollment?.authorization && selector?.kind === "run"
        && parent.facts.run === selector.id && scope.generation === selector.generation && sameScope(scope, parent.scope)) {
        const prior = runs.get(parent);
        if (!prior) runs.set(parent, { ...pin });
        else if (prior.signal !== pin.signal || prior.lifetime !== pin.lifetime) return;
      }
      return pin;
    },
    async cancelLead({ candidate, selected, lead, current: pinned }) {
      const op = current();
      const live = op?.facts.live;
      if (!op || !live || !active() || !same(op.candidate, candidate) || !sameScope(candidate.scope, op.scope)
        || !live.confirmTurn || live.confirmTurn !== lead.tag || lead.tag !== lead.scope.turn
        || lead.tag !== candidate.control.turn || lead.run !== candidate.control.run
        || !same(leads(live), [lead]) || !selectedStop(live, candidate, selected)) return;
      const valid = () => active() && op.current() && pinned() && same(op.held.head?.(), live.head) && op.current();
      if (!valid()) return;
      const cancel = op.takeStop(candidate);
      if (cancel && await cancel(valid) && valid()) return { confirmedTurn: live.confirmTurn, cancelled: true };
    },
    head() {
      const op = current();
      const original = op?.facts.live;
      if (!op?.candidate || !original || !op.current()) return;
      const head = op.held.head?.();
      if (head && head.members.length <= op.facts.limits.scan && same(head, original.head) && op.current())
        return structuredClone(head);
    },
    actor(run, agent) {
      const op = current();
      if (op && agent.parent && !agent.job && op.facts.agent?.id === agent.parent) return helper(op, run, agent);
      const proof = op?.held.liveActor;
      if (!op || !proof || !op.facts.enrollment || op.facts.use.kind !== "evidence" || op.facts.use.action !== "record"
        || !op.current() || op.facts.run !== run || !same(op.facts.agent, agent)) return;
      const member = structuredClone(proof.member());
      if (!member || member.run !== run || !same(member.agent, agent) || !memberScope(member, op.facts.scope)) return;
      const lease = op.lease(key);
      let attached = true;
      const valid = () => {
        if (attached && active() && lease.current() && same(member, proof.member())) return true;
        return attached = false;
      };
      return {
        member: structuredClone(member), lease: { ...lease, current: valid },
        observe(read) {
          requireEvidence(valid(), "stale");
          const { origin, actor, basis, checkpoint } = op.facts;
          requireEvidence(!("root" in origin), "forbidden");
          return proof.observe(async () => {
            if (!valid()) return;
            const attempt = await read();
            if (valid() && attempt && /^[0-9a-f]{64}$/.test(attempt)) return attempt;
          }, structuredClone({ origin, actor, basis, checkpoint }));
        },
        approved(candidate, on) {
          try {
            // Harness asks again on its writer immediately before committing
            // the signal. The same waiting cut must still authorize this op.
            const command = candidate.variant.kind === "approval" && member.job ? current() : undefined;
            return valid() && retained(op, candidate, on, command) && (!command || questions.allowed(command)) && valid();
          } catch { return false; }
        },
      };
    },
  };
  return {
    live,
    attaching(scope: TrustedScope) {
      const binding = helpers.get(scope.grant.digest);
      if (binding && !binding.attached && binding.parent === current() && sameScope(scope, binding.child.scope)
        && binding.valid()) return binding.child;
    },
  };
}
