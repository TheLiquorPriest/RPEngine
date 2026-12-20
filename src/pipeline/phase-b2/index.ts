// CORE §§5.2, 6.1 and 8.1. Index only the selected literary slice. Heavy work runs outside the branch lock.
import type { Sql, TransactionSql } from "postgres";
import { consolidateSensoryInbox, type Perception, type Reflection } from "../../minds/membrane";
import { getTier3Self, listTier1Slots } from "../../minds/tiers";
import { BoundedLru } from "../../supervisor";
import { beatSlice, lockBranch, problem, takeAt, type BranchRef, type TurnRef } from "../phase-a/store";

export interface Intersection {
  placeIds?: string[];
  actorIds?: string[];
  entityIds?: string[];
}

interface Waiting { sensoryId: string; actorId: string; perceivedText: string; clock: number }
type Subjective = Pick<Reflection,"sensoryId" | "subjectiveText"> &
  Partial<Pick<Reflection,"agendaLens" | "confidence" | "retention" | "emotionalCharge">>;

async function encodeActor(tx: TransactionSql, ref: BranchRef, realityId: string, seq: number,
  actorId: string, page: Waiting[], stateSeq: number, reflected?: readonly Subjective[] | void) {
  const key = { worldId: ref.worldId, branchId: ref.branchId, actorId };
  const slots = await listTier1Slots(tx,key);
  const self = await getTier3Self(tx,key);
  const lens = slots.find(s => s.kind === "active_want")?.text || slots[0]?.text ||
    self?.coreConvictions[0] || self?.voiceFingerprint;
  const byId = new Map(page.map(row => [row.sensoryId,row]));
  const reflections = new Map(reflected?.map(r => [r.sensoryId,r]));
  if (reflected && (reflections.size !== page.length || reflected.length !== page.length ||
    reflected.some(r => !byId.has(r.sensoryId)))) throw problem("membrane_forbidden",403);
  const input = { ...key, callerRole: "Keeper" as const, realityId, turnSeq: stateSeq, throughTurnSeq: seq, sensoryIds: [...byId.keys()],
    encode(perceptions: readonly Perception[]): Reflection[] {
      return perceptions.map(p => {
        const source = byId.get(p.sensoryId);
        if (!source || source.perceivedText !== p.perceivedText) throw problem("head_seq_conflict",409);
        const answer = reflections.get(p.sensoryId);
        return { sensoryId: p.sensoryId, worldClockMs: source.clock,
          subjectiveText: answer?.subjectiveText ?? (lens ? lens + "\n" + p.perceivedText : p.perceivedText),
          agendaLens: answer?.agendaLens ?? (lens || actorId), emotionalCharge: answer?.emotionalCharge ?? 0,
          confidence: answer?.confidence ?? (p.clarity === "clear" ? "certain" : "suspects"),
          retention: answer?.retention ?? "ephemeral" };
      });
    } };
  return await consolidateSensoryInbox(tx,input);
}

// Promises are Layer-2 receipts. A delivery supersedes exactly one open promise.
// Missing intersection means B2 may finish the disjoint remainder of its own turn.
export async function consolidate(tx: TransactionSql, ref: BranchRef, reality: string, seq: number, scope?: Intersection, stateSeq = seq) {
  const { worldId, branchId } = ref;
  const started = performance.now();
  const places = scope?.placeIds ?? [], actors = scope?.actorIds ?? [];
  const targets = [...actors, ...(scope?.entityIds ?? [])];
  if (scope && !places.length && !targets.length) return { sensory: 0, promises: 0, intersectionMs: 0 };
  const adjacent = tx`
      SELECT unnest(${places}::text[]) AS place_id
      UNION
      SELECT CASE WHEN p.from_place_id=ANY(${places}::text[]) THEN p.to_place_id ELSE p.from_place_id END
      FROM rpe_v5.rpe_portal p WHERE p.world_id=${worldId} AND p.branch_id=${branchId}
        AND p.from_reality_id=${reality} AND p.to_reality_id=${reality} AND p.turn_seq<=${stateSeq} AND NOT p.deleted
        AND (p.from_place_id=ANY(${places}::text[]) OR (p.bidirectional AND p.to_place_id=ANY(${places}::text[])))
        AND NOT EXISTS (SELECT 1 FROM rpe_v5.rpe_portal n WHERE n.world_id=p.world_id AND n.branch_id=p.branch_id
          AND n.portal_id=p.portal_id AND n.turn_seq>p.turn_seq AND n.turn_seq<=${stateSeq})
    `;
  const [result] = await tx<{ promises: number }[]>`
    WITH adjacent AS (${adjacent}), pending AS MATERIALIZED (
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
    ) SELECT count(*)::int AS promises FROM settled LIMIT 1`;
  let sensory = 0, intersectionMs = performance.now() - started;
  for (;;) {
    const start = performance.now();
    const rows = await tx<Waiting[]>`WITH adjacent AS (${adjacent})
      SELECT i.sensory_id AS "sensoryId",i.actor_id AS "actorId",i.perceived_text AS "perceivedText",
        coalesce(r.world_clock_ms,h.clock_epoch_ms)::float8 AS clock
      FROM rpe_v5.rpe_cast_sensory_inbox i JOIN rpe_v5.rpe_reality h
        ON h.world_id=${worldId} AND h.branch_id=i.branch_id AND h.reality_id=i.reality_id
      LEFT JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=i.source_receipt_id AND r.world_id=h.world_id
        AND r.branch_id=i.branch_id AND r.reality_id=i.reality_id
      WHERE i.branch_id=${branchId} AND i.reality_id=${reality} AND i.turn_seq<=${seq} AND i.encoding_state='heard_waiting'
        AND ${scope ? tx`(i.actor_id=ANY(${actors}::text[]) OR r.target_place_id IN (SELECT place_id FROM adjacent)
          OR r.target_entity_ids && ${targets}::text[])` : tx`i.turn_seq=${seq}`}
      ORDER BY i.actor_id,i.turn_seq,i.beat_index,i.sensory_id LIMIT 200 FOR UPDATE OF i`;
    intersectionMs += performance.now() - start;
    for (const [actorId,page] of Map.groupBy(rows,row => row.actorId)) {
      const encoded = await encodeActor(tx,ref,reality,seq,actorId,page,stateSeq);
      if (encoded !== page.length) throw problem("head_seq_conflict",409);
      sensory += encoded;
    }
    if (rows.length < 200) break;
  }
  return { sensory, promises: result.promises, intersectionMs };
}

export async function clearBeatIndex(tx: TransactionSql, ref: TurnRef) {
  await tx`DELETE FROM rpe_v5.rpe_search_chunk WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}
    AND turn_seq=${ref.turnSeq} AND source_kind IN ('beat','dialogue','prose')`;
}

export interface ConsolidationHooks {
  reflect?: (receipts: readonly { sensoryId: string; actorId: string; perceivedText: string }[]) => Promise<void | readonly Subjective[]>;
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
  const stateSeq = take.provenance.stateSeq ?? turnSeq;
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
      // A receipt and its beat have one audience even while asynchronous embedding
      // is running. Only the speaker and witnesses of the full text can search it.
      const rows = await tx`WITH audience AS MATERIALIZED (
        SELECT b.*,coalesce(r.after_slice->'membraneAcl',
          CASE WHEN b.place_id IS NULL AND heard.total=0 THEN '{"visibility":"public"}'::jsonb
          ELSE jsonb_build_object('visibility','restricted','knownSeatIds',
            coalesce(heard.seats,'{}'::text[]) || ARRAY(SELECT DISTINCT s->>'speakerEntityId'
              FROM jsonb_array_elements(b.speaker_spans) s) ||
            CASE WHEN b.part_name='player-action' THEN r.target_entity_ids ELSE '{}'::text[] END) END) AS acl
        FROM (${beatSlice(tx, ref, turnSeq, takeId)}) b
        JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=b.receipt_ids[1] AND r.branch_id=b.branch_id
        CROSS JOIN LATERAL (
          SELECT count(*) AS total,array_agg(DISTINCT i.actor_id) FILTER (
            WHERE i.clarity IN ('clear','visual_only') AND i.perceived_text=b.prose_literal) AS seats
          FROM rpe_v5.rpe_cast_sensory_inbox i WHERE i.branch_id=b.branch_id AND i.reality_id=b.reality_id
            AND i.turn_seq=b.turn_seq AND i.source_receipt_id=r.receipt_id LIMIT 1
        ) heard
      ), evidence AS (
        UPDATE rpe_v5.rpe_search_chunk c SET membrane_acl=a.acl FROM audience a
        WHERE c.world_id=a.world_id AND c.branch_id=a.branch_id AND c.chunk_id=a.receipt_ids[1]
          AND c.source_kind='receipt' AND a.acl->>'visibility'<>'public'
      ) INSERT INTO rpe_v5.rpe_search_chunk(chunk_id,world_id,branch_id,reality_id,turn_seq,
        world_clock_ms,layer,source_kind,source_id,place_id,speaker_id,entity_ids,membrane_acl,body_text)
        SELECT gen_random_uuid(),world_id,branch_id,reality_id,turn_seq,world_clock_ms,2,'beat',
          take_id || ':' || beat_index,place_id,speaker_spans->0->>'speakerEntityId',
          ARRAY(SELECT DISTINCT s->>'speakerEntityId' FROM jsonb_array_elements(speaker_spans) s),
          acl,prose_literal FROM audience`;
      return rows.count;
    });
    if (indexed === null) return { stage, status: "settled" as const, indexed: 0 };
    let reflected = 0;
    if (hooks.reflect) {
      for (;;) {
        const page = await sql<Waiting[]>`
          SELECT i.sensory_id AS "sensoryId",i.actor_id AS "actorId",i.perceived_text AS "perceivedText",
            coalesce(r.world_clock_ms,${take.provenance.endClock})::float8 AS clock
          FROM rpe_v5.rpe_cast_sensory_inbox i LEFT JOIN rpe_v5.rpe_kernel_receipt r
            ON r.receipt_id=i.source_receipt_id AND r.world_id=${worldId} AND r.branch_id=i.branch_id
            AND r.reality_id=i.reality_id
          WHERE i.branch_id=${branchId} AND i.reality_id=${realityId}
            AND i.turn_seq=${turnSeq} AND i.encoding_state='heard_waiting'
          ORDER BY i.actor_id,i.sensory_id LIMIT 100`;
        if (!page.length) break;
        for (const [actorId,rows] of Map.groupBy(page,row => row.actorId)) {
          const answers = await hooks.reflect(rows.map(({ sensoryId,actorId,perceivedText }) => ({ sensoryId,actorId,perceivedText })));
          reflected += await sql.begin(async tx => {
            if (!await ensureActive(tx)) return 0;
            return await encodeActor(tx,ref,realityId,turnSeq,actorId,rows,stateSeq,answers);
          });
        }
        if (page.length < 100) break;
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
      const counts = await consolidate(tx, ref, realityId, turnSeq, undefined, stateSeq);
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
