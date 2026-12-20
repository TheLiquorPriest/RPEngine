// API ch. 7 & 12.2, CORE §7.2. Resolve authority once for the UI, host and outside tools.
import { invokeBlueprintVerbOp, readBlueprintMounts, readBlueprintComponents, type BlueprintAudience,
  type BlueprintSuccess } from "../../blueprints";
import { effective, type Cut } from "../../kernel/cow/read";
import { ApiFault, denied, head, invalid, missing, ref, conflict, type Context } from "./wire";

export const human = (name:string)=>name.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/[_-]/g," ").replace(/^./,c=>c.toUpperCase());
export function display(value:unknown) {
  return value==null ? "None" : typeof value==="object" ? JSON.stringify(value) : value;
}
export function changes(diff:BlueprintSuccess["beforeAfterDiff"]) {
  return (diff.after.blueprints ?? []).flatMap(item=>{
    if (item.kind!=="component") return [];
    const {entity_id:entityId,component_id:field}=item.key;
    const prior=diff.before.blueprints?.find(d=>d.kind==="component" && d.key.entity_id===entityId &&
      d.key.component_id===field && d.key.blueprint_id===item.key.blueprint_id);
    return [{entityId,label:human(field),field,before:display(prior?.kind==="component" && prior.value?.data_jsonb),
      after:display(item.value?.data_jsonb)}];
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
  const parts=await readBlueprintComponents(sql,{...ref(c),asOfTurnSeq:cut.seq,realityId:cut.realityId,entityIds:[...ids]});
  for (const p of parts) if (["orgs","economy","vehicles","calendar-culture"].includes(p.blueprintId)) references(p.data,ids);
  if (ids.size>200) invalid("Choose a smaller group.");
  return [...ids].sort();
}
export const inspections = new Set(["preview_odds","check_authority","read_sky","check_schedule","project_date","lint_loadout"]);
export interface Invocation {
  blueprintId:string; verb:string; args:Record<string,unknown>; audience?:BlueprintAudience;
  dryRun?:boolean; expectedHeadSeq?:number; realityId?:string; approvalRequestId?:string;
}
export async function invoke(c:Context,q:Invocation,access:{ audience?:BlueprintAudience; seat?:string; approved?:boolean; expectedPolicy?:string }={}) {
  const {blueprintId,verb}=q;
  const {n,r,cut}=await head(c,q);
  if (q.expectedHeadSeq!=null && q.expectedHeadSeq!==n) conflict();
  const restricted=c.viewer.principalKind==="seat_player" || c.viewer.veilPolicy!=="open";
  const [mount]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfTurnSeq:n});
  const spec=mount?.bundle?.verbs.find(v=>v.name===verb);
  if (!spec || !mount.enabled || mount.granularity==="off") missing();
  const audience=spec.audience;
  if ((restricted && audience!=="pov_actor") || access.audience && access.audience!==audience ||
      q.audience && q.audience!==audience || restricted && q.approvalRequestId) denied();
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
    actorSeat,audience,realityId:r,entityIds,expectedHeadSeq:n,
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
