// CORE §2.1, API ch. 11 #10. Post-boot operations share the branch writer's
// lock, revision check, clock and receipt ordering with ordinary author edits.
import { int, opt, str } from "@earendil-works/pi-schema";
import { branch, json, realityAt, type Cut } from "../cow/read";
import { advance, lockBranch } from "../cow/write";
import type { Tx } from "./staging";

export const editKeys = {connectionUrl:str(),worldId:str(),branchId:str(),expectedHeadSeq:opt(int({minimum:0}))};
export async function edit(tx: Tx, q: {worldId:string;branchId:string;expectedHeadSeq?:number}) {
  await lockBranch(tx,q);
  const expectedHeadSeq = q.expectedHeadSeq ?? (await branch(tx,q)).headSeq;
  const c = await advance(tx,{...q,expectedHeadSeq,actorSeat:"Keeper"});
  const reality = await realityAt(tx,c);
  if (!reality) throw new Error("Missing active reality");
  return {...c,clock:Number(reality.clockEpochMs ?? 0)};
}
export async function journal(tx: Tx, c: Cut & {clock:number}, op: string,
  before: unknown, after: unknown, targets: string[] = []) {
  const id = crypto.randomUUID();
  await tx`INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,take_id,
    world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    VALUES(${id},${c.worldId},${c.branchId},${c.realityId},${c.seq},${id},${c.clock},'Keeper',${op},
      ${targets}::text[],${json(tx,before)},${json(tx,after)},${op},${json(tx,c.sovereigntyProfile)},${Date.now()})`;
  return id;
}
