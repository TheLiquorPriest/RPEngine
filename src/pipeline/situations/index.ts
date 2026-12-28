// CORE §§5.1–2, 6.2, API ch. 3. Exhaustive editorial, seat and new-turn transitions.
import type { Sql } from "postgres";
import { compile, int, obj, opt, str } from "@earendil-works/pi-schema";
import { kernelValidators, type TurnSituation, type TurnWorkflowKind } from "../../kernel/types";
import { advance } from "../../kernel/cow/write";
import { readCut } from "../../kernel/cow/read";
import { accrueLivedTime } from "../../kernel/realities";
import { listPendingGrowthProposals, resolveGrowthProposal } from "../../minds/growth";
import { selfRow } from "../../minds/tiers";
import { drainSettlement, runPhaseA1Turn, type TurnInput, type TurnHost } from "../phase-a";
import { commitRetellFilings } from "../company";
import { assertGrowthAuthority, roster, violation, withinIntent } from "../company/workflows";
import { stageSettlement } from "../phase-a/draft";
import { beatSlice, json, localizeTurn, lockBranch, problem, setClock, storeBeat, takeAt,
  type Beat, type BranchRef, type Data, type TurnRef } from "../phase-a/store";
import { runPhaseB1Settlement, runPhaseB2Consolidation, type ConsolidationHooks } from "../promises";
import { sanitizeProseAndExtractSpeakers } from "../prose";
import { editTurnProse, reviseTurn, runUnplayedCatchup, swipeTurn } from "./revisions";
import { deleteTurnFromSeq } from "./truncate";

export { swipeTurn, selectTake, starTake, pruneUnstarredTakes, reviseTurn, editTurnProse, runUnplayedCatchup } from "./revisions";
export { deleteTurnFromSeq } from "./truncate";
export { readChronicleWindow, readTurnForensics, compareTakes, registerPipelineReads } from "./reads";
export { recoverTurn, recordInterruptedTurn, type RecoveryAction, type RecoveryRequest, type ResumePoint } from "./recovery";

type Send = Omit<TurnInput,"situation">;
type GroupSeat = { seatId: string; muted: boolean };
type Editorial =
  | { situation: "swipe"; input: Parameters<typeof swipeTurn>[1] }
  | { situation: "revise"; input: Parameters<typeof reviseTurn>[1] }
  | { situation: "edited" | "earlier"; input: Parameters<typeof editTurnProse>[1] }
  | { situation: "delete"; input: Parameters<typeof deleteTurnFromSeq>[1] }
  | { situation: "unplayed"; input: Parameters<typeof runUnplayedCatchup>[1]; extract: Parameters<typeof runUnplayedCatchup>[2] }
  | { situation: "continue"; input: TurnRef & { expectedHeadSeq: number; advanceMs?: number; cast?: TurnInput["cast"] };
      narrate: (lastProse: string) => Promise<Beat> }
  | { situation: "impersonate"; input: BranchRef & { actorId: string; intent: string };
      understudy: (mode: "spirit" | "free", intent: string) => Promise<string> }
  | { situation: "growth"; input: BranchRef & { actorId: string; proposalId?: string; decision?: "accept" | "edit" | "strike";
      expectedHeadSeq?: number; editedText?: string; reason?: string;
      decidedBy?: "Author" | "Showrunner"; callerPrincipalKind?: "owner" | "seat_player" | "hud_companion";
      callerSeatId?: string; isTableSeat?: boolean } };
type NewSituation =
  | { situation: "new" | TurnWorkflowKind; input: Send }
  | { situation: "prefill"; input: Send & { prefillPrefix: string } }
  | { situation: "group"; input: Send; order: readonly GroupSeat[]; principalSeatId: string; actingSeatId: string }
  | { situation: "request"; input: Send; verb: "act" | "pass_time"; execute: (verb: "act" | "pass_time") => Promise<Data> }
  | { situation: "no-premise"; input: Send; open: () => Promise<{ premise: string; contract: string; places: string[] }> }
  | { situation: "base-older"; input: Send; reconcile: (ref: TurnRef) => Promise<void> };
export type SituationAction = Editorial | NewSituation;

async function joinReply(sql: Sql, host: TurnHost, action: Extract<Editorial,{ situation: "continue" }>) {
  const input = action.input;
  const { worldId, branchId, turnSeq } = input;
  const old = await sql.begin(async tx => {
    const head = await lockBranch(tx,input,input.expectedHeadSeq);
    if (head.lastTurnSeq !== turnSeq || head.sessionId !== host.multiplex.id) throw problem("head_seq_conflict",409);
    return await takeAt(tx,input);
  });
  const ref = { worldId, branchId, turnSeq, takeId: old.take_id };
  const [last] = await sql`SELECT beat_index,prose_literal FROM (${beatSlice(sql,input,turnSeq,old.take_id)}) b
    ORDER BY beat_index DESC LIMIT 1`;
  if (!last) throw problem("not_found",404);
  const beat = await action.narrate(last.prose_literal);
  const clean = sanitizeProseAndExtractSpeakers(beat.prose,input.cast ?? []);
  if (!clean.proseLiteral.trim() || (input.advanceMs ?? 0) < 0) throw problem("schema_invalid");
  const index = last.beat_index + 1;
  await sql.begin(async tx => {
    const head = await lockBranch(tx,input,input.expectedHeadSeq);
    if (head.lastTurnSeq !== turnSeq || head.lastTurnRevision !== (old.provenance.revision ?? 0) ||
      head.lastTurnActiveTake !== ref.takeId || head.sessionId !== host.multiplex.id) throw problem("head_seq_conflict",409);
    if (head.lastTurnBranchId !== old.branch_id) throw problem("head_seq_conflict",409);
    await localizeTurn(tx,input,old);
    const clock = head.clock + (input.advanceMs ?? 0) * head.rate;
    await storeBeat(tx,ref,{ ...beat, prose: clean.proseLiteral },index,clock,head.realityId,beat.speakerSpans ?? clean.speakerSpans,"joined");
    await commitRetellFilings(tx,ref,[beat]);
    await setClock(tx,ref,head.realityId,clock);
    if (clock > head.clock) {
      const cut = await readCut(tx, { ...ref, realityId: head.realityId });
      await accrueLivedTime(tx, cut, Math.round(clock - head.clock));
    }
    await tx`UPDATE rpe_v5.rpe_chronicle_take SET
      beat_actor_entry_points=beat_actor_entry_points || ${json(tx,{[index]:beat.entryPoints ?? {}})}::jsonb,
      provenance=provenance || jsonb_build_object('endClock',${clock}::float8,
        'beatActorEntryPoints',beat_actor_entry_points || ${json(tx,{[index]:beat.entryPoints ?? {}})}::jsonb,
        'revision',coalesce((provenance->>'revision')::int,0)+1,
        'changedEntities',${json(tx,[...new Set([...old.provenance.changedEntities ?? [],...beat.entityIds ?? []])])}::jsonb)
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${ref.takeId}`;
    await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='pending',phase_b2_status='pending',
        situations=array_append(array_remove(situations,'continue'),'continue')
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq}`;
    host.context.abortSignal?.throwIfAborted();
  });
  return { ...ref, joined: true, beatIndex: index };
}

async function growth(sql: Sql, input: Extract<Editorial,{ situation: "growth" }>["input"]) {
  const { worldId, branchId, actorId, proposalId, decision, decidedBy, editedText, reason } = input;
  if (!actorId) throw problem("schema_invalid");
  return await sql.begin(async tx => {
    const head = await lockBranch(tx,input,input.expectedHeadSeq);
    if (!decision) return await listPendingGrowthProposals(tx,{ branchId, actorId });
    if (!proposalId || (decidedBy !== "Author" && decidedBy !== "Showrunner")) throw problem("seat_forbidden",403);
    const [person] = await roster(tx, { worldId, branchId }, [], [actorId]);
    if (person?.human) {
      const principalKind = input.callerPrincipalKind ?? (decidedBy === "Showrunner" ? "owner" : "ai");
      assertGrowthAuthority(person, principalKind, input.callerSeatId, !!input.isTableSeat);
    }
    const at=await advance(tx,{worldId,branchId,expectedHeadSeq:head.headSeq,actorSeat:input.callerSeatId ?? decidedBy});
    const resolved = await resolveGrowthProposal(tx,{ worldId, branchId, actorId, proposalId, decision, editedText,
      reason, turnSeq:at.seq,literaryTurnSeq:null,
      ...(decidedBy === "Showrunner" || input.callerPrincipalKind === "owner" || input.callerPrincipalKind === "seat_player"
        ? { explicitShowrunnerEdit: true, callerPrincipal: { authenticated: true,
            principalKind: input.callerPrincipalKind ?? "owner", allowedPostures: ["play"],
            veilPolicy: input.callerPrincipalKind === "seat_player" ? "down" : "open",
            seatId: input.callerSeatId } }
        : { callerRole: "Author" as const }),
      callerSeatId: input.callerSeatId ?? decidedBy });
    return resolved.status;
  });
}

const stageTarget = compile(obj({ worldId: str(), branchId: str(), turnSeq: int(), takeId: str(), pathEpoch:opt(int()) }));
export async function settleStages(sql: Sql, host: TurnHost, hooks: ConsolidationHooks) {
  for (const stage of ["post_release_b1","post_release_b2"] as const) {
    host.context.abortSignal?.throwIfAborted();
    const phase=stage==="post_release_b1" ? "b1":"b2";
    host.progress?.onPhase?.(phase);
    const messages = await drainSettlement(host,stage);
    for (const message of messages) {
      const ref = message.payload;
      const finish = async (status: string) => {
        if (host.rph) await host.rph.room.postMessage({ actorId: stage === "post_release_b1" ? host.clerk : host.keeper,
          to: host.author, delivery: "passive", text: JSON.stringify({ stage,status,seq: message.seq }) });
      };
      if (!stageTarget.check(ref) || message.fromSeatId !== host.author || message.channelId !== host.company)
        throw problem("membrane_forbidden",403);
      const current = await sql`SELECT t.active_take_id,t.path_epoch FROM rpe_v5.rpe_chronicle_turn t
        JOIN rpe_v5.rpe_branch b USING(world_id,branch_id) WHERE t.world_id=${ref.worldId} AND t.branch_id=${ref.branchId}
          AND t.turn_seq=${ref.turnSeq} AND b.rph_session_id=${host.multiplex.id} LIMIT 1`;
      const pathEpoch=ref.pathEpoch ?? current[0]?.path_epoch;
      if (current[0]?.active_take_id !== ref.takeId || current[0].path_epoch!==pathEpoch) {
        await finish("superseded");
        continue;
      }
      let status = "faulted";
      try {
        const executor=host.blueprintExecutor ?? hooks.executor;
        const signal=host.context.abortSignal;
        const envelope={...ref,pathEpoch};
        const result=stage==="post_release_b1" ? await runPhaseB1Settlement(sql,envelope,executor,signal) :
          await runPhaseB2Consolidation(sql,envelope,{...hooks,executor,signal});
        status=result.status;
        if (status==="superseded") continue;
        if (result.status==="faulted") return result;
        if (ref.turnSeq===host.progress?.turnSeq && ref.takeId===host.progress?.takeId)
          host.progress.onSettledStage?.(phase);
      } finally { await finish(status); }
    }
  }
  return { status: "settled" as const };
}

async function send(sql: Sql, host: TurnHost, action: NewSituation, hooks: ConsolidationHooks) {
  const input: TurnInput = { ...action.input, situation: action.situation };
  switch (action.situation) {
    case "new": break;
    case "line": case "scene": case "production": case "skip": case "ruling":
      input.workflowOverride = action.situation;
      break;
    case "prefill":
      if (!input.prefillPrefix?.trim()) throw problem("schema_invalid");
      break;
    case "group": {
      const next = action.order.find(s => !s.muted);
      if (!next || next.seatId !== action.actingSeatId || action.actingSeatId !== action.principalSeatId)
        throw problem("seat_forbidden",403);
      if (!input.tableRound) input.actorIds = [next.seatId];
      break;
    }
    case "request":
      host = { ...host, resolve: () => action.execute(action.verb) };
      break;
    case "no-premise": {
      const head = await sql.begin(tx => lockBranch(tx,input,input.expectedHeadSeq));
      if (head.lastTurnSeq || head.sessionId !== host.multiplex.id) throw problem("head_seq_conflict",409);
      const opening = await action.open();
      input.placeIds = opening.places;
      const resolve = host.resolve;
      host = { ...host, resolve: async (rng,plan) => ({ opening,...await resolve?.(rng,plan) }) };
      break;
    }
    case "base-older": break;
  }
  if (input.holdAtOutline===undefined && !input.directPassThroughSeatId &&
      input.workflowOverride!=="line" && input.workflowOverride!=="ruling" && input.oocMode!=="pure_ruling") {
    const [arm]=await sql`select a.response_jsonb from rpe_v5.rpe_branch b join rpe_v5.rpe_command_idempotency a
      using(world_id,branch_id) where b.world_id=${input.worldId} and b.branch_id=${input.branchId}
        and a.op_id='outline-hold:'||(b.head_turn_seq+1) and a.op_kind='hold' and a.target_key='outline' limit 1`;
    if (arm) input.holdAtOutline=arm.response_jsonb.armed;
  }
  const released = await runPhaseA1Turn(sql,input,host);
  const settlement = settleStages(sql,host,hooks).then(async result => {
    if (action.situation === "base-older" && result.status === "settled") await action.reconcile(released);
    return result;
  }).catch(error => ({ status: "faulted" as const, error: String(error) }));
  return { ...released, settlement };
}

async function afterEdit<T extends TurnRef & { takeId: string }>(sql: Sql, host: TurnHost, result: T,
  hooks: ConsolidationHooks) {
  host.progress?.onCommitted?.();
  await stageSettlement(host,result);
  return { ...result, settlement: settleStages(sql,host,hooks)
    .catch(error => ({ status: "faulted" as const, error: String(error) })) };
}

export async function dispatchTurnSituation(sql: Sql, host: TurnHost, action: SituationAction,
  hooks: ConsolidationHooks = {}) {
  if (!kernelValidators.turnSituation.check(action.situation satisfies TurnSituation)) throw problem("schema_invalid");
  switch (action.situation) {
    case "new": case "line": case "scene": case "production": case "skip": case "ruling":
    case "prefill": case "group": case "request": case "no-premise": case "base-older":
      return send(sql,host,action,hooks);
    case "swipe": return afterEdit(sql,host,await swipeTurn(sql,{...action.input,
      takeId:host.progress?.takeId,signal:host.context.abortSignal}),hooks);
    case "revise": {
      if (action.input.editedProse !== undefined) await host.checkProse?.(action.input.editedProse);
      const result = await reviseTurn(sql,{...action.input,takeId:host.progress?.takeId,signal:host.context.abortSignal});
      if (result.previewOnly) return result;
      host.progress?.onCommitted?.();
      await host.replaceSpan?.(result);
      return afterEdit(sql,host,result,hooks);
    }
    case "earlier": case "edited": {
      await host.checkProse?.(action.input.editedProse);
      const result = await editTurnProse(sql,action.input);
      if (result.previewOnly) return result;
      host.progress?.onCommitted?.();
      await host.replaceSpan?.(result);
      return afterEdit(sql,host,result,hooks);
    }
    case "delete": return deleteTurnFromSeq(sql,action.input);
    case "unplayed": return runUnplayedCatchup(sql,action.input,action.extract);
    case "continue": return afterEdit(sql,host,await joinReply(sql,host,action),hooks);
    case "growth": return growth(sql,action.input);
    case "impersonate": {
      const { actorId, intent, branchId, worldId } = action.input;
      const [bound] = await sql`SELECT 1 FROM rpe_v5.rpe_branch WHERE world_id=${worldId} AND branch_id=${branchId}
        AND rph_session_id=${host.multiplex.id} AND disposition IN ('live','rehearsal') LIMIT 1`;
      if (!bound) throw problem("not_found",404);
      const row = await selfRow(sql,{ worldId,branchId,actorId });
      if (!row) throw problem("not_found",404);
      const mode = row.understudyMode;
      if (mode === "off" || mode === "mind") violation();
      const prose=await action.understudy(mode,intent);
      if (mode==="spirit") withinIntent(intent,prose);
      return { playedBy: "understudy", actorId, prose };
    }
  }
}
