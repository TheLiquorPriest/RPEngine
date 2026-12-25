// CORE §2.1 and API ch. 2. Branch headers, checkpoints and divergence over immutable cuts.
import { blueprintRows } from "./projections";
import { branchTables, pruneSearchVectors } from "../ddl/registry";
import { HeadSeqConflictError, lockBranch } from "./write";
import type { TransactionSql } from "postgres";
import { obj, str } from "@earendil-works/pi-schema";
import { AsyncDisposableHandle, defineAsyncOp, type KernelSupervisor } from "../../supervisor";
import { kernelValidators, type PostureMode, type SovereigntyProfile, type WorldSurfaceVoice } from "../types";
import { readCut, atomic, branch, branchHeader, effective, lineage, json, pageSize, scopeAt, slicesAt, storyRevisions, type Cut,
  type Database, type BranchKey, type BranchHeader } from "./read";

export { branch, betweenBeatReceipts, entityPage, readCut, type Cut, resolveEntitiesAsOf, type BranchHeader, type BranchKey, type Scope, type Database,
  type EntityQuery, type EntityState, type EntityHead, type PlaceLevel } from "./read";
export { advanceStoryTime, commitKernelMutation, HeadSeqConflictError, undoKernelReceipt, type KernelMutation,
  type WriteRequest, type MutationResult } from "./write";
export type { StoryHorizon } from "./projections";
export { promoteRehearsalToCanon, keepDiscoveriesAndDiscardTake, discardRehearsal } from "./rehearsals";

// Several projections key on branch_id without world_id. Reserve a globally
// unique id before publishing a branch, including for a world's main timeline.
async function reserve(tx: TransactionSql, id: string) {
  if (!id) throw new RangeError("Missing branch id");
  await tx`SELECT pg_advisory_xact_lock(1,hashtext(${id}))`;
  const [used] = await tx`SELECT 1 FROM rpe_v5.rpe_branch WHERE branch_id=${id} LIMIT 1`;
  if (used) throw new Error("Branch id already in use");
}
const label = (id: string) => "b" + Buffer.from(id).toString("hex");

export function createWorld(sql: Database, q: {
  worldId: string; title: string; branchId?: string; surfaceVoice?: WorldSurfaceVoice;
  defaultPostureMode?: PostureMode; defaultSovereignty?: SovereigntyProfile; rphSessionId: string; initialClockMs?: number;
}) {
  return atomic(sql, async tx => {
    const id = q.branchId ?? crypto.randomUUID(), now = Date.now();
    const profile = q.defaultSovereignty ?? { master: 0.5 };
    if (!kernelValidators.sovereigntyProfile.check(profile)) throw new RangeError("Invalid sovereignty");
    if (!q.rphSessionId) throw new Error("Missing harness session");
    await reserve(tx, id);
    await tx`INSERT INTO rpe_v5.rpe_world(world_id,title,surface_voice,default_posture_mode,forged_sovereignty,default_sovereignty,created_at,updated_at)
      VALUES(${q.worldId},${q.title},${q.surfaceVoice ?? "parchment"},${q.defaultPostureMode ?? "solo_play"},${json(tx, profile)},${json(tx, profile)},${now},${now})`;
    const [main] = await tx`INSERT INTO rpe_v5.rpe_branch
      (world_id,branch_id,lineage_path,disposition,label,story_source_mode,sovereignty_profile,rph_session_id,created_at,updated_at)
      VALUES(${q.worldId},${id},${label(id)}::ltree,'live','main',${q.defaultPostureMode === "book_showrun" ? "replies" : "everyone"},
        ${json(tx, profile)},${q.rphSessionId},${now},${now}) RETURNING *`;
    await tx`INSERT INTO rpe_v5.rpe_reality
      (world_id,branch_id,reality_id,label,source_kind,source_world_id,clock_epoch_ms,active_scene)
      VALUES(${q.worldId},${id},'r1',${q.title},'world_revision',${q.worldId},${q.initialClockMs ?? 0},true)`;
    return branchHeader(main);
  });
}

export async function createOpening(sql: Database, q: {
  worldId: string; openingId: string; label: string; modePreset: PostureMode | "play" | "table" | "showrun" | "workshop";
  initialPovEntityIds?: readonly string[]; initialCastPlacements?: readonly unknown[];
  proseTemplate: string; initialPlaceId?: string; initialClockMs?: number; sortOrder?: number;
}) {
  const modes: Record<string, PostureMode> = { play: "solo_play", table: "vtt_table", showrun: "book_showrun", workshop: "world_forge" };
  const modePreset = modes[q.modePreset] ?? q.modePreset;
  await sql`INSERT INTO rpe_v5.rpe_world_opening
    (world_id,opening_id,label,mode_preset,prose_template,initial_place_id,initial_clock_ms,sort_order,initial_pov_entity_ids,initial_cast_placements)
    VALUES(${q.worldId},${q.openingId},${q.label},${modePreset},${q.proseTemplate},${q.initialPlaceId ?? null},
      ${q.initialClockMs ?? 0},${q.sortOrder ?? 0},${[...q.initialPovEntityIds ?? []]},${json(sql,q.initialCastPlacements ?? [])})`;
  return { ...q, modePreset };
}

export interface SnapshotOptions {
  supervisor?: Pick<KernelSupervisor, "dispatch">;
  connectionUrl?: string;
}

export class SnapshotDispatchError extends Error {
  constructor(readonly committed: BranchKey & { headSeq: number; receiptId?: string }, cause: unknown) {
    super("The branch change committed, but its base snapshot failed.", { cause });
    this.name = "SnapshotDispatchError";
  }
}

// A worker opens a separate connection. A savepoint is not a commit, and
// handing it off would wait on our own advisory lock or miss the new branch.
export function snapshotWorker(sql: Database, { supervisor, connectionUrl }: SnapshotOptions) {
  if (!supervisor || "savepoint" in sql) return;
  if (!connectionUrl) throw new Error("A snapshot worker requires a database connection URL");
  return async ({ worldId, branchId }: BranchKey, headSeq: number, receiptId?: string) => {
    try {
      return await supervisor.dispatch(branchBaseSnapshot, { connectionUrl, worldId, branchId });
    } catch (cause) {
      // A failed handoff must not invite a replay of an already committed write.
      throw new SnapshotDispatchError({ worldId, branchId, headSeq, receiptId }, cause);
    }
  };
}

interface Fork extends SnapshotOptions {
  worldId: string; parentBranchId: string; branchId?: string; forkStateSeq?: number; forkTurnSeq?: number;
  expectedParentHeadSeq?: number; label: string; rphSessionId: string; openingId?: string;
}
export async function createBranch(sql: Database, q: Fork, disposition: "live" | "rehearsal" = "live") {
  const dispatch = snapshotWorker(sql, q);
  const child = await atomic(sql, async tx => {
    const id = q.branchId ?? crypto.randomUUID(), now = Date.now();
    const key = { worldId: q.worldId, branchId: q.parentBranchId };
    await lockBranch(tx, key);
    const parent = await readCut(tx, { ...key, asOfStateSeq: q.forkStateSeq, asOfTurnSeq: q.forkTurnSeq });
    if (parent.disposition !== "live") throw new Error("Cannot fork an inactive timeline");
    if (q.expectedParentHeadSeq !== undefined && parent.headSeq !== q.expectedParentHeadSeq) {
      throw new HeadSeqConflictError(q.expectedParentHeadSeq);
    }
    const { seq, asOfTurnSeq: turn, realityId: active } = parent;
    if (q.rphSessionId === parent.rphSessionId) throw new Error("A fork requires its own harness session");
    if (!q.rphSessionId) throw new Error("Missing harness session");
    await reserve(tx, id);
    const { ancestry, base } = await slicesAt(tx, parent, seq);
    const [row] = await tx`INSERT INTO rpe_v5.rpe_branch(world_id,branch_id,parent_branch_id,fork_state_seq,fork_turn_seq,
      lineage_path,ancestry,base_snapshot_id,disposition,label,head_seq,head_turn_seq,scene_focalizer_actor_id,vtt_turn_mode,active_reality_id,sovereignty_profile,
      story_source_mode,context_horizon_turn_seq,rph_session_id,created_at,updated_at)
      SELECT world_id,${id},branch_id,${seq},${turn},lineage_path || ${label(id)}::ltree,${json(tx, ancestry)},${base},
        ${disposition},${q.label},${seq},${turn},scene_focalizer_actor_id,vtt_turn_mode,${active},sovereignty_profile,story_source_mode,
        LEAST(context_horizon_turn_seq,${turn}),${q.rphSessionId},${now},${now}
      FROM rpe_v5.rpe_branch WHERE world_id=${q.worldId} AND branch_id=${parent.branchId} AND disposition='live'
      RETURNING *`;
    if (!row) throw new Error("Parent changed");
    const header = branchHeader(row);
    const child = !dispatch && header.ancestry.length > 8
      ? { ...header, ancestry: [], baseSnapshotId: (await materializeBranchSnapshot(tx, header)).snapshotId }
      : header;
    if (q.openingId) {
      const [opening] = await tx`SELECT * FROM rpe_v5.rpe_world_opening
        WHERE world_id=${q.worldId} AND opening_id=${q.openingId} LIMIT 1`;
      if (!opening) throw new Error("Opening not found");
      await tx`INSERT INTO rpe_v5.rpe_reality(world_id,branch_id,reality_id,label,source_kind,source_world_id,
        clock_epoch_ms,active_scene) VALUES(${q.worldId},${id},${child.activeRealityId},${opening.label},
        'world_revision',${q.worldId},${opening.initial_clock_ms},true)`;
      return { ...child, opening };
    }
    return child;
  });
  if (!dispatch || child.ancestry.length <= 8) return child;
  const snapshot = await dispatch(child, child.headSeq);
  if (snapshot.atStateSeq !== child.headSeq) return { ...child, ...await branch(sql, child) };
  return { ...child, ancestry: [], baseSnapshotId: snapshot.snapshotId };
}
export function createRehearsalFork(sql: Database, q: Fork) {
  return createBranch(sql, q, "rehearsal");
}
export async function listBranches(sql: Database, q: { worldId: string; cursor?: string; limit?: number }) {
  const rows = await sql`SELECT * FROM rpe_v5.rpe_branch WHERE world_id=${q.worldId}
    AND branch_id>${q.cursor ?? ""} AND disposition<>'discarded' ORDER BY branch_id LIMIT ${pageSize(q.limit)}`;
  return rows.map(branchHeader);
}

// Materialize on the database plane. No bulk state payload is transported to the caller.
async function checkpoint(tx: TransactionSql, header: BranchHeader) {
  const c = scopeAt(header, header), id = crypto.randomUUID();
  const [result] = await tx`WITH RECURSIVE e AS (
      ${effective(tx, c, true)}
    ), places AS (
      SELECT reality_id,entity_id,place_id FROM e WHERE NOT deleted AND parent_entity_id IS NULL
      UNION ALL SELECT e.reality_id,e.entity_id,p.place_id FROM places p JOIN e
        ON e.reality_id=p.reality_id AND e.parent_entity_id=p.entity_id WHERE NOT e.deleted
    ), keys AS (
      SELECT jsonb_agg(jsonb_build_array(source_branch,e.reality_id,e.entity_id,state_seq,receipt_id,
        p.place_id,kind,standing,canonical_name,human_handle,parent_entity_id)) AS entries
      FROM e JOIN places p USING(reality_id,entity_id)
    ), slices AS (
      SELECT jsonb_agg(jsonb_build_object('branchId',branch_id,'fromStateSeq',start_seq,'maxStateSeq',max_seq) ORDER BY ord) AS entries
      FROM (SELECT branch_id, max(max_seq) AS max_seq, min(ord) AS ord,
        coalesce(lag(max(max_seq)) OVER (ORDER BY min(ord)),0) AS start_seq
        FROM (${lineage(tx, c)}) l GROUP BY branch_id) u
    ), payload AS (
      SELECT jsonb_build_object('keys',coalesce(keys.entries,'[]'::jsonb),'slices',slices.entries) AS doc FROM keys,slices
    ) INSERT INTO rpe_v5.rpe_branch_snapshot(snapshot_id,world_id,branch_id,at_state_seq,at_turn_seq,payload_jsonb,byte_size,created_at)
    SELECT ${id},${c.worldId},${c.branchId},${c.seq},${c.headTurnSeq},doc,octet_length(doc::text),${Date.now()} FROM payload
    RETURNING byte_size`;
  await tx`UPDATE rpe_v5.rpe_branch SET ancestry='[]',base_snapshot_id=${id}
    WHERE world_id=${c.worldId} AND branch_id=${c.branchId}`;
  return { snapshotId: id, byteSize: Number(result.byte_size), atStateSeq: c.seq, atTurnSeq: c.headTurnSeq };
}
export function materializeBranchSnapshot(sql: Database, q: BranchKey, signal?: AbortSignal) {
  return atomic(sql, async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${q.worldId} || ':' || ${q.branchId}))`;
    signal?.throwIfAborted();
    const h = await branch(tx, q);
    if (h.disposition !== "live" && h.disposition !== "rehearsal") throw new Error("Inactive timeline");
    // Queued requests may converge on the same committed head. Check again
    // under the branch lock, excluding inherited checkpoints at that sequence.
    if (h.baseSnapshotId) {
      const [existing] = await tx`SELECT byte_size FROM rpe_v5.rpe_branch_snapshot
        WHERE snapshot_id=${h.baseSnapshotId} AND world_id=${h.worldId}
          AND branch_id=${h.branchId} AND at_state_seq=${h.headSeq} LIMIT 1`;
      if (existing) return { snapshotId: h.baseSnapshotId, byteSize: Number(existing.byte_size), atStateSeq: h.headSeq, atTurnSeq: h.headTurnSeq };
    }
    const result = await checkpoint(tx, h);
    signal?.throwIfAborted();
    return result;
  });
}

// After commit a terminal job owns one connection and replaces the directory
// under the same lock as writers.
export const branchBaseSnapshot = defineAsyncOp({
  name: "branch_base_snapshot", plane: "worker-terminal", moduleUrl: import.meta.url,
  timeoutMs: 30_000, memoryBudgetMiB: 256, maxInputBytes: 64 * 1024,
  inputSchema: obj({ connectionUrl: str(), worldId: str(), branchId: str() }),
  async fn(ctx, q) {
    const { createPostgresPool } = await import("rp-harness");
    await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl, { max: 1 }),
      sql => sql.end({ timeout: 1 }));
    return await materializeBranchSnapshot(pool.value, q, ctx.signal);
  },
});

export async function compareBranches(sql: Database, q: { worldId: string; left: string; right: string }) {
  const cuts = await Promise.all([q.left, q.right].map(async branchId => {
    const h = await branch(sql, { worldId: q.worldId, branchId });
    return scopeAt(h, h);
  }));
  const side = (c: typeof cuts[number]) => sql`WITH l AS (${lineage(sql, c)})
    SELECT 'entity' AS domain,jsonb_build_array(reality_id,entity_id) AS key,state_json AS state
      FROM (${effective(sql, c, true)}) e WHERE NOT deleted
    UNION ALL SELECT 'mind',jsonb_build_array(actor_id,episode_id),to_jsonb(summary_md)
      FROM rpe_v5.rpe_cast_episode m JOIN l USING(branch_id) WHERE m.state_seq<=l.max_seq
        AND (m.struck_at_state_seq IS NULL OR m.struck_at_state_seq>l.max_seq)
    UNION ALL (SELECT DISTINCT ON (actor_id) 'mind',jsonb_build_array('seat',actor_id),
      to_jsonb(s)-'branch_id'-'state_seq' FROM rpe_v5.rpe_cast_seat_config s JOIN l USING(branch_id)
      WHERE s.state_seq<=l.max_seq ORDER BY actor_id,l.ord DESC,state_seq DESC)
    UNION ALL (SELECT DISTINCT ON (reality_id,actor_id,subject_kind,subject_id,claim_facet) 'mind',
      jsonb_build_array(reality_id,actor_id,subject_kind,subject_id,claim_facet),jsonb_build_array(stance,claim_md,deleted)
      FROM rpe_v5.rpe_cast_belief s JOIN l USING(branch_id) WHERE s.state_seq<=l.max_seq
      ORDER BY reality_id,actor_id,subject_kind,subject_id,claim_facet,l.ord DESC,state_seq DESC)
    UNION ALL SELECT 'turn',jsonb_build_array(turn_seq),to_jsonb(active_take_id)
      FROM rpe_v5.rpe_chronicle_turn t JOIN l USING(branch_id) WHERE coalesce(t.committed_state_seq,t.turn_seq)<=l.max_seq
    UNION ALL (SELECT DISTINCT ON (reality_id,blueprint_id,component_id,entity_id) 'blueprint',
      jsonb_build_array(reality_id,blueprint_id,component_id,entity_id),data_jsonb
      FROM (${blueprintRows(sql,c,"component",{allRealities:true})}) b)`;
  const rows = await sql`WITH a AS (${side(cuts[0])}), b AS (${side(cuts[1])})
    SELECT domain,count(*)::int AS changed FROM a FULL JOIN b USING(domain,key)
      WHERE a.state IS DISTINCT FROM b.state GROUP BY domain LIMIT 4`;
  return Object.fromEntries(rows.map(r => [r.domain, Number(r.changed)]));
}

// CORE §10. Ingestion and epoch rows cascade from the world, branch or job.
// World uploads and preferences must survive deletion of a single branch.
export async function clearBranch(tx: TransactionSql, w: string, b?: string) {
  const { tables, vectors } = await branchTables(tx);
  if (b) await pruneSearchVectors(tx, vectors, w, b);
  else for (const v of vectors) await tx`DELETE FROM ${tx.identifier("rpe_v5",v)} v
    USING rpe_v5.rpe_search_chunk c WHERE c.world_id=${w} AND c.chunk_id=v.chunk_id`;
  for (const t of tables) {
    const name = tx.identifier("rpe_v5",t.tableName);
    await tx`DELETE FROM ${name} WHERE ${t.hasWorldId ? tx`world_id=${w}` :
      tx`branch_id IN (SELECT branch_id FROM rpe_v5.rpe_branch WHERE world_id=${w})`}
      ${b ? tx`AND branch_id=${b}` : tx``}`;
  }
}

// CORE §§3.3, 6.6. One frozen query regardless of elapsed minutes. Never treat
// indexed money amounts or arbitrary sort keys as dates. A period that has
// already posted is outside the trial even when its due field has not moved.
export async function storyTimeCut(sql:Database,cut:Cut,fromClockMs:number,toClockMs:number) {
  if (!Number.isFinite(fromClockMs) || !Number.isFinite(toClockMs) || toClockMs<fromClockMs)
    throw new RangeError("Invalid story clock span");
  const rows=await sql<{kind:string;nextClockMs:number;count:number}[]>`with candidates as (
    select 'horizon' as kind,h.due_clock_ms as due from (${storyRevisions(sql,cut)}) h where not h.deleted
    union all
    select d.kind,d.due from (${blueprintRows(sql,cut,"record")}) r cross join lateral (values
      ('obligation',case when r.table_id='obligations' then r.num_b
        when jsonb_typeof(r.data_jsonb->'dueAtClockMs')='number' then (r.data_jsonb->>'dueAtClockMs')::float8 end),
      ('travel',case when r.table_id='travel_segments' then r.num_b
        when jsonb_typeof(r.data_jsonb->'arrivalClockMs')='number' then (r.data_jsonb->>'arrivalClockMs')::float8 end),
      ('expiry',case when jsonb_typeof(r.data_jsonb->'expiresAtClockMs')='number' then (r.data_jsonb->>'expiresAtClockMs')::float8
        when jsonb_typeof(r.data_jsonb#>'{abnormalOverride,expiresAtClockMs}')='number'
        then (r.data_jsonb#>>'{abnormalOverride,expiresAtClockMs}')::float8 end)
    ) d(kind,due)
    where d.due>${fromClockMs} and d.due<=${toClockMs} and coalesce(r.status_key,'') not in ('closed','disputed','suspended','completed','expired')
      and not exists(select 1 from (${blueprintRows(sql,cut,"tick")}) t
        where t.blueprint_id=r.blueprint_id and t.entity_id=coalesce(r.owner_entity_id,r.record_id)
          and t.schedule_id=r.data_jsonb->>'scheduleId' and t.settled_at_clock_ms>=d.due)
  ) select kind,min(due)::float8 as "nextClockMs",count(*)::int as count from candidates
    where due>${fromClockMs} and due<=${toClockMs} group by kind order by min(due),kind limit 4`;
  return {worldId:cut.worldId,branchId:cut.branchId,realityId:cut.realityId,expectedHeadSeq:cut.seq,
    fromClockMs,toClockMs,nextClockMs:rows[0]?.nextClockMs ?? toClockMs,thresholds:[...rows]};
}
