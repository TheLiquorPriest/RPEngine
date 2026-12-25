// CORE 13.1, 13.3. Keep the old rows on the transaction's connection until
// the registry, projections and account reconciliation have all succeeded.
import { upgradeCampaignRoles } from "../../ddl/roles";
import { rebuildSchema } from "../../backups/schema";
import { seatRoleSchema, type SeatRole } from "../../types";
import { dropSupersededV50Tables, RPE_TABLE_LIFECYCLE_REGISTRY, SUPERSEDED_V50_TABLES } from "../../ddl";
import { ident, rows, tables, type Doc, type Scope, type Tx } from "../staging";
import { episode, seat } from "../cast";
import { component, mount, packEntity, record } from "../packs";
import { entity, legacyKind, packOnly, portal, relation } from "../spatial";

const staged=new Set<string>(tables.map(t=>"rpe_"+t));
const retired=new Set<string>(SUPERSEDED_V50_TABLES);
export async function preserveV50(tx:Tx) {
  const old=new Set<string>();
  let cursor="";
  for (;;) {
    const page=await tx`select tablename from pg_tables where schemaname='rpe_v5' and tablename>${cursor}::name
      order by tablename limit 100`;
    if (!page.length) break;
    for (const {tablename:name} of page) {
      cursor=name;
      if (!retired.has(name) && !RPE_TABLE_LIFECYCLE_REGISTRY.some(t=>t.tableName===name)
        && !/^rpe_search_vec_[a-z0-9_-]+$/.test(name) && name!=="rpe_entity_relation")
        throw Error("Unknown v50 table "+name);
      old.add(name);
      const table=tx.identifier("rpe_v5",name);
      await tx`insert into v4_input(t,d) select ${name},to_jsonb(r) from ${table} r`;
    }
  }
  await dropSupersededV50Tables(tx);
  await rebuildSchema(tx,[...old,"rpe_system_setting","rpe_connection"]);
  return old;
}

// Rehydrate by column name, including defaults for columns added in v51.
// A missing required field or a failed cast aborts the entire cutover.
async function transfer(tx:Tx,name:string,stage:boolean,baseline=false) {
  const dest=(stage ? "pg_temp.":"rpe_v5.")+(/^rpe_search_vec_[a-z0-9_-]+$/.test(name) ? '"'+name+'"':ident(name));
  const cols=await tx`select attname,pg_get_expr(adbin,adrelid) def from pg_attribute a
    left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where attrelid=${dest}::regclass and attnum>0 and not attisdropped and attgenerated='' order by attnum limit 200`;
  if (!cols.length) throw Error("Missing migration target "+name);
  const names=cols.map(col=>ident(col.attname)).join(",");
  const values=cols.map(col=>col.def ? `coalesce(r.${ident(col.attname)},${col.def})`:"r."+ident(col.attname)).join(",");
  const state="coalesce((d->>'state_seq')::bigint,(d->>'turn_seq')::bigint,(d->>'updated_at_turn_seq')::bigint,(d->>'created_at_turn_seq')::bigint,0)";
  const changes:Record<string,string>={
    state_seq:state,literary_turn_seq:"coalesce(d->'literary_turn_seq',d->'turn_seq')",
    world_id:"coalesce(d->'world_id',to_jsonb(b.world_id))",at_state_seq:"coalesce(d->'at_state_seq',d->'at_turn_seq')",
    fork_state_seq:"coalesce(d->'fork_state_seq',d->'fork_turn_seq')",head_turn_seq:"coalesce((d->>'head_turn_seq')::bigint,(d->>'fork_turn_seq')::bigint,0)",
    plan_jsonb:"coalesce(d->'plan_jsonb',jsonb_build_object('rooms',d->'rooms','walls',d->'walls','fixtures',d->'fixtures','anchorZones',d->'anchor_zones'))",
    mode_preset:"case when d->>'mode_preset' in ('solo_play','vtt_table','book_showrun','world_forge') then d->>'mode_preset' else 'solo_play' end",
    native_activation:`coalesce(d->'native_activation','{"presencePolicy":"reference_only","boundEntityIds":[],"vectorSemanticEnabled":false,"audienceLayers":["company","gm","narrator"]}'::jsonb)`,
    epistemic_tier:"coalesce(d->>'epistemic_tier','meta_secret')",needs_public_review:"coalesce((d->>'needs_public_review')::boolean,true)",
    encoding_state:"'consolidated'::text",relation_type:"coalesce(d->>'relation_type',d->>'kind')",
    ancestry:`coalesce((select jsonb_agg((s-'fromTurnSeq'-'maxTurnSeq')||jsonb_build_object(
      'fromStateSeq',coalesce(s->'fromStateSeq',s->'fromTurnSeq','0'::jsonb),'maxStateSeq',coalesce(s->'maxStateSeq',s->'maxTurnSeq')))
      from jsonb_array_elements(d->'ancestry') s),'[]'::jsonb)`,
  };
  const patch=cols.filter(col=>Object.hasOwn(changes,col.attname)).map(col=>"'"+col.attname+"',"+changes[col.attname]).join(",");
  let filter=name==="rpe_entity_rev" ? " and d->>'kind' in ('person','place','item','container','vehicle','collective','parcel','phenomenon')":"";
  if (baseline && name==="rpe_kernel_receipt") filter+=` and (d->>'op_kind' not like 'v4.%'
    or not exists(select from v4_roots where branch=i.b and cap>=(${state})::bigint))`;
  if (baseline && ["rpe_entity_rev","rpe_relation_rev","rpe_chronicle_take","rpe_chronicle_beat","rpe_chronicle_turn",
    "rpe_cast_seat_config","rpe_cast_private_desk","rpe_cast_sensory_inbox","rpe_cast_episode","rpe_cast_belief","rpe_place_floor_plan"].includes(name))
    filter+=` and not exists(select from v4_roots where branch=i.b and cap>=(${state})::bigint)`;
  await tx.unsafe(`insert into ${dest} (${names}) overriding system value
    select ${values} from v4_input i left join pg_temp.rpe_branch b on b.branch_id=i.b
    cross join lateral jsonb_populate_record(null::${dest},d||jsonb_build_object(${patch})) r
    where i.t=$1 ${filter} order by i.n on conflict do nothing`,[name]);
}
export async function heads(tx:Tx) {
  await tx`insert into pg_temp.rpe_kernel_head_ptr
    (world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,kind,canonical_name,standing,place_id,
      parent_entity_id,parent_mode,alive_or_intact,deleted,human_handle)
    select distinct on(branch_id,reality_id,entity_id) world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,
      receipt_id,kind,canonical_name,standing,physical_parent#>>'{pose,placeId}',coalesce(physical_parent->>'parentEntityId',
      physical_parent->>'surfaceEntityId',physical_parent->>'hostEntityId'),physical_parent->>'mode',alive_or_intact,deleted,human_handle
    from pg_temp.rpe_entity_rev order by branch_id,reality_id,entity_id,state_seq desc
    on conflict(branch_id,reality_id,entity_id) do update set state_seq=excluded.state_seq,receipt_id=excluded.receipt_id,
      literary_turn_seq=excluded.literary_turn_seq,canonical_name=excluded.canonical_name,kind=excluded.kind,
      standing=excluded.standing,place_id=excluded.place_id,parent_entity_id=excluded.parent_entity_id,parent_mode=excluded.parent_mode,
      alive_or_intact=excluded.alive_or_intact,deleted=excluded.deleted where excluded.state_seq>rpe_kernel_head_ptr.state_seq`;
}
async function replay(c:Scope,d:Doc) {
  const a=d.after_slice ?? {};
  const debit=a.deltaDebit ?? a.delta_debit,credit=a.deltaCredit ?? a.delta_credit;
  if ((debit!=null || credit!=null) && (debit==null || credit==null || BigInt(debit)!==BigInt(credit)))
    throw Error("Unbalanced owner receipt");
  for (const change of a.blueprintDeltas ?? a.blueprints ?? []) {
    const key=change.key ?? change, v=change.value ?? change.next ?? change;
    const bp=key.blueprint_id ?? key.blueprintId;
    if (!bp) continue;
    const at={...c,reality:key.reality_id ?? key.realityId ?? c.reality};
    if (key.table_id ?? key.tableId) await record(at,bp,key.table_id ?? key.tableId,key.record_id ?? key.recordId,
      v.data_jsonb ?? v.data ?? v,!!v.deleted);
    else if (key.component_id ?? key.componentId) await component(at,bp,key.component_id ?? key.componentId,
      key.entity_id ?? key.entityId,v.data_jsonb ?? v.data ?? v,undefined,true);
  }
  for (const {entity:e,realityId} of a.revisions ?? []) if (e?.entityId) {
    if (!["person","place","item","container","vehicle","collective","parcel","phenomenon"].includes(e.kind)) continue;
    await c.tx`insert into pg_temp.rpe_entity_rev(world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,
      receipt_id,kind,canonical_name,standing,state_json,physical_parent,deleted) values(${c.world},${c.branch},${realityId ?? c.reality},
      ${e.entityId},${c.seq},${c.turn ?? null},${d.receipt_id},${e.kind},${e.canonicalName},${e.standing ?? "established"},
      ${JSON.stringify(e)}::text::jsonb,${JSON.stringify(e.physicalParent) ?? null}::text::jsonb,${!!e.deleted}) on conflict do nothing`;
  }
}
// Only the transaction-local v50 spool is rewritten. Resolve identity before
// copying typed rows or replaying receipts, so a later edit cannot fork a mind.
async function reconcileActors(tx:Tx,sample:()=>void) {
  const [any]=await tx`select from v4_redirect a join pg_temp.rpe_kernel_head_ptr h
    on h.branch_id=a.branch and h.reality_id=a.reality and h.entity_id=a.target where h.kind='person' limit 1`;
  if (!any) return;
  const keys=new Set(["actor_id","actorId","actor_seat","actorSeat","entity_id","entityId","targetEntityId","source_actor_id",
    "sourceActorId","subject_id","scene_focalizer_actor_id","speakerEntityId","entity_refs","entityRefs","target_entity_ids","targetEntityIds"]);
  for await (const {d,n} of rows(tx,tx`t in ('rpe_entity_rev','rpe_cast_tier1_slot','rpe_cast_tier2_memory','rpe_cast_tier3_self',
      'rpe_cast_seat_config','rpe_cast_episode','rpe_cast_private_desk','rpe_cast_belief','rpe_cast_sensory_inbox',
      'rpe_kernel_receipt','rpe_chronicle_beat') and exists(select from v4_roots r where r.branch=v4_input.b
        and (t='rpe_cast_tier1_slot' or (t='rpe_kernel_receipt' and d->>'op_kind' not like 'v4.%')
          or coalesce((d->>'state_seq')::bigint,(d->>'turn_seq')::bigint,
            (d->>'updated_at_turn_seq')::bigint,(d->>'created_at_turn_seq')::bigint,0)>r.cap))`,sample)) {
    const refs=new Set<string>();
    function visit(value:any,key:string,targets?:Map<string,string>):any {
      if (typeof value==="string" && keys.has(key)) {
        const prefix=/^(character:|entity:)/.exec(value)?.[0] ?? "",raw=value.slice(prefix.length);
        refs.add(raw);
        const target=targets?.get(raw);
        return target ? (prefix==="character:" ? prefix:"")+target:value;
      }
      if (Array.isArray(value)) return value.map(v=>visit(v,key,targets));
      if (value && typeof value==="object") {
        for (const field of Object.keys(value)) {
          if (field==="legacyV4") continue;
          const next=visit(value[field],field,targets);
          if (key==="standingGraph") {
            refs.add(field);
            const target=targets?.get(field);
            if (target && target!==field) {
              delete value[field];
              value[target]=next;
              continue;
            }
          }
          if (targets) value[field]=next;
        }
      }
      return value;
    }
    visit(d,"");
    if (!refs.size) continue;
    const found=await tx`select a.id,a.target from v4_redirect a join pg_temp.rpe_kernel_head_ptr h
      on h.branch_id=a.branch and h.reality_id=a.reality and h.entity_id=a.target and h.kind='person'
      join pg_temp.rpe_branch b on b.branch_id=h.branch_id
      where a.branch=${d.branch_id} and a.reality=coalesce(${d.reality_id ?? null},b.active_reality_id)
        and a.id=any(${[...refs]}::text[]) limit ${refs.size}`;
    if (found.length) {
      visit(d,"",new Map(found.map(r=>[r.id,r.target])));
      await tx`update v4_input set d=${JSON.stringify(d)}::text::jsonb where n=${n}`;
    }
  }
}
export async function restoreV50(tx:Tx,old:Set<string>,baseline:boolean,sample:()=>void) {
  await tx`create temp table v4_roots on commit drop as select branch_id branch,head_seq cap from pg_temp.rpe_branch`;
  if (baseline) await reconcileActors(tx,sample);
  for (const name of staged) if (old.has(name) && !["rpe_kernel_head_ptr","rpe_blueprint_mount","rpe_blueprint_head_ptr",
    "rpe_blueprint_ref_edge","rpe_portal"].includes(name)) await transfer(tx,name,true,baseline);
  await heads(tx);
  if (baseline) await tx`update pg_temp.rpe_world w set title=i.d->>'title',
      updated_at=greatest(updated_at,(i.d->>'updated_at')::bigint),canon_rev=coalesce((i.d->>'canon_rev')::bigint,canon_rev)
    from v4_input i where i.t='rpe_world' and i.d->>'world_id'=w.world_id`;
  await tx`update pg_temp.rpe_branch b set head_seq=greatest(b.head_seq,(i.d->>'head_seq')::bigint),
    head_turn_seq=greatest(b.head_turn_seq,(i.d->>'head_turn_seq')::bigint),rph_session_id=coalesce(i.d->>'rph_session_id',b.rph_session_id)
    from v4_input i where i.t='rpe_branch' and b.branch_id=i.b`;
  await tx`create temp table v50_replay on commit drop as
    select i.b,row_number() over(partition by i.b order by coalesce(i.d->>'state_seq',i.d->>'turn_seq')::bigint,
      (i.d->>'beat_index')::int,(i.d->>'created_at')::bigint,i.d->>'receipt_id') as ordinal,i.n
    from v4_input i join v4_roots r on i.b=r.branch where i.t='rpe_kernel_receipt' and i.d->>'op_kind' not like 'v4.%'
      and (lower(i.d->>'actor_seat')='owner' or coalesce(i.d->>'state_seq',i.d->>'turn_seq')::bigint>r.cap)`;
  await tx`create unique index on v50_replay(b,ordinal)`;
  let cursor="";
  for (;;) {
    const [branch]=await tx`select b.*,r.clock_epoch_ms,s.cap from pg_temp.rpe_branch b left join pg_temp.rpe_reality r
      on b.branch_id=r.branch_id and b.active_reality_id=r.reality_id left join v4_roots s on s.branch=b.branch_id
      where b.branch_id>${cursor} order by b.branch_id limit 1`;
    if (!branch) break;
    cursor=branch.branch_id;
    const c:Scope={tx,world:branch.world_id,branch:cursor,sourceBranch:cursor,seq:Number(branch.head_seq),
      turn:Number(branch.head_turn_seq),created:Number(branch.updated_at),clock:branch.clock_epoch_ms ?? 0,
      reality:branch.active_reality_id,node:"~",sample};
    const base=branch.cap!=null;
    const selected=tx`b=${cursor} and (not ${base} or coalesce((d->>'state_seq')::bigint,(d->>'turn_seq')::bigint,
      (d->>'updated_at_turn_seq')::bigint,(d->>'created_at_turn_seq')::bigint,0)>${branch.cap ?? 0})`;
    // Complete all recovered heads before tier 3 can ask seat() to create a person.
    for await (const {d} of rows(tx,tx`${selected} and t='rpe_entity_rev'
      and d->>'kind' not in ('person','place','item','container','vehicle','collective','parcel','phenomenon')`,sample)) {
      const at={...c,seq:Number(d.state_seq ?? d.turn_seq ?? d.updated_at_turn_seq ?? c.seq),reality:d.reality_id ?? c.reality};
      const state=d.state_json ?? {},legacy=state.attributes?.legacyV4 ?? {};
      const rawKind=legacyKind({...state,kind:d.kind});
      const value={...legacy,...state,kind:rawKind,name:d.canonical_name,humanHandle:d.human_handle ?? state.humanHandle,
        physicalParent:d.physical_parent ?? state.physicalParent,deleted:d.deleted};
      if (packOnly.test(rawKind)) {
        if (!(await tx`select from pg_temp.rpe_blueprint_record_rev where branch_id=${at.branch}
          and reality_id=${at.reality} and record_id=${d.entity_id} limit 1`).length)
          await packEntity(at,d.entity_id,value);
      } else await entity(at,d.entity_id,value);
    }
    for await (const {d,t} of rows(tx,tx`${selected} and t in ('rpe_portal','rpe_entity_relation',
        'rpe_cast_tier2_memory','rpe_cast_tier3_self','rpe_blueprint_mount','rpe_blueprint_component')`,sample)) {
      const at={...c,seq:Number(d.state_seq ?? d.turn_seq ?? d.updated_at_turn_seq ?? c.seq),reality:d.reality_id ?? c.reality};
      if (t==="rpe_portal") await portal({...at,reality:d.from_reality_id},d.portal_id,d.from_place_id,d.to_place_id,
        {...d,toRealityId:d.to_reality_id,traversal:d.traversal_jsonb,visual:d.visual_jsonb});
      if (t==="rpe_entity_relation") {
        await relation(at,d.relation_id,d.from_entity_id,d.to_entity_id,d.relation_type ?? d.kind,d.attributes_jsonb ?? {});
      }
      if (t==="rpe_cast_tier2_memory") await episode(at,d.actor_id,d.memory_id,d);
      if (t==="rpe_cast_tier3_self") {
        const slots=await tx`select d->>'slot_id' "slotId",(d->>'slot_index')::int "slotIndex",d->>'kind' kind,
          d->>'text_vernacular' text,(d->>'updated_at_turn_seq')::bigint "updatedAtTurnSeq" from v4_input
          where b=${cursor} and t='rpe_cast_tier1_slot' and d->>'actor_id'=${d.actor_id} order by 2 limit 12`;
        await seat(at,d.actor_id,d.actor_id,d.payload_jsonb ?? {},slots,d);
      }
      if (t==="rpe_blueprint_mount") {
        await mount(at,d.blueprint_id);
        if (d.bundle_jsonb?.tables) await tx`update pg_temp.rpe_blueprint_mount set
          bundle_jsonb=${JSON.stringify(d.bundle_jsonb)}::text::jsonb,semver=${d.semver},enabled=${d.enabled ?? true},
          granularity=${d.granularity},deleted=${d.deleted ?? false},paused_hooks=${d.paused_hooks ?? []}::text[],
          verb_approval_policies=${JSON.stringify(d.verb_approval_policies ?? {})}::text::jsonb
          where branch_id=${cursor} and blueprint_id=${d.blueprint_id} and state_seq=${at.seq}`;
      }
      if (t==="rpe_blueprint_component") await component(at,d.blueprint_id,d.component_id,d.entity_id,d.data_jsonb,undefined,base);
    }
    if (base) {
      // Reapply receipts in revision order, independent of the old heap's physical order.
      let last=0;
      for (;;) {
        const [next]=await tx`select r.ordinal,i.d from v50_replay r join v4_input i using(n)
          where r.b=${cursor} and r.ordinal>${last} order by r.ordinal limit 1`;
        if (!next) break;
        const {d}=next;
        await replay({...c,seq:Number(d.state_seq ?? d.turn_seq),turn:Number(d.literary_turn_seq ?? c.turn)},d);
        last=Number(next.ordinal);
        sample();
      }
    }
  }
  await heads(tx);
  await tx`update pg_temp.rpe_branch b set head_seq=greatest(b.head_seq,(select max(k.state_seq)
    from pg_temp.rpe_kernel_receipt k where k.branch_id=b.branch_id)),head_turn_seq=greatest(b.head_turn_seq,
    (select max(t.turn_seq) from pg_temp.rpe_chronicle_turn t where t.branch_id=b.branch_id))`;
  if (!baseline) await tx`insert into v4_money select distinct on(branch_id,reality_id,record_id)
    branch_id,reality_id,record_id,data_jsonb->>'currency',(data_jsonb->>'minorUnits')::int,(data_jsonb->>'balanceMinor')::numeric
    from (select b branch_id,rid reality_id,d->>'record_id' record_id,d->'data_jsonb' data_jsonb,
      (d->>'state_seq')::bigint state_seq from v4_input where t='rpe_blueprint_record_rev'
        and d->>'blueprint_id'='economy-core' and d->>'table_id'='accounts' and not (d->>'deleted')::boolean) old
    order by branch_id,reality_id,record_id,state_seq desc on conflict do nothing`;
  const [balance]=await tx`with current as (
      select distinct on(branch_id,reality_id,record_id) branch_id branch,reality_id reality,record_id id,
        data_jsonb->>'currency' currency,(data_jsonb->>'minorUnits')::int scale,
        case when deleted then 0 else (data_jsonb->>'balanceMinor')::numeric end amount
      from pg_temp.rpe_blueprint_record_rev where blueprint_id='economy-core' and table_id='accounts'
      order by branch_id,reality_id,record_id,state_seq desc),
    changes as (select branch,reality,currency,scale,coalesce(c.amount,0)-coalesce(m.amount,0) delta
      from current c full join v4_money m using(branch,reality,id,currency,scale) join v4_roots using(branch)),
    totals as (select sum(greatest(delta,0)) credit,sum(greatest(-delta,0)) debit from changes group by branch,reality,currency,scale)
    select coalesce(sum(credit),0)::text credit,coalesce(sum(debit),0)::text debit,bool_or(credit<>debit) drift from totals`;
  if (balance.drift) throw Error("Unbalanced owner receipt replay");
  return {deltaDebit:balance.debit,deltaCredit:balance.credit};
}
export async function restoreSystemTables(tx:Tx,old:Set<string>) {
  for (const t of RPE_TABLE_LIFECYCLE_REGISTRY) if (old.has(t.tableName) && !staged.has(t.tableName)
      && t.tableName!=="rpe_migration_report") await transfer(tx,t.tableName,false);
  for (const t of old) if (/^rpe_search_vec_[a-z0-9_-]+$/.test(t)) await transfer(tx,t,false);
  await tx`select setval(pg_get_serial_sequence('rpe_v5.rpe_ingestion_candidate','ordinal'),
    coalesce(max(ordinal),1),max(ordinal) is not null) from rpe_v5.rpe_ingestion_candidate limit 1`;
  await tx`insert into rpe_v5.rpe_guidance_artifact(artifact_id,layer,world_id,branch_id,rel_path,mode,content,off_flag,updated_at)
    select gen_random_uuid(),
      case when lower(coalesce(d->>'layer',d->>'scope','')) in ('global','world','branch')
        then lower(coalesce(d->>'layer',d->>'scope',''))
        when nullif(coalesce(b,''),'') is not null then 'branch'
        when nullif(coalesce(d->>'world_id',''),'') is not null then 'world'
        else 'global' end,
      coalesce(d->>'world_id',''),coalesce(b,''),coalesce(d->>'rel_path',d->>'path',d->>'file_path'),
      case when lower(coalesce(d->>'mode','replace'))='append' then 'append' else 'replace' end,
      coalesce(d->>'content',d->>'text',d->>'body',''),coalesce((d->>'off_flag')::boolean,false),
      coalesce((d->>'updated_at')::bigint,0)
    from v4_input where t='rpe_system_file' and nullif(coalesce(d->>'rel_path',d->>'path',d->>'file_path'),'') is not null`;
  // The kernel role schema is also the key type of SEAT_EPISTEMIC_MATRIX.
  // Keep this downward dependency so the compiler never loads the pipeline.
  const roles = (seatRoleSchema.enum as readonly SeatRole[]).map(name=>name==="Principal Character" ?
    "character" : name.toLowerCase().replaceAll(" ","-"));
  const role=tx`case lower(replace(replace(key,'_','-'),' ','-'))
    when 'director' then 'stage-director' when 'principal-cast' then 'character' when 'principal-character' then 'character'
    when 'excavator' then 'corpus-excavator' when 'salience-gate' then 'salience_gate'
    else lower(replace(replace(key,'_','-'),' ','-')) end`;
  // Null selectors mean inheritance. Preserve independent settings (including
  // enabled=false) and let a canonical selector win over its former name.
  const normalized=tx`(value - 'connection' - 'model' - 'thinkingLevel' - 'connectionId' - 'modelId' - 'effort')
    || jsonb_strip_nulls(jsonb_build_object(
      'connectionId',coalesce(nullif(value->>'connectionId',''),nullif(value->>'connection','')),
      'modelId',coalesce(nullif(value->>'modelId',''),nullif(value->>'model','')),
      'effort',coalesce(nullif(value->>'effort',''),nullif(value->>'thinkingLevel',''))))`;
  await tx`create temp table v50_profiles on commit drop as
    select d,coalesce(d->>'profile_id',d->>'id',d->>'name') id,coalesce((d->>'updated_at')::bigint,0) updated,
      coalesce(d->>'active',d->>'is_active',d->>'selected','false') in ('true','1') active,
      coalesce((select jsonb_object_agg(${role},${normalized} order by (key=${role}),key)
        from jsonb_each(case when jsonb_typeof(raw)='object' then raw else '{}'::jsonb end)
        where key<>'' and jsonb_typeof(value)='object'),'{}'::jsonb) bindings
    from v4_input cross join lateral (select coalesce(nullif(d->'bindings','null'::jsonb),
      nullif(d->'bindings_jsonb','null'::jsonb),d->'config') raw) source
    where t='rpe_system_profile'`;
  await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
    select 'global','','','profile:'||id,d||jsonb_build_object('bindings',bindings,'updatedAt',updated)
    from v50_profiles order by active desc,updated desc,id on conflict do nothing`;
  await tx`update rpe_v5.rpe_seat_model_override a set config=${normalized}
    from (select role,config as value from rpe_v5.rpe_seat_model_override) o
    where o.role=a.role and jsonb_typeof(value)='object'`;
  await tx`with agents as (
      select ${role} role,${normalized} config,d->>'profile_id' profile_id,
        coalesce((d->>'updated_at')::bigint,0) updated_at,n
      from v4_input cross join lateral (select coalesce(d->>'role',d->>'agent',d->>'agent_id',d->>'agent_name') as key,
        coalesce(nullif(d->'config','null'::jsonb),nullif(d->'config_jsonb','null'::jsonb),d->'value',d) as value) a
      where t='rpe_system_agent_config' and nullif(key,'') is not null and jsonb_typeof(value)='object'
    ) insert into rpe_v5.rpe_seat_model_override(role,config,profile_id,updated_at)
      select distinct on (role) role,config,profile_id,updated_at from agents order by role,updated_at desc,n
      on conflict(role) do update set config=excluded.config || rpe_seat_model_override.config,
        profile_id=coalesce(rpe_seat_model_override.profile_id,excluded.profile_id),
        updated_at=greatest(rpe_seat_model_override.updated_at,excluded.updated_at)`;
  // Even an empty active profile outranks all historical selections.
  await tx`create temp table v50_chosen on commit drop as
    select id,updated,bindings from v50_profiles where active is true
      order by updated desc,id limit 1`;
  await tx`with seats as (
      select key as role,value as config,id,updated from v50_chosen cross join lateral jsonb_each(bindings)
        where key<>'default'
      union all
      select role,bindings->'default',id,updated from v50_chosen cross join unnest(${roles}::text[]) as s(role)
        where bindings ? 'default' and not (bindings ? role)
    ) insert into rpe_v5.rpe_seat_model_override(role,config,profile_id,updated_at)
      select role,config,id,updated from seats
      on conflict(role) do update set config=excluded.config || rpe_seat_model_override.config,
        profile_id=coalesce(rpe_seat_model_override.profile_id,excluded.profile_id),
        updated_at=greatest(rpe_seat_model_override.updated_at,excluded.updated_at)`;
  await tx`update rpe_v5.rpe_guidance_artifact a set base_shipped_sha256=coalesce(i.d->>'base_shipped_sha256',i.d->>'sha256')
    from v4_input i where i.t='rpe_system_file_pin' and a.rel_path=coalesce(i.d->>'path',i.d->>'rel_path')
      and a.world_id=coalesce(i.d->>'world_id','') and a.branch_id=coalesce(i.b,'')`;
  await tx`insert into rpe_v5.rpe_guidance_artifact(artifact_id,layer,world_id,branch_id,rel_path,content,updated_at)
    select gen_random_uuid(),case when nullif(coalesce(b,''),'') is not null then 'branch'
        when nullif(coalesce(d->>'world_id',''),'') is not null then 'world'
        else 'global' end,
      coalesce(d->>'world_id',''),coalesce(b,''),'.prompts/studio.json',coalesce(d->'config',d->'config_jsonb',d)::text,
      coalesce((d->>'updated_at')::bigint,0) from v4_input where t='rpe_system_prompt_config'`;
  await upgradeCampaignRoles(tx);
  return await tx<{role:string;id:string;model:string|null}[]>`select key as role,value->>'connectionId' id,
    value->>'modelId' model from v50_chosen cross join lateral jsonb_each(bindings)
    where key=any(${[...roles,"default"]}::text[]) and value->>'connectionId' is not null limit ${roles.length+1}`;
}
