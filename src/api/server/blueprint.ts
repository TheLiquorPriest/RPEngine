// API ch. 7 & 12.2, CORE §7.2. Resolve authority once for the UI, host and outside tools.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { openSessionClient, type SessionClient } from "rp-harness";
import { BlueprintBundleSchema, changedFields, blueprintValue as display, blueprintLabel as human, invokeBlueprintVerbOp, readBlueprintMounts, readBlueprintComponents, type BlueprintAudience, type BlueprintBundle,
  type BlueprintSuccess } from "../../blueprints";
import { effective, type Cut } from "../../kernel/cow/read";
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
  }));
}
export function changes(diff:BlueprintSuccess["beforeAfterDiff"]) {
  const key=(k:{entity_id:string;blueprint_id:string;component_id:string})=>JSON.stringify([k.entity_id,k.blueprint_id,k.component_id]);
  const prior=new Map((diff.before.blueprints ?? []).flatMap(item=>
    item.kind==="component" ? [[key(item.key),item.value?.data_jsonb] as const] : []));
  return (diff.after.blueprints ?? []).flatMap(item=>{
    if (item.kind!=="component") return [];
    const {entity_id:entityId,component_id:component}=item.key;
    return fieldRows(entityId,diff.entityLabels[entityId],{[component]:prior.get(key(item.key))},{[component]:item.value?.data_jsonb});
  });
}
export async function pov(c:Context,cut:Cut) {
  if (c.viewer.seatId) return c.viewer.seatId;
  const [row]=await c.sql`select entity_id from (${effective(c.sql,cut)}) e where not deleted and kind='person'
    and state_json#>>'{attributes,pov}'='true' order by entity_id limit 1`;
  return row?.entity_id as string|undefined;
}
function references(input:unknown,ids:Set<string>,actor?:string) {
  if (!input || typeof input!=="object") return;
  for (const [key,v] of Object.entries(input)) {
    if (actor && ["entityId","actorId"].includes(key) && v!==actor) denied();
    if (typeof v==="string" && /(?:entity|actor|place|org|vehicle|item|signer|person|passenger|occupant)Id$/i.test(key)) ids.add(v);
    else if (Array.isArray(v) && /(?:Entity|Actor|Item)Ids$/i.test(key)) {
      for (const id of v) if (typeof id==="string") ids.add(id);
    } else references(v,ids,actor);
  }
}

export async function selectEntities(c:Context,cut:Cut,args:Record<string,unknown>,actor?:string,viewpoint=false) {
  const ids=new Set<string>(actor ? [actor] : []);
  references(args,ids,actor);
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
export const inspections = new Set(["preview_odds","check_authority","read_sky","check_schedule","project_date","lint_loadout"]);
export interface Invocation {
  blueprintId:string; verb:string; args:Record<string,unknown>; audience?:BlueprintAudience;
  dryRun?:boolean; noteForNextTurn?:boolean; expectedHeadSeq?:number; realityId?:string; approvalRequestId?:string;
}
export async function invoke(c:Context,q:Invocation,access:{ audience?:BlueprintAudience; seat?:string; approved?:boolean; expectedPolicy?:string }={}) {
  const {blueprintId,verb}=q;
  const {n,r,cut}=await head(c,q);
  if (q.expectedHeadSeq!=null && q.expectedHeadSeq!==n) conflict();
  const restricted=c.viewer.principalKind==="seat_player" || c.viewer.veilPolicy!=="open";
  const [mount]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfStateSeq:n});
  const spec=mount?.bundle?.verbs.find(v=>v.name===verb);
  if (!spec || !mount.enabled || mount.granularity==="off") missing();
  const audience=spec.audience;
  if ((restricted && audience!=="pov_actor") || access.audience && access.audience!==audience ||
      q.audience && q.audience!==audience || restricted && q.approvalRequestId) denied();
  if (mount.pausedVerbs.includes(verb)) invalid("This action is paused. Resume it in the Workshop before trying again.");
  const policy=mount.verbApprovalPolicies[verb] ?? spec.approvalPolicy;
  if (access.expectedPolicy && access.expectedPolicy!==policy) conflict();
  const args={...q.args};
  const actor=restricted ? c.viewer.seatId ?? denied() : undefined;
  if (audience==="pov_actor") {
    const properties=spec.inputSchema.properties as Record<string,unknown>|undefined;
    for (const field of ["entityId","actorId"]) if (properties && Object.hasOwn(properties,field))
      args[field] ??= actor ?? await pov(c,cut) ?? invalid();
  }
  const entityIds=await selectEntities(c,cut,args,actor,verb==="read_sky" || verb==="check_schedule");
  const actorSeat=access.seat ?? actor ?? "owner";
  let approvalRequestId=q.approvalRequestId;
  if (approvalRequestId && policy!=="owner_confirm") denied();
  if (!q.dryRun && policy==="owner_confirm" && !approvalRequestId) {
    // Reuse the SDK's single pending request. The worker repeats the exact match under the branch lock.
    const match={args,semver:mount.semver,realityId:r,headSeq:n,actorSeat,entityIds};
    const [prior]=await c.sql`select request_id,status from rpe_v5.rpe_pending_external_request
      where world_id=${c.w} and branch_id=${c.b} and source_protocol='blueprint_verb'
        and action_name=${"bp."+blueprintId+"."+verb} and args_preview=${c.sql.json(match as never)}
      order by created_at desc limit 1`;
    if (prior?.status==="approved") approvalRequestId=prior.request_id;
    if (prior?.status==="denied") denied();
  }
  const result=await c.supervisor.dispatch(invokeBlueprintVerbOp,{...ref(c),connectionUrl:c.connectionUrl,blueprintId,verb,args,
    actorSeat,audience,realityId:r,entityIds,expectedHeadSeq:n,noteForNextTurn:q.noteForNextTurn,
    dryRun:!!q.dryRun || inspections.has(verb),approved:!!access.approved,approvalRequestId,pauseOnFault:true},
    {signal:c.signal});
  if (!result.ok) {
    if (result.fault) throw new ApiFault("blueprint_budget_fault",result.fault.plainRemediation,{...result.fault});
    return result;
  }
  const {output,dryRun,wordedPreview,wordedStep,estimatedCascadeCalls,receiptId,headSeq}=result;
  return {ok:true,output,dryRun,wordedPreview,wordedStep,estimatedCascadeCalls,receiptId,headSeq,
    wordedSummary:wordedPreview,realityId:r,beforeAfterDiff:restricted ? [] : changes(result.beforeAfterDiff)};
}
