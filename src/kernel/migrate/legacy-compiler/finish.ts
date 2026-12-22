// CORE 13.1 and CR3.1–8. Finalize references and geometry after all domains
// have contributed. Derived search rows are lexical only until background indexing.
import { sanitizeProseAndExtractSpeakers } from "../../prose";
import { hideIntent } from "../chronicle";
import { seat } from "../cast";
import { wikiBooksMarker, type LumiverseReader } from "../lumiverse-reader";
import { record, resolvePackReferences } from "../packs";
import { entity } from "../spatial";
import { uuid, type Scope, type Tx } from "../staging";
import { books, prepareBooks } from "./books";
import { craft, speakerColors } from "./lumiverse";

async function placeActors(tx:Tx) {
  await tx`with actors as (
      select h.*,coalesce(h.place_id,
        (select e.place_id from pg_temp.rpe_chronicle_beat e join pg_temp.rpe_chronicle_turn t using(world_id,branch_id,turn_seq)
          join pg_temp.rpe_chronicle_take k using(world_id,branch_id,turn_seq,take_id)
          where e.branch_id=h.branch_id and e.reality_id=h.reality_id and e.take_id=t.active_take_id and e.place_id is not null
            and coalesce(k.provenance->>'systemOnly','false')<>'true'
          order by e.turn_seq desc,e.beat_index desc limit 1),
        (select p.place_id from pg_temp.rpe_place_floor_plan p where p.branch_id=h.branch_id and p.reality_id=h.reality_id
          and not p.deleted order by p.state_seq desc,p.place_id limit 1),
        (select s.fallback from v4_scene s where s.branch_id=h.branch_id and s.reality_id=h.reality_id)) room
      from pg_temp.rpe_kernel_head_ptr h where kind='person' and not deleted and alive_or_intact
        and coalesce(parent_mode,'at_place')='at_place'),
    occupied as (select a.*,count(*) over(partition by a.branch_id,a.reality_id,a.room,
      e.physical_parent#>>'{pose,posM,x}',e.physical_parent#>>'{pose,posM,y}') as collisions
      from actors a join pg_temp.rpe_entity_rev e using(world_id,branch_id,reality_id,entity_id,state_seq)),
    grid as (select a.*,row_number() over w-1 idx,ceil(sqrt(count(*) over w))::int side
      from occupied a where room is not null window w as (partition by branch_id,reality_id,room order by entity_id
        rows between unbounded preceding and unbounded following)),
    positions as (select g.*,jsonb_build_object('mode','at_place','pose',jsonb_build_object('realityId',g.reality_id,
        'placeId',room,'placementSource','inferred_from_turn_597','posM',jsonb_build_object(
        'x',(idx%side+0.5)*coalesce(nullif((plan_jsonb->>'widthM')::float,0),side)/side,
        'y',(idx/side+0.5)*coalesce(nullif((plan_jsonb->>'heightM')::float,0),side)/side,'z',0))) p
      from grid g left join lateral (select plan_jsonb from pg_temp.rpe_place_floor_plan f
        where f.branch_id=g.branch_id and f.reality_id=g.reality_id and f.place_id=g.room order by f.state_seq desc limit 1) bounds on true),
    placed as (update pg_temp.rpe_entity_rev e set physical_parent=p.p,state_json=jsonb_set(e.state_json,'{physicalParent}',p.p)
      from positions p where e.branch_id=p.branch_id and e.reality_id=p.reality_id and e.entity_id=p.entity_id
      and e.state_seq=p.state_seq and (p.collisions>1 or e.physical_parent#>'{pose,posM}' is null) returning e.*)
    update pg_temp.rpe_kernel_head_ptr h set place_id=p.physical_parent#>>'{pose,placeId}',parent_mode='at_place'
    from placed p where h.branch_id=p.branch_id and h.reality_id=p.reality_id and h.entity_id=p.entity_id`;
}
async function chronology(tx:Tx,sample:()=>void) {
  await tx`update pg_temp.rpe_chronicle_turn set committed_state_seq=turn_seq,prior_committed_state_seq=greatest(turn_seq-1,0)
    where committed_state_seq is null`;
  await tx`update pg_temp.rpe_chronicle_take set post_turn_state_seq=turn_seq,pre_turn_state_seq=greatest(turn_seq-1,0)
    where post_turn_state_seq=0`;
  await tx`delete from pg_temp.rpe_chronicle_beat where btrim(prose_literal)=''`;
  for (;;) {
    const [r]=await tx`select ctid::text as id,prose_literal from pg_temp.rpe_chronicle_beat
      where prose_literal ~* '<[[:space:]]*/?(intent|think|font)([[:space:]]|>)' limit 1`;
    if (!r) break;
    const clean=sanitizeProseAndExtractSpeakers(hideIntent(r.prose_literal),[],true,{recoverMalformedMarkup:true});
    if (clean.proseLiteral===r.prose_literal) throw Error("Unresolved historical prose markup");
    if (!clean.proseLiteral.trim()) await tx`delete from pg_temp.rpe_chronicle_beat where ctid=${r.id}::tid`;
    else await tx`update pg_temp.rpe_chronicle_beat set prose_literal=${clean.proseLiteral},speaker_spans='[]' where ctid=${r.id}::tid`;
    sample();
  }
}
async function offices(c:Scope) {
  const {tx}=c;
  let reality="",holder="",collective="";
  for (;;) {
    const page=await tx`with latest as (
        select distinct on (reality_id,relation_id) * from pg_temp.rpe_relation_rev
        where branch_id=${c.branch} order by reality_id,relation_id,state_seq desc
      ) select distinct on (r.reality_id,r.from_entity_id,r.to_entity_id) r.*,h.canonical_name from latest r
      join pg_temp.rpe_kernel_head_ptr g on g.branch_id=r.branch_id and g.reality_id=r.reality_id
        and g.entity_id=r.to_entity_id and g.kind='collective' and not g.deleted
      join pg_temp.rpe_kernel_head_ptr h on h.branch_id=r.branch_id and h.reality_id=r.reality_id
        and h.entity_id=r.from_entity_id and not h.deleted
      where (r.reality_id,r.from_entity_id,r.to_entity_id)>(${reality},${holder},${collective})
        and r.relation_type in ('holds_office_in','member_of') and not r.deleted and not exists(
        select from pg_temp.rpe_blueprint_record_rev v where v.branch_id=r.branch_id and v.reality_id=r.reality_id
          and v.blueprint_id='collectives-governance' and v.table_id='offices'
          and v.data_jsonb->>'collectiveEntityId'=r.to_entity_id and v.data_jsonb->>'holderEntityId'=r.from_entity_id)
      order by r.reality_id,r.from_entity_id,r.to_entity_id,r.relation_type,r.relation_id limit 100`;
    if (!page.length) break;
    for (const r of page) {
      reality=r.reality_id;
      holder=r.from_entity_id;
      collective=r.to_entity_id;
      const f=r.attributes_jsonb,officeId="office-"+uuid(r.to_entity_id,r.from_entity_id);
      await record({...c,reality:r.reality_id},"orgs","offices",officeId,{
        officeId,holderEntityId:r.from_entity_id,holderLabel:r.canonical_name,collectiveEntityId:r.to_entity_id,
        title:f.officeTitle ?? f.title ?? f.role ?? (r.relation_type==="member_of" ? "Member":"Officer"),
        status:"filled",authorityGrants:f.authorityGrants ?? f.grants ?? []});
      c.sample();
    }
  }
}

// A fork can inherit an entire cast and map. Only use ancestor positions
// visible at the fork cut, never a later move on a different path.
async function prepareScenes(tx:Tx,sample:()=>void) {
  await tx`update pg_temp.rpe_chronicle_beat b set membrane_acl='{"visibility":"secret","knownSeatIds":[]}'
    from pg_temp.rpe_chronicle_take t where (b.world_id,b.branch_id,b.turn_seq,b.take_id)=(t.world_id,t.branch_id,t.turn_seq,t.take_id)
      and t.provenance->>'systemOnly'='true'`;
  await tx`create temp table v4_visible on commit drop as
    with recursive path as (
      select branch_id origin,branch_id,parent_branch_id,fork_state_seq,head_seq cap,0 depth from pg_temp.rpe_branch
      union all select p.origin,b.branch_id,b.parent_branch_id,b.fork_state_seq,least(p.cap,p.fork_state_seq),p.depth+1
        from path p join pg_temp.rpe_branch b on b.branch_id=p.parent_branch_id
    ), visible as (
      select distinct on (p.origin,e.reality_id,e.entity_id) p.origin branch_id,e.reality_id,e.entity_id,e.kind,
        e.branch_id source_branch,e.state_seq,e.physical_parent#>>'{pose,placeId}' place_id,
        e.deleted,e.state_json#>>'{attributes,pov}'='true' pov
      from path p join pg_temp.rpe_entity_rev e using(branch_id)
      where e.state_seq<=p.cap and e.kind in ('person','place')
      order by p.origin,e.reality_id,e.entity_id,p.depth,e.state_seq desc
    ) select * from visible where not deleted`;
  await tx`create unique index on v4_visible(branch_id,reality_id,entity_id)`;
  await tx`create temp table v4_scene on commit drop as
    select branch_id,reality_id,min(entity_id) filter(where kind='person' and pov) actor,
      min(entity_id) filter(where kind='place') fallback from v4_visible group by branch_id,reality_id`;
  await tx`create unique index on v4_scene(branch_id,reality_id)`;
  // In a chat with no authored place the world itself is the only known region.
  for (;;) {
    const [r]=await tx`select b.world_id,b.branch_id,b.reality_id,w.title,h.head_seq,h.head_turn_seq,h.updated_at
      from pg_temp.rpe_chronicle_beat b join pg_temp.rpe_chronicle_take t using(world_id,branch_id,turn_seq,take_id)
      join pg_temp.rpe_branch h using(world_id,branch_id) join pg_temp.rpe_world w using(world_id)
      left join v4_scene s using(branch_id,reality_id)
      where s.fallback is null and b.place_id is null and coalesce(t.provenance->>'systemOnly','false')<>'true'
      order by b.branch_id,b.reality_id limit 1`;
    if (!r) break;
    const id="world-"+uuid(r.world_id,r.reality_id);
    await entity({tx,sample,world:r.world_id,branch:r.branch_id,reality:r.reality_id,sourceBranch:r.branch_id,
      seq:Number(r.head_seq),turn:Number(r.head_turn_seq),created:Number(r.updated_at),clock:0,node:"~"},
      id,{kind:"region",name:r.title});
    await tx`insert into v4_scene(branch_id,reality_id,fallback) values(${r.branch_id},${r.reality_id},${id})
      on conflict(branch_id,reality_id) do update set fallback=excluded.fallback`;
    sample();
  }
}

async function groundHistory(tx:Tx) {
  await tx`update v4_visible v set place_id=h.place_id from pg_temp.rpe_kernel_head_ptr h
    where v.source_branch=h.branch_id and v.reality_id=h.reality_id and v.entity_id=h.entity_id and v.state_seq=h.state_seq
      and v.kind='person' and v.place_id is distinct from h.place_id`;
  await tx`create temp table v4_history on commit drop as
    select b.world_id,b.branch_id,b.reality_id,b.turn_seq,b.take_id,b.beat_index,t.post_turn_state_seq seq,t.created_at,
      coalesce(b.place_id,sp.room,p.place_id,s.fallback) room,coalesce(s.actor,sp.actor,'narrator') actor,
      md5(jsonb_build_array('v4.beat',b.world_id,b.branch_id,b.turn_seq,b.take_id,b.beat_index)::text)::uuid minted
    from pg_temp.rpe_chronicle_beat b join pg_temp.rpe_chronicle_take t using(world_id,branch_id,turn_seq,take_id)
    left join v4_scene s using(branch_id,reality_id)
    left join v4_visible p on p.branch_id=b.branch_id and p.reality_id=b.reality_id and p.entity_id=s.actor
    left join lateral (
      select (array_agg(h.entity_id order by n))[1] actor,
        (array_agg(h.place_id order by n) filter(where h.place_id is not null))[1] room
      from jsonb_array_elements(b.speaker_spans) with ordinality spans(v,n)
      left join v4_redirect a on a.branch=b.branch_id and a.reality=b.reality_id and a.id=v->>'speakerEntityId'
      join v4_visible h on h.branch_id=b.branch_id and h.reality_id=b.reality_id and h.kind='person'
        and h.entity_id=coalesce(a.target,v->>'speakerEntityId')
    ) sp on true where coalesce(t.provenance->>'systemOnly','false')<>'true'`;
  await tx`insert into pg_temp.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,
      take_id,beat_index,world_clock_ms,actor_seat,op_kind,target_place_id,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    select h.minted,b.world_id,b.branch_id,b.reality_id,h.seq,b.turn_seq,b.take_id,b.beat_index,b.world_clock_ms,
      'Keeper','v4.beat',h.room,'{}',jsonb_build_object('partName',b.part_name,'placeId',h.room),'v4.beat',w.sovereignty_profile,h.created_at
    from pg_temp.rpe_chronicle_beat b join v4_history h using(world_id,branch_id,reality_id,turn_seq,take_id,beat_index)
    join pg_temp.rpe_branch w using(world_id,branch_id) where cardinality(b.receipt_ids)=0 on conflict(receipt_id) do nothing`;
  await tx`update pg_temp.rpe_chronicle_beat b set place_id=h.room,
    receipt_ids=case when cardinality(b.receipt_ids)=0 then array[h.minted] else b.receipt_ids end,
    membrane_acl='{"visibility":"public","knownSeatIds":[]}' from v4_history h
    where (b.branch_id,b.turn_seq,b.take_id,b.beat_index)=(h.branch_id,h.turn_seq,h.take_id,h.beat_index)`;
  await tx`insert into pg_temp.rpe_cast_sensory_inbox(sensory_id,world_id,branch_id,reality_id,actor_id,state_seq,
      literary_turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    select md5('witness:'||h.minted::text)::uuid,b.world_id,b.branch_id,b.reality_id,h.actor,h.seq,b.turn_seq,b.beat_index,
      b.receipt_ids[1],'clear',left(b.prose_literal,240),'consolidated'
    from pg_temp.rpe_chronicle_beat b join v4_history h using(world_id,branch_id,reality_id,turn_seq,take_id,beat_index)
    on conflict do nothing`;
}

async function seedVisibility(tx:Tx) {
  await tx`with speakers as (
      select distinct b.branch_id,b.reality_id,coalesce(a.target,v->>'speakerEntityId') id
      from pg_temp.rpe_chronicle_beat b join pg_temp.rpe_chronicle_turn t using(world_id,branch_id,turn_seq)
      cross join lateral jsonb_array_elements(b.speaker_spans) v
      left join v4_redirect a on a.branch=b.branch_id and a.reality=b.reality_id and a.id=v->>'speakerEntityId'
      where t.active_take_id=b.take_id and b.membrane_acl->>'visibility'='public'
    ), facts as (
      select e.ctid row_id,e.kind,e.is_public_baseline,coalesce(e.state_json->'attributes','{}') attrs,s.actor,
        (coalesce(e.state_json#>>'{attributes,legacyV4,secret}','false') in ('true','1')
          or coalesce(e.state_json#>>'{attributes,legacyV4,hidden}','false') in ('true','1')
          or lower(coalesce(e.state_json#>>'{attributes,legacyV4,visibility}',''))='secret') secret,
        e.kind in ('place','collective','vehicle','item','container','parcel') public_kind,
        e.kind='person' and s.actor is not null and (e.entity_id=s.actor or h.place_id=p.place_id or sp.id is not null or
          exists(select from pg_temp.rpe_cast_seat_config k where k.branch_id=e.branch_id and k.actor_id=e.entity_id and not k.deleted) or
          exists(select from pg_temp.rpe_cast_belief k where k.branch_id=e.branch_id and k.reality_id=e.reality_id
            and not k.deleted and k.subject_kind='person' and ((k.actor_id=s.actor and k.subject_id=e.entity_id)
              or (k.actor_id=e.entity_id and k.subject_id=s.actor))) or
          exists(select from pg_temp.rpe_relation_rev r where r.branch_id=e.branch_id and r.reality_id=e.reality_id
            and not r.deleted and r.visibility<>'secret' and ((r.from_entity_id=s.actor and r.to_entity_id=e.entity_id)
              or (r.to_entity_id=s.actor and r.from_entity_id=e.entity_id)))) known
      from pg_temp.rpe_entity_rev e join pg_temp.rpe_kernel_head_ptr h using(world_id,branch_id,reality_id,entity_id,state_seq)
      left join v4_scene s using(branch_id,reality_id)
      left join v4_visible p on p.branch_id=e.branch_id and p.reality_id=e.reality_id and p.entity_id=s.actor
      left join speakers sp on sp.branch_id=e.branch_id and sp.reality_id=e.reality_id and sp.id=e.entity_id
      where not e.deleted
    ) update pg_temp.rpe_entity_rev e set is_public_baseline=not f.secret and (f.public_kind or f.is_public_baseline),
      state_json=jsonb_set(e.state_json,'{attributes}',f.attrs||jsonb_build_object('public',
        not f.secret and (f.public_kind or coalesce(f.attrs->>'public'='true',false)))||
        case when f.secret and f.actor is not null then jsonb_build_object(
            'knownBySeatIds',coalesce(f.attrs->'knownBySeatIds','[]')-f.actor,
            'visitedBySeatIds',coalesce(f.attrs->'visitedBySeatIds','[]')-f.actor)
          when f.actor is not null and f.kind='place' and not (coalesce(f.attrs->'visitedBySeatIds','[]') ? f.actor)
            then jsonb_build_object('visitedBySeatIds',coalesce(f.attrs->'visitedBySeatIds','[]')||jsonb_build_array(f.actor))
          when f.known and not (coalesce(f.attrs->'knownBySeatIds','[]') ? f.actor)
            then jsonb_build_object('knownBySeatIds',coalesce(f.attrs->'knownBySeatIds','[]')||jsonb_build_array(f.actor))
          else '{}'::jsonb end)
      from facts f where e.ctid=f.row_id`;
}
export async function finishCandidate(tx:Tx,sample:()=>void,lumi?:LumiverseReader) {
  await chronology(tx,sample);
  await prepareBooks(tx);
  await tx`update pg_temp.rpe_relation_rev r set from_entity_id=a.target from v4_redirect a
    where r.branch_id=a.branch and r.reality_id=a.reality and r.from_entity_id=a.id`;
  await tx`update pg_temp.rpe_relation_rev r set to_entity_id=a.target from v4_redirect a
    where r.branch_id=a.branch and r.reality_id=a.reality and r.to_entity_id=a.id`;
  await resolvePackReferences(tx);
  await tx`update pg_temp.rpe_wiki_article a set retcon_fence=jsonb_set(retcon_fence,'{entityRefs}',
    (select jsonb_agg(coalesce(r.target,x.id) order by x.n) from jsonb_array_elements_text(a.retcon_fence->'entityRefs')
      with ordinality x(id,n) left join v4_redirect r on r.branch=a.branch_id and r.reality=b.active_reality_id and r.id=x.id))
    from pg_temp.rpe_branch b where b.branch_id=a.branch_id and jsonb_array_length(a.retcon_fence->'entityRefs')>0`;
  await tx`insert into pg_temp.rpe_media_binding(binding_id,world_id,branch_id,media_sha256,target_kind,target_id,membrane_visibility,state_seq)
    select md5(jsonb_build_array('lumiverse',b.branch_id,i.filename,i.digest)::text)::uuid,b.world_id,b.branch_id,
      i.digest,'chat_attachment',i.filename,'{}',0 from pg_temp.rpe_branch b cross join v4_images i
      where b.parent_branch_id is null on conflict do nothing`;
  const [old]=await tx`select exists(select from v4_input where t='rpe_branch') as upgrading`;
  await tx`create temp table v4_system_message(branch text,message text,primary key(branch,message)) on commit drop`;
  let cursor="",world="";
  for (;;) {
    const [b]=await tx`select b.*,r.clock_epoch_ms from pg_temp.rpe_branch b left join pg_temp.rpe_reality r
      on b.branch_id=r.branch_id and b.active_reality_id=r.reality_id where b.branch_id>${cursor} order by b.branch_id limit 1`;
    if (!b) break;
    cursor=b.branch_id;
    const sourceBranch=cursor.startsWith(b.world_id+":") ? cursor.slice(b.world_id.length+1):cursor;
    const c:Scope={tx,world:b.world_id,branch:cursor,sourceBranch,reality:b.active_reality_id,
      seq:Number(b.head_seq),turn:Number(b.head_turn_seq),node:"~",created:Number(b.updated_at),clock:b.clock_epoch_ms ?? 0,sample};
    for (;;) {
      const [missing]=await tx`select actor_id from pg_temp.rpe_cast_episode e where branch_id=${cursor} and not exists
        (select from pg_temp.rpe_cast_seat_config s where s.branch_id=e.branch_id and s.actor_id=e.actor_id) limit 1`;
      if (!missing) break;
      await seat(c,missing.actor_id,missing.actor_id,{},[],{});
    }
    await offices(c);
    const chat=lumi?.chat(c.sourceBranch);
    // A native world without an originating chat must never inherit another
    // world's external books, personas, archived prompts or display rules.
    const linked=chat ? lumi:undefined;
    await craft(c,linked,chat ?? {},world!==c.world);
    if (old.upgrading) {
      await speakerColors(c,linked,chat ?? {});
      if (linked) for (const id of linked.systemMessages(c.sourceBranch)) {
        await tx`insert into v4_system_message values(${c.branch},${id}) on conflict do nothing`;
        sample();
      }
    }
    if (!b.parent_branch_id) await books(c,linked,chat?.metadata ?? {},chat?.userId);
    world=c.world;
    sample();
  }
  // A fresh import can see v4_input.lore_index attachments that a later
  // SQLite-only repair cannot recover. Publication and source verification
  // commit this marker together. Existing v50 rows still need the backfill.
  if (lumi && !old.upgrading && (await tx`select to_regclass('rpe_v5.rpe_system_setting') as settings`)[0].settings)
    await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values ('global','','',${wikiBooksMarker},'true'::jsonb) on conflict do nothing`;
  await tx`update pg_temp.rpe_cast_seat_config s set speaker_color_oklch=e.speaker_color
    from pg_temp.rpe_entity_rev e where s.branch_id=e.branch_id and s.actor_id=e.entity_id and e.speaker_color is not null`;
  await tx`insert into v4_system_message
    select branch_id,provenance->>'message' from pg_temp.rpe_chronicle_take
    where provenance->>'seat'='system' and provenance->>'message' is not null on conflict do nothing`;
  await tx`update pg_temp.rpe_chronicle_take t set provenance=provenance||'{"systemOnly":true}'
    where provenance->>'seat'='system' or (branch_id,provenance->>'message') in (select branch,message from v4_system_message)`;
  await prepareScenes(tx,sample);
  await placeActors(tx);
  await groundHistory(tx);
  await seedVisibility(tx);
  await tx`insert into pg_temp.rpe_search_chunk(chunk_id,world_id,branch_id,reality_id,state_seq,world_clock_ms,layer,
      source_kind,source_id,membrane_acl,title_or_handle,body_text)
    select gen_random_uuid(),w.world_id,w.branch_id,b.active_reality_id,w.state_seq,0,2,'wiki',w.slug,
      case when w.needs_public_review or w.epistemic_tier<>'objective_truth' or position('{{' in w.markdown_template)>0
      then '{"visibility":"secret","knownSeatIds":[]}' else '{"visibility":"public"}' end::jsonb,w.title,w.markdown_template
    from pg_temp.rpe_wiki_article w join pg_temp.rpe_branch b using(world_id,branch_id) where not w.deleted
      and not exists(select from pg_temp.rpe_search_chunk s where s.branch_id=w.branch_id and s.source_kind='wiki'
        and s.source_id=w.slug and s.state_seq=w.state_seq)`;
  const [r]=await tx`select count(*)::int as "mediaBindings" from pg_temp.rpe_media_binding`;
  return r;
}
export async function wayfinding(tx:Tx) {
  const [root]=await tx`select world_id,branch_id,head_seq from rpe_v5.rpe_branch where disposition='live'
    and parent_branch_id is null order by head_turn_seq desc,branch_id limit 1`;
  const [counts]=await tx`select count(*) filter(where after_slice#>>'{story,kind}'='canon')::int canon,
    count(*) filter(where after_slice#>>'{story,kind}'='retcon')::int retcons,
    count(*) filter(where after_slice#>>'{story,kind}'='player')::int "tableBoundaries",
    count(*) filter(where after_slice#>>'{story,kind}'='record')::int "unconfirmedMentions",
    (select count(*)::int from rpe_v5.rpe_imported_reference where source_kind in ('preset','loom_item','lumia_item')) "importedReferences",
    (select count(*)::int from rpe_v5.rpe_imported_reference where source_kind in ('legacy_regex_pcre','legacy_regex_prompt')) "inactiveLegacyScripts"
    from rpe_v5.rpe_kernel_receipt where op_kind='v4.story' limit 1`;
  return {worldId:root?.world_id,branchId:root?.branch_id.slice(root.world_id.length+1),headSeq:Number(root?.head_seq ?? 0),counts};
}
