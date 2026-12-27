// CORE §§3.3, 15.4 and UX §§4, 6.1–2, 13.3. A pin and a portfolio
// card open the same holding. Physical contents stay in Belongings.
import atlas from "../../../../data-src/maps/atlas-presets.json";
import type {
  ActionDrawerSpec, DetailSectionSpec, MapOverlayProjection, RowActionSpec, ViewSpecV3Document, ViewSpecV3Field,
} from "../views-v3-contract";

// CORE §16.4 and UX §14.1. Studio reads these bindings from the mounted pack.
interface PackStudioBindings {
  readonly quickDockTile?: {
    readonly workspaceAppId?: string;
    readonly title: string;
    readonly coreRoute?: string;
    readonly summarySlot?: string;
    readonly alertSlot?: string;
    readonly order: number;
  };
  readonly workspaceTitleOverride?: {
    readonly targetWorkspaceAppId: string;
    readonly title: string;
    readonly priority: number;
  };
  readonly entityInspectorTargets?: readonly {
    readonly entityKind: "collective" | "place" | "item" | "vehicle" | "person";
    readonly workspaceAppId: string;
    readonly targetSpecId: string;
    readonly priority?: number;
    readonly label?: string;
  }[];
  readonly conservationSlotActions?: readonly {
    readonly slotKind?: string;
    readonly label: string;
    readonly verb: string;
    readonly argKey?: string;
    readonly recordTableId?: string;
    readonly icon?: string;
  }[];
  readonly sceneHeaderSlots?: {
    readonly storyDate?: { readonly label?: string; readonly timeLabel?: string; readonly tableId?: string; readonly projectorSlot?: string };
    readonly weather?: { readonly label?: string; readonly projectorSlot?: string };
  };
}

export const STUDIO_BINDINGS = {
  quickDockTile: { workspaceAppId: "atlas-maps", title: "Atlas & Maps", coreRoute: "map", summarySlot: "weather", order: 1 },
} as const satisfies PackStudioBindings;

export const propertyOverlay: MapOverlayProjection = {
  layerId: "properties", label: atlas.layers.properties.label, iconGlyph: atlas.layers.properties.iconGlyph,
  blueprintId: "properties-strongholds", tableId: "property_records", geometryField: "geometry", placeRefField: "placeId",
  fogPolicy: "last_known_turn", semanticToken: "--tone-pos", defaultVisible: true,
  scales: ["world_region", "settlement_compound"],
};

const actor: ViewSpecV3Field = {
  kind: "entity_query", key: "actorEntityId", label: "Acting as", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
};
const access: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.access", label: "Manage Access & Keys", title: "Manage Access & Keys",
  verb: "manage_access_key", inputSchemaRef: "manage_access_key", audience: "pov_actor",
  requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "dry_run",
  fields: [
    actor,
    { kind: "entity_query", key: "holderEntityId", label: "Key holder", entityKinds: ["person"], required: true },
    { kind: "text", key: "grantKind", label: "Type of access", required: true },
    { kind: "text", key: "codeOrKeyLabel", label: "Code or key name", required: true },
    { kind: "toggle", key: "active", label: "Allow access", required: true },
  ],
  defaults: { active: true },
  submitLabel: "Update access", writesManualWorldEdit: true,
};
const securityPosture: ViewSpecV3Field = {
  kind: "toggle_pill", key: "securityPosture", label: "Security", required: true, options: [
    { id: "open", label: "Open" }, { id: "guarded", label: "Guarded" }, { id: "secured", label: "Secured" },
    { id: "sealed", label: "Sealed" }, { id: "breached", label: "Breached" },
  ],
};
const secure: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.secure", label: "Update Security Posture", title: "Update Security Posture",
  verb: "update_security_posture", inputSchemaRef: "update_security_posture", audience: "pov_actor",
  requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "dry_run",
  fields: [actor, securityPosture],
  submitLabel: "Update security", writesManualWorldEdit: true,
};
const repair: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.repair", label: "Authorize Repair or Upgrade",
  title: "Authorize Repair or Upgrade", verb: "authorize_repair_upgrade", inputSchemaRef: "authorize_repair_upgrade",
  audience: "pov_actor", requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "dry_run",
  fields: [
    actor,
    { kind: "text", key: "repairOrder", label: "Work to authorize", required: true, multiline: true },
  ],
  submitLabel: "Authorize work", writesManualWorldEdit: true,
};
const inspect: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.inspect", label: "Inspect Room Stash", title: "Inspect Room Stash",
  verb: "inspect_room_stash", inputSchemaRef: "inspect_room_stash", audience: "pov_actor",
  requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "none",
  fields: [
    actor,
    { kind: "entity_query", key: "stashId", label: "Room stash", blueprintTable: "properties-strongholds:room_stash_links",
      required: true, helpText: "Open the linked container in Belongings to move items." },
  ],
  submitLabel: "Inspect stash", writesManualWorldEdit: false,
};
const register: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.register", label: "Register Property", title: "Register Property",
  verb: "register_property", inputSchemaRef: "register_property", audience: "gm_steward", previewMode: "dry_run",
  fields: [
    { kind: "text", key: "label", label: "Property name", required: true },
    { kind: "text", key: "kind", label: "Property type", required: true },
    { kind: "text", key: "deed", label: "Deed", multiline: true },
    { kind: "text", key: "lease", label: "Lease", multiline: true },
    { kind: "entity_query", key: "placeId", label: "Location", entityKinds: ["place"], required: true },
    { kind: "entity_query", key: "floorplanPlaceId", label: "Entrance floor", entityKinds: ["place"] },
    { kind: "entity_query", key: "ownerEntityId", label: "Owner", entityKinds: ["person", "collective"], required: true },
    { kind: "entity_query", key: "collectiveEntityId", label: "Organization", entityKinds: ["collective"] },
    securityPosture,
    { kind: "toggle_pill", key: "status", label: "Status", required: true, options: [
      { id: "active", label: "Active" }, { id: "under_repair", label: "Under repair" },
      { id: "vacant", label: "Vacant" }, { id: "retired", label: "Retired" },
    ] },
  ],
  submitLabel: "Register property", writesManualWorldEdit: true,
};
const storyTime = { kind: "date_story", includeTime: true, format: "clock_ms" } as const;
const recordUpkeep: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.upkeepDue", label: "Schedule Upkeep", title: "Schedule upkeep",
  verb: "record_upkeep_due", inputSchemaRef: "record_upkeep_due", audience: "gm_steward",
  recordArg: "propertyId", previewMode: "dry_run",
  fields: [
    { kind: "text", key: "label", label: "Expense", required: true },
    { kind: "text", key: "currency", label: "Currency", required: true },
    { kind: "currency", key: "costMinor", label: "Cost", currencyKey: "currency", minMajor: 0, required: true },
    { kind: "text", key: "cadence", label: "How often", required: true },
    { kind: "duration", key: "intervalMs", label: "Time between payments", unit: "days", required: true },
    { kind: "toggle_pill", key: "status", label: "Schedule", required: true, options: [
      { id: "active", label: "Active" }, { id: "paused", label: "Paused" }, { id: "closed", label: "Closed" },
    ] },
    { key: "nextDueClockMs", ...storyTime, label: "Next due", required: true },
    { kind: "currency", key: "arrearsMinor", label: "Past due", currencyKey: "currency", minMajor: 0 },
  ],
  submitLabel: "Save schedule", writesManualWorldEdit: true,
};

export const enterFloorplan: RowActionSpec = {
  kind: "jump_atlas", id: "properties-strongholds.enter", label: "Enter Floorplan", placeField: "floorplanPlaceId",
};

// Resolve child queries only for the selected property, on the same read cut as the pin.
export const propertySections: readonly DetailSectionSpec[] = [
  {
    id: "properties-strongholds.tenure", title: "Deed / Lease", fields: [
      { label: "Owner", field: "ownerEntityId", format: "entity_link" },
      { label: "Organization", field: "collectiveEntityId", format: "entity_link" },
      { label: "Property type", field: "kind" },
      { label: "Deed", field: "deed" },
      { label: "Lease", field: "lease" },
    ],
  },
  {
    id: "properties-strongholds.upkeep", title: "Upkeep", query: "upkeep", fields: [
      { label: "Expense", field: "label" },
      { label: "Cost", field: "costMinor", format: "currency" },
      { label: "How often", field: "cadence" },
      { label: "Schedule", field: "status" },
      { label: "Next due", field: "nextDueClockMs", format: "date_story" },
      { label: "Past due", field: "arrearsMinor", format: "currency" },
    ],
  },
  {
    id: "properties-strongholds.keys", title: "Access & Keys", query: "keys", fields: [
      { label: "Key holder", field: "holderEntityId", format: "entity_link" },
      { label: "Access", field: "grantKind" },
      { label: "Code or key", field: "codeOrKeyLabel" },
      { label: "Active", field: "active" },
    ],
  },
  {
    id: "properties-strongholds.stashes", title: "Room Stashes", query: "stashes", fields: [
      { label: "Stash", field: "label" },
      { label: "Room", field: "roomPlaceId", format: "entity_link" },
      { label: "Open in Belongings", field: "containerEntityId", format: "entity_link" },
      { label: "Restricted", field: "restricted" },
    ],
  },
  {
    id: "properties-strongholds.security", title: "Security Posture", fields: [
      { label: "Security", field: "securityPosture" }, { label: "Authorized work", field: "repairOrder" },
    ],
  },
];

const selectedProperty = { blueprintId: "properties-strongholds", filters: { parentRecordId: "$selectedId" }, limit: 25 } as const;
export const propertyDetailQueries = {
  keys: { ...selectedProperty, tableId: "properties-strongholds:access_grants", lens: "witnessed_only", sortBy: "sortText" },
  upkeep: { ...selectedProperty, tableId: "properties-strongholds:upkeep_schedules", lens: "presumed_self", sortBy: "sortNum" },
  stashes: { ...selectedProperty, tableId: "properties-strongholds:room_stash_links", lens: "presumed_self", sortBy: "sortText" },
} as const;

export const propertiesStrongholdsViewsV3: readonly ViewSpecV3Document[] = [{
  version: 3, specId: "properties", blueprintId: "properties-strongholds", title: "Property Portfolio",
  workspaceAppId: "atlas-maps", suiteId: "space-world", hostSlot: "world.systems.workspace",
  extendsWorkspace: { target: "atlas-maps:atlas", tabId: "properties", priority: 20 },
  audiences: ["pov_actor", "gm_steward", "author_horizon"], partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Open a holding in Atlas & Maps to manage access, security and repairs.",
  mapOverlayProjections: [propertyOverlay],
  queries: {
    holdings: { tableId: "property_records", lens: "presumed_self", sortBy: "sortText", limit: 25 },
    count: { tableId: "property_records", lens: "presumed_self", aggregate: "count" },
    ...propertyDetailQueries,
  },
  nodes: [{
    type: "WorkspaceShell", workspaceAppId: "atlas-maps", suiteId: "space-world",
    header: {
      type: "PortfolioHeader", hero: { label: "Properties", valueAgg: "count", format: "number" },
      scopeSwitcher: { enabled: true, povLabelTemplate: "My Properties ($povName)", worldLabel: "Whole World", defaultScope: "pov" },
      actingAs: { enabled: true, personalLabel: "Myself", grants: ["property_access"] },
      kpis: [], toolbarActions: [register],
    },
    body: [{
      type: "CardGrid", query: "holdings", columns: { desktop: 3, tablet: 2, mobile: 1 },
      card: {
        idField: "propertyId", titleField: "label", subtitleField: "kind", badgeField: "securityPosture",
        statusToneMap: { open: "info", guarded: "info", secured: "pos", sealed: "warn", breached: "neg" },
        metrics: [
          { label: "Status", field: "status" },
          { label: "Authorized work", field: "repairOrder" },
        ],
        footerAction: enterFloorplan,
      },
      emptyNotice: { type: "EmptyNotice", title: "No properties in this portfolio",
        body: "The places you own, lease or manage through an office will appear here." },
    }],
    detailDrawer: {
      titleField: "label", subtitleField: "kind", sections: propertySections,
      actions: [enterFloorplan, access, secure, repair, inspect, recordUpkeep],
    },
  }],
}];
