// CORE §§2, 13.1. Rewrite role selectors, never names or authored prose.
// v50 prompt configs have already become .prompts/studio.json at this point.
import type { TransactionSql as Tx } from "postgres";
import { apply } from "@earendil-works/chord/delta";

export const stagePath=(path:string)=>path.replace(/^((?:\.?agents|\.profiles\/[^/]+|windows|workspace\/agents|persistent-workspace)\/)director(?=\/|$)/,"$1stage-director");

export async function upgradeCampaignRoles(tx:Tx) {
  const [first]=await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
    values('global','','','migration.v52.stage_director_v1','true'::jsonb) on conflict do nothing returning key`;
  if (!first) return;
  await tx`with legacy as (
      delete from rpe_v5.rpe_seat_model_override where role='director' returning *
    ) insert into rpe_v5.rpe_seat_model_override(role,config,profile_id,updated_at)
      select 'stage-director',config,profile_id,updated_at from legacy
    on conflict(role) do update set config=excluded.config || rpe_seat_model_override.config,
      profile_id=coalesce(rpe_seat_model_override.profile_id,excluded.profile_id),
      updated_at=greatest(rpe_seat_model_override.updated_at,excluded.updated_at)`;
  await tx`update rpe_v5.rpe_turn_seat_context_trace t set
    seat_role=case when seat_role='Director' then 'Stage Director' else 'stage-director' end,
    seat_id=case when seat_id='director' and not exists(
      select from rpe_v5.rpe_turn_seat_context_trace x where x.world_id=t.world_id and x.branch_id=t.branch_id
      and x.literary_turn_seq=t.literary_turn_seq and x.take_id=t.take_id and x.beat_index=t.beat_index
      and x.seat_id='stage-director') then 'stage-director' else seat_id end
    where seat_role in ('Director','director')`;
  await tx`update rpe_v5.rpe_guidance_artifact set rel_path=regexp_replace(rel_path,
      '^([.]?agents|[.]profiles/[^/]+)/director/','\\1/stage-director/')
    where rel_path ~ '^([.]?agents|[.]profiles/[^/]+)/director/'`;
  await tx.unsafe(`create or replace function pg_temp.v52_roles(j jsonb, field text default '') returns jsonb
    language plpgsql as $$
    declare result jsonb;
    begin
      if j is null or j::text not ilike '%"director"%' then return j; end if;
      if jsonb_typeof(j)='object' then
        select jsonb_object_agg(case when key='director' and field in ('bindings','roles','agents') then 'stage-director' else key end,
          pg_temp.v52_roles(value,key) order by (key='stage-director')) into result from jsonb_each(j);
        return result;
      elsif jsonb_typeof(j)='array' then
        select jsonb_agg(pg_temp.v52_roles(value,field) order by ord) into result from jsonb_array_elements(j) with ordinality a(value,ord);
        return result;
      elsif field in ('roles','role','seatRole','seat_role','targetRoles','ownerRole','agentRole') then
        if j='"director"' then return '"stage-director"'; elsif j='"Director"' then return '"Stage Director"'; end if;
      end if;
      return j;
    end; $$`);
  await tx`update rpe_v5.rpe_guidance_artifact set content=pg_temp.v52_roles(content::jsonb)::text
    where rel_path='.prompts/studio.json' and content ilike '%"director"%'`;
  await tx`update rpe_v5.rpe_system_setting set value=pg_temp.v52_roles(value,case when key like 'pin:%' then 'roles' else '' end)
    where (key like 'pin:%' or key like 'profile:%') and value::text ilike '%"director"%'`;
  await tx`update rpe_v5.rpe_cast_seat_config set competence_envelope=pg_temp.v52_roles(competence_envelope),
    geological_self=pg_temp.v52_roles(geological_self),working_slots=pg_temp.v52_roles(working_slots),
    player_persona=pg_temp.v52_roles(player_persona)
    where (competence_envelope::text || geological_self::text || working_slots::text || coalesce(player_persona::text,'')) ilike '%"director"%'`;
  await upgradeStandingActors(tx);
  // Earlier sweeps recorded the decision on the receipt. Preserve the identity
  // of the original episode and attach the decision to its CoW audit shadow.
  await tx`with decisions as (
    select k.world_id,k.branch_id,k.state_seq,k.after_slice->>'fenceId' fence,
      c->>'id' id,case c->>'disposition' when 'leave_unaware' then 'permitted_character_error'
        when 'align' then 'aligned' when 'excise' then 'excised' end disposition
    from rpe_v5.rpe_kernel_receipt k cross join lateral jsonb_array_elements(k.after_slice->'choices') c
    where k.op_kind='wiki.retcon.sweep' and c->>'kind'='episode'
  ) update rpe_v5.rpe_cast_episode e set retcon_disposition=d.disposition from decisions d
    where e.world_id=d.world_id and e.branch_id=d.branch_id and e.state_seq=d.state_seq
      and e.retcon_fence_id=d.fence and e.source_episode_id::text=d.id and e.retcon_disposition is null`;
  await tx`with decisions as (
    select k.world_id,k.branch_id,k.state_seq,k.after_slice->>'fenceId' fence,
      c->>'id' id,case c->>'disposition' when 'leave_unaware' then 'permitted_character_error'
        when 'align' then 'aligned' when 'excise' then 'excised' end disposition
    from rpe_v5.rpe_kernel_receipt k cross join lateral jsonb_array_elements(k.after_slice->'choices') c
    where k.op_kind='wiki.retcon.sweep' and c->>'kind'='belief'
  ) update rpe_v5.rpe_cast_belief b set retcon_disposition=d.disposition,
    retcon_fence_id=case when d.disposition='permitted_character_error' then d.fence else b.retcon_fence_id end
    from decisions d where b.world_id=d.world_id and b.branch_id=d.branch_id
      and b.state_seq in (d.state_seq,d.state_seq+1) and b.retcon_disposition is null
      and b.derived_from_belief_rev_ids[cardinality(b.derived_from_belief_rev_ids)]::text=d.id`;
  await tx`update rpe_v5.rpe_wiki_article set tier2_subfacet=case when needs_public_review
      then 'unreviewed_import_quarantine' else 'locked_mystery_twist' end
    where tier2_subfacet is null and (needs_public_review or epistemic_tier='meta_secret')`;
}

const newSeat=(id:string)=>id==="actor:director" ? "actor:stage-director" : id==="director" ? "stage-director" : id;
const seatLists=new Set(["members","observers","allowSeats","denySeats","targetSeatIds","satisfiedBy","signOffs"]);
const selectors=new Set(["seatId","actorId","waitingSeatId","authorSeatId","lockedBy","role","seatRole","agentRole"]);

function renameStanding(value:unknown,kind:string,field=""):unknown {
  if (Array.isArray(value)) {
    const values=value.map(item=>renameStanding(item,kind,field));
    return seatLists.has(field) ? [...new Set(values)] : values;
  }
  if (!value || typeof value!=="object") {
    if (typeof value!=="string" || !(seatLists.has(field) || selectors.has(field))) return value;
    return field==="role" && value==="Director" ? "Stage Director" : newSeat(value);
  }
  const obj=value as Record<string,unknown>;
  const dictionary=field==="byId" && kind==="rph.actors" || field==="seats" || field==="faults";
  const entries=Object.entries(obj).map(([key,val])=>{
    const replacement=dictionary ? newSeat(key) : key;
    const item=renameStanding(val,kind,key);
    return [replacement,item] as const;
  });
  const next=Object.fromEntries(entries);
  if (dictionary) {
    for (const key of ["director","actor:director"]) {
      const name=newSeat(key);
      if (Object.hasOwn(obj,key) && Object.hasOwn(obj,name))
        next[name]=renameStanding(obj[name],kind,name);
    }
  }
  const actor=kind==="rph.actor.state" && !field || kind==="rph.actors" && field==="actor:director";
  if (actor && (field==="actor:director" || obj.id==="director" || obj.id==="actor:director"))
    Object.assign(next,{id:"stage-director",name:"Stage Director",role:"stage-director"});
  if (kind==="mux.seats" && (field==="director" || field==="actor:director"))
    Object.assign(next,{id:newSeat(field),name:"Stage Director"});
  return next;
}

// RPH stores addresses twice. Rebase affected Chord deltas at their original
// sequence so a historical cut and the latest read agree, even for array edits.
export async function upgradeStandingActors(tx:Tx) {
  const [catalog]=await tx`select to_regclass('public.rph_document_revisions') is not null
    and to_regclass('public.rph_documents') is not null as ready limit 1`;
  if (!catalog.ready) return;
  let session="",id="0";
  for (;;) {
    const docs=await tx`select d.session_id,d.id,d.kind,d.key_value from public.rph_documents d
      where (d.session_id,d.id)>(${session},${id}::bigint) and d.retired_at is null
        and exists(select from rpe_v5.rpe_branch b where b.rph_session_id=d.session_id)
        and d.kind in ('rph.actors','rph.actor.state','rph.rooms','pi.agent','rph.room.inbox',
          'mux.seats','mux.channel','mux.cursor','mux.stage','mux.artifact','mux.barrier')
        and (d.key_value in ('actor:director','director') or d.kind='mux.cursor' and d.key_value like 'director:%'
          or exists(select from public.rph_document_revisions r where r.session_id=d.session_id
            and r.document_id=d.id and (r.content ilike '%"director"%' or r.content like '%"actor:director"%')))
      order by d.session_id,d.id limit 64`;
    for (const d of docs) {
      session=d.session_id;
      id=d.id;
      const key=d.kind==="mux.cursor" ? d.key_value.replace(/^director:/,"stage-director:") : newSeat(d.key_value);
      if (key!==d.key_value) await tx`update public.rph_documents set key_value=${key},
        record=jsonb_set(record::jsonb,'{key}',to_jsonb(${key}::text))::text where session_id=${session} and id=${id}`;
      let seq="-1",value:unknown;
      for (;;) {
        const [r]=await tx`select seq,kind,content from public.rph_document_revisions
          where session_id=${session} and document_id=${id} and seq>${seq}
          order by seq limit 1`;
        if (!r) break;
        seq=r.seq;
        const content=JSON.parse(r.content);
        value=r.kind==="base" ? content : apply(value,content);
        const renamed=JSON.stringify(renameStanding(value,d.kind));
        if (r.kind==="delta" || renamed!==JSON.stringify(value))
          await tx`update public.rph_document_revisions set kind='base',content=${renamed}
            where session_id=${session} and document_id=${id} and seq=${seq}`;
      }
    }
    if (docs.length<64) return;
  }
}
