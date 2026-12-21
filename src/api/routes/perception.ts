// CORE §3.3, API §§1, 4–5. Discovery grants a name. Current occupancy also
// requires a sightline or sound path from this seat at the same branch cut.
import { computeWeatherPortalPermeability, readBlueprintComponents } from "../../blueprints";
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

// A portal connects places, not their floor-plan coordinate systems (CORE §3.3).
function portalPose({realityId,placeId,posture}:Pose):Pose {
  return {realityId,placeId,posture};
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
