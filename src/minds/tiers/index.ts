// CORE §§4.2, 5.1, 7.2. The three character-owned tiers. Only explicit warp changes
// lived prose. Search, decay and receipt traversal never evaluate a stored macro.
import type { Fragment, TransactionSql } from "postgres";
import {
  kernelValidators, type CognitiveProvenance, type MemoryRetention, type SeatTier,
  type Tier1WorkingSlot, type Tier2KeystoneMemory, type Tier3GeologicalSelf, type UnderstudyMode,
} from "../../kernel/types";
import { listPendingGrowthProposals } from "../growth";
import {
  checkTurn, isOwnSeat, lineage, versions, revisions, transition, recordChanges, onBranch, MembraneForbiddenError, pageSize, requireWriter,
  type ActorKey, type BranchCut, type MindKey, type MindSql, type MindWrite, type SeatCaller,
} from "./access";

export type WorkingSlot = Tier1WorkingSlot & { slotIndex: number };

export function slotVersions(sql: MindSql, actor: Fragment) {
  return versions(sql, "tier1", actor, {
    source: sql`rpe_v5.rpe_cast_tier1_slot`, item: sql`p.slot_index::text`,
    value: sql`jsonb_build_object('slotId',p.slot_id,'kind',p.kind,'textVernacular',p.text_vernacular,
      'sourceBlueprintId',p.source_blueprint_id,'updatedAtTurnSeq',p.updated_at_turn_seq)`,
  }, 12);
}

export async function listTier1Slots(sql: MindSql, key: MindKey): Promise<WorkingSlot[]> {
  const rows = await sql`WITH ${lineage(sql, key)}
    SELECT * FROM (${slotVersions(sql, sql`${key.actorId}::text`)}) slots ORDER BY item::int LIMIT 12`;
  return rows.map(({ item, value: v }) => ({
    slotId: v.slotId, slotIndex: Number(item), kind: v.kind, text: v.textVernacular,
    ...(v.sourceBlueprintId != null && { sourceBlueprintId: v.sourceBlueprintId }),
    updatedAtTurnSeq: v.updatedAtTurnSeq,
  }));
}

function slotValue(slot?: WorkingSlot) {
  if (!slot) return null;
  const { slotId, kind, text, sourceBlueprintId, updatedAtTurnSeq } = slot;
  return { slotId, kind, textVernacular: text, sourceBlueprintId, updatedAtTurnSeq };
}

export async function upsertTier1Slot(sql: MindSql, input: MindWrite & WorkingSlot) {
  requireWriter(input);
  const { worldId, branchId, actorId, slotIndex, slotId, kind, text, sourceBlueprintId, updatedAtTurnSeq } = input;
  const slot = { slotId, kind, text, updatedAtTurnSeq, ...(sourceBlueprintId != null && { sourceBlueprintId }) };
  if (!kernelValidators.tier1WorkingSlot.check(slot) || !slotId || !text.trim()
    || !Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 12) throw new RangeError("Invalid working slot");
  return await onBranch(sql, input, async tx => {
    const occupied = await listTier1Slots(tx, input);
    if (occupied.some(row => row.slotId === slotId && row.slotIndex !== slotIndex)) {
      throw new RangeError("A named slot has a fixed position");
    }
    const previous = slotValue(occupied.find(row => row.slotIndex === slotIndex));
    const next = { ...slot, slotIndex };
    await tx`DELETE FROM rpe_v5.rpe_cast_tier1_slot WHERE world_id=${worldId} AND branch_id=${branchId}
      AND actor_id=${actorId} AND (slot_index=${slotIndex} OR slot_id=${slotId})`;
    await tx`INSERT INTO rpe_v5.rpe_cast_tier1_slot
      (world_id, branch_id, actor_id, slot_id, slot_index, kind, text_vernacular, source_blueprint_id, updated_at_turn_seq)
      VALUES (${worldId}, ${branchId}, ${actorId}, ${slotId}, ${slotIndex}, ${kind}, ${text}, ${sourceBlueprintId ?? null}, ${updatedAtTurnSeq})`;
    await recordChanges(tx, input, "tier1", updatedAtTurnSeq, [
      { actorId, slotId, slotIndex, previous, next: slotValue(next) },
    ]);
    return next;
  });
}

export async function deleteTier1Slot(sql: MindSql, key: MindWrite & { slotId: string; turnSeq?: number }) {
  requireWriter(key);
  return await onBranch(sql, key, async (tx, head) => {
    const slot = (await listTier1Slots(tx, key)).find(s => s.slotId === key.slotId);
    if (!slot) return false;
    await tx`DELETE FROM rpe_v5.rpe_cast_tier1_slot WHERE world_id=${key.worldId}
      AND branch_id=${key.branchId} AND actor_id=${key.actorId} AND slot_index=${slot.slotIndex}`;
    await recordChanges(tx, key, "tier1", key.turnSeq ?? head, [
      { actorId: key.actorId, slotId: slot.slotId, slotIndex: slot.slotIndex, previous: slotValue(slot), next: null },
    ]);
    return true;
  });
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
        WHERE NOT EXISTS (SELECT FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i
          ON i.branch_id=l.bid AND i.turn_seq<=l.cap
          WHERE i.actor_id=${actorId} AND i.turn_seq<=${turnSeq}
            AND (i.source_receipt_id=src.id OR i.sensory_id=src.id) LIMIT 1) LIMIT 1)`
    : sql``;
  const [row] = await sql`WITH ${lineage(sql, input)} INSERT INTO rpe_v5.rpe_cast_tier2_memory
    (memory_id, world_id, branch_id, actor_id, turn_seq, world_clock_ms, subjective_text, emotional_charge,
      retention, source_receipt_ids, provenance, entity_refs, place_id)
    SELECT ${memoryId}, ${worldId}, ${branchId}, ${actorId}, ${turnSeq}, ${worldClockMs}, ${subjectiveText},
      ${emotionalCharge}, ${retention}, ${provenance.sourceReceiptIds}::uuid[], ${sql.json({ ...provenance })}::jsonb,
      ${entityRefs}::text[], ${placeId ?? null} FROM cut ${perceived} LIMIT 1 RETURNING ${memoryColumns(sql)}`;
  if (!row) throw new MembraneForbiddenError();
  return livedMemory(row);
}

// Keep the immutable source UUID and occurrence turn for links and keysets.
// The branch-local version only changes the prose and fidelity of that memory.
export function memories(sql: MindSql, key: BranchCut, actorId?: string) {
  const source = sql`FROM lineage l JOIN rpe_v5.rpe_cast_tier2_memory m
    ON m.world_id=l.wid AND m.branch_id=l.bid AND m.turn_seq<=l.cap`;
  const fields = sql`m.memory_id,m.world_id,${key.branchId}::text AS branch_id,m.actor_id,m.turn_seq,
    m.world_clock_ms,m.emotional_charge,m.source_receipt_ids,m.entity_refs,m.place_id`;
  if (actorId == null) return sql`${lineage(sql, key)}, memories AS NOT MATERIALIZED (
    SELECT ${fields},coalesce(revision.state->>'retention',m.retention) as retention,coalesce(revision.state->>'subjectiveText',m.subjective_text) AS subjective_text,
      coalesce(revision.state->'provenance',m.provenance) AS provenance ${source}
    ${transition(sql, "memory", sql`m.memory_id`, sql`m.actor_id`)}
    WHERE revision.state->>'struck' IS DISTINCT FROM 'true'
  )`;
  // Search unmodified text directly through the generated tsvector GIN. Only
  // changed memories need a new vector, and their superseded words cannot match.
  return sql`${lineage(sql, key)}, changed AS MATERIALIZED (
    ${revisions(sql, "memory", sql`${actorId}`)}
  ), memories AS NOT MATERIALIZED (
    SELECT ${fields},m.retention,m.subjective_text,m.provenance,m.tsv_en ${source}
    WHERE m.actor_id=${actorId} AND NOT EXISTS (SELECT FROM changed WHERE id=m.memory_id LIMIT 1)
    UNION ALL
    SELECT ${fields},coalesce(c.state->>'retention',m.retention),c.state->>'subjectiveText',c.state->'provenance',to_tsvector('english',c.state->>'subjectiveText')
    ${source} JOIN changed c ON c.id=m.memory_id WHERE m.actor_id=${actorId} AND c.state->>'struck' IS DISTINCT FROM 'true'
  )`;
}

async function reviseMemories(tx: TransactionSql, key: MindWrite & { turnSeq: number }, changes: {
  memory: LivedMemory; next: { provenance: CognitiveProvenance; subjectiveText: string };
}[]) {
  const revisions = changes.map(({ memory: { memoryId, actorId, provenance, subjectiveText, retention }, next }) => ({
    id: memoryId, actorId, previous: { provenance, subjectiveText, retention }, next: { ...next, retention },
  }));
  await recordChanges(tx, key, "memory", key.turnSeq, revisions);
  await tx`UPDATE rpe_v5.rpe_cast_tier2_memory m
    SET provenance=r.next->'provenance',subjective_text=r.next->>'subjectiveText'
    FROM jsonb_to_recordset(${JSON.stringify(revisions)}::text::jsonb) AS r(id uuid,next jsonb)
    WHERE m.world_id=${key.worldId} AND m.branch_id=${key.branchId} AND m.actor_id=${key.actorId} AND m.memory_id=r.id`;
}

export async function applyMemoryDecay(sql: MindSql, key: MindWrite & {
  turnSeq: number; settleAfterTurns: number; fadeAfterTurns: number;
}) {
  requireWriter(key);
  const { turnSeq, settleAfterTurns, fadeAfterTurns } = key;
  for (const n of [turnSeq, settleAfterTurns, fadeAfterTurns]) checkTurn(n);
  if (fadeAfterTurns <= settleAfterTurns) throw new RangeError("Fading must follow settling");
  const settled = turnSeq - settleAfterTurns, faded = turnSeq - fadeAfterTurns;
  return await onBranch(sql, key, async tx => {
    let count = 0, cursor: string | undefined;
    for (;;) {
      const rows = await tx`WITH ${memories(tx, key, key.actorId)}
        SELECT ${memoryColumns(tx)} FROM memories WHERE actor_id=${key.actorId}
          AND retention='ephemeral' AND emotional_charge<0.65 AND turn_seq<=${settled}
          AND (provenance->>'fidelityState'='vivid' OR (provenance->>'fidelityState'='settled' AND turn_seq<=${faded}))
          ${cursor ? tx`AND memory_id>${cursor}` : tx``} ORDER BY memory_id LIMIT 200`;
      if (!rows.length) return count;
      await reviseMemories(tx, key, rows.map(livedMemory).map(memory => ({
        memory, next: { subjectiveText: memory.subjectiveText,
          provenance: { ...memory.provenance, fidelityState: memory.turnSeq <= faded ? "faded" : "settled" } },
      })));
      count += rows.length;
      if (rows.length < 200) return count;
      cursor = rows.at(-1)!.memory_id;
    }
  });
}

export async function warpTier2Memory(sql: MindSql, input: MindWrite & {
  memoryId: string; subjectiveText: string; turnSeq: number; driftReason: string;
}) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  if (!input.subjectiveText.trim() || !input.driftReason.trim()) throw new TypeError("Missing text or reason");
  return await onBranch(sql, input, async tx => {
    const [row] = await tx`WITH ${memories(tx, input)} SELECT ${memoryColumns(tx)} FROM memories
      WHERE actor_id=${input.actorId} AND memory_id=${input.memoryId} AND turn_seq<=${input.turnSeq}
        AND provenance->>'fidelityState'='settled' LIMIT 1`;
    if (!row) throw new RangeError("A settled memory is required");
    const memory = livedMemory(row);
    const provenance: CognitiveProvenance = { ...memory.provenance, fidelityState: "warped",
      warpedFrom: { priorText: memory.subjectiveText, warpedAtTurnSeq: input.turnSeq, driftReason: input.driftReason } };
    const next = { subjectiveText: input.subjectiveText, provenance };
    await reviseMemories(tx, input, [{ memory, next }]);
    return { ...memory, ...next, ...trustFlags(provenance) };
  });
}

// Undo traverses all dependent actors within the branch. Only the character recall
// tool below is exposed to a cast seat.
export async function findMemoriesByReceiptId(sql: MindSql, key: BranchCut & {
  worldId: string; receiptId: string; afterMemoryId?: string; limit?: number;
}) {
  const rows = await sql`WITH ${memories(sql, key)} SELECT ${memoryColumns(sql)} FROM memories
    WHERE source_receipt_ids @> ARRAY[${key.receiptId}]::uuid[]
      AND world_id = ${key.worldId} AND branch_id = ${key.branchId}
      ${key.afterMemoryId ? sql`AND memory_id > ${key.afterMemoryId}` : sql``}
    ORDER BY memory_id LIMIT ${pageSize(key.limit ?? 200)}`;
  return rows.map(livedMemory);
}

export async function recallMemories(sql: MindSql, key: MindKey & SeatCaller & {
  query: string; entityRefs?: readonly string[]; limit?: number;
}) {
  if (!key.actorId || key.callerSeatId !== key.actorId || (key.callerPrincipal && !isOwnSeat(key.callerPrincipal, key)) ||
    (key.callerRole && !["Principal Character", "Ensemble", "Understudy"].includes(key.callerRole))) {
    throw new MembraneForbiddenError();
  }
  const refs = key.entityRefs ?? [];
  const rows = await sql`WITH ${memories(sql, key, key.actorId)} SELECT ${memoryColumns(sql)}
    FROM memories, websearch_to_tsquery('english', ${key.query}) cue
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
  const rows = await sql`WITH ${memories(sql, key, key.actorId)}, candidates AS (
      SELECT ${memoryColumns(sql)} FROM memories
      WHERE world_id = ${key.worldId} AND branch_id = ${key.branchId} AND actor_id = ${key.actorId} ${before}
        ${key.asOfTurnSeq != null ? sql`AND turn_seq <= ${key.asOfTurnSeq}` : sql``}
      ORDER BY turn_seq DESC, memory_id DESC LIMIT ${limit + 1}
    ), sized AS (
      SELECT candidates.*, count(*) OVER () AS available, row_number() OVER (ORDER BY turn_seq DESC, memory_id DESC) AS position,
        sum(octet_length(row_to_json(candidates)::text) + 96)
          OVER (ORDER BY turn_seq DESC, memory_id DESC) AS bytes
      FROM candidates LIMIT ${limit + 1}
    )
    SELECT * FROM sized WHERE bytes <= ${96 * 1024} OR position = 1
    ORDER BY turn_seq DESC, memory_id DESC LIMIT ${limit}`;
  const items = rows.map(livedMemory);
  const last = items.at(-1);
  return { items, nextCursor: last && Number(rows[0].available) > items.length ? `${last.turnSeq}/${last.memoryId}` : null };
}

export type GeologicalCore = Omit<Tier3GeologicalSelf, "actorId" | "pendingGrowthProposals"> & { ideal?: string };
export type Tier3State = Omit<Tier3GeologicalSelf, "pendingGrowthProposals"> & {
  ideal?: string; seatTier: SeatTier; ensembleGroupId: string | null; understudyMode: UnderstudyMode;
  castLineTrusted: boolean; updatedAtTurnSeq: number;
  pendingGrowthProposals: Awaited<ReturnType<typeof listPendingGrowthProposals>>;
};
export type SelfInput = MindWrite & {
  self: GeologicalCore; turnSeq: number; seatTier?: SeatTier; ensembleGroupId?: string;
  understudyMode?: UnderstudyMode; castLineTrusted?: boolean;
};
interface SelfRow {
  seatTier: SeatTier;
  ensembleGroupId: string | null;
  understudyMode: UnderstudyMode;
  castLineTrusted: boolean;
  updatedAtTurnSeq: number;
  payloadJsonb: GeologicalCore;
}

export async function selfRow(sql: MindSql, key: ActorKey): Promise<SelfRow | undefined> {
  const [row] = await sql`WITH ${lineage(sql, key)} ${versions(sql, "tier3", sql`${key.actorId}::text`, {
    source: sql`rpe_v5.rpe_cast_tier3_self`, item: sql`p.actor_id`,
    value: sql`jsonb_build_object('seatTier',p.seat_tier,'ensembleGroupId',p.ensemble_group_id,
      'understudyMode',p.understudy_mode,'castLineTrusted',p.cast_line_trusted,
      'payloadJsonb',p.payload_jsonb,'updatedAtTurnSeq',p.updated_at_turn_seq)`,
  }, 1)}`;
  return row?.value;
}

export async function getTier3Self(sql: MindSql, key: ActorKey): Promise<Tier3State | undefined> {
  const row = await selfRow(sql, key);
  if (!row) return;
  const { payloadJsonb, ...settings } = row;
  return { ...payloadJsonb, ...settings, actorId: key.actorId, pendingGrowthProposals: await listPendingGrowthProposals(sql, key) };
}

// All self mutations, including promotions and Author decisions, share the same
// lock, preserve settings and journal the exact state needed by suffix rollback.
export async function writeSelf(tx: TransactionSql, key: MindKey & SeatCaller, turn: number,
  previous: SelfRow | undefined, next: SelfRow) {
  const { seatTier, ensembleGroupId, understudyMode, castLineTrusted, payloadJsonb } = next;
  await tx`INSERT INTO rpe_v5.rpe_cast_tier3_self
    (branch_id, actor_id, seat_tier, ensemble_group_id, understudy_mode, cast_line_trusted, payload_jsonb, updated_at_turn_seq)
    VALUES (${key.branchId}, ${key.actorId}, ${seatTier}, ${ensembleGroupId}, ${understudyMode}, ${castLineTrusted},
      ${JSON.stringify(payloadJsonb)}::text::jsonb, ${next.updatedAtTurnSeq})
    ON CONFLICT (branch_id, actor_id) DO UPDATE SET payload_jsonb=excluded.payload_jsonb,
      updated_at_turn_seq=excluded.updated_at_turn_seq, seat_tier=excluded.seat_tier,
      ensemble_group_id=excluded.ensemble_group_id, understudy_mode=excluded.understudy_mode,
      cast_line_trusted=excluded.cast_line_trusted`;
  await recordChanges(tx, key, "tier3", turn, [{ actorId: key.actorId, previous: previous ?? null, next }]);
}

export async function upsertTier3Self(sql: MindSql, input: SelfInput) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  const { actorId, seatTier, ensembleGroupId, understudyMode, castLineTrusted, self, turnSeq } = input;
  const { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds, standingGraph } = self;
  const payload = { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds, standingGraph };
  if (!kernelValidators.tier3GeologicalSelf.check({ ...payload, actorId, pendingGrowthProposals: [] })
    || Object.entries(standingGraph).some(([id, s]) => id !== s.targetEntityId)
    || (seatTier === "ensemble_member") !== !!ensembleGroupId
    || (self.ideal !== undefined && typeof self.ideal !== "string")) throw new TypeError("Invalid geological self");
  return await onBranch(sql, input, async tx => {
    const old = await selfRow(tx, input);
    if (old && seatTier && old.ensembleGroupId !== (ensembleGroupId ?? null)) throw new MembraneForbiddenError();
    const ideal = self.ideal ?? old?.payloadJsonb.ideal;
    await writeSelf(tx, input, turnSeq, old, {
      seatTier: seatTier ?? old?.seatTier ?? "principal", ensembleGroupId: ensembleGroupId ?? old?.ensembleGroupId ?? null,
      understudyMode: understudyMode ?? old?.understudyMode ?? "off", castLineTrusted: castLineTrusted ?? old?.castLineTrusted ?? false,
      updatedAtTurnSeq: turnSeq, payloadJsonb: { ...payload, ...(ideal !== undefined && { ideal }) },
    });
    return await getTier3Self(tx, input);
  });
}

export async function updateStanding(sql: MindSql, input: MindWrite & {
  standing: GeologicalCore["standingGraph"][string];
}) {
  requireWriter(input);
  const s = input.standing;
  checkTurn(s.updatedAtTurnSeq);
  if (!s.targetEntityId || !Number.isFinite(s.trust) || Math.abs(s.trust) > 1 || !Number.isFinite(s.affection)
    || typeof s.leverage !== "string" || typeof s.summary !== "string") throw new TypeError("Invalid standing");
  return await onBranch(sql, input, async tx => {
    const old = await selfRow(tx, input);
    if (!old) throw new RangeError("Missing geological self");
    await writeSelf(tx, input, s.updatedAtTurnSeq, old, {
      ...old, updatedAtTurnSeq: Math.max(old.updatedAtTurnSeq, s.updatedAtTurnSeq),
      payloadJsonb: { ...old.payloadJsonb, standingGraph: { ...old.payloadJsonb.standingGraph, [s.targetEntityId]: s } },
    });
    return s;
  });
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
  if (self.ideal !== undefined) {
    prompt.ideal = self.ideal;
    if (!fits()) delete prompt.ideal;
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
