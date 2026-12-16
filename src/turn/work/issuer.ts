// A reopened writer may read and acknowledge the original outbox. Nothing
// here grants a new execution, tool dispatch, supervisor press or assignment.
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import type { Database } from "bun:sqlite";
import type {
  AssignmentChild, AssignmentLocator, AssignmentMember, DeliveryOutbox, DeliveryPacket, Harness,
  TrustedRunScope, WorkRef,
} from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import type { Admission, ApprovalPlan, AuthorityMount, ChildHold, ChildPlacement, ChildProof, Enrollment, Held, Producer, SeatOwner, TaskKey } from "../authority";
import { authenticated } from "../authority/owner";
import { placedEnrollment } from "../authority/producer";
import { digest, same } from "../evidence/scope";
import { physical } from "./assignments";
import { fits, requireWork } from "./authority";
import { workJournal, type Dispatch, type IssuedTask, type WorkSeal, type WorkSelection } from "./issuance";
import { mountWork, type HistoricalWork, type WorkMount, type WorkRecord } from "./mount";

type Comparison =
  | { kind: "task"; key: TaskKey & { kind: "generation" | "reporter" } }
  | { kind: "launch"; child: AssignmentChild; task: number; input?: number }
  | { kind: "placement"; locator: AssignmentLocator; member: AssignmentMember; work: WorkRef; previous?: AssignmentLocator }
  | { kind: "delivery"; scope: TrustedRunScope; packet: DeliveryPacket };

export interface WorkService extends WorkSeal {
  // Resolve the signed parent dispatch at today's lease. The original policy
  // and roster are live inputs, independent of any presented producer.
  original(db: Database, seat: SeatOwner, writer: string, dispatch: IssuedTask, receipt: string): {
    enrolled(db: Database, producer: Producer): Enrollment | undefined;
    approval(db: Database, operation: Pick<Dispatch, "op" | "invocation">): ApprovalPlan | undefined;
    visible: ChildHold["visible"];
    external: ChildHold["external"];
    continued(db: Database, locator: AssignmentLocator, operation: Pick<Dispatch, "op" | "invocation">): ApprovalPlan | undefined;
    grant(db: Database, locator: AssignmentLocator): WorkRecord["grant"] | undefined;
    provenance: Held["provenance"];
    intake: Held["intake"];
    incarnation: string;
    lost: AbortSignal;
    current(): boolean;
    release(): void;
  } | undefined;
  compare(seat: SeatOwner, writer: string, query: Comparison): "live" | "completed" | "unknown";
  outbox(): DeliveryOutbox;
  evidence(): NonNullable<Harness["evidence"]>;
}

type Original = NonNullable<ReturnType<WorkService["original"]>>;

function originalTask(db: Database, source: Original, dispatch: IssuedTask): ChildProof | undefined {
  const { lead, runner, parent, task, conversation, invocation, op, session, slot, call } = dispatch;
  const approval = source.approval(db, { invocation, op });
  const enrolled = source.enrolled(db, { ...lead });
  const enrollment = source.enrolled(db, { ...runner });
  if (!enrolled || !enrollment || !approval || approval.task?.call !== call || approval.call.invocation !== invocation ||
    approval.call.op !== op || enrolled.request.scope.turn || enrolled.request.agent.job) return;
  const { scope, run } = enrolled.request;
  return {
    parent: enrolled, enrollment, approval,
    launch: { scope: { user: scope.user, chat: scope.chat, session: scope.session }, run, parent, task, conversation,
      session, slot, call, agent: enrollment.request.agent, kept: true, fork: false, role: "task" },
  };
}

type Session = { producer: Producer; held: Held; history: HistoricalWork; active: boolean; used: boolean };

export function registerWork(app: App, source: WorkMount, authority: Pick<AuthorityMount, "hold" | "registry">,
  service: WorkService) {
  const origin = new AsyncLocalStorage<Session>();
  const journal = workJournal(app, source, service);
  const mounted = mountWork(app, source, {
    journal,
    historical(facts) {
      const session = origin.getStore();
      if (!session) return;
      requireWork(session.active && session.used && !!facts.deliveryProof?.child && same(facts.producer, session.producer));
      return session.history;
    },
  });
  const hold: AuthorityMount["hold"] = async (query, signal) => {
    const session = origin.getStore();
    if (!session) return authority.hold(query, signal);
    if (!session.active || session.used || signal.aborted || query.kind !== "producer" ||
      !same(query.producer, session.producer)) return;
    session.used = true;
    return session.held;
  };

  async function run<T>(auth: CallAuth, key: WorkSelection, signal: AbortSignal, packet: DeliveryPacket | undefined,
    read: (scope: TrustedRunScope, work: WorkRef, actor: string) => Promise<T>) {
    const { db } = app;
    const limits = source.limits();
    requireWork(!signal.aborted && !origin.getStore() && fits(key, limits.inputBytes));
    const { user, chat, session, store, generationTask } = key;
    const seat = { user, chat, session };
    const { dispatch, writer, receipt, launch: initial, placements: issued } = journal.select(auth, key);
    const file = physical(source, seat);
    requireWork(file && file.writer === writer && file.store === store);
    const cut = service.continuity(writer, store);
    requireWork(cut);
    const original = service.original(db, { ...seat }, writer, structuredClone(dispatch), receipt);
    requireWork(original);
    try {
      const { lost, incarnation } = original;
      const pin = structuredClone(originalTask(db, original, dispatch));
      requireWork(pin && fits(pin, limits.documentBytes) &&
        pin.parent.origin.talk === session && pin.approval.call.op === dispatch.op &&
        !lost.aborted && original.current());
      const { enrollment: own, launch, parent } = pin;
      const { scope, agent, run, root } = own.request;
      const { id: actor } = agent;
      const { basis, checkpoint, submission, origin: work } = own;
      const producer = { store, run, attempt: work.attempt, checkpoint, submission };
      const member = structuredClone(source.enrollment(producer, actor));
      requireWork(member && fits(member, limits.inputBytes));
      const issuer = structuredClone(source.inventory(user).scope);
      const saved = { issuer, member, task: initial.task };
      requireWork(digest(saved) === initial.proof);
      const sponsor = { store, run, attempt: parent.origin.attempt, checkpoint: parent.checkpoint, submission: parent.submission };
      const entries = new Map<number, ChildPlacement>();
      const grants = new Map<number, NonNullable<WorkRecord["grant"]>>();
      let remaining = limits.documentBytes;
      for (const [i, entry] of issued.entries()) {
        const { work, proofs, locator, continuation } = entry;
        const { input, submission, generationTask, task } = locator;
        requireWork(input && submission && generationTask && !entries.has(generationTask));
        const previous = issued[i + 1]?.locator;
        const continued = continuation && previous && original.continued(db, structuredClone(previous), { ...continuation });
        requireWork(!continuation || continued && continued.call.invocation === continuation.invocation &&
          continued.call.op === continuation.op);
        const grant = original.grant(db, structuredClone(locator));
        requireWork(grant && (remaining -= Buffer.byteLength(JSON.stringify([grant, continued]))) >= 0);
        grants.set(generationTask, structuredClone(grant));
        entries.set(generationTask, { proofs, previous, continued, admission: {
          issuer, member, writer, work, locator, sponsor, original: parent.origin, grantDigest: digest(grant),
          reporter: { kind: "reporter", task, conversation: entry.reporter },
          placement: { executor: actor, submission, conversation: member.conversation,
            generation: scope.generation, input, generationTask },
        } });
      }
      const placements = entries.size ? [...entries.values()] : undefined;
      const admission = placements?.[0].admission ?? null;
      requireWork((admission?.locator.generationTask ?? initial.task) === generationTask);
      const enrollment = admission && placements ? placedEnrollment(own, admission, placements, limits.scan) : own;
      const deliveryProof = { child: pin, launch: saved, admission, placements, packet };
      const event = packet?.event;
      const use: Admission["use"] = event ? { kind: "evidence", action: "publish", target: {
        space: scope.path.space, kind: "delivery", id: event.id, rev: event.rev, digest: digest(event), part: digest(packet) } }
        : { kind: "evidence", action: "coverage", target: { space: scope.path.space, kind: "coverage", id: actor,
          rev: scope.generation, digest: digest(["coverage", actor, [work, actor, null]]) } };
      const facts: Admission = { scope, agent, actor, recipient: actor, root, store, run, producer, origin: work,
        checkpoint, enrollment, basis, limits, registry: authority.registry(), incarnation, deliveryProof, use,
        eventDigest: event && digest(event) };
      requireWork(fits(facts, limits.documentBytes));
      const binding = { scope, session, store, incarnation, reader: actor, seat: { kind: "talk" } as const, origin: parent.origin };
      const queue = { writer, generation: scope.generation };
      const record: WorkRecord = { binding, producer, actor, agent, root, enrollment, deliveryProof, use, deliveryStore: store,
        caller: { node: member.node, tool: launch.task }, grant: null, permit: null,
        queue: { ...queue, task: { kind: "generation", task: generationTask, conversation: member.conversation } },
        publication: packet ? { event: packet.event, delivery: packet.delivery } : null };
      const tasks = new Map<number, { record: WorkRecord; locator: AssignmentLocator }>();
      const checks: Comparison[] = [{ kind: "launch", child: launch, task: saved.task, input: !admission ? packet?.input : undefined }];
      if (packet) checks.push({ kind: "delivery", scope, packet });
      for (const [i, item] of (placements ?? []).entries()) {
        const { admission: proof, previous } = item;
        const { locator, reporter, work } = proof;
        const { generationTask, submission, checkpoint } = locator;
        const grant = generationTask && grants.get(generationTask);
        const { target } = issued[i];
        requireWork(grant && submission && generationTask && target.id === actor);
        // The signed comparison ignores only the replaced writer. Bind this
        // opening's internal comparison to the newly checked holder as well.
        checks.push({ kind: "placement", locator, member, work, previous });
        const placed: Producer = { store, run, attempt: producer.attempt, submission, checkpoint, generationTask, phase: "admit" };
        tasks.set(generationTask, { locator, record: {
          binding: { ...binding, scope: member.scope }, producer: placed, actor, agent, root, assignment: proof,
          use: { kind: "work", action: "admit", target: { ...target, digest: digest(item) } },
          caller: { node: member.node }, queue: { ...queue, task: reporter }, grant,
          permit: null, deliveryStore: null, publication: null,
        } });
      }
      const lease = () => {
        const now = source.seat(seat)?.current();
        return !!now && now.writer === writer && now.store === store && now.user === user &&
          now.generation === queue.generation && now.session === session && Object.hasOwn(now, "chat") && now.chat === chat &&
          service.continuity(writer, store) === cut && !lost.aborted && !signal.aborted && original.current();
      };
      const matches = (query: Comparison) => {
        if (!lease()) return false;
        const state = service.compare({ ...seat }, writer, structuredClone(query));
        return (state === "live" || state === "completed") && lease();
      };
      const identity = (p: Producer, who: string, current: TrustedRunScope, agent?: AssignmentMember["agent"]) => {
        const live = source.member(p, who);
        return live && live.recipient === who && live.generation === current.generation &&
          isDeepStrictEqual(live.agent, agent) && isDeepStrictEqual(live.grant, current.grant);
      };
      const supervisor = member.supervisor.principal;
      const rootMember = supervisor !== issuer.principal ? structuredClone(source.enrollment(producer, supervisor)) : undefined;
      const valid = () => authenticated(app, auth) && journal.active(db, pin) && checks.every(matches) &&
        !!identity(producer, actor, scope, agent) && (supervisor === issuer.principal ||
          !!rootMember && isDeepStrictEqual(source.enrollment(producer, supervisor), rootMember) &&
          !!identity(producer, supervisor, member.supervisor, rootMember.agent)) &&
        [...tasks.values()].every(({ record, locator }) => identity(record.producer, actor, member.scope, member.agent) &&
          isDeepStrictEqual(source.enrollment(record.producer, actor), member) &&
          isDeepStrictEqual(record.grant, original.grant(db, structuredClone(locator))));
      const history: HistoricalWork = {
        scheduled(locator) {
          const t = locator.generationTask && tasks.get(locator.generationTask);
          if (t && same(t.locator, locator)) return t.record.producer;
        },
        record(p) {
          const selected = same(p, producer) ? record : p.generationTask && tasks.get(p.generationTask)?.record;
          if (selected && same(selected.producer, p)) return { record: selected, lost };
        },
        observation(p, store, position, id) {
          if (packet && same(p, producer) && packet.event.sourceStore === store && packet.event.seq === position &&
            packet.event.id === id && matches({ kind: "delivery", scope, packet })) return packet;
        },
        witnessed(key) {
          return key.kind !== "listen" && matches({ kind: "task", key: { ...key, kind: key.kind } });
        },
      };
      const child: ChildHold = {
        current: d => d === db ? originalTask(d, original, dispatch) : undefined,
        visible: (...args) => original.visible(...args),
        external: (...args) => original.external(...args),
        launch: d => d === db && isDeepStrictEqual(source.enrollment(producer, actor), member) ? saved : undefined,
        placement(d, locator) {
          const entry = locator.generationTask && entries.get(locator.generationTask);
          if (d === db && entry && isDeepStrictEqual(entry.admission.locator, locator)) return entry;
        },
        approved(d, locator, call) {
          if (d === db) return original.continued(db, locator, { invocation: call.invocation, op: call.op });
        },
      };
      const held: Held = {
        current: d => d === db && valid() ? facts : undefined,
        child: (d, invocation, slot, ids) => d === db && invocation === dispatch.invocation && slot === dispatch.slot &&
          ids.parent === dispatch.parent && ids.task === dispatch.task && ids.conversation === dispatch.conversation ? child : undefined,
        approved: (d, call) => d === db && isDeepStrictEqual(call, pin.approval.call)
          ? original.approval(d, { invocation: call.invocation, op: call.op }) : undefined,
        visible: (d, s, to, ref) => d === db && to === actor && same(s, scope) && child.visible(d, s, to, ref),
        external: (d, ref) => child.external(d, ref),
        observed: (d, item) => d === db && !!packet && same(item, packet.delivery) && matches({ kind: "delivery", scope, packet }),
        provenance: (d, s, row) => original.provenance(d, s, row),
        intake: (d, row) => original.intake(d, row),
        attest: () => false, destination: () => undefined, release() {},
      };
      const context = { producer, history, held, active: true, used: false };
      try {
        return await origin.run(context, () => source.lane().produce(producer, signal, s => read(s, work, actor)));
      } finally { context.active = false; }
    } finally { original.release(); }
  }

  return {
    ...mounted, hold, withdraw: journal.withdraw,
    resume(auth: CallAuth, selection: WorkSelection, signal: AbortSignal) {
      requireWork(fits(selection, source.limits().inputBytes));
      const key = structuredClone(selection);
      const owner = structuredClone(auth);
      let packet: DeliveryPacket | undefined;
      return {
        async pending() {
          packet = undefined;
          const next = await run(owner, key, signal, undefined, s => service.outbox().pending(s, signal));
          packet = structuredClone(next);
          return next;
        },
        async flush() {
          const head = packet;
          packet = undefined;
          requireWork(head);
          return run(owner, key, signal, head, s => service.outbox().flush(s, signal));
        },
        coverage(cursor?: string) {
          return run(owner, key, signal, undefined, (scope, work, recipient) =>
            service.evidence().coverage(scope, { work, recipient, cursor }));
        },
      };
    },
  };
}
