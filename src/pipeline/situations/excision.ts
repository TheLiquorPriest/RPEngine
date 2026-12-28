// CORE §17.2. A state can contain several receipts. Use the writing turn's
// state for unnumbered projections and the literary key for its own rows.
import type { TransactionSql } from "postgres";
import type { TableLifecycle } from "../../kernel/ddl/registry";
import { effective, lineage, type Cut } from "../../kernel/cow/read";
import type { TurnWindow } from "./steward";

export interface Excision extends TurnWindow {
  turnSeq:number;
  preserve:boolean;
  headSeq:number;
  undo:string;
  receiptId:string;
}

// The receipt and Chronicle move first in the lifecycle registry. Read the
// stamps from either location so the result is independent of table order.
export function turnStates(tx:TransactionSql,c:Cut,x:Excision) {
  const own=tx`world_id=${c.worldId} and branch_id in (${c.branchId},${x.undo})`;
  return tx`select state_seq from rpe_v5.rpe_kernel_receipt where ${own} and literary_turn_seq>=${x.turnSeq}
      and state_seq>${x.turnStartSeq} and state_seq<=${x.turnEndStateSeq}
    union all select committed_state_seq from rpe_v5.rpe_chronicle_turn where ${own} and turn_seq>=${x.turnSeq}
    union all select post_turn_state_seq from rpe_v5.rpe_chronicle_take where ${own} and turn_seq>=${x.turnSeq}
    union all select (provenance->>'settledStateSeq')::bigint from rpe_v5.rpe_chronicle_take
      where ${own} and turn_seq>=${x.turnSeq}`;
}

export function archivedRows(tx:TransactionSql,c:Cut,x:Excision,t:TableLifecycle) {
  const seq=t.stateSeqCol ? tx.identifier("r",t.stateSeqCol) : undefined;
  const literary=t.turnSeqCol ? tx.identifier("r",t.turnSeqCol) : undefined;
  const own=tx`r.branch_id=${c.branchId} ${t.hasWorldId ? tx`and r.world_id=${c.worldId}` : tx``}`;
  if (!seq || x.preserve && ["rpe_turn_seat_context_trace","rpe_wiki_activation_state","rpe_cast_sensory_inbox"].includes(t.tableName))
    return tx`${own} and ${literary!}>=${x.turnSeq}`;
  if (!x.preserve) return tx`${own} and ${seq}>${c.seq}`;
  if (t.tableName==="rpe_branch_snapshot") return tx`${own} and ${seq}>${c.seq}`;
  if (t.scope==="branch_ephemeral") return tx`false`;
  const window=tx`${own} and ${seq}>${c.seq} and ${seq}<=${x.turnEndStateSeq}`;
  if (t.tableName==="rpe_kernel_receipt") return tx`${window} and r.literary_turn_seq>=${x.turnSeq}`;
  if (t.tableName==="rpe_promise_ledger") return tx`${window} and r.literary_turn_seq>=${x.turnSeq}
    and exists (select from rpe_v5.rpe_chronicle_take k where k.world_id=r.world_id
      and k.branch_id in (${c.branchId},${x.undo}) and k.turn_seq=r.literary_turn_seq and k.take_id=r.take_id)`;
  const sourced=tx`${window} and (${literary ? tx`${literary}>=${x.turnSeq} or` : tx``}
    ${seq} in (${turnStates(tx,c,x)}))`;
  switch (t.tableName) {
    case "rpe_workspace_artifact": return tx`${sourced} and not r.housekeeping_checkpoint`;
    case "rpe_cast_episode": return tx`${sourced} and coalesce(r.struck_at_state_seq,0)<=${x.turnEndStateSeq}
      and not exists (select from rpe_v5.rpe_kernel_receipt later where later.world_id=r.world_id
        and later.branch_id=r.branch_id and later.state_seq>${x.turnEndStateSeq} and later.op_kind='mind.memory'
        and later.after_slice->>'id'=r.episode_id::text and later.superseded_by_receipt_id is null)`;
    case "rpe_growth_proposal": return tx`${sourced} and coalesce(r.resolved_at,0)<=${x.turnEndStateSeq}`;
    case "rpe_cast_belief":
    case "rpe_cast_seat_config":
    case "rpe_cast_private_desk":
    case "rpe_diegetic_artifact":
    case "rpe_blueprint_record_rev": {
      const keys=t.tableName==="rpe_cast_belief" ? ["actor_id","reality_id","subject_kind","subject_id","claim_facet"] :
        t.tableName==="rpe_blueprint_record_rev" ? ["reality_id","blueprint_id","table_id","record_id"] :
        t.pkCols.filter(k=>!["branch_id","world_id","state_seq"].includes(k));
      const match=keys.map(k=>tx`later.${tx(k)}=r.${tx(k)}`).reduce((a,b)=>tx`${a} and ${b}`);
      return tx`${sourced} and not exists (select from ${tx.identifier("rpe_v5",t.tableName)} later
        where later.world_id=r.world_id and later.branch_id=r.branch_id and ${match} and later.state_seq>${x.turnEndStateSeq})`;
    }
    default: return sourced;
  }
}

// Only a changed clock image blocks restoration. Updating a reality's label
// or a clock in another reality must not pin the abandoned time.
export async function rewindClocks(tx:TransactionSql,c:Cut,x:Excision) {
  await tx`with turns as (
    select distinct on (t.turn_seq) t.turn_seq,k.provenance->>'realityId' reality_id,
      (k.provenance->>'startClock')::float8 start_clock
    from (${lineage(tx,{...c,seq:x.headSeq})}) l join rpe_v5.rpe_chronicle_turn t using(branch_id)
    join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq)
    where t.world_id=${c.worldId} and t.turn_seq>=${x.turnSeq} and k.take_id=t.active_take_id
      and coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq)<=l.max_seq
    order by t.turn_seq,l.ord desc
  ), starting as (
    select distinct on (reality_id) * from turns where start_clock is not null order by reality_id,turn_seq
  ) update rpe_v5.rpe_reality r set clock_epoch_ms=t.start_clock from starting t
    where r.world_id=${c.worldId} and r.branch_id=${c.branchId} and r.reality_id=t.reality_id
      and not exists (select from rpe_v5.rpe_kernel_receipt k
        cross join lateral jsonb_array_elements(nullif(k.after_slice->'realities','null'::jsonb)) a
        left join lateral jsonb_array_elements(nullif(k.before_slice->'realities','null'::jsonb)) b on b->>'realityId'=a->>'realityId'
        where k.world_id=r.world_id and k.branch_id=r.branch_id and k.state_seq>${x.turnEndStateSeq}
          and k.op_kind in ('reality.clock','reality.update','realities.advance_clock','realities.update_reality','undo')
          and k.superseded_by_receipt_id is null and a->>'realityId'=r.reality_id
          and a->'clockEpochMs' is distinct from b->'clockEpochMs')`;
}

// A materialized seat is a full image, including unchanged fields. Only
// remove the observed accrual at an actual turn clock write. A later manual
// baseline is absolute and cuts the chain of carried-forward deltas.
export function accruedSeats(tx:TransactionSql,c:Cut,x:Excision) {
  // Carry forward each steward-edited slot. A later update of just the
  // speaker colour or the time baseline must not retain the old scene.
  const slots=(array:string)=>tx`select coalesce((value->>'slotIndex')::bigint,n) pos,value
    from jsonb_array_elements(${tx.identifier(array,"working_slots")}) with ordinality e(value,n)`;
  return tx`with slices as (${lineage(tx,{...c,seq:x.headSeq})}), affected as materialized (
    select s.* from rpe_v5.rpe_cast_seat_config s where s.world_id=${c.worldId} and s.branch_id=${c.branchId}
      and s.state_seq>${c.seq} and s.state_seq<=${x.turnEndStateSeq} and s.state_seq in (${turnStates(tx,c,x)})
  ), increments as (
    select a.actor_id,a.state_seq,a.lived_elapsed_ms-coalesce(prior.lived_elapsed_ms,0) delta
    from affected a left join lateral (
      select s.lived_elapsed_ms from slices l join rpe_v5.rpe_cast_seat_config s using(branch_id)
      where s.world_id=a.world_id and s.actor_id=a.actor_id and s.state_seq<a.state_seq and s.state_seq<=l.max_seq
      order by l.ord desc,s.state_seq desc limit 1
    ) prior on true where not a.deleted
      and (exists (select from rpe_v5.rpe_chronicle_take k where k.world_id=a.world_id and k.branch_id=a.branch_id
        and k.turn_seq>=${x.turnSeq} and k.post_turn_state_seq=a.state_seq
        and (k.provenance->>'endClock')::float8>(k.provenance->>'startClock')::float8)
        or exists (select from rpe_v5.rpe_kernel_receipt r where r.world_id=a.world_id and r.branch_id=a.branch_id
          and r.state_seq=a.state_seq and (r.op_kind='joined' or (r.after_slice->>'livedDeltaMs')::bigint>0)))
  ), accrued as (
    select actor_id,sum(delta)::bigint delta from increments where delta>0 group by actor_id
  ), last_turn as (
    select distinct on (actor_id) actor_id,working_slots from affected order by actor_id,state_seq desc
  ), carried as (
    select s.actor_id,s.state_seq,s.lived_elapsed_ms,s.working_slots,
      case when not exists (select from rpe_v5.rpe_kernel_receipt r where r.world_id=s.world_id and r.branch_id=s.branch_id
        and r.state_seq>${x.turnEndStateSeq} and r.state_seq<=s.state_seq and r.op_kind='mind.seat'
        and r.after_slice->>'actorId'=s.actor_id and r.after_slice#>'{next,livedElapsedMs}' is distinct from
          r.before_slice#>'{previous,livedElapsedMs}') then coalesce(accrued.delta,0) else 0 end delta,
      (select coalesce(jsonb_agg(slot order by pos) filter(where slot is not null),'[]'::jsonb)
       from (select pos,case when live.value is not distinct from abandoned.value then original.value else live.value end slot
         from (${slots("prior")}) original full join (${slots("t")}) abandoned using(pos)
           full join (${slots("s")}) live using(pos)) merged) next_slots
    from last_turn t left join accrued using(actor_id) join rpe_v5.rpe_cast_seat_config s using(actor_id)
    left join lateral (
      select a.working_slots from slices l join rpe_v5.rpe_cast_seat_config a using(branch_id)
        where a.world_id=s.world_id and a.actor_id=s.actor_id and a.state_seq<=${c.seq} and a.state_seq<=l.max_seq
        order by l.ord desc,a.state_seq desc limit 1
    ) prior on true
    where s.world_id=${c.worldId} and s.branch_id=${c.branchId} and s.state_seq>${x.turnEndStateSeq} and not s.deleted
  ) select * from carried where delta>0 or working_slots is distinct from next_slots`;
}

export async function rebuildLocations(tx:TransactionSql,cut:Cut,undo:string) {
  const {worldId,branchId}=cut;
  // A carried child keeps its revision even when its location changes.
  await tx`WITH RECURSIVE retained AS MATERIALIZED (${effective(tx,cut,true)}), locations AS (
      SELECT reality_id,entity_id,place_id FROM retained WHERE parent_entity_id IS NULL AND NOT deleted
      UNION ALL SELECT c.reality_id,c.entity_id,p.place_id FROM locations p JOIN retained c
        ON c.reality_id=p.reality_id AND c.parent_entity_id=p.entity_id WHERE NOT c.deleted
    ) INSERT INTO rpe_v5.rpe_kernel_head_ptr AS old
    (world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,kind,canonical_name,human_handle,standing,
     place_id,parent_entity_id,parent_mode,alive_or_intact,deleted)
    SELECT ${worldId},${branchId},r.reality_id,r.entity_id,r.state_seq,r.literary_turn_seq,r.receipt_id,r.kind,r.canonical_name,
      r.human_handle,r.standing,l.place_id,r.parent_entity_id,r.parent_mode,r.alive_or_intact,r.deleted
    FROM retained r LEFT JOIN locations l USING(reality_id,entity_id)
    WHERE r.source_branch=${branchId} OR EXISTS (SELECT 1 FROM rpe_v5.rpe_kernel_head_ptr p WHERE p.world_id=${worldId}
      AND p.branch_id IN (${branchId},${undo}) AND p.entity_id=r.entity_id AND p.reality_id=r.reality_id)
    ON CONFLICT (branch_id,reality_id,entity_id)
      DO UPDATE SET place_id=excluded.place_id WHERE old.place_id IS DISTINCT FROM excluded.place_id`;
}
