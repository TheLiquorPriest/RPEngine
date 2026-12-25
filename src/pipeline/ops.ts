// CORE §§1.3,6.2 and API ch. 3. Bind the authenticated session on its owner
// plane. A Chord client, SQL pool or function never crosses the worker wire.
import { arr, bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { Sql } from "postgres";
import { fiveChannelInputSchema, newestInputModeSchema, pacingPolicySchema,
  swipeModeSchema, turnWorkflowKindSchema } from "../kernel/types";
import { defineAsyncOp } from "../supervisor";
import { localPlane } from "../supervisor/ipc";
import { recoverPhaseA1Turn, runPhaseA0Barrier, type RphTurnHost } from "./phase-a";
import { lockBranch, problem } from "./phase-a/store";
import { runPhaseB1Settlement, runPromiseDag } from "./promises/dag";
import { runPhaseB2Consolidation, type ConsolidationHooks } from "./promises/clerk";
import { dispatchTurnSituation, settleStages, deleteTurnFromSeq, selectTake, starTake,
  pruneUnstarredTakes, type SituationAction } from "./situations";
import { pipelineReads } from "./situations/reads";

const seq = int({ minimum:0 });
const id = str({ minLength:1 });
const branch = { worldId:id,branchId:id };
const turn = { ...branch,turnSeq:seq };
const checked = { ...turn,expectedHeadSeq:seq };
const scope = { actorIds:opt(arr(id)),placeIds:opt(arr(id)),entityIds:opt(arr(id)) };
const take = obj({ ...turn,takeId:opt(id),pathEpoch:opt(seq) });
const send = obj({ ...branch,...scope,expectedHeadSeq:seq,rawInput:opt(str()),channels:opt(fiveChannelInputSchema),
  oocMode:opt(oneOf(["turn_direction","pure_ruling"])),newestInputMode:opt(newestInputModeSchema),
  workflowOverride:opt(turnWorkflowKindSchema),pacingPolicy:opt(pacingPolicySchema),prefillPrefix:opt(str()),
  attachmentMediaHashes:opt(arr(str({ pattern:"^[a-f0-9]{64}$" }))),advanceMs:opt(num({ minimum:0 })),
  outline:opt(arr(id)),lineActorId:opt(id),highStakes:opt(bool()),timelapse:opt(bool()),changedEntities:opt(arr(id)),
  cast:opt(arr(obj({ entityId:id,canonicalName:id,humanHandle:opt(id),speakerColor:opt(id) }))) });

export function pipelineOperations(sql: Sql, host: RphTurnHost, hooks: ConsolidationHooks = {},
  budgets = { timeoutMs:30000, memoryBudgetMiB:128, maxInputBytes:262144 }) {
  const execution = { ...budgets,plane:localPlane() };
  // The host stays alive until every stage is drained, including on retry.
  const dispatch = async (action: SituationAction) => {
    const result = await dispatchTurnSituation(sql,host,action,hooks);
    if (result && typeof result === "object" && "settlement" in result)
      return { ...result, settlement:await result.settlement };
    return result;
  };
  return {
    ...pipelineReads(sql,budgets),
    head: defineAsyncOp({ ...execution,name:"pipeline.head",inputSchema:obj(branch),
      fn:async (_,q) => await sql.begin(tx => lockBranch(tx,q)) }),
    barrier: defineAsyncOp({ ...execution,name:"pipeline.barrier",inputSchema:obj({ ...branch,...scope,expectedHeadSeq:seq }),
      fn:async (_,q) => await runPhaseA0Barrier(sql,q,host.multiplex.id,host.blueprintExecutor) }),
    send: defineAsyncOp({ ...execution,name:"pipeline.send",inputSchema:send,
      fn:async (_,q) => await dispatch(q.prefillPrefix ? { situation:"prefill",input:{ ...q,prefillPrefix:q.prefillPrefix } }
        : { situation:"new",input:q }) }),
    swipe: defineAsyncOp({ ...execution,name:"pipeline.swipe",inputSchema:obj({ ...checked,mode:swipeModeSchema,feedback:opt(str()) }),
      fn:async (_,q) => await dispatch({ situation:"swipe",input:{ ...q,play:async plan => ({
        beats:await host.retell(q,{ operation:"swipe",takeId:plan.takeId,mode:plan.mode,lockedReceipts:plan.lockedReceipts,
          feedback:plan.feedback,seed:plan.seed,outcomes:plan.outcomes }),
        outcomes:plan.outcomes,
      }) } }) }),
    revise: defineAsyncOp({ ...execution,name:"pipeline.revise",inputSchema:obj({ ...checked,fromBeatIndex:opt(seq),
      instructions:opt(str()),editedProse:opt(id),previewOnly:opt(bool()) }),
      fn:async (_,q) => await dispatch({ situation:"revise",input:{ ...q,write:async (instructions,fromBeatIndex,takeId) =>
        await host.retell(q,{ operation:"revise",takeId,fromBeatIndex,feedback:[instructions] }) } }) }),
    edit: defineAsyncOp({ ...execution,name:"pipeline.edit",inputSchema:obj({ ...checked,fromBeatIndex:opt(seq),editedProse:id }),
      fn:async (_,q) => await dispatch({ situation:"edited",input:q }) }),
    continue: defineAsyncOp({ ...execution,name:"pipeline.continue",inputSchema:obj({ ...checked,advanceMs:opt(num({ minimum:0 })) }),
      fn:async (_,q) => await dispatch({ situation:"continue",input:q,
        narrate:async preceding => (await host.retell(q,{ operation:"continue",preceding }))[0] }) }),
    impersonate: defineAsyncOp({ ...execution,name:"pipeline.impersonate",inputSchema:obj({ ...branch,actorId:id,intent:id }),
      fn:async (_,q) => await dispatch({ situation:"impersonate",input:q,
        understudy:async (mode,intent) => await host.impersonate(q.actorId,mode,intent) }) }),
    growth: defineAsyncOp({ ...execution,name:"pipeline.growth",inputSchema:obj({ ...branch,actorId:id,expectedHeadSeq:opt(seq),
      proposalId:opt(id),decision:opt(oneOf(["accept","edit","strike"])),editedText:opt(id),reason:opt(str()),
      decidedBy:opt(oneOf(["Author","Showrunner"])) }),
      fn:async (_,q) => await dispatch({ situation:"growth",input:q }) }),
    remove: defineAsyncOp({ ...execution,name:"pipeline.delete",inputSchema:obj(checked),
      fn:async (_,q) => await deleteTurnFromSeq(sql,q) }),
    select: defineAsyncOp({ ...execution,name:"pipeline.select",inputSchema:obj({ ...checked,takeId:id }),
      fn:async (_,q) => await selectTake(sql,q) }),
    star: defineAsyncOp({ ...execution,name:"pipeline.star",inputSchema:obj({ ...turn,takeId:id,starred:bool() }),
      fn:async (_,q) => await starTake(sql,q) }),
    prune: defineAsyncOp({ ...execution,name:"pipeline.prune",inputSchema:obj({ ...turn,confirmed:bool() }),
      fn:async (_,q) => await pruneUnstarredTakes(sql,q) }),
    unplayed: defineAsyncOp({ ...execution,name:"pipeline.unplayed",inputSchema:obj({ ...checked,toTurnSeq:opt(seq) }),
      async fn(_,q) {
        const head = await sql.begin(tx => lockBranch(tx,q,q.expectedHeadSeq));
        if (head.sessionId !== host.multiplex.id) throw problem("seat_forbidden",403);
        return await dispatch({ situation:"unplayed",input:q,extract:async beat => ({
          summary:beat.prose_literal,entities:[...new Set(beat.speaker_spans.map(s=>s.speakerEntityId))],
          witnesses:beat.speaker_spans.map(s=>({ actorId:s.speakerEntityId,clarity:"clear" as const,
            perceivedText:beat.prose_literal.slice(s.start,s.end) })),
        }) });
      } }),
    recover: defineAsyncOp({ ...execution,name:"pipeline.recover",inputSchema:obj({ artifactId:id,
      action:oneOf(["retry_beat","continue_from_here","switch_model_retry","auto_mend","fallback_connection_retry",
        "retry_seat","swap_seat_connection"]),autoMendOnFault:opt(bool()),seatId:opt(id),modelId:opt(id),
      replacementConnectionId:opt(id) }), async fn(_,q) {
        const result = await recoverPhaseA1Turn(sql,host,q);
        return { ...result,settlement:await settleStages(sql,host,hooks) };
      } }),
    settlement: defineAsyncOp({ ...execution,name:"pipeline.settlement",inputSchema:take,
      fn:async (_,q)=>await runPromiseDag(sql,q,hooks,host.blueprintExecutor) }),
    b1: defineAsyncOp({ ...execution,name:"pipeline.b1",inputSchema:take,
      fn:async (_,q) => await runPhaseB1Settlement(sql,q,host.blueprintExecutor) }),
    b2: defineAsyncOp({ ...execution,name:"pipeline.b2",inputSchema:take,
      fn:async (_,q) => await runPhaseB2Consolidation(sql,q,hooks) }),
  };
}
