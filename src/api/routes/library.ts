// API §§6, 8. Filter visibility in SQL before ranking, and render Wiki text through the same evaluator as previews.
import { arr, int, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { canonActivationRuleSchema, macroSurfaceSchema, ontologicalLayerSchema } from "../../kernel/types";
import { ancestry, branch, commit, head, id, invalid, key, label, missing, one, page, revision, route, seq,
  slice, wire, world, type Context, type Route } from "../server/wire";
import { environment, scan } from "../server/template";
import { revisions } from "../server/entities";

const articles = branch + "/wiki/articles", locks = branch + "/protected-unknowns", macros = world + "/macros";
const lens = { lens: opt(oneOf(["omniscient","spoiler_safe","character"])), characterSeatId: opt(id) };
const read = obj({ ...page,...lens,compareTurnSeq: opt(seq) });
const fields = { ...revision,collectionId: opt(id),entityId: opt(id),humanHandle: opt(id),activationRule: opt(canonActivationRuleSchema) };
const create = obj({ ...fields,slug: id,title: label,markdownTemplate: str() });
const patch = obj({ ...fields,title: opt(label),markdownTemplate: opt(str()) });
const search = obj({ ...lens,...page,query: label,layers: opt(arr(ontologicalLayerSchema,{ minItems: 1,maxItems: 4 })),
  fromTurnSeq: opt(seq),toTurnSeq: opt(seq),fromClockMs: opt(num()),toClockMs: opt(num()),placeSubtreeId: opt(id),
  speakerIds: opt(arr(id)),blueprintId: opt(id),branchScope: opt(oneOf(["current","all"])),limit: opt(int({ minimum: 1,maximum: 50 })) });
const context = { branchId: id, realityId: opt(id), asOfTurnSeq: opt(seq),surface: macroSurfaceSchema };
const evaluate = obj({ ...context,template: str(),cacheZone: opt(oneOf([0,1,2,3])),
  audiences: arr(str({ pattern: "^(omniscient|spoiler_safe|character:[a-zA-Z0-9_@.:-]+)$" }),{ minItems: 1,maxItems: 64 }) });

function audience(c: Context,q: Static<typeof read>) {
  if (q.lens === "character" && !q.characterSeatId || q.characterSeatId && q.lens !== "character") invalid();
  return q.lens === "character" ? "character:"+q.characterSeatId : q.lens ??
    (c.viewer.veilPolicy === "open" ? "omniscient" : c.viewer.seatId ? "character:"+c.viewer.seatId : "spoiler_safe");
}
async function find(c: Context,q: Static<typeof search>) {
  const { sql,w } = c,h = await head(c,q), limit = q.limit ?? 25;
  const lens = audience(c,q), open = lens === "omniscient", seat = lens.startsWith("character:") ? lens.slice(10) : "";
  if (q.cursor && !/^[0-9.e+-]+\/[0-9a-f-]+$/.test(q.cursor)) invalid();
  const [rank,chunk] = q.cursor?.split("/") ?? [];
  const rows = await sql`with recursive scope as (${q.branchScope === "all" ?
    sql`select branch_id bid,head_seq cap from rpe_v5.rpe_branch where world_id=${w} and disposition='live'` : ancestry(sql,h)}),
    ${q.placeSubtreeId ? sql`tree(id) as (select ${q.placeSubtreeId}::text union select p.entity_id from tree join
      rpe_v5.rpe_kernel_head_ptr p on p.place_id=tree.id where branch_id=${c.b} and reality_id=${h.r} and kind='place' and not deleted),` : sql``}
    terms as (select websearch_to_tsquery('english',${q.query}) en,websearch_to_tsquery('simple',${q.query}) simple),
    visible as not materialized (select a.*,en,simple from scope join rpe_v5.rpe_search_chunk a
      on a.branch_id=bid and turn_seq<=cap cross join terms where world_id=${w} and reality_id=${h.r}
      and layer=any(${q.layers ?? (open ? [1,2,3,4] : [2,3])}::smallint[])
      and (${open} or membrane_acl->>'public'='true' or membrane_acl->'seatIds' ? ${seat})
      and turn_seq between ${q.fromTurnSeq ?? 0} and ${q.toTurnSeq ?? Number.MAX_SAFE_INTEGER}
      ${q.fromClockMs != null ? sql`and world_clock_ms>=${q.fromClockMs}` : sql``}
      ${q.toClockMs != null ? sql`and world_clock_ms<=${q.toClockMs}` : sql``}
      ${q.speakerIds ? sql`and speaker_id=any(${q.speakerIds}::text[])` : sql``}
      ${q.blueprintId ? sql`and blueprint_id=${q.blueprintId}` : sql``}
      ${q.placeSubtreeId ? sql`and place_id in (select id from tree)` : sql``}),
    hits as (
      (select chunk_id,1 as modality,ts_rank_cd(tsv_en,en) as score from visible where tsv_en@@en order by score desc,chunk_id limit 200)
      union all (select chunk_id,2,ts_rank_cd(tsv_simple,simple) as score from visible where tsv_simple@@simple order by score desc,chunk_id limit 200)
      union all (select chunk_id,3,word_similarity(${q.query},title_or_handle) as score from visible
        where title_or_handle %> ${q.query} order by score desc,chunk_id limit 200)
      union all (select chunk_id,4,1 from visible where entity_ids @> array[${q.query}::text] order by chunk_id limit 200)),
    fused as (select chunk_id,sum(1::float8/(60+pos)) as rank from (select chunk_id,row_number() over
      (partition by modality order by score desc,chunk_id) pos from hits) x group by chunk_id)
    select chunk_id,rank,branch_id,reality_id,layer,turn_seq,world_clock_ms,source_kind,source_id,title_or_handle,
      left(body_text,1200) as snippet from fused join rpe_v5.rpe_search_chunk using(chunk_id)
    ${rank ? sql`where (rank,chunk_id)<(${Number(rank)},${chunk}::uuid)` : sql``}
    order by rank desc,chunk_id desc limit ${limit+1}`;
  return slice(rows.map(wire),limit,m => m.rank+"/"+m.chunkId,h.at,h.r);
}

async function change(c: Context,q: Static<typeof create> | Static<typeof patch>) {
  const { w,b } = c,slug = "slug" in q ? q.slug : c.params.slug;
  return commit(c,q,"wiki",async ({ tx,n,clock,r }) => {
    const [old] = await tx`select * from rpe_v5.rpe_wiki_article where world_id=${w} and branch_id=${b} and slug=${slug}`;
    if ("slug" in q ? old : !old) { if (!old) missing(); invalid("Choose an unused article name."); }
    const text = q.markdownTemplate ?? old.markdown_template, title = q.title ?? old.title;
    const rule = q.activationRule ?? old?.activation_rule ?? { mode: "manual", audienceLayers: ["gm"] };
    const row = one(await tx`insert into rpe_v5.rpe_wiki_article values
      (${w},${b},${slug},${q.collectionId ?? old?.collection_id ?? null},${title},${q.entityId ?? old?.entity_id ?? null},
      ${q.humanHandle ?? old?.human_handle ?? null},${text},${tx.json(rule)},${n},${Date.now()})
      on conflict(world_id,branch_id,slug) do update set collection_id=excluded.collection_id,title=excluded.title,
        entity_id=excluded.entity_id,human_handle=excluded.human_handle,markdown_template=excluded.markdown_template,
        activation_rule=excluded.activation_rule,turn_seq=excluded.turn_seq,updated_at=excluded.updated_at returning *`);
    await tx`delete from rpe_v5.rpe_wiki_backlink where world_id=${w} and branch_id=${b} and from_slug=${slug}`;
    const links = [...String(text).matchAll(/\[\[([^\]#|\n]+)(?:#([^\]|\n]+))?(?:\|[^\]]+)?\]\]/g)];
    for (const [,to,section] of links) await tx`insert into rpe_v5.rpe_wiki_backlink values
      (${w},${b},${slug},${to},${section ?? ""}) on conflict do nothing`;
    await tx`delete from rpe_v5.rpe_secret_twin_hash where world_id=${w} and branch_id=${b} and source_ref=${"wiki:"+slug}`;
    for (const g of scan(text).secrets) {
      if (g.end < 0 || !g.valid) invalid("Close each secret and identify its audience.");
      await tx`insert into rpe_v5.rpe_secret_twin_hash values
        (${w},${b},${g.hash},${g.known}::text[],${g.hidden}::text[],${"wiki:"+slug})
        on conflict(world_id,branch_id,norm_sha256,source_ref) do update set known_seat_ids='{}',hidden_from_seat_ids='{}'`;
    }
    await tx`delete from rpe_v5.rpe_search_chunk where world_id=${w} and branch_id=${b} and source_kind='wiki' and source_id=${slug}`;
    await tx`insert into rpe_v5.rpe_search_chunk
      (chunk_id,world_id,branch_id,reality_id,turn_seq,world_clock_ms,layer,source_kind,source_id,entity_ids,membrane_acl,title_or_handle,body_text)
      values (${key()},${w},${b},${r},${n},${clock},1,'wiki',${slug},${row.entity_id ? [row.entity_id] : []}::text[],
        '{"public":false}',${title},${text})`;
    return { before: old, after: wire(row), targets:["wiki:"+slug], summary: "Saved a Wiki article." };
  });
}

async function wiki(c: Context,q: Static<typeof read>) {
  const { sql,w,b,params } = c, h = await head(c,q), limit = q.limit ?? 25;
  const lens = audience(c,q),open = lens === "omniscient",slug = params.slug;
  // The article table holds only the current text. Read the version receipt if a fork
  // or historical lens predates its last edit. The live path never folds prior edits.
  const rows = await sql`with candidates as (select a.*,l.ord,l.cap from (${ancestry(sql,h)}) l
      join rpe_v5.rpe_wiki_article a on a.branch_id=l.bid where a.world_id=${w} and a.slug>${q.cursor ?? ""}
      ${slug ? sql`and (a.slug=${slug} or a.human_handle=${slug})` : sql``}),
    versions as (select distinct on(a.slug) a.world_id,a.branch_id,a.slug,
      case when a.turn_seq<=a.cap then a.title else v.data->>'title' end as title,
      case when a.turn_seq<=a.cap then a.collection_id else v.data->>'collectionId' end as collection_id,
      case when a.turn_seq<=a.cap then a.entity_id else v.data->>'entityId' end as entity_id,
      case when a.turn_seq<=a.cap then a.human_handle else v.data->>'humanHandle' end as human_handle,
      case when a.turn_seq<=a.cap then a.markdown_template else v.data->>'markdownTemplate' end as markdown_template,
      case when a.turn_seq<=a.cap then a.activation_rule else v.data->'activationRule' end as activation_rule,
      case when a.turn_seq<=a.cap then a.turn_seq else v.turn_seq end as turn_seq
      from candidates a left join lateral (select k.after_slice data,k.turn_seq from rpe_v5.rpe_kernel_receipt k
        where a.turn_seq>a.cap and k.world_id=a.world_id and k.branch_id=a.branch_id and k.turn_seq<=a.cap
        and k.op_kind='wiki' and k.target_entity_ids @> array['wiki:'||a.slug] order by k.turn_seq desc limit 1) v on true
      where a.turn_seq<=a.cap or v.data is not null order by a.slug,a.ord desc)
    select * from versions where (${open} or activation_rule->'audienceLayers' ? 'public_cast')
    ${slug ? sql`and (slug=${slug} or human_handle=${slug})` : sql``} order by slug limit ${slug ? 1 : limit+1}`;
  if (!slug) return slice(rows.map(a => ({ slug:a.slug,title:a.title,turnSeq:Number(a.turn_seq) })),limit,a => a.slug,h.at,h.r);
  const p = one(rows), render = await environment(c,h,[p.markdown_template]);
  const links = await sql`select a.slug,a.title,l.section_anchor from rpe_v5.rpe_wiki_backlink l join rpe_v5.rpe_wiki_article a
    on a.world_id=l.world_id and a.branch_id=l.branch_id and a.slug=l.from_slug where l.world_id=${w} and l.branch_id=${p.branch_id}
      and l.to_slug=${p.slug} and a.turn_seq<=${h.at} and (${open} or a.activation_rule->'audienceLayers' ? 'public_cast') limit 100`;
  const locks = open ? await sql`select lock_id,status from rpe_v5.rpe_protected_unknown where world_id=${w}
    and (branch_id=${b} or branch_id is null) and subject in (${p.title},${p.slug}) limit 50` : [];
  const result = render(0,lens);
  const compare = q.compareTurnSeq == null ? undefined : await wikiAt(c,q,q.compareTurnSeq);
  return { ...(open && wire(p)), slug:p.slug,title:p.title,markdown:result.resolvedText, ...result, asOfTurnSeq:h.at,
    backlinks:links.map(wire),protectedUnknowns:open ? locks.map(wire) : undefined,compare };
}
async function wikiAt(c: Context,q: Static<typeof read>,at: number): Promise<unknown> {
  return wiki(c,{ ...q,asOfTurnSeq:at,compareTurnSeq:undefined });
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
  route("POST",branch+"/wiki/simulate-activation","owner",obj({ sampleText:str(),placeId:opt(id),presentEntityIds:opt(arr(id)) }),
    async (c,q) => {
      const { sql,w,b } = c,h = await head(c,{}), present = [...(q.presentEntityIds ?? []),q.placeId].filter(Boolean);
      const rows = await sql`select a.*,s.sticky_until_turn_seq,s.sticky_until_clock_ms,s.cooldown_until_turn_seq,
        word_similarity(a.title,${q.sampleText}) as similarity from rpe_v5.rpe_wiki_article a
        left join lateral (select * from rpe_v5.rpe_wiki_activation_state where world_id=${w} and branch_id=${b}
          and slug=a.slug and reality_id=${h.r} and seat_id=${c.viewer.seatId ?? "owner"} order by turn_seq desc limit 1) s on true
        where a.world_id=${w} and a.branch_id=${b} and a.turn_seq<=${h.at} order by a.slug limit 201`;
      const activated = rows.slice(0,200).flatMap(a => {
        const rule = a.activation_rule;
        const norm = (s:string) => rule.caseSensitive ? s : s.toLowerCase();
        const text = norm(q.sampleText), words = new Set(text.split(/[^\p{L}\p{N}_]+/u));
        const match = (s:string) => rule.wholeWord ? words.has(norm(s)) : text.includes(norm(s));
        const keys:string[] = rule.secondaryKeys ?? [],logic = rule.secondaryLogic ?? "AND_ANY";
        const secondary = !keys.length || (logic.startsWith("NOT") !== (logic.endsWith("ALL") ? keys.every(match) : keys.some(match)));
        const trigger = a.sticky_until_turn_seq >= h.at && a.sticky_until_turn_seq != null || a.sticky_until_clock_ms > h.clock ? "sticky_linger" :
          a.cooldown_until_turn_seq > h.at ? null : rule.mode === "always_on" ? rule.mode : rule.mode === "graph_bound" &&
          rule.boundEntityIds?.some((v:string) => present.includes(v)) ? "graph_bound" :
          rule.mode === "triggered" && rule.primaryKeys?.some(match) && secondary ? "keyword" :
          rule.mode === "semantic_only" && a.similarity >= 0.6 ? "semantic" : null;
        return trigger && rule.probability !== 0 ? [{ slug:a.slug,trigger,public:rule.audienceLayers?.includes("public_cast"),
          estimatedTokens:Math.ceil(Buffer.byteLength(a.markdown_template)/4) }] : [];
      });
      return { activated,partial:rows.length>200,estimatedTokens:activated.reduce((sum,a) => sum+a.estimatedTokens,0) };
    },"main"),
  route("POST",macros+"/evaluate","play",evaluate,async (c,q) => {
    const render = await environment(c,await head(c,q),[q.template]);
    return { results:q.audiences.map(a => render(0,a,q.cacheZone)) };
  },"main"),
  route("GET",macros+"/autocomplete","play",obj({ ...context,prefix:str({ maxLength:128 }) }),async (c,q) => {
    const { sql,w,viewer } = c,h = await head(c,q),seat = viewer.seatId ?? "", open = viewer.veilPolicy === "open";
    const persons = await sql`select entity_id from (${revisions(sql,w,h)}) e where kind='person' and not deleted
      and (${open} or entity_id=${seat} or state_json->>'public'='true' or state_json->'knownBySeatIds' ? ${seat})
      order by entity_id limit 50`;
    const prefix = q.prefix.startsWith("{{") ? q.prefix.slice(2) : q.prefix;
    return { groups: [
      { label:"Characters & Aliases",symbols:persons.map(a => "name("+a.entity_id+")") },
      { label:"Scene & World Clock",symbols:["scene.realityId","world.title","world.clock","world.clock.date","world.clock.time","world.clock.weekday"] },
      { label:"Conditionals & Helpers",symbols:["#if","else","/if","trim"] },
    ].map(g => ({ ...g,symbols:g.symbols.filter(s => s.startsWith(prefix)) })).filter(g => g.symbols.length) };
  }),
];
