// CORE §§3.3, 9.3, 15.4, UX §§4.3, 6.2, 6.6. Fleet records own the mechanical
// details. Motion uses the kernel vehicle edge and mobile interior frame.
import { bool, lit, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, link, names, natural, record, verb } from "../economy-core/authoring";
import { mapGeometry, mapGuestHelper, officeAuthorityGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { travel } from "./travel";
import { vehicleViews } from "./views";

const pct = num({minimum:0,maximum:100});
const positive = num({exclusiveMinimum:0});
const capacity = num({minimum:0});
const vehicleFields = {
  vehicleEntityId:text,ownerEntityId:link,placeId:link,vehicleClass:text,
  propulsion:oneOf(["fuel","electric","hybrid","sail","animal","magical"]),
  fuelPct:pct,conditionPct:pct,passengerSeatCount:natural,cargoCapacityKg:capacity,
  status:opt(oneOf(["parked","in_transit","maintenance","disabled"])),label:text,
  interiorPlaceId:link,odometerKm:opt(capacity),registrationNote:opt(text),useGrants:opt(names),
  fuelCapacity:opt(positive),fuelPerKm:opt(positive),wearPerKm:opt(capacity),cruiseSpeedKph:opt(positive),
};
const coordinates = obj({x:num(),y:num(),z:opt(num())});
const observation = {
  label:text,propulsion:vehicleFields.propulsion,observedPlaceId:text,observedPlaceLabel:text,
  observedTurnSeq:natural,observedClockMs:num(),fuelPct:pct,conditionPct:pct,statusLabel:text,
};
const sighting = obj({...observation,sightingId:text,vehicleRecordId:text,vehicleEntityId:text,ownerEntityId:text,
  geometry:mapGeometry,visibleToEntityIds:names});
// Evolve runs on one row at a time. Freeze the old projection before the
// objective record moves. A later grant cannot inherit this observation.
const initialSighting = obj({...observation,position:opt(coordinates),visibleToEntityIds:names});
const fleet = obj({...vehicleFields,vehicleRecordId:text,statusLabel:text,placeLabel:text,seized:bool(),
  position:opt(coordinates),lastKnownTurn:opt(natural),lens:opt(lit("legal_omniscient")),initialSighting:opt(initialSighting)});
const witnesses = {visibleToEntityIds:opt(names)};
const witnessed = {...witnesses,witnessedByEntityIds:opt(names)};
const compartmentFields = {vehicleRecordId:text,label:text,capacityKg:capacity,locked:bool()};
const compartment = obj({...compartmentFields,compartmentId:text,itemEntityIds:names,loadKg:capacity,lockLabel:text,itemLabel:text});
const boarding = {vehicleRecordId:text,actorEntityId:text,role:oneOf(["driver","passenger","crew"])};
const passenger = obj({...boarding,seatAssignmentId:text,status:oneOf(["boarded","disembarked"]),
  label:text,vehicleLabel:text,placeId:text,placeLabel:text});
const vehicle = {vehicleRecordId:text};
const fleetRef = record("vehicleRecordId","fleet_records","cascade");

const fleetAuthority = { authorityGrant: "fleet_dispatch",
  authorityTargets: [{ arg: "vehicleRecordId", tableId: "fleet_records" }],
  authorityTargetResolvers: [{
    arg: "vehicleRecordId", blueprintId: "vehicles", tableId: "vehicle_sightings", lookupMode: "actor_pair", backingTableId: "fleet_records",
  }],
} as const;
const activeRideAuthority = { authorityGrant: "fleet_dispatch",
  authorityTargets: [{ arg: "vehicleRecordId", tableId: "fleet_records" }, { arg: "actorId" }],
  authorityTargetResolvers: [
    { arg: "vehicleRecordId", blueprintId: "vehicles", tableId: "vehicle_sightings", lookupMode: "actor_pair", backingTableId: "fleet_records" },
    { arg: "actorId" },
  ],
} as const;
const ride = obj({...vehicle,ownerEntityId:text});
const selectedRide = {vehicleRecordId:opt(text)};
const serviceReceipt = obj({...vehicle,fuelPct:pct,conditionPct:pct});
const tripFields = {...selectedRide,destinationPlaceId:text,distanceKm:positive,note:opt(text)};
const trip = obj({...tripFields,...vehicle,tripId:text,ownerEntityId:text,driverEntityId:text,fromPlaceId:text,
  worldClockMs:num(),turn:natural,fuelUsedPct:opt(pct),odometerKm:opt(capacity)});
const vehiclesV54 = {
  studioBindings: STUDIO_BINDINGS,
  periodSchedules: [{
    scheduleId: "vehicle_daily", event: "onPeriodTick", cadence: "daily", minGranularity: "simulation",
    sourceTableId: "fleet_records", activeStatuses: ["parked", "in_transit"],
    excludedStatuses: ["maintenance", "disabled", "retired"], entitySelector: "target",
  }],
  actorBriefProjectors: [
    { slot: "vehicle", tableId: "vehicle_sightings", matchMode: "owner", excludeStatuses: ["retired", "closed", "archived"],
      vehicleFields: ["label", "fuelPct", "conditionPct"] },
    { slot: "vehicle", tableId: "fleet_records", matchMode: "owner", excludeStatuses: ["retired", "closed", "archived"],
      vehicleFields: ["label", "fuelPct", "conditionPct"] },
  ],
  promiseBindings: [{
    promiseKinds: ["spatial_travel"], tableId: "fleet_records", hookId: "vehicleMaintenance",
  }],
} as const;
export const vehiclesV53Meta: PackV53Meta = {
  workspaceAppId: "fleet-transit", suiteId: "spatial_world",
  epistemicLenses: ["last_known_turn", "active_office", "personal"], povAuthorityGrants: ["fleet_dispatch"],
  v54: vehiclesV54,
  declarations: vehiclesV54,
  verbAuthority: {
    select_active_ride: fleetAuthority, board_or_disembark: activeRideAuthority, dispatch_driver: activeRideAuthority,
    request_vehicle_dispatch: activeRideAuthority, refuel_or_maintain: activeRideAuthority, log_fuel_and_wear: activeRideAuthority,
    log_trip: activeRideAuthority, record_vehicle_sighting: fleetAuthority,
  },
  hostEngines: ["MapCanvas", "WorkspaceShell"],
  artifactContracts: [],
  mapOverlayProjections: [
    {layerId:"fleet",label:"Vehicles",tableId:"vehicle_sightings",geometryField:"geometry",
      placeRefField:"observedPlaceId",fogPolicy:"last_known_turn"},
  ],
  pressureEmitters: [
    {emitterId:"vehicle_alert",tableId:"vehicle_sightings",actorField:"ownerEntityId",lens:"last_known_turn",templateKey:"low_fuel",
      fields:["label","fuelPct","propulsion"]},
    {emitterId:"vehicle_alert",tableId:"vehicle_sightings",actorField:"ownerEntityId",lens:"last_known_turn",templateKey:"vehicle_damage",
      fields:["label","conditionPct","statusLabel"]},
  ],
};
export { vehiclesV53Meta as v53Meta };

export const vehiclesBlueprint = definePackV54({
  id:"vehicles",semver:"2.2.0",dependencies:[],title:"Fleet & Travel",
  description:"Manage travel, passengers, cargo, fuel and repairs.",
  defaultGranularity:"simulation",defaultRuleBindingPolicy:"log_and_reconcile",guestSource:guestTools+officeAuthorityGuestHelper+mapGuestHelper+travel,
  evolveState:"evolveVehicle",
  guidanceFragments:[
    {fragmentId:"vehicles-actor",audiences:["pov_actor"],loadCondition:"scene_entity_present",
      markdownPath:".skills/blueprints/fragments/vehicles-actor.md"},
    {fragmentId:"vehicles-steward",audiences:["gm_steward","author_horizon","workshop_architect"],
      loadCondition:"scene_entity_present",markdownPath:".skills/blueprints/fragments/vehicles-steward.md"},
  ],
  components:[],relations:[],archetypes:[],salienceEmitters:[{emitterId:"vehicle_alert",maxSlotsPerActor:2}],
  tables:[
    // An indexed parent would let fleet readers inherit every sighting.
    defineBlueprintTable({tableId:"vehicle_sightings",schema:sighting,uniqueBy:["vehicleRecordId","ownerEntityId"],
      indexMap:{ownerEntityId:"ownerEntityId",targetEntityId:"vehicleEntityId",placeId:"observedPlaceId",
        sortNum:"observedTurnSeq",sortText:"label",statusKey:"statusLabel"},
      refs:[fleetRef,entity("ownerEntityId","cascade"),entity("observedPlaceId"),entity("vehicleEntityId")],
      omnibarIndex:{label:"label",subtitle:"observedPlaceLabel"}}),
    defineBlueprintTable({tableId:"active_rides",schema:ride,uniqueBy:"ownerEntityId",
      indexMap:{ownerEntityId:"ownerEntityId",targetEntityId:"vehicleRecordId"},
      refs:[entity("ownerEntityId","cascade"),fleetRef]}),
    defineBlueprintTable({tableId:"trip_logs",schema:trip,uniqueBy:"tripId",
      indexMap:{ownerEntityId:"ownerEntityId",targetEntityId:"driverEntityId",parentRecordId:"vehicleRecordId",
        placeId:"destinationPlaceId",sortNum:"turn",sortText:"note"},
      refs:[entity("ownerEntityId"),entity("driverEntityId"),entity("fromPlaceId"),entity("destinationPlaceId"),
        record("vehicleRecordId","fleet_records")]}),
    defineBlueprintTable({tableId:"fleet_records",schema:fleet,uniqueBy:"vehicleEntityId",
      indexMap:{ownerEntityId:"ownerEntityId",parentRecordId:"vehicleEntityId",targetEntityId:"vehicleEntityId",
        placeId:"placeId",sortNum:"passengerSeatCount",sortText:"label",statusKey:"status",tags:"useGrants"},
      refs:[entity("vehicleEntityId"),entity("ownerEntityId","set_null"),entity("placeId"),entity("interiorPlaceId")],
      omnibarIndex:{label:"label",subtitle:"vehicleClass"}}),
    defineBlueprintTable({tableId:"compartments",schema:compartment,uniqueBy:"compartmentId",
      indexMap:{parentRecordId:"vehicleRecordId",statusKey:"lockLabel",sortText:"label",tags:"itemEntityIds"},
      refs:[fleetRef],omnibarIndex:{label:"label",subtitle:"lockLabel"}}),
    defineBlueprintTable({tableId:"passengers",schema:passenger,uniqueBy:"seatAssignmentId",
      indexMap:{parentRecordId:"vehicleRecordId",ownerEntityId:"actorEntityId",placeId:"placeId",
        statusKey:"status",sortText:"label"},
      refs:[fleetRef,entity("actorEntityId"),entity("placeId")],omnibarIndex:{label:"label",subtitle:"vehicleLabel"}}),
  ],
  verbs:[
    povVerb("select_active_ride","Choose my ride","Use this vehicle as your current ride.",vehicle,ride),
    povVerb("board_or_disembark","Board or disembark","Take a seat or leave at the current stop.",
      {...selectedRide,...witnesses,action:oneOf(["board","disembark"]),role:opt(boarding.role)},passenger),
    povVerb("dispatch_driver","Dispatch a driver","Send a vehicle with its driver to a destination.",
      {...tripFields,...witnesses,driverEntityId:text},trip),
    povVerb("request_vehicle_dispatch","Request a driver","Send a driver from a known stop.",
      {...tripFields,...witnesses,driverEntityId:text},trip),
    povVerb("refuel_or_maintain","Refuel or repair","Replenish fuel or repair damage at a stop.",
      {...selectedRide,...witnesses,action:oneOf(["refuel","repair"]),amountPct:positive},serviceReceipt),
    povVerb("log_fuel_and_wear","Log fuel and wear","Record fuel used and wear you noticed at a stop.",
      {...selectedRide,...witnesses,fuelUsedPct:opt(pct),wearPct:opt(pct)},serviceReceipt),
    povVerb("record_vehicle_sighting","Record a sighting","Remember a vehicle at this stop or record a report you received.",
      {...vehicle,...witnesses,position:opt(coordinates),report:opt(obj(observation))},sighting),
    povVerb("log_trip","Log a trip","Drive to a stop and record the journey and fuel used.",{...tripFields,...witnesses},trip),
    verb("registerVehicle","Register a vehicle","Record the vehicle, its home, running costs and capacity.",
      obj({...vehicleFields,...witnessed,position:opt(coordinates),vehicleRecordId:opt(text),creatorEntityId:opt(text)}),fleet),
    verb("boardPassenger","Board","Take an available place on a nearby vehicle.",
      obj({...boarding,...witnessed,seatAssignmentId:opt(text)}),passenger),
    verb("disembarkPassenger","Disembark","Leave at the current stop.",obj({...vehicle,...witnessed,actorEntityId:text}),passenger),
    verb("refuelOrCharge","Refuel or charge","Replenish fuel or battery power as a percentage of capacity.",
      obj({...vehicle,...witnessed,actorEntityId:opt(text),amountPct:positive}),fleet),
    verb("moveVehicle","Travel","Take the vehicle and everyone aboard to their destination.",
      obj({...vehicle,...witnessed,position:opt(coordinates),destinationPlaceId:text,distanceKm:positive,fuelUsedPct:opt(pct),driverEntityId:opt(text)}),fleet),
    verb("setCompartment","Manage cargo space","Add storage or adjust capacity and locks.",
      obj({...compartmentFields,compartmentId:opt(text)}),compartment),
    verb("stashInCompartment","Load cargo","Move an item into an unlocked compartment.",
      obj({compartmentId:text,itemEntityId:text,actorEntityId:opt(text)}),compartment),
    verb("serviceVehicle","Manage vehicle","Record a purchase, damage, repair or seizure.",
      obj({...vehicle,...witnessed,actorEntityId:opt(text),action:oneOf(["purchase","damage","repair","seize"]),amountPct:opt(positive),buyerEntityId:opt(text),note:opt(text)}),fleet),
  ],
  hooks:[{hookId:"vehicleMaintenance",event:"onPeriodTick",priority:20,scheduleId:"vehicle_daily",
    minGranularity:"simulation",hookClass:"transactional",handlerSource:"async (input, bp) => maintain(input.event)"}],
  extendsWorkspace:{target:"kernel:belongings",tableId:"fleet_records",query:"owned",
    subTabs:[{key:"vehicles.owned",label:"Owned Vehicles",specId:"owned"}],
    detailSections:[{key:"vehicles.summary",label:"Open in Fleet & Travel ↗",specId:"owned",query:"owned"}]},
  viewSpecs: [...packViews("vehicles"), ...vehicleViews],
}, vehiclesV53Meta);
