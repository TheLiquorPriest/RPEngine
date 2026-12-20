// CORE §§1.3, 2.1, 6.2 and API §§1.3–4, 3. Read selected takes directly on the read plane.
import type { Sql } from "postgres";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { defineAsyncOp, type KernelSupervisor } from "../../supervisor";
import type { TurnWorkflowKind } from "../../kernel/types";
import type { SpeakerSpan } from "../prose";
import { beatSlice, problem, type BranchRef, type TurnRef } from "../phase-a/store";

interface WindowAsk extends BranchRef {
  beforeTurnSeq?: number;
  afterTurnSeq?: number;
  limit?: number;
  viewerSeatId?: string;
  veilOpen?: boolean;
}
export interface ChronicleItem {
  turnSeq: number; workflow: TurnWorkflowKind; activeTakeId: string; takeCount: number; starred: boolean;
  phaseB1Status: string; phaseB2Status: string; bookmarked: boolean; rulingAnswer: string | null;
  beats: { beatIndex: number; proseLiteral: string; speakerSpans: SpeakerSpan[]; placeId: string | null;
    realityId: string; worldClockMs: number }[];
  turnPictures: { mediaSha256: string; state: string }[];
}

export async function readChronicleWindow(sql: Sql, ask: WindowAsk) {
  const { worldId, branchId, beforeTurnSeq, afterTurnSeq, limit = 50 } = ask;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw problem("schema_invalid");
  const order = afterTurnSeq === undefined ? sql`DESC` : sql`ASC`;
  // Inherited rows are visible only if their branch revision existed at the fork.
  const visible = sql`(t.branch_id=${branchId} OR EXISTS (SELECT 1 FROM rpe_v5.rpe_chronicle_take v
    WHERE v.world_id=t.world_id AND v.branch_id=t.branch_id AND v.turn_seq=t.turn_seq AND v.take_id=t.active_take_id
      AND coalesce((v.provenance->>'stateSeq')::bigint,v.turn_seq)<=s.stop))`;
  const rows = await sql<{ head: number; latest: number; reality: string; horizon: number; item: ChronicleItem | null; size: number }[]>`
    WITH root AS (
      SELECT head_seq,active_reality_id,context_horizon_turn_seq,
        coalesce(s.payload_jsonb->'slices','[]') || b.ancestry || jsonb_build_object('branchId',b.branch_id,'maxSeq',head_seq) AS path
      FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_branch_snapshot s ON s.snapshot_id=b.base_snapshot_id
      WHERE b.world_id=${worldId} AND b.branch_id=${branchId}
    ), slices AS (
      SELECT elem->>'branchId' AS id,least((elem->>'maxSeq')::bigint,head_seq) AS stop,ord
      FROM root,jsonb_array_elements(path) WITH ORDINALITY l(elem,ord)
    ), candidates AS (
      SELECT c.*,s.ord FROM slices s CROSS JOIN LATERAL (
        SELECT t.turn_seq,t.branch_id,t.active_take_id,t.workflow_kind,t.phase_b1_status,t.phase_b2_status,t.bookmarked
        FROM rpe_v5.rpe_chronicle_turn t WHERE t.world_id=${worldId} AND t.branch_id=s.id AND t.turn_seq<=s.stop AND ${visible}
          AND t.turn_seq<coalesce(${beforeTurnSeq ?? null}::bigint,9223372036854775807)
          AND t.turn_seq>${afterTurnSeq ?? -1}
        ORDER BY t.turn_seq ${order} LIMIT ${limit + 1}
      ) c
    ), selected AS (
      SELECT DISTINCT ON (turn_seq) * FROM candidates ORDER BY turn_seq ${order},ord DESC LIMIT ${limit + 1}
    ), view AS MATERIALIZED (
      SELECT t.turn_seq,jsonb_build_object('turnSeq',t.turn_seq,'workflow',t.workflow_kind,'activeTakeId',t.active_take_id,
        'phaseB1Status',t.phase_b1_status,'phaseB2Status',t.phase_b2_status,'bookmarked',t.bookmarked,
        'takeCount',(SELECT count(*) FROM rpe_v5.rpe_chronicle_take k WHERE k.world_id=${worldId}
          AND k.branch_id=t.branch_id AND k.turn_seq=t.turn_seq),
        'starred',a.starred,'rulingAnswer',a.provenance->>'rulingAnswer',
        'beats',coalesce((SELECT jsonb_agg(jsonb_build_object('beatIndex',b.beat_index,'proseLiteral',b.prose_literal,
          'speakerSpans',b.speaker_spans,'placeId',b.place_id,'worldClockMs',b.world_clock_ms,
          'realityId',b.reality_id) ORDER BY b.beat_index)
          FROM (${beatSlice(sql, { worldId, branchId: sql`t.branch_id` },sql`t.turn_seq`,sql`t.active_take_id`)}) b),'[]'),
        'turnPictures',coalesce((SELECT jsonb_agg(jsonb_build_object('mediaSha256',m.media_sha256,'state',m.picture_ledger_state))
          FROM rpe_v5.rpe_media_binding m WHERE m.world_id=${worldId} AND m.branch_id=t.branch_id
            AND m.target_kind='turn_picture' AND m.target_id=t.active_take_id AND m.created_at_turn_seq=t.turn_seq
            AND (${!!ask.veilOpen} OR m.membrane_visibility->>'public'='true'
              OR m.membrane_visibility->'seatIds' ? ${ask.viewerSeatId ?? null})),'[]')) AS payload
      FROM selected t JOIN rpe_v5.rpe_chronicle_take a ON a.world_id=${worldId} AND a.branch_id=t.branch_id
        AND a.turn_seq=t.turn_seq AND a.take_id=t.active_take_id
    ), sized AS (
      SELECT *,sum(octet_length(payload::text)+1) OVER (ORDER BY turn_seq ${order}) AS bytes FROM view
    )
    SELECT head_seq::float8 AS head,active_reality_id AS reality,
      coalesce((SELECT max(last.turn_seq) FROM slices s CROSS JOIN LATERAL (
        SELECT t.turn_seq FROM rpe_v5.rpe_chronicle_turn t WHERE t.world_id=${worldId} AND t.branch_id=s.id
          AND t.turn_seq<=s.stop AND ${visible} ORDER BY t.turn_seq DESC LIMIT 1) last),0)::float8 AS latest,context_horizon_turn_seq::float8 AS horizon,
      CASE WHEN bytes<260000 THEN payload END AS item, bytes::float8 AS size
    FROM root LEFT JOIN sized ON true ORDER BY turn_seq ${order} LIMIT ${limit + 1}`;
  if (!rows.length) throw problem("not_found",404);
  if (rows[0].size >= 260000) throw problem("page_too_large",413);
  const items = rows.slice(0, limit).flatMap(r => r.item ? [r.item] : []);
  const nextCursor = rows.length > items.length && items.length ? String(items.at(-1)!.turnSeq) : null;
  return { items, nextCursor, asOfTurnSeq: rows[0].latest, headSeq: rows[0].head, realityId: rows[0].reality, contextHorizonTurnSeq: rows[0].horizon };
}

export async function readTurnForensics(sql: Sql, ref: TurnRef & { limit?: number; beforeReceiptId?: string }) {
  const { worldId, branchId, turnSeq, limit = 100 } = ref;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw problem("schema_invalid");
  const [row] = await sql`WITH report AS (
    SELECT jsonb_build_object('takeId',k.take_id,'seed',k.prng_seed::text,'watermark',k.pre_release_watermark_seq,
      'calls',coalesce(k.provenance->'calls','[]'),'outcomes',k.provenance->'outcomes',
      'phaseB1Status',t.phase_b1_status,'phaseB2Status',t.phase_b2_status,
      'receipts',coalesce((SELECT jsonb_agg(r) FROM (
        SELECT receipt_id,op_kind,actor_seat,blueprint_id,before_slice,after_slice,superseded_by_receipt_id
        FROM rpe_v5.rpe_kernel_receipt WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq}
          AND (${ref.beforeReceiptId ?? null}::uuid IS NULL OR receipt_id<${ref.beforeReceiptId ?? null}::uuid)
        ORDER BY receipt_id DESC LIMIT ${limit}) r),'[]'),
      'friction',coalesce((SELECT jsonb_agg(f) FROM (SELECT actor_seat,summary,details_jsonb
        FROM rpe_v5.rpe_engine_friction WHERE world_id=${worldId} AND branch_id=${branchId}
          AND turn_seq=${turnSeq} ORDER BY created_at LIMIT ${limit}) f),'[]')) AS payload
    FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    WHERE t.world_id=${worldId} AND t.branch_id=${branchId} AND t.turn_seq=${turnSeq} AND k.take_id=t.active_take_id)
    SELECT CASE WHEN octet_length(payload::text)<262144 THEN payload END AS report FROM report`;
  if (!row) throw problem("not_found",404);
  if (!row.report) throw problem("page_too_large",413);
  return row.report;
}

export async function compareTakes(sql: Sql, ref: TurnRef & { left: string; right: string }) {
  const { left, right } = ref;
  const [row] = await sql`WITH l AS (${beatSlice(sql,ref,ref.turnSeq,left)}),r AS (${beatSlice(sql,ref,ref.turnSeq,right)}),
    delta AS (SELECT beat_index,l.prose_literal AS "left",r.prose_literal AS "right"
      FROM l FULL JOIN r USING(beat_index) WHERE l.prose_literal IS DISTINCT FROM r.prose_literal
      ORDER BY beat_index LIMIT 200)
    SELECT a.provenance->'outcomes' AS "left",b.provenance->'outcomes' AS "right",
      (SELECT coalesce(jsonb_agg(delta),'[]') FROM delta) AS changes
    FROM rpe_v5.rpe_chronicle_take a JOIN rpe_v5.rpe_chronicle_take b USING(world_id,branch_id,turn_seq)
    WHERE a.world_id=${ref.worldId} AND a.branch_id=${ref.branchId} AND a.turn_seq=${ref.turnSeq}
      AND a.take_id=${left} AND b.take_id=${right} LIMIT 1`;
  if (!row) throw problem("not_found",404);
  return { proseChanges: row.changes, stateDeltas: { left: row.left, right: row.right } };
}

/** The API owner supplies the authenticated perspective and its existing read pool.
 * No Session worker, actor lease or user-supplied database URL participates. */
export function pipelineReads(sql: Sql,
  budgets: { timeoutMs: number; maxInputBytes: number; memoryBudgetMiB: number }) {
  const seq = int({ minimum: 0 });
  const branch = { worldId: str(), branchId: str() };
  const turn = { ...branch, turnSeq: seq };
  return {
    chronicle: defineAsyncOp({
      ...budgets, name: "pipeline.chronicle", plane: "control-main", inputSchema: obj({
        ...branch, beforeTurnSeq: opt(seq), afterTurnSeq: opt(seq), limit: opt(int({ minimum:1, maximum:100 })),
        viewerSeatId: opt(str()), veilOpen: opt(bool()),
      }),
      fn: async (_,ask) => readChronicleWindow(sql,ask),
    }),
    forensics: defineAsyncOp({
      ...budgets, name: "pipeline.forensics", plane: "control-main", inputSchema: obj({
        ...turn, beforeReceiptId: opt(str()), limit: opt(int({ minimum:1, maximum:200 })),
      }),
      fn: async (_,ask) => readTurnForensics(sql,ask),
    }),
    compare: defineAsyncOp({
      ...budgets, name: "pipeline.compare", plane: "control-main", inputSchema: obj({ ...turn, left: str(), right: str() }),
      fn: async (_,ask) => compareTakes(sql,ask),
    }),
  };
}

export function registerPipelineReads(supervisor: KernelSupervisor, sql: Sql, budgets: Parameters<typeof pipelineReads>[1]) {
  const ops = pipelineReads(sql,budgets);
  return {
    chronicle: supervisor.registerAsyncOp(ops.chronicle),
    forensics: supervisor.registerAsyncOp(ops.forensics),
    compare: supervisor.registerAsyncOp(ops.compare),
  };
}
