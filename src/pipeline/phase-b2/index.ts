// CORE §§5.2, 6.1 and 8.1. Index only the selected literary slice. Heavy work runs outside the branch lock.
import type { Sql, TransactionSql } from "postgres";
import { consolidateSensoryInbox, sensory, type Perception, type Reflection } from "../../minds/membrane";
import { getTier3Self, listTier1Slots } from "../../minds/tiers";
import { lineage } from "../../minds/tiers/access";
import { extractAndStripThoughtSpans } from "../prose";
import { BoundedLru } from "../../supervisor";
import { localizeTurn, lockBranch, problem, promiseSuccessor, storedBeats, takeAt, visibleTurn,
  type BranchRef, type DB, type TurnRef } from "../phase-a/store";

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
  const input = { ...key, callerRole: "Keeper" as const, realityId, turnSeq: seq, literaryTurnSeq: seq, stateSeq, throughTurnSeq: seq, sensoryIds: [...byId.keys()],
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

// Test only the requested edges, but mask them with any newer version,
// including a deletion or a move outside the requested rooms.
function intersects(sql: DB, reality: string, scope: Intersection) {
  const places = scope.placeIds ?? [], targets = [...scope.actorIds ?? [],...scope.entityIds ?? []];
  return sql`(r.target_entity_ids && ${targets}::text[] OR r.target_place_id=ANY(${places}::text[])
    OR EXISTS (SELECT 1 FROM lineage l JOIN rpe_v5.rpe_portal p
      ON p.world_id=l.wid AND p.branch_id=l.bid AND p.state_seq<=l.cap
      WHERE p.from_reality_id=${reality} AND p.to_reality_id=${reality} AND NOT p.deleted
        AND ((p.from_place_id=ANY(${places}::text[]) AND p.to_place_id=r.target_place_id)
          OR (p.bidirectional AND p.to_place_id=ANY(${places}::text[]) AND p.from_place_id=r.target_place_id))
        AND NOT EXISTS (SELECT 1 FROM lineage newer JOIN rpe_v5.rpe_portal n
          ON n.world_id=newer.wid AND n.branch_id=newer.bid AND n.state_seq<=newer.cap
          WHERE n.portal_id=p.portal_id AND (newer.hop,n.state_seq)>(l.hop,p.state_seq) LIMIT 1)
      LIMIT 1))`;
}

// Both A.0 and B2 read the very same sensory overlay as claimSensory. A
// receipt-less perception uses the resolved branch clock, including on a
// fresh fork without a local reality row. Never encode a replaced parent beat.
async function waiting(sql: DB, ref: BranchRef, reality: string, seq: number, clock: number, scope?: Intersection) {
  const rows=await sql<Waiting[]>`WITH ${sensory(sql,ref)}
    SELECT i.sensory_id AS "sensoryId",i.actor_id AS "actorId",CASE WHEN i.clarity IN ('muffled','indistinct') THEN '…' ELSE i.perceived_text END AS "perceivedText",
      coalesce(r.world_clock_ms,${clock})::float8 AS clock
    FROM sensory i LEFT JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=i.source_receipt_id
      AND r.world_id=${ref.worldId} AND r.reality_id=i.reality_id
    WHERE i.reality_id=${reality} AND i.encoding_state='heard_waiting'
      AND ${scope ? sql`i.literary_turn_seq<=${seq} AND (i.actor_id=ANY(${scope.actorIds ?? []}::text[]) OR ${intersects(sql,reality,scope)})`
        : sql`i.literary_turn_seq=${seq}`}
      AND (r.receipt_id IS NULL OR r.branch_id=${ref.branchId} OR EXISTS (
        SELECT 1 FROM lineage l LEFT JOIN rpe_v5.rpe_chronicle_take k ON k.world_id=l.wid AND k.branch_id=l.bid
          AND k.turn_seq=r.literary_turn_seq AND k.take_id=r.take_id
        LEFT JOIN LATERAL (
          SELECT c.branch_id,c.turn_seq,c.active_take_id FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c
            ON ${visibleTurn(sql)} WHERE c.turn_seq=i.literary_turn_seq ORDER BY l.hop DESC LIMIT 1
        ) t ON true
        WHERE l.bid=r.branch_id AND r.state_seq<=l.cap
          AND (k.take_id IS NULL OR t.branch_id=r.branch_id OR EXISTS (
            SELECT 1 FROM (${storedBeats(sql,{ worldId:ref.worldId,branchId:sql`t.branch_id` },
              sql`t.turn_seq`,sql`t.active_take_id`)}) b WHERE b.beat_index=i.beat_index AND r.receipt_id=ANY(b.receipt_ids) LIMIT 1))
        LIMIT 1))
    ORDER BY i.actor_id,i.literary_turn_seq,i.beat_index,i.sensory_id LIMIT 200`;
  return rows.map(r=>({...r,perceivedText:extractAndStripThoughtSpans(r.perceivedText).publicProse}));
}

// The child owns the delivery, even when the promise belongs to its parent.
// The original receipt UUID also fences retries and deeper forks.
async function deliver(tx: TransactionSql, ref: BranchRef, reality: string, seq: number, stateSeq: number, scope?: Intersection) {
  const [result] = await tx<{ promises: number }[]>`
    WITH ${lineage(tx,ref)}, pending AS MATERIALIZED (
      SELECT r.*,gen_random_uuid() AS delivery_id FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r
        ON r.world_id=l.wid AND r.branch_id=l.bid AND r.state_seq<=l.cap
      WHERE r.reality_id=${reality} AND r.op_kind='promise' AND ${promiseSuccessor(tx,ref)} IS NULL
        AND ${scope ? tx`r.literary_turn_seq<=${seq} AND ${intersects(tx,reality,scope)}` : tx`r.literary_turn_seq=${seq}`}
      ORDER BY r.literary_turn_seq,r.receipt_id LIMIT 200
    ), deliveries AS (
      INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,beat_index,
        world_clock_ms,actor_seat,op_kind,target_entity_ids,target_place_id,before_slice,after_slice,
        worded_summary,sovereignty_snapshot,created_at)
      SELECT delivery_id,world_id,${ref.branchId},reality_id,${stateSeq},literary_turn_seq,take_id,beat_index,world_clock_ms,'Clerk',
        'promise_delivery',target_entity_ids,target_place_id,
        before_slice || jsonb_build_object('promiseReceiptId',receipt_id,'stateSeq',${stateSeq}::bigint),after_slice,worded_summary,
        sovereignty_snapshot,${Date.now()} FROM pending LIMIT 200 RETURNING receipt_id
    ), settled AS (
      UPDATE rpe_v5.rpe_kernel_receipt r SET superseded_by_receipt_id=p.delivery_id FROM pending p
      WHERE r.receipt_id=p.receipt_id AND r.branch_id=${ref.branchId}
    ) SELECT count(*)::int AS promises FROM deliveries LIMIT 1`;
  return result.promises;
}

export async function consolidate(tx: TransactionSql, ref: BranchRef, reality: string, seq: number,
  scope: Intersection | undefined, stateSeq: number, clock: number) {
  if (scope && !scope.placeIds?.length && !scope.actorIds?.length && !scope.entityIds?.length)
    return { sensory: 0, promises: 0, intersectionMs: 0 };
  const started = performance.now();
  let promises = 0;
  for (;;) {
    const n = await deliver(tx,ref,reality,seq,stateSeq,scope);
    promises += n;
    if (n < 200) break;
  }
  let sensory = 0, intersectionMs = performance.now() - started;
  for (;;) {
    const start = performance.now();
    const rows = await waiting(tx,ref,reality,seq,clock,scope);
    intersectionMs += performance.now() - start;
    for (const [actorId,page] of Map.groupBy(rows,row => row.actorId)) {
      const encoded = await encodeActor(tx,ref,reality,seq,actorId,page,stateSeq);
      if (encoded !== page.length) throw problem("head_seq_conflict",409);
      sensory += encoded;
    }
    if (rows.length < 200) break;
  }
  return { sensory, promises, intersectionMs };
}

export async function clearBeatIndex(tx: TransactionSql, ref: TurnRef) {
  await tx`DELETE FROM rpe_v5.rpe_search_chunk WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}
    AND literary_turn_seq=${ref.turnSeq} AND source_kind IN ('beat','dialogue','prose','interiority')`;
}

export interface ConsolidationHooks {
  reflect?: (receipts: readonly { sensoryId: string; actorId: string; perceivedText: string }[]) => Promise<void | readonly Subjective[]>;
  embed?: (chunks: readonly { chunkId: string; text: string; stateSeq: number }[]) => Promise<void>;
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
  const stateSeq = Number(take.post_turn_state_seq);
  const stage = "post_release_b2" as const;
  const { take_id: takeId, provenance: { realityId } } = take;
  const ensureActive = async (tx: TransactionSql) => {
    const head = await lockBranch(tx, ref);
    const current = await takeAt(tx, ref);
    if (current.take_id !== takeId || current.provenance.revision !== take.provenance.revision)
      throw problem("head_seq_conflict", 409);
    if (current.phase_b2_status !== "settled") await localizeTurn(tx,ref,current);
    return current.phase_b2_status !== "settled" ? head : undefined;
  };
  if (take.phase_b2_status === "settled") return { stage, status: "settled" as const, indexed: 0 };
  try {
    const indexed = await sql.begin(async tx => {
      if (!await ensureActive(tx)) return null;
      await clearBeatIndex(tx, ref);
      // A receipt and its beat have one audience even while asynchronous embedding
      // is running. Only the speaker and witnesses of the full text can search it.
      let cursor=-1,indexed=0;
      for (;;) {
        const page: {beat_index:number;prose_literal:string;place_id:string|null;total:number}[] = await tx`
          WITH ${lineage(tx,ref)}
          SELECT b.beat_index,b.prose_literal,b.place_id,heard.total FROM (${storedBeats(tx,ref,turnSeq,takeId)}) b
          CROSS JOIN LATERAL (SELECT count(*)::int total FROM lineage s JOIN rpe_v5.rpe_cast_sensory_inbox i
            ON i.world_id=s.wid AND i.branch_id=s.bid AND i.state_seq<=s.cap AND i.reality_id=b.reality_id
            WHERE i.literary_turn_seq=b.turn_seq AND i.source_receipt_id=b.receipt_ids[1]) heard
          WHERE b.beat_index>${cursor} ORDER BY b.beat_index LIMIT 64`;
        if (!page.length) break;
        const chunks=page.flatMap(b=>{
          const {publicProse,thoughts}=extractAndStripThoughtSpans(b.prose_literal);
          const hidden=b.place_id==null || b.total===0;
          return [{idx:b.beat_index,body:publicProse,hidden,seat:null as string|null,n:0},
            ...thoughts.map((t,n)=>({idx:b.beat_index,body:t.text,hidden,seat:t.seatId,n}))];
        });
        await tx`WITH audience AS MATERIALIZED (
          SELECT b.*,p.body,p.seat,p.n,CASE
            WHEN p.hidden THEN '{"visibility":"secret","knownSeatIds":[]}'::jsonb
            WHEN p.seat IS NOT NULL THEN jsonb_build_object('visibility','secret','knownSeatIds',ARRAY[p.seat])
            ELSE b.membrane_acl END acl
          FROM (${storedBeats(tx,ref,turnSeq,takeId)}) b JOIN jsonb_to_recordset(${tx.json(chunks)}::jsonb)
            p(idx int,body text,hidden boolean,seat text,n int) ON p.idx=b.beat_index
        ), evidence AS (
          UPDATE rpe_v5.rpe_search_chunk c SET membrane_acl=a.acl,body_text=a.body FROM audience a
          WHERE c.world_id=a.world_id AND c.branch_id=a.branch_id AND c.chunk_id=a.receipt_ids[1]
            AND c.source_kind='receipt' AND a.seat IS NULL
        ) INSERT INTO rpe_v5.rpe_search_chunk(chunk_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,
          world_clock_ms,layer,source_kind,source_id,place_id,speaker_id,entity_ids,membrane_acl,body_text)
          SELECT gen_random_uuid(),world_id,branch_id,reality_id,${stateSeq},turn_seq,world_clock_ms,
            CASE WHEN seat IS NULL THEN 2 ELSE 3 END,CASE WHEN seat IS NULL THEN 'beat' ELSE 'interiority' END,
            take_id||':'||beat_index||CASE WHEN seat IS NULL THEN '' ELSE ':'||n END,place_id,
            coalesce(seat,speaker_spans->0->>'speakerEntityId'),CASE WHEN seat IS NOT NULL THEN ARRAY[seat] ELSE
              ARRAY(SELECT DISTINCT s->>'speakerEntityId' FROM jsonb_array_elements(speaker_spans) s) END,acl,body
          FROM audience WHERE body<>''`;
        indexed+=page.length;
        cursor=page.at(-1)!.beat_index;
        if (page.length<64) break;
      }
      return indexed;
    });
    if (indexed === null) return { stage, status: "settled" as const, indexed: 0 };
    let reflected = 0;
    if (hooks.reflect) {
      for (;;) {
        const page = await waiting(sql,ref,realityId,turnSeq,take.provenance.endClock);
        if (!page.length) break;
        for (const [actorId,rows] of Map.groupBy(page,row => row.actorId)) {
          const answers = await hooks.reflect(rows.map(({ sensoryId,actorId,perceivedText }) => ({ sensoryId,actorId,perceivedText })));
          reflected += await sql.begin(async tx => {
            const current = await ensureActive(tx);
            if (!current) return 0;
            return await encodeActor(tx,ref,realityId,turnSeq,actorId,rows,current.headSeq,answers);
          });
        }
        if (page.length < 200) break;
      }
    }
    if (hooks.embed) {
      let cursor: string | null = null;
      for (;;) {
        const page: { chunkId: string; text: string; stateSeq: number }[] = await sql`
          SELECT chunk_id AS "chunkId",body_text AS text,state_seq::float8 AS "stateSeq"
          FROM rpe_v5.rpe_search_chunk WHERE world_id=${worldId} AND branch_id=${branchId} AND reality_id=${realityId}
            AND literary_turn_seq=${turnSeq} AND state_seq=${stateSeq} AND source_kind IN ('beat','interiority') AND (${cursor}::uuid IS NULL OR chunk_id>${cursor}::uuid)
          ORDER BY chunk_id LIMIT 100`;
        if (!page.length) break;
        await hooks.embed(page);
        cursor = page.at(-1)!.chunkId;
      }
    }
    await hooks.digest?.({ ...ref, takeId });
    return await sql.begin(async tx => {
      const current = await ensureActive(tx);
      if (!current) return { stage, status: "settled" as const, indexed: 0 };
      const counts = await consolidate(tx, ref, realityId, turnSeq, undefined, current.headSeq, take.provenance.endClock);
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
