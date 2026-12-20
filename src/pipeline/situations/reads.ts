// CORE §§1.3, 2.1, 3.2, 6.2 and API §§1.3–4, 3. Read selected takes directly on the read plane.
import type { Sql } from "postgres";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { defineAsyncOp, type KernelSupervisor } from "../../supervisor";
import type { TurnWorkflowKind } from "../../kernel/types";
import { listRealitiesForSeat } from "../../kernel/realities";
import { lineage } from "../../minds/tiers/access";
import type { SpeakerSpan } from "../prose";
import { storedBeats, problem, promiseSuccessor, turnAt, visibleTurn, type BranchRef, type TurnRef } from "../phase-a/store";

interface WindowAsk extends BranchRef {
  realityId?: string;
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
  takes?: readonly {takeId:string;starred:boolean}[];
  turnPictures: { mediaSha256: string; state: string }[];
}

export async function readChronicleWindow(sql: Sql, ask: WindowAsk) {
  const { worldId, branchId, beforeTurnSeq, afterTurnSeq, limit = 50 } = ask;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw problem("schema_invalid");
  const singleTurnBytes = 2_097_152;
  const order = afterTurnSeq === undefined ? sql`DESC` : sql`ASC`;
  const seat = ask.viewerSeatId ?? "";
  const open = !!ask.veilOpen && ask.viewerSeatId === undefined;
  const seen = !open && seat ? await listRealitiesForSeat(sql,{ worldId,branchId,viewerSeatId:seat,limit:200 }) : [];
  const visibleIds = seen.map(r => r.realityId);
  if (visibleIds.length && ask.realityId != null && !visibleIds.includes(ask.realityId)) throw problem("not_found",404);
  const beatVisible = !seat ? sql`true` : visibleIds.length
    ? sql`b.reality_id=ANY(${ask.realityId == null ? visibleIds : [ask.realityId]}::text[])`
    : sql`b.reality_id=(SELECT active_reality_id FROM cut JOIN rpe_v5.rpe_branch USING(world_id,branch_id) LIMIT 1)`;
  // Filter before the page limit, latest-turn seek and byte budget. A hidden child
  // take still shadows its ancestor. Sparse prefixes count, and beatless rulings stay.
  // Keep the take check correlated to one indexed turn. Before the first
  // ANALYZE a flattened semi-join can rescan the branch for each candidate.
  const visible = sql`c.world_id=l.wid AND c.branch_id=l.bid AND c.turn_seq<=l.cap AND (SELECT ${visibleTurn(sql)})`;
  const eligible = !seat ? visible : sql`${visible}
    AND NOT EXISTS (
      SELECT 1 FROM (SELECT c.turn_seq,l.hop FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c
        ON ${visibleTurn(sql)}) newer WHERE newer.hop>l.hop AND newer.turn_seq=c.turn_seq)
    AND (SELECT coalesce(bool_or(${beatVisible}),true) FROM (
      ${storedBeats(sql,{ worldId,branchId:sql`c.branch_id` },sql`c.turn_seq`,sql`c.active_take_id`)}
    ) b)`;
  // The newest page already contains the last visible turn. For a cursor
  // page, seek it separately using the same nonnegative key range.
  const latest = beforeTurnSeq == null && afterTurnSeq == null
    ? sql`SELECT max(turn_seq) FROM selected`
    : sql`SELECT max(last.turn_seq) FROM lineage l CROSS JOIN LATERAL (
        SELECT c.turn_seq FROM rpe_v5.rpe_chronicle_turn c WHERE ${eligible} AND c.turn_seq > -1
        ORDER BY c.turn_seq DESC LIMIT 1) last`;
  const rows = await sql<{ head: number; latest: number; reality: string; horizon: number; item: ChronicleItem | null; size: number }[]>`
    WITH ${lineage(sql,{worldId,branchId})}, candidates AS (
      SELECT page.*,l.hop,l.cap FROM lineage l CROSS JOIN LATERAL (
        SELECT c.turn_seq,c.branch_id,c.active_take_id,c.workflow_kind,c.phase_b1_status,c.phase_b2_status,c.bookmarked
        FROM rpe_v5.rpe_chronicle_turn c WHERE ${eligible}
          AND c.turn_seq<coalesce(${beforeTurnSeq ?? null}::bigint,9223372036854775807)
          AND c.turn_seq>${afterTurnSeq ?? -1}
        ORDER BY c.turn_seq ${order} LIMIT ${limit + 1}
      ) page
    ), selected AS (
      SELECT DISTINCT ON (turn_seq) * FROM candidates ORDER BY turn_seq ${order},hop DESC LIMIT ${limit + 1}
    ), view AS MATERIALIZED (
      SELECT t.turn_seq,jsonb_build_object('turnSeq',t.turn_seq,'workflow',t.workflow_kind,'activeTakeId',t.active_take_id,
        'phaseB1Status',t.phase_b1_status,'phaseB2Status',t.phase_b2_status,'bookmarked',t.bookmarked,
        'takeCount',siblings.total,'takes',siblings.takes,
        'starred',a.starred,'rulingAnswer',a.provenance->>'rulingAnswer',
        'beats',coalesce((SELECT jsonb_agg(jsonb_build_object('beatIndex',b.beat_index,'proseLiteral',b.prose_literal,
          'speakerSpans',b.speaker_spans,'placeId',b.place_id,'worldClockMs',b.world_clock_ms,
          'realityId',b.reality_id) ORDER BY b.beat_index)
          FROM (${storedBeats(sql, { worldId, branchId: sql`t.branch_id` },sql`t.turn_seq`,sql`t.active_take_id`)}) b
          WHERE ${beatVisible}),'[]'),
        'turnPictures',coalesce((SELECT jsonb_agg(jsonb_build_object('mediaSha256',p.media_sha256,
          'state',p.picture_ledger_state) ORDER BY p.binding_id) FROM (
          SELECT m.binding_id,m.media_sha256,m.picture_ledger_state
          FROM lineage s JOIN rpe_v5.rpe_media_binding m ON m.world_id=s.wid AND m.branch_id=s.bid
            AND m.created_at_turn_seq<=s.cap
          WHERE m.target_kind='turn_picture' AND m.target_id=t.active_take_id
            AND coalesce((m.membrane_visibility->>'retiredAtTurnSeq')::bigint>s.cap,true)
            AND (${open} OR (NOT coalesce(m.membrane_visibility->'denySeatIds' ? ${seat},false)
              AND (m.membrane_visibility->'public'='true'::jsonb OR
                (${!!seat} AND m.membrane_visibility->'allowSeatIds' ? ${seat}))))
          ORDER BY m.binding_id LIMIT 200) p),'[]')) AS payload
      FROM selected t JOIN rpe_v5.rpe_chronicle_take a ON a.world_id=${worldId} AND a.branch_id=t.branch_id
        AND a.turn_seq=t.turn_seq AND a.take_id=t.active_take_id
      CROSS JOIN LATERAL (
        SELECT max(k.total) AS total,jsonb_agg(jsonb_build_object('takeId',k.take_id,'starred',k.starred)
          ORDER BY k.created_at,k.take_id) AS takes FROM (
          SELECT take_id,starred,created_at,count(*) OVER () AS total FROM rpe_v5.rpe_chronicle_take
          WHERE world_id=${worldId} AND branch_id=t.branch_id AND turn_seq=t.turn_seq
            AND coalesce((provenance->>'stateSeq')::bigint,turn_seq)<=t.cap
          ORDER BY created_at DESC,take_id DESC LIMIT 100
        ) k
      ) siblings
    ), sized AS (
      SELECT *,sum(octet_length(payload::text)+1) OVER (ORDER BY turn_seq ${order}) AS bytes,
        row_number() OVER (ORDER BY turn_seq ${order}) AS rn FROM view
    )
    SELECT head_seq::float8 AS head,active_reality_id AS reality,
      coalesce((${latest}),0)::float8 AS latest,context_horizon_turn_seq::float8 AS horizon,
      CASE WHEN bytes<260000 OR (rn=1 AND bytes<${singleTurnBytes}) THEN payload END AS item, bytes::float8 AS size
    FROM cut JOIN rpe_v5.rpe_branch USING(world_id,branch_id)
    LEFT JOIN sized ON true ORDER BY turn_seq ${order} LIMIT ${limit + 1}`;
  if (!rows.length) throw problem("not_found",404);
  const active = rows[0].reality;
  if (seat && !visibleIds.length && ask.realityId != null && ask.realityId !== active) throw problem("not_found",404);
  const realityId = ask.realityId ?? (visibleIds.length && !visibleIds.includes(active) ? visibleIds[0] : active);
  if (rows[0].size >= singleTurnBytes) throw problem("page_too_large",413);
  const items = rows.slice(0, limit).flatMap(r => r.item ? [r.item] : []);
  const nextCursor = rows.length > items.length && items.length ? String(items.at(-1)!.turnSeq) : null;
  return { items, nextCursor, asOfTurnSeq: rows[0].latest, headSeq: rows[0].head, realityId, contextHorizonTurnSeq: rows[0].horizon };
}

export async function readTurnForensics(sql: Sql, ref: TurnRef & { limit?: number; beforeReceiptId?: string }) {
  const { turnSeq, limit = 100 } = ref;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw problem("schema_invalid");
  const [row] = await sql`WITH ${turnAt(sql,ref)}, report AS (
    SELECT jsonb_build_object('takeId',k.take_id,'seed',k.prng_seed::text,'watermark',k.pre_release_watermark_seq,
       'turnFaults',coalesce(k.provenance->'turnFaults','[]'),'calls',coalesce(k.provenance->'calls','[]'),'outcomes',k.provenance->'outcomes',
      'phaseB1Status',t.phase_b1_status,'phaseB2Status',t.phase_b2_status,
      'receipts',coalesce((SELECT jsonb_agg(page) FROM (
        SELECT receipt_id,op_kind,actor_seat,blueprint_id,before_slice,after_slice,
          CASE WHEN op_kind='promise' THEN ${promiseSuccessor(sql,ref)} ELSE superseded_by_receipt_id END AS superseded_by_receipt_id
        FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid
        WHERE r.turn_seq=${turnSeq} AND r.turn_seq<=l.cap
          AND (r.op_kind<>'promise_delivery' OR coalesce((r.before_slice->>'stateSeq')::bigint,r.turn_seq)<=l.cap)
          AND NOT EXISTS (SELECT 1 FROM rpe_v5.rpe_chronicle_take v WHERE v.world_id=r.world_id AND v.branch_id=r.branch_id
            AND v.turn_seq=r.turn_seq AND v.take_id=r.take_id AND (v.provenance->>'stateSeq')::bigint>l.cap LIMIT 1)
          AND (${ref.beforeReceiptId ?? null}::uuid IS NULL OR receipt_id<${ref.beforeReceiptId ?? null}::uuid)
        ORDER BY receipt_id DESC LIMIT ${limit}) page),'[]'),
      'friction',coalesce((SELECT jsonb_agg(f) FROM (SELECT actor_seat,summary,details_jsonb
        FROM lineage l JOIN rpe_v5.rpe_engine_friction e ON e.world_id=l.wid AND e.branch_id=l.bid
        WHERE e.turn_seq=${turnSeq} AND e.turn_seq<=l.cap
          AND NOT EXISTS (SELECT 1 FROM rpe_v5.rpe_chronicle_take v WHERE v.world_id=e.world_id AND v.branch_id=e.branch_id
            AND v.turn_seq=e.turn_seq AND v.take_id=e.details_jsonb->>'takeId' AND (v.provenance->>'stateSeq')::bigint>l.cap LIMIT 1)
        ORDER BY created_at,friction_id LIMIT ${limit}) f),'[]')) AS payload
    FROM chosen t JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    WHERE k.take_id=t.active_take_id LIMIT 1)
    SELECT CASE WHEN octet_length(payload::text)<262144 THEN payload END AS report FROM report LIMIT 1`;
  if (!row) throw problem("not_found",404);
  if (!row.report) throw problem("page_too_large",413);
  return row.report;
}

export async function compareTakes(sql: Sql, ref: TurnRef & { left: string; right: string }) {
  const { left, right } = ref;
  const source = { worldId: ref.worldId, branchId: sql`(SELECT branch_id FROM chosen LIMIT 1)` };
  const [row] = await sql`WITH ${turnAt(sql,ref)},
    l AS (${storedBeats(sql,source,ref.turnSeq,left)}),r AS (${storedBeats(sql,source,ref.turnSeq,right)}),
    delta AS (SELECT beat_index,l.prose_literal AS "left",r.prose_literal AS "right"
      FROM l FULL JOIN r USING(beat_index) WHERE l.prose_literal IS DISTINCT FROM r.prose_literal
      ORDER BY beat_index LIMIT 200)
    SELECT a.provenance->'outcomes' AS "left",b.provenance->'outcomes' AS "right",
      (SELECT coalesce(jsonb_agg(delta),'[]') FROM delta) AS changes
    FROM chosen t JOIN rpe_v5.rpe_chronicle_take a USING(world_id,branch_id,turn_seq)
      JOIN rpe_v5.rpe_chronicle_take b USING(world_id,branch_id,turn_seq)
    WHERE a.take_id=${left} AND b.take_id=${right}
      AND coalesce((a.provenance->>'stateSeq')::bigint,t.turn_seq)<=t.cap
      AND coalesce((b.provenance->>'stateSeq')::bigint,t.turn_seq)<=t.cap LIMIT 1`;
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
        viewerSeatId: opt(str()), veilOpen: opt(bool()), realityId: opt(str()),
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
