// CORE §§5, 15.6.4. Restore the winning Mind images with new revisions.
// Original rows and the merge cut remain readable when travelling in time.
import type { Row, TransactionSql } from "postgres";
import { recordChanges, lineage, seatRow } from "./tiers/access";
import { commitBelief } from "./tiers/beliefs";
import { writePrivateDeskDoc, deletePrivateDeskDoc } from "./desk";
import { HeadSeqConflictError } from "../kernel/cow/write";
import type { Cut } from "../kernel/cow/read";

export async function undoMind(tx:TransactionSql,c:Cut,row:Row) {
  const {before_slice:before,after_slice:after}=row;
  const actorId=before.actorId ?? before.belief?.actorId;
  const key={worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,actorId,callerRole:"Author" as const,
    literaryTurnSeq:null,turnSeq:c.seq,explicitShowrunnerEdit:true};
  const {id,previous}=before;
  switch (row.op_kind) {
    case "mind.seat": {
      // Copy the complete SQL row, including old oversized or legacy fields.
      // A newly created seat needs a tombstone to mask branch ancestry.
      const historical={...key,asOfStateSeq:Number(row.state_seq)-1};
      const [saved]=await tx`with ${lineage(tx,historical)}, prior as (${seatRow(tx,tx`${actorId}`)})
        insert into rpe_v5.rpe_cast_seat_config
        select (jsonb_populate_record(null::rpe_v5.rpe_cast_seat_config,
          coalesce((select to_jsonb(prior) from prior),to_jsonb(p)) ||
          jsonb_build_object('branch_id',${c.branchId}::text,'state_seq',${c.seq}::bigint,'deleted',${!previous}::boolean))).*
        from rpe_v5.rpe_cast_seat_config p where p.world_id=${c.worldId} and p.branch_id=${c.branchId}
          and p.actor_id=${actorId} and p.state_seq=${row.state_seq} returning actor_id`;
      if (!saved) throw new HeadSeqConflictError(c.headSeq-1);
      await recordChanges(tx,key,"seat",c.seq,[{actorId,previous:after.next,next:previous}]);
      break;
    }
    case "mind.belief":
      await commitBelief(tx,key,after.belief,{...before.belief,branchId:c.branchId,beliefRevId:crypto.randomUUID(),
        stateSeq:c.seq,literaryTurnSeq:null});
      break;
    case "mind.desk": {
      const docPath=before.docPath;
      if (previous) await writePrivateDeskDoc(tx,{...key,docPath,contentMd:previous.contentMd});
      else if (!await deletePrivateDeskDoc(tx,{...key,docPath})) throw new HeadSeqConflictError(c.headSeq-1);
      break;
    }
    case "mind.memory":
    case "mind.growth":
    case "mind.objection": {
      const domain=row.op_kind==="mind.memory"?"memory":row.op_kind==="mind.growth"?"growth":"objection";
      let next=previous ?? {struck:true,struckAtStateSeq:c.seq,undoneCopy:true};
      if (domain==="memory" && previous?.struck===false) {
        const [old]=await tx`with ${lineage(tx,{...key,asOfStateSeq:Number(row.state_seq)-1})}
          select r.after_slice->'next' state from lineage l join rpe_v5.rpe_kernel_receipt r
          on r.world_id=l.wid and r.branch_id=l.bid and r.state_seq<=l.cap where r.op_kind='mind.memory'
          and r.after_slice->>'id'=${id} order by l.hop desc,r.state_seq desc,r.created_at desc limit 1`;
        next={...old?.state,...previous,struck:false};
        delete next.struckAtStateSeq;
      }
      await recordChanges(tx,key,domain,c.seq,[{id,actorId,previous:after.next,next}]);
      break;
    }
  }
}
