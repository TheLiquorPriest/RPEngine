// UX §6.3, API §4 and CORE §3.3. Render the single ordered chain from the
// kernel. Its transitive loads never create a second physical relationship.
import { useState } from "preact/hooks";
import type { EntityHead } from "../../kernel/cow/read";
import type { KernelRelation, PhysicalParentEdge } from "../../kernel/types";
import { usePages, PageButtons } from "../workshop/state";
import { enc, query, type Page } from "./client";
import { actorName, Empty, human, Selection, Status, title, useList, useStage, useStageRead } from "./state";

type Load = { massKg: number; volumeL: number };
type Hop = { entityId: string; name?: string };
type Check={lastCheckedTurnSeq?:number;takenUnaware?:number};
type Item=Check & {entityId:string;canonicalName:string};
type Belongings=Page<Item> & Item & {
  ownedVehicles?:{entityId:string;displayName:string}[];
  outfits?:Page<{id:string;title:string;selection:string}>;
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

function Checked({item}:{item:Check}) {
  const {veilOpen}=useStage();
  if (veilOpen && item.takenUnaware!=null) return <span class="pill" data-tone="warn">Taken Turn #{item.takenUnaware} · Unaware</span>;
  return item.lastCheckedTurnSeq==null ? null : <small>Last checked Turn #{item.lastCheckedTurnSeq}</small>;
}

export function ConservationExplorer() {
  const stage=useStage(),{veilOpen,focusId,seatId,go,busy,save,worldId,branchId}=stage;
  const [q,find]=useState("");
  const list=useList<{entityId:string;displayName:string;kind:string}>("entities/picker",
    {kinds:"person,container,item,vehicle",q:q.trim(),limit:25},q ? 180 : 0);
  const target=focusId ?? (veilOpen ? undefined : seatId);
  const pages=usePages(),outfits=usePages();
  const read=useStageRead<Belongings>(query(target ? "entities/"+enc(target)+"/belongings" : "belongings",
    {cursor:pages.cursor,outfitCursor:outfits.cursor,limit:25}));
  const data=read.data;
  const select=(id:string)=>{pages.reset();outfits.reset();go(stage.subRoute==="conservation" ? "conservation" : "belongings",id);};
  const name=(id:string)=>human(id===data?.entityId ? data.canonicalName : data?.breadcrumb?.find(b=>b.entityId===id)?.name,"Selected item");
  const link=(id:string)=>stage.fleetLink?.(id) ?? "#/w/"+enc(worldId)+"/b/"+enc(branchId)+"/world/systems/fleet-travel/"+enc(id);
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
    {!data ? <Status read={read} label="Belongings"/> : <div class="st-split">
      <article class="stack">
        {data.entityId && <>
          <h3>Physical location</h3>
          <Breadcrumb hops={[{entityId:data.entityId,name:data.canonicalName},...data.breadcrumb]} select={select}/>
          <Checked item={data}/>
          {data.rollups.map(load=><div class="st-panel stack" key={load.entityId}>
            <strong>{name(load.entityId)}</strong>
            <LoadBar value={load.massKg} capacity={load.capacity?.massKg} unit="kg"/>
            <LoadBar value={load.volumeL} capacity={load.capacity?.volumeL} unit="L"/>
          </div>)}
        </>}
        <h3>{data.entityId ? "Contents" : "People and belongings"}</h3>
        {!data.items.length && <Empty>Nothing stored here.</Empty>}
        {data.items.map(item=><div class="row" key={item.entityId}>
          <button onClick={()=>select(item.entityId)}>{item.canonicalName}</button><Checked item={item}/>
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
          {veilOpen && <Transfer key={data.entityId} entityId={data.entityId} head={data.asOfStateSeq} realityId={data.realityId}/>}
        </>}
        {(!!data.outfits?.items.length || outfits.previous && data.outfits) && <><h3>Swap Outfit</h3>
          {data.outfits?.items.map(o=><button disabled={busy} onClick={()=>void save("blueprints/outfits-edc/verbs/switchActiveLoadout/invoke",
            {args:{loadoutId:o.id},expectedHeadSeq:data.asOfStateSeq,realityId:data.realityId,dryRun:false},"Outfit changed")}>
            Swap Outfit · {o.title} · {human(o.selection)}</button>)}
          <PageButtons {...outfits} next={data.outfits?.nextCursor ?? null}/>
        </>}
        <h3>Owned Vehicles</h3>
        {!data.ownedVehicles?.length && <small>No vehicles listed here.</small>}
        {data.ownedVehicles?.map(v=><article class="st-panel stack"><strong>{v.displayName}</strong>
          <a href={link(v.entityId)}>Open in Fleet &amp; Travel ↗</a></article>)}
      </aside>
    </div>}
  </section>;
}
