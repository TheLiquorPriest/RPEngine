// CORE §§2.1, 9.1–9.2, 10.1. Both the rollback trial and the eventual
// component write go through the shipped Blueprint's own pi-schema contract.
import type { TransactionSql } from "postgres";
import { arr, bool, map, num, obj, str, unknown } from "@earendil-works/pi-schema";
import { validatePanel } from "../../blueprints/forge/validate";
import { defineBlueprint, type BlueprintBundle } from "../../blueprints/sdk/schema";
import { isDeepStrictEqual } from "node:util";
import { FIRST_PARTY_BLUEPRINT_MAP, mountBlueprint, type BlueprintExecutor } from "../../blueprints";
import { componentDelta, mountsAt } from "../../blueprints/sdk/store";
import { applyBlueprintDeltas, captureBlueprintDeltas } from "../../kernel/cow/projections";
import { readCut, type Cut } from "../../kernel/cow/read";
import { mutate } from "../../kernel/cow/write";
import { Identity, IntakeError, type Fields } from "./model";

const supported=["d20","sheets","economy","orgs","gear-rules"];
const abilities={might:"str",agility:"dex",stamina:"con",reason:"int",intuition:"wis",presence:"cha"};
const numeric=(v:unknown)=>typeof v==="string" && /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v):v;
function bundle(id:string) {
  return FIRST_PARTY_BLUEPRINT_MAP.get(id) ?? IntakeError.invalid("Unknown Blueprint.");
}
// CORE §10.1(3). Only data and schema keys derive from the source. The
// reviewed draft's verb is a fixed Blueprint guest with no source interpolation.
function propose(entries:[string,unknown][],mapped:Fields[]) {
  const known=supported.flatMap(id=>[id,...bundle(id).components.map(c=>c.componentId)]);
  for (const c of mapped) {
    if (c.blueprintId==="d20") known.push(...Object.keys(abilities),...Object.values(abilities),
      "abilities","fortitude","reflex","will","saves","skills","conditions","modifiers","proficiencyBonus");
    if (c.blueprintId==="economy") known.push("balanceMinorUnits","currency","minorUnits","employment");
    if (c.blueprintId==="orgs") known.push("orgType","quorumPercent","signatoryThreshold");
    if (c.blueprintId==="gear-rules") known.push("durabilityCurrent","durabilityMax");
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

function deltas(c:Cut,p:Fields) {
  if (!p.entityId || !p.components?.length) IntakeError.invalid("Check the stat sheet identity and fields.");
  return (p.components as Fields[]).map(f=>{
    if (p.blueprintDraft && f.blueprintId===p.blueprintDraft.id)
      return componentDelta(p.blueprintDraft,c,p.entityId,f.componentId,f.data);
    if (!supported.includes(f.blueprintId)) IntakeError.invalid("Choose a supported stat sheet Blueprint.");
    return componentDelta(bundle(f.blueprintId),c,p.entityId,f.componentId,f.data);
  });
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
        components.push({blueprintId,componentId,data});
    }
    for (const id of supported) {
      for (const field of bundle(id).components) {
        const data=row[field.componentId] ?? row[id]?.[field.componentId];
        if (data) put(id,field.componentId,data);
      }
    }
    const lower=Object.fromEntries(Object.entries(traits).map(([k,v])=>[k.toLowerCase(),v]));
    const abilitySet=Object.entries(abilities).map(([k,v])=>[k,lower[k] ?? lower[v] ?? row.abilities?.[k]]);
    if (abilitySet.some(([,v])=>v!=null)) {
      put("d20","d20Sheet",{abilities:Object.fromEntries(abilitySet.map(([k,v])=>[k,v ?? 10])),
        saves:row.saves ?? {fortitude:lower.fortitude ?? 0,reflex:lower.reflex ?? 0,will:lower.will ?? 0},
        skills:row.skills ?? {},conditions:row.conditions ?? [],modifiers:row.modifiers ?? [],
        proficiencyBonus:lower.proficiencybonus ?? 0});
    }
    if (lower.balanceminorunits!=null) {
      const n=lower.balanceminorunits, currency=lower.currency, minorUnits=lower.minorunits ?? 2;
      put("economy","financialBook",{currency,minorUnits,accounts:[{accountId:entityId,kind:"cash_wallet",
        balanceMinorUnits:n,ownerEntityId:entityId,currency,minorUnits}],cards:[],flows:[],employment:lower.employment ?? "unemployed",
        openingEquityOffsetMinorUnits:n,netWorthMinorUnits:n,totals:{assetsMinorUnits:n,liabilitiesMinorUnits:0,
          netWorthMinorUnits:n,liquidMinorUnits:n,openingEquityOffsetMinorUnits:n,equityMinorUnits:n},
        ledger:[],amendments:[],postedPeriods:[],arrears:[],vagueSpends:[],annualTotals:[],fiscalYears:[]});
    }
    if (lower.orgtype) put("orgs","orgCharter",{orgType:lower.orgtype,quorumPercent:lower.quorumpercent ?? 50,
      signatoryThreshold:lower.signatorythreshold ?? 1,agendas:[],seats:[],memberships:[],status:"founding",
      motions:[],statusDisplay:"founding",rosterDisplay:title,seatCount:0,memberCount:0});
    if (lower.durabilitymax!=null) {
      const current=lower.durabilitycurrent ?? lower.durabilitymax;
      if (current>lower.durabilitymax) IntakeError.invalid("Durability exceeds its maximum.");
      put("gear-rules","itemCondition",{durabilityCurrent:current,durabilityMax:lower.durabilitymax,
        wearState:current===0 ? "broken":current===lower.durabilitymax ? "pristine":"worn"});
    }
    const entries=Object.entries(traits);
    const numbers=entries.filter(([,v])=>typeof v==="number"), texts=entries.filter(([,v])=>typeof v==="string");
    if (numbers.length || texts.length) put("sheets","customSheet",{templateTitle:title,
      numericFields:Object.fromEntries(numbers),textFields:Object.fromEntries(texts),clocks:[],tags:[],traitBlocks:[],
      conditions:[],derived:{},formulas:[]});
    const entityKind=row.kind==="organization" ? "collective" : row.kind ?? (lower.orgtype ? "collective":lower.durabilitymax!=null ? "item":"person");
    const blueprintDraft=propose(entries,components);
    return {name:title,entityId,entityKind,traits,components,blueprintDraft};
  }

  static async trial(tx:TransactionSql,c:Cut,p:Fields) {
    if (p.blueprintDraft) validatePanel(p.blueprintDraft.viewSpecs[0],{});
    const proposed=deltas(c,p);
    await tx.savepoint(async sub=>{
      await applyBlueprintDeltas(sub,c,proposed);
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
    await this.trial(tx,cut,p);
    const {local,after}=await captureBlueprintDeltas(tx,cut,deltas(cut,p));
    return await mutate(tx,{...key,expectedHeadSeq:head,actorSeat:"owner"},"ingestion.components",async ()=>({
      before:{blueprints:local},after:{blueprints:after},targetEntityIds:[p.entityId],
    }));
  }
}
