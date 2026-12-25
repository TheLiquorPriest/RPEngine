// CORE §§6.2, 6.6. Hold the proposed detail with its causal footprint until
// the literary transaction can bind both the receipt and the active path.
import type { TransactionSql } from "postgres";
import { raiseCastObjection, resolveCastObjection } from "../../minds/growth";
import { filePromise, type PromiseFiling } from "../promises";
import { claimKeys } from "../claims";
import { lockBranch, problem, receipt, type Beat, type Data, type TakeRef } from "../phase-a/store";
import type { CompanyRun, Filing } from "./lanes";

type Proposal=Omit<Filing,"actorSeat"|"promiseId"|"beatIndex"|"spec"> & {
  promiseId?:string;beatIndex?:number;spec:Data;
};
export function filingFootprint(item:Filing|PromiseFiling) {
  const {spec,canonicalTargetId,witnessSeatIds,promiseId,dependsOnIds,reconciliationUnitKey}=item;
  const details=[spec,spec.preReleasePlan,spec.releasedProse];
  const entityIds=[...new Set([...(canonicalTargetId?[canonicalTargetId]:[]),
    ...details.flatMap(d=>[...d?.entities?.map(e=>e.entityId) ?? [],...d?.posting?.entityIds ?? []])])];
  const placeIds=details.flatMap(d=>d?.entities?.filter(e=>e.kind==="place").map(e=>e.entityId) ?? []);
  return {entityIds,placeIds,actorIds:witnessSeatIds,promiseIds:[promiseId,...dependsOnIds ?? []],
    storeIds:reconciliationUnitKey?[reconciliationUnitKey]:[]};
}
function validate(value:unknown): asserts value is PromiseFiling["spec"] {
  const record=(v:unknown):v is Data=>!!v && typeof v==="object" && !Array.isArray(v);
  const id=(v:unknown)=>typeof v==="string" && !!v.trim();
  if (!record(value) || !Object.keys(value).length || "promiseReceiptId" in value || "priorPostingReceiptId" in value ||
    value.speculative!==undefined && typeof value.speculative!=="boolean" ||
    value.enduringCanon!==undefined && (!record(value.enduringCanon) || !id(value.enduringCanon.receiptId)) ||
    value.releasedProse!==undefined && (!record(value.releasedProse) || !id(value.releasedProse.quote)))
    throw problem("invalid_promise");
  for (const detail of [value,value.preReleasePlan,value.releasedProse]) {
    if (detail===undefined) continue;
    if (!record(detail)) throw problem("invalid_promise");
    const {entities,posting,facts}=detail;
    if (entities!==undefined && (!Array.isArray(entities) || !entities.length || entities.some(e=>
      !record(e) || !id(e.entityId) || !id(e.canonicalName) || !id(e.kind))) ||
      posting!==undefined && (!record(posting) || !id(posting.blueprintId) || !id(posting.verb) || !("args" in posting) ||
        posting.entityIds!==undefined && (!Array.isArray(posting.entityIds) || !posting.entityIds.every(id))) ||
      facts!==undefined && (!record(facts) || !Object.keys(facts).length) ||
      !posting && !entities && !facts && (detail!==value || !value.enduringCanon && !value.preReleasePlan && !value.releasedProse))
      throw problem("invalid_promise");
  }
}
export async function proposePromise(run:CompanyRun,actorSeat:string,q:Proposal) {
  const spec:unknown=q.spec;
  validate(spec);
  if ((q.kind==="inventory_currency" || spec.posting || spec.preReleasePlan?.posting || spec.releasedProse?.posting)
    && !q.reconciliationUnitKey) throw problem("missing_reconciliation_unit",409);
  const promiseId=q.promiseId ?? "p-"+crypto.randomUUID();
  if (q.dependsOnIds?.includes(promiseId)) throw problem("invalid_promise");
  const item:Filing={...q,spec,actorSeat,promiseId,beatIndex:q.beatIndex ?? 0};
  const causalFootprint=filingFootprint(item);
  await run.claims?.acquire(claimKeys(causalFootprint));
  run.signal?.throwIfAborted();
  if (run.closed || run.workflowId==="ruling" || run.filings.has(promiseId)) throw problem("target_changed",409);
  run.filings.set(promiseId,item);
  return {promiseId,beatIndex:item.beatIndex,causalFootprint,canonicalTargetId:item.canonicalTargetId,
    reconciliationUnitKey:item.reconciliationUnitKey,status:"pending_release"};
}
export async function commitFiling(tx:TransactionSql,ref:TakeRef,item:Filing|PromiseFiling,
  pole:PromiseFiling["sovereigntyPole"],realityId:string,clock:number,beat:Beat) {
  const causalFootprint=filingFootprint(item);
  const promiseReceiptId=await receipt(tx,ref,{kind:"promise",actor:"actorSeat" in item ? item.actorSeat:"clerk",
    index:item.beatIndex,clock,realityId,summary:item.publicTitle,entityIds:causalFootprint.entityIds,placeId:beat.placeId,
    after:{promiseId:item.promiseId,canonicalTargetId:item.canonicalTargetId,reconciliationUnitKey:item.reconciliationUnitKey,
      causalFootprint,affectedWorkspaceIds:item.affectedWorkspaceIds}});
  await filePromise(tx,ref,{...item,sovereigntyPole:"sovereigntyPole" in item?item.sovereigntyPole:pole,
    spec:{...item.spec,promiseReceiptId}});
}
export async function commitRetellFilings(tx:TransactionSql,ref:TakeRef,beats:readonly Beat[]) {
  for (const beat of beats) for (const item of beat.reviewedObjections ?? []) {
    const {actorId,turnSeq,beatIndex,reason,disposition}=item;
    if (turnSeq!==ref.turnSeq) throw problem("target_changed",409);
    const {objectionId}=await raiseCastObjection(tx,{...ref,actorId,callerSeatId:actorId,beatIndex,reason});
    await resolveCastObjection(tx,{...ref,actorId,objectionId,disposition,callerRole:"Author",callerSeatId:"lead"});
  }
  if (!beats.some(b=>b.filings?.length)) return;
  const head=await lockBranch(tx,ref),master=head.sovereigntyProfile?.master ?? 0.5;
  const pole=master<=0.33?"cold_entropy":master>=0.67?"story_defined":"plausible_drama";
  const [take]=await tx`SELECT provenance->>'realityId' reality,provenance->>'endClock' clock
    FROM rpe_v5.rpe_chronicle_take WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId}
    AND turn_seq=${ref.turnSeq} AND take_id=${ref.takeId} LIMIT 1`;
  if (!take) throw problem("target_changed",409);
  for (const beat of beats) for (const item of beat.filings ?? [])
    await commitFiling(tx,ref,item,pole,take.reality,Number(take.clock),beat);
}
