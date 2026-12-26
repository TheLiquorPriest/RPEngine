// CORE `6.1–4 and API §3.5. RPH owns room leases, wait edges and the
// artifact CAS. This ledger joins the outline and its separate reply parts.
import { createHash } from "node:crypto";
import type { Sql } from "postgres";
import type { BranchRef, Beat } from "../phase-a/store";
import { seatId, type SessionClient } from "rp-harness";
import { problem } from "../phase-a/store";
import type { PromiseFiling } from "../promises";
import { attributedActs, spiritTriggers, violation, type Participant, type CompanyPlan } from "./workflows";
import type { ClaimGate } from "../claims";

export const laneRoles={
  Author:["lead"],GM:["gm","co-gm","referee"],Story:["co-writer"],
  "Stage Director":["stage-director"],Reply:["narrator","editor"],Cast:["character","ensemble","understudy"],
  World:["clerk","keeper"],
};
type Movement=CompanyPlan["movements"][number] & {
  readiness:"drafting"|"anchored"|"superseded"|"released";revision:number;
};
type Swap=Parameters<SessionClient["hotSwapModel"]>[0];
type Objection=Awaited<ReturnType<typeof import("../../minds/growth").raiseCastObjection>>;
export type ReviewedObjection=Omit<Objection,"disposition"> & {disposition:Exclude<Objection["disposition"],"pending">};
export type Filing=Omit<PromiseFiling,"sovereigntyPole"> & {actorSeat:string;sovereigntyPole?:PromiseFiling["sovereigntyPole"]};
type Section=CompanyPlan["beats"][number];
type Gate={itemId:string;runId:string;seatId:string;callId:string;revision:number;createdAtMs:number;
  kind:"outline_hold"|"player_question";promptText:string;choices?:string[];resolve:(answer:string)=>Promise<void>};
export class CompanyRun {
  workflowId="auto";
  planStateSeq?:number;
  asOfStateSeq?:number;
  replayBranch?:()=>Promise<string>;
  readonly deskWrites=new Map<string,{branchId:string;stateSeq:number}>();
  scenePlaceId?:string;
  pacingPosture:import("../../kernel/types").PacingPosture="adaptive";
  private published=new Set<string>();
  lastReleasedBeatIndex=0;
  currentDraftingBeatIndex=0;
  cutoffAfterBeatIndex?:number;
  private publishing?:Promise<void>;
  readonly cutoff=new AbortController();
  private cancelling?:Promise<void>;
  get atCutoff() {return this.cutoffAfterBeatIndex!==undefined && this.lastReleasedBeatIndex>=this.cutoffAfterBeatIndex;}
  get unplayed() {
    return this.cutoffAfterBeatIndex===undefined ? [] : [...this.movements.values()].slice(this.cutoffAfterBeatIndex);
  }
  private async cancelSuffix() {
    const actorIds=[...this.conversations.keys()];
    const conversationIds=new Set(this.conversations.values());
    this.cutoff.abort(problem("movement_not_ready",409));
    const client=this.client as SessionClient & {cutoffActors?(q:{actorIds:string[];reason:string}):Promise<{ok?:boolean}>};
    if (client.cutoffActors && actorIds.length) {
      const result=await client.cutoffActors({actorIds,reason:"hand_back"});
      if (result?.ok===false) throw problem("target_changed",409);
    } else {
      const aborted=await client.abortEpoch({runEpochId:this.runId,silent:true});
      if (!aborted.ok) throw problem("target_changed",409);
      for (const id of conversationIds) {
        const child=await client.openChild(id);
        try {await child.abort({});} finally {await child.close();}
      }
    }
    this.audit?.("turn.hand_back","Stopped work beyond the released movement.",{
      cutoffAfterBeatIndex:this.cutoffAfterBeatIndex,actors:actorIds.length});
  }
  async handBack() {
    if (this.publishing) await this.publishing;
    if (this.cutoffAfterBeatIndex!==undefined) {
      await this.cancelling;
      return {cutoffAfterBeatIndex:this.cutoffAfterBeatIndex};
    }
    if (this.closed || this.direct || this.retelling || this.held || this.changing || !this.movements.size)
      throw problem("target_changed",409);
    this.cutoffAfterBeatIndex=Math.max(1,this.lastReleasedBeatIndex || this.currentDraftingBeatIndex);
    this.changed?.();
    if (this.atCutoff) await (this.cancelling??=this.cancelSuffix());
    return {cutoffAfterBeatIndex:this.cutoffAfterBeatIndex};
  }
  async finishCutoff() {
    if (!this.atCutoff) return;
    await (this.cancelling??=this.cancelSuffix());
    for (const movement of this.unplayed) this.movements.delete(movement.partId);
    this.changed?.();
  }
  unplayedNote?:string;
  async publish(partId:string,write:()=>Promise<void>) {
    await this.ready();
    if (this.held || this.atCutoff || this.publishing) throw problem("movement_not_ready",409);
    const movement=this.movements.get(partId);
    if (movement && movement.readiness!=="anchored") throw problem("movement_not_ready",409);
    this.publishing=write().then(()=>{
      if (movement) {
        this.published.add(partId);
        this.lastReleasedBeatIndex=this.published.size;
      }
    });
    try {await this.publishing;} finally {this.publishing=undefined;}
  }
  restorePrefix(ids:string[]) {
    for (const id of ids) if (this.movements.has(id)) this.published.add(id);
    this.lastReleasedBeatIndex=this.published.size;
  }
  normalizeSections(beats:Section[]) {
    return beats.map((b,index):Section=>({...b,placeId:b.placeId ?? this.scenePlaceId,
      beatIndex:b.beatIndex ?? index+1,partName:b.partName ?? b.id,
      activeCastIds:b.activeCastIds ?? b.members ?? [],
      thresholdClass:b.thresholdClass ?? (b.members?.length || b.activeCastIds?.length || b.stakesSummary ? "lived":"elastic")}));
  }
  readonly filings=new Map<string,Filing>();
  retelling=false;
  readonly objections:Objection[]=[];
  readonly reviewedObjections:ReviewedObjection[]=[];
  readonly modelOverrides=new Map<string,Pick<Swap,"model"|"thinkingLevel"|"sampling">>();
  private configs=new Map<string,Promise<void>>();
  private approvals=new Set<string>();
  private approvedBids=new Map<string,number>();
  private beatApprovals=new Map<string,{revision:number;person:Participant;speech?:string}>();
  readonly conversations=new Map<string,number>();
  private watchedHolds=new Set<string>();
  private authorAmending=false;
  private amendReason?:string;
  private lockBusy=false;
  private workflow?:Parameters<SessionClient["setWorkflow"]>[0];
  armed=false;
  closed=false;
  lockedRevision=0;
  draftRevision?:number;
  lineActorId?:string;
  writing?:string;
  editing?:string;
  reviewing=false;
  readonly editorNotes=new Map<string,string>();
  releaseRequested?:{through:string;revision:number};
  get holdingReply() {return !!this.held;}
  get amendingByAuthor() {return this.authorAmending;}
  async disposeAmendment() {
    if (!this.held) return;
    try {
      if (this.draftRevision!==undefined) {
        const result=await this.client.mutateArtifact({action:"cancelAmend",artifactId:this.outlineId,
          expectedDraftRevision:this.draftRevision});
        if (!result.ok) throw problem("target_changed",409);
      }
    } finally {
      const resumed=await this.client.holdScope({scope:"room",targetId:"reply-amend",action:"resume",runEpochId:this.runId});
      if (!resumed.ok) throw problem("target_changed",409);
      this.held.resolve();
      this.held=undefined;
    }
  }
  direct=false;
  claims?:ClaimGate;
  sections:Section[]=[];
  movements=new Map<string,Movement>();
  pending=new Map<string,Gate>();
  knots:{id:string;beatIndex:number;acousticZoneId:string;joinedAtSeq:number;partedAtSeq?:number;members:string[]}[]=[];
  lanes=new Map<string,string[]>();
  metrics=new Map<string,{zoneTokens:Record<string,number>;cacheHitRatio:number}>();
  private held?:ReturnType<typeof Promise.withResolvers<void>>;
  private changing=false;
  private released=new Set<string>();
  private replacing=new Set<string>();
  replacingPart(partId:string) {return this.replacing.has(partId);}
  private closedFeeds=new Set<string>();
  readonly outlineId:string;
  readonly replyId:string;
  constructor(readonly client:SessionClient,readonly runId:string,readonly takeId:string,readonly pathEpoch:number,
    readonly signal?:AbortSignal,readonly changed?:()=>void,
    readonly audit?:(event:string,message:string,data?:Record<string,unknown>)=>void,
    readonly artifactKey=takeId) {
    this.outlineId="outline-"+artifactKey;
    this.replyId="reply-"+artifactKey;
  }
  async configure<T>(actor:string,work:()=>Promise<T>) {
    const prior=this.configs.get(actor),done=Promise.withResolvers<void>();
    this.configs.set(actor,done.promise);
    await prior;
    try {return await work();}
    finally {
      done.resolve();
      if (this.configs.get(actor)===done.promise) this.configs.delete(actor);
    }
  }
  hotSwapModel(ask:Swap) {
    return this.configure(ask.actorId,async()=>{
      this.signal?.throwIfAborted();
      const result=await this.client.hotSwapModel({...ask,persistDefault:ask.persistDefault ?? false});
      if (!result.ok || ask.previewOnly || result.status==="preview") return result;
      const {actorId,model}=ask,prior=this.modelOverrides.get(actorId);
      const thinkingLevel=ask.thinkingLevel ?? prior?.thinkingLevel;
      const sampling=ask.sampling===undefined ? prior?.sampling : ask.sampling;
      this.modelOverrides.set(actorId,{model,thinkingLevel,sampling});
      this.audit?.("model.hot_swapped","Seat model changed.",{actorId,modelId:model.modelId,connectionId:model.provider,
        thinkingLevel,temperature:sampling?.temperature,status:result.status,configGeneration:result.configGeneration});
      this.changed?.();
      return result;
    });
  }
  async pauseClaims(actorId:string) {
    this.watchedHolds.add(actorId);
    await this.claims?.yield("paused");
    this.observeHolds();
  }
  observeHolds() {
    if (!this.watchedHolds.size) return;
    const {actors,rooms,holds}=this.client.getSnapshot();
    for (const actor of this.watchedHolds) {
      const held=holds?.sessionHold?.runEpochId===this.runId || holds?.actorHolds[actor]?.runEpochId===this.runId ||
        actors.some(a=>a.id===actor && a.standingPaused) ||
        rooms.some(r=>holds?.roomHolds[r.id]?.runEpochId===this.runId && r.members.includes(seatId(actor)));
      if (!held) this.watchedHolds.delete(actor);
    }
    if (!this.watchedHolds.size) void this.claims?.resumePaused()?.catch(()=>{
      this.audit?.("lease.fault","Structural claims could not resume.");
    });
  }
  laneRoom(lane:string) {
    return lane==="Cast"?"lane-cast-"+this.takeId:"lane-"+lane.toLowerCase().replaceAll(" ","-");
  }
  activeInputs=new Map<string,number>();
  async wait(promise:Promise<void>) {
    const signal=this.signal ? AbortSignal.any([this.signal,this.cutoff.signal]) : this.cutoff.signal;
    signal.throwIfAborted();
    const stop=Promise.withResolvers<never>();
    const abort=()=>stop.reject(signal.reason);
    signal.addEventListener("abort",abort,{once:true});
    try { await Promise.race([promise,stop.promise]); }
    finally { signal.removeEventListener("abort",abort); }
  }
  async ask(kind:Gate["kind"],seatId:string,promptText:string,revision:number,decisionKey=promptText) {
    const itemId=createHash("sha256").update(JSON.stringify([this.runId,kind,seatId,decisionKey,revision])).digest("hex");
    const artifactId="gate-"+itemId,ready=Promise.withResolvers<void>(),client=this.client;
    const prior=await client.readArtifact({id:artifactId});
    const saved=prior?.parts?.find(p=>p.partId==="answer");
    if (saved) return String(JSON.parse(saved.content).answer);
    const existing=prior ?? (await client.mutateArtifact({action:"create",kind:"PlayerDecision",artifactId,
      membrane:{allowSeats:["lead"]}})).artifact;
    if (!existing) throw problem("target_changed",409);
    const question=prior?.parts?.find(p=>p.partId==="question");
    const current=question?existing:(await client.mutateArtifact({action:"upsertPart",artifactId,partId:"question",
      authorSeatId:"lead",expectedRevision:existing.revision,content:JSON.stringify({kind,promptText,seatId,revision})})).artifact;
    if (!current) throw problem("target_changed",409);
    let answer="";
    this.pending.set(itemId,{itemId,runId:this.runId,seatId,callId:itemId,revision:current.revision,
      createdAtMs:question?.updatedAt ?? Date.now(),kind,promptText,...kind==="player_question" && {choices:["approve","deny"]},
      resolve:async value=>{
        const result=await client.mutateArtifact({action:"upsertPart",artifactId,partId:"answer",authorSeatId:"lead",
          expectedRevision:current.revision,content:JSON.stringify({answer:value})});
        if (!result.ok) throw problem("already_answered",409);
        answer=value;
        this.pending.delete(itemId);
        ready.resolve();
      }});
    this.changed?.();
    try { await this.wait(ready.promise);return answer; }
    finally {this.pending.delete(itemId);this.changed?.();}
  }
  approved=(actorId:string,action:string)=>{
    const beat=this.beatApprovals.get(actorId);
    if (beat?.revision!==this.lockedRevision) return false;
    const categories=spiritTriggers(beat.person,action);
    return categories.length ? categories.every(category=>
      this.approvals.has(JSON.stringify([actorId,category,beat.revision]))) : action===beat.speech;
  };
  async confirmSpirit(person:Participant,text:string,bid=true) {
    if (!person.human || person.mode!=="spirit") return false;
    const revision=this.lockedRevision;
    const keys=spiritTriggers(person,text).map(category=>JSON.stringify([person.entityId,category,revision]));
    if (!keys.length) return false;
    const pending=keys.filter(key=>!this.approvals.has(key));
    if (pending.length) {
      if (await this.ask("player_question","character:"+person.entityId,text,revision,JSON.stringify(pending))!=="approve") violation();
      if (revision!==this.lockedRevision) throw problem("target_changed",409);
      for (const key of pending) this.approvals.add(key);
    }
    if (bid) this.approvedBids.set(person.entityId,revision);
    return true;
  }
  async checkMandates(beat:Beat,cast:readonly Participant[]) {
    // agency() immediately checks these same attributions. Carry a bid to
    // its speaker's beat only, never to an unrelated mutation or later line.
    const revision=this.lockedRevision,acts=attributedActs(beat);
    this.beatApprovals.clear();
    for (const {actorId,action} of acts) {
      const person=cast.find(p=>p.entityId===actorId);
      if (!person || !person.human || person.mode!=="spirit") continue;
      const triggered=await this.confirmSpirit(person,action,false);
      if (revision!==this.lockedRevision) throw problem("target_changed",409);
      if (!triggered && this.approvedBids.get(actorId)!==revision) continue;
      this.beatApprovals.set(actorId,{revision,person});
    }
    for (const {actorId,action,channel} of acts) {
      const approval=this.beatApprovals.get(actorId);
      if (approval && channel==="speech") approval.speech=action;
      this.approvedBids.delete(actorId);
    }
  }
  async arm(armed:boolean) {
    if (this.direct || ["line","ruling"].includes(this.workflowId)) throw problem("outline_free_workflow",422);
    if (this.lockedRevision) return {alreadyLocked:true,lockedRevision:this.lockedRevision,options:["amend_outline","hold_next_turn"]};
    this.armed=armed;
    if (!armed) for (const g of this.pending.values()) if (g.kind==="outline_hold") await g.resolve("");
    return {armed};
  }
  async openKnots(plan:CompanyPlan,available:Set<string>,close:AsyncDisposableStack) {
    for (const [beatIndex,b] of plan.beats.entries()) {
      if (!b.members?.length) continue;
      if (b.members.some(m => !available.has(m))) throw problem("seat_forbidden", 403);
      const acousticZoneId = b.acousticZoneId?.trim() || (b.placeId ? "place:" + b.placeId : "scene");
      const partitionKey = JSON.stringify([this.runId, beatIndex, acousticZoneId]);
      const id="knot-"+this.takeId+"-"+beatIndex;
      const {client}=this;
      if (!client.getSnapshot().rooms.some(r=>r.id===id))
        await client.createChannel({id,archetype:"private",members:["lead","stage-director"]});
      const room=await client.openRoom(id);
      const members=b.members.map(id=>"character:"+id);
      const knot:CompanyRun["knots"][number]={id,beatIndex,acousticZoneId,
        joinedAtSeq:client.getSnapshot().headEventSeq,members:[]};
      this.knots.push(knot);
      close.defer(async()=>{
        try {
          await Promise.all(knot.members.map(actorId=>room.removeMember({actorId})));
          knot.partedAtSeq=client.getSnapshot().headEventSeq;
        } finally {await room.close();}
      });
      for (const actorId of members) {
        if (!await room.addMember({actorId,partitionKey})) throw problem("seat_forbidden",403);
        knot.members.push(actorId);
      }
      knot.joinedAtSeq=client.getSnapshot().headEventSeq;
    }
  }
  async bind(workflow:Parameters<SessionClient["setWorkflow"]>[0]) {
    if (!await this.client.setWorkflow(workflow)) throw problem("invalid_workflow",409);
    this.workflow=workflow;
  }
  async lockOutline(beats:Section[],expectedRevision?:number,recovery=false) {
    beats=this.normalizeSections(beats);
    if (this.closed || this.direct || this.lockBusy || this.lockedRevision || ["line","ruling"].includes(this.workflowId))
      throw problem("target_changed",409);
    if (!beats.length || beats.some(b=>!b.content.trim()) || new Set(beats.map(b=>b.id)).size!==beats.length)
      throw problem("missing_outline",409);
    if ([...this.movements.values()].some(m=>m.feedsFromSectionIds.some(id=>!beats.some(b=>b.id===id))))
      throw problem("invalid_workflow",409);
    this.lockBusy=true;
    const {client,outlineId:artifactId}=this;
    const author="lead";
    try {
      const prior=await client.readArtifact({id:artifactId});
      if (prior && prior.kind!=="BeatOutline" || !recovery && (prior?.revision ?? 0)!==(expectedRevision ?? 0))
        throw problem("target_changed",409);
      if (recovery && prior?.locked) {
        this.lockedRevision=prior.lockedRevision ?? prior.revision;
        this.sections=this.normalizeSections((prior.parts ?? []).map(p=>({...beats.find(b=>b.id===p.partId),...p.metadata,id:p.partId,content:p.content})));
      } else {
        if (prior?.locked || prior?.lockState==="amending" || prior?.parts?.some((p,i)=>p.partId!==beats[i]?.id))
          throw problem("target_changed",409);
        const create=prior ?? (await client.mutateArtifact({action:"create",kind:"BeatOutline",artifactId,
          expectedRevision:0,membrane:{allowSeats:[author,"co-writer","gm","co-gm","stage-director","narrator","editor"]}})).artifact;
        if (!create) throw problem("invalid_artifact",409);
        let revision=create.revision;
        const parts=[...beats];
        const upsert=async({id,content,...metadata}:Section)=>{
          const part=await client.mutateArtifact({action:"upsertPart",artifactId,expectedRevision:revision,partId:id,
            content,metadata,authorSeatId:author});
          if (!part.ok || !part.artifact) throw problem("target_changed",409);
          revision=part.artifact.revision;
        };
        for (const beat of parts) await upsert(beat);
        if (this.armed) {
          const answer=await this.ask("outline_hold",author,"Review the outline before the scene continues.",revision);
          if (answer) {
            const note={id:"owner-note",content:answer};
            await upsert(note);
            parts.push(note);
          }
        }
        const sign=await client.mutateArtifact({action:"signOff",artifactId,expectedRevision:revision,seatId:author});
        if (!sign.ok || !sign.artifact) throw problem("target_changed",409);
        const lock=await client.mutateArtifact({action:"lock",artifactId,expectedRevision:sign.artifact.revision,seatId:author});
        if (!lock.ok || !lock.artifact?.locked) throw problem("missing_outline",409);
        this.lockedRevision=lock.lockedRevision ?? lock.artifact.revision;
        this.sections=parts;
        this.audit?.("workflow.locked","The Author locked the beat outline.",{artifactId,lockedRevision:this.lockedRevision});
      }
      if (this.workflow) await this.bind({...this.workflow,facts:{...this.workflow.facts,
        beatCount:this.sections.filter(s=>s.id!=="owner-note").length}});
      for (const m of this.movements.values()) {
        if (!this.published.has(m.partId) && (this.released.has(m.partId) || m.partId===this.writing)) this.redraft(m.partId);
        m.revision=this.lockedRevision;
      }
      this.changed?.();
      return {artifactId,...this.view()};
    } finally {this.lockBusy=false;}
  }
  async prepare(plan:CompanyPlan,author:string,recovery=false) {
    if (author!=="lead") throw problem("seat_forbidden",403);
    plan.beats=this.normalizeSections(plan.beats);
    const list=await this.client.listArtifacts({limit:1});
    const need=list.obligations.some(o=>o.active && o.kind==="BeatOutline");
    if (!this.lockedRevision && (need || this.armed && plan.beats.length || recovery && await this.client.readArtifact({id:this.outlineId})))
      await this.lockOutline(plan.beats,undefined,recovery);
    if (!this.lockedRevision) this.sections=plan.beats;
    if (plan.movements.some(m=>m.feedsFromSectionIds.some(id=>!this.sections.some(s=>s.id===id))))
      throw problem("invalid_workflow",409);
    for (const [i,m] of plan.movements.entries()) {
      const first=this.sections.find(b=>m.feedsFromSectionIds.includes(b.id));
      m.placeId??=first?.placeId ?? this.scenePlaceId;
      m.beatIndex=i+1;
      m.partName??=m.partId;
      m.stakesSummary??=first?.stakesSummary;
      m.handoffHinge??=first?.handoffHinge;
      m.activeCastIds??=first?.activeCastIds ?? first?.members ?? [];
      m.thresholdClass??=first?.thresholdClass ?? (m.activeCastIds.length || m.stakesSummary ? "lived":"elastic");
      this.movements.set(m.partId,{...m,readiness:"drafting",revision:this.lockedRevision});
    }
    this.changed?.();
  }
  async check(stage:string) {
    const normalize=(name:string)=>name.replaceAll("_",".");
    const {obligations,turnId}=await this.client.listArtifacts({limit:1});
    if (turnId!==this.takeId || obligations.some(o=>o.active && !o.satisfied &&
      (!o.before?.length || o.before.some(name=>normalize(name)===normalize(stage))))) throw problem("workflow_obligation_pending",409);
  }
  async amend(action:"begin"|"save_relock"|"cancel",expectedRevision:number,beats?:Section[],source:"author"|"owner"="owner",reason?:string) {
    if (this.changing || this.closed || this.publishing || this.atCutoff || !this.lockedRevision) throw problem("target_changed",409);
    this.changing=true;
    const artifactId=this.outlineId;
    const hold=async (action:"hold"|"resume")=>{
      const receipt=await this.client.holdScope({scope:"room",targetId:"reply-amend",action,runEpochId:this.runId});
      if (!receipt.ok) throw problem("target_changed",409);
    };
    try {
      if (action==="begin") {
        if (this.held || expectedRevision!==this.lockedRevision) throw problem("target_changed",409);
        this.held=Promise.withResolvers<void>();
        try {
          await hold("hold");
          this.audit?.("outline_amend_hold","Reply work held for outline amendment.",{artifactId,expectedRevision,source});
          const result=await this.client.mutateArtifact({action:"beginAmend",artifactId,expectedLockedRevision:expectedRevision,
            actorSeatId:"lead"});
          if (!result.ok) throw problem("target_changed",409);
          this.draftRevision=result.draftRevision ?? result.item?.draftRevision;
          this.authorAmending=source==="author";
          this.amendReason=reason;
        } catch (e) {
          try {await hold("resume");} finally {this.held.resolve();this.held=undefined;}
          throw e;
        }
      } else {
        if (!this.held || this.draftRevision!==expectedRevision || this.authorAmending!==(source==="author")) throw problem("target_changed",409);
        const cancel=action==="cancel";
        if (!cancel && (!beats?.length || new Set(beats.map(b=>b.id)).size!==beats.length ||
          [...this.movements.values()].some(m=>m.feedsFromSectionIds.some(id=>!beats!.some(b=>b.id===id)))))
          throw problem("schema_invalid",422);
        if (!cancel) {
          beats=this.normalizeSections(beats!.map(b=>({...this.sections.find(s=>s.id===b.id),...b})));
          const note=this.sections.find(b=>b.id==="owner-note");
          if (note && !beats.some(b=>b.id===note.id)) beats.splice(this.sections.indexOf(note),0,note);
          if (source==="author" && beats.find(b=>b.id==="owner-note")?.content!==note?.content) throw problem("seat_forbidden",403);
          if (this.sections.some((b,i)=>beats![i]?.id!==b.id)) throw problem("schema_invalid",422);
        }
        const changed=cancel?[]:beats!.filter(b=>JSON.stringify(b)!==JSON.stringify(this.sections.find(s=>s.id===b.id))).map(b=>b.id);
        if ([...this.published].some(id=>this.movements.get(id)?.feedsFromSectionIds.some(s=>changed.includes(s))))
          throw problem("target_changed",409);
        let draft=expectedRevision;
        if (!cancel) for (const b of beats!) if (changed.includes(b.id)) {
          const {id,content,...metadata}=b;
          const staged=await this.client.mutateArtifact({action:"upsertPart",artifactId,partId:b.id,
            authorSeatId:"lead",expectedRevision:draft-1,content,metadata:{...metadata,...(reason ?? this.amendReason) && {reason:reason ?? this.amendReason}}});
          if (!staged.ok || !staged.draftRevision) throw problem("target_changed",409);
          this.draftRevision=draft=staged.draftRevision;
        }
        const result=await this.client.mutateArtifact(cancel?{action:"cancelAmend",artifactId,expectedDraftRevision:expectedRevision}:
          {action:"relockAmend",artifactId,expectedDraftRevision:draft,amendedSectionIds:changed});
        if (!result.ok || !result.artifact) throw problem("target_changed",409);
        this.lockedRevision=result.lockedRevision ?? result.item?.lockedRevision ?? result.artifact.revision;
        if (!cancel) {
          this.sections=beats!;
          this.audit?.("workflow.amended","The Author relocked the beat outline.",{artifactId,source,
            lockedRevision:this.lockedRevision,changedSections:changed.length});
          for (const m of this.movements.values()) {
            if (changed.some(id=>m.feedsFromSectionIds.includes(id))) {
              const section=this.sections.find(b=>m.feedsFromSectionIds.includes(b.id));
              m.placeId=section?.placeId ?? m.placeId ?? this.scenePlaceId;
              m.thresholdClass=section?.thresholdClass ?? m.thresholdClass;
              m.activeCastIds=section?.activeCastIds ?? m.activeCastIds;
              m.stakesSummary=section?.stakesSummary ?? m.stakesSummary;
              m.handoffHinge=section?.handoffHinge ?? m.handoffHinge;
              m.readiness="superseded";
              if (this.released.delete(m.partId)) this.replacing.add(m.partId);
            } else if (m.readiness!=="drafting" && m.readiness!=="superseded") m.readiness="anchored";
            m.revision=this.lockedRevision;
          }
        }
        this.draftRevision=undefined;
        if (!cancel && this.workflow) await this.bind({...this.workflow,facts:{...this.workflow.facts,
          beatCount:this.sections.filter(s=>s.id!=="owner-note").length}});
        await hold("resume");
        this.authorAmending=false;
        this.amendReason=undefined;
        this.held.resolve();
        this.held=undefined;
      }
      return this.view();
    } finally { this.changing=false;this.changed?.(); }
  }
  view() {
    return {lockState:this.held?"amending":this.lockedRevision?"locked":"drafting",lockedRevision:this.lockedRevision,
      draftRevision:this.draftRevision,movements:[...this.movements.values()]};
  }
  redraft(partId:string) {
    const m=this.movements.get(partId);
    if (!m) throw problem("movement_not_ready",409);
    m.readiness="superseded";
    if (this.released.delete(partId)) this.replacing.add(partId);
  }
  superseded() {return [...this.movements.values()].filter(m=>m.readiness==="superseded");}
  closeFeeds(ids:string[]) { for (const id of ids) this.closedFeeds.add(id); }
  async ready() {
    while (this.held) await this.wait(this.held.promise);
    this.signal?.throwIfAborted();
  }
  async accept(partId:string) {
    await this.ready();
    const m=this.movements.get(partId);
    if (!m) {
      if (this.movements.size && !/^player-(speech|action)-/.test(partId)) throw problem("movement_not_ready",409);
      return;
    }
    if (m.readiness==="superseded" || m.revision!==this.lockedRevision ||
      [...m.feedsFromSectionIds,...m.commitments].some(id=>!this.closedFeeds.has(id))) throw problem("movement_not_ready",409);
    m.readiness="anchored";
    this.replacing.delete(partId);
    this.released.add(partId);
  }
  async fence() {
    if (this.closed) return;
    await this.ready();
    await this.check("reply.release");
    if (this.held || this.changing || this.objections.some(o=>!this.atCutoff || o.beatIndex<=this.cutoffAfterBeatIndex!) || [...this.movements.values()].some(m=>!this.released.has(m.partId) ||
      m.readiness!=="anchored" || m.revision!==this.lockedRevision)) throw problem("movement_not_ready",409);
    this.closed=true;
  }
  commit() { for (const m of this.movements.values()) m.readiness="released";this.changed?.(); }
}

// A leave-idle steer belongs to its standing seat, including across turns.
// Claim it at the next natural wake. A disconnect between admission and the
// acknowledgement leaves a recoverable receipt instead of sending twice.
export async function claimSteers(sql:Sql,ref:BranchRef,sessionId:string,actor:string,requestId:string) {
  const {worldId,branchId}=ref;
  const rows=await sql`WITH parked AS (
    SELECT op_id FROM rpe_v5.rpe_command_idempotency WHERE world_id=${worldId} AND branch_id=${branchId}
      AND op_kind='steer' AND target_key=${actor} AND status='held_at_seat'
      AND observed_rev_jsonb->>'sessionId'=${sessionId} AND observed_rev_jsonb->>'parked'='true'
      ORDER BY created_at,op_id LIMIT 32 FOR UPDATE
  ) UPDATE rpe_v5.rpe_command_idempotency d SET status='needs_check',updated_at=${Date.now()},
      observed_rev_jsonb=d.observed_rev_jsonb||jsonb_build_object('requestId',${requestId}::text)
    FROM parked p WHERE d.world_id=${worldId} AND d.branch_id=${branchId} AND d.op_id=p.op_id
    RETURNING d.op_id,d.created_at,d.observed_rev_jsonb AS meta`;
  if (!rows.length) return;
  const steers=rows.sort((a,b)=>Number(a.created_at)-Number(b.created_at) || a.op_id.localeCompare(b.op_id))
    .map(r=>({opId:r.op_id,text:r.meta.text,delivery:r.meta.delivery}));
  return {steers,async acknowledge() {
    await sql`UPDATE rpe_v5.rpe_command_idempotency SET status='acted_on',updated_at=${Date.now()},
      observed_rev_jsonb=observed_rev_jsonb-'text' WHERE world_id=${worldId} AND branch_id=${branchId}
      AND op_id=ANY(${steers.map(s=>s.opId)}::text[]) AND status='needs_check'
      AND observed_rev_jsonb->>'requestId'=${requestId}`;
  }};
}
