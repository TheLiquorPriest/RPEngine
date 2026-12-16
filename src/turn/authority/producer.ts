// §5.revisions. Pi owns the actual conversation, task and effective call.
// The writer independently holds the submission, destination and approval.
import { isDeepStrictEqual } from "node:util";
import type { AsyncLocalStorage } from "node:async_hooks";
import type { AuthorityUse, Basis, Clock, ContractFences, JsonValue, ToolAdmission } from "rp-harness/contract";
import type { App } from "../../app";
import { nonblank } from "../evidence/journal";
import { deskAnswer, type DeskExecution, deskTool } from "../desk-effects";
import { isRecord } from "../../shared/json";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { contractTools } from "./contracts";
import { checkedCut } from "./lead-outline";
import { Operation } from "./operation";
import { sameScope } from "./owner";
import { validate } from "./proof";
import type { Admission, ApprovalPlan, AssignmentProof, ChildCapture, ChildHold, ChildPlacement, CallProof, CorrectionGrant, DeskGrant, DeskRunner, DeskSlot, Unit, Enrollment, Held, LeadIssuer, ProducerCall, ProducerPort } from "./types";

function index(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

// A placement fixes the previous writer record, never a "latest" task.
// Re-read each link separately so revoking a predecessor also stops replay.
function chain(app: App, issuer: ChildHold, admission: AssignmentProof, limits: Admission["limits"]) {
  const placements: ChildPlacement[] = [];
  let next: AssignmentProof["locator"] | undefined = admission.locator;
  let remaining = limits.scan;
  let bytes = limits.documentBytes;
  while (next) {
    requireEvidence(--remaining >= 0, "forbidden");
    const found: ChildPlacement | undefined = issuer.placement?.(app.db, structuredClone(next));
    requireEvidence(found && (remaining -= found.proofs.length) >= 0 &&
      (bytes -= Buffer.byteLength(JSON.stringify(found))) >= 0 &&
      isDeepStrictEqual(next, found.admission.locator), "forbidden");
    placements.push(structuredClone(found));
    next = found.previous;
  }
  return placements;
}

function currentChain(app: App, issuer: ChildHold, placements: readonly ChildPlacement[]) {
  return placements.every(item => isDeepStrictEqual(item,
    issuer.placement?.(app.db, structuredClone(item.admission.locator))) &&
    (!item.continued || item.previous && isDeepStrictEqual(item.continued,
      issuer.approved?.(app.db, structuredClone(item.previous), structuredClone(item.continued.call)))));
}

export function placedEnrollment(original: Enrollment, admission: AssignmentProof, placements: readonly ChildPlacement[], scan: number) {
  requireEvidence(isDeepStrictEqual(placements[0]?.admission, admission), "forbidden");
  const proofs: ChildPlacement["proofs"] = [];
  const tasks = new Set<number>();
  const inputs = new Set<number>();
  const submissions = new Set<string>();
  let newer: ChildPlacement | undefined;
  for (const item of placements) {
    requireEvidence((scan -= 1 + item.proofs.length + (item.continued?.plan.approvals.length ?? 0)) >= 0, "forbidden");
    const { locator, placement, reporter, member, sponsor, issuer, writer, original: root, work } = item.admission;
    const { input, generationTask, submission } = locator;
    const step = item.continued;
    if (step) {
      const { call, read, plan } = step;
      requireEvidence(item.previous && item.previous.submission === submission && read && !step.task && !read.correction &&
        !plan.units.length && call.from === "host" && call.tier === "read" && !call.parent &&
        nonblank(call.op) && nonblank(call.invocation) && call.right === "yes" && call.right === read.right &&
        call.requiredRight && call.requiredRight === read.requiredRight &&
        member?.limits.rightsLimit.includes(call.requiredRight), "forbidden");
    }
    requireEvidence(generationTask && input && submission && !tasks.has(generationTask) &&
      [generationTask, input, reporter.task, reporter.conversation].every(n => index(n) && n > 0) &&
      reporter.task !== generationTask && [submission, locator.checkpoint, work.assignment].every(nonblank) &&
      isDeepStrictEqual(member, admission.member) && isDeepStrictEqual(sponsor, admission.sponsor) &&
      isDeepStrictEqual(issuer, admission.issuer) && writer === admission.writer && isDeepStrictEqual(root, admission.original) &&
      placement && placement.input === input && placement.generationTask === generationTask &&
      placement.submission === submission && placement.conversation === member?.conversation &&
      placement.executor === member.agent?.id && placement.generation === member.scope.generation &&
      work.session === member.scope.session && work.conversation === String(member.conversation) &&
      work.run === member.run && work.job === member.agent.job && nonblank(work.piece) && nonblank(work.attempt) &&
      locator.assignment === work.assignment && locator.task === reporter.task && reporter.kind === "reporter" &&
      locator.store === admission.locator.store && locator.conversation === member.conversation &&
      locator.action === "admit" && locator.reporting === false && !locator.event && !item.admission.steering &&
      nonblank(item.admission.grantDigest), "forbidden");
    tasks.add(generationTask);
    if (newer && newer.admission.locator.submission === submission) {
      requireEvidence(newer.continued && isDeepStrictEqual({ ...locator, generationTask: newer.admission.locator.generationTask }, newer.admission.locator)
        && isDeepStrictEqual(reporter, newer.admission.reporter) && isDeepStrictEqual(work, newer.admission.work)
        && item.admission.grantDigest === newer.admission.grantDigest && isDeepStrictEqual(item.proofs, newer.proofs), "forbidden");
    } else {
      requireEvidence(!inputs.has(input) && !submissions.has(submission), "forbidden");
      inputs.add(input);
      submissions.add(submission);
      proofs.push(...item.proofs);
    }
    newer = item;
  }
  requireEvidence(proofs.every(ref => ref.space === original.request.scope.path.space &&
    [ref.id, ref.kind, ref.rev, ref.digest].every(nonblank)), "forbidden");
  return { ...original, record: { ...original.record, proofs } };
}

export function deliveryCurrent(app: App, a: Admission, held: Held) {
  const request = a.deliveryProof;
  if (!request?.child) return true;
  const { child, admission, launch } = request;
  const { approval, launch: pin } = child;
  const { parent: conversation, task, slot } = pin;
  const { invocation } = approval.call;
  const issuer = held.child?.(app.db, invocation, slot, { parent: conversation, task, conversation: pin.conversation });
  if (!issuer || !launch || !isDeepStrictEqual(issuer.current(app.db), child) || !isDeepStrictEqual(issuer.launch?.(app.db), launch) ||
    !isDeepStrictEqual(held.approved?.(app.db, structuredClone(approval.call)), approval)) return false;
  return !admission || !!request.placements && currentChain(app, issuer, request.placements) &&
    a.enrollment?.record.proofs?.every(ref => issuer.visible(app.db, a.scope, a.actor, ref) === true) === true;
}

// The owner's original request approved the Task. Its Assistant has a
// separately enrolled supervisor grant on the same path and session.
function supervised(parent: Enrollment, member: NonNullable<AssignmentProof["member"]>, issuer: AssignmentProof["issuer"]) {
  const { request: { scope, agent } } = parent;
  const { supervisor } = member;
  return scope.principal === issuer.principal && scope.host === issuer.host && scope.user === issuer.user &&
    scope.generation === issuer.generation && agent.id === member.agent?.parent && supervisor.principal === agent.id &&
    sameScope(supervisor, { ...scope, principal: agent.id, grant: supervisor.grant }) &&
    (scope.principal === agent.id ? same(scope.grant, supervisor.grant) :
      !same(scope.grant, supervisor.grant) && !same(issuer.grant, supervisor.grant) && !same(issuer.grant, member.scope.grant));
}

export function enrolled(a: Admission, writer: string, session = a.scope.session, settlement = false) {
  const { enrollment, producer, origin, scope, agent, run } = a;
  const desk = a.binding?.desk;
  if (desk) {
    requireEvidence(a.use.kind === "recover" && enrollment && same(a.binding,
      deskUnit({ ...a, use: desk.record }, desk.approved, desk.proof)), "unresolved");
  }
  const use = desk?.record ?? a.use;
  if (!enrollment) {
    requireEvidence(!a.deliveryProof, "forbidden");
    return;
  }
  const { request, record, basis, submission, checkpoint } = enrollment;
  requireEvidence(producer && agent && a.recipient === agent.id && use.kind === "evidence" && !("root" in origin), "forbidden");
  if (a.deliveryProof) {
    const { admission, packet, lead, child, launch } = a.deliveryProof;
    const { target } = use;
    requireEvidence(!a.assignment && !a.binding && !a.catalog && !a.commandDigest && !producer.phase && producer.generationTask === undefined &&
      nonblank(request.inputDigest) && checkpoint === a.checkpoint, "forbidden");
    // The evidence origin stays on the parent session. Only the retained
    // admission can bind that producer to a different, placed executor.
    if (child) {
      const { launch: pin, approval, parent } = child;
      const member = launch?.member;
      const piece = taskPlan(a, approval)?.[pin.slot];
      // A detached approval is only a commitment to an already completed
      // launch. It can never stand in for executable arguments at capture.
      const selected = approval.task?.settlement
        ? settlement && !admission && !child.replay && a.registry.actions.includes("start") &&
          approval.call.args === null && agent.definition === parent.request.agent.definition
        : piece && typeof piece === "object" && !Array.isArray(piece) &&
          (piece.agent ?? parent.request.agent.definition) === agent.definition && digest(piece) === request.inputDigest;
      const { user, chat, session: rootSession, turn } = scope;
      requireEvidence(!lead && member && launch && supervised(parent, member, launch.issuer) && index(launch.task) && launch.task > 0 && launch.task !== pin.task &&
        agent.parent && agent.parent !== agent.id && agent.id === scope.principal &&
        pin.kept && !pin.fork && pin.role === record.role && pin.session === session && pin.run === run &&
        pin.parent === member.parent && pin.conversation === member.conversation && same(pin.agent, agent) &&
        same(pin.scope, { user, chat, session: rootSession, turn }) && pin.call === approval.task?.call &&
        index(pin.slot) && index(pin.task) && pin.task > 0 && nonblank(approval.call.op) &&
        approval.call.invocation === digest([parent.request.scope, pin.parent, pin.task]) &&
        selected && !same(parent.request.scope.grant, member.scope.grant) &&
        !same(parent.request.scope.grant, scope.grant) &&
        parent.request.writer === writer && parent.request.store === a.store && parent.request.root === a.root &&
        parent.request.agent.id === agent.parent && parent.request.run === run && parent.origin.run === run &&
        parent.origin.session === rootSession && parent.origin.attempt === scope.path.attempt &&
        parent.checkpoint !== checkpoint && parent.submission !== submission &&
        member.supervisor.principal === agent.parent && member.agent && same(agent, member.agent) &&
        !member.peer && member.run === run && member.parent !== member.conversation &&
        nonblank(member.key) && nonblank(member.node) && Object.hasOwn(member.scope, "chat") && Object.hasOwn(member.supervisor, "chat") &&
        sameScope(scope, { ...member.supervisor, principal: agent.id, grant: scope.grant }) &&
        same(member.scope, { ...scope, session, grant: member.scope.grant }) && !same(member.scope.grant, scope.grant) &&
        !same(member.supervisor.grant, scope.grant) && !same(member.supervisor.grant, member.scope.grant) &&
        record.role === "task" && session !== scope.session && origin.conversation === String(member.conversation) &&
        [member.parent, member.conversation].every(n => index(n) && n > 0), "forbidden");
    } else {
      requireEvidence(lead && !admission && !launch && !agent.parent && scope.principal !== agent.id && record.role === "lead" &&
        origin.talk === scope.session && (!origin.conversation || origin.conversation === String(lead.conversation)) &&
        [lead.task, lead.input, lead.conversation].every(n => index(n) && n > 0), "forbidden");
    }
    const history = a.deliveryProof.placements;
    requireEvidence(admission ? history && child && history.length <= a.limits.scan &&
      history.every((p, i) => p.admission.locator.generationTask !== launch?.task &&
        isDeepStrictEqual(p.previous, history[i + 1]?.admission.locator)) &&
      isDeepStrictEqual(placedEnrollment(child.enrollment, admission, history, a.limits.scan), enrollment) :
      !history && (!child || isDeepStrictEqual(child.enrollment, enrollment)), "forbidden");
    if (admission) {
      const { member, placement, locator, work, issuer, sponsor, reporter, original } = admission;
      requireEvidence(child && launch && member && placement && sponsor && same(launch.member, member) &&
        launch.task !== locator.generationTask && same(issuer, launch.issuer) &&
        same(child.parent.origin, original) && sponsor.checkpoint === child.parent.checkpoint &&
        sponsor.submission === child.parent.submission &&
        admission.writer === writer && original.session === scope.session && original.run === run &&
        original.attempt === scope.path.attempt && sponsor.attempt === original.attempt && sponsor.store === a.store &&
        sponsor.run === run && nonblank(sponsor.checkpoint) && sponsor.checkpoint !== checkpoint &&
        nonblank(sponsor.submission) && sponsor.submission !== submission && !admission.steering &&
        locator.action === "admit" && locator.reporting === false && !locator.event && locator.store === a.store &&
        nonblank(locator.checkpoint) && nonblank(locator.assignment) && nonblank(session) &&
        reporter.kind === "reporter" && locator.task === reporter.task && locator.generationTask !== reporter.task &&
        locator.assignment === work.assignment && work.session === session && nonblank(work.piece) && nonblank(work.attempt) &&
        work.run === run && work.job === agent.job && placement.executor === agent.id && placement.generation === scope.generation &&
        placement.conversation === member.conversation && work.conversation === String(member.conversation) &&
        work.conversation === origin.conversation && locator.conversation === member.conversation &&
        locator.submission === placement.submission && nonblank(placement.submission) && placement.submission !== submission &&
        locator.input === placement.input && locator.generationTask === placement.generationTask &&
        [locator.input, locator.generationTask, locator.task, reporter.conversation, member.parent, member.conversation]
          .every(n => n && index(n)), "forbidden");
    }
    if (use.action === "coverage") {
      requireEvidence(!packet && !a.eventDigest && same(target, { space: scope.path.space, kind: "coverage", id: agent.id,
        rev: scope.generation, digest: digest(["coverage", agent.id, [origin, agent.id, null]]) }), "forbidden");
    } else {
      requireEvidence(use.action === "publish" && packet && packet.task === (lead?.task ?? admission?.locator.generationTask ?? launch?.task) &&
        (admission || lead ? packet.input === (lead?.input ?? admission?.locator.input) : index(packet.input) && packet.input > 0) &&
        packet.delivery.conversation === (lead ? String(lead.conversation) : origin.conversation) && packet.delivery.recipient === agent.id &&
        same(packet.event.audience, [agent.id]) && same(packet.event.work, origin) && packet.event.sourceStore === a.store &&
        packet.event.kind === "delivery" && packet.event.generation === scope.generation && same(packet.event.scope, scope.path) &&
        (basis.sources.some(source => same(source, packet.delivery.source)) ||
          admission && record.proofs?.some(source => same(source, packet.delivery.source))) && a.eventDigest === digest(packet.event) &&
        same(target, { space: scope.path.space, kind: "delivery", id: packet.event.id, rev: packet.event.rev,
          digest: a.eventDigest, part: digest(packet) }), "forbidden");
    }
  } else requireEvidence(use.action === "record" && request.inputDigest === use.target.digest, "forbidden");
  requireEvidence(sameScope(request.scope, scope) && request.writer === writer && request.run === run && request.root === a.root
    && request.store === a.store && same(request.agent, agent)
    && same(origin, enrollment.origin) && same(basis, a.basis) && nonblank(checkpoint) && nonblank(submission)
    && producer.submission === submission && producer.attempt === origin.attempt && producer.store === a.store
    && producer.run === run && producer.checkpoint === a.checkpoint
    && origin.session === scope.session && origin.job === agent.job && origin.run === run
    && (origin.conversation === undefined || /^[1-9][0-9]*$/.test(origin.conversation))
    && (use.target.kind === "talk" || a.deliveryProof?.lead ? origin.talk === scope.session && record.role === "lead"
      : !!origin.conversation && !origin.talk && checkpoint === a.checkpoint)
    && (record.lead?.standing ? !!a.leadAccess && record.lead.key === scope.session
      && record.role === "stretch" && record.session === record.lead.standing.session
      && nonblank(record.session) && agent.key === record.lead.standing.key
      && origin.conversation === String(record.lead.standing.conversation)
      : record.session === session && nonblank(record.role))
    && record.parts.length <= a.limits.scan && record.withdrawn.length <= a.limits.scan
    && record.withdrawn.every(nonblank) && (record.proofs?.length ?? 0) <= a.limits.scan, "forbidden");
  const ids = new Set<string>();
  const materials = new Set(basis.sources.map(digest));
  for (const { id, call, fallback, position, material } of record.parts) {
    const key = digest([call, fallback, id]);
    requireEvidence(!ids.has(key) && nonblank(id) && index(call) && call > 0 && typeof fallback === "boolean"
      && index(position.message) && index(position.block) && (position.entry === undefined || index(position.entry))
      && index(position.span.from) && index(position.span.to) && position.span.to >= position.span.from
      && nonblank(position.part) && nonblank(position.digest) && index(material.size)
      && material.source.space === scope.path.space && materials.has(digest(material.source)), "forbidden");
    ids.add(key);
  }
}

// Harness may append mapped dependencies and this placement's explicitly
// held sources. The original read set and source prefix stay unchanged.
export function requestBasis(a: Admission, value: Basis) {
  if (same(a.basis, value)) return true;
  if (!a.enrollment || a.use.kind !== "evidence" || a.use.action !== "record"
    || !same({ ...value, sources: a.basis.sources }, a.basis)
    || !same(value.sources.slice(0, a.basis.sources.length), a.basis.sources)) return false;
  const allowed = new Set<string>();
  if (a.deliveryProof?.admission) for (const ref of a.enrollment.record.proofs ?? []) allowed.add(digest(ref));
  for (const { material, position } of a.enrollment.record.parts) {
    for (const ref of [material.requiredBy, material.recoveryRef, position.alternative]) if (ref) allowed.add(digest(ref));
  }
  return value.sources.slice(a.basis.sources.length).every(ref => allowed.delete(digest(ref)));
}

function matches(a: Admission, { call, plan }: ApprovalPlan, original: ToolAdmission) {
  const expected = plan.units.flatMap((unit, i) => unit.bindingRev ? [i] : []);
  return sameScope(original.scope, a.scope) && same(original.work, a.origin) && same(original.basis, a.basis)
    && original.op === call.op && original.invocation === call.invocation && original.parent === call.parent
    && same(original.approvals, plan.approvals) && original.intents.length === plan.units.length
    && original.fences.length === expected.length && expected.every((i, position) => {
      const fence = original.fences[position];
      const intent = original.intents[i];
      const unit = plan.units[i];
      return fence && intent && unit && fence.index === i && fence.id === digest([a.scope, intent, unit.action, unit.bindingRev])
        && unit.action === fence.action && unit.bindingRev === fence.bindingRev && fence.op === call.op
        && same(fence.scope, a.scope.path) && same(fence.grant, a.scope.grant) && same(fence.basis, a.basis);
    })
    && plan.units.every((unit, i) => {
      const intent = original.intents[i];
      return intent && intent.index === i && intent.op === call.op && intent.actor === a.scope.principal
        && same(intent.origin, a.origin) && same(intent.basis, a.basis) && intent.kind === unit.kind
        && intent.target === unit.target.id && same(intent.consentRef ?? null, unit.consentRef ?? null);
    });
}

export function preview(call: Omit<ProducerCall, "op" | "invocation">, scope: Admission["scope"],
  grant: Pick<CorrectionGrant, "source" | "version" | "selected"> & { firstInvocation?: string }, invocation?: string) {
  const { source, firstInvocation, version } = grant;
  const args = call.args;
  if (!scope.chat || call.name !== "correction_preview" || call.from !== "host" || call.tier !== "read"
    || call.right !== undefined || call.requiredRight !== undefined || call.permission !== undefined
    || call.permissions !== undefined || call.actions !== undefined || call.switchable !== undefined
    || source.space !== scope.path.space || ![source.id, source.kind, source.rev, source.digest, version].every(nonblank)
    || !args || typeof args !== "object" || Array.isArray(args)
    || (call.gateArgs !== undefined && !same(call.gateArgs, args))) return false;
  if (grant.selected) return call.parent === undefined && firstInvocation === invocation
    && args.selected === true && Object.keys(args).length === 1;
  return args.ref === source.id && args.rev === source.rev && Object.keys(args).every(k => ["ref", "rev", "cursor"].includes(k))
    && (Object.hasOwn(args, "cursor") ? nonblank(args.cursor) && nonblank(firstInvocation) && firstInvocation !== invocation
      : firstInvocation === invocation);
}

export function correction(op: Operation | undefined, admission: ToolAdmission) {
  if (!op?.current()) return;
  const approved = op.dispatched(admission.op);
  const grant = approved?.read?.correction;
  if (approved && grant && matches(op.facts, approved, admission) && op.current()) {
    if (grant.selected && !op.claimSelection(admission)) return;
    return structuredClone({ ...grant, call: approved.call, checkpoint: op.facts.checkpoint });
  }
}

// A kept task parks and resumes on Pi's keyed continuation. It has no
// destination effects. Only this exact, independently approved call can do so.
function taskPlan(a: Admission, { call, task, plan }: ApprovalPlan) {
  const { args } = call;
  if (!task || task.settlement || call.name !== "task" || call.from !== "rph" || call.tier !== "read" || call.parent !== undefined ||
    call.requiredRight !== "start" || call.right !== "yes" || call.gateArgs !== undefined || call.switchable ||
    call.actions || call.permission || call.permissions || !a.registry.actions.includes("start") || plan.units.length ||
    !nonblank(task.call) || !nonblank(call.invocation) ||
    !args || typeof args !== "object" || Array.isArray(args) || Object.hasOwn(args, "into") ||
    !Array.isArray(args.pieces) || !args.pieces.length ||
    args.pieces.length > Math.min(a.limits.pieces, a.limits.scan) ||
    !args.pieces.every(piece => piece && typeof piece === "object" && !Array.isArray(piece) &&
      piece.keep === true && !piece.fork && !Object.hasOwn(piece, "into"))) return;
  return args.pieces;
}

// A take-up, delivery report or settlement for a member session needs the
// original sponsor on this opening. Do not elect a parent by actor or run.
export function sponsorOf(app: App, operations: ReadonlySet<Operation>, facts: Admission) {
  const proof = facts.assignment;
  if (!proof?.member) return;
  const { member, sponsor, original, writer } = proof;
  requireEvidence(sponsor && operations.size <= facts.limits.scan, "forbidden");
  let parent: Operation | undefined;
  for (const candidate of operations) {
    const { enrollment, producer, agent, root } = candidate.facts;
    if (!enrollment || !same(producer, sponsor)) continue;
    requireEvidence(!parent && root === facts.root && sameScope(candidate.scope, enrollment.request.scope) &&
      supervised(enrollment, member, proof.issuer) &&
      same(enrollment.origin, original) && enrollment.request.writer === writer &&
      agent?.id === member.agent?.parent && candidate.current(), "forbidden");
    parent = candidate;
  }
  requireEvidence(parent, "forbidden");
  let child: Operation | undefined;
  for (const candidate of parent.children.values()) {
    const { enrollment, agent, scope } = candidate.facts;
    if (!same(agent, member.agent)) continue;
    requireEvidence(!child && enrollment && enrollment.record.session === member.scope.session &&
      enrollment.origin.conversation === String(member.conversation) && !same(scope.grant, member.scope.grant), "forbidden");
    child = candidate;
  }
  // A resumed job may recover its original dispatch at runner construction.
  // A Talk admission is single-use and must still hold the first capture.
  requireEvidence(child || parent.facts.agent?.job && proof.locator.action === "admit", "forbidden");
  if (!child || proof.locator.action !== "admit") return { parent, child };
  const pin = child.facts.deliveryProof?.child;
  requireEvidence(pin, "forbidden");
  const { slot, task, conversation } = pin.launch;
  const issuer = parent.held.child?.(app.db, pin.approval.call.invocation, slot, { parent: pin.launch.parent, task, conversation });
  requireEvidence(issuer, "forbidden");
  const placements = chain(app, issuer, proof, facts.limits);
  const saved = structuredClone(issuer.launch?.(app.db));
  requireEvidence(saved && isDeepStrictEqual(saved.member, member) && isDeepStrictEqual(saved.issuer, proof.issuer) &&
    index(saved.task) && saved.task > 0 && saved.task !== task &&
    placements.every(p => p.admission.locator.generationTask !== saved.task), "forbidden");
  placedEnrollment(pin.enrollment, proof, placements, facts.limits.scan);
  const head = placements[0];
  requireEvidence(facts.use.kind === "work" && facts.use.target.digest === digest(head), "forbidden");
  // A continuation enters while the original operation is still open. A
  // historical credential alone cannot start the next tool generation.
  let prior: Operation | undefined;
  for (const other of operations) {
    const before = other.facts.assignment;
    if (!before?.member || before.locator.action !== "admit" || before.locator.submission !== proof.locator.submission) continue;
    requireEvidence(!prior && head.continued && other.sponsor?.child === child &&
      isDeepStrictEqual(before, placements[1]?.admission) && isDeepStrictEqual(other.facts.basis, facts.basis), "forbidden");
    prior = other;
  }
  const operation = prior?.children.get(digest([pin.approval.call.invocation, slot]));
  if (head.continued) requireEvidence(operation && !operation.continuation &&
    isDeepStrictEqual(operation.dispatched(head.continued.call.op), head.continued), "forbidden");
  const current = () => (!prior || prior.current()) && isDeepStrictEqual(pin, issuer.current(app.db)) &&
    isDeepStrictEqual(saved, issuer.launch?.(app.db)) && currentChain(app, issuer, placements);
  const advance = operation && (() => {
    requireEvidence(!operation.continuation && operation.current() && current(), "forbidden");
    operation.continuation = placements;
  });
  return { parent, child, current, advance, capture: { pin, saved, placements } };
}

// The held owner selects the exact operation. Pi's private comparison supplies
// the two inputs which cannot be reconstructed from public tool arguments.
export function deskTarget(space: string, call: ProducerCall, grant: Omit<DeskGrant, "approval">) {
  const { chat, checkpoint, stamp, reality, previous } = grant;
  return { space, kind: "desk", id: previous?.receipt.undoGroup ?? chat, rev: digest(stamp),
    digest: digest([call.op, call.invocation, call.parent ?? null, grant.operation, chat, checkpoint, reality, previous ?? null]) };
}

export function deskResolution(grant: DeskGrant) {
  return { chat: grant.chat, tool: grant.operation.name, args: grant.operation.args, stamp: grant.stamp, reality: grant.reality,
    checkpoint: grant.checkpoint, approval: digest([grant.policy, grant.approval]), previous: grant.previous ? digest(grant.previous) : null };
}

export function deskUnit(a: Pick<Admission, "scope" | "root" | "store" | "actor" | "agent" | "origin" | "use" |
  "checkpoint" | "producer" | "enrollment" | "registry" | "basis">, approved: ApprovalPlan, proof: CallProof | undefined): Unit {
  const { scope, origin, enrollment, producer } = a;
  const { call, plan, desk } = approved;
  const unit = plan.units[0];
  requireEvidence(a.use.kind === "evidence" && a.use.action === "record" && desk && enrollment && producer && !("root" in origin) && proof && /^[a-f0-9]{64}$/.test(proof.identity)
    && proof.argsDigest === digest(call.gateArgs === undefined ? [call.args] : [call.args, call.gateArgs])
    && same(desk.operation, { name: call.name, args: call.args })
    && !approved.read && call.from === "host" && call.tier === "write" && deskTool(call.name)
    && isRecord(call.args) && !Object.hasOwn(call.args, "into") && (call.gateArgs === undefined || same(call.gateArgs, call.args))
    && call.permission === undefined && call.permissions === undefined && call.right === undefined && call.requiredRight === undefined
    && same(call.actions, [call.name]) && !call.switchable && plan.units.length === 1 && unit && unit.local === false
    && unit.action === call.name && unit.kind === call.name && unit.bindingRev === desk.approval.bindingRev
    && nonblank(desk.stamp) && nonblank(desk.reality) && nonblank(desk.chat) && scope.chat === desk.chat && !scope.turn
    && (call.args.chat === undefined || call.args.chat === desk.chat) && desk.checkpoint === enrollment.checkpoint
    && same(unit.target, deskTarget(scope.path.space, call, desk))
    && (!scope.path.reality || scope.path.reality === desk.reality) && same(unit.resolved, deskResolution(desk))
    && unit.consentRef === undefined && plan.approvals.some(ref => same(ref, desk.policy)) && desk.approval.pinned.some(ref => same(ref, unit.target))
    && plan.approvals.every(ref => desk.approval.pinned.some(pin => same(pin, ref)))
    && desk.approval.resources.length && !desk.approval.release && desk.approval.checks.length
    && desk.approval.checks.every(check => check.status === "satisfied"), "forbidden");
  const { previous } = desk;
  if (call.name === "gm_edit_undo") {
    requireEvidence(previous && previous.receipt.undoGroup === unit.target.id && unit.target.id.startsWith("desk:")
      && call.args.edit === unit.target.id && previous.request.intent.op === previous.receipt.op
      && previous.request.intent.index === previous.receipt.index && previous.request.intent.actor === scope.principal
      && previous.request.intent.target === desk.chat && deskTool(previous.request.intent.kind)
      && previous.request.intent.kind !== call.name && previous.request.action === previous.request.intent.kind
      && previous.request.mode === "paired" && previous.receipt.attempt === previous.request.intent.origin.attempt
      && ["committed", "placed"].includes(previous.receipt.state) && previous.receipt.changes.length, "forbidden");
  } else requireEvidence(!previous && unit.target.id === desk.chat, "forbidden");
  const { action, kind, bindingRev, target, local, resolved } = unit;
  const args: JsonValue = JSON.parse(encode([proof.identity, proof.argsDigest, resolved,
    { action, bindingRev, target, local }, digest([plan.approvals])]));
  const intent = { op: call.op, index: 0, actor: scope.principal, origin, basis: a.basis, kind,
    target: target.id, argsDigest: digest(args) };
  const custody = digest([scope, a.root, a.store, a.actor, a.agent, a.checkpoint, producer, enrollment, a.registry, a.use]);
  return { args, policy: desk.policy, approval: desk.approval, beats: null,
    request: { intent, action, mode: "paired" }, desk: { proof, approved, custody, record: a.use } };
}

export function producerPort(app: App, clock: Clock, local: AsyncLocalStorage<Operation>,
  connection: () => ContractFences | undefined, issuer?: LeadIssuer, turn?: ProducerPort["turn"],
  choose?: (op: Operation) => Promise<void>) {
  const preparing = new WeakMap<Operation, DeskSlot>();
  const dispatched = new WeakMap<Operation, Map<string, ToolAdmission>>();
  function source() {
    const op = local.getStore();
    if (op?.facts.enrollment && op.facts.use.kind === "evidence" && op.facts.use.action === "record" && op.current()) return op;
  }

  async function enter<T>(parent: Operation, use: Extract<AuthorityUse, { kind: "effect" | "recover" }>,
    run: () => Promise<T>) {
    const peer = connection();
    const { held, facts } = parent;
    const { op, index } = use.kind === "effect" ? use.intent : use;
    const approval = parent.approval(op);
    requireEvidence(peer && parent.open && parent.retained() && facts.producer, "unresolved");
    const placement = use.kind === "effect" && use.action === "reply.release" && use.local
      && use.intent.kind === use.action && index === 0 && parent.placement?.unit.request.intent.op === op
      ? parent.placement : undefined;
    const original = () => placement ? held.releaseUnit?.(app.db, structuredClone(placement.request), placement.bindingRev,
      structuredClone(placement.candidate), structuredClone(parent.leadBinding?.release))
      : held.unit?.(app.db, op, index);
    const slot = parent.slot(op);
    const retained = original;
    const known = retained();
    if (known?.desk) parent.evidence.bounded(known);
    const saved = structuredClone(known);
    const binding = slot?.unit ?? saved;
    if (binding?.desk || deskTool(binding?.request.intent.kind ?? "")) {
      requireEvidence(binding?.desk && index === 0 && (saved ? same(saved, binding) : slot && !slot.fence && use.kind === "effect")
        && same(binding, deskUnit(facts, binding.desk.approved, binding.desk.proof))
        && same(binding.desk.approved, held.approved?.(app.db, structuredClone(binding.desk.approved.call))), "forbidden");
    }
    const next: Admission = { ...facts, use, binding, beats: binding?.beats, catalog: undefined };
    const outline = !binding && use.kind === "recover" && approval?.plan.units.length ? held.outline : undefined;
    const settlement = () => !!outline && !!approval && parent.dispatched(op) === approval
      && outline === held.outline && outline.settles(approval) && parent.current();
    if (use.kind === "effect") {
      const unit = approval?.plan.units[index];
      requireEvidence((placement ? same(binding, placement.unit) && same(binding?.request.intent, use.intent)
        : unit && unit.action === use.action && unit.bindingRev === use.bindingRev && unit.local === use.local
        && unit.target.id === use.intent.target && unit.kind === use.intent.kind
        && same(unit.consentRef, use.intent.consentRef)) && parent.current(), "forbidden");
      validate(next, { kind: "producer", user: facts.scope.user, producer: facts.producer });
    } else if (binding) {
      validate(next, { kind: "recover", user: facts.scope.user, key: { store: facts.store, op, index } });
    } else {
      requireEvidence(index === 0 && approval && (!approval.plan.units.length || settlement()), "unresolved");
    }
    // Only the original held owner can reconcile a reserved key. Harness
    // independently checks its durable invocation, memo and custody first.
    const matches = placement && held.outline
      ? (a: unknown, b: unknown) => Bun.deepEquals(a, b, true) : same;
    const approved = () => placement ? matches(binding, placement.unit)
      : !!approval && same(approval, held.approved?.(app.db, structuredClone(approval.call)));
    const stillBound = () => {
      const now = retained();
      return saved || !binding?.desk ? matches(saved ?? null, now ?? null) : now ? same(binding, now) : !slot?.fence;
    };
    const check = (placing?: string) => connection() === peer && parent.open && parent.retained()
      && (use.kind === "recover" ? !outline || settlement() : approved()
        && (placing ? parent.valid(placing) : parent.current()))
      && stillBound() && (!binding?.desk || !!held.approved && same(binding.desk.approved,
        held.approved(app.db, structuredClone(binding.desk.approved.call))) && (placing ? parent.valid(placing) : parent.current())
        && (use.kind !== "recover" || !!placing || !!binding.desk.approved.desk && parent.evidence.compare({
          ...facts.basis, sources: [...binding.desk.approved.plan.approvals, ...binding.desk.approved.desk.approval.pinned],
        }).status === "current")) && parent.open && parent.retained();
    const child = new Operation(app, clock, checkedCut(next, placement && parent.held.outline ? binding?.beats : undefined),
      held, peer, check, parent.retained);
    if (slot) preparing.set(child, slot);
    try {
      requireEvidence(child.current(), "unresolved");
      const result = await local.run(child, run);
      requireEvidence(child.current(), "unresolved");
      return result;
    } finally { child.close(); }
  }

  const child: ChildCapture = (launch, physical, capture, phase) => {
    const active = local.getStore();
    requireEvidence(active && active.current(), "forbidden");
    const placed = active.facts.assignment;
    const parent = placed ? active.sponsor?.parent : source();
    if (placed) {
      const { member, locator } = placed;
      requireEvidence(capture && phase && member && locator.action === "admit" && locator.input &&
        member.conversation === launch.conversation && member.parent === launch.parent &&
        member.scope.session === launch.session && same(member.agent, launch.agent), "forbidden");
    }
    const peer = connection();
    requireEvidence(parent && peer && physical() && parent.retained(), "forbidden");
    const { facts, held } = parent;
    const { scope, agent, enrollment, root, store, limits, registry, run } = facts;
    const { user, chat, session, turn } = scope;
    const { slot, conversation } = launch;
    requireEvidence(enrollment && agent && run && same(launch.scope, { user, chat, session, turn }) &&
      Object.hasOwn(launch.scope, "chat") && launch.run === run && launch.agent.parent === agent.id &&
      launch.agent.id !== agent.id && launch.agent.job === agent.job && launch.role === "task" &&
      launch.kept && !launch.fork && nonblank(launch.session) && launch.session !== session &&
      index(slot) && slot < limits.pieces && [launch.parent, launch.task, conversation].every(n => index(n) && n > 0) &&
      conversation !== launch.parent &&
      (!enrollment.origin.conversation || enrollment.origin.conversation === String(launch.parent)), "forbidden");
    const invocation = digest([scope, launch.parent, launch.task]);
    const key = digest([invocation, slot]);
    const issuer = held.child?.(app.db, invocation, slot, { parent: launch.parent, task: launch.task, conversation });
    const proof = structuredClone(issuer?.current(app.db));
    requireEvidence(issuer && proof && same(proof.launch, launch) && same(proof.parent, enrollment), "forbidden");
    parent.evidence.bounded(proof);
    const { approval, enrollment: own } = proof;
    const { call, task } = approval;
    const piece = taskPlan(facts, approval)?.[slot];
    const prior = parent.approval(call.op);
    const dispatch = dispatched.get(parent)?.get(call.op);
    requireEvidence(task && task.call === launch.call && call.invocation === invocation && nonblank(call.op) &&
      piece && typeof piece === "object" && !Array.isArray(piece) && piece.keep === true && !piece.fork &&
      (piece.agent === undefined ? agent.definition : piece.agent) === launch.agent.definition &&
      (prior ? same(prior, approval) && dispatch && (!proof.replay || same(proof.replay, dispatch))
        : agent.job && proof.replay && matches(facts, approval, proof.replay)), "forbidden");
    const { request, origin, checkpoint, basis, submission, record } = own;
    const actor = launch.agent.id;
    const grant = request.scope.grant;
    requireEvidence(sameScope(request.scope, { ...scope, principal: actor, grant }) && !same(grant, scope.grant) &&
      request.writer === enrollment.request.writer && (!placed || placed.writer === request.writer &&
        !same(grant, active.scope.grant)) && own.checkpoint !== facts.checkpoint &&
      request.inputDigest === digest(piece) && record.role === launch.role && origin.conversation === String(conversation) &&
      origin.attempt === scope.path.attempt && !origin.talk, "forbidden");
    const producer = { store, checkpoint, submission, attempt: origin.attempt, run };
    const next: Admission = { scope: request.scope, agent: launch.agent, actor, recipient: actor, root, store, run,
      producer, origin, checkpoint, enrollment: own, basis, limits, registry, use: { kind: "evidence", action: "record",
        target: { space: scope.path.space, kind: "task", id: actor, rev: checkpoint, digest: request.inputDigest } } };
    validate(next, { kind: "producer", user, producer });
    enrolled(next, request.writer, launch.session);
    const retained = () => connection() === peer && parent.open && parent.retained() && physical();
    // parent.current() checks the enrolled policy along with its other
    // record proofs. Only additional approval references need a second walk.
    const extra = approval.plan.approvals.filter(ref => !enrollment.record.proofs?.some(pin => same(pin, ref)));
    const check = () => retained() && parent.current() && isDeepStrictEqual(proof, issuer.current(app.db)) &&
      isDeepStrictEqual(approval, held.approved?.(app.db, structuredClone(call))) &&
      (!extra.length || parent.evidence.compare({ ...facts.basis, sources: extra }).status === "current");
    requireEvidence(check(), "forbidden");
    const placements = placed && chain(app, issuer, placed, limits);
    if (placements) {
      const allowed = new Set(active.facts.basis.sources.map(digest));
      requireEvidence(active.facts.use.kind === "work" && active.facts.use.target.digest === digest(placements[0]) &&
        placements[0].proofs.every(ref => allowed.delete(digest(ref))), "forbidden");
    }
    const enter = (owner: Operation, valid: (operation: Operation) => boolean) => {
      const admission = owner === active && placed ? placed : null;
      const captured: Admission = { ...next, deliveryProof: { child: proof, admission, placements: admission ? placements : undefined },
        enrollment: admission && placements ? placedEnrollment(own, admission, placements, limits.scan) : own };
      const prior = owner.children.get(key);
      if (prior) {
        requireEvidence(same(prior.facts, captured) && prior.current(), "forbidden");
        return prior;
      }
      requireEvidence(capture && owner.children.size < limits.scan, "forbidden");
      const childHold: Held = {
        current: () => valid(op) ? captured : undefined, release() {},
        approved(db, call) {
          if (!admission || !placements || !phase || !call.requiredRight) return;
          const result = issuer.approved?.(db, structuredClone(admission.locator), call);
          if (!result?.read || result.task || result.plan.units.length) return;
          phase(placements, call.requiredRight);
          return result;
        },
        visible: (db, s, to, ref) => issuer.visible(db, s, to, ref), external: (db, ref) => issuer.external(db, ref),
        provenance: () => undefined, destination: () => undefined, attest: () => false, observed: () => false,
        intake() { requireEvidence(false, "forbidden"); },
      };
      const op: Operation = new Operation(app, clock, captured, childHold, peer, () => valid(op), retained);
      owner.children.set(key, op);
      requireEvidence(op.current(), "forbidden");
      return op;
    };
    // The parent's credential survives a single placement. A reconstructed
    // runner additionally loses its authority when that placement ends.
    if (placed && !parent.children.has(key)) requireEvidence(proof.replay, "forbidden");
    const original = enter(parent, check);
    const op = phase ? enter(active, operation => {
      const history = operation.continuation ?? placements;
      if (!history || !active.open || !original.current() || !check() || !currentChain(app, issuer, history)) return false;
      phase(history);
      return true;
    }) : original;
    if (capture) local.run(op, capture);
    else issuer.saved?.(app.db);
    requireEvidence(op.current(), "forbidden");
    if (dispatch) return digest(dispatch);
  };

  const desk: DeskRunner = async (ctx, name, args, run) => {
    const parent = source();
    const { admission, signal } = ctx;
    signal.throwIfAborted();
    requireEvidence(parent && admission, "forbidden");
    const approved = parent.dispatched(admission.op);
    const slot = parent.slot(admission.op);
    const grant = approved?.desk;
    requireEvidence(approved && grant && slot?.fence && !slot.used && same(slot.unit.desk?.approved, approved)
      && matches(parent.facts, approved, admission) && same(admission.fences, [slot.fence])
      && same(admission.intents, [slot.unit.request.intent]) && approved.call.name === name && same(approved.call.args, args)
      && same(parent.facts.agent, ctx.agent) && ctx.run === parent.facts.run && ctx.scope.session === parent.scope.session
      && ctx.scope.user === parent.scope.user && ctx.scope.chat === grant.chat && ctx.scope.turn === undefined, "forbidden");
    slot.used = true;
    const { intent, action } = slot.unit.request;
    const fence = slot.fence;
    return enter(parent, { kind: "effect", intent, action, bindingRev: fence.bindingRev, local: false }, async () => {
      const active = local.getStore();
      requireEvidence(active && active.effects.owns(fence) && slot.unit.args !== undefined, "forbidden");
      const current = () => !signal.aborted && active.current() && active.effects.owns(fence);
      const execution: DeskExecution = {
        target: structuredClone(approved.plan.units[0]!.target), effects: active.effects,
        command: { action, intent: structuredClone(intent), args: structuredClone(slot.unit.args), mode: "paired" },
        stamp: grant.stamp, reality: grant.reality, version: structuredClone(grant.previous?.receipt), current,
      };
      try {
        return await run(execution);
      } finally {
        // An invalid domain operation can return before the writer runs.
        // Give up only this still-owned first reservation.
        if (active.current() && active.effects.owns(fence)) {
          await active.effects.abort(intent.op, intent.index, signal.aborted ? "cancelled" : "refused");
        }
      }
    });
  };

  const producer: ProducerPort = {
    turn,
    contractTools: issuer && contractTools(app, clock, local, connection, issuer, (op, admission, phase) => {
      const approved = op.dispatched(admission.op);
      return !!approved && matches(op.facts, approved, admission)
        && same(approved, op.held.approved?.(app.db, structuredClone(approved.call)))
        && (op.facts.leadAccess?.output?.choose && approved.call.name === "workflow" && !!approved.read
          || !!op.held.outline?.calls.has(admission.op)
          || !!op.facts.leadAccess?.permissions.some(p => same(p.call, approved.call) && p.phases.includes(phase)));
    }, choose),
    capture() {
      const parent = source();
      if (!parent) return;
      return async run => {
        const use = parent.facts.use;
        requireEvidence(parent.open && parent.retained() && connection() &&
          (use.kind !== "evidence" || use.action !== "record" || use.target.kind !== "task" || parent.current()), "forbidden");
        if (parent.held.inspectDraft) {
          requireEvidence(parent.current(), "forbidden");
          await local.run(parent, parent.held.inspectDraft);
          requireEvidence(parent.current(), "stale");
        }
        return local.run(parent, run);
      };
    },
    field(name) {
      const op = local.getStore();
      const use = op?.facts.use;
      return nonblank(name) && use?.kind === "evidence" && use.action === "range"
        && op?.facts.field === name && op.current();
    },
    record() {
      const current = local.getStore();
      if (current?.facts.deliveryProof?.child && current.current()) return structuredClone(current.facts.enrollment?.record);
      // A nested contract or effect rechecks the original submission
      // while the child lease is current. This supplies its observation
      // only. Authorization still requires the record operation itself.
      const use = current?.facts.use;
      const nested = current?.held.briefing && (use?.kind === "artifact" || use?.kind === "effect");
      const op = nested ? current : source();
      if (nested && !op?.current()) return;
      const original = op?.facts.enrollment?.record;
      const briefing = op?.held.briefing;
      const record = original && briefing ? { ...original, briefing: briefing.record() } : original;
      const head = op?.verifiedDraft();
      if (!head || !record) return structuredClone(record);
      if (!op?.current()) return;
      // The release cut verifies both windows through the original
      // producer record. Only include the checked, bound parts at tell.
      const cut = op.held.outline?.releaseProofs(op.leadBinding?.release);
      const proofs = [...record.proofs ?? [], head, ...cut ?? []];
      if (proofs.length > op.facts.limits.scan) return;
      return structuredClone({ ...record, proofs });
    },
    async authorize(call, original, proof) {
      const op = source();
      if (!op || !nonblank(call.name) || !nonblank(call.op) || !nonblank(call.invocation)) return;
      const briefing = op.held.briefing;
      if (briefing && !briefing.compare(proof?.briefing)) return;
      op.evidence.bounded(call);
      call = structuredClone(call);
      if (original) {
        op.evidence.bounded(original);
        original = structuredClone(original);
      }
      // Installed Tasks require the verified call from the writer on both
      // decisions. A read approval or an argument cannot supply it.
      const task = call.name === "task" && (op.held.prepareTask || op.held.prepareRead || op.held.dispatchTalk);
      if (task) {
        if (!op.held.prepareTask || !proof || !nonblank(proof.call) || !nonblank(proof.identity) || !nonblank(proof.argsDigest)) return;
        const prior = op.approval(call.op);
        if (original && (!prior || prior.task?.call !== proof.call || !matches(op.facts, prior, original))) return;
        if (!await op.held.prepareTask(structuredClone(call), op.facts.checkpoint, !!original, () => op.current(), structuredClone(proof))
          || !op.current()) return;
      } else if (op.held.prepareRead && (!await op.held.prepareRead(structuredClone(call), op.facts.checkpoint, !!original, () => op.current())
        || !op.current())) return;
      const approved = structuredClone(op.held.approved?.(app.db, structuredClone(call)));
      if (!approved || task && approved.task?.call !== proof?.call || !same(approved.call, call) || !op.current()) return;
      op.evidence.bounded(approved);
      const { plan, read } = approved;
      if (call.parent && op.held.outline) {
        const carrier = Array.from(op.held.outline.calls.values()).find(p => p.call.invocation === call.parent);
        if (!carrier || !op.dispatched(carrier.call.op)) return;
      }
      if (op.leadBinding && call.from === "rph" && read) {
        // These tools run in the read tier, but their corresponding draft
        // and release operations still belong to the selected workflow.
        const action = call.name === "write_reply" ? "draft.accept" : call.name === "reply_edit" ? "draft.edit"
          : call.name === "reply_release" ? "reply.release" : undefined;
        if (action) {
          const check = await op.leadBinding.before(action);
          if (!op.current() || check && check.status !== "satisfied") return;
        }
      }
      if (op.leadBinding && call.name === "workflow") {
        const args = call.args;
        if (!read || !args || typeof args !== "object" || Array.isArray(args)
          || args.name !== undefined && args.name !== op.facts.leadAccess?.output?.binding.workflow.id) return;
        if (args.phase !== undefined) {
          if (typeof args.phase !== "string" || !nonblank(args.phase) || args.phase !== args.phase.trim()) return;
          const check = await op.leadBinding.before("phase." + args.phase);
          if (!op.current() || check && check.status !== "satisfied") return;
        }
      }
      let slot: DeskSlot | undefined;
      if (deskTool(call.name) || approved.desk) {
        if (!proof) return;
        op.evidence.bounded(proof);
        const unit = deskUnit(op.facts, approved, structuredClone(proof));
        op.evidence.bounded(unit);
        const prior = op.slot(call.op);
        if (prior && !same(prior.unit, unit)) return;
        if (original) {
          if (!same(op.held.unit?.(app.db, call.op, 0), unit) || !same(original.intents, [unit.request.intent]) || !matches(op.facts, approved, original)) return;
          if (prior) {
            if (!prior.fence || !same(original.fences, [prior.fence])) return;
          } else {
            // Re-entry without our live prepare may prove a closed answer.
            // It cannot create a dispatch slot, even with an identical pending row.
            slot = { unit, used: true, fence: original.fences[0] };
          }
        }
        slot ??= prior ?? { unit, used: false };
      }
      if (call.name === "correction_preview" && (!read?.correction || plan.units.length)) return;
      const refs = [...plan.approvals];
      if (approved.task) {
        if (read || !taskPlan(op.facts, approved)) return;
      } else if (!plan.units.length) {
        if (!read || ["task", "sub"].includes(call.name) || ["say", "delegate", "work_wait"].includes(call.name)
          || call.tier !== "read" || call.actions !== undefined || call.switchable !== undefined
          || call.permission !== undefined || call.permissions !== undefined
          || [call.args, call.gateArgs].some(v => v && typeof v === "object" && Object.hasOwn(v, "into"))
          || read.requiredRight !== call.requiredRight || read.right !== call.right
          || (call.requiredRight === undefined ? call.right !== undefined : !nonblank(call.requiredRight) || !nonblank(call.right))) return;
        if (read.correction) {
          if (!op.held.prepareRead || !op.facts.enrollment?.authorization || op.facts.use.kind !== "evidence"
            || op.facts.use.target.kind !== "talk" || !same(plan.approvals, [read.policy, read.correction.source])
            || !preview(call, op.scope, read.correction, call.invocation)) return;
        } else if (op.facts.deliveryProof?.admission) {
          const member = op.facts.deliveryProof.admission.member;
          if (call.from !== "host" || call.parent || call.right !== "yes" || !call.requiredRight ||
            !member?.limits.rightsLimit.includes(call.requiredRight)) return;
        } else if (call.from !== "rph") return;
        refs.push(read.policy);
      } else if (read) return;
      for (const unit of plan.units) {
        refs.push(unit.target);
        if (unit.consentRef) refs.push(unit.consentRef);
        if (!op.facts.registry.actions.includes(unit.action) || call.actions && !call.actions.includes(unit.action)
          || unit.target.space !== op.scope.path.space
          || unit.bindingRev && typeof unit.local !== "boolean") return;
        if (op.leadBinding) {
          if (unit.bindingRev !== undefined && unit.bindingRev !== op.leadBinding.revision) return;
          const check = await op.leadBinding.before(unit.action);
          if (!op.current() || check && (check.status !== "satisfied" || unit.bindingRev !== check.bindingRev)) return;
        }
      }
      if (op.leadBinding && !same(approved, op.held.approved?.(app.db, structuredClone(call)))) return;
      if (refs.length && op.evidence.compare({ ...op.facts.basis, sources: refs }).status !== "current") return;
      if (!op.current()) return;
      const prior = op.approval(call.op);
      if (prior && !same(prior, approved) || original && (!prior && !slot?.used || !matches(op.facts, approved, original))) return;
      if (original && !approved.task && op.held.dispatchTalk) {
        if (!await op.held.dispatchTalk(structuredClone(call), () => op.current())
          || !op.current() || !same(approved, op.held.approved?.(app.db, structuredClone(call)))
          || op.evidence.compare({ ...op.facts.basis, sources: refs }).status !== "current" || !op.current()) return;
      }
      if (original && approved.task) {
        const receipts = dispatched.get(op) ?? new Map<string, ToolAdmission>();
        const stored = receipts.get(call.op);
        if (stored && !same(stored, original)) return;
        receipts.set(call.op, structuredClone(original));
        dispatched.set(op, receipts);
      }
      if (briefing !== op.held.briefing || briefing && !briefing.compare(proof?.briefing)) return;
      op.pin(approved, !!original, slot);
      return structuredClone(plan);
    },
    async replay(admission, receipts) {
      const parent = source();
      const slot = parent && parent.slot(admission.op);
      const approved = parent?.dispatched(admission.op);
      const [receipt] = receipts;
      requireEvidence(parent && approved?.desk && slot?.used && slot.fence && receipt && receipts.length === 1
        && same(approved, slot.unit.desk?.approved) && matches(parent.facts, approved, admission)
        && same(admission.intents, [slot.unit.request.intent]) && same(admission.fences, [slot.fence]), "forbidden");
      const outcome = parent.effects.settledDesk(slot.unit, receipt, slot.fence);
      requireEvidence(outcome && parent.current(), "unresolved");
      return deskAnswer(outcome);
    },
    async effect(use, run) {
      const parent = source();
      requireEvidence(parent, "forbidden");
      return enter(parent, structuredClone(use), run);
    },
    async prepare() {
      const active = local.getStore();
      const use = active?.facts.use;
      requireEvidence(active && use?.kind === "effect" && active.current(), "unresolved");
      if (!use.local) {
        const slot = preparing.get(active);
        requireEvidence(!active.facts.binding?.desk || slot && !slot.fence && !slot.used, "conflict");
        const answer = await active.effects.reserve();
        if (slot && answer.prepared) slot.fence = structuredClone(answer.fence);
        return answer;
      }
      return active.effects.prepare(active.scope, use.intent, use.action, { bindingRev: use.bindingRev });
    },
    async refused(id) {
      const active = local.getStore();
      return !!active?.current() && active.facts.use.kind === "effect" && active.effects.denied(id);
    },
    async recover(op, i, run) {
      const active = local.getStore();
      requireEvidence(active && nonblank(op) && index(i), "unresolved");
      const { use } = active.facts;
      if (use.kind === "recover" && use.op === op && use.index === i && active.current()) return run();
      requireEvidence(active.facts.enrollment && (use.kind === "evidence" && use.action === "record"
        || use.kind === "recover" && use.op === op), "unresolved");
      return enter(active, { kind: "recover", op, index: i }, run);
    },
    async reconcile(intent, action, id, mode) {
      const active = local.getStore();
      const request = active?.facts.binding?.request;
      requireEvidence(active && active.facts.use.kind === "recover" && request && same(request.intent, intent)
        && request.action === action && active.current(), "unresolved");
      if (active.facts.binding?.desk && mode === "cancel") {
        const decision = await active.effects.decision(active.scope, intent.op, intent.index);
        if (decision?.state === "unresolved" && decision.fence === id) {
          await active.effects.abort(intent.op, intent.index, "cancelled");
        }
      }
      const answer = await active.effects.recover(intent.op, intent.index);
      requireEvidence(active.current() && answer?.fence === id, "unresolved");
      return answer;
    },
  };
  function dispatch(operation: Operation, id: string) {
    const approval = operation.dispatched(id);
    const receipt = dispatched.get(operation)?.get(id);
    if (approval?.task && receipt && matches(operation.facts, approval, receipt))
      return { approval: structuredClone(approval), receipt: digest(receipt) };
  }
  return { producer, child, dispatch, desk };
}
