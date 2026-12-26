// CORE §§3.3, 9.3 #6 and UX §4. The grid is a projection of the metric
// position. Route costs use time multipliers for terrain and weather.
import { arr, bool, int, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { MAP_BACKINGS, MAP_SCALES, mapGeometry, mapGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { portalPermeabilitySchema } from "../../../kernel/types";
import { defineBlueprint, defineBlueprintTable, text, type BlueprintBundle, type BlueprintViewSpecTemplate } from "../../sdk/schema";
import { ParcelMapSchema, SpatialGeometryModeSchema as geometryMode } from "../../viewspec";
import { companion, workspaceAudiences, details, fieldsFor, kernelReads, ledger, pageSource, parentRef, person, place, placeRef, record, rules, steward, verb } from "../sheets/authoring";

const gridScaleMeters = oneOf([0.74, 1, 1.5]);
const terrainKind = oneOf(["road", "cobble", "mud", "forest", "mountain", "interior"]);
const lightingLevel = oneOf(["bright", "dim", "dark"]);
const pace = oneOf(["cautious", "normal", "forced"]);
const positive = num({ exclusiveMinimum: 0 });
const distance = num({ minimum: 0 });
const point = obj({ x: num(), y: num(), z: num() });
const grid = obj({ gridScaleMeters, terrainKind, lightingLevel, baseSpeedKph: positive, reachMeters: distance });
const way = oneOf(["walk","road","offroad","water","air"]);
const stops = { fromPlaceId: text, toPlaceId: text };
const leg = obj({ ...stops, distanceKm: positive, terrainKind, way: opt(way), permeability: opt(portalPermeabilitySchema),
  cost: opt(distance), anchorZone: opt(text), landing: opt(point), daylightMultiplier: opt(positive), weatherMultiplier: opt(positive) });
const location = { actorEntityId: text, placeId: text, geometryMode };
const ref = { field: "actorEntityId", targetKind: "entity", onDelete: "cascade" } as const;
const journey = obj({ ...location, ...stops, routeId: text, label: text, traveler: text, way, pace, status: text,
  path: arr(text), distanceKm: distance, estimatedHours: distance, totalCost: distance, sightlineMeters: distance,
  progress: int(), remainingKm: distance, remainingHours: distance, nextStop: text, map: ParcelMapSchema });
const stop = obj({ ...location, routeId: text, ordinal: int(), label: text, status: text, distanceKm: distance, hours: distance,
  way, cost: distance, anchorZone: text, landing: opt(point) });
const stance = oneOf(["standing","crouched","prone","kneeling","mounted"]);
const hex = { q: opt(int()), r: opt(int()) };
const position = obj({ ...location, ...hex, label: text, stance, gridScaleMeters, reachMeters: distance, reachCells: int(),
  lightingLevel, sightlineMeters: distance, snappedPosM: opt(point), opportunityBounds: opt(obj({ min: point, max: point })),
  lastDistance: opt(distance) });
const plan = verb("planRoute","Plan a route","Find the quickest open route and estimate travel time and cost.","gm_steward",
  obj({ actorEntityId: text, ...stops, geometryMode, name: opt(text), way: opt(way), pace: opt(pace), distanceKm: opt(positive),
    legs: opt(arr(leg,{ minItems: 1 })), cost: opt(distance), weatherMultiplier: opt(positive), daylightMultiplier: opt(positive),
    terrainKind: opt(terrainKind), lightingLevel: opt(lightingLevel), baseSpeedKph: opt(positive), loadSpeedMultiplier: opt(positive),
    gridScaleMeters: opt(gridScaleMeters), landing: opt(point), anchorZone: opt(text) }), journey,"planRoute");
const advance = verb("advanceJourney","Reach the next stop","Move the traveler to the next waypoint.","gm_steward",
  obj({ routeId: text, actorEntityId: text }), journey,"advanceJourney");
const set = verb("setTacticalStance","Set stance","Project reach, light and posture at the current position.","gm_steward",
  obj({ actorEntityId: text, geometryMode, stance, ...hex, gridScaleMeters: opt(gridScaleMeters), reachMeters: opt(distance),
    lightingLevel: opt(lightingLevel) }),position,"setTacticalStance");
const resolve = verb("resolveEncounterDistance","Measure separation","Compare visibility and reach between two positions.",
  "gm_steward",obj({ actorEntityId: text, targetEntityId: text, routeId: opt(text) }),
  obj({ distanceMeters: distance, inReach: bool(), visible: bool(), geometryMode }),"resolveEncounterDistance");
const modes = ["metric_grid","hex_grid","node_route_map"] as const;
const geometry = { kind: "entity" as const, key: "geometryMode", label: "Map", required: true,
  options: modes.map((id,i)=>({ id, label: ["Floor plan","Hexes","Route map"][i] })) };
const actor = person("actorEntityId","Traveler"), route = record("routeId","Route","travel-tactics:routes");
const controls = [
  fieldsFor(plan,[actor,place("fromPlaceId","From"),place("toPlaceId","Destination"),geometry,
    { key: "name", kind: "text", label: "Route name" },
    { key: "pace", kind: "enum", label: "Pace", options: ["cautious","normal","forced"] },
    { key: "terrainKind", kind: "enum", label: "Terrain", options: ["road","cobble","mud","forest","mountain","interior"] },
    { key: "lightingLevel", kind: "enum", label: "Light", options: ["bright","dim","dark"] },
    { key: "way", kind: "enum", label: "Travel by", options: ["walk","road","offroad","water","air"] },
    { key: "distanceKm", kind: "number", label: "Distance in kilometers", required: true, min: 0 },
    { key: "baseSpeedKph", kind: "number", label: "Kilometers per hour", min: 0 },
    { key: "cost", kind: "number", label: "Travel cost", min: 0 },
    { key: "weatherMultiplier", kind: "number", label: "Weather time multiplier", min: 0 },
    { key: "daylightMultiplier", kind: "number", label: "Daylight time multiplier", min: 0 }]),
  fieldsFor(advance,[actor,route]),
  fieldsFor(set,[actor,geometry,{ key: "stance", label: "Stance", kind: "enum", required: true,
    options: ["standing","crouched","prone","kneeling","mounted"] },
    { key: "gridScaleMeters", label: "Meters per space", kind: "number" },
    { key: "reachMeters", label: "Reach in meters", kind: "number", min: 0 },
    { key: "q", label: "Hex column", kind: "number", step: 1 },{ key: "r", label: "Hex row", kind: "number", step: 1 },
    { key: "lightingLevel", label: "Light", kind: "enum", options: ["bright","dim","dark"] }]),
  fieldsFor(resolve,[actor,person("targetEntityId","Other character"),{ ...route, required: false }]),
];
const mapFields = ["geometryMode","parcels","routes","gridMeta","hexMeta","tokens","lenses","portals","focusOverlay"];
function panel(hostSlot: BlueprintViewSpecTemplate["hostSlot"],specId: string): BlueprintViewSpecTemplate {
  const workspace = hostSlot==="world.systems.workspace", pov = hostSlot==="play.pov.folio";
  return { hostSlot, specId, ...companion, title: pov ? "My journey" : "Travel and tactics", audiences: workspace ? workspaceAudiences : pov ? ["pov_actor"] : steward,
    workspace: { archetype: "spatial_overlay", geometryMode: "node_route_map", query: "routes", detailQuery: "waypoints" },
    queries: { routes: { tableId: "routes", sortBy: "sortText", limit: 10,
      ...(pov && { filters: { ownerEntityId: "$selectedId" } }) },
      waypoints: { tableId: "waypoints", sortBy: "sortNum", filters: { parentRecordId: "$selectedId", statusKey: "ahead" } } },
    $bind: { ...Object.fromEntries(mapFields.map(key=>["ParcelMap."+key,"routes.map."+key])),
      "Next stop": "routes.nextStop", "Hours left": "routes.remainingHours", "Visibility in meters": "routes.sightlineMeters" },
    nodes: [{ type: "ParcelMap", geometryMode: "node_route_map", hexMeta: { radius: 1, orientation: "pointy" }, routes: [],
      gridMeta: { width: 16, height: 6, scaleMeters: 1 },
      parcels: [{ id: "origin", label: "Choose a route", x: 1, y: 1, width: 14, height: 4, anchorZone: "Start" }],
      portals: [], tokens: [], lenses: [] },details("Next stop","Hours left","Visibility in meters"),
      ledger({ label: "Route", traveler: "Traveler", status: "Progress", remainingKm: "Kilometers left", totalCost: "Cost" },
        "No journeys planned","Choose a traveler and a destination to estimate a route."),...(workspace ? controls : [])] };
}
const indexMap = { ownerEntityId: "actorEntityId", placeId: "placeId", statusKey: "status", sortText: "label" };
const mapContext = {
  scale:oneOf(MAP_SCALES),backing:oneOf(MAP_BACKINGS),imageAssetId:opt(text),metersPerPixel:opt(positive),
  tileSourceId:opt(text),
};
const mapAnchor = {actorEntityId:text,placeId:text,lastKnownTurn:int({minimum:0}),...mapContext};
const waypoint = obj({x:num(),y:num(),z:opt(num())});
const pinFields = {...mapContext,placeId:text,label:text,point:opt(waypoint),geometry:opt(mapGeometry)};
const pin = obj({...mapAnchor,pinId:text,label:text,point:opt(waypoint),geometry:opt(mapGeometry),note:opt(text)});
const fog = obj({...mapAnchor,anchorZone:opt(text),observedPosition:opt(point),geometry:opt(mapGeometry)});
const preferences = obj({actorEntityId:text,way:opt(way),hiddenLayers:arr(text,{uniqueItems:true})});
export const travelTacticsV53Meta: PackV53Meta = {
  workspaceAppId: "atlas-maps", suiteId: "spatial_world",
  verbAuthority: {
    drop_waypoint: { authorityTargets: [{ arg: "actorId" }] },
    measure_route_eta: { readOnlyInspection: true, authorityTargets: [{ arg: "routeId", tableId: "routes" }] },
    annotate_known_place: { authorityTargets: [{ arg: "pinId", tableId: "map_pins" }] },
    toggle_overlay_layer: { authorityTargets: [{ arg: "actorId" }] },
    set_active_travel_mode: { authorityTargets: [{ arg: "actorId" }] },
  },
  epistemicLenses: ["witnessed_only", "last_known_turn"], povAuthorityGrants: [],
  hostEngines: ["MapCanvas"],
  artifactContracts: [],
  mapOverlayProjections: [
    {layerId:"waypoints",label:"My pins",tableId:"map_pins",geometryField:"geometry",placeRefField:"placeId",fogPolicy:"witnessed_only"},
    {layerId:"fog",label:"Last seen",tableId:"fog_snapshots",geometryField:"geometry",placeRefField:"placeId",fogPolicy:"last_known_turn"},
  ],
  pressureEmitters: [],
};
export { travelTacticsV53Meta as v53Meta };

export const travelTacticsBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("travel-tactics","Travel and tactics","Travel time, visibility and reach on three kinds of map."), semver: "2.1.0",
  components: [{ componentId: "tacticalGrid", schema: grid }],
  tables: [
    defineBlueprintTable({tableId:"map_pins",schema:pin,uniqueBy:"pinId",refs:[ref,placeRef],
      indexMap:{ownerEntityId:"actorEntityId",placeId:"placeId",statusKey:"scale",sortText:"label",sortNum:"lastKnownTurn"}}),
    defineBlueprintTable({tableId:"fog_snapshots",schema:fog,uniqueBy:["actorEntityId","placeId","scale","backing"],
      refs:[ref,placeRef],indexMap:{ownerEntityId:"actorEntityId",placeId:"placeId",statusKey:"scale",sortNum:"lastKnownTurn"}}),
    defineBlueprintTable({tableId:"map_preferences",schema:preferences,uniqueBy:"actorEntityId",refs:[ref],
      indexMap:{ownerEntityId:"actorEntityId",statusKey:"way"}}),
    defineBlueprintTable({ tableId: "routes", schema: journey, indexMap: { ...indexMap, targetEntityId: "toPlaceId" },
      refs: [ref,placeRef,{ ...placeRef,field: "fromPlaceId" },{ ...placeRef,field: "toPlaceId" }],
      omnibarIndex: { label: "label", subtitle: "traveler" } }),
    defineBlueprintTable({ tableId: "waypoints", schema: stop, indexMap: { ...indexMap, parentRecordId: "routeId", sortNum: "ordinal" },
      refs: [ref,placeRef,parentRef("routeId","routes")],uniqueBy: ["routeId","ordinal"],omnibarIndex: { label: "label" } }),
    defineBlueprintTable({ tableId: "tactical_positions", schema: position, indexMap: { ...indexMap, statusKey: "stance" },
      refs: [ref,placeRef], uniqueBy: "actorEntityId", omnibarIndex: { label: "label", subtitle: "stance" } }),
  ],
  verbs: [plan,advance,set,resolve,
    povVerb("drop_waypoint","Drop a waypoint","Mark a place on a map you know.",pinFields,pin),
    povVerb("measure_route_eta","Estimate arrival","Measure the time left on one of your journeys.",{routeId:text},
      obj({remainingKm:distance,remainingHours:distance,arrivalClockMs:num()})),
    povVerb("annotate_known_place","Add a map note","Write a note on one of your pins.",{pinId:text,note:text},pin),
    povVerb("toggle_overlay_layer","Show or hide a layer","Change the layers on your map.",
      {layerId:text,visible:bool()},preferences),
    povVerb("set_active_travel_mode","Choose how to travel","Set your usual travel mode for new journeys.",{way},preferences),
  ],
  viewSpecs: [panel("world.systems.workspace","journeys"),panel("world.atlas.lens","route"),panel("play.pov.folio","estimate")],
  evolveState: 'row => ["map_pins","fog_snapshots"].includes(input.tableId) ? pinGeometry(row) : row',
  guestSource: kernelReads + pageSource + mapGuestHelper + `
function pinGeometry(row) {
  const readers=[row.actorEntityId];
  const geometry=mapPoint(row.geometry ?? row.point ?? row.observedPosition,row.label ?? row.anchorZone ?? "Last seen",
    {entityId:row.placeId,visibleToEntityIds:readers,lastKnownBy:readers});
  return {...row,geometry};
}
const sight = light => ({bright:120,dim:30,dark:0})[light];
async function traveler(id) {
  const actor = await requireEntity(id,"person");
  if (!actor.aliveOrIntact || actor.presence==="away" || !actor.physicalParent?.pose) throw Error("Choose a traveler on the map.");
  return actor;
}
async function drop_waypoint({actorId,placeId,label,point,geometry,...context}) {
  if (point && geometry) throw Error("Choose one location for the pin.");
  const {scale,backing,imageAssetId,metersPerPixel,tileSourceId}=context;
  if ((backing==="illustrated_underlay")!==!!imageAssetId || !!imageAssetId!==!!metersPerPixel ||
      (backing==="geographic_tiles")!==!!tileSourceId)
    throw Error("Check the map source and image scale.");
  const pose=(await traveler(actorId)).physicalParent.pose;
  const id=keyFor(actorId,placeId,scale,backing);
  let sighting=(await bp.get("fog_snapshots",id))?.data;
  if (pose.placeId===placeId) {
    sighting=pinGeometry({...context,actorEntityId:actorId,placeId,lastKnownTurn:snapshot.asOfTurnSeq,
      anchorZone:pose.anchorZone,observedPosition:pose.posM});
    await bp.put("fog_snapshots",id,sighting);
  }
  if (sighting?.actorEntityId!==actorId || sighting.placeId!==placeId ||
      sighting.imageAssetId!==imageAssetId || sighting.tileSourceId!==tileSourceId)
    throw Error("Mark a place you have seen on this map.");
  const pinId=keyFor(actorId,snapshot.asOfStateSeq+1,Math.random());
  const position=geometry ? {x:geometry.x,y:geometry.y} : point ?? sighting.observedPosition;
  const output=pinGeometry({...context,pinId,placeId,label,point:position,geometry,actorEntityId:actorId,
    lastKnownTurn:sighting.lastKnownTurn});
  await bp.put("map_pins",pinId,output);
  return {output,wordedSummary:"Marked "+label};
}
async function annotate_known_place({actorId,pinId,note}) {
  const pin=(await bp.get("map_pins",pinId))?.data;
  if (pin?.actorEntityId!==actorId) throw Error("Choose a pin on your map.");
  const output=pinGeometry({...pin,note});
  await bp.put("map_pins",pinId,output);
  return {output,wordedSummary:"Updated "+pin.label};
}
async function measure_route_eta({actorId,routeId}) {
  const route=(await bp.get("routes",routeId))?.data;
  if (route?.actorEntityId!==actorId) throw Error("Choose one of your journeys.");
  const {remainingKm,remainingHours}=route;
  const arrivalClockMs=clockMs+Math.round(remainingHours*3600000);
  if (!Number.isSafeInteger(arrivalClockMs)) throw Error("Check the journey time.");
  return {output:{remainingKm,remainingHours,arrivalClockMs},wordedSummary:remainingHours.toFixed(2)+" hours left"};
}
async function preferencesFor(actorId) {
  const old=(await bp.get("map_preferences",actorId))?.data;
  if (old && old.actorEntityId!==actorId) throw Error("Choose your own map.");
  return old ?? {actorEntityId:actorId,hiddenLayers:[]};
}
async function toggle_overlay_layer({actorId,layerId,visible}) {
  const old=await preferencesFor(actorId);
  const hidden=new Set(old.hiddenLayers);
  if (visible) hidden.delete(layerId); else hidden.add(layerId);
  const output={...old,hiddenLayers:[...hidden]};
  await bp.put("map_preferences",actorId,output);
  return {output,wordedSummary:visible ? "Showed map layer" : "Hid map layer"};
}
async function set_active_travel_mode({actorId,way}) {
  const output={...await preferencesFor(actorId),way};
  await bp.put("map_preferences",actorId,output);
  return {output,wordedSummary:"Travel mode · "+way};
}
function fastest(width,defaultWay) {
  const {fromPlaceId,toPlaceId,distanceKm,legs} = args;
  if (fromPlaceId===toPlaceId || !!distanceKm===!!legs) throw Error("Choose distinct stops and a distance or network.");
  const terrain = {road:1,cobble:1.2,mud:2,forest:1.6,mountain:2.5,interior:1};
  const pace = {cautious:0.75,normal:1,forced:1.25}[args.pace ?? "normal"];
  const outgoing = new Map();
  for (const edge of legs ?? [args]) {
    const gate = edge.permeability?.traversal;
    if (gate && (gate.state!=="open" || (gate.clearanceM ?? Infinity)<width)) continue;
    const way = edge.way ?? args.way ?? defaultWay ?? "walk";
    const speed = (args.baseSpeedKph ?? {walk:5,road:50,offroad:15,water:20,air:400}[way])*pace*(args.loadSpeedMultiplier ?? 1);
    const hours = edge.distanceKm*terrain[edge.terrainKind ?? args.terrainKind ?? "road"]*
      (edge.weatherMultiplier ?? args.weatherMultiplier ?? 1)*(edge.daylightMultiplier ?? args.daylightMultiplier ?? 1)/speed;
    if (!outgoing.has(edge.fromPlaceId)) outgoing.set(edge.fromPlaceId,[]);
    outgoing.get(edge.fromPlaceId).push({...edge,way,hours});
  }
  const best = new Map([[fromPlaceId,{hours:0}]]), pending = new Set([fromPlaceId]);
  while (pending.size) {
    let at;
    for (const id of pending) if (!at || best.get(id).hours<best.get(at).hours) at=id;
    if (at===toPlaceId) break;
    pending.delete(at);
    for (const edge of outgoing.get(at) ?? []) {
      const hours = best.get(at).hours+edge.hours;
      if (hours>=(best.get(edge.toPlaceId)?.hours ?? Infinity)) continue;
      best.set(edge.toPlaceId,{hours,edge});
      pending.add(edge.toPlaceId);
    }
  }
  if (!best.has(toPlaceId)) throw Error("No open route.");
  const path = [];
  for (let at=toPlaceId;at!==fromPlaceId;) {
    const {edge} = best.get(at);
    path.push(edge);
    at=edge.fromPlaceId;
  }
  return path.reverse();
}
function token(actor,parcel) {
  return {id:actor.entityId,label:actor.canonicalName,parcelId:parcel.id,anchorZone:parcel.anchorZone,x:parcel.x+parcel.width/2,y:parcel.y+parcel.height-1};
}
async function planRoute() {
  const {actorEntityId,geometryMode,fromPlaceId,toPlaceId} = args;
  const actor = await traveler(actorEntityId), pose = actor.physicalParent.pose;
  if (pose.placeId!==fromPlaceId) throw Error("Start at the current place.");
  const edges = fastest(pose.footprintM?.w ?? 0,(await preferencesFor(actorEntityId)).way);
  const routeId = keyFor(actorEntityId,snapshot.asOfStateSeq+1), path = [fromPlaceId,...edges.map(e=>e.toPlaceId)];
  if (await bp.get("routes",routeId)) throw Error("This traveler already planned a route in this action.");
  const parcels = [], routes = [], stops = [], portals = [];
  const hex = geometryMode==="hex_grid", metric = geometryMode==="metric_grid", radius=5;
  const gridMeta={width:path.length*(hex ? 12 : 18),height:hex ? 14 : metric ? 8 : 16,scaleMeters:args.gridScaleMeters ?? 1};
  let distanceKm=0, estimatedHours=0, totalCost=0, sightlineMeters=sight(args.lightingLevel ?? "bright");
  for (const [i,id] of path.entries()) {
    const label = (await requireEntity(id,"place")).canonicalName;
    const edge = edges[i-1], anchorZone = edge?.anchorZone ?? (i ? "entrance" : pose.anchorZone ?? "Start");
    const q = i-Math.floor(path.length/2), r=0;
    const x = hex ? gridMeta.width/2+(Math.sqrt(3)*q-1)*radius : 2+i*18;
    const y = hex ? gridMeta.height/2-radius : 1+(metric ? 0 : i%2*8);
    const visual = edge?.permeability?.visual;
    if (visual) sightlineMeters = Math.min(sightlineMeters,visual.ambientLux===0 || ["opaque","obscured"].includes(visual.state) ?
      0 : visual.lineOfSightMaxM ?? Infinity);
    parcels.push({id,label,x,y,width:hex ? 2*radius : 14,height:hex ? 2*radius : 6,q,r,anchorZone,
      metrics:{distance:distanceKm+(edge?.distanceKm ?? 0),sight:sightlineMeters,travel:Math.round(60*(estimatedHours+(edge?.hours ?? 0)))}});
    if (!i) continue;
    if (metric && edge.permeability) portals.push({id:"gate"+i,label,from:edge.fromPlaceId,to:id,x:x-2,y:y+3,
      traversal:edge.permeability.traversal.state,visual:visual.state,attenuationDb:edge.permeability.acoustic.attenuationDb});
    const cost = edge.cost ?? 0;
    distanceKm+=edge.distanceKm; estimatedHours+=edge.hours; totalCost+=cost;
    routes.push({from:edge.fromPlaceId,to:id,label:edge.way,weight:edge.distanceKm});
    stops.push({routeId,ordinal:i,placeId:id,actorEntityId,geometryMode,label,status:"ahead",anchorZone,
      distanceKm:edge.distanceKm,hours:edge.hours,cost,way:edge.way,landing:edge.landing});
  }
  const map = {type:"ParcelMap",geometryMode,hexMeta:{radius,orientation:"pointy"},routes,parcels,
    gridMeta,portals,tokens:[token(actor,parcels[0])],
    lenses:[{id:"distance",label:"Kilometers from start",metricKey:"distance"},
      {id:"time",label:"Minutes from start",metricKey:"travel"},{id:"sight",label:"Visibility in meters",metricKey:"sight"}]};
  if (metric && sightlineMeters>0) {
    const radiusAt = threshold => Math.round(10**((62-threshold)/20)*10)/10;
    map.focusOverlay={tokenId:actorEntityId,clearMeters:radiusAt(38),muffledMeters:radiusAt(24),sightMeters:sightlineMeters};
  }
  const label = args.name ?? parcels[0].label+" to "+parcels.at(-1).label;
  const output = {routeId,actorEntityId,traveler:actor.canonicalName,placeId:fromPlaceId,geometryMode,fromPlaceId,toPlaceId,
    label,status:"Planned",path,distanceKm,estimatedHours,totalCost,sightlineMeters,progress:0,remainingKm:distanceKm,
    remainingHours:estimatedHours,nextStop:stops[0].label,way:stops[0].way,pace:args.pace ?? "normal",map};
  await bp.put("routes",routeId,output);
  for (const stop of stops) await bp.put("waypoints",keyFor(routeId,stop.ordinal),stop);
  return {output,wordedSummary:label+" · "+distanceKm+" km · "+estimatedHours.toFixed(2)+" hours"};
}
async function advanceJourney() {
  const {routeId,actorEntityId} = args, actor = await traveler(actorEntityId);
  const old = (await bp.get("routes",routeId))?.data;
  if (!old || old.actorEntityId!==actorEntityId || old.placeId!==actor.physicalParent.pose.placeId)
    throw Error("Choose a route at this traveler’s current place.");
  const progress = old.progress+1, key = keyFor(routeId,progress);
  const stop = (await bp.get("waypoints",key))?.data;
  if (stop?.status!=="ahead") throw Error("No further stops.");
  const placeId = stop.placeId, arrived = progress===old.path.length-1;
  const map = {...old.map,tokens:[token(actor,old.map.parcels[progress])]};
  const output = {...old,map,placeId,progress,status:arrived ? "Arrived" : "Traveling",
    remainingKm:arrived ? 0 : Math.max(0,old.remainingKm-stop.distanceKm),remainingHours:arrived ? 0 : Math.max(0,old.remainingHours-stop.hours),
    nextStop:map.parcels[progress+1]?.label ?? "Arrived"};
  await bp.put("waypoints",key,{...stop,status:"visited"});
  await bp.put("routes",routeId,output);
  const pose = {...actor.physicalParent.pose,placeId,anchorZone:stop.anchorZone};
  if (stop.landing) pose.posM = stop.landing;
  const tactical = await bp.get("tactical_positions",actorEntityId);
  if (tactical) await bp.tombstone("tactical_positions",actorEntityId);
  return {output,wordedSummary:"Reached "+stop.label,entityPatches:[{entityId:actorEntityId,physicalParent:{mode:"at_place",pose}}],
    emitEvents:[{type:"pose_move",entityId:actorEntityId}]};
}
async function setTacticalStance() {
  const {actorEntityId,geometryMode,stance,q,r,gridScaleMeters:scale=1,reachMeters=1.5,lightingLevel="bright"} = args;
  const actor = await traveler(actorEntityId), pose = actor.physicalParent.pose;
  if (geometryMode==="hex_grid" && (q===undefined || r===undefined)) throw Error("Choose a hex.");
  if (geometryMode==="metric_grid" && !pose.posM) throw Error("Place the traveler on a floor plan first.");
  const vector = fn=>Object.fromEntries(Object.entries(pose.posM).map(([k,v])=>[k,fn(v)]));
  const output = {actorEntityId,placeId:pose.placeId,label:actor.canonicalName,geometryMode,stance,gridScaleMeters:scale,
    reachMeters,reachCells:Math.floor(reachMeters/scale),lightingLevel,sightlineMeters:sight(lightingLevel),
    ...(geometryMode==="hex_grid" && {q,r}),...(pose.posM && {snappedPosM:vector(n=>Math.round(n/scale)*scale),
      opportunityBounds:{min:vector(n=>n-reachMeters),max:vector(n=>n+reachMeters)}})};
  await bp.put("tactical_positions",actorEntityId,output);
  return {output,wordedSummary:actor.canonicalName+" · "+stance,entityPatches:[{entityId:actorEntityId,
    physicalParent:{mode:"at_place",pose:{...pose,posture:stance}}}]};
}
async function resolveEncounterDistance() {
  const {actorEntityId,targetEntityId,routeId} = args;
  const a = (await bp.get("tactical_positions",actorEntityId))?.data, b = (await bp.get("tactical_positions",targetEntityId))?.data;
  if (!a || !b || a.geometryMode!==b.geometryMode || a.gridScaleMeters!==b.gridScaleMeters) throw Error("Choose matching map scales.");
  const source = (await traveler(actorEntityId)).physicalParent.pose, target = (await traveler(targetEntityId)).physicalParent.pose;
  if (a.placeId!==source.placeId || b.placeId!==target.placeId) throw Error("Refresh the tactical positions.");
  const geometryMode = a.geometryMode;
  let distanceMeters, light = Math.min(a.sightlineMeters,b.sightlineMeters);
  if (geometryMode==="node_route_map") {
    distanceMeters = source.posM && target.posM ? Math.hypot(source.posM.x-target.posM.x,source.posM.y-target.posM.y,
      source.posM.z-target.posM.z) : 0;
    if (a.placeId!==b.placeId) {
      if (!routeId) throw Error("Select a connecting route.");
      const route = (await bp.get("routes",routeId))?.data;
      const start = route?.path.indexOf(a.placeId), end = route?.path.indexOf(b.placeId);
      if (!route || start<0 || end<=start) throw Error("Select a connecting route.");
      distanceMeters = route.map.routes.slice(start,end).reduce((n,e)=>n+1000*e.weight,0);
      light = Math.min(light,route.sightlineMeters);
    }
  } else if (a.placeId!==b.placeId) throw Error("Choose two positions on the same map.");
  else if (geometryMode==="hex_grid") {
    const q=a.q-b.q,r=a.r-b.r;
    distanceMeters=Math.max(Math.abs(q),Math.abs(r),Math.abs(q+r))*a.gridScaleMeters;
  } else {
    const x=source.posM,y=target.posM;
    if (!x || !y) throw Error("Choose positions on a floor plan.");
    distanceMeters=Math.hypot(x.x-y.x,x.y-y.y,x.z-y.z);
  }
  await bp.put("tactical_positions",actorEntityId,{...a,lastDistance:distanceMeters});
  return {output:{geometryMode,distanceMeters,inReach:distanceMeters<=a.reachMeters,visible:light>0 && distanceMeters<=light},
    wordedSummary:distanceMeters.toFixed(2)+" meters apart"};
}
`,
});
