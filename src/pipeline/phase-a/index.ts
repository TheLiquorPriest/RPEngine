// CORE §§2.1, 5.2, 6.1–2 and API ch. 3. Short SQL barriers around the durable room's deliberation.
import type { Sql, TransactionSql } from "postgres";
import { crystallizeActorsForScene } from "../../kernel/migrate/crystallize";
import { accrueLivedTime } from "../../kernel/realities";
import { readCut } from "../../kernel/cow/read";
import { previewTimeSkip } from "../promises/skip";
import { deriveDeterministicSeed, Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { kernelValidators, type FiveChannelInput, type NewestInputMode, type PacingPolicy,
  type TurnSituation } from "../../kernel/types";
import { literalBrackets, inputForSeat, parseFiveChannelInput, sanitizeProseAndExtractSpeakers,
  type CastSpeaker, type OocMode, type ParsedInput } from "../prose";
import { getTier3Self } from "../../minds/tiers";
import { lineage, seatRow } from "../../minds/tiers/access";
import { advanceRound, type TableRound } from "./table";
import { agency, attributedMutations, workflowPath, directiveDefault, playerIntent, quotedSpeech, roster, violation, type Participant, type PlayerInput } from "../company/workflows";
import { perceived, type EntryPoints } from "./store";
import { runSalienceGate } from "../../minds/salience";
import { cascade,intersect,material } from "../blueprints";
import type { BlueprintExecutor,BlueprintBudgetFault,BlueprintEvent } from "../../blueprints";
import { claimKeys } from "../claims";
import { commitFiling, filingFootprint } from "../company/filings";
import { checkpoint } from "../company/checkpoints";
import type { CompanyRun } from "../company/lanes";
import { compileSeatPrompt, recordSeatPrompt, type SeatPrompt } from "../zones";
import type { CompileZonedPromptOptions, PromptZoneBreakdown } from "rp-harness";
import { recordInterruptedTurn, recoverTurn, type CastResult, type Interruption, type RecoveryRequest, type ResumePoint } from "../situations/recovery";
import { consolidate, filePromise, type Intersection, type PromiseFiling } from "../promises";
import { persistMovement } from "./store";
import { composeDraft, stageSettlement, type DraftHost } from "./draft";
import { insertTake, json, lockBranch, problem, receipt, setClock, storeBeat,
  type Beat, type BranchHead, type BranchRef, type Data, type Schedule, type TakeRef } from "./store";

export interface BarrierInput extends BranchRef, Intersection { expectedHeadSeq: number }

function predecessor(head:BranchHead) {
  const {lastTurnSeq,lastTurnEpoch,lastTurnBranchId,lastTurnRevision,lastTurnActiveTake,clock,realityId,sessionId}=head;
  return {lastTurnSeq,lastTurnEpoch,lastTurnBranchId,lastTurnRevision,lastTurnActiveTake,clock,realityId,sessionId};
}
type Predecessor=ReturnType<typeof predecessor>;
export function checkPredecessor(now:BranchHead,expected:Predecessor) {
  if (now.lastTurnSeq!==expected.lastTurnSeq || now.lastTurnEpoch!==expected.lastTurnEpoch ||
    now.lastTurnBranchId!==expected.lastTurnBranchId || now.lastTurnRevision!==expected.lastTurnRevision ||
    now.lastTurnActiveTake!==expected.lastTurnActiveTake || now.clock!==expected.clock ||
    now.realityId!==expected.realityId || now.sessionId!==expected.sessionId) throw problem("head_seq_conflict",409);
}
export async function runPhaseA0Barrier(sql: Sql, input: BarrierInput, sessionId?: string, executor?:BlueprintExecutor,
  admitted?:Predecessor) {
  const started = performance.now();
  const result = await sql.begin(async tx => {
    let head = await lockBranch(tx, input, admitted ? undefined : input.expectedHeadSeq);
    if (admitted) checkPredecessor(head,admitted);
    if (sessionId !== undefined && head.sessionId !== sessionId) throw problem("seat_forbidden",403);
    const settled=await intersect(tx,input,head,executor);
    if (settled) head=await lockBranch(tx,input);
    if (input.placeIds?.length || input.actorIds?.length) {
      const seq=await crystallizeActorsForScene(tx,{worldId:input.worldId,branchId:input.branchId,realityId:head.realityId,
        placeIds:input.placeIds ?? [],actorIds:input.actorIds ?? []});
      if (seq!==undefined) head={...head,headSeq:seq};
    }
    const counts = await consolidate(tx, input, head.realityId, head.lastTurnSeq, input, head.headSeq, head.clock);
    return { ...counts, head,turnFaults:settled?.faults ?? [],waypoints:settled?.changed ?? [] };
  });
  return { ...result, head: result.head, elapsedMs: performance.now() - started };
}

export interface TurnInput extends BarrierInput {
  /** Captured before this take's hooks, retained through interrupted drafts. */
  preTurnStateSeq?: number;
  predecessor?:Predecessor;
  pendingFilings?:import("../company/lanes").Filing[];
  pendingObjections?:import("../company/lanes").CompanyRun["objections"];
  savedPlan?:import("../company/workflows").CompanyPlan;
  preDraftCheckpoint?:import("../company/checkpoints").Checkpoint;
  playerParts?: Beat[];
  players?: PlayerInput[];
  tableRound?:TableRound;
  sceneFocalizerActorId?:string;
  rawInput?: string;
  channels?: FiveChannelInput;
  authorSeatId?: string;
  authorKind?: "owner" | "seat_player";
  targetedReplySeatId?: string;
  targetedReplySeatName?: string;
  oocMode?: OocMode;
  newestInputMode?: NewestInputMode;
  workflowOverride?: string;
  directPassThroughSeatId?:string;
  leaveOut?:boolean;
  holdAtOutline?:boolean;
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
  promiseFilings?: PromiseFiling[];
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
  cast: Participant[];
  players: PlayerInput[];
  parts: Beat[];
  active: Participant[];
  places: readonly string[];
  focalizer?:string;
  realityId:string;
  stateSeq:number;
  consulted:Set<string>;
  castResults:(CastResult & {mind?:{interiorThought:string;sensoryReaction:string}})[];
  alerts:Map<string,string>;
  entries:EntryPoints;
  callPayloads:Record<string,unknown>;
  workflow:string;
  historical?:boolean;
  retelling?:Data;
  anchorFor?:(actor:string)=>{entryId?:number;conversationId?:number};
  company?:import("../company/workflows").CompanyPlan;
  workflowText?:string;
  directPassThroughSeatId?:string;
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
  inputFor: (role: Parameters<typeof inputForSeat>[1], alignedPov?: boolean) => ReturnType<typeof inputForSeat> &
    Pick<TurnInput,"targetedReplySeatId"|"targetedReplySeatName">;
}
export interface TurnHost extends DraftHost {
  run?:CompanyRun;
  admissionHead?:BranchHead;
  prepareCompany?:(plan:Deliberation)=>Promise<void>;
  postRelease?:(plan:Deliberation,beats:Beat[])=>void;
  guidanceRoot?:string;
  blueprintExecutor?: BlueprintExecutor;
  refreshScene?: (headSeq:number)=>Promise<{placeIds:string[]}>;
  salience?: Pick<Parameters<typeof runSalienceGate>[1], "transport" | "wake">;
  canonCheck: (plan: Deliberation) => Promise<"clear" | "established" | "LOCKED_UNKNOWN" | "spatial_conflict">;
  beforeEvent?: (plan: Deliberation) => Promise<void>;
  play: (plan: Deliberation) => AsyncIterable<Beat> | readonly Beat[] | Promise<readonly Beat[]>;
  verifyLine?: (prose: string) => Promise<boolean>;
  resolve?: (rng: Xoshiro128StarStar, plan: Deliberation) => Promise<Data>;
  project?:(beat:Beat,plan:Deliberation)=>Promise<void>;
  replaceSpan?:(ref:TakeRef & {replacedTakeId:string;fromBeatIndex:number;kept:boolean})=>Promise<void>;
  ruling?: (query: string,plan?:Deliberation) => Promise<{ answer: string; canon?: Data }>;
  skip?: (plan: Deliberation) => Promise<Data>;
}

export function routeTurn(input: Pick<TurnInput, "timelapse" | "highStakes" | "workflowOverride" | "outline">,
  parsed: ParsedInput, trustedLine: boolean): string {
  if (parsed.oocMode==="pure_ruling") return "ruling";
  const chosen=input.workflowOverride ?? "auto";
  workflowPath(chosen);
  if (chosen==="line" && "lineActorId" in input && input.lineActorId && !trustedLine) throw problem("membrane_forbidden",403);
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

// The projection is private to this transaction. A classifier may claim a
// perception, but only a committed beat may publish that claim to the world.
async function preDraft(sql:Sql,plan:Deliberation,host:TurnHost) {
  const {worldId,branchId,turnSeq,realityId,parts,cast}=plan;
  const projection=new Map<string,{text:string[];clarity:import("./store").Witness["clarity"]}>(),direct=new Set<string>();
  const {targetedReplySeatId}=plan.inputFor("Author");
  if (targetedReplySeatId) direct.add(targetedReplySeatId);
  for (const part of parts) for (const w of part.witnesses ?? []) {
    if (part.playerSeatId===w.actorId) continue;
    const list=projection.get(w.actorId) ?? {text:[] as string[],clarity:w.clarity};
    if (list.clarity!==w.clarity) list.clarity="clear"; // already-filtered composite
    list.text.push(perceived(w));
    projection.set(w.actorId,list);
    if (w.addressed) direct.add(w.actorId);
  }
  const rows=[...projection].map(([actor,{text,clarity}])=>({actor,clarity,body:text.join("\n")}));
  const telemetry=new Map<string,string|undefined>();
  let alerts:Awaited<ReturnType<typeof runSalienceGate>>=[];
  if (rows.length) {
    const discard=new Error("discard projection");
    try {
      await sql.begin(async tx=>{
        const ids=await tx`INSERT INTO rpe_v5.rpe_cast_sensory_inbox
          (sensory_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,beat_index,clarity,perceived_text,encoding_state)
          SELECT gen_random_uuid(),${worldId},${branchId},${realityId},actor,${plan.stateSeq},${turnSeq},0,clarity,body,'heard_waiting'
          FROM jsonb_to_recordset(${json(tx,rows)}::jsonb) r(actor text,clarity text,body text) RETURNING sensory_id`;
        alerts=await runSalienceGate(tx,{worldId,branchId,realityId,turnSeq,beatIndex:0,
          sceneEntityIds:[...new Set([...cast.map(p=>p.entityId),...parts.flatMap(p=>p.entityIds ?? [])])],
          sensoryIds:ids.map(r=>r.sensory_id),directlyAddressedActorIds:[...direct],
          signal:host.context.abortSignal,transport:host.salience?.transport,
          wake(receipt,frame){plan.alerts.set(receipt.actorId,frame);}});
        for (const r of await tx`SELECT actor_id,tripped_stake_telemetry FROM rpe_v5.rpe_cast_sensory_inbox
          WHERE sensory_id=ANY(${ids.map(i=>i.sensory_id)}::uuid[]) AND encoding_state='alerted_mid_scene' LIMIT ${ids.length}`)
          telemetry.set(r.actor_id,r.tripped_stake_telemetry);
        throw discard;
      });
    } catch (e) { if (e!==discard) throw e; }
  }
  // Author chooses an unpinned Line. Offer only trusted principal and supporting seats in the
  // room, never a human whose mandate forbids supplying that line.
  const speakers=new Set<string>();
  if (plan.workflow==="line") {
    const candidates=cast.filter(p=>(!plan.lineActorId || plan.lineActorId===p.entityId) &&
      p.placeId && plan.places.includes(p.placeId) && (!p.human || p.mode==="free" ||
        p.mode==="spirit" && playerIntent(plan.players.find(s=>s.seatId===p.entityId)).trim()));
    if (candidates.length) {
      const ids=candidates.map(p=>p.entityId);
      const rows=await sql`WITH ${lineage(sql,{worldId,branchId,asOfStateSeq:plan.stateSeq})}
        SELECT actor FROM unnest(${ids}::text[]) actor CROSS JOIN LATERAL (${seatRow(sql,sql`actor`)}) s
        WHERE s.cast_line_trusted AND s.seat_tier in ('principal','supporting') LIMIT ${ids.length}`;
      for (const row of rows) speakers.add(row.actor);
    }
    if (!speakers.size) throw problem("line_review_required",409);
  }
  const eligible=cast.filter(p=>plan.workflow==="line" ? speakers.has(p.entityId) :
    (plan.alerts.has(p.entityId) || p.placeId && plan.places.includes(p.placeId) || plan.players.some(s=>s.seatId===p.entityId))
      && (!p.human || p.mode!=="spirit" || plan.players.some(s=>s.seatId===p.entityId))
      && p.tier!=="parked" && (p.human ? p.mode!=="off" : p.tier==="principal" || p.tier==="supporting" || plan.alerts.has(p.entityId)));
  const priority=(p:Participant)=>direct.has(p.entityId)?0:plan.alerts.has(p.entityId)?1:p.human?2:3;
  plan.active=eligible.sort((a,b)=>priority(a)-priority(b));
  const active=new Set(plan.active.map(p=>p.entityId));
  for (const id of telemetry.keys()) if (!active.has(id)) telemetry.delete(id);
  const finished=new Set(plan.castResults.map(b=>b.actor));
  await Promise.all(alerts.filter(a=>active.has(a.receipt.actorId) && !finished.has("character:"+a.receipt.actorId))
    .map(a=>host.salience?.wake(a.receipt,a.frame)));
  return telemetry;
}
async function executeTurn(sql: Sql, input: TurnInput, host: TurnHost, recovery?: ResumePoint) {
  const { worldId, branchId } = input;
  const {targetedReplySeatId,targetedReplySeatName}=input;
  const actorIds=[...new Set([...input.actorIds ?? [],...input.lineActorId ? [input.lineActorId] : [],
    ...targetedReplySeatId ? [targetedReplySeatId] : []])];
  let {expectedHeadSeq}=input;
  if (!Number.isSafeInteger(expectedHeadSeq) || expectedHeadSeq < 0 ||
    input.pacingPolicy && !kernelValidators.pacingPolicy.check(input.pacingPolicy)) throw problem("schema_invalid");
  const run=host.run;
  if (run) {
    for (const f of input.pendingFilings ?? []) run.filings.set(f.promiseId,f);
    run.objections.push(...input.pendingObjections ?? []);
    await run.claims?.acquire([...claimKeys({placeIds:input.placeIds,actorIds,entityIds:input.changedEntities}),
      ...[...input.promiseFilings ?? [],...run.filings.values()].flatMap(f=>claimKeys(filingFootprint(f)))]);
  }
  const before=recovery?.checkpoint?.input.preDraftCheckpoint ?? (run && await checkpoint(sql,{worldId,branchId},host.multiplex.id,run.client));
  if (before) run?.audit?.("run.checkpoint","Saved the pre-draft checkpoint.",{stage:"pre_draft",seats:Object.keys(before.seats).length});
  const barrier = await runPhaseA0Barrier(sql,{...input,actorIds},host.multiplex.id,host.blueprintExecutor,
    recovery?.checkpoint?.input.predecessor ?? host.admissionHead);
  expectedHeadSeq=barrier.head.headSeq;
  const preTurnStateSeq = recovery?.checkpoint?.input.preTurnStateSeq ?? expectedHeadSeq;
  if (!recovery && expectedHeadSeq!==input.expectedHeadSeq && host.refreshScene)
    input={...input,...await host.refreshScene(expectedHeadSeq)};
  const { clock, realityId, rate, sessionId } = barrier.head;
  if (host.multiplex.id !== sessionId) throw problem("seat_forbidden", 403);
  const parsedInput = parseFiveChannelInput(input.rawInput, input.channels, input.oocMode,
    input.newestInputMode ?? (barrier.head.storySource === "replies" || await directiveDefault(sql,{worldId,branchId}) ? "directive" : "normal"));
  const parsed = parsedInput.newestInputMode==="directive" && !parsedInput.directive && !input.rawInput?.trim()
    ? {...parsedInput,directive:parsedInput.channels.proseGuidance} : parsedInput;
  const self = input.lineActorId && await getTier3Self(sql, { ...input, actorId: input.lineActorId });
  let workflow = routeTurn(input, parsed, !!self && self.castLineTrusted && (self.seatTier === "principal" || self.seatTier === "supporting"));
  let ruling = workflow === "ruling";
  const delta = ruling ? 0 : (input.advanceMs ?? 0) * rate;
  if (!Number.isFinite(delta) || delta < 0) throw problem("schema_invalid");
  if (recovery && (recovery.turnSeq !== barrier.head.lastTurnSeq + 1 || recovery.checkpoint?.priorTake !== barrier.head.lastTurnActiveTake ||
    recovery.checkpoint?.startClock !== clock)) throw problem("head_seq_conflict",409);
  const ref = { worldId, branchId, turnSeq: barrier.head.lastTurnSeq + 1, takeId: recovery?.takeId ?? host.progress?.takeId ?? crypto.randomUUID() };
  const { turnSeq, takeId } = ref;
  const seed = recovery ? BigInt(recovery.seed) : deriveDeterministicSeed(branchId, turnSeq, realityId);
  const calls: Data[] = recovery?.checkpoint?.calls ?? [];
  const lived=new Map<string,number>();
  let skipPreviewSeq:number|undefined;
  let priorEntries:EntryPoints={};
  const previous = new Map<string, readonly PromptZoneBreakdown[]>();
  if (barrier.head.lastTurnActiveTake) {
    const [prior] = await sql`SELECT provenance->'calls' AS calls,beat_actor_entry_points FROM rpe_v5.rpe_chronicle_take
      WHERE world_id=${worldId} AND branch_id=${barrier.head.lastTurnBranchId} AND turn_seq=${barrier.head.lastTurnSeq}
        AND take_id=${barrier.head.lastTurnActiveTake} LIMIT 1`;
    for (const call of prior?.calls ?? []) if (call.breakdown) previous.set(call.seatId,call.breakdown);
    priorEntries=Object.entries(prior?.beat_actor_entry_points ?? {}).sort(([a],[b])=>Number(b)-Number(a))[0]?.[1] as EntryPoints ?? {};
  }
  const resources=await material(sql,{...input,actorIds},barrier.head,host.guidanceRoot);
  const savedFaults=recovery?.outcomes.turnFaults as BlueprintBudgetFault[]|undefined;
  const turnFaults:BlueprintBudgetFault[]=[...savedFaults ?? [],...barrier.turnFaults];
  const players:PlayerInput[]=input.players ?? (input.playerParts?.length && input.actorIds?.length===1 && parsed.newestInputMode==="normal" ?
    [{seatId:input.actorIds[0],channels:parsed.channels,placeId:input.placeIds?.[0]}] : []);
  if (players.length===1 && input.rawInput)
    players[0]={...players[0],quotedSpeech:quotedSpeech(input.rawInput,players[0].channels)};
  const plan: Deliberation = { ...ref, workflow, company:recovery?.checkpoint?.input.savedPlan,players,cast:[],active:[],places:input.placeIds ?? [],parts:input.playerParts ?? [],
    consulted:new Set(),castResults:recovery?.checkpoint?.castResults ?? [],alerts:new Map(),
    entries:{...priorEntries,...recovery?.checkpoint?.entries},callPayloads:{},realityId,stateSeq:expectedHeadSeq,
    focalizer:input.sceneFocalizerActorId,
    directPassThroughSeatId:input.directPassThroughSeatId,outline: input.outline, lineActorId: input.lineActorId,
    startClock: clock, endClock: clock + delta, recovery,
    outcomes: recovery?.outcomes ?? {},turnFaults,guidanceFor:resources.fragments,competenceFor:resources.competence,
    recordExternal(call) { calls.push(call); },
    preparePrompt(seatId, input, options) {
      // Only the bound character receives that person's subjective clock.
      // Keep the changing value out of the session-stable voice and lore.
      const elapsed=input.seatId && "tier3Self" in input.identity ? lived.get(input.seatId) : undefined;
      const tier1Slots=elapsed===undefined ? input.tier1Slots :
        [...input.tier1Slots,JSON.stringify({livedElapsedMs:elapsed})];
      const prompt = compileSeatPrompt({...input,tier1Slots,guidanceFragments:[...input.guidanceFragments,...resources.fragments.zoned(seatId)],
        competence:resources.competence(seatId) ?? input.competence},options,previous.get(seatId));
      return { prompt, async recordUsage(usage) {
        const snapshot = await recordSeatPrompt(host.context.telemetry,sessionId,seatId,prompt,usage.cacheHitRatio);
        calls.push({ ...snapshot, ...usage });
      } };
    },
    prefix: input.prefillPrefix, inputFor: (role, aligned) => ({...inputForSeat(parsed, role, aligned),
      ...targetedReplySeatId && (role==="Author" || role==="Stage Director") && {targetedReplySeatId,targetedReplySeatName}}) };
  const artifactId = "reply-" + takeId;
  let answer: { answer: string; canon?: Data } | undefined;
  let draft: Awaited<ReturnType<typeof composeDraft>> | undefined;
  const completed = recovery?.checkpoint?.beats ?? [];
  const interrupt = async (cause: unknown): Promise<never> => {
    const fault = cause as (Partial<Interruption> & {reported?:boolean;details?:{preservedRequestId?:string}}) | undefined;
    const preservedRequestId=fault?.preservedRequestId ?? fault?.details?.preservedRequestId;
    await recordInterruptedTurn(host, { ...ref, artifactId, seed: String(seed), outcomes: plan.outcomes,
      checkpoint: { input: { ...input,expectedHeadSeq,preTurnStateSeq,preDraftCheckpoint:before,savedPlan:plan.company,
          pendingFilings:run && [...run.filings.values()],pendingObjections:run?.objections,predecessor:predecessor(barrier.head),
          lineActorId:plan.lineActorId,changedEntities:[...new Set([...input.changedEntities ?? [],...barrier.waypoints])], workflowOverride: workflow }, beats: completed, calls,
        castResults:plan.castResults,entries:plan.entries,
        priorTake: barrier.head.lastTurnActiveTake, startClock: clock, lockedRevision: draft?.artifact.revision },
      ...(preservedRequestId && { preservedRequestId }),
      ...(fault?.seatFault && { seatFault: fault.seatFault }) },fault?.reported);
    throw Object.assign(cause instanceof Error ? cause : new Error(String(cause)), { artifactId, turnSeq, takeId, seed: String(seed) });
  };
  let alerted=new Map<string,string|undefined>();
  try {
    if (run) run.armed=input.holdAtOutline ?? run.armed;
    if (!ruling) {
      plan.cast=await roster(sql,ref,plan.places,[...actorIds,...plan.parts.flatMap(b=>b.witnesses?.map(w=>w.actorId) ?? []),
        ...input.cast?.map(c=>c.entityId) ?? [],
        ...plan.focalizer ? [plan.focalizer] : []]);
      const castIds=plan.cast.map(p=>p.entityId);
      if (castIds.length) {
        const seats=await sql`WITH ${lineage(sql,{...ref,asOfStateSeq:plan.stateSeq})}
          SELECT actor,coalesce(s.lived_elapsed_ms,0) elapsed FROM unnest(${castIds}::text[]) actor
          LEFT JOIN LATERAL (${seatRow(sql,sql`actor`)}) s ON true LIMIT ${castIds.length}`;
        for (const row of seats) lived.set(row.actor,Number(row.elapsed));
      }
      for (const seat of plan.cast) if (players.some(p=>p.seatId===seat.entityId)) {
        seat.human=true;
        seat.role="understudy";
      }
      for (const seat of plan.cast) if (seat.human && seat.mode==="spirit") {
        const player=players.find(p=>p.seatId===seat.entityId);
        if ((player || seat.entityId===plan.lineActorId) && !playerIntent(player).trim()) violation();
      }
    }
    if (lockedWorkflow()) {
      if (!ruling) alerted=await preDraft(sql,plan,host);
      await host.prepareCompany?.(plan);
      workflow=plan.workflow;
      // A speaker chosen by Author was unknown at the admission barrier.
      if (workflow==="line" && plan.lineActorId && !input.lineActorId) {
        const speaker=plan.cast.find(p=>p.entityId===plan.lineActorId);
        if (speaker?.human && speaker.mode==="spirit" &&
          !playerIntent(players.find(p=>p.seatId===speaker.entityId)).trim()) violation();
        await run?.claims?.acquire(claimKeys({actorIds:[plan.lineActorId]}));
      }
      ruling=workflow==="ruling";
      if (ruling) plan.endClock=clock;
    }
  } catch (cause) {return interrupt(cause);}
  function lockedWorkflow() {return recovery?.checkpoint?.lockedRevision===undefined;}
  if (ruling) {
    if (!host.ruling) throw problem("missing_ruling_seat");
    const rulingResult:{answer:string;canon?:Data} = plan.company?.answer ? {answer:plan.company.answer}:await host.ruling(parsed.channels.ooc ?? input.rawInput ?? "",plan);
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
        const applied=await sql.begin(async tx=>{
          const now=await lockBranch(tx,ref);
          checkPredecessor(now,barrier.head);
          return cascade(tx,{...ref,realityId,actorSeat:"GM",clockMs:clock,seed,expectedHeadSeq:now.headSeq,
            events,entityIds:resources.entityIds,signal:host.context.abortSignal},host.blueprintExecutor,resources.mounts);
        });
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
          sovereignty:barrier.head.sovereigntyProfile,guidanceFragments:plan.guidanceFor("Author"),channels:plan.inputFor("Author")}),plan)).answer;
      }
      await host.beforeEvent?.(plan);
    }

    if (workflow==="skip") {
      const saved=plan.outcomes.skipTrial as {throughClockMs:number}|undefined;
      const target=Math.min(clock+delta,plan.endClock);
      const preview=await sql.begin(async tx=>{
        const now=await lockBranch(tx,ref);
        checkPredecessor(now,barrier.head);
        const cut=await readCut(tx,{...ref,realityId});
        return previewTimeSkip(tx,cut,clock,target,{executor:host.blueprintExecutor,signal:host.context.abortSignal});
      }).catch(interrupt);
      skipPreviewSeq=preview.asOfStateSeq;
      if (saved && saved.throughClockMs>preview.throughClockMs) throw problem("head_seq_conflict",409);
      plan.endClock=saved?.throughClockMs ?? preview.throughClockMs;
      if (!saved) {
        if (!host.skip) throw problem("missing_skip_pass");
        Object.assign(plan.outcomes,await host.skip(plan).catch(interrupt));
      }
      const trial=plan.outcomes.skipTrial as {throughClockMs:number;remainingMs:number}|undefined;
      plan.endClock=Math.min(plan.endClock,trial?.throughClockMs ?? target,preview.throughClockMs);
      if (trial) plan.outcomes.skipTrial={...trial,throughClockMs:plan.endClock,remainingMs:target-plan.endClock};
    }
    if (!recovery && host.resolve) Object.assign(plan.outcomes, await host.resolve(new Xoshiro128StarStar(seed), plan));
    const lockedRevision = recovery?.checkpoint?.lockedRevision;
    try {
      plan.stateSeq=expectedHeadSeq;
      if (input.placeIds?.length) plan.places=input.placeIds;
      const cast=[...plan.cast,...(input.cast ?? []).filter(s=>!plan.cast.some(p=>p.entityId===s.entityId))];
      const beats = lockedRevision === undefined ? await host.play(plan) : [];
      draft = await composeDraft(host, artifactId, beats, { workflow, cast, completed, recovering: !!recovery, lockedRevision,
        validSeatIds:new Set(cast.map(p=>p.entityId)),
        async publish(beat,index) {
          await sql.begin(async tx=>{
            const current=await lockBranch(tx,ref);
            checkPredecessor(current,barrier.head);
            await run?.claims?.assertOwned(tx);
            host.context.abortSignal?.throwIfAborted();
            await persistMovement(tx,ref,beat,index,plan.endClock,realityId,beat.speakerSpans);
          });
        },
        async finalize(beat,index,original) {
          const submitted=plan.parts.includes(original) ? original : undefined;
          beat.sceneFocalizerActorId??=plan.focalizer;
          beat.placeId??=run?.scenePlaceId ?? plan.places[0];
          beat.entryPoints??={...plan.entries};
          const source=submitted && sanitizeProseAndExtractSpeakers(submitted.prose,cast).proseLiteral;
          if (submitted && (index===0 && input.prefillPrefix ?
            sanitizeProseAndExtractSpeakers(input.prefillPrefix,cast).proseLiteral+source:source)!==beat.prose) violation();
          if (!submitted) {
            if (workflow==="line" && plan.lineActorId) {
              plan.consulted.add(plan.lineActorId);
              if (!beat.speakerSpans?.length) beat.speakerSpans=[{speakerEntityId:plan.lineActorId,start:0,end:beat.prose.length}];
            }
            await host.project?.(beat,plan);
          }
          if (!submitted && index===plan.parts.length) {
            const receipts=attributedMutations(plan.outcomes.receipts);
            if (receipts.length) beat.mutations=[...beat.mutations ?? [],...receipts.filter(m=>plan.cast.some(s=>s.entityId===m.actorId))];
          }
          await run?.claims?.acquire(claimKeys({entityIds:beat.entityIds,placeIds:beat.placeId?[beat.placeId]:[],
            actorIds:beat.speakerSpans?.map(s=>s.speakerEntityId)}));
          if (!submitted) await run?.checkMandates(beat,plan.cast);
          agency(beat,plan.cast,players,plan.consulted,submitted && {...submitted,prose:beat.prose},run?.approved);
          if (!submitted) {
            // Mind output is private to that player. Never put it in a bid
            // visible to another seat or in the public sensory projection.
            for (const result of plan.castResults) if (result.mind && result.placeId===beat.placeId) {
              const actorId=result.actor.slice(10);
              if (completed.some((b,i)=>i!==index && b.prose.includes("[[thought:"+actorId+"]]"))) continue;
              const text=[result.mind.interiorThought,result.mind.sensoryReaction].filter(Boolean).join("\n");
              if (!text) continue;
              beat.prose+="[[thought:"+actorId+"]]"+literalBrackets(text)+"[[/thought]]";
              beat.inferredByUnderstudy=true;
              beat.playedBy="understudy";
            }
          }
        },
        pacing: input.pacingPolicy, prefix: input.prefillPrefix, verifyLine: host.verifyLine,
        lineSeat: plan.lineActorId && "character:" + plan.lineActorId });
    } catch (cause) {
      return interrupt(cause);
    }
  }
  if (run && lockedWorkflow()) await run.fence().catch(interrupt);
  await run?.claims?.acquire(claimKeys({placeIds:plan.places,actorIds:plan.company?.cast,
    entityIds:draft?.beats.flatMap(b=>b.entityIds ?? [])})).catch(interrupt);
  const release=run && await checkpoint(sql,ref,sessionId,run.client).catch(interrupt);
  if (release) run?.audit?.("run.checkpoint","Saved the pre-release checkpoint.",{stage:"pre_release",seats:Object.keys(release.seats).length});
  const filings=[...input.promiseFilings ?? [],...run?.filings.values() ?? []]
    .filter(f=>!run?.atCutoff || f.beatIndex<=run.cutoffAfterBeatIndex!);
  const changed = [...new Set([...barrier.waypoints,...(input.changedEntities ?? []),
    ...draft?.beats.flatMap(b => b.entityIds ?? []) ?? [],...filings.flatMap(f=>filingFootprint(f).entityIds)])];
  const situations = [...new Set([input.situation ?? "new", workflow])];

  const committedHead=await sql.begin(async tx => {
    host.context.abortSignal?.throwIfAborted();
    // B1/B2 may have committed disjoint state since intake. Only the
    // literary predecessor and its active take authorize this release.
    const now = await lockBranch(tx, ref);
    await run?.claims?.assertOwned(tx);
    checkPredecessor(now,barrier.head);
    if (now.rate!==rate) throw problem("head_seq_conflict",409);
    if (skipPreviewSeq!==undefined && skipPreviewSeq!==now.headSeq && plan.endClock>clock) {
      // A concurrent, disjoint release is legal unless it introduced an
      // earlier stop. Never publish a locked draft across a new hinge.
      const cut=await readCut(tx,{...ref,realityId});
      const preview=await previewTimeSkip(tx,cut,clock,plan.endClock,{
        executor:host.blueprintExecutor,signal:host.context.abortSignal,
      });
      if (preview.throughClockMs<plan.endClock) throw problem("head_seq_conflict",409);
    }
    if (input.tableRound) await advanceRound(tx,ref,input.tableRound);
    const updated = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=head_seq+1,head_turn_seq=head_turn_seq+1,updated_at=${Date.now()}
      WHERE world_id=${worldId} AND branch_id=${branchId} AND head_seq=${now.headSeq}
        AND head_turn_seq=${turnSeq-1} RETURNING head_seq`;
    if (!updated.count) throw problem("head_seq_conflict", 409);
    const stateSeq = Number(updated[0].head_seq);
    const channels={...parsed.channels};
    if (parsed.newestInputMode==="directive" && !channels.proseGuidance?.trim()) {
      if (parsed.directive) channels.proseGuidance=parsed.directive;
      delete channels.action;
      delete channels.speech;
    }
    const playerChannels={...channels,oocMode:ruling ? "pure_ruling" : parsed.oocMode ?? input.oocMode,
      newestInputMode:parsed.newestInputMode,authorSeatId:input.authorSeatId,authorKind:input.authorKind,
      targetedReplySeatId,targetedReplySeatName};
    await tx`INSERT INTO rpe_v5.rpe_chronicle_turn(world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,
      committed_state_seq,prior_committed_state_seq,player_input_raw,player_channels,phase_b1_status,phase_b2_status,created_at,exclude_player_input,exclude_ai_reply,send_time_leave_out,path_epoch)
      VALUES(${worldId},${branchId},${turnSeq},${takeId},${workflow},${situations},${stateSeq},${now.lastCommittedStateSeq},${input.rawInput ?? null},
        ${json(tx,playerChannels)},${ruling?"settled":"pending"},${ruling?"settled":"pending"},${Date.now()},
        ${!!input.leaveOut},false,${!!input.leaveOut},${run?.pathEpoch ?? 1})`;
    await insertTake(tx, ref, "initial", String(seed), preTurnStateSeq, { stateSeq, realityId, startClock: clock, endClock: plan.endClock,
      outcomes: plan.outcomes,turnFaults, calls, callPayloads:plan.callPayloads,tableSeats:input.tableRound ? players : undefined,
      playerSeatId:!input.tableRound && players.length===1 ? players[0].seatId : undefined,
      beatActorEntryPoints:Object.fromEntries((draft?.beats ?? []).map((beat,i)=>[i,beat.entryPoints ?? {}])), schedules: ruling ? [] : input.schedules, changedEntities: changed,
      artifactId: draft?.artifact.id, outlineId: plan.outlineId, rulingAnswer: answer?.answer });
    if (run) await tx`UPDATE rpe_v5.rpe_chronicle_take SET path_epoch=${run.pathEpoch},
      pre_draft_checkpoint_jsonb=${json(tx,before)},pre_release_checkpoint_jsonb=${json(tx,release)}
      WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${takeId}`;
    if (answer?.canon) await receipt(tx, ref, { kind: "ruling", actor: host.author, clock, realityId,
      summary: answer.answer, after: answer.canon });
    if (!ruling) {
      if (Object.keys(plan.outcomes).length) await receipt(tx, ref, { kind: "outcome", actor: host.author, clock,
        realityId, summary: workflow, after: plan.outcomes });
      for (const [index, b] of draft!.beats.entries()) {
        const sensoryIds = await storeBeat(tx, ref, b, index, plan.endClock, realityId, b.speakerSpans);
        for (const [i,w] of (b.witnesses ?? []).entries()) if (plan.parts.length>index && alerted.has(w.actorId))
          await tx`UPDATE rpe_v5.rpe_cast_sensory_inbox SET encoding_state='alerted_mid_scene',
            tripped_stake_telemetry=${alerted.get(w.actorId) ?? null} WHERE sensory_id=${sensoryIds[i]}`;
      }
      const master = now.sovereigntyProfile?.master ?? 0.5;
      const pole = master <= 0.33 ? "cold_entropy" : master >= 0.67 ? "story_defined" : "plausible_drama";
      for (const [idx, item] of (input.promises ?? []).entries()) {
        const promiseReceiptId=await receipt(tx, ref, { kind: "promise", actor: host.clerk, clock: plan.endClock,
          realityId, summary: item.summary, placeId: item.placeId, entityIds: item.entityIds, after: item.delivery });
        await filePromise(tx, ref, {
          promiseId: "p-" + takeId + "-" + idx,
          kind: "entity_detail",
          publicTitle: item.summary,
          beatIndex: 0,
          canonicalTargetId: item.placeId ?? item.entityIds[0],
          witnessSeatIds: item.entityIds,
          sovereigntyPole: pole,
          spec: { promiseReceiptId, preReleasePlan: item.delivery as Record<string, unknown> },
        });
      }
      for (const filing of filings) {
        const index=run && "actorSeat" in filing && filing.beatIndex>0 ? plan.parts.length+filing.beatIndex-1 : filing.beatIndex;
        const beat=draft!.beats[index];
        if (!beat) throw Object.assign(problem("invalid_promise"),{message:"beatIndex is outside the released outline",details:{field:"beatIndex"}});
        await commitFiling(tx,ref,{...filing,beatIndex:index},pole,realityId,plan.endClock,beat);
      }
      if (run?.unplayedNote) {
        const path="layer-4/unplayed-horizon-"+turnSeq+".md",body=run.unplayedNote;
        await tx`INSERT INTO rpe_v5.rpe_workspace_artifact(world_id,branch_id,scope_kind,rel_path,state_seq,owner_seat_id,
          visibility,content_inline,byte_size,content_sha256,metadata_jsonb,updated_at)
          VALUES(${worldId},${branchId},'window_desk',${path},${stateSeq},'lead','company',${body},
            ${Buffer.byteLength(body)},${new Bun.CryptoHasher("sha256").update(body).digest("hex")},
            ${json(tx,{windowName:"author-notebook",partName:path,turnSeq,takeId})},${Date.now()})`;
      }
      await setClock(tx, ref, realityId, plan.endClock);
      if (plan.endClock>clock) {
        const cut=await readCut(tx,{...ref,realityId});
        await accrueLivedTime(tx,cut,Math.round(plan.endClock-clock));
      }
    }
    await recordSideEffects(tx, input, ref, stateSeq);
    host.context.abortSignal?.throwIfAborted();
    return stateSeq;
  }).catch(error => {
    // Pi's release and the world transaction have separate commit points. A
    // failed world write must retry the same locked draft without playing it again.
    if (draft) return interrupt(error);
    throw error;
  });
  host.progress?.onCommitted?.();
  run?.commit();
  await run?.claims?.yield("released");
  host.postRelease?.(plan,draft?.beats ?? []);
  if (!ruling) await stageSettlement(host, ref);
  return { ...ref, headSeq: committedHead, alerted:alerted.size, workflow, situations, artifact: draft?.artifact, answer: answer?.answer,
    beats: draft?.beats ?? [], worldClockMs: plan.endClock, prngSeed: String(seed), outcomes: plan.outcomes,turnFaults, barrier };
}

export type { DraftHost } from "./draft";
export { drainSettlement } from "./draft";
export type { BranchRef, TurnRef, TakeRef, Beat, Witness, Schedule, Data } from "./store";

export { createRphTurnHost, type RphHostOptions, type RphTurnHost } from "../company/orchestrator";
