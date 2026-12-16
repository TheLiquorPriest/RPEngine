// §5.contracts. A turn starts with a single independently provisioned reply
// window. The producer owns the directory and policy, Harness owns its cuts.
import type { AsyncLocalStorage } from "node:async_hooks";
import type { AuthorityLease, Clock, ContractFacet, ContractFences, ContractGrant, ContractPermission, ContractRegistration, Harness,
  Ref, ReplyPermit, ReplyReleaseCandidate, ReplyRequest, ToolAdmission } from "rp-harness/contract";
import type { App } from "../../app";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same, sources } from "../evidence/scope";
import { reads, rememberLock } from "../panes/selection";
import { artifactCall, checkedCut } from "./lead-outline";
import { automatic } from "./lead-release";
import type { Operation } from "./operation";
import { validate } from "./proof";
import type { Admission, LeadIssuer } from "./types";

function covered(a: Admission, ref: Ref) {
  return ref.space === a.scope.path.space && [ref.id, ref.rev, ref.digest, ref.kind].every(nonblank)
    && [...sources(a.basis), ...(a.enrollment?.record.proofs ?? [])].some(r => same(r, ref));
}

export function leadCurrent(a: Admission, issuer: LeadIssuer, registration: ContractRegistration) {
  const { leadAccess: access, enrollment, scope, origin, agent, producer, run, use, limits } = a;
  if (!access || !enrollment || !producer || !agent || !scope.turn || !scope.chat || !agent.key || agent.job
    || agent.definition !== agent.key || enrollment.record.role !== (enrollment.record.lead?.standing ? "stretch" : "lead") || "root" in origin
    || !origin.conversation || !Number.isSafeInteger(Number(origin.conversation)) || origin.talk || origin.job
    || !same(registration, access.registration) || !same(registration, issuer.registration())
    || !Object.values(registration.policy).every(rule => rule.actions.every(action => a.registry.actions.includes(action)))
    || !covered(a, access.membership) || !covered(a, access.policy) || access.role && (!a.registry.roles.includes(access.role.name) || !covered(a, access.role.proof))
    || access.reads.length + access.permissions.length > limits.scan) return false;
  const { member, draft, make } = access;
  const { target, members, rights } = draft;
  const where = { user: scope.user, session: scope.session, turn: scope.turn, chat: scope.chat };
  if (member.kind !== "lead" || !nonblank(member.id) || member.tag !== scope.turn || member.run !== run
    || member.generation !== scope.generation || !nonblank(member.incarnation) || member.job || member.ownedBy
    || !same(member.agent, agent) || !same(member.scope, where) || !same(issuer.original(where), producer)
    || target.name !== "reply" || target.state !== "active" || target.life !== "turn" || target.artifact || draft.definition
    || ![target.id, target.membership, target.access].every(nonblank) || draft.aliases.length || draft.children.length
    || target.membership !== access.membership.rev || target.access !== access.policy.rev
    || members.length > limits.scan || new Set(members.map(m => m.who)).size !== members.length
    || !members.every(m => nonblank(m.who) && m.who !== "*" && (m.as !== "owner" || m.who === "@" + agent.key))
    || !members.some(m => m.as === "owner") || !rights.includes("read") || !rights.includes("create")
    || rights.some(r => r !== "read" && r !== "create" && !(access.output && r === "release"))) return false;
  if (access.output) {
    const { op, binding, sources } = access.output;
    if (!enrollment.record.lead || !rights.includes("release") || !a.registry.actions.includes("reply.release")
      || !nonblank(op) || op === make.permit.op || !nonblank(binding.op) || op === binding.op || binding.op === make.permit.op
      || a.checkpoint !== digest(["absent", scope.path, origin]) || !a.basis.contracts.some(r => same(r, binding.workflow))
      || ![binding.comparison, binding.empty].every(r => [...a.basis.sources, ...a.basis.contracts].some(s => same(s, r)))
      || sources.length > limits.scan || !sources.every(r => covered(a, r))) return false;
  }
  const action = { kind: "make", name: target.name, by: agent, made: { life: target.life, members: members.filter(m => m.as !== "owner") } };
  if (!same(make.request, { by: agent, run, action: "make", expected: null, order: 0, digest: digest([action, null]) })
    || !nonblank(make.permit.op) || make.permit.release || make.permit.sources.length > limits.scan
    || !make.permit.sources.every(r => covered(a, r))) return false;
  return use.kind === "evidence" && use.action === "record" && use.target.kind === "turn"
    && use.target.id === scope.turn && use.target.rev === run && use.target.digest === enrollment.request.inputDigest;
}

// Resolve the owner's exact effective file. A use starts pending even
// when conditional. Only the Harness can verify a bound predicate.
export async function bindReply(app: App, clock: Clock, local: AsyncLocalStorage<Operation>, parent: Operation,
  connection: () => ContractFences | undefined, harness: Harness, chosen: boolean) {
  const { leadAccess, origin, basis, scope } = parent.facts;
  if (!leadAccess?.output) return;
  const outline = parent.held.outline;
  if (leadAccess.output.choose && !chosen && !outline) return;
  const peer = connection();
  const api = harness.contracts;
  requireEvidence(api && peer && !("root" in origin), "forbidden");
  async function call<T>(action: "resolve" | "rebind" | "bindings" | "check", args: unknown[], run: () => Promise<T>) {
    requireEvidence(peer && parent.open && parent.current(), "forbidden");
    const use = artifactCall(parent.facts, action, args);
    const original = { ...parent.facts, use };
    requireEvidence(original.producer, "forbidden");
    validate(original, { kind: "producer", user: scope.user, producer: original.producer });
    const next = checkedCut(original, action === "check" && outline?.content?.chosen.bindingRev
      ? outline.content : undefined);
    const child = parent.contract(app, clock, next, peer, () => connection() === peer);
    try {
      requireEvidence(child.current(), "forbidden");
      const result = await local.run(child, run);
      requireEvidence(child.current(), "stale");
      return result;
    } finally { child.close(); }
  }
  const { workflow, op, comparison, empty } = leadAccess.output.binding;
  const result = await call("resolve", [workflow], () => api.resolve(scope, workflow));
  requireEvidence(result.status === "resolved" && same(result.source, workflow) && nonblank(result.digest), "unresolved");
  outline?.resolve(result);
  if (leadAccess.output.choose && !chosen) return;
  const base = { work: origin, workflow, basis, contractDigest: result.digest, comparison };
  const uses = result.effective.uses;
  requireEvidence(uses.length <= parent.facts.limits.scan, "unavailable");
  const [first, ...rest] = uses;
  const selection: Parameters<typeof api.rebind>[3] = first
    ? { ...base, state: "declared", requirements: [{ state: "pending", use: first.id },
      ...rest.map(({ id }): { state: "pending"; use: string } => ({ state: "pending", use: id }))] }
    : { ...base, state: "empty", proof: empty };
  const bound = await call("rebind", [op, null, selection], () => api.rebind(scope, op, null, selection));
  requireEvidence(bound.ok && nonblank(bound.bindingRev) && parent.current(), "unresolved");
  const revision = bound.bindingRev;
  if (outline) outline.revision = revision;
  // Read the current book, without "at" (which could recover an old
  // selection). Compare every row, including the affirmative empty row.
  const query = { limit: uses.length || 1 };
  let seen = 0;
  let cursor: string | undefined;
  do {
    const page = await call("bindings", [origin, query], () => api.bindings(scope, origin, { ...query, cursor }));
    requireEvidence(!page.unavailable && !page.gaps.length && page.items.length && same(page.scope, scope.path)
      && page.epoch === scope.path.epoch && page.generation === scope.generation && page.bindingRev === revision, "stale");
    for (const row of page.items) {
      requireEvidence(seen < query.limit && same(row.work, origin) && same(row.basis, basis)
        && same(row.scope, scope.path) && same(row.workflow, workflow) && row.rev === revision
        && row.contractDigest === result.digest && (first ? row.state === "pending" && same(row.use, uses[seen])
          : row.state === "empty" && same(row.proof, empty)), "stale");
      seen++;
    }
    cursor = page.next;
    requireEvidence(!page.more || seen < query.limit && nonblank(cursor), "unresolved");
  } while (cursor);
  requireEvidence(seen === query.limit && parent.current(), "unresolved");
  parent.leadBinding = {
    revision, declared: !!first,
    async before(action) {
      if (action !== "reply.release" && !result.effective.uses.some(u => u.before.includes(action))) return;
      const revision = this.revision;
      const check = await call("check", [origin, action, revision], () => api.check(scope, origin, action, revision));
      requireEvidence(same(check.work, origin) && check.action === action && check.bindingRev === revision, "stale");
      if (check.status === "satisfied") requireEvidence(same(check.source, workflow) && !check.missing.length, "unresolved");
      if (outline && action === "reply.release" && check.status === "satisfied") {
        const name = outline.grant.window;
        requireEvidence(scope.chat && outline.entry?.rights.includes("read") && parent.current(), "forbidden");
        const inspected = await harness.windows.head?.({ ...scope, chat: scope.chat }, name);
        requireEvidence(parent.current() && this.revision === revision && inspected && !("unavailable" in inspected)
          && inspected.name === name && inspected.life === "turn" && inspected.generation === scope.generation
          && same(inspected.scope, scope.path), "stale");
        outline.inspect(inspected.revision, revision);
      }
      return check;
    },
  };
  if (first && !outline) parent.leadBinding.release = await parent.leadBinding.before("reply.release");
}

export function contractTools(app: App, clock: Clock, local: AsyncLocalStorage<Operation>,
  connection: () => ContractFences | undefined, issuer: LeadIssuer,
  permits: (op: Operation, admission: ToolAdmission, phase: ContractPermission) => boolean,
  choose?: (op: Operation) => Promise<void>): ContractFacet {
  const registration = structuredClone(issuer.registration());
  const installed = structuredClone(registration);

  function release(op: Operation, request: ReplyRequest, candidate?: ReplyReleaseCandidate): ReplyPermit | undefined {
    const { agent, run, scope, leadAccess, enrollment } = op.facts;
    const output = leadAccess?.output;
    const bindingRev = op.leadBinding?.revision;
    const check = op.leadBinding?.release;
    if (op.leadBinding?.declared && check?.status !== "satisfied") return;
    const lead = enrollment?.record.lead?.standing ?? enrollment?.record.lead;
    const head = request.expected;
    if (!automatic(op.facts, request, candidate) || !bindingRev || !lead || !output || !leadAccess || !head || !same(op.verifiedDraft(), head)
      || head.id !== leadAccess.draft.target.id || head.kind !== "window"
      || head.space !== scope.path.space || !nonblank(head.rev) || !nonblank(head.digest) || head.part
      || !same(request, { by: agent, run, action: "release", order: 0, expected: head, digest: request.digest })) return;
    const { key, incarnation, conversation } = lead;
    const permit = { op: output.op, sources: output.sources, release: { bindingRev,
      sessions: [{ key, incarnation, conversation }], lead: key, windows: op.held.outline ? ["reply", op.held.outline.grant.window] : ["reply"] } };
    const unit = structuredClone(op.held.releaseUnit?.(app.db, structuredClone(request), bindingRev, structuredClone(candidate), structuredClone(check)));
    const hash = unit?.approval.release?.part.digest;
    if (!unit || !hash || hash !== candidate.sha256 || !/^[a-f0-9]{64}$/.test(hash)
      || digest([output.form, true, [], hash, conversation, null, null]) !== request.digest) return;
    const part = { kind: "reply-part", space: scope.path.space, id: digest([scope.path, scope.generation, head.id, 0]),
      rev: digest([request, permit]), digest: hash };
    const action = "reply.release";
    const intent = { op: output.op, index: 0, actor: scope.principal, origin: op.facts.origin,
      basis: op.facts.basis, kind: action, target: part.id, argsDigest: digest([part, 0]) };
    if (!same(unit.request, { mode: "peer", action, intent }) || unit.approval.bindingRev !== bindingRev
      || !same(unit.approval.release, { part, order: 0 }) || !same(unit.policy, leadAccess.policy)
      || (check ? unit.empty || !same(unit.approval.checks, [check]) : !same(unit.empty, output.binding.empty))
      || !op.current()) return;
    const pin = { request, unit, bindingRev, candidate };
    if (op.placement && !Bun.deepEquals(op.placement, pin, true)) return;
    op.placement ??= structuredClone(pin);
    return structuredClone(permit);
  }

  function current() {
    return observe()?.grant;
  }

  const grants = new WeakMap<ContractGrant, { op: Operation; intact(): boolean }>();
  const registered = issuer.registration;
  function observe(lease?: AuthorityLease) {
    const op = local.getStore();
    const a = op?.facts;
    const access = a?.leadAccess;
    const pane = !access && op && reads.get(op.held);
    if (op && a && pane) {
      if (!op.current() || lease && !lease.current()) return;
      const { scope, store, root, actor, origin, basis, use, limits, checkpoint } = a;
      const snapshot = { scope, store, root, actor, origin, basis, use, limits, checkpoint, entries: [pane.entry] };
      const matches = () => local.getStore() === op && op.open && reads.get(op.held) === pane
        && Bun.deepEquals(installed, registration, true) && Bun.deepEquals(installed, issuer.registration(), true);
      const valid = () => matches() && op.current();
      const grant: ContractGrant = {
        ...structuredClone(snapshot), current: valid, writable: () => false, permits: () => false,
        visible: ref => valid() && op.held.visible(app.db, scope, actor, ref),
        field: (target, row) => valid() && pane.field(target, row),
      };
      const issued = { ...grant, ...snapshot };
      const intact = () => matches() && Bun.deepEquals(grant, issued, true);
      grants.set(grant, { op, intact });
      return { grant, matches, intact };
    }
    if (!op || !a || !access || !(lease === undefined ? op.current() : op.currentWith(lease))) return;
    const { scope, store, root, actor, agent, run, origin, basis, use, limits, checkpoint } = a;
    const { draft, make } = access;
    const outline = op.held.outline;
    const entry = outline?.entry;
    const record = use.kind === "evidence" && use.action === "record";
    const placing = use.kind === "effect" && use.local && use.action === "reply.release" && a.binding?.approval.release;
    const selecting = access.output && use.kind === "artifact" && (!!entry || use.action === "resolve" || use.action === "rebind" || use.action === "bindings" || use.action === "check");
    if (!record && !placing && !selecting && !access.reads.some(read => same(read, use))) return;
    const snapshot = { scope, store, root, actor, agent, run, origin, basis, use, limits, checkpoint,
      entries: entry ? [draft, entry] : [draft], role: access.role?.name };
    const grant = structuredClone(snapshot);
    const unchanged = () => Bun.deepEquals(grant, snapshot, true) && Bun.deepEquals(installed, registration, true);
    const matches = () => unchanged() && Bun.deepEquals(installed, issuer.registration(), true);
    const valid = () => op.open && op.current() && matches();
    const bound = () => local.getStore() === op && valid();
    const viewing = () => {
      const child = local.getStore();
      return bound() || !!(record && op.placement && child && child.held === op.held && child.facts.use.kind === "effect"
        && Bun.deepEquals(child.facts.binding, op.placement.unit, true) && child.current() && valid());
    };
    const accessGrant: ContractGrant = {
      ...grant, current: valid,
      visible: r => viewing() && (same(r, scope.grant) || covered(a, r) || !!placing && same(r, placing.part)) && op.held.visible(app.db, scope, a.recipient, r) && valid(),
      writable: (t, right) => bound() && (entry && same(entry.target, t)
        ? use.kind === "artifact" && entry.rights.includes(right) && (use.action === right || use.action === "amend" && right === "lock")
        : same(draft.target, t) && draft.rights.includes(right)
          && (record && right === "create" || !!placing && right === "release")),
      witness: (t, proof) => entry && same(t, entry.target) && bound() ? outline?.witness(proof) : undefined,
      pin: (t, ref, fence) => !!placing && bound() && same(t, entry?.target) && same(ref, a.beats?.window?.head)
        && use.kind === "effect" && fence === digest([scope, use.intent, use.action, use.bindingRev]),
      field(t, row) {
        if (entry && same(t, entry.target)) {
          if (local.getStore() === op) return bound() && outline?.field(row) === true;
          // The release writer takes its window cut through the original
          // record grant while the exact reply effect is entered.
          const beats = op.placement?.unit.beats;
          return !!beats && entry.rights.includes("read") && viewing() && outline?.releaseField(row, beats) === true;
        }
        if (!viewing() || !same(t, draft.target) || !draft.rights.includes("read")) return false;
        if ("section" in row) return row.section === "members" && draft.members.some(m => same({ section: "members", ...m }, row));
        // The local window writer verifies membership and the committed cut.
        // This is permission to see the head, never proof for a part or use.
        if (!(row.space === scope.path.space && row.kind === "window" && row.id === t.id
          && !row.part && nonblank(row.rev) && nonblank(row.digest))) return false;
        if (access.output && record && op.leadBinding) {
          op.draft ??= structuredClone(row);
          return same(row, op.draft);
        }
        return true;
      },
      permits(call, phase) {
        const child = local.getStore();
        const edit = child?.facts.use.kind === "artifact" && outline ? outline.writes.get(digest(child.facts.use)) : undefined;
        const writing = phase === "effect" && child && child.held === op.held && edit?.call.op === call.op
          && edit.call.invocation === call.invocation && child.current();
        if (!record || !(writing || bound()) || !permits(op, call, phase) || !valid()) return false;
        const dispatched = op.dispatched(call.op)?.call;
        if (outline && dispatched?.name === "workflow") {
          const args = dispatched.args;
          if (!args || typeof args !== "object" || Array.isArray(args)) return false;
          const [plan, tell] = outline.grant.phases;
          if (args.phase !== undefined) {
            if (args.phase === plan ? outline.phase === tell : args.phase !== tell || outline.phase !== plan
              || outline.check?.status !== "satisfied" || !same(outline.check, op.leadBinding?.release)) return false;
            if (phase === "disclosure") outline.phase = args.phase === plan ? plan : tell;
          }
        }
        return true;
      },
      reply(request, candidate) {
        if (!record) return;
        // A local read already checks the record grant in bound(). A
        // release through a child must still bracket that child's checks.
        if (candidate === undefined) {
          if (bound() && same(request, make.request)) return structuredClone(make.permit);
          return;
        }
        if ((local.getStore() === op || valid()) && viewing()) return release(op, request, candidate);
      },
    };
    // Keep the original top-level fields and methods as well as the
    // private facts behind the mutable directory and scope.
    const issued = { ...accessGrant };
    const intact = () => op.open && unchanged() && Bun.deepEquals(accessGrant, issued, true);
    grants.set(accessGrant, { op, intact });
    return { grant: accessGrant, matches, intact };
  }

  function observePinned(pinned: ContractGrant, bound?: AuthorityLease) {
    const pin = grants.get(pinned);
    const active = local.getStore();
    const connected = () => facet.current === current && facet.observePinned === observePinned
      && facet.registration === registration && issuer.registration === registered && local.getStore() === active;
    try {
      if (!pin || !active || !connected() || !pin.intact()) return;
      const parent = pin.op;
      const sameOperation = active === parent;
      const next = observe(sameOperation ? bound : undefined);
      if (!next || !next.matches()) return;
      if (!sameOperation) {
        // Child operations check their own cut and placement. The pin and
        // its binding still belong to the original record operation.
        if (active.held !== parent.held || active.facts.leadAccess !== parent.facts.leadAccess
          || !(bound === undefined ? parent.current() : parent.currentWith(bound))
          || active.facts.use.kind === "effect" && (!parent.placement
            || !Bun.deepEquals(active.facts.binding, parent.placement.unit, true))
          || !Bun.deepEquals(installed, issuer.registration(), true)) return;
      }
      if (connected() && next.intact() && pin.intact()) return next.grant;
    } catch { /* A failed observation never selects a different grant. */ }
  }

  const facet: ContractFacet = {
    registration, current, observePinned,
    async choose(admission, workflow) {
      const parent = local.getStore();
      const binding = parent?.facts.leadAccess?.output;
      const call = parent?.dispatched(admission.op)?.call;
      const args = call?.args;
      requireEvidence(parent && choose && binding?.choose && same(workflow, binding.binding.workflow)
        && call?.name === "workflow" && args && typeof args === "object" && !Array.isArray(args) && args.name === workflow.id
        && current()?.permits(admission, "effect"), "forbidden");
      if (!parent.leadBinding) await choose(parent);
      requireEvidence(parent.leadBinding && current()?.permits(admission, "effect"), "stale");
    },
    async enter(use, run) {
      const parent = local.getStore();
      const peer = connection();
      const observed = observe();
      const grant = observed?.grant;
      const access = parent?.facts.leadAccess;
      if (!access && parent && reads.has(parent.held)) {
        requireEvidence(peer && observed && grant && observed.intact() && same(use, grant.use), "forbidden");
        const value = await run();
        requireEvidence(observed.intact() && grant.current(), "stale");
        return value;
      }
      // observe() just checked this parent. Compare the grant and live
      // registration here, then re-enter the parent with each child read.
      requireEvidence(parent && access && peer && observed && grant && parent.open && observed.matches()
        && grant.use.kind === "evidence" && grant.use.action === "record", "forbidden");
      const { scope, origin, registry } = parent.facts;
      const workflow = access.output?.binding.workflow;
      const revision = parent.leadBinding?.revision;
      const action = use.kind === "artifact" ? use.action : undefined;
      const outline = parent.held.outline;
      const edit = outline?.writes.get(digest(use));
      const calls = action === "bindings" ? [[origin, { limit: 1 }]]
        : action === "resolve" && revision ? [[workflow]]
        : action === "check" && revision ? registry.actions.map(id => [origin, id, revision]) : [];
      requireEvidence(edit && same(parent.dispatched(edit.call.op)?.call, edit.call)
        || use.kind === "artifact" && workflow && calls.some(args => same(use.target, {
        space: scope.path.space, kind: "artifact-call", id: action, rev: scope.generation,
        digest: digest([action, ...args]), part: access.role?.name,
      })) || use.kind === "detail" && use.field === "head"
        && (use.target.id === access.draft.target.name || use.target.id === outline?.entry?.target.name && outline.entry.rights.includes("read"))
        && same(use.target, { space: parent.scope.path.space, kind: "window-call", id: use.target.id,
          rev: parent.scope.generation, digest: digest(["head", use.target.id, {}]) })
        && access.reads.some(read => same(read, use)), "forbidden");
      const child = parent.contract(app, clock, checkedCut({ ...parent.facts, use: structuredClone(use) },
        action === "check" && outline?.content?.chosen.bindingRev ? outline.content : undefined),
        peer, () => peer === connection() && observed.matches());
      try {
        requireEvidence(child.current(), "forbidden");
        const answer = await local.run(child, run);
        requireEvidence(child.current(), "stale");
        if (outline && edit) {
          outline.committed(edit, answer);
          if (edit.action === "lock") rememberLock(outline, answer);
          const selected = parent.leadBinding;
          requireEvidence(selected && outline.revision, "stale");
          selected.release = undefined;
          selected.revision = outline.revision;
          if (edit.action === "bind") {
            selected.release = outline.check = await selected.before("reply.release");
            requireEvidence(parent.current(), "stale");
          }
        }
        return answer;
      } finally { child.close(); }
    },
  };
  return facet;
}
