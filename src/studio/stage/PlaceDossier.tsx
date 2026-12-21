// UX §6.1, API §4. Containment and local observations come from the active
// lens. A second parent is a link, so a shared subtree is expanded only once.
import { useState } from "preact/hooks";
import type { EntityHead } from "../../kernel/cow/read";
import type { Pose } from "../../kernel/types";
import { PageButtons,usePages } from "../workshop/state";
import { enc, query, type Page } from "./client";
import { human, Status, title, useStage, useStageRead } from "./state";
import { portalLabel, type Portal, type TravelWay } from "./MetricCanvas";

type Article = {slug:string; title:string; entityId?:string};
type Owner = {entityId:string; type:string; displayName:string};
export type Local = EntityHead & {displayName?:string; pose?:Pose};
export type Place = Local & {
  occupantCount?:number; hasFloorPlan?:boolean; buildStatus?:string; linkedWiki?:Article[];
  occupants?:Local[]; ownership?:Owner[]; portals?:Portal[]; items?:Local[]; vehicles?:Local[];
  ways?:{recordId:string;label:string;fromPlaceId:string;toPlaceId:string;way:string;remainingKm:number}[];
  subtree?:Place[]; light?:number|null;
  weather?:{sky:string;temperatureC:number;windKph:number;visibilityMeters:number;sensorySummary:string;observedAt:number};
  nextCursor?:string|null; nextOccupantCursor?:string|null; nextContentsCursor?:string|null;
  nextPortalCursor?:string|null; nextWayCursor?:string|null; nextWikiCursor?:string|null;
};
export const nameOf = (p?:Local) => human(p?.displayName ?? p?.canonicalName, "Selected place");
export const poseOf = (p:Local) => p.pose ?? (p.physicalParent?.mode==="at_place" ? p.physicalParent.pose : undefined);
export function usePlaceDetail(prefix:string) {
  const subtree=usePages(),people=usePages(),things=usePages(),doors=usePages(),travel=usePages(),books=usePages();
  const read=useStageRead<Place>(query(prefix,{
    cursor:subtree.cursor,occupantCursor:people.cursor,contentsCursor:things.cursor,
    portalCursor:doors.cursor,wayCursor:travel.cursor,wikiCursor:books.cursor,
  }));
  return {...read,subtree,people,things,doors,travel,books};
}
export function PlaceTree({places,active,choose}:{places:Place[];active?:string;choose(id:string):void}) {
  const [closed,set]=useState(new Set<string>());
  function toggle(id:string) {
    const next=new Set(closed);
    if (!next.delete(id)) next.add(id);
    set(next);
  }
  const ids=new Set(places.map(p=>p.entityId));
  const children=new Map<string,Place[]>(),roots:Place[]=[];
  for (const p of places) {
    const parents=(p.place?.parentPlaceIds ?? []).filter(id=>ids.has(id));
    if (!parents.length) roots.push(p);
    for (const id of parents) {
      if (!children.has(id)) children.set(id,[]);
      children.get(id)!.push(p);
    }
  }
  const seen=new Set<string>();
  function row(p:Place):preact.JSX.Element {
    const id=p.entityId,duplicate=seen.has(id);
    seen.add(id);
    const list=duplicate ? undefined : children.get(id);
    const level=p.place?.level;
    const kind=level==="property" ? "Parcel" : title(level ?? "place");
    const promised=(p.buildStatus ?? p.attributes?.buildStatus ?? (p.standing==="provisional" ? "promised" : "built"));
    const folded=closed.has(id);
    return <li key={id}>
      <div class="st-place-row">
        {list && <button aria-expanded={!folded} aria-label={(folded ? "Expand " : "Collapse ")+nameOf(p)}
          onClick={()=>toggle(id)}>{folded ? "▸" : "▾"}</button>}
        <button aria-pressed={active===id} onClick={()=>choose(id)}>
          <strong>{duplicate && "↗ "}{nameOf(p)}</strong>
          <small>{p.place?.mobileFrameEntityId && "Vehicle · "}{kind} · <span class="pill">{String(promised).toLowerCase()==="promised" ? "Promised" : "Built"}</span>
            {p.hasFloorPlan && " · Floor plan"}{p.occupantCount!=null && " · "+p.occupantCount+" here"}</small>
        </button>
      </div>
      {list && !folded && <ul>{list.map(row)}</ul>}
    </li>;
  }
  return <nav class="st-places stack" aria-label="Place hierarchy">
    <button aria-expanded={!closed.has("")} onClick={()=>toggle("")}>{closed.has("") ? "▸ " : "▾ "}World</button>
    {!closed.has("") && <ul>{roots.map(row)}</ul>}
  </nav>;
}

export function PlaceDossier({place,places,here,portals,ways,choose,detail}:{place:Place; places:Page<Place>;
  detail:ReturnType<typeof usePlaceDetail>;
  here:readonly Local[]; portals:Portal[]; ways:TravelWay[]; choose(id:string):void}) {
  const {go,worldId,branchId}=useStage();
  const inspect=useStageRead<{ownership:Owner[]}>(
    !detail.data || place.ownership ? undefined : "entities/"+enc(place.entityId)+"/quick-inspector");
  const owners=place.ownership ?? inspect.data?.ownership;
  const name=nameOf(place);
  const wiki=useStageRead<Page<Article>>(detail.data && !place.linkedWiki ? query("wiki/articles",{q:name,limit:10,cursor:detail.books.cursor}) : undefined);
  const links=place.linkedWiki ?? wiki.data?.items;
  const {weather,light}=place;
  const children=place.subtree?.filter(c=>c.place?.parentPlaceIds?.includes(place.entityId)) ?? [];
  const destination=(id:string)=>places.items.find(p=>p.entityId===id);
  const home="#/w/"+enc(worldId)+"/b/"+enc(branchId)+"/world";
  return <section class="stack">
    <h3>Place Dossier · {name}</h3>
    {(weather || light!=null) && <div class="row">
      {weather && <><strong>{human(weather.sky)}</strong><span>{weather.temperatureC} °C · Wind {weather.windKph} km/h · Visibility {weather.visibilityMeters} m</span>
        <small>{human(weather.sensorySummary,"")}</small></>}
      {light!=null && <span class="pill">Light · {light} lux</span>}
    </div>}
    {(!!children.length || place.nextCursor || detail.subtree.previous) && <div class="row">
      {children.map(p=><button onClick={()=>choose(p.entityId)}>{nameOf(p)}</button>)}
      <PageButtons {...detail.subtree} next={place.nextCursor ?? null}/>
    </div>}
    <div class="st-split">
      <article class="st-panel stack">
        <h4>Occupants</h4>
        {!here.some(p=>p.kind==="person") && <small>No one visible here.</small>}
        {here.filter(p=>p.kind==="person").map(p=><button onClick={()=>go("cast",p.entityId)}>
          {nameOf(p)}{poseOf(p)?.posture && " · "+title(poseOf(p)?.posture)}</button>)}
        <PageButtons {...detail.people} next={place.nextOccupantCursor ?? null}/>
        <h4>Items &amp; vehicles here</h4>
        {!here.some(p=>p.kind!=="person") && <small>No visible belongings here.</small>}
        {here.filter(p=>p.kind!=="person").map(p=><button onClick={()=>go("belongings",p.entityId)}>
          {nameOf(p)} · {title(p.kind)}</button>)}
        <PageButtons {...detail.things} next={place.nextContentsCursor ?? null}/>
        {place.place?.mobileFrameEntityId && <button onClick={()=>go("belongings",place.place!.mobileFrameEntityId)}>Open vehicle</button>}
      </article>
      <article class="st-panel stack">
        <h4>Portals &amp; Travel Ways</h4>
        {portals.map((p,i)=>{
          const id=p.fromPlaceId===place.entityId ? p.toPlaceId : p.fromPlaceId;
          const other=destination(id);
          return <button onClick={()=>choose(id)}>{other ? nameOf(other) : "Portal "+(i+1)} · {portalLabel(p)}
            {" · "+title(p.permeability.visual.state)}{p.permeability.visual.ambientLux!=null && " · "+p.permeability.visual.ambientLux+" lux"}</button>;
        })}
        <PageButtons {...detail.doors} next={place.nextPortalCursor ?? null}/>
        {ways.map(w=><button onClick={()=>choose(w.from===place.entityId ? w.to : w.from)}>
          {human(w.label,"Travel way")}{w.weight!=null && " · "+w.weight+" km"}</button>)}
        <PageButtons {...detail.travel} next={place.nextWayCursor ?? null}/>
        {!portals.length && !ways.length && <small>No visible routes recorded.</small>}
        <h4>Ownership</h4>
        {!owners ? <Status label="Ownership" read={inspect}/> : !owners.length ? <small>No visible ownership marks.</small> :
          owners.map(o=><button onClick={()=>go("belongings",o.entityId)}>{title(o.type)} · {human(o.displayName)}</button>)}
        <h4>Linked Wiki</h4>
        {!links ? <Status label="Wiki" read={wiki}/> : links.length ? links.map(a=>
          <a href={home+"/wiki/"+enc(a.slug)}>{human(a.title)}{!place.linkedWiki && a.entityId!==place.entityId && " · Search match"}</a>) :
          <a href={home+"/wiki"}>Browse Wiki</a>}
        <PageButtons {...detail.books} next={place.nextWikiCursor ?? wiki.data?.nextCursor ?? null}/>
      </article>
    </div>
  </section>;
}
