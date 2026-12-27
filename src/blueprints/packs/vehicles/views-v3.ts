// CORE §15.4 and UX §§4, 13.3, 13.9. Each ride links back to the last place the viewer knew.
import { defineViewSpecV3, type MapOverlayProjection, type ViewSpecV3Document, type ActionDrawerSpec } from "../views-v3-contract";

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
  quickDockTile: { workspaceAppId: "fleet-transit", title: "Fleet & Transit", summarySlot: "vehicle", order: 3 },
  entityInspectorTargets: [{
    entityKind: "vehicle", workspaceAppId: "fleet-transit", targetSpecId: "fleet", priority: 100, label: "Fleet & Transit",
  }],
} as const satisfies PackStudioBindings;

export const fleetOverlay: MapOverlayProjection = {
  layerId: "fleet", label: "Fleet", blueprintId: "vehicles", tableId: "vehicle_sightings",
  geometryField: "geometry", placeRefField: "observedPlaceId", fogPolicy: "last_known_turn",
  iconGlyph: "⚓", semanticToken: "--tone-info", defaultVisible: true,
  scales: ["world_region", "settlement_compound", "interior_floorplan"],
};

const workspace = { suiteId: "material-economy", workspaceAppId: "fleet-transit" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "vehicles", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const vehicle = { kind: "entity_query", key: "vehicleRecordId", label: "Vehicle", blueprintTable: "vehicles:vehicle_sightings", required: true } as const;
const currentRide = { ...vehicle, required: false, helpText: "Leave blank to use your chosen ride." } as const;
const destination = { kind: "entity_query", key: "destinationPlaceId", label: "Destination", entityKinds: ["place"], required: true } as const;
const selectRide: ActionDrawerSpec = {
  ...edit, id: "selectRide", label: "Choose ride", title: "Choose ride", variant: "primary",
  verb: "select_active_ride", inputSchemaRef: "select_active_ride",
  fields: [actor, vehicle],
  submitLabel: "Use this ride",
};
const board: ActionDrawerSpec = {
  ...edit, id: "board", label: "Board", title: "Board a vehicle", defaults: { action: "board" },
  verb: "board_or_disembark", inputSchemaRef: "board_or_disembark",
  fields: [
    actor, currentRide,
    { key: "role", kind: "toggle_pill", label: "Role aboard", options: [
      { id: "driver", label: "Driver" }, { id: "crew", label: "Crew" }, { id: "passenger", label: "Passenger" },
    ] },
  ],
  submitLabel: "Board",
};
const disembark: ActionDrawerSpec = {
  ...edit, id: "disembark", label: "Disembark", title: "Leave a vehicle", defaults: { action: "disembark" },
  verb: "board_or_disembark", inputSchemaRef: "board_or_disembark",
  fields: [actor, currentRide],
  submitLabel: "Disembark",
};
const journey = [
  destination,
  { key: "distanceKm", label: "Distance in kilometres", kind: "number", min: 0, required: true },
  { key: "note", label: "Trip notes", kind: "text", multiline: true },
] as const;
const dispatch: ActionDrawerSpec = {
  ...edit, id: "dispatch", label: "Dispatch driver", title: "Dispatch driver",
  verb: "dispatch_driver", inputSchemaRef: "dispatch_driver", requiredAuthorityGrant: "fleet_dispatch",
  fields: [
    actor, currentRide, { kind: "entity_query", key: "driverEntityId", label: "Driver", entityKinds: ["person"], required: true },
    ...journey,
  ],
  submitLabel: "Dispatch driver",
};
const service: ActionDrawerSpec = {
  ...edit, id: "service", label: "Refuel or repair", title: "Refuel or repair",
  verb: "refuel_or_maintain", inputSchemaRef: "refuel_or_maintain",
  recordArg: "vehicleRecordId",
  fields: [
    actor, { key: "action", kind: "toggle_pill", label: "Service", required: true,
      options: [{ id: "refuel", label: "Refuel or charge" }, { id: "repair", label: "Repair" }] },
    { key: "amountPct", kind: "number", min: 1, max: 100, label: "Amount to restore (%)", required: true },
  ],
  submitLabel: "Record service",
};
const trip: ActionDrawerSpec = {
  ...edit, id: "trip", label: "Log trip", title: "Log trip",
  verb: "log_trip", inputSchemaRef: "log_trip",
  fields: [actor, currentRide, ...journey],
  submitLabel: "Log trip",
};
const cargo: ActionDrawerSpec = {
  ...edit, id: "cargo", label: "Load cargo", title: "Load cargo",
  verb: "stashInCompartment", inputSchemaRef: "stashInCompartment",
  audience: "gm_steward",
  fields: [
    { ...actor, key: "actorEntityId" }, { key: "itemEntityId", label: "Item", kind: "entity_query", entityKinds: ["item", "container"], required: true },
    { key: "compartmentId", label: "Compartment", kind: "entity_query", blueprintTable: "vehicles:compartments", required: true },
  ],
  submitLabel: "Load cargo",
};

const aboard = {
  tableId: "passengers", filters: { ownerEntityId: "$povEntityId", statusKey: "boarded" }, limit: 1,
} as const;
const sightings = {
  tableId: "vehicle_sightings", filters: { ownerEntityId: "$povEntityId" }, lens: "witnessed_only",
} as const;
const fleet = { ...sightings, sortBy: "sortText", limit: 25 } as const;
const cargoLink = {
  kind: "navigate", id: "belongings", label: "Move belongings", targetWorkspaceAppId: "belongings-wardrobe", targetTabId: "storage",
} as const;

export const vehicleViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "fleet", title: "Fleet & Transit", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward"],
    queries: {
      fleet, aboard,
      vehicles: { ...sightings, aggregate: "count" },
      parked: { ...sightings, aggregate: "count", filters: { ...sightings.filters, statusKey: "Parked" } },
      fleetRecords: { tableId: "fleet_records", lens: "legal_omniscient", veilOpenOnly: true, sortBy: "sortText", limit: 25 },
      passengers: { tableId: "passengers", sortBy: "sortText", limit: 25, filters: { statusKey: "boarded" } },
      riders: { tableId: "passengers", aggregate: "count", filters: { statusKey: "boarded" } },
      compartments: { tableId: "compartments", sortBy: "sortText", limit: 25, lens: "presumed_self" },
      trips: { tableId: "trip_logs", lens: "presumed_self", filters: { ownerEntityId: "$povEntityId" }, sortBy: "sortNum", direction: "desc", limit: 25 },
    },
    mapOverlayProjections: [fleetOverlay],
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "On board", valueBind: "aboard.vehicleLabel", format: "text" },
        kpis: [
          { label: "Vehicles", valueAgg: "vehicles", mobilePriority: true },
          { label: "Parked", valueAgg: "parked", mobilePriority: true },
          { label: "People aboard", valueAgg: "riders", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Fleet ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, grants: ["fleet_dispatch"], personalLabel: "Myself" },
        toolbarActions: [selectRide, board, disembark, dispatch, trip],
      },
      quickDockTile: { tileId: "ride", label: "Active ride", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "aboard.vehicleLabel", secondaryBind: "aboard.placeLabel", icon: "route" },
      tabs: { type: "TabGroup", defaultTabId: "garage", localHorizontalScroll: true, tabs: [
        { id: "garage", label: "Garage / Fleet", nodes: [
          { type: "CardGrid", query: "fleet", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: { idField: "vehicleRecordId", titleField: "label", subtitleField: "observedPlaceLabel", badgeField: "statusLabel",
              avatarEntityField: "vehicleEntityId", metrics: [
                { label: "Propulsion", field: "propulsion" }, { label: "Last seen turn", field: "observedTurnSeq", format: "number" },
              ],
              gauges: [
                { label: "Fuel or charge", currentField: "fuelPct", maxLiteral: 100, unit: "%",
                  toneThresholds: [{ below: 10, tone: "neg" }, { below: 25, tone: "warn" }] },
                { label: "Condition", currentField: "conditionPct", maxLiteral: 100, unit: "%",
                  toneThresholds: [{ below: 25, tone: "neg" }, { below: 50, tone: "warn" }] },
              ], footerAction: { kind: "jump_atlas", id: "locate", label: "Show on Atlas", placeField: "observedPlaceId" } },
            rowActions: [service],
            emptyNotice: { type: "EmptyNotice", title: "No vehicles seen yet", body: "Vehicles appear here with their last known locations." } },
        ] },
        { id: "cargo", label: "Cargo & Trunks", nodes: [
          { type: "Callout", tone: "info", title: "Pack or unload",
            body: "Open Belongings to move gear between your bags, vehicles and storage.", actions: [cargoLink] },
          { type: "TransferAndSlotBoard", mobileMoveSheetLabel: "Move to…",
            containers: [{ id: "vehicle_trunks", label: "Cargo spaces", query: "compartments",
              capacityUsedField: "loadKg", capacityMaxField: "capacityKg", unit: "kg",
              presumedLensNote: "Loads reflect the contents you last checked." }],
            transferAction: cargo,
            emptyNotice: { type: "EmptyNotice", title: "No cargo spaces", body: "Accessible compartments appear here with their remaining capacity." } },
        ] },
        { id: "trips", label: "Passengers & Trips", nodes: [
          { type: "LedgerTable", query: "passengers", primaryColumn: "label", secondaryColumn: "vehicleLabel",
            columns: [
              { key: "label", label: "Person" },
              { key: "vehicleLabel", label: "Vehicle" },
              { key: "role", label: "Role" },
              { key: "placeLabel", label: "Location" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No one aboard", body: "Board a vehicle to see its passengers.", primaryAction: board } },
          { type: "LedgerTable", query: "trips", primaryColumn: "worldClockMs", secondaryColumn: "distanceKm",
            columns: [
              { key: "worldClockMs", label: "Travelled on", format: "date_story" },
              { key: "distanceKm", label: "Distance (km)", format: "number" },
              { key: "fuelUsedPct", label: "Fuel or charge used (%)", format: "number" },
              { key: "note", label: "Notes" },
            ],
            rowActions: [
              { kind: "jump_atlas", id: "arrival", label: "Show destination", placeField: "destinationPlaceId" }],
            emptyNotice: { type: "EmptyNotice", title: "No trips yet", body: "Record a trip to trace your route.", primaryAction: trip } },
        ] },
      ] },
      detailDrawer: { titleField: "label", subtitleField: "statusLabel", sections: [
        { id: "tripDetails", title: "Last sighting", query: "fleet", fields: [
          { label: "Location", field: "observedPlaceLabel" }, { label: "Propulsion", field: "propulsion" },
          { label: "Last seen turn", field: "observedTurnSeq", format: "number" },
          { label: "Last seen at", field: "observedClockMs", format: "date_story" },
        ] },
        { id: "vehicleDetails", title: "Fleet record", query: "fleetRecords", veilOpenOnly: true, fields: [
          { label: "Type", field: "vehicleClass" },
          { label: "Cargo capacity in kilograms", field: "cargoCapacityKg", format: "number" },
          { label: "Distance travelled in kilometres", field: "odometerKm", format: "number" },
          { label: "Registration", field: "registrationNote" },
          { label: "Interior", field: "interiorPlaceId", format: "entity_link" },
        ] },
      ], actions: [service] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "aboard", title: "My ride", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { aboard, fleet },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "On board", valueBind: "aboard.vehicleLabel" },
      { label: "Location", valueBind: "aboard.placeLabel" },
      { label: "Role", valueBind: "aboard.role" },
    ] },
      { type: "LedgerTable", query: "fleet", primaryColumn: "label", secondaryColumn: "observedPlaceLabel",
        columns: [
          { key: "label", label: "Vehicle" },
          { key: "observedPlaceLabel", label: "Last known location" },
          { key: "conditionPct", label: "Condition (%)" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "No vehicles seen yet", body: "Vehicles appear here with their last known locations." } },
    ],
  }),
];
