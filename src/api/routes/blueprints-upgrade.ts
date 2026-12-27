// API §§2, 7, 11.10. Keep authorization at the edge and all writes on the owning operation's plane.
import { lstat, opendir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { arr, bool, compile, int, map, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { blueprintGranularitySchema,ruleBindingPolicySchema } from "../../kernel/types";
import { readMigrationReport, importLorebooksToWiki, crystallizeLegacyMinds } from "../../kernel";
import { ALL_FIRST_PARTY_BLUEPRINTS, FIRST_PARTY_BLUEPRINT_MAP, STARTER_WORLD_MANIFESTS,
  blueprintLabel as human, blueprintValue as display, BlueprintAudienceSchema, BlueprintBundleSchema, BlueprintEventSchema, ViewSpecDocumentSchema, ViewSpecV3DocumentSchema,
  VIEW_SPEC_V2_HOST_SLOTS, queryRecordsAt,hydrateViewSpecV2, readOnlyView, pinnedScope, configureBlueprint,
  type ViewerMembrane, type ViewSpecV2HostSlot, approvalPolicySchema, bindHostSlotViewSpecs, readBlueprintMounts, readBlueprintArchetypes,
  mountBlueprintOp, mountFirstPartyOp, firstPartyUpgradeAvailable, firstPartyOrder, upgradeFirstParty, mountFirstParty,
  executeBlueprintGuestOp, validateBlueprintOp, blueprintSandboxOp, previewBlueprintEvolutionOp,
  commitBlueprintEvolutionOp, draftBlueprintChangeOp, seedBlueprintFromFrictionOp, type BlueprintBundle, type BlueprintMount,
  type BlueprintConfig, type PackStudioBindings } from "../../blueprints";
import { resolveWorkspaceTitles } from "../../pipeline/blueprints";
import { declarationsAt } from "../../blueprints/sdk/store";
import { overlayPage } from "../../blueprints/sdk/overlays";
import { VIEWS_V3_BY_BLUEPRINT } from "../../blueprints/packs/views-v3-registry";
import { blueprintRows } from "../../kernel/cow/projections";
import type { Cut } from "../../kernel/cow/read";
import { scope } from "../server/template";
import { advance, lineage, requireOwner } from "../../wiki/search/scope";
import { bareSecret, revisions, writeArticle, type Article } from "../../wiki/compiler/articles";
import { visibleEntities, playContext } from "./perception";
import { collectionView, reviewCounts, saveCollection } from "../../wiki/modules";
import { branch, denied, empty, head, id, invalid, label, missing, page, ref, revision, route, slice, world,
  type Context, type Route, conflict, ApiFault } from "../server/wire";
import { architectProposal, fieldRows, invoke, changes, heldOffices, bindPov, pov } from "../server/blueprint";

const collection = branch+"/blueprints", bp = collection+"/:bpId";
// CORE §15.4.1. Supply missing display metadata for existing mounts without
// replacing their actual panels, permissions, verbs or versioned source.
const showcases=new Map(Object.entries(VIEWS_V3_BY_BLUEPRINT).map(([id,views])=>
  [id,views.find(v=>v.hostSlot==="world.systems.workspace")]));
function workspaceIdentity(id:string,source:{workspaceAppId?:string;suiteId?:string}) {
  const view=showcases.get(id);
  return {workspaceAppId:source.workspaceAppId ?? view?.workspaceAppId,suiteId:source.suiteId ?? view?.suiteId};
}
const options = (c:Context)=>({signal:c.signal,actorKey:c.b});
async function request(c:Context,q:{expectedHeadSeq?:number;realityId?:string}) {
  const h=await head(c,q);
  if (q.expectedHeadSeq!=null && h.n!==q.expectedHeadSeq) conflict();
  return {...ref(c),connectionUrl:c.connectionUrl,realityId:h.r,expectedHeadSeq:h.n,actorSeat:c.viewer.seatId ?? "owner"};
}
function card(b:BlueprintBundle,m?:BlueprintMount,archetypes=b.archetypes,favoritePinned=false) {
  const pausedHooks=m?.pausedHooks ?? [],pausedVerbs=m?.pausedVerbs ?? [];
  const approvalPolicy=Object.fromEntries(b.verbs.map(v=>[v.name,m?.verbApprovalPolicies[v.name] ?? v.approvalPolicy]));
  return {blueprintId:b.id,semver:b.semver,title:b.title,summary:b.description,description:b.description,
    upgradeAvailable:firstPartyUpgradeAvailable(m),latestSemver:FIRST_PARTY_BLUEPRINT_MAP.get(b.id)?.semver ?? b.semver,
    ...workspaceIdentity(b.id,b),mapOverlayProjections:b.mapOverlayProjections,v54:b.v54,
    favoritePinned,dependencies:b.dependencies,extendsWorkspace:b.extendsWorkspace,source:JSON.stringify(b),mounted:!!m?.bundle,enabled:m?.enabled ?? false,
    granularity:m?.granularity ?? b.defaultGranularity,ruleBindingPolicy:m?.ruleBindingPolicy ?? b.defaultRuleBindingPolicy,
    approvalPolicy,verbApprovalPolicies:approvalPolicy,pausedHooks,pausedVerbs,hookHealth:pausedHooks.length ? "paused" : "healthy",
    clauses:b.verbs.map(v=>v.description),viewSpecs:[...b.viewSpecs.filter(p=>p.partialAudienceStrip),
      ...[...new Set(b.viewSpecs.filter(p=>!p.partialAudienceStrip).map(p=>p.hostSlot))].map(hostSlot=>({
        hostSlot,nodes:b.viewSpecs.filter(p=>!p.partialAudienceStrip && p.hostSlot===hostSlot).flatMap(p=>p.nodes),
      }))],
    hooks:b.hooks.map(h=>({id:h.hookId,label:human(h.hookId),paused:pausedHooks.includes(h.hookId)})),
    verbs:b.verbs.map(v=>({verb:v.name,label:v.title,audience:v.audience,approvalPolicy:approvalPolicy[v.name],paused:pausedVerbs.includes(v.name)})),
    bestiary:archetypes.map(a=>({title:a.label,summary:human(a.entityKind),archetypeId:a.archetypeId,
      traits:Object.entries(a.defaultComponents).map(([key,value])=>({label:human(key),value:display(value)}))}))};
}
const config=obj({...revision,favoritePinned:opt(bool()),granularity:opt(blueprintGranularitySchema),ruleBindingPolicy:opt(ruleBindingPolicySchema),
  approvalPolicy:opt(map(approvalPolicySchema)),verbApprovalPolicies:opt(map(approvalPolicySchema)),
  bundle:opt(BlueprintBundleSchema),enabled:opt(bool()),pausedHooks:opt(arr(id)),pausedVerbs:opt(arr(id)),
  hook:opt(obj({hookOrVerb:id,paused:bool()}))});
const forgeView=union([ViewSpecV3DocumentSchema,ViewSpecDocumentSchema]);
const draft=obj({blueprintId:id,semver:label,source:str(),description:opt(str()),viewSpecs:arr(forgeView)});
const forgeFields={...revision,branchId:opt(id),bundle:opt(BlueprintBundleSchema),draft:opt(draft),
  blueprintId:opt(id),semver:opt(label),source:opt(str()),description:opt(str()),viewSpecs:opt(arr(forgeView))};
const evolution=obj({...forgeFields,oldVersion:opt(label),entityOverrides:opt(map(map(unknown()))),
  overrides:opt(arr(obj({entityId:id,field:id,value:unknown()})))});
const sandboxFields={...forgeFields,entityIds:opt(arr(id)),clockAdvanceMs:opt(num({minimum:0})),
  invocations:opt(arr(obj({tick:int({minimum:1}),verb:id,args:map(unknown())}))),
  ticks:union([int({minimum:1,maximum:200}),arr(obj({clockAdvanceMs:opt(num({minimum:0})),events:opt(arr(BlueprintEventSchema)),
    verbs:opt(arr(obj({blueprintId:id,verb:id,args:unknown(),audience:BlueprintAudienceSchema,entityIds:opt(arr(id))})))}),{minItems:1,maxItems:200})])};
const sandbox=obj(sandboxFields);
const preview=obj({...sandboxFields,ticks:opt(sandboxFields.ticks),previewPosture:oneOf(["player","showrunner","workshop"]),
  verb:opt(id),args:opt(map(unknown()))});
const triage=obj({worldId:id,branchId:id,expectedHeadSeq:revision.expectedHeadSeq,
  assignments:arr(obj({collectionId:label,epistemicTier:oneOf(["objective_truth","meta_secret","shared_belief"])}),{minItems:1})});
const valid=compile(BlueprintBundleSchema);
function unpack(q:Static<typeof evolution>,bpId?:string) {
  const d=q.draft ?? q;
  let b=q.bundle;
  if (!b && d.source) {
    try { b=JSON.parse(d.source); } catch { invalid("Check the rule source."); }
    if (!b || !valid.check(b) || b.id!==d.blueprintId || !d.semver) invalid();
    const prior=b.viewSpecs;
    b={...b,semver:d.semver,description:d.description || b.description,viewSpecs:d.viewSpecs?.flatMap<BlueprintBundle["viewSpecs"][number]>(doc=>{
      if ("audiences" in doc) return [doc];
      const specs=prior.filter(p=>!p.partialAudienceStrip && p.hostSlot===doc.hostSlot);
      if (!specs.length) return [{specId:doc.hostSlot.replaceAll(".","-"),title:b!.title,
        audiences:doc.hostSlot==="play.pov.folio" ? ["pov_actor" as const] : ["gm_steward" as const],...doc}];
      let offset=0;
      return specs.map((spec,i)=>{
        const start=offset;
        offset+=spec.nodes.length;
        return {...spec,nodes:doc.nodes.slice(start,i===specs.length-1 ? undefined : offset)};
      });
    }) ?? prior};
  }
  if (!b || bpId && b.id!==bpId) invalid();
  return b;
}

// An attachment is selected by its book ID, never a path from the browser.
// Keep the report metadata-only and defer large JSON bodies to the importer.
type Attachment={id:string;title:string;data?:unknown;file?:string};
async function attachedBooks(c:Context) {
  const books=new Map<string,Attachment>();
  const absent=(e:unknown)=>["ENOENT","ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");
  async function scan(folder:string) {
    const dir=join(c.owner!.dataDir,folder);
    const files:string[]=[];
    try {
      if (!(await lstat(dir)).isDirectory()) return [];
      let visited=0;
      for await (const entry of await opendir(dir)) {
        c.signal.throwIfAborted();
        if (entry.isFile() && /\.json$/i.test(entry.name)) files.push(entry.name);
        if (++visited===200) break;
      }
    } catch (error) { if (!absent(error)) throw error; }
    async function load(name:string):Promise<Attachment[]> {
      const file=join(dir,name),fallback=name.slice(0,-5);
      try {
        const stat=await lstat(file);
        if (!stat.isFile() || stat.size>importLorebooksToWiki.maxInputBytes) return [];
        if (stat.size>65536) return [{id:folder+":"+name,title:human(fallback),file}];
        const raw=JSON.parse(await readFile(file,{encoding:"utf8",signal:c.signal}));
        return (Array.isArray(raw) ? raw : [raw]).slice(0,200).flatMap(item=>{
          const book=item?.world_book ?? item;
          if (!book?.entries || typeof book.entries!=="object") return [];
          const id=String(book.id ?? book.name ?? fallback);
          const title=String(book.name ?? book.title ?? human(fallback));
          if (!id.trim() || id.length>512 || !title.trim()) return [];
          return [{id,title,data:{...book,id}}];
        });
      } catch (error) {
        if (error instanceof SyntaxError || absent(error)) return [];
        throw error;
      }
    }
    const result:Attachment[]=[];
    files.sort();
    for (let i=0;i<files.length && result.length<200;i+=4) {
      result.push(...(await Promise.all(files.slice(i,i+4).map(load))).flat());
    }
    return result;
  }
  for (const book of (await Promise.all(["lorebooks","world-books"].map(scan))).flat()) {
    if (!books.has(book.id) && books.size<200) books.set(book.id,book);
  }
  return books;
}


// UX §6.6. Favorites are branch display preferences, independent of rule source,
// archived turns and amendments. Read them alongside the projected panel names.
const favoriteKey = (bp:string) => "ui.worldSystems.favorite."+bp;
async function favorites(c:Context,ids:string[]) {
  const rows=await c.sql`select key from rpe_v5.rpe_system_setting
    where scope='branch' and world_id=${c.w} and branch_id=${c.b}
      and key=any(${ids.map(favoriteKey)}::text[]) and value='true'::jsonb limit ${ids.length}`;
  return new Set(rows.map(row=>String(row.key)));
}
const restricted=(c:Context)=>c.viewer.principalKind!=="owner" || c.viewer.veilPolicy!=="open" || !!c.viewer.seatId;
function membrane(c:Context,entityId?:string):ViewerMembrane {
  return restricted(c) ? {veilState:"down",audiences:["pov_actor"],povEntityId:entityId,visibleEntityIds:entityId ? [entityId] : []}
    : {veilState:"open",audiences:["pov_actor","gm_steward","author_horizon","workshop_architect"],povEntityId:entityId};
}
type Summary={suiteId?:string;workspaceAppId?:string;blueprintId:string;specId:string;title:string;slot:ViewSpecV2HostSlot;
  quickDockTile?:PackStudioBindings["quickDockTile"];
  archetype?:string;favoritePinned:boolean;extension:boolean;named:boolean;target?:string;
  readOnlyMode?:"strip_with_fallback"|"omit_panel";readOnlyCopy?:string};
async function viewEntity(c:Context,cut:Cut,requested?:string) {
  if (!restricted(c)) return requested ?? await pov(c,cut);
  const actor=await pov(c,cut);
  if (!actor || requested && requested!==actor) denied();
  return actor;
}
async function panels(c:Context,cut:Cut,viewer:ViewerMembrane,specId?:string,blueprintId?:string) {
  const {sql}=c;
  const audience=viewer.audiences;
  // Never transfer guest code, full bundles or panel bodies for rail discovery.
  type Override={blueprintId:string;studioBindings:Pick<PackStudioBindings,"workspaceTitleOverride">};
  const [{rows,overrides}]=await sql<{rows:Summary[];overrides:Override[]|null}[]>`with mounts as materialized (
    select blueprint_id,m.bundle_jsonb->>'suiteId' suite,m.bundle_jsonb->>'workspaceAppId' app,
      m.bundle_jsonb->'v54'->'studioBindings' studio,p."viewSpecs" specs,p."extendsWorkspace" ext
    from (${blueprintRows(sql,cut,"mount",{blueprintId})}) m
    cross join lateral jsonb_to_record(m.bundle_jsonb) p("viewSpecs" jsonb,"extendsWorkspace" jsonb)
    where enabled and granularity<>'off' and bundle_jsonb is not null
  ), visible as (
    select m.suite as "suiteId",m.app as "workspaceAppId",m.blueprint_id as "blueprintId",v->>'specId' as "specId",v->>'hostSlot' as slot,
    v->>'title' as title,v#>>'{workspace,archetype}' as archetype,v ? 'queries' as named,
    coalesce(v#>>'{extendsWorkspace,target}',m.ext->>'target') as target,coalesce(s.value='true'::jsonb,false) as "favoritePinned",
    ${specId ? sql`v->>'readOnlyMode' as "readOnlyMode",v->>'readOnlyCopy' as "readOnlyCopy",` :
      sql`m.studio->'quickDockTile' as "quickDockTile",`}
    case when v ? 'partialAudienceStrip' then v ? 'extendsWorkspace' and v#>>'{extendsWorkspace,target}'<>'kernel:atlas'
    else (m.ext is not null and (not starts_with(m.ext->>'target','kernel:') or exists (
      select from jsonb_array_elements(coalesce(m.ext->'subTabs','[]') || coalesce(m.ext->'detailSections','[]')) t
      where t->>'specId'=v->>'specId'))) end as extension
    from mounts m cross join lateral jsonb_array_elements(m.specs) with ordinality a(v,i)
    left join rpe_v5.rpe_system_setting s on s.scope='branch' and s.world_id=${c.w} and s.branch_id=${c.b}
      and s.key=${favoriteKey("")}||m.blueprint_id
    left join rpe_v5.rpe_system_setting preset on preset.scope='branch' and preset.world_id=${c.w}
      and preset.branch_id=${c.b} and preset.key='starter.preset'
    where v->'audiences' ?| ${[...audience]}::text[]
      ${viewer.veilState==="down" ? sql`and v->>'hostSlot'<>'gm.desk.panel'` : sql``}
      ${specId ? sql`and v->>'specId'=${specId}` : sql``}
    order by "favoritePinned" desc,array_position(array(select jsonb_array_elements_text(preset.value->'recommendedStarterWorkspaceOrder')),m.app),m.blueprint_id,i limit ${specId ? 2 : 201}
  ) select coalesce(jsonb_agg(v),'[]') as rows,${specId ? sql`null` : sql`(
    select jsonb_agg(o) from (select blueprint_id as "blueprintId",
      jsonb_build_object('workspaceTitleOverride',studio->'workspaceTitleOverride') as "studioBindings"
      from mounts where studio ? 'workspaceTitleOverride' limit 201) o)`} as overrides from visible v limit 1`;
  if (overrides && overrides.length>200) invalid("Choose fewer active Blueprints.");
  return {rows:rows.map(row=>({...row,...workspaceIdentity(row.blueprintId,row)})),titles:resolveWorkspaceTitles(overrides ?? [])};
}

async function manifest(c:Context,q:Static<typeof manifestAsk>) {
  const h=await head(c,q),{cut}=h,{sql}=c,s=scope(c,h);
  const viewer=membrane(c,restricted(c) ? await viewEntity(c,cut) : undefined);
  const [{rows,titles},counts]=await Promise.all([panels(c,cut,viewer),!restricted(c) ?
    sql`with ${lineage(sql,s,requireOwner(s),h.at)}
      select coalesce(sum(n),0)::int n from (${reviewCounts(sql,s)}) reviewed` : undefined]);
  const slot="world.systems.workspace";
  type Rail=Pick<Summary,"blueprintId"|"title"|"specId"|"archetype"|"favoritePinned"|"suiteId"|"workspaceAppId"> &
    {specIds:string[];specs:{specId:string;title:string}[];extensions?:string[];
      quickDockTile?:{coreRoute?:string;order:number;title:string}};
  const rail=new Map<string,Rail>();
  const hostSlotSpecs:Record<string,{specId:string;blueprintId?:string}[]>=
    Object.fromEntries(VIEW_SPEC_V2_HOST_SLOTS.map(key=>[key,[]]));
  if (rows.length>200) invalid("Choose fewer active panels.");
  const seen=new Set<string>(),duplicate=new Set<string>();
  const contributors=new Map<string,Set<string>>();
  const roots=rows.filter(r=>r.slot===slot && !r.extension);
  const hosts=new Set(roots.flatMap(r=>[r.blueprintId+":"+r.specId,r.workspaceAppId+":"+r.specId]));
  const owners=new Set(roots.map(r=>r.blueprintId));
  for (const r of rows) {
    if (seen.has(r.specId)) duplicate.add(r.specId);
    seen.add(r.specId);
    if (r.target && r.extension && r.slot===slot) {
      // Without a visible host, keep independent panels reachable. This also
      // covers the existing wardrobe whose only panels join kernel inventory.
      if (r.workspaceAppId && !hosts.has(r.target) && (!r.target.startsWith("kernel:") || !owners.has(r.blueprintId))) {
        r.extension=false;
        continue;
      }
      const id=r.target.split(":")[0];
      if (!contributors.has(id)) contributors.set(id,new Set());
      contributors.get(id)!.add(r.blueprintId);
    }
  }
  // The SDK bounds active panels. More verbose workshop titles can still
  // outgrow the rail packet. Continue by stable panel key at the same cut.
  const key=(r:Summary)=>JSON.stringify([r.blueprintId,r.specId]);
  const start=q.cursor ? rows.findIndex(r=>key(r)===q.cursor)+1 : 0;
  if (q.cursor && !start) invalid("Refresh the list of views.");
  const clocks={asOfStateSeq:cut.seq,asOfTurnSeq:cut.asOfTurnSeq,realityId:cut.realityId};
  const allTitles=Object.fromEntries(titles);
  let workspaceTitles:Record<string,string>=allTitles;
  const result=(nextCursor?:string)=>({...clocks,...counts && {needsPublicReviewCount:Number(counts[0].n)},
    worldSystemsRail:[...rail.values()],workspaceTitles,hostSlotSpecs,nextCursor});
  const bytes=(v:unknown)=>Buffer.byteLength(JSON.stringify(v));
  let used=bytes(result())+24;
  let lastKey:string|undefined;
  for (let i=start;i<rows.length;i++) {
    const {slot:keyName,blueprintId,specId,title,archetype,favoritePinned,extension,quickDockTile:tile}=rows[i];
    if (keyName===slot && extension) continue;
    const summary={specId,...(duplicate.has(specId) && {blueprintId})};
    const workspaceAppId=rows[i].workspaceAppId ?? tile?.workspaceAppId ?? (tile ? blueprintId : undefined);
    const override=workspaceAppId && titles.get(workspaceAppId);
    const old=rail.get(blueprintId),guests=new Set([...contributors.get(blueprintId) ?? [],...contributors.get(rows[i].workspaceAppId ?? "") ?? []]);
    const item=keyName!==slot ? undefined : old ?
      {...old,specIds:[...old.specIds,specId],specs:[...old.specs,{specId,title}]} :
      {blueprintId,suiteId:rows[i].suiteId,workspaceAppId,specId,title,specIds:[specId],specs:[{specId,title}],archetype,favoritePinned,
        ...tile && {quickDockTile:{coreRoute:tile.coreRoute,order:tile.order,title:titles.get(tile.workspaceAppId ?? workspaceAppId!) ?? tile.title}},
        ...(guests.size>0 && {extensions:[...guests]})};
    // Normally send all titles. If they crowd out the first record, include
    // just the resolved titles for each rail page at the same cut.
    const rowSize=bytes(summary)+1+(item ? bytes(item)-(old ? bytes(old) : 0)+1 : 0);
    if (!lastKey && workspaceTitles===allTitles && used+rowSize+bytes(key(rows[i]))>=3072) {
      workspaceTitles=Object.create(null);
      used=bytes(result())+24;
    }
    const addition=item && workspaceAppId && override && !Object.hasOwn(workspaceTitles,workspaceAppId) ?
      {[workspaceAppId]:override} : undefined;
    const size=rowSize+(addition ? bytes(addition) : 0);
    if (used+size+bytes(key(rows[i]))>=3072) {
      if (!lastKey) invalid("Shorten this view’s title in Blueprint Forge.");
      return result(lastKey);
    }
    if (addition) Object.assign(workspaceTitles,addition);
    if (item) rail.set(blueprintId,item);
    hostSlotSpecs[keyName].push(summary);
    lastKey=key(rows[i]);
    used+=size;
  }
  if (bytes(result())>=3072) invalid("Shorten the workspace titles in Blueprint Forge.");
  return result();
}
const manifestAsk=obj({cursor:page.cursor,asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq,realityId:page.realityId});
const filterSchema=map(union([str(),num(),arr(str(),{maxItems:50})]));
const validFilters=compile(filterSchema);
const viewAsk=obj({...page,currencyAccountId:opt(label),overlayLayer:opt(label),overlayCursor:opt(str()),scope:opt(oneOf(["mine","world"])),actingAsOfficeId:opt(id),recordCursor:opt(str()),queryId:opt(id),cursor:opt(str({maxLength:8192})),entityId:opt(id),blueprintId:opt(id),selectedId:opt(label),
  q:opt(str({maxLength:512})),filters:opt(union([str({maxLength:8192}),filterSchema])),
  readOnlyCompanion:opt(union([bool(),oneOf(["true","false"]) ]))});
async function hydrate(c:Context,q:Static<typeof viewAsk>,specId:string) {
  if ((q.limit ?? 50)>50) invalid("Choose up to fifty records.");
  let filters=q.filters;
  if (typeof filters==="string") {
    try {
      const value:unknown=JSON.parse(filters);
      if (!validFilters.check(value)) invalid();
      filters=value;
    } catch { invalid("Check the column filters."); }
  }
  let pinned;
  try { pinned=pinnedScope({...ref(c),...q}); } catch { invalid("Check the page reference."); }
  const {cut}=await head(c,pinned);
  const target=await viewEntity(c,cut,q.entityId);
  if (q.scope==="world" && restricted(c)) denied();
  const personal=q.scope!=="world" && !!target;
  const viewerMembrane=membrane(c,target);
  const offices=target ? (await heldOffices(c,cut,target)).map(o=>{
    const kind=(g:typeof o.authorityGrants[number])=>typeof g==="string" ? g : g.kind;
    const valid=new Set(o.relationGrants.map(kind));
    return {id:o.officeId,label:o.title,collectiveEntityId:o.collectiveEntityId,grants:o.authorityGrants.map(kind).filter(g=>valid.has(g))};
  }) : [];
  const acting=q.actingAsOfficeId && offices.find(o=>o.id===q.actingAsOfficeId);
  if (q.actingAsOfficeId && !acting) denied();
  const context={povEntityId:target,offices,wholeWorld:!personal,actingAsOfficeId:q.actingAsOfficeId};
  const {rows:[match,other]}=await panels(c,cut,viewerMembrane,specId,q.blueprintId);
  if (!match) missing();
  if (other) invalid("Select the Blueprint for this view.");
  if (q.currencyAccountId) {
    const matches=(await declarationsAt(c.sql,cut)).flatMap(m=>m.v54?.actorBriefProjectors?.flatMap(p=>
      p.slot==="spendable_cash" && m.tables.some(t=>t.tableId===p.tableId && t.fields.includes("currency") && t.fields.includes("minorUnits") &&
        (t.pov || !restricted(c))) ? [{blueprintId:m.blueprintId,tableId:p.tableId}] : []) ?? []);
    const source=matches.find(m=>m.blueprintId===match.blueprintId) ?? (matches.length===1 ? matches[0] : missing());
    const page=await queryRecordsAt(c.sql,cut,{...source,filters:{recordId:q.currencyAccountId},limit:1,viewerMembrane});
    const data=page.items[0]?.data as {currency?:string;minorUnits?:number}|undefined;
    if (!data?.currency || !Number.isInteger(data.minorUnits)) missing();
    return {currency:data.currency,minorUnits:data.minorUnits,asOfStateSeq:cut.seq};
  }
  if (q.overlayLayer) {
    try {
      const overlay=await overlayPage(c.sql,cut,viewerMembrane,q.overlayLayer,q.overlayCursor,q.q);
      return {...overlay,asOfStateSeq:cut.seq,realityId:cut.realityId};
    } catch (e) {if (e instanceof RangeError) missing();throw e;}
  }
  const readOnlyCompanion=q.readOnlyCompanion===true || q.readOnlyCompanion==="true";
  const base={...ref(c),blueprintId:match.blueprintId,hostSlot:match.slot,asOfStateSeq:cut.seq,
    realityId:cut.realityId,viewerMembrane,readOnlyCompanion};
  const omitted={spec:null,asOfStateSeq:cut.seq,asOfTurnSeq:cut.asOfTurnSeq,realityId:cut.realityId,omitted:true};
  if (readOnlyCompanion && match.readOnlyMode==="omit_panel") return omitted;
  if (!match.named) {
    const bound=await bindHostSlotViewSpecs(c.sql,{...base,entityId:target});
    const panel=bound.find(p=>p.specId===specId);
    if (!panel?.nodes.length) return omitted;
    const spec={specId,title:panel.title,hostSlot:match.slot,nodes:panel.nodes,
      ...(match.readOnlyMode && {readOnlyMode:match.readOnlyMode}),...(match.readOnlyCopy && {readOnlyCopy:match.readOnlyCopy})};
    const projected=readOnlyCompanion ? readOnlyView(spec) : spec;
    if (!projected) return omitted;
    return {...context,...workspaceIdentity(match.blueprintId,match),spec:projected,blueprintId:match.blueprintId,asOfStateSeq:cut.seq,asOfTurnSeq:cut.asOfTurnSeq,
      realityId:cut.realityId,items:[{...panel,nodes:projected.nodes}],nextCursor:null};
  }
  try {
    const result=await hydrateViewSpecV2(c.sql,{...base,activeOfficeId:q.actingAsOfficeId,wholeWorld:!personal,portfolioId:acting ? acting.collectiveEntityId : target,specId,cursor:q.cursor,limit:q.limit,q:q.q,filters,
      selectedId:q.selectedId ?? (match.slot==="world.systems.workspace" ? undefined : target)});
    if (!result) return omitted;
    return {...result,...context,workspaceAppId:match.workspaceAppId,suiteId:match.suiteId,blueprintId:match.blueprintId,asOfTurnSeq:cut.asOfTurnSeq};
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError)
      invalid("Check the selected view, filters and page.");
    throw error;
  }
}


async function trial(c:Context,q:Static<typeof preview>|Static<typeof sandbox>) {
  const blueprintId=c.params.bpId,ask=await request(c,q);
  const previewPosture="previewPosture" in q ? q.previewPosture : undefined;
  const bundle=q.bundle || q.draft || q.source ? unpack(q,blueprintId) : undefined;
  const [mount]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfStateSeq:ask.expectedHeadSeq});
  const b=bundle ?? mount?.bundle ?? FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId) ?? missing();
  const count=q.ticks ?? 1;
  const invocations="verb" in q && q.verb ? [{verb:q.verb,args:q.args ?? {},tick:1}] : q.invocations;
  if ("args" in q && q.args && !q.verb || "verb" in q && q.verb && q.invocations ||
    invocations && (typeof count!=="number" || invocations.some(v=>v.tick>count))) invalid();
  const ticks=typeof count==="number" ? Array.from({length:count},(_,i)=>({
    clockAdvanceMs:q.clockAdvanceMs,verbs:invocations?.filter(v=>v.tick===i+1).map(({verb,args})=>({
      verb,args,blueprintId,audience:b.verbs.find(v=>v.name===verb)?.audience ?? invalid(),
    })),
  })) : count;
  let entityIds=q.entityIds;
  if (previewPosture) {
    const player=previewPosture==="player";
    const actor=player ? await pov(c,(await head(c,{asOfStateSeq:ask.expectedHeadSeq})).cut) : undefined;
    if (player) {
      if (!actor) invalid("Choose a character before previewing as a player.");
      ask.actorSeat=actor;
      if (entityIds?.some(id=>id!==actor)) denied();
      entityIds=[actor];
    }
    for (const tick of ticks) {
      if (player && "events" in tick && tick.events?.length) denied();
      for (const v of tick.verbs ?? []) {
        const rule=b.verbs.find(rule=>rule.name===v.verb);
        if (v.blueprintId!==blueprintId || !rule || v.audience!==rule.audience) invalid();
        if (player && (v.audience!=="pov_actor" || "entityIds" in v && v.entityIds?.some(id=>id!==actor)) ||
          previewPosture==="showrunner" && v.audience==="workshop_architect") denied();
        if (player && actor && v.args && typeof v.args==="object")
          v.args=bindPov(rule,v.args as Record<string,unknown>,actor);
      }
    }
  }
  const result=await c.supervisor.dispatch(blueprintSandboxOp,{...ask,bundle:bundle ?? (mount?.bundle ? undefined : b),ticks,entityIds},options(c));
  if (result.fault) throw new ApiFault("blueprint_budget_fault",result.fault.plainRemediation,{...result.fault});
  return {...result,previewPosture,outcomes:result.ticks.flatMap((t,i)=>t.outcomes.map(o=>({tick:i+1,summary:o.wordedPreview}))),
    beforeAfterDiff:result.ticks.flatMap(t=>t.entityDiffs.flatMap(changes))};
}

// API §11.8. One branch admission and one revision for the entire selection.
// Let the Wiki own receipt, activation, secret twins, links and search ACLs.
async function assignBooks(c:Context,q:Static<typeof triage>) {
  const tiers=new Map(q.assignments.map(a=>[a.collectionId,a.epistemicTier]));
  if (tiers.size!==q.assignments.length) invalid("Choose one category per book.");
  const ids=[...tiers.keys()];
  const h=await head(c,{}),s=scope(c,h),viewer=requireOwner(s);
  return c.sql.begin(async tx=>{
    const at=await advance(tx,s,{expectedHeadSeq:q.expectedHeadSeq ?? h.n,worldClockMs:h.clock});
    const books=await tx`with ${lineage(tx,s,viewer,h.n)}
      select collection_id,title,enabled,activation_rule->>'triage_status' status from (${collectionView(tx,s)}) b
      where collection_id=any(${ids}::text[]) limit ${ids.length}`;
    if (books.length!==ids.length) missing();
    for (const b of books) if (b.status==="unclassified")
      await saveCollection(tx,s,{collectionId:b.collection_id,title:b.title,enabled:b.enabled},at);
    const member=tx`(collection_id=any(${ids}::text[]) or
      coalesce(legacy_trigger_facet->'memberCollectionIds','[]'::jsonb) ?| ${ids}::text[])`;
    let cursor="",updatedArticles=0,canon=false;
    for (;;) {
      c.signal.throwIfAborted();
      // Match collection membership after resolving the winning revision.
      const items=await tx`with ${lineage(tx,s,viewer,h.n)}, latest as (
        ${revisions(tx,s,tx`a.slug>${cursor} and a.slug in (select slug from rpe_v5.rpe_wiki_article
          where world_id=${c.w} and ${member})`)})
        select slug,doc from latest where not deleted and ${member} order by slug limit 25`;
      for (const {slug,doc} of items) {
        c.signal.throwIfAborted();
        const article:Article=doc;
        const tier=tiers.get(article.collectionId!) ?? ids.filter(id=>article.legacyTriggerFacet?.memberCollectionIds?.includes(id))
          .map(id=>tiers.get(id)).find(Boolean)!;
        cursor=slug;
        const layers=article.nativeActivation!.audienceLayers;
        const inconsistent=tier==="meta_secret"
          ? layers.includes("public_cast") || !layers.includes("gm") || !layers.includes("narrator")
          : !layers.includes("public_cast") || bareSecret(article.membraneAcl);
        const quarantined=article.tier2Subfacet==="unreviewed_import_quarantine";
        if (article.epistemicTier===tier && !article.needsPublicReview && !quarantined && !inconsistent) continue;
        await writeArticle(tx,s,at,{...article,epistemicTier:tier,needsPublicReview:false,
          tier2Subfacet:tier==="meta_secret" ? (quarantined ? "locked_mystery_twist" : article.tier2Subfacet) : undefined,
          tier3Scope:tier==="shared_belief" ? article.tier3Scope ?? {scopeKind:"everyone"} : undefined});
        canon ||= article.layer===1;
        updatedArticles++;
      }
      if (items.length<25) break;
    }
    if (canon && c.b===c.w+":main")
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${c.w}`;
    return {headSeq:at.seq,updatedCollections:books.length,updatedArticles};
  });
}

// UX §9.10. Resolve a unique destination before offering bulk changes. A
// migration digest is evidence about the import, not verification of a backup.
const reportAsk=obj({cursor:page.cursor,limit:page.limit,asOfStateSeq:page.asOfStateSeq});
async function wayfinding(c:Context,q:Static<typeof reportAsk>) {
  const {sql}=c;
  const roots=await sql`select world_id,branch_id,head_seq from rpe_v5.rpe_branch
    where disposition='live' and parent_branch_id is null limit 2`;
  if (roots.length!==1) return {};
  const {world_id:w,branch_id:b,head_seq:seq}=roots[0];
  const limit=q.limit ?? 200;
  if (q.asOfStateSeq!=null && q.asOfStateSeq!==Number(seq)) conflict();
  const [books,[desk],[references]]=await Promise.all([
    sql`with books as (select distinct on (collection_id) collection_id,title,deleted,enabled
        from rpe_v5.rpe_wiki_collection where world_id=${w} and branch_id=${b} and state_seq<=${seq}
        order by collection_id,state_seq desc),
      entries as (select distinct on (slug) collection_id,legacy_trigger_facet,needs_public_review,deleted
        from rpe_v5.rpe_wiki_article where world_id=${w} and branch_id=${b} and state_seq<=${seq} order by slug,state_seq desc)
      select collection_id as "collectionId",title from books b where not b.deleted and b.enabled and b.collection_id>${q.cursor ?? ""}
        and exists(select from entries e where not e.deleted and e.needs_public_review and (e.collection_id=b.collection_id
          or coalesce(e.legacy_trigger_facet->'memberCollectionIds','[]'::jsonb) ? b.collection_id))
      order by b.collection_id limit ${limit+1}`,
    sql`select count(*) filter(where kind='canon')::int canon,count(*) filter(where kind='retcon')::int retcons,
        count(*) filter(where kind='player')::int "tableBoundaries",count(*) filter(where kind='record')::int "unconfirmedMentions"
      from (select after_slice#>>'{story,kind}' kind from rpe_v5.rpe_kernel_receipt
        where world_id=${w} and branch_id=${b} and op_kind='v4.story' and state_seq<=${seq}) d
      having count(kind)>0`,
    sql`select count(*) filter(where source_kind in ('preset','loom_item','lumia_item'))::int "importedReferences",
        count(*) filter(where source_kind='legacy_regex_pcre')::int "inactiveLegacyScripts"
      from rpe_v5.rpe_imported_reference where world_id=${w}`,
  ]);
  return {worldId:w,branchId:String(b).slice(String(w).length+1),headSeq:Number(seq),
    unclassifiedBooks:books.slice(0,limit),nextCursor:books.length>limit ? books[limit-1].collectionId : null,
    counts:{...desk,...references}};
}

function forgeRoutes(base:string):Route[] {
  const action=base+"/:bpId";
  return [
    route("POST",action+"/draft-change","owner",obj({...forgeFields,instruction:str({pattern:"\\S"})}),async(c,q)=>{
      const {cut}=await head(c,q);
      if (q.expectedHeadSeq!=null && q.expectedHeadSeq!==cut.seq) conflict();
      const blueprintId=c.params.bpId;
      const mounted=await readBlueprintMounts(c.sql,{...ref(c),asOfStateSeq:cut.seq});
      const peers=new Map(mounted.flatMap(m=>m.bundle ? [[m.blueprintId,m.bundle] as const] : []));
      const bundle=q.bundle || q.draft || q.source ? unpack(q,blueprintId) :
        peers.get(blueprintId) ?? FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId) ?? missing();
      const proposal=await architectProposal(c,cut,bundle,q.instruction);
      peers.delete(blueprintId);
      // The Forge can also edit a catalog rule before its dependencies have been installed.
      const pending=[bundle];
      for (const b of pending) {
        for (const id of b.dependencies ?? []) {
          const dep=FIRST_PARTY_BLUEPRINT_MAP.get(id);
          if (dep && id!==blueprintId && !peers.has(id)) {
            peers.set(id,dep);
            pending.push(dep);
          }
        }
      }
      try {
        return await c.supervisor.dispatch(draftBlueprintChangeOp,{bundle,instruction:q.instruction,proposal,
          peers:[...peers.values()]},options(c));
      } catch {
        c.signal.throwIfAborted();
        invalid(proposal!==undefined ? "The Architect’s draft didn’t pass validation. Try a more specific change." :
          "Describe a field, action, hook, panel, tracking level or rule policy to change.");
      }
    },"blueprint"),
    route("POST",base+"/validate","owner",obj(forgeFields),async(c,q)=>{
      const bundle=unpack(q);
      const peers=(await readBlueprintMounts(c.sql,ref(c))).flatMap(m=>m.bundle ? [m.bundle] : []);
      try {
        const result=await c.supervisor.dispatch(validateBlueprintOp,{bundle,peers},options(c));
        return {...result,compiled:true,errors:[]};
      } catch (error) {
        c.signal.throwIfAborted();
        if (!(error instanceof Error)) throw error;
        return {valid:false,compiled:false,errors:[error.message]};
      }
    },"blueprint"),
    route("POST",action+"/sandbox-run","owner",sandbox,(c,q)=>trial(c,q),"blueprint"),
    route("POST",action+"/test-preview","owner",preview,(c,q)=>trial(c,q),"blueprint"),
    ...["preview","commit"].map(mode=>route("POST",action+"/evolve-"+mode,"owner",evolution,async(c,q)=>{
      const bundle=unpack(q,c.params.bpId);
      if (mode==="commit" && q.expectedHeadSeq==null) invalid();
      const ask={...await request(c,q),bundle,oldVersion:q.oldVersion,entityOverrides:q.entityOverrides,fieldOverrides:q.overrides};
      const result=mode==="commit" ? await c.supervisor.dispatch(commitBlueprintEvolutionOp,ask,options(c)) :
        await c.supervisor.dispatch(previewBlueprintEvolutionOp,ask,options(c));
      return {headSeq:result.expectedHeadSeq,...result,oldVersion:result.vOld,newVersion:result.vNew,realityId:ask.realityId,
        wordedSummary:bundle.title+" · "+result.vNew,changes:result.diffs.flatMap(d=>
          fieldRows(d.entityId,d.entityLabel,d.before,d.after).map(row=>({...row,realityId:d.realityId})))};
    },"blueprint")),
    route("POST",base+"/seed-from-friction","owner",obj({branchId:opt(id),frictionIds:arr(id,{minItems:1}),title:opt(label)}),async(c,q)=>{
      const bundle=await c.supervisor.dispatch(seedBlueprintFromFrictionOp,{...ref(c),connectionUrl:c.connectionUrl,
        frictionIds:q.frictionIds,title:q.title},options(c));
      const rule=card(bundle);
      return {rule,draft:rule,bundle};
    },"main"),
  ];
}

export const blueprints:Route[]=[
  route("GET","/worlds/starters","owner",empty,async()=>STARTER_WORLD_MANIFESTS.map(
    ({starterId,title,tagline,description,surfaceVoice,blueprintIds,openings,preset})=>({
      ...preset,starterId,title,tagline,description,surfaceVoice,blueprintIds,openings}))),
  route("GET",collection,"owner",obj(page),async(c,q)=>{
    const {at,r,cut}=await head(c,q);
    const scope={...ref(c),asOfStateSeq:at,realityId:r};
    const [mounted,archetypes]=await Promise.all([readBlueprintMounts(c.sql,scope),readBlueprintArchetypes(c.sql,scope)]);
    const upgradeAvailableCount=mounted.filter(m=>firstPartyUpgradeAvailable(m)).length;
    const catalog=new Map(ALL_FIRST_PARTY_BLUEPRINTS.map(b=>[b.id,b]));
    for (const m of mounted) if (m.bundle) catalog.set(m.blueprintId,m.bundle);
    const rank=(b:BlueprintBundle)=>(mounted.some(m=>m.blueprintId===b.id && m.bundle) ? "0":"1")+b.id;
    const pinned=await favorites(c,[...catalog.keys()]);
    const cards=[...catalog.values()].filter(b=>rank(b)>(q.cursor ?? "")).sort((a,b)=>rank(a)<rank(b) ? -1 : 1).map(b=>{
      const m=mounted.find(m=>m.blueprintId===b.id);
      return card(b,m,m?.bundle ? archetypes.filter(a=>a.blueprintId===b.id) : b.archetypes,pinned.has(favoriteKey(b.id)));
    });
    return {...slice(cards,q.limit ?? 50,x=>(x.mounted ? "0":"1")+x.blueprintId,at,r),
      upgradeAvailableCount,asOfStateSeq:at,asOfTurnSeq:cut.asOfTurnSeq};
  }),
  route("POST",collection+"/upgrade-first-party","owner_any_veil",
    obj({...revision,blueprintIds:opt(arr(id,{uniqueItems:true}))}),async(c,q)=>{
      const {expectedHeadSeq,realityId}=await request(c,q);
      // CORE §15.6.6. Leave discovery of all mounts inside the branch lock.
      // A selection also includes its prerequisites in the same receipt group.
      const blueprintIds=q.blueprintIds && firstPartyOrder(q.blueprintIds);
      const {upgraded,skipped}=await upgradeFirstParty(c.sql,{...ref(c),blueprintIds,realityId,actorSeat:"owner",
        expectedHeadSeq,signal:c.signal},{execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})});
      if (upgraded.length) {
        c.owner?.notifyBranch?.(c.b);
        c.owner?.mcp?.changed(c.b);
      }
      // MCP reports skipped selections in request order, excluding implicit dependencies.
      return {upgraded,skipped:q.blueprintIds?.filter(id=>!upgraded.some(u=>u.blueprintId===id)) ?? skipped};
    },"blueprint"),
  route("PATCH",bp+"/config","owner",config,async(c,q)=>{
    const blueprintId=c.params.bpId,ask=await request(c,q);
    const [m]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfStateSeq:ask.expectedHeadSeq});
    const {bundle:install,favoritePinned,hook,approvalPolicy,expectedHeadSeq,realityId,...fields}=q;
    if (install && install.id!==blueprintId) invalid();
    const catalog=FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId);
    const firstParty=!!install && !!catalog && Bun.deepEquals(install,JSON.parse(JSON.stringify(catalog)));
    const upgrade=firstPartyUpgradeAvailable(m) && (firstParty || !install && (fields.enabled===true || fields.granularity && fields.granularity!=="off"));
    if (!upgrade && install && m?.bundle && !Bun.deepEquals(install,m.bundle)) invalid("Preview a rule amendment to change an installed rule.");
    const bundle=upgrade ? FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId)! : m?.bundle ?? install ?? FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId) ?? missing();
    const config:BlueprintConfig={...fields};
    if (approvalPolicy || fields.verbApprovalPolicies)
      config.verbApprovalPolicies={...m?.verbApprovalPolicies,...approvalPolicy,...fields.verbApprovalPolicies};
    if (hook) {
      const name=hook.hookOrVerb;
      const kind=bundle.hooks.some(h=>h.hookId===name) ? "pausedHooks" :
        bundle.verbs.some(v=>v.name===name) ? "pausedVerbs" : invalid();
      const paused=new Set(config[kind] ?? m?.[kind]);
      if (hook.paused) paused.add(name);
      else paused.delete(name);
      config[kind]=[...paused];
    }
    const input={...ask,blueprintId,config};
    // Use the same branch transaction for a rule change and its rail preference.
    // New guest source is compiled and mounted on the Blueprint worker first.
    const useCatalog=upgrade || !m?.bundle && (firstParty || !install);
    const mounted=useCatalog ? "savepoint" in c.sql ?
      await mountFirstParty(c.sql,{...input,signal:c.signal},{execute:(call,opts)=>
        c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})}) :
      await c.supervisor.dispatch(mountFirstPartyOp,input,options(c)) : m?.bundle ? undefined :
      await c.supervisor.dispatch(mountBlueprintOp,{...ask,bundle,config},options(c));
    const result=await c.sql.begin(async tx=>{
      const changed=mounted ?? await configureBlueprint(tx,{...input,signal:c.signal});
      if (favoritePinned!==undefined) {
        const [same]=await tx`select 1 from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b}
          and head_seq=${changed.headSeq} for update`;
        if (!same) conflict();
        await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
          values('branch',${c.w},${c.b},${favoriteKey(blueprintId)},to_jsonb(${favoritePinned}::boolean))
          on conflict(scope,world_id,branch_id,key) do update set value=excluded.value`;
      }
      c.signal.throwIfAborted();
      return changed;
    });
    const [next]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfStateSeq:result.headSeq});
    return {...card(bundle,next,undefined,favoritePinned ?? (await favorites(c,[blueprintId])).has(favoriteKey(blueprintId))),...result};
  },"actor"),
  route("GET",branch+"/viewspecs/manifest","play",manifestAsk,manifest,"main"),
  route("GET",branch+"/viewspecs/:slotOrSpecId","play",viewAsk,async(c,q)=>{
    const slot=VIEW_SPEC_V2_HOST_SLOTS.find(key=>key===c.params.slotOrSpecId);
    if (!slot) return hydrate(c,q,c.params.slotOrSpecId);
    const down=restricted(c);
    if (down && slot==="gm.desk.panel") denied();
    let pinned;
    try { pinned=q.recordCursor ? pinnedScope({...ref(c),...q,cursor:q.recordCursor}) : q; }
    catch { invalid("Check the record page."); }
    const h=await head(c,pinned),{cut}=h;
    const view=await playContext(c,h);
    const discover=!down && (slot==="world.atlas.lens" || slot==="gm.desk.panel");
    const actor=discover ? q.entityId : await viewEntity(view,cut);
    const entityId=q.entityId ?? actor;
    const viewerMembrane=membrane(c,down ? actor : entityId);
    if (down && entityId && entityId!==actor) {
      if (!actor || !["cast.dossier.tab","wiki.entity.infobox","world.atlas.lens"].includes(slot)) denied();
      if (!(await c.sql`select 1 from (${visibleEntities(view,h,entityId)}) v limit 1`).length) missing();
      viewerMembrane.visibleEntityIds=[actor,entityId];
    }
    const request={...ref(c),entityId,blueprintId:q.blueprintId,hostSlot:slot,recordCursor:q.recordCursor,queryId:q.queryId,
      readOnlyCompanion:q.readOnlyCompanion===true || q.readOnlyCompanion==="true",
      asOfStateSeq:cut.seq,realityId:cut.realityId,viewerMembrane};
    const views=await bindHostSlotViewSpecs(c.sql,request);
    const cards=views.map(v=>({
      ...v,...workspaceIdentity(v.blueprintId,{}),entityId:entityId ?? null,extensions:v.extensions ?? {},extensionFaults:v.extensionFaults ?? [],
      asOfStateSeq:cut.seq,asOfTurnSeq:cut.asOfTurnSeq,realityId:cut.realityId,
      viewSpec:{hostSlot:v.hostSlot,nodes:v.nodes},
    }));
    const key=(v:typeof cards[number])=>v.blueprintId+":"+v.specId;
    const offset=q.cursor ? cards.findIndex(v=>key(v)===q.cursor)+1 : 0;
    if (q.cursor && !offset) invalid();
    return {...slice(cards.slice(offset),q.limit ?? 50,key,cut.seq,cut.realityId),
      asOfStateSeq:cut.seq,asOfTurnSeq:cut.asOfTurnSeq};
  }),
  route("POST",bp+"/verbs/:verb/invoke","play",obj({...revision,args:map(unknown()),asActorId:opt(id),actingAsOfficeId:opt(id),dryRun:opt(bool()),testPreview:opt(bool()),
    audience:opt(BlueprintAudienceSchema),approvalRequestId:opt(id),noteForNextTurn:opt(bool())}),async(c,{testPreview,noteForNextTurn=true,...q})=>{
    // Either preview request wins, even when the other flag defaults to false.
    const dryRun=testPreview===true || q.dryRun===true ? true : q.dryRun ?? testPreview;
    return invoke(c,{...q,dryRun,noteForNextTurn,blueprintId:c.params.bpId,verb:c.params.verb},{approved:dryRun===false && q.expectedHeadSeq!=null && (q.audience==="pov_actor" || c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open")});
  },"blueprint"),
  ...forgeRoutes(world+"/workshop/blueprints"),...forgeRoutes(branch+"/workshop/blueprints"),
  route("POST","/upgrade/triage-books","owner",triage,assignBooks,"actor"),
  route("GET","/upgrade/report","owner",reportAsk,async(c,q)=>{
    const [report,books]=await Promise.all([c.owner!.kernel.runAsync(readMigrationReport,{connectionUrl:c.connectionUrl},options(c)),
      attachedBooks(c)]);
    const lorebooks=[...books.values()].map(({id,title})=>({id,title}));
    if (!report) return {status:"not_run",report:null,lorebooks};
    const [row]=await c.sql`select count(*)::int as pending from rpe_v5.rpe_kernel_receipt k where op_kind='v4.cast'
      and not exists (select 1 from rpe_v5.rpe_kernel_receipt d where d.world_id=k.world_id and d.branch_id=k.branch_id
      and d.op_kind='v4.crystallize' and d.target_entity_ids @> k.target_entity_ids)`;
    const links=await wayfinding(c,q);
    return {...links,...report,...report.summary,financialAccounts:report.summary.economyAccounts,legacyMinds:row.pending,
      tables:report.tableDigests.map(t=>({...t,sha256:t.targetSha256,verified:t.sourceCount===t.targetCount && t.sourceSha256===t.targetSha256})),
      lorebooks};
  }),
  route("POST","/upgrade/import-lorebooks","owner",obj({worldId:opt(id),branchId:opt(id),...revision,lorebooks:opt(unknown()),
    worldBook:opt(unknown()),lorebookIds:opt(arr(label,{uniqueItems:true,minItems:1}))}),async(c,q)=>{
    let target=ref(c);
    let {lorebooks,worldBook}=q;
    if (!lorebooks && !worldBook && q.lorebookIds) {
      const available=await attachedBooks(c);
      const selected=q.lorebookIds.map(id=>available.get(id) ?? missing());
      if (selected.some(b=>b.file)) {
        if (selected.length!==1) invalid("Import large books one at a time.");
        worldBook=await readFile(selected[0].file!,{encoding:"utf8",signal:c.signal});
      } else lorebooks=selected.map(b=>b.data);
      if (!q.branchId) {
        const rows=await c.sql`select world_id,branch_id from rpe_v5.rpe_branch where disposition='live'
          and parent_branch_id is null ${q.worldId ? c.sql`and world_id=${q.worldId}` : c.sql``} limit 2`;
        if (rows.length!==1) invalid("Choose the world and branch to receive these books.");
        target={worldId:rows[0].world_id,branchId:rows[0].branch_id};
      } else if (!q.worldId) invalid();
    } else if (!q.worldId || (!lorebooks && !worldBook)) invalid("Choose a world and a lorebook file.");
    else if (q.lorebookIds) {
      const books=q.lorebooks;
      if (!Array.isArray(books) || books.length!==q.lorebookIds.length ||
        !q.lorebookIds.every(id=>books.some(b=>String(b?.id ?? b?.name)===id))) invalid("Check your book selection.");
    }
    const result=await c.supervisor.dispatch(importLorebooksToWiki,{...target,connectionUrl:c.connectionUrl,
      expectedHeadSeq:q.expectedHeadSeq,lorebooks,worldBook},options(c));
    const [row]=await c.sql`select coalesce(sum(jsonb_array_length(after_slice->'secrets')),0)::int n from rpe_v5.rpe_kernel_receipt
      where world_id=${target.worldId} and branch_id=${target.branchId} and state_seq=${result.headSeq} and op_kind='wiki.article'`;
    return {...result,importedCollections:result.collections,convertedSecretBlocks:row.n};
  },"main"),
  route("POST","/upgrade/crystallize-minds","owner",obj({worldId:opt(id),branchId:opt(id),...revision}),async(c,q)=>{
    const branches=q.worldId ? [ref(c)] : await c.sql`select distinct world_id as "worldId",branch_id as "branchId"
      from rpe_v5.rpe_kernel_receipt where op_kind='v4.cast' order by 1,2 limit 201`;
    if (branches.length>200) invalid("Select a world to upgrade.");
    let upgradedCast=0;
    for (const b of branches) {
      const result=await c.supervisor.dispatch(crystallizeLegacyMinds,{worldId:b.worldId,branchId:b.branchId,
        connectionUrl:c.connectionUrl,expectedHeadSeq:q.expectedHeadSeq},options(c));
      upgradedCast+=result.processedActors;
    }
    return {upgradedCast,processedActors:upgradedCast};
  },"main"),
];
