// CORE §§6.2, 6.6. Hold the proposed detail with its causal footprint until
// the literary transaction can bind both the receipt and the active path.
import type { TransactionSql } from "postgres";
import { raiseCastObjection, resolveCastObjection } from "../../minds/growth";
import { filePromise, type PromiseFiling } from "../promises";
import { promiseUnit } from "../../kernel/promises";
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
function bad(field:string,reason:string):never {
  throw Object.assign(problem("invalid_promise"),{message:field+" "+reason,details:{field,reason}});
}
function validate(value:unknown): asserts value is PromiseFiling["spec"] {
  const record=(v:unknown):v is Data=>!!v && typeof v==="object" && !Array.isArray(v);
  const id=(v:unknown)=>typeof v==="string" && !!v.trim();
  if (!record(value) || !Object.keys(value).length) bad("spec","must be a non-empty object");
  for (const key of ["promiseReceiptId","priorPostingReceiptId"]) if (key in value) bad("spec."+key,"is assigned by the kernel");
  if (value.speculative!==undefined && typeof value.speculative!=="boolean") bad("spec.speculative","must be boolean");
  if (value.enduringCanon!==undefined && (!record(value.enduringCanon) || !id(value.enduringCanon.receiptId)))
    bad("spec.enduringCanon.receiptId","is required");
  for (const key of ["","preReleasePlan","releasedProse"]) {
    const detail=key ? value[key] : value,prefix=key ? "spec."+key : "spec";
    if (detail===undefined) continue;
    if (!record(detail)) bad(prefix,"must be an object");
    if (key==="releasedProse" && !id(detail.quote)) bad(prefix+".quote","is required");
    const {entities,posting,facts}=detail;
    if (entities!==undefined) {
      if (!Array.isArray(entities) || !entities.length) bad(prefix+".entities","must be a non-empty array");
      for (const [i,e] of entities.entries()) for (const k of ["entityId","canonicalName","kind"])
        if (!record(e) || !id(e[k])) bad(prefix+".entities["+i+"]."+k,"is required");
    }
    if (posting!==undefined) {
      if (!record(posting)) bad(prefix+".posting","must be an object");
      for (const k of ["blueprintId","verb"]) if (!id(posting[k])) bad(prefix+".posting."+k,"is required");
      if (!("args" in posting)) bad(prefix+".posting.args","is required");
      if (posting.entityIds!==undefined && (!Array.isArray(posting.entityIds) || !posting.entityIds.every(id)))
        bad(prefix+".posting.entityIds","must be an array of identifiers");
    }
    if (facts!==undefined && (!record(facts) || !Object.keys(facts).length)) bad(prefix+".facts","must be a non-empty object");
    if (!posting && !entities && !facts && (key || !value.enduringCanon && !value.preReleasePlan && !value.releasedProse))
      bad(prefix,"needs facts, entities or a posting");
  }
}
export async function proposePromise(run:CompanyRun,actorSeat:string,q:Proposal,pole:PromiseFiling["sovereigntyPole"]) {
  const spec:unknown=q.spec;
  validate(spec);
  const promiseId=q.promiseId ?? "p-"+crypto.randomUUID(),beatIndex=q.beatIndex ?? run.currentDraftingBeatIndex;
  if (!q.publicTitle.trim()) bad("publicTitle","must be non-empty");
  if (q.dependsOnIds?.includes(promiseId)) bad("dependsOnIds","includes this promiseId");
  const item:Filing={...q,spec,actorSeat,promiseId,beatIndex,sovereigntyPole:q.sovereigntyPole ?? pole,
    reconciliationUnitKey:promiseUnit({...q,beatIndex})};
  const causalFootprint=filingFootprint(item);
  await run.claims?.acquire(claimKeys(causalFootprint));
  run.signal?.throwIfAborted();
  if (run.closed || run.workflowId==="ruling" || run.filings.has(promiseId)) throw problem("target_changed",409);
  run.filings.set(promiseId,item);
  return {promiseId,beatIndex:item.beatIndex,causalFootprint,canonicalTargetId:item.canonicalTargetId,
    reconciliationUnitKey:item.reconciliationUnitKey,sovereigntyPole:item.sovereigntyPole,status:"pending_release"};
}
export async function commitFiling(tx:TransactionSql,ref:TakeRef,item:Filing|PromiseFiling,
  pole:PromiseFiling["sovereigntyPole"],realityId:string,clock:number,beat:Beat) {
  const causalFootprint=filingFootprint(item);
  const promiseReceiptId=await receipt(tx,ref,{kind:"promise",actor:"actorSeat" in item ? item.actorSeat:"clerk",
    index:item.beatIndex,clock,realityId,summary:item.publicTitle,entityIds:causalFootprint.entityIds,placeId:beat.placeId,
    after:{promiseId:item.promiseId,canonicalTargetId:item.canonicalTargetId,reconciliationUnitKey:item.reconciliationUnitKey,
      causalFootprint,affectedWorkspaceIds:item.affectedWorkspaceIds}});
  await filePromise(tx,ref,{...item,sovereigntyPole:item.sovereigntyPole ?? pole,reconciliationUnitKey:promiseUnit(item),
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
