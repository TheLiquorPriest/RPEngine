// API ch. 7 & 12.2, CORE §7.2. Resolve authority once for the UI, host and outside tools.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { openSessionClient, type SessionClient } from "rp-harness";
import { compile } from "@earendil-works/pi-schema";
import { isInspection, revealedRow, BlueprintBundleSchema, changedFields, blueprintValue as display, blueprintLabel as human, invokeBlueprintVerbOp, invokeBlueprintVerb, executeBlueprintGuestOp, type BlueprintInvocation, readBlueprintMounts, readBlueprintComponents, type BlueprintAudience, type BlueprintBundle,
  type BlueprintSuccess, type BlueprintVerbSpec, type OfficeAuthorityGrant } from "../../blueprints";
import { flightLog } from "../../kernel/log";
import { blueprintRows } from "../../kernel/cow/projections";
import { relationsAt } from "../../kernel/entities/relations";
import { realityAt, effective, type Cut } from "../../kernel/cow/read";
import { ApiFault, denied, head, invalid, missing, ref, conflict, type Context } from "./wire";

// Chord owns model execution. Only the returned JSON crosses into the Blueprint
// worker. Subscribe before submitting so a fast completion cannot be missed.
async function answer(client:SessionClient,text:string,requestId:string,signal:AbortSignal) {
  type Live={run?:{inputs:number[]};runFailure?:{inputs:number[]}};
  const result=Promise.withResolvers<string>();
  let submission:number|undefined;
  function observe() {
    if (submission===undefined) return;
    const {status,view}=client.getSnapshot();
    const live=view.docs["pi.live"] as Live|undefined;
    if (status==="disconnected" || status==="failed" || live?.runFailure?.inputs.includes(submission))
      return result.reject(new Error("Workshop session interrupted"));
    if (live?.run?.inputs.includes(submission)) return;
    const start=view.entries.findLastIndex(e=>e.kind==="pi.user" && e.model?.some(m=>m.role==="user" && m.content===text));
    if (start<0) return;
    for (const entry of view.entries.slice(start+1)) {
      if (entry.kind==="pi.user") break;
      const reply=entry.model?.find(m=>m.role==="assistant");
      if (!reply || reply.content.some(part=>part.type==="toolCall")) continue;
      if (reply.stopReason!=="stop") return result.reject(new Error("Incomplete rule"));
      return result.resolve(reply.content.map(part=>part.type==="text" ? part.text : "").join(""));
    }
  }
  const stop=client.subscribe(observe);
  const abort=()=>result.reject(signal.reason);
  try {
    signal.throwIfAborted();
    submission=(await client.submit({text,requestId,whenBusy:"reject",onAbort:"withdraw"})).id;
    signal.throwIfAborted();
    signal.addEventListener("abort",abort,{once:true});
    observe();
    return await result.promise;
  } finally {
    stop();
    signal.removeEventListener("abort",abort);
    if (signal.aborted && submission!==undefined) await client.abort({submissionId:submission});
  }
}

export async function architectProposal(c:Context,cut:Cut,bundle:BlueprintBundle,instruction:string) {
  const {daemon,providers}=c.owner!;
  const model=providers.model,sessionId=cut.rphSessionId;
  if (!model || /^(?:default|offline|faux|test|mock)$/i.test(model.provider)) return;
  const scope=ref(c);
  const session=await daemon.catalog.getSession(sessionId);
  if (session?.scope.worldId!==c.w || session.scope.branchId!==c.b || session.archived) denied();
  try {
    const available=await providers.hostModels.resolve({...model,sessionId,scope},withAbortSignal(c.signal,BACKGROUND_CONTEXT));
    if (!available || available.api==="faux") return;
    const systemPrompt=await readFile(join(providers.workspace,".agents/workshop-architect/system-prompt.md"),{encoding:"utf8",signal:c.signal});
    await using open=new AsyncDisposableStack();
    const parent=await openSessionClient(daemon.hostInstance,sessionId,BACKGROUND_CONTEXT,()=>scope);
    open.defer(()=>parent.close());
    const seat=await parent.ensureActor({id:"workshop-architect",name:"Workshop Architect",standing:true,model,systemPrompt});
    const client=await parent.openChild(seat.conversationId);
    open.defer(()=>client.close());
    await client.configure({model});
    const requestId=crypto.randomUUID();
    const text=JSON.stringify({requestId,instruction,bundle,response_format:{type:"json_schema",
      json_schema:{name:"BlueprintBundle",schema:BlueprintBundleSchema}}});
    return await answer(client,text,requestId,c.signal);
  } catch {
    c.signal.throwIfAborted();
    throw new ApiFault("seat_fault","The Workshop Architect couldn’t finish this draft. Check the connection and try again.");
  }
}

export function fieldRows(entityId:string,label:string,before:Record<string,unknown>,after:Record<string,unknown>) {
  return changedFields(before,after).map(row=>({
    entityId,label,entityLabel:label,componentId:row.componentId,field:row.field,fieldLabel:human(row.field),
    before:display(row.before),after:display(row.after),
    beforeDigest:new Bun.CryptoHasher("sha256").update(JSON.stringify([row.before===undefined,row.before])).digest("hex"),
  }));
}
export function changes(diff:BlueprintSuccess["beforeAfterDiff"]) {
  const prior=diff.before.blueprints ?? [];
  const rows=(diff.after.blueprints ?? []).flatMap(item=>{
    if (item.kind!=="component" && item.kind!=="record") return [];
    const prev=prior.find(p=>p.kind===item.kind && Bun.deepEquals(p.key,item.key));
    const old=prev && (prev.kind==="component" || prev.kind==="record") ? prev.value?.data_jsonb : undefined;
    const entityId=item.kind==="record"?item.key.record_id:item.key.entity_id;
    const component=item.kind==="record"?item.key.table_id:item.key.component_id;
    return fieldRows(entityId,diff.entityLabels[entityId] ?? human(component),{[component]:old},{[component]:item.value?.data_jsonb});
  });
  return [...rows,...(["relations","revisions","portals","horizons"] as const).flatMap(k=>diff.after[k]?.length ?
    [{field:k,fieldLabel:k==="relations"?"Relationships":k==="portals"?"Passages":k==="horizons"?"Story horizons":"World details",before:diff.before[k],after:diff.after[k]}] : [])];
}

export function dispatchVerb(c:Context,q:BlueprintInvocation) {
  if ("savepoint" in c.sql) return invokeBlueprintVerb(c.sql,{...q,signal:c.signal},{execute:(call,opts)=>
    c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})});
  const {viewerMembrane:v,...ask}=q;
  return c.supervisor.dispatch(invokeBlueprintVerbOp,{...ask,connectionUrl:c.connectionUrl,
    viewerMembrane:v && {...v,audiences:[...v.audiences],visibleEntityIds:v.visibleEntityIds && [...v.visibleEntityIds]}},{signal:c.signal});
}
export async function pov(c:Context,cut:Cut) {
  if (c.viewer.seatId) return c.viewer.seatId.replace(/^(character|ensemble|understudy|player):/,"");
  if (c.viewer.principalKind==="seat_player") denied();
  const [branch]=await c.sql`select active_pov_entity_id from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b}`;
  if (branch?.active_pov_entity_id) return String(branch.active_pov_entity_id);
  const [row]=await c.sql`select entity_id from (${effective(c.sql,cut)}) e where not deleted and standing<>'retired' and kind='person'
    and state_json#>>'{attributes,pov}'='true' order by entity_id limit 1`;
  return row?.entity_id as string|undefined;
}
function references(input:unknown,ids:Set<string>,actor?:string) {
  if (!input || typeof input!=="object") return;
  for (const [key,v] of Object.entries(input)) {
    if (actor && ["entityId","actorId","actorEntityId"].includes(key) && v!==actor) denied();
    if (typeof v==="string" && /(?:entity|actor|place|org|vehicle|item|signer|person|passenger|occupant)Id$/i.test(key)) ids.add(v);
    else if (Array.isArray(v) && /(?:Entity|Actor|Item)Ids$/i.test(key)) {
      for (const id of v) if (typeof id==="string") ids.add(id);
    } else references(v,ids,actor);
  }
}

export async function selectEntities(c:Context,cut:Cut,args:Record<string,unknown>,actor?:string,viewpoint=false,authorizedSubject=false) {
  const ids=new Set<string>(actor ? [actor] : []);
  if (authorizedSubject && typeof args.entityId==="string") {
    const {entityId,...rest}=args;
    ids.add(entityId);
    references(rest,ids,actor);
  } else references(args,ids,actor);
  if (!ids.size) return [];
  const sql=c.sql;
  // The sky and schedule readers require exactly one person. Follow physical
  // parents to an exterior without including the other occupants or signers.
  if (viewpoint) {
    const rows=await sql`with recursive scene as not materialized (select entity_id,place_id,state_json from (${effective(sql,cut)}) e
        where not deleted and (kind in ('place','vehicle') or entity_id=any(${[...ids]}::text[]))),
      path(id) as (select unnest(${[...ids]}::text[]) union
        select parent.id from path join scene e on e.entity_id=path.id cross join lateral
          jsonb_array_elements_text(jsonb_build_array(e.place_id,e.state_json#>>'{attributes,aboardVehicleId}',
            e.state_json#>>'{place,mobileFrameEntityId}') || coalesce(e.state_json#>'{place,parentPlaceIds}','[]'::jsonb))
            parent(id) where parent.id is not null)
      select id from path limit 201`;
    if (rows.length>200) invalid("Choose a smaller scene.");
    return rows.map(r=>String(r.id)).sort();
  }
  const rows=await sql`select entity_id,place_id from (${effective(sql,cut)}) e where not deleted and
    (entity_id=any(${[...ids]}::text[]) or parent_entity_id=any(${[...ids]}::text[])
      or (${!actor} and place_id=any(${[...ids]}::text[]))) order by entity_id limit 201`;
  for (const r of rows) {
    ids.add(r.entity_id);
    if (r.place_id) ids.add(r.place_id);
  }
  if (ids.size>200) invalid("Choose fewer people or places.");
  const parts=await readBlueprintComponents(sql,{...ref(c),asOfStateSeq:cut.seq,realityId:cut.realityId,entityIds:[...ids]});
  for (const p of parts) if (["collectives-governance","economy-core","economy-modern-banking","vehicles","calendar-culture","outfits-edc"].includes(p.blueprintId)) references(p.data,ids);
  if (ids.size>200) invalid("Choose a smaller group.");
  return [...ids].sort();
}
export { inspections, isInspection } from "../../blueprints";

// Resolve the matching union arm before injecting fields. Adding every arm's
// actor keys at once would invalidate closed objects with different shapes.
export function bindPov(spec:BlueprintVerbSpec,args:Record<string,unknown>,actor:string,office?:string) {
  const identities=["entityId","actorId","actorEntityId","observerEntityId","senderEntityId","proposerEntityId"];
  for (const key of identities) if (Object.hasOwn(args,key) && args[key]!==actor) denied();
  function* arms(schema:Record<string,unknown>):Generator<Record<string,unknown>> {
    const variants=schema.anyOf ?? schema.oneOf;
    if (Array.isArray(variants)) {
      for (const variant of variants) yield* arms(variant);
    } else yield schema;
  }
  for (const arm of arms(spec.inputSchema)) {
    const candidate={...args},props=arm.properties as Record<string,unknown>|undefined;
    if (props) {
      for (const key of identities) if (Object.hasOwn(props,key)) candidate[key]=actor;
      if (office && Object.hasOwn(props,"actingAsOfficeId")) candidate.actingAsOfficeId=office;
    }
    if (compile(arm).check(candidate) && compile(spec.inputSchema).check(candidate)) return candidate;
  }
  return invalid("Check the fields for this action.");
}
// CORE §15.4. A title or possession of the office record alone grants nothing.
// Match the current office and the time-valid relation at this same write cut.
type Grant={kind:string;scopeEntityIds?:string[];capMinorUnits?:number;currency?:string};
type Office={officeId:string;title:string;holderEntityId:string;collectiveEntityId:string;
  validUntilClockMs?:number;status?:string;authorityGrants:(Grant|string)[]};
export async function heldOffices(c:Context,cut:Cut,actor:string,officeId?:string) {
  const {sql}=c;
  const now=(await realityAt(sql,cut))?.clockEpochMs;
  if (now==null) denied();
  const pack="collectives-governance";
  const [records,edges]=await Promise.all([
    sql`select data_jsonb from (${blueprintRows(sql,cut,"record",{blueprintId:pack,componentId:"offices",
      entityIds:officeId ? [officeId] : undefined})}) o where not deleted and owner_entity_id=${actor}
      and exists(select from (${blueprintRows(sql,cut,"mount",{blueprintId:pack})}) m where enabled and granularity<>'off')
      order by record_id limit 201`,
    relationsAt(sql,cut,{types:["holds_office_in"],rootEntityIds:[actor],clockMs:now,limit:200,
      relationId:officeId ? "office:"+JSON.stringify([pack,officeId]) : undefined}),
  ]);
  if (records.length>200) throw new RangeError("Select a smaller office portfolio");
  return records.flatMap(r=>{
    const o=r.data_jsonb as Office;
    const edge=edges.find(e=>e.relationId==="office:"+JSON.stringify([pack,o.officeId]) &&
      e.fromEntityId===actor && e.toEntityId===o.collectiveEntityId);
    if (!edge || edge.validFromClockMs>now || edge.validUntilClockMs!=null && edge.validUntilClockMs<=now ||
      edge.attributes.validUntilClockMs!=null && !(Number(edge.attributes.validUntilClockMs)>now) ||
      o.holderEntityId!==actor || o.status && !["filled","active"].includes(o.status) ||
      o.validUntilClockMs!=null && !(o.validUntilClockMs>now) || !Array.isArray(o.authorityGrants) ||
      !Array.isArray(edge.attributes.authorityGrants)) return [];
    return [{...o,relationGrants:edge.attributes.authorityGrants as (Grant|string)[]}];
  });
}

const legacy:Record<OfficeAuthorityGrant,string[]>={
  treasury_spend:["disburse_up_to","executor"],fleet_dispatch:["command"],property_access:["enter_restricted_place"],
  roster_assign:["hire_or_dismiss"],policy_directive:["command","proxy"],comms_broadcast:["speak_for"],
};
function grantFor(spec:BlueprintVerbSpec):OfficeAuthorityGrant|undefined {
  if (spec.authorityGrant) return spec.authorityGrant;
  // Older published verbs have no declaration. Match only their exact operation,
  // never infer authority for a new authored verb from a substring of its name.
  const prior:Record<string,OfficeAuthorityGrant>={
    postTransfer:"treasury_spend",transfer:"treasury_spend",payFlow:"treasury_spend",recordIncomeOrExpense:"treasury_spend",
    dispatch:"fleet_dispatch",dispatchVehicle:"fleet_dispatch",enterProperty:"property_access",accessStash:"property_access",
    assignCrew:"roster_assign",assignRoster:"roster_assign",issueDirective:"policy_directive",castVote:"policy_directive",
    publishBroadcast:"comms_broadcast",broadcast:"comms_broadcast",
  };
  if (Object.hasOwn(prior,spec.name)) return prior[spec.name];
}

type Asset={id:string;owner?:string;group?:string;direct:boolean;currency?:string};
export async function authorizePovBlueprintVerb(c:Context,cut:Cut,bundle:BlueprintBundle,spec:BlueprintVerbSpec,
  args:Record<string,unknown>,actor:string,actingAsOfficeId?:string) {
  for (const name of ["actorEntityId","actorId","observerEntityId","senderEntityId","proposerEntityId"])
    if (args[name]!=null && args[name]!==actor) denied();
  if (args.signatoryEntityIds!=null && (!Array.isArray(args.signatoryEntityIds) || args.signatoryEntityIds.some(s=>s!==actor))) denied();
  const declaredGrants=new Set<OfficeAuthorityGrant>();
  function* fields(value:unknown):Generator<import("../../blueprints").Field> {
    if (!value || typeof value!=="object") return;
    if ("type" in value && value.type==="VerbForm" || "kind" in value && value.kind==="drawer") {
      const form=value as import("../../blueprints").NodeOf<"VerbForm">;
      if (form.verb===spec.name || form.verb==="bp."+bundle.id+"."+spec.name) {
        if (form.requiredAuthorityGrant) declaredGrants.add(form.requiredAuthorityGrant);
        yield* form.fields;
      }
    } else for (const v of Object.values(value)) yield* fields(v);
  }
  const pickers=new Map([...fields(bundle.viewSpecs)].map(f=>[f.key,f]));
  type Target={arg:string;blueprintId?:string;tableId?:string};
  function source(arg:string):Target|undefined {
    const field=pickers.get(arg);
    const ref=field?.kind==="entity_query" && field.blueprintTable;
    if (ref) {
      const [bp,table]=ref.split(":");
      return {arg,blueprintId:table ? bp : bundle.id,tableId:table ?? bp};
    }
    if (/^(?:sourceAccount|debitAccount|account|fromAccount)Id$/.test(arg))
      return {arg,blueprintId:"economy-core",tableId:"accounts"};
    if (arg==="languageId" && bundle.id==="calendar-culture") return {arg,tableId:"language_fluency"};
    if (arg==="modifierId" && bundle.id==="d20") return {arg,tableId:"ability_profiles"};
    const table=bundle.tables?.find(t=>t.uniqueBy===arg && !/EntityId$/.test(arg));
    if (table) return {arg,blueprintId:bundle.id,tableId:table.tableId};
    if (arg==="vehicleRecordId" && bundle.id==="vehicles") return {arg,tableId:"fleet_records"};
  }
  // bindPov has validated the matching input arm, including its required fields.
  const targets=spec.authorityTargets?.filter(t=>args[t.arg]!=null)
    .map(t=>t.tableId ? t : source(t.arg) ?? t) ?? Object.keys(args).flatMap<Target>(arg=>{
    if (typeof args[arg]!=="string" || !/Id$/.test(arg) ||
      /^(?:dest(?:ination)?|recipient|to[A-Z]|payee|target|counterparty|newOwner|newHolder|actor|sender|observer|proposer)/.test(arg)) return [];
    const target=source(arg);
    if (target) return [target];
    if (/^(?:entity|item|asset|assetEntity|ownerEntity|holderEntity|vehicle|vehicleEntity|collectiveEntity|propertyEntity|custodianEntity|payerEntity|person|subjectEntity|itemEntity|character)Id$/.test(arg))
      return [{arg,blueprintId:undefined,tableId:undefined}];
    // A declaration is required when neither a picker nor the legacy entity
    // conventions identify the writable source.
    if (/^(?:source|debit|from|account|treasury|asset|holding|container|property|vehicle)/i.test(arg)) denied();
    return [];
  });
  if (targets.length>50) denied();
  const {sql}=c;
  const amount=args.amountMinor ?? args.amountMinorUnits ?? args.amountCents ?? args.budgetMinor ??
    (args.amount && typeof args.amount==="object" ? Reflect.get(args.amount,"minorUnits") : args.amount);
  async function resolveAsset(t:Target):Promise<Asset|undefined> {
    const id=args[t.arg];
    if (typeof id!=="string" || !id) denied();
    if (!t.tableId) {
      if (id===actor) return {id,direct:true};
      const [row]=await sql`select parent_entity_id,state_json->'attributes' a from (${effective(sql,cut,false,id)}) e
        where not deleted and entity_id=${id} limit 1`;
      if (!row) denied();
      const owner=row.a?.ownerEntityId;
      return {id,owner,group:row.a?.collectiveEntityId,direct:owner===actor || row.parent_entity_id===actor ||
        row.a?.custodianEntityId===actor || row.a?.holderEntityId===actor};
    }
    const blueprintId=t.blueprintId ?? bundle.id,componentId=t.tableId;
    const sighting=blueprintId==="vehicles" && componentId==="vehicle_sightings" && t.arg==="vehicleRecordId";
    const fluency=blueprintId==="calendar-culture" && componentId==="language_fluency" && t.arg==="languageId";
    const modifier=blueprintId==="d20" && componentId==="ability_profiles" && t.arg==="modifierId";
    // Validate the submitted domain key against this actor's row. A sighting
    // establishes knowledge, while the live fleet record establishes custody.
    const keys=sighting ? [JSON.stringify([id,actor])] : modifier ? [actor] : fluency ? undefined : [id];
    const [option,other]=await sql`select record_id,data_jsonb,owner_entity_id from
      (${blueprintRows(sql,cut,"record",{blueprintId,componentId,entityIds:keys})}) r
      where ${sighting || fluency || modifier ? revealedRow(sql,sql`r.data_jsonb`) : sql`true`}
        ${fluency ? sql`and coalesce(r.data_jsonb->>'actorEntityId',r.owner_entity_id)=${actor}
          and coalesce(r.data_jsonb->>'languageId',r.record_id)=${id}` : sql``} limit 2`;
    if (other) denied();
    if (!option) return undefined;
    const domain=option.data_jsonb?.[t.arg];
    if ((sighting || fluency) && (typeof domain==="string" ? domain : option.record_id)!==id) denied();
    if (modifier && (option.owner_entity_id!==actor || !Array.isArray(option.data_jsonb.modifiers) ||
      !option.data_jsonb.modifiers.some((m:{id?:string;hidden?:boolean;revealed?:boolean;lens?:string})=>
        m.id===id && !m.hidden && m.revealed!==false && m.lens!=="legal_omniscient"))) denied();
    if (fluency) return {id,owner:actor,direct:true};
    if (sighting && option.owner_entity_id!==actor) denied();
    const row=sighting ? (await sql`select data_jsonb,owner_entity_id from
      (${blueprintRows(sql,cut,"record",{blueprintId,componentId:"fleet_records",entityIds:[id]})}) f limit 1`)[0] : option;
    if (!row) denied();
    const d=row.data_jsonb,owner=d.whoseOf?.legalEntityId ?? d.ownerEntityId ?? row.owner_entity_id;
    const signer=Array.isArray(d.accessGrants) && d.accessGrants.some((g:Record<string,unknown>)=>
      g.actorEntityId===actor && ["signatory","legal_owner","trustee"].includes(String(g.kind)) &&
      (g.perTxCapMinorUnits==null || Number.isSafeInteger(amount) && Number(amount)>0 && Number(amount)<=Number(g.perTxCapMinorUnits)));
    return {id,owner,group:d.collectiveEntityId,currency:d.currency,direct:owner===actor ||
      d.holderEntityId===actor || d.custodianEntityId===actor || d.primaryHolderEntityId===actor || signer ||
      Array.isArray(d.signatoryEntityIds) && d.signatoryEntityIds.includes(actor)};
  }
  // CORE §15.4. Different arguments each require authority. Alternative
  // tables for one argument must resolve to exactly one record at this cut.
  const sources=Map.groupBy(targets,t=>t.arg);
  const assets=await Promise.all([...sources.values()].map(async candidates=>{
    const matches=(await Promise.all(candidates.map(resolveAsset))).filter(a=>a!==undefined);
    if (matches.length!==1) denied();
    return matches[0];
  }));
  if (!actingAsOfficeId) {
    if (assets.length ? assets.some(a=>!a.direct) : !["entityId","actorEntityId","actorId","senderEntityId","observerEntityId"].some(k=>args[k]===actor))
      denied();
    return;
  }
  const transfer=bundle.id==="outfits-edc" && spec.name==="transfer_item_between_containers";
  const kind=grantFor(spec) ?? (transfer ? "property_access" : declaredGrants.size===1 ? [...declaredGrants][0] : undefined);
  const [office]=await heldOffices(c,cut,actor,actingAsOfficeId);
  if (!kind || !office || office.officeId!==actingAsOfficeId) denied();
  const subjects=assets.filter(a=>a.id!==actor);
  if (!subjects.length) denied();
  if (kind==="treasury_spend" && (!Number.isSafeInteger(amount) || Number(amount)<=0)) denied();
  const kinds:OfficeAuthorityGrant[]=transfer && (kind==="property_access" || kind==="fleet_dispatch")
    ? ["property_access","fleet_dispatch"] : [kind];
  for (const a of subjects) {
    const group=office.collectiveEntityId;
    if (![a.group ?? a.owner,a.id].includes(group)) denied();
    const covers=(required:OfficeAuthorityGrant)=>(grant:Grant|string)=>{
      if (!grant) return false;
      const g=typeof grant==="string" ? {kind:grant} : grant;
      return (required===g.kind || legacy[required].includes(g.kind)) &&
        (!g.scopeEntityIds || Array.isArray(g.scopeEntityIds) && (g.scopeEntityIds.includes(a.id) || g.scopeEntityIds.includes(group))) &&
        (!g.currency || g.currency===(a.currency ?? args.currency)) &&
        (g.capMinorUnits==null || Number.isSafeInteger(g.capMinorUnits) && Number(amount)<=g.capMinorUnits);
    };
    if (!kinds.some(k=>office.authorityGrants.some(covers(k)) && office.relationGrants.some(covers(k)))) denied();
  }
}
export interface Invocation {
  actingAsOfficeId?:string;
  blueprintId:string; verb:string; args:Record<string,unknown>; audience?:BlueprintAudience;
  dryRun?:boolean; noteForNextTurn?:boolean; expectedHeadSeq?:number; realityId?:string; approvalRequestId?:string;
}
export async function invoke(c:Context,q:Invocation,access:{ audience?:BlueprintAudience; seat?:string; approved?:boolean; expectedPolicy?:string }={}) {
  const {blueprintId,verb}=q;
  const {n,r,cut}=await head(c,q);
  if (q.expectedHeadSeq!=null && q.expectedHeadSeq!==n) conflict();
  const restricted=c.viewer.principalKind==="seat_player" || c.viewer.veilPolicy!=="open" || !!c.viewer.seatId;
  const [mount]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfStateSeq:n});
  const spec=mount?.bundle?.verbs.find(v=>v.name===verb);
  if (!spec || !mount.enabled || mount.granularity==="off") missing();
  const audience=spec.audience;
  if ((restricted && audience!=="pov_actor") || access.audience && access.audience!==audience ||
      q.audience && q.audience!==audience || restricted && q.approvalRequestId) denied();
  if (mount.pausedVerbs.includes(verb)) invalid("This action is paused. Resume it in the Workshop before trying again.");
  const policy=mount.verbApprovalPolicies[verb] ?? spec.approvalPolicy;
  if (access.expectedPolicy && access.expectedPolicy!==policy) conflict();
  let args={...q.args};
  const inspection=isInspection(spec);
  const actor=audience==="pov_actor" ? await pov(c,cut) ?? denied() : undefined;
  const office=q.actingAsOfficeId ?? args.actingAsOfficeId;
  if (office!==undefined && (typeof office!=="string" || !office || !actor ||
    q.actingAsOfficeId && args.actingAsOfficeId && args.actingAsOfficeId!==q.actingAsOfficeId)) denied();
  delete args.actingAsOfficeId;
  if (actor) {
    args=bindPov(spec,args,actor,office as string|undefined);
    if (!inspection) await authorizePovBlueprintVerb(c,cut,mount.bundle!,spec,args,actor,office as string|undefined);
    else if (office && !(await heldOffices(c,cut,actor,String(office))).length) denied();
  }
  const entityIds=await selectEntities(c,cut,args,actor,verb==="read_sky" || verb==="check_schedule");
  const actorSeat=access.seat ?? (actor ? "player:"+actor : "owner");
  let approvalRequestId=q.approvalRequestId;
  if (approvalRequestId && policy!=="owner_confirm") denied();
  if (!inspection && !q.dryRun && policy==="owner_confirm" && !approvalRequestId) {
    // Reuse the SDK's single pending request. The worker repeats the exact match under the branch lock.
    const match={args,semver:mount.semver,realityId:r,headSeq:n,actorSeat,entityIds};
    const [prior]=await c.sql`select request_id,status from rpe_v5.rpe_pending_external_request
      where world_id=${c.w} and branch_id=${c.b} and source_protocol='blueprint_verb'
        and action_name=${"bp."+blueprintId+"."+verb} and args_preview=${c.sql.json(match as never)}
      order by created_at desc limit 1`;
    if (prior?.status==="approved") approvalRequestId=prior.request_id;
    if (prior?.status==="denied") denied();
  }
  let result:Awaited<ReturnType<typeof dispatchVerb>>;
  try {
    result=await dispatchVerb(c,{...ref(c),blueprintId,verb,args,
      actorSeat,audience,realityId:r,entityIds,expectedHeadSeq:n,noteForNextTurn:actor ? true : q.noteForNextTurn,
      viewerMembrane:actor ? {audiences:["pov_actor"],veilState:"down",povEntityId:actor,visibleEntityIds:[actor]} : undefined,
      dryRun:!!q.dryRun || inspection,approved:!!access.approved,approvalRequestId,pauseOnFault:true});
  } catch (error) {
    if (c.signal?.aborted || !(error instanceof Error) || error instanceof ApiFault ||
        error instanceof RangeError || error instanceof TypeError || error.name!=="Error") throw error;
    if (!("rollbackConfirmed" in error) || error.rollbackConfirmed!==true || ("code" in error && error.code!=null)) throw error;

    // QuickJS stringifies rejected errors. Keep typed failures and wire.ts lookup/conflict mappings intact.
    const message=error.message.trim().replace(/^Error:(?:\s+|$)/,"");
    if (!message || /^(?:Abort|Range|Type)Error:/.test(message) ||
        /not found$|^Missing |^Branch id already|^Identity already|^Receipt has downstream|^Strike choices no longer match/i.test(message)) throw error;
    throw new ApiFault("schema_invalid",message);
  }
  if (!result.ok) {
    if (result.fault) throw new ApiFault("blueprint_budget_fault",result.fault.plainRemediation,{...result.fault});
    return result;
  }
  const {output,dryRun,wordedStep,estimatedCascadeCalls,receiptId,headSeq}=result;
  const wordedPreview=inspection && result.wordedPreview===spec.title && output!=null ?
    spec.title+" · "+display(output) : result.wordedPreview;
  if (receiptId && !dryRun) flightLog.info({area:"runtime",event:"bp.verb.committed",message:"Manual World Edit",
    worldId:c.w,branchId:c.b,data:{blueprintId,verb,audience,actorSeat,receiptId,headSeq,actingAsOfficeId:office}});
  return {ok:true,output,dryRun,wordedPreview,wordedStep,estimatedCascadeCalls,receiptId,headSeq,
    wordedSummary:wordedPreview,realityId:r,beforeAfterDiff:restricted || actor ? [] : changes(result.beforeAfterDiff)};
}
