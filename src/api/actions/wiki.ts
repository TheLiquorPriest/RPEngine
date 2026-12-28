// API §§6, 13.1–2. Resolve the winning article before selecting PATCH or
// create. A toggle changes presence, preserving keywords and audience.
import { bool, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { nativePresencePolicySchema, wikiEpistemicTierSchema } from "../../kernel/types";
import { collectionView } from "../../wiki/modules";
import { lockBranch } from "../../kernel/cow/write";
import { currentArticle, revisions } from "../../wiki/compiler/articles";
import { lineage, requireOwner } from "../../wiki/search/scope";
import { createCanonProposal } from "../../wiki/proposals";
import { scope } from "../server/template";
import { branch, conflict, denied, head, id, invalid, missing, revision, seq, shortId, type Context, type Head, type Route } from "../server/wire";
import { atRevision, change, checked, fields, inverse, schemaFor, usingRoute, type Args, type Write } from "./actions";

const articles = "/wiki/articles", article = articles + "/:slug", fence = article + "/retcon-fence";
const books = "/wiki/collections", book = books + "/:collectionId", bulk = book + "/bulk-triage";

export async function collections(routes: Route[], c: Context, q: Args) {
  const result = await usingRoute(routes, c, books, q);
  const items = result.items as (Args & { collectionId:string; enabled:boolean })[];
  if (items.every(item=>item.entryCount!=null && item.activeZone2Tokens!=null)) {
    return {...result,items:items.map(item=>({...item,status:item.enabled ? "active":"archived",
      activeZone2Tokens:item.enabled ? item.activeZone2Tokens : 0}))};
  }
  const { sql } = c;
  const h = await head(c, { asOfStateSeq:Number(result.asOfStateSeq), realityId:String(result.realityId) });
  const s = scope(c,h);
  // Use the activation engine's ceil(UTF-8 bytes / 4) per entry. An entry
  // moved out of a book must mask its parent before the collection filter.
  const counts = await sql`with ${lineage(sql,s,requireOwner(s),h.at)}, latest as (${revisions(sql,s)})
    select collection_id, count(*)::int entries,
      sum(ceil(octet_length(markdown_template)/4.0)) filter (
        where native_activation->>'presencePolicy'<>'reference_only') tokens
    from latest where not deleted and collection_id=any(${items.map(item=>item.collectionId)}::text[])
    group by collection_id limit ${items.length}`;
  const byId = new Map(counts.map(row=>[row.collection_id,row]));
  return {...result, items:items.map(item=>{
    const row = byId.get(item.collectionId);
    return {...item, status:item.enabled ? "active":"archived", entryCount:item.entryCount ?? row?.entries ?? 0,
      activeZone2Tokens:item.enabled ? item.activeZone2Tokens ?? Number(row?.tokens ?? 0) : 0};
  })};
}

// A trial returns a preimage, even on a read-only grant. Resolve the winning
// article before authorizing any preview that could disclose a mind.
export async function authorizeWikiTrial(c:Context,h:Head,args:Args) {
  const {sql}=c,s=scope(c,h);
  const changes=[args,...(args.assignments ?? []) as Args[],...(args.bindings ?? []) as Args[]];
  if (changes.some(a=>a.tier3Scope || a.layer===3 ||
      ["shared_belief","character_perspective"].includes(String(a.epistemicTier ?? a.tier)))) denied();
  const slugs=[...args.slugs as string[] ?? [],...changes.flatMap(a=>typeof a.slug==="string" ? [a.slug] : [])];
  const books=changes.flatMap(a=>typeof a.collectionId==="string" ? [a.collectionId] : []);
  if (!slugs.length && !books.length) return;
  const [mind]=await sql`with ${lineage(sql,s,requireOwner(s),h.at)}, latest as
    (${revisions(sql,s,books.length ? sql`true` : sql`a.slug=any(${slugs}::text[])`)})
    select 1 from latest where not deleted and
      (epistemic_tier in ('shared_belief','character_perspective') or doc->>'layer'='3')
      and (slug=any(${slugs}::text[]) or collection_id=any(${books}::text[])
        or legacy_trigger_facet->'memberCollectionIds' ?| ${books}::text[]) limit 1`;
  if (mind) denied();
}

async function selection(c:Context,h:Head,slugs?:string[],books?:string[]) {
  const {sql}=c,s=scope(c,h);
  const [row]=await sql`with ${lineage(sql,s,requireOwner(s),h.at)}, latest as
    (${revisions(sql,s,slugs ? sql`a.slug=any(${slugs}::text[])`:sql`true`)})
    select count(*)::int as entries,md5(string_agg(jsonb_build_array(slug,branch_id,state_seq)::text,',' order by slug)) as revision
    from latest where not deleted ${books ? sql`and (collection_id=any(${books}::text[])
      or legacy_trigger_facet->'memberCollectionIds' ?| ${books}::text[])`:sql``}`;
  if (slugs && row.entries!==slugs.length) missing();
  return {entries:row.entries,revision:row.revision};
}

function curation(routes:Route[]):Write[] {
  const writes:Write[]=[];
  const create=schemaFor(routes,branch+books,"POST"),patch=schemaFor(routes,branch+book,"PATCH");
  for (const remove of [false,true]) writes.push({
    name:remove?"wiki.delete_collection":"wiki.upsert_collection",
    description:remove?"Remove a World Book collection.":"Create or edit a World Book collection.",
    schema:remove?obj({...revision,collectionId:id}):{...patch,properties:{...(patch as {properties:Args}).properties,collectionId:id}},
    async prepare(c,{collectionId,...input},h) {
      const s=scope(c,h),{sql}=c;
      const [old]=collectionId ? await sql`with ${lineage(sql,s,requireOwner(s),h.at)}
        select title,enabled,activation_rule from (${collectionView(sql,s)}) b where collection_id=${String(collectionId)} limit 1`:[];
      if (!old && remove) missing();
      const method=remove?"DELETE":old?"PATCH":"POST";
      const args=atRevision(old?patch:create,{...input,...(!old && collectionId!=null ? {collectionId}:{})},h);
      return change((remove?"Remove ":old?"Edit ":"Create ")+(input.title ?? old?.title ?? "a collection")+".",
        "World Book collection",old ?? null,remove?null:input,checked(routes,c,branch+(old?book:books),args,method,
          old?{collectionId:String(collectionId)}:{}));
    },
  });
  for (const remove of [false,true]) writes.push({
    name:remove?"wiki.delete_article":"wiki.retire_legacy_triggers",
    description:remove?"Remove an article.":"Retire an article’s imported triggers.",
    schema:obj({...revision,slug:id}),
    async prepare(c,{slug},h) {
      const old=await currentArticle(c.sql,scope(c,h),String(slug)) ?? missing();
      return change((remove?"Remove “":"Retire imported triggers for “")+old.title+"”.","Article",old,
        remove?null:"Native activation only",checked(routes,c,branch+article+(remove?"":"/retire-legacy-triggers"),
          {expectedHeadSeq:h.n,realityId:h.r},remove?"DELETE":"POST",{slug:String(slug)}));
    },
  });
  for (const [name,suffix,description] of [
    ["wiki.triage_books","/upgrade/triage-books","Assign knowledge categories to books."],
    ["wiki.apply_bind_wizard","/wiki/bind-wizard/apply","Apply reviewed article bindings."],
    ["wiki.batch_triage_articles","/wiki/articles/batch-triage","Update selected World Book articles together."],
  ]) {
    const assign=name==="wiki.triage_books",path=assign?suffix:branch+suffix,schema=schemaFor(routes,path,"POST");
    writes.push({name,description,schema:assign?fields(schema,{},["worldId","branchId"]):schema,
      async prepare(c,args,h) {
        const ids=(args.assignments as {collectionId:string}[] | undefined)?.map(a=>a.collectionId);
        const slugs=(args.slugs as string[] | undefined) ?? (args.bindings as {slug:string}[] | undefined)?.map(b=>b.slug);
        const prior=await selection(c,h,slugs,ids);
        const s=scope(c,h),{sql}=c;
        const books=ids && await sql`with ${lineage(sql,s,requireOwner(s),h.at)}
          select collection_id,title,enabled,activation_rule from (${collectionView(sql,s)}) b
          where collection_id=any(${ids}::text[]) order by collection_id limit ${ids.length}`;
        if (ids && books?.length!==ids.length) missing();
        const input=atRevision(schema,{...args,...assign && {worldId:c.w,branchId:shortId(c.b)}},h);
        return change(description,"Selected articles",{...prior,books},args,checked(routes,c,path,input,"POST"));
      },
    });
  }
  return writes;
}

export function wikiWrites(routes: Route[], edit: boolean, propose: boolean) {
  const writes: Write[] = [];
  if (propose) writes.push({
    name:"wiki.propose_canon", description:"Submit an article or entity for separate canon review.",
    schema:obj({slug:opt(id),entityId:opt(id),expectedCanonRev:seq}),
    async prepare(c,args,h) {
      const {slug,entityId,expectedCanonRev} = args as {slug?:string;entityId?:string;expectedCanonRev:number};
      if (!slug && !entityId) invalid();
      const subject = [slug,entityId].filter(Boolean).join(", ");
      const [{canon_rev}] = await c.sql`select canon_rev from rpe_v5.rpe_world where world_id=${c.w} limit 1`;
      if (Number(canon_rev)!==expectedCanonRev) conflict();
      return change("Propose "+subject+" for canon review.", "Canon", "Unchanged", {slug,entityId,expectedCanonRev},
        () => c.sql.begin(async tx=>{
          await lockBranch(tx,{worldId:c.w,branchId:c.b});
          if ((await head(c,{},tx)).n!==h.n) conflict();
          return createCanonProposal(tx,scope(c,h),{slug,entityId,expectedCanonRev});
        }), result=>inverse(c,"/canon-proposals/"+result.proposalId+"/reject","POST",{expectedCanonRev,realityId:h.r}));
    },
  });
  if (!edit) return writes;
  writes.push(...curation(routes));
  const patch = schemaFor(routes,branch+article,"PATCH");
  const bulkSchema = schemaFor(routes,branch+bulk,"POST",obj({...revision,
    action:oneOf(["enable_book","archive_book","clear_review_queue","bulk_set_tier","bulk_set_presence_policy"]),
    tier:opt(wikiEpistemicTierSchema),presencePolicy:opt(nativePresencePolicySchema)}));
  for (const toggle of [true,false]) writes.push({
    name:toggle ? "wiki.toggle_collection" : "wiki.bulk_triage_collection",
    description:toggle ? "Enable or archive one World Book." : "Change visibility, presence or review status across a book.",
    schema:toggle ? obj({...revision,collectionId:id,enabled:bool()}) : fields(bulkSchema,{collectionId:id}),
    async prepare(c,{collectionId,...input},h) {
      const params = {collectionId:String(collectionId)};
      const old = await usingRoute(routes,c,book,{realityId:h.r},"GET",params);
      const action = toggle ? input.enabled ? "enable_book" : "archive_book" : String(input.action);
      if (action==="bulk_set_tier" && !input.tier || action==="bulk_set_presence_policy" && !input.presencePolicy) invalid();
      const setting = ["enable_book","archive_book"].includes(action);
      const title = String(old.title);
      const apply = checked(routes,c,branch+(toggle ? book : bulk),
        atRevision(toggle ? schemaFor(routes,branch+book,"PATCH") : bulkSchema,input,h),toggle ? "PATCH":"POST",params);
      return change(action.replaceAll("_"," ")+" · "+title, title, setting ? old.enabled : await selection(c,h,undefined,[params.collectionId]),
        setting ? action==="enable_book" : input, apply, setting ? (_,n)=>inverse(c,books+"/"+collectionId,"PATCH",
          {expectedHeadSeq:n,realityId:h.r,enabled:old.enabled}) : undefined);
    },
  });

  writes.push({
    name:"wiki.upsert_article", description:"Create with slug, title and markdownTemplate, or edit a named article.",
    schema:fields(patch,{slug:id},["retconFence"]),
    async prepare(c,{slug,...input},h) {
      const name = String(slug), old = await currentArticle(c.sql,scope(c,h),name);
      const changes = Object.keys(input).filter(k=>k!=="expectedHeadSeq" && k!=="realityId");
      if (!changes.length) invalid();
      const before = old && Object.fromEntries(changes.map(k=>[k,k==="salienceRank" ? old.nativeActivation.salienceRank ?? 100 : old[k as keyof typeof old]]));
      const apply = checked(routes,c,branch+(old ? article:articles),
        {...input,...!old && {slug},expectedHeadSeq:h.n,realityId:h.r},old ? "PATCH":"POST",old ? {slug:name}:{});
      return change((old ? "Edit " : "Create ")+(input.title ?? old?.title)+".","World Book article",before ?? "New article",input,apply,
        (_,n)=>inverse(c,articles+"/"+name,old ? "PATCH":"DELETE",{...before,expectedHeadSeq:n,realityId:h.r}));
    },
  },{
    name:"wiki.toggle_article",description:"Switch automatic activation off or back on without deleting the entry.",
    schema:obj({...revision,slug:id,enabled:bool(),presencePolicy:opt(oneOf(["always_active","when_connected_to_scene"]))}),
    async prepare(c,{slug,enabled,presencePolicy},h) {
      const name = String(slug), old = await currentArticle(c.sql,scope(c,h),name) ?? missing();
      if (!enabled && presencePolicy) invalid();
      const prior = old.nativeActivation;
      const policy = !enabled ? "reference_only" : presencePolicy ??
        (prior.presencePolicy==="reference_only" ? "when_connected_to_scene" : prior.presencePolicy);
      return change((enabled ? "Enable " : "Disable ")+"automatic activation for "+old.title+".",
        "Presence",prior.presencePolicy,policy,checked(routes,c,branch+article,
          {expectedHeadSeq:h.n,realityId:h.r,nativeActivation:{...prior,presencePolicy:policy}},"PATCH",{slug:name}),
        (_,n)=>inverse(c,articles+"/"+name,"PATCH",{expectedHeadSeq:n,realityId:h.r,nativeActivation:prior}));
    },
  },{
    name:"wiki.manage_retcon_fence",description:"Set or retract the continuity fence for an objective article.",
    schema:obj({...revision,slug:id,action:oneOf(["set","retract"]),fence:opt(fields(schemaFor(routes,branch+fence,"POST"),{},
      ["expectedHeadSeq","realityId"]))}),
    async prepare(c,{slug,action,fence:next},h) {
      const name = String(slug), old = await currentArticle(c.sql,scope(c,h),name) ?? missing();
      if (old.epistemicTier!=="objective_truth" || (action==="set")!==!!next) invalid();
      const previous = old.retconFence && !old.retconFence.retracted ? old.retconFence : undefined;
      if (!next && !previous) missing();
      const {revId,retracted,...prior} = previous ?? {};
      return change((next ? "Set" : "Retract")+" the continuity fence for "+old.title+".",
        "Continuity",previous,next,checked(routes,c,branch+fence,{...next as Args,expectedHeadSeq:h.n,realityId:h.r},
          next ? "POST":"DELETE",{slug:name}),(_,n)=>inverse(c,articles+"/"+name+"/retcon-fence",previous ? "POST":"DELETE",
          {...prior,expectedHeadSeq:n,realityId:h.r}));
    },
  });
  return writes;
}
