// CORE §§2.1, 6.1–2. Chronicle writes share the kernel's branch lock and checked head.
import type { Sql, TransactionSql, Fragment } from "postgres";
import type { BeatExecutionMode, TurnWorkflowKind } from "../../kernel/types";
import type { SpeakerSpan } from "../prose";

export interface BranchRef { worldId: string; branchId: string }
export interface TurnRef extends BranchRef { turnSeq: number }
export interface TakeRef extends TurnRef { takeId: string }
export interface BranchHead {
  headSeq: number; realityId: string; clock: number; rate: number; sessionId: string;
  storySource: "replies" | "everyone"; activeTake: string | null; b1: string | null;
}
export type Data = Record<string, unknown>;
export type DB = Sql | TransactionSql;
export function problem(code: string, status = 422) {
  return Object.assign(new Error(code), { code, status });
}
export function json(tx: DB, value: unknown) {
  return tx.json(value as Parameters<Sql["json"]>[0]);
}

export async function lockBranch(tx: TransactionSql, ref: BranchRef, expectedHeadSeq?: number) {
  const { worldId, branchId } = ref;
  await tx`SELECT pg_advisory_xact_lock(hashtext(${worldId + ":" + branchId}))`;
  const [head] = await tx<BranchHead[]>`
    SELECT b.head_seq::float8 AS "headSeq", b.active_reality_id AS "realityId", b.rph_session_id AS "sessionId",
      b.story_source_mode AS "storySource", r.clock_epoch_ms AS clock, r.clock_rate_ratio AS rate,
      t.active_take_id AS "activeTake", t.phase_b1_status AS b1
    FROM rpe_v5.rpe_branch b JOIN rpe_v5.rpe_reality r USING (world_id,branch_id)
    LEFT JOIN rpe_v5.rpe_chronicle_turn t ON (t.world_id,t.branch_id,t.turn_seq) = (b.world_id,b.branch_id,b.head_seq)
    WHERE b.world_id=${worldId} AND b.branch_id=${branchId} AND r.reality_id=b.active_reality_id
      AND b.disposition NOT IN ('archived','discarded') FOR UPDATE OF b`;
  if (!head) throw problem("not_found", 404);
  if (expectedHeadSeq !== undefined && head.headSeq !== expectedHeadSeq) throw problem("head_seq_conflict", 409);
  return head;
}

export interface Beat {
  partName: string; prose: string; authorSeatId: string;
  placeId?: string; mode?: BeatExecutionMode; beatId?: string;
  entityIds?: string[];
  witnesses?: readonly Witness[];
}
export interface Witness {
  actorId: string;
  perceivedText: string;
  clarity: "clear" | "visual_only" | "muffled" | "indistinct";
}
export interface StoredBeat {
  beat_index: number; part_name: string; prose_literal: string; speaker_spans: SpeakerSpan[];
  world_clock_ms: number; reality_id: string; place_id: string | null; receipt_ids: string[]; take_id: string;
}
export interface Schedule {
  blueprintId: string; scheduleId: string; entityId: string; periodKey: string;
  componentId: string; semver: string; changes: Data;
}
export interface TakeState {
  realityId: string; startClock: number; endClock: number;
  schedules?: Schedule[]; changedEntities?: string[];
  prefix?: { takeId: string; before: number };
  causalTake?: string;
  outcomes?: Data;
  rulingAnswer?: string;
  artifactId?: string;
  outlineId?: string;
  calls?: readonly Data[];
  revision?: number;
  feedback?: string[];
}
export interface Take {
  take_id: string; active_take_id: string; workflow_kind: TurnWorkflowKind; provenance: TakeState;
  prng_seed: string; pre_release_watermark_seq: string | null; regeneration_feedback: string | null;
  phase_b1_status: string; phase_b2_status: string;
}
export async function takeAt(sql: DB, ref: TurnRef, takeId?: string) {
  const [take] = await sql<Take[]>`SELECT k.take_id,t.active_take_id,t.workflow_kind,k.provenance,k.prng_seed::text,
      k.pre_release_watermark_seq,k.regeneration_feedback,t.phase_b1_status,t.phase_b2_status
    FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_take k USING (world_id,branch_id,turn_seq)
    WHERE t.world_id=${ref.worldId} AND t.branch_id=${ref.branchId} AND t.turn_seq=${ref.turnSeq}
      AND k.take_id=coalesce(${takeId ?? null},t.active_take_id)`;
  if (!take) throw problem("not_found", 404);
  return take;
}

// A fork stores one exclusive boundary. Descending bounds avoid revisiting any
// inherited beat. The same SQL resolves the active view, indexing and comparison.
export function beatSlice(sql: DB, ref: { worldId: string; branchId: string | Fragment }, turn: number | Fragment,
  take: string | Fragment) {
  return sql`WITH RECURSIVE parts AS (
    SELECT k.take_id, k.provenance->'prefix' AS base, 2147483647 AS stop
    FROM rpe_v5.rpe_chronicle_take k WHERE k.world_id=${ref.worldId} AND k.branch_id=${ref.branchId}
      AND k.turn_seq=${turn} AND k.take_id=${take}
    UNION ALL
    SELECT k.take_id,k.provenance->'prefix',least(p.stop,(p.base->>'before')::int)
    FROM parts p JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=${ref.worldId} AND k.branch_id=${ref.branchId}
      AND k.turn_seq=${turn} AND k.take_id=p.base->>'takeId'
  ) SELECT b.* FROM parts p JOIN rpe_v5.rpe_chronicle_beat b ON b.world_id=${ref.worldId}
    AND b.branch_id=${ref.branchId} AND b.turn_seq=${turn} AND b.take_id=p.take_id AND b.beat_index<p.stop
    AND b.beat_index>=coalesce((p.base->>'before')::int,0)`;
}

export interface ReceiptInput {
  actor: string; kind: string; summary: string; realityId: string; clock: number;
  index?: number; placeId?: string | null; entityIds?: string[];
  before?: Data; after?: Data; blueprintId?: string; semver?: string;
}

export async function receipt(tx: TransactionSql, ref: TakeRef, r: ReceiptInput, id = crypto.randomUUID()) {
  await tx`INSERT INTO rpe_v5.rpe_kernel_receipt
    (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,beat_index,world_clock_ms,actor_seat,op_kind,
     target_entity_ids,target_place_id,before_slice,after_slice,worded_summary,sovereignty_snapshot,
     blueprint_id,blueprint_semver,created_at)
    SELECT ${id},world_id,branch_id,${r.realityId},${ref.turnSeq},${ref.takeId},${r.index ?? 0},${r.clock},
      ${r.actor},${r.kind},${r.entityIds ?? []},${r.placeId ?? null},${json(tx,r.before ?? {})},${json(tx,r.after ?? {})},
      ${r.summary},sovereignty_profile,${r.blueprintId ?? null},${r.semver ?? null},${Date.now()}
    FROM rpe_v5.rpe_branch WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}`;
  return id;
}

export async function witness(tx: TransactionSql, ref: TurnRef, reality: string, index: number,
  receiptId: string, w: Witness) {
  await tx`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
    (sensory_id,branch_id,reality_id,actor_id,turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    VALUES (gen_random_uuid(),${ref.branchId},${reality},${w.actorId},${ref.turnSeq},${index},${receiptId},
      ${w.clarity},${w.perceivedText},'heard_waiting')`;
}

export async function storeBeat(tx: TransactionSql, ref: TakeRef, beat: Beat, index: number, clock: number,
  realityId: string, spans: readonly SpeakerSpan[], kind = "beat", before?: Data) {
  const id = await receipt(tx, ref, { actor: beat.authorSeatId, kind, summary: beat.prose,
    realityId, clock, index, placeId: beat.placeId, entityIds: beat.entityIds, before,
    after: { prose: beat.prose, mode: beat.mode, beatId: beat.beatId, wake: false } });
  await tx`INSERT INTO rpe_v5.rpe_chronicle_beat
    (world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,place_id,world_clock_ms,prose_literal,speaker_spans,receipt_ids)
    VALUES (${ref.worldId},${ref.branchId},${ref.turnSeq},${ref.takeId},${index},${beat.partName},${realityId},
      ${beat.placeId ?? null},${clock},${beat.prose},${json(tx,spans)},ARRAY[${id}::uuid])`;
  for (const w of beat.witnesses ?? []) await witness(tx, ref, realityId, index, id, w);
  return id;
}

export async function insertTake(tx: TransactionSql, ref: TakeRef, mode: string, seed: string,
  watermark: number | null, state: TakeState, feedback?: string) {
  await tx`INSERT INTO rpe_v5.rpe_chronicle_take
    (world_id,branch_id,turn_seq,take_id,swipe_mode,regeneration_feedback,pre_release_watermark_seq,prng_seed,provenance,created_at)
    VALUES (${ref.worldId},${ref.branchId},${ref.turnSeq},${ref.takeId},${mode},${feedback ?? null},${watermark},
      ${seed},${json(tx,state)},${Date.now()})`;
}

export async function setClock(tx: TransactionSql, ref: BranchRef, reality: string, clock: number) {
  if (!Number.isFinite(clock)) throw problem("schema_invalid");
  const updated = await tx`UPDATE rpe_v5.rpe_reality SET clock_epoch_ms=${clock}
    WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND reality_id=${reality}`;
  if (!updated.count) throw problem("not_found", 404);
}
