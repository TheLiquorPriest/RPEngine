// UX §6.2, API §4 and CORE §3.3. Render the single ordered chain from the
// kernel. Its transitive loads never create a second physical relationship.
import { ViewSpecRenderer, type WorkspacePage } from "../components";
import { stageHost } from "./StagePanels";
import { useState } from "preact/hooks";
import type { EntityHead } from "../../kernel/cow/read";
import type { KernelRelation, PhysicalParentEdge } from "../../kernel/types";
import { usePages, PageButtons } from "../workshop/state";
import { enc, query, type Page } from "./client";
import { actorName, Empty, human, Selection, Status, title, useList, useStage, useStageRead } from "./state";

type Load = { massKg: number; volumeL: number };
type Hop = { entityId: string; name?: string };
type Check={lastCheckedTurnSeq?:number;takenUnaware?:number};
type Item=Check & {entityId:string;canonicalName:string;physicalParent?:PhysicalParentEdge;kind?:string;
  joinedColumns?:Record<string,unknown>};
type Column={key:string;label:string;field?:string};
type ExtensionData=NonNullable<WorkspacePage["extensions"]>[string] & {subTabs?:Record<string,WorkspacePage>};
type OwnedVehicle={entityId:string;displayName:string};
type SlotRecord={blueprintId:string;recordTableId:string;id:string;title?:string;selection?:string};
type SlotAction={blueprintId:string;recordTableId?:string;label:string;verb:string;argKey?:string;
  audience:"gm_steward"|"pov_actor";slotKind?:string};
type Belongings=Page<Item> & Omit<Item,"joinedColumns"> & Pick<WorkspacePage,"extensionFaults"> & {
  extensions?:Record<string,ExtensionData>;
  viewerActorId?:string; joinedColumns?:Column[];
  ownedVehicles?:OwnedVehicle[] | {items:OwnedVehicle[];nextCursor?:string|null};
  vehicleInspectorTarget?:{blueprintId:string;workspaceAppId:string;targetSpecId:string;label?:string};
  slotActions?:SlotAction[];
  outfits?:Page<SlotRecord>;
  breadcrumb: Hop[]; rollups: (Load & { entityId: string; capacity?: Partial<Load> })[];
  legalRelations: (KernelRelation & {displayName?:string})[]; physicalParent?: PhysicalParentEdge; asOfTurnSeq?: number;
};
export function Breadcrumb({ hops, select }: { hops: Hop[]; select(id: string): void }) {
  return <nav class="row st-trail" aria-label="Physical Location Breadcrumb">{hops.map((hop, i) => <>
    {i > 0 && <span aria-hidden="true">→</span>}
    <button onClick={() => select(hop.entityId)}>{human(hop.name, "Selected item")}</button>
  </>)}</nav>;
}
const labels: Record<string,string[]> = {
  legal_owner:["Owns","Owned by"], presumed_owner:["Presumed owner","Presumed owned by"],
  held_in_trust_for:["Held in trust for","Holds in trust"], owned_by: ["Owned by", "Owns"], granted_use: ["Granted Use", "May use"], home_place: ["Home", "Home of"],
  leased_to: ["Leased to", "Leases"], held_in_trust: ["Held in trust", "Holds in trust"], borrowed_from: ["Borrowed from", "Lent to"],
};
function LoadBar({ value, capacity, unit }: { value: number; capacity?: number; unit: string }) {
  return <label>{unit === "kg" ? "Mass" : "Volume"} · {value}{capacity != null && " / " + capacity} {unit}
    {capacity != null && capacity > 0 ? <progress max={capacity} value={value} /> : <small> · No capacity set</small>}</label>;
}
function Transfer({ entityId, head, realityId }: { entityId: string; head: number; realityId: string }) {
  const { busy, save } = useStage();
  const [destination, set] = useState<EntityHead>();
  const [mode, change] = useState("inside");
  const place = destination?.kind === "place";
  const edge = (id: string): PhysicalParentEdge => place ? { mode: "at_place", pose: { realityId, placeId: id } } :
    mode === "inside" ? { mode, parentEntityId: id } : mode === "upon" ? { mode, surfaceEntityId: id } :
      { mode: "part_of", hostEntityId: id };
  return <div class="st-panel stack">
    <h3>Move to a new location</h3>
    <Selection list="entities" label="destination" select={(_, item) => set(item)} value={destination?.entityId}
      filter={e => e.entityId !== entityId && ["person","place","container","vehicle","item"].includes(e.kind)} />
    <div class="row">
      {!place && <select aria-label="How to transfer" value={mode} onChange={e => change(e.currentTarget.value)}>
        <option value="inside">Inside</option><option value="upon">Upon</option><option value="part_of">Part of</option>
      </select>}
      {destination && <span>{place && "At "}{actorName(destination)}</span>}
      <button class="primary" disabled={!destination || busy} onClick={() => void save("entities/" + enc(entityId) + "/transfer",
        { physicalParent: edge(destination!.entityId), expectedHeadSeq: head, realityId }, "Transferred to " + actorName(destination))}>Transfer</button>
    </div>
  </div>;
}

function Checked({item,data}:{item:Omit<Item,"joinedColumns">;data:Belongings}) {
  const {veilOpen,seatId}=useStage();
  if (veilOpen && item.takenUnaware!=null) return <span class="pill" data-tone="warn">Taken Turn #{item.takenUnaware} · Unaware</span>;
  const viewer=data.viewerActorId ?? seatId;
  const edge=item.physicalParent;
  const parent=data.physicalParent;
  const stowed=edge?.mode==="inside" && edge.slot==="stowed" || parent?.mode==="inside" && parent.slot==="stowed";
  const offstage=!!viewer && !!data.entityId && data.entityId!==viewer && !data.breadcrumb?.some(h=>h.entityId===viewer);
  if (veilOpen || !viewer || item.entityId===viewer || (item.lastCheckedTurnSeq ?? 0)<=0 ||
      (!offstage && !stowed) || edge?.mode==="inside" && (edge.slot==="worn" || edge.slot==="ready")) return null;
  return <small>Last checked Turn #{item.lastCheckedTurnSeq}</small>;
}

type SubTab={key:string;label:string;specId:string;blueprintId:string;page?:WorkspacePage};
function Extension({tab,data}:{tab:SubTab;data:Belongings}) {
  const stage=useStage(),pages=usePages();
  const read=useStageRead<WorkspacePage>(tab.page && !pages.cursor ? undefined : query("viewspecs/"+enc(tab.specId),{blueprintId:tab.blueprintId,
    entityId:data.entityId,asOfStateSeq:data.asOfStateSeq,realityId:data.realityId,cursor:pages.cursor}));
  const view=pages.cursor ? read.data : tab.page ?? read.data;
  if (!view) return <Status label={tab.label} read={read}/>;
  if (!view.spec) return <p role="alert">This panel is unavailable. <button onClick={stage.refresh}>Retry</button></p>;
  const host=stageHost(stage,{blueprintId:tab.blueprintId,viewSpec:view.spec},data,pages.move,!stage.veilOpen || !!stage.readOnly,data.entityId);
  return <ViewSpecRenderer document={view.spec} {...{entityId:data.entityId,specId:tab.specId}}
    blueprintId={tab.blueprintId} items={view.items} nextCursor={view.nextCursor}
    asOfStateSeq={view.asOfStateSeq ?? data.asOfStateSeq} realityId={view.realityId ?? data.realityId}
    extensions={view.extensions} extensionFaults={view.extensionFaults}
    host={host} scope={{hostSlot:"world.systems.workspace",readOnly:!!stage.readOnly || !stage.veilOpen}}/>;
}

function composition(data:Belongings|undefined) {
  const faults=new Map(data?.extensionFaults?.map(f=>[f.blueprintId,f.reason]));
  const tabs:SubTab[]=[];
  const columns=new Map<string,Column>();
  for (const [blueprintId,ext] of Object.entries(data?.extensions ?? {})) {
    if (ext.status==="faulted") faults.set(blueprintId,faults.get(blueprintId));
    else if (!faults.has(blueprintId)) {
      for (const tab of ext.slots?.subTabs ?? []) {
        if (!tab.specId || ext.subTabs && !ext.subTabs[tab.specId]) continue;
        tabs.push({...tab,specId:tab.specId,blueprintId,page:ext.subTabs?.[tab.specId]});
      }
      for (const col of ext.slots?.joinedColumns ?? []) columns.set(col.key,col);
    }
  }
  for (const col of data?.joinedColumns ?? []) {
    if (!faults.has(col.key.split(".")[0])) columns.set(col.key,col);
  }
  return {tabs,columns:[...columns.values()],faults};
}

export function ConservationExplorer() {
  const stage=useStage(),{veilOpen,focusId,seatId,go,busy,save,worldId,branchId}=stage;
  const [q,find]=useState("");
  const list=useList<{entityId:string;displayName:string;kind:string}>("entities/picker",
    {kinds:"person,container,item,vehicle",q:q.trim(),limit:25},q ? 180 : 0);
  const target=focusId ?? (veilOpen ? undefined : seatId);
  const pages=usePages(),outfits=usePages(),vehiclePages=usePages();
  const read=useStageRead<Belongings>(query(target ? "entities/"+enc(target)+"/belongings" : "belongings",
    {cursor:pages.cursor,outfitCursor:outfits.cursor,vehicleCursor:vehiclePages.cursor,limit:25}));
  const data=read.data;
  const vehicles=Array.isArray(data?.ownedVehicles) ? data.ownedVehicles : data?.ownedVehicles?.items ?? [];
  const [tab,open]=useState("");
  const {tabs,columns,faults}=composition(data);
  const active=tabs.find(t=>t.key===tab);
  const select=(id:string)=>{
    open("");pages.reset();outfits.reset();vehiclePages.reset();
    go(stage.subRoute==="conservation" ? "conservation" : "belongings",id);
  };
  const name=(id:string)=>human(id===data?.entityId ? data.canonicalName : data?.breadcrumb?.find(b=>b.entityId===id)?.name,"Selected item");
  const inspector=data?.vehicleInspectorTarget;
  const link=(id:string)=>inspector?.workspaceAppId && inspector.blueprintId && inspector.targetSpecId ?
    query("#/w/"+enc(worldId)+"/b/"+enc(branchId)+"/world/systems/"+
      [inspector.blueprintId,inspector.targetSpecId,id].map(enc).join("/"),{realityId:data?.realityId,asOfTurnSeq:stage.asOfTurnSeq}) : undefined;
  const actions=data?.slotActions?.filter(action=>!stage.readOnly && !faults.has(action.blueprintId) &&
    (veilOpen===true && action.audience==="gm_steward" || veilOpen===false && action.audience==="pov_actor")) ?? [];
  return <section class="stack">
    <h2>Belongings</h2>
    <div class="row">
      <input type="search" aria-label="Find an item or person" placeholder="Find an item or person" value={q}
        onInput={e=>{find(e.currentTarget.value);list.reset();}}/>
      <select aria-label="Inspect belongings" value={target ?? ""} onChange={e=>select(e.currentTarget.value)}>
        <option value="" disabled>Choose an item or person</option>
        {list.data?.items.map(e=><option value={e.entityId}>{e.displayName} · {title(e.kind)}</option>)}
      </select>{list.pagination}
      {list.error && <Status read={list} label="Search"/>}
    </div>
    {!!faults.size && <div role="alert" class="callout stack" data-tone="warn">
      {[...faults].map(([id,reason])=><p>{title(id)} · {human(reason,"Panel unavailable. You can still use your belongings.")}</p>)}
      <button onClick={read.refresh}>Retry unavailable panels</button>
    </div>}
    {!!tabs.length && <nav class="row st-segments" aria-label="Belongings views">
      <button aria-pressed={!active} onClick={()=>open("")}>Belongings</button>
      {tabs.map(t=><button aria-pressed={active===t} onClick={()=>open(t.key)}>{human(t.label)}</button>)}
    </nav>}
    {!data ? <Status read={read} label="Belongings"/> : active ? <Extension key={active.key} tab={active} data={data}/> : <div class="st-split">
      <article class="stack">
        {data.entityId && <>
          <h3>Physical location</h3>
          <Breadcrumb hops={[{entityId:data.entityId,name:data.canonicalName},...data.breadcrumb]} select={select}/>
          <Checked item={data} data={data}/>
          {data.rollups.map(load=><div class="st-panel stack" key={load.entityId}>
            <strong>{name(load.entityId)}</strong>
            <LoadBar value={load.massKg} capacity={load.capacity?.massKg} unit="kg"/>
            <LoadBar value={load.volumeL} capacity={load.capacity?.volumeL} unit="L"/>
          </div>)}
        </>}
        <h3>{data.entityId ? "Contents" : "People and belongings"}</h3>
        {!data.items.length && <Empty>Nothing stored here.</Empty>}
        {data.items.map(item=><div class="row" key={item.entityId}>
          <button onClick={()=>select(item.entityId)}>{item.canonicalName}</button><Checked item={item} data={data}/>
          {columns.map(c=>{
            const value=item.joinedColumns?.[c.key];
            return (typeof value==="string" || typeof value==="number") && <span class="pill">{human(c.label)} · {human(String(value))}</span>;
          })}
        </div>)}
        <PageButtons {...pages} next={data.nextCursor}/>
      </article>
      <aside class="stack">
        {data.entityId && <><h3>Rights &amp; home</h3>
          {!data.legalRelations.length && <small>No ownership or home is recorded.</small>}
          {data.legalRelations.map(r=>{
            const forward=r.fromEntityId===data.entityId;
            return <span class="st-right"><span class="pill">{labels[r.type]?.[forward ? 0 : 1] ?? title(r.type)}</span> {r.displayName}</span>;
          })}
          {veilOpen && !stage.readOnly && <Transfer key={data.entityId} entityId={data.entityId} head={data.asOfStateSeq} realityId={data.realityId}/>}
        </>}
        {(!!data.outfits?.items.length || outfits.previous && data.outfits) && <><h3>Loadouts &amp; presets</h3>
          {data.outfits?.items.map(record=><article class="st-panel stack" key={JSON.stringify([record.blueprintId,record.recordTableId,record.id])}>
            <strong>{human(record.title,"Untitled preset")}</strong>
            {record.selection && <small>{human(record.selection)}</small>}
            {actions.filter(a=>a.blueprintId===record.blueprintId && (!a.recordTableId || a.recordTableId===record.recordTableId))
              .map(action=><button key={action.verb} disabled={busy || read.pending}
                onClick={()=>void save("blueprints/"+enc(action.blueprintId)+"/verbs/"+enc(action.verb)+"/invoke",
                  {args:{[action.argKey ?? "recordId"]:record.id},expectedHeadSeq:data.asOfStateSeq,realityId:data.realityId,
                    audience:action.audience,dryRun:false},
                  human(action.label)+" ✓")}>{human(action.label)}</button>)}
          </article>)}
          <PageButtons {...outfits} next={data.outfits?.nextCursor ?? null}/>
        </>}
        <h3>Owned Vehicles</h3>
        {!vehicles.length && <small>No vehicles listed here.</small>}
        {vehicles.map(v=><article key={v.entityId} class="st-panel stack"><strong>{v.displayName}</strong>
          {link(v.entityId) ? <a href={link(v.entityId)}>{human(inspector?.label,"Open in Fleet & Travel")} ↗</a> :
            <button onClick={()=>select(v.entityId)}>Inspect belongings</button>}</article>)}
        {!Array.isArray(data.ownedVehicles) && <PageButtons {...vehiclePages} next={data.ownedVehicles?.nextCursor ?? null}/>}
      </aside>
    </div>}
  </section>;
}
