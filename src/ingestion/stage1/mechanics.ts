// CORE §§2.1, 9.1–9.2, 10.1. Both the rollback trial and the eventual
// record write go through the shipped Blueprint's own pi-schema contract.
import type { TransactionSql } from "postgres";
import { arr, bool, map, num, obj, str, unknown } from "@earendil-works/pi-schema";
import { validatePanel } from "../../blueprints/forge/validate";
import { defineBlueprint, type BlueprintBundle } from "../../blueprints/sdk/schema";
import { isDeepStrictEqual } from "node:util";
import { FIRST_PARTY_BLUEPRINT_MAP, mountBlueprint, type BlueprintExecutor } from "../../blueprints";
import { abilityProfile, characterSheet, charter, garment, openingBalance } from "../../blueprints/starters/records";
import { queryRecordsAt } from "../../blueprints/sdk/query";
import { RecordSession, recordDelta } from "../../blueprints/sdk/records";
import { componentDelta, mountsAt } from "../../blueprints/sdk/store";
import { applyBlueprintDeltas, captureBlueprintDeltas, type BlueprintDelta } from "../../kernel/cow/projections";
import { readCut, readState, realityAt, type Cut } from "../../kernel/cow/read";
import { mutate } from "../../kernel/cow/write";
import { Identity, IntakeError, type Fields } from "./model";

const initialTables:Record<string,string>={
  d20:"ability_profiles",sheets:"character_sheets","economy-core":"accounts",
  "collectives-governance":"charters","outfits-edc":"garments",
};
const supported=Object.keys(initialTables);
const abilities={might:"str",agility:"dex",stamina:"con",reason:"int",intuition:"wis",presence:"cha"};
const numeric=(v:unknown)=>typeof v==="string" && /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v):v;
function bundle(id:string) {
  return FIRST_PARTY_BLUEPRINT_MAP.get(id) ?? IntakeError.invalid("Unknown Blueprint.");
}
// CORE §10.1(3). Only data and schema keys derive from the source. The
// reviewed draft's verb is a fixed Blueprint guest with no source interpolation.
function propose(entries:[string,unknown][],mapped:Fields[]) {
  const known=supported.flatMap(id=>[id,...bundle(id).components.map(c=>c.componentId),
    initialTables[id]]);
  for (const c of mapped) {
    if (c.blueprintId==="d20") known.push(...Object.keys(abilities),...Object.values(abilities),
      "abilities","fortitude","reflex","will","saves","skills","conditions","modifiers","proficiencyBonus");
    if (c.blueprintId==="economy-core") known.push("balanceMinorUnits","currency","minorUnits","employment");
    if (c.blueprintId==="collectives-governance") known.push("orgType","quorumPercent","signatoryThreshold");
    if (c.blueprintId==="outfits-edc") known.push("durabilityCurrent","durabilityMax","ownerEntityId","slot","layerOrder","warmthRating");
  }
  const native=new Set(known.map(k=>k.toLowerCase()));
  const extra=entries.filter(([k])=>!native.has(k.toLowerCase())).sort(([a],[b])=>a<b ? -1:a>b ? 1:0);
  if (!extra.length) return;
  const fields=obj(Object.fromEntries(extra.map(([k,v])=>[k,typeof v==="number" ? num():typeof v==="string" ? str():
    typeof v==="boolean" ? bool():Array.isArray(v) ? arr(unknown()):v && typeof v==="object" ? map(unknown()):unknown()])));
  const data=obj({fields,display:arr(str(),{minItems:extra.length,maxItems:extra.length})});
  const labels=extra.map(([k])=>k.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").trim()
    .replace(/^./,c=>c.toUpperCase()));
  const title=labels.join(", ");
  const id="imported-"+new Bun.CryptoHasher("sha256").update(JSON.stringify(fields)).digest("hex").slice(0,24);
  const blueprintDraft=defineBlueprint({
    id,title,description:title,semver:"1.0.0",defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",
    guidanceFragments:[],relations:[],archetypes:[],hooks:[],
    components:[{componentId:"rules",schema:data,audiences:["gm_steward"]}],
    verbs:[{name:"set_rules",title,description:title,inputSchema:obj({entityId:str(),fields}),outputSchema:data,
      audience:"gm_steward",approvalPolicy:"preview_before_commit",
      handlerSource:'const fields=args.fields,display=Object.keys(fields).sort().map(k=>typeof fields[k]==="object"?String(Object.keys(fields[k]??{}).length):String(fields[k])),data={fields,display}; return {output:data,componentWrites:[{entityId:args.entityId,componentId:"rules",data}]};'}],
    viewSpecs:[{hostSlot:"gm.desk.panel",specId:"rules",title,audiences:["gm_steward"],
      nodes:[{type:"KeyValueList",entries:labels.map(label=>({label,value:label}))}],
      bindings:labels.map((_,i)=>({target:"0.entries."+i+".value",componentId:"rules",path:"display."+i}))}],
  });
  const values=Object.fromEntries(extra);
  const display=extra.map(([,v])=>typeof v==="object" ? String(Object.keys(v ?? {}).length):String(v));
  mapped.push({blueprintId:id,componentId:"rules",data:{fields:values,display}});
  return blueprintDraft;
}

// The review tray carries componentId for both named tables and component
// fields. Only actual components use componentDelta. A trial runs before
// imported entities exist, so link resolution belongs to the commit cut.
async function deltas(tx:TransactionSql,c:Cut,p:Fields,session?:RecordSession) {
  if (!p.entityId || !p.components?.length) IntakeError.invalid("Check the stat sheet identity and fields.");
  const changes:BlueprintDelta[]=[];
  for (const f of p.components as Fields[]) {
    const {blueprintId,componentId:tableId,data}=f;
    if (p.blueprintDraft && blueprintId===p.blueprintDraft.id) {
      changes.push(componentDelta(p.blueprintDraft,c,p.entityId,tableId,data));
      continue;
    }
    if (!supported.includes(blueprintId)) IntakeError.invalid("Choose a supported stat sheet Blueprint.");
    const b=bundle(blueprintId);
    if (!b.tables?.some(t=>t.tableId===tableId)) {
      changes.push(componentDelta(b,c,p.entityId,tableId,data));
      continue;
    }
    if (initialTables[blueprintId]!==tableId)
      IntakeError.invalid("Choose a character sheet, ability profile, charter, wallet or garment for the initial record.");
    const recordId=f.recordId ?? p.entityId;
    if (["sheets","d20"].includes(blueprintId) &&
        (p.entityKind!=="person" || data.ownerEntityId!==p.entityId || recordId!==p.entityId))
      IntakeError.invalid("Choose the person this sheet describes.");
    if (blueprintId==="collectives-governance" && tableId==="charters" &&
        (p.entityKind!=="collective" || data.collectiveEntityId!==p.entityId))
      IntakeError.invalid("Choose the collective governed by this charter.");
    if (blueprintId==="outfits-edc" && tableId==="garments") {
      if (data.itemEntityId!==p.entityId || !["item","container"].includes(p.entityKind))
        IntakeError.invalid("Choose the item this garment describes.");
      if (session) {
        const item=await readState(tx,c,data.itemEntityId), owner=await readState(tx,c,data.ownerEntityId);
        if (!item || !["item","container"].includes(item.kind) || owner?.kind!=="person")
          IntakeError.invalid("Choose an existing item and its wearer.");
        const edge=item.physicalParent;
        const isWorn=edge?.mode==="inside" && edge.parentEntityId===data.ownerEntityId && edge.slot==="worn";
        await session.put({blueprintId,tableId,recordId},{...data,isWorn,wearStatus:isWorn ? "Wearing":"Stored"});
        continue;
      }
    }
    const records=blueprintId==="economy-core"
      ? await wallet(tx,c,p,recordId,data) : [{blueprintId,tableId,recordId,data}];
    for (const row of records) {
      if (session) await session.put(row,row.data);
      else changes.push(recordDelta(c,row,b.tables.find(t=>t.tableId===row.tableId)!,row.data));
    }
  }
  return session ? [...changes,...session.edits.values()] : changes;
}

async function wallet(tx:TransactionSql,c:Cut,p:Fields,id:string,data:Fields) {
  const {currency,minorUnits,balanceMinor,label}=data;
  if (data.kind!=="cash_wallet" || id!==data.accountId || data.ownerEntityId!==p.entityId ||
      !["person","collective"].includes(p.entityKind) || data.status!=="active" || data.amountMode==="vague" ||
      data.heldInTrustForEntityId || data.signatoryThreshold || data.holdsMinor ||
      data.collectiveEntityId && data.collectiveEntityId!==p.entityId)
    IntakeError.invalid("Choose an active cash wallet belonging to this person or collective.");
  const reserveId="economy.clearing:"+currency;
  const rows=await queryRecordsAt(tx,c,{blueprintId:"economy-core",tableId:"accounts",limit:2,
    filters:{recordId:[id,reserveId]}});
  const current=new Map(rows.items.map(row=>[row.recordId,row.data as Fields]));
  const old=current.get(id), reserve=current.get(reserveId);
  if (rows.nextCursor || rows.items.some(row=>{
    const account=row.data as Fields;
    return account.currency!==currency || account.minorUnits!==minorUnits;
  }) || reserve && (reserve.kind!=="clearing" || reserve.ownerEntityId!=null) ||
      old && (old.ownerEntityId!==p.entityId || old.kind!=="cash_wallet" || old.status!=="active" ||
        old.amountMode==="vague" || old.heldInTrustForEntityId || old.signatoryThreshold || old.holdsMinor ||
        old.collectiveEntityId && old.collectiveEntityId!==p.entityId))
    IntakeError.invalid("Review the currency, owner and terms before replacing this balance.");
  const clock=(await realityAt(tx,c))?.clockEpochMs ?? IntakeError.missing();
  const records=openingBalance(id,p.entityId,label,currency,minorUnits,balanceMinor,clock,c.seq+1,
    old?.balanceMinor,reserve?.balanceMinor);
  records[0].data={...old,...records[0].data,tags:old?.tags ?? data.tags,
    ...(p.entityKind==="collective" && {collectiveEntityId:p.entityId})};
  return records;
}

export class StatCompiler {
  static map(row:Fields) {
    const title=String(row.name ?? row.character ?? row.entityId ?? row.actorId ?? "").trim();
    const entityId=String(row.entityId ?? row.actorId ?? Identity.key(title));
    const values=Object.entries(row.stats ?? row).filter(([k])=>!["name","character","entityId","actorId","components","kind"].includes(k));
    const traits=Object.fromEntries(values.map(([k,v])=>[k,numeric(v)]));
    const components:Fields[]=[...(row.components ?? [])];
    function put(blueprintId:string,componentId:string,data:Fields) {
      if (!components.some(c=>c.blueprintId===blueprintId && c.componentId===componentId))
        components.push({blueprintId,componentId,recordId:entityId,data});
    }
    for (const id of supported) {
      const tableId=initialTables[id], initial=row[tableId] ?? row[id]?.[tableId];
      if (initial) put(id,tableId,initial);
      for (const field of bundle(id).components) {
        const data=row[field.componentId] ?? row[id]?.[field.componentId];
        if (data) put(id,field.componentId,data);
      }
    }
    const lower:Fields=Object.fromEntries(Object.entries(traits).map(([k,v])=>[k.toLowerCase(),v]));
    const abilitySet=Object.entries(abilities).map(([k,v])=>[k,lower[k] ?? lower[v] ?? lower.abilities?.[k]]);
    if (abilitySet.some(([,v])=>v!=null)) {
      put("d20","ability_profiles",abilityProfile(entityId,title,{
        abilities:Object.fromEntries(abilitySet.map(([k,v])=>[k,v ?? 10])),
        saves:lower.saves ?? {fortitude:lower.fortitude ?? 0,reflex:lower.reflex ?? 0,will:lower.will ?? 0},
        skills:lower.skills ?? {},conditions:lower.conditions ?? [],modifiers:lower.modifiers ?? [],
        proficiencyBonus:lower.proficiencybonus ?? 0}));
    }
    if (lower.balanceminorunits!=null) {
      const {data}=openingBalance(entityId,entityId,title,lower.currency,lower.minorunits ?? 2,lower.balanceminorunits,0,0)[0];
      put("economy-core","accounts",data);
    }
    if (lower.orgtype) put("collectives-governance","charters",
      charter(entityId,title,lower.orgtype,lower.quorumpercent,lower.signatorythreshold));
    if (lower.durabilitymax!=null) {
      const max=lower.durabilitymax, current=lower.durabilitycurrent ?? max;
      if (!Number.isFinite(max) || !Number.isFinite(current) || max<=0 || current<0 || current>max)
        IntakeError.invalid("Check the current and maximum durability.");
      const owner=lower.ownerentityid ?? row.ownerEntityId ?? row.actorId;
      if (!owner || owner===entityId) IntakeError.invalid("Choose who owns this garment before importing its condition.");
      put("outfits-edc","garments",garment(entityId,title,owner,current===0 ? "ruined":current===max ? "pristine":"worn",
        false,lower.slot ?? "outer",lower.layerorder,lower.warmthrating));
    }
    const entries=Object.entries(traits);
    const numbers=entries.filter((pair):pair is [string,number]=>typeof pair[1]==="number");
    const texts=entries.filter((pair):pair is [string,string]=>typeof pair[1]==="string");
    const collective=components.find(f=>f.blueprintId==="collectives-governance" && f.componentId==="charters");
    const item=components.some(f=>f.blueprintId==="outfits-edc" && f.componentId==="garments");
    const entityKind=row.kind==="organization" ? "collective" : row.kind ?? (collective ? "collective":item ? "item":"person");
    if (entityKind==="person" && (numbers.length || texts.length)) put("sheets","character_sheets",
      characterSheet(entityId,title,title,Object.fromEntries(numbers),Object.fromEntries(texts))[0].data);
    const blueprintDraft=propose(entries,components);
    return {name:title,entityId,entityKind,traits,components,blueprintDraft,
      ...(collective && {collectiveKind:lower.orgtype ?? collective.data.orgKind})};
  }

  static async trial(tx:TransactionSql,c:Cut,p:Fields) {
    if (p.blueprintDraft) validatePanel(p.blueprintDraft.viewSpecs[0],{});
    const proposed=await deltas(tx,c,p);
    await tx.savepoint(async sub=>{
      await applyBlueprintDeltas(sub,{...c,headSeq:c.seq+1},proposed);
      await sub.rollback();
    });
  }

  static async install(tx:TransactionSql,c:Cut,executor:BlueprintExecutor,signal:AbortSignal,ids:string[],
    drafts:Map<string,BlueprintBundle>) {
    const mounted=new Map((await mountsAt(tx,c)).map(m=>[m.blueprintId,m]));
    let head=c.headSeq;
    const added=new Set<string>();
    async function ensure(id:string) {
      if (added.has(id)) return;
      const b=drafts.get(id) ?? bundle(id), prior=mounted.get(id);
      if (prior?.bundle && (!prior.enabled || prior.granularity==="off" || prior.semver!==b.semver ||
        !isDeepStrictEqual(prior.bundle.tables ?? [],JSON.parse(JSON.stringify(b.tables ?? []))) ||
        !isDeepStrictEqual(prior.bundle.components,JSON.parse(JSON.stringify(b.components)))))
        IntakeError.invalid("Review the mounted Blueprint before importing a sheet.");
      for (const dep of b.dependencies ?? []) await ensure(dep);
      if (!prior?.bundle) {
        const result=await mountBlueprint(tx,{worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,
          actorSeat:"owner",expectedHeadSeq:head,bundle:b,signal},executor);
        head=result.headSeq;
      }
      added.add(id);
    }
    for (const id of ids) await ensure(id);
    return head;
  }

  static async write(tx:TransactionSql,key:{worldId:string;branchId:string;realityId:string},head:number,p:Fields) {
    const cut=await readCut(tx,key);
    const session=new RecordSession(tx,cut,await mountsAt(tx,cut));
    const {local,after}=await captureBlueprintDeltas(tx,cut,await deltas(tx,cut,p,session));
    return await mutate(tx,{...key,expectedHeadSeq:head,actorSeat:"owner"},"ingestion.components",async ()=>({
      before:{blueprints:local},after:{blueprints:after},targetEntityIds:[p.entityId],
    }));
  }
}
