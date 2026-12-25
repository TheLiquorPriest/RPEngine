// CORE 13.1, CR3.5. Resolve identities before publishing text. Unclassified
// articles and all derived chunks are Company-only until owner triage.
import { compileMacro } from "../../../macros/parser/cache";
import type { TemplateNode } from "../../../macros/parser/ast";
import { normalizeSecretText, secretDigest } from "../../../macros/secrets/twins";
import { jsonOrText, put, rows, scope, unref, uuid, type Doc, type Scope, type Tx } from "../staging";
import { bookOf, extractLegacyEntryTriggers, seedWikiSettings, uidOf, type LumiverseReader,
  type LumiverseWorldInfoSettings } from "../lumiverse-reader";
import { activation, proposal, revision } from "./story";

const list=(v:any):string[]=>{
  const a=jsonOrText(v);
  return (Array.isArray(a) ? a:String(v ?? "").split(",")).map(s=>String(s).trim()).filter(Boolean);
};
export function textOf(nodes:readonly TemplateNode[],source:string):string {
  return nodes.map(n=>n.kind==="text" ? n.value:n.kind==="secret" ? textOf(n.body,source):
    n.kind==="if" ? textOf(n.yes,source)+textOf(n.no,source):source.slice(n.start,n.end)).join("");
}
export function triggers(entry:Doc,wiSettings?:LumiverseWorldInfoSettings) {
  const e={...jsonOrText(entry.extensions),...entry};
  const {facet:options,caseSensitive,wholeWord}=extractLegacyEntryTriggers(e,wiSettings);
  const primaryKeys=list(e.key ?? e.keys ?? e.primary_keys ?? e.primaryKeys),secondaryKeys=list(e.keysecondary ?? e.secondary_keys ?? e.secondaryKeys);
  const logic=e.selective_logic ?? e.selectiveLogic ?? e.secondaryLogic ?? 0;
  const probability=Number(e.probability ?? 100),useRegex=!!(e.use_regex ?? e.useRegex);
  const isDisabled=Boolean(e.disabled) || e.enabled===0 || e.enabled===false;
  const facet={readOnlyMigrationFacet:true,retired:isDisabled,fallbackOnlyWhenUnbound:true,primaryKeys,secondaryKeys,
    selective:!!e.selective,selectiveLogic:["AND_ALL","NOT_ANY","AND_ANY","NOT_ALL"][logic] ?? logic,
    ...options,
    useProbability:!!(e.use_probability ?? e.useProbability ?? probability<100),probability:probability>1 ? probability/100:probability,
    stickyTurns:Number(e.sticky ?? 0),cooldownTurns:Number(e.cooldown ?? 0),delayTurns:Number(e.delay ?? 0),
    excludeGreeting:!!e.exclude_greeting,useRegex,outletName:e.outlet_name || e.outletName || undefined};
  const native={...activation(),presencePolicy:isDisabled ? "reference_only":e.constant ? "always_active":"when_connected_to_scene",
    customKeywordRule:primaryKeys.length ? {matchMode:useRegex ? "re2":"any",terms:primaryKeys,
      caseSensitive,wholeWord}:undefined};
  return {native,facet};
}
export async function prepareBooks(tx:Tx) {
  await tx`create temp table v4_book_key(branch text,book text,uid text,slug text,primary key(branch,book,uid)) on commit drop`;
  await tx`create temp table v4_lore_bridge(alias text primary key,target text) on commit drop`;
  await tx`create index on v4_lore_bridge(target)`;
  await tx`create temp table v4_text(branch text,slug text,norm text,hash text,primary key(branch,slug)) on commit drop`;
  await tx`create index on v4_text(branch,hash)`;
  await tx`create index on v4_text using gin(norm gin_trgm_ops) with (fastupdate = off)`;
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
async function collection(c:Scope,book:string,title:string,enabled:boolean) {
  await c.tx`insert into pg_temp.rpe_wiki_collection(world_id,branch_id,collection_id,title,enabled,activation_rule,updated_at,state_seq)
    values(${c.world},${c.branch},${book},${title},${enabled},'{"triage_status":"unclassified"}',${c.created},${c.seq})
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
async function addMember(c:Scope,slug:string,book:string,enabled:(book:string)=>boolean) {
  const {tx}=c;
  const [article]=await tx`select collection_id,legacy_trigger_facet->'memberCollectionIds' members
    from pg_temp.rpe_wiki_article where world_id=${c.world} and branch_id=${c.branch} and slug=${slug}
      and state_seq=${c.seq} and collection_id<>${book} limit 1`;
  if (!article) return;
  const members=new Set<string>(article.members),primary=article.collection_id;
  const promote=!enabled(primary) && enabled(book);
  if (!promote && members.has(book)) return;
  members.delete(promote ? book:primary);
  members.add(promote ? primary:book);
  await tx`update pg_temp.rpe_wiki_article set collection_id=${promote ? book:primary},
    legacy_trigger_facet=jsonb_set(legacy_trigger_facet,'{memberCollectionIds}',to_jsonb(${[...members]}::text[]))
    where world_id=${c.world} and branch_id=${c.branch} and slug=${slug} and state_seq=${c.seq}`;
}
async function register(c:Scope,book:string,uid:string,slug:string,e:Doc) {
  const keys=[...new Set([uid,...(e.id!=null ? [String(e.id)]:[])])];
  await c.tx`insert into v4_book_key
    select ${c.branch},${book},key,${slug} from unnest(${keys}::text[]) key
    union all select ${c.branch},'*',${String(e.id ?? uid)},${slug}
    union all select ${c.branch},'*',alias,${slug} from v4_lore_bridge where target=any(${keys}::text[])
    on conflict do nothing`;
}
async function bindLore(c:Scope,d:Doc) {
  const {tx}=c,rawTarget=d.entity_id ?? d.entity ?? d.target_id ?? d.ref ?? d.record;
  if (!rawTarget) return;
  const ref=unref(String(rawTarget)),uid=uidOf(d),book=bookOf(d);
  await tx`with article as (
      select slug from v4_book_key where branch=${c.branch} and uid=${uid} and book in (${book},'*')
      order by (book=${book}) desc limit 1
    ), target as (
      select coalesce((select target from v4_redirect where branch=${c.branch} and reality=${c.reality} and id=${ref}),${ref}) as ref
    ), resolved as (
      select entity_id from pg_temp.rpe_kernel_head_ptr cross join target
      where branch_id=${c.branch} and reality_id=${c.reality} and not deleted and
        (entity_id=ref or lower(canonical_name)=lower(ref) or lower(canonical_name)=lower(btrim(split_part(ref,'(',1))))
      order by (entity_id=ref) desc,(lower(canonical_name)=lower(ref)) desc,entity_id limit 1
    ) update pg_temp.rpe_wiki_article a set native_activation=native_activation||jsonb_build_object(
      'boundEntityIds',case when native_activation->'boundEntityIds' ? r.entity_id then native_activation->'boundEntityIds'
        else coalesce(native_activation->'boundEntityIds','[]')||jsonb_build_array(r.entity_id) end,
      'presencePolicy',case when legacy_trigger_facet->>'retired'='true' or native_activation->>'presencePolicy'='always_active'
        then native_activation->>'presencePolicy' else 'when_connected_to_scene' end)
      from article k cross join resolved r where a.slug=k.slug and a.branch_id=${c.branch} and a.state_seq=${c.seq}`;
}
async function activationState(c:Scope,slug:string,wi:Doc|number|undefined) {
  if (wi==null) return;
  const half=(v:any)=>v==null || !Number.isFinite(+v) ? null:Math.floor(Number(v)/2);
  const pos=c.turn ?? c.seq,d=typeof wi==="number" ? {lastActivated:wi}:wi;
  const until=(left:any,absolute:any)=>left!=null && +left>0 ? pos+Math.floor(Number(left)/2):half(absolute);
  const stickyUntil=until(d.stickyLeft,d.sticky_until ?? d.stickyUntil ?? d.sticky_until_message ?? d.sticky);
  const cooldownUntil=until(d.cooldownLeft,d.cooldown_until ?? d.cooldownUntil ?? d.cooldown_until_message ?? d.cooldown);
  const lastActivated=d.active===true ? pos:half(d.last_activated ?? d.lastActivated ?? d.lastActivatedAt ?? d.last_activated_message ?? d.lastActivation);
  if (stickyUntil==null && cooldownUntil==null && lastActivated==null) return;
  await c.tx`insert into pg_temp.rpe_wiki_activation_state as w values(${c.world},${c.branch},${slug},${c.seq},${pos},
    ${stickyUntil},${cooldownUntil},${lastActivated}) on conflict(world_id,branch_id,slug,state_seq) do update set
      sticky_until_turn_seq=greatest(w.sticky_until_turn_seq,excluded.sticky_until_turn_seq),
      cooldown_until_turn_seq=greatest(w.cooldown_until_turn_seq,excluded.cooldown_until_turn_seq),
      last_activated_turn_seq=greatest(w.last_activated_turn_seq,excluded.last_activated_turn_seq)`;
}

export async function books(c:Scope,lumi:LumiverseReader|undefined,meta:Doc,user?:string) {
  const {tx}=c;
  const attached=lumi?.chatWorldBookAttachments(c.sourceBranch);
  const unpack=(row:Doc)=>({...row,...jsonOrText(row.doc_json ?? row.data_json ?? row.entry_json ?? {})});
  if (attached) {
    for await (const row of source(c,undefined,"lore_index")) attached.attachedBookIds.add(bookOf(unpack(row)));
    if (attached.worldInfoSettings) await seedWikiSettings(tx,c.world,attached.worldInfoSettings);
  }
  const enabled=(book:string)=>!attached || attached.attachedBookIds.has(book) && book!==attached.lumibooksDigestBookId;
  let inserted = 0;
  const all=jsonOrText(meta.wi_state) ?? {},state=all.entries ?? all;
  await tx`truncate v4_lore_bridge`;
  await tx`insert into v4_lore_bridge
    select case when t='lore_entry_number' then 'e-'||(d->>'n') else d->>'id' end,d->>'entry' from v4_input
    where t in ('lore_entry_number','lore_old_id') and (b is null or b=${c.sourceBranch} or b=${c.branch})
      and coalesce(d->>'world',d->>'world_id',${c.world})=${c.world}
      and d->>'entry' is not null and (case when t='lore_entry_number' then d->>'n' else d->>'id' end) is not null
    order by n on conflict do nothing`;
  for await (const b of source(c,lumi,"world_books",user))
    await collection(c,String(b.id),b.name ?? b.title ?? String(b.id),enabled(String(b.id)));
  for (const t of ["world_book_entries","lore_index"]) for await (const row of source(c,lumi,t,user)) {
    const e=unpack(row);
    const book=bookOf(e),uid=uidOf(e),title=String(e.comment || e.title || e.name || uid);
    const raw=String(e.content ?? e.text ?? e.body ?? e.line ?? e.markdown_template ?? e.entry_text ?? "");
    const codex=book===String(meta.lumibooks_codex_book_id),extensions=jsonOrText(row.extensions);
    if (book===String(meta.lumibooks_book_id)) {
      const lb=extensions?.lumibooks ?? {};
      if (lb.supersededByEntryId || lb.ghost) continue;
      const turn=(idx:unknown)=>idx!=null ? Math.max(1,Math.ceil((Number(idx)+1)/2)):undefined;
      await put(tx,"story_horizon",{...scope(c),horizon_id:"lumibooks-"+uid,kind:"horizon",title,
        payload_jsonb:{surface:"chronicle-spine",digest:raw,tier:Number(lb.tier ?? e.tier ?? e.level ?? 1),
          fromTurnSeq:turn(lb.firstMsgIdx),toTurnSeq:turn(lb.lastMsgIdx),audienceLayers:["company"]}},
        ["world_id","branch_id","reality_id","horizon_id","state_seq"]);
      continue;
    }
    const [prior]=await tx`select slug from v4_book_key where branch=${c.branch} and (book=${book}
      or (${t==="lore_index"} and book='*')) and uid=${uid} order by (book=${book}) desc limit 1`;
    if (t==="lore_index" && prior) {
      await register(c,book,uid,prior.slug,e);
      if (e.book_id!=null || e.bookId!=null || e.world_book_id!=null || e.book!=null) {
        await collection(c,book,book,enabled(book));
        await addMember(c,prior.slug,book,enabled);
      }
    }
    if (t==="lore_index" && !raw.trim()) continue;
    const content=(codex ? raw.replace(/^know:r[\w.:-]*\s*/gim,""):raw)
      .replace(/\{\{\/\/\s*secret(?:\s*\(known to ([^)]+)\))?\s*:\s*([^{}]*)\}\}/gi,
        (_,who,body)=>'{{#secret known="'+(who || 'Keeper" hidden_from="Keeper')+'"}}'+body+"{{/secret}}");
    const ast=compileMacro(content);
    if (t==="lore_index" && prior) {
      if (ast.hasSecrets) await twins(c,prior.slug,content,ast.nodes);
      continue;
    }
    const plain=textOf(ast.nodes,content),norm=normalizeSecretText(plain),hash=secretDigest(plain);
    let [twin]=prior || !norm ? []:await tx`select slug from v4_text
      where branch=${c.branch} and hash=${hash} order by slug limit 1`;
    if (!prior && !twin && norm) {
      [twin]=await tx`select slug from v4_text where branch=${c.branch} and norm % ${norm}
        order by similarity(norm,${norm}) desc,slug limit 1`;
    }
    const slug=prior?.slug ?? twin?.slug ?? "book-"+uuid(book,uid);
    await collection(c,book,book,enabled(book));
    await register(c,book,uid,slug,e);
    if (prior || twin) await addMember(c,slug,book,enabled);
    const present=await tx`select state_seq from pg_temp.rpe_wiki_article where branch_id=${c.branch}
      and slug=${slug} order by state_seq desc limit 1`;
    if (!prior && !twin) {
      const result=present.length
        ? await tx`insert into v4_text values(${c.branch},${slug},${norm},${hash}) on conflict do nothing`
        : await tx`insert into v4_text values(${c.branch},${slug},${norm},${hash})`;
      // Autovacuum cannot collect planner statistics for temporary tables.
      if (result.count) {
        inserted++;
        if (inserted === 50 || inserted === 250 || inserted === 750 || inserted === 1500) await tx`analyze v4_text`;
      }
    }
    if (!present.length) {
      const {native,facet}=triggers(codex ? {...e,
        key:list(e.key ?? e.keys ?? e.primary_keys ?? e.primaryKeys).filter(k=>!/^know:r/.test(k)),
        keysecondary:list(e.keysecondary ?? e.secondary_keys ?? e.secondaryKeys).filter(k=>!/^know:r/.test(k))}:e,attached?.worldInfoSettings);
      await put(tx,"wiki_article",{...revision(c),slug,collection_id:book,title,markdown_template:content,
        needs_public_review:true,epistemic_tier:"meta_secret",tier2_subfacet:"unreviewed_import_quarantine",native_activation:native,legacy_trigger_facet:facet});
    }
    if (ast.hasSecrets) await twins(c,slug,content,ast.nodes);
    if (codex) {
      const details=extensions?.lumibooks_codex ?? {};
      await put(tx,"imported_reference",{ref_id:"imported_codex:"+book+":"+uid,world_id:c.world,source_kind:"imported_codex",
        title,category:details.category ?? "",content_md:content,metadata_jsonb:e,created_at:c.created},["world_id","ref_id"]);
      const keys=[...list(e.key ?? e.keys ?? e.primary_keys ?? e.primaryKeys),...list(e.keysecondary ?? e.secondary_keys ?? e.secondaryKeys),
        ...raw.match(/know:r[\w.:-]+/g) ?? [],...JSON.stringify(details).match(/know:r[\w.:-]+/g) ?? []];
      for (const key of new Set(keys)) {
        if (!/^know:r/.test(key)) continue;
        const ref=unref(key.replace(/^know:r[^:]*:/,"").replace(/^know:/,""));
        const [alias]=await tx`select target from v4_redirect where branch=${c.branch} and reality=${c.reality} and id=${ref} limit 1`;
        const id=alias?.target ?? ref;
        await tx`insert into pg_temp.rpe_cast_belief(belief_rev_id,world_id,branch_id,reality_id,actor_id,
          subject_kind,subject_id,claim_facet,state_seq,stance,claim_md,confidence_bps,epistemic_mode)
          select ${uuid(c.branch,id,slug)},${c.world},${c.branch},${c.reality},actor_id,'wiki',${slug},'knowledge',${c.seq},
            'certain',${plain},10000,'authored_stance' from pg_temp.rpe_cast_seat_config
          where branch_id=${c.branch} and actor_id=${id} and not deleted limit 1 on conflict do nothing`;
      }
    }
    await activationState(c,slug,state[book]?.[uid] ?? state[book+":"+uid] ?? state[book+"."+uid] ?? state[e.id] ?? state[uid]);
  }
  for await (const d of source(c,lumi,"lore_binding",user)) await bindLore(c,d);
  for await (const d of source(c,lumi,"lore_proposal",user)) {
    const status=String(d.status ?? "").toLowerCase();
    await proposal(c,"lore-"+(d.id ?? d.proposal_id),d.title ?? d.name ?? uidOf(d),d.content ?? d.text ?? JSON.stringify(d),d,
      ["approved","accepted"].includes(status) ? "accepted":["refused","rejected"].includes(status) ? "rejected":"pending");
  }
}
