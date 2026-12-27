// CORE §15.4 and UX §§4, 13.3, 13.9. Use the observed local date and weather. Comprehension is checked before delivery.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec } from "../views-v3-contract";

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
  quickDockTile: {
    workspaceAppId: "caseboard-vows-calendar", title: "Caseboard, Vows & Calendar", summarySlot: "urgent_vows", order: 8,
  },
  sceneHeaderSlots: {
    storyDate: { label: "Local date", timeLabel: "Time", tableId: "calendars", projectorSlot: "story_date" },
  },
} as const satisfies PackStudioBindings;

const workspace = { suiteId: "society-intrigue", workspaceAppId: "caseboard-vows-calendar" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "calendar-culture", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;
const inspect = { kind: "drawer", audience: "pov_actor", previewMode: "none", writesManualWorldEdit: false } as const;

const storyTime = { kind: "date_story", includeTime: true, format: "clock_ms" } as const;
const remind: ActionDrawerSpec = {
  ...edit, id: "remind", label: "+ Add reminder", title: "Add an appointment or reminder", variant: "primary",
  verb: "schedule_appointment_or_reminder", inputSchemaRef: "schedule_appointment_or_reminder",
  fields: [
    actor, { key: "name", label: "Name", kind: "text", required: true },
    { key: "dueClockMs", ...storyTime, label: "When", required: true },
    { key: "description", label: "Details", kind: "text", multiline: true },
  ],
  submitLabel: "Add to calendar",
};
const date: ActionDrawerSpec = {
  ...inspect, id: "date", label: "Check local date", title: "Check local date",
  verb: "project_date", inputSchemaRef: "project_date",
  fields: [{ ...actor, key: "entityId" }],
  submitLabel: "Show date",
};
const etiquette: ActionDrawerSpec = {
  ...inspect, id: "etiquette", label: "Check local customs", title: "Check local customs", variant: "primary",
  verb: "check_local_etiquette", inputSchemaRef: "check_local_etiquette",
  fields: [actor, { key: "q", label: "Search customs", kind: "text" },
    { key: "category", label: "Topic", kind: "entity", options: [
      { id: "etiquette", label: "Etiquette" }, { id: "honorific", label: "Forms of address" },
      { id: "taboo", label: "Taboos" }, { id: "dress_code", label: "Dress" },
      { id: "faith", label: "Faith" }, { id: "idiom", label: "Expressions" },
    ] }],
  submitLabel: "Show customs",
};
const fluency: ActionDrawerSpec = {
  ...inspect, id: "fluency", label: "Check understanding", title: "Check understanding",
  verb: "check_language_fluency", inputSchemaRef: "check_language_fluency",
  fields: [actor,
    { key: "languageId", label: "Language", kind: "entity_query", blueprintTable: "calendar-culture:language_fluency", required: true },
    { key: "medium", label: "Form", kind: "enum", options: ["spoken", "written"], required: true }],
  submitLabel: "Show fluency",
};

const mine = { ownerEntityId: "$povEntityId" };
const local = { tableId: "calendars", filters: { ...mine, statusKey: "observed" }, lens: "witnessed_only", limit: 1 } as const;
const sky = { blueprintId: "weather", tableId: "weather:sensory_conditions", filters: mine, lens: "witnessed_only", limit: 1 } as const;
const events = {
  tableId: "scheduled_events", filters: { ...mine, statusKey: ["scheduled", "due"] },
  sortBy: "sortNum", lens: "witnessed_only", limit: 25,
} as const;

export const calendarViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "calendar", title: "Calendar & Weather", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward"],
    extendsWorkspace: { target: "caseboard-vows-calendar:caseboard", tabId: "calendar", priority: 20 },
    queries: {
      local, sky, events,
      reminders: { tableId: "scheduled_events", aggregate: "count", filters: { ...mine, statusKey: "due" } },
      holidays: { tableId: "observances", sortBy: "sortText", limit: 25, veilOpenOnly: true },
      customs: { tableId: "cultural_norms", sortBy: "sortText", limit: 25, veilOpenOnly: true },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Today", valueBind: "local.date.localDate" },
        kpis: [
          { label: "Local time", valueBind: "local.localTime", mobilePriority: true },
          { label: "Weather", valueBind: "sky.sensorySummary", mobilePriority: true },
          { label: "Next payday", valueBind: "local.date.nextPayday", mobilePriority: true },
          { label: "Moon", valueBind: "local.date.lunarPhaseLabel" },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Calendar ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [remind, date, { kind: "navigate", id: "atlas", label: "Open Atlas", targetWorkspaceAppId: "atlas-maps" }],
      },
      quickDockTile: { tileId: "calendar", label: "Today", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "local.date.localDate", secondaryBind: "sky.sensorySummary", alertAggKey: "reminders", icon: "calendar" },
      tabs: { type: "TabGroup", defaultTabId: "calendar", localHorizontalScroll: true, tabs: [
        { id: "calendar", label: "Calendar & Weather", badgeAggKey: "reminders", nodes: [
          { type: "KeyValueList", dense: true, entries: [
            { label: "Season", valueBind: "local.date.season" },
            { label: "Festivals today", valueBind: "local.date.festivalDisplay" },
            { label: "Temperature", valueBind: "sky.temperature" },
            { label: "Other cycles", valueBind: "local.cycleSummary" },
          ] },
          { type: "TimelineList", query: "events", rowActions: [
              { kind: "jump_atlas", id: "meeting", label: "Show place", placeField: "placeId" }],
            emptyNotice: { type: "EmptyNotice", title: "No appointments or reminders", body: "Choose a local date and time.", primaryAction: remind } },
          { type: "LedgerTable", query: "holidays", primaryColumn: "name", secondaryColumn: "month",
            columns: [
              { key: "name", label: "Observance" },
              { key: "month", label: "Month" },
              { key: "day", label: "Day" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No observances", body: "Local holidays appear here." } },
          { type: "LedgerTable", query: "customs", primaryColumn: "name", secondaryColumn: "workweek",
            columns: [
              { key: "name", label: "Calendar" },
              { key: "workweek", label: "Working days" },
              { key: "payCycle", label: "Pay schedule" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No workweek recorded", body: "Local work and pay schedules appear here." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "culture", title: "Culture & Languages", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward"],
    extendsWorkspace: { target: "caseboard-vows-calendar:caseboard", tabId: "culture", priority: 30 },
    queries: {
      fluency: { tableId: "language_fluency", filters: mine, lens: "presumed_self", sortBy: "sortText", limit: 25 },
      languages: { tableId: "language_fluency", filters: mine, aggregate: "count", lens: "presumed_self" },
      norms: { tableId: "cultural_norm_entries", filters: { placeId: "$activePlaceId", statusKey: "public" }, sortBy: "sortText", lens: "witnessed_only", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Languages", valueAgg: "languages", format: "number" },
        kpis: [
          { label: "Local custom", valueBind: "norms.title", mobilePriority: true },
          { label: "Topic", valueBind: "norms.category", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Languages ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [etiquette, fluency],
      },
      quickDockTile: { tileId: "culture", label: "Languages", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "fluency.languageName", secondaryBind: "fluency.fluencyLevel", icon: "languages" },
      tabs: { type: "TabGroup", defaultTabId: "culture", localHorizontalScroll: true, tabs: [
        { id: "culture", label: "Culture & Languages", nodes: [
          { type: "LedgerTable", query: "fluency", primaryColumn: "languageName", secondaryColumn: "fluencyLevel",
            columns: [
              { key: "languageName", label: "Language" },
              { key: "fluencyLevel", label: "Fluency" },
              { key: "dialectNotes", label: "Dialect" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No languages recorded", body: "Check a language to see what you understand.", primaryAction: fluency } },
          { type: "LedgerTable", query: "norms", primaryColumn: "title", secondaryColumn: "guidanceText",
            columns: [
              { key: "title", label: "Custom" },
              { key: "guidanceText", label: "What to do" },
              { key: "category", label: "Topic" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No customs in view", body: "Check what’s customary at your current location.", primaryAction: etiquette } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "today", title: "Today", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { local, sky, events },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Local date", valueBind: "local.date.localDate" },
      { label: "Time", valueBind: "local.localTime" },
      { label: "Weather", valueBind: "sky.sensorySummary" },
      { label: "Payday", valueBind: "local.date.nextPayday" },
    ] },
      { type: "TimelineList", query: "events", emptyNotice: { type: "EmptyNotice",
        title: "Nothing scheduled", body: "Appointments and reminders appear here." } },
    ],
  }),
];
