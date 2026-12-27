// CORE §§5.1–5.2, 7.1. Apply acoustic redaction at ingestion and again for historical receipts.
// Never substitute objective receipt prose or include Inspector telemetry in a delivery.
import {
  kernelValidators, type MemoryConfidence, type MemoryRetention, type SensoryReceipt, type UnderstudyMode,
} from "../../kernel/types";
import { redactMuffledSpeech } from "../../kernel/spatial/sensory";
import { upsertTier1Slot, writeBelief, type Claim } from "../tiers";
import {
  lineage, MembraneForbiddenError, onBranch, pageSize, recordChanges, requireWriter, transition,
  type ActorKey, type BranchCut, type MindSql, type MindWrite, type SeatCaller,
} from "../tiers/access";
export * from "./read";

export type Perception = Omit<SensoryReceipt, "trippedStakeTelemetry">;
type Incoming = Omit<Perception, "sensoryId" | "encodingState"> & { sensoryId?: string; worldId?: string; stateSeq?: number };

export function sensoryColumns(sql: MindSql) {
  return sql`sensory_id, branch_id, reality_id, actor_id, turn_seq, beat_index, source_receipt_id,
    clarity, perceived_text, encoding_state`;
}

// CORE §15.3. Acoustic tokens may carry an internal candidate identifier.
// Only the audible features may cross into a wake.
export function sensoryDescription(text:string,clarity:Perception["clarity"]) {
  const value=redactMuffledSpeech(text,clarity,clarity==="visual_only").trim();
  if (!value.startsWith("{")) return value;
  try {
    const token=JSON.parse(value);
    return [token.durationBand,token.volumePitchBand,token.voiceFamiliarity,token.cadenceTag]
      .filter(v=>typeof v==="string").map(v=>v.replaceAll("_"," ")).join(" · ");
  } catch {return clarity==="clear" ? value : "…";}
}

export function perception(r: Record<string, any>): Perception {
  return {
    sensoryId: r.sensory_id, branchId: r.branch_id, realityId: r.reality_id, actorId: r.actor_id,
    turnSeq: Number(r.turn_seq), beatIndex: r.beat_index, clarity: r.clarity, perceivedText: redactMuffledSpeech(r.perceived_text,r.clarity,r.clarity==="visual_only"),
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
  return onBranch(sql,input,async (tx,head) => {
    const [row] = await tx`WITH ${lineage(tx,input)} INSERT INTO rpe_v5.rpe_cast_sensory_inbox
      (sensory_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
      SELECT ${sensoryId},world_id,${branchId},${realityId},${actorId},${head},${turnSeq},${beatIndex},${sourceReceiptId ?? null},
        ${clarity},${redactMuffledSpeech(perceivedText,clarity,clarity==="visual_only")},'heard_waiting' FROM cut LIMIT 1 RETURNING *,literary_turn_seq AS turn_seq`;
    return perception(row);
  });
}

export function sensory(sql: MindSql, key: BranchCut, actorId?: string) {
  return sql`${lineage(sql, key)}, sensory AS NOT MATERIALIZED (
    SELECT i.sensory_id,${key.branchId}::text AS branch_id,i.reality_id,i.actor_id,i.state_seq,
      i.literary_turn_seq,i.literary_turn_seq AS turn_seq,i.beat_index,
      i.source_receipt_id,i.clarity,i.perceived_text,
      coalesce(revision.state->>'encodingState',i.encoding_state) AS encoding_state,
      CASE WHEN revision.state IS NULL THEN i.tripped_stake_telemetry
        ELSE revision.state->>'trippedStakeTelemetry' END AS tripped_stake_telemetry
    FROM lineage l JOIN rpe_v5.rpe_cast_sensory_inbox i ON i.world_id=l.wid AND i.branch_id=l.bid AND i.state_seq<=l.cap AND i.reality_id=(SELECT rid FROM cut)
    ${transition(sql, "sensory", sql`i.sensory_id`, sql`i.actor_id`, actorId)}
  )`;
}

interface SensoryPage extends ActorKey {
  realityId?: string; throughTurnSeq?: number; limit?: number; sensoryIds?: readonly string[];
}

function waitingScope(sql: MindSql, key: SensoryPage) {
  return sql`actor_id=${key.actorId} AND encoding_state='heard_waiting'
    ${key.realityId != null ? sql`AND reality_id=${key.realityId}` : sql``}
    ${key.throughTurnSeq != null ? sql`AND turn_seq<=${key.throughTurnSeq}` : sql``}
    ${key.sensoryIds != null ? sql`AND sensory_id=ANY(${key.sensoryIds}::uuid[])` : sql``}`;
}

export async function listPendingSensoryReceipts(sql: MindSql, key: SensoryPage) {
  const rows = await sql`WITH ${sensory(sql, key, key.actorId)} SELECT ${sensoryColumns(sql)} FROM sensory
    WHERE ${waitingScope(sql, key)} ORDER BY turn_seq,beat_index,sensory_id LIMIT ${pageSize(key.limit)}`;
  return rows.map(perception);
}

// Recheck after the encoder/classifier completes. A simultaneous alert, second
// encoder or rollback may have removed the exact perception we were given.
export async function claimSensory(sql: MindSql, key: BranchCut & SeatCaller & { turnSeq?: number },
  selected: { actorId: string; sensoryId: string; trippedStakeTelemetry?: string }[],
  encodingState: "alerted_mid_scene" | "consolidated") {
  return await onBranch(sql, key, async (tx, head) => {
    const candidates = new Map(selected.map(s => [s.sensoryId, s]));
    const actor = selected.every(s => s.actorId === selected[0].actorId) ? selected[0]?.actorId : undefined;
    const rows = await tx`WITH ${sensory(tx, { ...key, asOfTurnSeq: undefined }, actor)}
      SELECT ${sensoryColumns(tx)} FROM sensory
      WHERE sensory_id=ANY(${[...candidates.keys()]}::uuid[]) AND encoding_state='heard_waiting'
      ORDER BY actor_id,sensory_id LIMIT ${selected.length}`;
    const claimed = rows.filter(r => candidates.get(r.sensory_id)?.actorId === r.actor_id);
    if (claimed.length) {
      const changes = claimed.map(r => ({
        actorId: r.actor_id, id: r.sensory_id, previous: { encodingState: "heard_waiting" },
        next: { encodingState, trippedStakeTelemetry: candidates.get(r.sensory_id)?.trippedStakeTelemetry },
      }));
      await recordChanges(tx, key, "sensory", key.turnSeq ?? head, changes);
      await tx`UPDATE rpe_v5.rpe_cast_sensory_inbox i SET encoding_state=${encodingState},
          tripped_stake_telemetry=c.next->>'trippedStakeTelemetry'
        FROM jsonb_to_recordset(${tx.json(changes)}::jsonb) c(id uuid,next jsonb)
        WHERE i.branch_id=${key.branchId} AND i.sensory_id=c.id AND i.encoding_state='heard_waiting'`;
    }
    return claimed.map(r => perception({ ...r, encoding_state: encodingState }));
  });
}

export async function markSensoryAlerted(sql: MindSql, key: ActorKey & {
  sensoryId: string; trippedStakeTelemetry?: string; turnSeq?: number;
}) {
  return (await claimSensory(sql, key, [key], "alerted_mid_scene")).at(0);
}

export interface Reflection {
  enactedBySelf?: boolean;
  portrayalMode?: import("../../kernel/types").PortrayalMode;
  sensoryId: string;
  subjectiveText: string;
  agendaLens: string;
  emotionalCharge: number;
  confidence: MemoryConfidence;
  retention: MemoryRetention;
  worldClockMs: number;
  entityRefs?: readonly string[];
  placeId?: string;
  claims?: readonly Claim[];
  claim?: Claim;
}

type Consolidation = MindWrite & SensoryPage & {
  turnSeq?: number;
  encode: (perceptions: readonly Perception[]) => Promise<readonly Reflection[]> | readonly Reflection[];
};

// Drain the scene in bounded batches. Pick a turn watermark before awaiting an
// encoder so that later turns cannot extend the job or mix into this reflection.
export async function consolidateSensoryInbox(sql: MindSql, input: Consolidation) {
  requireWriter(input);
  // A historical watermark restricts eligible occurrences, never the live claim state.
  const scope = { ...input, asOfTurnSeq: undefined, asOfStateSeq: undefined, limit: 200 };
  for (const seq of [input.turnSeq, input.asOfTurnSeq]) {
    if (seq != null) scope.throughTurnSeq = Math.min(scope.throughTurnSeq ?? seq, seq);
  }
  let count = 0;
  for (;;) {
    const waiting = await listPendingSensoryReceipts(sql, scope);
    if (!waiting.length) return count;
    if (scope.throughTurnSeq == null && waiting.length === scope.limit) {
      const [last] = await sql`WITH ${sensory(sql, scope, scope.actorId)}
        SELECT max(turn_seq) AS seq FROM sensory WHERE ${waitingScope(sql, scope)} LIMIT 1`;
      scope.throughTurnSeq = Number(last.seq);
    }
    const claimed = await encodeBatch(sql, scope, waiting);
    count += claimed;
    if (waiting.length < scope.limit) return count;
  }
}

// One Keeper pass per waiting slice, outside the transaction. A concurrent alert or
// Encode Now wins exactly once. Link to the original occurrence, but date the
// memory to its consolidation so forks before that turn cannot inherit it.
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
    return { sensoryId: r.sensoryId, ...memory,enactedBySelf:r.enactedBySelf ?? false,portrayalMode:r.portrayalMode, clarity: receipt.clarity,
      realityId: receipt.realityId, claims: r.claims ?? (r.claim ? [r.claim] : []) };
  });
  if (byId.size) throw new TypeError("Each waiting perception needs an encoding");
  return await onBranch(sql,input,async (tx,head) => {
    const claimed = await claimSensory(tx, input, waiting, "consolidated");
    if (!claimed.length) return 0;
    const ids = new Set(claimed.map(r => r.sensoryId));
    const successful = encoded.filter(r => ids.has(r.sensoryId));
    const rows = await tx`INSERT INTO rpe_v5.rpe_cast_episode (episode_id,world_id,branch_id,reality_id,actor_id,
        state_seq,literary_turn_seq,world_clock_ms,summary_md,emotional_charge,retention,source_receipt_ids,
        mode,agenda_lens,sensory_fidelity,entity_refs,place_id,enacted_by_self,portrayal_mode)
      SELECT "memoryId",${worldId},${branchId},"realityId",${actorId},${head},"turnSeq","worldClockMs","subjectiveText",
        "emotionalCharge",retention,ARRAY[(provenance#>>'{sourceReceiptIds,0}')::uuid],
        CASE WHEN clarity IN ('muffled','indistinct') THEN 'overheard' ELSE 'witnessed' END,provenance->>'agendaLens',
        CASE WHEN clarity='visual_only' THEN 'visual_only' WHEN clarity='clear' THEN 'vivid' ELSE 'muffled' END,"entityRefs","placeId","enactedBySelf","portrayalMode"
      FROM jsonb_to_recordset(${JSON.stringify(successful)}::text::jsonb) AS r(
        "memoryId" uuid,"realityId" text,"turnSeq" bigint,clarity text,"worldClockMs" float8,"subjectiveText" text,
        "emotionalCharge" float8,retention text,"entityRefs" text[],"placeId" text,provenance jsonb,"enactedBySelf" boolean,"portrayalMode" text) LIMIT ${successful.length}`;
    if (rows.count !== successful.length) throw new MembraneForbiddenError();
    await recordChanges(tx,input,"memory",input.turnSeq ?? head,successful.map(r => ({
      id:r.memoryId,actorId,previous:null,next:{provenance:r.provenance},
    })));
    for (const r of successful) for (const claim of r.claims) {
      await writeBelief(tx,{ ...claim, worldId, branchId, actorId, realityId:r.realityId, callerRole: "Keeper",
        takeId: input.takeId, turnSeq:r.turnSeq, supportingEpisodeIds:[r.memoryId], epistemicMode:claim.epistemicMode ?? "firsthand" },head);
    }
    return rows.count;
  });
}

export async function routeChannel1Thought(sql: MindSql, input: SeatCaller & {
  worldId: string; branchId: string; realityId: string; povActorId: string;
  thought: string; turnSeq: number; beatIndex: number; slotIndex: number; slotId: string;
  telepathyAuthorized?: boolean; interceptActorIds?: readonly string[]; sourceReceiptId?: string;
}) {
  const { povActorId, thought, turnSeq, beatIndex, realityId, branchId, sourceReceiptId } = input;
  if (!povActorId || input.callerSeatId !== povActorId) throw new MembraneForbiddenError();
  return await onBranch(sql,input,async tx => {
    const ownSlot = await upsertTier1Slot(tx, {
      ...input, actorId: povActorId, text: thought, kind: "unspoken_subtext", updatedAtTurnSeq: turnSeq,
    });
    const receipts: Perception[] = [];
    if (input.telepathyAuthorized === true) {
      for (const actorId of new Set(input.interceptActorIds)) {
        if (actorId !== povActorId) receipts.push(await enqueueSensoryReceipt(tx, {
          worldId: input.worldId, branchId, realityId, actorId, turnSeq, beatIndex, sourceReceiptId, clarity: "clear", perceivedText: thought,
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
  const allowed = (kind === "interiority" && (mode === "mind" || mode === "spirit" || mode === "free"))
    || (mode === "spirit" && withinPlayerIntent === true)
    || (mode === "free" && withinPlayerIntent === true && delegatedSpan === true);
  if (!allowed) return { allowed: false, callLlm: false, parkOn: "@player" } as const;
  return { allowed: true, callLlm: true, playedBy: "understudy" } as const;
}
