// CORE §3.3, API §§1, 4–5. Discovery grants a name. Current occupancy also
// requires a sightline or sound path from this seat at the same branch cut.
import { computeWeatherPortalPermeability, readBlueprintComponents } from "../../blueprints";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, json, lineage } from "../../kernel/cow/read";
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
export function visibleEntities(c:Context,h:Head,only?:string,kind?:EntityKind) {
  const {sql}=c,seat=c.viewer.seatId ?? "",open=c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open" && !seat;
  const name=open ? sql`e.canonical_name` : knownName(c,h,seat);
  return sql`select e.*,${name} as display_name from (${effective(sql,h.cut,kind ? {kind} : false,only)}) e
    ${open ? sql`` : sql`left join (${effective(sql,h.cut,false,seat)}) me on me.kind='person' and not me.deleted and me.state_seq<=${h.at}`}
    where not e.deleted ${open ? sql`` : sql`and e.state_seq<=${h.at} and (e.entity_id=${seat} or e.state_json#>>'{attributes,public}'='true'
      or e.state_json#>'{attributes,knownBySeatIds}' ? ${seat}
      or (e.kind='place' and (me.place_id=e.entity_id or me.state_json#>'{attributes,cellsSeen}' ? e.entity_id
        or e.state_json#>'{attributes,visitedBySeatIds}' ? ${seat})))
      and (e.kind<>'place' or me.place_id=e.entity_id or e.state_json#>>'{attributes,cellId}' is null
        or me.state_json#>'{attributes,cellsSeen}' ? (e.state_json#>>'{attributes,cellId}'))`}`;
}

export function knownPortals(c:Context,h:Head) {
  const {sql}=c,open=c.viewer.veilPolicy==="open";
  return sql`with latest as (select distinct on (portal_id) p.*
    from (${lineage(sql,h.cut)}) l join rpe_v5.rpe_portal p using(branch_id)
    where p.world_id=${c.w} and p.state_seq<=l.max_seq order by portal_id,l.ord desc,p.state_seq desc)
    ${open ? sql`` : sql`, known as (select entity_id from (${visibleEntities(c,h,undefined,"place")}) v)`}
    select portal_id,from_place_id,to_place_id,from_reality_id,to_reality_id,bidirectional,
      jsonb_build_object('traversal',${open ? sql`traversal_jsonb` : sql`traversal_jsonb-'keyEntityIds'-'requiredAuthorityGrant'`},
        'visual',visual_jsonb,'acoustic',jsonb_build_object('attenuationDb',attenuation_db)) permeability
    from latest where not deleted ${open ? sql`` : sql`and from_reality_id=${h.r} and to_reality_id=${h.r}
      and from_place_id in (select entity_id from known) and to_place_id in (select entity_id from known)`}`;
}

export function perceptible(zone:{visible:boolean;clarity:string}) {
  return zone.visible || zone.clarity!=="out_of_earshot";
}

export async function sensoryField(c:Context,h:Head,focus:Pose) {
  const {sql,runSync}=c,origin=focus.placeId,down=c.viewer.veilPolicy!=="open";
  if (!runSync) throw new Error("Sensory reads require the control plane.");
  const scopeAtFocus={...ref(c),realityId:h.r,asOfStateSeq:h.at,blueprintId:"weather"};
  type Path={reality_id:string;place_id:string;hops:number;passages:Parameters<typeof passage>[0][]};
  const [paths,[mount],floor]=await Promise.all([
    sql<Path[]>`with recursive portals as (${knownPortals(c,h)}), edges as (
      select from_reality_id a,from_place_id x,to_reality_id z,to_place_id y,permeability p,portal_id from portals
      union all select to_reality_id,to_place_id,from_reality_id,from_place_id,permeability,portal_id from portals where bidirectional),
    reach(reality_id,place_id,passages,hops) as (select ${h.r}::text,${origin}::text,'[]'::jsonb,0
      union all select z,y,passages||jsonb_build_array(jsonb_build_object('base',p,'id',portal_id,'from',x,'to',y)),hops+1 from reach join edges on a=reality_id and x=place_id
      where hops<2 and (z,y)<>(${h.r},${origin}))
    select * from reach order by hops,place_id,reality_id,passages limit 201`,
    sql`select enabled,granularity from (${blueprintRows(sql,h.cut,"mount",{blueprintId:"weather"})}) m
      where bundle_jsonb is not null limit 1`,
    getPlaceFloorPlan(sql,{...ref(c),placeId:origin,realityId:h.r,asOfStateSeq:h.at}),
  ]);
  type Base=SensoryInput["portals"][number];
  type Sky=Parameters<typeof computeWeatherPortalPermeability>[1] & {outdoorPortals:{portalId:string;basePermeability:Base}[]};
  const weather=new Map<string,Sky>();
  if (mount) {
    const entityIds=[...new Set(paths.slice(0,200).filter(p=>p.reality_id===h.r).map(p=>p.place_id))];
    for (const row of await readBlueprintComponents(sql,{...scopeAtFocus,entityIds,componentId:"weatherState"}))
      weather.set(row.entityId,row.data as Sky);
  }
  const active=mount?.enabled && mount.granularity!=="off";
  function passage({base,id,from,to}:{base:Base;id:string;from:string;to:string}) {
    const skies=[weather.get(from),weather.get(to)].filter((s):s is Sky=>!!s);
    const registered=skies.flatMap(s=>s.outdoorPortals).find(p=>p.portalId===id);
    const sky=skies.sort((a,b)=>b.ambientNoiseDb-a.ambientNoiseDb || a.visibilityMeters-b.visibilityMeters)[0];
    const dry=registered?.basePermeability ?? base;
    return active && sky ? computeWeatherPortalPermeability(dry,sky) : dry;
  }
  const walls=floor?.walls;
  const routes=paths.slice(0,200).map(p=>({realityId:p.reality_id,placeId:p.place_id,hops:p.hops,portals:p.passages.map(passage)}));
  function solve(point:Pose, portals:SensoryInput["portals"]) {
    const local=active && !portals.length ? weather.get(origin) : undefined;
    // The viewer's facing and ear-to-door posture determine what crosses a
    // doorway. Distinct rooms are separate semantic zones without coordinates.
    const observer=down && portals.length>0;
    const input:SensoryInput = { source:observer ? point : focus,listener:observer ? focus : point,portals,
      ...(observer && {zoneHops:portals.length}),ambientNoiseDb:local?.ambientNoiseDb,
      visibilityMeters:local?.visibilityMeters,voice:"normal_speech",...(walls && { walls }) };
    const result = Bun.isMainThread ? runSync!(solveSensoryEnvelope,input) : runSync!(solveActorSensoryEnvelope,input);
    return { ...result, visible:result.lineOfSight, sensoryClarity:result.clarity,
      clarity:result.clarity === "clear" || result.clarity === "muffled" ? result.clarity : "out_of_earshot" };
  }
  return {focus,routes,solve,walls,partial:paths.length>routes.length};
}

type Field=Awaited<ReturnType<typeof sensoryField>>;

function present({sql}:Context,h:Head) {
  return sql`k.state_json->>'presence' is distinct from 'away' and k.physical_parent#>>'{pose,realityId}'=${h.r}`;
}

// Query the kernel's acoustic radius and sightline cone at the winning row,
// before any count, keyset or listener budget. A silent crowd cannot change
// which page the caller sees. With no metric pair use the semantic zone.
export function observedRows(c:Context,h:Head,{focus,routes,solve,walls}:Field,placeId?:string) {
  const {sql}=c;
  const local=sql`k.place_id=${focus.placeId}`;
  const paths=routes.filter(p=>p.hops && p.realityId===h.r && (!placeId || p.placeId===placeId)).map(p=>{
    const zone=solve({realityId:h.r,placeId:p.placeId},p.portals);
    const ranges=p.portals.flatMap(({visual})=>visual.lineOfSightMaxM ?? []);
    return {room:p.placeId,semantic:perceptible(zone),radius:zone.acousticOverlay.muffledRadiusM,
      visible:zone.visible,sight:ranges.length ? Math.min(...ranges) : null,spread:zone.sightlineCone.spreadDeg};
  });
  if (!paths.length) return sql`(${present(c,h)} and ${local})`;
  const semantic=sql`k.place_id=any(${paths.filter(p=>p.semantic).map(p=>p.room)}::text[])`;
  if (!focus.posM) return sql`(${present(c,h)} and (${local} or ${semantic}))`;

  const {x,y,z}=focus.posM;
  const facing=((focus.facingDeg ?? 0)%360+540)%360-180;
  const cone=focus.facingDeg==null ? sql`true` : sql`abs(abs(degrees(atan2(d.y,d.x))-${facing}::float8)-180)>=180-a.spread/2`;
  // A wall obstructs a ray only when their interiors cross. Touching a
  // doorway endpoint or looking along a wall does not cross it (CORE §3.3).
  const clear=!walls?.length ? sql`true` : sql`not exists (
    select from jsonb_to_recordset(${json(sql,walls.map(w=>({ax:w.from.x-x,ay:w.from.y-y,bx:w.to.x-x,by:w.to.y-y})))})
      w(ax float8,ay float8,bx float8,by float8)
    where sign(d.x*ay-d.y*ax)*sign(d.x*by-d.y*bx)<0
      and sign(ax*by-ay*bx)*sign((bx-ax)*(d.y-ay)-(by-ay)*(d.x-ax))<0)`;
  const metric=sql`exists (select from jsonb_to_recordset(${json(sql,paths)})
      a(room text,radius float8,visible boolean,sight float8,spread float8)
    cross join lateral jsonb_to_record(k.physical_parent#>'{pose,posM}') p(x float8,y float8,z float8)
    cross join lateral (select p.x-${x}::float8 x,p.y-${y}::float8 y,p.z-${z}::float8 z) d
    cross join lateral (select sqrt(d.x*d.x+d.y*d.y+d.z*d.z) distance) m
    where a.room=k.place_id and ((a.radius>0 and m.distance<=a.radius)
      or (a.visible and (a.sight is null or m.distance<=a.sight) and ${cone} and ${clear})))`;
  const reachable=sql`k.place_id=any(${paths.map(p=>p.room)}::text[])`;
  return sql`(${present(c,h)} and (${local} or (${reachable}
    and case when k.physical_parent->'pose' ? 'posM' then ${metric} else ${semantic} end)))`;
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
