// CORE §§16.5–6, API §14. Resident progress and cancellation. Chronicle and
// ledger revisions remain the authority for retry and for branch changes.
import { BoundedLru } from "../../supervisor";
import { ClaimGate } from "../claims";
import { problem,type Beat,type TakeRef,type BranchRef } from "../phase-a/store";
import type { Deliberation } from "../phase-a";
import type { Filing } from "../company/lanes";
import type { PortrayalMode } from "../../kernel/types";

export type Target=TakeRef & {pathEpoch:number};
type Progress={target:Target;realityId:string;updatedAtMs:number};
export interface CharacterSettling extends Progress {
  placeId?:string;actorId:string;displayName:string;turnSeq:number;beatIndex:number;portrayalMode:PortrayalMode;
  status:"pending"|"settled"|"failed";error?:string;retryCount:number;
  barrier:ReturnType<typeof Promise.withResolvers<void>>;
}
export interface Simulation extends Progress {
  promiseId:string;title:string;actorIds:readonly string[];placeId?:string;conversationId?:number;
  status:"waiting_release"|"running"|"settled"|"preempted"|"stopped"|"failed";
  awaitingStage?:boolean;
  startedAtMs?:number;stop?:()=>void;preempt?:()=>void;keys?:string[];
}
interface BranchSettlingState {characterSettling:CharacterSettling[];offscreenSimulations:Simulation[]}
const pools=new WeakMap<object,BoundedLru<string,BranchSettlingState>>();
export function settlingState(pool:object,ref:BranchRef) {
  let branches=pools.get(pool);
  if (!branches) {
    branches=new BoundedLru({maxEntries:256,maxBytes:1024*1024,sizeOf:(_,key)=>key.length*2+1});
    pools.set(pool,branches);
  }
  const key=JSON.stringify([ref.worldId,ref.branchId]);
  let state=branches.get(key);
  if (!state) {
    state={characterSettling:[],offscreenSimulations:[]};
    branches.set(key,state);
  }
  return state;
}
const same=(a:Target,b:Target)=>a.takeId===b.takeId && a.pathEpoch===b.pathEpoch && a.turnSeq===b.turnSeq;
export function stoppedSimulation(pool:object,target:Target,realityId:string,promiseId:string) {
  return settlingState(pool,target).offscreenSimulations.find(s=>s.status==="stopped" && s.realityId===realityId &&
    s.promiseId===promiseId && same(s.target,target));
}
export function finishSimulations(pool:object,target:Target) {
  const state=settlingState(pool,target);
  state.offscreenSimulations=state.offscreenSimulations.filter(s=>{
    if (!same(s.target,target)) return true;
    s.awaitingStage=false;
    return !!s.stop || s.status!=="waiting_release";
  });
}
export function retireProgress(pool:object,ref:BranchRef,from:number,takeId?:string) {
  const state=settlingState(pool,ref);
  const keep=(s:Progress)=>s.target.turnSeq<from || takeId && (s.target.turnSeq!==from || s.target.takeId===takeId);
  for (const s of state.characterSettling) if (!keep(s)) s.barrier.resolve();
  for (const s of state.offscreenSimulations) if (!keep(s)) s.preempt?.();
  state.characterSettling=state.characterSettling.filter(keep);
  state.offscreenSimulations=state.offscreenSimulations.filter(keep);
}
export function pendingCharacter(pool:object,target:Target,realityId:string,actorId:string,displayName:string,
  beatIndex:number,portrayalMode:PortrayalMode,placeId?:string) {
  const state=settlingState(pool,target);
  const prior=state.characterSettling.find(s=>same(s.target,target) && s.actorId===actorId && s.beatIndex===beatIndex);
  if (prior) {
    if (prior.status==="failed") {
      prior.retryCount++;
      prior.status="pending";
      prior.error=undefined;
      prior.barrier=Promise.withResolvers<void>();
      prior.updatedAtMs=Date.now();
    }
    return prior;
  }
  const item:CharacterSettling={target,realityId,placeId,actorId,displayName,turnSeq:target.turnSeq,beatIndex,portrayalMode,
    status:"pending",retryCount:0,updatedAtMs:Date.now(),barrier:Promise.withResolvers<void>()};
  state.characterSettling.push(item);
  return item;
}
export function finishCharacters(pool:object,target:Target,error?:unknown) {
  const state=settlingState(pool,target);
  if (error) for (const s of state.offscreenSimulations) {
    if (!same(s.target,target) || s.status!=="waiting_release" || s.stop) continue;
    s.awaitingStage=false;
    s.status="failed";
    s.updatedAtMs=Date.now();
  }
  for (const s of state.characterSettling) if (same(s.target,target) && s.status==="pending") {
    s.status=error ? "failed":"settled";
    if (error) s.error=String((error as {code?:string}).code ?? "settlement_failed");
    s.updatedAtMs=Date.now();
    s.barrier.resolve();
  }
}
export function announceRelease(pool:object,plan:Deliberation,pathEpoch:number,beats:Beat[],filings:Iterable<Filing>) {
  const {worldId,branchId,turnSeq,takeId,realityId}=plan,target={worldId,branchId,turnSeq,takeId,pathEpoch};
  retireProgress(pool,target,turnSeq,takeId);
  const state=settlingState(pool,target);
  state.characterSettling=state.characterSettling.filter(s=>s.status!=="settled" || s.turnSeq>=turnSeq);
  // A disjoint turn can release while the prior Keeper is still working.
  // Keep its waiting rows and Stop decisions until its Stage 3 pass.
  state.offscreenSimulations=state.offscreenSimulations.filter(s=>s.stop || s.awaitingStage || s.target.turnSeq>=turnSeq);
  for (const [index,b] of beats.entries()) for (const [key,p] of Object.entries(b.entryPoints ?? {})) {
    if (!p.needsSettlement || !p.portrayalMode || !key.startsWith("character:")) continue;
    const actorId=key.slice(10),person=plan.cast.find(a=>a.entityId===actorId);
    if (person && !person.human && ["principal","supporting"].includes(person.tier))
      pendingCharacter(pool,target,realityId,actorId,person.canonicalName,index,p.portrayalMode,b.placeId);
  }
  for (const f of filings) if (f.offscreenSpec && (!f.realityId || f.realityId===realityId) &&
      (f.dueClockMs==null || f.dueClockMs<=plan.endClock)) {
    const stopped=stoppedSimulation(pool,target,realityId,f.promiseId);
    if (stopped) {
      stopped.awaitingStage=true;
      continue;
    }
    const {actorIds,placeId}=f.offscreenSpec;
    state.offscreenSimulations.push({target,realityId,promiseId:f.promiseId,title:f.publicTitle,
      actorIds,placeId,status:"waiting_release",awaitingStage:true,updatedAtMs:Date.now()});
  }
}

// Serialize only intersecting paths. Preemption requests cancellation first,
// then ClaimGate waits for the old owner's transcript cleanup and lease yield.
export class LiveClaimGate extends ClaimGate {
  constructor(...args:ConstructorParameters<typeof ClaimGate>) {super(...args);this.args=args;}
  private args:ConstructorParameters<typeof ClaimGate>;
  override async acquire(keys:readonly string[]) {
    const [pool,ref,,,,signal]=this.args,state=settlingState(pool,ref);
    const wanted=new Set(keys);
    for (const s of state.offscreenSimulations) if (s.keys?.some(k=>wanted.has(k))) s.preempt?.();
    for (const s of state.characterSettling) {
      if (this.runId.startsWith(ref.branchId+":"+s.turnSeq+":") ||
        !wanted.has("actor:"+s.actorId) && !wanted.has("entity:"+s.actorId) && !(s.placeId && wanted.has("place:"+s.placeId))) continue;
      if (s.status==="pending") {
        signal?.throwIfAborted();
        const cancelled=Promise.withResolvers<void>();
        const stop=()=>cancelled.reject(signal?.reason);
        signal?.addEventListener("abort",stop,{once:true});
        try {await Promise.race([s.barrier.promise,cancelled.promise]);}
        finally {signal?.removeEventListener("abort",stop);}
      }
      if (s.status==="failed") throw problem("settlement_failed",409);
    }
    return super.acquire(keys);
  }
}
