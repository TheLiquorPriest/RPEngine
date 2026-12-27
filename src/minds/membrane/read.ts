// API §§1.3–1.4, 5, CORE §3.2 and UX §§6.4–6.5. Pre-projected, seat-gated inspection.
// The Inspector is an owner surface. Its anchors, missing witnesses and telemetry
// must never be joined into the character's prompt or recall tool.
import type { Fragment } from "postgres";
import { redactMuffledSpeech } from "../../kernel/spatial/sensory";
import { belongings } from "../../kernel/conservation";
import { readCut, type Cut } from "../../kernel/cow/read";
import { listPrivateDeskDocs, documents } from "../desk";
import { sensory, sensoryDescription } from "./index";
import { listRealitiesForSeat } from "../../kernel/realities";
import { kernelValidators, type CastBeliefRevision } from "../../kernel/types";
import {
  getSeatConfig, listCastBeliefs, belief, beliefRows, positions, livedMemory, memories as memoryCut, memoryColumns, memoryTimeline, serializeTier3Self,
  type LivedMemory, type MemoryPage,
} from "../tiers";
import { listPendingGrowthProposals } from "../growth";
import { canInspect, seatRow, isOwnSeat, lineage, SeatForbiddenError, type MindKey, type MindSql, type Viewer } from "../tiers/access";

// CORE §15.3. Begin with the listener's receipt and recheck its active
// take. An omniscient Chronicle tail is never a fallback for missing sound.
export async function witnessedArrival(sql:MindSql,input:MindKey & {realityId:string;turnSeq:number}) {
  const rows=await sql`WITH ${lineage(sql,input)}
    SELECT i.clarity,i.perceived_text,b.speaker_spans,b.artifacts_jsonb,b.prose_literal=i.perceived_text same_text,
      b.membrane_acl->'knownSeatIds' ? ${input.actorId} known,b.part_name like 'player-%' player
    FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i ON i.world_id=l.wid AND i.branch_id=l.bid AND i.state_seq<=l.cap
    JOIN LATERAL (SELECT c.* FROM lineage x JOIN rpe_v5.rpe_chronicle_turn c ON c.world_id=x.wid AND c.branch_id=x.bid
      WHERE c.turn_seq=i.literary_turn_seq AND c.committed_state_seq<=x.cap ORDER BY x.hop DESC LIMIT 1) t ON true
    JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id=t.world_id AND b.branch_id=t.branch_id AND b.turn_seq=t.turn_seq
      AND b.take_id=t.active_take_id AND b.beat_index=i.beat_index AND i.source_receipt_id=ANY(b.receipt_ids)
    WHERE i.reality_id=${input.realityId} AND i.actor_id=${input.actorId} AND i.literary_turn_seq<${input.turnSeq}
      AND NOT CASE WHEN b.part_name LIKE 'player-%' OR b.membrane_acl->>'side'='player'
        THEN t.exclude_player_input ELSE t.exclude_ai_reply END
    ORDER BY i.literary_turn_seq DESC,i.beat_index DESC,i.state_seq DESC LIMIT 12`;
  const precedingDialogueLines:{speakerName:string;line:string}[]=[],sensoryPerceptions:string[]=[],
    witnessedArtifacts:{title:string;medium:string;summary:string}[]=[];
  let witnessedPlayerAction="";
  for (const row of rows.reverse()) {
    const text=sensoryDescription(row.perceived_text,row.clarity);
    if (row.player && text) witnessedPlayerAction=text;
    if (text) sensoryPerceptions.push(text);
    if (row.clarity==="clear" && row.known && row.same_text) for (const span of row.speaker_spans) {
      const line=String(row.perceived_text).slice(span.start,span.end);
      if (line && text.includes(line)) precedingDialogueLines.push({speakerName:span.speakerName ?? "",line});
    }
    for (const a of row.artifacts_jsonb) {
      const audience=a?.participants?.visibleToEntityIds;
      if (!(Array.isArray(audience) && audience.includes(input.actorId)) &&
          !(row.known && (row.clarity==="visual_only" || row.clarity==="clear"))) continue;
      const title=a?.title,medium=a?.participants?.medium,summary=a?.summary ?? a?.payload?.summary;
      if (typeof title==="string") witnessedArtifacts.push({title,medium:typeof medium==="string"?medium:"",
        summary:typeof summary==="string"?summary:title});
    }
  }
  return {precedingDialogueLines,sensoryPerceptions,witnessedArtifacts,witnessedPlayerAction};
}

export type SheetInput = MindKey & Viewer & MemoryPage & {
  realityId?: string;
  blindScope?: "in_scene" | "all_tracked";
  sceneSourceRefs?: readonly string[];
  knowledgeCursor?: string;
  q?: string;
};

function readPlaneResult<T>(result: T) {
  if (Buffer.byteLength(JSON.stringify(result)) > 256 * 1024) {
    throw new RangeError("This view exceeds the read limit. Request a smaller page.");
  }
  return result;
}

// A displaced pointer needs one predecessor at the frozen cut. Resolve the
// winning entity before testing location, containment or deletion.
function heads(sql: MindSql, realityId: string, id?: Fragment) {
  return sql`SELECT DISTINCT ON (h.entity_id) h.entity_id,
    CASE WHEN h.state_seq<=l.cap THEN h.canonical_name ELSE prior.canonical_name END AS canonical_name,
    CASE WHEN h.state_seq<=l.cap THEN h.place_id ELSE prior.physical_parent#>>'{pose,placeId}' END AS place_id,
    CASE WHEN h.state_seq<=l.cap THEN h.parent_entity_id ELSE coalesce(prior.physical_parent->>'parentEntityId',
      prior.physical_parent->>'hostEntityId',prior.physical_parent->>'surfaceEntityId') END AS parent_entity_id,
    CASE WHEN h.state_seq<=l.cap THEN h.parent_mode ELSE prior.physical_parent->>'mode' END AS parent_mode,
    h.kind,coalesce(prior.deleted,h.deleted) AS deleted,coalesce(prior.receipt_id,h.receipt_id) AS receipt_id,
    coalesce(prior.state_seq,h.state_seq) AS state_seq
    FROM lineage l JOIN rpe_v5.rpe_kernel_head_ptr h ON h.world_id=l.wid AND h.branch_id=l.bid
    LEFT JOIN LATERAL (SELECT * FROM rpe_v5.rpe_entity_rev e WHERE h.state_seq>l.cap AND e.world_id=l.wid
      AND e.branch_id=l.bid AND e.reality_id=h.reality_id AND e.entity_id=h.entity_id AND e.state_seq<=l.cap
      ORDER BY e.state_seq DESC LIMIT 1) prior ON true
    WHERE h.reality_id=${realityId} AND (h.state_seq<=l.cap OR prior.state_seq IS NOT NULL)
      ${id ? sql`AND h.entity_id=${id}` : sql``}
    ORDER BY h.entity_id,l.hop DESC ${id ? sql`LIMIT 1` : sql``}`;
}

async function physicalState(sql: MindSql, key: MindKey & { realityId: string }, cut: Cut, inspect: boolean) {
  const { actorId, realityId } = key;
  const path = await sql`WITH RECURSIVE ${lineage(sql, key)}, path AS (
      SELECT h.*, ARRAY[h.entity_id] AS visited FROM (${heads(sql, realityId, sql`${actorId}`)}) h WHERE NOT h.deleted
      UNION ALL
      SELECT p.*,path.visited || p.entity_id FROM path CROSS JOIN LATERAL
        (${heads(sql, realityId, sql`coalesce(path.parent_entity_id,path.place_id)`)}) p
      WHERE NOT p.deleted AND p.entity_id <> ALL(path.visited) AND cardinality(path.visited)<200
    )
    SELECT path.entity_id,path.canonical_name,path.place_id,coalesce(rev.state_json->'competenceEnvelope',
      rev.state_json->'competence') AS competence
    FROM path LEFT JOIN LATERAL (
      SELECT e.state_json FROM lineage l JOIN rpe_v5.rpe_entity_rev e ON e.world_id=l.wid AND e.branch_id=l.bid
      WHERE path.entity_id=${actorId} AND e.reality_id=${realityId} AND e.entity_id=path.entity_id
        AND e.state_seq=path.state_seq AND e.receipt_id=path.receipt_id AND e.state_seq<=l.cap LIMIT 1
    ) rev ON true ORDER BY cardinality(path.visited) LIMIT 200`;
  const carried = await sql`SELECT entity_id,canonical_name,state_json->>'kind' AS kind,physical_parent->>'mode' AS parent_mode
    FROM (${belongings(sql,{ ...cut,realityId },{ entityId:actorId,viewerActorId:actorId,
      viewerLens:inspect ? "veil_open" : "veil_down" })}) h
    WHERE parent_entity_id=${actorId} AND NOT deleted ORDER BY entity_id LIMIT 200`;
  const locationBreadcrumb = path.slice(1).reverse().map(p => ({ entityId: String(p.entity_id), name: String(p.canonical_name) }));
  const placeId: string | undefined = path[0]?.place_id ?? locationBreadcrumb.at(-1)?.entityId;
  const competence: unknown = path[0]?.competence;
  if (competence != null && (!kernelValidators.competenceEnvelope.check(competence) || competence.entityId !== actorId)) {
    throw new TypeError("Invalid competence envelope");
  }
  return {
    locationBreadcrumb, placeId, competence,
    carriedItems: carried.map(r => ({ entityId: r.entity_id, name: r.canonical_name, kind: r.kind, mode: r.parent_mode })),
  };
}

async function blindSpots(sql: MindSql, input: SheetInput, realityId: string, placeId: string | undefined,
  sceneRefs: readonly string[]) {
  const { worldId, branchId, actorId } = input;
  const seats = [actorId, `character:${actorId}`];
  // A source may be an active scene reference or a wiki entry bound to a scene entity.
  // Report the reference only, never secret text or its hash.
  const rows = await sql`WITH ${lineage(sql, input)}, scene AS (
      SELECT unnest(${sceneRefs}::text[]) AS id
      UNION ALL
      (SELECT entity_id FROM (${heads(sql, realityId)}) h WHERE place_id=${placeId ?? null} AND NOT deleted LIMIT 200)
    ), twins AS (
      SELECT DISTINCT ON (s.source_ref,s.norm_sha256) s.*,a.entity_id
      FROM lineage l JOIN rpe_v5.rpe_secret_twin_hash s ON s.world_id=l.wid AND s.branch_id=l.bid
      LEFT JOIN LATERAL (SELECT a.entity_id,a.deleted,a.state_seq FROM lineage v JOIN rpe_v5.rpe_wiki_article a
        ON a.world_id=v.wid AND a.branch_id=v.bid AND a.state_seq<=v.cap WHERE a.slug=regexp_replace(s.source_ref,'^wiki:','')
        ORDER BY v.hop DESC,a.state_seq DESC LIMIT 1) a ON true
      WHERE s.state_seq<=l.cap AND NOT coalesce(a.deleted,false) AND (a.state_seq IS NULL OR a.state_seq<=s.state_seq)
      ORDER BY s.source_ref,s.norm_sha256,l.hop DESC,s.state_seq DESC
    )
    SELECT s.source_ref FROM twins s
    WHERE NOT s.deleted AND (s.hidden_from_seat_ids && ${seats}::text[]
        OR (cardinality(s.known_seat_ids)>0 AND NOT s.known_seat_ids && ${seats}::text[]))
      ${input.blindScope === "all_tracked" ? sql`` : sql`AND EXISTS (
        SELECT FROM scene WHERE id=s.source_ref OR id=s.entity_id LIMIT 1)`}
    UNION
    SELECT u.lock_id FROM (SELECT DISTINCT ON (u.lock_id) u.* FROM rpe_v5.rpe_protected_unknown u
      LEFT JOIN lineage l ON u.world_id=l.wid AND u.branch_id=l.bid
      WHERE u.world_id=${worldId} AND ((u.branch_id='' AND u.state_seq<=(SELECT at_seq FROM cut)) OR u.state_seq<=l.cap)
      ORDER BY u.lock_id,l.hop DESC NULLS LAST,u.state_seq DESC) u WHERE u.status='locked'
      ${input.blindScope === "all_tracked" ? sql`` : sql`AND EXISTS (
        SELECT FROM scene WHERE id=ANY(u.scope_tags) LIMIT 1)`}
    ORDER BY source_ref LIMIT 200`;
  return rows.map(r => String(r.source_ref));
}

function beliefs(items: CastBeliefRevision[], inspect:boolean) {
  const grounded: CastBeliefRevision[] = [], believesWronglyWarped: CastBeliefRevision[] = [], rumor: CastBeliefRevision[] = [];
  for (const b of items) {
    if (inspect && (b.divergenceNote || b.stance === "deceived" || b.warpedFromBeliefRevId)) believesWronglyWarped.push(b);
    else if (b.stance !== "certain" || ["hearsay","dreamed","inferred"].includes(b.epistemicMode)) rumor.push(b);
    else grounded.push(b);
  }
  return { grounded, believesWronglyWarped, rumor };
}

// Apply the search before the memory keyset and byte window.
async function searchedMemories(sql:MindSql,key:SheetInput,term:string) {
  const [seq,id,extra]=key.cursor?.split("/") ?? [];
  if (key.cursor!=null && (!/^\d+$/.test(seq) || !id || extra!=null)) throw new RangeError("Invalid memory cursor");
  const limit=key.limit ?? 50;
  const rows=await sql`with ${memoryCut(sql,key,key.actorId)}, matched as (
    select ${memoryColumns(sql)} from memories where actor_id=${key.actorId}
      and strpos(lower(subjective_text),lower(${term}))>0
      ${id ? sql`and (turn_seq,memory_id)<(${seq}::bigint,${id}::uuid)` : sql``}
    order by turn_seq desc,memory_id desc limit ${limit+1}
  ), sized as (select m.*,count(*) over() available,row_number() over(order by turn_seq desc,memory_id desc) as ordinal,
    sum(octet_length(row_to_json(m)::text)+96) over(order by turn_seq desc,memory_id desc) bytes from matched m)
    select * from sized where bytes<=98304 or ordinal=1 order by turn_seq desc,memory_id desc limit ${limit}`;
  const items=rows.map(livedMemory),last=items.at(-1);
  return {items,nextCursor:last && Number(rows[0].available)>items.length ? last.turnSeq+"/"+last.memoryId : null};
}

export async function readFourLensMindSheet(sql: MindSql, input: SheetInput) {
  const inspect = canInspect(input);
  if (!inspect && !isOwnSeat(input.callerPrincipal, input)) throw new SeatForbiddenError();
  const { worldId, branchId, actorId, blindScope = "in_scene" } = input;
  const cut = await readCut(sql,input);
  const asOfTurnSeq = cut.asOfTurnSeq, asOfStateSeq = cut.seq;
  let realityId = cut.realityId;
  if (!inspect) {
    const seen = await listRealitiesForSeat(sql, { worldId, branchId, asOfStateSeq, viewerSeatId: actorId, limit: 200 });
    if (!seen.length && realityId !== cut.activeRealityId) throw new SeatForbiddenError();
    if (seen.length && !seen.some(r => r.realityId === realityId)) {
      if (input.realityId != null) throw new SeatForbiddenError();
      realityId = seen[0].realityId;
    }
  }
  const key = { ...input, actorId, asOfStateSeq, realityId };
  const [config, growth, timeline, known, physical, counts, privateDesk] = await Promise.all([
    getSeatConfig(sql,key), listPendingGrowthProposals(sql,key), input.q ? searchedMemories(sql,key,input.q) : memoryTimeline(sql,key),
    listCastBeliefs(sql,{ ...key,cursor:input.knowledgeCursor }), physicalState(sql,key,cut,inspect),
    sql`WITH ${sensory(sql, key, key.actorId)} SELECT count(*)::int AS pending FROM sensory
      WHERE actor_id=${actorId} AND encoding_state='heard_waiting' LIMIT 1`,
    listPrivateDeskDocs(sql,key),
  ]);
  if (!config) throw new RangeError("Missing geological self");
  const { competence, ...location } = physical;
  const competenceEnvelope = config.competenceEnvelope;
  const self = config.geologicalSelf;
  const standingGraph = Object.fromEntries(Object.entries(self.standingGraph).map(([targetEntityId,s]) =>
    [targetEntityId,{ ...s,targetEntityId,updatedAtTurnSeq:s.updatedAtStateSeq }]));
  const sceneRefs = [actorId, ...location.locationBreadcrumb.map(p => p.entityId), ...(input.sceneSourceRefs ?? [])];
  if (location.placeId) sceneRefs.push(location.placeId);
  const blindTo = inspect ? await blindSpots(sql, key, realityId, location.placeId, sceneRefs) : [];
  return readPlaneResult({
    rightNow: {
      tier3Summary: serializeTier3Self({ ...self, standingGraph }), tier1Slots: positions(config.workingSlots), competenceEnvelope,
      pendingGrowthProposals: growth, privateDesk,
    },
    whatTheyKnow: { ...beliefs(known.items,inspect), blindScope, blindTo, nextCursor: known.nextCursor },
    whatTheyRemember: { ...timeline, asOfStateSeq, asOfTurnSeq, realityId, pendingSensoryCount: Number(counts[0].pending) },
    inTheWorld: { ...location, realityId, seatTier: config.seatTier, understudyMode: config.understudyMode,
      livedElapsedMs: config.livedElapsedMs, castLineTrusted: config.castLineTrusted, ensembleGroupId: config.ensembleGroupId },
  });
}

type InspectInput = Viewer & { asOfStateSeq?: number; asOfTurnSeq?: number; worldId: string; branchId: string; realityId?: string } & (
  { receiptId: string; turnSeq?: never; beatIndex?: never } |
  { receiptId?: never; turnSeq: number; beatIndex: number }
);

export async function inspectEpistemicDivergence(sql: MindSql, input: InspectInput) {
  if (!canInspect(input)) throw new SeatForbiddenError();
  const { worldId, branchId, receiptId } = input;
  const anchors = await sql`WITH ${lineage(sql, input)} SELECT l.hop,r.receipt_id, r.literary_turn_seq AS turn_seq, r.beat_index, r.reality_id, r.take_id, r.actor_seat,
      r.target_place_id, r.worded_summary, r.op_kind, r.blueprint_id, r.blueprint_semver,
      r.before_slice, r.after_slice, r.target_entity_ids, b.prose_literal, b.place_id
    FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid AND r.state_seq<=l.cap
    LEFT JOIN rpe_v5.rpe_chronicle_turn t ON t.world_id = r.world_id AND t.branch_id = r.branch_id AND t.turn_seq = r.literary_turn_seq
    LEFT JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id = r.world_id AND b.branch_id = r.branch_id
      AND b.turn_seq = r.literary_turn_seq AND b.beat_index = r.beat_index AND b.take_id = r.take_id AND b.reality_id = r.reality_id
    WHERE r.op_kind NOT LIKE 'mind.%'
      ${receiptId !== undefined ? sql`AND r.receipt_id = ${receiptId}` : sql`AND r.literary_turn_seq = ${input.turnSeq}
        AND r.beat_index = ${input.beatIndex} AND r.superseded_by_receipt_id IS NULL
        AND (t.active_take_id IS NULL OR t.active_take_id = r.take_id)`}
      ${input.realityId != null ? sql`AND r.reality_id = ${input.realityId}` : sql``}
    ORDER BY l.hop DESC,r.created_at, r.receipt_id LIMIT 200`;
  let first = anchors[0];
  // A spoken beat can be purely literary. It still has an objective text and
  // anonymous sensory rows even when there was no state-changing kernel op.
  if (!first && receiptId === undefined) {
    [first] = await sql`WITH ${lineage(sql, input)} SELECT l.hop,b.turn_seq, b.beat_index, b.reality_id, b.take_id, b.prose_literal, b.place_id
      FROM lineage l JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id=l.wid AND b.branch_id=l.bid JOIN rpe_v5.rpe_chronicle_turn t USING (world_id, branch_id, turn_seq)
      LEFT JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=t.world_id AND k.branch_id=t.branch_id
        AND k.turn_seq=t.turn_seq AND k.take_id=t.active_take_id
      WHERE coalesce(t.committed_state_seq,nullif(k.post_turn_state_seq,0))<=l.cap AND b.turn_seq = ${input.turnSeq}
        AND b.beat_index = ${input.beatIndex} AND b.take_id = t.active_take_id
        ${input.realityId != null ? sql`AND b.reality_id = ${input.realityId}` : sql``} ORDER BY l.hop DESC LIMIT 1`;
  }
  if (!first) throw new RangeError("Missing causal anchor");
  const turnSeq = Number(first.turn_seq), beatIndex = Number(first.beat_index);
  const realityId: string = first.reality_id;
  const scope = anchors.filter(r => r.hop === first.hop && r.reality_id === realityId && r.take_id === first.take_id);
  const ids = scope.map(r => String(r.receipt_id));
  const placeId = first.target_place_id ?? first.place_id;
  const matches = sql`(source_receipt_id = ANY(${ids}::uuid[])
    ${receiptId === undefined ? sql`OR source_receipt_id IS NULL` : sql``})`;
  const senses = await sql`WITH ${sensory(sql, { ...input,realityId })} SELECT actor_id, sensory_id, source_receipt_id, clarity, perceived_text, encoding_state,
      tripped_stake_telemetry FROM sensory
    WHERE reality_id = ${realityId} AND literary_turn_seq = ${turnSeq} AND beat_index = ${beatIndex}
      AND ${matches} ORDER BY actor_id, sensory_id LIMIT 200`;
  const sources = [...ids, ...senses.filter(s => !s.source_receipt_id).map(s => s.sensory_id)];
  const [memories, occupants, horizons, drifts] = await Promise.all([
    sql`WITH ${memoryCut(sql, { ...input,realityId })} SELECT ${memoryColumns(sql)} FROM memories
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND source_receipt_ids && ${sources}::uuid[]
      ORDER BY actor_id, memory_id LIMIT 200`,
    sql`WITH ${sensory(sql, { ...input, realityId, asOfStateSeq: undefined, asOfTurnSeq: turnSeq })}
      SELECT entity_id FROM (${heads(sql, realityId)}) h
      WHERE h.kind='person' AND NOT h.deleted AND h.place_id=${placeId ?? null}
        AND h.entity_id<>ALL(${scope.map(r => r.actor_seat)}::text[])
        AND ('character:' || h.entity_id)<>ALL(${scope.map(r => r.actor_seat)}::text[])
        AND NOT EXISTS (SELECT FROM sensory i WHERE i.reality_id=${realityId} AND i.actor_id=h.entity_id
          AND i.literary_turn_seq=${turnSeq} AND i.beat_index=${beatIndex} AND ${matches} LIMIT 1)
      ORDER BY entity_id LIMIT 200`,
    sql`WITH ${lineage(sql, input)} SELECT horizon_id,title,payload_jsonb FROM (
        SELECT DISTINCT ON (h.horizon_id) h.* FROM lineage l JOIN rpe_v5.rpe_story_horizon h
          ON h.world_id=l.wid AND h.branch_id=l.bid AND h.state_seq<=l.cap
        WHERE h.reality_id=${realityId} ORDER BY h.horizon_id,l.hop DESC,h.state_seq DESC
      ) chosen WHERE NOT deleted AND literary_turn_seq=${turnSeq} ORDER BY horizon_id LIMIT 200`,
    // Surface orphan claims at turn granularity, never as a verified link to this receipt.
    sql`WITH ${memoryCut(sql, { ...input,realityId })} SELECT actor_id, memory_id FROM memories
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND literary_turn_seq = ${turnSeq}
        AND actor_id = ANY(${senses.map(s => s.actor_id)}::text[]) AND cardinality(source_receipt_ids) = 0
        AND provenance->>'syntheticOrigin' IS NULL ORDER BY actor_id, memory_id LIMIT 200`,
  ]);
  const related = await sql`WITH ${lineage(sql,{ ...input,realityId })} SELECT actors.actor,
      seat.seat_tier,seat.working_slots,b.*, ARRAY(SELECT d.doc_path FROM (${documents(sql,{ ...input,actorId: "" },undefined,"",sql`actors.actor`)}) d
        WHERE EXISTS (SELECT FROM unnest(actors.ids) id WHERE position(id::text in d.content_md)>0 LIMIT 1)
        ORDER BY d.doc_path LIMIT 50) AS desk_paths
    FROM (SELECT actor,array_agg(id) AS ids FROM unnest(${memories.map(m=>m.actor_id)}::text[],
        ${memories.map(m=>m.memory_id)}::uuid[]) x(actor,id) GROUP BY actor) actors
    LEFT JOIN LATERAL (${seatRow(sql,sql`actors.actor`)}) seat ON true
    LEFT JOIN LATERAL (${beliefRows(sql,sql`actors.actor`)}) b ON b.supporting_episode_ids && actors.ids
    ORDER BY actors.actor,b.subject_kind,b.subject_id,b.claim_facet LIMIT 200`;
  const orphans = new Map<string, string[]>();
  for (const row of drifts) {
    const list = orphans.get(row.actor_id) ?? [];
    list.push(row.memory_id);
    orphans.set(row.actor_id, list);
  }
  const byReceipt = new Map<string, Map<string, LivedMemory[]>>();
  for (const row of memories) {
    const m = livedMemory(row);
    let links = byReceipt.get(m.actorId);
    if (!links) byReceipt.set(m.actorId, links = new Map());
    for (const id of m.provenance.sourceReceiptIds) {
      const linked = links.get(id) ?? [];
      linked.push(m);
      links.set(id, linked);
    }
  }
  return readPlaneResult({
    anchor: {
      receiptId: first.receipt_id ?? null, turnSeq, beatIndex, realityId, placeId,
      text: first.prose_literal ?? first.worded_summary, opKind: first.op_kind,
      before: first.before_slice, after: first.after_slice, entityIds: first.target_entity_ids,
      hookChain: scope.map(r => ({ receiptId: r.receipt_id, blueprintId: r.blueprint_id,
        semver: r.blueprint_semver, summary: r.worded_summary })),
    },
    witnesses: senses.map(s => {
      const linked = byReceipt.get(s.actor_id)?.get(s.source_receipt_id ?? s.sensory_id) ?? [];
      const unlinkedAtTurn = orphans.get(s.actor_id) ?? [];
      return {
        actorId: String(s.actor_id),
        beliefs: related.filter(row => row.actor===s.actor_id && row.belief_rev_id &&
          linked.some(m => row.supporting_episode_ids.includes(m.memoryId))).map(row => belief(row,branchId,true)),
        deskPaths: related.find(row=>row.actor===s.actor_id)?.desk_paths,
        workingSlots: related.find(row=>row.actor===s.actor_id)?.working_slots,
        sensoryId: s.sensory_id, sourceReceiptId: s.source_receipt_id,
        clarity: s.clarity, perceivedText: redactMuffledSpeech(s.perceived_text,s.clarity,s.clarity==="visual_only"), encodingState: s.encoding_state,
        trippedStakeTelemetry: s.tripped_stake_telemetry, memories: linked,
        dramaticIrony: linked.some(m => m.dramaticIrony), driftWarning: unlinkedAtTurn.length > 0, unlinkedAtTurn,
      };
    }),
    outOfEarshotActorIds: occupants.filter(r => !byReceipt.has(r.entity_id)).map(r => String(r.entity_id)),
    horizon: horizons.map(r => ({ horizonId: r.horizon_id, title: r.title, payload: r.payload_jsonb })),
  });
}
