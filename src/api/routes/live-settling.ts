// API §14.2. Resident progress is a projection. Retry always re-enters the
// durable DAG for the exact active take and epoch. Only owners can Peek.
import { obj,opt,oneOf } from "@earendil-works/pi-schema";
import { executeBlueprintGuestOp } from "../../blueprints";
import { runPromiseDag } from "../../pipeline/promises/dag";
import { settlingState } from "../../pipeline/promises/settling-registry";
import { turnsFor } from "../server/active-turns";
import { branch,conflict,denied,empty,head,missing,ref,route,type Context,type Head,type Route } from "../server/wire";

// Until release, the board and Stop must resolve the same Company filings.
function* waitingForRelease(c:Context,h:Head) {
  const active=turnsFor(c.owner!.daemon).active.get(c.b);
  if (!active || active.committed) return;
  const target={...ref(c),turnSeq:active.turnSeq,takeId:active.takeId,pathEpoch:active.company?.pathEpoch ?? 1};
  for (const item of active.company?.filings.values() ?? []) {
    if (!item.offscreenSpec || item.realityId && item.realityId!==h.r) continue;
    const {actorIds,placeId}=item.offscreenSpec;
    yield {target,row:{promiseId:item.promiseId,title:item.publicTitle,actorIds,placeId,
      status:"waiting_release" as const,updatedAtMs:active.startedAtMs}};
  }
}

export function liveSummary(c:Context,h:Head) {
  const state=settlingState(c.sql,ref(c)),registry=turnsFor(c.owner!.daemon);
  const characterSettling=state.characterSettling.filter(s=>s.realityId===h.r)
    .map(({target,barrier,realityId,placeId,...row})=>row);
  const offscreenSimulations=state.offscreenSimulations.filter(s=>s.realityId===h.r)
    .map(({target,stop,preempt,keys,awaitingStage,realityId,...row})=>row);
  const registered=new Set(offscreenSimulations.map(s=>s.promiseId));
  for (const {row} of waitingForRelease(c,h)) if (!registered.has(row.promiseId)) offscreenSimulations.push(row);
  const settling=!!registry.settling.get(c.b)?.size || characterSettling.some(s=>s.status==="pending") ||
    offscreenSimulations.some(s=>s.status==="running" || s.status==="waiting_release");
  return {settling,characterSettling,offscreenSimulations};
}
function requireDetails(c:Context,peek?:string) {
  if (!c.viewer.authenticated || c.viewer.principalKind!=="owner" ||
    (c.viewer.veilPolicy!=="open" && peek!=="true")) denied();
}
const live=branch+"/live";
const view=obj({peek:opt(oneOf(["true","false"]))});
export const liveSettlingRoutes:Route[]=[
  route("GET",live+"/settling","owner_any_veil",view,async (c,q)=>{
    const details=c.viewer.veilPolicy==="open" || q.peek==="true";
    if (details) requireDetails(c,q.peek);
    const h=await head(c,{}),summary=liveSummary(c,h);
    const common={settling:summary.settling,asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r};
    return details ? {...common,...summary} : common;
  }),
  route("POST",live+"/settling/:actorId/retry","owner",empty,async c=>{
    requireDetails(c);
    const h=await head(c,{});
    const row=settlingState(c.sql,ref(c)).characterSettling.find(s=>
      s.realityId===h.r && s.actorId===c.params.actorId && s.status==="failed") ?? missing();
    const hooks=c.owner!.providers.consolidation(c);
    const result=await runPromiseDag(c.sql,row.target,hooks,{execute:(call,opts)=>
      c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})});
    if (result.status!=="settled" || row.status!=="settled") conflict();
    return {actorId:row.actorId,status:row.status,retryCount:row.retryCount};
  },"main"),
  route("POST",live+"/offscreen/:promiseId/stop","owner_any_veil",view,async (c,q)=>{
    requireDetails(c,q.peek);
    const h=await head(c,{});
    const simulations=settlingState(c.sql,ref(c)).offscreenSimulations;
    let simulation=simulations.find(s=>s.realityId===h.r && s.promiseId===c.params.promiseId);
    if (!simulation) for (const {target,row} of waitingForRelease(c,h)) {
      if (row.promiseId!==c.params.promiseId) continue;
      simulation={...row,target,realityId:h.r};
      simulations.push(simulation);
      break;
    }
    if (!simulation) missing();
    const {promiseId,target,status}=simulation;
    if (status!=="running" && status!=="waiting_release") conflict();
    simulation.stop?.();
    simulation.status="stopped";
    simulation.updatedAtMs=Date.now();
    c.owner?.flightLog?.info({...target,area:"turn",event:"control.receipt",message:"Off-screen simulation stopped.",
      status:"stopped",data:{kind:"offscreen_stop",promiseId,previousStatus:status,pathEpoch:target.pathEpoch}});
    return {promiseId,status:"stopped"};
  },"main"),
];
