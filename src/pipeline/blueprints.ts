// CORE §§6.1, 7.2 and 9.1. The branch transaction owns effects. Only guest evaluation crosses to QuickJS.
import type { TransactionSql } from "postgres";
import { BlueprintWorkerPool } from "../supervisor";
import { readBlueprintMounts, runBlueprintHooks, type BlueprintExecutor,
  type BlueprintEvent, type BlueprintMount, type BlueprintSuccess, type HookInvocation, type BlueprintBudgetFault } from "../blueprints";
import { atReadCut, mountsAt } from "../blueprints/sdk/store";
import { blueprintRows } from "../kernel/cow/projections";
import { readCut, effective, type Cut, type Database } from "../kernel/cow/read";
import { relationsAt } from "../kernel/entities/relations";
import { kernelValidators, type AuthorityGrant, type CompetenceEnvelope } from "../kernel/types";
import { listTier1Slots, upsertTier1Slot, type WorkingSlot } from "../minds/tiers";
import { loadBlueprintGuidance } from "./zones";
import type { BranchRef, BranchHead } from "./phase-a/store";
import type { Intersection } from "./promises/clerk";

export async function writePressures(tx:TransactionSql,ref:BranchRef & {takeId?:string},result:BlueprintSuccess,mounts?:BlueprintMount[]) {
  if (result.dryRun || !result.salienceSignals.length) return;
  const bundles = new Map((mounts ?? await readBlueprintMounts(tx,ref)).map(m=>[m.blueprintId,m.bundle]));
  const byActor = new Map<string,WorkingSlot[]>();
  for (const {actorId,blueprintId,emitterId,text} of result.salienceSignals) {
    const key={worldId:ref.worldId,branchId:ref.branchId,actorId,callerRole:"Keeper" as const,takeId:ref.takeId};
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
    changed:deltas.flatMap(d=>d.kind==="component" ? [d.key.entity_id] : d.kind==="record" ?
      [d.value?.owner_entity_id,d.value?.target_entity_id,d.value?.place_id].filter((id):id is string=>!!id) : [])};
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
  const plan=blueprintRows(tx,cut,"record",{blueprintId:"castlife"});
  const candidates=await tx`select distinct e.entity_id,e.place_id,p.place_id as target
    from (${plan}) p join (${effective(tx,cut)}) e on e.entity_id=p.owner_entity_id
    where not e.deleted and e.kind='person' and e.state_json->>'presence' is distinct from 'away'
      and e.state_json#>>'{attributes,onStage}' is distinct from 'true'
      and ((p.table_id='routines' and p.status_key='active') or (p.table_id='obligations' and p.status_key='scheduled'))
      and (e.entity_id=any(${ids}::text[]) or e.place_id=any(${places}::text[]) or p.place_id=any(${places}::text[]))
      and not exists(select 1 from (${plan}) beat where beat.table_id='offscreen_beats'
        and beat.owner_entity_id=e.entity_id and beat.num_b=${head.clock})
    order by e.entity_id,target limit 201`;
  if (candidates.length>200) throw new RangeError("Select a smaller daily schedule");
  const events:BlueprintEvent[]=[];
  const selected=new Set(ids);
  for (const {entity_id:entityId,place_id:current,target} of candidates) {
    selected.add(entityId);
    if (current) selected.add(current);
    if (target) selected.add(target);
    const placeId=ids.includes(entityId) || places.includes(current) ? undefined : target;
    if (!events.some(e=>e.entityId===entityId && (e.data as {placeId?:string})?.placeId===placeId))
      events.push({type:"castlife.causal_intersection",phase:"onEvent",entityId,data:{placeId}});
  }
  if (!events.length) return;
  return cascade(tx,{...scope,actorSeat:"Clerk",expectedHeadSeq:head.headSeq,clockMs:head.clock,
    entityIds:[...selected],events},executor);
}

export async function material(sql:Database,ref:BranchRef & Intersection,head:BranchHead,root?:string) {
  const scope={worldId:ref.worldId,branchId:ref.branchId,realityId:head.realityId};
  const entityIds=sceneIds(ref);
  const {mounts,present,envelopes}=await atReadCut(sql,scope,async (tx,current)=>{
    const cut=current.seq===head.headSeq ? current : await readCut(tx,{...scope,asOfStateSeq:head.headSeq});
    return materialAt(tx,cut,entityIds,head.clock);
  });
  const fragments=await loadBlueprintGuidance(mounts,present,root);
  return {mounts,entityIds,fragments,competence:(seat:string)=>envelopes.get(seat.replace(/^(character|ensemble|understudy):/,""))};
}

async function materialAt(sql:TransactionSql,cut:Cut,entityIds:string[],clock:number) {
  const mounts=(await mountsAt(sql,cut)).filter(m=>m.enabled && m.bundle && m.granularity!=="off");
  const envelopes=new Map<string,CompetenceEnvelope>(), present=new Set<string>();
  if (entityIds.length) {
    const rows=await sql`select entity_id,state_json->'competence' as base from (${effective(sql,cut)}) e
      where not deleted and kind='person' and entity_id=any(${entityIds}::text[]) limit 201`;
    if (rows.length>200) throw new RangeError("Select a smaller cast");
    const actors=rows.map(row=>row.entity_id as string);
    const records=blueprintRows(sql,cut,"record");
    const guidance=mounts.filter(m=>m.bundle!.guidanceFragments.some(f=>f.loadCondition==="scene_entity_present"));
    if (guidance.length) {
      const matches=await sql`select bp from unnest(${guidance.map(m=>m.blueprintId)}::text[]) as m(bp)
        where exists(select 1 from (${records}) r where blueprint_id=bp and (
          record_id=any(${entityIds}::text[]) or owner_entity_id=any(${entityIds}::text[])
          or target_entity_id=any(${entityIds}::text[]) or place_id=any(${entityIds}::text[]))) limit ${guidance.length}`;
      for (const row of matches) present.add(row.bp);
    }

    // Offices describe appointments. Only live Tier-0 links confer powers,
    // including in a world that has never mounted institutional simulation.
    const grants=new Map<string,AuthorityGrant[]>();
    let cursor:string|undefined;
    while (actors.length) {
      const links=await relationsAt(sql,cut,{rootEntityIds:actors,types:["holds_office_in"],clockMs:clock,cursor,limit:200});
      for (const {fromEntityId,attributes:a} of links) {
        if (typeof a.officeTitle!=="string" || !a.officeTitle.trim() || !Array.isArray(a.authorityGrants) ||
          (a.validUntilClockMs!=null && !(typeof a.validUntilClockMs==="number" && a.validUntilClockMs>clock))) continue;
        const list=grants.get(fromEntityId) ?? [];
        for (const grant of a.authorityGrants) if (kernelValidators.authorityGrant.check(grant)) list.push(grant);
        grants.set(fromEntityId,list);
      }
      if (links.length<200) break;
      cursor=links.at(-1)!.relationId;
    }
    const active=mounts.map(m=>m.blueprintId);
    const parts=actors.length && active.some(id=>["d20","sheets","collectives-governance"].includes(id)) ?
      await sql`select blueprint_id,table_id,owner_entity_id,case when table_id='ability_profiles' then data_jsonb->'skills'
          when table_id='sheet_traits' then data_jsonb end as data_jsonb from (${records}) r
        where blueprint_id=any(${active}::text[]) and owner_entity_id=any(${actors}::text[]) and
          ((blueprint_id='d20' and table_id='ability_profiles' and status_key='active')
            or (blueprint_id='sheets' and table_id='sheet_traits')
            or (blueprint_id='collectives-governance' and table_id='offices' and status_key='filled'
              and (data_jsonb->>'validUntilClockMs' is null or (data_jsonb->>'validUntilClockMs')::float8>${clock})))
        order by blueprint_id,table_id,record_id limit 201` : [];
    if (parts.length>200) throw new RangeError("Select a smaller set of character records");
    for (const p of parts) present.add(p.blueprint_id);
    const tiers=["novice","competent","practitioner","expert","master"] as const;
    for (const {entity_id:entityId,base} of rows) {
      const domains:Record<string,CompetenceEnvelope["domains"][string]>={...base?.domains};
      for (const {data_jsonb:data,blueprint_id:blueprintId,table_id:table} of parts.filter(p=>p.owner_entity_id===entityId)) {
        if (table==="ability_profiles") {
          for (const [key,skill] of Object.entries(data as Record<string,{rank:number}>))
            if (skill.rank>0 && !Object.hasOwn(domains,key)) domains[key]={source:"blueprint",blueprintId,
              tier:tiers[Math.min(skill.rank,tiers.length)-1],basis:key.replace(/([a-z])([A-Z])/g,"$1 $2").replaceAll("_"," ")+" rank "+skill.rank};
        }
        if (table==="sheet_traits" && !Object.hasOwn(domains,data.id))
          domains[data.id]={source:"blueprint",blueprintId,tier:"competent",basis:data.title+" — "+data.summary};
      }
      envelopes.set(entityId,{backgroundLensIds:[],hardLimitations:[],...base,entityId,domains,
        authorityGrants:[...base?.authorityGrants ?? [],...grants.get(entityId) ?? []]});
    }
  }
  return {mounts,present,envelopes};
}
