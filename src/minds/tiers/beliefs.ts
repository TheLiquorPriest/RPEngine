// CORE §§5.1, 7.2, API ch. 5. Choose the winning facet before applying the
// membrane. Only the open Showrunner projection carries objective comparisons.
import { oneOf, union, type Static } from "@earendil-works/pi-schema";
import type { Fragment, Row, TransactionSql } from "postgres";
import { projectBelief } from "../../kernel/cow/projections";
import { beliefEpistemicModeSchema, kernelValidators, type CastBeliefRevision, type BeliefSubjectKind } from "../../kernel/types";
import { authorizeProjection, canInspect, historical, isShowrunner, lineage, MembraneForbiddenError, onBranch, pageSize, recordChanges,
  requireWriter, type MindKey, type MindSql, type MindWrite, type SeatCaller, type Viewer } from "./access";
import { disclosure, dispositionTemplate, type Disposition } from "./disposition";
import { episodes, visitedReality } from "./episodes";

export const claimModeSchema = union([beliefEpistemicModeSchema,oneOf(["direct_witness","read_document","rumor"])]);
type ClaimMode = Static<typeof claimModeSchema>;
export type Claim = Pick<CastBeliefRevision, "subjectKind" | "subjectId"> &
  Partial<Pick<CastBeliefRevision, "claimFacet" | "stance" | "claimMd" | "confidenceBps" |
    "supportingEpisodeIds" | "derivedFromBeliefRevIds" | "warpedFromBeliefRevId" | "contradictsRefs" | "divergenceNote" | "rootClaimId">> & {
    claimText?: string; confidence?: number; stanceKind?: ClaimMode; epistemicMode?: ClaimMode;
  };
type Write = MindWrite & Claim & { turnSeq?: number; veilState?: Viewer["veilState"] };

export function omniscient(key: SeatCaller & Partial<Viewer>) {
  return !!key.callerPrincipal && canInspect({ callerPrincipal: key.callerPrincipal, veilState: key.veilState ?? "down" });
}

export function requireEditor(key: SeatCaller & Partial<Viewer>) {
  if (key.veilState === "down" || (key.callerPrincipal ? !isShowrunner(key.callerPrincipal) :
    key.callerRole !== "Author" || !key.explicitShowrunnerEdit)) throw new MembraneForbiddenError();
}

export function beliefRows(sql: MindSql, actor: Fragment, filter: Fragment = sql`true`,
  { allVisitedRealities = false }: { allVisitedRealities?: boolean } = {}) {
  return sql`SELECT * FROM (
    SELECT DISTINCT ON (b.reality_id,b.subject_kind,b.subject_id,b.claim_facet) b.*
    FROM lineage l JOIN rpe_v5.rpe_cast_belief b ON b.world_id=l.wid AND b.branch_id=l.bid AND b.state_seq<=l.cap
    WHERE ${allVisitedRealities ? visitedReality(sql,actor,sql`b.reality_id`) : sql`b.reality_id=(SELECT rid FROM cut)`}
      AND b.actor_id=${actor} AND (${filter})
    ORDER BY b.reality_id,b.subject_kind,b.subject_id,b.claim_facet,l.hop DESC,b.state_seq DESC,b.belief_rev_id DESC
  ) current_beliefs WHERE NOT deleted AND retcon_disposition IS DISTINCT FROM 'excised'
    AND (retcon_fence_id IS NULL OR retcon_disposition='permitted_character_error')`;
}

function visibleCustody(text: string) {
  let claim;
  try { claim = JSON.parse(text); } catch { return text; }
  delete claim.takenAtTurnSeq;
  return JSON.stringify(claim);
}

export function belief(r: Row, branchId: string, open = false): CastBeliefRevision {
  return { branchId, worldId: r.world_id, realityId: r.reality_id, actorId: r.actor_id, stateSeq: Number(r.state_seq),
    literaryTurnSeq: r.literary_turn_seq == null ? null : Number(r.literary_turn_seq), beliefRevId: r.belief_rev_id,
    subjectKind: r.subject_kind, subjectId: r.subject_id, claimFacet: r.claim_facet,
    stance: !open && r.stance === "deceived" ? "certain" : r.stance, claimMd: !open && r.claim_facet === "custody"
      && r.subject_kind === "item" && r.claim_md.startsWith("{") ? visibleCustody(r.claim_md) : r.claim_md,
    confidenceBps: r.confidence_bps, epistemicMode: r.epistemic_mode, supportingEpisodeIds: r.supporting_episode_ids,
    derivedFromBeliefRevIds: r.derived_from_belief_rev_ids, contradictsRefs: open ? r.contradicts_refs : [],
    ...(open && r.root_claim_id && { rootClaimId:r.root_claim_id }),
    ...(open && r.retcon_disposition && { retconDisposition:r.retcon_disposition }),
    ...(open && r.retcon_fence_id && { retconFenceId:r.retcon_fence_id }),
    ...(open === true && r.warped_from_belief_rev_id && { warpedFromBeliefRevId: r.warped_from_belief_rev_id }),
    ...(open && r.divergence_note != null && { divergenceNote: r.divergence_note }), deleted: r.deleted };
}

// Filter after selecting the live revision so an old belief can never
// reappear when a newer revision loses disclosure permission.
export function actorBeliefFilter(sql:MindSql) {
  return sql`NOT (subject_kind='item' AND claim_facet='custody' AND stance='deceived')
    AND (subject_kind<>'wiki' OR EXISTS (
      SELECT FROM (SELECT a.deleted,a.epistemic_tier,a.needs_public_review FROM lineage l
        JOIN rpe_v5.rpe_wiki_article a ON a.world_id=l.wid AND a.branch_id=l.bid AND a.state_seq<=l.cap
        WHERE a.slug=b.subject_id ORDER BY l.hop DESC,a.state_seq DESC LIMIT 1) article
      WHERE NOT deleted AND epistemic_tier<>'meta_secret' AND NOT needs_public_review))`;
}
export async function listCastBeliefs(sql: MindSql, key: MindKey & Partial<Viewer> & SeatCaller & {
  subjectKind?: BeliefSubjectKind; subjectId?: string; claimFacet?: string; q?: string; cursor?: string; limit?: number;
}) {
  const limit = pageSize(key.limit), open = omniscient(key);
  authorizeProjection(key);
  let cursor: unknown;
  try { cursor = key.cursor != null ? JSON.parse(key.cursor) : undefined; }
  catch { throw new RangeError("Invalid belief cursor"); }
  if (cursor !== undefined && (!Array.isArray(cursor) || cursor.length !== 3 || cursor.some(x => typeof x !== "string")))
    throw new RangeError("Invalid belief cursor");
  const filter = sql`true ${key.subjectKind ? sql`AND b.subject_kind=${key.subjectKind}` : sql``}
    ${key.subjectId ? sql`AND b.subject_id=${key.subjectId}` : sql``}
    ${key.claimFacet ? sql`AND b.claim_facet=${key.claimFacet}` : sql``}
    ${cursor ? sql`AND (b.subject_kind,b.subject_id,b.claim_facet)>(${cursor[0]},${cursor[1]},${cursor[2]})` : sql``}`;
  const rows = await sql`WITH ${lineage(sql,await historical(sql,key))}
    SELECT * FROM (${beliefRows(sql,sql`${key.actorId}`,filter)}) b
      WHERE true ${key.q ? sql`AND (strpos(lower(subject_id),lower(${key.q}))>0 OR strpos(lower(claim_md),lower(${key.q}))>0)` : sql``}
      ${open ? sql`` : sql`AND ${actorBeliefFilter(sql)}`}
      ORDER BY subject_kind,subject_id,claim_facet LIMIT ${limit+1}`;
  const template=await dispositionTemplate(sql,key,rows);
  const items = rows.slice(0,limit).map((r):CastBeliefRevision & Disposition =>
    ({...belief(r,key.branchId,open),...disclosure(r,template)})), last = items.at(-1);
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
  if (subjectKind==="wiki") {
    const slug=subjectId.replace(/^wiki:/,"");
    const [hidden]=await tx`WITH ${lineage(tx,input)}, heads AS (
      SELECT DISTINCT ON (w.slug) w.slug,w.human_handle,w.public_slug,w.epistemic_tier,w.needs_public_review,w.deleted
      FROM lineage l JOIN rpe_v5.rpe_wiki_article w ON w.world_id=l.wid AND w.branch_id=l.bid AND w.state_seq<=l.cap
      WHERE w.slug IN (SELECT slug FROM rpe_v5.rpe_wiki_article WHERE world_id=${worldId}
        AND ${slug} IN (slug,public_slug,human_handle)) ORDER BY w.slug,l.hop DESC,w.state_seq DESC)
      SELECT FROM heads WHERE NOT deleted AND ${slug} IN (slug,public_slug,human_handle)
        AND (epistemic_tier='meta_secret' OR needs_public_review) LIMIT 1`;
    if (hidden) throw new MembraneForbiddenError();
  }
  const [row] = await tx`WITH ${lineage(tx,input)} SELECT rid,v.* FROM cut LEFT JOIN LATERAL
    (${beliefRows(tx,tx`${actorId}`,tx`b.subject_kind=${subjectKind} AND b.subject_id=${subjectId} AND b.claim_facet=${claimFacet}`)}) v
    ON true LIMIT 1`;
  if (!row) throw new MembraneForbiddenError();
  const old = row.belief_rev_id ? belief(row,branchId,true) : undefined;
  const text = input.claimMd ?? input.claimText ?? (override ? old?.claimMd : undefined);
  if (!text?.trim()) throw new TypeError("Missing claim");
  const same = old?.claimMd.trim().toLowerCase() === text.trim().toLowerCase();
  const mode = input.epistemicMode ?? input.stanceKind ?? "firsthand";
  const basis = mode === "direct_witness" || mode === "read_document" ? "firsthand" : mode === "rumor" ? "hearsay" : mode;
  const retained = same ? old : undefined;
  // The same story can return through a different speaker and episode. Keep
  // the first support per origin, including firsthand evidence at the root.
  const support=new Set(input.supportingEpisodeIds ?? []);
  const prior=old?.supportingEpisodeIds ?? [];
  const ids=[...new Set([...prior,...support])];
  const sources=[...new Set([...(input.derivedFromBeliefRevIds ?? []),
    ...(input.warpedFromBeliefRevId ? [input.warpedFromBeliefRevId] : [])])];
  const roots=new Map<string,string>();
  const hearsay=basis==="hearsay" || basis==="testimony";
  if (ids.length) {
    const rows=await tx`WITH ${lineage(tx,input)} SELECT episode_id,coalesce(root_claim_id,source_episode_id::text) root
      FROM (${episodes(tx,input,actorId)}) v WHERE episode_id=ANY(${ids}::uuid[]) LIMIT ${ids.length}`;
    for (const r of rows) roots.set(r.episode_id,r.root ?? r.episode_id);
    for (const id of support) if (!roots.has(id)) throw new MembraneForbiddenError();
  }
  if (sources.length) {
    const rows=await tx`WITH ${lineage(tx,input)} SELECT belief_rev_id,coalesce(root_claim_id,belief_rev_id::text) root
      FROM (${beliefRows(tx,tx`${actorId}`)}) v WHERE belief_rev_id=ANY(${sources}::uuid[]) LIMIT ${sources.length}`;
    if (rows.length!==sources.length) throw new MembraneForbiddenError();
    for (const r of rows) roots.set(r.belief_rev_id,r.root);
  }
  const origin=(id:string)=>roots.get(id) ?? id;
  const priorOrigins=new Set([...prior.map(origin),...(old ? [old.rootClaimId ?? old.beliefRevId] : [])]);
  const incomingRoot=(id:string)=>origin(id)===id ? input.rootClaimId ?? id : origin(id);
  const incoming=[...support,...sources].map(incomingRoot);
  if (input.rootClaimId && !incoming.length) incoming.push(input.rootClaimId);
  const echo=hearsay && !!old && incoming.length>0 &&
    (same ? incoming.every(id=>priorOrigins.has(id)) : incoming.some(id=>priorOrigins.has(id)));
  const conflict = !echo && !same && old && old.confidenceBps >= 7000 && !override && basis !== "firsthand" && basis !== "authored_stance";
  const evidence=new Map<string,string>();
  for (const id of retained?.supportingEpisodeIds ?? []) if (!evidence.has(origin(id))) evidence.set(origin(id),id);
  for (const id of support) {
    const root=incomingRoot(id);
    if (!evidence.has(root)) evidence.set(root,id);
  }
  const beliefRevId=Bun.randomUUIDv7();
  const rootClaimId=retained?.rootClaimId ?? incoming[0] ?? (hearsay ? beliefRevId : undefined);
  const note = input.divergenceNote ?? retained?.divergenceNote;
  if (input.divergenceNote != null) requireEditor(input);
  const next: CastBeliefRevision = {
    worldId, branchId, actorId, subjectKind, subjectId, claimFacet, realityId: row.rid,
    beliefRevId, stateSeq: head,
    ...(rootClaimId && {rootClaimId}),
    ...(retained?.retconFenceId && {retconFenceId:retained.retconFenceId}),
    ...(retained?.retconDisposition && {retconDisposition:retained.retconDisposition}),
    literaryTurnSeq: input.literaryTurnSeq === undefined ? input.turnSeq ?? null : input.literaryTurnSeq,
    stance: conflict ? "conflicted" : input.stance ?? retained?.stance ?? "certain",
    claimMd: text,
    confidenceBps: input.confidenceBps ?? (input.confidence == null
      ? retained?.confidenceBps ?? (conflict ? 5000 : 10000) : Math.round(input.confidence * 10000)),
    epistemicMode: basis,
    supportingEpisodeIds: [...evidence.values()],
    derivedFromBeliefRevIds: input.derivedFromBeliefRevIds ?? retained?.derivedFromBeliefRevIds ?? [],
    contradictsRefs: [...new Set([...(old && !same ? [old.beliefRevId] : retained?.contradictsRefs ?? []),
      ...(input.contradictsRefs ?? [])])],
    ...(input.warpedFromBeliefRevId && { warpedFromBeliefRevId: input.warpedFromBeliefRevId }),
    ...(note != null && { divergenceNote: note }), deleted: false,
  };
  // Record the observation, but never count an echo as corroboration or
  // let a retelling overwrite the original claim, stance or confidence.
  const committed = await commitBelief(tx,input,old,echo && old ?
    {...old,beliefRevId,stateSeq:head,literaryTurnSeq:next.literaryTurnSeq} : next);
  if (omniscient(input)) return { ...committed, disputed: !!conflict };
  const { divergenceNote, warpedFromBeliefRevId, rootClaimId:root,retconFenceId,retconDisposition,...safe } = committed;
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
