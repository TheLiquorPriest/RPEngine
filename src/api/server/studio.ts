// API §§2, 9, 11 and CORE §§1, 10. Passive Studio projections stay on the
// Read Plane. Only an explicit control opens the addressed conversation.
import { obj, opt, oneOf, str } from "@earendil-works/pi-schema";
import { withAbortSignal, BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openSessionClient } from "rp-harness";
import { turnsFor } from "./active-turns";
import { liveControlRoutes } from "../routes/live-control";
import { verifyBackupOp } from "../system";
import { refused } from "../acp/models";
import { branch, conflict, empty, head, id, invalid, key, missing, page, ref, route, slice, type Context, type Route } from "./wire";

const actors = branch + "/actors", action = actors + "/:seatId/";
async function standing(c:Context) {
  const h = await head(c,{}), id = h.cut.rphSessionId;
  const plane = c.owner!.daemon.readPlane;
  // Actor directory entries have identity only on disk. Standing is durable
  // conversation state and must be read from that actor's projection.
  const seats = await plane.readActors(id);
  return {h,id,plane,seats};
}
async function target(c:Context) {
  const scope = await standing(c);
  const seat = scope.seats.find(a=>a.id===c.params.seatId) ?? missing();
  const summary = await scope.plane.readStandingSummary({id:scope.id,conversationId:seat.conversationId},
    withAbortSignal(c.signal,BACKGROUND_CONTEXT));
  if (!summary?.actor.standing) missing();
  return {...scope,conversationId:seat.conversationId};
}
type Target = Awaited<ReturnType<typeof target>>;
async function operate(c:Context,{id,conversationId}:Target,run:(client:Awaited<ReturnType<typeof openSessionClient>>)=>Promise<unknown>) {
  const parent = await openSessionClient(c.owner!.daemon.hostInstance,id,withAbortSignal(c.signal,BACKGROUND_CONTEXT),()=>ref(c));
  try {
    const child = await parent.openChild(conversationId);
    try { return await run(child); } finally { await child.close(); }
  } finally { await parent.close(); }
}

export const studioRoutes: Route[] = [
  ...liveControlRoutes,
  route("POST","/backups/:id/verify","owner",empty,c=>c.supervisor.dispatch(verifyBackupOp,
    {dataDir:c.owner!.dataDir,id:c.params.id},{signal:c.signal}),"main"),
  route("POST","/runtime/resources/tasks/:id/cancel","owner",empty,async c=>{
    const {kernel} = c.owner!, {id} = c.params;
    if (!kernel.resources()["worker-terminal"]?.tasks.some(t=>t.id===id) || !await kernel.cancel(id)) missing();
    return {cancelled:id};
  },"main"),
  route("GET",branch+"/requests/:reqId","owner_any_veil",empty,async c=>{ await head(c,{}); return refused(c); }),
  route("GET",actors,"owner",obj(page),async (c,q)=>{
    const {id,seats,plane,h} = await standing(c), limit = q.limit ?? 50;
    const start = q.cursor ? seats.findIndex(a=>a.id===q.cursor)+1 : 0;
    if (q.cursor && !start) invalid();
    const window = seats.slice(start,start+limit);
    const items = await Promise.all(window.map(async seat=>{
      const {conversationId} = seat;
      const summary = await plane.readStandingSummary({id,conversationId},withAbortSignal(c.signal,BACKGROUND_CONTEXT)) ?? missing();
      if (!summary.actor.standing) return;
      const holds=turnsFor(c.owner!.daemon).active.get(c.b)?.company?.client.getSnapshot().holds;
      const [role,...rest] = seat.id.split(":"),actorId=rest.join(":") || undefined;
      return {seatId:seat.id,actorId,role,displayName:seat.name,connection:summary.model?.connectionName ?? summary.model?.provider,
        model:summary.model?.modelId,used:summary.contextInventory.tokens,capacity:summary.contextInventory.capacity ?? 0,
        working:summary.activeRun,standingPaused:!!seat.standingPaused,holds};
    }));
    const result = slice(items.filter(item=>item!==undefined),limit,a=>a.seatId,h.n,h.r);
    if (!result.nextCursor && start+limit<seats.length) result.nextCursor=window.at(-1)!.id;
    return result;
  }),
  route("POST",action+"speak","owner",obj({text:str({minLength:1}),requestId:id}),async (c,q)=>
    operate(c,await target(c),client=>client.submit({...q,whenBusy:"reject",onAbort:"keep"})),"main"),
  ...(["tidy","pause","resume"] as const).map(op=>route("POST",action+op,"owner",empty,async c=>
    operate(c,await target(c),async client=>{
      if (op==="tidy") return client.compact({});
      const receipt=await client.holdScope({scope:"standing_actor",targetId:c.params.seatId,action:op==="pause"?"hold":"resume"});
      if (!receipt.ok) conflict();
      return receipt;
    }),"main")),
  route("POST",action+"window","owner",obj({action:oneOf(["read","drop","restore"]),entryId:opt(id),
    limit:page.limit,cursor:page.cursor}),async (c,q)=>{
    const scope = await target(c), {id,conversationId,plane,h} = scope;
    if (q.action!=="read") {
      const entry = Number(q.entryId);
      if (!Number.isSafeInteger(entry) || entry < 1) invalid();
      if (!await operate(c,scope,client=>client.windowOp({action:q.action==="drop"?"let_go":"bring_back",entryIds:[entry]}))) conflict();
    }
    const inventory = await plane.readContextInventory({id,conversationId},withAbortSignal(c.signal,BACKGROUND_CONTEXT)) ?? missing();
    const start = q.cursor ? inventory.items.findIndex(i=>String(i.entryId)===q.cursor)+1 : 0;
    if (q.cursor && !start) invalid();
    const limit = q.limit ?? 50;
    return slice(inventory.items.slice(start,start+limit+1).map(i=>({...i,id:String(i.entryId),dropped:!i.inContext})),
      limit,i=>i.id,h.n,h.r);
  },"main"),
];
