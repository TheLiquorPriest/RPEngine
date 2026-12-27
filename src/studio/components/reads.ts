// API §§1.3, 4, 7. Share the caller's lens and pin all dependent reads to one cut.
import type { PackStudioBindings } from "../../blueprints";
import type { FormArgs } from "../../blueprints/viewspec";
import type { ViewHost } from "./interactive-primitives";
import type { WorkspacePage } from "./workspace";
import { words } from "../workshop/http";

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
  const url=params.size ? path+"?"+params : path;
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

type StudioProjection={
  workspaceTitles?:Record<string,string>;
  quickDockTile?:PackStudioBindings["quickDockTile"];
  studioBindings?:PackStudioBindings;
  sceneHeaderSlots?:PackStudioBindings["sceneHeaderSlots"];
};
export type WorkspaceSummary=StudioProjection & {workspaceAppId?:string;suiteId?:string;blueprintId:string;specId:string;specIds?:string[];specs?:{specId:string;title:string}[];title:string;favoritePinned?:boolean;viewSpec?:WorkspacePage["spec"];extensions?:string[]};
const names:Record<string,string>={journal:"Payment history",upcoming:"Invoices & Upcoming",property:"Property & Shares",
  offices:"Offices & Succession",charters:"Group charters",cargo:"Cargo spaces",passengers:"People aboard",
  clocks:"Personal clocks",openVotes:"Open votes",observedCalendar:"Observed calendar",observedWeather:"Observed weather"};
export function workspacePanels(item:WorkspaceSummary) {
  const titles=new Map(item.specs?.map(spec=>[spec.specId,spec.title]));
  const seen=new Set<string>();
  return [...new Set([item.specId,...item.specIds ?? [],...titles.keys()])].map((specId,index)=>{
    let title=words(titles.get(specId) ?? (specId===item.specId ? item.title : names[specId] ?? specId),"Workspace");
    // Read-only and editable panels can share the same authored title.
    if (seen.has(title)) title=names[specId] ?? title;
    if (seen.has(title)) title+=" ("+(index+1)+")";
    seen.add(title);
    return {specId,title};
  });
}
export type Manifest=StudioProjection & {worldSystemsRail:WorkspaceSummary[];nextCursor?:string;hostSlotSpecs?:Record<string,WorkspaceSummary[]>;asOfStateSeq:number};
export async function readWorkspaceManifest(host:Reader,signal:AbortSignal,cursor?:string) {
  // A manifest can split one Blueprint across two packets. Merge siblings
  // by their identity before resolving a deep link or displaying the rail.
  const groups=new Map<string,WorkspaceSummary>(),seen=new Set<string>();
  const workspaceTitles:Record<string,string>=Object.create(null);
  let next=cursor,at=host.asOfStateSeq;
  const slot="world.systems.workspace";
  do {
    const params=new URLSearchParams();
    if (next) params.set("cursor",next);
    const data:Manifest=await readPage<Manifest>({...host,asOfStateSeq:at},"/viewspecs/manifest",params,signal);
    at ??= data.asOfStateSeq;
    if (data.asOfStateSeq!==at || at==null || !Array.isArray(data.worldSystemsRail)) throw Error("Unexpected workspace list");
    Object.assign(workspaceTitles,data.workspaceTitles);
    for (const entry of data.worldSystemsRail) {
      const item={...data.hostSlotSpecs?.[slot]?.find(s=>s.blueprintId===entry.blueprintId && s.specId===entry.specId),...entry};
      const prior=groups.get(item.blueprintId);
      groups.set(item.blueprintId,prior ? {...prior,specs:[...workspacePanels(prior),...workspacePanels(item)]} : item);
    }
    next=data.nextCursor;
    if (next && seen.has(next)) throw Error("Workspace list changed");
    if (next) seen.add(next);
  } while (next);
  return {rail:[...groups.values()],workspaceTitles,asOfStateSeq:at};
}
