// UX §§13.3, 14.1. The Scene Strip and Story Folio share one projection
// for this viewer and branch revision, including user-authored workspaces.
import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { PackStudioBindings } from "../../blueprints";
import { words } from "../workshop/http";
import { ReadStatus, useRead } from "../workshop/state";
import type { PlayClient } from "./client";

type Tile=NonNullable<PackStudioBindings["quickDockTile"]> & {blueprintId:string};
interface Dock {
  activePovEntityId:string|null; location:string; weather:string; clockEpochMs:number; storyDate:string;
  spendableCash:string; cardAlert:string; vehicle:{label:string;fuelPct?:number;conditionPct?:number}|null;
  unreadComms:number; conditions:string[]; urgentVows:string[]; offices:string[];
  workspaceTitles?:Record<string,string>; quickDockTiles:Tile[]; customPressures?:Record<string,string[]>;
  sceneHeaderSlots?:PackStudioBindings["sceneHeaderSlots"];
}
export function useQuickDock(client:Pick<PlayClient,"get">,head?:number) {
  const read=useRead(async signal=>head==null ? undefined : client.get<Dock>("/pov/quick-dock",signal),[client,head]);
  return {...read,enabled:head!=null};
}
export const QuickDockRead=createContext<ReturnType<typeof useQuickDock>|undefined>(undefined);
const join=(...values:(string|undefined)[])=>values.filter(Boolean).join(" · ");
const currencies=new Set(Intl.supportedValuesOf?.("currency"));
function cash(value:string) {
  return value.split(" · ").map(balance=>{
    const match=/^(-?\d+(?:\.(\d+))?) ([A-Z]{3})$/.exec(balance);
    if (!match || !currencies.has(match[3])) return balance;
    const [,amount,fraction="",currency]=match;
    // The projector supplies major units as decimal text, including large
    // balances. Keep story precision if it exceeds the ISO minor unit.
    const format=new Intl.NumberFormat("en-US",{style:"currency",currency});
    const digits=format.resolvedOptions().maximumFractionDigits ?? 2;
    if (fraction.length>digits && /[1-9]/.test(fraction.slice(digits))) return balance;
    const whole=amount.split(".")[0];
    return format.formatToParts(whole==="-0" ? -0 : BigInt(whole))
      .map(part=>part.type==="fraction" ? fraction.padEnd(digits,"0").slice(0,digits) : part.value).join("");
  }).join(" · ");
}
// The same slot vocabulary drives summary text, alerts and Scene Strip values.
export function projected(d:Dock,slot?:string):string {
  if (!slot) return "";
  const v=d.vehicle;
  const slots:Record<string,()=>string>={
    spendable_cash:()=>cash(d.spendableCash),card_alert:()=>d.cardAlert,
    vehicle:()=>v ? join(v.label,v.fuelPct!=null ? v.fuelPct+"% fuel" : undefined,
      v.conditionPct!=null ? v.conditionPct+"% condition" : undefined) : "No active ride",
    weather:()=>d.weather,unread_comms:()=>d.unreadComms+" unread",
    conditions:()=>d.conditions.join(", ") || "No active conditions",
    urgent_vows:()=>d.urgentVows.join(", ") || "No urgent vows",offices:()=>d.offices.join(", "),
    story_date:()=>d.storyDate,
  };
  if (Object.hasOwn(slots,slot)) return slots[slot]();
  const values=d.customPressures?.[slot];
  return Array.isArray(values) ? values.join(" · ") : "";
}
export function MyWorldQuickDock({client,head,href}:{client:PlayClient;head:number;href(path:string):string}) {
  const projection=useContext(QuickDockRead);
  const shared=projection?.enabled ? projection : undefined;
  const local=useQuickDock(client,shared ? undefined : head);
  const dock=shared ?? local,data=dock.data;
  const apps=data && [...data.quickDockTiles].sort((a,b)=>a.order-b.order);
  return <section class="stack" aria-label="My World">
    <h3>My World</h3>
    {!data || !apps ? <ReadStatus {...dock} label="My World"/> : !apps.length ? <p>No workspaces are active in this world.</p> :
      <div class="my-world" data-scroll={apps.length>8 || undefined}>{apps.map(tile=>{
        const id=tile.workspaceAppId ?? tile.blueprintId;
        const title=words(data.workspaceTitles?.[id] ?? tile.title,"Workspace");
        const summary=join(...new Set([projected(data,tile.summarySlot),projected(data,tile.alertSlot)]));
        const path=tile.coreRoute ? encodeURIComponent(tile.coreRoute) : "systems/"+encodeURIComponent(id);
        return <a key={id} href={href(path)}><strong>{title} ↗</strong>
          {summary && <small>{words(summary,"Open workspace")}</small>}</a>;
      })}</div>}
  </section>;
}
