// CORE §§9, 12, 15.4 and API §§7, 13.2. The fixed invocation and the
// mounted action share one audience, one dry run and one approval identity.
import { arr, bool, int, lit, map, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { ALL_FIRST_PARTY_BLUEPRINTS, FIRST_PARTY_BLUEPRINT_MAP, firstPartyUpgradeAvailable, firstPartyOrder, upgradeFirstParty, executeBlueprintGuestOp, pinnedScope, queryBlueprintRecords, readBlueprintMounts, type BlueprintMount, type ViewerMembrane } from "../../blueprints";
import { sandboxTrial, type BlueprintSuccess } from "../../blueprints/sdk/cascade";
import { declarationsAt } from "../../blueprints/sdk/store";
import { queryRecordsAt } from "../../blueprints/sdk/query";
import { blueprintLabel, changedFields } from "../../blueprints";
import { characterWords } from "./projection";
import { canDelegatePov } from "../../pipeline/seats";
import { poseSchema } from "../../kernel/types";
import { readState } from "../../kernel/cow/read";
import { isInspection, invoke, authorizePovBlueprintVerb, bindPov, changes, dispatchVerb, pov, selectEntities } from "../server/blueprint";
import { ApiFault, branch, conflict, denied, head, id, invalid, label, missing, page, ref, revision, type Context,
  type Route } from "../server/wire";
import { rolledBack, trialSeat, presentation, verbWords, fields, atRevision, change, checked, checkPolicy, inverse, roles, schemaFor, type Args, type Scope, type Write } from "./actions";
import { actorDiff, park, undoPath, withWriteGrant } from "../mcp/approval";

export const active = (c: Context,asOfStateSeq?:number) => readBlueprintMounts(c.sql,{...ref(c),asOfStateSeq})
  .then(ms=>ms.filter(m=>m.enabled && m.bundle && m.granularity!=="off"));

export function verbs(s: Scope, mounts: BlueprintMount[]) {
  const audience = s.role && roles[s.role];
  return mounts.flatMap(m=>m.bundle!.verbs.filter(v=>(!s.role || s.role==="Assistant" || s.role==="Author" || v.audience===audience ||
    v.audience==="pov_actor" && canDelegatePov(s.role)) && !m.pausedVerbs.includes(v.name))
    .map(v=>({m,v,name:m.blueprintId+"."+v.name})));
}

export const describeAsk=obj({blueprintId:id,asOfStateSeq:page.asOfStateSeq});
async function mounted(c:Context,q:Static<typeof describeAsk>) {
  const [mount]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId:q.blueprintId,asOfStateSeq:q.asOfStateSeq});
  if (!mount?.bundle || !mount.enabled || mount.granularity==="off") missing();
  return {...mount,bundle:mount.bundle};
}
export async function describePack(c:Context,q:Static<typeof describeAsk>) {
  const m=await mounted(c,q),{title,description,tables,verbs,v54}=m.bundle;
  return {blueprintId:m.blueprintId,title,semver:m.semver,description,tables:tables ?? [],v54:v54 ?? {},
    verbs:verbs.map(({name,title,description,inputSchema,outputSchema,audience,approvalPolicy,...other})=>({
      id:name,name,title,description,inputSchema,outputSchema,audience,approvalPolicy:m.verbApprovalPolicies[name] ?? approvalPolicy,
      readOnly:isInspection({name,...other}),paused:m.pausedVerbs.includes(name)})),
    verbAuthority:Object.fromEntries(verbs.map(v=>[v.name,{authorityGrant:v.authorityGrant,authorityTargets:v.authorityTargets ?? []}]))};
}
export const invocationFields={...revision,asActorId:opt(id),actingAsOfficeId:opt(id),blueprintId:id,verb:id,args:map(unknown())};
export const invokeAsk=(s:Scope)=>obj({...invocationFields,dryRun:trialSeat(s) ? lit(true) : opt(bool())});
export const queryAsk = obj({blueprintId:id,tableId:id,lens:opt(oneOf(["$povEntityId","gm_steward"])),
  filters:opt(map(union([str(),num(),arr(str())]))),sortBy:opt(oneOf(["recordId","sortText","sortNum"])),
  direction:opt(oneOf(["asc","desc"])),q:opt(str()),limit:opt(int({minimum:1,maximum:50})),
  cursor:opt(str({maxLength:8192})),asOfStateSeq:page.asOfStateSeq,realityId:page.realityId});

export async function records(s: Scope, c: Context, {lens,filters,...q}: Static<typeof queryAsk>) {
  const steward = lens==="gm_steward" || !lens && c.viewer.veilPolicy==="open" && !c.viewer.seatId;
  if (steward && (c.viewer.veilPolicy!=="open" || s.role && roles[s.role]==="pov_actor")) denied();
  const {cut} = await head(c,pinnedScope({...ref(c),...q}));
  const mount=await mounted(c,{blueprintId:q.blueprintId,asOfStateSeq:cut.seq});
  const validTableIds=(mount.bundle.tables ?? []).map(t=>t.tableId);
  if (!validTableIds.includes(q.tableId))
    throw new ApiFault("schema_invalid","Unknown tableId "+q.tableId+". Valid tableIds: "+validTableIds.join(", "),
      {badRequest:true,blueprintId:q.blueprintId,tableId:q.tableId,validTableIds});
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

type VerbCut={expectedHeadSeq?:number;realityId?:string;asActorId?:string;actingAsOfficeId?:string;dryRun?:boolean};

// Project both sides through the same POV record reader used by guest
// cursors. Never serialize receipt keys, foreign identities or hidden rows.
async function visibleChanges(c:Context,h:Awaited<ReturnType<typeof head>>,actor:string,
  diff:BlueprintSuccess["beforeAfterDiff"]) {
  const tables=await declarationsAt(c.sql,h.cut);
  const records=(diff.after.blueprints ?? []).filter(d=>d.kind==="record");
  const groups=Map.groupBy(records,r=>JSON.stringify([r.key.blueprint_id,r.key.table_id]));
  const viewerMembrane:ViewerMembrane={veilState:"down",audiences:["pov_actor"],povEntityId:actor,visibleEntityIds:[actor]};
  // The old head is historical now. A stale head cut would read the new
  // pointer twice and hide every visible change.
  const [previous,next]=await Promise.all([head(c,{realityId:h.r,asOfStateSeq:h.at}),head(c,{realityId:h.r})]);
  const fields:Args[]=[];
  for (const rows of groups.values()) {
    const {blueprint_id:blueprintId,table_id:tableId}=rows[0].key;
    if (!tables.find(t=>t.blueprintId===blueprintId)?.tables.some(t=>t.tableId===tableId && t.pov)) continue;
    for (let i=0;i<rows.length;i+=50) {
      const recordId=rows.slice(i,i+50).map(r=>r.key.record_id);
      const read=async (at:typeof h)=>{
        const page=await queryRecordsAt(c.sql,at.cut,{blueprintId,tableId,viewerMembrane,filters:{recordId},limit:50});
        if (page.nextCursor) invalid("Select fewer records to preview.");
        return new Map(page.items.map(row=>[row.recordId,row.data]));
      };
      const [before,after]=await Promise.all([read(previous),read(next)]);
      for (const key of recordId) {
        for (const row of changedFields({value:before.get(key)},{value:after.get(key)})) {
          if (!row.key || /id(s)?$|seq|receipt|revision|secret|hidden|private|token|digest/i.test(row.key)) continue;
          if (![row.before,row.after].every(x=>x==null || typeof x==="boolean" || typeof x==="number")) continue;
          fields.push({fieldLabel:characterWords(blueprintLabel(row.key),"Change"),before:row.before ?? null,after:row.after ?? null});
        }
      }
    }
  }
  return fields;
}

async function trialVerb(s:Scope,{m,v}:ReturnType<typeof verbs>[number],input:Args,cut:VerbCut) {
  const {context:c,principal,role}=s;
  const restricted=c.viewer.principalKind==="seat_player" || c.viewer.veilPolicy!=="open" || !!c.viewer.seatId;
  if (restricted && (v.audience!=="pov_actor" || cut.asActorId)) denied();
  const h=await head(c,cut);
  if (cut.expectedHeadSeq!=null && cut.expectedHeadSeq!==h.n || s.asOfStateSeq!=null && s.asOfStateSeq!==h.n) conflict();
  const actor=v.audience==="pov_actor" ? cut.asActorId ?? await pov(c,h.cut) ?? denied() : undefined;
  if (cut.asActorId) {
    const person=await readState(c.sql,h.cut,cut.asActorId);
    if (person?.kind!=="person" || person.standing==="retired" || person.attributes?.retired===true) missing();
  }
  const {actingAsOfficeId,...unbound}=input,office=cut.actingAsOfficeId ?? actingAsOfficeId;
  if (office!==undefined && (!actor || typeof office!=="string" || !office ||
      actingAsOfficeId!==undefined && actingAsOfficeId!==office)) denied();
  const args=actor ? bindPov(v,unbound,actor,office as string|undefined) : unbound;
  if (actor) await authorizePovBlueprintVerb(c,h.cut,m.bundle!,v,args,actor,office as string|undefined);
  const blueprintId=m.blueprintId;
  return rolledBack(c,async ctx=>{
    const current=await head(ctx,{realityId:h.r});
    if (current.n!==h.n) conflict();
    const [mounted]=await readBlueprintMounts(ctx.sql,{...ref(ctx),blueprintId,asOfStateSeq:h.n});
    if (!mounted || !Bun.deepEquals(mounted,m)) conflict();
    if (actor) await authorizePovBlueprintVerb(ctx,current.cut,m.bundle!,v,args,actor,office as string|undefined);
    const entityIds=await selectEntities(ctx,current.cut,args,actor);
    const actorSeat=actor && (!restricted || role==="Ensemble") ? "player:"+actor : principal;
    // The SDK's sandbox capability skips the approval queue only within
    // this rollback. Run the full posting, including nested policy checks.
    const result=await dispatchVerb(ctx,{...ref(ctx),blueprintId,verb:v.name,args,entityIds,actorSeat,
      expectedHeadSeq:h.n,realityId:h.r,audience:v.audience,approved:true,[sandboxTrial]:true,
      noteForNextTurn:!!actor,viewerMembrane:actor ?
        {audiences:["pov_actor"],veilState:"down",povEntityId:actor,visibleEntityIds:[actor]} : undefined}).catch((error:unknown)=>{
      // Keep the same QuickJS rejection mapping as the live invocation.
      if (c.signal.aborted || !(error instanceof Error) || error.name!=="Error" || !("rollbackConfirmed" in error) ||
          error.rollbackConfirmed!==true || "code" in error && error.code!=null) throw error;
      const message=error.message.trim().replace(/^Error:(?:\s+|$)/,"");
      if (!message || /^(?:Abort|Range|Type)Error:/.test(message) ||
          /not found$|^Missing |^Branch id already|^Identity already|^Receipt has downstream|^Strike choices no longer match/i.test(message))
        throw error;
      throw new ApiFault("schema_invalid",message);
    });
    if (!result.ok) {
      if (result.fault) throw new ApiFault("blueprint_budget_fault",result.fault.plainRemediation,{...result.fault});
      conflict();
    }
    if (!result.receiptId || result.dryRun) conflict();
    const [receipt]=await ctx.sql`select before_slice,after_slice from rpe_v5.rpe_kernel_receipt
      where world_id=${ctx.w} and branch_id=${ctx.b} and receipt_id=${result.receiptId} limit 1`;
    if (!receipt) conflict();
    const diff={before:receipt.before_slice,after:receipt.after_slice,entityLabels:result.beforeAfterDiff.entityLabels};
    if (restricted) return {dryRun:true,wouldSucceed:true,wordedPreview:characterWords(v.title,"Action"),
      actorDiff:await visibleChanges(ctx,current,actor!,diff)};
    const wordedPreview=verbWords(v.title,result.wordedPreview,args,result.output);
    return {dryRun:true,wouldSucceed:true,headSeq:h.n,realityId:h.r,...presentation({wordedPreview,beforeAfterDiff:changes(diff)}),
      appliedSummary:wordedPreview,hookEffects:result.hookOrder,estimatedCascadeCalls:result.hookCalls,output:result.output};
  });
}

export async function invokeVerb(s: Scope, tool: ReturnType<typeof verbs>[number], args: Args,
  cut: VerbCut = {}, approved = false) {
  const {context:c,principal,role,writePolicy} = s, {m,v,name} = tool;
  const approvalPolicy = m.verbApprovalPolicies[v.name] ?? v.approvalPolicy;
  const previewOnly=isInspection(v) || cut.dryRun===true || writePolicy==="draft_only";
  if (cut.asActorId && (v.audience!=="pov_actor" || !canDelegatePov(role,previewOnly))) denied();
  if (v.audience==="pov_actor" && role && roles[role]!=="pov_actor" && !cut.asActorId && !["Author","Assistant"].includes(role)) denied();
  if (role==="Author" && !previewOnly) denied();
  const access = {seat:principal,role,audience:v.audience,expectedPolicy:approvalPolicy,ownerConfirmed:s.internal && s.approved && role==="Assistant"};
  const ask = {blueprintId:m.blueprintId,verb:v.name,args,...cut};
  if (isInspection(v)) return invoke(c,{...ask,dryRun:true},access);
  checkPolicy(s,ask,"bp."+name);
  if (previewOnly) return trialVerb(s,tool,args,cut);
  const direct=writePolicy==="allow_writes" && approvalPolicy!=="owner_confirm";
  if (approved || direct || s.internal || !writePolicy && approvalPolicy==="auto") {
    if (approved && approvalPolicy==="owner_confirm") denied();
    const call=(ctx:Context)=>invoke(ctx,ask,{...access,approved:approved || direct || s.approved});
    const result=direct && !approved ? await withWriteGrant(s,call) : await call(c);
    if (!result.ok) return result;
    if (!approved && result.receiptId) c.owner?.notifyBranch?.(c.b);
    const display=presentation({wordedPreview:verbWords(v.title,result.wordedPreview,args,result.output),beforeAfterDiff:result.beforeAfterDiff.length ?
      result.beforeAfterDiff : [{field:v.title,before:null,after:args}]});
    return {...result,...display,wordedSummary:display.wordedPreview,
      undo:undoPath(c,result.receiptId,result.headSeq,result.realityId)};
  }
  const preview=await invoke(c,{...ask,dryRun:true},access);
  if (!preview.ok) return preview;
  const wordedPreview=verbWords(v.title,preview.wordedPreview,args,preview.output);
  const proposed={...ask,expectedHeadSeq:preview.headSeq,realityId:preview.realityId};
  const review=presentation({wordedPreview,beforeAfterDiff:preview.beforeAfterDiff.length ?
    preview.beforeAfterDiff : [{field:v.title,before:null,after:args}]});
  if (!writePolicy && approvalPolicy!=="owner_confirm")
    return {...preview,...review,dryRun:true};
  const fields=c.viewer.principalKind==="seat_player" ?
    await actorDiff(c,role==="Ensemble" ? "player:"+c.viewer.seatId : principal,proposed,v) : preview.beforeAfterDiff;
  const display=fields.length ? presentation({wordedPreview,beforeAfterDiff:fields}) : review;
  const pin={actingCharacterId:s.actingCharacterId,expectedHeadSeq:cut.expectedHeadSeq,asActorId:cut.asActorId,actingAsOfficeId:cut.actingAsOfficeId};
  if (approvalPolicy==="owner_confirm") {
    const response=await invoke(c,proposed,access);
    if (!("pending" in response)) return response;
    await c.sql`update rpe_v5.rpe_pending_external_request set presentation=coalesce(presentation,'{}'::jsonb)||
      ${c.sql.json({...display,...pin,approvalPolicy,...s.client && {client:s.client}} as never)}
      where request_id=${response.requestId} and status='pending'`;
    return {...response,status:"pending",...review};
  }
  const row=await park(s,"bp."+name,{args,...pin,headSeq:preview.headSeq,semver:m.semver,
    realityId:preview.realityId,approvalPolicy},display);
  return {requestId:row.request_id,status:row.status,...preview,...review,...row.result};
}

export async function catalog(c:Context) {
  const mounts=await readBlueprintMounts(c.sql,ref(c));
  const all=new Map(mounts.map(m=>[m.blueprintId,m]));
  const ids=new Set([...ALL_FIRST_PARTY_BLUEPRINTS.map(b=>b.id),...all.keys()]);
  return {items:[...ids].map(blueprintId=>{
    const m=all.get(blueprintId),bundle=FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId);
    return {blueprintId,title:bundle?.title ?? m?.bundle?.title,mounted:!!m?.bundle,
      semver:m?.semver ?? null,currentSemver:m?.semver ?? null,latestSemver:bundle?.semver ?? m?.semver,
      upgradeAvailable:firstPartyUpgradeAvailable(m),enabled:m?.enabled ?? false,granularity:m?.granularity ?? "off"};
  })};
}

export function mountWrites(routes:Route[]):Write[] {
  const path=branch+"/blueprints/:bpId/config",config=schemaFor(routes,path,"PATCH");
  return [{
    name:"blueprints.configure_mount",description:"Install a built-in Blueprint or change its settings.",
    schema:fields(config,{blueprintId:id},["bundle","favoritePinned"]),
    async prepare(c,{blueprintId,...args},h) {
      const bpId=String(blueprintId);
      const [m]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId:bpId,asOfStateSeq:h.n});
      const title=m?.bundle?.title ?? FIRST_PARTY_BLUEPRINT_MAP.get(bpId)?.title ?? missing();
      const apply=checked(routes,c,path,atRevision(config,{...(!m ? {enabled:true}:{}),...args},h),"PATCH",{bpId});
      const {bundle,...before}=m ?? {};
      return change((m?"Configure ":"Install ")+title+".","Blueprint settings",m?before:null,args,async()=>{
        const {receiptId,headSeq,semver,enabled,granularity}=await apply();
        return {blueprintId,receiptId,headSeq,semver,enabled,granularity};
      });
    },
  },{
    name:"blueprints.upgrade_first_party_mounts",description:"Upgrade installed built-in Blueprints and their dependencies.",
    schema:obj({...revision,blueprintIds:opt(arr(id,{uniqueItems:true}))}),
    async prepare(c,{blueprintIds},h) {
      const mounts=await readBlueprintMounts(c.sql,{...ref(c),asOfStateSeq:h.n});
      const ids=blueprintIds as string[] | undefined;
      const before=firstPartyOrder(ids ?? mounts.map(m=>m.blueprintId)).flatMap(id=>{
        const m=mounts.find(m=>m.blueprintId===id);
        return m && firstPartyUpgradeAvailable(m)?[{blueprintId:id,title:m.bundle!.title,version:m.semver}]:[];
      });
      return change(before.length?"Upgrade "+before.map(m=>m.title).join(", ")+".":"The selected Blueprints are up to date.",
        "Blueprint versions",before,before.map(m=>({...m,version:FIRST_PARTY_BLUEPRINT_MAP.get(m.blueprintId)!.semver})),async()=>{
          const result=await upgradeFirstParty(c.sql,{...ref(c),blueprintIds:ids,realityId:h.r,actorSeat:"owner",
            expectedHeadSeq:h.n,signal:c.signal},{execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})});
          return {...result,receiptId:result.upgraded.at(-1)?.receiptId};
        });
    },
  }];
}
