// CORE 13.1 and CR3.1–8. Finalize references and geometry after all domains
// have contributed. Derived search rows are lexical only until background indexing.
import { sanitizeProseAndExtractSpeakers } from "../../prose";
import { hideIntent } from "../chronicle";
import { seat } from "../cast";
import type { LumiverseReader } from "../lumiverse-reader";
import type { Scope, Tx } from "../staging";
import { books, prepareBooks } from "./books";
import { craft, speakerColors } from "./lumiverse";

async function placeActors(tx:Tx) {
  await tx`with actors as (
      select h.*,coalesce(h.place_id,
        (select e.place_id from pg_temp.rpe_chronicle_beat e join pg_temp.rpe_chronicle_turn t using(world_id,branch_id,turn_seq)
          where e.branch_id=h.branch_id and e.reality_id=h.reality_id and e.take_id=t.active_take_id and e.place_id is not null
          order by e.turn_seq desc,e.beat_index desc limit 1),
        (select p.place_id from pg_temp.rpe_place_floor_plan p where p.branch_id=h.branch_id and p.reality_id=h.reality_id
          and not p.deleted order by p.state_seq desc,p.place_id limit 1),
        (select e.entity_id from pg_temp.rpe_kernel_head_ptr e where e.branch_id=h.branch_id and e.reality_id=h.reality_id
          and e.kind='place' and not e.deleted order by e.entity_id limit 1)) room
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
export async function finishCandidate(tx:Tx,sample:()=>void,lumi?:LumiverseReader) {
  await chronology(tx,sample);
  await prepareBooks(tx);
  await tx`update pg_temp.rpe_relation_rev r set from_entity_id=a.target from v4_redirect a
    where r.branch_id=a.branch and r.reality_id=a.reality and r.from_entity_id=a.id`;
  await tx`update pg_temp.rpe_relation_rev r set to_entity_id=a.target from v4_redirect a
    where r.branch_id=a.branch and r.reality_id=a.reality and r.to_entity_id=a.id`;
  await tx`update pg_temp.rpe_entity_rev set state_json=jsonb_set(state_json,'{attributes}',
    coalesce(state_json->'attributes','{}')||jsonb_build_object('public',coalesce(state_json#>'{attributes,public}'='true',false)))`;
  const [old]=await tx`select exists(select from v4_input where t='rpe_branch') as upgrading`;
  let cursor="",world="";
  for (;;) {
    const [b]=await tx`select b.*,r.clock_epoch_ms from pg_temp.rpe_branch b left join pg_temp.rpe_reality r
      on b.branch_id=r.branch_id and b.active_reality_id=r.reality_id where b.branch_id>${cursor} order by b.branch_id limit 1`;
    if (!b) break;
    cursor=b.branch_id;
    const c:Scope={tx,world:b.world_id,branch:cursor,sourceBranch:cursor.slice(b.world_id.length+1),reality:b.active_reality_id,
      seq:Number(b.head_seq),turn:Number(b.head_turn_seq),node:"~",created:Number(b.updated_at),clock:b.clock_epoch_ms ?? 0,sample};
    for (;;) {
      const [missing]=await tx`select actor_id from pg_temp.rpe_cast_episode e where branch_id=${cursor} and not exists
        (select from pg_temp.rpe_cast_seat_config s where s.branch_id=e.branch_id and s.actor_id=e.actor_id) limit 1`;
      if (!missing) break;
      await seat(c,missing.actor_id,missing.actor_id,{},[],{});
    }
    const chat=lumi?.chat(c.sourceBranch);
    // A native world without an originating chat must never inherit another
    // world's external books, personas, archived prompts or display rules.
    const linked=chat ? lumi:undefined;
    if (old.upgrading) await speakerColors(c,linked,chat ?? {});
    await craft(c,linked,chat ?? {},world!==c.world);
    if (!b.parent_branch_id) await books(c,linked,chat?.metadata ?? {},chat?.userId);
    world=c.world;
    sample();
  }
  await tx`update pg_temp.rpe_cast_seat_config s set speaker_color_oklch=e.speaker_color
    from pg_temp.rpe_entity_rev e where s.branch_id=e.branch_id and s.actor_id=e.entity_id and e.speaker_color is not null`;
  await placeActors(tx);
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
    (select count(*)::int from rpe_v5.rpe_imported_reference where source_kind='legacy_regex_pcre') "inactiveLegacyScripts"
    from rpe_v5.rpe_kernel_receipt where op_kind='v4.story' limit 1`;
  return {worldId:root?.world_id,branchId:root?.branch_id.slice(root.world_id.length+1),headSeq:Number(root?.head_seq ?? 0),counts};
}
