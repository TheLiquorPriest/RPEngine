// §5.contracts. A turn starts with a single independently provisioned reply
// window. The producer owns the directory and policy, Harness owns its cuts.
import type { AsyncLocalStorage } from "node:async_hooks";
import type { Clock, ContractFacet, ContractFences, ContractGrant, ContractPermission, ContractRegistration,
  Ref, ToolAdmission } from "rp-harness/contract";
import type { App } from "../../app";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same, sources } from "../evidence/scope";
import { Operation } from "./operation";
import type { Admission, LeadIssuer } from "./types";

function covered(a: Admission, ref: Ref) {
  return ref.space === a.scope.path.space && [ref.id, ref.rev, ref.digest, ref.kind].every(nonblank)
    && [...sources(a.basis), ...(a.enrollment?.record.proofs ?? [])].some(r => same(r, ref));
}

export function leadCurrent(a: Admission, issuer: LeadIssuer, registration: ContractRegistration) {
  const { leadAccess: access, enrollment, scope, origin, agent, producer, run, use, limits } = a;
  if (!access || !enrollment || !producer || !agent || !scope.turn || !scope.chat || !agent.key || agent.job
    || agent.definition !== agent.key || enrollment.record.role !== "lead" || "root" in origin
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
    || !members.some(m => m.as === "owner") || !rights.includes("read") || !rights.includes("create") || rights.some(r => r !== "read" && r !== "create")) return false;
  const action = { kind: "make", name: target.name, by: agent, made: { life: target.life, members: members.filter(m => m.as !== "owner") } };
  if (!same(make.request, { by: agent, run, action: "make", expected: null, order: 0, digest: digest([action, null]) })
    || !nonblank(make.permit.op) || make.permit.release || make.permit.sources.length > limits.scan
    || !make.permit.sources.every(r => covered(a, r))) return false;
  return use.kind === "evidence" && use.action === "record" && use.target.kind === "turn"
    && use.target.id === scope.turn && use.target.rev === run && use.target.digest === enrollment.request.inputDigest;
}

export function contractTools(app: App, clock: Clock, local: AsyncLocalStorage<Operation>,
  connection: () => ContractFences | undefined, issuer: LeadIssuer,
  permits: (op: Operation, admission: ToolAdmission, phase: ContractPermission) => boolean): ContractFacet {
  const registration = structuredClone(issuer.registration());
  const installed = structuredClone(registration);

  function current(): ContractGrant | undefined {
    const op = local.getStore();
    const a = op?.facts;
    const access = a?.leadAccess;
    if (!op || !a || !access || !op.current()) return;
    const { scope, store, root, actor, agent, run, origin, basis, use, limits, checkpoint } = a;
    const { draft, make } = access;
    const record = use.kind === "evidence" && use.action === "record";
    if (!record && !access.reads.some(read => same(read, use))) return;
    const snapshot = { scope, store, root, actor, agent, run, origin, basis, use, limits, checkpoint,
      entries: [draft], role: access.role?.name };
    const grant = structuredClone(snapshot);
    const valid = () => op.open && op.current() && same(grant, snapshot) && same(installed, registration)
      && same(installed, issuer.registration());
    const bound = () => local.getStore() === op && valid();
    return {
      ...grant, current: valid,
      visible: r => bound() && (same(r, scope.grant) || covered(a, r)) && op.held.visible(app.db, scope, a.recipient, r) && valid(),
      writable: (t, right) => record && bound() && same(draft.target, t) && right === "create" && draft.rights.includes(right),
      field(t, row) {
        if (!bound() || !same(t, draft.target) || !draft.rights.includes("read")) return false;
        if ("section" in row) return row.section === "members" && draft.members.some(m => same({ section: "members", ...m }, row));
        // The local window writer verifies membership and the committed cut.
        // This is permission to see the head, never proof for a part or use.
        return row.space === scope.path.space && row.kind === "window" && row.id === t.id
          && !row.part && nonblank(row.rev) && nonblank(row.digest);
      },
      permits: (call, phase) => record && bound() && permits(op, call, phase) && valid(),
      reply: request => record && bound() && same(request, make.request) ? structuredClone(make.permit) : undefined,
    };
  }
  return {
    registration, current,
    async enter(use, run) {
      const parent = local.getStore();
      const grant = current();
      const peer = connection();
      const access = parent?.facts.leadAccess;
      requireEvidence(parent && access && peer && grant && grant.current()
        && grant.use.kind === "evidence" && grant.use.action === "record" && use.kind === "detail" && use.field === "head"
        && same(use.target, { space: parent.scope.path.space, kind: "window-call", id: access.draft.target.name,
          rev: parent.scope.generation, digest: digest(["head", access.draft.target.name, {}]) })
        && access.reads.some(read => same(read, use)), "forbidden");
      const child = new Operation(app, clock, { ...parent.facts, use: structuredClone(use) }, parent.held,
        peer, () => peer === connection() && grant.current(), parent.retained);
      try {
        requireEvidence(child.current(), "forbidden");
        const answer = await local.run(child, run);
        requireEvidence(child.current() && grant.current(), "stale");
        return answer;
      } finally { child.close(); }
    },
  };
}
