// API §§1.3, 4, 7. Share the caller's lens and pin all dependent reads to one cut.
import type { FormArgs } from "../../blueprints/viewspec";
import type { ViewHost } from "./interactive-primitives";

export type Reader = Pick<ViewHost<FormArgs>,"asOfStateSeq"|"get"|"worldId"|"branchId"|"veil"|"seatId"|"realityId"|"entityId">;

export function branchBase(host:Reader) {
  const hash=typeof location!=="undefined" && location.hash.match(/^#\/w\/([^/?#]+)\/b\/([^/?#]+)/);
  if (host.worldId && host.branchId)
    return "/api/v1/worlds/"+encodeURIComponent(host.worldId)+"/branches/"+encodeURIComponent(host.branchId);
  return hash ? "/api/v1/worlds/"+hash[1]+"/branches/"+hash[2] : undefined;
}
// API §7. The outer cursor selects panels. A table page selects records
// within a single panel, retaining the entity and the original reading cut.
export function slotParams(host:Reader,blueprintId:string,queryId:string,recordCursor?:string) {
  const params=new URLSearchParams({blueprintId,queryId});
  if (host.entityId) params.set("entityId",host.entityId);
  if (recordCursor) params.set("recordCursor",recordCursor);
  return params;
}
export class PermissionRequired extends Error {}
export async function readPage<T extends {asOfStateSeq?:number}>(host:Reader,path:string,params:URLSearchParams,signal:AbortSignal) {
  const pin=host.asOfStateSeq;
  if (pin!=null) params.set("asOfStateSeq",String(pin));
  if (host.realityId) params.set("realityId",host.realityId);
  const headers:Record<string,string>={"x-rpe-veil":host.veil ?? "down"};
  if (host.seatId) headers["x-rpe-step-into-seat"]=host.seatId;
  const url=path+"?"+params;
  let result:T;
  if (host.get) result=await host.get<T>(url,signal,headers);
  else {
    const base=branchBase(host);
    if (!base) throw Error("Open a world first.");
    const response=await fetch(base+url,{signal,credentials:"same-origin",cache:"no-store",
      headers});
    if ([401,403].includes(response.status)) throw new PermissionRequired();
    if (!response.ok) throw Error("Couldn’t load this view.");
    result=await response.json();
  }
  signal.throwIfAborted();
  if (pin!=null && result.asOfStateSeq!=null && result.asOfStateSeq!==pin) throw Error("The scene changed.");
  return result;
}
