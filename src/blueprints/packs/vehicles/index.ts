// CORE §§3.3 and 9.2, UX §4. Passengers occupy a mobile place. Its
// mobileFrameEntityId follows the vehicle's single physical edge on commit.
import { arr, lit, num, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";

const positive = num({ exclusiveMinimum: 0 });
const nonnegative = num({ minimum: 0 });
const role = oneOf(["driver","crew","passenger"]);
const status = oneOf(["parked","underway","disabled","seized","stopped"]);
const vehicleSpec = obj({
  vehicleKind: oneOf(["car","carriage","boat","ship","aircraft","wagon","motorcycle","train_car"]),
  interiorPlaceId: text, currentExteriorPlaceId: text,
  seats: arr(obj({ seatId: text, role, occupantEntityId: opt(text) }), { minItems: 1 }),
  accessPolicy: oneOf(["unlocked","key_required","authorized_only"]),
  keyHolderEntityIds: arr(text, { uniqueItems: true }),
  fuelType: oneOf(["gasoline","diesel","electric","sail","draft","coal"]),
  fuelCurrent: nonnegative, fuelCapacity: positive, maintenanceIntegrity: num({ minimum: 0, maximum: 100 }),
  status, cruiseSpeedKph: positive, cargoManifestIds: arr(text, { uniqueItems: true }),
  fuelPerKm: opt(positive), wearPerKm: opt(positive),
});
const balance = { status, fuelCurrent: nonnegative, maintenanceIntegrity: nonnegative };
const amount = num({ minimum: 1 });
const service = union([
  obj({ entityId: text, action: lit("purchase"), buyerEntityId: text, vehicleSpec: opt(vehicleSpec), note: opt(text) }),
  obj({ entityId: text, action: oneOf(["refuel","repair"]), amount: opt(amount), note: opt(text) }),
  obj({ entityId: text, action: lit("damage"), amount, note: opt(text) }),
  obj({ entityId: text, action: lit("seize"), note: opt(text) }),
]);
const landing = { anchorZone: opt(text), defaultPosM: opt(obj({ x: num(), y: num(), z: num() })) };

const guestSource = `
function requireVehicle(id) {
  const v = bp.entity(id);
  if (v?.kind !== "vehicle" || !v.aliveOrIntact || !v.physicalParent?.pose) throw Error("Vehicle unavailable");
  return v;
}
function checkFrame(v,spec) {
  const cabin = bp.entity(spec.interiorPlaceId);
  if (cabin?.kind !== "place" || cabin.place?.mobileFrameEntityId !== v.entityId ||
      cabin.place.parentPlaceIds.length) throw Error("Select the vehicle's mobile interior");
  if (v.physicalParent.pose.placeId !== spec.currentExteriorPlaceId) throw Error("Vehicle location changed");
}
function vehicle(id) {
  const v = requireVehicle(id);
  const spec = bp.component(id,"vehicleSpec");
  if (!spec || spec.currentExteriorPlaceId !== v.physicalParent.pose.placeId) throw Error("Check vehicle details");
  return { v,spec };
}
function passenger() {
  const e = bp.entity(args.entityId);
  if (e?.kind !== "person" || !e.aliveOrIntact || e.presence === "away" || !e.physicalParent?.pose ||
      entities.some(p => p.kind === "person" && p !== e)) throw Error("Select one present passenger");
  return e;
}
function access(spec, seat, actor) {
  if (["seized","stopped","underway"].includes(spec.status)) throw Error("Vehicle unavailable");
  if (spec.accessPolicy === "unlocked" || spec.keyHolderEntityIds.includes(actor.entityId)) return;
  if (spec.accessPolicy === "key_required" && seat.role === "passenger" &&
      spec.seats.some(s => s.role === "driver" && spec.keyHolderEntityIds.includes(s.occupantEntityId))) return;
  throw Error("Permission required");
}
function placeAt(entity, placeId, anchorZone, posM, posture) {
  const pose = { ...entity.physicalParent.pose, placeId, anchorZone, posM };
  if (posture) pose.posture = posture;
  return { entityId: entity.entityId, physicalParent: { mode: "at_place", pose } };
}
function arrival(entity,placeId,landing,posture) {
  return placeAt(entity,placeId,landing.anchorZone ?? "entrance",landing.defaultPosM ?? {x:1.5,y:1,z:0},posture);
}
function balances(spec) {
  const { status,fuelCurrent,maintenanceIntegrity } = spec;
  return { status,fuelCurrent,maintenanceIntegrity };
}
function write(v,spec) {
  return { entityId: v.entityId, componentId: "vehicleSpec", data: spec };
}
function ride(v,seat,status) {
  return { entityId: seat.occupantEntityId, componentId: "ride",
    data: { name: v.canonicalName, role: seat.role, status } };
}
function changeSeat(board) {
  const actor = passenger();
  const { v,spec } = vehicle(args.vehicleId);
  const here = actor.physicalParent.pose.placeId;
  const occupied = spec.seats.find(s => s.occupantEntityId === actor.entityId);
  let seat, patch, view;
  if (board) {
    const i = spec.seats.findIndex(s => s.seatId === args.seatId);
    seat = spec.seats[i];
    if (here !== spec.currentExteriorPlaceId || occupied || actor.attributes?.aboardVehicleId ||
        !seat || seat.occupantEntityId) throw Error("Seat unavailable");
    access(spec,seat,actor);
    seat = { ...seat, occupantEntityId: actor.entityId };
    patch = placeAt(actor,spec.interiorPlaceId,seat.role,{x:0.5+i%2, y:0.5+Math.floor(i/2), z:0},"seated");
    view = ride(v,seat,spec.status);
  } else {
    if (!occupied || here !== spec.interiorPlaceId || spec.status === "underway") throw Error("Cannot disembark here");
    seat = { seatId: occupied.seatId, role: occupied.role };
    patch = arrival(actor,spec.currentExteriorPlaceId,{},"standing");
    // Missing display paths remove the whole card on the very next read.
    view = { entityId: actor.entityId, componentId: "ride", data: { aboard: false } };
  }
  patch.attributes = { aboardVehicleId: board ? v.entityId : null };
  const seats = spec.seats.map(s => s.seatId === seat.seatId ? seat : s);
  return { componentWrites: [write(v,{...spec,seats}),view], entityPatches: [patch],
    emitEvents: [{ type: "pose_move", phase: "onEvent", entityId: actor.entityId }],
    output: { role: seat.role, placeId: patch.physicalParent.pose.placeId },
    wordedSummary: board ? "Boarded as " + seat.role : "Stepped out of the vehicle" };
}
function report(v,old,spec,summary) {
  const componentWrites = [write(v,spec)];
  if (old?.status !== spec.status) {
    for (const s of spec.seats) if (s.occupantEntityId && bp.entity(s.occupantEntityId))
      componentWrites.push(ride(v,s,spec.status));
  }
  return { componentWrites, output: balances(spec), wordedSummary: summary };
}
function serviceVehicle() {
  const { entityId, action, amount, buyerEntityId, note } = args;
  const v = requireVehicle(entityId);
  const old = bp.component(entityId,"vehicleSpec");
  const before = old ?? args.vehicleSpec;
  if (!before || old && args.vehicleSpec) throw Error("Provide specifications only at first purchase");
  const spec = { ...before };
  let summary;
  if (action === "purchase") {
    checkFrame(v,spec);
    if (spec.status === "underway" || spec.seats.some(s => s.occupantEntityId) ||
        new Set(spec.seats.map(s => s.seatId)).size !== spec.seats.length ||
        !spec.seats.some(s => s.role === "driver") || spec.fuelCurrent > spec.fuelCapacity)
      throw Error("Check seats, fuel and vehicle status");
    if (!["person","organization"].includes(bp.entity(buyerEntityId)?.kind)) throw Error("Select a buyer");
    spec.keyHolderEntityIds = old ? [buyerEntityId] : [...new Set([...spec.keyHolderEntityIds,buyerEntityId])];
    spec.status = spec.maintenanceIntegrity > 0 ? "parked" : "disabled";
    summary = "Purchase recorded for " + bp.entity(buyerEntityId).canonicalName;
  } else if (action === "seize") {
    spec.status = before.status === "underway" ? "stopped" : "seized";
    spec.keyHolderEntityIds = [];
    summary = "Vehicle seized and keys withdrawn";
  } else if (action === "damage") {
    spec.maintenanceIntegrity = Math.max(0,spec.maintenanceIntegrity - amount);
    if (!spec.maintenanceIntegrity && !["seized","stopped"].includes(spec.status)) spec.status = "disabled";
    summary = "Damage recorded";
  } else if (action === "repair") {
    spec.maintenanceIntegrity = Math.min(100,spec.maintenanceIntegrity + (amount ?? 100));
    if (spec.status === "disabled") spec.status = "parked";
    summary = "Vehicle repaired";
  } else {
    if (spec.fuelType === "sail") throw Error("No fuel needed under sail");
    spec.fuelCurrent = Math.min(spec.fuelCapacity,spec.fuelCurrent + (amount ?? spec.fuelCapacity));
    summary = spec.fuelType === "electric" ? "Battery charged" : "Fuel replenished";
  }
  const result = report(v,old,spec,summary + (note ? " · " + note : ""));
  result.output = { ...result.output, action, buyerEntityId, note };
  return result;
}
function transit() {
  const { entityId, driverEntityId, destinationPlaceId, distanceKm } = args;
  const { v,spec } = vehicle(entityId);
  checkFrame(v,spec);
  if (spec.status !== "parked" || destinationPlaceId === spec.currentExteriorPlaceId ||
      destinationPlaceId === spec.interiorPlaceId) throw Error("Check departure and destination");
  const driver = spec.seats.find(s => s.role === "driver" && s.occupantEntityId &&
    (!driverEntityId || driverEntityId === s.occupantEntityId));
  const actor = driver && bp.entity(driver.occupantEntityId);
  if (actor?.kind !== "person" || !actor.aliveOrIntact || actor.physicalParent?.pose?.placeId !== spec.interiorPlaceId ||
      actor.physicalParent.pose.anchorZone !== "driver") throw Error("A driver must be at the controls");
  access(spec,driver,actor);
  const domain = ["boat","ship"].includes(spec.vehicleKind) ? "sailing" :
    spec.vehicleKind === "aircraft" ? "piloting" : "driving";
  if (actor.competence?.domains[domain]?.tier === "untrained") throw Error("Driver lacks training");
  const hours = distanceKm / spec.cruiseSpeedKph;
  const rate = spec.fuelPerKm ?? ({ electric: 0.18, diesel: 0.07, gasoline: 0.09,
    coal: 1, draft: 0.1 })[spec.fuelType];
  const fuelUsed = spec.fuelType === "sail" ? 0 : distanceKm * rate;
  const wear = distanceKm * (spec.wearPerKm ?? 0.01);
  if (fuelUsed > spec.fuelCurrent) throw Error("Insufficient fuel");
  if (wear > spec.maintenanceIntegrity || spec.maintenanceIntegrity <= 0) throw Error("Repairs required");
  const next = { ...spec, currentExteriorPlaceId: destinationPlaceId, fuelCurrent: spec.fuelCurrent - fuelUsed,
    maintenanceIntegrity: spec.maintenanceIntegrity - wear, status: wear === spec.maintenanceIntegrity ? "disabled" : "parked" };
  const result = report(v,spec,next,"Arrived");
  return { ...result, entityPatches: [arrival(v,destinationPlaceId,args)],
    emitEvents: [{ type: "pose_move", phase: "onEvent", entityId }],
    output: { ...result.output, destinationPlaceId, distanceKm, durationMs: hours * 3600000,
      durationMinutes: hours * 60, fuelUsed, wear } };
}
function maintain() {
  const id = event.entityId;
  const spec = bp.component(id,"vehicleSpec");
  if (!spec || !bp.entity(id)?.aliveOrIntact || !["parked","underway"].includes(spec.status))
    return { output: { serviced: false } };
  const v = requireVehicle(id);
  // B1 coalesces a long skip into one settlement at the closing day.
  const days = event.data?.elapsedDays ?? 1;
  if (!Number.isSafeInteger(days) || days < 1) throw Error("Invalid maintenance interval");
  const drain = spec.fuelType === "electric" && spec.status === "parked" ? days * spec.fuelCapacity * 0.005 : 0;
  const next = { ...spec, fuelCurrent: Math.max(0,spec.fuelCurrent-drain),
    maintenanceIntegrity: Math.max(0,spec.maintenanceIntegrity-days*0.1) };
  if (!next.maintenanceIntegrity) next.status = "disabled";
  const salienceSignals = [];
  const contacts = new Set([...spec.seats.map(s => s.occupantEntityId),...spec.keyHolderEntityIds]);
  for (const actorId of contacts) {
    if (!actorId || bp.entity(actorId)?.kind !== "person") continue;
    const alert = text => salienceSignals.push({ actorId, emitterId: "vehicle_alert", text });
    if (next.fuelType !== "sail" && next.fuelCurrent <= next.fuelCapacity * 0.1)
      alert(next.fuelType === "electric" ? "The battery is nearly flat." : "The fuel is almost gone.");
    if (next.maintenanceIntegrity <= 15) alert("It might not last another trip.");
  }
  return { ...report(v,spec,next,"Daily wear recorded"), salienceSignals };
}
`;

export const vehiclesBlueprint: BlueprintBundle = defineBlueprint({
  id: "vehicles", semver: "1.0.0", dependencies: [], title: "Vehicles",
  description: "Travel, seats, fuel and upkeep.", defaultGranularity: "simulation",
  defaultRuleBindingPolicy: "log_and_reconcile", guestSource,
  guidanceFragments: [
    { fragmentId: "vehicles-actor", audiences: ["pov_actor"], loadCondition: "scene_entity_present",
      markdownPath: ".skills/blueprints/fragments/vehicles-actor.md" },
    { fragmentId: "vehicles-steward", audiences: ["gm_steward","author_horizon","workshop_architect"],
      loadCondition: "scene_entity_present", markdownPath: ".skills/blueprints/fragments/vehicles-steward.md" },
  ],
  components: [
    { componentId: "vehicleSpec", schema: vehicleSpec },
    { componentId: "ride", schema: union([obj({ name: text, role, status }), obj({ aboard: lit(false) })]) },
  ],
  relations: [], archetypes: [], salienceEmitters: [{ emitterId: "vehicle_alert", maxSlotsPerActor: 2 }],
  verbs: [
    { name: "board_vehicle", title: "Board", description: "Take a free seat in a nearby vehicle.",
      audience: "pov_actor", approvalPolicy: "auto", inputSchema: obj({ entityId: text, vehicleId: text, seatId: text }),
      outputSchema: obj({ role, placeId: text }), handlerSource: "return changeSeat(true);" },
    { name: "disembark_vehicle", title: "Disembark", description: "Leave the vehicle at its current stop.",
      audience: "pov_actor", approvalPolicy: "auto", inputSchema: obj({ entityId: text, vehicleId: text }),
      outputSchema: obj({ role, placeId: text }), handlerSource: "return changeSeat(false);" },
    { name: "transit_vehicle", title: "Travel", description: "Move the vehicle and its cabin and account for the journey.",
      audience: "gm_steward", approvalPolicy: "preview_before_commit", handlerSource: "transit",
      inputSchema: obj({ entityId: text, destinationPlaceId: text, distanceKm: positive, driverEntityId: opt(text), ...landing }),
      outputSchema: obj({ ...balance, destinationPlaceId: text, distanceKm: positive, durationMs: positive,
        durationMinutes: positive, fuelUsed: nonnegative, wear: positive }),
      wordedStepTemplate: "Travel {{args.distanceKm}} km",
      wordedReceiptTemplate: "Travelled {{output.distanceKm}} km in {{output.durationMinutes}} minutes. Fuel used {{output.fuelUsed}}." },
    { name: "service_or_seize", title: "Manage vehicle", description: "Purchase, refuel, repair, damage or seize a vehicle.",
      audience: "gm_steward", approvalPolicy: "preview_before_commit", handlerSource: "serviceVehicle",
      inputSchema: service, outputSchema: obj({ ...balance, action: text, buyerEntityId: opt(text), note: opt(text) }) },
  ],
  hooks: [{ hookId: "vehicle_maintenance_tick", event: "onClockTick", scheduleId: "vehicle_daily", priority: 20,
    minGranularity: "simulation", handlerSource: "maintain" }],
  viewSpecs: [
    { hostSlot: "wiki.entity.infobox", specId: "vehicle", title: "Vehicle",
      audiences: ["gm_steward","author_horizon","workshop_architect","pov_actor"], entityKindFilter: "vehicle",
      nodes: [
        { type: "KeyValueList", entries: [{ label: "Status", value: "Unknown" }, { label: "Power", value: "Unknown" }] },
        { type: "ProgressBar", label: "Fuel", current: 0, max: 100 },
        { type: "ProgressBar", label: "Condition", current: 0, max: 100, thresholds: [{ at: 15, tone: "warn" }] },
      ], bindings: [
        { target: "0.entries.0.value", componentId: "vehicleSpec", path: "status" },
        { target: "0.entries.1.value", componentId: "vehicleSpec", path: "fuelType" },
        { target: "1.current", componentId: "vehicleSpec", path: "fuelCurrent" },
        { target: "1.max", componentId: "vehicleSpec", path: "fuelCapacity" },
        { target: "2.current", componentId: "vehicleSpec", path: "maintenanceIntegrity" },
      ] },
    { hostSlot: "play.pov.folio", specId: "aboard", title: "On board", audiences: ["pov_actor"],
      nodes: [{ type: "KeyValueList", entries: [
        { label: "Vehicle", value: "Unknown" }, { label: "Role", value: "Unknown" }, { label: "Status", value: "Unknown" },
      ] }], bindings: ["name","role","status"].map((path,i) => ({ componentId: "ride", path, target: "0.entries."+i+".value" })) },
    { hostSlot: "gm.desk.panel", specId: "journeys", title: "Journeys and upkeep", audiences: ["gm_steward"],
      nodes: [
        { type: "VerbForm", title: "Plan a journey", triggerLabel: "Plan a journey", submitLabel: "Travel",
          audience: "gm_steward", verb: "transit_vehicle", inputSchemaRef: "transit_vehicle", previewMode: "dry_run",
          fields: [
            { kind: "text", key: "entityId", label: "Vehicle", required: true },
            { kind: "text", key: "destinationPlaceId", label: "Destination", required: true },
            { kind: "number", key: "distanceKm", label: "Distance in kilometres", min: 0, required: true },
          ] },
        { type: "VerbForm", title: "Service vehicle", triggerLabel: "Service vehicle", submitLabel: "Apply",
          audience: "gm_steward", verb: "service_or_seize", inputSchemaRef: "service_or_seize", previewMode: "dry_run",
          defaults: { action: "refuel" }, fields: [
            { kind: "text", key: "entityId", label: "Vehicle", required: true },
            { kind: "enum", key: "action", label: "Action", options: ["refuel","repair","damage"], required: true },
            { kind: "number", key: "amount", label: "Amount", min: 1, required: true },
          ] },
      ] },
  ],
});
