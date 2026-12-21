// API §§6, 8. Filter visibility in SQL before ranking, and render Wiki text through the same evaluator as previews.
import { arr, bool, map, int, num, obj, oneOf, opt, str, type Schema, type Static } from "@earendil-works/pi-schema";
import { nativeCanonActivationSchema, tier3SharedBeliefScopeSchema, wikiEpistemicTierSchema,
  lockTierSchema, canonActivationRuleSchema, sovereigntyProfileSchema, macroSurfaceSchema, ontologicalLayerSchema } from "../../kernel/types";
import { AsyncLocalStorage } from "node:async_hooks";
import { defineMacroOperations, type MacroAudience, type MacroEvalContext, type MacroResolver } from "../../macros";
import { evaluateMacroForAudiences } from "../../macros/evaluator/preview";
import { defineSyncOp, TRANSFERABLE_THRESHOLD_BYTES, type ControlMainCtx } from "../../supervisor";
import { macroContext, outletProvider, projection } from "../../wiki/compiler/projection";
import { compileMacro } from "../../macros/parser/cache";
import { hybridSearch } from "../../wiki/search";
import { compileWikiArticle, upsertWikiArticle } from "../../wiki/compiler";
import { simulateBeatActivation, curateActivatedCanon } from "../../wiki/activation";
import { applyBindWizard, previewBindWizard, retireLegacyTriggers } from "../../wiki/activation/bind";
import { scanText } from "../../wiki/activation/rules";
import { changeRetconFence, retconSweep } from "../../wiki/compiler/sweep";
import { readWikiPerspectives, wikiAttributions } from "../../wiki/compiler/perspectives";
import { createProtectedUnknown, releaseProtectedUnknown, lockRevisions } from "../../kernel/entities";
import { listWikiTemplates, instantiateWikiTemplate } from "../../wiki/templates";
import { listWikiCollections, upsertWikiCollection, deleteWikiCollection, collectionView, listBranchModules, upsertBranchModule, toggleBranchModule } from "../../wiki/modules";
import { previewWorldUpgrade, applyWorldUpgrade, listCanonProposals, resolveCanonProposal } from "../../wiki/proposals";
import { deleteWikiArticle, currentArticle, names, revisions, visibleDoc } from "../../wiki/compiler/articles";
import { lineage, viewer } from "../../wiki/search/scope";
import { branch, write, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  shortId, slice, wire, world, type Context, type Route } from "../server/wire";
import { autocomplete, scope } from "../server/template";

const articles = branch + "/wiki/articles", locks = branch + "/protected-unknowns", macros = world + "/macros";
const lens = { lens: opt(oneOf(["omniscient","spoiler_safe","character"])), characterSeatId: opt(id) };
const flag = opt(oneOf(["true","false"]));
const read = obj({ ...page,...lens,compareTurnSeq:opt(seq),tier:opt(wikiEpistemicTierSchema),collectionId:opt(id),
  retconsOnly:flag,needsPublicReview:flag,q:opt(str()),placeId:opt(id) });
const fence = { fenceId:opt(id),supersededClaim:label,canonicalTruth:label,effectiveTurnSeq:seq,
  visibility:oneOf(["public_continuity","behind_curtain"]),entityRefs:arr(id) };
const fields = { ...revision,collectionId:opt(id),entityId:opt(id),humanHandle:opt(id),publicTitle:opt(label),publicSlug:opt(id),
  epistemicTier:opt(oneOf(["objective_truth","meta_secret","shared_belief"])),nativeActivation:opt(nativeCanonActivationSchema),
  tier3Scope:opt(tier3SharedBeliefScopeSchema),retconFence:opt(obj(fence)),needsPublicReview:opt(bool()) };
const create = obj({ ...fields,slug: id,title: label,markdownTemplate: str() });
const patch = obj({ ...fields,title: opt(label),markdownTemplate: opt(str()) });
const search = obj({ ...lens,...page,query: label,layers: opt(arr(ontologicalLayerSchema,{ minItems: 1,maxItems: 4 })),
  fromTurnSeq: opt(seq),toTurnSeq: opt(seq),fromClockMs: opt(num()),toClockMs: opt(num()),placeSubtreeId: opt(id),
  speakerIds: opt(arr(id)),entityIds: opt(arr(id)),blueprintId: opt(id),branchScope: opt(oneOf(["current","all"])),limit: opt(int({ minimum: 1,maximum: 50 })) });
const simulate = obj({ ...lens,...page,sampleText: str(), placeId: opt(id), presentEntityIds: opt(arr(id)) });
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
    const result = await upsertWikiArticle(tx, s, {
      ...old, ...q, slug, markdownTemplate, title:q.title ?? old!.title,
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
      latest as (${revisions(sql,s)}), visible as (
        select ${names(sql,v)},epistemic_tier,collection_id,state_seq,literary_turn_seq,tier3_scope
          ${v.omniscient ? sql`,needs_public_review,(retcon_fence is not null and
            not coalesce((retcon_fence->>'retracted')::boolean,false)) as has_retcon` : sql``}
        from latest where ${visibleDoc(sql,v)}
      )
      select * from visible where slug>${q.cursor ?? ""}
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
  const { comparison, ...article } = await compileWikiArticle(sql, s, {
    ...q, worldClockMs:h.clock,slugOrHandle: params.slug, lens: q.lens ?? (v.omniscient ? "omniscient" : "spoiler_safe"), asOfTurnSeq:h.cut.asOfTurnSeq,asOfStateSeq:h.at,
  });
  function view({ backlinkDetails, ...row }: NonNullable<typeof comparison>) {
    return { ...row, branchId: row.branchId && shortId(row.branchId), backlinks: backlinkDetails,
      protectedUnknowns: v.omniscient ? row.protectedUnknowns : undefined };
  }
  return { ...view(article), membraneExcludedSlugs:v.omniscient ? [] : null, compare: comparison && view(comparison) };
}

async function activation(c: Context, q: Static<typeof simulate>) {
  const h=await head(c,q),initial=scope(c,h),turnSeq=h.cut.asOfTurnSeq+1;
  const v=viewer(initial,q.lens,q.characterSeatId);
  const s=v.omniscient ? initial : {...initial,viewerSeatId:v.seat,veilState:"down" as const};
  const sample=scanText(q.sampleText);
  const result=await simulateBeatActivation(c.sql,s,{
    ...q,allAudiences:v.omniscient,turnSeq,asOfStateSeq:h.at,worldClockMs:h.clock,
    queryEmbedding:sample.trim() ? await c.embedQuery?.(c,sample) : undefined,
  });
  const key=(a:typeof result.activated[number])=>JSON.stringify([a.rank,a.slug,a.attribution?.axis,a.attribution?.id]);
  const offset=q.cursor ? result.activated.findIndex(a=>key(a)===q.cursor)+1 : 0;
  if (q.cursor && !offset) invalid();
  const {items,...page}=slice(result.activated.slice(offset),q.limit ?? 200,key,h.at,h.r,h.cut.asOfTurnSeq);
  return { ...result,...page,activated:items,partial:!!page.nextCursor,delivery:curateActivatedCanon(turnSeq,items),
    estimatedTokens:result.zone2Tokens };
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
  disposition:oneOf(["align","excise","leave_unaware"])}),{minItems:1,maxItems:200});

const collections = branch+"/wiki/collections",modules = branch+"/branch-modules",templates = branch+"/wiki/templates";
const list = obj({ limit:page.limit,cursor:page.cursor,realityId:opt(id) });
const collection = { ...revision,enabled:opt(bool()),activationRule:opt(canonActivationRuleSchema) };
async function getCollection(c: Context,q:{ realityId?:string }) {
  const { sql,params } = c,s = scope(c,await head(c,q));
  return one(await sql`with ${lineage(sql,s,viewer(s))} select * from (${collectionView(sql,s)}) view
    where collection_id=${params.collectionId} limit 1`);
}
export const library: Route[] = [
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
  route("GET",collections,"owner",list,async (c,q)=>await listWikiCollections(c.sql,scope(c,await head(c,q)),q.cursor,q.limit)),
  route("GET",collections+"/:collectionId","owner",obj({ realityId:opt(id) }),async (c,q)=>wire(await getCollection(c,q))),
  route("POST",collections,"owner",obj({ ...collection,collectionId:opt(id),title:label }),async (c,q)=>{
    const input = { ...q,collectionId:q.collectionId ?? key(),enabled:q.enabled ?? true };
    return { ...input,headSeq:await upsertWikiCollection(c.sql,scope(c,await head(c,q)),input) };
  }),
  route("PATCH",collections+"/:collectionId","owner",obj({ ...collection,title:opt(label) }),async (c,q)=>{
    const h = await head(c,q),old = await getCollection(c,q);
    const input = { collectionId:c.params.collectionId,title:q.title ?? old.title,enabled:q.enabled ?? old.enabled,
      activationRule:q.activationRule ?? old.activation_rule ?? undefined };
    return { ...input,headSeq:await upsertWikiCollection(c.sql,scope(c,h),{ ...input,expectedHeadSeq:q.expectedHeadSeq ?? h.n }) };
  }),
  route("DELETE",collections+"/:collectionId","owner",obj(revision),
    async (c,q)=>deleteWikiCollection(c.sql,scope(c,await head(c,q)),{...q,collectionId:c.params.collectionId})),
  route("GET",modules,"owner",list,async (c,q)=>await listBranchModules(c.sql,scope(c,await head(c,q)),q.cursor,q.limit)),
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
    realityId:opt(id),limit:page.limit }),async (c,q)=>await listCanonProposals(c.sql,scope(c,await head(c,q)),q.status,q.limit)),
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
