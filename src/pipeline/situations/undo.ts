// CORE §17.2 and API §15.1. Keep the inverse with the archived suffix.
// Only the public rewind coordinates go into the live owner's receipt.
import type { Fragment, TransactionSql } from "postgres";
import { branchTables } from "../../kernel/ddl/registry";
import { json, readCut, type Cut } from "../../kernel/cow/read";
import { lockBranch, problem, type BranchRef } from "../phase-a/store";
import { accruedSeats, rebuildLocations, type Excision } from "./excision";

type DB=TransactionSql;
export async function saveArchive(tx:DB,c:Cut,x:Excision) {
  const {worldId,branchId,seq}=c;
  const own=tx`world_id=${worldId} and branch_id=${branchId}`;
  const top=x.preserve ? x.turnEndStateSeq : c.headSeq;
  const rows=(table:string,columns:Fragment,where:Fragment)=>tx`coalesce((select jsonb_agg(to_jsonb(i))
    from (select ${columns} from ${tx.identifier("rpe_v5",table)} where ${own} and ${where}) i),'[]'::jsonb)`;
  const seats=x.preserve ? tx`coalesce((select jsonb_agg(to_jsonb(i)) from (${accruedSeats(tx,c,x)}) i),'[]'::jsonb)`
    : tx`'[]'::jsonb`;
  const changed=(kind:string)=>tx`select before_slice->>'id' from rpe_v5.rpe_kernel_receipt
    where ${own} and op_kind=${kind} and state_seq>${seq} and state_seq<=${top}`;
  await tx`insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,world_clock_ms,
    actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    select gen_random_uuid(),b.world_id,${x.undo},b.active_reality_id,b.head_seq,coalesce(r.clock_epoch_ms,0),
      'owner','turn.snapshot',jsonb_build_object('branch',to_jsonb(b),
        'strikes',${rows("rpe_cast_episode",tx`episode_id,struck_at_state_seq`,
          tx`struck_at_state_seq>${seq} and struck_at_state_seq<=${top}`)},
        'growth',${rows("rpe_growth_proposal",tx`proposal_id,status,resolved_text,resolved_at,justification`,
          tx`resolved_at>${seq} and resolved_at<=${top}`)},
        'consumed',${rows("rpe_branch_staged_adjustment",tx`adjustment_id,consumed_by_turn_seq`,
          tx`consumed_by_turn_seq>=${x.turnSeq} and state_seq<=${top}`)},
        'links',${rows("rpe_kernel_receipt",tx`receipt_id,superseded_by_receipt_id`,
          tx`superseded_by_receipt_id in (select receipt_id from rpe_v5.rpe_kernel_receipt
            where ${own} and state_seq>${seq} and state_seq<=${top})`)},
        'sensory',${rows("rpe_cast_sensory_inbox",tx`sensory_id,encoding_state,tripped_stake_telemetry`,
          tx`sensory_id::text in (${changed("mind.sensory")})`)},
        'objections',${rows("rpe_cast_objection",tx`objection_id,disposition`,
          tx`objection_id::text in (${changed("mind.objection")})`)},
        'seats',${seats},
        'turns',${rows("rpe_chronicle_turn",tx`turn_seq,committed_state_seq`,
          tx`turn_seq<${x.turnSeq} and committed_state_seq>${seq}`)},
        'takes',${rows("rpe_chronicle_take",tx`turn_seq,take_id,post_turn_state_seq`,
          tx`turn_seq<${x.turnSeq} and post_turn_state_seq>${seq}`)},
        'workspace',${x.preserve ? tx`'[]'::jsonb` : rows("rpe_workspace_artifact",tx`*`,
          tx`state_seq=${seq} and (scope_kind,rel_path) in (select scope_kind,rel_path
            from rpe_v5.rpe_workspace_artifact where ${own} and state_seq>${seq} and housekeeping_checkpoint)`)}
      ),${json(tx,{receiptId:x.receiptId})},'Archived turn state',b.sovereignty_profile,${Date.now()}
    from rpe_v5.rpe_branch b left join rpe_v5.rpe_reality r on r.world_id=b.world_id and r.branch_id=b.branch_id
      and r.reality_id=b.active_reality_id where b.world_id=${worldId} and b.branch_id=${branchId}`;
  if (x.preserve) await tx`update rpe_v5.rpe_cast_seat_config s
    set lived_elapsed_ms=greatest(0,s.lived_elapsed_ms-p.delta),working_slots=p.next_slots
    from rpe_v5.rpe_kernel_receipt a cross join lateral jsonb_to_recordset(a.before_slice->'seats')
      p(actor_id text,state_seq bigint,delta bigint,next_slots jsonb)
    where a.branch_id=${x.undo} and a.op_kind='turn.snapshot' and s.world_id=${worldId}
      and s.branch_id=${branchId} and s.actor_id=p.actor_id and s.state_seq=p.state_seq`;
}

export async function recordRewind(tx:DB,ref:BranchRef,receiptId:string,kind:"turn.delete"|"turn.afresh"|"turn.restore",
  after:Record<string,unknown>) {
  await tx`insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,world_clock_ms,
    actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    select ${receiptId},b.world_id,b.branch_id,b.active_reality_id,b.head_seq,coalesce(r.clock_epoch_ms,0),
      'owner',${kind},'{}',${json(tx,after)},${kind},b.sovereignty_profile,${Date.now()}
    from rpe_v5.rpe_branch b left join rpe_v5.rpe_reality r on r.world_id=b.world_id and r.branch_id=b.branch_id
      and r.reality_id=b.active_reality_id where b.world_id=${ref.worldId} and b.branch_id=${ref.branchId}`;
}

async function reconnect(tx:DB,{worldId,branchId}:BranchRef,undo:string) {
  const points=tx`${json(tx,[{branchId:undo}])}`;
  const join=(slices:Fragment)=>tx`(select jsonb_agg(case when e->>'branchId'=${undo}
    then jsonb_set(e,'{branchId}',to_jsonb(${branchId}::text)) else e end order by ord)
    from jsonb_array_elements(${slices}) with ordinality a(e,ord))`;
  await tx`update rpe_v5.rpe_branch set ancestry=${join(tx`ancestry`)}
    where world_id=${worldId} and ancestry @> ${points}`;
  await tx`with fixed as (
    select snapshot_id,payload_jsonb || jsonb_build_object('slices',${join(tx`payload_jsonb->'slices'`)},
      'keys',coalesce((select jsonb_agg(case when k->>0=${undo} then jsonb_set(k,'{0}',to_jsonb(${branchId}::text))
        else k end order by ord) from jsonb_array_elements(payload_jsonb->'keys') with ordinality a(k,ord)),'[]')) payload
    from rpe_v5.rpe_branch_snapshot where world_id=${worldId} and payload_jsonb->'slices' @> ${points}
  ) update rpe_v5.rpe_branch_snapshot s set payload_jsonb=f.payload,byte_size=octet_length(f.payload::text)
    from fixed f where f.snapshot_id=s.snapshot_id`;
}

async function restoreImages(tx:DB,ref:BranchRef,snapshot:string) {
  const {worldId,branchId}=ref;
  const saved=tx`(select before_slice from rpe_v5.rpe_kernel_receipt where receipt_id=${snapshot})`;
  const images=(table:string,key:string)=>tx`jsonb_populate_recordset(null::${tx.identifier("rpe_v5",table)},${saved}->${key}::text)`;
  const restore=async(table:string,key:string,keys:string[],cols:string[])=>{
    const updates=cols.map(k=>tx`${tx(k)}=p.${tx(k)}`).reduce((a,b)=>tx`${a},${b}`);
    const match=keys.map(k=>tx`r.${tx(k)}=p.${tx(k)}`).reduce((a,b)=>tx`${a} and ${b}`);
    await tx`update ${tx.identifier("rpe_v5",table)} r set ${updates} from ${images(table,key)} p
      where r.world_id=${worldId} and r.branch_id=${branchId} and ${match}`;
  };
  await restore("rpe_cast_seat_config","seats",["actor_id","state_seq"],["lived_elapsed_ms","working_slots"]);
  await restore("rpe_cast_episode","strikes",["episode_id"],["struck_at_state_seq"]);
  await restore("rpe_growth_proposal","growth",["proposal_id"],["status","resolved_text","resolved_at","justification"]);
  await restore("rpe_branch_staged_adjustment","consumed",["adjustment_id"],["consumed_by_turn_seq"]);
  await restore("rpe_kernel_receipt","links",["receipt_id"],["superseded_by_receipt_id"]);
  await restore("rpe_cast_sensory_inbox","sensory",["sensory_id"],["encoding_state","tripped_stake_telemetry"]);
  await restore("rpe_cast_objection","objections",["objection_id"],["disposition"]);
  await restore("rpe_chronicle_turn","turns",["turn_seq"],["committed_state_seq"]);
  await restore("rpe_chronicle_take","takes",["turn_seq","take_id"],["post_turn_state_seq"]);
  await tx`insert into rpe_v5.rpe_workspace_artifact select * from ${images("rpe_workspace_artifact","workspace")}`;
  await tx`update rpe_v5.rpe_branch b set head_seq=p.head_seq,head_turn_seq=p.head_turn_seq,ancestry=p.ancestry,
    base_snapshot_id=p.base_snapshot_id,fork_state_seq=p.fork_state_seq,fork_turn_seq=p.fork_turn_seq,
    context_horizon_turn_seq=p.context_horizon_turn_seq,active_reality_id=p.active_reality_id,
    sovereignty_profile=p.sovereignty_profile,updated_at=${Date.now()}
    from jsonb_populate_record(null::rpe_v5.rpe_branch,${saved}->'branch') p
    where b.world_id=${worldId} and b.branch_id=${branchId}`;
}

// A rewind reuses the head counter. Check both counters and the archive's
// exact receipt identity before replacing any pointer or reparenting a row.
export async function undoTurnDeletion(tx:DB,ref:BranchRef & {expectedHeadSeq:number},id:string,failedReplay=false) {
  const {worldId,branchId}=ref;
  const [receipt]=await tx`select state_seq,after_slice,op_kind,superseded_by_receipt_id from rpe_v5.rpe_kernel_receipt
    where world_id=${worldId} and branch_id=${branchId} and receipt_id=${id}
      and op_kind in ('turn.delete','turn.afresh','turn.restore') for update`;
  if (!receipt) return;
  const h=await lockBranch(tx,ref,ref.expectedHeadSeq);
  const {undoBranchId:undo,headTurnSeq,turnSeq,preservedStewardEdits}=receipt.after_slice;
  if (receipt.op_kind!==(failedReplay?"turn.afresh":"turn.delete") || receipt.superseded_by_receipt_id ||
    Number(receipt.state_seq)!==h.headSeq || h.lastTurnSeq!==headTurnSeq) throw problem("head_seq_conflict",409);
  const [a]=await tx`select s.receipt_id from rpe_v5.rpe_branch b join rpe_v5.rpe_kernel_receipt s using(world_id,branch_id)
    where b.world_id=${worldId} and b.branch_id=${undo} and b.parent_branch_id=${branchId} and b.disposition='archived'
      and s.op_kind='turn.snapshot' and s.after_slice->>'receiptId'=${id} limit 1 for update`;
  if (!a) throw problem("target_changed",409);
  if (!preservedStewardEdits) await tx`delete from rpe_v5.rpe_workspace_artifact w using rpe_v5.rpe_workspace_artifact p
    where w.world_id=${worldId} and w.branch_id=${branchId} and w.state_seq=${h.headSeq} and p.world_id=w.world_id
      and p.branch_id=${undo} and p.housekeeping_checkpoint and p.rel_path=w.rel_path and p.scope_kind=w.scope_kind`;
  const {tables}=await branchTables(tx);
  for (const t of tables) {
    if (!t.stateSeqCol && !t.turnSeqCol && t.tableName!=="rpe_reality") continue;
    const name=tx.identifier("rpe_v5",t.tableName);
    if (t.scope==="branch_head_ptr") {
      const key=t.pkCols.filter(k=>k!=="branch_id").map(k=>tx`p.${tx(k)}=s.${tx(k)}`).reduce((x,y)=>tx`${x} and ${y}`);
      await tx`delete from ${name} p using ${name} s where p.branch_id=${branchId} and s.branch_id=${undo} and ${key}`;
    }
    await tx`update ${name} set branch_id=${branchId} where branch_id=${undo} and world_id=${worldId}`;
  }
  await restoreImages(tx,ref,a.receipt_id);
  await reconnect(tx,ref,undo);
  await tx`delete from rpe_v5.rpe_kernel_receipt where receipt_id=${a.receipt_id}`;
  await tx`delete from rpe_v5.rpe_branch where world_id=${worldId} and branch_id=${undo}`;
  const restored=await lockBranch(tx,ref);
  await rebuildLocations(tx,await readCut(tx,{...ref,asOfStateSeq:restored.headSeq}),undo);
  const receiptId=crypto.randomUUID();
  await recordRewind(tx,ref,receiptId,"turn.restore",{undoneReceiptIds:[id],turnSeq});
  await tx`update rpe_v5.rpe_kernel_receipt set superseded_by_receipt_id=${receiptId} where receipt_id=${id}`;
  return {receiptId,headSeq:restored.headSeq,headTurnSeq:restored.lastTurnSeq,realityId:restored.realityId,
    undoneReceiptIds:[id],restoredTurnSeq:turnSeq,transcriptReceiptId:id};
}
