// CORE §§6.1, 7.2 and 9.1. The branch transaction owns effects. Only guest evaluation crosses to QuickJS.
import type { TransactionSql } from "postgres";
import { BlueprintWorkerPool } from "../supervisor";
import { readBlueprintComponents, readBlueprintMounts, runBlueprintHooks, type BlueprintExecutor,
  type BlueprintEvent, type BlueprintMount, type BlueprintSuccess, type HookInvocation, type BlueprintBudgetFault } from "../blueprints";
import { blueprintRows } from "../kernel/cow/projections";
import { readCut, effective, type Database } from "../kernel/cow/read";
import type { CompetenceEnvelope } from "../kernel/types";
import { listTier1Slots, upsertTier1Slot, type WorkingSlot } from "../minds/tiers";
import { loadBlueprintGuidance } from "./zones";
import type { BranchRef, BranchHead } from "./phase-a/store";
import type { Intersection } from "./phase-b2";

export async function writePressures(tx:TransactionSql,ref:BranchRef,result:BlueprintSuccess,mounts?:BlueprintMount[]) {
  if (result.dryRun || !result.salienceSignals.length) return;
  const bundles = new Map((mounts ?? await readBlueprintMounts(tx,ref)).map(m=>[m.blueprintId,m.bundle]));
  const byActor = new Map<string,WorkingSlot[]>();
  for (const {actorId,blueprintId,emitterId,text} of result.salienceSignals) {
    const key={worldId:ref.worldId,branchId:ref.branchId,actorId,callerRole:"Keeper" as const};
    const slots = byActor.get(actorId) ?? await listTier1Slots(tx,key);
    const emitters = bundles.get(blueprintId)?.salienceEmitters;
    const capacity = emitters?.find(e=>e.emitterId===emitterId)?.maxSlotsPerActor ?? 1;
    // SDK identifiers exclude colons. Keep the source ID intact for readers,
    // and reclaim old UUID slots only when their emitter is unambiguous.
    const prefix = "pressure:"+blueprintId+":"+emitterId+":";
    slots.sort((a,b)=>a.updatedAtTurnSeq-b.updatedAtTurnSeq);
    const owned = slots.filter(s=>s.kind==="material_pressure" && s.sourceBlueprintId===blueprintId &&
      (s.slotId.startsWith(prefix) || (emitters?.length ?? 0)<=1 && !s.slotId.startsWith("pressure:")));
    const match = owned.find(s=>s.text===text);
    const free = Array.from({length:12},(_,i)=>i+1).find(i=>!slots.some(s=>s.slotIndex===i));
    const slotIndex = match?.slotIndex ?? (owned.length>=capacity ? owned[0].slotIndex : free ?? slots[0].slotIndex);
    const next = await upsertTier1Slot(tx,{...key,slotId:prefix+slotIndex,slotIndex,kind:"material_pressure",
      text,sourceBlueprintId:blueprintId,updatedAtTurnSeq:result.headSeq});
    byActor.set(actorId,[...slots.filter(s=>s.slotIndex!==slotIndex),next]);
  }
}

export async function cascade(tx:TransactionSql,q:HookInvocation,executor?:BlueprintExecutor,mounts?:BlueprintMount[]) {
  await using pool=executor ? undefined : new BlueprintWorkerPool();
  const result=await runBlueprintHooks(tx,{...q,pauseOnFault:true},executor ?? pool!);
  if (result.ok) await writePressures(tx,q,result,mounts);
  const faults:BlueprintBudgetFault[]=!result.ok && result.fault ? [result.fault] : [];
  const deltas=result.ok ? result.beforeAfterDiff.after.blueprints ?? [] : [];
  return {faults,headSeq:result.ok ? result.headSeq : (await readCut(tx,q)).seq,
    ticks:deltas.filter(d=>d.kind==="tick").length,hookOrder:result.ok ? result.hookOrder : [],
    changed:deltas.flatMap(d=>d.kind==="component" ? [d.key.entity_id] : [])};
}

export function sceneIds(input:Intersection) {
  return [...new Set([...input.actorIds ?? [],...input.placeIds ?? [],...input.entityIds ?? []])];
}
export async function intersect(tx:TransactionSql,input:BranchRef & Intersection,head:BranchHead,executor?:BlueprintExecutor) {
  const {worldId,branchId}=input;
  const scope={worldId,branchId,realityId:head.realityId};
  const ids=sceneIds(input);
  if (!ids.length) return;
  const [m]=await readBlueprintMounts(tx,{...scope,blueprintId:"castlife"});
  if (!m?.bundle || !m.enabled || m.granularity==="off") return;
  const cut=await readCut(tx,scope),places=input.placeIds ?? [];
  const candidates=await tx`select distinct e.entity_id,e.place_id,p.data_jsonb
    from (${blueprintRows(tx,cut,"component",{blueprintId:"castlife",componentId:"routineAgenda"})}) p
    join (${effective(tx,cut)}) e using(entity_id)
    where not e.deleted and e.kind='person' and e.state_json->>'presence' is distinct from 'away'
      and e.state_json#>>'{attributes,onStage}' is distinct from 'true'
      and (e.entity_id=any(${ids}::text[]) or e.place_id=any(${places}::text[]) or exists (
        select 1 from jsonb_array_elements((p.data_jsonb->'routines')||(p.data_jsonb->'commitments')||(p.data_jsonb->'occasions')) d
        where coalesce(d->>'targetPlaceId',d->>'hostPlaceId')=any(${places}::text[]) limit 1))
    order by e.entity_id limit 201`;
  const events:BlueprintEvent[]=[];
  const selected=new Set(ids);
  for (const row of candidates) {
    if (row.data_jsonb.settled && row.data_jsonb.lastSettledClockMs===head.clock) continue;
    const entityId=row.entity_id;
    selected.add(entityId);
    if (row.place_id) selected.add(row.place_id);
    const agenda=row.data_jsonb;
    const targets=[...agenda.routines,...agenda.commitments,...agenda.occasions].map(d=>d.targetPlaceId ?? d.hostPlaceId).filter(Boolean);
    for (const target of targets) selected.add(target);
    const matching=ids.includes(entityId) || places.includes(row.place_id) ? [undefined] : places.filter(p=>targets.includes(p));
    for (const placeId of matching) events.push({type:"castlife.causal_intersection",phase:"onEvent",entityId,data:{placeId}});
  }
  if (!events.length) return;
  return cascade(tx,{...scope,actorSeat:"Clerk",expectedHeadSeq:head.headSeq,clockMs:head.clock,
    entityIds:[...selected],events},executor);
}

export async function material(sql:Database,ref:BranchRef & Intersection,head:BranchHead,root?:string) {
  const scope={worldId:ref.worldId,branchId:ref.branchId,realityId:head.realityId,asOfTurnSeq:head.headSeq};
  const entityIds=sceneIds(ref);
  const mounts=(await readBlueprintMounts(sql,scope)).filter(m=>m.enabled && m.bundle && m.granularity!=="off");
  const parts=mounts.length && entityIds.length ? (await readBlueprintComponents(sql,{...scope,entityIds}))
    .filter(p=>mounts.some(m=>m.blueprintId===p.blueprintId)) : [];
  const fragments=await loadBlueprintGuidance(mounts,new Set(parts.map(p=>p.blueprintId)),root);
  const envelopes=new Map<string,CompetenceEnvelope>();
  if (parts.length) {
    const cut=await readCut(sql,scope);
    const rows=await sql`select entity_id,state_json->'competence' as base from (${effective(sql,cut)}) e
      where not deleted and kind='person' and entity_id=any(${entityIds}::text[]) limit 200`;
    const tiers=["novice","competent","practitioner","expert","master"] as const;
    for (const {entity_id:entityId,base} of rows) {
      const domains:Record<string,CompetenceEnvelope["domains"][string]>={...base?.domains};
      const grants=new Set<string>(base?.authorityGrants ?? []);
      for (const {data,blueprintId,componentId} of parts.filter(p=>p.entityId===entityId)) {
        if (blueprintId==="orgs" && componentId==="memberStanding") {
          const standing=data as {authorities:string[];seats:{delegated:boolean;delegationUntilClockMs?:number;authorities:string[]}[]};
          for (const a of standing.authorities) grants.delete(a);
          for (const seat of standing.seats) if (!seat.delegated || seat.delegationUntilClockMs==null ||
              seat.delegationUntilClockMs>head.clock) for (const a of seat.authorities) grants.add(a);
        }
        if (blueprintId==="d20" && componentId==="d20Sheet") {
          for (const [key,skill] of Object.entries((data as {skills:Record<string,{rank:number}>}).skills))
            if (skill.rank>0 && !Object.hasOwn(domains,key)) domains[key]={source:"blueprint",blueprintId,
              tier:tiers[Math.min(skill.rank,tiers.length)-1],basis:key.replace(/([a-z])([A-Z])/g,"$1 $2").replaceAll("_"," ")+" rank "+skill.rank};
        }
        if (blueprintId==="sheets" && componentId==="customSheet") {
          for (const t of (data as {traitBlocks:{id:string;title:string;summary:string}[]}).traitBlocks)
            if (!Object.hasOwn(domains,t.id)) domains[t.id]={source:"blueprint",blueprintId,tier:"competent",basis:t.title+" — "+t.summary};
        }
      }
      envelopes.set(entityId,{backgroundLensIds:[],hardLimitations:[],...base,entityId,domains,authorityGrants:[...grants]});
    }
  }
  return {mounts,entityIds,fragments,competence:(seat:string)=>envelopes.get(seat.replace(/^(character|ensemble|understudy):/,""))};
}
