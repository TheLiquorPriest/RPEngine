// CORE §2.1 and API ch. 2. Branch headers, checkpoints and divergence over immutable cuts.
import { blueprintRows } from "./projections";
import { RPE_V5_CORE_TABLES } from "../ddl";
import type { TransactionSql } from "postgres";
import { obj, str } from "@earendil-works/pi-schema";
import { AsyncDisposableHandle, defineAsyncOp, type KernelSupervisor } from "../../supervisor";
import { kernelValidators, type SovereigntyProfile, type WorldSurfaceVoice } from "../types";
import { activeAt, atomic, branch, branchHeader, effective, lineage, json, pageSize, scopeAt, slicesAt,
  type Database, type BranchKey, type BranchHeader } from "./read";

export { branch, resolveEntitiesAsOf, type BranchHeader, type BranchKey, type Scope, type Database,
  type EntityQuery, type EntityState, type EntityHead, type PlaceLevel } from "./read";
export { commitKernelMutation, HeadSeqConflictError, undoKernelReceipt, type KernelMutation,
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
  defaultSovereignty?: SovereigntyProfile; rphSessionId: string; initialClockMs?: number;
}) {
  return atomic(sql, async tx => {
    const id = q.branchId ?? crypto.randomUUID(), now = Date.now();
    const profile = q.defaultSovereignty ?? { master: 0.5 };
    if (!kernelValidators.sovereigntyProfile.check(profile)) throw new RangeError("Invalid sovereignty");
    if (!q.rphSessionId) throw new Error("Missing harness session");
    await reserve(tx, id);
    await tx`INSERT INTO rpe_v5.rpe_world(world_id,title,surface_voice,forged_sovereignty,default_sovereignty,created_at,updated_at)
      VALUES(${q.worldId},${q.title},${q.surfaceVoice ?? "parchment"},${json(tx, profile)},${json(tx, profile)},${now},${now})`;
    const [main] = await tx`INSERT INTO rpe_v5.rpe_branch
      (world_id,branch_id,lineage_path,disposition,label,sovereignty_profile,rph_session_id,created_at,updated_at)
      VALUES(${q.worldId},${id},${label(id)}::ltree,'live','main',${json(tx, profile)},${q.rphSessionId},${now},${now}) RETURNING *`;
    await tx`INSERT INTO rpe_v5.rpe_reality
      (world_id,branch_id,reality_id,label,source_kind,source_world_id,clock_epoch_ms,active_scene)
      VALUES(${q.worldId},${id},'r1',${q.title},'world_revision',${q.worldId},${q.initialClockMs ?? 0},true)`;
    return branchHeader(main);
  });
}

export async function createOpening(sql: Database, q: {
  worldId: string; openingId: string; label: string; modePreset: "play" | "table" | "showrun" | "workshop";
  proseTemplate: string; initialPlaceId?: string; initialClockMs?: number; sortOrder?: number;
}) {
  await sql`INSERT INTO rpe_v5.rpe_world_opening
    (world_id,opening_id,label,mode_preset,prose_template,initial_place_id,initial_clock_ms,sort_order)
    VALUES(${q.worldId},${q.openingId},${q.label},${q.modePreset},${q.proseTemplate},${q.initialPlaceId ?? null},
      ${q.initialClockMs ?? 0},${q.sortOrder ?? 0})`;
  return q;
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
  worldId: string; parentBranchId: string; branchId?: string; forkTurnSeq?: number;
  label: string; rphSessionId: string; openingId?: string;
}
export async function createBranch(sql: Database, q: Fork, disposition: "live" | "rehearsal" = "live") {
  const dispatch = snapshotWorker(sql, q);
  const child = await atomic(sql, async tx => {
    const id = q.branchId ?? crypto.randomUUID(), now = Date.now();
    const parent = await branch(tx, { worldId: q.worldId, branchId: q.parentBranchId });
    if (parent.disposition !== "live") throw new Error("Cannot fork an inactive timeline");
    const seq = scopeAt(parent, { ...parent, asOfTurnSeq: q.forkTurnSeq }).seq;
    if (q.rphSessionId === parent.rphSessionId) throw new Error("A fork requires its own harness session");
    if (!q.rphSessionId) throw new Error("Missing harness session");
    await reserve(tx, id);
    const { ancestry, base } = await slicesAt(tx, parent, seq);
    const active = seq === parent.headSeq ? parent.activeRealityId :
      await activeAt(tx, scopeAt(parent, { ...parent, asOfTurnSeq: seq }));
    const [row] = await tx`INSERT INTO rpe_v5.rpe_branch(world_id,branch_id,parent_branch_id,fork_turn_seq,
      lineage_path,ancestry,base_snapshot_id,disposition,label,head_seq,active_reality_id,sovereignty_profile,
      story_source_mode,context_horizon_turn_seq,rph_session_id,created_at,updated_at)
      SELECT world_id,${id},branch_id,${seq},lineage_path || ${label(id)}::ltree,${json(tx, ancestry)},${base},
        ${disposition},${q.label},${seq},${active},sovereignty_profile,story_source_mode,
        LEAST(context_horizon_turn_seq,${seq}),${q.rphSessionId},${now},${now}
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
  if (snapshot.atTurnSeq !== child.headSeq) return { ...child, ...await branch(sql, child) };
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
      SELECT jsonb_agg(jsonb_build_array(source_branch,e.reality_id,e.entity_id,turn_seq,receipt_id,
        p.place_id,kind,standing,canonical_name,human_handle,parent_entity_id)) AS entries
      FROM e JOIN places p USING(reality_id,entity_id)
    ), slices AS (
      SELECT jsonb_agg(jsonb_build_object('branchId',branch_id,'fromSeq',start_seq,'maxSeq',max_seq) ORDER BY ord) AS entries
      FROM (SELECT branch_id, max(max_seq) AS max_seq, min(ord) AS ord,
        coalesce(lag(max(max_seq)) OVER (ORDER BY min(ord)),0) AS start_seq
        FROM (${lineage(tx, c)}) l GROUP BY branch_id) u
    ), payload AS (
      SELECT jsonb_build_object('keys',coalesce(keys.entries,'[]'::jsonb),'slices',slices.entries) AS doc FROM keys,slices
    ) INSERT INTO rpe_v5.rpe_branch_snapshot(snapshot_id,world_id,branch_id,at_turn_seq,payload_jsonb,byte_size,created_at)
    SELECT ${id},${c.worldId},${c.branchId},${c.seq},doc,octet_length(doc::text),${Date.now()} FROM payload
    RETURNING byte_size`;
  await tx`UPDATE rpe_v5.rpe_branch SET ancestry='[]',base_snapshot_id=${id}
    WHERE world_id=${c.worldId} AND branch_id=${c.branchId}`;
  return { snapshotId: id, byteSize: Number(result.byte_size), atTurnSeq: c.seq };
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
          AND branch_id=${h.branchId} AND at_turn_seq=${h.headSeq} LIMIT 1`;
      if (existing) return { snapshotId: h.baseSnapshotId, byteSize: Number(existing.byte_size), atTurnSeq: h.headSeq };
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
    UNION ALL SELECT 'mind',jsonb_build_array(actor_id,memory_id),to_jsonb(subjective_text)
      FROM rpe_v5.rpe_cast_tier2_memory m JOIN l USING(branch_id) WHERE m.turn_seq<=l.max_seq
    UNION ALL (SELECT DISTINCT ON (actor_id,slot_id) 'mind',jsonb_build_array('slot',actor_id,slot_id),
      jsonb_build_array(kind,slot_index,text_vernacular) FROM rpe_v5.rpe_cast_tier1_slot s JOIN l USING(branch_id)
      WHERE s.updated_at_turn_seq<=l.max_seq ORDER BY actor_id,slot_id,l.ord DESC)
    UNION ALL (SELECT DISTINCT ON (actor_id) 'mind',jsonb_build_array('self',actor_id),payload_jsonb
      FROM rpe_v5.rpe_cast_tier3_self s JOIN l USING(branch_id) WHERE s.updated_at_turn_seq<=l.max_seq
      ORDER BY actor_id,l.ord DESC)
    UNION ALL SELECT 'turn',jsonb_build_array(turn_seq),to_jsonb(active_take_id)
      FROM rpe_v5.rpe_chronicle_turn t JOIN l USING(branch_id) WHERE t.turn_seq<=l.max_seq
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
const tables = RPE_V5_CORE_TABLES.filter(t => !t.startsWith("rpe_ingestion_") &&
  !["rpe_world","rpe_world_opening","rpe_branch","rpe_media_asset","rpe_migration_report","rpe_epoch_run"].includes(t));
export async function clearBranch(tx: TransactionSql, w: string, b?: string) {
  for (const table of tables) {
    const name = tx.identifier("rpe_v5",table);
    if (b) await tx`delete from ${name} where branch_id=${b}`;
    else if (["rpe_blueprint_tick_ledger","rpe_cast_sensory_inbox","rpe_cast_tier3_self","rpe_cast_private_desk"].includes(table))
      await tx`delete from ${name} where branch_id in (select branch_id from rpe_v5.rpe_branch where world_id=${w})`;
    else await tx`delete from ${name} where world_id=${w}`;
  }
}
