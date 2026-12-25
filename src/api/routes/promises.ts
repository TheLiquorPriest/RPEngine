// CORE §§2.2, 6.6 and API §6.5. Resolve the newest version before status, paging or audience projection.
import { int, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { lineage, type Database, type Cut } from "../../kernel/cow/read";
import { isShowrunner } from "../../minds/tiers/access";
import { branch, head, id, invalid, page, route, seq, slice, type Route } from "../server/wire";
import { pov } from "../server/blueprint";

// API §6.5 forbids both detail rows and a pagination oracle in this projection.
const concealed=Object.freeze({veil:"down" as const,items:Object.freeze([] as never[]),nextCursor:null});
const schema=obj({limit:opt(int({minimum:1,maximum:100})),cursor:page.cursor,turnSeq:opt(seq),workspaceId:opt(id),
  status:opt(oneOf(["promised","claimed","settled","landed_otherwise","superseded","dropped"]))});
function current(sql:Database,cut:Cut) {
  return sql`with l as (${lineage(sql,cut)}), details as not materialized (
    select p.* from l join rpe_v5.rpe_promise_ledger p on p.world_id=${cut.worldId}
      and p.branch_id=l.branch_id and p.state_seq<=l.max_seq
    join lateral (select t.active_take_id,t.path_epoch from l x join rpe_v5.rpe_chronicle_turn t
      on t.world_id=p.world_id and t.branch_id=x.branch_id and t.turn_seq=p.literary_turn_seq
      and t.committed_state_seq<=x.max_seq order by x.ord desc limit 1) t
      on t.active_take_id=p.take_id and t.path_epoch=p.path_epoch
    where not p.deleted and not exists (select 1 from l n join rpe_v5.rpe_promise_ledger r
      on r.world_id=p.world_id and r.branch_id=n.branch_id and r.state_seq<=n.max_seq
      where r.promise_id=p.promise_id and (n.ord,r.state_seq)>(l.ord,p.state_seq))
  )`;
}

export const promiseRoutes:Route[]=[route("GET",branch+"/promises","play",schema,async(c,q)=>{
  const {sql}=c,{cut}=await head(c,{});
  const [active]=await sql`with l as (${lineage(sql,cut)}) select t.turn_seq::float8 as seq,
    case when t.phase_b1_status<>'settled' then 'clerk' when k.provenance->>'settlementStage'='castlife'
      then 'castlife' else 'keeper' end as stage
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
      coalesce((patches_jsonb->-1->>'wave')::int,0) as wave
    from details where true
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
