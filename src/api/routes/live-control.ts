// API `1.4, 3, 3.5. Reads use the resident turn or the passive read plane.
// A mutation reserves its operation before crossing the RPH boundary.
import { createHash } from "node:crypto";
import { arr,bool,num,obj,oneOf,opt,str,type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT,withAbortSignal } from "@earendil-works/chord/context";
import type { SessionClient } from "rp-harness";
import { laneRoles,type CompanyRun } from "../../pipeline/company";
import { roster,assertGrowthAuthority } from "../../pipeline/company/workflows";
import { lockBranch,localizeTurn,takeAt } from "../../pipeline/phase-a/store";
import { listPendingGrowthProposals,resolveGrowthProposal } from "../../minds/growth";
import { advanceSettingsRevision } from "../../guidance/revision";
import { abortTurn,humanizeToolName,turnsFor,type ActiveTurnState } from "../server/active-turns";
import { cast,projectActive } from "../server/scene";
import { pov } from "../server/blueprint";
import { branch,change,denied,empty,head,id,invalid,missing,page,ref,route,seq,type Context,type Head,type Route } from "../server/wire";
import { graph } from "./world-cast-wiki";
import { stage } from "./stage";

const live=branch+"/live",needs=branch+"/needs-you-now";
const hash=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
const registry=(c:Context)=>turnsFor(c.owner!.daemon);
const active=(c:Context)=>registry(c).active.get(c.b);
const open=(c:Context)=>c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open";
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
function targetActor(run:CompanyRun,id?:string) {
  const matches=run.client.getSnapshot().actors.filter(a=>a.id===(id==="author"?"lead":id) &&
    [...run.lanes.values()].some(ids=>ids.includes(a.id)));
  if (matches.length!==1) invalid("Choose one active seat.");
  return matches[0];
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
  return {...open(c) && row.response,opId,status:row.status,targetLabel:open(c)?row.response.targetLabel ?? row.target_key:"Turn",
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
    if (row.response.error) throw new LiveFault(row.response.error.code,row.response.error.message,row.response.error.status);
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
    await save(result.status,result);
    return result;
  } catch (error) {
    const fault=error instanceof LiveFault ? error:undefined;
    await save(fault?"rejected":"needs_check",fault?{error:{code:fault.code,message:fault.message,status:fault.status}}:{opId});
    throw error;
  }
}
const steer=obj({opId:id,target:obj({kind:oneOf(["seat","window","run_default"]),id:opt(id)}),text:requiredText,
  delivery:oneOf(["urgent_next_request","follow_up"]),idlePolicy:oneOf(["leave_idle","explicit_wake"]),observedEventSeq:seq});
async function steerSeat(c:Context,q:Static<typeof steer>) {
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
  const {client,run}=current(c);
  const scope=({run_all:"session",run_lane:"room",standing_seat:"standing_actor",run_seat:"actor"} as const)[q.scope];
  if (scope==="session" && q.targetId) invalid();
  const targetId=scope==="room"?lane(run,q.targetId).room:scope==="session"?undefined:targetActor(run,q.targetId).id;
  return command(c,q.opId,"hold",targetId ?? "session",q,async()=>{
    const result=await client.holdScope({scope,targetId,action:q.action,runEpochId:run.runId,expectedExecutionRev:q.expectedExecutionRev});
    if (!result.ok) changed({currentExecutionRev:result.currentExecutionRev});
    if (q.action==="resume" && scope==="session") run.claims?.resumeWait();
    return {...result};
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
  if (q.previewOnly) return open(c)?preview:{beforeReleaseCommitPoint:!t.committed};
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
    if (lead || q.scope==="run_all") return {...await abortTurn(c,t.turnSeq) as object};
    await Promise.all(actors.filter(a=>affectedSeats.includes(a.id)).map(async a=>{
      const child=await run!.client.openChild(a.conversationId);
      try { if (!await child.abort({})) changed(); } finally {await child.close();}
    }));
    return preview;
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
    const result=await client.hotSwapModel(ask);
    if (result.status==="invalid_effort") invalid("Choose an effort supported by this model.");
    if (!result.ok) changed(result);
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
    return {...result,swapStatus:result.status,status:"acted_on"};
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
          if (q.verb!=="approve" && q.verb!=="deny") invalid();
          return resolve(q.verb);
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
        await run.claims!.resolve(holder,verb,async action=>{
          if (action==="supersede_requeue") {
            const holderId=holder.holder_run_id;
            const target=holderId.startsWith(c.b+":") && /^(\d+):([^:]+):e(\d+)(?::|$)/.exec(holderId.slice(c.b.length+1));
            const [row]=target ? await c.sql`SELECT active_take_id,path_epoch FROM rpe_v5.rpe_chronicle_turn
              WHERE world_id=${c.w} AND branch_id=${c.b} AND turn_seq=${Number(target[1])} LIMIT 1`:[];
            if (!target || !row || row.active_take_id!==target[2] || Number(row.path_epoch)!==Number(target[3])) changed();
            const result=await run.client.abortEpoch({runEpochId:holderId,silent:true});
            if (!result.ok) changed();
            const room=await run.client.openRoom("company");
            try {
              const clerk=holder.holder_stage==="clerk";
              await room.postMessage({actorId:"lead",to:clerk?"clerk":"keeper",delivery:"staged",
                stage:clerk?"post_release_b1":"post_release_b2",
                text:JSON.stringify({...ref(c),turnSeq:Number(target[1]),takeId:target[2]})});
            } finally {await room.close();}
          } else {
            const hold=action==="hold_turn";
            const result=await run.client.holdScope({scope:hold?"session":"actor",targetId:hold?undefined:holder.holder_seat,
              runEpochId:hold?run.runId:holder.holder_run_id,action:hold?"hold":"resume"});
            if (!result.ok) changed();
          }
        });
      });
    }
    for (const g of [...snap.pendingApprovals,...snap.pendingQuestions]) {
      if (g.runEpochId && g.runEpochId!==run.runId || player && g.kind!=="question") continue;
      const ask="question" in g;
      add({itemId:hash([g.id,g.taskId,g.callId]),runId:run.runId,seatId:g.actorId,callId:g.callId,
        revision:g.revision,kind:g.kind==="question"?"player_question":g.kind==="artifact_hold"?"outline_hold":
          g.kind==="spend_limit"?"spend_limit":"tool_consent",createdAtMs:g.createdAt,
        promptText:ask?g.question:g.kind==="spend_limit"?"Review the spending limit.":"Allow "+g.tool+"?",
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
            decision==="approve_spend_limit" && !(q.nextSpendLimitUsd!>(g.spendSnapshot?.currentUsd ?? 0))) invalid();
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
        await change(c,{expectedHeadSeq:h.n},(tx,turnSeq)=>resolveGrowthProposal(tx,{...ref(c),actorId,turnSeq,
          explicitShowrunnerEdit:true,proposalId:p.proposalId,decision:q.verb==="approve"?"accept":"strike"}));
      });
    }
  }
  return out.sort((a,b)=>a.item.createdAtMs-b.item.createdAtMs);
}
async function resolve(c:Context,q:Answer) {
  const {itemId}=c.params;
  return command(c,q.opId,"cas_resolve",itemId,q,async()=>{
    const h=await head(c,{}),pending=await decisions(c,h);
    const selected=pending.find(d=>d.item.itemId===itemId);
    if (!selected) answered();
    const {item}=selected;
    if (item.runId!==q.runId || item.seatId!==q.seatId || item.callId!==q.callId || item.revision!==q.expectedRevision) answered();
    if (q.digest!==item.digest) changed({current:item,headStateSeq:h.n});
    await selected.resolve(q);
    return {itemId,resolved:true};
  });
}

function paneKey(windowId:string,takeId?:string) {
  if (!panes.some(([key])=>key===windowId)) missing();
  return (windowId==="reply" || windowId==="outline") && takeId ? windowId+"-"+takeId:windowId;
}
async function windows(c:Context,h:Head,takeId?:string) {
  if (!takeId && h.cut.asOfTurnSeq) {
    const [head]=await c.sql`SELECT active_take_id FROM rpe_v5.rpe_chronicle_turn
      WHERE world_id=${c.w} AND branch_id=${c.b} AND turn_seq=${h.cut.asOfTurnSeq} LIMIT 1`;
    takeId=head?.active_take_id;
  }
  const keys=panes.map(([key])=>paneKey(key,takeId));
  const rows=await c.sql`SELECT k,(SELECT split_part(d.key_value,':',3)::bigint FROM rph_documents d
    WHERE d.session_id=${h.cut.rphSessionId} AND d.kind='rph.artifact.revision' AND d.retired_at IS NULL
      AND starts_with(d.key_value,'artifact:'||k||':') ORDER BY d.id DESC LIMIT 1) revision
    FROM unnest(${keys}::text[]) k LIMIT ${keys.length}`;
  const revs=new Map(rows.map(r=>[r.k,r.revision]));
  return panes.map(([windowId,title,seatId],i)=>({windowId,title,seatId,artifactId:keys[i],revision:Number(revs.get(keys[i]) ?? 0)}));
}
async function pane(c:Context,q:{revision?:number;byteOffset?:number;takeId?:string}) {
  const h=await head(c,{}),sessionId=h.cut.rphSessionId;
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
  return {onStageSpeakers:onStage.map(p=>({seatId:p.seatId,knownName:p.displayName,speakerColor:ink.get(p.seatId)})),
    roomFloorPlan:plan,streamedBeats:stream?.completedBeats ?? []};
}
async function board(c:Context) {
  const h=await head(c,{}),t=active(c),run=t?.company,snap=run?.client.getSnapshot();
  const settling=registry(c).settling.get(c.b)?.values().next().value;
  const header={headStateSeq:h.n,headTurnSeq:h.cut.asOfTurnSeq,headEventSeq:snap?.headEventSeq ?? 0};
  const needsYouNow=(await decisions(c,h)).map(d=>d.item);
  if (!open(c)) return {...header,view:{veil:"down",...await perception(c,h,t),needsYouNow,
    settlementStatus:settling?"updating":"idle",canStop:true,canSwitchToShowrunner:true}};
  const actors=snap?.actors ?? await c.owner!.daemon.readPlane.readActors(h.cut.rphSessionId);
  const [revs,summaries,pending]=await Promise.all([revisions(c,h.cut.rphSessionId,actors),windows(c,h,t?.takeId),
    c.sql`SELECT count(DISTINCT promise_id)::int n,array_agg(DISTINCT w) FILTER (WHERE w IS NOT NULL) ids FROM (
      SELECT DISTINCT ON(promise_id) promise_id,status,affected_workspace_ids,deleted FROM rpe_v5.rpe_promise_ledger
      WHERE world_id=${c.w} AND branch_id=${c.b} AND literary_turn_seq=${settling?.turnSeq ?? h.cut.asOfTurnSeq}
      ORDER BY promise_id,state_seq DESC) p LEFT JOIN LATERAL unnest(affected_workspace_ids) w ON true
      WHERE NOT deleted AND status IN ('promised','claimed')`]);
  const holds=snap?.holds;
  const seats=actors.map(a=>{
    const s=t?.seats.get(a.id),metrics=run?.metrics.get(a.id);
    const roomHeld=Object.keys(holds?.roomHolds ?? {}).some(room=>snap?.rooms.some(r=>r.id===room && r.members.includes(a.id)) ||
      run && [...run.lanes].some(([lane,members])=>members.includes(a.id) && (run.laneRoom(lane)===room ||
        lane==="Reply" && room==="reply-amend")));
    const status=a.standingPaused || holds?.sessionHold || holds?.actorHolds[a.id] || roomHeld?"paused":
      needsYouNow.some(d=>d.seatId===a.id)?"asking":s?.status==="faulted"?"failed":s?.status==="ready"?"done":
      s?.currentTool?"tool":s?.status ?? "idle";
    return {seatId:a.id,seatDisplayName:a.name,role:a.role,status,executionRev:revs.get(a.id),standingPaused:a.standingPaused,
      connectionName:s?.connectionName ?? a.model?.provider,modelId:s?.modelId ?? a.model?.modelId,effort:s?.effort ?? a.thinkingLevel,
      currentToolLabel:s?.currentTool && humanizeToolName(s.currentTool),...metrics};
  });
  const lanes=Object.keys(laneRoles).map(id=>{
    const seatIds=run?.lanes.get(id) ?? actors.filter(a=>laneRoles[id as keyof typeof laneRoles].includes(a.role ?? a.id)).map(a=>a.id);
    return {id:id.toLowerCase().replaceAll(" ","-"),label:id,seatIds,
      executionRev:groupRev("room:"+(run?.laneRoom(id) ?? "lane-"+id.toLowerCase().replaceAll(" ","-")),seatIds,revs)};
  });
  const waitEdges=Object.values(snap?.waitGraph?.edges ?? {}).map(e=>({fromNodeId:e.waiterNodeId,toNodeIds:e.targetNodeIds,kind:e.kind}));
  return {...header,view:{veil:"showrunner",runEnvelope:t && {turnSeq:t.turnSeq,takeId:t.takeId,beatIndex:t.beat ?? 0,
    pathEpoch:run?.pathEpoch,stateSeq:t.headSeq,workflowId:run?.workflowId,runId:run?.runId,
    executionRev:groupRev("session",actors.map(a=>a.id),revs)},lanes,seats,knots:run?.knots ?? [],waitEdges,
    obligations:run?.view(),panes:summaries,holds,needsYouNow,settlement:{settlingTurnSeq:settling?.turnSeq,
      stage:settling?settling.phase==="b2"?"keeper":"clerk":"idle",pendingWorldDetailsCount:pending[0].n,
      affectedWorkspaceIds:pending[0].ids ?? []}}};
}
async function events(c:Context,q:{afterEventSeq:number;limit?:number}) {
  const t=active(c) ?? registry(c).settling.get(c.b)?.values().next().value,run=t?.company;
  if (!run) return {events:[],headEventSeq:0,gapDetected:q.afterEventSeq!==0};
  const page=await run.client.readEvents(q);
  if (!open(c)) {
    const visible=await perception(c,await head(c,{}),t);
    return {...page,events:page.events.filter(e=>e.kind==="structural").map(e=>({eventSeq:e.eventSeq,
      sourceId:"scene",sourceSeq:e.eventSeq,callId:"turn",kind:"structural",state:"changed"})),
      streamedBeats:visible.streamedBeats};
  }
  return {...page,events:page.events.map(({text,...event})=>({...event,...text!==undefined && {deltaText:text.toWellFormed()}}))};
}
const amend=obj({action:oneOf(["begin","save_relock","cancel"]),expectedRevision:seq,
  outlineDraft:opt(obj({beats:arr(obj({id,content:requiredText,placeId:opt(id),acousticZoneId:opt(id),members:opt(arr(id))}))}))});
export const liveControlRoutes:Route[]=[
  route("GET",live,"owner_any_veil",empty,board),
  route("GET",live+"/events","owner_any_veil",obj({afterEventSeq:seq,limit:page.limit}),events),
  route("POST",live+"/steers","owner",steer,steerSeat,"main"),
  route("PATCH",live+"/steers/:opId","owner",obj({text:requiredText}),(c,q)=>updateSteer(c,"edit",q.text),"main"),
  route("DELETE",live+"/steers/:opId","owner",empty,c=>updateSteer(c,"withdraw"),"main"),
  route("POST",live+"/steers/:opId/wake","owner",empty,c=>updateSteer(c,"wake"),"main"),
  route("GET",live+"/receipts/:opId","owner_any_veil",empty,c=>receipt(c,c.params.opId)),
  route("POST",live+"/holds","owner",holdAsk,holds,"main"),
  route("POST",live+"/stop","owner_any_veil",stopAsk,stop,"main"),
  route("POST",live+"/hotswap","owner",swapAsk,swap,"main"),
  route("POST",live+"/outline-hold","owner",obj({armed:bool(),turnSeq:opt(seq)}),async(c,q)=>{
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
  route("PATCH",branch+"/turns/:turnSeq/exclusion","owner",obj({mode:oneOf(["coupled_pair","single_side"]),
    excludePlayerInput:bool(),excludeAiReply:bool()}),async(c,q)=>{
    const turnSeq=Number(c.params.turnSeq),target={...ref(c),turnSeq};
    const danglingExchangeWarning=q.excludePlayerInput!==q.excludeAiReply;
    if (q.mode==="coupled_pair" && danglingExchangeWarning) invalid("Choose the same setting for both halves of the turn.");
    await c.sql.begin(async tx=>{
      await lockBranch(tx,target);
      await localizeTurn(tx,target,await takeAt(tx,target));
      const rows=await tx`UPDATE rpe_v5.rpe_chronicle_turn SET exclude_player_input=${q.excludePlayerInput},
        exclude_ai_reply=${q.excludeAiReply} WHERE world_id=${c.w} AND branch_id=${c.b} AND turn_seq=${turnSeq}`;
      if (!rows.count) missing();
    });
    c.owner?.flightLog?.info({...target,area:"turn",event:"chronicle.exclusion_updated",message:"Future prompt visibility changed."});
    return {turnSeq,...q,danglingExchangeWarning};
  },"main"),
  ...stage.filter(r=>r.path.startsWith(branch+"/staged-adjustments")).map(r=>({...r,
    path:r.path.replace("/staged-adjustments","/manual-edits")})),
];
