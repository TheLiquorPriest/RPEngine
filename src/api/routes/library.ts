// API §§6, 8. Filter visibility in SQL before ranking, and render Wiki text through the same evaluator as previews.
import { arr, int, num, obj, oneOf, opt, str, type Schema, type Static } from "@earendil-works/pi-schema";
import { canonActivationRuleSchema, macroSurfaceSchema, ontologicalLayerSchema } from "../../kernel/types";
import { compileMacro, type MacroAudience } from "../../macros";
import { compileWikiArticle, curateActivatedCanon, hybridSearch, manualRule, simulateBeatActivation, upsertWikiArticle } from "../../wiki";
import { currentArticle, revisions, visibleDoc } from "../../wiki/compiler/articles";
import { lineage, viewer } from "../../wiki/search/scope";
import { branch, commit, head, id, invalid, key, label, missing, one, page, revision, route, seq,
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
  const page = slice(items, limit, row => row.rank + "/" + row.chunkId, h.at, h.r);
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
    const row = one(await tx`select * from rpe_v5.rpe_wiki_article where world_id=${w} and branch_id=${b} and slug=${slug}`);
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
    return slice(rows.map(wire), limit, row => row.slug, h.at, h.r);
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
  const page = slice(result.activated, 200, a => a.slug, h.at, h.r);
  return { ...result, activated: page.items, partial: !!page.nextCursor, delivery: curateActivatedCanon(turnSeq, page.items),
    estimatedTokens: result.activated.reduce((sum, a) => sum + a.estimatedTokens, 0) };
}

export const library: Route[] = [
  route("POST",branch+"/search","play",search,find,"main"),
  route("GET",articles,"play",read,wiki),
  route("GET",articles+"/:slug","play",read,wiki),
  route("POST",articles,"owner",create,change),
  route("PATCH",articles+"/:slug","owner",patch,change),
  route("GET",locks,"owner",obj({ cursor:page.cursor,limit:page.limit }),async ({ sql,w,b },q) =>
    (await sql`select * from rpe_v5.rpe_protected_unknown where world_id=${w} and (branch_id=${b} or branch_id is null)
      and lock_id>${q.cursor ?? ""} order by lock_id limit ${q.limit ?? 50}`).map(wire)),
  route("POST",locks,"owner",obj({ ...revision,subject:label,scopeTags:opt(arr(id)),forbiddenResolutionClaims:opt(arr(label)) }),
    (c,q) => commit(c,q,"protect",async ({ tx }) => {
      const row = one(await tx`insert into rpe_v5.rpe_protected_unknown
        (lock_id,world_id,branch_id,subject,scope_tags,forbidden_resolution_claims,locked_by,created_at)
        values (${key()},${c.w},${c.b},${q.subject},${q.scopeTags ?? []}::text[],${q.forbiddenResolutionClaims ?? []}::text[],'owner',${Date.now()})
        returning *`);
      return { after:wire(row),summary:"Protected an unknown." };
    })),
  route("POST",branch+"/wiki/simulate-activation","simulate",simulate,activation,"main"),
  route("POST",macros+"/evaluate","play",evaluate,preview,"main"),
  route("GET",macros+"/autocomplete","play",obj({ ...context,prefix:str({ maxLength:128 }) }),autocomplete),
];
