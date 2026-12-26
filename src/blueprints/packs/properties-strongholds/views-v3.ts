// CORE §§3.3, 15.4 and UX §§4, 6.1–2, 13.3. A pin and a portfolio
// card open the same holding. Physical contents stay in Belongings.
import atlas from "../../../../data-src/maps/atlas-presets.json";
import type {
  ActionDrawerSpec, DetailSectionSpec, MapOverlayProjection, RowActionSpec, ViewSpecV3Document, ViewSpecV3Field,
} from "../views-v3-contract";

export const propertyOverlay: MapOverlayProjection = {
  layerId: "properties", label: atlas.layers.properties.label, iconGlyph: atlas.layers.properties.iconGlyph,
  blueprintId: "properties-strongholds", tableId: "property_record", geometryField: "placeId", placeRefField: "placeId",
  fogPolicy: "last_known_turn", semanticToken: "--tone-pos", defaultVisible: true,
  scales: ["world_region", "settlement_compound"],
};

const actor: ViewSpecV3Field = {
  kind: "entity_query", key: "actorEntityId", label: "Acting as", entityKinds: ["person"],
  autoBind: "$povEntityId", required: true,
};
const access: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.access", label: "Manage Access & Keys", title: "Manage Access & Keys",
  verb: "manage_access_key", inputSchemaRef: "manage_access_key", audience: "pov_actor",
  requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "dry_run",
  fields: [
    actor,
    { kind: "toggle_pill", key: "action", label: "Access", required: true, options: [
      { id: "grant", label: "Grant" }, { id: "revoke", label: "Revoke" },
    ] },
    { kind: "entity_query", key: "granteeEntityId", label: "Person", entityKinds: ["person"],
      helpText: "Choose a person or an office. Access granted to an office follows its holder." },
    { kind: "entity_query", key: "officeId", label: "Office", blueprintTable: "collectives-governance:offices" },
    { kind: "entity_query", key: "keyEntityId", label: "Key", entityKinds: ["item"] },
    { kind: "entity_query", key: "roomPlaceId", label: "Limit to room", entityKinds: ["place"] },
    { kind: "date_story", key: "validUntilClockMs", label: "Access ends", includeTime: true },
  ],
  submitLabel: "Update access", writesManualWorldEdit: true,
};
const secure: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.secure", label: "Update Security Posture", title: "Update Security Posture",
  verb: "update_security_posture", inputSchemaRef: "update_security_posture", audience: "pov_actor",
  requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "dry_run",
  fields: [
    actor,
    { kind: "toggle_pill", key: "posture", label: "Entry", required: true, options: [
      { id: "open", label: "Open" }, { id: "restricted", label: "Restricted" }, { id: "locked", label: "Locked" },
    ] },
    { kind: "text", key: "note", label: "Security arrangements", multiline: true },
  ],
  submitLabel: "Update security", writesManualWorldEdit: true,
};
const repair: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.repair", label: "Authorize Repair or Upgrade",
  title: "Authorize Repair or Upgrade", verb: "authorize_repair_upgrade", inputSchemaRef: "authorize_repair_upgrade",
  audience: "pov_actor", requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "dry_run",
  fields: [
    actor,
    { kind: "toggle_pill", key: "kind", label: "Type of work", required: true, options: [
      { id: "repair", label: "Repair" }, { id: "upgrade", label: "Upgrade" },
    ] },
    { kind: "text", key: "description", label: "Work to authorize", required: true, multiline: true },
    { kind: "currency", key: "amountMinor", label: "Amount", currencyKey: "currency", required: true,
      minMajor: 0, helpText: "Use the currency shown on the deed or lease." },
  ],
  submitLabel: "Authorize work", writesManualWorldEdit: true,
};
const inspect: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.inspect", label: "Inspect Room Stash", title: "Inspect Room Stash",
  verb: "inspect_room_stash", inputSchemaRef: "inspect_room_stash", audience: "pov_actor",
  requiredAuthorityGrant: "property_access", recordArg: "propertyId", previewMode: "none",
  fields: [
    actor,
    { kind: "entity_query", key: "stashId", label: "Room stash", blueprintTable: "properties-strongholds:room_stash_link",
      required: true, helpText: "Open the linked container in Belongings to move items." },
  ],
  submitLabel: "Inspect stash", writesManualWorldEdit: false,
};
const register: ActionDrawerSpec = {
  kind: "drawer", id: "properties-strongholds.register", label: "Register Property", title: "Register Property",
  verb: "register_property", inputSchemaRef: "register_property", audience: "gm_steward", previewMode: "dry_run",
  fields: [
    { kind: "text", key: "label", label: "Property name", required: true },
    { kind: "entity_query", key: "placeId", label: "Location", entityKinds: ["place"], required: true },
    { kind: "entity_query", key: "holderEntityId", label: "Held by", entityKinds: ["person", "collective"], required: true },
    { kind: "toggle_pill", key: "tenure", label: "Tenure", required: true, options: [
      { id: "deed", label: "Deed" }, { id: "lease", label: "Lease" },
    ] },
    { kind: "text", key: "terms", label: "Terms", multiline: true },
    { kind: "date_story", key: "expiresAtClockMs", label: "Lease ends" },
    { kind: "text", key: "currency", label: "Currency", required: true },
    { kind: "currency", key: "valuationMinor", label: "Valuation", currencyKey: "currency", minMajor: 0 },
    { kind: "currency", key: "upkeepMinor", label: "Upkeep per period", currencyKey: "currency", minMajor: 0 },
    { kind: "duration", key: "upkeepIntervalDays", label: "Upkeep interval", unit: "days", min: 1 },
    { kind: "entity_query", key: "floorplanPlaceId", label: "Entrance floor", entityKinds: ["place"] },
  ],
  submitLabel: "Register property", writesManualWorldEdit: true,
};

export const enterFloorplan: RowActionSpec = {
  kind: "jump_atlas", id: "properties-strongholds.enter", label: "Enter Floorplan", placeField: "floorplanPlaceId",
};

// Resolve child queries only for the selected property, on the same read cut as the pin.
export const propertySections: readonly DetailSectionSpec[] = [
  {
    id: "properties-strongholds.tenure", title: "Deed / Lease", fields: [
      { label: "Held by", field: "holderEntityId", format: "entity_link" },
      { label: "Tenure", field: "tenure" },
      { label: "Terms", field: "terms" },
      { label: "Lease ends", field: "expiresAtClockMs", format: "date_story" },
      { label: "Valuation", field: "valuationMinor", format: "currency" },
      { label: "Upkeep per period", field: "upkeepMinor", format: "currency" },
    ],
  },
  {
    id: "properties-strongholds.upkeep", title: "Upkeep", query: "upkeep", fields: [
      { label: "Work", field: "label" },
      { label: "Amount", field: "amountMinor", format: "currency" },
      { label: "Next due", field: "dueAtClockMs", format: "date_story" },
    ],
  },
  {
    id: "properties-strongholds.keys", title: "Access & Keys", query: "keys", fields: [
      { label: "Authorized person", field: "granteeEntityId", format: "entity_link" },
      { label: "Authorized office", field: "officeTitle" },
      { label: "Key", field: "keyEntityId", format: "entity_link" },
      { label: "Room", field: "roomPlaceId", format: "entity_link" },
      { label: "Until", field: "validUntilClockMs", format: "date_story" },
    ],
  },
  {
    id: "properties-strongholds.stashes", title: "Room Stashes", query: "stashes", fields: [
      { label: "Room", field: "roomPlaceId", format: "entity_link" },
      { label: "Open in Belongings", field: "containerEntityId", format: "entity_link" },
      { label: "Last checked", field: "lastCheckedLabel" },
    ],
  },
  {
    id: "properties-strongholds.security", title: "Security Posture", query: "security", fields: [
      { label: "Entry", field: "posture" }, { label: "Arrangements", field: "note" },
    ],
  },
];

export const propertyDetailQueries = {
  keys: { tableId: "access_grant", filters: { parentRecordId: "$selectedId" }, lens: "witnessed_only", limit: 25 },
  upkeep: { tableId: "upkeep_schedule", filters: { parentRecordId: "$selectedId" },
    lens: "presumed_self", sortBy: "sortNum", limit: 25 },
  stashes: { tableId: "room_stash_link", filters: { parentRecordId: "$selectedId" }, lens: "presumed_self", limit: 25 },
  security: { tableId: "security_posture", filters: { parentRecordId: "$selectedId" }, lens: "witnessed_only", limit: 1 },
} as const;

export const propertiesStrongholdsViewsV3: readonly ViewSpecV3Document[] = [{
  version: 3, specId: "properties", blueprintId: "properties-strongholds", title: "Property Portfolio",
  workspaceAppId: "atlas-maps", suiteId: "space-world", hostSlot: "world.systems.workspace",
  extendsWorkspace: { target: "atlas-maps:atlas", tabId: "properties", priority: 20 },
  audiences: ["pov_actor", "gm_steward"], partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Open a holding in Atlas & Maps to manage access, security and repairs.",
  mapOverlayProjections: [propertyOverlay],
  queries: {
    holdings: { tableId: "property_record", lens: "presumed_self", sortBy: "sortText", limit: 25 },
    count: { tableId: "property_record", lens: "presumed_self", aggregate: "count" },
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
        idField: "propertyId", titleField: "label", subtitleField: "tenure", badgeField: "securityLabel",
        statusToneMap: { open: "pos", restricted: "warn", locked: "neg" },
        metrics: [
          { label: "Valuation", field: "valuationMinor", format: "currency" },
          { label: "Upkeep", field: "upkeepMinor", format: "currency" },
          { label: "Next due", field: "nextDueAtClockMs", format: "date_story" },
        ],
        footerAction: enterFloorplan,
      },
      emptyNotice: { type: "EmptyNotice", title: "No properties in this portfolio",
        body: "The places you own, lease or manage through an office will appear here." },
    }],
    detailDrawer: {
      titleField: "label", subtitleField: "tenure", sections: propertySections,
      actions: [enterFloorplan, access, secure, repair, inspect],
    },
  }],
}];
