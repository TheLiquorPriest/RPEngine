// API §§6, 8, 13. Filter visibility before ranking and project the winning book and article revisions.
import { arr, bool, map, int, num, obj, oneOf, opt, str, type Schema, type Static } from "@earendil-works/pi-schema";
import { nativeCanonActivationSchema, tier3SharedBeliefScopeSchema, wikiEpistemicTierSchema,
  lockTierSchema, canonActivationRuleSchema, sovereigntyProfileSchema, macroSurfaceSchema, ontologicalLayerSchema } from "../../kernel/types";
import { AsyncLocalStorage } from "node:async_hooks";
import { defineMacroOperations, type MacroAudience, type MacroEvalContext, type MacroResolver } from "../../macros";
import { evaluateMacroForAudiences } from "../../macros/evaluator/preview";
import { defineSyncOp, TRANSFERABLE_THRESHOLD_BYTES, type ControlMainCtx } from "../../supervisor";
import { macroContext, outletProvider, projection } from "../../wiki/compiler/projection";
import { compileMacro } from "../../macros/parser/cache";
import { hybridSearch, playerChunk } from "../../wiki/search";
import { compileWikiArticle, upsertWikiArticle } from "../../wiki/compiler";
import { wikiSettings } from "./wiki-settings";
import { nativeRule } from "../../wiki/activation/rules";
import { readWikiSettings, simulateBeatActivation, curateActivatedCanon } from "../../wiki/activation";
import { priorSensoryTurns } from "../../pipeline/phase-a/material";
import { storedBeats } from "../../pipeline/phase-a/store";
import { extractAndStripThoughtSpans } from "../../pipeline/prose";
import { applyBindWizard, previewBindWizard, retireLegacyTriggers } from "../../wiki/activation/bind";
import { scanText } from "../../wiki/activation/rules";
import { changeRetconFence, retconSweep } from "../../wiki/compiler/sweep";
import { readWikiPerspectives, wikiAttributions } from "../../wiki/compiler/perspectives";
import { createProtectedUnknown, releaseProtectedUnknown, lockRevisions } from "../../kernel/entities";
import { listWikiTemplates, instantiateWikiTemplate } from "../../wiki/templates";
import { shelf, inEnabledCollection, upsertWikiCollection, deleteWikiCollection, collectionView, listBranchModules, upsertBranchModule, toggleBranchModule } from "../../wiki/modules";
import { previewWorldUpgrade, applyWorldUpgrade, resolveCanonProposal } from "../../wiki/proposals";
import { deleteWikiArticle, currentArticle, entryEnabled, safeNames, names, revisions, visibleDoc, visibleText } from "../../wiki/compiler/articles";
import { narrowedArticle } from "./shared-beliefs";
import { perceivedRecord } from "./records";
import { effective, lineage as kernelLineage } from "../../kernel/cow/read";
import { blueprintRows } from "../../kernel/cow/projections";
import { pov } from "../server/blueprint";
import { allowed, noHiddenTwin, seatKeys, lineage, viewer, requireOwner, tier2Subfacets } from "../../wiki/search/scope";
import { branch, write, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  shortId, slice, wire, world, type Context, type Route } from "../server/wire";
import { position } from "./collections";
import { autocomplete, scope } from "../server/template";

const articles = branch + "/wiki/articles", locks = branch + "/protected-unknowns", macros = world + "/macros";
const lens = { lens: opt(oneOf(["omniscient","spoiler_safe","character"])), characterSeatId: opt(id) };
const flag = opt(oneOf(["true","false"]));
const read = obj({ ...page,...lens,compareTurnSeq:opt(seq),tier:opt(wikiEpistemicTierSchema),collectionId:opt(id),
  retconsOnly:flag,needsPublicReview:flag,q:opt(str()),placeId:opt(id) });
const fence = { fenceId:opt(id),supersededClaim:label,canonicalTruth:label,effectiveTurnSeq:seq,
  visibility:oneOf(["public_continuity","behind_curtain"]),entityRefs:arr(id) };
const fields = { ...revision,salienceRank:opt(int({minimum:1,maximum:1000})),collectionId:opt(id),entityId:opt(id),humanHandle:opt(id),publicTitle:opt(label),publicSlug:opt(id),
  epistemicTier:opt(oneOf(["objective_truth","meta_secret","shared_belief"])),nativeActivation:opt(nativeCanonActivationSchema),
  tier2Subfacet:opt(oneOf(tier2Subfacets)),
  tier3Scope:opt(tier3SharedBeliefScopeSchema),retconFence:opt(obj(fence)),needsPublicReview:opt(bool()) };
const create = obj({ ...fields,slug: id,title: label,markdownTemplate: str() });
const patch = obj({ ...fields,title: opt(label),markdownTemplate: opt(str()) });
const search = obj({ ...lens,...page,query: label,layers: opt(arr(ontologicalLayerSchema,{ minItems: 1,maxItems: 4 })),
  fromTurnSeq: opt(seq),toTurnSeq: opt(seq),fromClockMs: opt(num()),toClockMs: opt(num()),placeSubtreeId: opt(id),
  speakerIds: opt(arr(id)),entityIds: opt(arr(id)),blueprintId: opt(id),branchScope: opt(oneOf(["current","all"])),limit: opt(int({ minimum: 1,maximum: 50 })) });
const simulate = obj({ ...lens,...page,sampleText: str(), priorTurns:opt(arr(str())), placeId: opt(id), presentEntityIds: opt(arr(id)) });
const context = { branchId:id,realityId:opt(id),asOfTurnSeq:opt(seq),asOfStateSeq:opt(seq),surface:macroSurfaceSchema };
const audience: Schema<MacroAudience> = { type:"string",pattern:"^(omniscient|spoiler_safe|character:[a-zA-Z0-9_@.:-]+)$" };
const evaluate = obj({ ...context,template:str(),allowLegacyOutlets:opt(bool()),cacheZone:opt(oneOf([0,1,2,3])),
  audiences:arr(audience,{ minItems:1,maxItems:64 }) });

// Keep the SQL revision and literary seed separate across a terminal handoff.
const macroSnapshot=new AsyncLocalStorage<{context:MacroEvalContext;resolver:MacroResolver}>();
const macroOps=defineMacroOperations<ControlMainCtx>(defineSyncOp,()=>{
  const value=macroSnapshot.getStore();
  if (!value) throw new Error("Missing authenticated macro projection");
  return value;
});
async function evaluateTemplate(c:Context,q:Static<typeof evaluate>) {
  const h=await head(c,q),s=scope(c,h),v=viewer(s);
  const seats=new Set([v.seat]);
  for (const target of q.audiences) {
    if (target.startsWith("character:")) seats.add(viewer(s,"character",target.slice(10)).seat);
    if (target==="omniscient") viewer(s,target);
  }
  const pinned={...q,realityId:h.r,asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq};
  if (c.macroBatch && (q.audiences.length>1 || Buffer.byteLength(q.template)>=TRANSFERABLE_THRESHOLD_BYTES))
    return c.macroBatch(pinned);
  const {asOfStateSeq,allowLegacyOutlets,...wire}=pinned;
  const context={...macroContext(s,v,h.cut.asOfTurnSeq,compileMacro(q.template).hash),asOfStateSeq,
    surface:"composer_snippet" as const,outputEncoding:q.surface,cacheZone:q.cacheZone};
  const resolver=await projection(c.sql,s,v,h.at,[q.template],[...seats],false,allowLegacyOutlets);
  try {
    const results=c.runSync
      ? macroSnapshot.run({context,resolver},()=>c.runSync!(macroOps.evaluate,{...wire,branchId:c.b}))
      : evaluateMacroForAudiences(q.template,context,q.audiences,resolver);
    return {results,diagnostics:results.flatMap(row=>row.diagnostics)};
  } catch (error) {
    if (!c.macroBatch || !(error instanceof Error) ||
      (error.message!=="macros.evaluate exceeded maxSyncCpuMs" && error.name!=="TimeoutError")) throw error;
    c.signal.throwIfAborted();
    return c.macroBatch(pinned);
  }
}

async function find(c: Context, q: Static<typeof search>) {
  const h = await head(c, q), limit = q.limit ?? 25;
  viewer(scope(c,h),q.lens,q.characterSeatId);
  const queryEmbedding = await c.embedQuery?.(c, q.query);
  const result = await hybridSearch(c.sql, scope(c, h), { ...q, queryEmbedding, limit, asOfStateSeq: h.at });
  const items = result.items.map(({ bodyText, branchId, ...hit }) => ({
    ...hit, snippet: bodyText, rank: hit.score, branchId: shortId(branchId), realityId: h.r,
  }));
  const page = slice(items, limit, row => row.rank + "/" + row.chunkId, h.at, h.r, h.cut.asOfTurnSeq);
  return { ...page, nextCursor: page.nextCursor ?? result.nextCursor, modalitiesUsed: result.modalitiesUsed, membraneExcludedSlugs: result.membraneExcludedSlugs };
}

async function change(c: Context, q: Static<typeof create> | Static<typeof patch>) {
  const { w, b } = c, slug = "slug" in q ? q.slug : c.params.slug;
  return c.sql.begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtext(${w + ":" + b}))`;
    const h = await head(c, q, tx), s = scope(c, h);
    const old = await currentArticle(tx, s, slug);
    if ("slug" in q && old) invalid("Choose an unused article name.");
    if (!("slug" in q) && !old) missing();
    const markdownTemplate = q.markdownTemplate ?? old!.markdownTemplate;
    if (compileMacro(markdownTemplate).diagnostics.some(d => d.code.startsWith("ERR_SECRET_") || d.code === "ERR_MACRO_SYNTAX"))
      invalid("Close each secret and identify its audience.");
    const {salienceRank,...patch}=q;
    const activation=nativeRule({...old,...patch});
    const result = await upsertWikiArticle(tx, s, {
      ...old, ...patch,nativeActivation:{...activation,salienceRank:salienceRank ?? activation.salienceRank ?? old?.nativeActivation.salienceRank ?? 100},slug, markdownTemplate, title:q.title ?? old!.title,
      tier3Scope:q.epistemicTier && q.epistemicTier!=="shared_belief" ? undefined : q.tier3Scope ?? old?.tier3Scope,
      expectedHeadSeq:q.expectedHeadSeq ?? h.n, worldClockMs:h.clock,
    });
    const row = one(await tx`select * from rpe_v5.rpe_wiki_article where world_id=${w} and branch_id=${b} and slug=${slug}
      order by state_seq desc limit 1`);
    c.signal.throwIfAborted();
    return { ...wire(row), receiptId:result.receiptId, headSeq:result.stateSeq, lintWarnings:result.lintWarnings };
  });
}

async function wiki(c: Context, q: Static<typeof read>) {
  const { sql, params } = c, h = await head(c, q), limit = q.limit ?? 25, s = scope(c, h);
  const v = viewer(s, q.lens, q.characterSeatId);
  if (q.tier==="character_perspective") {
    const actor=q.characterSeatId ?? v.seat.replace(/^(character|understudy|ensemble):/,"");
    if (!actor) invalid("Choose a character.");
    return readWikiPerspectives(sql,s,actor,{...q,asOfStateSeq:h.at,subjectId:params.slug});
  }
  if (!params.slug) {
    const scene={placeId:q.placeId,worldClockMs:h.clock};
    const resolved=(q.placeId || v.seat) && (!q.tier || q.tier==="shared_belief")
      ? await wikiAttributions(sql,s,v,h.at,scene) : undefined;
    const rows = await sql`with ${lineage(sql,s,v,h.at)},
      collections as (${shelf(sql,s,"collection",true)}), latest as (${revisions(sql,s)}), visible as (
        select ${names(sql,v)},epistemic_tier,collection_id,state_seq,literary_turn_seq,tier3_scope,
          coalesce(native_activation->>'presencePolicy','reference_only') presence_policy,
          not ${entryEnabled(sql)} paused, ${inEnabledCollection(sql)} book_enabled,
          ceil(octet_length(${v.omniscient ? sql`markdown_template` : visibleText(sql,v)})/4.0)::int estimated_tokens,
          ${v.omniscient ? sql`array(select term from jsonb_array_elements_text(
            coalesce(native_activation#>'{customKeywordRule,terms}',case when legacy_trigger_facet->>'retired' is distinct from 'true'
              then legacy_trigger_facet->'primaryKeys' end,'[]'::jsonb)) with ordinality k(term,n) order by n limit 3)`
            : sql`array[]::text[]`} keywords
          ${v.omniscient ? sql`,tier2_subfacet,needs_public_review,(retcon_fence is not null and
            not coalesce((retcon_fence->>'retracted')::boolean,false)) as has_retcon` : sql``}
        from latest where ${visibleDoc(sql,v)}
      )
      select *, (not paused and book_enabled and presence_policy<>'reference_only') enabled
      from visible where slug>${q.cursor ?? ""}
        ${resolved ? sql`and (epistemic_tier<>'shared_belief' or slug=any(${[...resolved.keys()]}::text[]))` : sql``}
        ${q.tier ? sql`and epistemic_tier=${q.tier}` : sql``}
        ${q.collectionId ? sql`and collection_id=${q.collectionId}` : sql``}
        ${q.q ? sql`and (title ilike ${"%"+q.q+"%"} or slug ilike ${"%"+q.q+"%"} or handle ilike ${"%"+q.q+"%"})` : sql``}
        ${q.retconsOnly==="true" ? v.omniscient ? sql`and has_retcon` : sql`and false` : sql``}
        ${q.needsPublicReview!=null && v.omniscient ? sql`and needs_public_review=${q.needsPublicReview==="true"}` : sql``}
      order by slug limit ${limit+1}`;
    const origins=resolved ?? await wikiAttributions(sql,s,v,h.at,scene,
      rows.map(r=>({slug:r.slug,tier3_scope:r.tier3_scope})));
    const items=rows.map(({handle,tier3_scope,...row})=>({...wire(row),slug:row.slug,humanHandle:handle,
      ...(v.omniscient && tier3_scope && {tier3Scope:tier3_scope}),...origins.get(row.slug)}));
    return {...slice(items,limit,row=>row.slug,h.at,h.r,h.cut.asOfTurnSeq),membraneExcludedSlugs:v.omniscient ? [] : null};
  }
  if (q.compareTurnSeq != null && q.compareTurnSeq > h.cut.headTurnSeq) invalid();
  const overriddenAtNarrowerScope=await narrowedArticle(c,h,v,q.placeId);
  const { comparison, ...article } = await compileWikiArticle(sql, s, {
    ...q,...(overriddenAtNarrowerScope && v.omniscient && {placeId:undefined}),worldClockMs:h.clock,slugOrHandle: params.slug, lens: q.lens ?? (v.omniscient ? "omniscient" : "spoiler_safe"), asOfTurnSeq:h.cut.asOfTurnSeq,asOfStateSeq:h.at,
  });
  function view({ backlinkDetails, ...row }: NonNullable<typeof comparison>) {
    return { ...row, branchId: row.branchId && shortId(row.branchId), backlinks: backlinkDetails,
      protectedUnknowns: v.omniscient ? row.protectedUnknowns : undefined };
  }
  return { ...view(article),overriddenAtNarrowerScope, membraneExcludedSlugs:v.omniscient ? [] : null, compare: comparison && view(comparison) };
}

async function activation(c: Context, q: Static<typeof simulate>) {
  const h=await head(c,q),initial=scope(c,h),turnSeq=h.cut.asOfTurnSeq+1;
  const v=viewer(initial,q.lens,q.characterSeatId);
  const s=v.omniscient ? initial : {...initial,viewerSeatId:v.seat,veilState:"down" as const};
  const sample=scanText(q.sampleText);
  const {sql}=c;
  const {scanDepthTurns,inlineTokenBudget,maxRecursionPasses}=await readWikiSettings(sql,s);
  let priorTurns=q.priorTurns;
  if (priorTurns===undefined && scanDepthTurns>0) {
    if (v.omniscient) {
      const turns=await sql<{beats:string[]}[]>`with recent as (
        select distinct on (t.turn_seq) t.turn_seq,t.branch_id,t.active_take_id,t.exclude_player_input,t.exclude_ai_reply
        from (${kernelLineage(sql,h.cut)}) l join rpe_v5.rpe_chronicle_turn t
          on t.world_id=${s.worldId} and t.branch_id=l.branch_id
        join rpe_v5.rpe_chronicle_take k on k.world_id=t.world_id and k.branch_id=t.branch_id
          and k.turn_seq=t.turn_seq and k.take_id=t.active_take_id
        where t.turn_seq between ${h.cut.contextHorizonTurnSeq} and ${h.cut.asOfTurnSeq}
          and coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq)<=l.max_seq
        order by t.turn_seq desc,l.ord desc limit ${scanDepthTurns})
        select t.turn_seq,array_agg(b.prose_literal order by b.beat_index) beats
        from recent t cross join lateral
          (${storedBeats(sql,{worldId:s.worldId,branchId:sql`t.branch_id`},sql`t.turn_seq`,sql`t.active_take_id`)}) b
        where b.reality_id=${s.realityId}
          and not case when b.part_name like 'player-%' or b.membrane_acl->>'side'='player'
            then t.exclude_player_input else t.exclude_ai_reply end
        group by t.turn_seq order by t.turn_seq desc limit ${scanDepthTurns}`;
      priorTurns=turns.map(r=>r.beats.map(text=>extractAndStripThoughtSpans(text).publicProse).join("\n"));
    } else if (v.seat) {
      priorTurns=await priorSensoryTurns(sql,{...s,asOfStateSeq:h.at},
        v.seat.replace(/^(character|ensemble|understudy):/,""),turnSeq,scanDepthTurns);
    }
  }
  const result=await simulateBeatActivation(c.sql,s,{
    ...q,priorTurns,inlineTokenBudget,maxRecursionPasses,allAudiences:v.omniscient,turnSeq,asOfStateSeq:h.at,worldClockMs:h.clock,
    queryEmbedding:sample.trim() ? await c.embedQuery?.(c,sample) : undefined,
  });
  const key=(a:typeof result.activated[number])=>JSON.stringify([a.rank,a.slug,a.attribution?.axis,a.attribution?.id]);
  const offset=q.cursor ? result.activated.findIndex(a=>key(a)===q.cursor)+1 : 0;
  if (q.cursor && !offset) invalid();
  const {items,...page}=slice(result.activated.slice(offset),q.limit ?? 200,key,h.at,h.r,h.cut.asOfTurnSeq);
  // Only the Showrunner may link a simulated hit to the private shelf. Resolve
  // winning article and book revisions once for this returned window.
  const books=v.omniscient && items.length ? await sql`with ${lineage(sql,s,v,h.at)},
    hits as (${revisions(sql,s,sql`a.slug=any(${items.map(a=>a.slug)}::text[])`)})
    select h.slug,b.collection_id,b.title from hits h join (${collectionView(sql,s)}) b using(collection_id)
    where not h.deleted limit ${items.length}` : [];
  const bySlug=new Map(books.map(b=>[b.slug,{collectionId:b.collection_id,collectionTitle:b.title}]));
  const activated=items.map(a=>({...a,...bySlug.get(a.slug)}));
  const reply={ ...result,...page,activated,partial:!!page.nextCursor,delivery:curateActivatedCanon(turnSeq,items),
    estimatedTokens:result.zone2Tokens };
  const replyLimit=220 * 1024;
  const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
  if (bytes(reply)<=replyLimit) return reply;

  // Keep the simulator's triggers and token counts while removing duplicate article bodies.
  const compact={
    ...reply,
    activated:activated.map(a=>({...a,markdown:""})),
    delivery:curateActivatedCanon(turnSeq,items,Object.fromEntries(items.map(a=>[a.slug,"drop_to_ref" as const]))),
    availableOnRequest:result.availableOnRequest.slice(0,64),
  };
  // Keep exclusion details unless they overflow even without the dropped rows.
  let membraneExcludedSlugs:string[]|number|null=result.membraneExcludedSlugs;
  const baseBytes=()=>bytes({...compact,membraneExcludedSlugs,dropped:[]});
  let used=baseBytes();
  if (used>replyLimit && Array.isArray(membraneExcludedSlugs)) {
    membraneExcludedSlugs=membraneExcludedSlugs.length;
    used=baseBytes();
  }
  // The empty array already accounts for both brackets. Charge only rows and commas.
  let count=0;
  for (const row of result.dropped) {
    used+=bytes(row)+(count ? 1 : 0);
    if (used>replyLimit) break;
    count++;
  }
  return {...compact,membraneExcludedSlugs,dropped:result.dropped.slice(0,count)};
}

const wizard=branch+"/wiki/bind-wizard",sweep=branch+"/wiki/retcon-sweep";
const inspect=obj({...page,q:opt(str()),collectionId:opt(id)});
async function inspectBindings(c:Context,q:Static<typeof inspect>) {
  const h=await head(c,q);
  return previewBindWizard(c.sql,scope(c,h),{...q,asOfStateSeq:h.at});
}
const binding=obj({slug:id,entityId:opt(id),boundEntityIds:opt(arr(id)),retire:opt(bool()),
  action:opt(oneOf(["bind","keep_semantic_keyword","promote_tier3_shared_belief"])),tier3Scope:opt(tier3SharedBeliefScopeSchema)});
const sweepFields={...revision,revId:opt(id),limit:page.limit,cursor:page.cursor};
const choices=arr(obj({kind:oneOf(["episode","belief","desk"]),id:str({minLength:1}),
  disposition:oneOf(["align","excise","leave_unaware","aligned","excised","permitted_character_error"])}),{minItems:1,maxItems:200});

const collections = branch+"/wiki/collections",modules = branch+"/branch-modules",templates = branch+"/wiki/templates";
const list = obj({ limit:page.limit,cursor:page.cursor,realityId:opt(id) });
const collection = { ...revision,enabled:opt(bool()),activationRule:opt(canonActivationRuleSchema) };
async function getCollection(c: Context,q:{ realityId?:string }) {
  const { sql,params } = c,s = scope(c,await head(c,q));
  return one(await sql`with ${lineage(sql,s,viewer(s))} select * from (${collectionView(sql,s)}) view
    where collection_id=${params.collectionId} limit 1`);
}

// API ch. 6, CORE 8.1 and UX 10.2. Project names before matching, counting or
// seeking. A continuation may contain only fields on the corresponding hit.
const buckets = ["workspacesAndActions","peoplePlacesBelongings","wiki","worldSystemsRecords","chronicleTurns"] as const;
const suggestions=10;
const omnibar = obj({ q:str({maxLength:512}), asOfStateSeq:opt(seq), realityId:opt(id),
  limitPerBucket:opt(int({minimum:1,maximum:suggestions})), cursor:opt(str({maxLength:4096})) });
type Hit = {title:string;route:string};
type Group = {items:Hit[];totalCount:number;viewAllRoute:string;nextCursor?:string};
async function findOmnibar(c:Context,q:Static<typeof omnibar>) {
  const {sql}=c,h=await head(c,q),s=scope(c,h);
  const v=viewer(s);
  if (!v.omniscient && !v.seat) v.seat=await pov(c,h.cut) ?? "";
  const actor=v.seat.replace(/^(?:character|ensemble|understudy):/,""),keys=seatKeys(v.seat);
  const enc=encodeURIComponent,home="#/w/"+enc(c.w)+"/b/"+enc(shortId(c.b));
  const term=q.q.trim(),limit=q.limitPerBucket ?? 4;
  let after:string[]=[];
  if (q.cursor) {
    try {after=JSON.parse(q.cursor);} catch {invalid("Invalid search page.");}
    if (!Array.isArray(after) || after.length!==5 || after.some(x=>typeof x!=="string")) invalid("Invalid search page.");
  }
  const links=[
    ["World","world"],["Atlas & Maps","world/map"],["Belongings","world/belongings"],["Cast","world/cast"],
    ["Story","world/story"],["Wiki","world/wiki"],["Assistant","assistant"],
    ...v.omniscient ? [["Stage","stage"],["Workshop","workshop"],["System","system"],
      ["Reading Comfort","system/reading"],["Review jobs","system/jobs"],["Import World","workshop/intake"]] : [],
  ].map(([title,path])=>({title,path}));
  const cut={...h.cut,historical:h.at!==h.n};
  // Empty searches are a fixed set of suggestions. Fetch the same indexed
  // slice for every page, including when View all changes the page size.
  const suggest=!term;
  const winningTurn=sql`not exists (select from lineage y join rpe_v5.rpe_chronicle_turn newer
    on newer.world_id=t.world_id and newer.branch_id=y.branch_id and newer.turn_seq=t.turn_seq
      and newer.committed_state_seq<=y.cap where y.hop>l.hop)`;
  const pattern="%"+term.replace(/[\\%_]/g,"\\$&")+"%";
  const local=!cut.parentBranchId && !cut.historical;
  // On an unbranched live world the owner already has the exact current
  // name in the head index. Seat aliases still require a revision.
  const source=v.omniscient && local ? sql`select p.entity_id,p.kind,p.place_id,p.canonical_name,null::jsonb state_json
    from rpe_v5.rpe_kernel_head_ptr p where p.world_id=${c.w} and p.branch_id=${c.b} and p.reality_id=${h.r}
      and not p.deleted and p.state_seq<=${h.at}
      ${term ? sql`and p.canonical_name ilike ${pattern}` : sql``}
      ${suggest ? sql`order by p.entity_id limit ${suggestions}` : sql``}` :
    sql`select entity_id,kind,place_id,canonical_name,state_json from (${effective(sql,cut)}) e
      where not deleted and state_seq<=${h.at} and exists(select from lineage)
      ${term ? sql`and (canonical_name ilike ${pattern}
        ${v.omniscient ? sql`` : sql`or state_json->'aliases' @? '$[*].alias'`})` : sql``}`;
  // Only look up editorial receipts for candidate slugs. Re-select the
  // winner across all layers, so an old title cannot revive a deleted row.
  const titles=v.omniscient ? sql`a.title` : sql`coalesce(a.public_title,a.title)`;
  const candidates=term ? sql`a.slug in (
      select a.slug from lineage l join rpe_v5.rpe_wiki_article a using(branch_id)
      where a.world_id=${c.w} and a.state_seq<=l.cap and ${titles} ilike ${pattern}
      ${actor ? sql`union all select subject_id from matching_claims` : sql``})` : sql`true`;
  const ancestry=v.omniscient ? sql`lineage as materialized (select branch_id,max_seq cap,ord hop
    from (${kernelLineage(sql,cut)}) l)` : lineage(sql,s,v,h.at);
  const rows=await sql`with recursive ${ancestry},
    entities as not materialized (${source}),
    me as (select place_id,state_json from (${effective(sql,cut,false,actor)}) e where not deleted and kind='person'),
    memberships as (select to_entity_id from (
      select distinct on (relation_id) r.* from lineage l join rpe_v5.rpe_relation_rev r using(branch_id)
      where r.world_id=${c.w} and r.reality_id=${h.r} and r.state_seq<=l.cap
        and r.from_entity_id=${actor} order by relation_id,l.hop desc,r.state_seq desc
    ) r where not deleted and visibility='public' and relation_type in ('member_of','holds_office_in')
      and valid_from_clock_ms<=${h.clock} and (valid_until_clock_ms is null or valid_until_clock_ms>${h.clock})),
    origins as (select geological_self->'originLensIds' ids from (
      select c.* from lineage l join rpe_v5.rpe_cast_seat_config c using(branch_id)
      where c.world_id=${c.w} and c.actor_id=${actor} and c.state_seq<=l.cap
      order by l.hop desc,c.state_seq desc limit 1) seat where not deleted),
    people as (select entity_id,kind,${v.omniscient ? sql`canonical_name` : sql`coalesce((
      select a->>'alias' from jsonb_array_elements(state_json->'aliases') with ordinality names(a,n)
      where coalesce((a->>'validFromClockMs')::float8,'-Infinity')<=${h.clock}
        and coalesce((a->>'validUntilClockMs')::float8,'Infinity')>${h.clock}
        and (a->>'knownByScope'='public' or (a->>'knownByScope'<>'collective' and a->'knownBySeatIds' ?| ${keys}::text[])
          or (a->>'knownByScope'='collective' and a->'knownByCollectiveIds' ?| array(select to_entity_id from memberships)))
      order by case when a->>'knownByScope'<>'collective' and a->'knownBySeatIds' ?| ${keys}::text[] then 1
        when a->>'knownByScope'='collective' then 2 else 3 end,n limit 1),canonical_name)`} known_name
      from entities e where ${v.omniscient ? sql`true` : sql`(entity_id=${actor} or state_json#>>'{attributes,concealed}' is distinct from 'true'
        or state_json#>'{attributes,visibleToEntityIds}' ?| ${keys}::text[] or state_json#>'{attributes,knownBySeatIds}' ?| ${keys}::text[])
        and (entity_id=${actor} or state_json#>'{attributes,visibleToEntityIds}' ?| ${keys}::text[]
        or state_json#>>'{attributes,public}'='true' or state_json#>'{attributes,knownBySeatIds}' ?| ${keys}::text[]
        or (kind='place' and exists(select from me where me.place_id=e.entity_id
          or me.state_json#>'{attributes,cellsSeen}' ? e.entity_id)))
        and (kind<>'place' or state_json#>>'{attributes,cellId}' is null or exists(
          select from me where me.state_json#>'{attributes,cellsSeen}' ? (e.state_json#>>'{attributes,cellId}')))`}
      ${suggest ? sql`order by entity_id limit ${suggestions}` : sql``}),
    own_mind as (select distinct on (m.subject_id,m.claim_facet) m.subject_id,m.claim_md,m.retcon_fence_id,m.retcon_disposition,m.deleted
      from lineage l join rpe_v5.rpe_cast_belief m using(branch_id)
      where ${!!actor && !!term} and m.world_id=${c.w} and m.reality_id=${h.r} and m.actor_id=${actor}
        and m.subject_kind='wiki' and m.state_seq<=l.cap
      order by m.subject_id,m.claim_facet,l.hop desc,m.state_seq desc,m.belief_rev_id desc),
    matching_claims as materialized (select subject_id from own_mind m where not deleted
      and retcon_disposition is distinct from 'excised' and (retcon_fence_id is null or retcon_disposition='permitted_character_error')
      and claim_md ilike ${pattern} ${v.omniscient ? sql`` : sql`and ${safeNames(sql,sql`array[m.claim_md]`)}`}),
    latest as (${revisions(sql,s,candidates)}),
    docs as (select slug internal,${names(sql,v)} from latest where
      ${term ? sql`(${v.omniscient ? sql`title` : sql`coalesce(public_title,title)`} ilike ${pattern}
        ${actor ? sql`or slug in (select subject_id from matching_claims)` : sql``}) and` : sql``}
      ${visibleDoc(sql,v)}
      ${v.omniscient ? sql`` : sql`and (epistemic_tier='objective_truth' or (epistemic_tier='shared_belief' and
        case tier3_scope->>'scopeKind'
          when 'everyone' then true
          when 'place' then tier3_scope->'placeIds' ? (select place_id from me)
          when 'collective' then tier3_scope->'collectiveIds' ?| array(select to_entity_id from memberships)
          when 'origin_lens' then tier3_scope->'originLensIds' ?| array(select jsonb_array_elements_text(ids) from origins)
          else false end))`}
      ${suggest ? sql`order by latest.slug limit ${suggestions}` : sql``}),
    mounts as materialized (
      select b.blueprint_id,b.bundle_jsonb#>'{v54,studioBindings,entityInspectorTargets}' targets,b.bundle_jsonb->'tables' tables,b.bundle_jsonb ? 'extendsWorkspace' extension,
        spec->>'specId' spec_id,spec->>'title' title,
        spec->'queries'->(spec#>>'{workspace,query}')->>'tableId' primary_table,spec->'queries' queries
      from (${blueprintRows(sql,cut,"mount")}) b cross join lateral jsonb_array_elements(bundle_jsonb->'viewSpecs') spec
      where enabled and granularity<>'off' and spec->>'hostSlot'='world.systems.workspace' and state_seq<=${h.at}
        and (${v.omniscient} or spec->'audiences' ? 'pov_actor') and exists(select from lineage)),
    indexed as materialized (
      select distinct on (blueprint_id,t->>'tableId') blueprint_id,spec_id,t->>'tableId' table_id,string_to_array(t#>>'{omnibarIndex,label}','.') label
      from mounts cross join lateral jsonb_array_elements(tables) t where t ? 'omnibarIndex'
        and (${v.omniscient} or not (t ? 'audiences') or t->'audiences' ? 'pov_actor')
      order by blueprint_id,t->>'tableId',case when primary_table=t->>'tableId' then 0
        when exists(select from jsonb_each(queries) a where a.value->>'tableId'=t->>'tableId') then 1 else 2 end,spec_id),
    records as (select r.record_id,r.table_id,r.blueprint_id,r.data_jsonb #>> m.label title,m.spec_id from indexed m
      join (${blueprintRows(sql,cut,"record")}) r using(blueprint_id,table_id)
      where r.state_seq<=${h.at} ${v.omniscient ? sql`` : sql`and ${perceivedRecord(sql,actor)}`}
        ${term ? sql`and (r.data_jsonb #>> m.label) ilike ${pattern}` : sql``}
        ${suggest ? sql`order by r.blueprint_id,r.table_id,r.record_id limit ${suggestions}` : sql``}),
    turns as (${!term ? sql`select t.turn_seq n from lineage l cross join lateral (
      select t.turn_seq from rpe_v5.rpe_chronicle_turn t where t.world_id=${c.w} and t.branch_id=l.branch_id
        and t.turn_seq<=${h.cut.asOfTurnSeq} and t.committed_state_seq<=l.cap and ${winningTurn} and exists (
          select from rpe_v5.rpe_chronicle_beat b where b.world_id=t.world_id and b.branch_id=t.branch_id
            and b.turn_seq=t.turn_seq and b.take_id=t.active_take_id and b.reality_id=${h.r}
            and not case when b.part_name like 'player-%' or b.membrane_acl->>'side'='player'
              then t.exclude_player_input else t.exclude_ai_reply end
            and ${allowed(sql,sql`b.membrane_acl`,v)} and ${noHiddenTwin(sql,sql`b.membrane_acl->'digests'`,v)})
        order by t.turn_seq desc limit ${suggestions}) t order by n desc limit ${suggestions}` : sql`select distinct c.literary_turn_seq n from lineage l join rpe_v5.rpe_search_chunk c using(branch_id)
      join rpe_v5.rpe_chronicle_turn t on t.world_id=c.world_id and t.branch_id=c.branch_id and t.turn_seq=c.literary_turn_seq
        and t.committed_state_seq<=l.cap and starts_with(c.source_id,t.active_take_id||':')
      where c.world_id=${c.w} and c.reality_id=${h.r} and c.state_seq<=l.cap and c.literary_turn_seq<=${h.cut.asOfTurnSeq}
        and c.source_kind in ('beat','prose','dialogue') and (c.layer=2 or (${v.omniscient} and c.layer=1)) and ${allowed(sql,sql`c.membrane_acl`,v)}
        and ${winningTurn} and not case when ${playerChunk(sql)} then t.exclude_player_input else t.exclude_ai_reply end
        and ${noHiddenTwin(sql,sql`c.membrane_acl->'digests'`,v)}
        and (c.tsv_simple @@ plainto_tsquery('simple',${term}) or c.tsv_en @@ plainto_tsquery('english',${term}))`}),
    candidates(bucket,title,path,focus,record,tab) as (
      select 0,title,path,'','','' from jsonb_to_recordset(${JSON.stringify(links)}::text::jsonb) a(title text,path text)
      union all select 0,case when default_posture_mode='book_showrun' then 'Manuscript' else 'Play' end,'play','','',''
        from rpe_v5.rpe_world where world_id=${c.w}
      union all select 0,title,'world/systems/'||blueprint_id,spec_id,'','' from mounts where not extension
      union all select 1,known_name,case kind when 'person' then 'world/cast' when 'collective' then coalesce((
        select 'world/systems/'||blueprint_id||'/'||spec_id from mounts m cross join lateral jsonb_array_elements(m.targets) t
        where t->>'entityKind'='collective' and t->>'targetSpecId'=spec_id
        order by coalesce((t->>'priority')::float8,0) desc,blueprint_id limit 1),'world/cast')
        when 'place' then 'world/map' else 'world/belongings' end,case when kind='collective' then '' else entity_id end,'','' from people
      union all select 2,title,'world/wiki',slug,'','' from docs
      union all select 3,title,'world/systems/'||blueprint_id,spec_id,record_id,table_id from records
      union all select 4,'Turn #'||n,'play',n::text,'','' from turns
    ), matches as (select *,count(*) over(partition by bucket) total from candidates where title<>''
      and (bucket in (2,4) or strpos(lower(title),lower(${term}))>0)
      ${v.omniscient ? sql`` : sql`and (bucket not in (1,3) or ${safeNames(sql,sql`array[title,focus,record]`)})`}),
    ranked as (select *,row_number() over(partition by bucket order by title,path,focus,record,tab) n from matches
      ${after.length ? sql`where (title,path,focus,record,tab)>(${after[0]},${after[1]},${after[2]},${after[3]},${after[4]})` : sql``})
    select * from ranked where n<=${limit+1} order by bucket,n limit ${(limit+1)*buckets.length}`;
  const result:Record<string,Group>={};
  for (const [index,bucket] of buckets.entries()) {
    const page=rows.filter(r=>r.bucket===index),last=page[limit-1];
    const params=new URLSearchParams({omnibar:bucket,q:term,asOfStateSeq:String(h.at)});
    if (q.realityId) params.set("realityId",h.r);
    result[bucket]={totalCount:Number(page[0]?.total ?? 0),viewAllRoute:home+"/world?"+params,
      items:page.slice(0,limit).map(r=>({title:r.title,route:home+"/"+r.path.split("/").map(enc).join("/") +
        (index===4 ? "?turn="+r.focus : r.focus ? "/"+enc(r.focus) : "")+
        (r.record ? "/"+enc(r.record)+"?table="+enc(r.tab) : "")})),
      nextCursor:page.length>limit ? JSON.stringify([last.title,last.path,last.focus,last.record,last.tab]) : undefined};
  }
  return {...result,asOfStateSeq:h.at,membraneExcludedSlugs:null};
}

export const library: Route[] = [
  ...wikiSettings,
  route("POST",branch+"/omnibar","play",omnibar,findOmnibar,"main"),
  route("POST",branch+"/search","play",search,find,"main"),
  route("GET",articles,"play",read,wiki),
  route("GET",articles+"/:slug","play",read,wiki),
  route("POST",articles,"owner",create,change),
  route("PATCH",articles+"/:slug","owner",patch,change),
  route("GET",branch+"/wiki/perspectives/:actorId","play",obj({...page,...lens,q:opt(str()),subjectId:opt(id)}),async (c,q)=>{
    const h=await head(c,q),actorId=c.params.actorId;
    return readWikiPerspectives(c.sql,scope(c,h),actorId,{...q,asOfStateSeq:h.at,
      characterSeatId:q.characterSeatId ?? (q.lens==="character" ? actorId : undefined)});
  }),
  route("GET",wizard,"owner",inspect,inspectBindings),
  route("POST",wizard+"/preview","owner",inspect,inspectBindings,"main"),
  route("POST",wizard+"/apply","owner",obj({...revision,bindings:arr(binding,{minItems:1,maxItems:200}),retire:opt(bool())}),
    async (c,q)=>applyBindWizard(c.sql,scope(c,await head(c,q)),q)),
  route("POST",articles+"/:slug/retire-legacy-triggers","owner",obj(revision),
    async (c,q)=>retireLegacyTriggers(c.sql,scope(c,await head(c,q)),{...q,slug:c.params.slug})),
  route("POST",articles+"/:slug/retcon-fence","owner",obj({...revision,...fence}),async (c,q)=>{
    const {expectedHeadSeq,realityId,...input}=q;
    return changeRetconFence(c.sql,scope(c,await head(c,{realityId})),{slug:c.params.slug,fence:input,expectedHeadSeq});
  }),
  route("DELETE",articles+"/:slug/retcon-fence","owner",obj(revision),
    async (c,q)=>changeRetconFence(c.sql,scope(c,await head(c,q)),{...q,slug:c.params.slug,fence:null})),
  route("POST",articles+"/:slug/retcon-sweep","owner",obj({...sweepFields,choices:opt(choices)}),
    async (c,q)=>retconSweep(c.sql,scope(c,await head(c,q)),{...q,slug:c.params.slug})),
  route("POST",sweep+"/preview","owner",obj({...sweepFields,slug:id}),
    async (c,q)=>retconSweep(c.sql,scope(c,await head(c,q)),q),"main"),
  route("POST",sweep+"/apply","owner",obj({...sweepFields,slug:id,choices}),
    async (c,q)=>retconSweep(c.sql,scope(c,await head(c,q)),q)),
  route("GET",locks,"owner",obj(page),async (c,q) => {
    const { sql } = c, h = await head(c,q), limit = q.limit ?? 50;
    const rows = await sql`${lockRevisions(sql,h.cut,undefined,q.cursor)} LIMIT ${limit+1}`;
    return slice(rows.map(r => wire({ ...r,branch_id:r.branch_id || null })),limit,r => r.lockId,h.at,h.r,h.cut.asOfTurnSeq);
  }),
  route("GET",locks+"/:lockId","owner",obj({ realityId:page.realityId,asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq }),async (c,q)=>{
    const { sql } = c, h = await head(c,q);
    const row = one(await sql`${lockRevisions(sql,h.cut,c.params.lockId)} LIMIT 1`);
    return wire({ ...row,branch_id:row.branch_id || null });
  }),
  route("POST",locks,"owner",obj({ ...revision,subject:label,scopeTags:opt(arr(id)),forbiddenResolutionClaims:opt(arr(label)),
    lockTier:opt(lockTierSchema),worldWide:opt(bool()) }),
    async (c,q)=>{
      const lock = { worldId:c.w,branchId:q.worldWide ? null : c.b,lockTier:q.lockTier ?? "hard_mystery_lock",lockId:key(),subject:q.subject,scopeTags:q.scopeTags ?? [],
        forbiddenResolutionClaims:q.forbiddenResolutionClaims ?? [],lockedBy:"owner" as const };
      return { ...lock,status:"locked",branchId:q.worldWide ? null : shortId(c.b),...await createProtectedUnknown(c.sql,{ ...await write(c,q),lock }) };
    }),
  route("PATCH",locks+"/:lockId","owner",obj({ ...revision,status:oneOf(["released"]),confirmProtectedUnlock:opt(bool()) }),async (c,q)=>
    ({ ...await releaseProtectedUnknown(c.sql,{ ...await write(c,q),lockId:c.params.lockId }),status:q.status,lockId:c.params.lockId })),
  route("DELETE",articles+"/:slug","owner",obj(revision),async (c,q)=>{
    const result = await deleteWikiArticle(c.sql,scope(c,await head(c,q)),{ ...q,slug:c.params.slug });
    return { ...result,headSeq:result.turnSeq };
  }),
  route("GET",collections,"owner",obj({...page,q:opt(str({maxLength:512}))}),async(c,q)=>{
    const {sql}=c,h=await head(c,q),s=scope(c,h),limit=q.limit ?? 50;
    // Count only winning revisions. A moved or deleted child masks the parent
    // before the book filter. Preserve the single global enabled review count.
    const rows=await sql`with ${lineage(sql,s,requireOwner(s),h.at)},
      collections as materialized (${shelf(sql,s,"collection",true)}),
      page as materialized (select collection_id,title,enabled,activation_rule from collections
        where not deleted and collection_id>${q.cursor ?? ""}
          ${q.q ? sql`and strpos(lower(title),lower(${q.q}))>0` : sql``} order by collection_id limit ${limit+1}),
      latest as (${revisions(sql,s)}), counts as materialized (
        select latest.collection_id,count(*)::int entries,count(*) filter(where needs_public_review)::int reviews,
          count(*) filter(where needs_public_review and ${inEnabledCollection(sql)})::int enabled_reviews,
          sum(ceil(octet_length(markdown_template)/4.0)) filter(where p.enabled and ${entryEnabled(sql)} and
            native_activation->>'presencePolicy'<>'reference_only') tokens
        from latest left join page p using(collection_id)
        where not latest.deleted and (p.collection_id is not null or needs_public_review) group by latest.collection_id)
      select p.*,entries,reviews,enabled_reviews,tokens,total from
        (select coalesce(sum(enabled_reviews),0)::int total from counts) totals
        left join page p on true left join counts using(collection_id) order by p.collection_id limit ${limit+1}`;
    const items=rows.filter(r=>r.collection_id!=null).map(r=>({collectionId:r.collection_id,title:r.title,
      enabled:r.enabled,archived:!r.enabled,activationRule:r.activation_rule,entryCount:r.entries ?? 0,
      needsPublicReviewCount:r.enabled_reviews ?? 0,reviewCount:r.reviews ?? 0,activeTokens:Number(r.tokens ?? 0),
      activeZone2Tokens:Number(r.tokens ?? 0)}));
    return {...slice(items,limit,r=>r.collectionId,h.at,h.r,h.cut.asOfTurnSeq),needsPublicReviewCount:rows[0].total};
  }),
  route("GET",collections+"/:collectionId","owner",obj({ realityId:opt(id) }),async (c,q)=>wire(await getCollection(c,q))),
  route("POST",collections,"owner",obj({ ...collection,collectionId:opt(id),title:label }),async (c,q)=>{
    const input = { ...q,collectionId:q.collectionId ?? key(),enabled:q.enabled ?? true };
    return { ...input,headSeq:await upsertWikiCollection(c.sql,scope(c,await head(c,q)),input) };
  }),
  route("PATCH",collections+"/:collectionId","owner",obj({ ...collection,title:opt(label) }),async (c,q)=>{
    const h = await head(c,q),old = await getCollection(c,q);
    const input = { collectionId:c.params.collectionId,title:q.title ?? old.title,enabled:q.enabled ?? old.enabled,
      activationRule:q.activationRule ?? (typeof old.activation_rule==="object" && old.activation_rule!==null &&
        "mode" in old.activation_rule ? old.activation_rule : undefined) };
    return { ...input,headSeq:await upsertWikiCollection(c.sql,scope(c,h),{ ...input,expectedHeadSeq:q.expectedHeadSeq ?? h.n }) };
  }),
  route("DELETE",collections+"/:collectionId","owner",obj(revision),
    async (c,q)=>deleteWikiCollection(c.sql,scope(c,await head(c,q)),{...q,collectionId:c.params.collectionId})),
  route("GET",modules,"owner",obj({...page,q:opt(str({maxLength:512}))}),async(c,q)=>{
    const h=await head(c,q);
    return {...await listBranchModules(c.sql,scope(c,h),q.cursor,q.limit,q.q,h.at),
      asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r};
  }),
  route("POST",modules,"owner",obj({ ...revision,moduleId:opt(id),label,collectionId:id,toneOverlay:opt(map(str())),
    blueprintActivation:opt(map(bool())),sovereigntyPreset:opt(sovereigntyProfileSchema) }),async (c,q)=>{
    const input = { ...q,moduleId:q.moduleId ?? key(),toneOverlay:q.toneOverlay ?? {} };
    return { ...input,headSeq:await upsertBranchModule(c.sql,scope(c,await head(c,q)),input) };
  }),
  route("PATCH",modules+"/:moduleId","owner",obj({ ...revision,enabled:bool() }),async (c,q)=>{
    const result = await toggleBranchModule(c.sql,scope(c,await head(c,q)),{ ...q,moduleId:c.params.moduleId });
    return { ...result,headSeq:result.turnSeq };
  }),
  route("GET",templates,"owner",list,async (c,q)=>await listWikiTemplates(c.sql,scope(c,await head(c,q)),q.cursor,q.limit)),
  route("POST",templates+"/:templateId/instantiate","owner",obj({ ...revision,slugPrefix:id,title:label,handlePrefix:id,
    firstNumber:opt(seq),entityId:id,entityBindings:opt(map(id)),collectionId:opt(id) }),async (c,q)=>{
    const result = await instantiateWikiTemplate(c.sql,scope(c,await head(c,q)),{ ...q,templateId:c.params.templateId });
    return { ...result,headSeq:result.turnSeq };
  }),
  route("GET",branch+"/canon-proposals","owner",obj({ status:opt(oneOf(["pending","approved","rejected"])),
    ...page,q:opt(str({maxLength:512})) }),async(c,q)=>{
    const {sql}=c,h=await head(c,q),after=q.cursor && position(q.cursor),limit=q.limit ?? 50;
    const rows=await sql`select proposal_id,state_seq,literary_turn_seq turn_seq,expected_canon_rev,created_at,
      before_slice "before",after_slice "after",status from rpe_v5.rpe_canon_proposal
      where world_id=${c.w} and branch_id=${c.b} and after_slice->>'realityId'=${h.r}
        and status=${q.status ?? "pending"} and state_seq<=${h.at}
        ${after ? sql`and (created_at,proposal_id)>(${after.order},${after.id})` : sql``}
        ${q.q ? sql`and strpos(lower(after_slice::text),lower(${q.q}))>0` : sql``}
      order by created_at,proposal_id limit ${limit+1}`;
    return slice(rows.map(wire),limit,r=>r.createdAt+":"+r.proposalId,h.at,h.r,h.cut.asOfTurnSeq);
  }),
  ...(["approve","reject"] as const).map(decision=>route("POST",branch+"/canon-proposals/:proposalId/"+decision,
    "owner",obj({ realityId:opt(id),expectedCanonRev:seq }),async (c,q)=>await resolveCanonProposal(c.sql,scope(c,await head(c,q)),
      { ...q,proposalId:c.params.proposalId,decision }))),
  route("GET",branch+"/world-upgrade-preview","owner",list,async (c,q)=>await previewWorldUpgrade(c.sql,scope(c,await head(c,q)),q.cursor,q.limit),"terminal"),
  route("POST",branch+"/world-upgrade-apply","owner",obj({ realityId:opt(id),expectedHeadSeq:seq,expectedCanonRev:seq,
    after:opt(id),choices:arr(obj({ kind:oneOf(["article","entity"]),id,choice:oneOf(["keep_played","pull_world_edit"]) })) }),
    async (c,q)=>await applyWorldUpgrade(c.sql,scope(c,await head(c,q)),q),"terminal"),
  route("POST",branch+"/wiki/simulate-activation","simulate",simulate,activation,"main"),
  route("POST",macros+"/evaluate","play",evaluate,evaluateTemplate,"main"),
  route("GET",macros+"/autocomplete","play",obj({...context,prefix:str({maxLength:128}),allowLegacyOutlets:flag}),async (c,q)=>{
    const h=await head(c,q),sql=c.sql,s=scope(c,h),v=viewer(s);
    const pinned={...q,asOfStateSeq:h.at};
    const base=await autocomplete(c,pinned);
    const groups=base.groups.filter(g=>g.group!=="Wiki Outlets");
    if (q.allowLegacyOutlets!=="true") return {groups};
    const prefix=q.prefix.trimStart().replace(/^\{\{\s*/,"").toLowerCase();
    const rows=await sql`with ${lineage(sql,s,v,h.at)}, latest as (${revisions(sql,s)})
      select distinct 'outlet::'||(legacy_trigger_facet->>'outletName') symbol
      from latest where ${visibleDoc(sql,v)} and ${outletProvider(sql)}
        and starts_with('outlet::'||lower(legacy_trigger_facet->>'outletName'),${prefix}) order by 1 limit 200`;
    return {groups:[...groups,{group:"Legacy Outlets",label:"Legacy Outlets",symbols:rows.map(r=>r.symbol)}]};
  }),
];
