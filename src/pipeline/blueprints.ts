// CORE §§6.1, 7.2 and 9.1. The branch transaction owns effects. Only guest evaluation crosses to QuickJS.
import type { TransactionSql } from "postgres";
import { resolve } from "node:path";
import { parseFrontmatter } from "rp-harness";
import { castText } from "../guidance/world";
import { resolveArtifact, shipped } from "../guidance/artifacts";
import { BlueprintWorkerPool } from "../supervisor";
import { briefSlots, packV54, type PackV54Declarations, type PackStudioBindings, runBlueprintHooks, type BlueprintExecutor,
  type BlueprintEvent, type BlueprintMount, type HookInvocation, type BlueprintBudgetFault } from "../blueprints";
import { witnessedPacks } from "../blueprints/sdk/query";
import { lookupPath } from "../blueprints/forge/validate";
import { atReadCut, mountsAt } from "../blueprints/sdk/store";
import { blueprintRows } from "../kernel/cow/projections";
import { json, readCut, effective, type Cut, type Database } from "../kernel/cow/read";
import { relationsAt } from "../kernel/entities/relations";
import { kernelValidators, type AuthorityGrant, type CompetenceEnvelope } from "../kernel/types";
import { writePressures } from "../blueprints/sdk/effects";
import { loadBlueprintGuidance } from "./zones";
import type { BranchRef, BranchHead } from "./phase-a/store";
import type { Intersection } from "./promises/clerk";

export { writePressures } from "../blueprints/sdk/effects";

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
type Schedule=NonNullable<PackV54Declarations["periodSchedules"]>[number];
const levels={off:0,narrative:1,detailed:2,simulation:3};
export function schedulesFor(m:BlueprintMount,offstage:boolean) {
  if (!m.bundle || !m.enabled || m.granularity==="off") return [];
  const meta=packV54(m.bundle);
  const bindings=meta.promiseBindings?.filter(b=>b.promiseKinds.includes("offscreen_character_beat")) ?? [];
  return (meta.periodSchedules ?? []).filter(s=>{
    const hooks=m.bundle!.hooks.filter(h=>h.event===s.event && h.scheduleId===s.scheduleId &&
      !m.pausedHooks.includes(h.hookId) && levels[m.granularity]>=levels[h.minGranularity]);
    const background=s.entitySelector==="owner" && (bindings.length>0 || hooks.some(h=>h.hookClass==="advisory"));
    return background===offstage && hooks.length && levels[m.granularity]>=levels[s.minGranularity ?? "narrative"];
  });
}
function statuses(tx:TransactionSql,s:Schedule) {
  return tx`true
    ${s.activeStatuses ? tx`and p.status_key=any(${[...s.activeStatuses]}::text[])` : tx``}
    ${s.excludedStatuses ? tx`and coalesce(p.status_key,'')<>all(${[...s.excludedStatuses]}::text[])` : tx``}`;
}
// Filter by the declared clock paths before the row budget. Several postings
// for one participant can contribute to the same period.
function scheduleTimes(tx:TransactionSql,s:Schedule,start:number,end:number) {
  const field=(name?:string)=>name ? tx`p.data_jsonb #> ${name.split(".")}::text[]` : tx`null::jsonb`;
  const array=field(s.timestampArrayField);
  return tx`select max(ms) due from (
      select case when jsonb_typeof(value)='number' then (value#>>'{}')::float8 end ms from (
        values (${field(s.startAtField)}),(${field(s.endAtField)}),(${field(s.expiryField)})
        union all select coalesce(stamp->'atClockMs',stamp)
          from jsonb_array_elements(case when jsonb_typeof(${array})='array' then ${array} else '[]'::jsonb end) a(stamp)
      ) ticks(value)
    ) times where ms>${start} and ms<=${end}`;
}
// Each source contributes at most one firing per entity and elapsed period.
// An explicit saved posting wins over a derived one. Local calendar guests
// emit their own payday events once they know the civil date.
export async function scheduledEvents(tx:TransactionSql,c:Cut,mounts:BlueprintMount[],events:BlueprintEvent[],
  ids:Set<string>,start:number,end:number,turnSeq:number,offstage:boolean) {
  const places=new Set<string>();
  if (end<=start) return places;
  const day=Math.floor(end/86400000),days=day-Math.floor(start/86400000);
  const hour=Math.floor(end/3600000),crossedHour=hour!==Math.floor(start/3600000);
  const due=new Map<string,BlueprintEvent>();
  for (const m of mounts) for (const s of schedulesFor(m,offstage)) {
    const {cadence,scheduleId,entitySelector:selector}=s,blueprintId=m.blueprintId;
    if (cadence==="payday_1_15" || cadence==="daily" && !days ||
      scheduleId===packV54(m.bundle).clockBoundaryDriver?.scheduleId) continue;
    const id=selector==="place" ? tx`p.place_id` : selector==="target" ? tx`p.target_entity_id` : tx`p.owner_entity_id`;
    const timed=!!(s.startAtField || s.endAtField || s.expiryField || s.timestampArrayField);
    const source=blueprintRows(tx,c,"record",{blueprintId,componentId:s.sourceTableId});
    const periodic=cadence==="hourly" || cadence==="scheduled_timestamps";
    if (periodic && !crossedHour && !timed) continue;
    const rows=await tx`select ${id} entity_id,
        ${offstage ? tx`p.place_id` : tx`null::text`} place_id,
        ${selector==="target" ? tx`p.owner_entity_id` : tx`null::text`} owner_id,
        ${timed ? tx`max(t.due)` : tx`null::float8`} due
      from (${source}) p ${timed ? tx`cross join lateral (${scheduleTimes(tx,s,start,end)}) t` : tx``}
      where ${id} is not null and ${statuses(tx,s)}
        ${timed && (cadence !== "hourly" || !crossedHour) ? tx`and t.due is not null` : tx``}
        ${selector==="target" ? tx`and exists (select from (${effective(tx,c)}) e where e.entity_id=p.target_entity_id
          and not e.deleted and e.alive_or_intact)` : tx``}
        ${offstage ? tx`and exists (select from (${effective(tx,c)}) e where e.entity_id=p.owner_entity_id
          and not e.deleted and e.kind='person' and e.state_json#>>'{attributes,onStage}' is distinct from 'true'
          and not exists (select from rpe_v5.rpe_structural_claim_lease l where l.world_id=${c.worldId}
            and l.branch_id=${c.branchId} and l.holder_stage='live_turn' and l.expires_at>${Date.now()}
            and l.claim_key in ('actor:'||e.entity_id,'entity:'||e.entity_id,'place:'||e.place_id,'place:'||p.place_id)))` : tx``}
      group by 1,2,3 order by entity_id limit 201`;
    if (rows.length>200) throw new RangeError("Too many records for one schedule");
    for (const row of rows) {
      const entityId=String(row.entity_id);
      const at=row.due ?? -Infinity;
      if (selector==="place") places.add(entityId);
      if (row.owner_id) ids.add(row.owner_id);
      if (row.place_id) ids.add(row.place_id);
      ids.add(entityId);
      const key=JSON.stringify([blueprintId,scheduleId,entityId]);
      if (events.some(e=>e.blueprintId===blueprintId && e.scheduleId===scheduleId && e.entityId===entityId)) continue;
      const prior=due.get(key);
      if (prior && (!Number.isFinite(at) || prior.periodKey?.startsWith("at-") && Number(prior.periodKey.slice(3))>=at)) continue;
      const periodKey=Number.isFinite(at) ? "at-"+at : cadence==="daily" ? "day-"+day :
        cadence==="interval_elapsed" ? "turn-"+turnSeq+"-"+end : "hour-"+hour;
      due.set(key,{blueprintId,type:"onClockTick",phase:s.event,scheduleId,entityId,periodKey,
        data:{fromClockMs:start,toClockMs:end,elapsedDays:days}});
    }
  }
  events.push(...due.values());
  return places;
}

export async function intersect(tx:TransactionSql,input:BranchRef & Intersection,head:BranchHead,executor?:BlueprintExecutor) {
  const {worldId,branchId}=input;
  const scope={worldId,branchId,realityId:head.realityId};
  const ids=sceneIds(input);
  if (!ids.length) return;
  const cut=await readCut(tx,scope),places=input.placeIds ?? [];
  const events:BlueprintEvent[]=[],selected=new Set(ids);
  for (const m of await mountsAt(tx,cut)) {
    const schedules=schedulesFor(m,true);
    if (!schedules.length) continue;
    const bindings=packV54(m.bundle).promiseBindings?.filter(b=>b.promiseKinds.includes("offscreen_character_beat")) ?? [];
    const hooks=m.bundle!.hooks.filter(h=>h.event==="onEvent" && !!h.eventFilter &&
      (bindings.some(b=>b.hookId===h.hookId) || h.eventFilter!.endsWith(".causal_intersection")));
    if (!hooks.length) continue;
    const plan=blueprintRows(tx,cut,"record",{blueprintId:m.blueprintId});
    for (const s of schedules) {
      const candidates=await tx`select distinct e.entity_id,e.place_id,p.place_id as target
        from (${plan}) p join (${effective(tx,cut)}) e on e.entity_id=p.owner_entity_id
        where not e.deleted and e.kind='person' and e.state_json->>'presence' is distinct from 'away'
          and e.state_json#>>'{attributes,onStage}' is distinct from 'true'
          and p.table_id=${s.sourceTableId} and ${statuses(tx,s)}
          and (e.entity_id=any(${ids}::text[]) or e.place_id=any(${places}::text[]) or p.place_id=any(${places}::text[]))
          and not exists(select 1 from (${plan}) beat where beat.table_id=any(${bindings.map(b=>b.tableId)}::text[])
            and beat.owner_entity_id=e.entity_id and beat.num_b=${head.clock})
        order by e.entity_id,target limit 201`;
      if (candidates.length>200) throw new RangeError("Select a smaller daily schedule");
      for (const {entity_id:entityId,place_id:current,target} of candidates) {
        selected.add(entityId);
        if (current) selected.add(current);
        if (target) selected.add(target);
        const placeId=ids.includes(entityId) || places.includes(current) ? undefined : target;
        for (const h of hooks) if (!events.some(e=>e.blueprintId===m.blueprintId && e.type===h.eventFilter &&
          e.entityId===entityId && (e.data as {placeId?:string})?.placeId===placeId))
          events.push({blueprintId:m.blueprintId,type:h.eventFilter!,phase:"onEvent",entityId,data:{placeId}});
      }
    }
  }
  if (!events.length) return;
  return cascade(tx,{...scope,actorSeat:"Clerk",expectedHeadSeq:head.headSeq,clockMs:head.clock,
    entityIds:[...selected],events},executor);
}

export async function material(sql:Database,ref:BranchRef & Intersection,head:Pick<BranchHead,"headSeq"|"realityId"|"clock">,root?:string) {
  const scope={worldId:ref.worldId,branchId:ref.branchId,realityId:head.realityId};
  const entityIds=sceneIds(ref);
  const {mounts,present,envelopes,witnesses}=await atReadCut(sql,scope,async (tx,current)=>{
    const cut=current.seq===head.headSeq ? current : await readCut(tx,{...scope,asOfStateSeq:head.headSeq});
    return materialAt(tx,cut,entityIds,head.clock);
  });
  const fragments=await loadBlueprintGuidance(mounts,present,root,false,witnesses);
  return {mounts,entityIds,fragments,competence:(seat:string)=>envelopes.get(seat.replace(/^(character|ensemble|understudy):/,""))};
}

async function materialAt(sql:TransactionSql,cut:Cut,entityIds:string[],clock:number) {
  const mounts=(await mountsAt(sql,cut)).filter(m=>m.enabled && m.bundle && m.granularity!=="off");
  const witnesses=new Map<string,Set<string>>();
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
      const tables=guidance.filter(m=>present.has(m.blueprintId)).flatMap(m=>[
        ...m.bundle!.tables ?? [],...m.bundle!.components
      ].filter(t=>!t.audiences || t.audiences.includes("pov_actor")).map(t=>({
        bp:m.blueprintId,tbl:"tableId" in t ? t.tableId : t.componentId,component:"componentId" in t})));
      for (const {actor,bp} of await witnessedPacks(sql,cut,actors,entityIds,tables)) {
        const packs=witnesses.get(actor) ?? new Set<string>();
        packs.add(bp);witnesses.set(actor,packs);
      }
    }

    // Offices describe appointments. Only live Tier-0 links confer powers,
    // including in a world that has never mounted institutional simulation.
    const grants=new Map<string,AuthorityGrant[]>();
    const appointments=new Map<string,{holder:string;collective:string}>();
    let cursor:string|undefined;
    while (actors.length) {
      const links=await relationsAt(sql,cut,{rootEntityIds:actors,types:["holds_office_in"],clockMs:clock,cursor,limit:200});
      for (const {fromEntityId,toEntityId,relationId,attributes:a} of links) {
        if (typeof a.officeTitle!=="string" || !a.officeTitle.trim() || !Array.isArray(a.authorityGrants) ||
          (a.validUntilClockMs!=null && !(typeof a.validUntilClockMs==="number" && a.validUntilClockMs>clock))) continue;
        const list=grants.get(fromEntityId) ?? [];
        for (const grant of a.authorityGrants) if (kernelValidators.authorityGrant.check(grant)) list.push(grant);
        grants.set(fromEntityId,list);
        appointments.set(relationId,{holder:fromEntityId,collective:toEntityId});
      }
      if (links.length<200) break;
      cursor=links.at(-1)!.relationId;
    }
    const contributors=mounts.flatMap(m=>(packV54(m.bundle).competenceContributors ?? []).map(part=>({
      ...part,blueprintId:m.blueprintId,provider:packV54(m.bundle).authorityProvider,
    })));
    const parts=actors.length && contributors.length ?
      await sql`select r.blueprint_id,r.table_id,r.record_id,r.status_key,r.owner_entity_id,r.data_jsonb,d.part
        from jsonb_array_elements(${json(sql,contributors)}) d(part)
        join (${records}) r on r.blueprint_id=d.part->>'blueprintId' and r.table_id=d.part->>'tableId'
        where r.owner_entity_id=any(${actors}::text[])
          and (not (d.part ? 'activeStatusKey') or r.status_key=d.part->>'activeStatusKey')
          and (r.data_jsonb->>(d.part->>'validUntilField') is null or
            (r.data_jsonb->>(d.part->>'validUntilField'))::float8>${clock})
        order by r.blueprint_id,r.table_id,r.record_id limit 201` : [];
    if (parts.length>200) throw new RangeError("Select a smaller set of character records");
    for (const p of parts) present.add(p.blueprint_id);
    const tiers=["novice","competent","practitioner","expert","master"] as const;
    for (const {entity_id:entityId,base} of rows) {
      const domains:Record<string,CompetenceEnvelope["domains"][string]>={...base?.domains};
      const limitations=new Set<string>(base?.hardLimitations ?? []);
      for (const {data_jsonb:data,blueprint_id:blueprintId,record_id:recordId,status_key:status,part} of parts.filter(p=>p.owner_entity_id===entityId)) {
        if (data.hidden || data.revealed===false || data.discoveredByPov===false || data.discoveredByHolder===false ||
            data.visibility==="secret" || data.audience==="gm_steward" || data.lens==="legal_omniscient") continue;
        if (part.mode==="ranked_skills_map") {
          const skills=data[part.skillsField ?? "skills"];
          for (const [key,skill] of Object.entries(skills ?? {})) {
            const rank=Number(typeof skill==="object" && skill ? Reflect.get(skill,"rank") : skill);
            if (Number.isSafeInteger(rank) && rank>0 && !Object.hasOwn(domains,key)) domains[key]={source:"blueprint",blueprintId,
              tier:tiers[Math.min(rank,tiers.length)-1],basis:key.replace(/([a-z])([A-Z])/g,"$1 $2").replaceAll("_"," ")+" rank "+rank};
          }
          continue;
        }
        const id=data[part.idField ?? "id"],title=data[part.titleField ?? "title"],summary=data[part.summaryField ?? "summary"];
        const basis=[title,summary].filter(v=>typeof v==="string" && v.trim()).join(" — ");
        if (part.mode==="condition_limitation" && basis) limitations.add(basis);
        if (part.mode==="trait_row" && typeof id==="string" && basis && !Object.hasOwn(domains,id))
          domains[id]={source:"blueprint",blueprintId,tier:"competent",basis};
        // Office records may describe competence, but cannot mint authority.
        if (part.mode==="office_authority" && basis && part.provider && typeof id==="string" && !Object.hasOwn(domains,id)) {
          const provider=part.provider,appointment=appointments.get(provider.relationIdPrefix+JSON.stringify([blueprintId,recordId]));
          if (appointment && appointment.holder===entityId && data[provider.holderField]===entityId &&
              appointment.collective===data[provider.collectiveField] && provider.activeStatuses.includes(status))
            domains[id]={source:"blueprint",blueprintId,tier:"competent",basis};
        }
      }
      envelopes.set(entityId,{backgroundLensIds:[],...base,hardLimitations:[...limitations],entityId,domains,
        authorityGrants:[...base?.authorityGrants ?? [],...grants.get(entityId) ?? []]});
    }
  }
  return {mounts,present,envelopes,witnesses};
}

// CORE §15.3, API §13.1. This projection has no guest, executor or worker.
// Keep indexed ownership predicates on the pointers before fetching JSON.
type Detail=Record<string,unknown>;
type Projector=NonNullable<PackV54Declarations["actorBriefProjectors"]>[number];
type MaterialRow={blueprint_id:string;table_id:string;record_id:string;body:Detail;status_key:string;owner_entity_id:string;
  projector:Projector;ordinal:number};
type DockMount={blueprint_id:string;workspace:string;v54?:import("../blueprints").BlueprintBundle["v54"]};
// UX §14.1. Favorites and preset order must not change which title wins.
export function resolveWorkspaceTitles(mounts:{blueprintId:string;studioBindings?:PackStudioBindings}[]) {
  const overrides=mounts.flatMap(({blueprintId,studioBindings})=>{
    const override=studioBindings?.workspaceTitleOverride;
    return override ? [{blueprintId,...override}] : [];
  }).sort((a,b)=>b.priority-a.priority || a.blueprintId.localeCompare(b.blueprintId));
  const titles=new Map<string,string>();
  for (const {targetWorkspaceAppId:id,title} of overrides) if (!titles.has(id)) titles.set(id,title);
  return titles;
}
function dockBindings(mounts:DockMount[]) {
  const sources=mounts.map(m=>({blueprintId:m.blueprint_id,workspace:m.workspace,...packV54(m)}));
  const titles=resolveWorkspaceTitles(sources),badges=new Set<string>();
  type Tile=NonNullable<PackStudioBindings["quickDockTile"]> & {blueprintId:string;workspaceAppId:string};
  const tiles=new Map<string,Tile>();
  for (const {blueprintId,workspace,studioBindings} of sources) {
    const tile=studioBindings?.quickDockTile,workspaceAppId=tile?.workspaceAppId ?? workspace;
    badges.add(workspaceAppId);
    const prior=tiles.get(workspaceAppId);
    if (tile && (!prior || tile.order<prior.order))
      tiles.set(workspaceAppId,{...tile,blueprintId,workspaceAppId,title:titles.get(workspaceAppId) ?? tile.title});
  }
  const date=sources.find(m=>m.studioBindings?.sceneHeaderSlots?.storyDate) ??
    sources.find(m=>m.actorBriefProjectors?.some(p=>p.slot===briefSlots.story_date));
  const sky=sources.find(m=>m.studioBindings?.sceneHeaderSlots?.weather) ??
    sources.find(m=>m.actorBriefProjectors?.some(p=>p.slot===briefSlots.weather));
  const dial=date?.studioBindings?.sceneHeaderSlots?.storyDate,forecast=sky?.studioBindings?.sceneHeaderSlots?.weather;
  const projected=(key:string)=>(p:Projector)=>p.slot===key || p.customSlotKey===key;
  const calendar=date?.actorBriefProjectors?.find(projected(dial?.projectorSlot ?? briefSlots.story_date));
  const climate=sky?.actorBriefProjectors?.find(projected(forecast?.projectorSlot ?? briefSlots.weather));
  const sceneHeaderSlots={
    storyDate:date && {blueprintId:date.blueprintId,label:dial?.label ?? calendar?.label ?? "Local date",
      timeLabel:dial?.timeLabel ?? "Time",tableId:dial?.tableId ?? calendar?.tableId ?? date.clockBoundaryDriver?.calendarTableId,
      projectorSlot:dial?.projectorSlot ?? briefSlots.story_date},
    weather:sky && {blueprintId:sky.blueprintId,label:forecast?.label ?? climate?.label ?? "Sky",
      projectorSlot:forecast?.projectorSlot ?? briefSlots.weather},
  };
  return {badges:[...badges].sort(),workspaceTitles:Object.fromEntries(titles),sceneHeaderSlots,
    quickDockTiles:[...tiles.values()].sort((a,b)=>a.order-b.order)};
}
// Both the single-query dock and a paged historical cut use the same projector
// predicate. Each declaration has its own ordinal in the keyset.
function projectionRows(sql:Database,cut?:Cut,after?:[string,string,string,number]) {
  const records=cut && (cut.historical || cut.parentBranchId) ? blueprintRows(sql,cut,"record") :
    sql`select p.*,v.data_jsonb from rpe_v5.rpe_blueprint_head_ptr p
      join rpe_v5.rpe_blueprint_record_rev v using(rev_id)
      where not p.deleted`;
  return sql`select r.blueprint_id,r.table_id,r.record_id,r.owner_entity_id,r.status_key,r.data_jsonb body,
      d.projector,d.ordinal::int ordinal from focus f cross join mounts m
    cross join lateral jsonb_array_elements(m.v54->'actorBriefProjectors') with ordinality d(projector,ordinal)
    join (${records}) r on r.blueprint_id=m.blueprint_id and r.table_id=d.projector->>'tableId'
      and r.world_id=f.world_id and r.reality_id=f.reality_id
      ${cut && (cut.historical || cut.parentBranchId) ? sql`` : sql`and r.branch_id=f.branch_id`}
    where ((d.projector->>'matchMode'='owner' and r.owner_entity_id=f.actor_id)
      or (d.projector->>'matchMode'='target' and r.target_entity_id=f.actor_id)
      or (d.projector->>'matchMode'='place' and r.place_id=f.place_id)
      or (d.projector->>'matchMode'='field_equals_actor' and d.projector ? 'matchField'
        and r.data_jsonb @> jsonb_build_object(coalesce(d.projector->>'matchField',''),f.actor_id))
      or d.projector->>'matchMode'='global_active')
      and (not (d.projector ? 'includeStatuses') or d.projector->'includeStatuses' ? r.status_key)
      and not coalesce(d.projector->'excludeStatuses' ? r.status_key,false)
      ${after ? sql`and (r.blueprint_id,r.table_id,r.record_id,d.ordinal)>(${after[0]},${after[1]},${after[2]},${after[3]})` : sql``}
    order by r.blueprint_id,r.table_id,r.record_id,d.ordinal limit ${after ? 128 : 129}`;
}
function words(...values:unknown[]) {
  const value=values.find(v=>typeof v==="string" && v.trim() && !/^[{[]|^[\da-f]{8}-[\da-f-]{27}$|^(?:actor|entity|record):/i.test(v.trim()));
  return typeof value==="string" ? castText(value.replaceAll("_"," ")) : "";
}
function money(minor:bigint,units:number,currency:string) {
  const digits=String(minor).padStart(units+1,"0");
  return (units ? digits.slice(0,-units)+"."+digits.slice(-units) : digits)+" "+currency;
}
export async function actorMaterial(sql:Database,cut:Cut,actorId:string) {
  const [person]=await sql`select place_id,canonical_name,alive_or_intact from (${effective(sql,cut,{kind:"person"},actorId)}) a
    where not deleted limit 1`;
  const place=person?.place_id ?? null;
  const [location,mounts]=await Promise.all([
    place ? sql`select canonical_name from (${effective(sql,cut,false,place)}) p where not deleted limit 1` : [],
    sql<DockMount[]>`select blueprint_id,coalesce(bundle_jsonb->>'workspaceAppId',blueprint_id) workspace,
      bundle_jsonb->'v54' v54 from (${blueprintRows(sql,cut,"mount")}) m
      where enabled and granularity<>'off' order by blueprint_id limit 201`,
  ]);
  if (mounts.length>200) throw new RangeError("Blueprint snapshot exceeds the mount budget");
  const projection=materialProjection(actorId,place,String(location[0]?.canonical_name ?? ""),person?.alive_or_intact,mounts);
  const relevant=mounts.flatMap(m=>{
    const projectors=packV54(m).actorBriefProjectors;
    return projectors?.length ? [{blueprint_id:m.blueprint_id,v54:{actorBriefProjectors:projectors}}] : [];
  });
  let after:[string,string,string,number]=["","","",0];
  while (person && relevant.length) {
    const page:MaterialRow[]=await sql`with focus as (
      select ${cut.worldId}::text world_id,${cut.branchId}::text branch_id,${cut.realityId}::text reality_id,
        ${actorId}::text actor_id,${place}::text place_id
      ), mounts as (select * from jsonb_to_recordset(${json(sql,relevant)}) m(blueprint_id text,v54 jsonb))
      ${projectionRows(sql,cut,after)}`;
    projection.apply(page);
    const last=page.at(-1);
    if (!last || page.length<128) break;
    after=[last.blueprint_id,last.table_id,last.record_id,last.ordinal];
  }
  return projection.finish();
}

function materialProjection(actorId:string,place:string|null,placeName:string,alive:boolean,mounts:DockMount[]) {
  const health=new Set<string>(),vows=new Set<string>(),office=new Set<string>();
  const balances=new Map<string,{amount:bigint;units:number}>();
  const custom=new Map<string,Set<string>>();
  let storyDate="",weather="",cardAlert="",unreadComms=0,vehicle:{label:string;fuelPct?:number;conditionPct?:number}|undefined;
  let vehicleRank=-1,lastObserved=-1;
  const charged=new Set<string>();
  function apply(page:MaterialRow[]) {
    for (const {blueprint_id,table_id,record_id,projector:p,body:d,status_key:status,owner_entity_id:owner} of page) {
      if (d.hidden===true || d.revealed===false || d.visibility==="secret" || d.audience==="gm_steward" ||
        d.lens==="legal_omniscient" || d.discoveredByPov===false || d.discoveredByHolder===false) continue;
      if (d.observerEntityId && d.observerEntityId!==actorId || d.observerId && d.observerId!==actorId) continue;
      const field=(path:string)=>lookupPath(d,path);
      const slot=p.slot,values=p.textFields?.map(field) ?? [];
      const key=JSON.stringify([blueprint_id,table_id,record_id,slot]);
      if (slot==="spendable_cash") {
        if (charged.has(key)) continue;
        charged.add(key);
        if ((d.presumedHolderEntityId ?? (p.matchMode==="field_equals_actor" && p.matchField ? d[p.matchField] : owner))!==actorId || d.collectiveEntityId || d.kind==="trust_escrow" ||
          d.heldInTrustForEntityId || d.holdingKind==="trust_beneficiary" || d.amountMode==="vague" ||
          ["clearing","fx_clearing","payable","receivable"].includes(String(d.kind)) ||
          !alive || Number(d.signatoryThreshold ?? 1)>1) continue;
        const [code,precision,available,balance,holds]=p.currencyFields?.map(field) ?? [];
        const currency=words(code,d.currency),units=Number(precision ?? d.minorUnits);
        if (!currency || !Number.isSafeInteger(units) || units<0 || units>20) continue;
        const funds=Number(available ?? d.availableMinor ?? Number(balance ?? d.balanceMinor)-Number(holds ?? d.holdsMinor ?? 0));
        if (!Number.isSafeInteger(funds)) continue;
        const account=balances.get(currency) ?? {amount:0n,units};
        account.amount+=BigInt(Math.max(0,funds));
        balances.set(currency,account);
      } else if (slot==="card_alert")
        cardAlert=values.length ? values.map(v=>words(v)).filter(Boolean).join(" · ") : [words(d.label),words(d.statusLabel,status)].filter(Boolean).join(" · ");
      else if (slot==="vehicle") {
        const sighting=!!(d.observedPlaceId || d.observedClockMs!=null || d.observerEntityId);
        const rank=(sighting ? 2 : 0)+(place && (sighting ? d.observedPlaceId : d.placeId)===place ? 1 : 0);
        const observed=Number(d.observedClockMs ?? d.observedTurnSeq ?? 0);
        if (rank<vehicleRank || rank===vehicleRank && observed<=lastObserved) continue;
        vehicleRank=rank;
        lastObserved=observed;
        const [label,fuel,condition]=p.vehicleFields?.map(field) ?? [];
        const fuelPct=fuel ?? d.fuelPct,conditionPct=condition ?? d.conditionPct;
        vehicle={label:words(label,...values,d.label,d.vehicleClass),fuelPct:typeof fuelPct==="number"?fuelPct:undefined,
          conditionPct:typeof conditionPct==="number"?conditionPct:undefined};
      } else if (slot===briefSlots.weather && (!d.placeId || d.placeId===place) && (!weather || owner===actorId))
        weather=words(...values,d.sensorySummary,d.condition,d.label);
      else if (slot==="unread_comms" && !d.muted && status!=="muted" && !charged.has(key)) {
        const count=field(p.countField ?? "unreadCount");
        unreadComms+=Number.isSafeInteger(count) ? Math.max(0,Number(count)) : d.unread===true || status==="unread" ? 1:0;
        charged.add(key);
      } else if (slot==="conditions")
        health.add(words(...values,d.subjectiveSensation,d.sensation,d.sensorySummary,d.symptom,d.condition,d.label,d.title,d.kind));
      else if (slot==="urgent_vows" && d.urgent!==false) vows.add(words(...values,d.title,d.label,d.promise,d.summary));
      else if (slot==="offices") office.add(words(...values,d.obligation,d.officeTitle,d.title,d.label));
      else if (slot==="story_date")
        storyDate=values.map(v=>words(v)).filter(Boolean).join(" · ") || words(d.storyDate,d.dateLabel,d.label);
      else if (slot==="custom_pressure") {
        const id=p.customSlotKey ?? p.tableId;
        const entries=custom.get(id) ?? new Set<string>();
        const value=words(...values,d.summary,d.label,d.title);
        if (value) entries.add([p.label,value].filter(Boolean).join(" · "));
        custom.set(id,entries);
      }
    }
  }
  function finish() {
    const spendableCash=Array.from(balances,([currency,b])=>money(b.amount,b.units,currency)).join(" · ");
    return {placeName,weather,spendableCash,cardAlert,vehicle,unreadComms,
      conditions:[...health].filter(Boolean),urgentVows:[...vows].filter(Boolean),offices:[...office].filter(Boolean),storyDate,
      customPressures:Object.fromEntries([...custom].map(([id,entries])=>[id,[...entries]])),...dockBindings(mounts)};
  }
  return {apply,finish};
}

// The current root branch has complete covering pointers. Serve the common
// dock in one snapshot and one round trip. Reuse the paged CoW reader when
// ancestry, a different reality or a larger working set needs reconstruction.
export async function currentDock(sql:Database,ref:BranchRef) {
  const [row]=await sql`with focus as materialized (
      select b.world_id,b.branch_id,b.active_reality_id reality_id,b.active_pov_entity_id actor_id,b.pacing_posture,
        b.head_seq,r.clock_epoch_ms,p.alive_or_intact,p.place_id,place.canonical_name
      from rpe_v5.rpe_branch b join rpe_v5.rpe_reality r on r.world_id=b.world_id and r.branch_id=b.branch_id
        and r.reality_id=b.active_reality_id
      join rpe_v5.rpe_kernel_head_ptr p on p.world_id=b.world_id and p.branch_id=b.branch_id
        and p.reality_id=b.active_reality_id and p.entity_id=b.active_pov_entity_id and p.kind='person' and not p.deleted
      left join rpe_v5.rpe_kernel_head_ptr place on place.world_id=p.world_id and place.branch_id=p.branch_id
        and place.reality_id=p.reality_id and place.entity_id=p.place_id and not place.deleted
      where b.world_id=${ref.worldId} and b.branch_id=${ref.branchId} and b.parent_branch_id is null and b.base_snapshot_id is null
        and b.disposition in ('live','rehearsal')
    ), mounts as materialized (
      select blueprint_id,coalesce(bundle_jsonb->>'workspaceAppId',blueprint_id) workspace,bundle_jsonb->'v54' v54
        from (select distinct on (m.blueprint_id) m.blueprint_id,m.enabled,m.granularity,m.deleted,m.bundle_jsonb
        from focus f join rpe_v5.rpe_blueprint_mount m using(world_id,branch_id)
        where m.state_seq<=f.head_seq order by m.blueprint_id,m.state_seq desc) m
      where enabled and not deleted and granularity<>'off' order by blueprint_id limit 201
    ), contents as (${projectionRows(sql)})
    select f.*,(select jsonb_agg(m order by m.blueprint_id) from mounts m) declarations,
      (select jsonb_agg(c order by c.blueprint_id,c.table_id,c.record_id,c.ordinal) from contents c) items from focus f limit 1`;
  if (!row || row.items?.length>128 || row.declarations?.length>200) return;
  const projection=materialProjection(row.actor_id,row.place_id,row.canonical_name ?? "",row.alive_or_intact,row.declarations ?? []);
  projection.apply(row.items ?? []);
  return {pov:{activePovEntityId:String(row.actor_id),pacingPosture:row.pacing_posture,headSeq:Number(row.head_seq)},
    clock:Number(row.clock_epoch_ms),data:projection.finish()};
}

export async function translateMaterialPressuresForActor(sql:Database,cut:Cut,actorId:string,
  projected?:ReturnType<typeof actorMaterial>) {
  const data=await (projected ?? actorMaterial(sql,cut,actorId));
  const groups={economy:[data.spendableCash,data.cardAlert],health:data.conditions,
    comms:data.unreadComms ? [String(data.unreadComms)]:[],vows:data.urgentVows,office:data.offices,weather:[data.weather]};
  const path=".prompts/material-pressures.md";
  const root=resolve(import.meta.dir,import.meta.url.endsWith(".ts")?"../../guidance":"guidance");
  const source=await resolveArtifact(sql,cut.worldId,cut,path,await shipped(root,path));
  if (source?.off) return [];
  const body=source ? parseFrontmatter(source.content).body : "";
  const lines=Object.entries(groups).flatMap(([kind,values])=>{
    const pattern=new RegExp("{{#"+kind+"}}([\\s\\S]*?){{/"+kind+"}}");
    const phrase=pattern.exec(body)?.[1];
    return values.filter(Boolean).map(value=>castText(phrase ? phrase.replaceAll("{{value}}",()=>value) : value));
  });
  return [...new Set([...lines,...Object.values(data.customPressures).flat()].filter(Boolean))];
}
