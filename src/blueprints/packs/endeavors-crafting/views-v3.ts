// CORE §15.4 and UX §§4, 13.3, 13.9. Progress and allocations stay with the project that uses them.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec } from "../views-v3-contract";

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
  key: "projectId", kind: "entity_query", label: "Project", blueprintTable: "endeavors-crafting:endeavor_project", required: true,
} as const;
const start: ActionDrawerSpec = {
  ...edit, id: "start", label: "+ New project", title: "Start a project", variant: "primary",
  verb: "start_endeavor", inputSchemaRef: "start_endeavor",
  fields: [
    actor, { key: "label", label: "Project name", kind: "text", required: true },
    { key: "recipeId", label: "Recipe or plan", kind: "entity_query", blueprintTable: "endeavors-crafting:recipe_or_blueprint" },
    { key: "goal", label: "What are you making or learning?", kind: "text", multiline: true, required: true },
    { key: "segments", label: "Steps", kind: "number", min: 1, step: 1, required: true },
    { key: "dueClockMs", label: "Target date", kind: "date_story" },
  ],
  submitLabel: "Start project",
};
const allocate: ActionDrawerSpec = {
  ...edit, id: "allocate", label: "Allocate supplies or money", title: "Allocate supplies or money",
  verb: "allocate_materials_or_budget", inputSchemaRef: "allocate_materials_or_budget",
  fields: [
    actor, project,
    { key: "itemEntityIds", label: "Materials from Belongings", kind: "entity_query", entityKinds: ["item", "container"], allowMultiple: true },
    { key: "sourceAccountId", label: "Pay from", kind: "entity_query", blueprintTable: "economy-core:accounts" },
    { key: "amountMinor", label: "Amount", kind: "currency", minMajor: 0 },
  ],
  submitLabel: "Allocate resources",
};
const assign: ActionDrawerSpec = {
  ...edit, id: "assign", label: "Add collaborator", title: "Add collaborator",
  verb: "assign_collaborator", inputSchemaRef: "assign_collaborator",
  fields: [
    actor, project, { key: "collaboratorEntityId", label: "Collaborator", kind: "entity_query", entityKinds: ["person"], required: true },
    { key: "role", label: "Role", kind: "text" },
  ],
  submitLabel: "Add collaborator",
};
const step: ActionDrawerSpec = {
  ...edit, id: "step", label: "Record progress", title: "Record progress",
  verb: "log_downtime_step", inputSchemaRef: "log_downtime_step",
  recordArg: "projectId",
  fields: [
    actor, { key: "durationHours", kind: "duration", label: "Time spent", unit: "hours", min: 0, required: true },
    { key: "note", kind: "text", label: "What changed?", multiline: true, required: true },
  ],
  submitLabel: "Record progress",
};

const mine = { ownerEntityId: "$povEntityId" };
const projects = { tableId: "endeavor_project", filters: mine, sortBy: "sortText", limit: 25 } as const;
const research = { tableId: "research_track", filters: mine, sortBy: "sortText", limit: 25 } as const;

export const endeavorViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "projects", title: "Projects & Crafting", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "character-vitality-endeavors:characters", tabId: "projects", priority: 20 },
    queries: {
      projects, research,
      active: { tableId: "endeavor_project", aggregate: "count", filters: { ...mine, statusKey: "active" } },
      plans: { tableId: "recipe_or_blueprint", sortBy: "sortText", limit: 25 },
      requirements: { tableId: "workshop_requirement", sortBy: "sortText", limit: 25 },
      steps: { tableId: "milestone_step", sortBy: "sortNum", direction: "desc", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Active projects", valueAgg: "active", format: "number" },
        kpis: [
          { label: "Project", valueBind: "projects.label", mobilePriority: true },
          { label: "Stage", valueBind: "projects.stageLabel", mobilePriority: true },
          { label: "Target date", valueBind: "projects.dueClockMs", format: "date_story", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Projects ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [start, allocate, assign],
      },
      quickDockTile: { tileId: "projects", label: "Projects", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "projects.label", secondaryBind: "projects.stageLabel", icon: "hammer" },
      tabs: { type: "TabGroup", defaultTabId: "projects", localHorizontalScroll: true, tabs: [
        { id: "projects", label: "Projects & Crafting", nodes: [
          { type: "ClockAndTrackGrid", query: "projects", layout: "mixed",
            titleField: "label", currentField: "filled", maxField: "segments",
            subtitleField: "goal", stageLabelField: "stageLabel", allocationBadgesField: "allocationBadges",
            stepActions: [step],
            emptyNotice: { type: "EmptyNotice", title: "No projects yet", body: "Start a project to track work, materials and spending.", primaryAction: start } },
          { type: "ClockAndTrackGrid", query: "research", layout: "clocks",
            titleField: "label", currentField: "filled", maxField: "segments",
            stageLabelField: "stageLabel",
            emptyNotice: { type: "EmptyNotice", title: "No research in progress", body: "Questions you investigate appear here." } },
          { type: "LedgerTable", query: "requirements", primaryColumn: "label", secondaryColumn: "projectLabel",
            columns: [
              { key: "label", label: "Requirement" },
              { key: "projectLabel", label: "Project" },
              { key: "required", label: "Needed" },
              { key: "allocated", label: "Allocated" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No supplies required", body: "Materials and costs appear here when a plan calls for them." } },
          { type: "LedgerTable", query: "plans", primaryColumn: "label", secondaryColumn: "summary",
            columns: [
              { key: "label", label: "Recipe or plan" },
              { key: "summary", label: "Instructions" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No plans yet", body: "Recipes and plans appear here when learned." } },
          { type: "TimelineList", query: "steps", emptyNotice: { type: "EmptyNotice",
            title: "No milestones yet", body: "Completed work appears here with the time spent." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myProjects", title: "My projects", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { projects },
    nodes: [
      { type: "ClockAndTrackGrid", query: "projects", layout: "mixed",
        titleField: "label", currentField: "filled", maxField: "segments",
        stageLabelField: "stageLabel", allocationBadgesField: "allocationBadges",
        emptyNotice: { type: "EmptyNotice", title: "No projects", body: "Your projects appear here." } },
    ],
  }),
];
