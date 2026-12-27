// CORE §§2.2, 6.6. Each transaction pins a literary take separately from its monotonically advancing state cut.
import type { Sql, TransactionSql } from "postgres";
import { projectTurnToWikiPhaseB1 } from "../../wiki/compiler";
import { advance } from "../../kernel/cow/write";
import { flightLog } from "../../kernel/log";
import { lineage } from "../../minds/tiers/access";
import type { BlueprintExecutor } from "../../blueprints";
import { json, localizeTurn, lockBranch, receipt, takeAt, visibleTurn, type BranchHead, type TurnRef } from "../phase-a/store";
import { finishCharacters } from "./settling-registry";
import { settlementClaims } from "./castlife";
import { runEpoch } from "../company/checkpoints";
import { reconcile, settleHooks } from "./clerk";
import { activeEpoch, runPhaseB2Consolidation, type ConsolidationHooks, type SettlementRequest } from "./keeper";

export async function settleLocked(tx: TransactionSql, ref: SettlementRequest, head: BranchHead, expectedTake?: string, executor?:BlueprintExecutor) {
  const stage = "post_release_b1" as const;
  const pathEpoch=await activeEpoch(tx,{...ref,takeId:expectedTake ?? ref.takeId});
  if (!pathEpoch) {
    flightLog.info({...ref,area:"turn",event:"settlement.epoch_aborted",message:"Settlement path changed"});
    return {stage,status:"superseded" as const,ticks:0,articles:0};
  }
  const take=await takeAt(tx,ref);
  if (take.phase_b1_status==="settled") return {stage,status:"settled" as const,ticks:0,articles:0};
  await localizeTurn(tx,ref,take);
  const target={...ref,takeId:take.take_id,pathEpoch};
  const { realityId } = take.provenance;
  try {
    return await tx.savepoint(async sub => {
      await advance(sub,{...target,expectedHeadSeq:head.headSeq,actorSeat:"Clerk",literaryTurnSeq:ref.turnSeq});
      await receipt(sub,target,{actor:"Clerk",kind:"settlement.clerk",summary:"Clerk settled pending world details",
        realityId,clock:take.provenance.endClock});
      const promises=await reconcile(sub,target,take.provenance,executor);
      const {ticks,changedEntityIds,seq,nextDueClockMs}=await settleHooks(sub,target,take.provenance,executor);
      // The internal projection writes the full index. ACLs on each chunk
      // still govern every reader, and no article content leaves this job.
      const scope = {
        worldId: ref.worldId, branchId: ref.branchId, realityId,
        principal: { authenticated: true as const, principalKind: "owner" as const, allowedPostures: [], veilPolicy: "open" as const },
      };
      const project=(stateSeq:number)=>projectTurnToWikiPhaseB1(sub,scope,{
        stateSeq,turnSeq:ref.turnSeq,takeId:take.take_id,changedEntityIds,
      });
      const committed=Number(take.post_turn_state_seq);
      const projection=await project(committed);
      if (seq!==committed && changedEntityIds.length) await project(seq);
      await sub`update rpe_v5.rpe_chronicle_take set provenance=provenance||jsonb_build_object(
          'settlementStage',${take.workflow_kind==="ruling" ? "idle" : "keeper"}::text,
          'clerkSummary',jsonb_build_object('details',${promises.length}::int,'ticks',${ticks}::int,'nextDueClockMs',${nextDueClockMs ?? null}::float8,'stateSeq',${seq}::bigint))
        where world_id=${ref.worldId} and branch_id=${ref.branchId} and turn_seq=${ref.turnSeq} and take_id=${take.take_id}`;
      const articles = projection.entityIds.length;
      await sub`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='settled',phase_b2_status=case when workflow_kind='ruling' then 'settled' else phase_b2_status end
        WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq}`;
      return { stage, status: "settled" as const, ticks, articles, promises:promises.length };
    });
  } catch (error) {
    if (error instanceof Error && "promiseId" in error) {
      const conflict={promiseId:error.promiseId,reason:error.message,reviewBy:["Co-Writer","Author"],wake:false};
      await tx`update rpe_v5.rpe_chronicle_take set provenance=jsonb_set(provenance,'{settlementConflict}',${json(tx,conflict)})
        where world_id=${ref.worldId} and branch_id=${ref.branchId} and turn_seq=${ref.turnSeq} and take_id=${take.take_id}`;
    }
    await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='faulted'
      WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq}`;
    return { stage, status: "faulted" as const, error: String(error) };
  }
}

export async function runPhaseB1Settlement(sql:Sql,ref:SettlementRequest,executor?:BlueprintExecutor,signal?:AbortSignal) {
  const start=performance.now(),stage="post_release_b1" as const;
  const pathEpoch=await activeEpoch(sql,ref);
  if (!pathEpoch) return {stage,status:"superseded" as const,elapsedMs:performance.now()-start};
  const take=await takeAt(sql,ref);
  if (ref.takeId && ref.takeId!==take.take_id) return {stage,status:"superseded" as const,elapsedMs:performance.now()-start};
  if (take.phase_b1_status==="settled") return {stage,status:"settled" as const,ticks:0,articles:0,elapsedMs:performance.now()-start};
  const target={...ref,takeId:take.take_id,pathEpoch};
  await using leases=await settlementClaims(sql,target,"clerk",signal).catch(error=>{
    finishCharacters(sql,target,error);
    throw error;
  });
  try {
    await leases.checkHold();
    const result=await sql.begin(async tx=>{
      const head=await lockBranch(tx,target);
      const result=await settleLocked(tx,target,head,target.takeId,executor);
      signal?.throwIfAborted();
      if (result.status==="settled") await leases.assert(tx);
      return result;
    });
    if (result.status==="faulted") {
      finishCharacters(sql,target,result.error);
      await leases.fault();
    }
    return {...result,elapsedMs:performance.now()-start};
  } catch (error) {
    finishCharacters(sql,target,error);
    if (signal?.aborted) throw error;
    if (!await activeEpoch(sql,target)) return {stage,status:"superseded" as const,elapsedMs:performance.now()-start};
    await leases.fault();
    throw error;
  }
}

export async function runPromiseDag(sql:Sql,ref:SettlementRequest,hooks:ConsolidationHooks={},executor?:BlueprintExecutor) {
  const drained=[];
  const pathEpoch=await activeEpoch(sql,ref);
  while (pathEpoch && await activeEpoch(sql,{...ref,pathEpoch})) {
    const [next]=await sql`with ${lineage(sql,ref)} select t.turn_seq::float8 as seq,t.active_take_id,t.path_epoch
      from lineage l join rpe_v5.rpe_chronicle_turn t on t.world_id=l.wid and t.branch_id=l.bid
        and t.committed_state_seq<=l.cap and t.turn_seq<=${ref.turnSeq}
      where (t.phase_b1_status<>'settled' or t.phase_b2_status<>'settled')
        and t.branch_id=(select c.branch_id from lineage l join rpe_v5.rpe_chronicle_turn c on ${visibleTurn(sql)}
          where c.turn_seq=t.turn_seq order by l.hop desc limit 1)
      order by t.turn_seq,l.hop desc limit 1`;
    if (!next) return {status:"settled" as const,drained};
    const target={worldId:ref.worldId,branchId:ref.branchId,turnSeq:next.seq,takeId:next.active_take_id,pathEpoch:next.path_epoch};
    // An explicit retry fences failed owners of this exact take only.
    await sql`update rpe_v5.rpe_structural_claim_lease set holder_status='active',expires_at=0,lease_epoch=lease_epoch+1
      where world_id=${target.worldId} and branch_id=${target.branchId}
        and starts_with(holder_run_id,${runEpoch(target,target.pathEpoch)+":"})
        and holder_stage in ('clerk','keeper','castlife') and holder_status in ('paused','faulted')`;
    const clerk=await runPhaseB1Settlement(sql,target,executor ?? hooks.executor,hooks.signal);
    if (clerk.status!=="settled") return {...clerk,drained};
    const keeper=await runPhaseB2Consolidation(sql,target,{...hooks,executor:executor ?? hooks.executor});
    if (keeper.status!=="settled") return {...keeper,drained};
    drained.push({turnSeq:target.turnSeq,clerk,keeper});
  }
  return {status:"superseded" as const,drained};
}
