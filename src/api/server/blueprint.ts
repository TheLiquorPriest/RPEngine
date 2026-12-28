// API ch. 7 & 12.2, CORE §7.2. Resolve authority once for the UI, host and outside tools.
import { resolveArtifact, shipped } from "../../guidance/artifacts";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { openSessionClient, type SessionClient } from "rp-harness";
import { compile } from "@earendil-works/pi-schema";
import { declarationsAt } from "../../blueprints/sdk/store";
import { packV54, isInspection, revealedRow, BlueprintBundleSchema, changedFields, blueprintValue as display, blueprintLabel as human, invokeBlueprintVerbOp, invokeBlueprintVerb, executeBlueprintGuestOp, type BlueprintInvocation, readBlueprintMounts, readBlueprintComponents, type BlueprintAudience, type BlueprintBundle,
  type BlueprintSuccess, type BlueprintVerbSpec, type OfficeAuthorityGrant } from "../../blueprints";
import { flightLog } from "../../kernel/log";
import { blueprintRows } from "../../kernel/cow/projections";
import { relationsAt } from "../../kernel/entities/relations";
import { canDelegatePov, SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import type { SeatRole } from "../../kernel/types";
import { readState, realityAt, effective, type Cut } from "../../kernel/cow/read";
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
  const sessionId=cut.rphSessionId,scope=ref(c),role="workshop-architect";
  const session=await daemon.catalog.getSession(sessionId);
  if (session?.scope.worldId!==c.w || session.scope.branchId!==c.b || session.archived) denied();
  const [binding]=await c.sql`select a.config,coalesce(a.config->>'modelId',p.profile->>'modelId') as model,
      coalesce(a.config->>'effort',a.config->>'thinkingLevel',p.profile->>'effort') as effort
    from rpe_v5.rpe_seat_model_override a left join rpe_v5.rpe_connection p on p.id=a.config->>'connectionId'
    where a.role=${role} limit 1`;
  if (binding?.config.enabled===false) invalid("Enable the Workshop Architect to draft a change.");
  const model=binding?.config.connectionId && binding.model ?
    {provider:binding.config.connectionId,modelId:binding.model} : providers.model;
  if (!model || /^(?:default|offline|faux|test|mock)$/i.test(model.provider)) return;
  const guidance=async (path:string)=>{
    const doc=await resolveArtifact(c.sql,c.w,cut,path,await shipped(providers.workspace,path));
    if (!doc?.content.trim() || doc.off) invalid("Enable the Workshop Architect’s instructions and tools.");
    return doc.content;
  };
  try {
    const available=await providers.hostModels.resolve({...model,sessionId,scope},withAbortSignal(c.signal,BACKGROUND_CONTEXT));
    if (!available || available.api==="faux") return;
    const [systemPrompt,manifest]=await Promise.all([guidance(".agents/workshop-architect/system-prompt.md"),
      guidance(".agents/workshop-architect/tools.yml")]);
    let spec:{tools?:unknown};
    try { spec=Bun.YAML.parse(manifest) as typeof spec; }
    catch { invalid("Check the Workshop Architect’s tools.yml syntax."); }
    if (!Array.isArray(spec?.tools) || spec.tools.some(t=>typeof t!=="string")) invalid("Check the Workshop Architect’s tool list.");
    const tools=spec.tools.filter(t=>SEAT_EPISTEMIC_MATRIX["Workshop Architect"].tools.includes(t));
    await using open=new AsyncDisposableStack();
    const parent=await openSessionClient(daemon.hostInstance,sessionId,BACKGROUND_CONTEXT,()=>scope);
    open.defer(()=>parent.close());
    const seat=await parent.ensureActor({id:role,role,name:"Workshop Architect",standing:true,model,systemPrompt,tools});
    const client=await parent.openChild(seat.conversationId);
    open.defer(()=>client.close());
    await client.configure({model,thinkingLevel:binding?.effort ?? undefined});
    const requestId=crypto.randomUUID();
    const text=JSON.stringify({requestId,instruction,bundle,response_format:{type:"json_schema",
      json_schema:{name:"BlueprintBundle",schema:BlueprintBundleSchema}}});
    return await answer(client,text,requestId,c.signal);
  } catch (error) {
    c.signal.throwIfAborted();
    if (error instanceof ApiFault) throw error;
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
  const mounts=await declarationsAt(sql,cut);
  const selected=[...ids];
  let cursor:string[]|undefined;
  for (;;) {
    const parts=await readBlueprintComponents(sql,{...ref(c),asOfStateSeq:cut.seq,realityId:cut.realityId,entityIds:selected,cursor});
    for (const p of parts) {
      const mount=mounts.find(m=>m.blueprintId===p.blueprintId);
      if (!mount?.components.some(t=>t.componentId===p.componentId && (!actor || t.pov)) || actor && p.entityId!==actor) continue;
      references(p.data,ids);
    }
    if (parts.length<200 || ids.size>200) break;
    const last=parts.at(-1)!;
    cursor=[last.realityId,last.entityId,last.blueprintId,last.componentId];
  }
  if (ids.size>200) invalid("Choose a smaller group.");
  return [...ids].sort();
}
export { inspections, isInspection } from "../../blueprints";

// Resolve the matching union arm before injecting fields. Adding every arm's
// actor keys at once would invalidate closed objects with different shapes.
export const povIdentities=["entityId","actorId","actorEntityId","observerEntityId","senderEntityId","proposerEntityId"];
export function bindPov(spec:BlueprintVerbSpec,args:Record<string,unknown>,actor:string,office?:string) {
  const identities=povIdentities;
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
  const matches:(Office & {relationGrants:(Grant|string)[]})[]=[];
  for (const mount of await declarationsAt(sql,cut)) {
    const provider=packV54(mount).authorityProvider;
    if (!provider) continue;
    const {officeTableId,holderField,collectiveField,grantsField,validUntilField,activeStatuses,relationIdPrefix,relationType}=provider;
    const blueprintId=mount.blueprintId;
    const relation=(id:string)=>relationIdPrefix+JSON.stringify([blueprintId,id]);
    const records=await sql`select record_id,data_jsonb,status_key from (${blueprintRows(sql,cut,"record",
      {blueprintId,componentId:officeTableId,entityIds:officeId ? [officeId] : undefined})}) o
      where not deleted and data_jsonb->>${holderField}::text=${actor} and status_key=any(${[...activeStatuses]}::text[])
      order by record_id limit 201`;
    if (records.length>200) throw new RangeError("Select a smaller office portfolio");
    if (!records.length) continue;
    const edges=new Map<string,Awaited<ReturnType<typeof relationsAt>>[number]>();
    let cursor:string|undefined;
    for (;;) {
      const page=await relationsAt(sql,cut,{types:[relationType],rootEntityIds:[actor],clockMs:now,cursor,limit:200,
        relationId:officeId ? relation(officeId) : undefined});
      for (const edge of page) edges.set(edge.relationId,edge);
      if (page.length<200 || officeId) break;
      cursor=page.at(-1)!.relationId;
    }
    for (const r of records) {
      const d=r.data_jsonb,edge=edges.get(relation(r.record_id)),until=validUntilField ? d[validUntilField] : undefined;
      if (!edge || edge.fromEntityId!==actor || edge.toEntityId!==d[collectiveField] ||
          edge.validFromClockMs>now || edge.validUntilClockMs!=null && edge.validUntilClockMs<=now ||
          edge.attributes.validUntilClockMs!=null && !(Number(edge.attributes.validUntilClockMs)>now) ||
          until!=null && !(Number(until)>now) || !Array.isArray(d[grantsField]) || !Array.isArray(edge.attributes.authorityGrants)) continue;
      matches.push({officeId:r.record_id,title:d.title ?? edge.attributes.officeTitle,holderEntityId:actor,
        collectiveEntityId:d[collectiveField],validUntilClockMs:until,status:r.status_key,authorityGrants:d[grantsField],
        relationGrants:edge.attributes.authorityGrants as (Grant|string)[]});
    }
  }
  if (officeId && matches.length>1) denied();
  return matches;
}

const legacy:Record<OfficeAuthorityGrant,string[]>={
  treasury_spend:["disburse_up_to","executor"],fleet_dispatch:["command"],property_access:["enter_restricted_place"],
  roster_assign:["hire_or_dismiss"],policy_directive:["command","proxy"],comms_broadcast:["speak_for"],
};
type Asset={id:string;alternateGrants?:OfficeAuthorityGrant[];owner?:string;group?:string;direct:boolean;currency?:string;
  parties?:string[];valueMinor?:number};
export async function authorizePovBlueprintVerb(c:Context,cut:Cut,bundle:BlueprintBundle,spec:BlueprintVerbSpec,
  args:Record<string,unknown>,actor:string,actingAsOfficeId?:string) {
  for (const name of ["actorEntityId","actorId","observerEntityId","senderEntityId","proposerEntityId"])
    if (args[name]!=null && args[name]!==actor) denied();
  if (args.signatoryEntityIds!=null && (!Array.isArray(args.signatoryEntityIds) || args.signatoryEntityIds.some(s=>s!==actor))) denied();
  type Target=NonNullable<BlueprintVerbSpec["authorityTargets"]>[number];
  const targets=spec.authorityTargets?.filter(t=>args[t.arg]!=null) ?? [];
  if (spec.authorityTargets?.length && !targets.length) denied();
  if (targets.length>50) denied();
  const {sql}=c;
  const terms=args.terms && typeof args.terms==="object" ? args.terms as Record<string,unknown> : undefined;
  const amount=args.amountMinor ?? args.amountMinorUnits ?? args.amountCents ?? args.budgetMinor ??
    (args.amount && typeof args.amount==="object" ? Reflect.get(args.amount,"minorUnits") : args.amount) ??
    terms?.valueMinor;
  async function resolveAsset(t:Target):Promise<Asset|undefined> {
    const id=args[t.arg];
    if (typeof id!=="string" || !id) denied();
    if (!t.tableId) {
      if (t.backingTableId || t.lookupMode && t.lookupMode!=="record_id") denied();
      if (id===actor) return {id,direct:true};
      const [row]=await sql`select parent_entity_id,state_json->'attributes' a from (${effective(sql,cut,false,id)}) e
        where not deleted and entity_id=${id} limit 1`;
      if (!row) denied();
      const owner=row.a?.ownerEntityId;
      return {id,owner,group:row.a?.collectiveEntityId,direct:owner===actor || row.parent_entity_id===actor ||
        row.a?.custodianEntityId===actor || row.a?.holderEntityId===actor};
    }
    const blueprintId=t.blueprintId ?? bundle.id,componentId=t.tableId;
    const pair=t.lookupMode==="actor_pair",keyMatch=t.lookupMode==="actor_key_match",modifier=t.lookupMode==="actor_modifier";
    const keys=pair ? [JSON.stringify([id,actor])] : modifier ? [actor] : keyMatch ? undefined : [id];
    const [option,other]=await sql`select record_id,data_jsonb,owner_entity_id from
      (${blueprintRows(sql,cut,"record",{blueprintId,componentId,entityIds:keys})}) r
      where not r.deleted and ${revealedRow(sql,sql`r.data_jsonb`)}
        ${keyMatch ? sql`and coalesce(r.data_jsonb->>'actorEntityId',r.owner_entity_id)=${actor}
          and coalesce(r.data_jsonb->>${t.arg}::text,r.record_id)=${id}` : sql``} limit 2`;
    if (other) denied();
    if (!option) return undefined;
    const domain=option.data_jsonb?.[t.arg];
    if ((pair || keyMatch) && (typeof domain==="string" ? domain : option.record_id)!==id) denied();
    const modifiers=option.data_jsonb?.activeModifiers ?? option.data_jsonb?.modifiers;
    if (modifier && (option.owner_entity_id!==actor || !Array.isArray(modifiers) ||
      !modifiers.some((m:{id?:string;hidden?:boolean;revealed?:boolean;lens?:string})=>
        m.id===id && !m.hidden && m.revealed!==false && m.lens!=="legal_omniscient"))) denied();
    if (keyMatch && !t.backingTableId) return {id,owner:actor,direct:true};
    if (pair && option.owner_entity_id!==actor) denied();
    const row=t.backingTableId ? (await sql`select data_jsonb,owner_entity_id from
      (${blueprintRows(sql,cut,"record",{blueprintId,componentId:t.backingTableId,entityIds:[id]})}) f
      where not deleted limit 1`)[0] : option;
    if (!row) denied();
    const d=row.data_jsonb,owner=d.whoseOf?.legalEntityId ?? d.ownerEntityId ?? row.owner_entity_id;
    const signer=Array.isArray(d.accessGrants) && d.accessGrants.some((g:Record<string,unknown>)=>
      g.actorEntityId===actor && ["signatory","legal_owner","trustee"].includes(String(g.kind)) &&
      (g.perTxCapMinorUnits==null || Number.isSafeInteger(amount) && Number(amount)>0 && Number(amount)<=Number(g.perTxCapMinorUnits)));
    const parties=Array.isArray(d.partyEntityIds) ? d.partyEntityIds : undefined;
    return {id,owner,group:d.collectiveEntityId,currency:d.currency,parties,valueMinor:d.valueMinor,
      direct:owner===actor || parties?.includes(actor) ||
      d.holderEntityId===actor || d.custodianEntityId===actor || d.primaryHolderEntityId===actor || signer ||
      Array.isArray(d.signatoryEntityIds) && d.signatoryEntityIds.includes(actor)};
  }
  // CORE §15.4. Different arguments each require authority. Alternative
  // tables for one argument must resolve to exactly one record at this cut.
  const sources=Map.groupBy(targets,t=>t.arg);
  const assets=await Promise.all([...sources.values()].map(async candidates=>{
    const matches=(await Promise.all(candidates.map(async t=>{
      const a=await resolveAsset(t);
      return a && {...a,alternateGrants:t.alternateGrants};
    }))).filter(a=>a!==undefined);
    if (matches.length!==1) denied();
    return matches[0];
  }));
  if (!actingAsOfficeId) {
    if (assets.length ? assets.some(a=>!a.direct) : !["entityId","actorEntityId","actorId","senderEntityId","observerEntityId"].some(k=>args[k]===actor))
      denied();
    return;
  }
  const kind=spec.authorityGrant;
  const [office]=await heldOffices(c,cut,actor,actingAsOfficeId);
  if (!office || office.officeId!==actingAsOfficeId) denied();
  const subjects=assets.filter(a=>a.id!==actor);
  if (!subjects.length) denied();
  // A countersign supplies only the contract and the signing party. Both
  // targets must be checked against the same stored consideration.
  const contract=subjects.find(a=>a.parties);
  for (const a of subjects) {
    const kinds=[...kind ? [kind] : [],...a.alternateGrants ?? []];
    const group=office.collectiveEntityId;
    if (![a.group ?? a.owner,a.id,...a.parties ?? []].includes(group)) denied();
    const value=amount ?? a.valueMinor ?? contract?.valueMinor;
    const currency=terms?.currency ?? a.currency ?? contract?.currency ?? args.currency;
    const covers=(required:OfficeAuthorityGrant)=>(grant:Grant|string)=>{
      if (!grant || required==="treasury_spend" && (!Number.isSafeInteger(value) || Number(value)<0)) return false;
      const g=typeof grant==="string" ? {kind:grant} : grant;
      return (required===g.kind || legacy[required].includes(g.kind)) &&
        (!g.scopeEntityIds || Array.isArray(g.scopeEntityIds) && (g.scopeEntityIds.includes(a.id) || g.scopeEntityIds.includes(group))) &&
        (!g.currency || g.currency===currency) &&
        (g.capMinorUnits==null || Number.isSafeInteger(g.capMinorUnits) && Number(value)<=g.capMinorUnits);
    };
    if (!kinds.some(k=>office.authorityGrants.some(covers(k)) && office.relationGrants.some(covers(k)))) denied();
  }
}
export interface Invocation {
  actingAsOfficeId?:string; asActorId?:string;
  blueprintId:string; verb:string; args:Record<string,unknown>; audience?:BlueprintAudience;
  dryRun?:boolean; noteForNextTurn?:boolean; expectedHeadSeq?:number; realityId?:string; approvalRequestId?:string;
}
export async function invoke(c:Context,q:Invocation,access:{role?:SeatRole; ownerConfirmed?:boolean; audience?:BlueprintAudience; seat?:string; approved?:boolean; expectedPolicy?:string }={}) {
  const {blueprintId,verb}=q;
  const {n,r,cut}=await head(c,q);
  if (q.expectedHeadSeq!=null && q.expectedHeadSeq!==n) conflict();
  const restricted=c.viewer.principalKind==="seat_player" || c.viewer.veilPolicy!=="open" || !!c.viewer.seatId;
  const [mount]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfStateSeq:n});
  const spec=mount?.bundle?.verbs.find(v=>v.name===verb);
  if (!spec || !mount.enabled || mount.granularity==="off") missing();
  const audience=spec.audience;
  if ((restricted && audience!=="pov_actor") || access.audience && access.audience!==audience ||
      q.audience && q.audience!==audience || restricted && q.approvalRequestId && !access.ownerConfirmed) denied();
  if (mount.pausedVerbs.includes(verb)) invalid("This action is paused. Resume it in the Workshop before trying again.");
  const policy=mount.verbApprovalPolicies[verb] ?? spec.approvalPolicy;
  if (access.expectedPolicy && access.expectedPolicy!==policy) conflict();
  let args={...q.args};
  const inspection=isInspection(spec);
  const previewOnly=inspection || q.dryRun===true;
  if (access.role==="Author" && !previewOnly) denied();
  if (q.asActorId) {
    if (restricted || audience!=="pov_actor" || !canDelegatePov(access.role,previewOnly)) denied();
    const person=await readState(c.sql,cut,q.asActorId);
    if (person?.kind!=="person" || person.standing==="retired" || person.attributes?.retired===true) missing();
  }
  const actor=audience==="pov_actor" ? q.asActorId ?? await pov(c,cut) ?? denied() : undefined;
  const office=q.actingAsOfficeId ?? args.actingAsOfficeId;
  if (office!==undefined && (typeof office!=="string" || !office || !actor ||
    q.actingAsOfficeId && args.actingAsOfficeId && args.actingAsOfficeId!==q.actingAsOfficeId)) denied();
  delete args.actingAsOfficeId;
  if (actor) {
    args=bindPov(spec,args,actor,office as string|undefined);
    if (!inspection || q.asActorId) await authorizePovBlueprintVerb(c,cut,mount.bundle!,spec,args,actor,office as string|undefined);
    else if (office && !(await heldOffices(c,cut,actor,String(office))).length) denied();
  }
  const meta=packV54(mount.bundle);
  const viewpoint=inspection && !!(meta.periodSchedules?.length || meta.actorBriefProjectors?.some(p=>p.matchMode==="place"));
  const entityIds=await selectEntities(c,cut,args,actor,viewpoint);
  const principal=access.seat ?? (restricted && actor ? "player:"+actor : "owner");
  // The SDK derives POV from actorSeat (including the seat inside a grant).
  // Keep the authenticated principal separate from the effective character.
  const delegated=!!actor && (!!q.asActorId || !restricted || access.role==="Ensemble");
  const actorSeat=delegated ? "player:"+actor : principal;
  let approvalRequestId=q.approvalRequestId;
  if (approvalRequestId) {
    if (policy!=="owner_confirm") denied();
    const [approved]=await c.sql`select 1 from rpe_v5.rpe_pending_external_request
      where request_id=${approvalRequestId} and world_id=${c.w} and branch_id=${c.b} and status='approved'
        and coalesce(presentation->>'principal',args_preview->>'actorSeat')=${principal} limit 1`;
    if (!approved) denied();
  }
  if (!inspection && !q.dryRun && policy==="owner_confirm" && !approvalRequestId) {
    // Reuse the SDK's single pending request. The worker repeats the exact match under the branch lock.
    const match={args,semver:mount.semver,realityId:r,headSeq:n,actorSeat,entityIds};
    const [prior]=await c.sql`select request_id,status from rpe_v5.rpe_pending_external_request
      where world_id=${c.w} and branch_id=${c.b} and source_protocol='blueprint_verb'
        and coalesce(presentation->>'principal',args_preview->>'actorSeat')=${principal}
        and action_name=${"bp."+blueprintId+"."+verb} and args_preview=${c.sql.json(match as never)}
      order by created_at desc limit 1`;
    if (prior?.status==="approved") approvalRequestId=prior.request_id;
    if (prior?.status==="denied") denied();
  }
  let result:Awaited<ReturnType<typeof dispatchVerb>>;
  let receiptDiff:ReturnType<typeof changes>|undefined;
  try {
    const command:BlueprintInvocation={...ref(c),blueprintId,verb,args,
      actorSeat,audience,realityId:r,entityIds,expectedHeadSeq:n,noteForNextTurn:actor ? true : q.noteForNextTurn,
      viewerMembrane:actor ? {audiences:["pov_actor"],veilState:"down",povEntityId:actor,visibleEntityIds:[actor]} : undefined,
      dryRun:!!q.dryRun || inspection,approved:!!access.approved,approvalRequestId,pauseOnFault:true};
    if ((delegated || access.ownerConfirmed && policy==="owner_confirm") && !command.dryRun) {
      result=await c.sql.begin(async tx=>{
        const ctx={...c,sql:tx as unknown as Context["sql"]};
        let outcome=await dispatchVerb(ctx,command);
        if ("pending" in outcome && outcome.pending) {
          const [bound]=await tx`update rpe_v5.rpe_pending_external_request set
            presentation=coalesce(presentation,'{}'::jsonb)||${tx.json({principal,...office && {actingAsOfficeId:office},
              ...delegated && (access.role==="Ensemble" ? {actingCharacterId:actor} : {asActorId:actor})} as never)},
            status=case when ${!!access.ownerConfirmed} then 'approved' else status end
            where request_id=${outcome.requestId} and status='pending' and
              (presentation->>'principal' is null or presentation->>'principal'=${principal}) returning request_id`;
          if (!bound) conflict();
          if (access.ownerConfirmed) {
            outcome=await dispatchVerb(ctx,{...command,approvalRequestId:bound.request_id});
            if (!outcome.ok || !outcome.receiptId) conflict();
          }
        }
        if (delegated && outcome.ok && outcome.receiptId) {
          const [receipt]=await tx`update rpe_v5.rpe_kernel_receipt set actor_seat=${principal},
            after_slice=after_slice||jsonb_build_object('asActorId',${actor!}::text)
            where world_id=${c.w} and branch_id=${c.b} and receipt_id=${outcome.receiptId} and actor_seat=${actorSeat}
            returning before_slice,after_slice`;
          if (!receipt) conflict();
          if (!restricted) receiptDiff=changes({before:receipt.before_slice,after:receipt.after_slice,entityLabels:{}});
        }
        return outcome;
      });
    } else result=await dispatchVerb(c,command);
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
    worldId:c.w,branchId:c.b,data:{blueprintId,verb,audience,actorSeat:principal,asActorId:q.asActorId,receiptId,headSeq,actingAsOfficeId:office}});
  return {ok:true,output,dryRun,wordedPreview,wordedStep,estimatedCascadeCalls,receiptId,headSeq,
    wordedSummary:wordedPreview,realityId:r,beforeAfterDiff:restricted ? [] : receiptDiff ?? changes(result.beforeAfterDiff)};
}
