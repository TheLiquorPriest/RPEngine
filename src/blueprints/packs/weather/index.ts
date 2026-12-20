// CORE §§3.1, 3.3, 9.2, 14.1 and UX §4. Weather adds masking to an
// outdoor link's dry values. Only the current local sensation crosses to POV.
import { arr, lit, num, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { portalPermeabilitySchema, type PortalPermeability } from "../../../kernel/types";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";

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
  return { ...base, visual, acoustic: { ...base.acoustic,
    attenuationDb: base.acoustic.attenuationDb + weather.ambientNoiseDb } };
}

const condition = oneOf(["clear","overcast","fog","light_rain","heavy_rain","storm","snow","gale"]);
const nonnegative = num({ minimum: 0 });
const sky = { condition, temperatureC: num(), windKph: nonnegative };
const stagedCourse = arr(obj({ atClockMs: num(), ...sky }));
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
const weatherState = obj({
  ...current, stagedCourse, seasonalBaseline, abnormalOverride: opt(abnormalOverride), underlying: opt(obj(sky)),
  outdoorPortals: outdoor, overrideSummary: text, acousticSummary: text,
});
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
const guestSource = `
const permeabilityFor = ${computeWeatherPortalPermeability.toString()};
const conditions = ${JSON.stringify(weatherConditions)};
function sensory(sky) {
  const [ambientNoiseDb,visualModifier,visibilityMeters,sensorySummary] = conditions[sky.condition];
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
// Follow only selected parent links, nearest local sky first. An interior can
// inherit from its vehicle's exterior without disclosing the route or driver.
function localSky(person, changedId, changedSky) {
  const start = person.physicalParent?.pose?.placeId;
  if (!start || person.presence === "away") return;
  const pending = new Set([start]);
  for (const placeId of pending) {
    if (placeId === changedId) return changedSky;
    const cue = bp.component(placeId,"localSky");
    if (cue?.sensorySummary) return cue;
    const place = bp.entity(placeId)?.place;
    for (const parent of place?.parentPlaceIds ?? []) pending.add(parent);
    const frame = place?.mobileFrameEntityId ?? (placeId === start && person.attributes?.aboardVehicleId);
    if (frame) {
      const exterior = bp.entity(frame)?.physicalParent?.pose?.placeId;
      if (exterior) pending.add(exterior);
    }
  }
}
// Folios bind the actor's components only. On arrival refresh that slice
// inside the movement receipt, or retire the old cue if the sky is unknown.
function arrivalSky() {
  const componentWrites = [];
  for (const person of entities) {
    if (!event.entityId || person.kind !== "person" || (person.entityId !== event.entityId &&
        person.attributes?.aboardVehicleId !== event.entityId)) continue;
    const sky = localSky(person);
    if (sky || bp.component(person.entityId,"localSky")?.sensorySummary)
      componentWrites.push({ entityId: person.entityId, componentId: "localSky", data: sky ?? { observed: false } });
  }
  return { componentWrites };
}
function readSky() {
  const actor = bp.entity(args.entityId);
  if (actor?.kind !== "person" || entities.some(e => e.kind === "person" && e !== actor))
    throw Error("Select one viewpoint");
  const sky = localSky(actor);
  if (!sky) throw Error("No local weather available");
  return { output: sky };
}
function project(entityId, data, portalModifiers, horizonUpdates) {
  const { condition, temperatureC, windKph, visibilityMeters, ambientNoiseDb, visualModifier, sensorySummary } = data;
  const sky = { condition, temperatureC, windKph, visibilityMeters, ambientNoiseDb, visualModifier, sensorySummary };
  const componentWrites = [{ entityId, componentId: "weatherState", data },
    { entityId, componentId: "localSky", data: sky }];
  for (const person of entities) if (person.kind === "person") {
    const local = localSky(person,entityId,sky);
    if (local) componentWrites.push({ entityId: person.entityId, componentId: "localSky", data: local });
  }
  return { componentWrites, portalModifiers, horizonUpdates, output: sky, wordedSummary: sensorySummary };
}
function weather() {
  const entityId = event?.entityId ?? args.entityId;
  const old = bp.component(entityId,"weatherState");
  if (event && !old) return { output: { advanced: false } };
  if (bp.entity(entityId)?.kind !== "place") throw Error("Select a place or region");
  const input = event ? {} : args;
  if (!event && Object.keys(input).length === 1) throw Error("Choose weather or a course");
  const baseline = input.seasonalBaseline ?? old?.seasonalBaseline ?? { condition: "clear", temperatureC: 15, windKph: 5 };
  const previous = old?.underlying ?? old ?? baseline;
  let underlying = {
    condition: input.condition ?? previous.condition, temperatureC: input.temperatureC ?? previous.temperatureC,
    windKph: input.windKph ?? previous.windKph
  };
  const course = [...(input.stagedCourse ?? old?.stagedCourse ?? [])].sort((a,b) => a.atClockMs - b.atClockMs);
  if (course.some((s,i) => i && s.atClockMs === course[i-1].atClockMs)) throw Error("Two weather stages start together");
  const due = course.filter(s => s.atClockMs <= clockMs);
  const stagedCourse = course.slice(due.length);
  const proposed = input.abnormalOverride ?? old?.abnormalOverride;
  if (input.abnormalOverride && proposed.expiresAtClockMs <= clockMs) throw Error("Override already expired");
  const active = proposed?.expiresAtClockMs > clockMs;
  if (due.length) underlying = stage(due.at(-1));
  else if (event && !course.length && !proposed) underlying = seasonal(baseline);
  const visible = active ? stage({ ...underlying,...proposed }) : underlying;
  const outdoorPortals = register(old?.outdoorPortals ?? [],input.portals);
  const data = { ...sensory(visible), stagedCourse, seasonalBaseline: baseline, outdoorPortals,
    ...(active ? { abnormalOverride: proposed, underlying } : {}),
    overrideSummary: active ? proposed.reason : "None" };
  data.acousticSummary = data.ambientNoiseDb ? data.ambientNoiseDb + " dB of masking" : "No added noise";
  const horizons = [];
  if (input.abnormalOverride || proposed && !active) {
    horizons.push({ horizonId: "weather." + entityId, kind: "horizon", title: "Unusual weather",
      dueClockMs: proposed.expiresAtClockMs, payload: { ...proposed, placeId: entityId, active } });
  }
  return project(entityId,data,modifiers(outdoorPortals,data,input.portalIds),horizons);
}
function applyPortals() {
  const { entityId, portals } = args;
  const old = bp.component(entityId,"weatherState");
  if (!old) throw Error("Weather unavailable");
  const data = { ...old, outdoorPortals: register(old.outdoorPortals,portals) };
  const portalModifiers = modifiers(portals,data);
  return { componentWrites: [{ entityId, componentId: "weatherState", data }], portalModifiers,
    output: { portalModifiers }, wordedSummary: data.acousticSummary };
}
`;

export const weatherBlueprint: BlueprintBundle = defineBlueprint({
  id: "weather", semver: "1.0.0", title: "Weather", description: "Local conditions and outdoor visibility and sound.",
  dependencies: [], defaultGranularity: "narrative", defaultRuleBindingPolicy: "log_and_reconcile", guestSource,
  guidanceFragments: [
    { fragmentId: "weather-actor", audiences: ["pov_actor"], loadCondition: "scene_entity_present",
      markdownPath: ".skills/blueprints/fragments/weather-actor.md" },
    { fragmentId: "weather-steward", audiences: [...steward], loadCondition: "scene_entity_present",
      markdownPath: ".skills/blueprints/fragments/weather-steward.md" },
  ],
  components: [
    { componentId: "weatherState", schema: weatherState, audiences: [...steward] },
    { componentId: "localSky", schema: union([obj(current),obj({ observed: lit(false) })]) },
  ],
  relations: [], archetypes: [],
  verbs: [
    { name: "set_weather", title: "Set weather", description: "Update current conditions, a course or an exceptional spell.",
      audience: "gm_steward", approvalPolicy: "auto", handlerSource: "weather",
      inputSchema: obj({ entityId: text, condition: opt(condition), temperatureC: opt(num()), windKph: opt(nonnegative),
        stagedCourse: opt(stagedCourse), seasonalBaseline: opt(seasonalBaseline), abnormalOverride: opt(abnormalOverride),
        portals: opt(outdoor), portalIds: opt(arr(text, { uniqueItems: true })) }), outputSchema: obj(current),
      wordedReceiptTemplate: "{{output.sensorySummary}}" },
    { name: "apply_portal_weather", title: "Apply outdoor conditions",
      description: "Apply local weather to the original exposure of each outdoor passage.",
      audience: "gm_steward", approvalPolicy: "auto", handlerSource: "applyPortals",
      inputSchema: obj({ entityId: text, portals: arr(portal, { minItems: 1 }) }),
      outputSchema: obj({ portalModifiers: arr(obj({ portalId: text, permeability: portalPermeabilitySchema })) }) },
    { name: "read_sky", title: "Look outside", description: "Current local weather.",
      audience: "pov_actor", approvalPolicy: "auto", handlerSource: "readSky",
      inputSchema: obj({ entityId: text }), outputSchema: obj(current), wordedReceiptTemplate: "{{output.sensorySummary}}" },
  ],
  hooks: [
    { hookId: "weather_course_tick", event: "onClockTick", scheduleId: "weather_step",
      priority: 10, minGranularity: "narrative", handlerSource: "weather" },
    { hookId: "weather_arrival", event: "onEvent", eventFilter: "pose_move",
      priority: 10, minGranularity: "narrative", handlerSource: "arrivalSky" },
  ],
  viewSpecs: [
    { hostSlot: "world.atlas.lens", specId: "localWeather", title: "Weather", audiences: [...steward],
      entityKindFilter: "place", nodes: [
        { type: "MetricRow", items: [
          { label: "Temperature", unit: "°C", value: 0 }, { label: "Wind", unit: "km/h", value: 0 },
          { label: "Visibility", unit: "m", value: 0 },
        ] },
        { type: "KeyValueList", entries: [
          { label: "Sky", value: "Unknown" }, { label: "Background noise", value: "Unknown" },
          { label: "Unusual weather", value: "None" },
        ] },
      ], bindings: [
        ...["temperatureC","windKph","visibilityMeters"].map((path,i) => ({
          target: "0.items."+i+".value", componentId: "weatherState", path,
        })),
        ...["sensorySummary","acousticSummary","overrideSummary"].map((path,i) => ({
          target: "1.entries."+i+".value", componentId: "weatherState", path,
        })),
      ] },
    { hostSlot: "play.pov.folio", specId: "outside", title: "Outside", audiences: ["pov_actor"],
      nodes: [{ type: "Callout", tone: "info", title: "Weather", body: "No observation yet" }],
      bindings: [{ target: "0.body", componentId: "localSky", path: "sensorySummary" }] },
  ],
});
