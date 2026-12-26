// CORE §15.4 and UX §§4, 13.3, 13.9. Condition and recovery tracks carry the felt effects beside the numbers.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec } from "../views-v3-contract";

const workspace = { suiteId: "character-vitality", workspaceAppId: "character-vitality-endeavors" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "health-vitality", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorEntityId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const condition = {
  key: "conditionId", label: "Condition", kind: "entity_query", blueprintTable: "health-vitality:condition_entry",
} as const;
const rest: ActionDrawerSpec = {
  ...edit, id: "rest", label: "+ Log rest", title: "Log rest or recovery", variant: "primary",
  verb: "log_rest_or_recovery", inputSchemaRef: "log_rest_or_recovery",
  fields: [
    actor, condition, { key: "durationHours", label: "Time resting", kind: "duration", unit: "hours", min: 0, required: true },
    { key: "note", label: "How did it help?", kind: "text", multiline: true },
  ],
  submitLabel: "Record rest",
};
const treat: ActionDrawerSpec = {
  ...edit, id: "treat", label: "Record treatment", title: "Record treatment",
  verb: "apply_treatment_or_medication", inputSchemaRef: "apply_treatment_or_medication",
  fields: [
    actor, { ...condition, required: true },
    { key: "treatment", label: "Care or medication", kind: "text", required: true },
    { key: "itemEntityId", label: "Supplies used", kind: "entity_query", entityKinds: ["item"] },
    { key: "note", label: "Effects", kind: "text", multiline: true },
  ],
  submitLabel: "Record treatment",
};
const check: ActionDrawerSpec = {
  ...edit, id: "check", label: "Check in", title: "Check in",
  verb: "record_self_check", inputSchemaRef: "record_self_check",
  fields: [
    actor, { key: "label", label: "Condition", kind: "text", required: true },
    { key: "kind", label: "What are you noticing?", kind: "toggle_pill", required: true, options: [
      { id: "injury", label: "Injury" }, { id: "fatigue", label: "Fatigue" },
      { id: "stress", label: "Stress" }, { id: "trauma", label: "Trauma" },
    ] },
    { key: "sensationSummary", label: "How it feels", kind: "text", multiline: true, required: true },
  ],
  submitLabel: "Save check-in",
};

const mine = { ownerEntityId: "$povEntityId" };
const conditions = {
  tableId: "condition_entry", filters: { ...mine, statusKey: "active" }, sortBy: "sortNum", direction: "desc", limit: 25,
} as const;
const recovery = { tableId: "recovery_clock", filters: mine, sortBy: "sortText", limit: 25 } as const;

export const healthViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "vitality", title: "Health & Vitality", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "character-vitality-endeavors:characters", tabId: "health", priority: 10 },
    queries: {
      conditions, recovery,
      care: { tableId: "treatment_log", filters: mine, sortBy: "sortNum", direction: "desc", limit: 25 },
      active: { tableId: "condition_entry", aggregate: "count", filters: conditions.filters },
      healing: { tableId: "recovery_clock", aggregate: "count", filters: { ...mine, statusKey: "active" } },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "How I feel", valueBind: "conditions.sensationSummary" },
        kpis: [
          { label: "Active conditions", valueAgg: "active", mobilePriority: true },
          { label: "Recovering", valueAgg: "healing", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Health ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [rest, treat, check],
      },
      quickDockTile: { tileId: "vitality", label: "Vitality", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "conditions.label", secondaryBind: "conditions.sensationSummary", alertAggKey: "active", icon: "heart" },
      tabs: { type: "TabGroup", defaultTabId: "health", localHorizontalScroll: true, tabs: [
        { id: "health", label: "Health & Vitality", nodes: [
          { type: "ClockAndTrackGrid", query: "conditions", layout: "tracks",
            titleField: "label", currentField: "severity", maxField: "maxSeverity",
            stageLabelField: "stageLabel", sensationSummaryField: "sensationSummary",
            toneMap: { mild: "info", serious: "warn", critical: "neg" },
            emptyNotice: { type: "EmptyNotice", title: "No active conditions", body: "Use a check-in to record something you notice.", primaryAction: check } },
          { type: "ClockAndTrackGrid", query: "recovery", layout: "clocks",
            titleField: "label", currentField: "filled", maxField: "segments",
            stageLabelField: "stageLabel", sensationSummaryField: "sensationSummary",
            emptyNotice: { type: "EmptyNotice", title: "No recovery in progress", body: "Recovery steps appear here as you rest or receive care." } },
          { type: "LedgerTable", query: "care", primaryColumn: "label", secondaryColumn: "clockMs",
            columns: [
              { key: "label", label: "Treatment" },
              { key: "clockMs", label: "When", format: "date_story" },
              { key: "note", label: "Effects" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No care recorded", body: "Rest, treatment and medication appear here.", primaryAction: rest } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myVitality", title: "My health", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { conditions, recovery },
    nodes: [
      { type: "ClockAndTrackGrid", query: "conditions", layout: "tracks",
        titleField: "label", currentField: "severity", maxField: "maxSeverity",
        sensationSummaryField: "sensationSummary",
        emptyNotice: { type: "EmptyNotice", title: "No active conditions", body: "Your current condition appears here." } },
      { type: "ClockAndTrackGrid", query: "recovery", layout: "clocks",
        titleField: "label", currentField: "filled", maxField: "segments",
        stageLabelField: "stageLabel",
        emptyNotice: { type: "EmptyNotice", title: "No recovery clocks", body: "Track recovery here." } },
    ],
  }),
];
