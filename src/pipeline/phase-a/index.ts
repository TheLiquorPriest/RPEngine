// CORE §§2.1, 5.2, 6.1–2 and API ch. 3. Short SQL barriers around the durable room's deliberation.
import type { Sql, TransactionSql } from "postgres";
import { deriveDeterministicSeed, Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { kernelValidators, type FiveChannelInput, type NewestInputMode, type PacingPolicy,
  type TurnSituation, type TurnWorkflowKind } from "../../kernel/types";
import { inputForSeat, parseFiveChannelInput, sanitizeProseAndExtractSpeakers,
  type CastSpeaker, type OocMode, type ParsedInput } from "../prose";
import { getTier3Self } from "../../minds/tiers";
import { runSalienceGate } from "../../minds/salience";
import { cascade,intersect,material } from "../blueprints";
import type { BlueprintExecutor,BlueprintBudgetFault,BlueprintEvent } from "../../blueprints";
import { settleLocked } from "../phase-b1";
import { compileSeatPrompt, recordSeatPrompt, type SeatPrompt } from "../zones";
import type { CompileZonedPromptOptions, PromptZoneBreakdown } from "rp-harness";
import { recordInterruptedTurn, recoverTurn, type Interruption, type RecoveryRequest, type ResumePoint } from "../situations/recovery";
import { consolidate, type Intersection } from "../phase-b2";
import { composeDraft, lockOutline, stageSettlement, type DraftHost } from "./draft";
import { insertTake, json, lockBranch, problem, receipt, setClock, storeBeat,
  type Beat, type BranchRef, type Data, type Schedule, type TakeRef } from "./store";

export interface BarrierInput extends BranchRef, Intersection { expectedHeadSeq: number }

export async function runPhaseA0Barrier(sql: Sql, input: BarrierInput, sessionId?: string, executor?:BlueprintExecutor) {
  const started = performance.now();
  const result = await sql.begin(async tx => {
    let head = await lockBranch(tx, input, input.expectedHeadSeq);
    if (sessionId !== undefined && head.sessionId !== sessionId) throw problem("seat_forbidden",403);
    if (head.lastTurnBranchId === input.branchId && head.lastTurnB1Status !== "settled") {
      const prior = await settleLocked(tx, { ...input, turnSeq: head.lastTurnSeq }, head,undefined,executor);
      if (prior.status === "faulted") return { fault: prior.error };
      head=await lockBranch(tx,input);
    }
    const settled=await intersect(tx,input,head,executor);
    if (settled) head=await lockBranch(tx,input);
    const counts = await consolidate(tx, input, head.realityId, head.lastTurnSeq, input, head.headSeq, head.clock);
    return { ...counts, head,turnFaults:settled?.faults ?? [],waypoints:settled?.changed ?? [] };
  });
  if (!("head" in result)) throw Object.assign(problem("conflicts_unresolved", 409), { cause: result.fault });
  return { ...result, head: result.head, elapsedMs: performance.now() - started };
}

export interface TurnInput extends BarrierInput {
  /** Captured before this take's hooks, retained through interrupted drafts. */
  preTurnStateSeq?: number;
  rawInput?: string;
  channels?: FiveChannelInput;
  oocMode?: OocMode;
  newestInputMode?: NewestInputMode;
  workflowOverride?: TurnWorkflowKind;
  pacingPolicy?: PacingPolicy;
  prefillPrefix?: string;
  attachmentMediaHashes?: string[];
  advanceMs?: number;
  situation?: TurnSituation;
  highStakes?: boolean;
  timelapse?: boolean;
  lineActorId?: string;
  outline?: readonly string[];
  cast?: readonly CastSpeaker[];
  events?: BlueprintEvent[];
  schedules?: Schedule[];
  changedEntities?: string[];
  promises?: { summary: string; placeId?: string; entityIds: string[]; delivery: Data }[];
  friction?: { actor: string; surface: string; needed: string; instead: string; blueprintId?: string }[];
  pictures?: { mediaSha256: string; state: "kept" | "lost"; visibility: Data }[];
}
export interface SeatUsage {
  weightedTokens: number;
  source: "estimated" | "providerBilled";
  cacheHitRatio: number;
  modelId: string;
  effort: string;
}
export interface Deliberation extends TakeRef {
  workflow: TurnWorkflowKind;
  outline?: readonly string[];
  lineActorId?: string;
  startClock: number;
  endClock: number;
  outcomes: Data;
  turnFaults: BlueprintBudgetFault[];
  guidanceFor: (seat:string)=>string[];
  competenceFor: Awaited<ReturnType<typeof material>>["competence"];
  prefix?: string;
  outlineId?: string;
  recovery?: ResumePoint;
  recordExternal?: (call:Data)=>void;
  preparePrompt: (seatId: string, input: SeatPrompt, options?: CompileZonedPromptOptions) => {
    prompt: ReturnType<typeof compileSeatPrompt>;
    recordUsage: (usage: SeatUsage) => Promise<void>;
  };
  inputFor: (role: Parameters<typeof inputForSeat>[1], alignedPov?: boolean) => ReturnType<typeof inputForSeat>;
}
export interface TurnHost extends DraftHost {
  guidanceRoot?:string;
  blueprintExecutor?: BlueprintExecutor;
  refreshScene?: (headSeq:number)=>Promise<{placeIds:string[]}>;
  salience?: Pick<Parameters<typeof runSalienceGate>[1], "transport" | "wake">;
  canonCheck: (plan: Deliberation) => Promise<"clear" | "established" | "LOCKED_UNKNOWN" | "spatial_conflict">;
  beforeEvent?: (plan: Deliberation) => Promise<void>;
  play: (plan: Deliberation) => AsyncIterable<Beat> | readonly Beat[] | Promise<readonly Beat[]>;
  verifyLine?: (prose: string) => Promise<boolean>;
  resolve?: (rng: Xoshiro128StarStar, plan: Deliberation) => Promise<Data>;
  ruling?: (query: string) => Promise<{ answer: string; canon?: Data }>;
  skip?: (plan: Deliberation) => Promise<Data>;
}

export function routeTurn(input: Pick<TurnInput, "timelapse" | "highStakes" | "workflowOverride" | "outline">,
  parsed: ParsedInput, trustedLine: boolean): TurnWorkflowKind {
  if (parsed.oocMode === "pure_ruling") return "ruling";
  const chosen = input.workflowOverride ?? (input.timelapse ? "skip" : input.highStakes || input.outline ? "production"
    : trustedLine && parsed.channels.speech && !parsed.channels.action ? "line" : "scene");
  if (!kernelValidators.turnWorkflowKind.check(chosen)) throw problem("schema_invalid");
  if (chosen === "line" && !trustedLine) throw problem("membrane_forbidden", 403);
  return chosen;
}

async function recordSideEffects(tx: TransactionSql, input: TurnInput, ref: TakeRef, stateSeq: number) {
  const { worldId, branchId, turnSeq, takeId } = ref;
  for (const f of input.friction ?? []) {
    await tx`INSERT INTO rpe_v5.rpe_engine_friction
      (friction_id,world_id,branch_id,state_seq,literary_turn_seq,actor_seat,blueprint_id,summary,details_jsonb,created_at)
      VALUES(gen_random_uuid(),${worldId},${branchId},${stateSeq},${turnSeq},${f.actor},${f.blueprintId ?? null},
        ${f.needed},${json(tx,{ ...f, takeId })},${Date.now()})`;
  }
  const attachments = input.attachmentMediaHashes?.map(mediaSha256 => ({ mediaSha256, state: null, visibility: {} })) ?? [];
  for (const p of [...input.pictures ?? [], ...attachments]) {
    await tx`INSERT INTO rpe_v5.rpe_media_binding
      (binding_id,world_id,branch_id,media_sha256,target_kind,target_id,picture_ledger_state,membrane_visibility,state_seq)
      VALUES(gen_random_uuid(),${worldId},${branchId},${p.mediaSha256},${p.state ? "turn_picture" : "chat_attachment"},
        ${takeId},${p.state},${json(tx,p.visibility)},${stateSeq})`;
  }
}

export async function runPhaseA1Turn(sql: Sql, input: TurnInput, host: TurnHost) {
  return executeTurn(sql,input,host);
}

export function recoverPhaseA1Turn(sql: Sql, host: TurnHost, request: RecoveryRequest) {
  return recoverTurn(host, request, async point => {
    if (!point.checkpoint) throw problem("missing_turn_checkpoint",409);
    return executeTurn(sql,point.checkpoint.input,host,point);
  });
}

async function executeTurn(sql: Sql, input: TurnInput, host: TurnHost, recovery?: ResumePoint) {
  const { worldId, branchId } = input;
  let {expectedHeadSeq}=input;
  if (!Number.isSafeInteger(expectedHeadSeq) || expectedHeadSeq < 0 ||
    input.pacingPolicy && !kernelValidators.pacingPolicy.check(input.pacingPolicy)) throw problem("schema_invalid");
  const barrier = await runPhaseA0Barrier(sql, input.lineActorId
    ? { ...input, actorIds: [...input.actorIds ?? [], input.lineActorId] } : input, host.multiplex.id,host.blueprintExecutor);
  expectedHeadSeq=barrier.head.headSeq;
  const preTurnStateSeq = recovery?.checkpoint?.input.preTurnStateSeq ?? expectedHeadSeq;
  if (!recovery && expectedHeadSeq!==input.expectedHeadSeq && host.refreshScene)
    input={...input,...await host.refreshScene(expectedHeadSeq)};
  const { clock, realityId, rate, sessionId } = barrier.head;
  if (host.multiplex.id !== sessionId) throw problem("seat_forbidden", 403);
  const parsed = parseFiveChannelInput(input.rawInput, input.channels, input.oocMode,
    input.newestInputMode ?? (barrier.head.storySource === "replies" ? "directive" : "normal"));
  const self = input.lineActorId && await getTier3Self(sql, { ...input, actorId: input.lineActorId });
  const workflow = routeTurn(input, parsed, !!self && self.castLineTrusted && self.seatTier === "principal");
  const ruling = workflow === "ruling";
  const delta = ruling ? 0 : (input.advanceMs ?? 0) * rate;
  if (!Number.isFinite(delta) || delta < 0) throw problem("schema_invalid");
  if (recovery && (recovery.turnSeq !== barrier.head.lastTurnSeq + 1 || recovery.checkpoint?.priorTake !== barrier.head.lastTurnActiveTake ||
    recovery.checkpoint.startClock !== clock)) throw problem("head_seq_conflict",409);
  const ref = { worldId, branchId, turnSeq: barrier.head.lastTurnSeq + 1, takeId: recovery?.takeId ?? crypto.randomUUID() };
  const { turnSeq, takeId } = ref;
  const seed = recovery ? BigInt(recovery.seed) : deriveDeterministicSeed(branchId, turnSeq, realityId);
  const calls: Data[] = recovery?.checkpoint?.calls ?? [];
  const previous = new Map<string, readonly PromptZoneBreakdown[]>();
  if (barrier.head.lastTurnActiveTake) {
    const [prior] = await sql`SELECT provenance->'calls' AS calls FROM rpe_v5.rpe_chronicle_take
      WHERE world_id=${worldId} AND branch_id=${barrier.head.lastTurnBranchId} AND turn_seq=${barrier.head.lastTurnSeq}
        AND take_id=${barrier.head.lastTurnActiveTake} LIMIT 1`;
    for (const call of prior?.calls ?? []) previous.set(call.seatId,call.breakdown);
  }
  const resources=await material(sql,{...input,actorIds:[...input.actorIds ?? [],...input.lineActorId ? [input.lineActorId] : []]},barrier.head,host.guidanceRoot);
  const savedFaults=recovery?.outcomes.turnFaults as BlueprintBudgetFault[]|undefined;
  const turnFaults:BlueprintBudgetFault[]=[...savedFaults ?? [],...barrier.turnFaults];
  const plan: Deliberation = { ...ref, workflow, outline: input.outline, lineActorId: input.lineActorId,
    startClock: clock, endClock: clock + delta, recovery,
    outcomes: recovery?.outcomes ?? {},turnFaults,guidanceFor:resources.fragments,competenceFor:resources.competence,
    recordExternal(call) { calls.push(call); },
    preparePrompt(seatId, input, options) {
      const prompt = compileSeatPrompt({...input,guidanceFragments:[...input.guidanceFragments,...resources.fragments.zoned(seatId)],
        competence:resources.competence(seatId) ?? input.competence},options,previous.get(seatId));
      return { prompt, async recordUsage(usage) {
        const snapshot = await recordSeatPrompt(host.context.telemetry,sessionId,seatId,prompt,usage.cacheHitRatio);
        calls.push({ ...snapshot, ...usage });
      } };
    },
    prefix: input.prefillPrefix, inputFor: (role, aligned) => inputForSeat(parsed, role, aligned) };
  const artifactId = "reply-" + takeId;
  let answer: { answer: string; canon?: Data } | undefined;
  let draft: Awaited<ReturnType<typeof composeDraft>> | undefined;
  const completed = recovery?.checkpoint?.beats ?? [];
  const interrupt = async (cause: unknown): Promise<never> => {
    const fault = cause as (Partial<Interruption> & {reported?:boolean}) | undefined;
    await recordInterruptedTurn(host, { ...ref, artifactId, seed: String(seed), outcomes: plan.outcomes,
      checkpoint: { input: { ...input,expectedHeadSeq,preTurnStateSeq,changedEntities:[...new Set([...input.changedEntities ?? [],...barrier.waypoints])], workflowOverride: workflow }, beats: completed, calls,
        priorTake: barrier.head.lastTurnActiveTake, startClock: clock, lockedRevision: draft?.artifact.revision },
      ...(fault?.preservedRequestId && { preservedRequestId: fault.preservedRequestId }),
      ...(fault?.seatFault && { seatFault: fault.seatFault }) },fault?.reported);
    throw Object.assign(cause instanceof Error ? cause : new Error(String(cause)), { artifactId, turnSeq, takeId, seed: String(seed) });
  };
  if (ruling) {
    if (!host.ruling) throw problem("missing_ruling_seat");
    const rulingResult = await host.ruling(parsed.channels.ooc ?? input.rawInput ?? "");
    answer = { ...rulingResult, answer: sanitizeProseAndExtractSpeakers(rulingResult.answer, []).proseLiteral };
    if (!answer.answer.trim()) throw problem("empty_reply");
  } else {
    const verdict = await host.canonCheck(plan);
    if (verdict === "LOCKED_UNKNOWN") throw problem("protected_unknown_locked", 409);
    if (verdict !== "clear" && verdict !== "established") throw problem("conflicts_unresolved", 409);
    if (!recovery) {
      const events=input.events ?? [{type:"turn",entityId:input.actorIds?.[0],data:{workflow,placeIds:input.placeIds}}];
      if (resources.mounts.some(m=>m.bundle!.hooks.some(h=>["beforeEvent","onEvent"].includes(h.event) &&
        !m.pausedHooks.includes(h.hookId) && (!h.eventFilter || events.some(e=>e.type===h.eventFilter))))) {
        const applied=await sql.begin(tx=>cascade(tx,{...ref,realityId,actorSeat:"GM",clockMs:clock,seed,expectedHeadSeq,
          events,entityIds:resources.entityIds,signal:host.context.abortSignal},host.blueprintExecutor,resources.mounts));
        if (expectedHeadSeq!==applied.headSeq && host.refreshScene)
          input={...input,...await host.refreshScene(applied.headSeq)};
        expectedHeadSeq=applied.headSeq;
        turnFaults.push(...applied.faults);
        barrier.waypoints.push(...applied.changed);
        plan.outcomes.blueprintHooks=applied.hookOrder;
      }
      if (turnFaults.length) {
        plan.outcomes.turnFaults=turnFaults;
        if (host.ruling) plan.outcomes.adjudication=(await host.ruling(JSON.stringify({turnFaults,workflow,
          sovereignty:barrier.head.sovereigntyProfile,guidanceFragments:plan.guidanceFor("GM"),channels:plan.inputFor("GM")}))).answer;
      }
      await host.beforeEvent?.(plan);
    }
    if (workflow === "production") {
      plan.outlineId = recovery ? "outline-" + takeId : (await lockOutline(host, "outline-" + takeId, input.outline ?? [])).id;
    }
    if (workflow === "skip" && !recovery) {
      if (!host.skip) throw problem("missing_skip_pass");
      Object.assign(plan.outcomes,await host.skip(plan));
    }
    if (!recovery && host.resolve) Object.assign(plan.outcomes, await host.resolve(new Xoshiro128StarStar(seed), plan));
    const lockedRevision = recovery?.checkpoint?.lockedRevision;
    try {
      const beats = lockedRevision === undefined ? await host.play(plan) : [];
      draft = await composeDraft(host, artifactId, beats, { workflow, cast: input.cast, completed, recovering: !!recovery, lockedRevision,
        pacing: input.pacingPolicy, prefix: input.prefillPrefix, verifyLine: host.verifyLine,
        lineSeat: input.lineActorId && "character:" + input.lineActorId });
    } catch (cause) {
      return interrupt(cause);
    }
  }
  const changed = [...new Set([...barrier.waypoints,...(input.changedEntities ?? []), ...draft?.beats.flatMap(b => b.entityIds ?? []) ?? []])];
  const situations = [...new Set([input.situation ?? "new", workflow])];
  const gates: { beatIndex: number; sensoryIds: string[]; directlyAddressedActorIds: string[] }[] = [];
  await sql.begin(async tx => {
    host.context.abortSignal?.throwIfAborted();
    const now = await lockBranch(tx, ref, expectedHeadSeq);
    if (now.clock !== clock || now.realityId !== realityId || now.lastTurnRevision !== barrier.head.lastTurnRevision ||
      now.lastTurnActiveTake !== barrier.head.lastTurnActiveTake || now.sessionId !== sessionId)
      throw problem("head_seq_conflict", 409);
    const updated = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=head_seq+1,head_turn_seq=head_turn_seq+1,updated_at=${Date.now()}
      WHERE world_id=${worldId} AND branch_id=${branchId} AND head_seq=${expectedHeadSeq}
        AND head_turn_seq=${turnSeq-1} RETURNING head_seq`;
    if (!updated.count) throw problem("head_seq_conflict", 409);
    const stateSeq = Number(updated[0].head_seq);
    await tx`INSERT INTO rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,
      committed_state_seq,prior_committed_state_seq,player_input_raw,player_channels,phase_b1_status,phase_b2_status,created_at)
      VALUES(${worldId},${branchId},${turnSeq},${takeId},${workflow},${situations},${stateSeq},${now.lastCommittedStateSeq},${input.rawInput ?? null},
        ${json(tx,parsed.channels)},'pending','pending',${Date.now()})`;
    await insertTake(tx, ref, "initial", String(seed), preTurnStateSeq, { stateSeq, realityId, startClock: clock, endClock: plan.endClock,
      outcomes: plan.outcomes,turnFaults, calls, schedules: ruling ? [] : input.schedules, changedEntities: changed,
      artifactId: draft?.artifact.id, outlineId: plan.outlineId, rulingAnswer: answer?.answer });
    if (answer?.canon) await receipt(tx, ref, { kind: "ruling", actor: host.author, clock, realityId,
      summary: answer.answer, after: answer.canon });
    if (!ruling) {
      if (Object.keys(plan.outcomes).length) await receipt(tx, ref, { kind: "outcome", actor: host.author, clock,
        realityId, summary: workflow, after: plan.outcomes });
      for (const [index, b] of draft!.beats.entries()) {
        const sensoryIds = await storeBeat(tx, ref, b, index, plan.endClock, realityId, b.speakerSpans);
        if (sensoryIds.length) gates.push({ beatIndex: index, sensoryIds,
          directlyAddressedActorIds: b.witnesses?.filter(w => w.addressed).map(w => w.actorId) ?? [] });
      }
      for (const item of input.promises ?? []) await receipt(tx, ref, { kind: "promise", actor: host.clerk, clock: plan.endClock,
        realityId, summary: item.summary, placeId: item.placeId, entityIds: item.entityIds, after: item.delivery });
      await setClock(tx, ref, realityId, plan.endClock);
    }
    await recordSideEffects(tx, input, ref, stateSeq);
  }).catch(error => {
    // Pi's release and the world transaction have separate commit points. A
    // failed world write must retry the same locked draft without playing it again.
    if (draft) return interrupt(error);
    throw error;
  });
  await stageSettlement(host, ref);
  let alerted = 0;
  if (host.salience) for (const gate of gates) {
    alerted += (await runSalienceGate(sql, { ...ref, realityId, ...gate, ...host.salience, signal: host.context.abortSignal })).length;
  }
  return { ...ref, headSeq: expectedHeadSeq + 1, alerted, workflow, situations, artifact: draft?.artifact, answer: answer?.answer,
    beats: draft?.beats ?? [], worldClockMs: plan.endClock, prngSeed: String(seed), outcomes: plan.outcomes,turnFaults, barrier };
}

export type { DraftHost } from "./draft";
export { drainSettlement } from "./draft";
export type { BranchRef, TurnRef, TakeRef, Beat, Witness, Schedule, Data } from "./store";

export { createRphTurnHost, type RphHostOptions, type RphTurnHost } from "./rph-host";
