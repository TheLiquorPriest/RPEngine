// CORE §6.6. Only offstage actors without a live claim may move at the saved literary clock.
import type { Sql,TransactionSql } from "postgres";
import { readBlueprintMounts, type BlueprintEvent, type BlueprintExecutor } from "../../blueprints";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, readCut, type Database } from "../../kernel/cow/read";
import { flightLog } from "../../kernel/log";
import { cascade } from "../blueprints";
import { beatSlice,problem,turnAt,type TakeRef,type TakeState } from "../phase-a/store";
import { ClaimGate,claimKeys } from "../claims";
import { runEpoch } from "../company/checkpoints";

type Envelope=TakeRef & {pathEpoch:number};
type Stage="clerk"|"keeper"|"castlife";
const seatFor=(stage:Stage)=>stage==="castlife" ? "stage-director" : stage;

// Keep the originally filed witnesses, even after Clerk narrows the audience
// for a delivery. A canonical place can also be addressed as an entity.
async function footprint(sql:Sql,ref:Envelope) {
  const keys=new Set<string>();
  let cursor="";
  for (;;) {
    const rows=await sql`with ${turnAt(sql,ref)}, filed as (
      select distinct on (p.promise_id) p.promise_id,p.beat_index,p.canonical_target_id target,
        p.reconciliation_unit_key unit,p.witness_seat_ids witnesses,p.spec_jsonb spec,p.depends_on_ids parents
      from lineage l join rpe_v5.rpe_promise_ledger p on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
      join chosen t on t.active_take_id=p.take_id and t.path_epoch=p.path_epoch and t.turn_seq=p.literary_turn_seq
      where p.literary_turn_seq=${ref.turnSeq} and p.take_id=${ref.takeId} and p.path_epoch=${ref.pathEpoch}
        and p.promise_id>${cursor} and not p.deleted and p.status not in ('superseded','dropped')
      order by p.promise_id,l.hop desc,p.state_seq limit 100)
      select f.*,b.place_id,b.scene_focalizer_actor_id,b.speaker_spans from filed f
      left join (${beatSlice(sql,ref,ref.turnSeq,ref.takeId)}) b using(beat_index) order by f.promise_id limit 100`;
    for (const p of rows) {
      const actors=new Set<string>(p.witnesses),entities=new Set<string>(p.witnesses);
      const places=new Set<string>(),stores=new Set<string>();
      if (p.target) {
        entities.add(p.target);
        places.add(p.target);
        actors.add(p.target);
      }
      if (p.place_id) places.add(p.place_id);
      if (p.scene_focalizer_actor_id) actors.add(p.scene_focalizer_actor_id);
      for (const span of p.speaker_spans ?? []) if (span.speakerEntityId) actors.add(span.speakerEntityId);
      if (p.unit) stores.add(p.unit);
      for (const detail of [p.spec,p.spec.preReleasePlan,p.spec.releasedProse]) {
        if (!detail) continue;
        for (const e of detail.entities ?? []) if (e.entityId) entities.add(e.entityId);
        for (const id of detail.posting?.entityIds ?? []) entities.add(id);
        for (const [name,id] of Object.entries({...detail,...detail.facts,...detail.posting?.args})) {
          if (typeof id!=="string" || !id) continue;
          if (/placeId$/i.test(name)) places.add(id);
          if (/actorId$/i.test(name)) actors.add(id);
          if (/entityId$/i.test(name)) entities.add(id);
          if (/storeId$/i.test(name)) stores.add(id);
        }
      }
      for (const k of claimKeys({promiseIds:[p.promise_id,...p.parents],placeIds:[...places],entityIds:[...entities],
        actorIds:[...actors].map(a=>a.replace(/^character:/,"")),storeIds:[...stores]})) keys.add(k);
      cursor=p.promise_id;
    }
    if (rows.length<100) return [...keys];
  }
}

export async function settlementClaims(sql:Sql,ref:Envelope,stage:Stage,signal?:AbortSignal) {
  const stop=new AbortController(),seat=seatFor(stage),runId=runEpoch(ref,ref.pathEpoch)+":"+stage+":"+crypto.randomUUID();
  const lifecycle=signal ? AbortSignal.any([signal,stop.signal]) : stop.signal;
  // A background stage has no interactive gate. Leave it retryable when a
  // different paused path already owns a key. Live intake owns the decision.
  const gate=new ClaimGate(sql,ref,runId,seat,stage,lifecycle,flightLog,()=>{
    if (gate.contention) stop.abort(problem("claim_contention",409));
  });
  try {
    await gate.acquire(await footprint(sql,ref));
    lifecycle.throwIfAborted();
  } catch (error) {
    await gate[Symbol.asyncDispose]();
    throw error;
  }
  let paused=false;
  async function checkHold(db:Database=sql) {
    lifecycle.throwIfAborted();
    const [row]=await db`select 1 from rpe_v5.rpe_branch b join rph_documents d on d.session_id=b.rph_session_id
      cross join lateral (select content::jsonb doc from rph_document_revisions where session_id=d.session_id
        and document_id=d.id and kind='base' order by seq desc limit 1) r
      where b.world_id=${ref.worldId} and b.branch_id=${ref.branchId} and d.retired_at is null and d.scope_kind='session'
        and d.kind in ('rph.actors','rph.holds') and d.owner_id=0 and d.key_value=''
        and ((d.kind='rph.actors' and r.doc->'byId'->${"actor:"+seat}::text->>'standingPaused'='true') or
          (d.kind='rph.holds' and (r.doc ? 'sessionHold' or r.doc->'actorHolds' ? ${seat} or
            r.doc->'roomHolds' ? ${stage==="castlife"?"lane-stage-director":"lane-world"}))) limit 1`;
    if (row) {paused=true;throw problem("settlement_held",409);}
  }
  return {
    checkHold,
    async assert(tx:TransactionSql) {
      await checkHold(tx);
      await gate.assertOwned(tx);
    },
    async fault() {
      const [held]=await sql`select 1 from rpe_v5.rpe_structural_claim_lease where world_id=${ref.worldId}
        and branch_id=${ref.branchId} and holder_run_id=${runId} and holder_status='paused' limit 1`;
      if (signal?.aborted) return;
      await gate.yield(paused || held ? "paused" : "faulted");
    },
    [Symbol.asyncDispose]:()=>gate[Symbol.asyncDispose](),
  };
}

export async function stageCastlife(tx:TransactionSql,ref:TakeRef & {pathEpoch:number},state:TakeState,executor?:BlueprintExecutor) {
  const {realityId,endClock,startClock}=state;
  const scope={...ref,realityId,literaryTurnSeq:ref.turnSeq};
  const active=(await readBlueprintMounts(tx,scope)).filter(m=>m.enabled && m.bundle && m.granularity!=="off");
  const cut=await readCut(tx,scope);
  const ids=new Set<string>();
  const events:BlueprintEvent[]=[];
  const scheduled=(state.schedules ?? []).filter(job=>job.blueprintId==="castlife");
  const guest=active.find(m=>m.blueprintId==="castlife");
  if (guest && scheduled.length) {
    const actors=await tx`select e.entity_id from (${effective(tx,cut)}) e where not e.deleted and e.kind='person'
      and e.entity_id=any(${scheduled.map(job=>job.entityId)}::text[])
      and e.state_json#>>'{attributes,onStage}' is distinct from 'true'
      and not exists(select 1 from rpe_v5.rpe_structural_claim_lease l where l.world_id=${ref.worldId}
        and l.branch_id=${ref.branchId} and l.holder_stage='live_turn' and l.expires_at>${Date.now()}
        and l.claim_key in ('actor:'||e.entity_id,'entity:'||e.entity_id,'place:'||e.place_id))
      limit ${scheduled.length}`;
    for (const job of scheduled) {
      if (!actors.some(a=>a.entity_id===job.entityId) || !guest.bundle!.hooks.some(h=>h.scheduleId===job.scheduleId)) continue;
      ids.add(job.entityId);
      events.push({type:"onClockTick",scheduleId:job.scheduleId,periodKey:job.periodKey,entityId:job.entityId,data:job.changes});
    }
  }
  const hour=Math.floor(endClock/3600000), crossedHour=hour!==Math.floor(startClock/3600000);
  function schedule(entityId:string,scheduleId:string,times:number[]) {
    const due=times.filter(t=>t>startClock && t<=endClock);
    if (!crossedHour && !due.length) return;
    ids.add(entityId);
    if (!events.some(e=>e.entityId===entityId && e.scheduleId===scheduleId))
      events.push({type:"onClockTick",scheduleId,entityId,periodKey:due.length ? "at-"+Math.max(...due) : "hour-"+hour});
  }
  if (endClock>startClock && active.some(m=>m.blueprintId==="castlife")) {
    const agenda=await tx`select owner_entity_id,place_id,num_a,num_b from
      (${blueprintRows(tx,cut,"record",{blueprintId:"castlife"})}) p
      where ((table_id='routines' and status_key in ('active','held')) or (table_id='obligations' and status_key='scheduled'))
        and (${crossedHour} or (num_a>${startClock} and num_a<=${endClock}) or (num_b>${startClock} and num_b<=${endClock}))
        and exists (select 1 from (${effective(tx,cut)}) e where e.entity_id=p.owner_entity_id and not e.deleted
          and e.kind='person' and e.state_json#>>'{attributes,onStage}' is distinct from 'true')
        and not exists (select 1 from rpe_v5.rpe_structural_claim_lease l where l.world_id=${ref.worldId}
          and l.branch_id=${ref.branchId} and l.holder_stage='live_turn' and l.expires_at>${Date.now()}
          and l.claim_key in ('actor:'||p.owner_entity_id,'place:'||p.place_id,'entity:'||p.owner_entity_id))
      order by owner_entity_id,table_id,record_id limit 201`;
    if (agenda.length>200) throw new RangeError("Too many daily stops for one settlement");
    const times=new Map<string,number[]>();
    for (const {owner_entity_id:actor,place_id:place,num_a:start,num_b:due} of agenda) {
      if (place) ids.add(place);
      const values=times.get(actor) ?? [];
      values.push(Number(start),Number(due));
      times.set(actor,values);
    }
    for (const [actor,due] of times) schedule(actor,"castlife_hourly",due);
  }

  if (events.length) {
    const outcome=await cascade(tx,{...scope,actorSeat:"Stage Director",clockMs:endClock,events,entityIds:[...ids]},executor,active);
    if (outcome.faults.length) throw new Error(outcome.faults.map(f=>JSON.stringify(f)).join("\n"));
  }
  flightLog.info({...ref,area:"turn",event:"castlife.staged",message:"Offstage schedule processed",
    data:{pathEpoch:ref.pathEpoch,events:events.length}});
  return events.length;
}
