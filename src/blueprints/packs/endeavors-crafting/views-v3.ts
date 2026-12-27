// CORE §15.4 and UX §§4, 13.3, 13.9. Progress and allocations stay with the project that uses them.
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
  ...workspace, version: 3, blueprintId: "endeavors-crafting", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorEntityId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const project = {
  key: "projectId", kind: "entity_query", label: "Project", blueprintTable: "endeavors-crafting:endeavor_projects", required: true,
} as const;
const currency = { key: "currency", label: "Currency", kind: "text" } as const;
const storyDate = { kind: "date_story", format: "clock_ms" } as const;
const start: ActionDrawerSpec = {
  ...edit, id: "start", label: "+ New project", title: "Start a project", variant: "primary",
  verb: "start_endeavor", inputSchemaRef: "start_endeavor",
  fields: [
    actor, { key: "kind", label: "Type of work", kind: "enum", required: true,
      options: ["craft", "research", "training", "construction", "scheme", "downtime"] },
    { key: "title", label: "Project name", kind: "text", required: true },
    { key: "recipeId", label: "Recipe or plan", kind: "entity_query", blueprintTable: "endeavors-crafting:recipes_blueprints" },
    { key: "goalSummary", label: "What are you making or learning?", kind: "text", multiline: true, required: true },
    { key: "segments", label: "Steps", kind: "number", min: 1, step: 1, helpText: "Enter the number of steps or choose a plan." },
    { key: "workshopPlaceId", label: "Work site", kind: "entity_query", entityKinds: ["place"] },
    currency, { key: "costPerStepMinor", label: "Cost per step", kind: "currency", currencyKey: "currency", minMajor: 0 },
    { key: "dueClockMs", ...storyDate, label: "Target date" },
  ],
  submitLabel: "Start project",
};
const allocate: ActionDrawerSpec = {
  ...edit, id: "allocate", label: "Set a budget", title: "Set money aside for a project",
  verb: "allocate_materials_or_budget", inputSchemaRef: "allocate_materials_or_budget", requiredAuthorityGrant: "treasury_spend",
  fields: [actor, project, currency,
    { key: "budgetMinor", label: "Amount to add", kind: "currency", currencyKey: "currency", minMajor: 0, required: true }],
  submitLabel: "Add to budget",
};
const assign: ActionDrawerSpec = {
  ...edit, id: "assign", label: "Manage collaborators", title: "Manage collaborators", defaults: { assigned: true },
  verb: "assign_collaborator", inputSchemaRef: "assign_collaborator",
  fields: [
    actor, project, { key: "collaboratorEntityId", label: "Collaborator", kind: "entity_query", entityKinds: ["person"], required: true },
    { key: "assigned", label: "Assigned to this project", kind: "toggle", required: true },
  ],
  submitLabel: "Update team",
};
const step: ActionDrawerSpec = {
  ...edit, id: "step", label: "Record progress", title: "Record progress",
  verb: "log_downtime_step", inputSchemaRef: "log_downtime_step",
  recordArg: "projectId",
  fields: [
    actor, { key: "label", kind: "text", label: "Step completed", required: true },
    { key: "note", kind: "text", label: "What changed?", multiline: true },
  ],
  submitLabel: "Record progress",
};

const mine = { ownerEntityId: "$povEntityId" };
const projects = { tableId: "endeavor_projects", filters: mine, sortBy: "sortText", limit: 25 } as const;
const activeProjects = { ...projects, filters: { ...mine, statusKey: "active" } } as const;

export const endeavorViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "projects", title: "Projects & Crafting", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "character-vitality-endeavors:characters", tabId: "projects", priority: 20 },
    queries: {
      projects, activeProjects,
      active: { tableId: "endeavor_projects", aggregate: "count", filters: { ...mine, statusKey: "active" } },
      plans: { tableId: "recipes_blueprints", filters: mine, sortBy: "sortText", limit: 25 },
      steps: { tableId: "milestone_steps", filters: { parentRecordId: "$selectedId" }, sortBy: "recordId", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Active projects", valueAgg: "active", format: "number" },
        kpis: [
          { label: "Project", valueBind: "projects.title", mobilePriority: true },
          { label: "Stage", valueBind: "projects.progress", mobilePriority: true },
          { label: "Target date", valueBind: "projects.dueClockMs", format: "date_story", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Projects ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, personalLabel: "Myself", grants: ["treasury_spend"] },
        toolbarActions: [start, allocate, assign],
      },
      quickDockTile: { tileId: "projects", label: "Projects", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "projects.title", secondaryBind: "projects.progress", icon: "hammer" },
      tabs: { type: "TabGroup", defaultTabId: "projects", localHorizontalScroll: true, tabs: [
        { id: "projects", label: "Projects & Crafting", nodes: [
          { type: "ClockAndTrackGrid", query: "projects", layout: "mixed",
            titleField: "title", currentField: "filled", maxField: "segments",
            subtitleField: "goalSummary", stageLabelField: "status", allocationBadgesField: "shortage",
            stepActions: [step],
            emptyNotice: { type: "EmptyNotice", title: "No projects yet", body: "Start a project to track work, materials and spending.", primaryAction: start } },
          { type: "LedgerTable", query: "activeProjects", primaryColumn: "title", secondaryColumn: "kind",
            columns: [
              { key: "title", label: "Current work" }, { key: "kind", label: "Type" },
              { key: "allocatedBudgetMinor", label: "Budget", format: "currency" },
              { key: "spentMinor", label: "Spent", format: "currency" },
              { key: "shortage", label: "Still needed" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No ongoing work", body: "Active research and project budgets appear here." } },
          { type: "LedgerTable", query: "plans", primaryColumn: "title", secondaryColumn: "category",
            columns: [
              { key: "title", label: "Recipe or plan" }, { key: "category", label: "Category" },
              { key: "requiredPlaceKind", label: "Work site" }, { key: "segments", label: "Steps", format: "number" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No plans yet", body: "Recipes and plans appear here when learned." } },
          { type: "LedgerTable", query: "steps", primaryColumn: "label", secondaryColumn: "ordinal",
            columns: [{ key: "label", label: "Milestone" }, { key: "ordinal", label: "Step", format: "number" },
              { key: "note", label: "Notes" }],
            emptyNotice: { type: "EmptyNotice", title: "No milestones in view", body: "Select a project to see its completed steps." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myProjects", title: "My projects", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { projects },
    nodes: [
      { type: "ClockAndTrackGrid", query: "projects", layout: "mixed",
        titleField: "title", currentField: "filled", maxField: "segments",
        stageLabelField: "status", allocationBadgesField: "shortage",
        emptyNotice: { type: "EmptyNotice", title: "No projects", body: "Your projects appear here." } },
    ],
  }),
];
