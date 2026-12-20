// CORE §§3.3, 9.2 #10 and UX §4. The grid is a projection of the metric
// position. Route costs use time multipliers for terrain and weather.
import { arr, int, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { portalPermeabilitySchema } from "../../../kernel/types";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";
import { bind, castAudiences, rules, verb } from "../sheets/authoring";

const gridScaleMeters = oneOf([0.74, 1, 1.5]);
const terrainKind = oneOf(["road", "cobble", "mud", "forest", "mountain", "interior"]);
const lightingLevel = oneOf(["bright", "dim", "dark"]);
const pace = oneOf(["cautious", "normal", "forced"]);
const positive = num({ exclusiveMinimum: 0 });
const distance = num({ minimum: 0 });
const point = obj({ x: num(), y: num(), z: num() });
const grid = obj({ gridScaleMeters, terrainKind, lightingLevel, baseSpeedKph: positive, reachMeters: distance });
const route = obj({ fromPlaceId: text, toPlaceId: text, distanceKm: distance, pace, weatherMultiplier: positive,
  estimatedHours: distance, snappedPosM: point, path: opt(arr(text)), effectiveSpeedKph: opt(positive), sightlineMeters: opt(distance) });
const leg = obj({ fromPlaceId: text, toPlaceId: text, distanceKm: positive, terrainKind, permeability: opt(portalPermeabilitySchema) });

export const travelTacticsBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("travel-tactics", "Travel and tactics", "Route times, visibility and reach on a metric map."),
  components: [{ componentId: "tacticalGrid", schema: grid }, { componentId: "routePlan", schema: route }],
  verbs: [
    verb("snap_to_grid", "Measure reach", "Measure grid position and the boundary for leaving reach.", "pov_actor",
      obj({ entityId: text, gridScaleMeters, reachMeters: opt(distance) }),
      obj({ gridScaleMeters, gridCoordinates: obj({ x: int(), y: int(), z: int() }), snappedPosM: point,
        reachMeters: distance, reachCells: int(), opportunityBounds: obj({ min: point, max: point }) }), "snap"),
    verb("plan_travel", "Plan travel", "Estimate a direct journey or the fastest open route. Weather multiplies travel time.",
      "pov_actor", obj({ entityId: text, fromPlaceId: text, toPlaceId: text, pace,
        distanceKm: opt(distance), legs: opt(arr(leg, { minItems: 1 })), weatherMultiplier: positive,
        terrainKind: opt(terrainKind), lightingLevel: opt(lightingLevel), baseSpeedKph: opt(positive),
        loadSpeedMultiplier: opt(positive) }), route, "plan"),
  ],
  viewSpecs: [
    { hostSlot: "world.atlas.lens", specId: "terrain", title: "Travel conditions", audiences: castAudiences,
      nodes: [{ type: "KeyValueList", entries: [{ label: "Grid spacing in meters", value: 1 },
        { label: "Terrain", value: "Road" }, { label: "Light", value: "Bright" }] }],
      bindings: bind("tacticalGrid", { "0.entries.0.value": "gridScaleMeters", "0.entries.1.value": "terrainKind",
        "0.entries.2.value": "lightingLevel" }) },
    { hostSlot: "world.atlas.lens", specId: "route", title: "Route", audiences: castAudiences,
      nodes: [{ type: "KeyValueList", entries: [{ label: "Pace", value: "Normal" }, { label: "Distance in kilometers", value: 0 }] }],
      bindings: bind("routePlan", { "0.entries.0.value": "pace", "0.entries.1.value": "distanceKm" }) },
    { hostSlot: "play.pov.folio", specId: "reach", title: "Within reach", audiences: ["pov_actor"],
      nodes: [{ type: "KeyValueList", entries: [{ label: "Reach in meters", value: 0 }] }],
      bindings: bind("tacticalGrid", { "0.entries.0.value": "reachMeters" }) },
    { hostSlot: "play.pov.folio", specId: "estimate", title: "Travel estimate", audiences: ["pov_actor"],
      nodes: [{ type: "KeyValueList", entries: [{ label: "Hours", value: 0 }, { label: "Visibility in meters", value: 0 }] }],
      bindings: bind("routePlan", { "0.entries.0.value": "estimatedHours", "0.entries.1.value": "sightlineMeters" }) },
  ],
  guestSource: `
function project() {
  const { entityId } = args, physicalParent = bp.entity(entityId)?.physicalParent;
  if (!physicalParent?.pose?.posM) throw new Error("A metric position is required");
  const { pose } = physicalParent;
  const grid = { gridScaleMeters: 1, terrainKind: "road", lightingLevel: "bright", baseSpeedKph: 5, reachMeters: 1.5,
    ...bp.component(entityId, "tacticalGrid") };
  for (const key of Object.keys(grid)) if (Object.hasOwn(args,key)) grid[key] = args[key];
  const scale = grid.gridScaleMeters;
  const vector = fn => ({ x: fn(pose.posM.x), y: fn(pose.posM.y), z: fn(pose.posM.z) });
  const gridCoordinates = vector(n => Math.round(n / scale));
  const snappedPosM = vector(n => Math.round(n / scale) * scale);
  const componentWrites = [{ entityId, componentId: "tacticalGrid", data: grid }];
  return { grid, physicalParent, gridCoordinates, snappedPosM, componentWrites, vector };
}
function snap() {
  const { grid, physicalParent, gridCoordinates, snappedPosM, componentWrites, vector } = project();
  const { gridScaleMeters, reachMeters } = grid, { entityId } = args;
  const route = bp.component(entityId, "routePlan");
  if (route) componentWrites.push({ entityId, componentId: "routePlan", data: { ...route, snappedPosM } });
  const opportunityBounds = { min: vector(n => n - reachMeters), max: vector(n => n + reachMeters) };
  return { output: { gridScaleMeters, gridCoordinates, snappedPosM, reachMeters,
    reachCells: Math.floor(reachMeters / gridScaleMeters), opportunityBounds },
    entityPatches: [{ entityId, physicalParent }], componentWrites };
}
function plan() {
  const { grid, physicalParent, snappedPosM, componentWrites } = project();
  const { entityId, fromPlaceId, toPlaceId, pace, weatherMultiplier, distanceKm, legs } = args;
  if (fromPlaceId !== physicalParent.pose.placeId) throw new Error("Route starts outside the current place");
  if ((distanceKm === undefined) === (legs === undefined)) throw new Error("Choose a distance or a route network");
  const cost = { road: 1, cobble: 1.2, mud: 2, forest: 1.6, mountain: 2.5, interior: 1 };
  const base = grid.baseSpeedKph * ({ cautious: 0.75, normal: 1, forced: 1.25 })[pace]
    * (args.loadSpeedMultiplier ?? 1) / weatherMultiplier;
  const sight = ({ bright: 120, dim: 30, dark: 0 })[grid.lightingLevel];
  const direct = base / cost[grid.terrainKind];
  let result = { path: [fromPlaceId, toPlaceId], distanceKm, estimatedHours: distanceKm / direct, sightlineMeters: sight };
  if (legs) {
    const width = physicalParent.pose.footprintM?.w ?? 0;
    const outgoing = new Map();
    for (const leg of legs) {
      const gate = leg.permeability?.traversal;
      if (gate && (gate.state !== "open" || (gate.clearanceM ?? Infinity) < width)) continue;
      if (!outgoing.has(leg.fromPlaceId)) outgoing.set(leg.fromPlaceId, []);
      outgoing.get(leg.fromPlaceId).push(leg);
    }
    // Least elapsed time over the selected directed legs. Keep predecessors
    // instead of copying every partial path into the frontier.
    const best = new Map([[fromPlaceId, { estimatedHours: 0, distanceKm: 0, sightlineMeters: sight }]]);
    const pending = new Set([fromPlaceId]);
    while (pending.size) {
      let place;
      for (const id of pending) if (!place || best.get(id).estimatedHours < best.get(place).estimatedHours) place = id;
      if (place === toPlaceId) break;
      pending.delete(place);
      const prior = best.get(place);
      for (const leg of outgoing.get(place) ?? []) {
        const estimatedHours = prior.estimatedHours + leg.distanceKm * cost[leg.terrainKind] / base;
        if (estimatedHours >= (best.get(leg.toPlaceId)?.estimatedHours ?? Infinity)) continue;
        const v = leg.permeability?.visual;
        const limit = v && (["opaque","obscured"].includes(v.state) || v.ambientLux === 0) ? 0 : v?.lineOfSightMaxM ?? sight;
        best.set(leg.toPlaceId, { from: place, estimatedHours, distanceKm: prior.distanceKm + leg.distanceKm,
          sightlineMeters: Math.min(prior.sightlineMeters, limit) });
        pending.add(leg.toPlaceId);
      }
    }
    const end = best.get(toPlaceId);
    if (!end) throw new Error("No open route");
    const path = [];
    for (let at = toPlaceId; at; at = best.get(at).from) path.push(at);
    result = { path: path.reverse(), distanceKm: end.distanceKm, estimatedHours: end.estimatedHours,
      sightlineMeters: end.sightlineMeters };
  }
  const effectiveSpeedKph = result.distanceKm ? result.distanceKm / result.estimatedHours : direct;
  const output = { fromPlaceId, toPlaceId, pace, weatherMultiplier, snappedPosM, effectiveSpeedKph, ...result };
  componentWrites.push({ entityId, componentId: "routePlan", data: output });
  return { output, componentWrites, wordedSummary: result.distanceKm + " km in " + result.estimatedHours + " hours" };
}
`,
});
