// CORE §§5.1–2, 6.2, API ch. 3. Exhaustive editorial, seat and new-turn transitions.
import type { Sql } from "postgres";
import { compile, int, obj, str } from "@earendil-works/pi-schema";
import { kernelValidators, type TurnSituation, type TurnWorkflowKind } from "../../kernel/types";
import { drainSettlement, runPhaseA1Turn, type TurnInput, type TurnHost } from "../phase-a";
import { stageSettlement } from "../phase-a/draft";
import { beatSlice, json, lockBranch, problem, setClock, storeBeat, takeAt,
  type Beat, type BranchRef, type Data, type TurnRef } from "../phase-a/store";
import { runPhaseB1Settlement } from "../phase-b1";
import { runPhaseB2Consolidation, type ConsolidationHooks } from "../phase-b2";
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
  | { situation: "growth"; input: BranchRef & { proposalId?: string; decision?: "accept" | "strike";
      decidedBy?: "Author" | "Showrunner" } };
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
  if (input.expectedHeadSeq !== turnSeq) throw problem("head_seq_conflict",409);
  const old = await takeAt(sql,input);
  const ref = { worldId, branchId, turnSeq, takeId: old.take_id };
  const [last] = await sql`SELECT beat_index,prose_literal FROM (${beatSlice(sql,input,turnSeq,old.take_id)}) b
    ORDER BY beat_index DESC LIMIT 1`;
  if (!last) throw problem("not_found",404);
  const beat = await action.narrate(last.prose_literal);
  const clean = sanitizeProseAndExtractSpeakers(beat.prose,input.cast ?? []);
  if (!clean.proseLiteral.trim() || (input.advanceMs ?? 0) < 0) throw problem("schema_invalid");
  const index = last.beat_index + 1;
  await sql.begin(async tx => {
    const head = await lockBranch(tx,input,turnSeq);
    if (head.activeTake !== ref.takeId || head.sessionId !== host.multiplex.id) throw problem("head_seq_conflict",409);
    const clock = head.clock + (input.advanceMs ?? 0) * head.rate;
    await storeBeat(tx,ref,{ ...beat, prose: clean.proseLiteral },index,clock,head.realityId,clean.speakerSpans,"joined");
    await setClock(tx,ref,head.realityId,clock);
    await tx`UPDATE rpe_v5.rpe_chronicle_take SET provenance=provenance || jsonb_build_object('endClock',${clock}::float8,
        'revision',coalesce((provenance->>'revision')::int,0)+1)
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${ref.takeId}`;
    await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='pending',phase_b2_status='pending',
        situations=array_append(array_remove(situations,'continue'),'continue')
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq}`;
  });
  return { ...ref, joined: true, beatIndex: index };
}

async function growth(sql: Sql, input: Extract<Editorial,{ situation: "growth" }>["input"]) {
  const { worldId, branchId, proposalId, decision, decidedBy } = input;
  if (!decision) return sql`SELECT proposal_id,actor_id,target_pillar,proposed_text,justification
    FROM rpe_v5.rpe_growth_proposal WHERE world_id=${worldId} AND branch_id=${branchId} AND status='pending'
    ORDER BY turn_seq,proposal_id LIMIT 200`;
  if (!proposalId || !["Author","Showrunner"].includes(decidedBy ?? "")) throw problem("seat_forbidden",403);
  return sql.begin(async tx => {
    const head = await lockBranch(tx,input);
    const [p] = await tx`UPDATE rpe_v5.rpe_growth_proposal SET status=${decision === "accept" ? "accepted" : "struck"},
      resolved_at=${Date.now()} WHERE world_id=${worldId} AND branch_id=${branchId} AND proposal_id=${proposalId}
      AND status='pending' RETURNING actor_id,target_pillar,proposed_text,status`;
    if (!p) throw problem("conflicts_unresolved",409);
    const [self] = await tx`SELECT payload_jsonb FROM rpe_v5.rpe_cast_tier3_self WHERE branch_id=${branchId}
      AND actor_id=${p.actor_id} FOR UPDATE`;
    if (!self) throw problem("not_found",404);
    const data = self.payload_jsonb;
    if (decision === "accept") {
      const field: Record<string,string> = { conviction: "coreConvictions", trauma: "scarsAndTraumas", reflex: "instinctiveReflexes" };
      if (p.target_pillar === "voice_shift") data.voiceFingerprint = p.proposed_text;
      else if (p.target_pillar === "standing_shift") {
        const edge = JSON.parse(p.proposed_text);
        data.standingGraph[edge.targetEntityId] = { ...edge, updatedAtTurnSeq: head.headSeq };
      } else if (field[p.target_pillar]) data[field[p.target_pillar]].push(p.proposed_text);
      else throw problem("schema_invalid");
    }
    data.pendingGrowthProposals = data.pendingGrowthProposals.filter((item: { proposalId: string }) => item.proposalId !== proposalId);
    if (!kernelValidators.tier3GeologicalSelf.check(data)) throw problem("schema_invalid");
    await tx`UPDATE rpe_v5.rpe_cast_tier3_self SET payload_jsonb=${json(tx,data)},updated_at_turn_seq=${head.headSeq}
      WHERE branch_id=${branchId} AND actor_id=${p.actor_id}`;
    return p.status as string;
  });
}

const stageTarget = compile(obj({ worldId: str(), branchId: str(), turnSeq: int(), takeId: str() }));
async function settleStages(sql: Sql, host: TurnHost, hooks: ConsolidationHooks) {
  for (const stage of ["post_release_b1","post_release_b2"] as const) {
    const messages = await drainSettlement(host,stage);
    for (const message of messages) {
      const ref = message.payload;
      if (!stageTarget.check(ref) || message.fromSeatId !== host.author || message.channelId !== host.company)
        throw problem("membrane_forbidden",403);
      const current = await sql`SELECT t.active_take_id FROM rpe_v5.rpe_chronicle_turn t
        JOIN rpe_v5.rpe_branch b USING(world_id,branch_id) WHERE t.world_id=${ref.worldId} AND t.branch_id=${ref.branchId}
          AND t.turn_seq=${ref.turnSeq} AND b.rph_session_id=${host.multiplex.id}`;
      if (current[0]?.active_take_id !== ref.takeId) continue;
      if (stage === "post_release_b1") {
        const result = await runPhaseB1Settlement(sql,ref);
        if (result.status === "faulted") return result;
      } else await runPhaseB2Consolidation(sql,ref,hooks);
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
      input.actorIds = [next.seatId];
      break;
    }
    case "request":
      host = { ...host, resolve: () => action.execute(action.verb) };
      break;
    case "no-premise": {
      if (input.expectedHeadSeq !== 0) throw problem("head_seq_conflict",409);
      const opening = await action.open();
      input.placeIds = opening.places;
      const resolve = host.resolve;
      host = { ...host, resolve: async (rng,plan) => ({ opening,...await resolve?.(rng,plan) }) };
      break;
    }
    case "base-older": break;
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
    case "swipe": return afterEdit(sql,host,await swipeTurn(sql,action.input),hooks);
    case "revise": {
      const result = await reviseTurn(sql,action.input);
      return result.previewOnly ? result : afterEdit(sql,host,result,hooks);
    }
    case "earlier": case "edited": {
      const result = await editTurnProse(sql,action.input);
      return result.previewOnly ? result : afterEdit(sql,host,result,hooks);
    }
    case "delete": return deleteTurnFromSeq(sql,action.input);
    case "unplayed": return runUnplayedCatchup(sql,action.input,action.extract);
    case "continue": return afterEdit(sql,host,await joinReply(sql,host,action),hooks);
    case "growth": return growth(sql,action.input);
    case "impersonate": {
      const { actorId, intent, branchId, worldId } = action.input;
      const [row] = await sql`SELECT s.understudy_mode AS mode FROM rpe_v5.rpe_cast_tier3_self s
        JOIN rpe_v5.rpe_branch b USING(branch_id) WHERE b.world_id=${worldId} AND b.branch_id=${branchId}
          AND b.rph_session_id=${host.multiplex.id} AND s.actor_id=${actorId}`;
      if (!row) throw problem("not_found",404);
      if (row.mode === "off" || row.mode === "mind") return { parked: true, actorId };
      return { playedBy: "understudy", actorId, prose: await action.understudy(row.mode,intent) };
    }
  }
}
