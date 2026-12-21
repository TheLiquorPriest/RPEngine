// CORE §§3.3, 9.3, UX §§4.3, 6.2, 6.6. Fleet records own the mechanical
// details. Motion uses the kernel vehicle edge and mobile interior frame.
import { bool, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { entity, guestTools, link, names, natural, record, verb } from "../economy-core/authoring";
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
const fleet = obj({...vehicleFields,vehicleRecordId:text,statusLabel:text,placeLabel:text,seized:bool()});
const compartmentFields = {vehicleRecordId:text,label:text,capacityKg:capacity,locked:bool()};
const compartment = obj({...compartmentFields,compartmentId:text,itemEntityIds:names,loadKg:capacity,lockLabel:text,itemLabel:text});
const boarding = {vehicleRecordId:text,actorEntityId:text,role:oneOf(["driver","passenger","crew"])};
const passenger = obj({...boarding,seatAssignmentId:text,status:oneOf(["boarded","disembarked"]),
  label:text,vehicleLabel:text,placeId:text,placeLabel:text});
const vehicle = {vehicleRecordId:text};
const fleetRef = record("vehicleRecordId","fleet_records","cascade");

export const vehiclesBlueprint = defineBlueprint({
  id:"vehicles",semver:"2.0.0",dependencies:[],title:"Fleet & Travel",
  description:"Manage travel, passengers, cargo, fuel and repairs.",
  defaultGranularity:"simulation",defaultRuleBindingPolicy:"log_and_reconcile",guestSource:guestTools+travel,
  guidanceFragments:[
    {fragmentId:"vehicles-actor",audiences:["pov_actor"],loadCondition:"scene_entity_present",
      markdownPath:".skills/blueprints/fragments/vehicles-actor.md"},
    {fragmentId:"vehicles-steward",audiences:["gm_steward","author_horizon","workshop_architect"],
      loadCondition:"scene_entity_present",markdownPath:".skills/blueprints/fragments/vehicles-steward.md"},
  ],
  components:[],relations:[],archetypes:[],salienceEmitters:[{emitterId:"vehicle_alert",maxSlotsPerActor:2}],
  tables:[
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
    verb("registerVehicle","Register a vehicle","Record the vehicle, its home, running costs and capacity.",
      obj({...vehicleFields,vehicleRecordId:opt(text)}),fleet),
    verb("boardPassenger","Board","Take an available place on a nearby vehicle.",
      obj({...boarding,seatAssignmentId:opt(text)}),passenger),
    verb("disembarkPassenger","Disembark","Leave at the current stop.",obj({...vehicle,actorEntityId:text}),passenger),
    verb("refuelOrCharge","Refuel or charge","Replenish fuel or battery power as a percentage of capacity.",
      obj({...vehicle,amountPct:positive}),fleet),
    verb("moveVehicle","Travel","Take the vehicle and everyone aboard to their destination.",
      obj({...vehicle,destinationPlaceId:text,distanceKm:positive,fuelUsedPct:opt(pct),driverEntityId:opt(text)}),fleet),
    verb("setCompartment","Manage cargo space","Add storage or adjust capacity and locks.",
      obj({...compartmentFields,compartmentId:opt(text)}),compartment),
    verb("stashInCompartment","Load cargo","Move an item into an unlocked compartment.",
      obj({compartmentId:text,itemEntityId:text,actorEntityId:opt(text)}),compartment),
    verb("serviceVehicle","Manage vehicle","Record a purchase, damage, repair or seizure.",
      obj({...vehicle,action:oneOf(["purchase","damage","repair","seize"]),amountPct:opt(positive),buyerEntityId:opt(text),note:opt(text)}),fleet),
  ],
  hooks:[{hookId:"vehicleMaintenance",event:"onPeriodTick",priority:20,scheduleId:"vehicle_daily",
    minGranularity:"simulation",handlerSource:"async (input, bp) => maintain(input.event)"}],
  extendsWorkspace:{target:"kernel:belongings",tableId:"fleet_records",query:"owned",
    subTabs:[{key:"vehicles.owned",label:"Owned Vehicles",specId:"owned"}],
    detailSections:[{key:"vehicles.summary",label:"Open in Fleet & Travel ↗",specId:"owned",query:"owned"}]},
  viewSpecs:vehicleViews,
});
