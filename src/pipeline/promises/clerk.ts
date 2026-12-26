// CORE §§2.2, 6.6, 9.1. Resolve filed details and settle calendar postings in the same locked cut.
import type { TransactionSql } from "postgres";
import { json, problem, receipt, storedBeats, witness, type Data, type TakeState, type Schedule, type TakeRef } from "../phase-a/store";
import { flightLog } from "../../kernel/log";
import { invokeBlueprintVerb } from "../../blueprints";
import { storyTimeCut } from "../../kernel/cow";
import { commitKernelMutation } from "../../kernel/cow/write";
import type { EntityState } from "../../kernel/cow/read";
import { extractAndStripThoughtSpans } from "../prose";
import { lineage } from "../../minds/tiers/access";
export { runPhaseB2Consolidation, consolidate, clearBeatIndex, type ConsolidationHooks, type Intersection } from "./keeper";
import { includeAccountOwners,localCalendars,readBlueprintMounts,readBlueprintComponents,readBlueprintTick,type BlueprintEvent,type BlueprintExecutor } from "../../blueprints";
import { blueprintRows, captureBlueprintDeltas } from "../../kernel/cow/projections";
import { effective, readCut } from "../../kernel/cow/read";
import { mutate } from "../../kernel/cow/write";
import { cascade } from "../blueprints";

// A declarative schedule can carry its own posting instead of naming an installed hook.
// Admit the posting and its period key as one reversible cut, including inherited preimages.
async function post(tx:TransactionSql,ref:TakeRef,realityId:string,clock:number,job:Schedule) {
  const {blueprintId,entityId,scheduleId,periodKey,componentId,semver,changes}=job;
  const scope={...ref,realityId,literaryTurnSeq:ref.turnSeq};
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

export async function settleHooks(tx:TransactionSql,ref:TakeRef,state:TakeState,executor?:BlueprintExecutor) {
  const {realityId,endClock,startClock,schedules=[]}=state;
  const scope={...ref,realityId,literaryTurnSeq:ref.turnSeq};
  const trial=endClock>startClock ? await storyTimeCut(tx,await readCut(tx,scope),startClock,endClock) : undefined;
  const mounts=await readBlueprintMounts(tx,scope);
  const active=mounts.filter(m=>m.enabled && m.bundle && m.granularity!=="off");
  const events:BlueprintEvent[]=[];
  const ids=new Set([...state.changedEntities ?? [],...schedules.map(s=>s.entityId)]);
  let ticks=0;
  for (const job of schedules) {
    if (job.blueprintId === "castlife") continue;
    const m=mounts.find(m=>m.blueprintId===job.blueprintId);
    if (!m) ticks+=await post(tx,ref,realityId,endClock,job);
    else if (active.includes(m) && m.bundle?.hooks.some(h=>h.scheduleId===job.scheduleId)) {
      events.push({type:"onClockTick",scheduleId:job.scheduleId,entityId:job.entityId,periodKey:job.periodKey,data:job.changes});
    }
  }
  const cut=await readCut(tx,scope);
  // Calendar guests own the projection and pay cycle. Select observers and payees
  // in the same cut so their derived events can post in this one savepoint.
  if (endClock>startClock && active.some(m=>m.blueprintId==="calendar-culture")) {
    const days=await localCalendars(tx,cut,startClock,endClock,201,
      events.filter(e=>e.scheduleId==="calendar_day").map(e=>e.entityId!));
    if (days.length>200) throw new RangeError("Too many local calendars for one settlement");
    for (const {entityId,config:calendar,day} of days) {
      ids.add(entityId);
      for (const id of [...calendar.paydayEntityIds ?? [],...calendar.observerEntityIds ?? []]) ids.add(id);
      if (!events.some(e=>e.entityId===entityId && e.scheduleId==="calendar_day"))
        events.push({type:"onClockTick",scheduleId:"calendar_day",entityId,periodKey:"day-"+day,
          data:{fromClockMs:startClock,toClockMs:endClock}});
    }
  }
  if (events.some(e=>e.scheduleId==="payday_1_15" || e.scheduleId==="calendar_day")) {
    await includeAccountOwners(tx,cut,ids);
  }
  const startDay = Math.floor(startClock/86400000), endDay = Math.floor(endClock/86400000);
  if (endDay > startDay && active.some(m=>m.blueprintId==="vehicles" && m.granularity==="simulation")) {
    const vehicles = await tx`select v.target_entity_id as entity_id,v.owner_entity_id
      from (${blueprintRows(tx,cut,"record",{blueprintId:"vehicles",componentId:"fleet_records"})}) v
      join (${effective(tx,cut)}) e on e.entity_id=v.target_entity_id
      where not e.deleted and e.kind='vehicle' and e.state_json->>'aliveOrIntact'='true'
        and v.status_key in ('parked','in_transit')
      order by v.target_entity_id limit 201`;
    for (const {entity_id:entityId,owner_entity_id:owner} of vehicles) {
      ids.add(entityId);
      if (owner) ids.add(owner);
      if (!events.some(e=>e.entityId===entityId && e.scheduleId==="vehicle_daily"))
        events.push({type:"onClockTick",scheduleId:"vehicle_daily",entityId,periodKey:"day-"+endDay,
          data:{elapsedDays:endDay-startDay}});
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
  if (endClock>startClock && active.some(m=>m.blueprintId==="weather")) {
    const regions=await tx`select place_id,data_jsonb from
      (${blueprintRows(tx,cut,"record",{blueprintId:"weather",componentId:"region_weather"})}) p
      order by place_id limit 201`;
    if (regions.length>200) throw new RangeError("Too many weather regions for one settlement");
    for (const {place_id:place,data_jsonb:weather} of regions)
      schedule(place,"weather_step",[...weather.stagedCourse.map((s:{atClockMs:number})=>s.atClockMs),
        weather.abnormalOverride?.expiresAtClockMs ?? Infinity]);
  }
  // First-party period handlers page the actor's records. A single event
  // covers the elapsed interval, including skips that cross several deadlines.
  for (const m of active) {
    const schedules=new Set(m.bundle!.hooks.filter(h=>h.event==="onPeriodTick" && h.scheduleId &&
      ["property_upkeep","endeavor_progress","commitment_deadline"].includes(h.scheduleId)).map(h=>h.scheduleId!));
    if (!schedules.size) continue;
    const owners=await tx`select distinct owner_entity_id from
      (${blueprintRows(tx,cut,"record",{blueprintId:m.blueprintId})}) r
      where not deleted and owner_entity_id is not null
        and coalesce(status_key,'') not in ('cancelled','expired','fulfilled','completed','closed','archived')
      order by owner_entity_id limit 201`;
    if (owners.length>200) throw new RangeError("Too many scheduled owners for one settlement");
    for (const {owner_entity_id:entityId} of owners) for (const scheduleId of schedules) {
      if (events.some(e=>e.entityId===entityId && e.scheduleId===scheduleId)) continue;
      ids.add(entityId);
      events.push({type:"onClockTick",scheduleId,entityId,periodKey:"turn-"+ref.turnSeq+"-"+endClock,
        data:{fromClockMs:startClock,toClockMs:endClock,elapsedDays:endDay-startDay}});
    }
  }
  // Combat's onTurnClose guest selects active encounters through its own indexed cursor.
  if (active.some(m=>m.bundle!.hooks.some(h=>h.event==="onTurnClose"))) events.push({type:"onTurnClose"});
  if (events.length) {
    const places=events.filter(e=>e.scheduleId==="weather_step").map(e=>e.entityId!);
    if (places.length) {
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
  return {ticks,nextDueClockMs:trial?.nextClockMs,changedEntityIds:[...ids],seq:(await readCut(tx,scope)).seq};
}


interface Posting { blueprintId:string; verb:string; args:unknown; entityIds?:string[] }
interface Detail {
  entities?:EntityState[];
  posting?:Posting;
  facts?:Data;
}
interface Evidence extends Detail { quote:string }
interface Specification extends Detail {
  releasedProse?:Evidence;
  preReleasePlan?:Detail;
  enduringCanon?:{receiptId:string};
  speculative?:boolean;
  promiseReceiptId?:string;
  priorPostingReceiptId?:string;
}
export interface PromiseFiling {
  promiseId:string; kind:"inventory_currency"|"spatial_travel"|"entity_detail"|"clock_obligation"|"consequence_ruling";
  publicTitle:string; beatIndex:number; canonicalTargetId?:string; reconciliationUnitKey?:string;
  dependsOnIds?:string[]; affectedWorkspaceIds?:string[]; witnessSeatIds?:string[];
  sovereigntyPole:"cold_entropy"|"plausible_drama"|"story_defined"; spec:Specification;
}

export async function filePromise(tx:TransactionSql,ref:TakeRef,item:PromiseFiling) {
  if ((item.spec.posting || item.spec.preReleasePlan?.posting || item.spec.releasedProse?.posting) &&
      !item.reconciliationUnitKey?.trim()) throw problem("missing_reconciliation_unit",409);
  if (!item.promiseId || !item.publicTitle.trim() || item.dependsOnIds?.includes(item.promiseId)) throw problem("invalid_promise");
  // Another Telling reopens the old suffix at this same head. Replace
  // the filing, retaining delivery evidence only for the same posting unit.
  const inserted=await tx`insert into rpe_v5.rpe_promise_ledger as prior
    (world_id,branch_id,promise_id,state_seq,reality_id,literary_turn_seq,take_id,beat_index,path_epoch,kind,status,
      canonical_target_id,reconciliation_unit_key,depends_on_ids,public_title,spec_jsonb,sovereignty_pole,sovereignty_snapshot,
      affected_workspace_ids,witness_seat_ids,created_at)
    select b.world_id,b.branch_id,${item.promiseId},b.head_seq,b.active_reality_id,t.turn_seq,t.active_take_id,${item.beatIndex},
      t.path_epoch,${item.kind},'promised',${item.canonicalTargetId ?? null},${item.reconciliationUnitKey ?? null},
      ${item.dependsOnIds ?? []},${item.publicTitle},${json(tx,item.spec)},${item.sovereigntyPole},b.sovereignty_profile,
      ${item.affectedWorkspaceIds ?? []},${item.witnessSeatIds ?? []},${Date.now()}
    from rpe_v5.rpe_branch b join rpe_v5.rpe_chronicle_turn t using(world_id,branch_id)
    where b.world_id=${ref.worldId} and b.branch_id=${ref.branchId} and t.turn_seq=${ref.turnSeq} and t.active_take_id=${ref.takeId}
    ON CONFLICT (world_id,branch_id,promise_id,state_seq) DO UPDATE SET
      reality_id=excluded.reality_id,beat_index=excluded.beat_index,kind=excluded.kind,status=excluded.status,
      canonical_target_id=excluded.canonical_target_id,reconciliation_unit_key=excluded.reconciliation_unit_key,
      depends_on_ids=excluded.depends_on_ids,public_title=excluded.public_title,
      spec_jsonb=case when prior.reconciliation_unit_key=excluded.reconciliation_unit_key
        and prior.spec_jsonb ? 'priorPostingReceiptId' then excluded.spec_jsonb||jsonb_build_object(
          'priorPostingReceiptId',prior.spec_jsonb->'priorPostingReceiptId') else excluded.spec_jsonb end,
      sovereignty_pole=excluded.sovereignty_pole,sovereignty_snapshot=excluded.sovereignty_snapshot,
      affected_workspace_ids=excluded.affected_workspace_ids,witness_seat_ids=excluded.witness_seat_ids,
      patches_jsonb=excluded.patches_jsonb,prose_additions_md=excluded.prose_additions_md,
      landed_otherwise_jsonb=null,settled_at_state_seq=null,deleted=false,created_at=excluded.created_at
    where prior.literary_turn_seq=excluded.literary_turn_seq and prior.take_id=excluded.take_id
      and prior.path_epoch=excluded.path_epoch and prior.status='promised'`;
  if (!inserted.count) throw problem("head_seq_conflict",409);
  flightLog.info({...ref,area:"turn",event:"promise.opened",message:"World detail filed",data:{promiseId:item.promiseId}});
}

interface Pending {
  promise_id:string; branch_id:string; state_seq:string; beat_index:number; spec_jsonb:Specification;
  canonical_target_id:string|null; reconciliation_unit_key:string|null; public_title:string;
  depends_on_ids:string[]; witness_seat_ids:string[]; kind:PromiseFiling["kind"];
  prose_literal:string|null; receipt_ids:string[]|null; place_id:string|null;
}
type Outcome="settled"|"landed_otherwise"|"dropped";

function waves(rows:Pending[],done:Set<string>) {
  const children=new Map<string,Pending[]>(),counts=new Map<string,number>();
  let ready:Pending[]=[];
  for (const row of rows) {
    const parents=[...new Set(row.depends_on_ids)].filter(id=>!done.has(id));
    counts.set(row.promise_id,parents.length);
    if (!parents.length) ready.push(row);
    for (const parent of parents) {
      const list=children.get(parent) ?? [];
      list.push(row);
      children.set(parent,list);
    }
  }
  const ordered:Pending[][]=[];
  let processed=0;
  while (ready.length) {
    const wave=ready;
    ready=[];
    processed+=wave.length;
    ordered.push(wave);
    for (const p of wave) for (const child of children.get(p.promise_id) ?? []) {
      const n=counts.get(child.promise_id)!-1;
      counts.set(child.promise_id,n);
      if (!n) ready.push(child);
    }
  }
  if (processed!==rows.length) throw problem("promise_dependency_conflict",409);
  return ordered;
}

async function delivery(tx:TransactionSql,ref:TakeRef,state:TakeState,p:Pending,executor?:BlueprintExecutor) {
  const {realityId,endClock}=state;
  const spec=p.spec_jsonb;
  const released=spec.releasedProse;
  const prose=p.prose_literal && extractAndStripThoughtSpans(p.prose_literal).publicProse;
  const told=!!released?.quote.trim() && !!prose?.includes(released.quote);
  if (spec.speculative && (!p.prose_literal || (released && !told))) return {status:"dropped" as const};
  const plan=spec.preReleasePlan;
  // The phase-A delivery map may carry bare facts. Keep structural postings
  // and entity changes typed, including validation of empty deliveries.
  const flat=plan && Object.keys(plan).length && !["posting","entities","facts"].some(k=>Object.hasOwn(plan,k));
  const detail:Detail=told ? released! : flat ? {facts:{...plan}} : plan ?? spec;
  const ids=detail.entities?.map(e=>e.entityId) ?? (p.canonical_target_id ? [p.canonical_target_id] : []);
  const scope={...ref,realityId,literaryTurnSeq:ref.turnSeq,beatIndex:p.beat_index,actorSeat:"Clerk"};
  let source="pre_release_plan",effectId:string|undefined;
  let status:Outcome="settled";
  let postingReceiptId:string|undefined;
  if (told) source="released_prose";
  if (spec.enduringCanon) {
    const [canon]=await tx`with ${lineage(tx,ref)} select k.receipt_id from lineage l join rpe_v5.rpe_kernel_receipt k
      on k.world_id=l.wid and k.branch_id=l.bid and k.state_seq<=l.cap where k.receipt_id=${spec.enduringCanon.receiptId}
      and k.reality_id=${realityId} and k.superseded_by_receipt_id is null and k.target_entity_ids && ${ids}::text[] limit 1`;
    if (!canon) throw Object.assign(problem("promise_canon_conflict",409),{promiseId:p.promise_id});
    source="enduring_canon";
    effectId=canon.receipt_id;
    if (told) status="landed_otherwise";
  } else {
    if (detail.posting && spec.priorPostingReceiptId) {
      const [prior]=await tx`with ${lineage(tx,ref)}
        select effect.receipt_id from lineage l join rpe_v5.rpe_kernel_receipt r
          on r.world_id=l.wid and r.branch_id=l.bid and r.state_seq<=l.cap
          join rpe_v5.rpe_kernel_receipt effect on effect.world_id=r.world_id and effect.branch_id=r.branch_id
            and effect.receipt_id=(r.after_slice->>'postingReceiptId')::uuid and effect.superseded_by_receipt_id is null
        where r.receipt_id=${spec.priorPostingReceiptId} and r.op_kind='promise_delivery'
          and r.after_slice->>'reconciliationUnitKey'=${p.reconciliation_unit_key}
          and r.literary_turn_seq=${ref.turnSeq} and r.reality_id=${realityId} limit 1`;
      postingReceiptId=prior?.receipt_id;
    }
    if (detail.posting && !postingReceiptId) {
      if (!p.reconciliation_unit_key) throw problem("missing_reconciliation_unit",409);
      if (!executor) throw problem("blueprint_executor_unavailable",503);
      let args=detail.posting.args;
      if (detail.posting.blueprintId==="oaths-quests" && args && typeof args==="object") {
        const [mount]=await readBlueprintMounts(tx,{...scope,blueprintId:detail.posting.blueprintId});
        const schema=mount?.bundle?.verbs.find(v=>v.name===detail.posting?.verb)?.inputSchema;
        const declares=(s:Record<string,unknown>):boolean=>{
          const variants=s.anyOf ?? s.oneOf;
          return Object.hasOwn(s.properties ?? {},"storyPromiseId") ||
            Array.isArray(variants) && variants.some(v=>v && typeof v==="object" && declares(v));
        };
        if (schema && declares(schema)) {
          if ("storyPromiseId" in args && args.storyPromiseId!==p.promise_id) throw problem("promise_posting_conflict",409);
          args={...args,storyPromiseId:p.promise_id};
        }
      }
      const result=await invokeBlueprintVerb(tx,{...scope,blueprintId:detail.posting.blueprintId,
        entityIds:detail.posting.entityIds ?? ids,verb:detail.posting.verb,args,
        audience:"gm_steward",clockMs:endClock,expectedHeadSeq:(await readCut(tx,scope)).seq},executor);
      if (!result.ok || result.dryRun || !result.receiptId) throw problem("promise_posting_conflict",409);
      postingReceiptId=result.receiptId;
    }
    if (detail.entities?.length) {
      const cut=await readCut(tx,scope);
      const current=await tx`select entity_id,state_json from (${effective(tx,cut)}) e
        where entity_id=any(${ids}::text[]) and not deleted limit ${ids.length}`;
      const existing=new Map(current.map(e=>[e.entity_id,e.state_json]));
      const fresh=detail.entities.filter(e=>!existing.has(e.entityId));
      for (const e of detail.entities) {
        const canon=existing.get(e.entityId);
        if (canon && (canon.kind!==e.kind || canon.canonicalName!==e.canonicalName)) {
          source="enduring_canon";
          status="landed_otherwise";
        }
      }
      if (fresh.length) effectId=(await commitKernelMutation(tx,{...scope,expectedHeadSeq:cut.seq,
        opKind:"promise.discovery",entities:fresh})).receiptId;
    }
    if (!detail.posting && !detail.entities?.length && !detail.facts) throw problem("missing_promise_delivery",409);
  }
  const after={promiseId:p.promise_id,source,effectId,postingReceiptId,reconciliationUnitKey:p.reconciliation_unit_key,status,wake:false,
    ...(source!=="enduring_canon" && {facts:detail.facts})};
  const id=await receipt(tx,ref,{kind:"promise_delivery",actor:"Clerk",clock:endClock,realityId,
    index:p.beat_index,summary:p.public_title,placeId:p.place_id,entityIds:ids,before:{promiseReceiptId:spec.promiseReceiptId},after});
  if (spec.promiseReceiptId) await tx`update rpe_v5.rpe_kernel_receipt set superseded_by_receipt_id=${id}
    where world_id=${ref.worldId} and branch_id=${ref.branchId} and receipt_id=${spec.promiseReceiptId}
      and op_kind='promise' and superseded_by_receipt_id is null`;
  // Carry only an observed change to an observed entity. Never pass the explanatory record or the plan to a seat.
  const witnesses:string[]=[];
  if (p.witness_seat_ids.length && p.receipt_ids?.length && ids.length) {
    const observed=await tx`with ${lineage(tx,ref)} select distinct i.actor_id,i.clarity from lineage l
      join rpe_v5.rpe_cast_sensory_inbox i on i.world_id=l.wid and i.branch_id=l.bid and i.state_seq<=l.cap
      where i.reality_id=${realityId} and i.literary_turn_seq=${ref.turnSeq} and i.beat_index=${p.beat_index}
        and i.source_receipt_id=any(${p.receipt_ids}::uuid[]) and i.actor_id=any(${p.witness_seat_ids}::text[])
        and i.clarity in ('clear','visual_only') limit ${p.witness_seat_ids.length}`;
    const names=await tx`select state_json->>'canonicalName' as name from (${effective(tx,await readCut(tx,scope))}) e
      where entity_id=${p.canonical_target_id ?? ids[0]} and not deleted limit 1`;
    for (const row of observed) if (names[0]?.name && !witnesses.includes(row.actor_id)) {
      await witness(tx,ref,realityId,p.beat_index,id,{actorId:row.actor_id,clarity:"visual_only",perceivedText:names[0].name});
      witnesses.push(row.actor_id);
    }
  }
  return {status,receiptId:id,source,witnesses};
}

export async function reconcile(tx:TransactionSql,ref:TakeRef & {pathEpoch:number},state:TakeState,executor?:BlueprintExecutor) {
  const rows:Pending[]=[];
  for (;;) {
    const last=rows.at(-1);
    const page:Pending[]=await tx<Pending[]>`with ${lineage(tx,ref)}, current as (
    select distinct on (p.promise_id) p.* from lineage l join rpe_v5.rpe_promise_ledger p
      on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
      where p.literary_turn_seq=${ref.turnSeq} and p.take_id=${ref.takeId} and p.path_epoch=${ref.pathEpoch}
      order by p.promise_id,l.hop desc,p.state_seq desc)
    select p.*,b.prose_literal,b.receipt_ids,b.place_id from current p
      left join (${storedBeats(tx,ref,ref.turnSeq,ref.takeId)}) b on b.beat_index=p.beat_index
      where not p.deleted and p.status in ('promised','claimed')
        ${last ? tx`and (p.beat_index,p.promise_id)>(${last.beat_index},${last.promise_id})` : tx``}
        order by p.beat_index,p.promise_id limit 100`;
    rows.push(...page);
    if (page.length<100) break;
  }
  if (!rows.length) return [];
  const deps=[...new Set(rows.flatMap(p=>p.depends_on_ids))];
  const owners=new Map<string,string>();
  const settled:{promise_id:string;reconciliation_unit_key:string|null;canonical_target_id:string|null}[]=[];
  for (;;) {
    const last=settled.at(-1);
    const page:typeof settled=await tx<typeof settled>`with ${lineage(tx,ref)}, current as (
    select distinct on (p.promise_id) p.* from lineage l join rpe_v5.rpe_promise_ledger p
      on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
    where p.promise_id=any(${deps}::text[]) or p.reconciliation_unit_key=any(${rows.flatMap(p=>p.reconciliation_unit_key ?? [])}::text[])
      or (p.literary_turn_seq=${ref.turnSeq} and p.canonical_target_id=any(${rows.flatMap(p=>p.canonical_target_id ?? [])}::text[]))
    order by p.promise_id,l.hop desc,p.state_seq desc)
    select promise_id,reconciliation_unit_key,case when literary_turn_seq=${ref.turnSeq} then canonical_target_id end canonical_target_id from current
      where not deleted and status in ('settled','landed_otherwise') and promise_id>${last?.promise_id ?? ""}
      order by promise_id limit 100`;
    settled.push(...page);
    if (page.length<100) break;
  }
  const keys=(p:{reconciliation_unit_key:string|null;canonical_target_id:string|null})=>
    [...p.reconciliation_unit_key ? ["unit:"+p.reconciliation_unit_key] : [],
      ...p.canonical_target_id ? ["target:"+p.canonical_target_id] : []];
  for (const p of settled) for (const k of keys({reconciliation_unit_key:p.reconciliation_unit_key,canonical_target_id:p.canonical_target_id}))
    owners.set(k,p.promise_id);
  const dropped=new Set<string>();
  const summary=[];
  for (const [wave,group] of waves(rows,new Set(settled.map(p=>p.promise_id))).entries()) for (const p of group) {
    const matches=new Set(keys(p).map(k=>owners.get(k)).filter(Boolean));
    if (matches.size>1) throw Object.assign(problem("promise_canon_conflict",409),{promiseId:p.promise_id});
    const owner=matches.values().next().value;
    const result=p.depends_on_ids.some(id=>dropped.has(id)) ? {status:"dropped" as const} :
      owner ? {status:"settled" as const,owner,witnesses:[]} : await delivery(tx,ref,state,p,executor);
    if (result.status==="dropped") dropped.add(p.promise_id);
    else for (const k of keys(p)) owners.set(k,owner ?? p.promise_id);
    const seq=(await readCut(tx,ref)).seq;
    const patch={...result,wave,owner:owner ?? p.promise_id};
    await tx`insert into rpe_v5.rpe_promise_ledger select (jsonb_populate_record(p,jsonb_build_object(
      'branch_id',${ref.branchId}::text,'status',${result.status}::text,'state_seq',${seq}::bigint,
      'settled_at_state_seq',${seq}::bigint,'created_at',${Date.now()}::bigint,
      'patches_jsonb',p.patches_jsonb || ${json(tx,[patch])}::jsonb,
      'witness_seat_ids',${result.witnesses ?? []}::text[],
      'landed_otherwise_jsonb',${json(tx,result.status==="landed_otherwise" ? {...patch,review:"review_later"} : null)}::jsonb))).*
      from rpe_v5.rpe_promise_ledger p where p.world_id=${ref.worldId} and p.branch_id=${p.branch_id}
      and p.promise_id=${p.promise_id} and p.state_seq=${p.state_seq}`;
    summary.push({promiseId:p.promise_id,...patch});
    flightLog.info({...ref,area:"turn",event:"promise.settled",status:result.status,message:"World detail reconciled",
      data:{wave,promiseId:p.promise_id,pathEpoch:ref.pathEpoch}});
  }
  return summary;
}
