// CORE §15.4 and UX §§4, 13.3, 13.9. Condition and recovery tracks carry the felt effects beside the numbers.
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
    workspaceAppId: "character-vitality-endeavors", title: "Character, Vitality & Endeavors", summarySlot: "conditions", order: 6,
  },
} as const satisfies PackStudioBindings;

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
  key: "conditionId", label: "Condition", kind: "entity_query", blueprintTable: "health-vitality:condition_entries", required: true,
} as const;
const nextCheck = { key: "nextCheckClockMs", label: "Next check", kind: "date_story", includeTime: true, format: "clock_ms" } as const;
const rest: ActionDrawerSpec = {
  ...edit, id: "rest", label: "+ Log rest", title: "Log rest or recovery", variant: "primary",
  verb: "log_rest_or_recovery", inputSchemaRef: "log_rest_or_recovery",
  fields: [
    actor, condition, { key: "steps", label: "Recovery steps", kind: "number", min: 1, step: 1, required: true },
    nextCheck,
    { key: "note", label: "How did it help?", kind: "text", multiline: true },
  ],
  submitLabel: "Record rest",
};
const treat: ActionDrawerSpec = {
  ...edit, id: "treat", label: "Record treatment", title: "Record treatment",
  verb: "apply_treatment_or_medication", inputSchemaRef: "apply_treatment_or_medication",
  fields: [
    actor, condition,
    { key: "treatmentLabel", label: "Care or medication", kind: "text", required: true },
    { key: "appliedByEntityId", label: "Care given by", kind: "entity_query", entityKinds: ["person"], required: true },
    { key: "steps", label: "Recovery steps", kind: "number", min: 0, step: 1 },
    nextCheck,
    { key: "note", label: "Effects", kind: "text", multiline: true },
  ],
  submitLabel: "Record treatment",
};
const check: ActionDrawerSpec = {
  ...edit, id: "check", label: "Check in", title: "Check in",
  verb: "record_self_check", inputSchemaRef: "record_self_check",
  fields: [
    actor, condition,
    { key: "subjectiveSensation", label: "How it feels", kind: "text", multiline: true, required: true },
  ],
  submitLabel: "Save check-in",
};

const mine = { ownerEntityId: "$povEntityId" };
const conditions = {
  tableId: "condition_entries", filters: { ...mine, statusKey: ["active", "recovering"] }, lens: "presumed_self", sortBy: "sortText", limit: 25,
} as const;
const recovery = { tableId: "recovery_clocks", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 } as const;

const conditionList = {
  type: "CardGrid", query: "conditions", columns: { desktop: 2, tablet: 2, mobile: 1 },
  card: {
    idField: "conditionId", titleField: "label", subtitleField: "subjectiveSensation", badgeField: "severity",
    statusToneMap: { mild: "info", moderate: "warn", severe: "neg", critical: "neg" },
    metrics: [{ label: "Recovery", field: "status" }],
  },
  emptyNotice: { type: "EmptyNotice", title: "No active conditions", body: "Symptoms appear here as you notice them." },
} as const;

export const healthViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "vitality", title: "Health & Vitality", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "character-vitality-endeavors:characters", tabId: "health", priority: 10 },
    queries: {
      conditions, recovery,
      care: { tableId: "treatment_logs", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 },
      active: { tableId: "condition_entries", lens: "presumed_self", aggregate: "count", filters: conditions.filters },
      healing: { tableId: "recovery_clocks", lens: "presumed_self", aggregate: "count", filters: { ...mine, statusKey: "open" } },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "How I feel", valueBind: "conditions.subjectiveSensation" },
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
        primaryBind: "conditions.label", secondaryBind: "conditions.subjectiveSensation", alertAggKey: "active", icon: "heart" },
      tabs: { type: "TabGroup", defaultTabId: "health", localHorizontalScroll: true, tabs: [
        { id: "health", label: "Health & Vitality", nodes: [
          conditionList,
          { type: "ClockAndTrackGrid", query: "recovery", layout: "clocks",
            titleField: "label", currentField: "filled", maxField: "segments",
            stageLabelField: "status",
            emptyNotice: { type: "EmptyNotice", title: "No recovery in progress", body: "Recovery steps appear here as you rest or receive care." } },
          { type: "LedgerTable", query: "care", primaryColumn: "treatmentLabel", secondaryColumn: "clockMs",
            columns: [
              { key: "treatmentLabel", label: "Treatment" },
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
      conditionList,
      { type: "ClockAndTrackGrid", query: "recovery", layout: "clocks",
        titleField: "label", currentField: "filled", maxField: "segments",
        stageLabelField: "status",
        emptyNotice: { type: "EmptyNotice", title: "No recovery clocks", body: "Track recovery here." } },
    ],
  }),
];
