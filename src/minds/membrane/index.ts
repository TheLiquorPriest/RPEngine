// CORE §§5.1–5.2, 7.1. The spatial solver supplies already filtered text.
// Never substitute objective receipt prose or include Inspector telemetry in a delivery.
import {
  kernelValidators, type MemoryConfidence, type MemoryRetention, type SensoryReceipt, type UnderstudyMode,
} from "../../kernel/types";
import { upsertTier1Slot } from "../tiers";
import {
  atomic, MembraneForbiddenError, pageSize, requireWriter,
  type ActorKey, type MindSql, type MindWrite, type SeatCaller,
} from "../tiers/access";
export * from "./read";

export type Perception = Omit<SensoryReceipt, "trippedStakeTelemetry">;
type Incoming = Omit<Perception, "sensoryId" | "encodingState"> & { sensoryId?: string };

export function sensoryColumns(sql: MindSql) {
  return sql`sensory_id, branch_id, reality_id, actor_id, turn_seq, beat_index, source_receipt_id,
    clarity, perceived_text, encoding_state`;
}

export function perception(r: Record<string, any>): Perception {
  return {
    sensoryId: r.sensory_id, branchId: r.branch_id, realityId: r.reality_id, actorId: r.actor_id,
    turnSeq: Number(r.turn_seq), beatIndex: r.beat_index, clarity: r.clarity, perceivedText: r.perceived_text,
    encodingState: r.encoding_state, ...(r.source_receipt_id && { sourceReceiptId: r.source_receipt_id }),
  };
}

export async function enqueueSensoryReceipt(sql: MindSql, input: Incoming) {
  const { sensoryId = crypto.randomUUID(), branchId, realityId, actorId, turnSeq, beatIndex,
    sourceReceiptId, clarity, perceivedText } = input;
  if (!kernelValidators.sensoryReceipt.check({
    sensoryId, branchId, realityId, actorId, turnSeq, beatIndex, clarity, perceivedText, encodingState: "heard_waiting",
    ...(sourceReceiptId != null && { sourceReceiptId }),
  }) || !perceivedText.trim() || !actorId) throw new TypeError("Invalid sensory receipt");
  const [row] = await sql`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
    (sensory_id, branch_id, reality_id, actor_id, turn_seq, beat_index, source_receipt_id, clarity, perceived_text, encoding_state)
    VALUES (${sensoryId}, ${branchId}, ${realityId}, ${actorId}, ${turnSeq}, ${beatIndex}, ${sourceReceiptId ?? null},
      ${clarity}, ${perceivedText}, 'heard_waiting') RETURNING ${sensoryColumns(sql)}`;
  return perception(row);
}

export async function listPendingSensoryReceipts(sql: MindSql, key: ActorKey & {
  realityId?: string; throughTurnSeq?: number; limit?: number;
}) {
  const rows = await sql`SELECT ${sensoryColumns(sql)} FROM rpe_v5.rpe_cast_sensory_inbox
    WHERE branch_id = ${key.branchId} AND actor_id = ${key.actorId} AND encoding_state = 'heard_waiting'
    ${key.realityId != null ? sql`AND reality_id = ${key.realityId}` : sql``}
    ${key.throughTurnSeq != null ? sql`AND turn_seq <= ${key.throughTurnSeq}` : sql``}
    ORDER BY turn_seq, beat_index, sensory_id LIMIT ${pageSize(key.limit)}`;
  return rows.map(perception);
}

export async function markSensoryAlerted(sql: MindSql, key: ActorKey & {
  sensoryId: string; trippedStakeTelemetry?: string;
}) {
  const [row] = await sql`UPDATE rpe_v5.rpe_cast_sensory_inbox SET encoding_state = 'alerted_mid_scene',
      tripped_stake_telemetry = ${key.trippedStakeTelemetry ?? null}
    WHERE branch_id = ${key.branchId} AND actor_id = ${key.actorId} AND sensory_id = ${key.sensoryId}
      AND encoding_state = 'heard_waiting' RETURNING ${sensoryColumns(sql)}`;
  if (row) return perception(row);
}

export interface Reflection {
  sensoryId: string;
  subjectiveText: string;
  agendaLens: string;
  emotionalCharge: number;
  confidence: MemoryConfidence;
  retention: MemoryRetention;
  worldClockMs: number;
  entityRefs?: readonly string[];
  placeId?: string;
}

type Consolidation = MindWrite & {
  realityId?: string; throughTurnSeq?: number;
  encode: (perceptions: readonly Perception[]) => Promise<readonly Reflection[]> | readonly Reflection[];
};

// Drain the scene in bounded batches. Pick a turn watermark before awaiting an
// encoder so that later turns cannot extend the job or mix into this reflection.
export async function consolidateSensoryInbox(sql: MindSql, input: Consolidation) {
  requireWriter(input);
  const scope = { ...input, limit: 200 };
  let count = 0;
  for (;;) {
    const waiting = await listPendingSensoryReceipts(sql, scope);
    if (!waiting.length) return count;
    if (scope.throughTurnSeq == null && waiting.length === scope.limit) {
      const [last] = await sql`SELECT max(turn_seq) AS seq FROM rpe_v5.rpe_cast_sensory_inbox
        WHERE branch_id = ${scope.branchId} AND actor_id = ${scope.actorId} AND encoding_state = 'heard_waiting'
          ${scope.realityId != null ? sql`AND reality_id = ${scope.realityId}` : sql``}`;
      scope.throughTurnSeq = Number(last.seq);
    }
    count += await encodeBatch(sql, scope, waiting);
    if (waiting.length < scope.limit) return count;
  }
}

// One Keeper pass per waiting slice, outside the transaction. A concurrent alert or
// Encode Now wins exactly once. The source, actor and turn always come from the inbox.
async function encodeBatch(sql: MindSql, input: Consolidation, waiting: Perception[]) {
  const { worldId, branchId, actorId } = input;
  const byId = new Map(waiting.map(r => [r.sensoryId, r]));
  const reflections = await input.encode(structuredClone(waiting));
  const encoded = reflections.map(r => {
    const receipt = byId.get(r.sensoryId);
    if (!receipt) throw new MembraneForbiddenError();
    byId.delete(r.sensoryId);
    const memory = {
      memoryId: crypto.randomUUID(), branchId, actorId, turnSeq: receipt.turnSeq, worldClockMs: r.worldClockMs,
      subjectiveText: r.subjectiveText, emotionalCharge: r.emotionalCharge, retention: r.retention,
      entityRefs: r.entityRefs ?? [], ...(r.placeId != null && { placeId: r.placeId }),
      provenance: {
        sourceReceiptIds: [receipt.sourceReceiptId ?? receipt.sensoryId], agendaLens: r.agendaLens,
        epistemicChain: { mode: "firsthand", hops: 0 }, fidelityState: "vivid", confidence: r.confidence,
      },
    };
    if (!kernelValidators.tier2KeystoneMemory.check(memory) || !r.agendaLens.trim() || !r.subjectiveText.trim()
      || !Number.isFinite(r.worldClockMs) || !Number.isFinite(r.emotionalCharge)) throw new TypeError("Invalid reflection");
    return { sensoryId: r.sensoryId, ...memory };
  });
  if (byId.size) throw new TypeError("Each waiting perception needs an encoding");
  const rows = await sql`WITH reflections AS (
      SELECT * FROM jsonb_to_recordset(${sql.json(encoded)}::jsonb) AS r(
        "sensoryId" uuid, "memoryId" uuid, "worldClockMs" float8, "subjectiveText" text, "emotionalCharge" float8,
        retention text, "entityRefs" text[], "placeId" text, provenance jsonb)
    ), claimed AS (
      UPDATE rpe_v5.rpe_cast_sensory_inbox i SET encoding_state = 'consolidated'
      FROM reflections r WHERE i.branch_id = ${branchId} AND i.actor_id = ${actorId}
        AND i.sensory_id = r."sensoryId" AND i.encoding_state = 'heard_waiting'
      RETURNING i.sensory_id, i.turn_seq, coalesce(i.source_receipt_id, i.sensory_id) AS source
    )
    INSERT INTO rpe_v5.rpe_cast_tier2_memory (memory_id, world_id, branch_id, actor_id, turn_seq, world_clock_ms,
      subjective_text, emotional_charge, retention, source_receipt_ids, provenance, entity_refs, place_id)
    SELECT "memoryId", ${worldId}, ${branchId}, ${actorId}, c.turn_seq, "worldClockMs", "subjectiveText",
      "emotionalCharge", retention, ARRAY[c.source], provenance, "entityRefs", "placeId"
    FROM claimed c JOIN reflections r ON r."sensoryId" = c.sensory_id`;
  return rows.count;
}

export async function routeChannel1Thought(sql: MindSql, input: SeatCaller & {
  worldId: string; branchId: string; realityId: string; povActorId: string;
  thought: string; turnSeq: number; beatIndex: number; slotIndex: number; slotId: string;
  telepathyAuthorized?: boolean; interceptActorIds?: readonly string[]; sourceReceiptId?: string;
}) {
  const { povActorId, thought, turnSeq, beatIndex, realityId, branchId, sourceReceiptId } = input;
  if (!povActorId || input.callerSeatId !== povActorId) throw new MembraneForbiddenError();
  return atomic(sql, async tx => {
    const ownSlot = await upsertTier1Slot(tx, {
      ...input, actorId: povActorId, text: thought, kind: "unspoken_subtext", updatedAtTurnSeq: turnSeq,
    });
    const receipts: Perception[] = [];
    if (input.telepathyAuthorized === true) {
      for (const actorId of new Set(input.interceptActorIds)) {
        if (actorId !== povActorId) receipts.push(await enqueueSensoryReceipt(tx, {
          branchId, realityId, actorId, turnSeq, beatIndex, sourceReceiptId, clarity: "clear", perceivedText: thought,
        }));
      }
    }
    return { ownSlot, receipts };
  });
}

// The intent verdict and delegation come from the player's bound action, never
// from proposed model prose. A parked result has no speech/action field to release.
export function checkUnderstudyAction(input: {
  mode: UnderstudyMode; kind: "interiority" | "speech" | "action";
  withinPlayerIntent?: boolean; delegatedSpan?: boolean;
}) {
  const { mode, kind, withinPlayerIntent, delegatedSpan } = input;
  const allowed = (mode === "mind" && kind === "interiority")
    || (mode === "spirit" && withinPlayerIntent === true)
    || (mode === "free" && withinPlayerIntent === true && delegatedSpan === true);
  if (!allowed) return { allowed: false, callLlm: false, parkOn: "@player" } as const;
  return { allowed: true, callLlm: true, playedBy: "understudy" } as const;
}
