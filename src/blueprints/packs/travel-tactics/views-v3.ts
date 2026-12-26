// CORE §§3.3, 9.3 #6, 15.4 #2, API §4 and UX §§4, 6.1, 11, 13.3.
// The Atlas owns the stage. Extensions own the details of their projected pins.
import atlas from "../../../../data-src/maps/atlas-presets.json";
import { enterFloorplan, propertyOverlay } from "../properties-strongholds/views-v3";
import { weatherOverlay } from "../weather/views-v3";
import {
  MAP_BACKINGS, MAP_SCALES, type ActionDrawerSpec, type MapCanvasNode, type MapOverlayProjection,
  type NamedQueryV3, type ViewSpecV3Document, type ViewSpecV3Field,
} from "../views-v3-contract";

const landscape = ["world_region", "settlement_compound"] as const;
const overlays: readonly MapOverlayProjection[] = [
  {
    layerId: "fleet", label: atlas.layers.fleet.label, iconGlyph: atlas.layers.fleet.iconGlyph,
    blueprintId: "vehicles", tableId: "fleet_records", geometryField: "placeId", placeRefField: "placeId",
    fogPolicy: "last_known_turn", semanticToken: "--tone-info", defaultVisible: true, scales: landscape,
  },
  propertyOverlay,
  {
    layerId: "territories", label: atlas.layers.territories.label, iconGlyph: atlas.layers.territories.iconGlyph,
    blueprintId: "collectives-governance", tableId: "jurisdiction_law", geometryField: "geometry", placeRefField: "placeId",
    fogPolicy: "public_territory", semanticToken: "--accent", defaultVisible: false, scales: landscape,
  },
  weatherOverlay,
  {
    layerId: "quests", label: atlas.layers.quests.label, iconGlyph: atlas.layers.quests.iconGlyph,
    blueprintId: "oaths-quests", tableId: "commitment_record", geometryField: "placeId", placeRefField: "placeId",
    fogPolicy: "last_known_turn", semanticToken: "--tone-warn", defaultVisible: true, scales: MAP_SCALES,
  },
  {
    layerId: "sightlines", label: atlas.layers.sightlines.label, iconGlyph: atlas.layers.sightlines.iconGlyph,
    blueprintId: "travel-tactics", tableId: "tactical_positions", geometryField: "snappedPosM", placeRefField: "placeId",
    fogPolicy: "witnessed_only", semanticToken: "--tone-neg", defaultVisible: false,
    scales: ["settlement_compound", "interior_floorplan", "vehicle_vessel_interior"],
  },
];

const traveler: ViewSpecV3Field = {
  kind: "entity_query", key: "actorEntityId", label: "Traveler", entityKinds: ["person"],
  required: true, autoBind: "$povEntityId",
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
    { kind: "toggle_pill", key: "kind", label: "Mark as", required: true, options: [
      { id: "pin", label: "Pin" }, { id: "waypoint", label: "Waypoint" },
    ] },
    { kind: "text", key: "label", label: "Name", required: true },
    { kind: "text", key: "note", label: "What to remember", multiline: true },
  ],
  defaults: { kind: "pin" }, previewMode: "dry_run", submitLabel: "Mark place", writesManualWorldEdit: true,
};
const measure: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.measure", label: "Measure / Plan Route (ETA)", title: "Estimate a journey",
  verb: "measure_route_eta", inputSchemaRef: "measure_route_eta", audience: "pov_actor", icon: "↝",
  fields: [
    traveler, { ...place, key: "fromPlaceId", label: "From" },
    { kind: "entity_query", key: "toPlaceId", label: "Destination", entityKinds: ["place"], required: true },
    { kind: "toggle_pill", key: "way", label: "Travel by", required: true, options: [
      { id: "walk", label: "Foot" }, { id: "road", label: "Road" }, { id: "offroad", label: "Off road" },
      { id: "water", label: "Water" }, { id: "air", label: "Air" },
    ] },
    { kind: "toggle_pill", key: "pace", label: "Pace", required: true, options: [
      { id: "cautious", label: "Cautious" }, { id: "normal", label: "Normal" }, { id: "forced", label: "Forced" },
    ] },
    { kind: "duration", key: "stopMinutes", label: "Time at stops", unit: "minutes", min: 0,
      helpText: "Include breaks in the arrival estimate. Measuring a route leaves you in place." },
  ],
  defaults: { pace: "normal" }, previewMode: "none", submitLabel: "Estimate arrival", writesManualWorldEdit: false,
};
const annotate: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.note", label: "Annotate Known Place", title: "Add a place note",
  verb: "annotate_known_place", inputSchemaRef: "annotate_known_place", audience: "pov_actor",
  fields: [traveler, place, { kind: "text", key: "note", label: "Note", multiline: true, required: true }],
  previewMode: "dry_run", submitLabel: "Save note", writesManualWorldEdit: true,
};
const editMap: ActionDrawerSpec = {
  kind: "drawer", id: "travel-tactics.edit", label: "Edit Map", title: "Edit Map",
  verb: "edit_map", inputSchemaRef: "edit_map", audience: "gm_steward",
  fields: [
    { ...place, label: "Place" },
    { kind: "entity_query", key: "layerId", label: "Layer", blueprintTable: "travel-tactics:map_layer" },
    { kind: "text", key: "label", label: "Layer name", required: true },
    { kind: "toggle_pill", key: "scale", label: "Scale", required: true,
      options: MAP_SCALES.map(id => ({ id, label: atlas.scales[id].label })) },
    { kind: "toggle_pill", key: "backing", label: "Map backing", required: true,
      options: MAP_BACKINGS.map(id => ({ id, label: atlas.backings[id].label })) },
    { kind: "toggle_pill", key: "geometryMode", label: "Geometry", options: [
      { id: "node_route_map", label: "Places & routes" }, { id: "hex_grid", label: "Hexes" },
      { id: "metric_grid", label: "Floorplan" },
    ] },
    { kind: "number", key: "metersPerPixel", label: "Meters per pixel", min: 0, step: 0.001,
      helpText: "Calibrate an uploaded illustration against a known distance on the ruler." },
    { kind: "entity_query", key: "sourceId", label: "Local tile source", blueprintTable: "travel-tactics:tile_source_ref" },
  ],
  previewMode: "dry_run", submitLabel: "Save layer", writesManualWorldEdit: true,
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
  overlays, toolbarActions: [dropPin, measure, annotate, editMap],
  pinDetailDrawer: {
    titleField: "label", subtitleField: "placeLabel",
    sections: [
      { id: "travel-tactics.place", title: "Place", fields: [
        { label: "Location", field: "placeId", format: "entity_link" },
        { label: "Notes", field: "note" }, { label: "Last seen", field: "lastSeenLabel" },
      ] },
      { id: "travel-tactics.route", title: "Journey", fields: [
        { label: "Next stop", field: "nextStop" },
        { label: "Distance left (km)", field: "remainingKm", format: "number" },
        { label: "Time left", field: "remainingHours", format: "duration" },
      ] },
      { id: "travel-tactics.reach", title: "Sight & sound", fields: [
        { label: "Line of sight (m)", field: "sightlineMeters", format: "number" },
        { label: "Background noise", field: "acousticSummary" },
        { label: "Door", field: "traversal" }, { label: "Light", field: "lightingLevel" },
        { label: "Sound lost (dB)", field: "attenuationDb", format: "number" },
        { label: "Reach (m)", field: "reachMeters", format: "number" },
      ] },
      { id: "travel-tactics.weather", title: "Local sky", fields: [
        { label: "Weather", field: "sensorySummary" }, { label: "Temperature (°C / °F)", field: "temperature" },
        { label: "Visibility (m)", field: "visibilityMeters", format: "number" },
      ] },
    ],
    actions: [
      { kind: "open_mind", id: "travel-tactics.mind", label: "Open Mind", entityField: "actorEntityId" },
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
  readOnlyCopy: "Open Atlas & Maps in Full Studio to drop a pin, plan a route or add a note.",
} as const;
const location: NamedQueryV3 = {
  tableId: "map_layer", filters: { placeId: "$activePlaceId" }, lens: "witnessed_only", sortBy: "sortText", limit: 1,
};
const routes: NamedQueryV3 = {
  tableId: "routes", filters: { ownerEntityId: "$povEntityId", statusKey: ["Planned", "Traveling"] },
  lens: "witnessed_only", sortBy: "sortText", limit: 25,
};
const stageQueries = {
  layers: { tableId: "map_layer", lens: "witnessed_only", sortBy: "sortText", limit: 25 },
  pins: { tableId: "map_pin", lens: "witnessed_only", sortBy: "sortText", limit: 50 },
  routes,
} as const;
const scopeSwitcher = {
  enabled: true, defaultScope: "pov", povLabelTemplate: "My Atlas ($povName)", worldLabel: "Whole World",
} as const;

export const travelTacticsViewsV3: readonly ViewSpecV3Document[] = [
  {
    ...identity, specId: "atlas", title: "Atlas & Maps", hostSlot: "world.systems.workspace",
    extendsWorkspace: { target: "kernel:atlas", priority: 10 }, audiences: ["pov_actor", "gm_steward"],
    mapOverlayProjections: overlays,
    queries: {
      ...stageQueries, location,
      stops: { tableId: "waypoints", filters: { parentRecordId: "$selectedId", statusKey: "ahead" },
        sortBy: "sortNum", lens: "witnessed_only", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", workspaceAppId: "atlas-maps", suiteId: "space-world",
      header: {
        type: "PortfolioHeader", hero: { label: "Current location", valueBind: "location.placeLabel" },
        kpis: [
          { label: "Next stop", valueBind: "routes.nextStop", mobilePriority: true },
          { label: "Time left", valueBind: "routes.remainingHours", format: "duration", mobilePriority: true },
        ],
        scopeSwitcher, toolbarActions: [],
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
              body: "Choose a destination to estimate how long it will take to get there.", primaryAction: measure },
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
    audiences: ["pov_actor", "gm_steward"], queries: stageQueries, mapOverlayProjections: overlays, nodes: [canvas],
  },
  {
    ...identity, specId: "estimate", title: "Location & Atlas", hostSlot: "play.pov.folio",
    audiences: ["pov_actor"], queries: { location, routes: { ...routes, limit: 1 } },
    nodes: [{
      type: "WorkspaceShell", workspaceAppId: "atlas-maps", suiteId: "space-world",
      quickDockTile: { tileId: "location", label: "Location & Atlas", icon: "◎", workspaceAppId: "atlas-maps",
        primaryBind: "location.placeLabel", secondaryBind: "routes.nextStop" },
      header: {
        type: "PortfolioHeader", hero: { label: "Location", valueBind: "location.placeLabel" },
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
