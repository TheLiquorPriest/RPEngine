// CORE §§9, 12, 15.4 and API §§7, 13.2. The fixed invocation and the
// mounted action share one audience, one dry run and one approval identity.
import { arr, int, map, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { pinnedScope, queryBlueprintRecords, readBlueprintMounts, type BlueprintMount, type ViewerMembrane } from "../../blueprints";
import { poseSchema } from "../../kernel/types";
import { readState } from "../../kernel/cow/read";
import { inspections, invoke } from "../server/blueprint";
import { branch, conflict, denied, head, id, invalid, label, missing, page, ref, revision, type Context,
  type Route } from "../server/wire";
import { atRevision, change, checked, checkPolicy, inverse, roles, schemaFor, type Args, type Scope, type Write } from "./actions";
import { actorDiff, park } from "./approval";

export const active = (c: Context) => readBlueprintMounts(c.sql,ref(c))
  .then(ms=>ms.filter(m=>m.enabled && m.bundle && m.granularity!=="off"));

export function verbs(s: Scope, mounts: BlueprintMount[]) {
  const audience = s.role && roles[s.role];
  return mounts.flatMap(m=>m.bundle!.verbs.filter(v=>(!s.role || v.audience===audience) && !m.pausedVerbs.includes(v.name))
    .map(v=>({m,v,name:m.blueprintId+"."+v.name})));
}

export const invokeAsk = obj({...revision,blueprintId:id,verb:id,args:map(unknown())});
export const queryAsk = obj({blueprintId:id,tableId:id,lens:opt(oneOf(["$povEntityId","gm_steward"])),
  filters:opt(map(union([str(),num(),arr(str())]))),sortBy:opt(oneOf(["recordId","sortText","sortNum"])),
  direction:opt(oneOf(["asc","desc"])),q:opt(str()),limit:opt(int({minimum:1,maximum:50})),
  cursor:opt(str({maxLength:8192})),asOfStateSeq:page.asOfStateSeq,realityId:page.realityId});

export async function records(s: Scope, c: Context, {lens,filters,...q}: Static<typeof queryAsk>) {
  const steward = lens==="gm_steward";
  if (steward && (c.viewer.veilPolicy!=="open" || s.role && roles[s.role]!=="gm_steward")) denied();
  const {cut} = await head(c,pinnedScope({...ref(c),...q}));
  const needsPov = !steward || Object.values(filters ?? {}).flat().includes("$povEntityId");
  const actor = c.viewer.seatId ?? (needsPov ? (await c.sql`select active_pov_entity_id
    from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b} limit 1`)[0]?.active_pov_entity_id : undefined);
  if (!steward && !actor) invalid("Choose a point of view in Play first.");
  const viewerMembrane: ViewerMembrane = steward ? {veilState:"open",audiences:["gm_steward"]} :
    {veilState:"down",audiences:["pov_actor"],povEntityId:actor,visibleEntityIds:[actor!]};
  const bind = (value:string) => value==="$povEntityId" ? actor ?? invalid("Choose a point of view first.") : value;
  const bound = filters && Object.fromEntries(Object.entries(filters).map(([field,x])=>
    [field,Array.isArray(x) ? x.map(bind) : typeof x==="string" ? bind(x) : x]));
  return queryBlueprintRecords(c.sql,{...ref(c),...q,asOfStateSeq:cut.seq,filters:bound,viewerMembrane,realityId:cut.realityId});
}

export function atlasLayers(s: Scope, mounts: BlueprintMount[], q: {cursor?:string;limit?:number;q?:string}) {
  const audience = s.role && roles[s.role], limit = q.limit ?? 50;
  type Layer = {layerId:string;tableId:string;label:string;geometryField:string;fogPolicy:string};
  const layers = mounts.flatMap(m=>{
    const bundle = m.bundle! as NonNullable<BlueprintMount["bundle"]> & {mapOverlayProjections?:Layer[]};
    return (bundle.mapOverlayProjections ?? []).flatMap(layer=>{
      const table = bundle.tables?.find(t=>t.tableId===layer.tableId);
      if (!table || audience && table.audiences && !table.audiences.includes(audience)) return [];
      const key = m.blueprintId+":"+layer.layerId;
      return key>(q.cursor ?? "") && (!q.q || layer.label.toLowerCase().includes(q.q.toLowerCase())) ?
        [{...layer,blueprintId:m.blueprintId,key}] : [];
    });
  }).sort((a,b)=>a.key<b.key ? -1 : a.key>b.key ? 1 : 0);
  return {items:layers.slice(0,limit),nextCursor:layers.length>limit ? layers[limit-1].key : null};
}

export function spatialWrites(routes: Route[], mapPins: boolean): Write[] {
  const pins = branch+"/caseboard/pins";
  const writes: Write[] = [{
    name:"blueprints.pin_to_caseboard",description:"Pin an artifact, beat, article, entity or note to a caseboard.",
    schema:schemaFor(routes,pins,"POST",obj({...revision,sourceKind:oneOf(["chronicle_beat","diegetic_artifact",
      "wiki_article","entity","manual","beat","artifact","kernel_entity"]),sourceRef:label,title:label,
      excerptMd:opt(str()),boardId:opt(id),posX:opt(num()),posY:opt(num())})),
    async prepare(c,args,h) {
      const remove = schemaFor(routes,pins+"/:pinId","DELETE");
      return change("Pin "+(args.title ?? args.sourceKind)+" to the caseboard.","Caseboard","No new pin",args,
        checked(routes,c,pins,atRevision(schemaFor(routes,pins,"POST"),args,h),"POST"),
        (result,n)=>result.pinId ? inverse(c,"/caseboard/pins/"+encodeURIComponent(String(result.pinId)),"DELETE",
          atRevision(remove,{},{...h,n})) : undefined);
    },
  }];
  if (mapPins) writes.push({
    name:"blueprints.upsert_map_pin",description:"Place or move an entity token on the Atlas using its world pose in meters.",
    schema:obj({entityId:id,pose:poseSchema,expectedHeadSeq:revision.expectedHeadSeq}),
    async prepare(c,{entityId,pose},h) {
      const entity = await readState(c.sql,h.cut,String(entityId)) ?? missing();
      if ((pose as Args).realityId!==h.r) conflict();
      return change("Place "+entity.canonicalName+" on the map.","Map location",entity.physicalParent,pose,
        checked(routes,c,branch+"/entities/:entityId/pose",{pose,expectedHeadSeq:h.n,realityId:h.r},
          "PUT",{entityId:String(entityId)}));
    },
  });
  return writes;
}

export async function invokeVerb(s: Scope, tool: ReturnType<typeof verbs>[number], args: Args,
  cut: {expectedHeadSeq?:number;realityId?:string} = {}, approved = false) {
  const {context:c,principal,role,writePolicy} = s, {m,v,name} = tool;
  const approvalPolicy = m.verbApprovalPolicies[v.name] ?? v.approvalPolicy;
  const access = {seat:principal,audience:role && roles[role],expectedPolicy:approvalPolicy};
  const ask = {blueprintId:m.blueprintId,verb:v.name,args,expectedHeadSeq:cut.expectedHeadSeq,realityId:cut.realityId};
  if (inspections.has(v.name)) return invoke(c,{...ask,dryRun:true},access);
  checkPolicy(s,args);
  if (approved) {
    if (approvalPolicy==="owner_confirm") denied();
    return invoke(c,ask,{...access,approved:true});
  }
  if (!writePolicy && approvalPolicy==="auto") return invoke(c,ask,access);
  const preview = await invoke(c,{...ask,dryRun:true},access);
  if (!preview.ok) return preview;
  const wordedPreview = preview.wordedPreview || v.title;
  if (writePolicy==="draft_only" || !writePolicy && approvalPolicy!=="owner_confirm")
    return {...preview,dryRun:true,wordedPreview};
  const proposed = {...ask,expectedHeadSeq:preview.headSeq,realityId:preview.realityId};
  const fields = c.viewer.principalKind==="seat_player" ?
    await actorDiff(c,principal,proposed,v.inputSchema.properties) : preview.beforeAfterDiff;
  const display = {wordedPreview,beforeAfterDiff:fields.length ? fields :
    [{field:v.title,before:"Revision "+preview.headSeq,after:args}]};
  if (approvalPolicy==="owner_confirm") {
    // The SDK requires its own exact args_preview and request ID under
    // the branch lock. Never create a second request for the same action.
    const response = await invoke(c,proposed,access);
    if (!("pending" in response)) return response;
    await c.sql`update rpe_v5.rpe_pending_external_request set presentation=
      ${c.sql.json({...display,...s.client && {client:s.client}} as never)}
      where request_id=${response.requestId} and status='pending'`;
    return {...response,status:"pending",wordedPreview};
  }
  const row = await park(s,"bp."+name,{args,headSeq:preview.headSeq,semver:m.semver,
    realityId:preview.realityId,approvalPolicy},display);
  return {requestId:row.request_id,status:row.status,...preview,...row.result};
}
