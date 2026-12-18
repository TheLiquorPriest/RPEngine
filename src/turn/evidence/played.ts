// Only the request commitment, the accepted part and the adapter's own save.
// None of these establishes which prompt detail reached a particular witness.
import type { AgentRef, EvidenceEdge, ProducerLeadSession, Ref, TrustedRunScope, WorkRef } from "../../app/host-contracts";
import type { App } from "../../app";
import { EvidenceService, type RevisionRecord } from "../evidence";
import { digest, encode, EvidenceError, requireEvidence, same, slot } from "./scope";

export type Played = {
  scope: TrustedRunScope; store: string; run: string; assignment: string; assistant?: AgentRef; reader?: string;
};
type Claim = {
  approval: string; writer: string; policy: string; input: string; submission: string;
  bound: { agent: string; run: string; session: ProducerLeadSession };
  placement?: { receipt: string; state: string; sha256?: string; size?: number };
};
export type Observation = { message: string; date: number | null; hash: string; size: number; generation: string };

export function records(at: Played, claim: Claim, saved?: Observation) {
  const { scope: { path, principal, session }, assignment, assistant } = at;
  const { approval, writer, policy, input, submission, bound, placement } = claim;
  const audience = assistant ? [principal, assistant.id] : [principal];
  // A standing stretch produced the reply on its own conversation. The
  // enclosing turn still owns the assignment and its retained session.
  const lead = bound.session;
  const actor = lead.standing ?? lead;
  requireEvidence(path.attempt && path.turn && path.turn === at.scope.turn && lead.key === session
    && bound.run && Number.isSafeInteger(actor.conversation) && actor.conversation > 0
    && (!lead.standing || actor.conversation !== lead.conversation), "unavailable");
  const producer: WorkRef = { assignment, session, attempt: path.attempt, run: bound.run,
    conversation: String(actor.conversation) };
  const root = digest([at, approval, writer, policy, input, submission, bound]);
  const rows: RevisionRecord[] = [];
  function add(type: "input" | "release" | "saved", author: string, hash: string, size: number, cut: unknown) {
    const id = digest([root, type]);
    const source = { space: path.space, kind: type, id, rev: digest([id, hash, size, cut]), digest: hash };
    const prior = rows.at(-1)?.material.source;
    rows.push({ type, author, audience, producer, origin: id, fields: [],
      material: { source, size, mode: "reference", unit: "bytes" },
      basis: { scope: path, reads: [], contracts: [], sources: prior && (type !== "saved" || prior.digest === hash) ? [prior] : [] } });
  }
  // The admission attests a SHA-256 commitment. It does not attest the
  // length, visibility or individual spans of the underlying request.
  add("input", principal, digest(input), Buffer.byteLength(encode(input)), input);
  if (placement?.sha256 && placement.size !== undefined && ["enqueued", "buffered"].includes(placement.state)) {
    add("release", bound.agent, placement.sha256, placement.size, placement);
    if (saved) add("saved", saved.generation, saved.hash, saved.size, saved);
  }
  return rows;
}

type Limits = { rows: number; bytes: number };

// A different save is tied to the same generation, but the adapter
// cannot prove which parts of the accepted release survived.
function replacement(rows: RevisionRecord[]): Omit<EvidenceEdge, "recordedSeq"> | undefined {
  const [, released, saved] = rows;
  if (saved && !saved.basis.sources.length) {
    const from = released.material.source, to = saved.material.source;
    return { id: digest(["replacement", from, to]), from, to, relation: "replacement",
      strength: "unknown", producer: saved.producer, audience: saved.audience };
  }
}

// An async append has exactly one admissible body and, where
// applicable, one use edge. No queue, recovery, intake or delivery rights.
export function playedService(app: App, at: Played, rows: RevisionRecord[], limits: Limits,
  scope: TrustedRunScope, recipient: string, current: () => boolean, append?: RevisionRecord) {
  const { db } = app;
  const { store, run, scope: { chat, session, generation } } = at;
  const refs = rows.map(row => row.material.source);
  const from = append?.basis.sources[0], to = append?.material.source;
  const edge = from && append ? { id: digest(["basis", from, to]), from, to, relation: "use",
    strength: "direct", producer: append.producer, audience: append.audience } : replacement(rows);
  const exact = (value: unknown) => !!append && (same(value, append) || !!edge && same(value, edge));
  return new EvidenceService({
    db, scope, recipient, store, ...limits, now: app.now,
    writes: { run() { throw new EvidenceError("forbidden"); } },
    authorize: (into, who, action) => same(scope, who)
      && (action === "read" || action === "write" && !!append && into.inTransaction) && current(),
    visible: (_into, who, reader, ref) => same(who, scope) && reader === recipient
      && rows[0].audience.includes(reader) && refs.some(r => same(r, ref)),
    attest: (into, value) => into.inTransaction && exact(value),
    provenance(into, who, origin) {
      if (into.inTransaction && same(who, at.scope)
        && (origin.table === "evidence_revision" || origin.table === "evidence_edge") && exact(origin.value) && current())
        return { complete: true, sources: [{ chat, kind: "run", item: run }], peers: [{ chat, session, generation, store }] };
    },
    observed: () => false, producer: () => false, external: () => "unknown",
    intake() { throw new EvidenceError("forbidden"); },
  });
}

export async function publish(app: App, at: Played, rows: RevisionRecord[], limits: Limits, current: () => boolean, tx?: import("../../app").PgTx): Promise<void> {
  const next = rows[rows.length - 1];
  const service = playedService(app, at, rows, limits, at.scope, at.scope.principal, current, next);
  const run = async (into: import("../../app").PgTx) => {
    await service.append(into, next, null);
    const changed = replacement(rows);
    if (changed) await service.link(into, changed);
    requireEvidence(current(), "stale");
  };
  if (tx) await run(tx);
  else await app.db.tx(run);
}

// Validate the precise chain in the original turn scope. A page or a
// different Talk session has its own path and cannot replace that basis.
export async function retained(service: EvidenceService, rows: RevisionRecord[]): Promise<boolean> {
  await service.check("read");
  const { db, user, path } = service;
  const headSql = `SELECT 1 FROM evidence_revision r JOIN evidence_head h USING("user", path, slot, rev)
    WHERE r."user" = $1 AND r.path = $2 AND r.slot = $3 AND r.rev = $4 AND r.body = $5
    AND NOT EXISTS (SELECT 1 FROM evidence_stale s WHERE s."user" = r."user" AND s.path = r.path AND node = $6)`;
  const valid = async (source: Ref, row: RevisionRecord) =>
    !!(await db.get(headSql, [user, path, slot(source), source.rev, encode(row), digest(source)]));
  service.bounded(rows, rows.length);
  for (const r of rows) if (!(await valid(r.material.source, r))) return false;
  return (await service.compare({
    scope: service.scope.path, reads: [], contracts: [], sources: rows.map(r => r.material.source),
  })).status === "current";
}
