// CORE §§5.2, 6.1 and 8.1. Index only the selected literary slice. Heavy work runs outside the branch lock.
import type { Sql, TransactionSql } from "postgres";
import { BoundedLru } from "../../supervisor";
import { beatSlice, lockBranch, problem, takeAt, type BranchRef, type TurnRef } from "../phase-a/store";

export interface Intersection {
  placeIds?: string[];
  actorIds?: string[];
  entityIds?: string[];
}

// Promises are Layer-2 receipts. A delivery supersedes exactly one open promise.
// Missing intersection means B2 may finish the disjoint remainder of its own turn.
export async function consolidate(tx: TransactionSql, ref: BranchRef, reality: string, seq: number, scope?: Intersection) {
  const { worldId, branchId } = ref;
  const places = scope?.placeIds ?? [], actors = scope?.actorIds ?? [];
  const targets = [...actors, ...(scope?.entityIds ?? [])];
  if (scope && !places.length && !targets.length) return { sensory: 0, promises: 0 };
  const [result] = await tx<{ sensory: number; promises: number }[]>`
    WITH adjacent AS (
      SELECT unnest(${places}::text[]) AS place_id
      UNION
      SELECT CASE WHEN p.from_place_id=ANY(${places}::text[]) THEN p.to_place_id ELSE p.from_place_id END
      FROM rpe_v5.rpe_portal p WHERE p.world_id=${worldId} AND p.branch_id=${branchId}
        AND p.from_reality_id=${reality} AND p.to_reality_id=${reality} AND p.turn_seq<=${seq} AND NOT p.deleted
        AND (p.from_place_id=ANY(${places}::text[]) OR (p.bidirectional AND p.to_place_id=ANY(${places}::text[])))
        AND NOT EXISTS (SELECT 1 FROM rpe_v5.rpe_portal n WHERE n.world_id=p.world_id AND n.branch_id=p.branch_id
          AND n.portal_id=p.portal_id AND n.turn_seq>p.turn_seq AND n.turn_seq<=${seq})
    ), pending AS MATERIALIZED (
      SELECT r.*,gen_random_uuid() AS delivery_id FROM rpe_v5.rpe_kernel_receipt r
      WHERE r.world_id=${worldId} AND r.branch_id=${branchId} AND r.reality_id=${reality}
        AND r.op_kind='promise' AND r.superseded_by_receipt_id IS NULL AND r.turn_seq<=${seq}
        AND ${scope ? tx`(r.target_place_id IN (SELECT place_id FROM adjacent) OR r.target_entity_ids && ${targets}::text[])`
          : tx`r.turn_seq=${seq}`}
    ), deliveries AS (
      INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,beat_index,
        world_clock_ms,actor_seat,op_kind,target_entity_ids,target_place_id,before_slice,after_slice,
        worded_summary,sovereignty_snapshot,created_at)
      SELECT delivery_id,world_id,branch_id,reality_id,turn_seq,take_id,beat_index,world_clock_ms,'Clerk',
        'promise_delivery',target_entity_ids,target_place_id,before_slice,after_slice,worded_summary,
        sovereignty_snapshot,${Date.now()} FROM pending RETURNING receipt_id
    ), settled AS (
      UPDATE rpe_v5.rpe_kernel_receipt r SET superseded_by_receipt_id=p.delivery_id FROM pending p
      WHERE r.receipt_id=p.receipt_id RETURNING r.receipt_id
    ), encoded AS (
      UPDATE rpe_v5.rpe_cast_sensory_inbox i SET encoding_state='consolidated'
      WHERE i.branch_id=${branchId} AND i.reality_id=${reality} AND i.turn_seq<=${seq} AND i.encoding_state='heard_waiting'
        AND ${scope ? tx`(i.actor_id=ANY(${actors}::text[]) OR EXISTS (
          SELECT 1 FROM rpe_v5.rpe_kernel_receipt r WHERE r.receipt_id=i.source_receipt_id
            AND r.world_id=${worldId} AND r.branch_id=i.branch_id AND r.reality_id=i.reality_id
            AND (r.target_place_id IN (SELECT place_id FROM adjacent) OR r.target_entity_ids && ${targets}::text[])))`
          : tx`i.turn_seq=${seq}`}
      RETURNING sensory_id
    ) SELECT (SELECT count(*)::int FROM encoded) AS sensory,(SELECT count(*)::int FROM settled) AS promises`;
  return result;
}

export async function clearBeatIndex(tx: TransactionSql, ref: TurnRef) {
  await tx`DELETE FROM rpe_v5.rpe_search_chunk WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}
    AND turn_seq=${ref.turnSeq} AND source_kind IN ('beat','dialogue','prose')`;
}

export interface ConsolidationHooks {
  reflect?: (receipts: readonly { sensoryId: string; actorId: string; perceivedText: string }[]) => Promise<void>;
  embed?: (chunks: readonly { chunkId: string; text: string }[]) => Promise<void>;
  digest?: (ref: TurnRef & { takeId: string }) => Promise<void>;
}

type Flight = ReturnType<typeof consolidateTurn>;
// The actor owns a single pool. The automatic and manual flush share work for
// that exact revision. Pools from different databases never share results.
const flights = new WeakMap<Sql, BoundedLru<string, Flight>>();
export async function runPhaseB2Consolidation(sql: Sql, ref: TurnRef & { takeId?: string }, hooks: ConsolidationHooks = {}) {
  const take = await takeAt(sql, ref);
  if (ref.takeId && ref.takeId !== take.take_id || take.phase_b1_status !== "settled") throw problem("head_seq_conflict", 409);
  const key = JSON.stringify([ref.worldId,ref.branchId,ref.turnSeq,take.take_id,take.provenance.revision]);
  let pool = flights.get(sql);
  if (!pool) {
    pool = new BoundedLru({ maxEntries: 256, maxBytes: 1048576, sizeOf: (_,k) => k.length * 2 + 1 });
    flights.set(sql,pool);
  }
  const existing = pool.get(key);
  if (existing) return existing;
  const job = consolidateTurn(sql,ref,hooks,take);
  pool.set(key,job);
  try { return await job; }
  finally { if (pool.get(key) === job) pool.delete(key); }
}

async function consolidateTurn(sql: Sql, ref: TurnRef, hooks: ConsolidationHooks, take: Awaited<ReturnType<typeof takeAt>>) {
  const { worldId, branchId, turnSeq } = ref;
  const stage = "post_release_b2" as const;
  const { take_id: takeId, provenance: { realityId } } = take;
  const ensureActive = async (tx: TransactionSql) => {
    await lockBranch(tx, ref);
    const current = await takeAt(tx, ref);
    if (current.take_id !== takeId || current.provenance.revision !== take.provenance.revision)
      throw problem("head_seq_conflict", 409);
    return current.phase_b2_status !== "settled";
  };
  if (take.phase_b2_status === "settled") return { stage, status: "settled" as const, indexed: 0 };
  try {
    const indexed = await sql.begin(async tx => {
      if (!await ensureActive(tx)) return null;
      await clearBeatIndex(tx, ref);
      const rows = await tx`INSERT INTO rpe_v5.rpe_search_chunk(chunk_id,world_id,branch_id,reality_id,turn_seq,
        world_clock_ms,layer,source_kind,source_id,place_id,speaker_id,entity_ids,membrane_acl,body_text)
        SELECT gen_random_uuid(),world_id,branch_id,reality_id,turn_seq,world_clock_ms,2,'beat',
          take_id || ':' || beat_index,place_id,speaker_spans->0->>'speakerEntityId',
          ARRAY(SELECT DISTINCT s->>'speakerEntityId' FROM jsonb_array_elements(speaker_spans) s),
          '{"visibility":"public"}'::jsonb,prose_literal FROM (${beatSlice(tx, ref, turnSeq, takeId)}) b`;
      return rows.count;
    });
    if (indexed === null) return { stage, status: "settled" as const, indexed: 0 };
    let reflected = 0;
    if (hooks.reflect) {
      let cursor: string | null = null;
      for (;;) {
        const page: { sensoryId: string; actorId: string; perceivedText: string }[] = await sql`
          SELECT sensory_id AS "sensoryId",actor_id AS "actorId",perceived_text AS "perceivedText"
          FROM rpe_v5.rpe_cast_sensory_inbox WHERE branch_id=${branchId} AND reality_id=${realityId}
            AND turn_seq=${turnSeq} AND encoding_state='heard_waiting'
            AND (${cursor}::uuid IS NULL OR sensory_id>${cursor}::uuid) ORDER BY sensory_id LIMIT 100`;
        if (!page.length) break;
        await hooks.reflect(page);
        reflected += await sql.begin(async tx => {
          if (!await ensureActive(tx)) return 0;
          const result = await tx`UPDATE rpe_v5.rpe_cast_sensory_inbox SET encoding_state='consolidated'
            WHERE branch_id=${branchId} AND reality_id=${realityId} AND turn_seq=${turnSeq}
              AND sensory_id=ANY(${page.map(r => r.sensoryId)}::uuid[]) AND encoding_state='heard_waiting'`;
          return result.count;
        });
        cursor = page.at(-1)!.sensoryId;
      }
    }
    if (hooks.embed) {
      let cursor: string | null = null;
      for (;;) {
        const page: { chunkId: string; text: string }[] = await sql`SELECT chunk_id AS "chunkId",body_text AS text
          FROM rpe_v5.rpe_search_chunk WHERE world_id=${worldId} AND branch_id=${branchId} AND reality_id=${realityId}
            AND turn_seq=${turnSeq} AND source_kind='beat' AND (${cursor}::uuid IS NULL OR chunk_id>${cursor}::uuid)
          ORDER BY chunk_id LIMIT 100`;
        if (!page.length) break;
        await hooks.embed(page);
        cursor = page.at(-1)!.chunkId;
      }
    }
    await hooks.digest?.({ ...ref, takeId });
    return await sql.begin(async tx => {
      if (!await ensureActive(tx)) return { stage, status: "settled" as const, indexed: 0 };
      const counts = await consolidate(tx, ref, realityId, turnSeq);
      await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b2_status='settled'
        WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq}`;
      return { stage, status: "settled" as const, indexed, ...counts, sensory: reflected + counts.sensory };
    });
  } catch (error) {
    await sql.begin(async tx => {
      if (await ensureActive(tx)) await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b2_status='faulted'
        WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq}`;
    });
    throw error;
  }
}
