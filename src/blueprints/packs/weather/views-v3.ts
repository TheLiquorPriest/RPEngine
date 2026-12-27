// CORE §§3.3, 9.3 #7, 15.4 and UX §§4, 13.3. A weather pin belongs
// to an observation. Scheduled changes belong to the steward's course.
import atlas from "../../../../data-src/maps/atlas-presets.json";
import type {
  ActionDrawerSpec, CardGridNode, MapOverlayProjection, NamedQueryV3, ViewSpecV3Document, ViewSpecV3Field,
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
  sceneHeaderSlots: { weather: { label: "Outside", projectorSlot: "weather" } },
} as const satisfies PackStudioBindings;

export const weatherOverlay: MapOverlayProjection = {
  layerId: "weather", label: atlas.layers.weather.label, iconGlyph: atlas.layers.weather.iconGlyph,
  blueprintId: "weather", tableId: "sensory_conditions", geometryField: "placeId", placeRefField: "placeId",
  fogPolicy: "witnessed_only", semanticToken: "--tone-info", defaultVisible: true,
  scales: ["world_region", "settlement_compound"],
};

const sky: NamedQueryV3 = {
  tableId: "sensory_conditions", filters: { ownerEntityId: "$povEntityId" },
  lens: "witnessed_only", sortBy: "sortNum", direction: "desc", limit: 1,
};
const observer: ViewSpecV3Field = {
  kind: "entity_query", key: "entityId", label: "Observer", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
};
const region: ViewSpecV3Field = {
  kind: "entity_query", key: "placeId", label: "Region", entityKinds: ["place"], required: true,
};
const conditions = Object.entries(atlas.weatherSymbols).map(([id, symbol]) => ({
  id, label: symbol.glyph + " " + symbol.label,
}));

const lookOutside: ActionDrawerSpec = {
  kind: "drawer", id: "weather.observe", label: "Look Outside", title: "Last observed sky",
  verb: "read_sky", inputSchemaRef: "read_sky", audience: "pov_actor",
  fields: [observer], previewMode: "none", writesManualWorldEdit: false, submitLabel: "Read observation",
};
const checkForecast: ActionDrawerSpec = {
  kind: "drawer", id: "weather.check", label: "Check Local Forecast", title: "What might change here?",
  verb: "check_local_forecast", inputSchemaRef: "check_local_forecast", audience: "pov_actor",
  icon: "☁", variant: "primary", previewMode: "none", writesManualWorldEdit: false,
  fields: [{ ...observer, key: "actorId" }], submitLabel: "Check forecast",
};
const setWeather: ActionDrawerSpec = {
  kind: "drawer", id: "weather.set", label: "Set Regional Weather", title: "Set Regional Weather",
  verb: "setRegionWeather", inputSchemaRef: "setRegionWeather", audience: "gm_steward",
  fields: [
    region,
    { kind: "toggle_pill", key: "condition", label: "Current sky", required: true, options: conditions },
    { kind: "number", key: "temperatureC", label: "Temperature (°C)", step: 0.1 },
    { kind: "number", key: "windKph", label: "Wind (km/h)", min: 0 },
    { kind: "toggle_pill", key: "nextCondition", label: "Next sky", options: conditions,
      helpText: "To schedule a change, choose both the next sky and the time until it arrives." },
    { kind: "duration", key: "hoursFromNow", label: "Time until the change", unit: "hours", min: 1 },
    { kind: "entity_query", key: "observerEntityIds", label: "Observers", entityKinds: ["person"], allowMultiple: true },
  ],
  previewMode: "dry_run", submitLabel: "Set weather", writesManualWorldEdit: true,
};
const advanceFront: ActionDrawerSpec = {
  kind: "drawer", id: "weather.advance", label: "Advance Weather Front", title: "Advance Weather Front",
  verb: "advanceWeatherFront", inputSchemaRef: "advanceWeatherFront", audience: "gm_steward",
  fields: [region], previewMode: "dry_run", submitLabel: "Advance front", writesManualWorldEdit: true,
};

const localSky: CardGridNode = {
  type: "CardGrid", query: "sky", columns: { desktop: 1, tablet: 1, mobile: 1 },
  card: {
    idField: "placeId", titleField: "label", subtitleField: "sensorySummary", badgeField: "acousticSummary",
    metrics: [
      { label: "Temperature (°C / °F)", field: "temperature" },
      { label: "Wind (km/h)", field: "windKph", format: "number" },
      { label: "Visibility (m)", field: "visibilityMeters", format: "number" },
      { label: "Observed", field: "observedAt", format: "date_story" },
    ],
    footerAction: lookOutside,
  },
  emptyNotice: { type: "EmptyNotice", title: "No local observation yet",
    body: "The sky, wind and reach of sound will appear here when you can sense them." },
};

const identity = {
  version: 3, blueprintId: "weather", suiteId: "space-world", workspaceAppId: "atlas-maps",
  partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Last observed weather. Open Atlas & Maps in Full Studio for the forecast.",
} as const;
const scopeSwitcher = {
  enabled: true, defaultScope: "pov", povLabelTemplate: "My Weather ($povName)", worldLabel: "Whole World",
} as const;

export const weatherViewsV3: readonly ViewSpecV3Document[] = [
  {
    ...identity, specId: "weather", title: "Weather", hostSlot: "world.systems.workspace",
    extendsWorkspace: { target: "atlas-maps:atlas", tabId: "weather", priority: 30 },
    audiences: ["pov_actor", "gm_steward"], mapOverlayProjections: [weatherOverlay],
    queries: {
      sky,
      outlook: { tableId: "forecasts", lens: "witnessed_only", filters: { placeId: "$activePlaceId" },
        sortBy: "sortNum", direction: "asc", limit: 12 },
      scheduled: { tableId: "forecasts", veilOpenOnly: true, filters: { statusKey: "planned" },
        sortBy: "sortNum", direction: "asc", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", suiteId: "space-world", workspaceAppId: "atlas-maps",
      header: {
        type: "PortfolioHeader", hero: { label: "Local sky", valueBind: "sky.sensorySummary" },
        kpis: [
          { label: "Temperature", valueBind: "sky.temperature", mobilePriority: true },
          { label: "Background noise", valueBind: "sky.ambientNoiseDb", unit: "dB", mobilePriority: true },
        ],
        scopeSwitcher, toolbarActions: [checkForecast, setWeather, advanceFront],
      },
      tabs: {
        type: "TabGroup", defaultTabId: "local", localHorizontalScroll: true, tabs: [
          { id: "local", label: "Local sky & forecast", nodes: [localSky, {
            type: "CardGrid", query: "outlook", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: {
              idField: "recordId", titleField: "title", subtitleField: "body", badgeField: "status",
              metrics: [
                { label: "Expected", field: "atClockMs", format: "date_story" },
                { label: "Temperature (°C)", field: "temperatureC", format: "number" },
                { label: "Wind (km/h)", field: "windKph", format: "number" },
              ],
            },
            emptyNotice: { type: "EmptyNotice", title: "No forecast in reach",
              body: "Check what the local conditions suggest for the next few hours.", primaryAction: checkForecast },
          }] },
          { id: "course", label: "Scheduled changes", audiences: ["gm_steward"], veilOpenOnly: true, nodes: [{
            type: "TimelineList", query: "scheduled",
            emptyNotice: { type: "EmptyNotice", title: "No changes scheduled",
              body: "Choose the next sky and when it arrives in Set Regional Weather." },
          }] },
        ],
      },
    }],
  },
  {
    ...identity, specId: "outside", title: "Local sky", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { sky },
    nodes: [{
      type: "WorkspaceShell", suiteId: "space-world", workspaceAppId: "atlas-maps",
      quickDockTile: {
        tileId: "weather", label: "Weather", icon: "☁", workspaceAppId: "atlas-maps",
        primaryBind: "sky.temperature", secondaryBind: "sky.sensorySummary",
      },
      header: {
        type: "PortfolioHeader", hero: { label: "Local sky", valueBind: "sky.label" },
        kpis: [{ label: "Temperature", valueBind: "sky.temperature", mobilePriority: true }],
        scopeSwitcher: { ...scopeSwitcher, enabled: false },
        toolbarActions: [{ kind: "navigate", id: "weather.open", label: "Open Weather", targetWorkspaceAppId: "atlas-maps",
          targetSpecId: "weather", targetTabId: "weather" }],
      },
      body: [{ type: "KeyValueList", dense: true, entries: [
        { label: "Outside", valueBind: "sky.sensorySummary" },
        { label: "Earshot", valueBind: "sky.acousticSummary" },
      ] }],
    }],
  },
];
