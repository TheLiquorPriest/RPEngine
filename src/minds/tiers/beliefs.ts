// CORE §§5.1, 7.2, API ch. 5. Choose the winning facet before applying the
// membrane. Only the open Showrunner projection carries objective comparisons.
import type { Fragment, Row, TransactionSql } from "postgres";
import { projectBelief } from "../../kernel/cow/projections";
import { kernelValidators, type CastBeliefRevision, type BeliefSubjectKind } from "../../kernel/types";
import { authorizeProjection, canInspect, historical, isShowrunner, lineage, MembraneForbiddenError, onBranch, pageSize, recordChanges,
  requireWriter, type MindKey, type MindSql, type MindWrite, type SeatCaller, type Viewer } from "./access";
import { episodes } from "./episodes";

export type Claim = Pick<CastBeliefRevision, "subjectKind" | "subjectId"> &
  Partial<Pick<CastBeliefRevision, "claimFacet" | "stance" | "claimMd" | "confidenceBps" | "epistemicMode" |
    "supportingEpisodeIds" | "derivedFromBeliefRevIds" | "warpedFromBeliefRevId" | "contradictsRefs" | "divergenceNote">> & {
    claimText?: string; confidence?: number; stanceKind?: CastBeliefRevision["epistemicMode"];
  };
type Write = MindWrite & Claim & { turnSeq?: number; veilState?: Viewer["veilState"] };

export function omniscient(key: SeatCaller & Partial<Viewer>) {
  return !!key.callerPrincipal && canInspect({ callerPrincipal: key.callerPrincipal, veilState: key.veilState ?? "down" });
}

export function requireEditor(key: SeatCaller & Partial<Viewer>) {
  if (key.veilState === "down" || (key.callerPrincipal ? !isShowrunner(key.callerPrincipal) :
    key.callerRole !== "Author" || !key.explicitShowrunnerEdit)) throw new MembraneForbiddenError();
}

export function beliefRows(sql: MindSql, actor: Fragment, filter: Fragment = sql`true`) {
  return sql`SELECT * FROM (
    SELECT DISTINCT ON (b.subject_kind,b.subject_id,b.claim_facet) b.*
    FROM lineage l JOIN rpe_v5.rpe_cast_belief b ON b.world_id=l.wid AND b.branch_id=l.bid AND b.state_seq<=l.cap
    WHERE b.reality_id=(SELECT rid FROM cut) AND b.actor_id=${actor} AND (${filter})
    ORDER BY b.subject_kind,b.subject_id,b.claim_facet,l.hop DESC,b.state_seq DESC,b.belief_rev_id DESC
  ) current_beliefs WHERE NOT deleted AND retcon_fence_id IS NULL`;
}

export function belief(r: Row, branchId: string, open = false): CastBeliefRevision {
  return { branchId, worldId: r.world_id, realityId: r.reality_id, actorId: r.actor_id, stateSeq: Number(r.state_seq),
    literaryTurnSeq: r.literary_turn_seq == null ? null : Number(r.literary_turn_seq), beliefRevId: r.belief_rev_id,
    subjectKind: r.subject_kind, subjectId: r.subject_id, claimFacet: r.claim_facet,
    stance: !open && r.stance === "deceived" ? "certain" : r.stance, claimMd: r.claim_md,
    confidenceBps: r.confidence_bps, epistemicMode: r.epistemic_mode, supportingEpisodeIds: r.supporting_episode_ids,
    derivedFromBeliefRevIds: r.derived_from_belief_rev_ids, contradictsRefs: open ? r.contradicts_refs : [],
    ...(r.warped_from_belief_rev_id && { warpedFromBeliefRevId: r.warped_from_belief_rev_id }),
    ...(open && r.divergence_note != null && { divergenceNote: r.divergence_note }), deleted: r.deleted };
}

export async function listCastBeliefs(sql: MindSql, key: MindKey & Partial<Viewer> & SeatCaller & {
  subjectKind?: BeliefSubjectKind; subjectId?: string; claimFacet?: string; cursor?: string; limit?: number;
}) {
  const limit = pageSize(key.limit), open = omniscient(key);
  authorizeProjection(key);
  const cursor = key.cursor != null ? JSON.parse(key.cursor) : undefined;
  if (cursor !== undefined && (!Array.isArray(cursor) || cursor.length !== 3 || cursor.some(x => typeof x !== "string")))
    throw new RangeError("Invalid belief cursor");
  const filter = sql`true ${key.subjectKind ? sql`AND b.subject_kind=${key.subjectKind}` : sql``}
    ${key.subjectId ? sql`AND b.subject_id=${key.subjectId}` : sql``}
    ${key.claimFacet ? sql`AND b.claim_facet=${key.claimFacet}` : sql``}
    ${cursor ? sql`AND (b.subject_kind,b.subject_id,b.claim_facet)>(${cursor[0]},${cursor[1]},${cursor[2]})` : sql``}`;
  const rows = await sql`WITH ${lineage(sql,await historical(sql,key))}
    SELECT * FROM (${beliefRows(sql,sql`${key.actorId}`,filter)}) b ORDER BY subject_kind,subject_id,claim_facet LIMIT ${limit+1}`;
  const items = rows.slice(0,limit).map(r => belief(r,key.branchId,open)), last = items.at(-1);
  return { items, nextCursor: last && rows.length>limit ? JSON.stringify([last.subjectKind,last.subjectId,last.claimFacet]) : null };
}

export async function commitBelief(tx: TransactionSql, key: MindWrite, previous: CastBeliefRevision | undefined,
  next: CastBeliefRevision) {
  if (!kernelValidators.castBeliefRevision.check(next) || !next.claimMd.trim() || !next.claimFacet.trim())
    throw new TypeError("Invalid belief revision");
  await projectBelief(tx, next);
  const receiptId = await recordChanges(tx, { ...key, literaryTurnSeq: next.literaryTurnSeq }, "belief", next.stateSeq,
    [{ actorId: next.actorId, previous: previous ?? { ...next, deleted: true }, next }]);
  return { ...next, receiptId };
}

export async function writeBelief(tx: TransactionSql, input: Write, head: number, override = false) {
  const { worldId, branchId, actorId, subjectKind, subjectId, claimFacet = "general" } = input;
  const [row] = await tx`WITH ${lineage(tx,input)} SELECT rid,v.* FROM cut LEFT JOIN LATERAL
    (${beliefRows(tx,tx`${actorId}`,tx`b.subject_kind=${subjectKind} AND b.subject_id=${subjectId} AND b.claim_facet=${claimFacet}`)}) v
    ON true LIMIT 1`;
  if (!row) throw new MembraneForbiddenError();
  const old = row.belief_rev_id ? belief(row,branchId,true) : undefined;
  const text = input.claimMd ?? input.claimText ?? (override ? old?.claimMd : undefined);
  if (!text?.trim()) throw new TypeError("Missing claim");
  const same = old?.claimMd.trim().toLowerCase() === text.trim().toLowerCase();
  const conflict = !override && old && old.confidenceBps >= 7000 && !same;
  const retain = conflict || same || override;
  const support = [...new Set(input.supportingEpisodeIds ?? [])];
  if (support.length) {
    const [count] = await tx`WITH ${lineage(tx,input)} SELECT count(*)::int AS n FROM (${episodes(tx,input,actorId)}) v
      WHERE episode_id=ANY(${support}::uuid[]) LIMIT 1`;
    if (count.n !== support.length) throw new MembraneForbiddenError();
  }
  if (input.derivedFromBeliefRevIds?.length) {
    const sources = [...new Set(input.derivedFromBeliefRevIds)];
    const [count] = await tx`WITH ${lineage(tx,input)} SELECT count(*)::int AS n
      FROM (${beliefRows(tx,tx`${actorId}`)}) v WHERE belief_rev_id=ANY(${sources}::uuid[]) LIMIT 1`;
    if (count.n !== sources.length) throw new MembraneForbiddenError();
  }
  const note = input.divergenceNote ?? (retain ? old?.divergenceNote : undefined);
  if (input.divergenceNote != null) requireEditor(input);
  const basis = input.epistemicMode ?? input.stanceKind ?? "firsthand";
  const next: CastBeliefRevision = {
    worldId, branchId, actorId, subjectKind, subjectId, claimFacet, realityId: row.rid,
    beliefRevId: Bun.randomUUIDv7(), stateSeq: head,
    literaryTurnSeq: input.literaryTurnSeq === undefined ? input.turnSeq ?? null : input.literaryTurnSeq,
    stance: conflict ? "doubts" : input.stance ?? (override ? old?.stance : undefined) ?? "certain",
    claimMd: conflict ? old.claimMd : text,
    confidenceBps: conflict ? Math.min(old.confidenceBps, 5000) :
      input.confidenceBps ?? (input.confidence == null ? old?.confidenceBps ?? 10000 : Math.round(input.confidence * 10000)),
    epistemicMode: conflict ? old.epistemicMode : basis,
    supportingEpisodeIds: [...new Set([...retain && old ? old.supportingEpisodeIds : [], ...support])],
    derivedFromBeliefRevIds: input.derivedFromBeliefRevIds ?? (retain && old ? old.derivedFromBeliefRevIds : []),
    contradictsRefs: input.contradictsRefs ?? (retain && old ? old.contradictsRefs : []),
    ...(input.warpedFromBeliefRevId && { warpedFromBeliefRevId: input.warpedFromBeliefRevId }),
    ...(note != null && { divergenceNote: note }), deleted: false,
  };
  const { divergenceNote, ...safe } = await commitBelief(tx,input,old,next);
  if (omniscient(input)) return { ...safe, ...(divergenceNote != null && { divergenceNote }), disputed: !!conflict };
  return { ...safe, stance: safe.stance === "deceived" ? "certain" as const : safe.stance,
    contradictsRefs: [], disputed: !!conflict };
}

export async function upsertCastBelief(sql: MindSql, input: Write) {
  requireWriter(input);
  if ((input.epistemicMode ?? input.stanceKind) === "authored_stance") return editActorBelief(sql,input);
  return onBranch(sql,input,(tx,head) => writeBelief(tx,input,head));
}

export async function editActorBelief(sql: MindSql, input: Write) {
  requireEditor(input);
  return onBranch(sql,input,(tx,head) => writeBelief(tx,{ ...input, epistemicMode: "authored_stance" },head,true));
}
