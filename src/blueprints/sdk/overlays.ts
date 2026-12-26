// CORE §15.4. Only the visible point crosses the projection boundary. Last
// known sightings contain their own place, coordinates, label and turn.
import type { Database, Cut } from "../../kernel/cow/read";
import { blueprintRows } from "../../kernel/cow/projections";
import type { NodeOf, ViewNode, MapOverlayProjection, BlueprintAudience } from "../viewspec";
import { revealedRow, type ViewerMembrane } from "./query";

type MapNode=NodeOf<"MapCanvas">;
type Pin=NonNullable<MapNode["maps"][number]["pins"]>[number];
function* mapNodes(nodes:ViewNode[]):Generator<MapNode> {
  for (const n of nodes) {
    if (n.type==="MapCanvas") yield n;
    if (n.type==="Accordion" || n.type==="WorkspaceShell") yield* mapNodes(n.children);
    if (n.type==="TabGroup") for (const tab of n.tabs) yield* mapNodes(tab.children);
    if (n.type==="ComparisonSplit") {yield* mapNodes(n.left);yield* mapNodes(n.right);}
  }
}
type Overlay={blueprint_id:string;p:MapOverlayProjection;audiences?:BlueprintAudience[]};
function open(viewer:ViewerMembrane) {
  return viewer.veilState==="open" && viewer.audiences.some(a=>a!=="pov_actor");
}
async function sources(tx:Database,c:Cut,viewer:ViewerMembrane,layer?:string) {
  const allowed=open(viewer) ? viewer.audiences : viewer.audiences.filter(a=>a==="pov_actor");
  const rows=await tx<Overlay[]>`select m.blueprint_id,p,t->'audiences' audiences from (${blueprintRows(tx,c,"mount")}) m
    cross join lateral jsonb_array_elements(m.bundle_jsonb->'mapOverlayProjections') p
    cross join lateral jsonb_array_elements(m.bundle_jsonb->'tables') t where m.enabled and m.granularity<>'off'
      and t->>'tableId'=p->>'tableId' and (not t ? 'audiences' or t->'audiences' ?| ${[...allowed]}::text[])
      ${layer ? tx`and m.blueprint_id||':'||(p->>'layerId')=${layer}`:tx``}
      order by m.blueprint_id,p->>'layerId' limit 65`;
  if (rows.length>64) throw new RangeError("Choose fewer map layers");
  return rows;
}
async function project(tx:Database,c:Cut,viewer:ViewerMembrane,{p,blueprint_id}:Overlay,cursor="",search="") {
  const actor=viewer.povEntityId,id=blueprint_id+":"+p.layerId;
  const known=open(viewer) || p.fogPolicy==="public_territory";
  const last=p.fogPolicy==="last_known_turn" && actor ? tx`case
    when jsonb_typeof(g->'lastKnownBy')='array' and g->'lastKnownBy' ? ${actor} then g
    when jsonb_typeof(g->'lastKnownBy')='object' then g->'lastKnownBy'->${actor}::text end` : tx`null::jsonb`;
  const turn=p.fogPolicy==="last_known_turn" ? tx`coalesce(point->'lastSeenTurn',r.data_jsonb->'lastSeenTurn',
    r.data_jsonb->'lastKnownTurn',r.data_jsonb->'observedTurnSeq')` : tx`point->'lastSeenTurn'`;
  const rows=await tx`with input as (
      select record_id,data_jsonb,r.owner_entity_id=${actor ?? ""} as owned,data_jsonb#>${p.geometryField.split(".")}::text[] g,
        ${p.placeRefField?tx`data_jsonb#>>${p.placeRefField.split(".")}::text[]`:tx`null::text`} place_id
      from (${blueprintRows(tx,c,"record",{blueprintId:blueprint_id,componentId:p.tableId})}) r
      where not deleted and record_id>${cursor}
        ${open(viewer) ? tx`` : tx`and ${revealedRow(tx,tx`r.data_jsonb`)}
          ${p.tableId==="vehicle_sightings" ? tx`and coalesce(r.data_jsonb->>'observerEntityId',
            r.data_jsonb->>'observerId',r.owner_entity_id)=${actor ?? null}` : tx``}`}
    ), projected as (
      select record_id,data_jsonb,case when seen then g else ${last} end as point,case when seen then place_id end as place_id,seen
      from input cross join lateral (select coalesce(${known} or (${!!actor}
        and (owned or g->'visibleToEntityIds' ? ${actor ?? ""} or g->>'entityId'=${actor ?? ""})),false) as seen) v
    ) select record_id,point->'x' x,point->'y' y,point->>'label' label,point->>'detail' detail,
      turn,coalesce(point->>'placeId',place_id) place_id
    from projected r cross join lateral (select ${turn} as turn) t
    where ${open(viewer) ? tx`` : tx`${revealedRow(tx,tx`point`)} and`} jsonb_typeof(point->'x')='number' and jsonb_typeof(point->'y')='number'
      and (seen or jsonb_typeof(turn)='number')
      ${search?tx`and strpos(lower(coalesce(point->>'label',${p.label})),lower(${search}))>0`:tx``}
    order by record_id limit 51`;
  const pins:Pin[]=[];
  for (const r of rows) {
    if (pins.length===50) break;
    pins.push({id:id+":"+r.record_id,layerId:id,x:r.x,y:r.y,label:r.label || p.label,
      ...(r.detail && {detail:r.detail}),...(r.place_id && {placeId:r.place_id}),
      ...(Number.isSafeInteger(r.turn) && r.turn>=0 && {lastSeenTurn:r.turn})});
  }
  return {id,label:p.label,pins,nextCursor:rows.length>50?String(rows[49].record_id):undefined};
}
export async function overlayPage(tx:Database,c:Cut,viewer:ViewerMembrane,layer:string,cursor?:string,search?:string) {
  const [source]=await sources(tx,c,viewer,layer);
  if (!source) throw new RangeError("Unavailable map layer");
  return project(tx,c,viewer,source,cursor,search);
}
export async function projectMaps(tx:Database,c:Cut,viewer:ViewerMembrane,nodes:ViewNode[]) {
  const maps=[...mapNodes(nodes)];
  if (!maps.length) return;
  const actor=viewer.povEntityId;
  if (!open(viewer)) for (const map of maps) for (const frame of map.maps) {
    for (const key of ["pins","tokens"] as const) if (frame[key]) {
      frame[key]=frame[key].filter(p=>p.public || actor && (p.entityId===actor || p.visibleToEntityIds?.includes(actor)))
        .map(({visibleToEntityIds,...pin})=>pin);
    }
  }
  const sourcesAtCut=await sources(tx,c,viewer);
  for (let i=0;i<sourcesAtCut.length;i+=4) {
    const pages=await Promise.all(sourcesAtCut.slice(i,i+4).map(s=>project(tx,c,viewer,s)));
    for (const {id,label,pins,nextCursor} of pages) for (const map of maps) for (const frame of map.maps) {
      const here=pins.filter(p=>p.placeId ? p.placeId===(frame.placeId ?? frame.id) : frame.scale==="world_region");
      if (here.length || nextCursor) {
        (frame.pins ??=[]).push(...here);
        if (!map.layers?.some(l=>l.id===id)) (map.layers ??=[]).push({id,label,projection:true,...(nextCursor && {nextCursor})});
      }
    }
  }
}

// Bound views have already consumed their arrays. Keep private views and
// unprojected geometry out of auxiliary row payloads, including extension joins.
export function scrubSupplement(value:unknown) {
  if (!value || typeof value!=="object") return;
  for (const [key,child] of Object.entries(value)) {
    if (["visibleToEntityIds","lastKnownBy","tokens","pins"].includes(key) ||
      child && typeof child==="object" && ("lastKnownBy" in child || "visibleToEntityIds" in child && "x" in child))
      Reflect.deleteProperty(value,key);
    else if (Array.isArray(child)) {
      const kept=child.filter(v=>!v?.veilOpenOnly && (!v?.audiences || v.audiences.includes?.("pov_actor")) && (!v?.audience || v.audience==="pov_actor"));
      Reflect.set(value,key,kept);
      kept.forEach(scrubSupplement);
    } else scrubSupplement(child);
  }
}
