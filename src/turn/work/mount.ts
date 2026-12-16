// §5.delegation, §5.delivery. Re-enter the lane's operation for each public
// call. A route can select a record but cannot supply any part of its proof.
import { isDeepStrictEqual } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "bun:sqlite";
import type {
  AgentRef, AssignmentLocator, AssignmentMember, AuthorityLimits, Delivery, DeliveryPacket, Harness, Ref, ResultTarget, TrustedScope, WorkAction, WorkEdge,
  WorkEvent, WorkLimits, WorkOrigin,
} from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import type { WorkAddress } from "../../shared/api/work";
import type { Admission, AuthoritySource, ChildCapture, ChildPlacement, LaneAuthority, Producer, SeatOwner, Sponsorship, TaskKey, Writer } from "../authority";
import { authenticated, sameScope } from "../authority/owner";
import { observer } from "../authority/recovery";
import type { EffectService } from "../effects";
import { EvidenceService } from "../evidence";
import { nonblank } from "../evidence/journal";
import { digest, encode, same, validSequence } from "../evidence/scope";
import { WorkBridge } from "../work";
import { workRoutes, type WorkPageRequest } from "../work-routes";
import { source as eventSource } from "./intake";
import { assignments, physical } from "./assignments";
import {
  current, digest as linkDigest, fits, requireWork, workKey, type StartReceipt, type WorkBinding, type WorkHost, type WorkInvocation, type WorkOutcome,
  type WorkPermit, type WorkTarget,
} from "./authority";
import type { WorkJournal } from "./issuance";

type Operation = {
  dispatched?(id: string): { approval: import("../authority").ApprovalPlan; receipt: string } | undefined;
  sponsorship?: Sponsorship; child: ChildCapture; facts: Admission; evidence: EvidenceService; effects: EffectService; current(): boolean;
};
export type WorkCurrent = () => Operation | undefined;
type Queue = { writer: string; generation: string; task: TaskKey };
type Page = { auth: CallAuth; address: WorkAddress; request: WorkPageRequest; signal: AbortSignal;
  active?: { evidence: EvidenceService; bridge: WorkBridge } };

// Point reads from the held producer, roster and command journal. These values
// describe the original admission, independently of the current lane callback.
export interface WorkRecord {
  producer: Producer;
  binding: WorkBinding;
  // Independently enrolled request clock, when this producer may use one.
  deliveryStore: string | null;
  root: string;
  actor: string;
  agent?: AgentRef;
  queue: Queue;
  caller: { node: string; tool?: number };
  assignment?: Admission["assignment"];
  deliveryProof?: Admission["deliveryProof"];
  enrollment?: Admission["enrollment"];
  // Supervisor phases that do not replace the native work origin.
  phase?: AssignmentLocator;
  use: Admission["use"];
  grant: { edge: WorkEdge; limits: WorkLimits; assignment?: string } | null;
  permit: WorkPermit | null;
  publication: { event: WorkEvent; delivery: Delivery | null } | null;
}

export interface WorkMount extends Pick<AuthoritySource, "inventory"> {
  limits(): AuthorityLimits;
  lane(): LaneAuthority;
  harness(): Required<Pick<Harness, "work">>;
  cursorKey: Uint8Array;
  seat(owner: SeatOwner): Writer | undefined;
  file(owner: SeatOwner): { path: string; dev: bigint; ino: bigint; store: string; writer: string; generation: string } | undefined;
  enrollTask?(parent: Operation, child: import("rp-harness/contract").AssignmentChild): Promise<void>;
  scheduled(locator: AssignmentLocator): Producer | undefined;
  secondary(producer: Producer, scope: TrustedScope, action: WorkAction): Producer | undefined;
  invocation(producer: Producer, action: WorkAction, writing: boolean, hash: string): Ref | undefined;
  enrollment(producer: Producer, id: string, by?: "node"): AssignmentMember | undefined;
  material(producer: Producer, recipient: string, refs: readonly Ref[], bytes: number):
    { name: string; text: string }[] | undefined;
  observation(producer: Producer, store: string, position: string, id: string):
    { event: WorkEvent; delivery: Delivery; task?: never; input?: never } | DeliveryPacket | undefined;
  // Loss includes credential, membership and inventory replacement. A new
  // lookup must still match even if notification has not yet been delivered.
  page(auth: CallAuth, address: WorkAddress, request: WorkPageRequest): Producer | undefined;
  record(producer: Producer): { record: WorkRecord; lost: AbortSignal } | undefined;
  member(producer: Producer, id: string): { recipient: string; generation: string; grant: Ref; agent?: AgentRef } | undefined;
  target(producer: Producer, assignment: string, piece?: string): { target: WorkTarget; queue: Queue } | undefined;
  result(producer: Producer, assignment: string, piece: string, attempt: string, revision: string): ResultTarget | undefined;
  disclosure(producer: Producer, action: WorkAction, itemDigest: string): Ref | undefined;
  // Notify the original issuer of the bounded, authorized first page. It
  // must independently hold every target and generation before take-up.
  started?(producer: Producer, receipt: StartReceipt): void;
  memo(producer: Producer, op: string): "pending" | {
    producer: Producer; permitDigest: string; assignment: string; outcome: WorkOutcome; proof: Ref;
  } | undefined;
  changed(db: Database, event: WorkEvent, through: string): undefined;
}

export interface DependencyWork extends Pick<WorkHost, "current" | "target" | "result" | "visible"> {
  producer(db: Database, store: string, position: string, event: WorkEvent): ReturnType<WorkHost["producer"]>;
}

export interface MountedWork {
  work: AuthoritySource["work"];
  routes: ReturnType<typeof workRoutes>;
  bridge(): WorkBridge;
  dependencies(): { bridge: WorkBridge; work: DependencyWork };
  atEffect(scope: TrustedScope, action: WorkAction, input: WorkInvocation): {
    control: boolean; session: string; parent: WorkOrigin;
  };
}

export interface HistoricalWork extends Pick<WorkMount, "scheduled" | "record" | "observation"> {
  witnessed(key: TaskKey): boolean;
}

function admitted(app: App, source: WorkMount, op: Operation, page?: Page, journal?: WorkJournal, history?: HistoricalWork) {
  const { facts, evidence, effects } = op;
  const { scope, producer, use, limits, recipient, store, root, actor, assignment, deliveryProof: request } = facts;
  const origin = assignment?.original ?? request?.child?.parent.origin ?? facts.origin;
  requireWork(op.current() && producer && (use.kind === "work" || use.kind === "evidence" && (use.action === "record" || request))
    && evidence.db === app.db && evidence.host.writes === app.writes && effects.evidence === evidence
    && sameScope(evidence.scope, scope) && evidence.host.store === store && evidence.host.recipient === recipient
    && producer.attempt === scope.path.attempt && producer.run === facts.run && producer.store === store
    && producer.checkpoint === facts.checkpoint && nonblank(producer.submission));
  const records = history ?? source;
  const held = records.record(producer);
  requireWork(held && fits(held.record, limits.documentBytes));
  const original = structuredClone(held.record);
  const { binding: admittedBinding, queue, publication, permit, deliveryStore } = original;
  // The physical seat stays pinned to the work writer. Only an independently
  // attested coverage packet can advance the separate request clock.
  requireWork(admittedBinding.requestClock === undefined);
  const binding = { ...admittedBinding };
  const { seat, session } = binding;
  requireWork(original.actor === actor && same(original.agent, facts.agent) && original.root === root &&
    same(original.producer, producer) && same(original.use, use) && same(binding.origin, origin) &&
    same(original.assignment, assignment) && same(original.deliveryProof, request) && nonblank(original.caller.node) &&
    binding.session === (assignment?.member?.supervisor.session ?? scope.session) && binding.reader === recipient && binding.store === store &&
    sameScope(binding.scope, scope) && (facts.incarnation === undefined || binding.incarnation === facts.incarnation) &&
    (!facts.agent?.job || seat.kind === "job" && seat.job === facts.agent.job));
  if (!("root" in origin)) {
    requireWork(origin.session === session && origin.run === producer.run && origin.attempt === producer.attempt &&
      origin.talk === (seat.kind === "talk" ? session : undefined) &&
      origin.job === (seat.kind === "job" ? seat.job : undefined) &&
      (!facts.agent || facts.agent.job === origin.job) &&
      (!facts.agent?.parent || request?.launch && !request.admission || nonblank((assignment ?? request?.admission)?.work.piece ?? origin.piece)));
  } else requireWork(use.kind === "work" && use.action === "start" && !facts.agent?.parent);
  if (page) {
    requireWork(use.kind === "work" && !facts.agent && actor === scope.principal && recipient === actor &&
      use.action === (page.request.action === "command" ? page.request.press.action : page.request.action));
    if (page.request.action === "command") requireWork(permit?.authority.kind === "owner" &&
      permit.op === page.request.press.op && permit.observed?.assignment === page.request.assignment);
    else requireWork(use.target.digest === digest(page.request));
  }
  if (request) {
    binding.requestClock = true;
    const { admission, packet, lead, launch } = request;
    requireWork(!page && !permit && !original.grant && !original.phase && deliveryStore === store &&
      same(original.enrollment, facts.enrollment) &&
      (!admission || same(admission.issuer, source.inventory(scope.user).scope) && admission.writer === queue.writer) &&
      same(queue.task, { kind: "generation", task: lead?.task ?? admission?.placement?.generationTask ?? launch?.task,
        conversation: lead?.conversation ?? launch?.member.conversation }) &&
      use.kind === "evidence" && (packet ? use.action === "publish" &&
        same(publication, { event: packet.event, delivery: packet.delivery }) && fits(packet, limits.inputBytes)
        : use.action === "coverage" && !publication));
  } else if (use.kind === "evidence") {
    requireWork(publication && !permit && (use.target.kind !== "event" || assignment));
    const { event, delivery } = publication;
    if (delivery) {
      requireWork(!assignment && nonblank(deliveryStore) && event.sourceStore === deliveryStore &&
        delivery.recipient === recipient && event.kind === "delivery" && event.audience.length === 1 &&
        facts.agent && facts.agent.id === recipient && actor === recipient);
      binding.store = deliveryStore;
    } else requireWork(event.audience.includes(scope.principal));
    requireWork(same(event.work, facts.origin) && event.id === use.target.id && event.rev === use.target.rev &&
      event.sourceStore === binding.store && event.generation === scope.generation && same(scope.path, event.scope) &&
      event.audience.includes(recipient) && digest(event) === use.target.digest && use.target.digest === facts.eventDigest);
  } else {
    requireWork(!publication && (!assignment || !permit && !page));
    if (permit) requireWork(sameScope(permit.binding.scope, scope) && same(permit.binding, binding) &&
      same(permit.basis, facts.basis) && permit.order.action === use.action &&
      digest(permit) === use.target.digest && facts.commandDigest === use.target.digest &&
      (!permit.observed || permit.observed.revision === use.target.rev && permit.observed.assignment === use.target.id));
  }
  const owner = { user: scope.user, chat: scope.chat, session: root };
  const writer = source.seat(owner);
  const initial = structuredClone(writer?.current());
  const account = structuredClone(source.inventory(scope.user).scope);
  const file = structuredClone(physical(source, owner));
  requireWork(writer && initial && initial.store === store && initial.writer === queue.writer &&
    initial.generation === queue.generation && initial.generation === account.generation &&
    file && file.store === store && file.writer === initial.writer &&
    account.user === scope.user && account.host === scope.host && source.cursorKey.length === 32);
  if (request) requireWork(!same(scope.grant, account.grant));
  const enrolled = request?.launch?.member ?? assignment?.member;
  const sponsor = enrolled && enrolled.supervisor.principal !== account.principal ? enrolled.supervisor.principal : undefined;
  const supervisor = sponsor ? structuredClone(source.enrollment(producer, sponsor)) : undefined;
  const supervisorCurrent = () => {
    if (!sponsor) return true;
    const root = source.enrollment(producer, sponsor);
    const identity = source.member(producer, sponsor);
    return !!enrolled && !!root && !!identity && fits([root, identity], limits.inputBytes) &&
      isDeepStrictEqual(root, supervisor) && !root.peer && root.conversation === enrolled.parent &&
      root.parent === root.conversation && root.run === facts.run && nonblank(root.node) && nonblank(root.key) &&
      Number.isSafeInteger(root.expires) && root.expires > evidence.host.now() && enrolled.agent?.parent === sponsor &&
      (!root.agent || root.agent.id === sponsor) && sameScope(root.scope, enrolled.supervisor) &&
      sameScope(root.supervisor, enrolled.supervisor) && identity.recipient === sponsor &&
      identity.generation === scope.generation && same(identity.agent, root.agent) && same(identity.grant, root.scope.grant) &&
      !same(identity.grant, account.grant) && !same(identity.grant, scope.grant);
  };
  requireWork(supervisorCurrent());
  const issued = request?.child?.parent.origin.talk && journal ? request.child : undefined;
  const certify = (db: Database, path?: string, duplicate?: boolean) => {
    if (issued && request?.launch) journal?.delivery(db, issued, request.launch, request.placements, request.packet, supervisor, path, duplicate);
  };
  certify(app.db);
  if (page) requireWork(account.principal === actor && account.generation === scope.generation);
  const phase = assignment?.locator ?? original.phase;
  if (assignment) requireWork(!original.phase && same(account, assignment.issuer) &&
    assignment.writer === queue.writer && same(assignment.reporter, queue.task));
  if (assignment?.member && phase?.action === "admit") requireWork(original.grant &&
    digest(original.grant) === assignment.grantDigest && same(original.grant.edge.basis, facts.basis));
  if (original.phase) requireWork(use.kind === "work" && !permit && !page && original.phase.action === use.action &&
    original.phase.task === queue.task.task && queue.task.kind === "reporter" && original.phase.store === store &&
    original.phase.checkpoint === producer.checkpoint && !original.phase.event &&
    original.phase.input === undefined && original.phase.generationTask === undefined &&
    original.phase.conversation === undefined && ["admit", "deliver", "cancel", "effect"].includes(use.action));
  const key = Uint8Array.from(source.cursorKey);
  const lost = held.lost;
  const signal = AbortSignal.any([app.builds.stopping, lost, ...(page ? [page.signal] : [])]);
  const live = () => {
    if (signal.aborted || app.builds.barred || !op.current() || !isDeepStrictEqual(limits, source.limits()) ||
        Buffer.compare(key, source.cursorKey) !== 0) return false;
    const inventory = source.inventory(scope.user);
    if (inventory.barred || inventory.state !== "ready" || !same(inventory.scope, account)) return false;
    const disk = physical(source, owner, file.path);
    if (!disk || disk.dev !== file.dev || disk.ino !== file.ino ||
      phase && (!same(source.scheduled(phase), producer) || writer.interrupted(producer.run) !== false)) return false;
    if (page && (!authenticated(app, page.auth) ||
      !same(source.page(page.auth, page.address, page.request), producer))) return false;
    if (!supervisorCurrent() || issued && !journal?.active(app.db, issued)) return false;
    const now = records.record(producer);
    const stamp = source.seat(owner)?.current();
    return !!now && now.lost === lost && fits(now.record, limits.documentBytes) &&
      Object.hasOwn(now.record.binding.scope, "chat") && isDeepStrictEqual(original, now.record) &&
      !!stamp && Object.hasOwn(stamp, "chat") && isDeepStrictEqual(initial, stamp);
  };
  // A placement checks multiple task keys on one physical writer. Bracket the
  // synchronous group with full record checks. Each key still compares the
  // writer identity on both sides of its own observation.
  const group = request || assignment?.member;
  const watch = observer(owner, writer, group ? () => !signal.aborted && !app.builds.barred : live);
  const placed = assignment?.placement;
  const witnessed = (key: TaskKey) => {
    if (history) return history.witnessed(key);
    if (!watch?.work || key.kind === "listen") return watch?.check(key) === "owned";
    const state = watch.work({ kind: "task", key: { ...key, kind: key.kind } });
    return state === "live" || !!request && state === "completed";
  };
  const placementHeld = (proof: NonNullable<Admission["assignment"]>, previous?: ChildPlacement["previous"]) => {
    const { member, locator, work, placement } = proof;
    if (!placement?.generationTask) return false;
    if (history || !watch?.work) return witnessed({ kind: "generation", task: placement.generationTask, conversation: placement.conversation });
    if (!member) return false;
    const state = watch.work({ kind: "placement", locator, member, work, previous });
    return state === "live" || !!request && state === "completed";
  };
  const taskHeld = (q: Queue) => q.writer === queue.writer && q.generation === queue.generation &&
    (!phase || !watch?.reporter || same(watch.reporter(phase), queue.task)) &&
    witnessed(q.task) && (!phase?.input || !!placed && !!assignment &&
      placementHeld(assignment, op.sponsorship?.placements[0]?.previous));
  const owned = (q: Queue) => group ? live() && taskHeld(q) && live() : taskHeld(q);
  requireWork(owned(queue));
  const verified = (...refs: Ref[]) => refs.every(ref => fits(ref, limits.inputBytes) && ref.space === scope.path.space &&
    [ref.kind, ref.id, ref.rev, ref.digest].every(nonblank)) &&
    evidence.compare({ ...facts.basis, sources: refs }).status === "current";
  const findTarget = (assignment: string, piece?: string, checks?: Ref[]) => {
    if (!fits([assignment, piece], limits.inputBytes)) return null;
    const found = source.target(producer, assignment, piece);
    if (!found || !fits(found, limits.inputBytes) || !taskHeld(found.queue)) return null;
    const { target } = found;
    if (target.assignment !== assignment || target.piece !== piece) return null;
    if (checks) checks.push(target.custody);
    else if (!verified(target.custody)) return null;
    return target;
  };
  // Coverage belongs to the runner, even though the enclosing seat belongs
  // to the principal. A reader label alone cannot stand in for its grant.
  // For a registered delivery, live() already validates this exact scope
  // grant with the whole producer basis and supplemental record proofs.
  const coverageMember = () => {
    if (!facts.agent || actor !== recipient || facts.agent.id !== recipient) return false;
    const current = source.member(producer, recipient);
    return !!current && fits(current, limits.inputBytes) && current.recipient === recipient &&
      current.generation === scope.generation && same(current.agent, facts.agent) &&
      same(current.grant, scope.grant) && (!!request || verified(current.grant));
  };
  const observe = (event: WorkEvent) => {
    if (event.sourceStore !== deliveryStore || !same(event.work, request ? facts.origin : origin) || !coverageMember()) return;
    const packet = records.observation(producer, event.sourceStore, event.seq, event.id);
    if (!packet || !fits(packet, limits.inputBytes) || !same(packet.event, event)) return;
    if (request && !isDeepStrictEqual(packet, request.packet)) return;
    return { event: packet.event, delivery: packet.delivery };
  };
  // Check the independent admission and its own grant, even for a retained
  // inbox entry. The latest assignment cannot lend its rights to earlier work.
  const executions = new Map<number, WorkRecord>();
  const placementsCurrent = (entries: readonly ChildPlacement[], checks: Ref[] = []) => {
    if (!entries.length || entries.length > limits.scan) return false;
    let remaining = limits.scan;
    let bytes = limits.documentBytes;
    for (const item of entries) {
      const { admission } = item;
      const { locator, work, placement, member } = admission;
      const task = locator.generationTask;
      const placed = records.scheduled(structuredClone(locator));
      const execution = placed && records.record(placed);
      const target = findTarget(work.assignment, work.piece, checks);
      if (!task || !member || !placement || !placed || placed.phase !== "admit" || placed.generationTask !== task ||
        placed.checkpoint !== locator.checkpoint || placed.submission !== placement.submission ||
        placed.run !== producer.run || placed.store !== store || placed.attempt !== producer.attempt ||
        !execution || execution.lost.aborted || (bytes -= Buffer.byteLength(JSON.stringify(execution.record))) < 0 ||
        !taskHeld(execution.record.queue) || !placementHeld(admission, item.previous) ||
        !target || target.executor !== actor || target.current?.attempt !== work.attempt ||
        target.current?.submission !== placement.submission || target.current?.generation !== scope.generation ||
        target.current?.piece !== work.piece) return false;
      const executor = source.member(placed, actor);
      if (!executor || !fits(executor, limits.inputBytes) || executor.recipient !== actor ||
        executor.generation !== scope.generation || !isDeepStrictEqual(executor.agent, member.agent) ||
        !isDeepStrictEqual(executor.grant, member.scope.grant) ||
        !isDeepStrictEqual(source.enrollment(placed, actor), member)) return false;
      if (item.continued?.read) checks.push(item.continued.read.policy, ...item.continued.plan.approvals);
      const record = execution.record;
      const grant = record.grant;
      if (!grant || !isDeepStrictEqual(record.producer, placed) || !isDeepStrictEqual(record.assignment, admission) ||
        !isDeepStrictEqual(grant.edge.submission, target.current) || !isDeepStrictEqual(grant.edge.origin, target.parent) ||
        (remaining -= grant.edge.basis.sources.length + 1) < 0) return false;
      const prior = executions.get(task);
      if (prior) {
        if (!isDeepStrictEqual(prior, record)) return false;
        continue;
      }
      if (record.use.kind !== "work" || record.use.action !== "admit" || record.use.target.id !== actor ||
        record.use.target.digest !== digest(item) || record.caller.node !== member.node || record.root !== root ||
        !same(record.binding.origin, admission.original) || !same(record.queue.task, admission.reporter) ||
        !sameScope(record.binding.scope, member.scope) || record.binding.reader !== actor ||
        record.actor !== actor || !same(record.agent, facts.agent) || grant.assignment !== work.assignment ||
        grant.edge.target !== actor || digest(grant) !== admission.grantDigest ||
        item.continued && (!item.continued.call.requiredRight || !grant.limits.rightsLimit.includes(item.continued.call.requiredRight))) return false;
      const allowed = new Set(grant.edge.basis.sources.map(digest));
      if (!item.proofs.every(ref => allowed.delete(digest(ref)))) return false;
      executions.set(task, structuredClone(record));
    }
    return checks.length <= limits.rows && verified(...checks);
  };
  const host: WorkHost = {
    db: app.db, writes: app.writes, cursorKey: key, lost: signal,
    get harness() { return source.harness(); },
    settings: source.limits.bind(source),
    executorSession: () => assignment?.member?.scope.session,
    current(db, action) {
      if (db !== app.db || !(request ? taskHeld(queue) : owned(queue))) return null;
      if (request) {
        const { admission } = request;
        if (action !== "record" || !live() || writer.interrupted(producer.run) !== false) return null;
        if (request.packet ? !observe(request.packet.event) || !evidence.host.observed(db, request.packet.delivery)
          : !coverageMember()) return null;
        if (!request.launch) return request.lead && taskHeld(queue) && live() ? binding : null;
        const { member } = request.launch;
        const route = source.enrollment(producer, actor);
        if (!route || !fits(route, limits.inputBytes) || !Number.isSafeInteger(member.expires) ||
          !isDeepStrictEqual(member, route) || member.node !== original.caller.node || member.expires <= evidence.host.now() ||
          !isDeepStrictEqual(account, request.launch.issuer) || original.caller.tool !== request.child.launch.task) return null;
        const checks = [member.custody, member.scope.grant, member.supervisor.grant];
        if (supervisor) checks.push(supervisor.custody);
        if (admission ? !request.placements || !placementsCurrent(request.placements, checks) : !verified(...checks)) return null;
        return taskHeld(queue) && live() ? binding : null;
      }
      const executor = assignment?.member;
      if (executor) {
        const item = source.enrollment(producer, actor);
        const member = source.member(producer, actor);
        if (!item || !member || !fits([item, member], limits.inputBytes) || !same(executor, item) ||
          !sameScope(scope, item.scope) || item.node !== original.caller.node ||
          !Number.isSafeInteger(item.expires) || item.expires <= evidence.host.now() ||
          member.recipient !== actor || member.generation !== scope.generation ||
          !same(member.agent, facts.agent) || !same(member.grant, scope.grant) ||
          !verified(item.custody, item.supervisor.grant, ...(supervisor ? [supervisor.custody] : []))) return null;
      }
      if (use.kind === "evidence" && !publication?.delivery) return action === "record" ? binding : null;
      if (facts.agent?.parent || phase?.input) {
        const work = facts.origin;
        if ("root" in work || !work.piece) return null;
        const parent = host.target(db, work.assignment, work.piece);
        const attempt = parent?.current;
        if (!attempt || parent.executor !== actor || attempt.piece !== work.piece ||
          attempt.attempt !== work.attempt || attempt.submission !== producer.submission ||
          attempt.generation !== scope.generation) return null;
      }
      if (use.kind === "evidence") return action === "record" && coverageMember() ? binding : null;
      return action === use.action || action === "recipient" || action === "basis" ? binding : null;
    },
    evidence(projection) {
      // Stock's WorkPort.record has its own original event commitment. Preserve
      // the lane's complete writer policy and its synchronous intake callback.
      return new EvidenceService({
        ...evidence.host,
        producer(db, event) {
          if (use.kind !== "evidence" || !publication || !same(event, publication.event)) return false;
          if (request && (!request.packet || !same(request.packet.event, event))) return false;
          // EvidencePort.publish may already have acknowledged the inbox.
          // Its ack alone cannot certify a work link or a retained stage.
          const inbox = publication.delivery && db.query("SELECT 1 FROM event_inbox WHERE user=? AND owner=? AND store=? AND id=?")
            .get(scope.user, evidence.owner, binding.store, event.id);
          if (request?.child?.approval.task?.settlement?.duplicate) requireWork(inbox);
          if (inbox) {
            certify(db, undefined, true);
            const prior = retained(db, evidence, binding, event.id, limits, observe);
            requireWork(prior && same(prior, publication), "conflict");
          }
          return projection.producer(db, event);
        },
        intake(db, event) {
          requireWork(evidence.host.intake(db, event) === undefined);
          return projection.intake(db, event);
        },
      });
    },
    producer(db, id) {
      if (db !== app.db || !owned(queue) || !fits(id, limits.inputBytes)) return null;
      if (publication) {
        if (publication.event.id !== id || publication.delivery && !same(observe(publication.event), publication)) return null;
        return publication;
      }
      return retained(db, evidence, binding, id, limits, observe);
    },
    changed(db, event, through) {
      certify(db, evidence.path);
      return source.changed(db, event, through);
    },
    recipient(_, id) {
      const member = source.member(producer, id);
      if (!member || !fits(member, limits.inputBytes) || !nonblank(member.recipient) || !nonblank(member.generation)
        || member.agent && member.recipient !== member.agent.id || !verified(member.grant)) {
        return { resolved: false, reason: "unavailable" };
      }
      return { resolved: true, recipient: member.recipient, generation: member.generation, agent: member.agent };
    },
    edge(_, edge, action) {
      const grant = original.grant;
      if (use.kind !== "work" || use.action !== action || !grant || !same(edge, grant.edge) ||
        !same(edge.basis, facts.basis) || (permit || !edge.submission) && !same(edge.origin, permit?.parent ?? origin)) return null;
      if (edge.submission) {
        // The origin is the delegator. The submission belongs to its child.
        if (!nonblank(grant.assignment) || !nonblank(edge.submission.piece)) return null;
        const observed = host.target(app.db, grant.assignment, edge.submission.piece);
        if (!observed || !same(observed.parent, edge.origin) || !same(observed.current, edge.submission) ||
          observed.executor !== edge.target) return null;
      }
      return grant.limits;
    },
    permit: (_, id) => permit?.op === id ? permit : null,
    target(db, assignment, piece) {
      const target = db === app.db && owned(queue) ? findTarget(assignment, piece) : null;
      return target && (!group || live()) ? target : null;
    },
    approved(db, p) {
      if (!permit || !same(permit, p) || !owned(queue) || writer.interrupted(producer.run) !== false) return false;
      if (p.observed) {
        const { assignment, piece } = p.observed;
        const resources = (piece ? [assignment, piece] : [assignment]).map(id => digest(["target", id]));
        if (db.inTransaction) evidence.guard(db, resources);
        else {
          const pin = db.query("SELECT 1 FROM effect_pin WHERE user=? AND space=? AND resource=? LIMIT 1");
          if (resources.some(key => pin.get(evidence.user, evidence.space, key))) return false;
        }
      }
      if (p.authority.kind === "owner") return !!page && authenticated(app, page.auth);
      return !page && !!facts.agent && actor === facts.agent.id;
    },
    started(result) {
      requireWork(permit && permit.order.action === "start" && permit.op === result.receipt.op &&
        result.pieces.sourceStore === store && result.pieces.items.length <= Math.min(limits.rows, limits.scan) &&
        result.pieces.items.every(piece => piece.assignment === result.assignment &&
          (!piece.current || piece.current.piece === piece.id)) && owned(queue));
      source.started?.(structuredClone(producer), result);
    },
    receipt(_, claim) {
      requireWork(permit && claim.op === permit.op && owned(queue));
      const memo = source.memo(producer, claim.op);
      if (!memo || memo === "pending") return memo ?? "uncertain";
      requireWork(fits(memo, limits.bytes) && same(memo.producer, producer) &&
        memo.permitDigest === digest(permit) && memo.assignment === (permit.observed?.assignment ?? memo.outcome.assignment)
        && memo.proof.digest === digest(memo.outcome) && verified(memo.proof), "conflict");
      return memo.outcome;
    },
    visible(db, action, item) {
      if (db !== app.db || !owned(queue) || !fits(item, limits.bytes)) return false;
      if ("audience" in item && !item.audience.includes(recipient)) return false;
      const hash = digest(item);
      const ref = source.disclosure(producer, action, hash);
      return !!ref && fits(ref, limits.inputBytes) && ref.digest === hash && evidence.visible(ref) && owned(queue);
    },
    result(db, assignment, piece, attempt, revision) {
      if (db !== app.db || !owned(queue) || !fits([assignment, piece, attempt, revision], limits.inputBytes)) return null;
      const target = source.result(producer, assignment, piece, attempt, revision);
      return target && fits(target, limits.inputBytes) && target.work.assignment === assignment &&
        target.work.piece === piece && target.work.attempt === attempt && target.result.rev === revision &&
        evidence.visible(target.result) && owned(queue) ? target : null;
    },
  };
  const lookup: DependencyWork["producer"] = (db, clock, position, event) => {
    if (use.kind !== "work" || use.action !== "read" || !host.current(db, "read") ||
      !fits(event, limits.inputBytes) || event.sourceStore !== clock || event.seq !== position ||
      (event.kind === "delivery" ? clock !== deliveryStore || !same(event.work, origin) : clock !== store)) return null;
    const issued = event.kind === "delivery" && coverageMember()
      ? source.observation(producer, clock, position, event.id) : undefined;
    const selected = { ...binding, store: clock };
    if (issued?.task !== undefined) {
      if (!fits(issued, limits.inputBytes) || !same(event, issued.event) || !Number.isSafeInteger(issued.input) ||
        issued.input <= 0 || !Number.isSafeInteger(issued.task) || issued.task <= 0) return null;
      selected.requestClock = true;
    }
    const row = retained(db, evidence, selected, event.id, limits, observe);
    return row && same(row.event, event) && host.visible(db, "read", row.event) ? row : null;
  };
  return { host, binding, signal, original, verified, lookup, placementsCurrent, supervisor };
}

function retained(db: Database, evidence: EvidenceService, binding: WorkBinding, id: string, limits: AuthorityLimits,
  observation: (event: WorkEvent) => ReturnType<WorkMount["observation"]>) {
  const { scope, store, session, reader } = binding;
  const bytes = Math.min(limits.inputBytes, limits.bytes);
  type Row = { body: string | null; position: string; work: string; attempt: string; revision: string };
  const row = db.query<Row, (string | number)[]>(`
    SELECT CASE WHEN octet_length(i.body)<=? THEN i.body END AS body,i.position,i.work,l.work AS attempt,l.revision
    FROM event_inbox i JOIN work_link l ON l.user=i.user AND l.store=i.store AND l.event=i.id AND l.position=i.position
    WHERE i.user=? AND i.owner=? AND i.store=? AND i.id=? AND i.generation=? AND l.generation=i.generation
      AND l.seat=? AND l.session=? AND l.reader=? AND l.path=?`).get(bytes, scope.user, evidence.owner, store, id, scope.generation,
        eventSource(binding)[1], session, reader, linkDigest(scope.path));
  if (!row?.body) return null;
  const event: WorkEvent = JSON.parse(row.body);
  if (event.id !== id || event.sourceStore !== store || event.generation !== scope.generation ||
    !validSequence(row.position) || event.seq !== row.position || digest(event.work) !== row.work ||
    workKey(event.work) !== row.attempt || event.rev !== row.revision ||
    !same(event.scope, scope.path) || !event.audience.includes(reader)) return null;
  if (event.kind !== "delivery") return { event, delivery: null };
  const packet = observation(event);
  if (!packet?.delivery || !fits(packet, bytes) || event.audience.length !== 1) return null;
  const { delivery } = packet;
  const mark = delivery.acknowledgedSeq ?? delivery.responseSeq ?? delivery.sentSeq ?? delivery.visibleSeq
    ?? delivery.placedSeq ?? delivery.offeredSeq;
  if (!validSequence(mark) || mark === "0" || BigInt(mark) >= BigInt(event.seq) ||
    delivery.recipient !== reader || delivery.id !== event.causeId ||
    !same(delivery.source, event.payloadRef) || event.rev !== delivery.source.rev ||
    !evidence.readable(delivery.source, reader) || !evidence.host.observed(db, delivery)) return null;
  // A request has at most six immutable stages. Compare the authenticated
  // observation byte for byte, even when later stages moved on the wire.
  const found = db.query(`SELECT 1 FROM (
    SELECT CASE WHEN octet_length(body)<=? THEN body END AS body FROM delivery
    WHERE user=? AND path=? AND id=? ORDER BY seq LIMIT ?
  ) WHERE body=?`).get(bytes, scope.user, evidence.path, delivery.id, Math.min(6, limits.rows, limits.scan), encode(delivery));
  return found ? { event, delivery } : null;
}

// Capture each operation, never the ambient request of a later writer. The
// page context is additional proof for owner presses, never producer authority.
export function mountWork(app: App, source: WorkMount, registration?: {
  journal: WorkJournal;
  historical(facts: Admission): HistoricalWork | undefined;
}): MountedWork {
  let acquire: WorkCurrent | undefined;
  const pages = new AsyncLocalStorage<Page>();
  // The lane allocates one EvidenceService per hold. Keep that hold's
  // initial writer and original record through preflight and commit.
  const holds = new WeakMap<EvidenceService, ReturnType<typeof admitted> & { bridge: WorkBridge; operation: Operation }>();
  function open() {
    const operation = acquire?.();
    requireWork(operation, "unavailable");
    const held = holds.get(operation.evidence);
    if (held) return held;
    const active = admitted(app, source, operation, pages.getStore(), registration?.journal, registration?.historical(operation.facts));
    const handle = { ...active, bridge: new WorkBridge(active.host, active.binding), operation };
    holds.set(operation.evidence, handle);
    return handle;
  }
  const bridge = () => {
    const active = open();
    requireWork(!active.original.deliveryProof);
    return active.bridge;
  };
  return {
    work(get, connect) {
      requireWork(!acquire, "conflict");
      acquire = get;
      connect(async (scope, event) => {
        const { operation, bridge } = open();
        const packet = operation.facts.deliveryProof?.packet;
        requireWork(packet && same(packet.event, event));
        const ack = await bridge.port.record(scope, event);
        requireWork(operation.current());
        return { ...ack, deliveryDigest: digest(packet) };
      }, evidence => {
        const { host, binding, original, operation } = holds.get(evidence) ?? open();
        if (!original.deliveryProof || evidence !== operation.evidence) return false;
        current(host, binding, "record");
        return true;
      });
      return {
        assignments: assignments(app, source, get, open, run => pages.exit(run), registration?.journal),
        async authorize(scope, edge, action, requested) {
          try { return await bridge().port.authorize(scope, edge, action, requested); }
          catch { return { allowed: false, reason: "forbidden" }; }
        },
        async resolveRecipient(scope, id) {
          try { return await bridge().port.resolveRecipient(scope, id); }
          catch { return { resolved: false, reason: "unavailable" }; }
        },
        async checkBasis(scope, basis) {
          try {
            const active = open();
            requireWork(fits(basis, active.operation.facts.limits.inputBytes) && same(basis, active.operation.facts.basis));
            return await active.bridge.port.checkBasis(scope, basis);
          }
          catch { return { status: "forbidden", cause: "scope" }; }
        },
        async record(scope, event) { return bridge().port.record(scope, event); },
      };
    },
    bridge,
    dependencies() {
      const { bridge, host, binding, lookup } = open();
      current(host, binding, "read");
      const { target, result, visible } = host;
      return { bridge, work: { current: host.current, producer: lookup, target, result, visible } };
    },
    atEffect(scope, action, input) {
      const page = pages.getStore();
      if (!page) return bridge().commands.atEffect(scope, action, input);
      const active = page.active;
      requireWork(active && acquire?.()?.evidence === active.evidence);
      return active.bridge.commands.atEffect(scope, action, input);
    },
    routes: workRoutes({
      inputBytes: () => source.limits().inputBytes,
      async run(auth, address, request, signal, call) {
        const page: Page = { ...structuredClone({ auth, address, request }), signal };
        requireWork(authenticated(app, page.auth));
        const producer = source.page(page.auth, page.address, page.request);
        requireWork(producer);
        return pages.run(page, () => source.lane().produce(producer, signal, async (scope, services) => {
          const active = open();
          requireWork(sameScope(scope, active.operation.facts.scope) && services.evidence === active.operation.evidence &&
            services.effects === active.operation.effects && same(producer, active.operation.facts.producer));
          page.active = { evidence: services.evidence, bridge: active.bridge };
          try {
            const result = await call(active.bridge, active.signal);
            requireWork(!active.signal.aborted && active.operation.current() && authenticated(app, page.auth));
            return result;
          } finally { delete page.active; }
        }));
      },
    }),
  };
}
