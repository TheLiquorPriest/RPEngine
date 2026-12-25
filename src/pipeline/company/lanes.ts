// CORE `6.1–4 and API §3.5. RPH owns room leases, wait edges and the
// artifact CAS. This ledger joins the outline and its separate reply parts.
import { createHash } from "node:crypto";
import type { Sql } from "postgres";
import type { BranchRef, Beat } from "../phase-a/store";
import type { SessionClient } from "rp-harness";
import { problem } from "../phase-a/store";
import { spiritTriggers, violation, type Participant, type CompanyPlan } from "./workflows";
import type { ClaimGate } from "../claims";

export const laneRoles={
  Author:["lead"],GM:["gm","co-gm","referee"],Story:["co-writer"],
  "Stage Director":["stage-director"],Reply:["narrator","editor"],Cast:["character","ensemble","understudy"],
  World:["clerk","keeper"],
};
type Movement=CompanyPlan["movements"][number] & {
  readiness:"drafting"|"anchored"|"superseded"|"released";revision:number;
};
type Section=CompanyPlan["beats"][number];
type Gate={itemId:string;runId:string;seatId:string;callId:string;revision:number;createdAtMs:number;
  kind:"outline_hold"|"player_question";promptText:string;choices?:string[];resolve:(answer:string)=>Promise<void>};
export class CompanyRun {
  workflowId="auto";
  armed=false;
  closed=false;
  lockedRevision=0;
  draftRevision?:number;
  lineActorId?:string;
  writing?:string;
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
    readonly signal?:AbortSignal,readonly changed?:()=>void) {
    this.outlineId="outline-"+takeId;
    this.replyId="reply-"+takeId;
  }
  laneRoom(lane:string) {
    return lane==="Cast"?"lane-cast-"+this.takeId:"lane-"+lane.toLowerCase().replaceAll(" ","-");
  }
  activeInputs=new Map<string,number>();
  async wait(promise:Promise<void>) {
    this.signal?.throwIfAborted();
    const stop=Promise.withResolvers<never>();
    const abort=()=>stop.reject(this.signal?.reason);
    this.signal?.addEventListener("abort",abort,{once:true});
    try { await Promise.race([promise,stop.promise]); }
    finally { this.signal?.removeEventListener("abort",abort); }
  }
  async ask(kind:Gate["kind"],seatId:string,promptText:string,revision:number) {
    const itemId=createHash("sha256").update(JSON.stringify([this.runId,kind,seatId,promptText,revision])).digest("hex");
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
  async confirmSpirit(person:Participant,text:string) {
    if (!person.human || person.mode!=="spirit" || !spiritTriggers(person,text).length) return;
    if (await this.ask("player_question","character:"+person.entityId,text,this.lockedRevision)!=="approve") violation();
  }
  async checkMandates(beat:Beat,cast:readonly Participant[]) {
    const acts=[...(beat.speakerSpans ?? []).map(s=>({actorId:s.speakerEntityId,
      action:beat.prose.slice(s.start,s.end)})),...beat.mutations ?? []];
    for (const {actorId,action} of acts) {
      const person=cast.find(p=>p.entityId===actorId);
      if (person) await this.confirmSpirit(person,action);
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
      if (!b.acousticZoneId || b.members.some(m=>!available.has(m))) throw problem("seat_forbidden",403);
      const partitionKey=JSON.stringify([this.runId,beatIndex,b.acousticZoneId]);
      const id="knot-"+this.takeId+"-"+beatIndex;
      const {client}=this;
      if (!client.getSnapshot().rooms.some(r=>r.id===id))
        await client.createChannel({id,archetype:"private",members:["lead","stage-director"]});
      const room=await client.openRoom(id);
      const members=b.members.map(id=>"character:"+id);
      const knot:CompanyRun["knots"][number]={id,beatIndex,acousticZoneId:b.acousticZoneId,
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
  async prepare(plan:CompanyPlan,author:string,recovery=false) {
    this.sections=plan.beats;
    const {client,outlineId:artifactId}=this;
    const list=await client.listArtifacts({limit:1});
    const need=list.obligations.some(o=>o.active && o.kind==="BeatOutline");
    if (need && !plan.beats.length) throw problem("missing_outline",409);
    if (need || this.armed && plan.beats.length) {
      const prior=recovery && await client.readArtifact({id:artifactId});
      if (prior && prior.locked) {
        this.lockedRevision=prior.lockedRevision ?? prior.revision;
        this.sections=(prior.parts ?? []).map(p=>({...plan.beats.find(b=>b.id===p.partId),id:p.partId,content:p.content}));
      }
      else {
        const create=prior || (await client.mutateArtifact({action:"create",kind:"BeatOutline",artifactId,
          membrane:{allowSeats:[author,"co-writer","gm","stage-director","narrator","editor"]}})).artifact;
        if (!create) throw problem("invalid_artifact",409);
        let revision=create.revision;
        for (const beat of plan.beats) {
          const part=await client.mutateArtifact({action:"upsertPart",artifactId,expectedRevision:revision,partId:beat.id,
            content:beat.content,authorSeatId:author});
          if (!part.ok || !part.artifact) throw problem("target_changed",409);
          revision=part.artifact.revision;
        }
        if (this.armed) {
          const answer=await this.ask("outline_hold",author,"Review the outline before the scene continues.",revision);
          if (answer) {
            const revised=await client.mutateArtifact({action:"upsertPart",artifactId,expectedRevision:revision,
              partId:"owner-note",content:answer,authorSeatId:author});
            if (!revised.ok || !revised.artifact) throw problem("target_changed",409);
            revision=revised.artifact.revision;
            this.sections=[...this.sections,{id:"owner-note",content:answer}];
          }
        }
        const sign=await client.mutateArtifact({action:"signOff",artifactId,expectedRevision:revision,seatId:author});
        if (!sign.ok || !sign.artifact) throw problem("target_changed",409);
        const lock=await client.mutateArtifact({action:"lock",artifactId,expectedRevision:sign.artifact.revision,seatId:author});
        if (!lock.ok || !lock.artifact?.locked) throw problem("missing_outline",409);
        this.lockedRevision=lock.lockedRevision ?? lock.artifact.revision;
      }
    }
    for (const m of plan.movements) this.movements.set(m.partId,{...m,readiness:"drafting",revision:this.lockedRevision});
    this.changed?.();
  }
  async check(stage:string) {
    const {obligations,turnId}=await this.client.listArtifacts({limit:1});
    if (turnId!==this.takeId || obligations.some(o=>o.active && !o.satisfied &&
      (!o.before?.length || o.before.includes(stage)))) throw problem("workflow_obligation_pending",409);
  }
  async amend(action:"begin"|"save_relock"|"cancel",expectedRevision:number,beats?:Section[]) {
    if (this.changing || this.closed || !this.lockedRevision) throw problem("target_changed",409);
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
          const result=await this.client.mutateArtifact({action:"beginAmend",artifactId,expectedLockedRevision:expectedRevision,
            actorSeatId:"lead"});
          if (!result.ok) throw problem("target_changed",409);
          this.draftRevision=result.draftRevision ?? result.item?.draftRevision;
        } catch (e) {
          try {await hold("resume");} finally {this.held.resolve();this.held=undefined;}
          throw e;
        }
      } else {
        if (!this.held || this.draftRevision!==expectedRevision) throw problem("target_changed",409);
        const cancel=action==="cancel";
        if (!cancel && (!beats?.length || new Set(beats.map(b=>b.id)).size!==beats.length ||
          [...this.movements.values()].some(m=>m.feedsFromSectionIds.some(id=>!beats.some(b=>b.id===id)))))
          throw problem("schema_invalid",422);
        const changed=cancel?[]:beats!.filter(b=>JSON.stringify(b)!==JSON.stringify(this.sections.find(s=>s.id===b.id))).map(b=>b.id);
        let draft=expectedRevision;
        if (!cancel) for (const b of beats!) if (changed.includes(b.id)) {
          const staged=await this.client.mutateArtifact({action:"upsertPart",artifactId,partId:b.id,
            authorSeatId:"lead",expectedRevision:draft-1,content:b.content});
          if (!staged.ok || !staged.draftRevision) throw problem("target_changed",409);
          this.draftRevision=draft=staged.draftRevision;
        }
        const result=await this.client.mutateArtifact(cancel?{action:"cancelAmend",artifactId,expectedDraftRevision:expectedRevision}:
          {action:"relockAmend",artifactId,expectedDraftRevision:draft,amendedSectionIds:changed});
        if (!result.ok || !result.artifact) throw problem("target_changed",409);
        this.lockedRevision=result.lockedRevision ?? result.item?.lockedRevision ?? result.artifact.revision;
        if (!cancel) {
          this.sections=beats!;
          for (const m of this.movements.values()) {
            if (changed.some(id=>m.feedsFromSectionIds.includes(id))) {
              m.readiness="superseded";
              if (this.released.delete(m.partId)) this.replacing.add(m.partId);
            } else if (m.readiness!=="drafting") m.readiness="anchored";
            m.revision=this.lockedRevision;
          }
        }
        await hold("resume");
        this.draftRevision=undefined;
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
  superseded() {return [...this.movements.values()].filter(m=>m.readiness==="superseded");}
  closeFeeds(ids:string[]) { for (const id of ids) this.closedFeeds.add(id); }
  async ready() { while (this.held) await this.wait(this.held.promise);this.signal?.throwIfAborted(); }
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
    if (this.held || this.changing || [...this.movements.values()].some(m=>!this.released.has(m.partId) ||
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
