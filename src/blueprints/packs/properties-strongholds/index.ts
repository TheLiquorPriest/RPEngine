// CORE §§9, 15.4 and UX §13.3. Tenure, keys, maintenance and the link from a room to its storage.
import { arr, bool, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { entity, guestTools, integer, link, natural, panel, positive, record } from "../economy-core/authoring";
import { ledger, rules, verb, workspaceAudiences } from "../sheets/authoring";
import type { BlueprintWorkspaceMeta } from "..";
import { officeSource, propertySource } from "./domain";

const id = "properties-strongholds";
const grants = ["property_access", "enter_restricted_place"] as const;
export const v53Meta = {
  suiteId: "properties", workspaceAppId: "atlas-maps",
  mapOverlayProjections: [{ layerId: "properties", label: "Properties", tableId: "property_records",
    geometryField: "geometry", placeRefField: "placeId", fogPolicy: "last_known_turn" }],
  artifactContracts: [],
  pressureEmitters: [
    { emitterId: "property_upkeep", tableId: "upkeep_schedules", actorField: "ownerEntityId", field: "arrearsMinor" },
    { emitterId: "security_breach", tableId: "property_records", actorField: "ownerEntityId",
      field: "securityPosture", requires: { securityPosture: "breached" } },
  ],
  povAuthorityGrants: grants,
} as const satisfies BlueprintWorkspaceMeta;

const posture = oneOf(["open","guarded","secured","sealed","breached"]);
const fields = {
  label: text, kind: text, deed: opt(text), lease: opt(text), placeId: text, floorplanPlaceId: link,
  ownerEntityId: text, collectiveEntityId: link, securityPosture: posture,
  status: oneOf(["active","under_repair","vacant","retired"]),
  geometry: opt(obj({ x: num(), y: num() })),
};
const property = obj({ ...fields, propertyId: text, repairOrder: opt(text), authorizedByEntityId: opt(text) });
const stashFields = { roomPlaceId: text, containerEntityId: text, label: text, restricted: bool() };
const stash = obj({ ...stashFields, stashId: text, propertyId: text });
const keyFields = { propertyId: text, holderEntityId: text, grantKind: text, codeOrKeyLabel: text, active: bool() };
const access = obj({ ...keyFields, grantId: text, ownerEntityId: text });
const upkeepFields = {
  propertyId: text, label: text, costMinor: natural, currency: text, cadence: text, intervalMs: positive,
  status: oneOf(["active","paused","closed"]), nextDueClockMs: integer,
};
const upkeep = obj({ ...upkeepFields, scheduleId: text, ownerEntityId: text, arrearsMinor: natural });
const management = { propertyId: text, actorEntityId: text };
const propertyRef = record("propertyId", "property_records", "cascade");

export const propertiesStrongholdsBlueprint = defineBlueprint({
  ...rules(id, "Properties and strongholds", "Manage deeds, leases, access, repairs and storage by room."),
  components: [], guestSource: guestTools + officeSource + propertySource,
  tables: [
    defineBlueprintTable({ tableId: "property_records", schema: property, uniqueBy: "propertyId",
      indexMap: { ownerEntityId: "ownerEntityId", targetEntityId: "collectiveEntityId", placeId: "placeId",
        statusKey: "status", sortText: "label" },
      refs: [entity("placeId"),entity("floorplanPlaceId"),entity("ownerEntityId"),entity("collectiveEntityId"),entity("authorizedByEntityId")],
      omnibarIndex: { label: "label", subtitle: "kind" } }),
    defineBlueprintTable({ tableId: "access_grants", schema: access, uniqueBy: ["propertyId","holderEntityId","grantKind"],
      indexMap: { ownerEntityId: "ownerEntityId", parentRecordId: "propertyId", targetEntityId: "holderEntityId",
        sortText: "codeOrKeyLabel", statusKey: "grantKind" },
      refs: [propertyRef,entity("ownerEntityId"),entity("holderEntityId")], omnibarIndex: { label: "codeOrKeyLabel", subtitle: "grantKind" } }),
    defineBlueprintTable({ tableId: "upkeep_schedules", schema: upkeep, uniqueBy: ["propertyId","label"],
      indexMap: { ownerEntityId: "ownerEntityId", parentRecordId: "propertyId", statusKey: "status", sortText: "label",
        numA: "arrearsMinor", numB: "nextDueClockMs" },
      refs: [propertyRef,entity("ownerEntityId")], omnibarIndex: { label: "label", subtitle: "cadence" } }),
    defineBlueprintTable({ tableId: "room_stash_links", schema: stash, uniqueBy: ["propertyId","roomPlaceId","containerEntityId"],
      indexMap: { parentRecordId: "propertyId", placeId: "roomPlaceId", targetEntityId: "containerEntityId", sortText: "label" },
      refs: [propertyRef,entity("roomPlaceId"),entity("containerEntityId")], omnibarIndex: { label: "label" } }),
  ],
  verbs: [
    verb("manage_access_key","Manage a key","Issue or revoke access to this property.","pov_actor",
      obj({ ...keyFields, actorEntityId: text }),access,"manageAccess"),
    verb("update_security_posture","Change security","Record how the property is protected.","pov_actor",
      obj({ ...management, securityPosture: posture }),property,"changeSecurity"),
    verb("authorize_repair_upgrade","Approve work","Authorize a repair or improvement.","pov_actor",
      obj({ ...management, repairOrder: text }),property,"approveRepair"),
    verb("inspect_room_stash","Inspect storage","Find a storage location in a room you manage.","pov_actor",
      obj({ ...management, stashId: text }),stash,"inspectStash"),
    verb("register_property","Register property","Record tenure and link the rooms that hold belongings.","gm_steward",
      obj({ ...fields, propertyId: opt(text), stashes: opt(arr(obj(stashFields))) }),property,"registerProperty"),
    verb("record_upkeep_due","Schedule maintenance","Set the next charge and reconcile outstanding costs.","gm_steward",
      obj({ ...upkeepFields, scheduleId: opt(text), arrearsMinor: opt(natural) }),upkeep,"recordUpkeep"),
  ],
  hooks: [{ hookId: "property_upkeep", event: "onPeriodTick", scheduleId: "property_upkeep",
    priority: 20, minGranularity: "narrative", hookClass: "transactional", handlerSource: "accrueUpkeep" }],
  salienceEmitters: v53Meta.pressureEmitters.map(({emitterId}) => ({emitterId, maxSlotsPerActor: 1})),
  viewSpecs: [panel("properties","Properties and strongholds","property_records",[
    ledger({label:"Property",kind:"Kind",securityPosture:"Security"},"No properties here","Deeds and leases appear here when you acquire a property."),
  ], { audiences: workspaceAudiences })],
});
