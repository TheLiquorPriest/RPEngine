// API §§1.3–1.4, 5 and UX §§6.4–6.5. Pre-projected, seat-gated inspection.
// The Inspector is an owner surface. Its anchors, missing witnesses and telemetry
// must never be joined into the character's prompt or recall tool.
import { kernelValidators, type CompetenceEnvelope } from "../../kernel/types";
import {
  getTier3Self, listTier1Slots, livedMemory, memoryColumns, memoryTimeline, serializeTier3Self,
  type LivedMemory, type MemoryPage,
} from "../tiers";
import { canInspect, isOwnSeat, SeatForbiddenError, type MindKey, type MindSql, type Viewer } from "../tiers/access";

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

async function physicalState(sql: MindSql, key: MindKey & { realityId: string }) {
  const { worldId, branchId, actorId, realityId } = key;
  const path = await sql`WITH RECURSIVE path AS (
      SELECT h.entity_id, h.canonical_name, h.parent_entity_id, h.place_id, h.turn_seq, h.receipt_id,
        ARRAY[h.entity_id] AS visited
      FROM rpe_v5.rpe_kernel_head_ptr h WHERE h.world_id = ${worldId} AND h.branch_id = ${branchId}
        AND h.reality_id = ${realityId} AND h.entity_id = ${actorId} AND NOT h.deleted
      UNION ALL
      SELECT p.entity_id, p.canonical_name, p.parent_entity_id, p.place_id, p.turn_seq, p.receipt_id,
        path.visited || p.entity_id
      FROM path JOIN rpe_v5.rpe_kernel_head_ptr p ON p.world_id = ${worldId} AND p.branch_id = ${branchId}
        AND p.reality_id = ${realityId} AND p.entity_id = coalesce(path.parent_entity_id, path.place_id)
      WHERE NOT p.deleted AND p.entity_id <> ALL(path.visited) AND cardinality(path.visited) < 200
    )
    SELECT path.entity_id, path.canonical_name, path.place_id, rev.state_json->'competenceEnvelope' AS competence
    FROM path LEFT JOIN rpe_v5.rpe_entity_rev rev ON path.entity_id = ${actorId}
      AND rev.world_id = ${worldId} AND rev.branch_id = ${branchId} AND rev.reality_id = ${realityId}
      AND rev.entity_id = path.entity_id AND rev.turn_seq = path.turn_seq AND rev.receipt_id = path.receipt_id
    ORDER BY cardinality(path.visited) LIMIT 200`;
  const carried = await sql`SELECT entity_id, canonical_name, kind, parent_mode FROM rpe_v5.rpe_kernel_head_ptr
    WHERE world_id = ${worldId} AND branch_id = ${branchId} AND reality_id = ${realityId}
      AND parent_entity_id = ${actorId} AND NOT deleted ORDER BY entity_id LIMIT 200`;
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
  const rows = await sql`WITH scene AS (
      SELECT unnest(${sceneRefs}::text[]) AS id
      UNION ALL
      (SELECT entity_id FROM rpe_v5.rpe_kernel_head_ptr WHERE world_id = ${worldId} AND branch_id = ${branchId}
        AND reality_id = ${realityId} AND place_id = ${placeId ?? null} AND NOT deleted LIMIT 200)
    )
    SELECT s.source_ref FROM rpe_v5.rpe_secret_twin_hash s
    WHERE s.world_id = ${worldId} AND s.branch_id = ${branchId}
      AND (s.hidden_from_seat_ids && ${seats}::text[]
        OR (cardinality(s.known_seat_ids) > 0 AND NOT s.known_seat_ids && ${seats}::text[]))
      ${input.blindScope === "all_tracked" ? sql`` : sql`AND (
        s.source_ref IN (SELECT id FROM scene) OR EXISTS (
          SELECT FROM rpe_v5.rpe_wiki_article a WHERE a.world_id = s.world_id AND a.branch_id = s.branch_id
            AND a.slug = s.source_ref AND a.entity_id IN (SELECT id FROM scene)))`}
    UNION
    SELECT lock_id FROM rpe_v5.rpe_protected_unknown WHERE world_id = ${worldId}
      AND (branch_id IS NULL OR branch_id = ${branchId}) AND status = 'locked'
      ${input.blindScope === "all_tracked" ? sql`` : sql`AND scope_tags && ARRAY(SELECT id FROM scene)`}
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
    WHERE world_id = ${worldId} AND branch_id = ${branchId}`;
  if (!branch) throw new RangeError("Missing branch");
  const realityId: string = inspect && input.realityId != null ? input.realityId : branch.active_reality_id;
  const asOfTurnSeq = input.asOfTurnSeq ?? Number(branch.head_seq);
  const key = { worldId, branchId, actorId };
  // Paging back through history must not replace the current beliefs with that old page.
  const current = memoryTimeline(sql, { ...key, asOfTurnSeq: Number(branch.head_seq), cursor: input.knowledgeCursor });
  const [self, slots, timeline, known, physical, counts] = await Promise.all([
    getTier3Self(sql, key), listTier1Slots(sql, key),
    input.cursor == null && input.knowledgeCursor == null && input.limit == null && input.asOfTurnSeq == null
      ? current : memoryTimeline(sql, { ...input, asOfTurnSeq }), current,
    physicalState(sql, { ...key, realityId }),
    sql`SELECT count(*)::int AS pending FROM rpe_v5.rpe_cast_sensory_inbox
      WHERE branch_id = ${branchId} AND actor_id = ${actorId} AND encoding_state = 'heard_waiting'`,
  ]);
  if (!self) throw new RangeError("Missing geological self");
  const { competence, ...location } = physical;
  const competenceEnvelope: CompetenceEnvelope = competence ?? {
    entityId: actorId, backgroundLensIds: self.originLensIds, domains: {}, hardLimitations: [], authorityGrants: [],
  };
  const sceneRefs = [actorId, ...location.locationBreadcrumb.map(p => p.entityId), ...(input.sceneSourceRefs ?? [])];
  if (location.placeId) sceneRefs.push(location.placeId);
  const blindTo = inspect ? await blindSpots(sql, input, realityId, location.placeId, sceneRefs) : [];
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

type InspectInput = Viewer & { worldId: string; branchId: string; realityId?: string } & (
  { receiptId: string; turnSeq?: never; beatIndex?: never } |
  { receiptId?: never; turnSeq: number; beatIndex: number }
);

export async function inspectEpistemicDivergence(sql: MindSql, input: InspectInput) {
  if (!canInspect(input)) throw new SeatForbiddenError();
  const { worldId, branchId, receiptId } = input;
  const anchors = await sql`SELECT r.receipt_id, r.turn_seq, r.beat_index, r.reality_id, r.take_id, r.actor_seat,
      r.target_place_id, r.worded_summary, r.op_kind, r.blueprint_id, r.blueprint_semver,
      r.before_slice, r.after_slice, r.target_entity_ids, b.prose_literal, b.place_id
    FROM rpe_v5.rpe_kernel_receipt r
    LEFT JOIN rpe_v5.rpe_chronicle_turn t ON t.world_id = r.world_id AND t.branch_id = r.branch_id AND t.turn_seq = r.turn_seq
    LEFT JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id = r.world_id AND b.branch_id = r.branch_id
      AND b.turn_seq = r.turn_seq AND b.beat_index = r.beat_index AND b.take_id = r.take_id AND b.reality_id = r.reality_id
    WHERE r.world_id = ${worldId} AND r.branch_id = ${branchId}
      ${receiptId !== undefined ? sql`AND r.receipt_id = ${receiptId}` : sql`AND r.turn_seq = ${input.turnSeq}
        AND r.beat_index = ${input.beatIndex} AND r.superseded_by_receipt_id IS NULL
        AND (t.active_take_id IS NULL OR t.active_take_id = r.take_id)`}
      ${input.realityId != null ? sql`AND r.reality_id = ${input.realityId}` : sql``}
    ORDER BY r.created_at, r.receipt_id LIMIT 200`;
  let first = anchors[0];
  // A spoken beat can be purely literary. It still has an objective text and
  // anonymous sensory rows even when there was no state-changing kernel op.
  if (!first && receiptId === undefined) {
    [first] = await sql`SELECT b.turn_seq, b.beat_index, b.reality_id, b.take_id, b.prose_literal, b.place_id
      FROM rpe_v5.rpe_chronicle_beat b JOIN rpe_v5.rpe_chronicle_turn t USING (world_id, branch_id, turn_seq)
      WHERE b.world_id = ${worldId} AND b.branch_id = ${branchId} AND b.turn_seq = ${input.turnSeq}
        AND b.beat_index = ${input.beatIndex} AND b.take_id = t.active_take_id
        ${input.realityId != null ? sql`AND b.reality_id = ${input.realityId}` : sql``} LIMIT 1`;
  }
  if (!first) throw new RangeError("Missing causal anchor");
  const turnSeq = Number(first.turn_seq), beatIndex = Number(first.beat_index);
  const realityId: string = first.reality_id;
  const scope = anchors.filter(r => r.reality_id === realityId && r.take_id === first.take_id);
  const ids = scope.map(r => String(r.receipt_id));
  const placeId = first.target_place_id ?? first.place_id;
  const matches = sql`(source_receipt_id = ANY(${ids}::uuid[])
    ${receiptId === undefined ? sql`OR source_receipt_id IS NULL` : sql``})`;
  const senses = await sql`SELECT actor_id, sensory_id, source_receipt_id, clarity, perceived_text, encoding_state,
      tripped_stake_telemetry FROM rpe_v5.rpe_cast_sensory_inbox
    WHERE branch_id = ${branchId} AND reality_id = ${realityId} AND turn_seq = ${turnSeq} AND beat_index = ${beatIndex}
      AND ${matches} ORDER BY actor_id, sensory_id LIMIT 200`;
  const sources = [...ids, ...senses.filter(s => !s.source_receipt_id).map(s => s.sensory_id)];
  const [memories, occupants, horizons, drifts] = await Promise.all([
    sql`SELECT ${memoryColumns(sql)} FROM rpe_v5.rpe_cast_tier2_memory
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND source_receipt_ids && ${sources}::uuid[]
      ORDER BY actor_id, memory_id LIMIT 200`,
    sql`SELECT entity_id FROM rpe_v5.rpe_kernel_head_ptr h
      WHERE h.world_id = ${worldId} AND h.branch_id = ${branchId} AND h.reality_id = ${realityId}
        AND h.kind = 'person' AND NOT h.deleted AND h.place_id = ${placeId ?? null} AND h.turn_seq <= ${turnSeq}
        AND h.entity_id <> ALL(${scope.map(r => r.actor_seat)}::text[])
        AND ('character:' || h.entity_id) <> ALL(${scope.map(r => r.actor_seat)}::text[])
        AND NOT EXISTS (SELECT FROM rpe_v5.rpe_cast_sensory_inbox i WHERE i.branch_id = h.branch_id
          AND i.reality_id = h.reality_id AND i.actor_id = h.entity_id AND i.turn_seq = ${turnSeq}
          AND i.beat_index = ${beatIndex} AND ${matches})
      ORDER BY entity_id LIMIT 200`,
    sql`SELECT horizon_id, title, payload_jsonb FROM rpe_v5.rpe_story_horizon
      WHERE world_id = ${worldId} AND branch_id = ${branchId} AND reality_id = ${realityId}
        AND turn_seq = ${turnSeq} AND NOT deleted ORDER BY horizon_id LIMIT 200`,
    // Surface orphan claims at turn granularity, never as a verified link to this receipt.
    sql`SELECT actor_id, memory_id FROM rpe_v5.rpe_cast_tier2_memory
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
