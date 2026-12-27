// CORE §§3.3, 9.3 #6, 15.4 #2, API §§4, 13.1 and UX §§4, 6.1, 11, 13.3.
// The Atlas owns the stage. Extensions own the details of their projected pins.
import atlas from "../../../../data-src/maps/atlas-presets.json";
import { combatOverlay } from "../combat/views-v3";
import { territoryOverlay } from "../collectives-governance/views-v3";
import { questOverlay } from "../oaths-quests/views-v3";
import { enterFloorplan, propertyDetailQueries, propertyOverlay, propertySections } from "../properties-strongholds/views-v3";
import { fleetOverlay } from "../vehicles/views-v3";
import { weatherOverlay } from "../weather/views-v3";
import {
  MAP_BACKINGS, MAP_SCALES, type ActionDrawerSpec, type MapCanvasNode, type MapOverlayProjection,
  type NamedQueryV3, type ViewSpecV3Document, type ViewSpecV3Field,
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

const sightlinesOverlay: MapOverlayProjection = {
  layerId: "sightlines", label: atlas.layers.sightlines.label, iconGlyph: atlas.layers.sightlines.iconGlyph,
  blueprintId: "travel-tactics", tableId: "tactical_positions", geometryField: "snappedPosM", placeRefField: "placeId",
  fogPolicy: "witnessed_only", semanticToken: "--tone-neg", defaultVisible: false,
  scales: ["settlement_compound", "interior_floorplan", "vehicle_vessel_interior"],
};
const overlays: readonly MapOverlayProjection[] = [
  fleetOverlay, propertyOverlay, territoryOverlay, weatherOverlay, questOverlay, combatOverlay, sightlinesOverlay,
];

const traveler: ViewSpecV3Field = {
  kind: "entity_query", key: "actorId", label: "Traveler", entityKinds: ["person"],
  required: true, autoBind: "$povEntityId", hiddenInVeilDown: true,
};
const place = {
  kind: "entity_query", key: "placeId", label: "Known place", entityKinds: ["place"],
  required: true, autoBind: "$activePlaceId",
} as const;
const dropPin: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.pin", label: "+ Drop Pin / Waypoint", title: "Mark a place",
  verb: "drop_waypoint", inputSchemaRef: "drop_waypoint", audience: "pov_actor", icon: "⚑", variant: "primary",
  fields: [
    traveler, place,
    { kind: "text", key: "label", label: "Name", required: true },
    { kind: "toggle_pill", key: "scale", label: "Scale", required: true,
      options: MAP_SCALES.map(id => ({ id, label: atlas.scales[id].label })) },
    { kind: "toggle_pill", key: "backing", label: "Map backing", required: true,
      options: MAP_BACKINGS.map(id => ({ id, label: atlas.backings[id].label })) },
    { kind: "entity_query", key: "imageAssetId", label: "Uploaded illustration",
      helpText: "Choose an image from Assets & Media for an illustrated map." },
    { kind: "number", key: "metersPerPixel", label: "Meters per pixel", min: 0.001, step: 0.001,
      helpText: "Calibrate the illustration against a known distance on the ruler." },
    { kind: "entity", key: "tileSourceId", label: "Local geographic tiles", options: [
      { id: atlas.backings.geographic_tiles.tileSource.defaultSourceId, label: atlas.backings.geographic_tiles.baseVector },
    ] },
  ],
  previewMode: "dry_run", submitLabel: "Mark place", writesManualWorldEdit: true,
};
const measure: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.measure", label: "Estimate Arrival", title: "Estimate a journey",
  verb: "measure_route_eta", inputSchemaRef: "measure_route_eta", audience: "pov_actor", icon: "↝",
  fields: [
    traveler,
    { kind: "entity_query", key: "routeId", label: "Route", blueprintTable: "travel-tactics:routes", required: true },
  ],
  previewMode: "none", submitLabel: "Estimate arrival", writesManualWorldEdit: false,
};
const annotate: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.note", label: "Annotate Known Place", title: "Add a place note",
  verb: "annotate_known_place", inputSchemaRef: "annotate_known_place", audience: "pov_actor",
  fields: [
    traveler,
    { kind: "entity_query", key: "pinId", label: "Pin", blueprintTable: "travel-tactics:map_pins", required: true },
    { kind: "text", key: "note", label: "Note", multiline: true, required: true },
  ],
  previewMode: "dry_run", submitLabel: "Save note", writesManualWorldEdit: true,
};
const toggleLayer: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.layer", label: "Map Layers", title: "Show or hide a layer",
  verb: "toggle_overlay_layer", inputSchemaRef: "toggle_overlay_layer", audience: "pov_actor",
  fields: [
    traveler,
    { kind: "entity", key: "layerId", label: "Layer", required: true,
      options: overlays.map(({ layerId, label }) => ({ id: layerId, label })) },
    { kind: "toggle", key: "visible", label: "Show on map", required: true },
  ],
  previewMode: "dry_run", submitLabel: "Update layer", writesManualWorldEdit: true,
};
const travelMode: ViewSpecV3Field = {
  kind: "toggle_pill", key: "way", label: "Travel by", options: [
    { id: "walk", label: "Foot" }, { id: "road", label: "Road" }, { id: "offroad", label: "Off road" },
    { id: "water", label: "Water" }, { id: "air", label: "Air" },
  ],
};
const setTravelMode: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.mode", label: "Travel Mode", title: "Choose how to travel",
  verb: "set_active_travel_mode", inputSchemaRef: "set_active_travel_mode", audience: "pov_actor",
  fields: [traveler, { ...travelMode, required: true }],
  previewMode: "dry_run", submitLabel: "Set travel mode", writesManualWorldEdit: true,
};
const planRoute: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.plan", label: "Plan Route", title: "Plan a journey",
  verb: "planRoute", inputSchemaRef: "planRoute", audience: "gm_steward",
  fields: [
    { ...traveler, key: "actorEntityId" }, { ...place, key: "fromPlaceId", label: "From" },
    { kind: "entity_query", key: "toPlaceId", label: "Destination", entityKinds: ["place"], required: true },
    { kind: "toggle_pill", key: "geometryMode", label: "Map", required: true, options: [
      { id: "node_route_map", label: "Places & routes" }, { id: "hex_grid", label: "Hexes" },
      { id: "metric_grid", label: "Floorplan" },
    ] },
    { kind: "text", key: "name", label: "Route name" },
    { kind: "number", key: "distanceKm", label: "Distance (km)", required: true, min: 0.001, step: 0.001 },
    travelMode,
    { kind: "toggle_pill", key: "pace", label: "Pace", options: [
      { id: "cautious", label: "Cautious" }, { id: "normal", label: "Normal" }, { id: "forced", label: "Forced" },
    ] },
  ],
  previewMode: "dry_run", submitLabel: "Plan route", writesManualWorldEdit: true,
};

const canvas: MapCanvasNode = {
  type: "MapCanvas", defaultScale: "world_region", supportedScales: MAP_SCALES,
  defaultBacking: "vector_geometry", supportedBackings: MAP_BACKINGS,
  tileSource: {
    originPolicy: "self", routeTemplate: "/api/v1/worlds/:w/branches/:b/atlas/tiles/:sourceId/:z/:x/:y",
    defaultSourceId: atlas.backings.geographic_tiles.tileSource.defaultSourceId,
    fallbackBacking: "vector_geometry", externalProxyOptInOnly: true,
  },
  fogPolicy: { serverFiltered: true, visitedDimLabelTemplate: "Last seen Turn #$turnSeq", omitUnseenInVeilDown: true },
  mobileContract: {
    activeStageTouchAction: "none", inlinePreviewTouchAction: "pan-y", minPinTapPx: 44, clusterOnZoomOut: true,
    halfSheetPinDetail: true, floatingScaleBreadcrumb: true, explicitMoveConfirm: true,
  },
  overlays, toolbarActions: [dropPin, measure, annotate, toggleLayer, planRoute],
  pinDetailDrawer: {
    titleField: "label",
    sections: [
      { id: "travel-tactics.place", title: "Place", fields: [
        { label: "Location", field: "placeId", format: "entity_link" },
        { label: "Notes", field: "note" }, { label: "Last seen on turn", field: "lastKnownTurn", format: "number" },
      ] },
      ...propertySections,
      { id: "travel-tactics.route", title: "Journey", fields: [
        { label: "Next stop", field: "nextStop" },
        { label: "Distance left (km)", field: "remainingKm", format: "number" },
        { label: "Time left", field: "remainingHours", format: "duration" },
      ] },
      { id: "travel-tactics.reach", title: "Sight & sound", fields: [
        { label: "Line of sight (m)", field: "sightlineMeters", format: "number" },
        { label: "Background noise", field: "acousticSummary" },
        { label: "Door", field: "traversal" }, { label: "Light", field: "lightingLevel" },
        { label: "Sound lost (decibels)", field: "attenuationDb", format: "number" },
        { label: "Reach (m)", field: "reachMeters", format: "number" },
      ] },
      { id: "travel-tactics.weather", title: "Local sky", fields: [
        { label: "Weather", field: "sensorySummary" }, { label: "Temperature (°C / °F)", field: "temperature" },
        { label: "Visibility (m)", field: "visibilityMeters", format: "number" },
      ] },
    ],
    actions: [
      { kind: "open_mind", id: "travel-tactics.mind", label: "Open Mind →", entityField: "actorEntityId" },
      enterFloorplan,
      { kind: "jump_atlas", id: "travel-tactics.board", label: "View Interior", placeField: "interiorPlaceId" },
      { kind: "pin_to_caseboard", id: "travel-tactics.clue", label: "Pin to Caseboard",
        sourceKind: "entity", recordArg: "placeId" },
    ],
  },
};

const identity = {
  version: 3, blueprintId: "travel-tactics", workspaceAppId: "atlas-maps", suiteId: "space-world",
  partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Open Atlas & Maps in Full Studio to drop a pin, check your arrival time or add a note.",
} as const;
const location: NamedQueryV3 = {
  tableId: "fog_snapshots", filters: { ownerEntityId: "$povEntityId", placeId: "$activePlaceId" },
  lens: "witnessed_only", sortBy: "sortNum", direction: "desc", limit: 1,
};
const routes: NamedQueryV3 = {
  tableId: "routes", filters: { ownerEntityId: "$povEntityId", statusKey: ["Planned", "Traveling"] },
  lens: "witnessed_only", sortBy: "sortText", limit: 25,
};
const stageQueries = {
  preferences: { tableId: "map_preferences", filters: { ownerEntityId: "$povEntityId" }, lens: "witnessed_only", limit: 1 },
  layers: { tableId: "fog_snapshots", filters: { ownerEntityId: "$povEntityId" },
    lens: "witnessed_only", sortBy: "sortNum", direction: "desc", limit: 25 },
  pins: { tableId: "map_pins", filters: { ownerEntityId: "$povEntityId" },
    lens: "witnessed_only", sortBy: "sortText", limit: 50 },
  routes,
} as const;
const scopeSwitcher = {
  enabled: true, defaultScope: "pov", povLabelTemplate: "My Atlas ($povName)", worldLabel: "Whole World",
} as const;

export const travelTacticsViewsV3: readonly ViewSpecV3Document[] = [
  {
    ...identity, specId: "atlas", title: "Atlas & Maps", hostSlot: "world.systems.workspace",
    extendsWorkspace: { target: "kernel:atlas", priority: 10 }, audiences: ["pov_actor", "gm_steward", "author_horizon"],
    mapOverlayProjections: [sightlinesOverlay],
    queries: {
      ...stageQueries, ...propertyDetailQueries, location,
      stops: { tableId: "waypoints", filters: { parentRecordId: "$selectedId", statusKey: "ahead" },
        sortBy: "sortNum", lens: "witnessed_only", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", workspaceAppId: "atlas-maps", suiteId: "space-world",
      header: {
        type: "PortfolioHeader", hero: { label: "Current location", valueBind: "location.anchorZone" },
        kpis: [
          { label: "Travel mode", valueBind: "preferences.way", mobilePriority: true },
          { label: "Next stop", valueBind: "routes.nextStop", mobilePriority: true },
          { label: "Time left", valueBind: "routes.remainingHours", format: "duration", mobilePriority: true },
        ],
        scopeSwitcher, toolbarActions: [setTravelMode],
      },
      tabs: {
        type: "TabGroup", defaultTabId: "atlas", localHorizontalScroll: true, tabs: [
          { id: "atlas", label: "Map", icon: "◎", nodes: [canvas] },
          { id: "journeys", label: "Journeys", icon: "↝", nodes: [{
            type: "CardGrid", query: "routes", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: {
              idField: "routeId", titleField: "label", subtitleField: "traveler", badgeField: "status",
              metrics: [
                { label: "Next stop", field: "nextStop" },
                { label: "Distance left (km)", field: "remainingKm", format: "number" },
                { label: "Time left", field: "remainingHours", format: "duration" },
              ],
              footerAction: { kind: "jump_atlas", id: "travel-tactics.destination", label: "Show Destination",
                placeField: "toPlaceId" },
            },
            emptyNotice: { type: "EmptyNotice", title: "No journeys under way",
              body: "Planned routes and journeys in progress will appear here.", primaryAction: planRoute },
          }] },
        ],
      },
      detailDrawer: {
        titleField: "label", subtitleField: "traveler",
        sections: [{ id: "travel-tactics.stops", title: "Upcoming stops", query: "stops", fields: [
          { label: "Stop", field: "placeId", format: "entity_link" }, { label: "Travel by", field: "way" },
          { label: "Distance (km)", field: "distanceKm", format: "number" },
          { label: "Travel time", field: "hours", format: "duration" },
        ] }],
        actions: [{ kind: "jump_atlas", id: "travel-tactics.start", label: "Show on Map", placeField: "placeId" }],
      },
    }],
  },
  {
    ...identity, specId: "route", title: "Atlas layers", hostSlot: "world.atlas.lens",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    queries: { ...stageQueries, ...propertyDetailQueries }, mapOverlayProjections: [sightlinesOverlay], nodes: [canvas],
  },
  {
    ...identity, specId: "estimate", title: "Location & Atlas", hostSlot: "play.pov.folio",
    audiences: ["pov_actor"], queries: { location, routes: { ...routes, limit: 1 } },
    nodes: [{
      type: "WorkspaceShell", workspaceAppId: "atlas-maps", suiteId: "space-world",
      quickDockTile: { tileId: "location", label: "Location & Atlas", icon: "◎", workspaceAppId: "atlas-maps",
        primaryBind: "location.anchorZone", secondaryBind: "routes.nextStop" },
      header: {
        type: "PortfolioHeader", hero: { label: "Location", valueBind: "location.anchorZone" },
        kpis: [{ label: "Next stop", valueBind: "routes.nextStop", mobilePriority: true }],
        scopeSwitcher: { ...scopeSwitcher, enabled: false },
        toolbarActions: [{ kind: "navigate", id: "travel-tactics.open", label: "Open Atlas & Maps",
          targetWorkspaceAppId: "atlas-maps", targetSpecId: "atlas", targetTabId: "atlas" }],
      },
      body: [{ type: "KeyValueList", dense: true, entries: [
        { label: "Journey", valueBind: "routes.label" },
        { label: "Time left", valueBind: "routes.remainingHours", format: "duration" },
      ] }],
    }],
  },
];
