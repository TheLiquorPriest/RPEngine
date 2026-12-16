// The signed Talk owns the dispatch. The helper gets only its selected
// brief. No page, assignment command or later request inherits that right.
import { isDeepStrictEqual } from "node:util";
import type { AssignmentMember, DeliveryOutbox, DeliveryPacket, Ref } from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import type { Admission, ApprovalPlan, AuthorityMount, ChildHold, ChildProof, Enrollment, Producer, RunnerHold } from "../authority";
import { registration, type OriginalTalk } from "../authority/enrollment";
import type { AssistantParent } from "../authority/original";
import { observer } from "../authority/recovery";
import { EvidenceService, type RevisionRecord } from "../evidence";
import { digest, same, type EvidenceHost } from "../evidence/scope";
import { nonblank } from "../evidence/journal";
import type { Turns } from "../lane";
import type { WorkBirth } from "../retention-creator";
import type { RetentionOwner } from "../retention-issuer";
import { fits, requireWork, WorkError } from "./authority";
import type { TaskSelection, WorkSelection } from "./issuance";
import { registerWork } from "./issuer";
import type { WorkMount } from "./mount";

type Choice = NonNullable<Awaited<ReturnType<AssistantParent["task"]>>>;
type Plan = { approval: ApprovalPlan; choice: Choice; identity: string; argsDigest: string; dispatched: boolean };
type Active = {
  parent: AssistantParent;
  enrollment: Enrollment;
  plans: Map<string, Plan>;
  children: Map<string, Child>;
};
type Child = {
  pin: ChildProof; producer: Producer; hold: ChildHold; member: AssignmentMember; supervisor: AssignmentMember;
  live(placing?: string): boolean;
  permitted?(): Promise<boolean>;
  receipt: string; selection: TaskSelection; text?: string; lost: AbortSignal; saved: boolean; provenance: EvidenceHost["provenance"];
};
export interface TaskIssuer {
  hold: AuthorityMount["hold"];
  runner(runner: RunnerHold, producer: Producer, enrollment: Enrollment): RunnerHold;
  connect(outbox: DeliveryOutbox): void;
  saved(pin: ChildProof): boolean;
  inspect(facts: Admission): boolean;
  permitted(facts: Admission): Promise<boolean>;
  settle(auth: CallAuth, scope: Admission["scope"], store: string, signal: AbortSignal): Promise<void>;
  deliver(auth: CallAuth, pin: ChildProof, packet: DeliveryPacket, path: string, signal: AbortSignal): Promise<void>;
}

type Work = AuthorityMount["work"];
type Installed = { work: Work; observeParent(parent: AssistantParent): void };
const registrations = new WeakMap<Work, (service: Installed) => void>();

// One explicit installation per composed service. Existing callers that
// provide other work ports keep their own policy and enrollment.
export function assistantWork() {
  let installed: Installed | undefined;
  const work: Work = (...args) => {
    requireWork(installed, "unavailable");
    return installed.work(...args);
  };
  registrations.set(work, service => {
    requireWork(!installed, "conflict");
    installed = service;
  });
  return Object.assign(work, { observeParent(parent: AssistantParent) {
    requireWork(installed, "unavailable");
    installed.observeParent(parent);
  } });
}

export function installAssistantWork(work: Work, app: App, owner: RetentionOwner, birth: WorkBirth,
  lane: () => Turns | undefined): AuthorityMount["installTasks"] {
  const register = registrations.get(work);
  if (!register) return;
  return (mount, cursorKey, page) => {
    const { limits } = mount;
    requireWork(app.config.lumiverse.user && mount.taskProvenance && owner.continuity, "unavailable");
    const user = app.config.lumiverse.user;
    const taskProvenance = mount.taskProvenance;
    const continuity = owner.continuity.bind(owner);
    const parents = new Map<string, AssistantParent>();
    const active = new Map<string, Active>();
    const children = new Map<string, Child>();
    let deliveries: DeliveryOutbox | undefined;
    function observeParent(parent: AssistantParent) {
      const held = parent.current();
      requireWork(held && !parent.lost.aborted && held.original.request.scope.chat &&
        !parents.has(held.producer.run) && parents.size < limits().scan);
      const { run } = held.producer;
      parents.set(run, parent);
      parent.lost.addEventListener("abort", () => {
        parents.delete(run);
        const session = active.get(run);
        if (session) for (const child of session.children.values()) children.delete(child.producer.checkpoint);
        active.delete(run);
      }, { once: true });
    }
    function runner(runner: RunnerHold, producer: Producer, enrollment: Enrollment): RunnerHold {
      const parent = parents.get(producer.run);
      if (!parent) return runner;
      const signed = parent.current();
      requireWork(signed && same(producer, signed.producer) && enrollment.authorization === signed.authorization &&
        same(enrollment.request, signed.original.request) && !active.has(producer.run));
      const session: Active = { parent, enrollment: structuredClone(enrollment), plans: new Map(), children: new Map() };
      active.set(producer.run, session);
      const { plans } = session;
      return {
        ...runner,
        async prepareTask(call, stamp, dispatch, live, proof) {
          const { call: observedCall, identity, argsDigest } = proof;
          if (!live() || stamp !== producer.checkpoint || !nonblank(observedCall) || !same(parent.current(), signed)) return false;
          const choice = await parent.task(call, stamp);
          if (!choice || !live() || !same(parent.current(), signed) || choice.digest !== digest(call) ||
            choice.op !== call.op || choice.invocation !== call.invocation) return false;
          const approval = { call, task: { call: observedCall }, plan: { approvals: [signed.original.policy], units: [] } };
          const prior = plans.get(call.invocation);
          if (!prior) {
            if (dispatch || plans.size >= limits().scan || [...plans.values()].some(p => p.approval.call.op === call.op)) return false;
            plans.set(call.invocation, { approval: structuredClone(approval), choice, identity, argsDigest, dispatched: false });
          } else {
            if (identity !== prior.identity || argsDigest !== prior.argsDigest || !same(approval, prior.approval) ||
              !same(choice, prior.choice) || prior.dispatched && !dispatch) return false;
            if (dispatch) prior.dispatched = true;
          }
          return live();
        },
        approved(db, call) {
          if (call.name !== "task") return runner.approved?.(db, call);
          const plan = plans.get(call.invocation);
          if (db === app.db && plan && same(plan.approval.call, call) && !parent.lost.aborted && active.get(producer.run) === session)
            return structuredClone(plan.approval);
        },
        child(db, invocation, slot, ids) {
          const child = session.children.get(digest([invocation, slot]));
          if (!child || !child.hold.current(db)) return;
          const { parent, task, conversation } = child.pin.launch;
          if (same(ids, { parent, task, conversation })) return child.hold;
        },
      };
    }

    // The signed dispatch commits to this exact, still-issued page row.
    // An old page credential is neither loaded nor replayed on a new lease.
    function issued(run: string) {
      return app.db.query<{ original: string; seal: string }, [string, string, number]>(
        `SELECT original,seal FROM talk_authorization WHERE user=? AND run=? AND state='issued'
          AND binding IS NULL AND invocation IS NULL AND op IS NULL AND octet_length(original)+octet_length(seal)<=?`)
        .get(user, run, limits().bytes);
    }
    function current(producer: Producer) {
      const found = children.get(producer.checkpoint);
      if (found && !found.lost.aborted && same(found.producer, producer)) return found;
    }
    function selected(pin: ChildProof) {
      const child = children.get(pin.enrollment.checkpoint);
      if (child?.saved && same(child.pin, pin) && child.hold.current(app.db)) return child;
    }

    // Live capture and settlement derive the same three child grants.
    // Only live capture supplies arguments and a source material reader.
    function bindChild(binding: {
      enrollment: Enrollment; producer: Producer; launch: ChildProof["launch"]; approval: ApprovalPlan;
      supervisorScope: Admission["scope"]; receipt: string; selection: TaskSelection;
      cut: string; lost: AbortSignal; live: Child["live"];
    }) {
      const { enrollment, producer, launch, approval, supervisorScope, receipt, selection, cut, lost, live } = binding;
      const { source, expires, inputDigest } = selection;
      const { agent, conversation, run } = launch;
      const { scope, writer, store } = enrollment.request;
      requireWork(enrollment.authorization && continuity(writer, store) === cut);
      const stamp = birth.seal(store, ["dispatch", cut, enrollment.authorization, selection.declaration,
        producer, receipt, selection.plan, launch]);
      requireWork(stamp);
      const { chat, session: root, path, generation } = scope;
      const grant = (kind: string): Ref => ({ kind, space: path.space, id: stamp, rev: producer.checkpoint,
        digest: digest([stamp, kind]) });
      const childScope = { ...scope, principal: agent.id, grant: grant("task-producer") };
      const childProducer = { ...producer, submission: digest([stamp, "submission"]), checkpoint: digest([stamp, "checkpoint"]) };
      const own: Enrollment = {
        request: { ...enrollment.request, inputDigest, scope: childScope, agent },
        origin: { assignment: stamp, attempt: producer.attempt, session: root, run, conversation: String(conversation) },
        submission: childProducer.submission, checkpoint: childProducer.checkpoint,
        basis: { ...enrollment.basis, sources: [source] },
        record: { role: launch.role, session: launch.session, parts: [], withdrawn: [] },
      };
      const pin: ChildProof = { launch, approval, parent: enrollment, enrollment: own };
      const common = { parent: launch.parent, supervisor: supervisorScope, run, peer: false, owed: false,
        expires,
        limits: { lifetime: "scoped" as const, rightsLimit: [], budgetLimit: { calls: 1 } } };
      const member: AssignmentMember = { ...common, scope: { ...childScope, session: launch.session, grant: grant("task-executor") },
        agent, conversation, node: agent.id, key: agent.id, custody: grant("task-custody") };
      const supervisor: AssignmentMember = { ...common, scope: supervisorScope, conversation: launch.parent,
        node: supervisorScope.principal, key: digest([producer, launch.parent]), custody: grant("task-parent") };
      const proofs = [childScope.grant, member.scope.grant, member.custody, supervisor.scope.grant, supervisor.custody];
      const provenance = taskProvenance((db, who) => {
        if (db === app.db && same(who, childScope) && !lost.aborted &&
          continuity(writer, store) === cut) return { complete: true, sources: [{ chat, kind: "scope" }],
          peers: [{ store, generation, session: root, chat }] };
      });
      const hold: ChildHold = {
        current: db => db === app.db && live() ? pin : undefined,
        visible: (db, who, to, ref) => db === app.db && to === agent.id && same(childScope, who) &&
          (same(ref, source) || proofs.some(p => same(p, ref))) && !lost.aborted,
        external: (db, ref) => db === app.db && proofs.some(p => same(p, ref)) && !lost.aborted ? "current" : "unknown",
      };
      return { pin, live, producer: childProducer, hold, member, supervisor, lost, provenance, receipt, selection };
    }

    const source: WorkMount = {
      inventory: mount.inventory, seat: mount.seat, limits, cursorKey,
      lane() {
        const authority = lane()?.authority;
        requireWork(authority, "unavailable");
        return authority;
      },
      harness() {
        const work = lane()?.harness.work;
        requireWork(work, "unavailable");
        return { work };
      },
      file(seat) {
        const writer = mount.seat(seat);
        const live = writer?.current();
        const file = live && birth.file(live.store);
        if (live && file && isDeepStrictEqual(writer?.current(), live)) return { ...live, ...file };
      },
      async enrollTask(operation, launch) {
        const { facts, evidence } = operation;
        const { producer, scope, store, enrollment } = facts;
        const session = active.get(launch.run);
        const signed = session?.parent.current();
        requireWork(signed && session && enrollment && producer && same(signed.producer, producer) &&
          same(enrollment, session.enrollment) && facts.actor === signed.supervisor.principal && operation.current());
        const invocation = digest([scope, launch.parent, launch.task]);
        const plan = session.plans.get(invocation);
        const { slot, agent, conversation, run } = launch;
        const choice = plan?.choice.slots[slot];
        const dispatch = plan && operation.dispatched?.(plan.approval.call.op);
        const address = digest([invocation, slot]);
        requireWork(plan?.dispatched && choice && choice.slot === slot && plan.approval.task?.call === launch.call &&
          dispatch && same(dispatch.approval, plan.approval) && !session.children.has(address) &&
          session.children.size < limits().scan && launch.kept && !launch.fork && launch.role === "task" &&
          launch.session !== scope.session && nonblank(launch.session) && agent.parent === facts.actor &&
          agent.definition === choice.definition && nonblank(agent.id) && agent.id !== facts.actor && agent.id !== scope.principal &&
          !agent.job && [conversation, launch.parent, launch.task].every(id => Number.isSafeInteger(id) && id > 0) &&
          launch.parent !== conversation && same(launch.scope, { user: scope.user, chat: scope.chat, session: scope.session }));
        const again = await session.parent.task(plan.approval.call, producer.checkpoint);
        requireWork(same(again, plan.choice) && operation.current() && same(session.parent.current(), signed));
        const { args } = plan.approval.call;
        const piece = args && typeof args === "object" && !Array.isArray(args) && Array.isArray(args.pieces) && args.pieces[slot];
        requireWork(piece && typeof piece === "object" && !Array.isArray(piece) && nonblank(piece.brief) &&
          choice.inputDigest === digest(piece));
        const { material } = choice;
        const original = issued(run);
        requireWork(original);
        const expires = evidence.host.now() + app.config.auth.webSessionMinutes * 60_000;
        const live = (placing?: string) => !session.parent.lost.aborted && evidence.host.now() < expires &&
          active.get(run) === session && session.plans.get(invocation) === plan && plan.dispatched &&
          isDeepStrictEqual(session.parent.current(placing), signed);
        const bound = bindChild({ enrollment, producer, launch, approval: plan.approval, supervisorScope: signed.supervisor,
          receipt: dispatch.receipt, cut: signed.continuity, lost: session.parent.lost, live,
          selection: { original: digest(original), declaration: signed.declaration, supervisor: signed.supervisor.grant.digest,
            agent: agent.id, inputDigest: choice.inputDigest, source: material.source, expires,
            plan: digest([plan.identity, plan.argsDigest, plan.choice]), approval: digest(plan.approval) } });
        const { hold, pin, producer: childProducer, provenance } = bound;
        const childScope = pin.enrollment.request.scope;
        hold.saved = db => {
          const child = session.children.get(address);
          requireWork(db === app.db && child && child.pin === pin && live());
          child.saved = true;
        };
        const row: RevisionRecord = { type: "input", author: facts.actor, producer: enrollment.origin, audience: [agent.id],
          fields: [], origin: material.source.id, material, basis: enrollment.basis };
        await app.writes.run(db => {
          requireWork(operation.current() && live() && !session.children.has(address) && !children.has(childProducer.checkpoint));
          const personal = new EvidenceService({ ...evidence.host, scope: childScope, recipient: agent.id,
            visible: hold.visible, external: hold.external, provenance,
            authorize: (d, who, action) => d === db && same(who, childScope) && action !== "recover" && live(),
            attest: (d, item) => d === db && same(row, item) && live() });
          personal.append(db, row, null);
          requireWork(operation.current() && live());
        });
        requireWork(live() && same(original, issued(run)));
        const child = { ...bound, saved: false, text: piece.brief };
        session.children.set(address, child);
        children.set(childProducer.checkpoint, child);
      },
      enrollment(producer, id, by) {
        const child = current(producer);
        if (!by && child?.saved) return id === child.member.node ? child.member : id === child.supervisor.node ? child.supervisor : undefined;
      },
      member(producer, id) {
        const child = current(producer);
        const route = source.enrollment(producer, id);
        if (route && child) return { recipient: id, generation: route.scope.generation, agent: route.agent,
          grant: route === child.member ? child.pin.enrollment.request.scope.grant : route.scope.grant };
      },
      material(producer, recipient, refs, bytes) {
        const child = current(producer);
        if (child?.text && child.member.node === recipient && same(refs, child.pin.enrollment.basis.sources) &&
          fits(child.text, bytes)) return [{ name: refs[0].id, text: child.text }];
      },
      // This mount grants only the private Task. General Work commands,
      // page inspection and sponsored executions require their own issuer.
      page: () => undefined, record: () => undefined, scheduled: () => undefined, secondary: () => undefined,
      invocation: () => undefined, observation: () => undefined, target: () => undefined, result: () => undefined,
      disclosure: () => undefined, memo: () => undefined, changed: () => undefined,
    };
    const mounted = registerWork(app, source, mount, {
      seal: birth.seal, continuity,
      selection(pin) {
        const child = children.get(pin.enrollment.checkpoint);
        requireWork(child && same(pin, child.pin) && child.live());
        return child.selection;
      },
      // registerWork brackets every comparison with this same lease
      // and signed cut. Never resolve another seat for a comparison.
      compare: (_seat, _writer, query, held) => held.work?.(query) ?? "unknown",
      original(db, seat, writer, dispatch, receipt) {
        const child = current(dispatch.runner);
        if (db !== app.db || !child?.saved || child.receipt !== receipt || !child.hold.current(db)) return;
        const { pin, lost, hold, provenance } = child;
        const { parent, enrollment, approval } = pin;
        const { scope } = parent.request;
        if (parent.request.writer !== writer || !same(seat, { user: scope.user, chat: scope.chat, session: scope.session }) ||
          approval.call.invocation !== dispatch.invocation || approval.call.op !== dispatch.op) return;
        return {
          current: child.live, lost, release() {}, incarnation: parent.authorization!,
          enrolled(d, p) {
            if (d === db && !lost.aborted) return same(dispatch.lead, p) ? parent : same(dispatch.runner, p) ? enrollment : undefined;
          },
          approval: (d, op) => d === db && !lost.aborted && op.invocation === dispatch.invocation &&
            op.op === dispatch.op ? approval : undefined,
          visible: hold.visible, external: hold.external, provenance,
          intake(d, event) {
            requireWork(d === db && d.inTransaction && same(event.work, enrollment.origin) &&
              same(event.audience, [child.member.node]) && selected(pin) === child);
          },
          continued: () => undefined, grant: () => undefined,
        };
      },
      outbox() { requireWork(deliveries); return deliveries; },
      evidence() { const api = lane()?.harness.evidence; requireWork(api); return api; },
    });
    const settling = new Set<string>();
    // This opening cannot acquire another previous writer. Remember only
    // progress through its launch keys, never a positive authorization.
    const visited = new Map<string, string | null>();
    async function settle(auth: CallAuth, requested: Admission["scope"], key: WorkSelection, signal: AbortSignal,
      budget: { remaining: number }) {
      const { user, chat, session, store, invocation, slot } = key;
      const held = page(auth, requested, store, signal);
      const turns = lane();
      if (!turns || !held || !chat) return;
      const { dispatch, receipt, selection, previous, writer, launch: initial, placements } = mounted.journal.select(auth, key);
      if (!selection || placements.length || writer !== held.writer || previous === digest(writer)) return;
      const { lead, runner, call, task, parent, conversation, op } = dispatch;
      const { run } = lead;
      const row = issued(run);
      const account = owner.current();
      const cut = continuity(writer, store);
      if (!account || !cut || !row || digest(row) !== selection.original) return;
      const { original, registryDigest, checkpoint, authorization }: {
        original: OriginalTalk; registryDigest: string; checkpoint: string; authorization: string;
      } = JSON.parse(row.original);
      const { request, origin, record, policy, basis, submission } = original;
      const { scope, agent } = request;
      if (digest(request.writer) !== previous || !same(scope, held.scope) || request.store !== store ||
        request.root !== session || request.run !== run || original.account.revision === account.revision ||
        !same(original.account, { ...account, revision: original.account.revision }) ||
        original.reads.length || original.projection || original.registry !== mount.registry().rev ||
        invocation !== digest([scope, parent, task]) || origin.talk !== session || agent.id === scope.principal ||
        agent.id === selection.agent || scope.principal === selection.agent || selection.source.rev !== checkpoint ||
        selection.source.space !== scope.path.space || selection.source.kind !== "task-brief") return;
      const producer = { ...lead, checkpoint };
      const supervisor = { ...scope, principal: agent.id, grant: { space: scope.path.space, kind: "talk-supervisor",
        id: submission, rev: checkpoint, digest: selection.supervisor } };
      const launch: ChildProof["launch"] = { scope: { user, chat, session }, run, parent, call, task, slot,
        agent: { id: selection.agent, definition: agent.definition, parent: agent.id }, session: dispatch.session,
        role: "task", conversation, kept: true, fork: false };
      const enrollment = { request: { ...request, writer }, origin, basis, submission, authorization,
        checkpoint: original.checkpoint, record: { ...record, proofs: [...record.proofs ?? [], policy] } };
      const settlement = { approval: selection.approval, duplicate: true };
      const approval: ApprovalPlan = { call: { name: "task", from: "rph", tier: "read", args: null, op, invocation },
        task: { call, settlement }, plan: { approvals: [policy], units: [] } };
      const stop = new AbortController();
      const lost = AbortSignal.any([signal, app.builds.stopping, stop.signal]);
      const live = (placing?: string) => !lost.aborted && lane() === turns && held.live(placing) &&
        turns.env.clock.now() < selection.expires && same(account, owner.current()) && continuity(writer, store) === cut &&
        registryDigest === digest(mount.registry()) && same(row, issued(run));
      const allowed = async () => {
        if (!live()) return false;
        let declaration: string | undefined;
        const stamp = await registration(turns, original, limits(), value => { declaration = value; });
        return !!stamp && selection.declaration === declaration && digest([original, stamp]) === authorization && live();
      };
      if (!await allowed()) return;
      const bound = bindChild({ enrollment, producer, launch, approval, supervisorScope: supervisor,
        receipt, selection, cut, lost, live });
      const { pin, member } = bound;
      if (!same(bound.producer, runner) || children.has(runner.checkpoint) || children.size >= limits().scan) return;
      const saved = { issuer: account.scope, member, task: initial.task };
      mounted.journal.delivery(app.db, pin, saved, undefined, undefined, bound.supervisor);
      children.set(runner.checkpoint, { ...bound, saved: true, permitted: allowed });
      try {
        const read = mounted.resume(auth, key, lost);
        let input: number | undefined;
        while (budget.remaining-- > 0) {
          const head = await read.pending();
          if (!head) return true;
          if (input !== undefined && head.input !== input || !same(head.event.work, pin.enrollment.origin) ||
            head.delivery.recipient !== member.node || !same(head.delivery.source, selection.source)) return;
          // Only a signed event, matching inbox, link and retained stage
          // can unlock the rest of this completed input. A historical
          // admission cannot start the child or publish an orphan head.
          if (settlement.duplicate) mounted.journal.delivery(app.db, pin, saved, undefined, head,
            bound.supervisor, undefined, true);
          if (await read.flush() !== 1) return;
          settlement.duplicate = false;
          input = head.input;
        }
      } finally {
        stop.abort();
        children.delete(runner.checkpoint);
      }
    }

    register({ work: mounted.work, observeParent });
    return {
      hold: mounted.hold, runner,
      async permitted({ producer, deliveryProof }) {
        const child = producer && current(producer);
        return !!child?.permitted && same(child.pin, deliveryProof?.child) && await child.permitted();
      },
      async settle(auth, scope, store, signal) {
        const { user, chat, session } = scope;
        const { scan } = limits();
        const after = visited.get(session);
        if (!chat || after === null || settling.has(session) || settling.size >= scan) return;
        settling.add(session);
        try {
          const { result, more } = mounted.journal.candidates(auth, { user, chat, session, store }, after ?? "");
          const budget = { remaining: scan };
          for (const { key, run, entry } of result) {
            if (signal.aborted || budget.remaining <= 0) return;
            if (issued(run) && !active.has(run) && !await settle(auth, scope, key, signal, budget)) return;
            visited.set(session, entry);
          }
          if (!more) visited.set(session, null);
        } catch (error) {
          // A retired cut or withdrawn dispatch cannot settle. It also
          // cannot revoke the page's independent history authorization.
          if (!(error instanceof WorkError)) throw error;
        } finally {
          settling.delete(session);
          if (visited.size > scan) for (const key of visited.keys()) { visited.delete(key); break; }
        }
      },
      connect(outbox) { requireWork(!deliveries); deliveries = outbox; },
      saved: pin => !!selected(pin),
      inspect({ deliveryProof, use, producer, actor, scope }) {
        const pin = deliveryProof?.child;
        const child = pin && producer && current(producer);
        if (!child?.saved || !isDeepStrictEqual(pin, child.pin) || actor !== child.member.node ||
          !same(scope, child.pin.enrollment.request.scope) || use.kind !== "evidence" ||
          deliveryProof?.admission || !mounted.journal.active(app.db, child.pin)) return false;
        const launch = deliveryProof?.launch;
        // The registered operation checks both the launch and the exact
        // packet on this writer at each checkpoint. Before the generation
        // is known the original child can only inspect its own outbox.
        if (!launch) return use.action === "coverage" && !deliveryProof?.packet && child.live();
        return isDeepStrictEqual(launch.member, child.member) && (use.action === "coverage" ||
          use.action === "publish" && deliveryProof?.packet?.task === launch.task);
      },
      async deliver(auth, pin, packet, path, signal) {
        const { user, chat, session, grant } = pin.parent.request.scope;
        const { writer, store } = pin.parent.request;
        const seat = { user, chat, session };
        const child = selected(pin);
        const issuer = mount.inventory(user).scope;
        const held = mount.seat(seat);
        requireWork(child && held && !same(issuer.grant, grant));
        const watch = observer(seat, held, () => !signal.aborted && selected(pin) === child && held.current()?.writer === writer);
        const { task, input } = packet;
        const check = () => watch?.work?.({ kind: "launch", child: pin.launch, task, input }) === "completed" &&
          watch.work({ kind: "delivery", scope: pin.enrollment.request.scope, packet }) === "completed";
        requireWork(check() && packet.delivery.recipient === child.member.node && same(packet.event.work, pin.enrollment.origin));
        await app.writes.run(db => {
          requireWork(check());
          mounted.journal.delivery(db, pin, { issuer, member: child.member, task }, undefined, undefined, child.supervisor, path);
          requireWork(check());
        });
        const read = mounted.resume(auth, { ...seat, store, generationTask: task,
          invocation: pin.approval.call.invocation, slot: pin.launch.slot }, signal);
        for (let remaining = limits().scan; remaining > 0; remaining--) {
          const head = await read.pending();
          if (!head) return;
          requireWork(head.task === task && head.input === input && selected(pin) === child);
          try {
            requireWork(await read.flush() === 1);
          } catch (error) {
            // A failed return after intake can be retried once. A signed
            // event receipt and the same pending head must both survive.
            if (signal.aborted || selected(pin) !== child) throw error;
            mounted.journal.delivery(app.db, pin, { issuer, member: child.member, task }, undefined, head,
              child.supervisor, undefined, true);
            if (!same(await read.pending(), head)) throw error;
            requireWork(await read.flush() === 1);
          }
        }
        requireWork(false, "unavailable");
      },
    };
  };
}
