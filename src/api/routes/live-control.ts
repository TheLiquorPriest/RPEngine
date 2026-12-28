// API `1.4, 3, 3.5. Reads use the resident turn or the passive read plane.
// A mutation reserves its operation before crossing the RPH boundary.
import { createHash } from "node:crypto";
import { arr,bool,num,obj,oneOf,opt,str,type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT,withAbortSignal } from "@earendil-works/chord/context";
import { openSessionClient,type RphActorStreamEvent,type SessionClient } from "rp-harness";
import { executeBlueprintGuestOp,type BlueprintExecutor } from "../../blueprints";
import { runPhaseB1Settlement,runPhaseB2Consolidation } from "../../pipeline/promises";
import type { ClaimHolder,ClaimVerb } from "../../pipeline/claims";
import { runEpoch } from "../../pipeline/company/checkpoints";
import { laneRoles,type CompanyRun } from "../../pipeline/company";
import { roster,assertGrowthAuthority } from "../../pipeline/company/workflows";
import { lockBranch,localizeTurn,takeAt } from "../../pipeline/phase-a/store";
import { listPendingGrowthProposals,resolveGrowthProposal } from "../../minds/growth";
import { advanceSettingsRevision } from "../../guidance/revision";
import { abortTurn,humanizeToolName,turnsFor,type ActiveTurnState } from "../server/active-turns";
import { cast,projectActive } from "../server/scene";
import { pov } from "../server/blueprint";
import { movementFields } from "../../pipeline/company/workflows";
import { branch,bytes,change,denied,empty,head,id,invalid,missing,page,ref,route,seq,type Context,type Head,type Route } from "../server/wire";
import { graph } from "./world-cast-wiki";
import { liveSummary } from "./live-settling";
import { stage } from "./stage";
import { settlementPasses } from "../../pipeline/seats";
import { deskPane,deskRevisions } from "./windows-workspace";
import { advance } from "../../kernel/cow/write";
import { lineage } from "../../kernel/cow/read";

const live=branch+"/live",needs=branch+"/needs-you-now";
const hash=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
const registry=(c:Context)=>turnsFor(c.owner!.daemon);
const active=(c:Context)=>registry(c).active.get(c.b);
const open=(c:Context)=>c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open";
const peek=opt(oneOf(["true","false"]));
function sheet(c:Context,peek?:string) {
  if (peek!=="true") return c;
  if (!c.viewer.authenticated || c.viewer.principalKind!=="owner") denied();
  return {...c,viewer:{...c.viewer,seatId:undefined,veilPolicy:"open" as const}};
}
const requiredText=str({minLength:1,pattern:"\\S"});
const panes=[
  ["author-notebook","Author Notebook","lead"],["gm-table","GM Table","gm"],
  ["stage-director-tables","Stage Director Tables","stage-director"],["clerk-desk","Clerk Desk","clerk"],
  ["plot","Plot","co-writer"],["outline","BeatOutline","lead"],["reply","ReplyDraft","narrator"],
] as const;

export class LiveFault extends Error {
  constructor(readonly code:string,message:string,readonly status=409,readonly details?:unknown) { super(message); }
}
function changed(details?:unknown):never {
  throw new LiveFault("target_changed","This target has changed. Review its current state before trying again.",409,details);
}
function answered():never {throw new LiveFault("already_answered","Someone already answered this request.");}
function delivered():never {throw new LiveFault("already_delivered","The seat has already received this message.");}
function current(c:Context) {
  const t=active(c);
  if (!t || !t.company || t.status!=="running") invalid("Choose a seat or window in the current turn.");
  return {t,run:t.company,client:t.company.client};
}
type Actor=ReturnType<SessionClient["getSnapshot"]>["actors"][number];
function matchActor(actors:readonly Actor[],id?:string) {
  const key=id?.replace(/^@/,"");
  if (!key) invalid("Choose one active seat.");
  const matches=actors.filter(a=>a.id===(key==="author"?"lead":key) || a.id==="character:"+key);
  if (matches.length!==1) invalid("Choose one active seat.");
  return matches[0];
}
function targetActor(run:CompanyRun,id?:string) {
  const actors=run.client.getSnapshot().actors;
  const members=new Set([...run.lanes.values()].flat());
  members.add("lead");
  for (const actor of run.conversations.keys()) members.add(actor);
  if (!run.lanes.has("Cast")) for (const actor of actors) {
    if (actor.id.startsWith("character:")) members.add(actor.id);
  }
  return matchActor(actors.filter(a=>members.has(a.id)),id);
}
async function revisions(c:Context,sessionId:string,actors:readonly Actor[]) {
  const rows=await c.sql`SELECT n,coalesce((SELECT s.id FROM rph_submissions s
    WHERE s.session_id=${sessionId} AND s.conversation_id=n AND s.status='placed'
    ORDER BY s.id LIMIT 1),0) AS input FROM unnest(${actors.map(a=>a.conversationId)}::bigint[]) n LIMIT ${actors.length}`;
  const first=new Map(rows.map(r=>[Number(r.n),Number(r.input)]));
  return new Map(actors.map(a=>[a.id,["actor",a.id,a.conversationId,active(c)?.company?.activeInputs.get(a.id) ?? first.get(a.conversationId) ?? 0,a.configGeneration ?? 0].join(":")]));
}
function groupRev(name:string,ids:string[],revs:Map<string,string>) {
  return name+":0:"+hash(ids.map(id=>revs.get(id)).filter(Boolean).sort())+":0";
}
type Kind="steer"|"hold"|"stop"|"hotswap"|"cas_resolve";
type Receipt={opId:string;targetLabel:string;updatedAtMs:number;status:string};
async function lookup(c:Context,opId:string) {
  const [row]=await c.sql`SELECT op_kind,target_key,status,observed_rev_jsonb AS meta,response_jsonb AS response,updated_at
    FROM rpe_v5.rpe_command_idempotency WHERE world_id=${c.w} AND branch_id=${c.b} AND op_id=${opId} LIMIT 1`;
  if (!row) missing();
  return row;
}
async function receipt(c:Context,opId:string) {
  const row=await lookup(c,opId);
  if (row.op_kind==="steer" && ["waiting_to_send","held_at_seat"].includes(row.status) && !row.meta.parked) {
    const [sent]=await c.sql`SELECT status FROM rph_submissions WHERE session_id=${row.meta.sessionId}
      AND conversation_id=${row.meta.conversationId} AND request_id=${opId} LIMIT 1`;
    if (sent?.status==="done" || sent?.status==="unanswered") row.status=sent.status==="done"?"acted_on":"rejected";
    if (sent?.status==="placed" && active(c)?.company?.activeInputs.get(row.target_key)===Number(row.response.submissionId))
      row.status="delivered_to_model";
  }
  const outcome=row.op_kind==="hand_back" && row.meta.principal==="owner" ? {
    ok:row.response.ok,state:row.response.state,cutoffAfterBeatIndex:row.response.cutoffAfterBeatIndex,
    lastReleasedBeatIndex:row.response.lastReleasedBeatIndex,composer:row.response.composer} : {};
  return {...open(c) ? row.response : outcome,
    opId,status:row.status,targetLabel:open(c)?row.response.targetLabel ?? row.target_key:"Turn",
    updatedAtMs:Number(row.updated_at)};
}
async function command(c:Context,opId:string,kind:Kind,target:string,input:unknown,
  execute:()=>Promise<Record<string,unknown>>,meta:Record<string,unknown>={}) {
  const now=Date.now(),digest=hash([input,c.viewer.principalKind,c.viewer.seatId,c.viewer.veilPolicy]);
  const reserved=await c.sql`INSERT INTO rpe_v5.rpe_command_idempotency
    (world_id,branch_id,op_id,op_kind,target_key,status,observed_rev_jsonb,created_at,updated_at)
    VALUES(${c.w},${c.b},${opId},${kind},${target},'waiting_to_send',
      ${JSON.stringify({...meta,digest})}::text::jsonb,${now},${now}) ON CONFLICT DO NOTHING RETURNING op_id`;
  if (!reserved.count) {
    const row=await lookup(c,opId);
    if (row.meta.digest!==digest || row.op_kind!==kind || row.target_key!==target) changed();
    if (row.response.error) {
      const {code,message,status,details}=row.response.error;
      throw new LiveFault(code,message,status,details);
    }
    if (kind!=="steer") {
      if (row.response.opId!==opId || row.status==="needs_check") changed();
      return row.response;
    }
    return receipt(c,opId);
  }
  async function save(status:string,result:unknown) {
    await c.sql`UPDATE rpe_v5.rpe_command_idempotency SET status=${status},response_jsonb=${JSON.stringify(result)}::text::jsonb,
      updated_at=${Date.now()} WHERE world_id=${c.w} AND branch_id=${c.b} AND op_id=${opId}`;
    c.owner?.flightLog?.info({...ref(c),area:"turn",event:kind==="cas_resolve"?"gate.cas_consumed":"control.receipt",
      message:"Live command recorded.",status,data:{opId,kind}});
  }
  try {
    const data=await execute();
    const result={opId,targetLabel:target,updatedAtMs:Date.now(),status:"acted_on",...data};
    const status=kind==="steer" ? result.status :
      ["invalid_effort","expired","target_changed"].includes(result.status) ? "rejected" : "acted_on";
    await save(status,result);
    return result;
  } catch (error) {
    const fault=error instanceof LiveFault ? error:undefined;
    await save(fault?"rejected":"needs_check",fault?{error:{
      code:fault.code,message:fault.message,status:fault.status,details:fault.details,
    }}:{opId});
    throw error;
  }
}
const steer=obj({opId:id,peek,target:obj({kind:oneOf(["seat","window","run_default"]),id:opt(id)}),text:requiredText,
  delivery:oneOf(["urgent_next_request","follow_up"]),idlePolicy:oneOf(["leave_idle","explicit_wake"]),observedEventSeq:seq});
async function steerSeat(c:Context,q:Static<typeof steer>) {
  c=sheet(c,q.peek);
  if (!open(c)) denied();
  const {run,client,t}=current(c),snap=client.getSnapshot();
  let target=q.target.id;
  if (q.target.kind==="run_default") {
    if (target!==undefined || run.closed) invalid();
    target="lead";
  } else if (q.target.kind==="window") target=panes.find(([key])=>key===target)?.[2];
  const actor=targetActor(run,target);
  if (snap.headEventSeq<q.observedEventSeq || t.seats.get(actor.id)?.status==="faulted") changed();
  const idle=!["thinking","writing"].includes(t.seats.get(actor.id)?.status ?? "");
  const parked=idle && q.idlePolicy==="leave_idle";
  return command(c,q.opId,"steer",actor.id,q,async()=>{
    if (parked) return {targetLabel:actor.name,status:"held_at_seat"};
    const child=await client.openChild(actor.conversationId);
    try {
      const submitted=await child.submit({text:q.text,runEpochId:run.runId,requestId:q.opId,
        whenBusy:q.delivery==="urgent_next_request"?"steer":"followUp",onAbort:"keep"});
      return {targetLabel:actor.name,status:"waiting_to_send",submissionId:submitted.id};
    } finally {await child.close();}
  },{sessionId:t.sessionId,runId:run.runId,conversationId:actor.conversationId,parked,
    observedEventSeq:q.observedEventSeq,...parked && {text:q.text,delivery:q.delivery}});
}
async function updateSteer(c:Context,action:"edit"|"withdraw"|"wake",text?:string) {
  const {opId}=c.params,{client,run}=current(c);
  return c.sql.begin(async tx=>{
    const [r]=await tx`SELECT target_key,status,observed_rev_jsonb meta FROM rpe_v5.rpe_command_idempotency
      WHERE world_id=${c.w} AND branch_id=${c.b} AND op_id=${opId} AND op_kind='steer' LIMIT 1 FOR UPDATE`;
    if (!r) missing();
    if (r.meta.runId!==run.runId && !r.meta.parked) changed();
    if (!["waiting_to_send","held_at_seat"].includes(r.status)) delivered();
    const actor=targetActor(run,r.target_key),args={actorId:actor.id,requestId:opId};
    let status=r.status;
    if (r.meta.parked) {
      if (action==="edit") r.meta.text=text;
      else if (action==="withdraw") {delete r.meta.text;status="rejected";}
      else {
        const child=await client.openChild(actor.conversationId);
        try {
          await child.submit({text:r.meta.text,requestId:opId,runEpochId:run.runId,whenBusy:"followUp",onAbort:"keep"});
          status="waiting_to_send";
          r.meta.parked=false;
          r.meta.runId=run.runId;
          r.meta.conversationId=actor.conversationId;
          delete r.meta.text;
        } finally {await child.close();}
      }
    } else if (action==="wake") {
      const result=await client.wakeActorNow({actorId:actor.id,requestId:opId+"/wake"});
      if (!result.ok) changed();
      status="delivered_to_model";
    } else if (action==="withdraw") {
      const result=await client.withdrawQueuedSubmission(args);
      if (!result.ok) result.code==="already_delivered"?delivered():changed();
      status="rejected";
    } else {
      const result=await client.editQueuedSubmission({...args,text:text!});
      if (!result.ok) result.code==="already_delivered"?delivered():changed();
      status=result.phase;
    }
    const updatedAtMs=Date.now();
    await tx`UPDATE rpe_v5.rpe_command_idempotency SET status=${status},observed_rev_jsonb=${JSON.stringify(r.meta)}::text::jsonb,
      updated_at=${updatedAtMs} WHERE world_id=${c.w} AND branch_id=${c.b} AND op_id=${opId}`;
    return {opId,status,targetLabel:actor.name,updatedAtMs} satisfies Receipt;
  });
}

const holdAsk=obj({opId:id,scope:oneOf(["run_seat","run_lane","run_all","standing_seat"]),targetId:opt(id),
  action:oneOf(["hold","resume"]),expectedExecutionRev:opt(requiredText)});
function lane(run:CompanyRun,target?:string) {
  const match=[...run.lanes.keys()].find(k=>k.toLowerCase().replaceAll(" ","-")===target?.toLowerCase());
  if (!match) invalid("Choose one active lane.");
  return {room:run.laneRoom(match),actors:run.lanes.get(match)!};
}
async function holds(c:Context,q:Static<typeof holdAsk>) {
  const scope=({run_all:"session",run_lane:"room",standing_seat:"standing_actor",run_seat:"actor"} as const)[q.scope];
  if (scope==="session" && q.targetId) invalid();
  const run=scope==="standing_actor" ? active(c)?.company : current(c).run;
  const sessionId=run ? undefined : (await head(c,{})).cut.rphSessionId;
  const targetId=scope==="room"?lane(run!,q.targetId).room:scope==="session"?undefined:
    scope==="standing_actor" ? matchActor((run?.client.getSnapshot().actors ??
      await c.owner!.daemon.readPlane.readActors(sessionId!)).filter(a=>a.standing),q.targetId).id : targetActor(run!,q.targetId).id;
  return command(c,q.opId,"hold",targetId ?? "session",q,async()=>{
    const client=run?.client ?? await openSessionClient(c.owner!.daemon.hostInstance,sessionId!,
      withAbortSignal(c.signal,BACKGROUND_CONTEXT),()=>ref(c));
    try {
      const result=await client.holdScope({scope,targetId,action:q.action,runEpochId:run?.runId,expectedExecutionRev:q.expectedExecutionRev});
      if (!result.ok) changed({currentExecutionRev:result.currentExecutionRev});
      if (q.action==="resume" && scope==="session") run?.claims?.resumeWait();
      return {...result.activeHolds};
    } finally { if (!run) await client.close(); }
  });
}
const stopAsk=obj({opId:id,scope:oneOf(["seat","lane","run_all"]),targetId:opt(id),
  expectedExecutionRev:opt(requiredText),confirmTurnSeq:opt(seq),previewOnly:opt(bool())});
async function stop(c:Context,q:Static<typeof stopAsk>) {
  if (!open(c) && q.scope!=="run_all") denied();
  const t=active(c) ?? [...registry(c).settling.get(c.b)?.values() ?? []].at(-1) ?? missing();
  const run=t.company;
  if (q.scope==="run_all" && q.targetId) invalid();
  if (q.scope!=="run_all" && !run) changed();
  const actors=run?.client.getSnapshot().actors ?? [],all=actors.map(a=>a.id);
  const laneTarget=q.scope==="lane"?lane(run!,q.targetId):undefined;
  const affectedSeats=q.scope==="run_all"?all:laneTarget?.actors ?? [targetActor(run!,q.targetId).id];
  const preview={affectedSeats,unaffectedSeats:all.filter(id=>!affectedSeats.includes(id)),beforeReleaseCommitPoint:!t.committed};
  const lead=affectedSeats.includes("lead");
  if (q.previewOnly) return open(c)?preview:{affectedSeats:[],unaffectedSeats:[],beforeReleaseCommitPoint:!t.committed};
  if (open(c) && lead && q.scope!=="run_all" && q.confirmTurnSeq!==t.turnSeq)
    throw new LiveFault("turn_lead_stop_confirm_required","Stopping the Author stops this turn. Confirm the turn number.",409,preview);
  if (q.confirmTurnSeq!==undefined && q.confirmTurnSeq!==t.turnSeq) changed();
  return command(c,q.opId,"stop",q.targetId ?? "Turn",q,async()=>{
    if (q.expectedExecutionRev) {
      const revs=await revisions(c,t.sessionId,actors);
      const rev=q.scope==="seat"?revs.get(affectedSeats[0]):
        groupRev(laneTarget?"room:"+laneTarget.room:"session",affectedSeats,revs);
      if (q.expectedExecutionRev!==rev) changed();
    }
    if (active(c)!==t && !t.committed) changed();
    if (lead || q.scope==="run_all") {
      const result=await abortTurn(c,t.turnSeq,t) as {aborted:boolean;committed?:boolean;tasksCancelled?:number;
        lastReleasedBeatIndex?:number;cutoffAfterBeatIndex?:number};
      return {...preview,...!open(c) && {affectedSeats:[],unaffectedSeats:[]},stopped:result.aborted,
        committed:!!result.committed,composer:result.committed?"ready":"restore_draft",
        tasksCancelled:open(c)?result.tasksCancelled:undefined,
        lastReleasedBeatIndex:result.lastReleasedBeatIndex,cutoffAfterBeatIndex:result.cutoffAfterBeatIndex};
    }
    await Promise.all(actors.filter(a=>affectedSeats.includes(a.id)).map(async a=>{
      const child=await run!.client.openChild(a.conversationId);
      try { if (!await child.abort({})) changed(); } finally {await child.close();}
    }));
    return {...preview,stopped:true};
  });
}
const swapAsk=obj({opId:id,seatId:id,expectedExecutionRev:requiredText,connectionId:id,modelId:requiredText,
  effort:opt(oneOf(["off","minimal","low","medium","high","xhigh","max"])),persistAsDefault:opt(bool()),previewOnly:opt(bool())});
async function swap(c:Context,q:Static<typeof swapAsk>) {
  const {client,run}=current(c),actor=targetActor(run,q.seatId);
  const [connection]=await c.sql`SELECT id FROM rpe_v5.rpe_connection WHERE id=${q.connectionId} LIMIT 1`;
  if (!connection || !actor.role) invalid();
  const ask={actorId:actor.id,expectedExecutionRev:q.expectedExecutionRev,model:{provider:q.connectionId,modelId:q.modelId},
    thinkingLevel:q.effort,persistDefault:q.persistAsDefault,previewOnly:q.previewOnly};
  async function apply() {
    const result=await run.hotSwapModel(ask);
    if (result.status==="target_changed") changed(result);
    if (!result.ok) return {...result};
    if (!q.previewOnly && q.persistAsDefault) {
      const revision=await c.sql.begin(async tx=>{
        const config={connectionId:q.connectionId,modelId:q.modelId,effort:q.effort};
        await tx`INSERT INTO rpe_v5.rpe_seat_model_override(role,config,profile_id,updated_at)
          VALUES(${actor.role!},${JSON.stringify(config)}::text::jsonb,null,${Date.now()})
          ON CONFLICT(role) DO UPDATE SET config=rpe_seat_model_override.config||excluded.config,
          profile_id=null,updated_at=excluded.updated_at`;
        return advanceSettingsRevision(tx);
      });
      await c.owner!.providers.invalidateGuidance(revision);
    }
    return {...result,status:result.status};
  }
  return q.previewOnly?apply():command(c,q.opId,"hotswap",actor.id,q,apply);
}

const cas=obj({opId:id,runId:requiredText,seatId:id,callId:requiredText,expectedRevision:seq,digest:requiredText,
  verb:oneOf(["go_on_no_note","send_answer","approve","deny","approve_spend_limit","end_job",
    "resume_holder","supersede_requeue","hold_turn"]),answerText:opt(requiredText),nextSpendLimitUsd:opt(num({minimum:0}))});
type Answer=Static<typeof cas>;
interface Item {
  itemId:string;runId:string;seatId:string;seatDisplayName:string;callId:string;revision:number;digest:string;
  kind:string;promptText:string;choices?:readonly string[];createdAtMs:number;spendSnapshot?:unknown;claimHolderInfo?:unknown;
}
type Decision={item:Item;resolve:(q:Answer)=>Promise<void>};
async function resolveClaim(c:Context,run:CompanyRun,holder:ClaimHolder,verb:ClaimVerb) {
  const gate=run.claims ?? changed(),holderId=holder.holder_run_id;
  if (verb==="hold_turn") {
    return gate.resolve(holder,verb,async()=>{
      const result=await run.client.holdScope({scope:"session",runEpochId:run.runId,action:"hold"});
      if (!result.ok) changed();
    });
  }
  const match=holderId.startsWith(c.b+":") && /^(\d+):([^:]+):e(\d+)(?::|$)/.exec(holderId.slice(c.b.length+1));
  if (!match || !settlementPasses.some(({actor,stage})=>(actor==="stage-director" ? stage : actor)===holder.holder_stage)) changed();
  const target={...ref(c),turnSeq:Number(match[1]),takeId:match[2],pathEpoch:Number(match[3])};
  const [row]=await c.sql`select active_take_id,path_epoch from rpe_v5.rpe_chronicle_turn
    where world_id=${c.w} and branch_id=${c.b} and turn_seq=${target.turnSeq} limit 1`;
  if (!row || row.active_take_id!==target.takeId || row.path_epoch!==target.pathEpoch) changed();
  if (verb==="supersede_requeue") {
    return gate.resolve(holder,verb,async()=>{
      const result=await run.client.abortEpoch({runEpochId:runEpoch(target,target.pathEpoch),silent:true});
      if (!result.ok) changed();
      const room=await run.client.openRoom("company");
      try {
        const text=JSON.stringify(target);
        if (holder.holder_stage==="clerk") await room.postMessage({actorId:"lead",to:"clerk",delivery:"staged",stage:"post_release_b1",text});
        await room.postMessage({actorId:"lead",to:"keeper",delivery:"staged",stage:"post_release_b2",text});
      } finally {await room.close();}
    });
  }
  // Park the waiting turn while retrying the holder. Never run settlement
  // inside the gate's SELECT FOR UPDATE or behind the waiter's own claims.
  await gate.resolve(holder,verb,async()=>{
    const snap=run.client.getSnapshot(),targetId=holder.holder_seat;
    const actor=snap.actors.find(a=>a.id===targetId);
    if (actor?.standingPaused && !(await run.client.holdScope({scope:"standing_actor",targetId,action:"resume"})).ok) changed();
    const room=run.laneRoom(holder.holder_stage==="castlife"?"Stage Director":"World");
    const laneHold=snap.holds?.roomHolds[room],session=snap.holds?.sessionHold;
    if (session && !(await run.client.holdScope({scope:"session",runEpochId:session.runEpochId,action:"resume"})).ok) changed();
    if (laneHold && !(await run.client.holdScope({scope:"room",targetId:room,runEpochId:laneHold.runEpochId,action:"resume"})).ok) changed();
    const prior=snap.holds?.actorHolds[targetId];
    if (prior && !(await run.client.holdScope({scope:"actor",targetId,runEpochId:prior.runEpochId,action:"resume"})).ok) changed();
  });
  try {
    const signal=run.signal ?? c.signal;
    const executor:BlueprintExecutor={execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal})};
    const first=await runPhaseB1Settlement(c.sql,target,executor,signal);
    if (first.status!=="settled") changed();
    const hooks=c.owner!.providers.consolidation({...c,signal,session:active(c)?.sessionId});
    const last=await runPhaseB2Consolidation(c.sql,target,{...hooks,executor,signal});
    if (last.status!=="settled") changed();
  } finally {gate.resumeWait("resume_holder");}
}
async function decisions(c:Context,h:Head):Promise<Decision[]> {
  const t=active(c),run=t?.company,snap=run?.client.getSnapshot(),out:Decision[]=[];
  const seat=c.viewer.seatId ?? await pov(c,h.cut);
  const player=c.viewer.principalKind==="seat_player";
  const visible=(id:string)=>!player || id==="character:"+seat || id===seat;
  function add(item:Omit<Item,"digest"|"seatDisplayName">,resolve:Decision["resolve"],proof?:unknown) {
    if (!visible(item.seatId)) return;
    const display=snap?.actors.find(a=>a.id===item.seatId)?.name;
    const digest=hash([ref(c),h.n,item.runId,item.seatId,item.callId,item.revision,proof ?? item.promptText]);
    const view={...item,digest,seatDisplayName:open(c)?display ?? item.seatId:"Your decision"};
    if (!open(c)) {
      view.runId=hash([item.runId,c.b]);
      view.callId=hash([item.callId,c.b]);
      if (item.kind!=="player_question" && item.kind!=="pc_growth_approval") {
        view.promptText=item.kind==="spend_limit"?"Review the spending limit.":"Your turn needs a decision.";
        delete view.choices;
        delete view.claimHolderInfo;
      }
      if (item.seatId!=="character:"+seat && item.seatId!==seat) view.seatId="turn";
    }
    out.push({item:view,resolve});
  }
  if (run && snap) {
    for (const g of run.pending.values()) {
      const {resolve,...item}=g;
      if (player && g.kind==="outline_hold") continue;
      if (g.kind==="player_question" && !player) {
        const [delegate]=await c.sql`SELECT 1 FROM rpe_v5.rpe_seat_grant WHERE world_id=${c.w}
          AND branch_id=ANY(${[c.b,c.params.branchId]}::text[]) AND seat_id=${g.seatId.slice(10)}
          AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>${Date.now()}) LIMIT 1`;
        if (delegate) continue;
      }
      add(item,async q=>{
        if (run.pending.get(g.itemId)!==g) answered();
        if (g.kind==="player_question") {
          const answer=q.verb==="send_answer"?q.answerText:q.verb;
          if (answer!=="approve" && answer!=="deny") invalid();
          return resolve(answer);
        }
        if (q.verb!=="go_on_no_note" && q.verb!=="send_answer" || q.verb==="send_answer" && !q.answerText) invalid();
        await resolve(q.verb==="send_answer"?q.answerText!:"");
      });
    }
    const holder=run.claims?.contention;
    if (holder && !player) {
      const key=hash([run.runId,holder.claim_key,holder.lease_epoch]);
      add({itemId:key,runId:run.runId,seatId:"lead",callId:key,revision:holder.lease_epoch,kind:"claim_contention",
        promptText:"A paused or failed world update needs the same record.",createdAtMs:holder.createdAtMs,claimHolderInfo:holder,
        choices:["resume_holder","supersede_requeue","hold_turn"]},async({verb})=>{
        if (verb!=="resume_holder" && verb!=="supersede_requeue" && verb!=="hold_turn") invalid();
        await resolveClaim(c,run,holder,verb);
      });
    }
    for (const g of [...snap.pendingApprovals,...snap.pendingQuestions]) {
      if (g.runEpochId && g.runEpochId!==run.runId || player && g.kind!=="question") continue;
      const ask="question" in g;
      add({itemId:hash([g.id,g.taskId,g.callId]),runId:run.runId,seatId:g.actorId,callId:g.callId,
        revision:g.revision,kind:g.kind==="question"?"player_question":g.kind==="artifact_hold"?"outline_hold":
          g.kind==="spend_limit"?"spend_limit":"tool_consent",createdAtMs:g.createdAt,
        promptText:ask?g.question:g.kind==="spend_limit"?"Review the spending limit.":"Allow "+humanizeToolName(g.tool ?? "action")+"?",
        ...ask?{choices:g.choices}:{spendSnapshot:g.spendSnapshot}},async q=>{
        const base={taskId:g.taskId,key:g.key,callId:g.callId,expectedRevision:g.revision};
        let result;
        if (ask) {
          if (q.verb!=="go_on_no_note" && q.verb!=="send_answer" || q.verb==="send_answer" && !q.answerText) invalid();
          result=await run.client.answerQuestion({...base,action:q.verb==="go_on_no_note"?"pass_empty":"answer",
            answer:q.verb==="send_answer"?q.answerText:undefined});
        } else {
          const decision=q.verb;
          if (decision!=="approve" && decision!=="deny" && decision!=="approve_spend_limit" && decision!=="end_job") invalid();
          if ((g.kind==="spend_limit")!==(decision==="approve_spend_limit" || decision==="end_job") ||
            decision==="approve_spend_limit" && q.nextSpendLimitUsd!==undefined && !(q.nextSpendLimitUsd>(g.spendSnapshot?.currentUsd ?? 0))) invalid();
          result=await run.client.answerApproval({...base,digest:g.digest,decision,nextSpendLimitUsd:q.nextSpendLimitUsd});
        }
        if (result.status==="target_changed") changed(result);
        if (result.status!=="resolved") answered();
      },ask?g.question:g.digest);
    }
  }
  if (seat) {
    const [person]=await roster(c.sql,ref(c),[],[seat],h.at);
    const [grant]=await c.sql`SELECT 1 FROM rpe_v5.rpe_seat_grant WHERE world_id=${c.w}
      AND branch_id=ANY(${[c.b,c.params.branchId]}::text[]) AND seat_id=${seat}
      AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>${Date.now()}) LIMIT 1`;
    if (!person?.human || player!==!!grant) return out.sort((a,b)=>a.item.createdAtMs-b.item.createdAtMs);
    const proposals=await listPendingGrowthProposals(c.sql,{...ref(c),actorId:seat,limit:32});
    for (const p of proposals) {
      const actorId=seat;
      add({itemId:p.proposalId,seatId:actorId,runId:"growth-"+p.proposalId,callId:p.proposalId,
        kind:"pc_growth_approval",promptText:p.proposedText,revision:p.proposedAtTurnSeq,createdAtMs:0},async q=>{
        if (q.verb!=="approve" && q.verb!=="deny") invalid();
        const [person]=await roster(c.sql,ref(c),[],[actorId]);
        if (!person?.human) denied();
        const [grant]=await c.sql`SELECT 1 FROM rpe_v5.rpe_seat_grant WHERE world_id=${c.w}
          AND branch_id=ANY(${[c.b,c.params.branchId]}::text[]) AND seat_id=${actorId} AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at>${Date.now()}) LIMIT 1`;
        assertGrowthAuthority(person,c.viewer.principalKind,c.viewer.seatId,!!grant);
        await change(c,{expectedHeadSeq:h.n},(tx,turnSeq)=>resolveGrowthProposal(tx,{...ref(c),actorId,turnSeq,literaryTurnSeq:null,
          explicitShowrunnerEdit:true,callerPrincipal:c.viewer,proposalId:p.proposalId,decision:q.verb==="approve"?"accept":"strike"}));
      });
    }
  }
  return out.sort((a,b)=>a.item.createdAtMs-b.item.createdAtMs);
}
async function resolve(c:Context,q:Answer) {
  const {itemId}=c.params;
  await command(c,q.opId,"cas_resolve",itemId,q,async()=>{
    const h=await head(c,{}),pending=await decisions(c,h);
    const selected=pending.find(d=>d.item.itemId===itemId);
    if (!selected) answered();
    const {item}=selected;
    if (item.runId!==q.runId || item.seatId!==q.seatId || item.callId!==q.callId || item.revision!==q.expectedRevision) answered();
    if (q.digest!==item.digest) changed({current:item,headStateSeq:h.n});
    await selected.resolve(q);
    return {status:"resolved",itemId};
  });
  return {status:"resolved",itemId};
}

function paneKey(windowId:string,takeId?:string) {
  if (!panes.some(([key])=>key===windowId)) missing();
  return (windowId==="reply" || windowId==="outline") && takeId ? windowId+"-"+takeId:windowId;
}
async function windows(c:Context,h:Head,takeId?:string) {
  if (!takeId && h.cut.asOfTurnSeq) {
    takeId=(await takeAt(c.sql,{...ref(c),turnSeq:h.cut.asOfTurnSeq})).take_id;
  }
  const keys=panes.map(([key])=>paneKey(key,takeId));
  const desks=await deskRevisions(c.sql,h.cut,keys.slice(0,5));
  const rows=await c.sql`SELECT k,(SELECT split_part(d.key_value,':',3)::bigint FROM rph_documents d
    WHERE d.session_id=${h.cut.rphSessionId} AND d.kind='rph.artifact.revision' AND d.retired_at IS NULL
      AND starts_with(d.key_value,'artifact:'||k||':') ORDER BY d.id DESC LIMIT 1) revision
    FROM unnest(${keys.slice(5)}::text[]) k LIMIT 2`;
  const revs=new Map(rows.map(r=>[r.k,r.revision]));
  for (const d of desks) revs.set(d.win,d.revision);
  return panes.map(([windowId,title,seatId],i)=>({windowId,title,seatId,artifactId:keys[i],revision:Number(revs.get(keys[i]) ?? 0)}));
}
async function pane(c:Context,q:{revision?:number;byteOffset?:number;takeId?:string}) {
  const h=await head(c,{}),sessionId=h.cut.rphSessionId;
  const windowId=c.params.windowId;
  if (windowId!=="outline" && windowId!=="reply") return deskPane(c.sql,h.cut,paneKey(windowId),q.byteOffset ?? 0,q.revision);
  const take=q.takeId ?? active(c)?.takeId ?? (h.cut.asOfTurnSeq ? (await takeAt(c.sql,{...ref(c),turnSeq:h.cut.asOfTurnSeq})).take_id:undefined);
  const key="artifact:"+paneKey(c.params.windowId,take)+":";
  const [doc]=await c.sql`SELECT id,key_value FROM rph_documents WHERE session_id=${sessionId}
    AND kind='rph.artifact.revision' AND retired_at IS NULL AND
      ${q.revision===undefined?c.sql`starts_with(key_value,${key})`:c.sql`key_value=${key+q.revision}`}
      ORDER BY id DESC LIMIT 1`;
  if (!doc) missing();
  const part=await c.owner!.daemon.readPlane.readDocumentSlice({id:sessionId,documentId:Number(doc.id),
    byteOffset:q.byteOffset ?? 0,maxBytes:65536},withAbortSignal(c.signal,BACKGROUND_CONTEXT)) ?? missing();
  return {windowId:c.params.windowId,revision:Number(doc.key_value.slice(key.length)),takeId:take,...part};
}
async function perception(c:Context,h:Head,t?:ActiveTurnState) {
  const seatId=c.viewer.seatId ?? await pov(c,h.cut);
  const local={...c,viewer:{...c.viewer,seatId}};
  const {onStage}=await cast(local,h,undefined,seatId);
  const people=new Map(onStage.map(p=>[p.seatId,p]));
  const stream=projectActive(local,t,false,people);
  const placeId=seatId && people.get(seatId)?.placeId;
  const floor=graph.find(r=>r.method==="GET" && r.path.endsWith("/floor-plan"));
  const [plan,colors]=await Promise.all([
    placeId && floor?floor.run({...local,params:{...local.params,placeId}},{}).catch(error=>{
      if (error?.code==="not_found") return null;
      throw error;
    }):null,
    onStage.length?roster(c.sql,ref(c),[],onStage.map(p=>p.seatId),h.at):[],
  ]);
  const ink=new Map(colors.map(p=>[p.entityId,p.speakerColor]));
  return {onStageSpeakers:onStage.map(p=>({knownName:p.displayName,speakerColor:ink.get(p.seatId)})),
    roomFloorPlan:plan ?? undefined,streamedBeats:(stream?.completedBeats ?? []).map(({beatIndex,partName,proseLiteral,speakerSpans,artifacts})=>({
      beatIndex,text:proseLiteral,partName,artifacts,placeId:t?.completedBeats.find(p=>p.orderIndex===beatIndex)?.placeId,
      speakerSpans:speakerSpans.map(s=>({...s,speakerColor:ink.get(s.speakerEntityId) ?? s.speakerColor}))}))};
}
type Snapshot=ReturnType<SessionClient["getSnapshot"]>;
function observeHead(c:Context,seq:number) {
  return registry(c).observeHead(c.b,seq);
}
async function passiveState(c:Context,sessionId:string) {
  // RPH reserves event numbers in blocks. The end of a reservation is
  // NOT a published event. Retain the observed head above its durable floor.
  const docs=await c.sql`select d.kind,r.content::jsonb doc from rph_documents d cross join lateral (
      select content from rph_document_revisions where session_id=d.session_id and document_id=d.id and kind='base'
      order by seq desc limit 1) r
    where d.session_id=${sessionId} and d.kind in ('rph.holds','rph.event-seq') and d.scope_kind='session'
      and d.retired_at is null and d.owner_id=0 and d.key_value='' limit 2`;
  // The next 65,536 slots are reserved halfway through the current block.
  // A cold read must never jump past a session still using that earlier block.
  const sequence=docs.find(d=>d.kind==="rph.event-seq")?.doc;
  const floor=Math.max(0,Number(sequence?.reservedUntil ?? 0)-65536-32768);
  return {headEventSeq:observeHead(c,floor),holds:docs.find(d=>d.kind==="rph.holds")?.doc as Snapshot["holds"]};
}
async function receipts(c:Context) {
  const rows=await c.sql`select a.op_id,a.op_kind,a.status,a.target_key,a.updated_at,
      a.response_jsonb->>'targetLabel' label,a.response_jsonb->>'submissionId' input,s.status submission
    from (select * from rpe_v5.rpe_command_idempotency where world_id=${c.w} and branch_id=${c.b}
      order by updated_at desc,op_id desc limit 50) a
    left join lateral (select status from rph_submissions where session_id=a.observed_rev_jsonb->>'sessionId'
      and conversation_id=(a.observed_rev_jsonb->>'conversationId')::bigint and request_id=a.op_id limit 1) s
      on a.op_kind='steer' and a.status in ('waiting_to_send','held_at_seat')
      and a.observed_rev_jsonb->>'parked' is distinct from 'true'
    order by a.updated_at,a.op_id limit 50`;
  return rows.map(r=>({opId:r.op_id,kind:r.op_kind,targetLabel:r.label ?? r.target_key,updatedAtMs:Number(r.updated_at),
    status:r.submission==="done"?"acted_on":r.submission==="unanswered"?"rejected":
      r.submission==="placed" && active(c)?.company?.activeInputs.get(r.target_key)===Number(r.input)?"delivered_to_model":r.status}));
}
async function settlement(c:Context,h:Head) {
  const sql=c.sql;
  const cut=registry(c).supersededTurnSeq(c.b);
  const [row]=await sql`with slices as (${lineage(sql,h.cut)}), waiting as (
    select t.turn_seq,t.active_take_id,t.path_epoch,case when t.phase_b1_status<>'settled' then 'clerk'
      when k.provenance->>'settlementStage'=${settlementPasses[2].stage} then ${settlementPasses[2].stage}::text else 'keeper' end stage
    from slices l join rpe_v5.rpe_chronicle_turn t on t.world_id=${c.w} and t.branch_id=l.branch_id and t.committed_state_seq<=l.max_seq
    join rpe_v5.rpe_chronicle_take k on k.world_id=t.world_id and k.branch_id=t.branch_id and k.turn_seq=t.turn_seq and k.take_id=t.active_take_id
    where (t.phase_b1_status<>'settled' or t.phase_b2_status<>'settled')
      ${cut===undefined ? sql`` : sql`and t.turn_seq<${cut}`}
      and not exists(
      select from slices n join rpe_v5.rpe_chronicle_turn v on v.world_id=t.world_id and v.branch_id=n.branch_id
        and v.turn_seq=t.turn_seq and v.committed_state_seq<=n.max_seq where n.ord>l.ord)
    order by t.turn_seq limit 1
  ), latest as (
    select distinct on(p.promise_id) p.status,p.deleted,p.affected_workspace_ids from waiting w cross join slices l
    join rpe_v5.rpe_promise_ledger p on p.world_id=${c.w} and p.branch_id=l.branch_id and p.state_seq<=l.max_seq
    where p.literary_turn_seq=w.turn_seq and p.take_id=w.active_take_id and p.path_epoch=w.path_epoch
    order by p.promise_id,l.ord desc,p.state_seq desc
  ), pending as (select * from latest where not deleted and status in ('promised','claimed'))
  select turn_seq::float8 seq,stage,(select count(*)::int from pending) n,
    array(select distinct unnest(affected_workspace_ids) from pending order by 1) ids from waiting`;
  return {settlingTurnSeq:row?.seq ?? null,stage:row?.stage ?? "idle",pendingWorldDetailsCount:row?.n ?? 0,
    affectedWorkspaceIds:row?.ids ?? []};
}
async function board(c:Context,showSettling:boolean) {
  const h=await head(c,{}),t=active(c),run=t?.company;
  const settling=registry(c).settling.get(c.b)?.values().next().value;
  const snap=(run ?? settling?.company)?.client.getSnapshot();
  const [state,actors,queue]=await Promise.all([snap ?? passiveState(c,h.cut.rphSessionId),
    snap?.actors ?? c.owner!.daemon.readPlane.readActors(h.cut.rphSessionId),decisions(c,h)]);
  const live=liveSummary(c,h);
  const holds=state.holds,needsYouNow=queue.map(d=>d.item);
  const scoped={sessionHeld:!!holds?.sessionHold,roomHeldIds:open(c)?Object.keys(holds?.roomHolds ?? {}):[],
    actorHeldIds:open(c)?Object.keys(holds?.actorHolds ?? {}):[],
    standingPausedActorIds:open(c)?actors.filter(a=>a.standingPaused).map(a=>a.id):[]};
  const header={headStateSeq:h.n,headTurnSeq:h.cut.asOfTurnSeq,headEventSeq:observeHead(c,state.headEventSeq),
    holds:scoped,pollActive:!!t || live.settling};
  if (!open(c)) return {...header,view:{veil:"down",...await perception(c,h,t),needsYouNow,
    settlementStatus:live.settling?"updating":"idle",canStop:!!(t || settling),canSwitchToShowrunner:true}};
  const [revs,summaries,commandReceipts,summary]=await Promise.all([
    revisions(c,h.cut.rphSessionId,actors),windows(c,h,t?.takeId),receipts(c),settlement(c,h)]);
  const lanes=Object.keys(laneRoles).map(id=>{
    const laneId=id.toLowerCase().replaceAll(" ","-");
    const seatIds=run?.lanes.get(id) ?? actors.filter(a=>laneRoles[id as keyof typeof laneRoles].includes(a.id) ||
      id==="Cast" && a.id.startsWith("character:")).map(a=>a.id);
    return {laneId,label:id,seatIds,executionRev:groupRev("room:"+(run?.laneRoom(id) ?? "lane-"+laneId),seatIds,revs)};
  });
  const movement=run && [...run.movements.values()].find(m=>m.beatIndex===(run.currentDraftingBeatIndex || 1));
  const assignments=new Map((showSettling && movement ? [
    ...run!.sections.filter(b=>movement.feedsFromSectionIds.includes(b.id)).flatMap(b=>b.portrayals ?? []),
    ...movement.portrayals ?? []] : []).map(p=>[p.actorId.replace(/^character:/,""),p.portrayalMode]));
  const detail=showSettling ? live : undefined;
  const seats=actors.map(a=>{
    const s=t?.seats.get(a.id),metrics=run?.metrics.get(a.id);
    const roomHeld=Object.keys(holds?.roomHolds ?? {}).some(room=>snap?.rooms.some(r=>r.id===room && r.members.includes(a.id)) ||
      run && [...run.lanes].some(([lane,members])=>members.includes(a.id) && (run.laneRoom(lane)===room ||
        lane==="Reply" && room==="reply-amend")));
    const status=a.standingPaused || holds?.sessionHold || holds?.actorHolds[a.id] || roomHeld?"paused":
      needsYouNow.some(d=>d.seatId===a.id)?"asking":s?.status==="faulted"?"failed":s?.status==="ready"?"done":
      s?.currentTool?"tool":s?.status ?? "idle";
    const laneId=lanes.find(l=>l.seatIds.includes(a.id))?.laneId;
    const actorId=a.id.replace(/^character:/,"");
    const portrayalMode=showSettling && a.id.startsWith("character:") ?
      assignments.get(actorId) ?? (detail?.offscreenSimulations.some(s=>s.status==="running" && s.actorIds.includes(actorId)) ?
        "post_release_agent" : movement?.activeCastIds?.includes(actorId) || run?.lineActorId===actorId ||
          run?.lanes.get("Cast")?.includes(a.id) ? "dedicated_agent" : undefined) : undefined;
    return {seatId:a.id,portrayalMode,conversationId:String(run?.conversations.get(a.id) ?? a.conversationId),laneId,
      seatDisplayName:a.name,role:a.role,status,executionRev:revs.get(a.id),standingPaused:a.standingPaused,
      connectionName:s?.connectionName ?? a.model?.provider,modelId:s?.modelId ?? a.model?.modelId,effort:s?.effort ?? a.thinkingLevel,
      currentToolLabel:s?.currentTool && humanizeToolName(s.currentTool),cacheHitRatio:metrics?.cacheHitRatio,
      zoneTokens:metrics && [0,1,2,3].map(i=>metrics.zoneTokens[i] ?? 0)};
  }).filter(a=>a.laneId || a.seatId==="lead" || t?.seats.has(a.seatId))
    .sort((a,b)=>Number(b.seatId==="lead")-Number(a.seatId==="lead"));
  const activeSeats=seats.filter(s=>!["idle","done"].includes(s.status));
  const waitEdges=Object.values(snap?.waitGraph?.edges ?? {}).map(e=>({fromNodeId:e.waiterNodeId,toNodeIds:e.targetNodeIds,kind:e.kind}));
  return {...header,view:{veil:"showrunner",...detail,activeSeatCount:activeSeats.length,activeSeats,author:seats.find(s=>s.seatId==="lead"),
    runEnvelope:t ? {turnSeq:t.turnSeq,takeId:t.takeId,beatIndex:run?.currentDraftingBeatIndex || t.beat || 0,
    lastReleasedBeatIndex:run?.lastReleasedBeatIndex ?? 0,cutoffAfterBeatIndex:run?.cutoffAfterBeatIndex,
    pathEpoch:run?.pathEpoch ?? 1,stateSeq:t.headSeq,workflowId:run?.workflowId ?? t.workflowKind,startedAtMs:t.startedAtMs,
    executionRev:groupRev("session",actors.map(a=>a.id),revs)} : null,lanes,seats,knots:run?.knots ?? [],waitEdges,
    obligations:run?.view() ?? null,panes:summaries,holds:scoped,needsYouNow,commandReceipts,settlement:summary}};
}
async function events(c:Context,q:{afterEventSeq:number;limit?:number}) {
  if (!Number.isSafeInteger(q.afterEventSeq)) invalid();
  const t=active(c) ?? registry(c).settling.get(c.b)?.values().next().value,run=t?.company;
  if (!run) {
    const {headEventSeq}=await passiveState(c,(await head(c,{})).cut.rphSessionId);
    return {events:[],headEventSeq,gapDetected:q.afterEventSeq!==headEventSeq};
  }
  const input={afterEventSeq:q.afterEventSeq,limit:q.limit};
  const [result,typed]=await Promise.all([run.client.readEvents(input),open(c)?run.client.readActorEvents(input):undefined]);
  const page={...result,headEventSeq:observeHead(c,result.headEventSeq)};
  if (!typed) {
    const visible=await perception(c,await head(c,{}),t);
    return {...page,events:page.events.map(e=>({eventSeq:e.eventSeq,
      sourceId:"scene",sourceSeq:e.eventSeq,callId:"turn",kind:"structural",state:"changed"})),
      streamedBeats:visible.streamedBeats};
  }
  // RPH publishes both views on one watermark. A sparse actor page can
  // reach beyond this generic page. Drain only their common, complete prefix.
  const end=Math.min(typed.headEventSeq,page.events.at(-1)?.eventSeq ?? q.afterEventSeq);
  const seats=new Map(run.client.getSnapshot().actors.map(a=>[String(a.conversationId),a.id]));
  for (const [seat,id] of run.conversations) seats.set(String(id),seat);
  const bySeq=new Map(typed.events.map(e=>[e.eventSeq,e]));
  const actorEvents:(RphActorStreamEvent & {seatId?:string})[]=[],events=[];
  let size=1024;
  // Page at event boundaries only. A large tool result must never truncate
  // either projection or advance the reader beyond an unseen actor delta.
  for (const {text,state,...event} of page.events) {
    if (event.eventSeq>end) break;
    const generic={...event,status:state,...text!==undefined && {deltaText:text}};
    const actor=event.eventSeq>(t?.startEventSeq ?? 0) ? bySeq.get(event.eventSeq) : undefined;
    const typedEvent=actor && {...actor,seatId:seats.get(actor.conversationId)};
    size+=Buffer.byteLength(JSON.stringify([generic,typedEvent]));
    if (size>bytes && events.length) break;
    events.push(generic);
    if (typedEvent) actorEvents.push(typedEvent);
  }
  return {...page,gapDetected:page.gapDetected || typed.gapDetected,actorEvents,events};
}
const amend=obj({action:oneOf(["begin","save_relock","cancel"]),expectedRevision:seq,
  outlineDraft:opt(obj({beats:arr(obj({...movementFields,id,content:requiredText,placeId:opt(id),acousticZoneId:opt(id),members:opt(arr(id))}))}))});
export const liveControlRoutes:Route[]=[
  route("GET",live,"owner_any_veil",obj({peek}),(c,q)=>{const s=sheet(c,q.peek);return board(s,open(s));}),
  route("GET",live+"/events","owner_any_veil",obj({afterEventSeq:seq,limit:page.limit,peek}),
    (c,q)=>events(sheet(c,q.peek),q)),
  route("POST",live+"/steers","owner_any_veil",steer,steerSeat,"main"),
  route("PATCH",live+"/steers/:opId","owner",obj({text:requiredText}),(c,q)=>updateSteer(c,"edit",q.text),"main"),
  route("DELETE",live+"/steers/:opId","owner",empty,c=>updateSteer(c,"withdraw"),"main"),
  route("POST",live+"/steers/:opId/wake","owner",empty,c=>updateSteer(c,"wake"),"main"),
  route("GET",live+"/receipts/:opId","owner_any_veil",empty,c=>receipt(c,c.params.opId)),
  route("POST",live+"/holds","owner",holdAsk,holds,"main"),
  route("POST",live+"/hand-back","play",obj({opId:opt(id),turnSeq:opt(seq),takeId:opt(id),peek}),async(c,q)=>{
    if (q.peek==="true" && (!c.viewer.authenticated || c.viewer.principalKind!=="owner")) denied();
    const {cut}=await head(c,{});
    return {...q,sessionId:cut.rphSessionId};
  },"actor"),
  route("POST",live+"/stop","owner_any_veil",stopAsk,stop,"main"),
  route("POST",live+"/hotswap","owner",swapAsk,swap,"main"),
  route("POST",live+"/outline-hold","owner",obj({armed:bool(),turnSeq:opt(seq)}),async(c,q)=>{
    const observed=active(c);
    if (!observed || q.turnSeq!==undefined && q.turnSeq>observed.turnSeq) {
      return c.sql.begin(async tx=>{
        const h=await lockBranch(tx,ref(c)),running=active(c);
        // A fresh turn has not advanced the branch yet. A continuation
        // already owns the head. Intake reads this key after release.
        if (running && (running!==observed || running.status!=="running" || !running.company?.lockedRevision)) changed();
        const turnSeq=Math.max(h.lastTurnSeq,running?.turnSeq ?? 0)+1;
        if (q.turnSeq!==undefined && q.turnSeq!==turnSeq) changed();
        const now=Date.now(),opId="outline-hold:"+turnSeq;
        const written=await tx`insert into rpe_v5.rpe_command_idempotency
          (world_id,branch_id,op_id,op_kind,target_key,status,response_jsonb,created_at,updated_at)
          values(${c.w},${c.b},${opId},'hold','outline','acted_on',${tx.json({armed:q.armed,turnSeq})},${now},${now})
          on conflict(world_id,branch_id,op_id) do update set response_jsonb=excluded.response_jsonb,updated_at=excluded.updated_at
          where rpe_command_idempotency.target_key='outline' and rpe_command_idempotency.op_kind='hold'`;
        if (!written.count) changed();
        return {armed:q.armed,turnSeq};
      });
    }
    const {t,run}=current(c);
    if (q.turnSeq!==undefined && q.turnSeq!==t.turnSeq) changed();
    return run.arm(q.armed);
  },"main"),
  route("POST",live+"/outline-amend","owner",amend,(c,q)=>current(c).run.amend(q.action,q.expectedRevision,q.outlineDraft?.beats),"main"),
  route("GET",live+"/panes/:windowId","owner",obj({revision:opt(seq),byteOffset:opt(seq),takeId:opt(id)}),pane),
  route("GET",needs,"play",obj({cursor:page.cursor,limit:page.limit}),async(c,q)=>{
    const pending=await decisions(c,await head(c,{})),limit=q.limit ?? 50;
    const start=q.cursor?pending.findIndex(d=>d.item.itemId===q.cursor)+1:0;
    if (q.cursor && !start) changed();
    const items=pending.slice(start,start+limit).map(d=>d.item);
    return {items,nextCursor:start+limit<pending.length?items.at(-1)?.itemId:undefined};
  }),
  route("POST",needs+"/:itemId/resolve","play",cas,resolve,"main"),
  route("PATCH",branch+"/turns/:turnSeq/exclusion","owner_any_veil",obj({mode:oneOf(["coupled_pair","single_side"]),
    excludePlayerInput:bool(),excludeAiReply:bool()}),async(c,q)=>{
    const turnSeq=Number(c.params.turnSeq),target={...ref(c),turnSeq};
    const danglingExchangeWarning=q.excludePlayerInput!==q.excludeAiReply;
    if (q.mode==="coupled_pair" && danglingExchangeWarning) invalid("Choose the same setting for both halves of the turn.");
    await c.sql.begin(async tx=>{
      const h=await lockBranch(tx,target);
      await localizeTurn(tx,target,await takeAt(tx,target));
      const rows=await tx`UPDATE rpe_v5.rpe_chronicle_turn SET exclude_player_input=${q.excludePlayerInput},
        exclude_ai_reply=${q.excludeAiReply} WHERE world_id=${c.w} AND branch_id=${c.b} AND turn_seq=${turnSeq}`;
      if (!rows.count) missing();
      const cut=await advance(tx,{...target,expectedHeadSeq:h.headSeq,actorSeat:"owner"});
      await tx`with latest as (
        select distinct on(d.reality_id,d.horizon_id) d.* from (${lineage(tx,cut)}) l
        join rpe_v5.rpe_story_horizon d on d.world_id=${c.w} and d.branch_id=l.branch_id and d.state_seq<=l.max_seq
        order by d.reality_id,d.horizon_id,l.ord desc,d.state_seq desc)
        insert into rpe_v5.rpe_story_horizon (world_id,branch_id,reality_id,horizon_id,state_seq,literary_turn_seq,
          kind,title,payload_jsonb,due_clock_ms,discovered_by_seat_ids)
        select world_id,${c.b},reality_id,horizon_id,${cut.seq},literary_turn_seq,kind,title,
          payload_jsonb||'{"dirty":true}'::jsonb,due_clock_ms,discovered_by_seat_ids from latest
        where not deleted and payload_jsonb->>'dirty' is distinct from 'true'
          and (payload_jsonb ? 'digest' or horizon_id ~* '^(digest|lumibooks?)[:/.-]' or
            concat_ws(' ',payload_jsonb->>'kind',payload_jsonb->>'type',payload_jsonb->>'sourceKind',
              payload_jsonb->>'source',payload_jsonb->>'category') ~* '(digest|lumibooks?)')
          and ${turnSeq} between coalesce((payload_jsonb->>'fromTurnSeq')::bigint,(payload_jsonb->>'startTurnSeq')::bigint,0)
            and coalesce((payload_jsonb->>'toTurnSeq')::bigint,(payload_jsonb->>'endTurnSeq')::bigint,literary_turn_seq,${turnSeq})`;
    });
    c.owner?.flightLog?.info({...target,area:"turn",event:"chronicle.exclusion_updated",message:"Future prompt visibility changed."});
    return {turnSeq,...q,danglingExchangeWarning};
  },"main"),
  ...stage.filter(r=>r.path.startsWith(branch+"/staged-adjustments")).map(r=>({...r,
    path:r.path.replace("/staged-adjustments","/manual-edits")})),
];
