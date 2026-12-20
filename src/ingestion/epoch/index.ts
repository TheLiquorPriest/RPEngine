// CORE §§1.3, 3.3, 9.1, 10.2, CR2.7 and API §9. One atomic historical
// interval per checkpoint. A paused run holds neither a worker nor a branch lock.
import { arr, bool, int, num, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import type { Sql, Row, TransactionSql } from "postgres";
import { defineAsyncOp } from "../../supervisor";
import { createRehearsalFork } from "../../kernel/cow";
import { effective, json, realityAt, readCut, readState, type Database } from "../../kernel/cow/read";
import { advance, lockBranch } from "../../kernel/cow/write";
import { applyProjections } from "../../kernel/cow/projections";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../../kernel/entities/locks";
import { componentsAt, mountsAt } from "../../blueprints/sdk/store";
import { applySovereigntyGravity, Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { runBlueprintHooks, type BlueprintExecutor, type BlueprintEvent } from "../../blueprints";
import { bindings, ModelExtractor, SpendLimit } from "../model";
import { Draft } from "../trays/store";
import { Minds } from "../crystallize";
import { IntakeError, spend, type Citation, type Mind } from "../stage1/model";

const positive=int({minimum:1,maximum:Number.MAX_SAFE_INTEGER});
const id=str({minLength:1,maxLength:128});
const duration=union([positive,str({minLength:1,maxLength:64}),obj({
  years:opt(positive),months:opt(positive),days:opt(positive),steps:opt(positive),
  amount:opt(positive),unit:opt(oneOf(["years","months","days"])),
})]);
export const epochConfig=obj({
  useDeterministicOnly:opt(bool()),durationSpec:duration,sovereigntyGravity:opt(num({minimum:0,maximum:1})),
  sovereigntyScope:opt(oneOf(["epoch_only","set_live_default"])),spendCapUsd:opt(spend),
  actorIds:opt(arr(id,{uniqueItems:true})),expectedHeadSeq:opt(int({minimum:0})),
  supplyThreshold:opt(spend),culturalThreshold:opt(spend),
});
export type EpochConfig=Static<typeof epochConfig>;
export const responses=oneOf(["zoom_in_rehearse","let_world_decide","steer_continue"]);
export const steering=union([str({minLength:1,maxLength:512}),obj({reserveDelta:num(),trustDelta:num()})]);
export const epochResponse=obj({action:responses,steering:opt(steering),step:opt(positive)});
type Answer=Static<typeof epochResponse>;
type Scope={worldId:string;branchId:string};
type Founding={actor_id:string;name:string};

function profile(q:EpochConfig) {
  const d=q.durationSpec;
  let days=0,steps=0;
  if (typeof d==="object") {
    const year=d.years ?? (d.unit==="years" ? d.amount:0) ?? 0;
    const month=d.months ?? (d.unit==="months" ? d.amount:0) ?? 0;
    const day=d.days ?? (d.unit==="days" ? d.amount:0) ?? 0;
    days=year*365+month*30+day;
    if (!days && d.steps) days=d.steps*30;
    steps=d.steps ?? (year+month+day);
    if (!!d.unit!==!!d.amount) IntakeError.invalid("Give a duration and a unit.");
  } else {
    const match=String(d).trim().match(/^(\d+)\s*(years?|months?|days?|weeks?|steps?)?$/i);
    if (!match) return IntakeError.invalid("Give the number of years, months, weeks or days.");
    steps=Number(match[1]);
    days=steps*({y:365,m:30,w:7,d:1,s:30}[match[2]?.toLowerCase()[0]] ?? 30);
  }
  if (!steps || steps>2147483647 || !Number.isSafeInteger(days*86400000) || !days)
    IntakeError.invalid("Choose a duration within the world clock range.");
  const master=q.sovereigntyGravity ?? 0.5;
  return {epoch:true,steps,stepMs:days*86400000/steps,durationSpec:d,sovereigntyGravity:master,
    sovereigntyScope:q.sovereigntyScope ?? "epoch_only",forgedSovereignty:{master},
    supplyThreshold:q.supplyThreshold ?? 20,culturalThreshold:q.culturalThreshold ?? 15,
    spendCapUsd:q.spendCapUsd ?? null,useDeterministicOnly:q.useDeterministicOnly ?? false,chunkCount:steps};
}

// Supply and trust carry forward. The same draw at a higher mercy setting
// reduces depletion and makes collective action more likely.
function interval(r:Row,actor?:Founding) {
  const {config:c,state:s}=r,settling=r.step===c.steps,step=settling ? r.step:r.step+1;
  const prng=new Xoshiro128StarStar(r.branch_id,c.baseSeq,"macro_epoch",step);
  const draw=prng.nextFloat(), mercy=applySovereigntyGravity(draw,c.sovereigntyGravity);
  const steer=s.steering;
  const directive=typeof steer==="string" ? steer.trim():"";
  const relief=steer?.reserveDelta ?? Number(directive.match(/\breserves?\s*:?\s*([+-]\d+)/i)?.[1] ?? 0);
  const accord=steer?.trustDelta ?? Number(directive.match(/\btrust\s*:?\s*([+-]\d+)/i)?.[1] ?? 0);
  // A final intervention settles at the last clock boundary. It never
  // adds an extra month or rolls a second hazard for the completed interval.
  const supplyDelta=(settling ? 0:Math.round(100*(mercy-0.55)))+relief;
  const trustDelta=(settling ? 0:Math.round(50*(prng.nextFloat()-0.5)+supplyDelta/3))+accord;
  const reserves=Math.max(0,s.reserves+supplyDelta);
  const trust=Math.max(0,Math.min(100,s.trust+trustDelta));
  if (![reserves,trust].every(Number.isFinite)) IntakeError.invalid("Check the resource changes.");
  const threshold=Math.abs(reserves-s.reserves)>=c.supplyThreshold;
  const culture=Math.abs(trust-s.trust)>=c.culturalThreshold || (trust>=50)!==(s.trust>=50);
  const text=[actor?.name,directive,"reserves",s.reserves,"→",reserves,"trust",s.trust,"→",trust]
    .filter(x=>x!=null && x!=="").join(" ");
  return {step,draw,mercy,reserves,trust,text,threshold,culture,steering:steer};
}

export class EpochForge {
  constructor(readonly scope:Scope,readonly model?:ModelExtractor) {}
  async preflight(db:Database,q:EpochConfig) {
    const cut=await readCut(db,this.scope);
    if (cut.disposition!=="live" || q.expectedHeadSeq!=null && q.expectedHeadSeq!==cut.seq) IntakeError.stale();
    const actors:Founding[]=[];
    if (q.actorIds) {
      for (const actor_id of q.actorIds) {
        const person=await readState(db,cut,actor_id);
        if (!person || person.kind!=="person" || person.deleted || !person.aliveOrIntact)
          return IntakeError.invalid("Choose a living character in this branch.");
        actors.push({actor_id,name:person.canonicalName});
      }
    } else {
      // A rotating delegate takes part in each event. No blanket attendance.
      const roster=await db<Founding[]>`SELECT entity_id AS actor_id,state_json->>'canonicalName' AS name
        FROM (${effective(db,cut)}) e WHERE NOT deleted AND kind='person' AND state_json->>'aliveOrIntact'='true'
        ORDER BY entity_id LIMIT 20`;
      actors.push(...roster);
    }
    const h=(await realityAt(db,cut)) ?? IntakeError.missing();
    const p=profile(q);
    const estimate=ModelExtractor.estimate(q.useDeterministicOnly ? undefined:this.model,0,Math.min(p.steps,actors.length),p.steps*48,true);
    return {...p,...estimate,actors,detectedPrincipals:actors.length,activePlay:cut.sovereigntyProfile,
      baseSeq:cut.seq,realityId:cut.realityId,initialClockMs:h.clockEpochMs};
  }

  async get(db:Database,runId:string,lock=false) {
    const {worldId,branchId}=this.scope;
    const [r]=await db`SELECT r.*,b.sovereignty_profile active,j.spent_usd,j.pause_reason FROM rpe_v5.rpe_epoch_run r
      JOIN rpe_v5.rpe_branch b USING(world_id,branch_id)
      JOIN rpe_v5.rpe_ingestion_job j ON j.job_id=r.job_id
      WHERE r.world_id=${worldId} AND r.branch_id=${branchId} AND run_id=${runId} LIMIT 1 ${lock ? db`FOR UPDATE OF r`:db``}`;
    return r ?? IntakeError.missing();
  }
  async status(db:Database,runId:string) {
    const r=await this.get(db,runId);
    return {runId,status:r.status,step:r.step,totalSteps:r.config.steps,headSeq:Number(r.head_seq),
      clockMs:r.clock_ms,activePlay:r.active,forgedSovereignty:r.config.forgedSovereignty,
      sovereigntyScope:r.config.sovereigntyScope,preflight:r.config,interrupt:r.interrupt,
      state:r.state,updatedAt:Number(r.updated_at),spentUsd:Number(r.spent_usd),pauseReason:r.pause_reason};
  }
  async start(sql:Sql,q:EpochConfig,signal:AbortSignal,executor:BlueprintExecutor,estimate?:Static<typeof forecast>) {
    const id=crypto.randomUUID(),{worldId,branchId}=this.scope;
    await sql.begin(async tx=>{
      await lockBranch(tx,this.scope);
      const c={...await this.preflight(tx,q),...estimate}, now=Date.now();
      const [open]=await tx`SELECT 1 FROM rpe_v5.rpe_epoch_run WHERE world_id=${worldId}
        AND branch_id=${branchId} AND status NOT IN ('completed','cancelled') LIMIT 1`;
      if (open) IntakeError.stale();
      await tx`INSERT INTO rpe_v5.rpe_ingestion_job(job_id,world_id,branch_id,reality_id,base_seq,status,stage,
        preflight,spend_cap_usd,created_at,updated_at)
        VALUES(${id},${worldId},${branchId},${c.realityId},${c.baseSeq},'running',4,${json(tx,{...c,actors:undefined})},
          ${c.spendCapUsd},${now},${now})`;
      await tx`INSERT INTO rpe_v5.rpe_epoch_run(run_id,world_id,branch_id,job_id,config,status,step,head_seq,clock_ms,state,updated_at)
        VALUES(${id},${worldId},${branchId},${id},${json(tx,c)},'running',0,${c.baseSeq},${c.initialClockMs},
          ${json(tx,{reserves:100,trust:50})},${now})`;
      await this.tick(tx,await this.get(tx,id,true),signal,executor);
    });
    return await this.burst(sql,id,signal,executor);
  }

  async pause(sql:Sql,id:string,status:"paused"|"cancelled"="paused",reason?:string) {
    await sql.begin(async tx=>{
      const r=await this.get(tx,id,true);
      if (!["running","interrupted","paused"].includes(r.status)) IntakeError.stale();
      await tx`UPDATE rpe_v5.rpe_epoch_run SET status=${status},updated_at=${Date.now()} WHERE run_id=${id}`;
      await tx`UPDATE rpe_v5.rpe_ingestion_job SET status=${status},generation=generation+1,
        pause_reason=${reason ?? null},updated_at=${Date.now()} WHERE job_id=${id}`;
    });
    return await this.status(sql,id);
  }
  async resume(sql:Sql,id:string,signal:AbortSignal,executor:BlueprintExecutor,answer?:Answer,
    fork?:{branchId:string;sessionId:string},cap?:number) {
    await sql.begin(async tx=>{
      const r=await this.get(tx,id,true);
      if (cap!=null && cap<Number(r.spent_usd)) IntakeError.invalid("Check the remaining budget.");
      await tx`UPDATE rpe_v5.rpe_ingestion_job SET status=${fork ? "paused":"running"},generation=generation+1,
        pause_reason=NULL,spend_cap_usd=coalesce(${cap ?? null},spend_cap_usd),updated_at=${Date.now()} WHERE job_id=${id}`;
      if (!answer) {
        if (r.status!=="paused" && !(r.status==="running" && Date.now()-Number(r.updated_at)>30000)) IntakeError.stale();
        await tx`UPDATE rpe_v5.rpe_epoch_run SET status=${r.interrupt ? "interrupted":"running"},
          config=${json(tx,{...r.config,spendCapUsd:cap ?? r.config.spendCapUsd})},updated_at=${Date.now()}
          WHERE run_id=${id}`;
        return;
      }
      if (r.status!=="interrupted" || answer.step!=null && answer.step!==r.step) IntakeError.stale();
      if ((answer.action==="steer_continue")!==(answer.steering!=null)) IntakeError.invalid("Supply the steering decision.");
      if (typeof answer.steering==="string" && (!answer.steering.trim() || /\{\{|\*\*/.test(answer.steering)))
        IntakeError.invalid("Steer with a literal event or a signed change in reserves or trust.");
      if (answer.action==="zoom_in_rehearse") {
        if (!fork) return IntakeError.invalid("Provision a rehearsal session.");
        await createRehearsalFork(tx,{worldId:this.scope.worldId,parentBranchId:this.scope.branchId,branchId:fork.branchId,
          rphSessionId:fork.sessionId,forkTurnSeq:Number(r.head_seq),label:"Epoch "+r.step});
      }
      const state={...r.state,steering:answer.steering,lastAction:answer.action};
      await tx`UPDATE rpe_v5.rpe_epoch_run SET status=${fork ? "paused":"running"},interrupt=NULL,
        state=${json(tx,state)},updated_at=${Date.now()} WHERE run_id=${id}`;
    });
    return {...await this.burst(sql,id,signal,executor),...(fork && {rehearsalId:fork.branchId.slice(this.scope.worldId.length+1)})};
  }

  private async burst(sql:Sql,id:string,signal:AbortSignal,executor:BlueprintExecutor) {
    try {
      while (await sql.begin(async tx=>{
        signal.throwIfAborted();
        const r=await this.get(tx,id,true);
        if (r.status!=="running" || r.step===r.config.steps && !r.state.steering) return false;
        await this.tick(tx,r,signal,executor);
        return true;
      })) signal.throwIfAborted();
      return await this.status(sql,id);
    } catch (error) {
      if ((await this.get(sql,id)).status==="running") await this.pause(sql,id,"paused","interrupted");
      throw error;
    }
  }

  // The blueprint plane has released the branch. Only the terminal worker
  // makes paid calls. Reacquire the fence once to publish the entire roster.
  async settle(sql:Sql,id:string,signal:AbortSignal) {
    const draft=new Draft(this.scope.worldId,id);
    const initial=await draft.get(sql);
    const run=await this.get(sql,id);
    if (initial.status!=="running" || run.status!=="running" || run.step!==run.config.steps || run.state.steering)
      return this.status(sql,id);
    try {
      const model=ModelExtractor.bind(this.model,initial);
      const heads=new Minds(id);
      const minds:{mind:Mind;citation:Citation}[]=[];
      let cursor="";
      for (;;) {
        const actors=await sql<(Founding & {citation:Citation})[]>`SELECT actor_id,name,citation FROM rpe_v5.rpe_ingestion_actor
          WHERE job_id=${id} AND actor_id>${cursor} ORDER BY actor_id LIMIT 4`;
        if (!actors.length) break;
        const batch=await heads.batch(sql,actors,signal,model);
        minds.push(...batch.map((mind,i)=>({mind,citation:actors[i].citation})));
        cursor=actors.at(-1)!.actor_id;
      }
      await sql.begin(async tx=>{
        const r=await this.get(tx,id,true);
        const j=await draft.get(tx,true);
        if (r.status!=="running" || j.generation!==initial.generation) return;
        await lockBranch(tx,this.scope);
        const head=Number(r.head_seq);
        if ((await readCut(tx,this.scope)).seq!==head) IntakeError.stale();
        for (const {mind,citation} of minds) {
          signal.throwIfAborted();
          await draft.add(tx,j,[{kind:"mind",actorId:mind.actorId,payload:mind,citation,authority:"story_transcript"}]);
          await Minds.persist(tx,this.scope,head,mind,new Map(mind.tier2.map(m=>[m.sceneId,m.sceneId])));
        }
        await tx`UPDATE rpe_v5.rpe_epoch_run SET status='completed',updated_at=${Date.now()} WHERE run_id=${id}`;
        await tx`UPDATE rpe_v5.rpe_ingestion_job SET status='committed',stage=5,updated_at=${Date.now()} WHERE job_id=${id}`;
      });
    } catch (error) {
      const j=await draft.get(sql);
      if (j.generation!==initial.generation) return this.status(sql,id);
      const result=await this.pause(sql,id,"paused",error instanceof SpendLimit ? "spend_cap":"interrupted");
      if (error instanceof SpendLimit) return result;
      throw error;
    }
    return this.status(sql,id);
  }

  private async tick(tx:TransactionSql,r:Row,signal:AbortSignal,executor:BlueprintExecutor) {
    const {worldId,branchId}=this.scope, id=r.run_id, c=r.config;
    const key={worldId,branchId,realityId:c.realityId}, head=Number(r.head_seq);
    await lockBranch(tx,key);
    const cut=await readCut(tx,key);
    if (cut.seq!==head) IntakeError.stale();
    const actors:Founding[]=c.actors;
    const settling=r.step===c.steps;
    const h=(await realityAt(tx,cut)) ?? IntakeError.missing();
    const actor=actors[(settling ? r.step-1:r.step)%actors.length],event=interval(r,actor);
    const clockMs=c.initialClockMs+event.step*c.stepMs;
    const witnesses=actor ? [actor.actor_id]:[];
    const live=!r.step && c.sovereigntyScope==="set_live_default";
    const profile={...cut.sovereigntyProfile,master:c.sovereigntyGravity};
    if (live) {
      await tx`UPDATE rpe_v5.rpe_world SET forged_sovereignty=${json(tx,c.forgedSovereignty)},
        default_sovereignty=${json(tx,profile)},
        updated_at=${Date.now()} WHERE world_id=${worldId}`;
    }
    // Calendar guests own local dates, holidays and pay periods. Include
    // derived payees and observers in the snapshot but not in attendance.
    const ids=new Set(witnesses);
    const events:BlueprintEvent[]=[{type:settling ? "epoch_intervention":"macro_epoch",entityId:actor?.actor_id,
      data:{...event,forgedSovereignty:c.forgedSovereignty}}];
    const [calendar]=await mountsAt(tx,cut,"calendar-culture");
    if (calendar?.enabled && calendar.granularity!=="off") {
      const calendars=await componentsAt(tx,cut,{blueprintId:"calendar-culture",componentId:"calendarSystem",limit:65});
      if (calendars.length>64) throw new IntakeError("blueprint_budget_fault","Reduce the number of active calendars.");
      for (const {entityId,data} of calendars) {
        const cal=data as Row;
        const shift=((cal.offsetMinutes ?? 0)-(cal.dayStartMinutes ?? 0))*60000-(cal.epochClockMs ?? 0);
        const day=Math.floor((clockMs+shift)/86400000);
        if (day===Math.floor((r.clock_ms+shift)/86400000)) continue;
        ids.add(entityId);
        for (const key of [...cal.paydayEntityIds ?? [],...cal.observerEntityIds ?? []]) ids.add(key);
        events.push({type:"onClockTick",entityId,scheduleId:"calendar_day",periodKey:"day-"+day,
          data:{fromClockMs:r.clock_ms,toClockMs:clockMs}});
      }
      if (events.length>1) {
        const books=await componentsAt(tx,cut,{blueprintId:"economy",componentId:"financialBook",entityIds:[...ids]});
        for (const book of books) for (const a of (book.data as Row).accounts) if (a.ownerEntityId) ids.add(a.ownerEntityId);
      }
    }
    const hooks=await runBlueprintHooks(tx,{...key,signal,actorSeat:"owner",takeId:id,expectedHeadSeq:head,
      clockMs,entityIds:[...ids],events},executor);
    if (!hooks.ok) throw new IntakeError("blueprint_budget_fault","Resolve the Blueprint fault before continuing.");
    const citation:Citation={sourceId:id,chapterOrMsg:String(event.step),byteRange:[0,Buffer.byteLength(event.text)]};
    if (actor) await tx`INSERT INTO rpe_v5.rpe_ingestion_actor VALUES(${id},${actor.actor_id},${actor.name},
      ${json(tx,citation)}) ON CONFLICT DO NOTHING`;
    const [receiptId]=await new Draft(worldId,id).add(tx,{world_id:worldId,branch_id:branchId},[{
      kind:"scene",authority:"authoritative_canon",citation,payload:{witnesses,text:event.text,clockMs,rumors:[]},
    }]);
    const sourceReceiptIds=[r.state.receiptId,hooks.receiptId].filter(Boolean);
    const result=await advance(tx,{...key,actorSeat:"owner",expectedHeadSeq:hooks.headSeq});
    const before={realities:[h],...(live && {sovereignty:cut.sovereigntyProfile})};
    const after={realities:[{...h,clockEpochMs:clockMs}],...(live && {sovereignty:profile}),sourceReceiptIds,
      epoch:{...event,witnesses,forgedSovereignty:c.forgedSovereignty}};
    await tx`SELECT pg_advisory_xact_lock(2,hashtext(${worldId}))`;
    const lock=await checkProtectedUnknowns(tx,{...key,claimSummary:event.text});
    if (lock.verdict==="LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(lock.lockId);
    await tx`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
      beat_index,world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      VALUES(${receiptId},${worldId},${branchId},${key.realityId},${result.seq},${id},0,${clockMs},'owner','macro_epoch',
        ${witnesses}::text[],${json(tx,before)},${json(tx,after)},${event.text},${json(tx,c.forgedSovereignty)},${Date.now()})`;
    await applyProjections(tx,result,after);
    const physical=event.threshold || hooks.salienceSignals.length>0;
    const interrupt=!settling && (physical || event.culture) ? {kind:physical ? "physical_economic_threshold":"cultural_turning_point",
      step:event.step,receiptId,summary:event.text,signals:hooks.salienceSignals} : null;
    const state={reserves:event.reserves,trust:event.trust,receiptId,mercy:event.mercy,lastAction:r.state.lastAction};
    await tx`UPDATE rpe_v5.rpe_epoch_run SET step=${event.step},head_seq=${result.headSeq},clock_ms=${clockMs},
      status=${interrupt ? "interrupted":"running"},interrupt=${interrupt ? json(tx,interrupt):null},
      state=${json(tx,state)},updated_at=${Date.now()} WHERE run_id=${id}`;
    signal.throwIfAborted();
  }
}

const forecast=obj({estimatedCalls:int(),estimatedTokens:int(),estimatedCostUsdBand:arr(num()),
  modelPlan:opt(str()),excavation:bool(),crystallization:bool()});
export const epochPreviewOp=defineAsyncOp({
  plane:"worker-terminal",name:"ingestion.epochPreview",moduleUrl:import.meta.url,
  memoryBudgetMiB:128,maxInputBytes:262144,timeoutMs:30000,
  inputSchema:obj({connectionUrl:str(),worldId:id,branchId:str(),config:epochConfig,models:opt(bindings)}),
  async fn(_ctx,{connectionUrl,worldId,branchId,config,models}) {
    await using sql=createPostgresPool(connectionUrl,{max:1});
    return await new EpochForge({worldId,branchId},await ModelExtractor.load(sql,models)).preflight(sql,config);
  },
});
export const epochOp=defineAsyncOp({
  plane:"worker-blueprint",name:"ingestion.epoch",moduleUrl:import.meta.url,
  memoryBudgetMiB:32,maxInputBytes:262144,timeoutMs:30000,
  inputSchema:obj({connectionUrl:str(),worldId:id,branchId:str(),config:opt(epochConfig),runId:opt(id),
    estimate:opt(forecast),spendCapUsd:opt(spend),answer:opt(epochResponse),fork:opt(obj({branchId:str(),sessionId:str()}))}),
  async fn(ctx,{connectionUrl,worldId,branchId,config,runId,answer,fork,estimate,spendCapUsd}) {
    await using sql=createPostgresPool(connectionUrl,{max:1});
    const forge=new EpochForge({worldId,branchId});
    return config ? await forge.start(sql,config,ctx.signal,{execute:ctx.guard},estimate) :
      await forge.resume(sql,runId ?? IntakeError.missing(),ctx.signal,{execute:ctx.guard},answer,fork,spendCapUsd);
  },
});
