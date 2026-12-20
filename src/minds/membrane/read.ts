// API §§1.3–1.4, 5, CORE §3.2 and UX §§6.4–6.5. Pre-projected, seat-gated inspection.
// The Inspector is an owner surface. Its anchors, missing witnesses and telemetry
// must never be joined into the character's prompt or recall tool.
import type { Fragment } from "postgres";
import { sensory } from "./index";
import { listRealitiesForSeat } from "../../kernel/realities";
import { kernelValidators, type CompetenceEnvelope } from "../../kernel/types";
import {
  getTier3Self, listTier1Slots, livedMemory, memories as memoryCut, memoryColumns, memoryTimeline, serializeTier3Self,
  type LivedMemory, type MemoryPage,
} from "../tiers";
import { canInspect, isOwnSeat, lineage, SeatForbiddenError, type MindKey, type MindSql, type Viewer } from "../tiers/access";

export type SheetInput = MindKey & Viewer & MemoryPage & {
  realityId?: string;
  blindScope?: "in_scene" | "all_tracked";
  sceneSourceRefs?: readonly string[];
  knowledgeCursor?: string;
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
    CASE WHEN h.turn_seq<=l.cap THEN h.canonical_name ELSE prior.canonical_name END AS canonical_name,
    CASE WHEN h.turn_seq<=l.cap THEN h.place_id ELSE prior.physical_parent#>>'{pose,placeId}' END AS place_id,
    CASE WHEN h.turn_seq<=l.cap THEN h.parent_entity_id ELSE coalesce(prior.physical_parent->>'parentEntityId',
      prior.physical_parent->>'hostEntityId',prior.physical_parent->>'surfaceEntityId') END AS parent_entity_id,
    CASE WHEN h.turn_seq<=l.cap THEN h.parent_mode ELSE prior.physical_parent->>'mode' END AS parent_mode,
    h.kind,coalesce(prior.deleted,h.deleted) AS deleted,coalesce(prior.receipt_id,h.receipt_id) AS receipt_id,
    coalesce(prior.turn_seq,h.turn_seq) AS turn_seq
    FROM lineage l JOIN rpe_v5.rpe_kernel_head_ptr h ON h.world_id=l.wid AND h.branch_id=l.bid
    LEFT JOIN LATERAL (SELECT * FROM rpe_v5.rpe_entity_rev e WHERE h.turn_seq>l.cap AND e.world_id=l.wid
      AND e.branch_id=l.bid AND e.reality_id=h.reality_id AND e.entity_id=h.entity_id AND e.turn_seq<=l.cap
      ORDER BY e.turn_seq DESC LIMIT 1) prior ON true
    WHERE h.reality_id=${realityId} AND (h.turn_seq<=l.cap OR prior.turn_seq IS NOT NULL)
      ${id ? sql`AND h.entity_id=${id}` : sql``}
    ORDER BY h.entity_id,l.hop DESC ${id ? sql`LIMIT 1` : sql``}`;
}

async function physicalState(sql: MindSql, key: MindKey & { realityId: string }) {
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
        AND e.turn_seq=path.turn_seq AND e.receipt_id=path.receipt_id AND e.turn_seq<=l.cap LIMIT 1
    ) rev ON true ORDER BY cardinality(path.visited) LIMIT 200`;
  const carried = await sql`WITH ${lineage(sql, key)}
    SELECT entity_id,canonical_name,kind,parent_mode FROM (${heads(sql, realityId)}) h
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
      LEFT JOIN rpe_v5.rpe_wiki_article a ON a.world_id=l.wid AND a.branch_id=l.bid
        AND a.slug=regexp_replace(s.source_ref,'^wiki:','')
      WHERE (a.turn_seq IS NULL OR a.turn_seq<=l.cap) AND NOT EXISTS (
        SELECT FROM lineage newer JOIN rpe_v5.rpe_wiki_article w ON w.world_id=newer.wid AND w.branch_id=newer.bid
        WHERE newer.hop>l.hop AND w.slug=a.slug AND w.turn_seq<=newer.cap LIMIT 1)
      ORDER BY s.source_ref,s.norm_sha256,l.hop DESC
    )
    SELECT s.source_ref FROM twins s
    WHERE (s.hidden_from_seat_ids && ${seats}::text[]
        OR (cardinality(s.known_seat_ids)>0 AND NOT s.known_seat_ids && ${seats}::text[]))
      ${input.blindScope === "all_tracked" ? sql`` : sql`AND EXISTS (
        SELECT FROM scene WHERE id=s.source_ref OR id=s.entity_id LIMIT 1)`}
    UNION
    SELECT u.lock_id FROM rpe_v5.rpe_protected_unknown u LEFT JOIN lineage l ON u.world_id=l.wid AND u.branch_id=l.bid
    WHERE u.world_id=${worldId} AND (u.branch_id IS NULL OR l.bid IS NOT NULL)
      AND (u.status='locked' OR u.released_at_turn_seq>l.cap)
      AND NOT EXISTS (SELECT FROM rpe_v5.rpe_kernel_receipt k WHERE k.world_id=u.world_id AND k.branch_id=l.bid
        AND k.op_kind='wiki.lock' AND k.after_slice->>'lockId'=u.lock_id AND k.after_slice->>'status'='locked'
        AND k.turn_seq>l.cap LIMIT 1)
      ${input.blindScope === "all_tracked" ? sql`` : sql`AND EXISTS (
        SELECT FROM scene WHERE id=ANY(u.scope_tags) LIMIT 1)`}
    ORDER BY source_ref LIMIT 200`;
  return rows.map(r => String(r.source_ref));
}

function beliefs(items: LivedMemory[]) {
  const grounded: LivedMemory[] = [], believesWronglyWarped: LivedMemory[] = [], rumor: LivedMemory[] = [];
  for (const m of items) {
    const p = m.provenance;
    if (p.fidelityState === "warped" || m.dramaticIrony) believesWronglyWarped.push(m);
    else if (p.epistemicChain.hops >= 2 || p.epistemicChain.mode === "rumor" || m.driftWarning
      || p.confidence !== "certain" || m.selfRationalized) rumor.push(m);
    else grounded.push(m);
  }
  return { grounded, believesWronglyWarped, rumor };
}

export async function readFourLensMindSheet(sql: MindSql, input: SheetInput) {
  const inspect = canInspect(input);
  if (!inspect && !isOwnSeat(input.callerPrincipal, input)) throw new SeatForbiddenError();
  const { worldId, branchId, actorId, blindScope = "in_scene" } = input;
  const [branch] = await sql`SELECT active_reality_id, head_seq FROM rpe_v5.rpe_branch
    WHERE world_id = ${worldId} AND branch_id = ${branchId} AND disposition<>'discarded' LIMIT 1`;
  if (!branch) throw new RangeError("Missing branch");
  const asOfTurnSeq = Math.min(input.asOfTurnSeq ?? Number(branch.head_seq), Number(branch.head_seq));
  const key = { worldId, branchId, actorId, asOfTurnSeq };
  let realityId: string = input.realityId ?? branch.active_reality_id;
  if (!inspect) {
    const seen = await listRealitiesForSeat(sql, { worldId, branchId, asOfTurnSeq, viewerSeatId: actorId, limit: 200 });
    if (!seen.length && realityId !== branch.active_reality_id) throw new SeatForbiddenError();
    if (seen.length && !seen.some(r => r.realityId === realityId)) {
      if (input.realityId != null) throw new SeatForbiddenError();
      realityId = seen[0].realityId;
    }
  }
  // Independent cursors, but only one first-page read when the lenses coincide.
  const [self, slots, timeline, knowledge, physical, counts] = await Promise.all([
    getTier3Self(sql, key), listTier1Slots(sql, key), memoryTimeline(sql, { ...input, asOfTurnSeq }),
    input.cursor === input.knowledgeCursor && input.limit == null ? undefined
      : memoryTimeline(sql, { ...key, cursor: input.knowledgeCursor }),
    physicalState(sql, { ...key, realityId }),
    sql`WITH ${sensory(sql, key, key.actorId)} SELECT count(*)::int AS pending FROM sensory
      WHERE actor_id=${actorId} AND encoding_state='heard_waiting' LIMIT 1`,
  ]);
  const known = knowledge ?? timeline;
  if (!self) throw new RangeError("Missing geological self");
  const { competence, ...location } = physical;
  const competenceEnvelope: CompetenceEnvelope = competence ?? {
    entityId: actorId, backgroundLensIds: self.originLensIds, domains: {}, hardLimitations: [], authorityGrants: [],
  };
  const sceneRefs = [actorId, ...location.locationBreadcrumb.map(p => p.entityId), ...(input.sceneSourceRefs ?? [])];
  if (location.placeId) sceneRefs.push(location.placeId);
  const blindTo = inspect ? await blindSpots(sql, { ...input, asOfTurnSeq }, realityId, location.placeId, sceneRefs) : [];
  return readPlaneResult({
    rightNow: {
      tier3Summary: serializeTier3Self(self), tier1Slots: slots, competenceEnvelope,
      pendingGrowthProposals: self.pendingGrowthProposals,
    },
    whatTheyKnow: { ...beliefs(known.items), blindScope, blindTo, nextCursor: known.nextCursor },
    whatTheyRemember: { ...timeline, asOfTurnSeq, realityId, pendingSensoryCount: Number(counts[0].pending) },
    inTheWorld: { ...location, realityId, seatTier: self.seatTier, understudyMode: self.understudyMode,
      castLineTrusted: self.castLineTrusted, ensembleGroupId: self.ensembleGroupId },
  });
}

type InspectInput = Viewer & { asOfTurnSeq?: number; worldId: string; branchId: string; realityId?: string } & (
  { receiptId: string; turnSeq?: never; beatIndex?: never } |
  { receiptId?: never; turnSeq: number; beatIndex: number }
);

export async function inspectEpistemicDivergence(sql: MindSql, input: InspectInput) {
  if (!canInspect(input)) throw new SeatForbiddenError();
  const { worldId, branchId, receiptId } = input;
  const anchors = await sql`WITH ${lineage(sql, input)} SELECT l.hop,r.receipt_id, r.turn_seq, r.beat_index, r.reality_id, r.take_id, r.actor_seat,
      r.target_place_id, r.worded_summary, r.op_kind, r.blueprint_id, r.blueprint_semver,
      r.before_slice, r.after_slice, r.target_entity_ids, b.prose_literal, b.place_id
    FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid AND r.turn_seq<=l.cap
    LEFT JOIN rpe_v5.rpe_chronicle_turn t ON t.world_id = r.world_id AND t.branch_id = r.branch_id AND t.turn_seq = r.turn_seq
    LEFT JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id = r.world_id AND b.branch_id = r.branch_id
      AND b.turn_seq = r.turn_seq AND b.beat_index = r.beat_index AND b.take_id = r.take_id AND b.reality_id = r.reality_id
    WHERE r.op_kind NOT LIKE 'mind.%'
      ${receiptId !== undefined ? sql`AND r.receipt_id = ${receiptId}` : sql`AND r.turn_seq = ${input.turnSeq}
        AND r.beat_index = ${input.beatIndex} AND r.superseded_by_receipt_id IS NULL
        AND (t.active_take_id IS NULL OR t.active_take_id = r.take_id)`}
      ${input.realityId != null ? sql`AND r.reality_id = ${input.realityId}` : sql``}
    ORDER BY l.hop DESC,r.created_at, r.receipt_id LIMIT 200`;
  let first = anchors[0];
  // A spoken beat can be purely literary. It still has an objective text and
  // anonymous sensory rows even when there was no state-changing kernel op.
  if (!first && receiptId === undefined) {
    [first] = await sql`WITH ${lineage(sql, input)} SELECT l.hop,b.turn_seq, b.beat_index, b.reality_id, b.take_id, b.prose_literal, b.place_id
      FROM lineage l JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id=l.wid AND b.branch_id=l.bid AND b.turn_seq<=l.cap JOIN rpe_v5.rpe_chronicle_turn t USING (world_id, branch_id, turn_seq)
      WHERE b.turn_seq = ${input.turnSeq}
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
  const senses = await sql`WITH ${sensory(sql, input)} SELECT actor_id, sensory_id, source_receipt_id, clarity, perceived_text, encoding_state,
      tripped_stake_telemetry FROM sensory
    WHERE reality_id = ${realityId} AND turn_seq = ${turnSeq} AND beat_index = ${beatIndex}
      AND ${matches} ORDER BY actor_id, sensory_id LIMIT 200`;
  const sources = [...ids, ...senses.filter(s => !s.source_receipt_id).map(s => s.sensory_id)];
  const [memories, occupants, horizons, drifts] = await Promise.all([
    sql`WITH ${memoryCut(sql, input)} SELECT ${memoryColumns(sql)} FROM memories
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND source_receipt_ids && ${sources}::uuid[]
      ORDER BY actor_id, memory_id LIMIT 200`,
    sql`WITH ${sensory(sql, { ...input, asOfTurnSeq: turnSeq })}
      SELECT entity_id FROM (${heads(sql, realityId)}) h
      WHERE h.kind='person' AND NOT h.deleted AND h.place_id=${placeId ?? null}
        AND h.entity_id<>ALL(${scope.map(r => r.actor_seat)}::text[])
        AND ('character:' || h.entity_id)<>ALL(${scope.map(r => r.actor_seat)}::text[])
        AND NOT EXISTS (SELECT FROM sensory i WHERE i.reality_id=${realityId} AND i.actor_id=h.entity_id
          AND i.turn_seq=${turnSeq} AND i.beat_index=${beatIndex} AND ${matches} LIMIT 1)
      ORDER BY entity_id LIMIT 200`,
    sql`WITH ${lineage(sql, input)} SELECT horizon_id,title,payload_jsonb FROM (
        SELECT DISTINCT ON (h.horizon_id) h.* FROM lineage l JOIN rpe_v5.rpe_story_horizon h
          ON h.world_id=l.wid AND h.branch_id=l.bid AND h.turn_seq<=l.cap
        WHERE h.reality_id=${realityId} AND h.turn_seq=${turnSeq} ORDER BY h.horizon_id,l.hop DESC
      ) chosen WHERE NOT deleted ORDER BY horizon_id LIMIT 200`,
    // Surface orphan claims at turn granularity, never as a verified link to this receipt.
    sql`WITH ${memoryCut(sql, input)} SELECT actor_id, memory_id FROM memories
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND turn_seq = ${turnSeq}
        AND actor_id = ANY(${senses.map(s => s.actor_id)}::text[]) AND cardinality(source_receipt_ids) = 0
        AND provenance->>'syntheticOrigin' IS NULL ORDER BY actor_id, memory_id LIMIT 200`,
  ]);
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
        actorId: String(s.actor_id), sensoryId: s.sensory_id, sourceReceiptId: s.source_receipt_id,
        clarity: s.clarity, perceivedText: s.perceived_text, encodingState: s.encoding_state,
        trippedStakeTelemetry: s.tripped_stake_telemetry, memories: linked,
        dramaticIrony: linked.some(m => m.dramaticIrony), driftWarning: unlinkedAtTurn.length > 0, unlinkedAtTurn,
      };
    }),
    outOfEarshotActorIds: occupants.filter(r => !byReceipt.has(r.entity_id)).map(r => String(r.entity_id)),
    horizon: horizons.map(r => ({ horizonId: r.horizon_id, title: r.title, payload: r.payload_jsonb })),
  });
}
