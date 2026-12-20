// CORE §§6.1, 8.2 and 9.1. Model-free post-release settlement, including restart drain at A.0.
import type { Sql, TransactionSql } from "postgres";
import { projectTurnToWikiPhaseB1 } from "../../wiki/compiler";
import { json, localizeTurn, lockBranch, problem, takeAt, type BranchHead, type Data, type TakeState, type Schedule, type TakeRef, type TurnRef } from "../phase-a/store";

import { readBlueprintMounts,readBlueprintComponents,readBlueprintTick,type BlueprintEvent,type BlueprintExecutor } from "../../blueprints";
import { blueprintRows, captureBlueprintDeltas } from "../../kernel/cow/projections";
import { effective, readCut } from "../../kernel/cow/read";
import { mutate } from "../../kernel/cow/write";
import { cascade } from "../blueprints";

// A declarative schedule can carry its own posting instead of naming an installed hook.
// Admit the posting and its period key as one reversible cut, including inherited preimages.
async function post(tx:TransactionSql,ref:TakeRef,realityId:string,clock:number,job:Schedule) {
  const {blueprintId,entityId,scheduleId,periodKey,componentId,semver,changes}=job;
  const scope={...ref,realityId};
  if (await readBlueprintTick(tx,{...scope,blueprintId,entityId,scheduleId,periodKey})) return 0;
  const [old]=await readBlueprintComponents(tx,{...scope,blueprintId,entityIds:[entityId],componentId});
  const cut=await readCut(tx,scope);
  await mutate(tx,{...scope,actorSeat:"Clerk",expectedHeadSeq:cut.seq,blueprintId,blueprintSemver:semver},"blueprint.tick",
    async (inner,next,receiptId)=>{
      const key={blueprint_id:blueprintId,reality_id:realityId,entity_id:entityId};
      const captured=await captureBlueprintDeltas(inner,cut,[
        {kind:"component",key:{...key,component_id:componentId},value:{semver,turn_seq:next.seq,data_jsonb:{...old?.data as Data,...changes}}},
        {kind:"tick",key:{...key,schedule_id:scheduleId,period_key:periodKey},value:{receipt_id:receiptId,settled_at_clock_ms:clock}},
      ]);
      return {targetEntityIds:[entityId],clockMs:clock,wordedSummary:scheduleId,before:{blueprints:captured.local},after:{blueprints:captured.after}};
    });
  return 1;
}

async function settleHooks(tx:TransactionSql,ref:TakeRef,state:TakeState,executor?:BlueprintExecutor) {
  const {realityId,endClock,startClock,schedules=[]}=state;
  const scope={...ref,realityId};
  const mounts=await readBlueprintMounts(tx,scope);
  const active=mounts.filter(m=>m.enabled && m.bundle && m.granularity!=="off");
  const events:BlueprintEvent[]=[];
  const ids=new Set([...state.changedEntities ?? [],...schedules.map(s=>s.entityId)]);
  let ticks=0;
  for (const job of schedules) {
    const m=mounts.find(m=>m.blueprintId===job.blueprintId);
    if (!m) ticks+=await post(tx,ref,realityId,endClock,job);
    else if (active.includes(m) && m.bundle?.hooks.some(h=>h.scheduleId===job.scheduleId)) {
      events.push({type:"onClockTick",scheduleId:job.scheduleId,entityId:job.entityId,periodKey:job.periodKey,data:job.changes});
    }
  }
  // Calendar guests own the projection and pay cycle. Select observers and payees
  // in the same cut so their derived events can post in this one savepoint.
  if (endClock>startClock && active.some(m=>m.blueprintId==="calendar-culture")) {
    const cut=await readCut(tx,scope);
    const days=await tx`with calendars as (
      select entity_id,data_jsonb,((coalesce((data_jsonb->>'offsetMinutes')::numeric,0)
        -coalesce((data_jsonb->>'dayStartMinutes')::numeric,0))*60000
        -coalesce((data_jsonb->>'epochClockMs')::numeric,0)) as shift
      from (${blueprintRows(tx,cut,"component",{blueprintId:"calendar-culture",componentId:"calendarSystem"})}) p)
      select entity_id,data_jsonb,floor((${endClock}+shift)/86400000)::text as day from calendars
      where floor((${startClock}+shift)/86400000)<floor((${endClock}+shift)/86400000)
        or entity_id=any(${events.filter(e=>e.scheduleId==="calendar_day").map(e=>e.entityId!)}::text[])
      order by entity_id limit 201`;
    for (const {entity_id:entityId,data_jsonb:calendar,day} of days) {
      ids.add(entityId);
      for (const id of [...calendar.paydayEntityIds ?? [],...calendar.observerEntityIds ?? []]) ids.add(id);
      if (!events.some(e=>e.entityId===entityId && e.scheduleId==="calendar_day"))
        events.push({type:"onClockTick",scheduleId:"calendar_day",entityId,periodKey:"day-"+day,
          data:{fromClockMs:startClock,toClockMs:endClock}});
    }
  }
  if (events.some(e=>e.scheduleId==="payday_1_15" || e.scheduleId==="calendar_day")) {
    const books=await readBlueprintComponents(tx,{...scope,blueprintId:"economy",componentId:"financialBook",entityIds:[...ids]});
    for (const {data} of books) for (const a of (data as {accounts:{ownerEntityId?:string}[]}).accounts)
      if (a.ownerEntityId) ids.add(a.ownerEntityId);
  }
  const startDay = Math.floor(startClock/86400000), endDay = Math.floor(endClock/86400000);
  if (endDay > startDay && active.some(m=>m.blueprintId==="vehicles" && m.granularity==="simulation")) {
    const cut = await readCut(tx,scope);
    const vehicles = await tx`select v.entity_id,v.data_jsonb->'seats' as seats,v.data_jsonb->'keyHolderEntityIds' as holders
      from (${blueprintRows(tx,cut,"component",{blueprintId:"vehicles",componentId:"vehicleSpec"})}) v
      join (${effective(tx,cut)}) e using(entity_id)
      where not e.deleted and e.kind='vehicle' and e.state_json->>'aliveOrIntact'='true'
        and v.data_jsonb->>'status' in ('parked','underway')
      order by v.entity_id limit 201`;
    for (const {entity_id:entityId,seats,holders} of vehicles) {
      ids.add(entityId);
      for (const id of holders) ids.add(id);
      for (const seat of seats) if (seat.occupantEntityId) ids.add(seat.occupantEntityId);
      if (!events.some(e=>e.entityId===entityId && e.scheduleId==="vehicle_daily"))
        events.push({type:"onClockTick",scheduleId:"vehicle_daily",entityId,periodKey:"day-"+endDay,
          data:{elapsedDays:endDay-startDay}});
    }
  }
  for (const m of active) {
    const componentId=({castlife:"routineAgenda",weather:"weatherState",combat:"combatEncounter"} as Record<string,string>)[m.blueprintId];
    if (!componentId) continue;
    const rows=await readBlueprintComponents(tx,{...scope,blueprintId:m.blueprintId,componentId});
    for (const {entityId,data} of rows) {
      if (m.blueprintId==="combat") {
        if ((data as {active:boolean}).active) ids.add(entityId);
        continue;
      }
      const weather=m.blueprintId==="weather";
      const scheduleId=weather ? "weather_step" : "castlife_hourly";
      const scheduled=events.some(e=>e.entityId===entityId && e.scheduleId===scheduleId);
      const row=data as {stagedCourse?:{atClockMs:number}[];abnormalOverride?:{expiresAtClockMs:number};commitments?:{dueClockMs:number;targetPlaceId:string}[];
        occasions?:{rsvp:string;startClockMs:number;hostPlaceId:string}[];routines?:{targetPlaceId:string}[]};
      const hour=Math.floor(endClock/3600000);
      const due=[...row.stagedCourse?.map(s=>s.atClockMs) ?? [],...row.commitments?.map(s=>s.dueClockMs) ?? [],
        ...row.occasions?.filter(o=>o.rsvp==="accepted").map(o=>o.startClockMs) ?? [],
        row.abnormalOverride?.expiresAtClockMs ?? Infinity].filter(t=>t>startClock && t<=endClock);
      if (!scheduled && !due.length && hour===Math.floor(startClock/3600000)) continue;
      for (const target of [...row.routines ?? [],...row.commitments ?? []]) ids.add(target.targetPlaceId);
      for (const invite of row.occasions ?? []) ids.add(invite.hostPlaceId);
      if (scheduled) continue;
      ids.add(entityId);
      events.push({type:"onClockTick",scheduleId,entityId,periodKey:due.length ? "at-"+Math.max(...due) : "hour-"+hour});
    }
  }
  if (active.some(m=>m.bundle!.hooks.some(h=>h.event==="onTurnClose"))) events.push({type:"onTurnClose"});
  if (events.length) {
    const places=events.filter(e=>e.scheduleId==="weather_step").map(e=>e.entityId!);
    if (places.length) {
      const cut=await readCut(tx,scope);
      const occupants=await tx`select entity_id from (${effective(tx,cut)}) e where not deleted and kind='person'
        and place_id=any(${places}::text[]) order by entity_id limit 201`;
      for (const row of occupants) ids.add(row.entity_id);
    }
    const result=await cascade(tx,{...scope,actorSeat:"Clerk",clockMs:endClock,events,entityIds:[...ids]},executor,active);
    ticks+=result.ticks;
    for (const id of result.changed) ids.add(id);
    if (result.faults.length) await tx`update rpe_v5.rpe_chronicle_take set provenance=jsonb_set(provenance,'{turnFaults}',
      coalesce(provenance->'turnFaults','[]'::jsonb)||${json(tx,result.faults)})
      where world_id=${ref.worldId} and branch_id=${ref.branchId} and turn_seq=${ref.turnSeq} and take_id=${ref.takeId}`;
  }
  return {ticks,changedEntityIds:[...ids],seq:(await readCut(tx,scope)).seq};
}

export async function settleLocked(tx: TransactionSql, ref: TurnRef, head: BranchHead, expectedTake?: string, executor?:BlueprintExecutor) {
  const take = await takeAt(tx, ref);
  if (expectedTake && take.take_id !== expectedTake) throw problem("head_seq_conflict", 409);
  const stage = "post_release_b1" as const;
  if (take.phase_b1_status === "settled") return { stage, status: "settled" as const, ticks: 0, articles: 0 };
  if (head.lastTurnSeq !== ref.turnSeq) throw problem("head_seq_conflict", 409);
  await localizeTurn(tx,ref,take);
  const target = { ...ref, takeId: take.take_id };
  const { realityId } = take.provenance;
  try {
    return await tx.savepoint(async sub => {
      const {ticks,changedEntityIds,seq}=await settleHooks(sub,target,take.provenance,executor);
      // The internal projection writes the full index. ACLs on each chunk
      // still govern every reader, and no article content leaves this job.
      const scope = {
        worldId: ref.worldId, branchId: ref.branchId, realityId,
        principal: { authenticated: true as const, principalKind: "owner" as const, allowedPostures: [], veilPolicy: "open" as const },
      };
      const project=(turnSeq:number)=>projectTurnToWikiPhaseB1(sub,scope,{turnSeq,takeId:take.take_id,changedEntityIds});
      const projection=await project(ref.turnSeq);
      if (seq!==ref.turnSeq && changedEntityIds.length) await project(seq);
      const articles = projection.entityIds.length;
      await sub`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='settled'
        WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq}`;
      return { stage, status: "settled" as const, ticks, articles };
    });
  } catch (error) {
    await tx`UPDATE rpe_v5.rpe_chronicle_turn SET phase_b1_status='faulted'
      WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND turn_seq=${ref.turnSeq}`;
    return { stage, status: "faulted" as const, error: String(error) };
  }
}

export async function runPhaseB1Settlement(sql: Sql, ref: TurnRef & { takeId?: string }, executor?:BlueprintExecutor) {
  const start = performance.now();
  const result = await sql.begin(async tx => settleLocked(tx, ref, await lockBranch(tx, ref), ref.takeId,executor));
  return { ...result, elapsedMs: performance.now() - start };
}
