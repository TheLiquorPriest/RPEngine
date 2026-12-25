// CORE §6.6. Only offstage actors without a live claim may move at the saved literary clock.
import type { TransactionSql } from "postgres";
import { readBlueprintMounts, type BlueprintEvent, type BlueprintExecutor } from "../../blueprints";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, readCut } from "../../kernel/cow/read";
import { flightLog } from "../../kernel/log";
import { cascade } from "../blueprints";
import type { TakeRef, TakeState } from "../phase-a/store";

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
