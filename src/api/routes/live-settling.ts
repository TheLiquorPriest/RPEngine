// API §14.2. Resident progress is a projection. Retry always re-enters the
// durable DAG for the exact active take and epoch. No commands cross the veil.
import { obj,opt,oneOf } from "@earendil-works/pi-schema";
import { executeBlueprintGuestOp } from "../../blueprints";
import { runPromiseDag } from "../../pipeline/promises/dag";
import { settlingState } from "../../pipeline/promises/settling-registry";
import { turnsFor } from "../server/active-turns";
import { branch,conflict,denied,empty,head,missing,ref,route,type Context,type Head,type Route } from "../server/wire";

export function liveSummary(c:Context,h:Head) {
  const state=settlingState(c.sql,ref(c)),registry=turnsFor(c.owner!.daemon);
  const characterSettling=state.characterSettling.filter(s=>s.realityId===h.r)
    .map(({target,barrier,realityId,placeId,...row})=>row);
  const offscreenSimulations=state.offscreenSimulations.filter(s=>s.realityId===h.r)
    .map(({target,stop,preempt,keys,realityId,...row})=>row);
  const active=registry.active.get(c.b);
  if (active && !active.committed) for (const item of active.company?.filings.values() ?? []) {
    if (!item.offscreenSpec || item.realityId && item.realityId!==h.r ||
      offscreenSimulations.some(s=>s.promiseId===item.promiseId)) continue;
    const {actorIds,placeId}=item.offscreenSpec;
    offscreenSimulations.push({promiseId:item.promiseId,title:item.publicTitle,actorIds,placeId,
      status:"waiting_release",updatedAtMs:active.startedAtMs});
  }
  const settling=!!registry.settling.get(c.b)?.size || characterSettling.some(s=>s.status==="pending") ||
    offscreenSimulations.some(s=>s.status==="running" || s.status==="waiting_release");
  return {settling,characterSettling,offscreenSimulations};
}
function showrunner(c:Context) {
  if (c.viewer.principalKind!=="owner" || c.viewer.veilPolicy!=="open") denied();
}
const live=branch+"/live";
export const liveSettlingRoutes:Route[]=[
  route("GET",live+"/settling","owner_any_veil",obj({peek:opt(oneOf(["true","false"]))}),async c=>{
    const h=await head(c,{}),summary=liveSummary(c,h);
    const common={settling:summary.settling,asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r};
    return c.viewer.veilPolicy==="open" ? {...common,...summary} : common;
  }),
  route("POST",live+"/settling/:actorId/retry","owner",empty,async c=>{
    showrunner(c);
    const h=await head(c,{});
    const row=settlingState(c.sql,ref(c)).characterSettling.find(s=>
      s.realityId===h.r && s.actorId===c.params.actorId && s.status==="failed") ?? missing();
    const hooks=c.owner!.providers.consolidation(c);
    const result=await runPromiseDag(c.sql,row.target,hooks,{execute:(call,opts)=>
      c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})});
    if (result.status!=="settled" || row.status!=="settled") conflict();
    return {actorId:row.actorId,status:row.status,retryCount:row.retryCount};
  },"main"),
  route("POST",live+"/offscreen/:promiseId/stop","owner",empty,async c=>{
    showrunner(c);
    const h=await head(c,{});
    const item=settlingState(c.sql,ref(c)).offscreenSimulations.find(s=>s.realityId===h.r &&
      s.promiseId===c.params.promiseId) ?? missing();
    if (!item.stop || item.status!=="running") conflict();
    item.stop();
    return {promiseId:item.promiseId,status:"stopping"};
  },"main"),
];
