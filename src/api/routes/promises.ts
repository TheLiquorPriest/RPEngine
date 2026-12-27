// CORE §§2.2, 6.6 and API §6.5. Resolve the newest version before status, paging or audience projection.
import type { TransactionSql, Row } from "postgres";
import type { Delta } from "../../kernel/cow/projections";
import { mutate, outsideUndoGroup } from "../../kernel/cow/write";
import { horizonTierSchema, offscreenSpecSchema } from "../../kernel/types";
import { promisePole, validatePromiseHorizon } from "../../kernel/promises";
import { arr, int, lit, num, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { lineage, type Database, type Cut } from "../../kernel/cow/read";
import { isShowrunner } from "../../minds/tiers/access";
import { branch, conflict, denied, missing, key, revision, label, write, type Context, head, id, invalid, page, route, seq, slice, type Route } from "../server/wire";
import { settlementPasses } from "../../pipeline/seats";
import { pov } from "../server/blueprint";

// API §6.5 forbids both detail rows and a pagination oracle in this projection.
const settlementStage=settlementPasses[2].stage;
const concealed=Object.freeze({veil:"down" as const,items:Object.freeze([] as never[]),nextCursor:null});
const kind=oneOf(["inventory_currency","spatial_travel","entity_detail","clock_obligation","consequence_ruling","offscreen_character_beat"]);
const schema=obj({kind:opt(kind),horizonTier:opt(horizonTierSchema),realityId:opt(id),asOfStateSeq:page.asOfStateSeq,limit:page.limit,cursor:page.cursor,turnSeq:opt(seq),workspaceId:opt(id),
  status:opt(oneOf(["promised","claimed","settled","landed_otherwise","superseded","dropped"]))});
function current(sql:Database,cut:Cut,undo?:{group?:string}) {
  return sql`with l as (${lineage(sql,cut)}), details as not materialized (
    select p.* from l join rpe_v5.rpe_promise_ledger p on p.world_id=${cut.worldId}
      and p.branch_id=l.branch_id and p.state_seq<=l.max_seq
    left join lateral (select t.active_take_id,t.path_epoch from l x join rpe_v5.rpe_chronicle_turn t
      on t.world_id=p.world_id and t.branch_id=x.branch_id and t.turn_seq=p.literary_turn_seq
      and t.committed_state_seq<=x.max_seq order by x.ord desc limit 1) t
      on t.active_take_id=p.take_id and t.path_epoch=p.path_epoch
    where (t.active_take_id is not null or p.literary_turn_seq=0 and p.take_id='editorial')
      ${undo ? sql`` : sql`and not p.deleted`} and not exists (select 1 from l n join rpe_v5.rpe_promise_ledger r
      on r.world_id=p.world_id and r.branch_id=n.branch_id and r.state_seq<=n.max_seq
      ${undo?.group ? sql`and (n.branch_id<>${cut.branchId} or ${outsideUndoGroup(sql,cut,sql`r.state_seq`,undo.group)})` : sql``}
      where r.promise_id=p.promise_id and (n.ord,r.state_seq)>(l.ord,p.state_seq))
  )`;
}

const root=branch+"/promises",item=root+"/:promiseId";
const params={...revision,horizonTier:opt(horizonTierSchema),dueClockMs:opt(union([num(),lit(null)])),
  triggerConditionMd:opt(union([label,lit(null)])),offscreenSpec:opt(offscreenSpecSchema),title:opt(label),summary:opt(str({minLength:1}))};
const create=obj({...params,promiseId:opt(id),kind,title:label,canonicalTargetId:opt(id),reconciliationUnitKey:opt(id),
  dependsOnIds:opt(arr(id,{uniqueItems:true})),affectedWorkspaceIds:opt(arr(id)),witnessSeatIds:opt(arr(id))});
const patch=obj({...params,status:opt(oneOf(["settled","landed_otherwise","superseded","dropped"])),resolutionNote:opt(label)});
function project(p:Row) {
  return {promiseId:p.promise_id,title:p.public_title,publicTitle:p.public_title,summary:p.spec_jsonb.summary,
    kind:p.kind,status:p.status,horizonTier:p.horizon_tier,dueClockMs:p.due_clock_ms,triggerConditionMd:p.trigger_condition_md,
    offscreenSpec:p.offscreen_spec_jsonb,realityId:p.reality_id,resolutionNote:p.spec_jsonb.resolutionNote,
    stateSeq:Number(p.state_seq),turnSeq:Number(p.literary_turn_seq),takeId:p.take_id,beatIndex:p.beat_index,
    canonicalTargetId:p.canonical_target_id,dependsOnIds:p.depends_on_ids,affectedWorkspaceIds:p.affected_workspace_ids,
    witnessSeatIds:p.witness_seat_ids,sovereigntyPole:p.sovereignty_pole,landedOtherwise:p.landed_otherwise_jsonb};
}
async function append(tx:TransactionSql,cut:Cut,p:Row) {
  const row={...p,world_id:cut.worldId,branch_id:cut.branchId,state_seq:cut.seq};
  await tx`insert into rpe_v5.rpe_promise_ledger select (jsonb_populate_record(null::rpe_v5.rpe_promise_ledger,
    ${JSON.stringify(row)}::text::jsonb)).*`;
}
export async function undoPromise(tx:TransactionSql,cut:Cut,prior:Row,expected:number,group?:string) {
  // Undoing a creation leaves a tombstone which only its inverse can restore.
  const [p]=await tx`${current(tx,cut,{group})} select state_seq from details
    where promise_id=${prior.promise_id} and reality_id=${cut.realityId}
      and branch_id=${cut.branchId} and state_seq=${expected} limit 1`;
  if (!p) conflict();
  await append(tx,cut,prior);
}
export async function promiseAt(sql:Database,cut:Cut,promiseId:string) {
  const [p]=await sql`${current(sql,cut)} select * from details where promise_id=${promiseId} and reality_id=${cut.realityId} limit 1`;
  return p && project(p);
}
export function checkPromiseHorizon(q:Row) {
  try {
    validatePromiseHorizon({kind:q.kind,horizonTier:q.horizonTier,dueClockMs:q.dueClockMs ?? undefined,
      triggerConditionMd:q.triggerConditionMd ?? undefined,offscreenSpec:q.offscreenSpec ?? undefined});
  } catch { invalid("The promise horizon or off-screen specification is invalid."); }
}
async function save(c:Context,q:Static<typeof create>|Static<typeof patch>) {
  const request=await write(c,q),promiseId=c.params.promiseId ?? ("promiseId" in q && q.promiseId || key());
  let saved!:Row;
  const result=await mutate(c.sql,request,"promise.edit",async(tx,cut)=>{
    const [old]=await tx`${current(tx,cut)} select * from details where promise_id=${promiseId} limit 1`;
    if (c.params.promiseId && !old || old && old.reality_id!==cut.realityId) missing();
    const creation="kind" in q ? q : undefined,edit="kind" in q ? undefined : q;
    if (old && old.status!=="promised" && !(old.status==="claimed" && edit?.status)) conflict();
    if (edit && !Object.keys(edit).some(k=>!Object.hasOwn(revision,k))) invalid();
    if (edit?.resolutionNote && !edit.status) invalid();
    const status=edit?.status ?? "promised";
    if (old && creation && (old.kind!==creation.kind || creation.dependsOnIds && !Bun.deepEquals(old.depends_on_ids,creation.dependsOnIds))) conflict();
    const [epoch]=await tx`with l as (${lineage(tx,cut)}) select t.turn_seq,t.active_take_id,t.path_epoch
      from l join rpe_v5.rpe_chronicle_turn t using(branch_id) where t.world_id=${cut.worldId} and t.committed_state_seq<=l.max_seq
      order by t.turn_seq desc,l.ord desc limit 1`;
    const depends:string[]=old?.depends_on_ids ?? creation?.dependsOnIds ?? [];
    const row:Row={...old,promise_id:promiseId,reality_id:cut.realityId,world_id:cut.worldId,branch_id:cut.branchId,state_seq:cut.seq,
      literary_turn_seq:old?.literary_turn_seq ?? epoch?.turn_seq ?? 0,take_id:old?.take_id ?? epoch?.active_take_id ?? "editorial",
      path_epoch:old?.path_epoch ?? epoch?.path_epoch ?? 1,beat_index:old?.beat_index ?? 0,kind:old?.kind ?? creation!.kind,status,
      canonical_target_id:creation?.canonicalTargetId ?? old?.canonical_target_id,
      reconciliation_unit_key:creation?.reconciliationUnitKey ?? old?.reconciliation_unit_key ?? creation?.canonicalTargetId ?? promiseId,
      depends_on_ids:depends,public_title:q.title ?? old?.public_title,spec_jsonb:{...old?.spec_jsonb,
        summary:q.summary ?? old?.spec_jsonb?.summary ?? q.title,...edit?.resolutionNote && {resolutionNote:edit.resolutionNote}},
      patches_jsonb:old?.patches_jsonb ?? [],prose_additions_md:old?.prose_additions_md ?? "",
      sovereignty_pole:old?.sovereignty_pole ?? promisePole(cut.sovereigntyProfile),sovereignty_snapshot:old?.sovereignty_snapshot ?? cut.sovereigntyProfile,
      affected_workspace_ids:creation?.affectedWorkspaceIds ?? old?.affected_workspace_ids ?? [],
      witness_seat_ids:creation?.witnessSeatIds ?? old?.witness_seat_ids ?? [],deleted:false,created_at:old?.created_at ?? Date.now(),
      landed_otherwise_jsonb:status==="landed_otherwise" ? {resolutionNote:edit?.resolutionNote} : null,
      settled_at_state_seq:status==="settled" || status==="landed_otherwise" ? cut.seq : null,
      horizon_tier:q.horizonTier ?? old?.horizon_tier ?? "turn",due_clock_ms:q.dueClockMs===undefined ? old?.due_clock_ms : q.dueClockMs,
      trigger_condition_md:q.triggerConditionMd===undefined ? old?.trigger_condition_md : q.triggerConditionMd,
      offscreen_spec_jsonb:q.offscreenSpec ?? old?.offscreen_spec_jsonb};
    checkPromiseHorizon(project(row));
    const [blocked]=await tx`${current(tx,cut)} select 1 where
      (not ${!!old} and exists(select from l join rpe_v5.rpe_promise_ledger p using(branch_id)
        where p.world_id=${cut.worldId} and p.state_seq<=l.max_seq and p.promise_id=${promiseId}))
      or exists(select from details where promise_id<>${promiseId} and reality_id=${cut.realityId}
        and literary_turn_seq=${row.literary_turn_seq} and status not in ('superseded','dropped')
        and (reconciliation_unit_key=${row.reconciliation_unit_key} or canonical_target_id=${row.canonical_target_id ?? null}))
      or (${status!=="dropped" && status!=="superseded"} and exists(select from unnest(${depends}::text[]) d(id)
        left join details p on p.promise_id=d.id and p.reality_id=${cut.realityId}
        where p.promise_id is null or p.status in ('superseded','dropped') or
        (${status!=="promised"} and p.status not in ('settled','landed_otherwise')))) limit 1`;
    if (blocked) conflict();
    await append(tx,cut,row);
    saved=row;
    const image=(promise:Row):Delta & {promise:Row}=>({promise});
    return {before:image(old ?? {...row,deleted:true}),after:image(row),wordedSummary:row.public_title};
  });
  return {...isShowrunner(c.viewer) && project(saved),...result,promiseId};
}
export async function nextHinge(sql:Database,cut:Cut,start:number,end:number) {
  const [p]=await sql`${current(sql,cut)} select due_clock_ms,kind,public_title,spec_jsonb->>'summary' summary from details
    where reality_id=${cut.realityId} and status in ('promised','claimed') and due_clock_ms>${start} and due_clock_ms<=${end}
    order by due_clock_ms,promise_id limit 1`;
  return p && {atClockMs:p.due_clock_ms,kind:p.kind,title:p.public_title,summary:p.summary};
}
export const promiseRoutes:Route[]=[
  route("GET",item,"play",obj({realityId:opt(id),asOfStateSeq:opt(seq)}),async(c,q)=>{
    if (!isShowrunner(c.viewer)) denied();
    return await promiseAt(c.sql,(await head(c,q)).cut,c.params.promiseId) ?? missing();
  }),
  route("POST",root,"owner_any_veil",create,save,"actor"),
  route("PATCH",item,"owner_any_veil",patch,save,"actor"),
  route("GET",branch+"/promises","play",schema,async(c,q)=>{
  const {sql}=c,{cut}=await head(c,{asOfStateSeq:q.asOfStateSeq});
  const [active]=await sql`with l as (${lineage(sql,cut)}) select t.turn_seq::float8 as seq,
    case when t.phase_b1_status<>'settled' then 'clerk' when k.provenance->>'settlementStage'=${settlementStage}
      then ${settlementStage}::text else 'keeper' end as stage
    from l join rpe_v5.rpe_chronicle_turn t on t.branch_id=l.branch_id and t.world_id=${cut.worldId}
      and t.committed_state_seq<=l.max_seq
    join rpe_v5.rpe_chronicle_take k on k.world_id=t.world_id and k.branch_id=t.branch_id
      and k.turn_seq=t.turn_seq and k.take_id=t.active_take_id
    where (t.phase_b1_status<>'settled' or t.phase_b2_status<>'settled') and not exists (
      select 1 from l n join rpe_v5.rpe_chronicle_turn r on r.branch_id=n.branch_id and r.world_id=t.world_id
        and r.turn_seq=t.turn_seq and r.committed_state_seq<=n.max_seq where n.ord>l.ord)
    order by t.turn_seq limit 1`;
  if (!isShowrunner(c.viewer)) {
    const actor=(c.viewer.principalKind==="owner" ? await pov(c,cut) : c.viewer.seatId)?.replace(/^character:/,"");
    const witnessed=actor && active ? await sql`${current(sql,cut)}
      select distinct unnest(p.affected_workspace_ids) as id from details p where p.literary_turn_seq=${active.seq}
        and ${actor}=any(p.witness_seat_ids) and exists (
          select 1 from l join rpe_v5.rpe_cast_sensory_inbox i on i.world_id=p.world_id
            and i.branch_id=l.branch_id and i.state_seq<=l.max_seq
          join rpe_v5.rpe_kernel_receipt r on r.receipt_id=i.source_receipt_id and r.take_id=p.take_id
          where i.actor_id=${actor} and i.reality_id=p.reality_id and i.literary_turn_seq=p.literary_turn_seq
            and i.beat_index=p.beat_index) order by id` : [];
    return {...concealed,updating:!!active,witnessedWorkspaceIds:witnessed.map(r=>r.id)};
  }
  const [summary]=await sql`${current(sql,cut)}, pending as (
    select affected_workspace_ids from details where status in ('promised','claimed'))
    select count(*)::int as n,array(select distinct unnest(affected_workspace_ids) from pending order by 1) ids from pending`;
  const limit=q.limit ?? 50;
  const cursor=q.cursor?.match(/^(\d+):(\d+):(.+)$/);
  if (q.cursor && !cursor) invalid();
  const rows=await sql`${current(sql,cut)}
    select promise_id as "promiseId",literary_turn_seq::float8 as "turnSeq",take_id as "takeId",beat_index as "beatIndex",
      path_epoch as "pathEpoch",state_seq::float8 as "stateSeq",kind,status,canonical_target_id as "canonicalTargetId",
      reconciliation_unit_key as "reconciliationUnitKey",depends_on_ids as "dependsOnIds",public_title as "publicTitle",
      sovereignty_pole as "sovereigntyPole",affected_workspace_ids as "affectedWorkspaceIds",witness_seat_ids as "witnessSeatIds",
      landed_otherwise_jsonb as "landedOtherwise",settled_at_state_seq::float8 as "settledAtStateSeq",
      horizon_tier as "horizonTier",due_clock_ms as "dueClockMs",trigger_condition_md as "triggerConditionMd",
      offscreen_spec_jsonb as "offscreenSpec",reality_id as "realityId",public_title as title,spec_jsonb->>'summary' as summary,
      spec_jsonb->>'resolutionNote' as "resolutionNote",coalesce((patches_jsonb->-1->>'wave')::int,0) as wave
    from details where true
      ${q.kind ? sql`and kind=${q.kind}` : sql``}
      ${q.horizonTier ? sql`and horizon_tier=${q.horizonTier}` : sql``}
      ${q.realityId ? sql`and reality_id=${q.realityId}` : sql``}
      ${q.status ? sql`and status=${q.status}` : sql``}
      ${q.turnSeq!=null ? sql`and literary_turn_seq=${q.turnSeq}` : sql``}
      ${q.workspaceId ? sql`and ${q.workspaceId}=any(affected_workspace_ids)` : sql``}
      ${cursor ? sql`and (literary_turn_seq,coalesce((patches_jsonb->-1->>'wave')::int,0),promise_id)>
        (${cursor[1]}::bigint,${cursor[2]}::int,${cursor[3]})` : sql``}
    order by literary_turn_seq,wave,promise_id limit ${limit+1}`;
  const {items,nextCursor}=slice(rows,limit,r=>[r.turnSeq,r.wave,r.promiseId].join(":"),cut.seq,cut.realityId);
  return {veil:"showrunner",settlingTurnSeq:active?.seq ?? null,stage:active?.stage ?? "idle",
    pendingWorldDetailsCount:summary.n,affectedWorkspaceIds:summary.ids,items,
    nextCursor};
},"main")];
