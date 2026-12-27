// CORE §§9, 15.4 and UX §13.3. Tenure, keys, maintenance and the link from a room to its storage.
import { arr, bool, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, integer, link, natural, positive, record } from "../economy-core/authoring";
import { rules, verb } from "../sheets/authoring";
import { mapGeometry, mapGuestHelper, officeAuthorityGuestHelper, tickGuestHelper, type PackV53Meta } from "../v53-domain";
import { propertySource } from "./domain";

const id = "properties-strongholds";
const propertyAuthority = {
  authorityGrant: "property_access",
  authorityTargets: [{ arg: "propertyId", tableId: "property_records" }],
  authorityTargetResolvers: [{ arg: "propertyId", blueprintId: id, tableId: "property_records", lookupMode: "record_id" }],
} as const;

const v54 = {
  studioBindings: STUDIO_BINDINGS,
  periodSchedules: [{
    scheduleId: "property_upkeep", event: "onPeriodTick", cadence: "interval_elapsed", minGranularity: "narrative",
    sourceTableId: "upkeep_schedules", activeStatuses: ["active"], excludedStatuses: ["paused", "closed", "cancelled", "expired", "archived"],
    entitySelector: "all_active_owners",
  }],
  promiseBindings: [{
    promiseKinds: ["clock_obligation", "inventory_currency"], tableId: "upkeep_schedules", hookId: "property_upkeep",
  }],
  actorBriefProjectors: [{
    slot: "custom_pressure", customSlotKey: "property_security", label: "Property security", tableId: "property_records",
    matchMode: "owner", includeStatuses: ["active", "under_repair"], excludeStatuses: ["retired", "closed", "archived"],
    textFields: ["label", "securityPosture"],
  }],
} as const;

export const v53Meta = {
  v54,
  declarations: v54,
  verbAuthority: {
    manage_access_key: propertyAuthority,
    update_security_posture: propertyAuthority,
    authorize_repair_upgrade: propertyAuthority,
    inspect_room_stash: { ...propertyAuthority, readOnlyInspection: true },
  },
  epistemicLenses: ["last_known_turn", "personal", "active_office"], hostEngines: ["WorkspaceShell", "MapCanvas", "TransferAndSlotBoard"],
  suiteId: "properties", workspaceAppId: "atlas-maps",
  mapOverlayProjections: [{ layerId: "properties", label: "Properties", tableId: "property_records",
    geometryField: "geometry", placeRefField: "placeId", fogPolicy: "last_known_turn" }],
  artifactContracts: [],
  pressureEmitters: [
    { emitterId: "property_upkeep", tableId: "upkeep_schedules", actorField: "ownerEntityId", lens: "personal",
      templateKey: "property_upkeep", fields: ["label", "arrearsMinor"], requires: { status: "active", arrearsMinor: { minValue: 1 } } },
    { emitterId: "security_breach", tableId: "property_records", actorField: "ownerEntityId", lens: "personal",
      templateKey: "security_breach", fields: ["label", "securityPosture"], requires: { securityPosture: "breached" } },
  ],
  povAuthorityGrants: ["property_access"],
} as const satisfies PackV53Meta;

const posture = oneOf(["open","guarded","secured","sealed","breached"]);
const fields = {
  label: text, kind: text, deed: opt(text), lease: opt(text), placeId: text, floorplanPlaceId: link,
  ownerEntityId: text, collectiveEntityId: link, securityPosture: posture,
  status: oneOf(["active","under_repair","vacant","retired"]),
  geometry: opt(mapGeometry),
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

export const propertiesStrongholdsBlueprint = definePackV54({
  ...rules(id, "Properties and strongholds", "Manage deeds, leases, access, repairs and storage by room."),
  components: [], guestSource: guestTools + officeAuthorityGuestHelper + tickGuestHelper + mapGuestHelper + propertySource,
  evolveState: 'row => input.tableId === "property_records" ? projectProperty(row) : row',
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
        numA: "nextDueClockMs", numB: "arrearsMinor" },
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
  viewSpecs: packViews(id),
}, v53Meta);
