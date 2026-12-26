// API §§6, 13.1–2. Resolve the winning article before selecting PATCH or
// create. A toggle changes presence, preserving keywords and audience.
import { bool, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { nativePresencePolicySchema, wikiEpistemicTierSchema } from "../../kernel/types";
import { lockBranch } from "../../kernel/cow/write";
import { currentArticle, revisions } from "../../wiki/compiler/articles";
import { lineage, requireOwner } from "../../wiki/search/scope";
import { createCanonProposal } from "../../wiki/proposals";
import { scope } from "../server/template";
import { branch, conflict, head, id, invalid, missing, revision, seq, type Context, type Route } from "../server/wire";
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
      return change(action.replaceAll("_"," ")+" · "+title, title, setting ? old.enabled : "Current entries at revision "+h.n,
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
      const before = old && Object.fromEntries(changes.map(k=>[k,old[k as keyof typeof old]]));
      const apply = checked(routes,c,branch+(old ? article:articles),
        {...input,...!old && {slug},expectedHeadSeq:h.n,realityId:h.r},old ? "PATCH":"POST",old ? {slug:name}:{});
      return change((old ? "Edit " : "Create ")+(input.title ?? old?.title)+".",name,before ?? "New article",input,apply,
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
