// CORE §§5, 15.6.4. Restore the winning Mind images with new revisions.
// Original rows and the merge cut remain readable when travelling in time.
import type { Row, TransactionSql } from "postgres";
import { recordChanges, lineage, seatRow } from "./tiers/access";
import { commitBelief } from "./tiers/beliefs";
import { writePrivateDeskDoc, deletePrivateDeskDoc } from "./desk";
import { HeadSeqConflictError } from "../kernel/cow/write";
import type { Cut } from "../kernel/cow/read";

import { appendArtifact, artifactAt } from "../kernel/artifacts";
import type { DiegeticArtifactRecord } from "../kernel/types";

export async function undoArtifacts(tx:TransactionSql,c:Cut,seq:number,before:DiegeticArtifactRecord[]) {
  for (const prior of before) {
    const current=await artifactAt(tx,{...c,realityId:prior.realityId},prior.artifactId);
    if (current?.branchId!==c.branchId || current.stateSeq!==seq) throw new HeadSeqConflictError(c.headSeq-1);
    await appendArtifact(tx,c,prior);
  }
}

// CORE §16.1. A reveal creates its own witness episodes at the receipt cut.
// Strike only those creations on this branch, preserving the pre-Undo history.
export async function undoRevealWitnesses(tx:TransactionSql,c:Cut,seq:number,receiptId:string) {
  const key={worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,callerRole:"Author" as const,literaryTurnSeq:null};
  let cursor:string|undefined;
  for (;;) {
    const rows:Row[]=await tx`select episode_id,actor_id from rpe_v5.rpe_cast_episode
      where world_id=${c.worldId} and branch_id=${c.branchId} and state_seq=${seq}
        and source_receipt_ids=array[${receiptId}]::uuid[] and source_artifact_id is not null
        ${cursor ? tx`and episode_id>${cursor}::uuid` : tx``}
      order by episode_id limit 100`;
    await recordChanges(tx,key,"memory",c.seq,rows.map(row=>({
      id:row.episode_id,actorId:row.actor_id,previous:{struck:false},
      next:{struck:true,struckAtStateSeq:c.seq,undoneCopy:true},
    })));
    if (rows.length<100) break;
    cursor=rows.at(-1)!.episode_id;
  }
}

export async function undoMind(tx:TransactionSql,c:Cut,row:Row) {
  const {before_slice:before,after_slice:after}=row;
  const actorId=before.actorId ?? before.belief?.actorId;
  const key={worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,actorId,callerRole:"Author" as const,
    literaryTurnSeq:null,turnSeq:c.seq,explicitShowrunnerEdit:true};
  const {id,previous}=before;
  switch (row.op_kind) {
    case "mind.seat": {
      // Restore lived_elapsed_ms and the full SQL image, including oversized legacy fields.
      // A newly created seat needs a tombstone to mask branch ancestry.
      const historical={...key,asOfStateSeq:Number(row.state_seq)-1};
      const [saved]=await tx`with ${lineage(tx,historical)}, prior as (${seatRow(tx,tx`${actorId}`)})
        insert into rpe_v5.rpe_cast_seat_config
        select (jsonb_populate_record(null::rpe_v5.rpe_cast_seat_config,
          coalesce((select to_jsonb(prior) from prior),to_jsonb(p)) ||
          jsonb_build_object('branch_id',${c.branchId}::text,'state_seq',${c.seq}::bigint,'deleted',${!previous}::boolean))).*
        from rpe_v5.rpe_cast_seat_config p where p.world_id=${c.worldId} and p.branch_id=${c.branchId}
          and p.actor_id=${actorId} and p.state_seq=${row.state_seq}
          and not exists (select from rpe_v5.rpe_cast_seat_config later where later.world_id=p.world_id
            and later.branch_id=p.branch_id and later.actor_id=p.actor_id and later.state_seq>p.state_seq limit 1) returning actor_id`;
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
