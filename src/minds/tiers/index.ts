// CORE §§4.2, 5.1, 7.2. The three character-owned tiers. Only explicit warp changes
// lived prose. Search, decay and receipt traversal never evaluate a stored macro.
import {
  kernelValidators, type CognitiveProvenance, type MemoryRetention, type SeatTier,
  type Tier1WorkingSlot, type Tier2KeystoneMemory, type Tier3GeologicalSelf, type UnderstudyMode,
} from "../../kernel/types";
import { listPendingGrowthProposals } from "../growth";
import {
  checkTurn, onBranch, MembraneForbiddenError, pageSize, requireWriter,
  type ActorKey, type MindKey, type MindSql, type MindWrite, type SeatCaller,
} from "./access";

export type WorkingSlot = Tier1WorkingSlot & { slotIndex: number };

export async function upsertTier1Slot(sql: MindSql, input: MindWrite & WorkingSlot) {
  requireWriter(input);
  const { worldId, branchId, actorId, slotIndex, slotId, kind, text, sourceBlueprintId, updatedAtTurnSeq } = input;
  const slot = { slotId, kind, text, updatedAtTurnSeq, ...(sourceBlueprintId != null && { sourceBlueprintId }) };
  if (!kernelValidators.tier1WorkingSlot.check(slot) || !slotId || !text.trim()
    || !Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 12) throw new RangeError("Invalid working slot");
  return onBranch(sql, input, async tx => {
    // The primary key fixes the name, not the ordinal. Serialize the two together, even
    // when the actor has no rows yet. Reusing an ordinal evicts its previous name.
    const occupied = await tx`SELECT world_id, slot_id, slot_index FROM rpe_v5.rpe_cast_tier1_slot
      WHERE branch_id = ${branchId} AND actor_id = ${actorId}
        AND (slot_id = ${slotId} OR slot_index = ${slotIndex}) FOR UPDATE`;
    if (occupied.some(row => row.world_id !== worldId)) throw new MembraneForbiddenError();
    if (occupied.some(row => row.slot_id === slotId && row.slot_index !== slotIndex)) {
      throw new RangeError("A named slot has a fixed position");
    }
    if (occupied.length) {
      await tx`UPDATE rpe_v5.rpe_cast_tier1_slot SET slot_id = ${slotId}, kind = ${kind},
        text_vernacular = ${text}, source_blueprint_id = ${sourceBlueprintId ?? null}, updated_at_turn_seq = ${updatedAtTurnSeq}
        WHERE world_id = ${worldId} AND branch_id = ${branchId} AND actor_id = ${actorId} AND slot_index = ${slotIndex}`;
    } else {
      await tx`INSERT INTO rpe_v5.rpe_cast_tier1_slot
        (world_id, branch_id, actor_id, slot_id, slot_index, kind, text_vernacular, source_blueprint_id, updated_at_turn_seq)
        VALUES (${worldId}, ${branchId}, ${actorId}, ${slotId}, ${slotIndex}, ${kind}, ${text}, ${sourceBlueprintId ?? null}, ${updatedAtTurnSeq})`;
    }
    return { ...slot, slotIndex };
  });
}

export async function listTier1Slots(sql: MindSql, key: MindKey): Promise<WorkingSlot[]> {
  const rows = await sql`SELECT slot_id, slot_index, kind, text_vernacular, source_blueprint_id, updated_at_turn_seq
    FROM rpe_v5.rpe_cast_tier1_slot WHERE world_id = ${key.worldId} AND branch_id = ${key.branchId}
      AND actor_id = ${key.actorId} ORDER BY slot_index LIMIT 12`;
  return rows.map(r => ({
    slotId: r.slot_id, slotIndex: r.slot_index, kind: r.kind, text: r.text_vernacular,
    ...(r.source_blueprint_id != null && { sourceBlueprintId: r.source_blueprint_id }),
    updatedAtTurnSeq: Number(r.updated_at_turn_seq),
  }));
}

export async function deleteTier1Slot(sql: MindSql, key: MindWrite & { slotId: string }) {
  requireWriter(key);
  const deleted = await sql`DELETE FROM rpe_v5.rpe_cast_tier1_slot WHERE world_id = ${key.worldId}
    AND branch_id = ${key.branchId} AND actor_id = ${key.actorId} AND slot_id = ${key.slotId}`;
  return deleted.count === 1;
}

export function trustFlags(p: CognitiveProvenance) {
  return {
    driftWarning: !p.sourceReceiptIds.length && !p.syntheticOrigin,
    dramaticIrony: p.confidence === "certain" && (p.fidelityState === "warped" || p.epistemicChain.hops >= 2),
    selfRationalized: p.syntheticOrigin === "inference" || p.syntheticOrigin === "rationalization",
  };
}

export type LivedMemory = Tier2KeystoneMemory & ReturnType<typeof trustFlags>;

export function memoryColumns(sql: MindSql) {
  return sql`memory_id, branch_id, actor_id, turn_seq, world_clock_ms, subjective_text, emotional_charge,
    retention, provenance, source_receipt_ids, entity_refs, place_id`;
}

export function livedMemory(row: Record<string, any>): LivedMemory {
  const provenance: CognitiveProvenance = { ...row.provenance, sourceReceiptIds: row.source_receipt_ids };
  return {
    actorId: row.actor_id, branchId: row.branch_id, memoryId: row.memory_id,
    worldClockMs: row.world_clock_ms, turnSeq: Number(row.turn_seq), subjectiveText: row.subjective_text,
    emotionalCharge: row.emotional_charge, retention: row.retention, entityRefs: row.entity_refs,
    ...(row.place_id != null && { placeId: row.place_id }), provenance, ...trustFlags(provenance),
  };
}

export type MemoryInput = MindWrite & {
  memoryId?: string;
  turnSeq: number;
  worldClockMs: number;
  subjectiveText: string;
  emotionalCharge: number;
  retention: MemoryRetention;
  provenance: CognitiveProvenance;
  entityRefs?: readonly string[];
  placeId?: string;
};

export async function recordTier2Memory(sql: MindSql, input: MemoryInput) {
  requireWriter(input);
  const { memoryId = crypto.randomUUID(), worldId, branchId, actorId, turnSeq, worldClockMs, subjectiveText,
    emotionalCharge, retention, provenance, entityRefs = [], placeId } = input;
  const memory = { memoryId, branchId, actorId, turnSeq, worldClockMs, subjectiveText, emotionalCharge, retention,
    provenance, entityRefs, ...(placeId != null && { placeId }) };
  if (!kernelValidators.tier2KeystoneMemory.check(memory) || !subjectiveText.trim() || !provenance.agendaLens.trim()
    || (provenance.fidelityState === "warped") !== !!provenance.warpedFrom
    || (provenance.warpedFrom && (!provenance.warpedFrom.priorText.trim() || !provenance.warpedFrom.driftReason.trim()))
    || !Number.isFinite(worldClockMs) || !Number.isFinite(emotionalCharge)) throw new TypeError("Invalid lived memory");
  // A Keeper may consolidate this actor's perceptions, never arbitrary
  // omniscient anchors, even when it knows their IDs through company tools.
  const perceived = input.callerRole === "Keeper" && provenance.sourceReceiptIds.length
    ? sql`WHERE NOT EXISTS (
        SELECT FROM unnest(${provenance.sourceReceiptIds}::uuid[]) src(id)
        WHERE NOT EXISTS (SELECT FROM rpe_v5.rpe_cast_sensory_inbox i
          WHERE i.branch_id = ${branchId} AND i.actor_id = ${actorId} AND i.turn_seq <= ${turnSeq}
            AND (i.source_receipt_id = src.id OR i.sensory_id = src.id)))`
    : sql``;
  const [row] = await sql`INSERT INTO rpe_v5.rpe_cast_tier2_memory
    (memory_id, world_id, branch_id, actor_id, turn_seq, world_clock_ms, subjective_text, emotional_charge,
      retention, source_receipt_ids, provenance, entity_refs, place_id)
    SELECT ${memoryId}, ${worldId}, ${branchId}, ${actorId}, ${turnSeq}, ${worldClockMs}, ${subjectiveText},
      ${emotionalCharge}, ${retention}, ${provenance.sourceReceiptIds}::uuid[], ${sql.json({ ...provenance })}::jsonb,
      ${entityRefs}::text[], ${placeId ?? null} ${perceived} RETURNING ${memoryColumns(sql)}`;
  if (!row) throw new MembraneForbiddenError();
  return livedMemory(row);
}

export async function applyMemoryDecay(sql: MindSql, key: MindWrite & {
  turnSeq: number; settleAfterTurns: number; fadeAfterTurns: number;
}) {
  requireWriter(key);
  const { turnSeq, settleAfterTurns, fadeAfterTurns } = key;
  for (const n of [turnSeq, settleAfterTurns, fadeAfterTurns]) checkTurn(n);
  if (fadeAfterTurns <= settleAfterTurns) throw new RangeError("Fading must follow settling");
  const settled = turnSeq - settleAfterTurns, faded = turnSeq - fadeAfterTurns;
  // Compute from age, so a delayed or repeated consolidation cannot double-age a memory.
  const changes = await sql`UPDATE rpe_v5.rpe_cast_tier2_memory SET provenance = jsonb_set(provenance,
    '{fidelityState}', CASE WHEN turn_seq <= ${faded} THEN '"faded"'::jsonb ELSE '"settled"'::jsonb END)
    WHERE world_id = ${key.worldId} AND branch_id = ${key.branchId} AND actor_id = ${key.actorId}
      AND retention = 'ephemeral' AND emotional_charge < 0.65 AND turn_seq <= ${settled}
      AND (provenance->>'fidelityState' = 'vivid'
        OR (provenance->>'fidelityState' = 'settled' AND turn_seq <= ${faded}))`;
  return changes.count;
}

export async function warpTier2Memory(sql: MindSql, input: MindWrite & {
  memoryId: string; subjectiveText: string; turnSeq: number; driftReason: string;
}) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  if (!input.subjectiveText.trim() || !input.driftReason.trim()) throw new TypeError("Missing text or reason");
  const [row] = await sql`UPDATE rpe_v5.rpe_cast_tier2_memory SET subjective_text = ${input.subjectiveText},
      provenance = provenance || jsonb_build_object('fidelityState', 'warped', 'warpedFrom',
        jsonb_build_object('priorText', subjective_text, 'warpedAtTurnSeq', ${input.turnSeq}::bigint,
          'driftReason', ${input.driftReason}::text))
    WHERE world_id = ${input.worldId} AND branch_id = ${input.branchId} AND actor_id = ${input.actorId}
      AND memory_id = ${input.memoryId} AND turn_seq <= ${input.turnSeq} AND provenance->>'fidelityState' = 'settled'
    RETURNING ${memoryColumns(sql)}`;
  if (!row) throw new RangeError("A settled memory is required");
  return livedMemory(row);
}

// Undo traverses all dependent actors within the branch. Only the character recall
// tool below is exposed to a cast seat.
export async function findMemoriesByReceiptId(sql: MindSql, key: {
  worldId: string; branchId: string; receiptId: string; afterMemoryId?: string; limit?: number;
}) {
  const rows = await sql`SELECT ${memoryColumns(sql)} FROM rpe_v5.rpe_cast_tier2_memory
    WHERE source_receipt_ids @> ARRAY[${key.receiptId}]::uuid[]
      AND world_id = ${key.worldId} AND branch_id = ${key.branchId}
      ${key.afterMemoryId ? sql`AND memory_id > ${key.afterMemoryId}` : sql``}
    ORDER BY memory_id LIMIT ${pageSize(key.limit ?? 200)}`;
  return rows.map(livedMemory);
}

export async function recallMemories(sql: MindSql, key: MindKey & SeatCaller & {
  query: string; entityRefs?: readonly string[]; limit?: number;
}) {
  if (!key.actorId || key.callerSeatId !== key.actorId ||
    (key.callerRole && !["Principal Character", "Ensemble", "Understudy"].includes(key.callerRole))) {
    throw new MembraneForbiddenError();
  }
  const refs = key.entityRefs ?? [];
  const rows = await sql`SELECT ${memoryColumns(sql)}
    FROM rpe_v5.rpe_cast_tier2_memory, websearch_to_tsquery('english', ${key.query}) cue
    WHERE world_id = ${key.worldId} AND branch_id = ${key.branchId} AND actor_id = ${key.actorId}
      AND (tsv_en @@ cue ${refs.length ? sql`OR entity_refs && ${refs}::text[]` : sql``})
    ORDER BY (entity_refs && ${refs}::text[]) DESC, ts_rank_cd(tsv_en, cue) DESC,
      emotional_charge DESC, turn_seq DESC, memory_id DESC LIMIT ${pageSize(Math.min(8, key.limit ?? 8))}`;
  return rows.map(livedMemory);
}

export interface MemoryPage {
  cursor?: string;
  limit?: number;
  asOfTurnSeq?: number;
}

export async function memoryTimeline(sql: MindSql, key: MindKey & MemoryPage) {
  const limit = pageSize(key.limit);
  let before = sql``;
  if (key.cursor !== undefined) {
    const [seq, id, extra] = key.cursor.split("/");
    if (!/^\d+$/.test(seq) || !id || extra !== undefined) throw new RangeError("Invalid memory cursor");
    checkTurn(Number(seq));
    before = sql`AND (turn_seq, memory_id) < (${seq}::bigint, ${id}::uuid)`;
  }
  // Two memory slices can share the API's 256 KiB envelope. Size the bounded
  // candidate page in PG, keeping space for the other lenses and trust flags.
  const rows = await sql`WITH candidates AS (
      SELECT ${memoryColumns(sql)} FROM rpe_v5.rpe_cast_tier2_memory
      WHERE world_id = ${key.worldId} AND branch_id = ${key.branchId} AND actor_id = ${key.actorId} ${before}
        ${key.asOfTurnSeq != null ? sql`AND turn_seq <= ${key.asOfTurnSeq}` : sql``}
      ORDER BY turn_seq DESC, memory_id DESC LIMIT ${limit + 1}
    ), sized AS (
      SELECT candidates.*, count(*) OVER () AS available, row_number() OVER (ORDER BY turn_seq DESC, memory_id DESC) AS position,
        sum(octet_length(row_to_json(candidates)::text) + 96)
          OVER (ORDER BY turn_seq DESC, memory_id DESC) AS bytes
      FROM candidates
    )
    SELECT * FROM sized WHERE bytes <= ${96 * 1024} OR position = 1
    ORDER BY turn_seq DESC, memory_id DESC LIMIT ${limit}`;
  const items = rows.map(livedMemory);
  const last = items.at(-1);
  return { items, nextCursor: last && Number(rows[0].available) > items.length ? `${last.turnSeq}/${last.memoryId}` : null };
}

export type GeologicalCore = Omit<Tier3GeologicalSelf, "actorId" | "pendingGrowthProposals">;
export type Tier3State = Tier3GeologicalSelf & {
  seatTier: SeatTier; ensembleGroupId: string | null; understudyMode: UnderstudyMode;
  castLineTrusted: boolean; updatedAtTurnSeq: number;
};
export type SelfInput = MindWrite & {
  self: GeologicalCore; turnSeq: number; seatTier?: SeatTier; ensembleGroupId?: string;
  understudyMode?: UnderstudyMode; castLineTrusted?: boolean;
};

export async function getTier3Self(sql: MindSql, key: ActorKey): Promise<Tier3State | undefined> {
  const [row] = await sql`SELECT seat_tier, ensemble_group_id, understudy_mode, cast_line_trusted,
    payload_jsonb, updated_at_turn_seq FROM rpe_v5.rpe_cast_tier3_self
    WHERE branch_id = ${key.branchId} AND actor_id = ${key.actorId}`;
  if (!row) return;
  return {
    ...row.payload_jsonb, actorId: key.actorId, seatTier: row.seat_tier, ensembleGroupId: row.ensemble_group_id,
    understudyMode: row.understudy_mode, castLineTrusted: row.cast_line_trusted,
    updatedAtTurnSeq: Number(row.updated_at_turn_seq), pendingGrowthProposals: await listPendingGrowthProposals(sql, key),
  };
}

export async function upsertTier3Self(sql: MindSql, input: SelfInput) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  const { actorId, branchId, seatTier, ensembleGroupId, understudyMode, castLineTrusted, self, turnSeq } = input;
  const { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds, standingGraph } = self;
  const payload = { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds, standingGraph };
  if (!kernelValidators.tier3GeologicalSelf.check({ ...payload, actorId, pendingGrowthProposals: [] })
    || Object.entries(standingGraph).some(([id, s]) => id !== s.targetEntityId)
    || (seatTier === "ensemble_member") !== !!ensembleGroupId) throw new TypeError("Invalid geological self");
  const changed = await sql`INSERT INTO rpe_v5.rpe_cast_tier3_self
    (branch_id, actor_id, seat_tier, ensemble_group_id, understudy_mode, cast_line_trusted, payload_jsonb, updated_at_turn_seq)
    VALUES (${branchId}, ${actorId}, ${seatTier ?? "principal"}, ${ensembleGroupId ?? null},
      ${understudyMode ?? "off"}, ${castLineTrusted ?? false}, ${sql.json(payload)}::jsonb, ${turnSeq})
    ON CONFLICT (branch_id, actor_id) DO UPDATE SET payload_jsonb = excluded.payload_jsonb,
      updated_at_turn_seq = excluded.updated_at_turn_seq,
      seat_tier = coalesce(${seatTier ?? null}, rpe_cast_tier3_self.seat_tier),
      understudy_mode = coalesce(${understudyMode ?? null}, rpe_cast_tier3_self.understudy_mode),
      cast_line_trusted = coalesce(${castLineTrusted ?? null}, rpe_cast_tier3_self.cast_line_trusted)
    WHERE ${seatTier == null}::boolean OR rpe_cast_tier3_self.ensemble_group_id IS NOT DISTINCT FROM excluded.ensemble_group_id`;
  if (!changed.count) throw new MembraneForbiddenError();
  return getTier3Self(sql, input);
}

export async function updateStanding(sql: MindSql, input: MindWrite & {
  standing: GeologicalCore["standingGraph"][string];
}) {
  requireWriter(input);
  const s = input.standing;
  checkTurn(s.updatedAtTurnSeq);
  if (!s.targetEntityId || !Number.isFinite(s.trust) || Math.abs(s.trust) > 1 || !Number.isFinite(s.affection)
    || typeof s.leverage !== "string" || typeof s.summary !== "string") throw new TypeError("Invalid standing");
  const result = await sql`UPDATE rpe_v5.rpe_cast_tier3_self SET
    payload_jsonb = jsonb_set(payload_jsonb, ARRAY['standingGraph', ${s.targetEntityId}::text], ${sql.json(s)}::jsonb),
    updated_at_turn_seq = greatest(updated_at_turn_seq, ${s.updatedAtTurnSeq})
    WHERE branch_id = ${input.branchId} AND actor_id = ${input.actorId}`;
  if (!result.count) throw new RangeError("Missing geological self");
  return s;
}

// Zone 1 is a strict allowlist. Use the caller's tokenizer when available, otherwise
// count UTF-8 bytes conservatively. Add whole facts and keep the stored self intact.
export function serializeTier3Self(self: GeologicalCore, countTokens: (value: string) => number = Buffer.byteLength) {
  const prompt: Record<string, unknown> = {};
  const fits = () => countTokens(JSON.stringify(prompt)) <= 1200;
  prompt.voiceFingerprint = self.voiceFingerprint;
  if (!fits()) {
    const chars = Array.from(self.voiceFingerprint);
    let low = 0, high = chars.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      prompt.voiceFingerprint = chars.slice(0, mid).join("");
      if (fits()) low = mid;
      else high = mid - 1;
    }
    prompt.voiceFingerprint = chars.slice(0, low).join("");
  }
  for (const field of ["coreConvictions", "scarsAndTraumas", "instinctiveReflexes", "originLensIds"] as const) {
    const facts: string[] = [];
    prompt[field] = facts;
    if (!fits()) { delete prompt[field]; continue; }
    for (const fact of self[field]) {
      facts.push(fact);
      if (!fits()) { facts.pop(); break; }
    }
  }
  const graph: Record<string, unknown> = Object.create(null);
  prompt.standingGraph = graph;
  if (!fits()) delete prompt.standingGraph;
  else for (const id in self.standingGraph) {
    graph[id] = self.standingGraph[id];
    if (!fits()) { delete graph[id]; break; }
  }
  return JSON.stringify(prompt);
}
