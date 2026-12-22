// CORE §6.1 and API §§3, 12.1. One daemon owns each live turn until its
// work and cancellation have drained. Only idle recovery records are evictable.
import { ROOT_CONVERSATION_ID, type TaskGraph } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, openSessionClient, type RphDaemonHandle } from "rp-harness";
import { BoundedLru } from "../../supervisor";
import { humanizeToolName, type SeatProgress, type TurnProgress } from "../../pipeline/phase-a/progress";
import type { ReplyDraftPart } from "../../pipeline/phase-a/draft";
import { lockBranch } from "../../pipeline/phase-a/store";
import { ApiFault, conflict, ref, type Context } from "./wire";
import type { TurnSubmission } from "./history";

export { humanizeToolName };
export type FlightLogLevel = "debug" | "info" | "warn" | "error";
export type FlightLogArea = "runtime" | "migration" | "http" | "turn" | "seat" | "draft" | "chord" | "update";
export interface FlightLogFields {
  readonly area: FlightLogArea;
  readonly event: string;
  readonly message: string;
  readonly worldId?: string;
  readonly branchId?: string;
  readonly turnSeq?: number;
  readonly takeId?: string;
  readonly jobId?: string;
  readonly seatId?: string;
  readonly role?: string;
  readonly connectionId?: string;
  readonly connectionName?: string;
  readonly modelId?: string;
  readonly effort?: string;
  readonly tool?: string;
  readonly toolLabel?: string;
  readonly durationMs?: number;
  readonly status?: number | string;
  readonly data?: Readonly<Record<string, unknown>>;
}
export interface FlightLogger {
  log(level: FlightLogLevel, fields: FlightLogFields): void;
  debug(fields: FlightLogFields): void;
  info(fields: FlightLogFields): void;
  warn(fields: FlightLogFields): void;
  error(fields: FlightLogFields): void;
  flush(): Promise<void>;
}

export const consoleFlight:FlightLogger={
  log(level,fields) { console[level](JSON.stringify({atMs:Date.now(),level,...fields})); },
  debug(fields) { this.log("debug",fields); },
  info(fields) { this.log("info",fields); },
  warn(fields) { this.log("warn",fields); },
  error(fields) { this.log("error",fields); },
  flush() { return Promise.resolve(); }, // Lines are written directly, without a queue.
};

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
    readonly speakerSpans: readonly { speakerEntityId: string; start: number; end: number; speakerName?: string; speakerColor?: string }[];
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
  workflowLabel:string;
  status:ActiveTurnStatus;
  phase:ActiveTurnPhase;
  beat?:number;
  committed:boolean;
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
class BranchTurnRegistry {
  // These holds are owned by outstanding calls only, never a history cache.
  readonly active=new Map<string,ActiveTurnState>();
  readonly exclusive=new Set<string>();
  readonly stops=new Map<string,{turnSeq:number;done:Promise<unknown>}>();
  readonly recovery=new BoundedLru<string,Recovery>({maxEntries:256,maxBytes:16*1024*1024});
  requireIdle(b:string) {
    if (this.active.has(b) || this.stops.has(b) || this.exclusive.has(b))
      throw new ApiFault("head_seq_conflict","A turn is already running on this branch.");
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
export async function drainTurns(daemon:RphDaemonHandle) {
  const {active,stops}=turnsFor(daemon);
  await Promise.allSettled([...Array.from(active.values(),t=>t.promise),...Array.from(stops.values(),s=>s.done)]);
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
  if (event) {
    t.activity.push({...event,atMs:t.lastEventAtMs});
    if (t.activity.length>20) t.activity.shift();
  }
  c.owner!.notifyBranch?.(c.b);
}
const fields=(c:Context,t:ActiveTurnState)=>({...ref(c),turnSeq:t.turnSeq,takeId:t.takeId,area:"turn" as const});
export function progress(c:Context,t:ActiveTurnState):TurnProgress {
  const log=c.owner!.flightLog ?? consoleFlight;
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
    onSession(tasks) { t.tasks=tasks; },
    onReleasedPrefix(parts) {
      if (t.status!=="running") return;
      t.completedBeats=parts.slice();
      update(c,t);
    },
    onCommitted() { t.committed=true; },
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
      if (preview) s.thinkingPreview=preview.slice(-480);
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
      t.completedBeats.push(part);
      event("beat","Beat "+(part.orderIndex+1)+" ready");
    },
    onSettledStage(stage) {
      log.info({...base,event:stage==="b1" ? "turn.b1_settled":"turn.b2_settled",message:stage==="b1" ? "World updated.":"Memories settled.",
        durationMs:Date.now()-t.startedAtMs});
      update(c,t);
    },
  };
}

export function startTurn(c:Context,identity:TurnIdentity,respondAsync:boolean|undefined,
  run:(context:Context,turn:ActiveTurnState)=>Promise<unknown>) {
  const {daemon,lifetimeSignal,flightLog:log=consoleFlight}=c.owner!;
  const registry=turnsFor(daemon);
  registry.requireIdle(c.b);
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
      const status=(value as {settlement?:string})?.settlement;
      if (status==="faulted") {
        const snapshot=recoveryFor(turn,new Error("settlement"));
        registry.recovery.set(c.b,{snapshot,takeId,workflowKind});
        log.error({...base,event:"turn.fault",message:"The story was saved but settlement needs attention.",status});
      } else log.info({...base,event:"turn.settled",message:"Turn finished.",durationMs:Date.now()-now,
        data:{beats:turn.completedBeats.length,seats:turn.seats.size}});
      return value;
    } catch (error) {
      const snapshot=recoveryFor(turn,error,signal.aborted);
      const stopped=snapshot.faultKind==="stopped";
      turn.status=stopped ? "aborted":"faulted";
      registry.recovery.set(c.b,{snapshot,takeId,workflowKind,
        lastSubmission:turn.committed ? undefined : turn.lastSubmission});
      if (!controller.signal.aborted) {
        log.log(stopped ? "warn":"error",{...base,event:stopped ? "turn.aborted":"turn.fault",
          message:stopped ? "Turn stopped.":"Turn paused before finishing.",status:snapshot.faultKind,durationMs:Date.now()-now,
          seatId:snapshot.seatId,role:snapshot.role,connectionId:snapshot.connectionId,modelId:snapshot.modelId});
      }
      if (stopped) return {aborted:true,turnSeq,restorableDraft:turn.restorableDraft};
      if (respondAsync) return snapshot;
      throw error;
    } finally {
      // Stop owns the branch through the entire sweep, even if the current
      // model acknowledged cancellation before other conversations closed.
      if (!controller.signal.aborted || !registry.stops.has(c.b)) {
        registry.active.delete(c.b);
        update(detached,turn);
      }
    }
  });
  const turn:ActiveTurnState={...identity,promise,controller,startedAtMs:now,lastEventAtMs:now,
    status:"running",phase:"a0",workflowLabel:workflowLabels[workflowKind],committed:false,
    seats:new Map(),completedBeats:[],activity:[],conversations:new Set()};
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

async function abortSession(c:Context,sessionId:string,conversations:Set<number>,tasks:Set<number>) {
  const {daemon}=c.owner!;
  const client=await openSessionClient(daemon.hostInstance,sessionId,BACKGROUND_CONTEXT,()=>ref(c));
  try {
    const {actors,taskGraph,view}=client.getSnapshot();
    captureTasks(taskGraph,conversations,tasks);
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

export async function abortTurn(c:Context,turnSeq:number) {
  const {daemon,notifyBranch,flightLog:log=consoleFlight}=c.owner!;
  const registry=turnsFor(daemon),pending=registry.stops.get(c.b);
  if (pending) return pending.turnSeq===turnSeq ? pending.done : conflict();
  const t=registry.active.get(c.b);
  const start=Date.now();
  async function stop() {
    // The active handle already proves the session. Do not queue the stop
    // behind an advisory lock held by that turn's own settlement.
    const h=t?.turnSeq===turnSeq ? undefined : await c.sql.begin(tx=>lockBranch(tx,ref(c)));
    if (h && turnSeq!==h.lastTurnSeq && turnSeq!==h.lastTurnSeq+1) conflict();
    if (t && registry.active.get(c.b)!==t) conflict();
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
      const tasksAborted=await abortSession(c,t?.sessionId ?? h!.sessionId,conversations,tasks);
      if (t) await t.promise;
      const recovery=registry.recovery.get(c.b);
      const saved=recovery?.snapshot.turnSeq===seq ? recovery:undefined;
      if (saved?.snapshot.faultKind!=="stopped") registry.recovery.set(c.b,{...saved,snapshot:{
        turnSeq:seq,restorableDraft,artifactId:saved?.snapshot.artifactId,atMs:Date.now(),faultKind:"stopped",headline:"Turn stopped",
        detail:"Nothing was saved to the story. Your draft is ready below."}});
      log.warn({...base,event:"turn.aborted",message:"Turn stopped by owner.",durationMs:Date.now()-start,
        data:{by:"owner",tasksAborted}});
      return {aborted:true,turnSeq:seq,restorableDraft};
    } catch (error) {
      if (t) {
        await Promise.allSettled([t.promise]);
        const saved=registry.recovery.get(c.b);
        registry.recovery.set(c.b,{...saved,snapshot:{...saved?.snapshot,turnSeq:seq,restorableDraft,
          atMs:Date.now(),faultKind:"stall",headline:"Could not confirm the stop",
          detail:"Check the connection and stop the turn again before retrying."}});
      }
      log.error({...base,event:"turn.fault",message:"Could not confirm cancellation of every conversation."});
      throw error;
    }
  }
  const done=stop().finally(async()=>{
    if (t?.controller.signal.aborted) {
      await Promise.allSettled([t.promise]);
      registry.active.delete(c.b);
    }
    registry.stops.delete(c.b);
    notifyBranch?.(c.b);
  });
  registry.stops.set(c.b,{turnSeq,done});
  return done;
}
