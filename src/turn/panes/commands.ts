// §5.contracts. Only Stock's public, transactional writers may change a
// revision. A page selects content. The held operation supplies basis and role.
import type { ArtifactReply, ArtifactRight, ArtifactsApi, ContractWrite, ContractsApi, Receipt, Selection, WorkRef } from "rp-harness/contract";
import { shape } from "../../app";
import type { PaneCommand, PaneRebind, PaneResult } from "../../shared/panes";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same, sources } from "../evidence/scope";
import { artifact, type Context, id, opt, reference, unavailable } from "./access";
import { attestation, bindingRow, check, receipt, revision, selected } from "./project";

const ref = shape.object({ space: id, kind: id, id, rev: id, part: opt, digest: id });
const parts = shape.list(shape.object({ key: id, value: shape.json(), sources: shape.list(ref) }));
const version = { op: id, definition: ref, expectedRev: id, aclRev: id };
const workflow = { workflow: ref, contractDigest: id };
const prior = { op: id, expectedRev: shape.nullable(id), ...workflow, comparison: ref };
export const commandBody = shape.union(
  shape.object({ kind: shape.literal("create"), op: id, definition: ref, expectedRev: shape.literal(null), parts }),
  shape.object({ kind: shape.literal("revise"), ...version, parts }),
  shape.object({ kind: shape.literal("amend"), ...version, lock: ref, reasonRef: ref, parts, relock: shape.optional(shape.yesNo()) }),
  shape.object({ kind: shape.literal("lock"), ...version, parts: shape.list(ref) }),
  shape.object({ kind: shape.literal("sign"), ...version, decision: shape.oneOf("approve", "decline") }),
  shape.object({ kind: shape.literal("share"), ...version, recipient: id,
    rights: shape.list(shape.oneOf("read", "write", "lock", "sign", "interpret", "share", "bind")) }),
  shape.object({ kind: shape.literal("bind"), ...version, ...workflow, assignment: id, attempt: id, piece: opt,
    bindingRev: id, use: id, artifact: ref }),
);
export const rebindBody = shape.union(
  shape.object({ state: shape.literal("empty"), ...prior, proof: ref }),
  shape.object({ state: shape.literal("declared"), ...prior, requirements: shape.list(shape.union(
    shape.object({ state: shape.literal("pending"), use: id }),
    shape.object({ state: shape.literal("bound"), use: id, artifact: ref }),
  )) }),
);

function admission(ctx: Context, op: string, right: ArtifactRight) {
  const w = ctx.hold.write;
  requireEvidence(w && w.op === op && nonblank(w.checkpoint) && same(w.basis.scope, ctx.scope.path)
    && w.rights.includes("read") && w.rights.includes(right), "forbidden");
  requireEvidence(w.basis.reads.every(r => same(r.scope, ctx.scope.path)), "forbidden");
  for (const ref of sources(w.basis)) reference(ref, ctx.scope.path.space);
  return w;
}

function assigned(ctx: Context, id: string) {
  const { path, grant, principal } = ctx.scope;
  const role = ctx.hold.write?.role;
  requireEvidence(role && role.space === path.space && role.kind === "role" && role.id === id
    && nonblank(role.part) && role.rev === grant.rev
    && role.digest === digest([path, id, principal, role.part, role.rev]), "forbidden");
  return role.part;
}

async function change(ctx: Context, api: ArtifactsApi, id: string, c: PaneCommand): Promise<ArtifactReply> {
  const { scope } = ctx;
  const { kind, op, definition } = c;
  const w = admission(ctx, op, kind === "create" || kind === "revise" || kind === "amend" ? "write" : kind);
  reference(definition, scope.path.space);
  requireEvidence(definition.kind === "definition" && definition.space === scope.path.space, "invalid");
  const common = { op, definition, artifact: id, basis: w.basis };
  if ("parts" in c) {
    requireEvidence(c.parts.length > 0 && c.parts.length <= ctx.rows);
    if (kind === "lock") {
      for (const p of c.parts) reference(p, scope.path.space);
    } else {
      const keys = new Set<string>();
      for (const p of c.parts) {
        requireEvidence(!keys.has(p.key) && p.sources.length <= ctx.rows);
        keys.add(p.key);
        for (const r of p.sources) reference(r, scope.path.space);
      }
    }
  }
  if (kind === "create") {
    const input = { ...common, expectedRev: null, parts: c.parts };
    return artifact(ctx, kind, [input], () => api.create(scope, input));
  }
  requireEvidence(c.aclRev === w.aclRev, "stale");
  const base = { ...common, expectedRev: c.expectedRev };
  switch (kind) {
    case "revise": {
      const input = { ...base, parts: c.parts };
      return artifact(ctx, kind, [input], () => api.revise(scope, input));
    }
    case "lock": {
      const role = assigned(ctx, id);
      const input = { ...base, parts: c.parts, role };
      return artifact(ctx, kind, [input], () => api.lock(scope, input), role);
    }
    case "amend": {
      const role = assigned(ctx, id);
      requireEvidence(w.rights.includes("lock") && c.lock.id === id && c.lock.kind === "attestation", "forbidden");
      reference(c.lock, scope.path.space);
      reference(c.reasonRef, scope.path.space);
      const [first, ...rest] = c.parts;
      const input: Parameters<ArtifactsApi["amend"]>[1] = {
        ...base, lock: c.lock, reasonRef: c.reasonRef, parts: [first, ...rest], relock: c.relock,
      };
      return artifact(ctx, kind, [input], () => api.amend(scope, input), role);
    }
    case "sign": {
      const role = assigned(ctx, id);
      const input = { ...base, decision: c.decision, role };
      return artifact(ctx, kind, [input], () => api.sign(scope, input), role);
    }
    case "share": {
      requireEvidence(c.rights.every(r => w.rights.includes(r)), "forbidden");
      const input = { ...base, recipient: c.recipient, rights: c.rights, aclRev: c.aclRev };
      return artifact(ctx, kind, [input], () => api.share(scope, input));
    }
    case "bind": {
      const work = selected(ctx, c);
      reference(c.workflow, scope.path.space);
      reference(c.artifact, scope.path.space);
      requireEvidence(c.artifact.kind === "artifact" && c.artifact.id === id && c.artifact.rev === c.expectedRev
        && c.artifact.space === scope.path.space, "stale");
      const input: Parameters<ArtifactsApi["bind"]>[1] = { ...base, bindingRev: c.bindingRev, selection: {
        state: "bound", work, workflow: c.workflow, contractDigest: c.contractDigest, basis: w.basis,
        use: c.use, artifact: c.artifact,
      } };
      return artifact(ctx, kind, [input], () => api.bind(scope, input));
    }
  }
}

function refusal(ctx: Context, op: string, result: Extract<ContractWrite<{}>, { ok: false }>): PaneResult {
  const r = receipt(ctx, op, result.receipt);
  requireEvidence(r.state !== "committed" && result.checks.length <= ctx.rows, "unresolved");
  return { ok: false, receipt: r, status: result.status, checks: result.checks.map(c => check(ctx, c)) };
}

function changedBinding(ctx: Context, receipt: Receipt, work: WorkRef, rev: string) {
  return nonblank(rev) && receipt.resultRefs.some(ref => ref.kind === "binding" && ref.space === ctx.scope.path.space
    && ref.id === digest(work) && ref.rev === rev && ref.digest === digest([work, rev]));
}

export async function command(ctx: Context, api: ArtifactsApi | undefined, id: string, c: PaneCommand): Promise<PaneResult> {
  if (!api) unavailable();
  const result = await change(ctx, api, id, c);
  if (!result.ok) return refusal(ctx, c.op, result);
  const r = receipt(ctx, c.op, result.receipt);
  const view = revision(ctx, result.revision, id);
  const ref = { space: ctx.scope.path.space, kind: "artifact", id, rev: view.rev, digest: view.contentDigest };
  const proof = result.attestation;
  const authoring = c.kind === "create" || c.kind === "revise" || c.kind === "amend";
  const mark = c.kind === "sign" ? (c.decision === "approve" ? "approval" : "decline")
    : c.kind === "lock" || c.kind === "amend" && c.relock ? "lock" : undefined;
  requireEvidence(r.state === "committed" && same(view.definition, c.definition)
    && (authoring ? (view.parent ?? null) === c.expectedRev && view.author === ctx.scope.principal : view.rev === c.expectedRev)
    && result.receipt.resultRefs.some(v => same(v, ref)) && result.affected.length <= ctx.rows
    && proof?.kind === mark && (!proof || proof.by === ctx.scope.principal && proof.role === ctx.hold.write?.role?.part
      && proof.op === r.op && proof.index === r.index && same(proof.definition, view.definition)
      && result.receipt.resultRefs.some(v => same(v, proof.ref))), "unresolved");
  if (c.kind !== "create") {
    requireEvidence(result.receipt.prior.some(v => v.kind === "artifact" && v.space === ref.space && v.id === id
      && v.rev === c.expectedRev && (authoring ? v.rev !== view.rev : same(v, ref))), "unresolved");
    if (c.kind === "share") {
      requireEvidence(view.aclRev !== c.aclRev && result.receipt.resultRefs.some(v =>
        v.kind === "acl" && v.id === id && v.space === ref.space && v.rev === view.aclRev), "unresolved");
    } else requireEvidence(view.aclRev === c.aclRev, "unresolved");
  }
  if (c.kind === "amend") requireEvidence(same(view.reasonRef, c.reasonRef), "unresolved");
  if (c.kind === "bind") {
    const work = selected(ctx, c);
    const [row] = result.affected;
    requireEvidence(result.affected.length === 1 && row.state === "bound" && same(row.work, work)
      && row.use.id === c.use && same(row.workflow, c.workflow) && row.contractDigest === c.contractDigest
      && same(row.artifact, ref) && same(ref, c.artifact) && row.rev !== c.bindingRev
      && changedBinding(ctx, result.receipt, work, row.rev), "unresolved");
  }
  return { ok: true, receipt: r, revision: view, attestation: proof && attestation(ctx, proof, ref),
    affected: result.affected.map(b => bindingRow(ctx, b, b.work, b.rev)) };
}

export async function rebind(ctx: Context, api: ContractsApi | undefined, key: Pick<WorkRef, "assignment" | "attempt" | "piece">,
  input: PaneRebind): Promise<PaneResult> {
  if (!api) unavailable();
  const { op, expectedRev, workflow, comparison, contractDigest } = input;
  const work = selected(ctx, key);
  const w = admission(ctx, op, "bind");
  reference(workflow, ctx.scope.path.space);
  reference(comparison, ctx.scope.path.space);
  requireEvidence(same(w.comparison, comparison), "stale");
  const base = { work, workflow, comparison, contractDigest, basis: w.basis };
  let selection: Selection;
  if (input.state === "empty") {
    reference(input.proof, ctx.scope.path.space);
    selection = { ...base, state: "empty", proof: input.proof };
  } else {
    requireEvidence(input.requirements.length && input.requirements.length <= ctx.rows);
    for (const r of input.requirements) if (r.state === "bound") reference(r.artifact, ctx.scope.path.space);
    const [first, ...rest] = input.requirements;
    selection = { ...base, state: "declared", requirements: [first, ...rest] };
  }
  const result = await artifact(ctx, "rebind", [op, expectedRev, selection],
    () => api.rebind(ctx.scope, op, expectedRev, selection));
  if (!result.ok) return refusal(ctx, op, result);
  const r = receipt(ctx, op, result.receipt);
  requireEvidence(r.state === "committed" && result.bindingRev !== expectedRev
    && changedBinding(ctx, result.receipt, work, result.bindingRev), "unresolved");
  return { ok: true, receipt: r, bindingRev: result.bindingRev };
}
