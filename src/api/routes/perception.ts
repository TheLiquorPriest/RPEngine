// CORE §3.3, API §§1, 4–5. Discovery grants a name. Current occupancy also
// requires a sightline or sound path from this seat at the same branch cut.
import { declarationsAt } from "../../blueprints/sdk/store";
import { briefSlots } from "../../blueprints/sdk/schema";
import { computeWeatherPortalPermeability } from "../../blueprints";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, lineage } from "../../kernel/cow/read";
import { getPlaceFloorPlan, solveActorSensoryEnvelope, solveSensoryEnvelope, type SensoryInput } from "../../kernel/spatial";
import type { EntityKind, Pose } from "../../kernel/types";
import { pov } from "../server/blueprint";
import { ref, type Context, type Head } from "../server/wire";

export function knownName({sql}:Context,h:Head,seat:string) {
  return sql`coalesce((
    select a->>'alias' from jsonb_array_elements(e.state_json->'aliases') with ordinality u(a,i)
    where (a->>'knownByScope'='public' or (a->>'knownByScope'<>'collective' and a->'knownBySeatIds' ? ${seat}))
      and coalesce((a->>'validFromClockMs')::float8,'-Infinity')<=${h.clock}
      and coalesce((a->>'validUntilClockMs')::float8,'Infinity')>${h.clock}
    order by coalesce(a->'knownBySeatIds' ? ${seat},false) desc,i limit 1), e.canonical_name)`;
}
export async function playContext(c:Context,h:Head):Promise<Context> {
  if (c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open" && !c.viewer.seatId) return c;
  const seatId=(await pov(c,h.cut))?.replace(/^(character|ensemble|understudy):/,"");
  return {...c,viewer:{...c.viewer,seatId,veilPolicy:"down"}};
}
// Internal relation only. Routes project individual public fields at the boundary.
export function visibleEntities(c:Context,h:Head,only?:string,kind?:EntityKind,realities?:string[]) {
  const {sql}=c,seat=c.viewer.seatId ?? "",open=c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open" && !seat;
  const name=open ? sql`e.canonical_name` : knownName(c,h,seat);
  return sql`select e.*,${name} as display_name from (${effective(sql,h.cut,realities ? true : kind ? {kind} : false,only)}) e
    ${open ? sql`` : sql`left join (${effective(sql,h.cut,!!realities,seat)}) me on me.reality_id=e.reality_id
      and me.kind='person' and not me.deleted and me.state_seq<=${h.at}`}
    where not e.deleted ${realities ? sql`and e.reality_id=any(${realities}::text[]) ${kind ? sql`and e.kind=${kind}` : sql``}` : sql``}
    ${open ? sql`` : sql`and e.state_seq<=${h.at} and (e.entity_id=${seat} or e.state_json#>>'{attributes,concealed}' is distinct from 'true'
      or e.state_json#>'{attributes,visibleToEntityIds}' ? ${seat} or e.state_json#>'{attributes,knownBySeatIds}' ? ${seat})
      and (e.entity_id=${seat} or e.state_json#>'{attributes,visibleToEntityIds}' ? ${seat} or e.state_json#>>'{attributes,public}'='true'
      or e.state_json#>'{attributes,knownBySeatIds}' ? ${seat}
      or (e.kind='place' and (me.place_id=e.entity_id or me.state_json#>'{attributes,cellsSeen}' ? e.entity_id
        or e.state_json#>'{attributes,visitedBySeatIds}' ? ${seat})))
      and (e.kind<>'place' or me.place_id=e.entity_id or e.state_json#>>'{attributes,cellId}' is null
        or me.state_json#>'{attributes,cellsSeen}' ? (e.state_json#>>'{attributes,cellId}'))`}`;
}

export function knownPortals(c:Context,h:Head,acrossRealities=false) {
  const {sql}=c,open=c.viewer.veilPolicy==="open";
  // API §14.2. A place ID alone cannot prove discovery in another reality.
  // Only the reality drawer spans visited worlds. Sensory reads stay local.
  const visited=acrossRealities && h.seen.length>1 ? h.seen.map(r=>r.realityId) : undefined;
  return sql`with latest as (select distinct on (portal_id) p.*
    from (${lineage(sql,h.cut)}) l join rpe_v5.rpe_portal p using(branch_id)
    where p.world_id=${c.w} and p.state_seq<=l.max_seq order by portal_id,l.ord desc,p.state_seq desc)
    ${open ? sql`` : sql`, known as (select reality_id,entity_id from (${visibleEntities(c,h,undefined,"place",visited)}) v)`}
    select portal_id,from_place_id,to_place_id,from_reality_id,to_reality_id,bidirectional,
      jsonb_build_object('traversal',${open ? sql`traversal_jsonb` : sql`traversal_jsonb-'keyEntityIds'-'requiredAuthorityGrant'-'visibleToEntityIds'-'concealed'`},
        'visual',visual_jsonb,'acoustic',jsonb_build_object('attenuationDb',attenuation_db)) permeability
    from latest where not deleted ${open ? sql`` : sql`and (traversal_jsonb->>'concealed' is distinct from 'true'
      ${acrossRealities ? sql`` : sql`or traversal_jsonb->'visibleToEntityIds' ? ${c.viewer.seatId ?? ""}`})
      and (from_reality_id,from_place_id) in (select reality_id,entity_id from known)
      and (to_reality_id,to_place_id) in (select reality_id,entity_id from known)`}`;
}

export function perceptible(zone:{visible:boolean;clarity:string}) {
  return zone.visible || zone.clarity!=="out_of_earshot";
}

// A portal connects places, not their floor-plan coordinate systems (CORE §3.3).
function portalPose({realityId,placeId,posture}:Pose):Pose {
  return {realityId,placeId,posture};
}

export async function sensoryField(c:Context,h:Head,focus:Pose) {
  const {sql,runSync}=c,origin=focus.placeId,down=c.viewer.veilPolicy!=="open";
  if (!runSync) throw new Error("Sensory reads require the control plane.");
  type Path={reality_id:string;place_id:string;hops:number;passages:Parameters<typeof passage>[0][]};
  const [paths,mounts,floor]=await Promise.all([
    sql<Path[]>`with recursive portals as (${knownPortals(c,h)}), edges as (
      select from_reality_id a,from_place_id x,to_reality_id z,to_place_id y,permeability p,portal_id from portals
      union all select to_reality_id,to_place_id,from_reality_id,from_place_id,permeability,portal_id from portals where bidirectional),
    reach(reality_id,place_id,passages,hops) as (select ${h.r}::text,${origin}::text,'[]'::jsonb,0
      union all select z,y,passages||jsonb_build_array(jsonb_build_object('base',p,'id',portal_id,'from',x,'to',y)),hops+1 from reach join edges on a=reality_id and x=place_id
      where hops<2 and (z,y)<>(${h.r},${origin}))
    select * from reach order by hops,place_id,reality_id,passages limit 201`,
    declarationsAt(sql,h.cut),
    getPlaceFloorPlan(sql,{...ref(c),placeId:origin,realityId:h.r,asOfStateSeq:h.at}),
  ]);
  type Base=SensoryInput["portals"][number];
  type Sky=Parameters<typeof computeWeatherPortalPermeability>[1] & {outdoorPortals:{portalId:string;basePermeability:Base}[]};
  const weather=new Map<string,Sky>();
  const places=[...new Set(paths.slice(0,200).filter(p=>p.reality_id===h.r).map(p=>p.place_id))];
  for (const m of mounts) for (const p of m.v54?.actorBriefProjectors ?? []) {
    if (p.slot!==briefSlots.weather || p.matchMode!=="place") continue;
    const rows=await sql`select place_id,data_jsonb from (${blueprintRows(sql,h.cut,"record",
      {blueprintId:m.blueprintId,componentId:p.tableId})}) sky where place_id=any(${places}::text[])
      ${p.includeStatuses ? sql`and status_key=any(${p.includeStatuses}::text[])` : sql``}
      ${p.excludeStatuses ? sql`and coalesce(status_key,'')<>all(${p.excludeStatuses}::text[])` : sql``}
      order by place_id,record_id limit 201`;
    if (rows.length>200) throw new RangeError("Too many local sky records");
    for (const row of rows) if (Number.isFinite(row.data_jsonb.ambientNoiseDb) && Number.isFinite(row.data_jsonb.visibilityMeters))
      weather.set(row.place_id,row.data_jsonb);
  }
  const active=weather.size>0;
  function passage({base,id,from,to}:{base:Base;id:string;from:string;to:string}) {
    const skies=[weather.get(from),weather.get(to)].filter((s):s is Sky=>!!s);
    const registered=skies.flatMap(s=>s.outdoorPortals ?? []).find(p=>p.portalId===id);
    const sky=skies.sort((a,b)=>b.ambientNoiseDb-a.ambientNoiseDb || a.visibilityMeters-b.visibilityMeters)[0];
    const dry=registered?.basePermeability ?? base;
    return active && sky ? computeWeatherPortalPermeability(dry,sky) : dry;
  }
  const walls=floor?.walls;
  const routes=paths.slice(0,200).map(p=>({realityId:p.reality_id,placeId:p.place_id,hops:p.hops,portals:p.passages.map(passage)}));
  function solve(point:Pose, portals:SensoryInput["portals"]) {
    const across=portals.length>0;
    const local=active && !across ? weather.get(origin) : undefined;
    // Under Veil DOWN the viewer listens through the door, including ear-to-door posture.
    const input:SensoryInput = { portals,voice:"normal_speech",
      ...(across ? { source:portalPose(down ? point : focus),listener:portalPose(down ? focus : point),zoneHops:portals.length }
        : { source:focus,listener:point,walls,ambientNoiseDb:local?.ambientNoiseDb,visibilityMeters:local?.visibilityMeters }) };
    const result = Bun.isMainThread ? runSync!(solveSensoryEnvelope,input) : runSync!(solveActorSensoryEnvelope,input);
    return { ...result, visible:result.lineOfSight, sensoryClarity:result.clarity,
      clarity:result.clarity === "clear" || result.clarity === "muffled" ? result.clarity : "out_of_earshot" };
  }
  return {focus,routes,solve,partial:paths.length>routes.length};
}

type Field=Awaited<ReturnType<typeof sensoryField>>;

function present({sql}:Context,h:Head) {
  return sql`k.state_json->>'presence' is distinct from 'away' and k.physical_parent#>>'{pose,realityId}'=${h.r}`;
}

// Resolve each cross-room path before counting or paging. All occupants of
// a remote room share the same portal result, regardless of their local pose.
export function observedRows(c:Context,h:Head,{focus,routes,solve}:Field,placeId?:string) {
  const {sql}=c;
  const local=sql`k.place_id=${focus.placeId}`;
  const rooms=new Set<string>();
  for (const p of routes) {
    if (!p.hops || p.realityId!==h.r || (placeId && p.placeId!==placeId) || rooms.has(p.placeId)) continue;
    if (perceptible(solve({realityId:h.r,placeId:p.placeId},p.portals))) rooms.add(p.placeId);
  }
  if (!rooms.size) return sql`(${present(c,h)} and ${local})`;
  const semantic=sql`k.place_id=any(${[...rooms]}::text[])`;
  return sql`(${present(c,h)} and (${local} or ${semantic}))`;
}

export async function liveOccupancy(c:Context,h:Head,placeId?:string) {
  const {sql,viewer}=c;
  if (viewer.veilPolicy==="open") return {predicate:sql`true`};
  if (!viewer.seatId) return {predicate:sql`false`};
  const [me]=await sql<{pose:Pose}[]>`select physical_parent->'pose' as pose from (${effective(sql,h.cut,false,viewer.seatId)}) k
    where not deleted and kind='person' and state_seq<=${h.at} and parent_mode='at_place' and ${present(c,h)} limit 1`;
  if (!me) return {predicate:sql`false`};
  const focus=me.pose;
  if (placeId===focus.placeId) return {predicate:sql`(${present(c,h)} and k.place_id=${placeId})`};
  return {predicate:observedRows(c,h,await sensoryField(c,h,focus),placeId)};
}
