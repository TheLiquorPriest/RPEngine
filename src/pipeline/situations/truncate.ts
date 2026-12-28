// CORE §§2.1, 6.4 and 8.1, API ch. 3. Archive a take's suffix at its pre-turn
// state boundary. Frozen descendants keep their original history across a rewind.
import type { Sql, TransactionSql, Fragment } from "postgres";
import { branchTables } from "../../kernel/ddl/registry";
import { projectBlueprintHeads } from "../../kernel/cow/projections";
import { branch, headers, json, readCut, slicesAt, type Cut } from "../../kernel/cow/read";
import { lockBranch } from "../../kernel/cow/write";
import { problem, type TurnRef } from "../phase-a/store";
import { archivedRows, rebuildLocations, rewindClocks, turnStates, type Excision } from "./excision";
import { turnWindow } from "./steward";
import { recordRewind, saveArchive } from "./undo";

async function redirectDescendants(tx: TransactionSql, cut: Cut, x:Excision) {
  const {undo}=x;
  const end=x.preserve ? x.turnEndStateSeq : cut.headSeq;
  const { worldId, branchId, seq } = cut;
  // Split the affected interval. New writes on the live branch can reuse
  // these sequence numbers without leaking into existing descendants.
  const split = (slices: Fragment) => tx`(SELECT jsonb_agg(slice ORDER BY ord,position)
    FROM jsonb_array_elements(${slices}) WITH ORDINALITY elems(x,ord)
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN x->>'branchId'=${branchId} AND (x->>'maxStateSeq')::bigint>${seq}
        THEN jsonb_build_array(jsonb_set(x,'{maxStateSeq}',to_jsonb(${seq}::bigint)),
          x || jsonb_build_object('branchId',${undo}::text,'fromStateSeq',${seq}::bigint,
            'maxStateSeq',least((x->>'maxStateSeq')::bigint,${end})))
          || case when (x->>'maxStateSeq')::bigint>${end} then
            jsonb_build_array(jsonb_set(x,'{fromStateSeq}',to_jsonb(${end}::bigint))) else '[]'::jsonb end
        ELSE jsonb_build_array(x) END) WITH ORDINALITY segments(slice,position))`;
  await tx`UPDATE rpe_v5.rpe_branch b SET ancestry=${split(tx`b.ancestry`)}
    WHERE b.world_id=${worldId} AND b.branch_id<>${undo} AND b.ancestry @> ${json(tx,[{branchId}])}`;
  await tx`WITH repaired AS (
    SELECT s.snapshot_id,s.payload_jsonb || jsonb_build_object(
      'slices',${split(tx`s.payload_jsonb->'slices'`)},'keys',coalesce((
        SELECT jsonb_agg(CASE WHEN k->>0=${branchId} AND (k->>3)::bigint>${seq} AND (k->>3)::bigint<=${end}
          THEN jsonb_set(k,'{0}',to_jsonb(${undo}::text)) ELSE k END ORDER BY ord)
        FROM jsonb_array_elements(s.payload_jsonb->'keys') WITH ORDINALITY entries(k,ord)
      ),'[]'::jsonb)) AS payload
    FROM rpe_v5.rpe_branch_snapshot s WHERE s.world_id=${worldId} AND s.at_state_seq>${seq}
      AND s.payload_jsonb->'slices' @> ${json(tx,[{branchId}])}
  ) UPDATE rpe_v5.rpe_branch_snapshot s SET payload_jsonb=r.payload,byte_size=octet_length(r.payload::text)
    FROM repaired r WHERE s.snapshot_id=r.snapshot_id`;
}

// Historical revisions can stamp surviving turns past the cut. Make them
// visible before headers seeks the first removed turn's startClock.
async function clampSurvivingTurns(tx: TransactionSql, cut: Cut, turn: number) {
  const { worldId, branchId, seq } = cut;
  const earlier = tx`world_id=${worldId} AND branch_id=${branchId} AND turn_seq<${turn}`;
  await tx`UPDATE rpe_v5.rpe_chronicle_take SET post_turn_state_seq=${seq}
    WHERE ${earlier} AND post_turn_state_seq>${seq}`;
  await tx`UPDATE rpe_v5.rpe_chronicle_turn SET committed_state_seq=${seq}
    WHERE ${earlier} AND committed_state_seq>${seq}`;
}

// Both reality and sovereignty have receipt preimages. Resolve them while the
// original receipts and Chronicle take boundaries are still on the live branch.
async function restoreHeaders(tx: TransactionSql, cut: Cut, x:Excision) {
  const {undo}=x;
  const { worldId, branchId, seq } = cut;
  await tx`INSERT INTO rpe_v5.rpe_reality SELECT world_id,${undo},reality_id,label,source_kind,source_world_id,
    source_revision_id,source_turn_seq,clock_epoch_ms,clock_rate_ratio,active_scene,linked_world_id
    FROM rpe_v5.rpe_reality WHERE world_id=${worldId} AND branch_id=${branchId}`;
  if (x.preserve) return rewindClocks(tx,cut,x);
  await tx`WITH prior AS MATERIALIZED (${headers(tx,cut)})
    MERGE INTO rpe_v5.rpe_reality r USING prior p
      ON r.world_id=${worldId} AND r.branch_id=${branchId} AND r.reality_id=p.reality_id
    WHEN MATCHED THEN UPDATE SET label=p.header->>'label',clock_epoch_ms=(p.header->>'clockEpochMs')::float8,
      clock_rate_ratio=(p.header->>'clockRateRatio')::float8,active_scene=(p.header->>'activeScene')::boolean,
      linked_world_id=p.header->>'linkedWorldId'
    WHEN NOT MATCHED BY SOURCE AND r.world_id=${worldId} AND r.branch_id=${branchId} THEN DELETE`;
  await tx`UPDATE rpe_v5.rpe_branch b SET sovereignty_profile=p.profile FROM (
    SELECT before_slice->'sovereignty' AS profile FROM rpe_v5.rpe_kernel_receipt
    WHERE world_id=${worldId} AND branch_id=${branchId} AND state_seq>${seq}
      AND before_slice ? 'sovereignty' ORDER BY state_seq,created_at LIMIT 1
  ) p WHERE b.world_id=${worldId} AND b.branch_id=${branchId}`;
}

async function archiveSuffix(tx: TransactionSql, cut: Cut, x:Excision) {
  const {undo,turnSeq:turn}=x;
  const { tables } = await branchTables(tx);
  const { worldId, branchId, seq } = cut;
  let removedReceipts = 0;
  for (const t of tables) {
    // Undated session grants and settings are tied to the active branch.
    // The registry groups Chronicle turns, takes and beats by turn_seq.
    // Only state-bearing records use the mutation clock.
    if (!t.stateSeqCol && !t.turnSeqCol) continue;
    if (!x.preserve && t.tableName==="rpe_workspace_artifact") {
      // Preserve the last human edit per path, including deliberate tombstones.
      // Automated revisions after that edit still belong to the abandoned suffix.
      await tx`insert into rpe_v5.rpe_workspace_artifact
        (world_id,branch_id,scope_kind,rel_path,state_seq,owner_seat_id,visibility,content_inline,cold_content_sha256,
          byte_size,is_cold_archive,housekeeping_checkpoint,content_sha256,metadata_jsonb,deleted,updated_at)
        select distinct on (scope_kind,rel_path) world_id,branch_id,scope_kind,rel_path,${seq},owner_seat_id,visibility,
          content_inline,cold_content_sha256,byte_size,is_cold_archive,true,content_sha256,metadata_jsonb,deleted,updated_at
        from rpe_v5.rpe_workspace_artifact where world_id=${worldId} and branch_id=${branchId}
          and housekeeping_checkpoint and state_seq>${seq} order by scope_kind,rel_path,state_seq desc
        on conflict(world_id,branch_id,scope_kind,rel_path,state_seq) do update set owner_seat_id=excluded.owner_seat_id,
          visibility=excluded.visibility,content_inline=excluded.content_inline,cold_content_sha256=excluded.cold_content_sha256,
          byte_size=excluded.byte_size,is_cold_archive=excluded.is_cold_archive,housekeeping_checkpoint=true,
          content_sha256=excluded.content_sha256,metadata_jsonb=excluded.metadata_jsonb,deleted=excluded.deleted,
          updated_at=excluded.updated_at`;
    }
    // A chunk keeps its UUID, including its vector, in the Undo archive.
    const name = tx.identifier("rpe_v5",t.tableName);
    const where=archivedRows(tx,cut,x,t);
    if (t.scope==="branch_ephemeral" && !t.stateSeqCol) {
      await tx`DELETE FROM ${name} r WHERE ${where}`;
    } else {
      const moved=await tx`UPDATE ${name} r SET branch_id=${undo} WHERE ${where}`;
      if (t.tableName==="rpe_kernel_receipt") removedReceipts=moved.count;
    }
  }
  const inWindow=(column:string)=>x.preserve ? tx`and ${tx(column)}<=${x.turnEndStateSeq}
    and ${tx(column)} in (${turnStates(tx,cut,x)})` : tx``;
  const own = tx`world_id=${worldId} AND branch_id=${branchId}`;
  await tx`UPDATE rpe_v5.rpe_kernel_receipt SET superseded_by_receipt_id=NULL WHERE ${own}
    AND superseded_by_receipt_id IN (SELECT receipt_id FROM rpe_v5.rpe_kernel_receipt WHERE branch_id=${undo})`;
  await tx`UPDATE rpe_v5.rpe_cast_episode SET struck_at_state_seq=NULL WHERE ${own} AND struck_at_state_seq>${seq} ${inWindow("struck_at_state_seq")}`;
  // The first archived transition holds the last live value. A child may
  // have changed an inherited row by receipt only, so update local rows only.
  const prior=(kind:"mind.sensory"|"mind.objection")=>tx`
    SELECT DISTINCT ON (before_slice->>'id') (before_slice->>'id')::uuid AS id,
      before_slice->>'actorId' AS actor, before_slice->'previous' AS previous
    FROM rpe_v5.rpe_kernel_receipt
    WHERE world_id=${worldId} AND branch_id=${undo} AND op_kind=${kind} AND before_slice ? 'id'
      ${x.preserve ? tx`and before_slice->>'id' not in (select before_slice->>'id' from rpe_v5.rpe_kernel_receipt
        where ${own} and state_seq>${x.turnEndStateSeq} and op_kind=${kind} and before_slice->>'id' is not null)` : tx``}
    ORDER BY before_slice->>'id',state_seq,created_at,receipt_id`;
  await tx`UPDATE rpe_v5.rpe_cast_sensory_inbox SET encoding_state=p.previous->>'encodingState',
      tripped_stake_telemetry=p.previous->>'trippedStakeTelemetry'
    FROM (${prior("mind.sensory")}) p WHERE ${own} AND sensory_id=p.id AND actor_id=p.actor
      AND p.previous ? 'encodingState'`;
  await tx`UPDATE rpe_v5.rpe_cast_objection SET disposition=p.previous->>'disposition'
    FROM (${prior("mind.objection")}) p WHERE ${own} AND objection_id=p.id AND actor_id=p.actor
      AND p.previous ? 'disposition'`;
  await tx`UPDATE rpe_v5.rpe_branch_staged_adjustment SET consumed_by_turn_seq=NULL
    WHERE ${own} AND consumed_by_turn_seq>=${turn} ${x.preserve ? tx`and state_seq<=${x.turnEndStateSeq}` : tx``}`;
  // Growth resolutions are stamped with the deciding mutation's state sequence.
  await tx`UPDATE rpe_v5.rpe_growth_proposal SET status='pending',resolved_at=NULL,resolved_text=NULL,
    justification=CASE WHEN justification IS JSON OBJECT THEN (justification::jsonb-'decisionReason')::text ELSE justification END
    WHERE ${own} AND resolved_at > ${seq} ${inWindow("resolved_at")}`;
  return removedReceipts;
}

async function restorePointers(tx: TransactionSql, cut: Cut, x:Excision) {
  const {undo,headSeq}=x;
  const { worldId,branchId } = cut;
  await rebuildLocations(tx,{...cut,seq:headSeq},undo);
  // The archive starts at the cut, but a surviving steward revision can be newer.
  await projectBlueprintHeads(tx,{...cut,seq:headSeq},{archivedBranch:undo,archivedAfterSeq:cut.seq});
  // Only archived keys lost a pointer. Keep a later steward pointer
  // intact, and let an inherited key fall through to the frozen lineage.
  await tx`insert into rpe_v5.rpe_diegetic_artifact_head_ptr
    (world_id,branch_id,reality_id,artifact_id,head_state_seq)
    select p.world_id,${branchId},p.reality_id,p.artifact_id,r.state_seq
    from rpe_v5.rpe_diegetic_artifact_head_ptr p cross join lateral (
      select a.state_seq from rpe_v5.rpe_diegetic_artifact a where a.world_id=p.world_id
        and a.branch_id=${branchId} and a.reality_id=p.reality_id and a.artifact_id=p.artifact_id
        and a.state_seq<=${headSeq} order by a.state_seq desc limit 1
    ) r where p.world_id=${worldId} and p.branch_id=${undo}`;
}

type Rewind=TurnRef & {expectedHeadSeq:number;preserveStewardEdits?:boolean;replayTakeId?:string};
export async function deleteTurnFromSeq(sql:Sql,ref:Rewind) {
  return sql.begin(async tx=>{
    const {receiptId,headSeq,headTurnSeq,undoBranchId,preservedStewardEdits}=await archiveFromTurn(tx,ref);
    return {receiptId,headSeq,headTurnSeq,undoBranchId,preservedStewardEdits};
  });
}

// Both deletion and Afresh use the same cut under the branch lock.
export async function archiveFromTurn(tx:TransactionSql,ref:Rewind) {
    const {worldId,branchId,turnSeq}=ref;
    if (!Number.isSafeInteger(turnSeq) || turnSeq<1) throw problem("schema_invalid");
    const undoBranchId=crypto.randomUUID();
    await lockBranch(tx,ref);
    const h = await branch(tx,ref);
    if (!["live","rehearsal"].includes(h.disposition) || h.headSeq !== ref.expectedHeadSeq) throw problem("head_seq_conflict",409);
    // The row lock fences concurrent FK inserts as well as the branch writers.
    await tx`SELECT 1 FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId} FOR UPDATE`;
    const [jobs] = await tx`SELECT EXISTS (SELECT 1 FROM rpe_v5.rpe_ingestion_job
      WHERE world_id=${worldId} AND branch_id=${branchId} AND status IN ('running','staging','extracting','committing'))
      OR EXISTS (SELECT 1 FROM rpe_v5.rpe_epoch_run
      WHERE world_id=${worldId} AND branch_id=${branchId} AND status='running') AS active`;
    if (jobs.active) throw problem("branch_job_active",409);
    const window=await turnWindow(tx,ref);
    const {turnStartSeq:start,turnEndStateSeq:end}=window;
    if (!Number.isSafeInteger(start) || start<0 || start>h.headSeq || end<start) throw problem("schema_invalid");
    // The default counts edits after the last turn. An explicit choice also covers edits between turns.
    const preserve=ref.preserveStewardEdits ?? window.hasPostTurnStewardEdits;
    const headSeq=preserve ? h.headSeq : start,headTurnSeq=turnSeq-1,receiptId=crypto.randomUUID();
    const x:Excision={...window,turnSeq,preserve,headSeq,undo:undoBranchId,receiptId};
    const cut = await readCut(tx,{ worldId,branchId,asOfStateSeq:start,asOfTurnSeq:headTurnSeq });
    const { ancestry, base } = await slicesAt(tx,h,start);
    // If the first removed turn was inherited, the archive must keep the
    // full old parent prefix. Only this branch's own rows are reparented.
    const inherited = h.forkStateSeq != null && h.forkStateSeq > start;
    const archive = inherited ? await slicesAt(tx,h,h.forkStateSeq!) : { ancestry,base };
    const archiveSlices = inherited ? archive.ancestry.filter(a=>a.branchId!==branchId) : archive.ancestry;
    const pathLabel = "b" + Buffer.from(undoBranchId).toString("hex");
    await tx`INSERT INTO rpe_v5.rpe_branch(world_id,branch_id,parent_branch_id,fork_state_seq,fork_turn_seq,lineage_path,
        ancestry,base_snapshot_id,disposition,label,head_seq,head_turn_seq,active_reality_id,sovereignty_profile,story_source_mode,
        scene_focalizer_actor_id,vtt_turn_mode,context_horizon_turn_seq,rph_session_id,created_at,updated_at)
      SELECT world_id,${undoBranchId},branch_id,${inherited ? h.forkStateSeq : start},${inherited ? h.forkTurnSeq : headTurnSeq},lineage_path || ${pathLabel}::ltree,
        ${json(tx,archiveSlices)},${archive.base},'archived',label,head_seq,head_turn_seq,active_reality_id,sovereignty_profile,story_source_mode,
        scene_focalizer_actor_id,vtt_turn_mode,context_horizon_turn_seq,rph_session_id,${Date.now()},${Date.now()}
      FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}`;
    await saveArchive(tx,cut,x);
    await redirectDescendants(tx,cut,x);
    if (!preserve) await clampSurvivingTurns(tx,cut,turnSeq);
    await restoreHeaders(tx,cut,x);
    const removedReceipts=await archiveSuffix(tx,cut,x);
    await restorePointers(tx,{...cut,baseSnapshotId:base,ancestry:ancestry.filter(a=>a.branchId!==branchId)},x);
    const changed = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=${headSeq},head_turn_seq=${headTurnSeq},
      active_reality_id=${preserve ? h.activeRealityId : cut.realityId},base_snapshot_id=${base},ancestry=${json(tx,ancestry.filter(a=>a.branchId!==branchId))},
      fork_state_seq=CASE WHEN fork_state_seq IS NOT NULL THEN least(fork_state_seq,${start}) END,
      fork_turn_seq=CASE WHEN fork_turn_seq IS NOT NULL THEN least(fork_turn_seq,${headTurnSeq}) END,
      updated_at=${Date.now()},context_horizon_turn_seq=least(context_horizon_turn_seq,${headTurnSeq})
      WHERE world_id=${worldId} AND branch_id=${branchId} AND head_seq=${ref.expectedHeadSeq}`;
    if (!changed.count) throw problem("head_seq_conflict",409);
    await recordRewind(tx,ref,receiptId,ref.replayTakeId ? "turn.afresh" : "turn.delete",
      {turnSeq,headTurnSeq,undoBranchId,preservedStewardEdits:preserve,replayTakeId:ref.replayTakeId});
    return {receiptId,headSeq,headTurnSeq,undoBranchId,removedReceipts,preservedStewardEdits:preserve};
}
