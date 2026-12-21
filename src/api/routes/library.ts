// API §§6, 8. Filter visibility in SQL before ranking, and render Wiki text through the same evaluator as previews.
import { arr, bool, map, int, num, obj, oneOf, opt, str, type Schema, type Static } from "@earendil-works/pi-schema";
import { lockTierSchema, canonActivationRuleSchema, sovereigntyProfileSchema, macroSurfaceSchema, ontologicalLayerSchema } from "../../kernel/types";
import type { MacroAudience } from "../../macros";
import { compileMacro } from "../../macros/parser/cache";
import { hybridSearch } from "../../wiki/search";
import { compileWikiArticle, manualRule, upsertWikiArticle } from "../../wiki/compiler";
import { simulateBeatActivation, curateActivatedCanon } from "../../wiki/activation";
import { createProtectedUnknown, releaseProtectedUnknown, lockRevisions } from "../../kernel/entities";
import { listWikiTemplates, instantiateWikiTemplate } from "../../wiki/templates";
import { listWikiCollections, upsertWikiCollection, collectionView, listBranchModules, upsertBranchModule, toggleBranchModule } from "../../wiki/modules";
import { previewWorldUpgrade, applyWorldUpgrade, listCanonProposals, resolveCanonProposal } from "../../wiki/proposals";
import { advance, receipt } from "../../wiki/search/scope";
import { deleteWikiArticle, currentArticle, revisions, visibleDoc } from "../../wiki/compiler/articles";
import { lineage, viewer } from "../../wiki/search/scope";
import { branch, ref, write, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  shortId, slice, wire, world, type Context, type Route } from "../server/wire";
import { autocomplete, preview, scope } from "../server/template";

const articles = branch + "/wiki/articles", locks = branch + "/protected-unknowns", macros = world + "/macros";
const lens = { lens: opt(oneOf(["omniscient","spoiler_safe","character"])), characterSeatId: opt(id) };
const read = obj({ ...page,...lens,compareTurnSeq: opt(seq) });
const fields = { ...revision,collectionId: opt(id),entityId: opt(id),humanHandle: opt(id),activationRule: opt(canonActivationRuleSchema) };
const create = obj({ ...fields,slug: id,title: label,markdownTemplate: str() });
const patch = obj({ ...fields,title: opt(label),markdownTemplate: opt(str()) });
const search = obj({ ...lens,...page,query: label,layers: opt(arr(ontologicalLayerSchema,{ minItems: 1,maxItems: 4 })),
  fromTurnSeq: opt(seq),toTurnSeq: opt(seq),fromClockMs: opt(num()),toClockMs: opt(num()),placeSubtreeId: opt(id),
  speakerIds: opt(arr(id)),blueprintId: opt(id),branchScope: opt(oneOf(["current","all"])),limit: opt(int({ minimum: 1,maximum: 50 })) });
const simulate = obj({ sampleText: str(), placeId: opt(id), presentEntityIds: opt(arr(id)) });
const context = { branchId:id,realityId:opt(id),asOfTurnSeq:opt(seq),surface:macroSurfaceSchema };
const audience: Schema<MacroAudience> = { type:"string",pattern:"^(omniscient|spoiler_safe|character:[a-zA-Z0-9_@.:-]+)$" };
const evaluate = obj({ ...context,template:str(),cacheZone:opt(oneOf([0,1,2,3])),
  audiences:arr(audience,{ minItems:1,maxItems:64 }) });

async function find(c: Context, q: Static<typeof search>) {
  const h = await head(c, q), limit = q.limit ?? 25;
  const queryEmbedding = await c.embedQuery?.(c, q.query);
  const result = await hybridSearch(c.sql, scope(c, h), { ...q, queryEmbedding, limit, asOfTurnSeq: h.at });
  const items = result.items.map(({ bodyText, branchId, ...hit }) => ({
    ...hit, snippet: bodyText, rank: hit.score, branchId: shortId(branchId), realityId: h.r,
  }));
  const page = slice(items, limit, row => row.rank + "/" + row.chunkId, h.at, h.r, h.cut.asOfTurnSeq);
  return { ...page, nextCursor: page.nextCursor ?? result.nextCursor, modalitiesUsed: result.modalitiesUsed };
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
    const activationRule = q.activationRule ?? old?.activationRule ?? { ...manualRule, audienceLayers: ["gm"] };
    const result = await upsertWikiArticle(tx, s, {
      ...old, ...q, slug, markdownTemplate, title: q.title ?? old!.title, activationRule,
      membraneAcl: { visibility: activationRule.audienceLayers.includes("public_cast") ? "public" : "secret" },
      expectedHeadSeq: q.expectedHeadSeq ?? h.n, worldClockMs: h.clock,
    });
    const row = one(await tx`select * from rpe_v5.rpe_wiki_article where world_id=${w} and branch_id=${b} and slug=${slug}
      order by state_seq desc limit 1`);
    c.signal.throwIfAborted();
    return { ...wire(row), receiptId: result.receiptId, headSeq: result.turnSeq };
  });
}

async function wiki(c: Context, q: Static<typeof read>) {
  const { sql, params } = c, h = await head(c, q), limit = q.limit ?? 25, s = scope(c, h);
  const v = viewer(s, q.lens, q.characterSeatId);
  if (!params.slug) {
    const rows = await sql`with ${lineage(sql, s, v, h.at)},
      latest as (${revisions(sql, s, sql`a.slug>${q.cursor ?? ""}`)})
      select slug,doc->>'title' title,turn_seq from latest where ${visibleDoc(sql, v)} order by slug limit ${limit + 1}`;
    return slice(rows.map(wire), limit, row => row.slug, h.at, h.r, h.cut.asOfTurnSeq);
  }
  if (q.compareTurnSeq != null && q.compareTurnSeq > h.n) invalid();
  const { comparison, ...article } = await compileWikiArticle(sql, s, {
    ...q, slugOrHandle: params.slug, lens: q.lens ?? (v.omniscient ? "omniscient" : "spoiler_safe"), asOfTurnSeq: h.at,
  });
  function view({ backlinkDetails, ...row }: NonNullable<typeof comparison>) {
    return { ...row, branchId: row.branchId && shortId(row.branchId), backlinks: backlinkDetails,
      protectedUnknowns: v.omniscient ? row.protectedUnknowns : undefined };
  }
  return { ...view(article), compare: comparison && view(comparison) };
}

async function activation(c: Context, q: Static<typeof simulate>) {
  const h = await head(c, {}), s = scope(c, h), turnSeq = h.at + 1;
  const result = await simulateBeatActivation(c.sql, s, {
    ...q, allAudiences: viewer(s).omniscient, turnSeq, worldClockMs: h.clock,
    queryEmbedding: await c.embedQuery?.(c, q.sampleText),
  });
  const page = slice(result.activated, 200, a => a.slug, h.at, h.r, h.cut.asOfTurnSeq);
  return { ...result, activated: page.items, partial: !!page.nextCursor, delivery: curateActivatedCanon(turnSeq, page.items),
    estimatedTokens: result.activated.reduce((sum, a) => sum + a.estimatedTokens, 0) };
}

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
  route("DELETE",collections+"/:collectionId","owner",obj(revision),async (c,q)=>{
    const s = scope(c,await head(c,q)),collectionId = c.params.collectionId;
    return await c.sql.begin(async tx=>{
      const at = await advance(tx,s,q);
      const [old] = await tx`delete from rpe_v5.rpe_wiki_collection where world_id=${c.w} and branch_id=${c.b}
        and collection_id=${collectionId} returning *`;
      if (!old) missing();
      await receipt(tx,s,at,"wiki.collection.delete",{ record:old },{ collectionId });
      return { collectionId,deleted:true,headSeq:at.seq };
    });
  }),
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
  route("POST",macros+"/evaluate","play",evaluate,preview,"main"),
  route("GET",macros+"/autocomplete","play",obj({ ...context,prefix:str({ maxLength:128 }) }),autocomplete),
];
