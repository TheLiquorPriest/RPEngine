// CORE §§6.1, 7.2 and 9.1. The branch transaction owns effects. Only guest evaluation crosses to QuickJS.
import type { TransactionSql } from "postgres";
import { resolve } from "node:path";
import { parseFrontmatter } from "rp-harness";
import { castText } from "../guidance/world";
import { resolveArtifact, shipped } from "../guidance/artifacts";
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

// CORE §15.3, API §13.1. This projection has no guest, executor or worker.
// Keep indexed ownership predicates on the pointers before fetching JSON.
type Detail=Record<string,unknown>;
type MaterialRow={blueprint_id:string;table_id:string;record_id:string;body:Detail;status_key:string;owner_entity_id:string};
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
    sql`select blueprint_id,coalesce(bundle_jsonb->>'workspaceAppId',bundle_jsonb#>>'{manifest,workspaceAppId}',blueprint_id) workspace
      from (${blueprintRows(sql,cut,"mount")}) m
      where enabled and granularity<>'off' order by blueprint_id limit 201`,
  ]);
  if (mounts.length>200) throw new RangeError("Blueprint snapshot exceeds the mount budget");
  const badges=mounts.map(m=>String(m.blueprint_id));
  const projection=materialProjection(actorId,place,String(location[0]?.canonical_name ?? ""),person?.alive_or_intact,[...new Set(mounts.map(m=>String(m.workspace)))]);
  let after=["","",""];
  const relevant=badges.filter(b=>["economy-core","economy-modern-banking","vehicles","health-vitality","comms-media",
    "oaths-quests","collectives-governance","weather"].includes(b));
  const scope=sql`(p.owner_entity_id=${actorId} or p.target_entity_id=${actorId}
    or (p.blueprint_id='weather' and p.table_id='region_weather' and p.place_id=${place})
    or p.rev_id in (select rev_id from rpe_v5.rpe_blueprint_record_rev where world_id=${cut.worldId} and reality_id=${cut.realityId}
      and blueprint_id='economy-core' and table_id='accounts' and data_jsonb->>'presumedHolderEntityId'=${actorId}))`;
  const records=cut.historical || cut.parentBranchId ? sql`select p.* from (${blueprintRows(sql,cut,"record")}) p where ${scope}` :
    sql`select p.*,r.data_jsonb from rpe_v5.rpe_blueprint_head_ptr p join rpe_v5.rpe_blueprint_record_rev r using(rev_id)
      where p.world_id=${cut.worldId} and p.branch_id=${cut.branchId} and p.reality_id=${cut.realityId} and not p.deleted and ${scope}`;
  while (person && relevant.length) {
    const page:MaterialRow[]=await sql`select blueprint_id,table_id,record_id,owner_entity_id,status_key,data_jsonb body
      from (${records}) v where blueprint_id=any(${relevant}::text[]) and (blueprint_id,table_id,record_id)>(${after[0]},${after[1]},${after[2]})
      and coalesce(status_key,'') not in ('closed','resolved','recovered','archived','cancelled','fulfilled','expired','revoked','completed')
      order by blueprint_id,table_id,record_id limit 128`;
    projection.apply(page);
    const last=page.at(-1);
    if (!last || page.length<128) break;
    after=[last.blueprint_id,last.table_id,last.record_id];
  }
  return projection.finish();
}

function materialProjection(actorId:string,place:string|null,placeName:string,alive:boolean,badges:string[]) {
  const health=new Set<string>(),vows=new Set<string>(),office=new Set<string>();
  const balances=new Map<string,{amount:bigint;units:number}>();
  let weather="",cardAlert="",unreadComms=0,vehicle:{label:string;fuelPct?:number;conditionPct?:number}|undefined;
  let localVehicle=false;
  function apply(page:MaterialRow[]) {
    for (const {blueprint_id:pack,table_id:table,body:d,status_key:status,owner_entity_id:owner} of page) {
      if (d.hidden===true || d.revealed===false || d.visibility==="secret" || d.audience==="gm_steward") continue;
      if (pack==="economy-core" && table==="accounts") {
        if ((d.presumedHolderEntityId ?? owner)!==actorId || d.collectiveEntityId || d.kind==="trust_escrow" ||
          d.heldInTrustForEntityId || d.holdingKind==="trust_beneficiary" || d.amountMode==="vague" ||
          ["clearing","fx_clearing","payable","receivable"].includes(String(d.kind)) || status!=="active" ||
          !alive || Number(d.signatoryThreshold ?? 1)>1) continue;
        const currency=words(d.currency),units=Number(d.minorUnits);
        if (!currency || !Number.isSafeInteger(units) || units<0 || units>20) continue;
        const funds=Number(d.availableMinor ?? Number(d.balanceMinor)-Number(d.holdsMinor ?? 0));
        if (!Number.isSafeInteger(funds)) continue;
        const account=balances.get(currency) ?? {amount:0n,units};
        account.amount+=BigInt(Math.max(0,funds));
        balances.set(currency,account);
      } else if (pack==="economy-modern-banking" && owner===actorId && ["lost","frozen"].includes(status))
        cardAlert=[words(d.label),words(d.statusLabel,status)].filter(Boolean).join(" · ");
      else if (pack==="vehicles" && table==="fleet_records" && owner===actorId && (!vehicle || !localVehicle && d.placeId===place)) {
        vehicle={label:words(d.label,d.vehicleClass),fuelPct:typeof d.fuelPct==="number"?d.fuelPct:undefined,
          conditionPct:typeof d.conditionPct==="number"?d.conditionPct:undefined};
        localVehicle=d.placeId===place;
      } else if (pack==="weather" && d.placeId===place && (table==="region_weather" && !weather ||
          table==="sensory_conditions" && owner===actorId))
        weather=words(d.sensorySummary,d.condition,d.label);
      else if (pack==="comms-media" && (d.recipientEntityId ?? owner)===actorId)
        unreadComms+=Number.isSafeInteger(d.unreadCount) ? Math.max(0,Number(d.unreadCount)) :
          d.unread===true || status==="unread" ? 1:0;
      else if (pack==="health-vitality" && owner===actorId)
        health.add(words(d.sensation,d.sensorySummary,d.symptom,d.condition,d.label,d.title,d.kind));
      else if (pack==="oaths-quests" && (d.obligorEntityId ?? owner)===actorId && d.urgent!==false)
        vows.add(words(d.title,d.label,d.promise,d.summary));
      else if (pack==="collectives-governance" && table==="offices" && (d.holderEntityId ?? owner)===actorId)
        office.add(words(d.obligation,d.officeTitle,d.title,d.label));
    }
  }
  function finish() {
    const spendableCash=Array.from(balances,([currency,b])=>money(b.amount,b.units,currency)).join(" · ");
    return {placeName,weather,spendableCash,cardAlert,vehicle,unreadComms,
      conditions:[...health].filter(Boolean),urgentVows:[...vows].filter(Boolean),offices:[...office].filter(Boolean),badges};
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
      select blueprint_id,coalesce(bundle_jsonb->>'workspaceAppId',bundle_jsonb#>>'{manifest,workspaceAppId}',blueprint_id) workspace
        from (select distinct on (m.blueprint_id) m.blueprint_id,m.enabled,m.granularity,m.deleted,m.bundle_jsonb
        from focus f join rpe_v5.rpe_blueprint_mount m using(world_id,branch_id)
        where m.state_seq<=f.head_seq order by m.blueprint_id,m.state_seq desc) m
      where enabled and not deleted and granularity<>'off'
    ), candidates as (
      select p.rev_id from focus f join rpe_v5.rpe_blueprint_head_ptr p using(world_id,branch_id,reality_id)
        where p.owner_entity_id=f.actor_id and not p.deleted
      union select p.rev_id from focus f join rpe_v5.rpe_blueprint_head_ptr p using(world_id,branch_id,reality_id)
        where p.target_entity_id=f.actor_id and not p.deleted
      union select p.rev_id from focus f join rpe_v5.rpe_blueprint_head_ptr p using(world_id,branch_id,reality_id)
        where p.place_id=f.place_id and p.blueprint_id='weather' and p.table_id='region_weather' and not p.deleted
      union select p.rev_id from focus f join rpe_v5.rpe_blueprint_record_rev v using(world_id,reality_id)
        join rpe_v5.rpe_blueprint_head_ptr p on p.rev_id=v.rev_id and p.branch_id=f.branch_id and not p.deleted
        where v.blueprint_id='economy-core' and v.table_id='accounts' and v.data_jsonb->>'presumedHolderEntityId'=f.actor_id
    ), contents as (
      select v.blueprint_id,v.table_id,v.record_id,v.owner_entity_id,v.status_key,v.data_jsonb body from candidates
        join rpe_v5.rpe_blueprint_record_rev v using(rev_id) join mounts using(blueprint_id)
        where v.blueprint_id in ('economy-core','economy-modern-banking','vehicles','health-vitality','comms-media',
          'oaths-quests','collectives-governance','weather')
        and coalesce(status_key,'') not in ('closed','resolved','recovered','archived','cancelled','fulfilled','expired','revoked','completed')
        order by blueprint_id,table_id,record_id limit 129
    )
    select f.*,array(select distinct workspace from mounts order by workspace) badges,
      (select jsonb_agg(c) from contents c) items from focus f limit 1`;
  if (!row || row.items?.length>128) return;
  const projection=materialProjection(row.actor_id,row.place_id,row.canonical_name ?? "",row.alive_or_intact,row.badges);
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
  return [...new Set(lines.filter(Boolean))];
}
