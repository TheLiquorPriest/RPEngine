// CORE §§3.1, 3.3, 9.3, 14.1 and UX §4. Weather adds masking to an
// outdoor link's dry values. Only the current local sensation crosses to POV.
import { arr, bool, int, lit, num, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { portalPermeabilitySchema, type PortalPermeability } from "../../../kernel/types";
import { defineBlueprint, defineBlueprintTable, text, type BlueprintBundle } from "../../sdk/schema";
import { mapGeometry, mapGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { ParcelMapSchema, type NodeOf } from "../../viewspec";
import { companion, details, fieldsFor, kernelReads, storyTime, metrics, ownerRef, pageSource, parentRef, place, placeRef,
  rules, timeline, verb } from "../sheets/authoring";

type Visual = PortalPermeability["visual"]["state"];

// This function is also the source of the guest implementation. Keep it closed
// over its parameters so the host and the metered VM run the same arithmetic.
export function computeWeatherPortalPermeability(base: PortalPermeability, weather: {
  condition: string; ambientNoiseDb: number; visualModifier: Visual; visibilityMeters: number;
}): PortalPermeability {
  const order = ["clear", "tinted", "obscured", "opaque"];
  const visual = { ...base.visual };
  if (order.indexOf(weather.visualModifier) > order.indexOf(visual.state)) visual.state = weather.visualModifier;
  if (weather.visualModifier !== "clear") {
    visual.lineOfSightMaxM = Math.min(visual.lineOfSightMaxM ?? Infinity, weather.visibilityMeters);
  }
  return { ...base, visual, acoustic: {
    attenuationDb: base.acoustic.attenuationDb + weather.ambientNoiseDb } };
}

const condition = oneOf(["clear","overcast","fog","light_rain","heavy_rain","storm","snow","gale"]);
const nonnegative = num({ minimum: 0 });
const sky = { condition, temperatureC: num(), windKph: nonnegative };
const disclosure = { visibleToEntityIds: opt(arr(text,{ uniqueItems: true })) };
const stagedCourse = arr(obj({ atClockMs: int(), ...sky, geometry: opt(mapGeometry), ...disclosure }));
const seasonalBaseline = obj({
  ...sky, alternatives: opt(arr(condition, { minItems: 1 })), persistence: opt(num({ minimum: 0, maximum: 1 })),
});
const abnormalOverride = obj({
  condition, reason: text, expiresAtClockMs: num(), temperatureC: opt(num()), windKph: opt(nonnegative),
});
const portal = obj({ portalId: text, basePermeability: portalPermeabilitySchema });
const outdoor = arr(portal);
const current = {
  ...sky, visibilityMeters: nonnegative, ambientNoiseDb: nonnegative,
  visualModifier: oneOf(["clear","tinted","obscured","opaque"]), sensorySummary: text,
};
const state = {
  ...current, stagedCourse, seasonalBaseline, abnormalOverride: opt(abnormalOverride), underlying: opt(obj(sky)),
  outdoorPortals: outdoor, overrideSummary: text, acousticSummary: text,
};
const weatherState = obj(state);
const steward = ["gm_steward", "author_horizon", "workshop_architect"] as const;

export const weatherConditions = {
  clear:      [0, "clear", 20000, "The air is still and the horizon sharp."],
  overcast:   [0, "clear", 12000, "An even grey light flattens the shadows."],
  fog:        [0, "obscured", 35, "Fog blurs the edges of everything nearby."],
  light_rain: [6, "tinted", 3000, "Fine rain patters on the ground."],
  heavy_rain: [14, "tinted", 250, "Rain drums hard enough to swallow words."],
  storm:      [22, "obscured", 60, "A roar of wind and rain drowns out voices."],
  snow:       [6, "tinted", 150, "Snow softens the sound of footsteps."],
  gale:       [22, "tinted", 500, "The wind tears at every sound."]
} as const;
const observation = { ...current, geometry: opt(mapGeometry), temperature: text, acousticSummary: text, label: text, placeId: text, observedAt: int() };
const region = obj({ ...state, ...observation, observerEntityIds: arr(text), phase: text, courseLength: int(), completed: int(),
  map: opt(ParcelMapSchema), mapTags: opt(arr(text)) });
const report = obj({ ...observation, ownerEntityId: text });
const forecast = obj({ ...sky, geometry: opt(mapGeometry), ...disclosure,
  hidden: opt(bool()), lens: opt(oneOf(["presumed_self","legal_omniscient"])), placeId: text, regionId: text, status: text, atClockMs: int(), title: text, body: text });
const set = verb("setRegionWeather", "Set regional weather", "Choose conditions, observers and the next weather changes.", "gm_steward",
  obj({ placeId: text, geometry: opt(mapGeometry), condition: opt(condition), temperatureC: opt(num()), windKph: opt(nonnegative),
    seasonalBaseline: opt(seasonalBaseline), stagedCourse: opt(stagedCourse), abnormalOverride: opt(abnormalOverride),
    nextCondition: opt(condition), hoursFromNow: opt(num({ exclusiveMinimum: 0 })),
    portals: opt(outdoor), observerEntityIds: opt(arr(text,{ uniqueItems: true })) }), region, "setRegionWeather");
const advance = verb("advanceWeatherFront", "Advance the weather", "Apply due forecasts or the next seasonal change.", "gm_steward",
  obj({ placeId: text }), region, "advanceWeatherFront");
const apply = verb("applyPortalSensoryModifiers", "Update outdoor passages", "Apply the sky to registered dry passages.",
  "gm_steward", obj({ placeId: text, portals: opt(outdoor), portalIds: opt(arr(text,{ uniqueItems: true, minItems: 1 })) }),
  obj({ portalModifiers: arr(obj({ portalId: text, permeability: portalPermeabilitySchema })) }), "applyPortalSensoryModifiers");
const skyBindings = { Temperature: "sky.temperature", Wind: "sky.windKph", Visibility: "sky.visibilityMeters",
  Sky: "sky.sensorySummary", "Background noise": "sky.acousticSummary", Region: "sky.label" };
function skyMetrics() {
  const row = metrics("Temperature","Wind","Visibility");
  row.items[1].unit = "km/h";
  row.items[2].unit = "m";
  return row;
}
const conditions = Object.keys(weatherConditions).map(id => ({ id, label: id.replaceAll("_"," ") }));
const indexMap = { placeId: "placeId", statusKey: "condition", sortNum: "observedAt", sortText: "label" };
const regionQuery = { tableId: "region_weather", sortBy: "sortNum", direction: "desc", limit: 10 } as const;
const skyMap: NodeOf<"ParcelMap"> = {
  type: "ParcelMap", geometryMode: "node_route_map", routes: [], portals: [], tokens: [],
  gridMeta: { width: 36, height: 10, scaleMeters: 1 },
  parcels: [{ id: "region", label: "Regional weather", x: 1, y: 1, width: 34, height: 8, anchorZone: "Outdoors" }],
  lenses: [{ id: "temperature", label: "Temperature", metricKey: "temperature" },
    { id: "visibility", label: "Visibility", metricKey: "visibility" },
    { id: "wind", label: "Wind", metricKey: "wind" }, { id: "sound", label: "Background noise", metricKey: "sound" }],
};
export const weatherV53Meta: PackV53Meta = {
  workspaceAppId: "atlas-maps", secondaryWorkspaceAppIds: ["caseboard-vows-calendar"], suiteId: "spatial_world",
  verbAuthority: {
    check_local_forecast: { readOnlyInspection: true },
    read_sky: { readOnlyInspection: true, authorityTargets: [{ arg: "entityId" }] },
  },
  epistemicLenses: ["witnessed_only", "public_territory"], povAuthorityGrants: [],
  hostEngines: ["MapCanvas"],
  artifactContracts: [],
  mapOverlayProjections: [
    {layerId:"local_weather",label:"Local weather",tableId:"sensory_conditions",geometryField:"geometry",
      placeRefField:"placeId",fogPolicy:"public_territory"},
  ],
  pressureEmitters: ["cold","heat","storm","soaked"].map(templateKey=>({
    emitterId:"weather_discomfort",tableId:"sensory_conditions",lens:"witnessed_only",templateKey,
    fields:["condition","temperatureC","windKph","observedAt"],
  })),
};
export { weatherV53Meta as v53Meta };

export const weatherBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("weather","Weather","Local skies, forecasts, outdoor visibility and sound."), semver: "2.1.0", defaultGranularity: "narrative",
  components: [{ componentId: "weatherState", schema: weatherState, audiences: [...steward] },
    { componentId: "localSky", schema: union([obj(current),obj({ observed: lit(false) })]) }],
  tables: [
    defineBlueprintTable({ tableId: "region_weather", schema: region, indexMap: { ...indexMap, tags: "mapTags" }, refs: [placeRef], uniqueBy: "placeId",
      omnibarIndex: { label: "label", subtitle: "sensorySummary" }, audiences: [...steward] }),
    defineBlueprintTable({ tableId: "forecasts", schema: forecast, audiences: ["pov_actor","gm_steward"],
      indexMap: { placeId: "placeId", statusKey: "status", sortNum: "atClockMs", sortText: "title", parentRecordId: "regionId", tags: "visibleToEntityIds" },
      refs: [placeRef,parentRef("regionId","region_weather")], uniqueBy: ["placeId","atClockMs"], omnibarIndex: { label: "title", subtitle: "body" } }),
    defineBlueprintTable({ tableId: "sensory_conditions", schema: report, refs: [ownerRef,placeRef], uniqueBy: "ownerEntityId",
      indexMap: { ...indexMap, ownerEntityId: "ownerEntityId" }, omnibarIndex: { label: "label", subtitle: "sensorySummary" } }),
  ],
  salienceEmitters:[{emitterId:"weather_discomfort",maxSlotsPerActor:4}],
  verbs: [set,advance,apply,
    povVerb("check_local_forecast","Check the forecast","Compare local conditions to the seasonal almanac.",{},
      obj({current:obj(observation),almanac:obj(sky)})),
    verb("read_sky","Look outside","Read the last observed sky.","pov_actor",
    obj({ entityId: text }), report, "readSky")],
  hooks: [
    { hookId: "weather_course_tick", event: "onPeriodTick", scheduleId: "weather_step", priority: 10,
      minGranularity: "narrative", handlerSource: "advanceWeatherFront" },
    { hookId: "weather_arrival", event: "onEvent", eventFilter: "pose_move", priority: 10,
      minGranularity: "narrative", handlerSource: "arrivalSky" },
  ],
  viewSpecs: [
    { hostSlot: "world.systems.workspace", specId: "weatherCourse", title: "Weather and forecasts",
      audiences: ["gm_steward"], ...companion, workspace: { archetype: "timeline", query: "forecast" },
      queries: { forecast: { tableId: "forecasts", sortBy: "sortNum", limit: 20, filters: { statusKey: "planned" } }, sky: regionQuery },
      $bind: { ...skyBindings, "CycleDial.segments": "sky.courseLength", "CycleDial.filled": "sky.completed",
        "CycleDial.currentPhaseLabel": "sky.phase" },
      nodes: [skyMetrics(),details("Region","Sky","Background noise"),
        { type: "CycleDial", label: "Weather course", segments: 1, filled: 0, currentPhaseLabel: "No forecast" },
        timeline("No scheduled changes","Set a regional forecast or advance the weather with the seasons."),
        fieldsFor(set,[place(),{ kind: "entity", key: "condition", label: "Sky", required: true,
          options: conditions },
          { kind: "number", key: "temperatureC", label: "Temperature in °C" },
          { kind: "number", key: "windKph", label: "Wind in kilometers per hour", min: 0 },
          { kind: "entity", key: "nextCondition", label: "Next sky", options: conditions },
          { kind: "number", key: "hoursFromNow", label: "Hours until the change", min: 1 },
          { kind: "entity_query", key: "observerEntityIds", label: "Observers", entityKinds: ["person"], allowMultiple: true }]),
        fieldsFor(advance,[place()]),fieldsFor(apply,[place()])] },
    { hostSlot: "world.atlas.lens", specId: "localWeather", title: "Regional weather", audiences: [...steward], ...companion,
      workspace: { archetype: "spatial_overlay", geometryMode: "node_route_map", query: "sky" },
      queries: { sky: regionQuery, mapped: { ...regionQuery, filters: { tags: "Mapped" }, limit: 1 } },
      $bind: { ...skyBindings, title: "sky.label", body: "sky.sensorySummary", "Unusual weather": "sky.overrideSummary",
        "ParcelMap.parcels": "mapped.map.parcels", "ParcelMap.gridMeta": "mapped.map.gridMeta" },
      nodes: [skyMetrics(),details("Region","Sky","Background noise","Unusual weather"),skyMap,
        timeline("No weather reports","Set local conditions to see their reach here.")] },
    { ...companion, hostSlot: "world.systems.workspace", audiences: ["gm_steward", "pov_actor"],
      specId: "observedWeather", title: "Local weather",
      workspace: { archetype: "timeline", query: "sky" },
      queries: { sky: { tableId: "sensory_conditions", sortBy: "sortNum", direction: "desc" } },
      $bind: { ...skyBindings, title: "sky.label", body: "sky.sensorySummary" },
      nodes: [skyMetrics(),details("Sky","Background noise"),timeline("No observations yet","Conditions appear here as you notice them.")] },
    { hostSlot: "play.pov.folio", specId: "outside", title: "Outside", audiences: ["pov_actor"], ...companion,
      queries: { sky: { tableId: "sensory_conditions", filters: { ownerEntityId: "$selectedId" } } },
      $bind: skyBindings, nodes: [skyMetrics(),details("Sky","Background noise")] },
  ],
  evolveState: 'row => input.tableId === "forecasts" ? forecastVisibility(row) : row',
  guestSource: kernelReads + pageSource + storyTime + mapGuestHelper + `
const permeabilityFor = ${computeWeatherPortalPermeability.toString()};
const conditions = ${JSON.stringify(weatherConditions)};
function forecastVisibility(row) {
  const visibleToEntityIds=row.visibleToEntityIds ?? row.geometry?.visibleToEntityIds ?? [];
  const hidden=!visibleToEntityIds.length;
  return {...row,visibleToEntityIds,hidden,lens:hidden ? "legal_omniscient" : "presumed_self",
    geometry:row.geometry && {...row.geometry,visibleToEntityIds,lastKnownBy:visibleToEntityIds}};
}
function sensory(sky) {
  const [rain,visualModifier,visibilityMeters,sensorySummary] = conditions[sky.condition];
  const ambientNoiseDb = Math.max(rain, Math.round(Math.max(0,sky.windKph-10)/5));
  return { ...sky, ambientNoiseDb, visualModifier, visibilityMeters, sensorySummary };
}
function seasonal(baseline) {
  const options = baseline.alternatives;
  const condition = options && bp.roll(100) > 100 * (baseline.persistence ?? 0.7)
    ? options[bp.roll(options.length)-1] : baseline.condition;
  return { condition, temperatureC: baseline.temperatureC + (bp.roll(41)-21)/10,
    windKph: Math.max(0,baseline.windKph + bp.roll(5)-3) };
}
function stage(sky) {
  return { condition: sky.condition, temperatureC: sky.temperatureC, windKph: sky.windKph };
}
function register(previous, additions = []) {
  const bases = new Map(previous.map(link => [link.portalId,link]));
  if (new Set(additions.map(p => p.portalId)).size !== additions.length) throw Error("Duplicate outdoor portal");
  for (const link of additions) {
    if (link.basePermeability.acoustic.attenuationDb < 0) throw Error("Invalid dry portal");
    bases.set(link.portalId,link);
  }
  return [...bases.values()];
}
function modifiers(links, weather, ids) {
  const selected = ids && new Set(ids);
  const portals = selected ? links.filter(p => selected.has(p.portalId)) : links;
  if (selected && selected.size !== portals.length) throw Error("Missing dry portal values");
  return portals.map(p => ({ portalId: p.portalId, permeability: permeabilityFor(p.basePermeability,weather) }));
}
function observation(w,actorId) {
  const {placeId,label,temperature,visibilityMeters,ambientNoiseDb,visualModifier,sensorySummary,acousticSummary,observedAt} = w;
  const geometry=mapPoint(w.geometry,w.geometry?.label ?? label,{entityId:placeId,visibleToEntityIds:[actorId]});
  return {...stage(w),placeId,label,geometry,temperature,visibilityMeters,ambientNoiseDb,visualModifier,sensorySummary,acousticSummary,observedAt};
}
async function localSky(actor) {
  if (actor.presence === "away") return;
  const placeId = await physicalPlace(actor);
  if (!placeId) return;
  const seen = new Set(), queue = [{id:placeId,depth:0}];
  let batch = 1;
  while (queue.length) {
    const ids = [];
    while (queue.length && ids.length<batch) {
      const {id,depth} = queue.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (depth === 32) continue;
      const place = (await readEntity(id))?.place;
      for (const parent of place?.parentPlaceIds ?? []) queue.push({id:parent,depth:depth+1});
      if (place?.mobileFrameEntityId) {
        const exterior = await physicalPlace(await readEntity(place.mobileFrameEntityId));
        if (exterior) queue.push({id:exterior,depth:depth+1});
      }
    }
    if (!ids.length) break;
    const regions = new Map();
    for await (const {data} of records("region_weather",{placeId:ids})) regions.set(data.placeId,data);
    for (const id of ids) if (regions.has(id)) return regions.get(id);
    batch = Math.min(50,batch*2);
  }
}
async function observe(actor,signals) {
  const id = actor.entityId, sky = await localSky(actor);
  if (sky) {
    await bp.put("sensory_conditions",id,{...observation(sky,id),ownerEntityId:id});
    if (sky.temperatureC!==sky.seasonalBaseline.temperatureC ||
        ["storm","heavy_rain","snow","gale"].includes(sky.condition))
      signals.push({actorId:id,emitterId:"weather_discomfort",text:sky.sensorySummary+" · "+sky.temperature});
  } else if (await bp.get("sensory_conditions",id)) await bp.tombstone("sensory_conditions",id);
  return !!sky;
}
async function arrivalSky() {
  if (!event.entityId) throw Error("Missing traveler for this weather report.");
  const actor = await readEntity(event.entityId);
  const salienceSignals=[];
  const observed = actor?.kind === "person" && await observe(actor,salienceSignals);
  return {output:{observed},salienceSignals};
}
async function check_local_forecast({actorId}) {
  const actor=await requireEntity(actorId,"person");
  const local=await localSky(actor);
  if (!local) throw Error("No local forecast is available here.");
  // The staged course and the reason for an override are backstage.
  // Only the effects you can sense and the seasonal norm are knowable.
  const current=observation(local,actorId),almanac=stage(local.seasonalBaseline);
  return {output:{current,almanac},wordedSummary:current.sensorySummary+" · "+current.temperature};
}
async function readSky() {
  const sky = (await bp.get("sensory_conditions",args.entityId))?.data;
  if (!sky) throw Error("No local weather observation.");
  return {output:sky,wordedSummary:sky.sensorySummary};
}
async function update(placeId, input, tick) {
  const old = (await bp.get("region_weather",placeId))?.data;
  if (tick && !old) {
    if (event) return {output:{advanced:false}};
    throw Error("Set regional weather first.");
  }
  const place = await requireEntity(placeId,"place");
  const baseline = input.seasonalBaseline ?? old?.seasonalBaseline ?? {condition:"clear",temperatureC:15,windKph:5};
  const previous = old?.underlying ?? old ?? baseline;
  let underlying = stage({...previous,...input});
  const course = [...(input.stagedCourse ?? old?.stagedCourse ?? [])];
  if (!!input.nextCondition !== !!input.hoursFromNow) throw Error("Choose the next sky and how many hours from now.");
  if (input.nextCondition) course.push({...underlying,condition:input.nextCondition,
    atClockMs:clockMs+Math.round(input.hoursFromNow*3600000)});
  course.sort((a,b)=>a.atClockMs-b.atClockMs);
  if (course.some((s,i)=>i && s.atClockMs===course[i-1].atClockMs)) throw Error("Two weather stages start together.");
  const due = course.filter(s=>s.atClockMs<=clockMs), stagedCourse = course.slice(due.length);
  const proposed = input.abnormalOverride ?? old?.abnormalOverride;
  if (input.abnormalOverride && proposed.expiresAtClockMs<=clockMs) throw Error("Override already expired.");
  const active = proposed?.expiresAtClockMs>clockMs;
  if (due.length) underlying = stage(due.at(-1));
  else if (tick && !course.length && !proposed) underlying = seasonal(baseline);
  const visible = sensory(active ? stage({...underlying,...proposed}) : underlying);
  const outdoorPortals = register(old?.outdoorPortals ?? [],input.portals);
  const courseLength = (input.stagedCourse ? course.length+1 : (old?.courseLength ?? 1)+(input.nextCondition ? 1 : 0));
  const geometry=placePoint(place,input.geometry ?? due.at(-1)?.geometry ?? old?.geometry,place.canonicalName);
  const output = {...visible,placeId,geometry,label:place.canonicalName,observedAt:clockMs,stagedCourse,seasonalBaseline:baseline,
    observerEntityIds:input.observerEntityIds ?? old?.observerEntityIds ?? [],outdoorPortals,
    ...(active ? {abnormalOverride:proposed,underlying} : {}), overrideSummary:active ? proposed.reason : "None",
    temperature:visible.temperatureC+" °C · "+Math.round(visible.temperatureC*1.8+32)+" °F",
    acousticSummary:visible.ambientNoiseDb+" dB of masking",courseLength,completed:courseLength-stagedCourse.length,
    phase:visible.condition.replaceAll("_"," ")};
  const map = ${JSON.stringify(skyMap)};
  const width = Math.max(34,place.canonicalName.length+6);
  map.gridMeta.width=width+2;
  map.parcels=[{...map.parcels[0],id:placeId,label:output.label,width,anchorZone:output.phase,
    metrics:{temperature:output.temperature,visibility:visible.visibilityMeters+" m",
      wind:visible.windKph+" km/h",sound:output.acousticSummary}}];
  await bp.put("region_weather",placeId,{...output,map,mapTags:["Mapped"]});
  if (input.stagedCourse) {
    const keep = new Set(course.map(s=>s.atClockMs));
    for (const s of old?.stagedCourse ?? []) if (!keep.has(s.atClockMs))
      await bp.tombstone("forecasts",keyFor(placeId,s.atClockMs));
  }
  for (const s of input.stagedCourse || input.nextCondition || input.geometry ? course : due) {
    const at = storyStamp(s.atClockMs);
    // The regional observer list grants current sensations, never the staged future.
    const forecast=forecastVisibility({...s,placeId,regionId:placeId,status:s.atClockMs<=clockMs ? "arrived" : "planned",
      visibleToEntityIds:s.visibleToEntityIds ?? s.geometry?.visibleToEntityIds ?? [],
      geometry:placePoint(place,s.geometry ?? geometry,output.label),
      title:output.label+" · "+at,body:sensory(s).sensorySummary+" "+s.temperatureC+" °C"});
    await bp.put("forecasts",keyFor(placeId,s.atClockMs),forecast);
  }
  const salienceSignals=[];
  for (const id of output.observerEntityIds) await observe(await requireEntity(id,"person"),salienceSignals);
  for (const id of old?.observerEntityIds ?? []) if (!output.observerEntityIds.includes(id) &&
    (await bp.get("sensory_conditions",id))?.data.placeId===placeId) await bp.tombstone("sensory_conditions",id);
  const horizonUpdates = input.abnormalOverride || proposed && !active ? [{horizonId:"weather."+placeId,kind:"horizon",
    title:"Unusual weather",dueClockMs:proposed.expiresAtClockMs,payload:{...proposed,placeId,active}}] : [];
  return {output,portalModifiers:modifiers(outdoorPortals,output),horizonUpdates,salienceSignals,wordedSummary:output.label+" · "+output.sensorySummary};
}
async function setRegionWeather() { return update(args.placeId,args,false); }
async function advanceWeatherFront() { return update(event?.entityId ?? args.placeId,{},true); }
async function applyPortalSensoryModifiers() {
  const old = (await bp.get("region_weather",args.placeId))?.data;
  if (!old) throw Error("Set regional weather first.");
  const outdoorPortals = register(old.outdoorPortals,args.portals);
  const portalModifiers = modifiers(outdoorPortals,old,args.portalIds);
  if (!portalModifiers.length) throw Error("Register outdoor passages with dry conditions first.");
  await bp.put("region_weather",args.placeId,{...old,outdoorPortals});
  return {output:{portalModifiers},portalModifiers,wordedSummary:old.label+" · "+old.acousticSummary};
}
`,
});
