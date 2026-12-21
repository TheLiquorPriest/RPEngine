// CORE §§2.1, 3.3, 5 and 10.1. One preimage per affected identity, even
// when several sources update the same record in a single publication.
import type { Sql, TransactionSql } from "postgres";
import type { AuthPrincipal } from "../../kernel/types";
import type { BlueprintDelta, Delta, Revision, StoryHorizon } from "../../kernel/cow/projections";
import { type Cut } from "../../kernel/cow/read";
import { lockBranch, undoKernelReceipt } from "../../kernel/cow/write";
import { requireOwner } from "../../wiki/search/scope";
import { IntakeError } from "../stage1/model";
import { Draft } from "./store";

export class IngestionSlice {
  constructor(readonly jobId:string) {}
  openings:string[]=[];
  articles:{slug:string;previousRev:number|null}[]=[];
  collections:{collectionId:string;existed:boolean}[]=[];
  mindActorIds:string[]=[];
  memoryIds:string[]=[];
  sensoryIds:string[]=[];
  sceneTurnSeqs:number[]=[];
}

// A publication holds both branch and world fences for this entire range.
// Earlier turns contain the individual kernel writes and their CoW preimages.
export async function capturePublication(tx:TransactionSql,c:Cut,base:number,ingestion:IngestionSlice) {
  const entities=new Map<string,Revision>(),components=new Map<string,BlueprintDelta>(),horizons:StoryHorizon[]=[];
  let cursor=base, lastId:string|undefined;
  for (;;) {
    const page=await tx`SELECT state_seq,receipt_id,before_slice FROM rpe_v5.rpe_kernel_receipt
      WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND state_seq>${base} AND state_seq<=${c.seq}
      ${lastId ? tx`AND (state_seq,receipt_id)>(${cursor},${lastId}::uuid)` : tx``}
      ORDER BY state_seq,receipt_id LIMIT 32`;
    for (const row of page) {
      const before:Delta=row.before_slice;
      for (const rev of before.revisions ?? []) {
        if (!entities.has(rev.entity.entityId)) entities.set(rev.entity.entityId,rev);
      }
      if (before.story) horizons.push(before.story);
      for (const effect of before.blueprints ?? []) {
        const k=JSON.stringify([effect.kind,effect.key]);
        if (!components.has(k)) components.set(k,effect);
      }
      cursor=Number(row.state_seq);
      lastId=row.receipt_id;
    }
    if (page.length<32) break;
  }
  await tx`UPDATE rpe_v5.rpe_kernel_receipt SET take_id=${ingestion.jobId} WHERE world_id=${c.worldId}
    AND branch_id=${c.branchId} AND state_seq>${base} AND state_seq<=${c.seq} AND take_id IS DISTINCT FROM ${ingestion.jobId}`;
  return {revisions:[...entities.values()],blueprints:[...components.values()],horizons,ingestion};
}

export async function undoIngestionCommit(sql:Sql,worldId:string,jobId:string,principal:AuthPrincipal,
  signal:AbortSignal,expectedHeadSeq?:number) {
  return await sql.begin(async tx=>{
    const draft=new Draft(worldId,jobId);
    const initial=await draft.get(tx);
    const key={worldId,branchId:initial.branch_id,realityId:initial.reality_id};
    requireOwner({...key,principal});
    await lockBranch(tx,key);
    const j=await draft.get(tx,true);
    if (j.status!=="committed" || j.preflight.epoch || !j.scorecard?.commitReceiptId) IntakeError.stale();
    const {headSeq,commitReceiptId}=j.scorecard;
    if (expectedHeadSeq!=null && headSeq!==expectedHeadSeq) IntakeError.stale();
    const [publication]=await tx`SELECT receipt_id FROM rpe_v5.rpe_kernel_receipt
      WHERE world_id=${worldId} AND branch_id=${key.branchId} AND receipt_id=${commitReceiptId}
        AND op_kind='ingestion.commit' AND state_seq=${headSeq} AND take_id=${jobId}
        AND before_slice#>>'{ingestion,jobId}'=${jobId} AND superseded_by_receipt_id IS NULL LIMIT 1 FOR UPDATE`;
    if (!publication) IntakeError.stale();
    // The kernel inverse removes only this publication's seat, episode and
    // belief versions. The prior branch cut is already the complete snapshot.
    const undo=await undoKernelReceipt(tx,{ ...key,actorSeat:"owner",callerRole:"owner",
      expectedHeadSeq:headSeq,signal,receiptId:commitReceiptId });
    signal.throwIfAborted();
    return {jobId,status:"review",commitReceiptId,...undo};
  });
}
