// CORE §§2.1, 6.1–2. Chronicle writes share the kernel's branch lock and checked head.
import type { Sql, TransactionSql, Fragment } from "postgres";
import { branch, realityAt, scopeAt } from "../../kernel/cow/read";
import type { BeatExecutionMode, TurnWorkflowKind } from "../../kernel/types";
import type { SpeakerSpan } from "../prose";

export interface BranchRef { worldId: string; branchId: string }
export interface TurnRef extends BranchRef { turnSeq: number }
export interface TakeRef extends TurnRef { takeId: string }
export interface BranchHead {
  headSeq: number; realityId: string; clock: number; rate: number; sessionId: string;
  storySource: "replies" | "everyone"; lastTurnSeq: number; lastTurnBranchId: string | null;
  lastTurnActiveTake: string | null; lastTurnB1Status: string | null; lastTurnRevision: number;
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
      coalesce(t.turn_seq,0)::float8 AS "lastTurnSeq",t.branch_id AS "lastTurnBranchId",
      t.active_take_id AS "lastTurnActiveTake",t.phase_b1_status AS "lastTurnB1Status",
      coalesce((k.provenance->>'revision')::int,0) AS "lastTurnRevision"
    FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_reality r
      ON r.world_id=b.world_id AND r.branch_id=b.branch_id AND r.reality_id=b.active_reality_id
    LEFT JOIN rpe_v5.rpe_branch_snapshot snapshot ON snapshot.snapshot_id=b.base_snapshot_id
    LEFT JOIN LATERAL (
      SELECT latest.* FROM jsonb_array_elements(coalesce(snapshot.payload_jsonb->'slices','[]') || b.ancestry ||
        jsonb_build_object('branchId',b.branch_id,'maxSeq',b.head_seq)) WITH ORDINALITY p(slice,ord)
      CROSS JOIN LATERAL (
        SELECT c.branch_id,c.turn_seq,c.active_take_id,c.phase_b1_status FROM rpe_v5.rpe_chronicle_turn c
        WHERE c.world_id=b.world_id AND c.branch_id=slice->>'branchId' AND c.turn_seq<=(slice->>'maxSeq')::bigint
          AND (c.branch_id=b.branch_id OR EXISTS (SELECT 1 FROM rpe_v5.rpe_chronicle_take v
            WHERE v.world_id=c.world_id AND v.branch_id=c.branch_id AND v.turn_seq=c.turn_seq AND v.take_id=c.active_take_id
              AND coalesce((v.provenance->>'stateSeq')::bigint,v.turn_seq)<=(slice->>'maxSeq')::bigint))
        ORDER BY turn_seq DESC LIMIT 1
      ) latest ORDER BY latest.turn_seq DESC,ord DESC LIMIT 1
    ) t ON true
    LEFT JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=b.world_id AND k.branch_id=t.branch_id
      AND k.turn_seq=t.turn_seq AND k.take_id=t.active_take_id
    WHERE b.world_id=${worldId} AND b.branch_id=${branchId}
      AND b.disposition NOT IN ('archived','discarded') LIMIT 1 FOR UPDATE OF b`;
  if (!head) throw problem("not_found", 404);
  if (expectedHeadSeq !== undefined && head.headSeq !== expectedHeadSeq) throw problem("head_seq_conflict", 409);
  if (head.clock == null) {
    const inherited = await realityAt(tx, scopeAt(await branch(tx,ref), { ...ref, realityId: head.realityId }));
    if (!inherited) throw problem("not_found",404);
    head.clock = inherited.clockEpochMs;
    head.rate = inherited.clockRateRatio;
  }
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
  addressed?: boolean;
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
  stateSeq?: number;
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
      AND k.take_id=coalesce(${takeId ?? null},t.active_take_id) LIMIT 1`;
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
  const [row] = await tx`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
    (sensory_id,branch_id,reality_id,actor_id,turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    VALUES (gen_random_uuid(),${ref.branchId},${reality},${w.actorId},${ref.turnSeq},${index},${receiptId},
      ${w.clarity},${w.perceivedText},'heard_waiting') RETURNING sensory_id`;
  return row.sensory_id as string;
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
  const sensoryIds: string[] = [];
  for (const w of beat.witnesses ?? []) sensoryIds.push(await witness(tx, ref, realityId, index, id, w));
  return sensoryIds;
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
  if (updated.count) return;
  const h = await realityAt(tx, scopeAt(await branch(tx,ref), { ...ref, realityId: reality }));
  if (!h) throw problem("not_found",404);
  await tx`INSERT INTO rpe_v5.rpe_reality(world_id,branch_id,reality_id,label,source_kind,source_world_id,
    source_revision_id,source_turn_seq,clock_epoch_ms,clock_rate_ratio,active_scene,linked_world_id)
    VALUES (${ref.worldId},${ref.branchId},${reality},${h.label},${h.sourceKind},${h.sourceWorldId},
      ${h.sourceRevisionId ?? null},${h.sourceTurnSeq ?? null},${clock},${h.clockRateRatio},${h.activeScene},${h.linkedWorldId ?? null})`;
}
