// §5.contracts. Compare the independent writer snapshot before giving a
// participant any access. Keep every check synchronous inside the writer.
import type { AuthorityLimits, Ref, TrustedRunScope, WorkRef } from "rp-harness/contract";
import { checksFor, nonblank } from "../evidence/journal";
import { digest, requireEvidence, same, sources } from "../evidence/scope";
import type { Read } from "../panes/selection";
import type { Admission, Lookup } from "./types";

const bounds: (keyof AuthorityLimits)[] = ["rows", "bytes", "scan", "preview", "chunk", "nodes", "depth",
  "documentBytes", "pieces", "observers", "graph", "inputBytes", "minCheckMs", "maxCheckMs", "retryMs"];

function reference(ref: Ref, space: string) {
  return ref.space === space && [ref.kind, ref.id, ref.rev, ref.digest].every(nonblank)
    && (ref.part === undefined || nonblank(ref.part));
}

function valid(scope: TrustedRunScope) {
  const { path, user, generation, principal, session, host, grant, chat, turn } = scope;
  return host === "rpe" && [user, principal, generation, session, path.space, path.epoch, path.branch].every(nonblank)
    && Object.hasOwn(scope, "chat") && (chat === undefined ? turn === undefined : nonblank(chat))
    && turn === path.turn && Object.values(path).every(nonblank) && reference(grant, path.space);
}

function positive(value: number | undefined) {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

// The assignment lease exposes its own WorkRef. Only a separately held
// reporter packet may relate it to the producer's original path attempt.
function assignment(a: Admission, lookup: Lookup) {
  const { assignment: proof, use, producer, scope, origin } = a;
  if (!proof) return;
  const { locator, issuer, reporter, work, placement, original, member } = proof;
  const sponsor = member?.supervisor ?? scope;
  requireEvidence(!!member === !!proof.sponsor && (!proof.steering || member && locator.action === "deliver"), "forbidden");
  if (member) {
    requireEvidence(producer?.phase === locator.action && producer.generationTask === locator.generationTask &&
      (locator.action !== "admit" || use.kind === "work" && use.target.id === a.actor && nonblank(proof.grantDigest)) &&
      proof.sponsor && proof.sponsor.store === a.store && proof.sponsor.run === a.run &&
      proof.sponsor.attempt === scope.path.attempt && nonblank(proof.sponsor.submission) && nonblank(proof.sponsor.checkpoint) &&
      placement && member.agent && !member.peer &&
      valid(sponsor) && same(member.agent, a.agent) && same(member.scope, scope) && Object.hasOwn(member.scope, "chat") &&
      same(sponsor, { ...scope, principal: member.agent.parent, session: original.session, grant: sponsor.grant }) &&
      scope.principal === member.agent.id && a.recipient === a.actor && !same(scope.grant, sponsor.grant) &&
      member.run === producer?.run && work.run === member.run && work.job === member.agent.job &&
      member.conversation === placement.conversation && positive(member.parent) && member.parent !== member.conversation &&
      nonblank(member.agent.parent) && reference(member.custody, scope.path.space), "forbidden");
  }
  requireEvidence(lookup.kind === "producer" && producer && !a.catalog && !a.binding &&
    nonblank(proof.writer) && issuer.user === scope.user && issuer.host === scope.host &&
    (issuer.principal === sponsor.principal || member && nonblank(issuer.principal) &&
      !same(issuer.grant, sponsor.grant) && !same(issuer.grant, scope.grant)) && issuer.generation === scope.generation &&
    nonblank(issuer.grant.space) && reference(issuer.grant, issuer.grant.space) && original.run === producer.run &&
    original.session === sponsor.session && original.attempt === scope.path.attempt && nonblank(original.assignment) &&
    same(origin, work) && nonblank(work.attempt) && nonblank(work.assignment) && !same(work, original) &&
    locator.store === a.store && locator.checkpoint === a.checkpoint && locator.assignment === work.assignment &&
    reporter.kind === "reporter" && positive(reporter.task) && positive(reporter.conversation) &&
    reporter.task === locator.task && typeof locator.reporting === "boolean", "forbidden");
  if (placement) {
    requireEvidence(nonblank(work.piece) && positive(placement.conversation) &&
      work.conversation === String(placement.conversation) && nonblank(work.session) &&
      [placement.executor, placement.submission, placement.generation].every(nonblank) &&
      (placement.input === undefined && placement.generationTask === undefined ||
        positive(placement.input) && positive(placement.generationTask) && placement.generationTask !== reporter.task),
    "forbidden");
  }
  if (locator.action === "record") {
    const { event } = locator;
    requireEvidence(use.kind === "evidence" && use.action === "record" && use.target.kind === "event" && event && !locator.reporting &&
      locator.submission === undefined && locator.conversation === undefined && locator.input === undefined &&
      locator.generationTask === undefined && same(event.work, work) && same(event.scope, scope.path) &&
      event.sourceStore === a.store && event.generation === scope.generation && event.id === use.target.id &&
      event.rev === use.target.rev && digest(event) === use.target.digest && use.target.digest === a.eventDigest &&
      event.audience.includes(a.recipient) && event.audience.includes(scope.principal) &&
      (placement || placement === null && same(work, { assignment: locator.assignment, attempt: work.attempt, piece: work.piece }) &&
        (work.piece === undefined ? work.attempt === work.assignment : nonblank(work.piece) && event.kind === "refused")),
    "forbidden");
    return;
  }
  if (locator.action === "deliver") {
    const message = proof.steering;
    requireEvidence(member && message && message.kind === "message" && reference(message, scope.path.space) &&
      placement && placement.input && placement.generationTask && placement.executor === a.actor &&
      placement.generation === scope.generation && placement.submission === producer.submission && work.session === scope.session &&
      use.kind === "work" && use.action === "deliver" && use.target.id === a.actor && locator.reporting && !locator.event &&
      locator.submission === undefined && locator.conversation === undefined && locator.input === undefined &&
      locator.generationTask === undefined, "forbidden");
    return;
  }
  requireEvidence(placement && !locator.event && use.kind === "work" && use.action === locator.action &&
    a.agent && a.actor === placement.executor && producer.submission === placement.submission &&
    locator.submission === placement.submission && work.session === scope.session && placement.generation === scope.generation &&
    (locator.action === "admit" && !locator.reporting && positive(locator.input) && positive(locator.generationTask) &&
      locator.generationTask !== reporter.task && placement.input === locator.input &&
      placement.generationTask === locator.generationTask && locator.conversation === placement.conversation ||
      locator.action === "settle" && locator.reporting && locator.input === undefined &&
      locator.generationTask === undefined && locator.conversation === undefined), "forbidden");
}

export function validate(a: Admission, locator: Lookup, read?: Read) {
  const { scope, actor, agent, use, basis, limits, catalog, producer, registry } = a;
  const origin = a.assignment?.original ?? a.origin;
  const { path, user, principal, generation } = scope;
  assignment(a, locator);
  requireEvidence(valid(scope) && user === locator.user && !("intent" in scope)
    && [actor, a.root, a.store, a.checkpoint, a.recipient, registry.rev].every(nonblank)
    && actor === (agent ? agent.id : principal) && (!agent || nonblank(agent.definition) && nonblank(a.run))
    && ("root" in origin ? reference(origin.root, path.space)
      : nonblank(origin.assignment) && nonblank(origin.attempt) && origin.attempt === path.attempt
        && (!origin.run || origin.run === a.run) && (!origin.session || origin.session === (a.assignment?.member?.supervisor.session ?? scope.session)))
    && same(basis.scope, path) && basis.reads.every(r => same(r.scope, path))
    && sources(basis).every(r => reference(r, path.space))
    && bounds.every(k => Number.isSafeInteger(limits[k]) && limits[k] > 0)
    && limits.minCheckMs <= limits.maxCheckMs, "forbidden");
  if ("target" in use) requireEvidence(reference(use.target, path.space), "forbidden");
  const thread = use.kind === "command" && (use.action === "stopTalk" || use.action === "closeTalk");
  if (catalog) {
    const c = catalog.scope;
    requireEvidence((thread || locator.kind === "history" || use.kind === "evidence" && use.action === "record" && use.target.kind === "talk")
      && scope.chat === undefined && valid(c) && c.chat === undefined && c.user === user && c.principal === principal
      && c.generation === generation && c.session === catalog.root && catalog.root !== a.root && nonblank(catalog.store)
      && catalog.store !== a.store && !same(c.grant, scope.grant), "forbidden");
  }
  if (read) {
    requireEvidence(locator.kind === "page" && !locator.op && same(locator.target, read.target) && same(a, read.facts)
      && scope.chat && scope.turn && actor === a.recipient && !producer && !agent && !a.run && !a.live && !catalog
      && !a.binding && !a.leadAccess && !a.enrollment && "root" in origin && origin.root.kind === "page"
      && (use.kind === "detail" && use.target.kind === "window-call" && (use.field === "head" || use.field === "page")
        || use.kind === "evidence" && use.action === "range" && use.target.kind === "window-part"
        || use.kind === "artifact" && !use.target.part && use.target.kind === "artifact-call"
          && ["list", "history", "read", "definitionAt", "attestations"].includes(use.action)), "forbidden");
    return;
  }
  if (locator.kind === "history") {
    requireEvidence(scope.session === locator.session && a.root === scope.session && !scope.turn && path.attempt
      && actor === a.recipient && !agent && !a.run && !producer && !a.live && !a.binding && !a.enrollment && !a.leadAccess
      && !!catalog === (scope.chat === undefined) && (!catalog || !catalog.scope.turn && catalog.scope.path.attempt)
      && "root" in origin && origin.root.kind === "talk-index" && origin.root.id === scope.session && origin.root.rev === generation
      && same(use, { kind: "evidence", action: "record", target: { space: path.space, kind: "talk-index",
        id: scope.session, rev: generation, digest: digest(["talk-index", scope.session, generation]) } }), "forbidden");
    return;
  }
  if (locator.kind === "turn") {
    requireEvidence(scope.chat && scope.turn && scope.session === a.root && !a.run && !agent && !producer
      && !catalog && !a.binding && !a.leadAccess && !a.enrollment && !("root" in origin)
      && !origin.run && !origin.job && !origin.talk && !origin.conversation && origin.session === scope.session
      && actor === a.recipient && use.kind === "evidence" && use.action === "record" && use.target.kind === "turn"
      && use.target.id === scope.turn && use.target.rev === generation && !use.target.part, "forbidden");
    return;
  }
  if (locator.kind === "page") {
    if (thread) requireEvidence(use.target.kind === "talk" && use.target.id === scope.session && a.root === scope.session
      && !!catalog === (scope.chat === undefined) && (use.action === "stopTalk" ? !!a.live?.custody : !a.live && !a.run && !scope.turn), "forbidden");
    requireEvidence((thread || !catalog) && !producer && !agent && !a.binding && (locator.op === undefined
      ? use.kind === "summary" || use.kind === "detail" : use.kind === "command" && use.op === locator.op), "forbidden");
    return;
  }
  if (locator.kind === "recover") {
    requireEvidence(use.kind === "recover" && !catalog && locator.key.store === a.store && use.op === locator.key.op
      && use.index === locator.key.index, "unresolved");
  } else {
    if (locator.kind === "post") {
      requireEvidence(!("root" in origin) && producer && a.enrollment && origin.talk === scope.session
        && origin.session === scope.session && origin.run === a.run && !origin.job && agent && !agent.job && use.kind === "evidence" && use.action === "record"
        && use.target.kind === "talk" && locator.session === scope.session && locator.run === a.run && a.root === scope.session
        && use.target.digest === digest([scope.session, a.run, agent.definition, locator.message, null])
        && !!catalog === (scope.chat === undefined), "forbidden");
    } else requireEvidence(producer && same(producer, locator.producer) && producer.store === a.store && producer.run === a.run
      && producer.checkpoint === a.checkpoint && producer.attempt === path.attempt && nonblank(producer.submission)
      && nonblank(a.run) && nonblank(path.attempt) && (use.kind === "work" || use.kind === "evidence"
        || use.kind === "effect" || use.kind === "artifact"), "forbidden");
    if (use.kind === "artifact") {
      requireEvidence(use.target.kind === "artifact-call" && use.target.id === use.action && use.target.rev === generation
        && (!use.target.part || registry.roles.includes(use.target.part)), "forbidden");
    }
    if (registry.predicates.includes("beatCount") && (use.kind === "effect"
      || use.kind === "artifact" && use.action === "check")) requireEvidence(a.beats !== undefined, "unresolved");
    if (use.kind === "evidence" && use.action === "record" && use.target.kind === "talk") {
      requireEvidence(agent && scope.session === use.target.id && use.target.rev === a.run
        && (scope.chat !== undefined || scope.session === a.root), "forbidden");
    }
    if (use.kind !== "effect") {
      requireEvidence(!a.binding, "forbidden");
      return;
    }
  }
  const b = a.binding;
  requireEvidence(b, "unresolved");
  const { request, approval } = b;
  const { intent, action, mode } = request;
  requireEvidence(intent.actor === principal && same(intent.origin, origin) && same(intent.basis, basis)
    && [intent.op, intent.target, intent.kind, intent.argsDigest, action, approval.bindingRev].every(nonblank)
    && Number.isSafeInteger(intent.index) && intent.index >= 0, "forbidden");
  if (use.kind === "recover") {
    requireEvidence(intent.op === use.op && intent.index === use.index && (mode === "paired" || mode === "peer"), "unresolved");
  } else {
    requireEvidence(use.kind === "effect" && same(use.intent, intent) && use.action === action && registry.actions.includes(action)
      && use.bindingRev === approval.bindingRev && typeof use.local === "boolean" && mode === (use.local ? "peer" : "paired"), "unresolved");
  }
  requireEvidence(reference(b.policy, path.space) && approval.resources.every(nonblank)
    && approval.pinned.some(p => same(p, b.policy))
    && (b.empty ? !approval.checks.length && reference(b.empty, path.space) && approval.pinned.some(p => same(p, b.empty))
      : approval.checks.length > 0), "unresolved");
  checksFor(approval.checks, {
    id: digest([scope, intent, action, approval.bindingRev]), op: intent.op, index: intent.index,
    action, bindingRev: approval.bindingRev, scope: path, basis, grant: scope.grant, pinned: [],
  }, intent);
}

// §5.contracts. The same preimage is independently reconstructed from the
// current artifact and binding in the Harness. Never accept a claimed count.
export function beatProof(a: Admission, work: WorkRef) {
  if (!a.beats || !a.registry.predicates.includes("beatCount")) return;
  const { chosen, revision, window, role } = a.beats;
  const { bindingRev, artifact, parts, use } = chosen;
  const { path } = a.scope;
  const all = revision.parts;
  const keys = parts.map(p => p.part);
  if (artifact.kind !== "artifact" || artifact.id !== revision.artifact || artifact.rev !== revision.rev
    || artifact.digest !== revision.contentDigest || !same(revision.scope, path)
    || revision.origin && !same(revision.origin, work) || all.length > a.limits.rows
    || !same(parts, all.filter(p => p.part && /^b[0-9]{2}$/.test(p.part)))
    || new Set(all.map(p => p.part)).size !== all.length
    || !all.every(p => reference(p, path.space) && nonblank(p.part))) return;
  if (window) {
    // Pi retains the old immutable part revisions of untouched window members.
    if (!reference(window.head, path.space) || window.head.kind !== "window" || !same(window.artifact, artifact)
      || !same(window.parts, all) || !all.every(p => p.id === window.head.id && p.kind === "window-part")) return;
  } else if (!all.every(p => p.id === artifact.id && p.kind === "part" && p.rev === p.digest)) return;
  if (!same(work, a.origin) || !same(work, chosen.work)
    || !nonblank(bindingRev) || !nonblank(use) || !reference(artifact, path.space)
    || (a.use.kind === "effect" && bindingRev !== a.use.bindingRev)
    || !keys.length || keys.length > a.limits.rows || new Set(keys).size !== keys.length || !keys.every(nonblank)
    || !same(keys, [...keys].sort())) return;
  const stamp = digest([path, work, bindingRev, "beatCount", use, artifact, keys]);
  if (role && (!reference(role, path.space) || role.kind !== "role" || role.id !== artifact.id
    || !role.part || !a.registry.roles.includes(role.part) || role.rev !== a.scope.grant.rev
    || role.digest !== digest([path, artifact.id, a.scope.principal, role.part, role.rev]))) return;
  if ((role ? digest([stamp, role.digest]) : stamp) !== a.checkpoint) return;
  return { value: keys.length, proof: { space: path.space, kind: "predicate", id: "beatCount", rev: bindingRev, digest: stamp } };
}
