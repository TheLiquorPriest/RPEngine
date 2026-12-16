// §5.4. Keep authorized revision identities and repair evidence. The host's
// basis, audience, grant, proof of ownership and private fence stay on the server.
import type { ArtifactRevision, Attestation, Binding, Check, Receipt, Ref, Resolution, WorkRef } from "rp-harness/contract";
import type { PaneAttestation, PaneBindingRow, PaneCheck, PaneReceipt, PaneResolution, PaneRevision } from "../../shared/panes";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same, validSequence } from "../evidence/scope";
import { type Context, reference } from "./access";

function workRef(w: WorkRef): WorkRef {
  const { assignment, piece, attempt, parentPiece, run, conversation, job, session, talk } = w;
  return { assignment, piece, attempt, parentPiece, run, conversation, job, session, talk };
}

export function revision(ctx: Context, r: ArtifactRevision, id?: string): PaneRevision {
  const space = ctx.scope.path.space;
  requireEvidence(same(r.scope, ctx.scope.path) && r.space === space && r.branch === ctx.scope.path.branch
    && (id === undefined || r.artifact === id) && [r.artifact, r.rev, r.contentDigest, r.aclRev].every(nonblank), "stale");
  const { artifact, rev, parent, author, at, aclRev, contentDigest, state } = r;
  const cut = ctx.hold.admitted;
  if (cut) requireEvidence(same(cut.artifact, { space, kind: "artifact", id: artifact, rev, digest: contentDigest })
    && same(cut.parts, r.parts) && cut.acl === aclRev, "stale");
  const origin = r.origin;
  return {
    artifact, rev, parent, author, at, aclRev, contentDigest, state, definition: reference(r.definition, space),
    parts: r.parts.map(p => reference(p, space)), reasonRef: r.reasonRef && reference(r.reasonRef, space),
    origin: origin && workRef(origin),
  };
}

export function attestation(ctx: Context, a: Attestation, expected: Ref): PaneAttestation {
  const space = ctx.scope.path.space;
  requireEvidence(same(a.scope, ctx.scope.path) && same(a.artifact, expected)
    && a.ref.id === expected.id && a.ref.kind === "attestation" && a.ref.digest === a.digest, "stale");
  if (ctx.hold.admitted) requireEvidence(same(ctx.hold.admitted.lock, a.ref), "stale");
  return { ref: reference(a.ref, space), artifact: reference(a.artifact, space), definition: reference(a.definition, space),
    kind: a.kind, at: a.at, by: a.by, role: a.role };
}

export function selected(ctx: Context, key: Pick<WorkRef, "assignment" | "attempt" | "piece">) {
  const w = ctx.hold.work;
  const attempt = ctx.scope.path.attempt ?? (ctx.scope.grant.kind === "local" ? ctx.scope.generation : undefined);
  requireEvidence(w && w.attempt === attempt && w.assignment === key.assignment && w.attempt === key.attempt && w.piece === key.piece
    && (!w.session || w.session === ctx.scope.session), "stale");
  return w;
}

export function bindingRow(ctx: Context, b: Binding, work: WorkRef, at: string | null): PaneBindingRow {
  const space = ctx.scope.path.space;
  requireEvidence(same(b.scope, ctx.scope.path) && same(work, b.work) && nonblank(at) && b.rev === at, "stale");
  const common = { id: b.id, work: workRef(work), workflow: reference(b.workflow, space), contractDigest: b.contractDigest, rev: b.rev };
  switch (b.state) {
    case "empty": return { ...common, state: b.state, proof: reference(b.proof, space) };
    case "pending": return { ...common, state: b.state, use: b.use };
    case "bound": return { ...common, state: b.state, use: b.use, artifact: reference(b.artifact, space) };
  }
}

export function check(ctx: Context, c: Check): PaneCheck {
  const { action, bindingRev, owner, fixers, status, checkedAt } = c;
  const ref = (r: Ref) => reference(r, ctx.scope.path.space);
  return { action, bindingRev, owner, fixers, status, checkedAt,
    source: c.source && ref(c.source), expected: c.expected.map(ref), actual: c.actual?.map(ref),
    missing: c.missing.map(({ field, code, remedy, ref: r }) => ({ field, code, remedy, ref: r && ref(r) })) };
}

export function resolution(ctx: Context, source: Ref, r: Resolution): PaneResolution {
  const space = ctx.scope.path.space;
  if ("source" in r) requireEvidence(same(r.source, source), "stale");
  if (r.status === "invalid") return { status: r.status, source, errors: r.errors.map(({ origin, field, code, remedy }) =>
    ({ origin: reference(origin, space), field, code, remedy })) };
  if (r.status !== "resolved") return { status: r.status };
  const definitions = Object.entries(r.effective.definitions).map(([id, definition]) => {
    const origin = r.origins[id];
    requireEvidence(origin, "unresolved");
    const ref = { space, kind: "definition", id, rev: String(definition.version), digest: digest([origin, definition]) };
    return { ref, origin: reference(origin, space), definition };
  });
  return { status: r.status, source, digest: r.digest, definitions, uses: r.effective.uses };
}

export function receipt(ctx: Context, op: string, r?: Receipt): PaneReceipt {
  requireEvidence(r && r.op === op && r.index === 0 && r.attempt === (ctx.scope.path.attempt ?? ctx.scope.generation)
    && validSequence(r.seq) && (r.state !== "committed" || r.seq !== "0"), "unresolved");
  return { op, index: r.index, state: r.state };
}
