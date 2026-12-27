// CORE §§5.1, 7.2. Source events are immutable. Branch-local receipts carry
// deliberate revisions. No effective Cast query can see a withdrawn source.
import type { Fragment, Row, TransactionSql } from "postgres";
import { readCut, realityAt } from "../../kernel/cow/read";
import { kernelValidators, type CastEpisode, type CognitiveProvenance } from "../../kernel/types";
import { authorizeProjection, canInspect, historical, lineage, MembraneForbiddenError, onBranch, pageSize, recordChanges, requireWriter, transition,
  type BranchCut, type MindKey, type MindSql, type MindWrite, type SeatCaller, type Viewer } from "./access";
import { disclosure, dispositionTemplate, type Disposition } from "./disposition";
import { writeBelief, type Claim } from "./beliefs";

export type EpisodeInput = MindWrite & Pick<CastEpisode, "mode" | "summaryMd"> &
  Partial<Omit<CastEpisode, "struckAtStateSeq" | "retconFenceId">> & { turnSeq?: number; claims?: readonly Claim[]; rootClaimId?:string; inferredByUnderstudy?:boolean };

type LabelledEpisode = Pick<CastEpisode, "mode" | "summaryMd" | "sourceActorId"> & {
  literaryTurnSeq?: number | null; turnSeq?: number; rumorHops?: number; sourceActorName?: string; retconBadge?:string;
};

function provenanceLabel(e: LabelledEpisode, sourceName = e.sourceActorName ?? e.sourceActorId) {
  const turn = e.literaryTurnSeq ?? e.turnSeq ?? 0;
  const headers = {
    witnessed: `[WITNESSED · Turn #${turn}]`, overheard: `[OVERHEARD MUFFLED · Turn #${turn}]`,
    told_by: `[TOLD BY ${sourceName} · Turn #${turn}]`, rumor: `[RUMOR · ${e.rumorHops} HOPS]`,
    dreamed: "[DREAMED — NOT WITNESSED]", ingested: "[RECALLED MEMORY]",
  };
  if (e.mode === "rumor" && (!e.rumorHops || e.rumorHops < 2)) throw new TypeError("Missing rumor chain");
  if (e.mode === "told_by" && !sourceName?.trim()) throw new TypeError("Missing source actor");
  return headers[e.mode];
}

export function formatEpisodeForPrompt(e: LabelledEpisode, sourceName?: string) {
  return [e.retconBadge,provenanceLabel(e,sourceName),e.summaryMd].filter(Boolean).join(" ");
}

export function episode(row: Row): CastEpisode {
  return { worldId: row.world_id, branchId: row.branch_id, actorId: row.actor_id, episodeId: row.episode_id,
    stateSeq: Number(row.state_seq), realityId: row.reality_id, literaryTurnSeq: row.literary_turn_seq == null ? null : Number(row.literary_turn_seq),
    enactedBySelf: row.enacted_by_self, ...(row.portrayal_mode && {portrayalMode:row.portrayal_mode}),
    ...(row.source_artifact_id && {sourceArtifactId:row.source_artifact_id}),
    undated: row.undated, worldClockMs: row.world_clock_ms, mode: row.mode, rumorHops: row.rumor_hops,
    sourceReceiptIds: row.source_receipt_ids, summaryMd: row.summary_md, agendaLens: row.agenda_lens,
    emotionalCharge: row.emotional_charge, sensoryFidelity: row.sensory_fidelity, retention: row.retention, entityRefs: row.entity_refs,
    ...(row.source_actor_id && { sourceActorId: row.source_actor_id }), ...(row.source_episode_id && { sourceEpisodeId: row.source_episode_id }),
    ...(row.place_id && { placeId: row.place_id }), ...(row.struck_at_state_seq != null && { struckAtStateSeq: Number(row.struck_at_state_seq) }) };
}

// CORE §16.7. A fork can inherit every visited reality without having a
// local header. Resolve the winning person at the same cut as the memory.
export function visitedReality(sql: MindSql, actor: Fragment, reality: Fragment) {
  return sql`(${reality}=(SELECT rid FROM cut) OR EXISTS (
    SELECT 1 FROM lineage x JOIN rpe_v5.rpe_reality r ON r.world_id=x.wid AND r.branch_id=x.bid
    CROSS JOIN LATERAL (
      SELECT p.deleted,p.state_json,p.physical_parent FROM lineage x CROSS JOIN LATERAL (
        SELECT deleted,state_json,physical_parent FROM rpe_v5.rpe_entity_rev
        WHERE world_id=x.wid AND branch_id=x.bid AND reality_id=r.reality_id
          AND entity_id=${actor} AND kind='person' AND state_seq<=x.cap
        ORDER BY state_seq DESC LIMIT 1
      ) p ORDER BY x.hop DESC LIMIT 1
    ) person WHERE r.reality_id=${reality} AND NOT person.deleted AND
      (person.state_json->>'presence' IN ('present','away') OR person.physical_parent IS NOT NULL)
    LIMIT 1))`;
}

// Requires the shared lineage CTE. Apply the immutable row cut and winning
// receipt together so inherited strikes survive both forks and rewind. A
// same-actor shadow masks its source unless the Showrunner explicitly kept it.
// Cross-actor source links are hearsay, never a withdrawal of the other mind.
export function episodes(sql: MindSql, key: BranchCut, actor?: string, audit = false) {
  return sql`SELECT e.episode_id,e.world_id,${key.branchId}::text AS branch_id,e.reality_id,e.actor_id,e.state_seq,
      e.literary_turn_seq,e.undated,e.world_clock_ms,e.mode,e.rumor_hops,e.source_actor_id,e.source_episode_id,
      CASE WHEN revision.state ? 'sourceReceiptIds' THEN ARRAY(SELECT jsonb_array_elements_text(
        revision.state->'sourceReceiptIds')::uuid) ELSE e.source_receipt_ids END AS source_receipt_ids,
      e.enacted_by_self,e.portrayal_mode,e.source_artifact_id,e.source_receipt_ids AS indexed_receipt_ids,e.agenda_lens,e.emotional_charge,e.entity_refs,e.place_id,e.root_claim_id,e.inferred_by_understudy,
      ${audit ? sql`e.retcon_fence_id,e.retcon_disposition` : sql`
        case when shadow.retcon_disposition='permitted_character_error' then shadow.retcon_fence_id
          when shadow.retcon_disposition is null then e.retcon_fence_id end as retcon_fence_id,
        coalesce(shadow.retcon_disposition,e.retcon_disposition) as retcon_disposition`},
      coalesce((revision.state->>'struckAtStateSeq')::bigint,
        CASE WHEN revision.state->>'struck'='true' THEN revision.state_seq
          WHEN revision.state->>'struck' IS DISTINCT FROM 'false' AND e.struck_at_state_seq<=l.cap THEN e.struck_at_state_seq END) AS struck_at_state_seq,
      coalesce(revision.state->>'retention',e.retention) AS retention,
      coalesce(revision.state->>'subjectiveText',e.summary_md) AS summary_md,
      CASE WHEN revision.state#>>'{provenance,fidelityState}' IN ('settled','faded')
        THEN revision.state#>>'{provenance,fidelityState}' ELSE e.sensory_fidelity END AS sensory_fidelity,
      revision.state->'provenance' AS original_provenance,e.tsv_en,revision.state->>'subjectiveText' AS edited_text
    FROM lineage l JOIN rpe_v5.rpe_cast_episode e ON e.world_id=l.wid AND e.branch_id=l.bid AND e.state_seq<=l.cap
      AND ${actor == null ? sql`e.reality_id=(SELECT rid FROM cut)` : visitedReality(sql,sql`${actor}`,sql`e.reality_id`)}
    ${transition(sql, "memory", sql`e.episode_id`, sql`e.actor_id`)}
    ${audit ? sql`` : sql`LEFT JOIN LATERAL (
      SELECT h.retcon_fence_id,h.retcon_disposition,h.struck_at_state_seq<=x.cap as struck
      FROM lineage x JOIN rpe_v5.rpe_cast_episode h ON h.world_id=x.wid AND h.branch_id=x.bid AND h.state_seq<=x.cap
      WHERE x.hop>=l.hop AND h.source_episode_id=e.episode_id AND h.retcon_fence_id IS NOT NULL
        AND h.actor_id=e.actor_id AND h.reality_id=e.reality_id
      ORDER BY x.hop DESC,h.state_seq DESC LIMIT 1
    ) shadow ON true`}
    WHERE revision.state->>'undoneCopy' IS DISTINCT FROM 'true' ${actor == null ? sql`` : sql`AND e.actor_id=${actor}`}
    ${audit ? sql`` : sql`AND (e.retcon_fence_id IS NULL OR e.retcon_disposition='permitted_character_error')
      AND e.retcon_disposition IS DISTINCT FROM 'excised'
      AND (e.struck_at_state_seq IS NULL OR e.struck_at_state_seq>l.cap OR revision.state->>'struck'='false')
      AND revision.state->>'struck' IS DISTINCT FROM 'true' AND revision.state->>'struckAtStateSeq' IS NULL
      AND (shadow.retcon_fence_id IS NULL OR (shadow.struck IS NOT TRUE AND
        shadow.retcon_disposition IN ('aligned','permitted_character_error')))
      AND NOT (e.retcon_fence_id IS NOT NULL AND e.source_episode_id IS NOT NULL AND EXISTS (
        SELECT FROM rpe_v5.rpe_cast_episode original WHERE original.episode_id=e.source_episode_id
          AND original.actor_id=e.actor_id AND original.world_id=e.world_id AND original.reality_id=e.reality_id
      ))`}`;
}

export async function listCastEpisodes(sql: MindSql, key: MindKey & SeatCaller & Partial<Viewer> & {
  cursor?: string; limit?: number; audit?: boolean; mode?: CastEpisode["mode"]; episodeId?: string;
}) {
  authorizeProjection(key);
  const audit = !!key.audit && !!key.callerPrincipal && canInspect({ callerPrincipal: key.callerPrincipal, veilState: key.veilState ?? "down" });
  const [state, id, extra] = key.cursor?.split("/") ?? [];
  if (key.cursor != null && (!Number.isSafeInteger(Number(state)) || !id || extra !== undefined)) throw new RangeError("Invalid cursor");
  const limit = pageSize(key.limit);
  const slice = await historical(sql,key);
  const rows = await sql`WITH ${lineage(sql, slice)} SELECT * FROM (${episodes(sql,slice,key.actorId,audit)}) visible
    WHERE true ${id ? sql`AND (state_seq,episode_id)<(${state}::bigint,${id}::uuid)` : sql``}
    ${key.mode ? sql`AND mode=${key.mode}` : sql``} ${key.episodeId ? sql`AND episode_id=${key.episodeId}` : sql``}
    ORDER BY state_seq DESC,episode_id DESC LIMIT ${limit+1}`;
  const template=await dispositionTemplate(sql,slice,rows);
  const items=rows.slice(0,limit).map((r):CastEpisode & Disposition =>
    ({...episode(r),...disclosure(r,template)})), last=items.at(-1);
  return { items, nextCursor: rows.length>limit && last ? `${last.stateSeq}/${last.episodeId}` : null };
}

export async function appendEpisode(tx: TransactionSql, input: EpisodeInput, head: number, provenance?: CognitiveProvenance) {
  const { actorId, worldId, branchId, mode, sourceActorId, sourceEpisodeId, placeId, claims } = input;
  const cut = await readCut(tx,input);
  const scope = await realityAt(tx,cut);
  if (!scope) throw new MembraneForbiddenError();
  const turn = input.literaryTurnSeq === undefined ? input.turnSeq ?? null : input.literaryTurnSeq;
  const e: CastEpisode = { actorId, worldId, branchId, mode, episodeId: input.episodeId ?? crypto.randomUUID(),
    stateSeq: head, literaryTurnSeq: turn, realityId: scope.realityId, undated: input.undated ?? turn == null,
    enactedBySelf:input.enactedBySelf ?? false,...input.portrayalMode && {portrayalMode:input.portrayalMode},
    ...input.sourceArtifactId && {sourceArtifactId:input.sourceArtifactId},
    rumorHops: input.rumorHops ?? (mode === "rumor" ? 2 : mode === "told_by" ? 1 : 0),
    ...(sourceActorId && { sourceActorId }), ...(sourceEpisodeId && { sourceEpisodeId }), ...(placeId && { placeId }),
    summaryMd: input.summaryMd, worldClockMs: input.worldClockMs ?? scope.clockEpochMs, agendaLens: input.agendaLens ?? "",
    emotionalCharge: input.emotionalCharge ?? 0, sensoryFidelity: input.sensoryFidelity ?? (mode === "overheard" ? "muffled" : "vivid"),
    sourceReceiptIds: input.sourceReceiptIds ?? [], retention: input.retention ?? "standard", entityRefs: input.entityRefs ?? [] };
  if (!kernelValidators.castEpisode.check(e) || !e.summaryMd.trim() ||
    (mode === "rumor" ? e.rumorHops < 2 : mode === "told_by" ? e.rumorHops !== 1 || !sourceActorId : e.rumorHops !== 0))
    throw new TypeError("Invalid episode or provenance");
  let rootClaimId=input.rootClaimId;
  if (sourceEpisodeId) {
    const [source] = await tx`WITH ${lineage(tx,input)} SELECT actor_id,root_claim_id FROM (${episodes(tx,input)}) v
      WHERE episode_id=${sourceEpisodeId} LIMIT 1`;
    if (!source || (sourceActorId && sourceActorId !== source.actor_id)) throw new MembraneForbiddenError();
    rootClaimId=source.root_claim_id ?? sourceEpisodeId;
  }
  if (input.callerRole === "Keeper" && e.sourceReceiptIds.length) {
    const [unknown] = await tx`WITH ${lineage(tx,input)} SELECT FROM unnest(${e.sourceReceiptIds}::uuid[]) src(id)
      WHERE NOT EXISTS (SELECT FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i
        ON i.world_id=l.wid AND i.branch_id=l.bid AND i.state_seq<=l.cap WHERE i.actor_id=${actorId}
        AND i.reality_id=${e.realityId} AND (i.source_receipt_id=src.id OR i.sensory_id=src.id) LIMIT 1) LIMIT 1`;
    if (unknown) throw new MembraneForbiddenError();
  }
  await tx`INSERT INTO rpe_v5.rpe_cast_episode (episode_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,
    undated,world_clock_ms,mode,rumor_hops,source_actor_id,source_episode_id,source_receipt_ids,summary_md,agenda_lens,
    emotional_charge,sensory_fidelity,retention,entity_refs,place_id,root_claim_id,inferred_by_understudy,enacted_by_self,portrayal_mode,source_artifact_id)
    VALUES (${e.episodeId},${worldId},${branchId},${e.realityId},${actorId},${head},${turn},${e.undated},${e.worldClockMs},
      ${mode},${e.rumorHops},${sourceActorId ?? null},${sourceEpisodeId ?? null},${e.sourceReceiptIds}::uuid[],${e.summaryMd},
      ${e.agendaLens},${e.emotionalCharge},${e.sensoryFidelity},${e.retention},${e.entityRefs}::text[],${placeId ?? null},
      ${rootClaimId ?? null},${input.inferredByUnderstudy ?? false},${e.enactedBySelf ?? false},${e.portrayalMode ?? null},${e.sourceArtifactId ?? null})`;
  await recordChanges(tx, { ...input, literaryTurnSeq: turn }, "memory", head,
    [{ id: e.episodeId, actorId, previous: null, next: { provenance, episodeId: e.episodeId } }]);
  for (const claim of claims ?? []) {
    const basis = mode === "dreamed" ? "dreamed" : mode === "rumor" ? "hearsay" :
      mode === "told_by" || mode === "ingested" ? "testimony" : "firsthand";
    await writeBelief(tx, { ...input, ...claim, epistemicMode: claim.epistemicMode ?? basis,
      supportingEpisodeIds: [...new Set([...claim.supportingEpisodeIds ?? [], e.episodeId])] }, head);
  }
  return e;
}

export async function recordCastEpisode(sql: MindSql, input: EpisodeInput) {
  requireWriter(input);
  return onBranch(sql, input, (tx, head) => appendEpisode(tx, input, head));
}
