// CORE 13.1, CR3.5. Resolve identities before publishing text. Unclassified
// articles and all derived chunks are Company-only until owner triage.
import { compileMacro } from "../../../macros/parser/cache";
import type { TemplateNode } from "../../../macros/parser/ast";
import { normalizeSecretText, secretDigest } from "../../../macros/secrets/twins";
import { json } from "../../cow/read";
import { jsonOrText, put, rows, scope, uuid, type Doc, type Scope, type Tx } from "../staging";
import type { LumiverseReader } from "../lumiverse-reader";
import { activation, proposal, revision } from "./story";

const list=(v:any):string[]=>{
  const a=jsonOrText(v);
  return (Array.isArray(a) ? a:String(v ?? "").split(",")).map(s=>String(s).trim()).filter(Boolean);
};
export function textOf(nodes:readonly TemplateNode[],source:string):string {
  return nodes.map(n=>n.kind==="text" ? n.value:n.kind==="secret" ? textOf(n.body,source):
    n.kind==="if" ? textOf(n.yes,source)+textOf(n.no,source):source.slice(n.start,n.end)).join("");
}
export function triggers(entry:Doc) {
  const e={...jsonOrText(entry.extensions),...entry};
  const primaryKeys=list(e.key ?? e.keys ?? e.primary_keys ?? e.primaryKeys),secondaryKeys=list(e.keysecondary ?? e.secondary_keys ?? e.secondaryKeys);
  const logic=e.selective_logic ?? e.selectiveLogic ?? e.secondaryLogic ?? 0;
  const probability=Number(e.probability ?? 100),useRegex=!!(e.use_regex ?? e.useRegex);
  const facet={readOnlyMigrationFacet:true,retired:false,fallbackOnlyWhenUnbound:true,primaryKeys,secondaryKeys,
    selective:!!e.selective,selectiveLogic:["AND_ANY","NOT_ALL","NOT_ANY","AND_ALL"][logic] ?? logic,
    useProbability:!!(e.use_probability ?? e.useProbability ?? probability<100),probability:probability>1 ? probability/100:probability,
    stickyTurns:Number(e.sticky ?? 0),cooldownTurns:Number(e.cooldown ?? 0),delayTurns:Number(e.delay ?? 0),
    excludeGreeting:!!e.exclude_greeting,useRegex,outletName:e.outlet_name || e.outletName || undefined};
  const native={...activation(),presencePolicy:e.constant && !e.disabled && e.enabled!==0 ? "always_active":"reference_only",
    customKeywordRule:primaryKeys.length ? {matchMode:useRegex ? "re2":"any",terms:primaryKeys,
      caseSensitive:!!(e.case_sensitive ?? e.caseSensitive),wholeWord:!!(e.match_whole_words ?? e.matchWholeWords ?? e.wholeWord)}:undefined};
  return {native,facet};
}
export async function prepareBooks(tx:Tx) {
  await tx`create temp table v4_book_key(branch text,book text,uid text,slug text,primary key(branch,book,uid)) on commit drop`;
  await tx`create temp table v4_text(branch text,slug text,norm text,hash text,trigrams int not null,primary key(branch,slug)) on commit drop`;
  await tx`create index on v4_text(branch,hash)`;
  await tx`create index on v4_text using gin(norm gin_trgm_ops)`;
  await tx`select set_config('pg_trgm.similarity_threshold','0.85',true)`;
}
export async function* source(c:Scope,lumi:LumiverseReader|undefined,t:string,user?:string) {
  if (lumi) for (const row of lumi.records(t,user && lumi.columns(t).has("user_id") ? {user_id:user}:{})) {
    c.sample();
    yield row;
  }
  const {tx}=c;
  for await (const {d} of rows(tx,tx`t=${t} and (b is null or b=${c.sourceBranch} or b=${c.branch})
    and coalesce(d->>'world',d->>'world_id',${c.world})=${c.world}`,c.sample)) yield d;
}
async function collection(c:Scope,book:string,title:string) {
  await c.tx`insert into pg_temp.rpe_wiki_collection(world_id,branch_id,collection_id,title,enabled,activation_rule,updated_at,state_seq)
    values(${c.world},${c.branch},${book},${title},true,'{"triage_status":"unclassified"}',${c.created},${c.seq})
    on conflict do nothing`;
}
async function twins(c:Scope,slug:string,source:string,nodes:readonly TemplateNode[]) {
  const {tx}=c;
  for (const n of nodes) {
    if (n.kind==="if") {
      await twins(c,slug,source,n.yes);
      await twins(c,slug,source,n.no);
    }
    if (n.kind!=="secret") continue;
    const body=textOf(n.body,source);
    for (const hash of new Set([body,...body.split(/\n\s*\n/)].filter(Boolean).map(secretDigest))) {
      const [gate]=await tx`insert into pg_temp.rpe_secret_twin_hash as h
        (world_id,branch_id,norm_sha256,state_seq,known_seat_ids,hidden_from_seat_ids,source_ref)
        values(${c.world},${c.branch},${hash},${c.seq},${n.invalid ? []:n.known}::text[],${n.invalid ? []:n.hiddenFrom}::text[],${"wiki:"+slug})
        on conflict(world_id,branch_id,norm_sha256,source_ref,state_seq) do update set
          known_seat_ids=array(select distinct unnest(h.known_seat_ids||excluded.known_seat_ids) order by 1),
          hidden_from_seat_ids=array(select distinct unnest(h.hidden_from_seat_ids||excluded.hidden_from_seat_ids) order by 1)
        returning known_seat_ids,hidden_from_seat_ids`;
      if (hash===secretDigest(body) && gate.known_seat_ids.length && !n.invalid && nodes.length===1) {
        const hidden=gate.hidden_from_seat_ids.length ? ' hidden_from="'+gate.hidden_from_seat_ids.join(",")+'"':"";
        const merged='{{#secret known="'+gate.known_seat_ids.join(",")+'"'+hidden+'}}'+source.slice(n.bodyRange.start,n.bodyRange.end)+"{{/secret}}";
        await tx`update pg_temp.rpe_wiki_article set markdown_template=${merged} where branch_id=${c.branch}
          and slug=${slug} and state_seq=${c.seq}`;
      }
    }
    await twins(c,slug,source,n.body);
  }
}
const bookOf=(e:Doc)=>String(e.book_id ?? e.bookId ?? e.world_book_id ?? e.book ?? "lore");
const uidOf=(e:Doc)=>String(e.entry_uid ?? e.entryUid ?? e.uid ?? e.entry_id ?? e.entry ?? e.id);
export async function books(c:Scope,lumi:LumiverseReader|undefined,meta:Doc,user?:string) {
  const {tx}=c;
  for await (const b of source(c,lumi,"world_books",user)) await collection(c,String(b.id),b.name ?? b.title ?? String(b.id));
  for (const t of ["world_book_entries","lore_index"]) for await (const row of source(c,lumi,t,user)) {
    const e={...row,...jsonOrText(row.doc_json ?? row.data_json ?? row.entry_json ?? {})};
    const book=bookOf(e),uid=uidOf(e),title=String(e.comment || e.title || e.name || uid);
    const raw=String(e.content ?? e.text ?? e.body ?? e.markdown_template ?? e.entry_text ?? "");
    if (t==="lore_index" && !raw.trim()) continue;
    const codex=book===String(meta.lumibooks_codex_book_id),digest=book===String(meta.lumibooks_book_id);
    const content=(codex ? raw.replace(/^know:r[\w.:-]*\s*/gim,""):raw)
      .replace(/\{\{\/\/\s*secret(?:\s*\(known to ([^)]+)\))?\s*:\s*([^{}]*)\}\}/gi,
        (_,who,body)=>'{{#secret known="'+(who || 'Keeper" hidden_from="Keeper')+'"}}'+body+"{{/secret}}");
    const ast=compileMacro(content),plain=textOf(ast.nodes,content),norm=normalizeSecretText(plain),hash=secretDigest(plain);
    const [prior]=await tx`select slug from v4_book_key where branch=${c.branch} and book=${book} and uid=${uid} limit 1`;
    let [twin]=prior || !norm ? []:await tx`select slug from v4_text
      where branch=${c.branch} and hash=${hash} order by slug limit 1`;
    if (!prior && !twin && norm) {
      // Jaccard similarity cannot exceed the smaller distinct trigram count divided by the larger.
      // Round outwards to retain boundary matches at pg_trgm's floating-point precision.
      [twin]=await tx`with incoming as materialized (select cardinality(show_trgm(${norm})) as n),
        matches as materialized (
          select slug,similarity(norm,${norm}) as score from v4_text cross join incoming
          where branch=${c.branch} and trigrams between floor(n*0.85)::int and ceil(n/0.85)::int
            and norm % ${norm}
        ) select slug from matches where score>=0.85 order by score desc,slug limit 1`;
    }
    const slug=prior?.slug ?? twin?.slug ?? "book-"+uuid(book,uid);
    await collection(c,book,book);
    await tx`insert into v4_book_key values(${c.branch},${book},${uid},${slug}) on conflict do nothing`;
    if (e.id!=null && String(e.id)!==uid)
      await tx`insert into v4_book_key values(${c.branch},${book},${String(e.id)},${slug}) on conflict do nothing`;
    const present=await tx`select state_seq from pg_temp.rpe_wiki_article where branch_id=${c.branch}
      and slug=${slug} order by state_seq desc limit 1`;
    if (!prior && !twin && present.length) {
      await tx`insert into v4_text values(${c.branch},${slug},${norm},${hash},cardinality(show_trgm(${norm}))) on conflict do nothing`;
      continue;
    }
    if (!prior && !twin) {
      const {native,facet}=triggers(codex ? {...e,key:list(e.key ?? e.keys).filter(k=>!/^know:r/.test(k))}:e);
      await tx`insert into v4_text values(${c.branch},${slug},${norm},${hash},cardinality(show_trgm(${norm})))`;
      await put(tx,"wiki_article",{...revision(c),slug,collection_id:book,title,markdown_template:content,
        needs_public_review:true,epistemic_tier:"meta_secret",native_activation:native,legacy_trigger_facet:facet});
    }
    if (ast.hasSecrets) await twins(c,slug,content,ast.nodes);
    if (digest && !prior) await put(tx,"story_horizon",{...scope(c),horizon_id:"lumibooks-"+uid,kind:"horizon",title,
      payload_jsonb:{surface:"chronicle-spine",digest:content,tier:e.tier ?? e.level ?? 1,audienceLayers:["company"],slug}});
    if (codex && !prior) for (const key of [...list(e.key ?? e.keys),...raw.match(/know:r[\w.:-]+/g) ?? []]) {
      if (!/^know:r/.test(key)) continue;
      const id=key.replace(/^know:r[^:]*:/,"").replace(/^know:/,"");
      await tx`insert into pg_temp.rpe_cast_belief(belief_rev_id,world_id,branch_id,reality_id,actor_id,
        subject_kind,subject_id,claim_facet,state_seq,stance,claim_md,confidence_bps,epistemic_mode)
        select ${uuid(c.branch,id,slug)},${c.world},${c.branch},${c.reality},actor_id,'wiki',${slug},'knowledge',${c.seq},
          'certain',${plain},10000,'authored_stance' from pg_temp.rpe_cast_seat_config
        where branch_id=${c.branch} and actor_id=${id} limit 1 on conflict do nothing`;
    }
    const all=jsonOrText(meta.wi_state) ?? {},state=all.entries ?? all;
    const wi=state[book]?.[uid] ?? state[book+":"+uid] ?? state[book+"."+uid] ?? state[e.id] ?? state[uid];
    const half=(v:any)=>v==null ? null:Math.floor(Number(v)/2);
    if (wi!=null) await tx`insert into pg_temp.rpe_wiki_activation_state values(${c.world},${c.branch},${slug},${c.seq},${c.turn ?? c.seq},
      ${half(wi.sticky_until ?? wi.stickyUntil ?? wi.sticky_until_message ?? wi.sticky)},${half(wi.cooldown_until ?? wi.cooldownUntil ?? wi.cooldown_until_message ?? wi.cooldown)},
      ${half(wi.last_activated ?? wi.lastActivated ?? wi.lastActivatedAt ?? wi.last_activated_message ?? wi.lastActivation ?? (typeof wi==="number" ? wi:null))}) on conflict do nothing`;
  }
  for await (const d of source(c,lumi,"lore_binding",user)) {
    const id=d.entity_id ?? d.entity ?? d.target_id ?? d.ref;
    if (!id) continue;
    await tx`update pg_temp.rpe_wiki_article a set native_activation=jsonb_set(native_activation,'{boundEntityIds}',
      (native_activation->'boundEntityIds')||${json(tx,[id])}) from v4_book_key k
      where k.branch=${c.branch} and k.book=${bookOf(d)} and k.uid=${uidOf(d)} and a.slug=k.slug and a.branch_id=k.branch
        and not (native_activation->'boundEntityIds' ? ${id})`;
  }
  for await (const d of source(c,lumi,"lore_proposal",user))
    await proposal(c,"lore-"+(d.id ?? d.proposal_id),d.title ?? d.name ?? uidOf(d),d.content ?? d.text ?? JSON.stringify(d),d);
}
