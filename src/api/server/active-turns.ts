// CORE §6.1 and API §§3, 12.1. One daemon owns each live turn until its
// work and cancellation have drained. Only idle recovery records are evictable.
import { ROOT_CONVERSATION_ID, type TaskGraph } from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT, formatChordError, type RphDaemonHandle } from "rp-harness";
import { flightLog, type FlightLogArea, type FlightLogFields, type FlightLogLevel, type FlightLogger } from "../../kernel/log";
import { BoundedLru } from "../../supervisor";
import { openManagedSessionClient } from "../../pipeline/company/orchestrator";
import { humanizeToolName, type SeatProgress, type TurnProgress } from "../../pipeline/phase-a/progress";
import type { ReplyDraftPart } from "../../pipeline/phase-a/draft";
import { lockBranch, storedBeats } from "../../pipeline/phase-a/store";
import { ApiFault, conflict, denied, ref, type Context } from "./wire";
import type { TurnSubmission } from "./history";

export { humanizeToolName };
export type { FlightLogArea, FlightLogFields, FlightLogLevel, FlightLogger };

export type ActiveTurnPhase = "a0" | "cast" | "narrator" | "b1" | "b2" | "stopping";
export type ActiveTurnStatus = "running" | "stopping" | "aborted" | "faulted";
export type ActiveTurnSeatKind = "character" | "narrator" | "referee" | "gm" | "author" | "other";
export type ActiveTurnSeatStatus = "waiting" | "thinking" | "ready" | "writing" | "faulted";

export interface ActiveTurnSeatSnapshot {
  readonly seatId: string;
  readonly displayName: string;
  readonly kind: ActiveTurnSeatKind;
  readonly status: ActiveTurnSeatStatus;
  readonly role?: string;
  readonly placeName?: string;
  readonly connectionName?: string;
  readonly modelId?: string;
  readonly effort?: string;
  readonly currentTool?: string;
  readonly currentToolLabel?: string;
  readonly toolCount?: number;
  readonly elapsedMs?: number;
  readonly thinkingPreview?: string;
  readonly errorSummary?: string;
}

export interface ActiveTurnActivityEvent {
  readonly atMs: number;
  readonly seatId?: string;
  readonly displayName?: string;
  readonly kind: "phase" | "seat_start" | "tool" | "seat_done" | "beat" | "fault" | "abort";
  readonly summary: string;
}

export interface ActiveTurnSnapshot {
  readonly provisionalAuthorReview?:boolean;
  readonly turnSeq: number;
  readonly takeId: string;
  readonly status: ActiveTurnStatus;
  readonly workflowLabel: string;
  readonly phase: ActiveTurnPhase;
  readonly phaseLabel: string;
  readonly startedAtMs: number;
  readonly elapsedMs: number;
  readonly lastEventAtMs: number;
  readonly canStop: boolean;
  readonly completedBeats: readonly {
    readonly beatIndex: number;
    readonly partName: string;
    readonly proseLiteral: string;
    readonly artifacts: readonly import("../../pipeline/prose").DiegeticArtifact[];
    readonly speakerSpans: readonly { speakerEntityId: string; start: number; end: number; source?:"tag"|"clause"|"alternation"|"sole"; speakerName?: string; speakerColor?: string }[];
  }[];
  readonly seats: readonly ActiveTurnSeatSnapshot[];
  readonly activity?: readonly ActiveTurnActivityEvent[];
}

export type TurnRecoveryFaultKind = "auth" | "refusal" | "gateway" | "stall" | "acp" | "stopped";
export interface TurnRecoverySnapshot {
  readonly turnSeq: number;
  readonly artifactId?: string;
  readonly faultKind: TurnRecoveryFaultKind;
  readonly headline: string;
  readonly detail: string;
  readonly technicalDetail?: string;
  readonly seatId?: string;
  readonly seatDisplayName?: string;
  readonly role?: string;
  readonly connectionId?: string;
  readonly connectionName?: string;
  readonly modelId?: string;
  readonly restorableDraft?: string;
  readonly refused?: boolean;
  readonly preservedRequestId?: string;
  readonly fallbackAvailable?: boolean;
  readonly fallbackConnectionId?: string;
  readonly atMs: number;
}

export const workflowLabels={
  scene:"Writing scene",line:"Direct line",ruling:"Answering ruling",another_telling:"Another telling",
  afresh:"Replaying afresh",revise:"Revising beat",continue:"Continuing",
};
export const phases={
  a0:"Setting the scene",cast:"Characters reacting",narrator:"Writing the scene",
  b1:"Updating the world",b2:"Settling memories",stopping:"Stopping turn",
};
type Workflow=keyof typeof workflowLabels;
interface TurnIdentity {
  turnSeq:number;
  takeId:string;
  headSeq:number;
  sessionId:string;
  workflowKind:Workflow;
  lastSubmission:TurnSubmission;
  restorableDraft?:string;
}
interface LiveSeat extends SeatProgress {
  kind:ActiveTurnSeatKind;
  status:ActiveTurnSeatStatus;
  startedAtMs?:number;
  finishedAtMs?:number;
  toolCount:number;
  currentTool?:string;
  thinkingPreview?:string;
  errorSummary?:string;
}
export interface ActiveTurnState extends TurnIdentity {
  startEventSeq?:number;
  literaryRelease:PromiseWithResolvers<boolean>;
  supersededFrom?:number;
  workflowLabel:string;
  status:ActiveTurnStatus;
  phase:ActiveTurnPhase;
  beat?:number;
  committed:boolean;
  company?:import("../../pipeline/company").CompanyRun;
  startedAtMs:number;
  lastEventAtMs:number;
  controller:AbortController;
  seats:Map<string,LiveSeat>;
  completedBeats:ReplyDraftPart[];
  activity:ActiveTurnActivityEvent[];
  conversations:Set<number>;
  tasks?:()=>TaskGraph;
  failedSeat?:SeatProgress;
  seatFailure?:unknown;
  promise:Promise<unknown>;
}
export interface Recovery {
  snapshot:TurnRecoverySnapshot;
  lastSubmission?:TurnSubmission;
  workflowKind?:Workflow;
  takeId?:string;
}
interface RewriteIntake extends Disposable {
  from:number;
  drained:Promise<void>;
}
class BranchTurnRegistry {
  // Direct review owns a separate Chord handle and may outlive B1/B2.
  readonly horizons=new Map<string,Map<Promise<void>,ActiveTurnState>>();
  trackHorizon(b:string,turn:ActiveTurnState,work:Promise<void>) {
    const group=this.horizons.get(b) ?? new Map<Promise<void>,ActiveTurnState>();
    this.horizons.set(b,group);
    group.set(work,turn);
    const finished=()=>{
      group.delete(work);
      if (!group.size) this.horizons.delete(b);
    };
    void work.then(finished,finished);
  }
  // branchId is the world-qualified branch key. Late settling events may
  // belong to an older run, so they can only advance this watermark.
  readonly lastHeadEventSeq=new Map<string,number>();
  observeHead(branchId:string,seq?:number) {
    const before=this.lastHeadEventSeq.get(branchId) ?? 0;
    if (seq===undefined || !Number.isSafeInteger(seq) || seq<=before) return before;
    this.lastHeadEventSeq.set(branchId,seq);
    return seq;
  }
  // These holds are owned by outstanding calls only, never a history cache.
  readonly settling=new Map<string,Map<string,ActiveTurnState>>();
  readonly active=new Map<string,ActiveTurnState>();
  readonly exclusive=new Set<string>();
  readonly stops=new Map<string,{turnSeq:number;turn?:ActiveTurnState;done:Promise<unknown>}>();
  readonly handBacks=new Map<string,{digest:string;done:Promise<unknown>}>();
  readonly recovery=new BoundedLru<string,Recovery>({maxEntries:256,maxBytes:16*1024*1024});
  readonly rewrites=new Map<string,RewriteIntake>();
  requireIdle(b:string,intake?:RewriteIntake) {
    if (this.active.has(b) || this.stops.has(b) || this.exclusive.has(b) || this.rewrites.get(b)!==intake)
      throw new ApiFault("head_seq_conflict","A turn is already running on this branch.");
  }
  supersededTurnSeq(b:string):number|undefined {
    return this.rewrites.get(b)?.from ?? this.active.get(b)?.supersededFrom;
  }
  // CORE §6.2, UX §5.1. Reserve the branch synchronously through admission.
  // A second request must not see an empty settlement group and race ahead.
  beginRewrite(c:Context,turnSeq:number):RewriteIntake {
    const {b}=c;
    this.requireIdle(b);
    const pending=new Set(this.settling.get(b)?.values());
    for (const turn of this.horizons.get(b)?.values() ?? []) pending.add(turn);
    let from=turnSeq;
    for (const turn of pending) from=Math.min(from,turn.turnSeq);
    const intake:RewriteIntake={from,drained:Promise.resolve().then(()=>drainSettlementTurns(c,pending)),
      [Symbol.dispose]:()=>{
        this.rewrites.delete(b);
        if (!this.active.has(b)) c.owner!.notifyBranch?.(b);
      }};
    this.rewrites.set(b,intake);
    this.settling.delete(b);
    for (const turn of pending) {
      turn.status="stopping";
      turn.controller.abort(new Error("Settlement superseded by a story change"));
    }
    c.owner!.notifyBranch?.(b);
    return intake;
  }
  activity(b:string) {
    const turn=this.active.get(b);
    return {working:!!turn,activeTurnSeq:turn?.turnSeq ?? null,phase:turn?.phase ?? null,
      updatedAtMs:turn?.lastEventAtMs ?? this.recovery.get(b)?.snapshot.atMs ?? Date.now()};
  }
}
const registries=new WeakMap<RphDaemonHandle,BranchTurnRegistry>();
export function turnsFor(daemon:RphDaemonHandle) {
  let registry=registries.get(daemon);
  if (!registry) registries.set(daemon,registry=new BranchTurnRegistry());
  return registry;
}
// API §13.1. Pin the exact run before crossing to the branch actor. A
// queued request cannot cancel the next turn, even following a re-take.
export function bindHandBack(c:Context) {
  const registry=turnsFor(c.owner!.daemon),turn=registry.active.get(c.b) ??
    [...registry.settling.get(c.b)?.values() ?? []].at(-1);
  const run=turn?.company,owner=c.viewer.authenticated && c.viewer.principalKind==="owner";
  return async(result:unknown)=>{
    const {turnSeq,takeId,sessionId,opId,peek}=result as Partial<TurnIdentity> & {opId?:string;peek?:string};
    if (!owner && (peek==="true" || !c.viewer.authenticated || c.viewer.principalKind!=="seat_player" || !c.viewer.seatId)) denied();
    const digest=createHash("sha256").update(JSON.stringify([sessionId,turnSeq,takeId,peek==="true",
      c.viewer.principalKind,c.viewer.grantId,c.viewer.seatId,c.viewer.veilPolicy])).digest("hex");
    const stale={ok:false,opId,state:"stale_target",cutoffAfterBeatIndex:0,lastReleasedBeatIndex:0,composer:"refresh"};
    async function apply() {
      if (!turn && owner && turnSeq!==undefined && takeId) {
        // The settlement handle may already have drained by the time the
        // branch worker replies. Only acknowledge the exact committed take.
        const [released]=await c.sql`select count(*)::int n from
          (${storedBeats(c.sql,ref(c),turnSeq,takeId)}) z
          join rpe_v5.rpe_chronicle_turn t using(world_id,branch_id,turn_seq)
          where t.active_take_id=${takeId} and t.committed_state_seq is not null
            and z.part_name !~ '^player-(action|speech)-'`;
        if (released.n) return {ok:true,state:"already_released",opId,turnSeq,takeId,composer:"ready",
          cutoffAfterBeatIndex:released.n,lastReleasedBeatIndex:released.n};
      }
      if (!turn || !run || turn.company!==run || sessionId!==turn.sessionId ||
          turnSeq!==undefined && turnSeq!==turn.turnSeq || takeId!==undefined && takeId!==turn.takeId) return stale;
      const identity={opId,turnSeq:turn.turnSeq,takeId:turn.takeId,
        ...owner && (peek==="true" || c.viewer.veilPolicy==="open") && {runId:run.runId}};
      if (run.closed && !turn.committed && run.lastReleasedBeatIndex) await turn.literaryRelease.promise;
      if (turn.committed) return {...identity,ok:true,state:"already_released",composer:"ready",
        cutoffAfterBeatIndex:run.cutoffAfterBeatIndex ?? run.lastReleasedBeatIndex,lastReleasedBeatIndex:run.lastReleasedBeatIndex};
      if (turn!==registry.active.get(c.b) || turn.status!=="running" || registry.stops.has(c.b) && !run.atCutoff) return stale;
      try {
        const cutoff=await run.handBack();
        return {...identity,...cutoff,ok:true,state:"cutoff_applied",lastReleasedBeatIndex:run.lastReleasedBeatIndex,
          composer:turn.committed ? "ready" : run.atCutoff ? "releasing" : "finishing_beat"};
      } catch (error) {
        if (turn.controller.signal.aborted || (error as {code?:string})?.code==="target_changed" && !run.atCutoff) return stale;
        throw error;
      }
    }
    const allowed=owner || turn?.lastSubmission.kind==="send" && turn.lastSubmission.seatId===c.viewer.seatId;
    async function record() {
      const now=Date.now(),principal=c.viewer.principalKind;
      // The reservation survives a lost response. A retry may recover the
      // exact result after release, even if another turn now owns the branch.
      const inserted=allowed && await c.sql`insert into rpe_v5.rpe_command_idempotency
        (world_id,branch_id,op_id,op_kind,target_key,status,observed_rev_jsonb,created_at,updated_at)
        values(${c.w},${c.b},${opId!},'hand_back','Turn','needs_check',
          ${c.sql.json({digest,principal,runId:run?.runId ?? null})},${now},${now})
        on conflict do nothing returning op_id`;
      if (!inserted || !inserted.count) {
        const [prior]=await c.sql`select status,response_jsonb from rpe_v5.rpe_command_idempotency
          where world_id=${c.w} and branch_id=${c.b} and op_id=${opId!} and op_kind='hand_back'
          and observed_rev_jsonb->>'digest'=${digest} limit 1`;
        if (!allowed && !prior) denied();
        if (!prior || prior.status==="needs_check") conflict();
        return prior.response_jsonb;
      }
      const reply=await apply(),status=reply.ok ? "acted_on" : "rejected";
      await c.sql`update rpe_v5.rpe_command_idempotency set status=${status},
        response_jsonb=${JSON.stringify(reply)}::text::jsonb,updated_at=${Date.now()}
        where world_id=${c.w} and branch_id=${c.b} and op_id=${opId!} and op_kind='hand_back'
          and observed_rev_jsonb->>'digest'=${digest}`;
      c.owner?.flightLog?.info({...ref(c),area:"turn",event:"control.receipt",message:"Recorded hand back.",
        status,data:{opId,kind:"hand_back",state:reply.state,lastReleasedBeatIndex:reply.lastReleasedBeatIndex}});
      return reply;
    }
    if (!opId) return allowed ? apply() : denied();
    const key=JSON.stringify([c.b,opId]),pending=registry.handBacks.get(key);
    if (pending) return pending.digest===digest ? pending.done : conflict();
    const done=record().finally(()=>registry.handBacks.delete(key));
    registry.handBacks.set(key,{digest,done});
    return done;
  };
}

export async function drainTurns(daemon:RphDaemonHandle) {
  const {active,stops,settling,horizons,rewrites,handBacks}=turnsFor(daemon);
  await Promise.allSettled([...[...settling.values()].flatMap(group=>Array.from(group.values(),t=>t.promise)),
    ...Array.from(active.values(),t=>t.promise),...Array.from(stops.values(),s=>s.done),...Array.from(handBacks.values(),h=>h.done),
    ...Array.from(rewrites.values(),r=>r.drained)]);
  await Promise.allSettled([...horizons.values()].flatMap(group=>[...group.keys()]));
}

function faultOf(error:unknown,stopped=false) {
  const e=error as {status?:number;code?:string;message?:string;runFailureReason?:string;seatFault?:unknown;
    artifactId?:string;preservedRequestId?:string;details?:{preservedRequestId?:string;fallbackAvailable?:boolean;fallbackConnectionId?:string}};
  const text=[e?.status,e?.code,typeof error==="string" ? error:e?.message,e?.runFailureReason].join(" ");
  const status=/\b([45]\d\d)\b/.exec(text)?.[1];
  const kind:TurnRecoveryFaultKind=stopped || e?.runFailureReason==="aborted" || e?.message==="aborted" ? "stopped"
    : /provider_policy_refusal|policy.refusal|content.filter/i.test(text) ? "refusal"
    : e?.seatFault || /\bacp\b|connected app|local app/i.test(text) ? "acp"
    : /\b(401|403)\b|oauth|no_model|auth_required|auth_expired|unauthorized|sign[ -]?in|api[ _-]?key|invalid.grant|credentials?|missing.connection|connection.*(missing|not found)/i.test(text) ? "auth"
    : /\b(502|504|524)\b|gateway/i.test(text) && e?.code!=="seat_fault" ? "gateway":"stall";
  return {kind,status,e};
}

function recoveryFor(turn:ActiveTurnState,error:unknown,stopped=turn.controller.signal.aborted):TurnRecoverySnapshot {
  const {kind,status,e}=faultOf(turn.seatFailure ?? error,stopped);
  const seat=turn.failedSeat;
  const {turnSeq,restorableDraft}=turn;
  const fallbackConnectionId=e?.details?.fallbackConnectionId ?? seat?.fallbackConnectionId;
  const headline={
    auth:"Connection couldn't sign in",refusal:"Provider declined this call",gateway:"The server connection timed out",
    stall:seat ? seat.displayName+" stopped responding":"Turn paused before finishing",acp:"Local app disconnected",stopped:"Turn stopped",
  }[kind];
  const detail={
    auth:"The provider rejected sign-in. Check your connection or choose another model. Your draft is safe.",
    refusal:"The model provider declined this request under its own policy. Your draft and any finished beats are preserved.",
    gateway:"The gateway closed the connection before the reply finished. You can retry the turn.",
    stall:"The reply could not finish. You can retry or choose another model.",
    acp:"Reconnect the local app or choose another connection for this turn.",
    stopped:"Nothing was saved to the story. Your draft is ready below.",
  }[kind];
  // A draft or outline ID from a failed write is not necessarily a
  // resumable interruption. Only the journal writer attaches this identity.
  const interrupted=error as {artifactId?:string;takeId?:string;turnSeq?:number};
  const artifactId=interrupted?.takeId===turn.takeId && interrupted.turnSeq===turnSeq ? interrupted.artifactId :
    turn.lastSubmission.kind==="recover" && !turn.committed ? turn.lastSubmission.input.artifactId:undefined;
  const base={turnSeq,restorableDraft,atMs:Date.now(),artifactId,faultKind:kind,headline,detail};
  if (turn.committed) return {...base,detail:"The story was saved. Check pending updates before continuing."};
  if (kind==="stopped") return base;
  return {...base,seatId:seat?.seatId,seatDisplayName:seat?.displayName,role:seat?.role,
    connectionName:seat?.connectionName,modelId:seat?.modelId,connectionId:seat?.connectionId,
    technicalDetail:status && "HTTP "+status,
    ...(kind==="refusal" && {refused:true,preservedRequestId:e?.preservedRequestId ?? e?.details?.preservedRequestId,
      fallbackAvailable:e?.details?.fallbackAvailable ?? !!fallbackConnectionId,fallbackConnectionId})};
}

function update(c:Context,t:ActiveTurnState,event?:Omit<ActiveTurnActivityEvent,"atMs">) {
  t.lastEventAtMs=Date.now();
  if (t.company) turnsFor(c.owner!.daemon).observeHead(c.b,t.company.client.getSnapshot().headEventSeq);
  if (event) {
    t.activity.push({...event,atMs:t.lastEventAtMs});
    if (t.activity.length>20) t.activity.shift();
  }
  c.owner!.notifyBranch?.(c.b);
}
const fields=(c:Context,t:ActiveTurnState)=>({...ref(c),turnSeq:t.turnSeq,takeId:t.takeId,area:"turn" as const});
export function progress(c:Context,t:ActiveTurnState):TurnProgress {
  const log=c.owner!.flightLog ?? flightLog;
  const base=fields(c,t);
  const event=(kind:ActiveTurnActivityEvent["kind"],summary:string,s?:SeatProgress)=>
    update(c,t,{kind,summary,seatId:s?.seatId,displayName:s?.displayName});
  function get(info:SeatProgress) {
    const {seatId,role}=info;
    const kind=seatId.startsWith("character:") ? "character"
      : role==="narrator" || role==="gm" || role==="referee" || role==="author" ? role : "other";
    const seat:LiveSeat=t.seats.get(seatId) ?? {...info,kind,status:"waiting",toolCount:0};
    Object.assign(seat,info);
    t.seats.set(seatId,seat);
    return seat;
  }
  return {
    turnSeq:t.turnSeq,takeId:t.takeId,flightLog:log,
    onConversation(id) { t.conversations.add(id); },
    changed(){update(c,t);},
    onCompany(run){t.company=run;t.startEventSeq=run.client.getSnapshot().headEventSeq;update(c,t);},
    onSession(tasks) { t.tasks=tasks; },
    onReleasedPrefix(parts) {
      if (t.status!=="running") return;
      t.completedBeats=parts.map(p=>({...p,orderIndex:p.movementIndex ?? p.orderIndex}));
      update(c,t);
    },
    onCommitted() {
      if (t.committed) return;
      t.committed=true;
      t.literaryRelease.resolve(true);
      t.restorableDraft=undefined;
      const registry=turnsFor(c.owner!.daemon);
      if (registry.active.get(c.b)===t) registry.active.delete(c.b);
      const group=registry.settling.get(c.b) ?? new Map<string,ActiveTurnState>();
      group.set(t.takeId,t);
      registry.settling.set(c.b,group);
      log.info({...base,event:"run.released",data:{beatIndex:t.company?.lastReleasedBeatIndex,cutoffAfterBeatIndex:t.company?.cutoffAfterBeatIndex},message:"The story reply was saved."});
      update(c,t);
    },
    onPhase(phase,beat) {
      if (t.status!=="running") return;
      t.phase=phase;
      t.beat=beat;
      log.info({...base,event:"turn.phase",status:phase,message:phases[phase]});
      event("phase",phases[phase]);
    },
    onSeatQueued(info) {
      if (t.status!=="running") return;
      get(info);
      update(c,t);
    },
    onSeatStart(info) {
      if (t.status!=="running") return;
      const s=get(info);
      s.startedAtMs=Date.now();
      s.finishedAtMs=s.thinkingPreview=s.currentTool=undefined;
      s.status="thinking";
      event("seat_start",s.displayName+" started",s);
    },
    onSeatThinking(info,preview,writing) {
      if (t.status!=="running") return;
      const s=get(info);
      const next=writing ? "writing":"thinking";
      if (s.status===next && !preview && !s.currentTool) return;
      s.status=next;
      s.currentTool=undefined;
      if (preview) s.thinkingPreview=preview;
      update(c,t);
    },
    onSeatTool(info,tool) {
      if (t.status!=="running") return;
      const s=get(info);
      s.toolCount++;
      s.currentTool=tool;
      s.status="thinking";
      event("tool",humanizeToolName(tool),s);
    },
    onSeatDone(info) {
      if (t.status!=="running") return;
      const s=get(info);
      s.finishedAtMs=Date.now();
      s.status="ready";
      s.currentTool=undefined;
      event("seat_done",s.displayName+" finished",s);
    },
    onSeatFault(info,error) {
      if (t.status!=="running") return;
      const s=get(info);
      s.status="faulted";
      s.finishedAtMs=Date.now();
      t.failedSeat??=info;
      t.seatFailure??=error;
      s.errorSummary=recoveryFor(t,error).headline;
      event("fault",s.errorSummary,s);
    },
    onBeatReleased(part) {
      if (t.status!=="running") return;
      t.completedBeats.push({...part,orderIndex:part.movementIndex ?? part.orderIndex});
      event("beat","Beat "+(part.movementIndex ?? part.orderIndex+1)+" ready");
    },
    onSettledStage(stage) {
      log.info({...base,event:stage==="b1" ? "turn.b1_settled":"turn.b2_settled",message:stage==="b1" ? "World updated.":"Memories settled.",
        durationMs:Date.now()-t.startedAtMs});
      update(c,t);
    },
  };
}

export function startTurn(c:Context,identity:TurnIdentity,respondAsync:boolean|undefined,
  run:(context:Context,turn:ActiveTurnState)=>Promise<unknown>,intake?:RewriteIntake) {
  const {daemon,lifetimeSignal,flightLog:log=flightLog}=c.owner!;
  const registry=turnsFor(daemon);
  registry.requireIdle(c.b,intake);
  const controller=new AbortController(),now=Date.now();
  const signal=lifetimeSignal ? AbortSignal.any([lifetimeSignal,controller.signal]) : controller.signal;
  signal.throwIfAborted();
  const detached={...c,signal};
  const {turnSeq,takeId,headSeq,workflowKind}=identity;
  const promise=Promise.resolve().then(async()=>{
    const base=fields(detached,turn);
    try {
      signal.throwIfAborted();
      const value=await run(detached,turn);
      signal.throwIfAborted();
      const result=value as {settlement?:string;error?:unknown;detail?:unknown};
      const status=result?.settlement;
      if (status==="faulted") {
        const snapshot=recoveryFor(turn,new Error("settlement"));
        if (!registry.active.has(c.b)) registry.recovery.set(c.b,{snapshot,takeId,workflowKind});
        log.error({...base,event:"turn.fault",message:"The story was saved but settlement needs attention.",status,
          data:{error:formatChordError(result.error ?? result.detail ?? "settlement")}});
      } else log.info({...base,event:"turn.settled",message:"Turn finished.",durationMs:Date.now()-now,
        data:{beats:turn.completedBeats.length,seats:turn.seats.size}});
      return value;
    } catch (error) {
      const snapshot=recoveryFor(turn,error,signal.aborted);
      const stopped=snapshot.faultKind==="stopped";
      turn.status=stopped ? "aborted":"faulted";
      if (!turn.committed || !registry.active.has(c.b) && !stopped) registry.recovery.set(c.b,{snapshot,takeId,workflowKind,
        lastSubmission:turn.committed ? undefined : turn.lastSubmission});
      if (!controller.signal.aborted) {
        log.log(stopped ? "warn":"error",{...base,event:stopped ? "turn.aborted":"turn.fault",
          message:stopped ? "Turn stopped.":"Turn paused before finishing.",status:snapshot.faultKind,durationMs:Date.now()-now,
          seatId:snapshot.seatId,role:snapshot.role,connectionId:snapshot.connectionId,modelId:snapshot.modelId,
          ...!stopped && {data:{error:formatChordError(turn.seatFailure ?? error)}}});
      }
      if (stopped) return {aborted:true,turnSeq,restorableDraft:turn.restorableDraft};
      if (respondAsync) return snapshot;
      throw error;
    } finally {
      turn.literaryRelease.resolve(turn.committed);
      // Stop owns the branch through the entire sweep, even if the current
      // model acknowledged cancellation before other conversations closed.
      const group=registry.settling.get(c.b);
      if (group?.get(turn.takeId)===turn) group.delete(turn.takeId);
      if (group && !group.size) registry.settling.delete(c.b);
      if (!controller.signal.aborted || !registry.stops.has(c.b)) {
        if (registry.active.get(c.b)===turn) registry.active.delete(c.b);
        update(detached,turn);
      }
    }
  });
  const turn:ActiveTurnState={...identity,supersededFrom:intake?.from,promise,controller,startedAtMs:now,lastEventAtMs:now,
    status:"running",phase:"a0",workflowLabel:workflowLabels[workflowKind],committed:false,
    literaryRelease:Promise.withResolvers<boolean>(),seats:new Map(),completedBeats:[],activity:[],conversations:new Set()};
  registry.active.set(c.b,turn);
  registry.recovery.delete(c.b);
  log.info({...fields(c,turn),event:"turn.accepted",message:"Turn accepted.",
    data:{mode:workflowKind,veil:c.viewer.veilPolicy,headSeq}});
  progress(c,turn).onPhase?.("a0");
  if (!respondAsync) return promise;
  return new Response(JSON.stringify({accepted:true,status:"running",turnSeq,takeId,headSeq}),
    {status:202,headers:{"content-type":"application/json; charset=utf-8"}});
}

function captureTasks(graph:TaskGraph,conversations:Set<number>,tasks:Set<number>) {
  for (const task of Object.values(graph.tasks)) {
    conversations.add(task.conversationId);
    for (const id of task.conversations) conversations.add(id);
    if (!task.abortRequested && !task.background) tasks.add(task.id);
  }
}

async function abortSession(c:Context,sessionId:string,conversations:Set<number>,tasks:Set<number>,runId?:string,epochOnly=false) {
  const {daemon}=c.owner!;
  const client=await openManagedSessionClient(daemon,sessionId,BACKGROUND_CONTEXT,()=>ref(c));
  try {
    const {actors,taskGraph,view}=client.getSnapshot();
    if (!epochOnly || !runId) captureTasks(taskGraph,conversations,tasks);
    if (runId) {
      const result=await client.abortEpoch({runEpochId:runId,silent:true});
      if (!result.ok) throw new Error("Could not stop the selected turn.");
      if (epochOnly) return result.tasksAborted;
    }
    const ids=Array.from(new Set<number>([ROOT_CONVERSATION_ID,view.conversation.id,
      ...actors.map(a=>a.conversationId),...conversations]));
    const failures:unknown[]=[];
    // Even a failed child hold must not leave later conversations running.
    for (let i=0;i<ids.length;i+=16) {
      const results=await Promise.allSettled(ids.slice(i,i+16).map(async id=>{
        const child=await client.openChild(id);
        try { await child.abort({}); }
        finally { await child.close(); }
      }));
      for (const r of results) if (r.status==="rejected") failures.push(r.reason);
    }
    if (failures.length) throw new AggregateError(failures,"Some conversations could not stop.");
    return tasks.size;
  } finally { await client.close(); }
}

async function drainSettlementTurns(c:Context,pending:Set<ActiveTurnState>) {
  if (!pending.size) return;
  const {daemon,flightLog:log=flightLog}=c.owner!;
  // Do not hold the SQL lock here. A transaction already at COMMIT must
  // finish before we can prove the new cut. Drain only these exact epochs.
  const stopped=await Promise.allSettled(Array.from(pending,async turn=>{
    const runId=turn.company?.runId;
    if (runId) await abortSession(c,turn.sessionId,turn.conversations,new Set(),runId,true);
    log.info({...fields(c,turn),event:"settlement.epoch_aborted",message:"Stopped settlement for a story change."});
  }));
  await Promise.allSettled(Array.from(pending,t=>t.promise));
  // onCommitted precedes postRelease. A horizon may have been registered
  // while the old turn was yielding its claims, after intake began.
  await Promise.allSettled(turnsFor(daemon).horizons.get(c.b)?.keys() ?? []);
  const errors=stopped.flatMap(r=>r.status==="rejected" ? [r.reason] : []);
  if (errors.length) throw new AggregateError(errors,"Could not confirm settlement cancellation.");
}

export async function abortTurn(c:Context,turnSeq:number,expected?:ActiveTurnState) {
  const {daemon,notifyBranch,flightLog:log=flightLog}=c.owner!;
  const registry=turnsFor(daemon),pending=registry.stops.get(c.b);
  if (pending) return pending.turnSeq===turnSeq && (!expected || pending.turn===expected) ? pending.done : conflict();
  if (registry.rewrites.has(c.b)) conflict();
  const live=registry.active.get(c.b);
  const t=live?.turnSeq===turnSeq ? live : [...registry.settling.get(c.b)?.values() ?? []].find(t=>t.turnSeq===turnSeq);
  if (expected && t!==expected) conflict();
  if (live && !t) conflict();
  const start=Date.now();
  async function stop() {
    // The active handle already proves the session. Do not queue the stop
    // behind an advisory lock held by that turn's own settlement.
    const h=t?.turnSeq===turnSeq ? undefined : await c.sql.begin(tx=>lockBranch(tx,ref(c)));
    if (h && turnSeq===h.lastTurnSeq) return {aborted:false,turnSeq,committed:true};
    if (h && turnSeq!==h.lastTurnSeq+1) conflict();
    if (t && !t.committed && registry.active.get(c.b)!==t) conflict();
    // A visible movement is durable. Join any in-progress publication and
    // cut only the suffix. Do not abort its final Chronicle transaction.
    const run=t?.company;
    if (t && !t.committed && run && (!run.retelling || run.streamingRetell) && !run.direct && (run.lastReleasedBeatIndex || run.releasing)) {
      if (run.holdingReply) await run.disposeAmendment();
      const cutoff=run.closed ? undefined : await run.handBack();
      if (!await t.literaryRelease.promise) conflict();
      return {aborted:true,turnSeq,committed:true,composer:"ready",lastReleasedBeatIndex:run.lastReleasedBeatIndex,
        tasksCancelled:cutoff?.tasksCancelled,cutoffAfterBeatIndex:run.cutoffAfterBeatIndex ?? run.lastReleasedBeatIndex};
    }
    const conversations=t?.conversations ?? new Set<number>(),tasks=new Set<number>();
    if (t) {
      if (t.tasks) captureTasks(t.tasks(),conversations,tasks);
      t.status="stopping";
      t.phase="stopping";
      log.info({...fields(c,t),event:"turn.phase",status:t.phase,message:phases.stopping});
      update(c,t,{kind:"abort",summary:"Stopping turn"});
      t.controller.abort(new Error("Turn stopped by owner"));
    }
    const seq=t?.turnSeq ?? turnSeq;
    const prior=registry.recovery.get(c.b);
    const restorableDraft=t?.restorableDraft ?? (prior?.snapshot.turnSeq===seq ? prior.snapshot.restorableDraft:undefined);
    const base={...ref(c),area:"turn" as const,turnSeq:seq,takeId:t?.takeId};
    try {
      const tasksAborted=await abortSession(c,t?.sessionId ?? h!.sessionId,conversations,tasks,t?.company?.runId,!!t?.committed);
      if (t) await Promise.allSettled([t.promise]);
      if (t?.committed) {
        log.info({...base,event:"settlement.epoch_aborted",message:"Post-release work stopped. The reply was kept."});
        return {aborted:true,turnSeq:seq,committed:true,tasksCancelled:tasksAborted,
          lastReleasedBeatIndex:run?.lastReleasedBeatIndex,cutoffAfterBeatIndex:run?.cutoffAfterBeatIndex ?? run?.lastReleasedBeatIndex};
      }
      const recovery=registry.recovery.get(c.b);
      const saved=recovery?.snapshot.turnSeq===seq ? recovery:undefined;
      if (saved?.snapshot.faultKind!=="stopped") registry.recovery.set(c.b,{...saved,snapshot:{
        turnSeq:seq,restorableDraft,artifactId:saved?.snapshot.artifactId,atMs:Date.now(),faultKind:"stopped",headline:"Turn stopped",
        detail:"Nothing was saved to the story. Your draft is ready below."}});
      log.warn({...base,event:"turn.aborted",message:"Turn stopped by owner.",durationMs:Date.now()-start,
        data:{by:"owner",tasksAborted}});
      return {aborted:true,turnSeq:seq,restorableDraft,tasksCancelled:tasksAborted};
    } catch (error) {
      if (t) {
        await Promise.allSettled([t.promise]);
        const saved=registry.recovery.get(c.b);
        registry.recovery.set(c.b,{...saved,snapshot:{...saved?.snapshot,turnSeq:seq,restorableDraft:t.committed?undefined:restorableDraft,
          atMs:Date.now(),faultKind:"stall",headline:"Could not confirm the stop",
          detail:"Check the connection and stop the turn again before retrying."}});
      }
      log.error({...base,event:"turn.fault",message:"Could not confirm cancellation of every conversation.",
        data:{error:formatChordError(error)}});
      throw error;
    }
  }
  const done=stop().finally(async()=>{
    if (t?.controller.signal.aborted) {
      await Promise.allSettled([t.promise]);
      if (registry.active.get(c.b)===t) registry.active.delete(c.b);
    }
    registry.stops.delete(c.b);
    notifyBranch?.(c.b);
  });
  registry.stops.set(c.b,{turnSeq,turn:t,done});
  return done;
}
