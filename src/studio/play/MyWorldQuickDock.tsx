// UX §§13.3–4, 13.8 and CORE §15.4. Map both fast-path workspace badges and
// branch pack badges to the same mounted World rail entry.
import { ReadStatus, useRead } from "../workshop/state";
import type { PlayClient } from "./client";

interface Dock {
  activePovEntityId:string|null; location:string; weather:string; clockEpochMs:number;
  spendableCash:string; cardAlert:string; vehicle:{label:string;fuelPct?:number;conditionPct?:number}|null;
  unreadComms:number; conditions:string[]; urgentVows:string[]; workspaceBadges:string[];
}
interface Destination { id:string; core?:"map"|"belongings"; title:string; packs:string[]; summary(d:Dock):string }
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
const destinations:Destination[]=[
  {id:"atlas-maps",core:"map",title:"Atlas & Maps",packs:["travel-tactics","properties-strongholds","weather"],
    summary:d=>join(d.location,d.weather,d.clockEpochMs!=null ? new Date(d.clockEpochMs).toLocaleString(undefined,
      {timeZone:"UTC",hour:"numeric",minute:"2-digit"}) : undefined)},
  {id:"finances-holdings",title:"Finances & Holdings",packs:["economy-core","economy-modern-banking"],
    summary:d=>join(cash(d.spendableCash),d.cardAlert)},
  {id:"fleet-transit",title:"Fleet & Transit",packs:["vehicles"],summary:({vehicle:v})=>v ? join(v.label,
    v.fuelPct!=null ? v.fuelPct+"% fuel" : undefined,v.conditionPct!=null ? v.conditionPct+"% condition" : undefined) : "No active ride"},
  {id:"belongings-wardrobe",core:"belongings",title:"Belongings, Wardrobe & Stashes",packs:["outfits-edc"],summary:()=>"View belongings"},
  {id:"orgs-governance-people",title:"Organizations, Governance & People",packs:["collectives-governance","castlife","social-reputation"],
    summary:()=>"Your organizations"},
  {id:"character-vitality-endeavors",title:"Character, Vitality & Endeavors",packs:["sheets","d20","health-vitality","combat","endeavors-crafting"],
    summary:d=>d.conditions.join(", ") || "No active conditions"},
  {id:"comms-broadcasts",title:"Comms, News & Broadcasts",packs:["comms-media"],summary:d=>d.unreadComms+" unread"},
  {id:"caseboard-vows-calendar",title:"Caseboard, Vows & Calendar",packs:["investigations-mysteries","oaths-quests","calendar-culture"],
    summary:d=>d.urgentVows.join(", ") || "No urgent vows"},
];
export function workspaceTitle(app:Destination,hasModernBanking:boolean) {
  return app.id==="finances-holdings" && hasModernBanking ? "Finances, Banking & Holdings" : app.title;
}
export function showcaseFor(item:{blueprintId:string;workspaceAppId?:string}) {
  return destinations.find(d=>item.workspaceAppId ? item.workspaceAppId===d.id : d.packs.includes(item.blueprintId));
}
export function mountedWorkspace<T extends {blueprintId:string;workspaceAppId?:string}>(rail:T[],id:string) {
  const app=destinations.find(d=>d.id===id);
  if (!app) return;
  for (const pack of app.packs) {
    const match=rail.find(r=>r.blueprintId===pack && (!r.workspaceAppId || r.workspaceAppId===id));
    if (match) return match;
  }
  return rail.find(r=>r.workspaceAppId===id);
}

export function MyWorldQuickDock({client,head,href}:{client:PlayClient;head:number;href(path:string):string}) {
  const dock=useRead(signal=>client.get<Dock>("/pov/quick-dock",signal),[client,head]);
  const data=dock.data;
  const badges=new Set(data?.workspaceBadges);
  const apps=destinations.filter(d=>badges.has(d.id) || d.packs.some(pack=>badges.has(pack)));
  return <section class="stack" aria-label="My World">
    <h3>My World</h3>
    {!data ? <ReadStatus {...dock} label="My World"/> : !apps.length ? <p>No workspaces are active in this world.</p> :
      <div class="my-world">{apps.map(app=><a key={app.id} href={href(app.core ?? "systems/"+encodeURIComponent(app.id))}>
        <strong>{workspaceTitle(app,badges.has("economy-modern-banking"))} ↗</strong><small>{app.summary(data)}</small>
      </a>)}</div>}
  </section>;
}
