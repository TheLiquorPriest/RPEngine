// CORE §15.4 and UX §§4, 13.3, 13.9. Crew duties and personal commitments both use story time.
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
    workspaceAppId: "orgs-governance-people", title: "Organizations, Governance & People", summarySlot: "offices", order: 5,
  },
} as const satisfies PackStudioBindings;

const workspace = { suiteId: "society-intrigue", workspaceAppId: "orgs-governance-people" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "castlife", partialAudienceStrip: true,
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

const companion = {
  key: "retinueId", label: "Companion", kind: "entity_query", blueprintTable: "castlife:retinue_members", required: true,
} as const;
const assign: ActionDrawerSpec = {
  ...edit, id: "assign", label: "+ Assign task", title: "Assign a task", variant: "primary",
  verb: "assign_retinue_task", inputSchemaRef: "assign_retinue_task", requiredAuthorityGrant: "roster_assign",
  fields: [actor, companion, { key: "assignment", label: "Task", kind: "text", required: true, multiline: true }],
  submitLabel: "Assign task",
};
const provisions: ActionDrawerSpec = {
  ...edit, id: "provisions", label: "Pay and provisions", title: "Pay and provisions",
  verb: "adjust_wages_or_provisions", inputSchemaRef: "adjust_wages_or_provisions", requiredAuthorityGrant: "roster_assign",
  fields: [
    actor, companion, { key: "currency", label: "Currency", kind: "text" },
    { key: "wageMinor", label: "Wage", kind: "currency", currencyKey: "currency", minMajor: 0 },
    { key: "provisions", label: "Provisions", kind: "text", multiline: true },
  ],
  submitLabel: "Save terms",
};
const watch: ActionDrawerSpec = {
  ...edit, id: "watch", label: "Escort or watch", title: "Escort or watch",
  verb: "set_escort_or_watch", inputSchemaRef: "set_escort_or_watch", requiredAuthorityGrant: "roster_assign",
  fields: [
    actor, companion,
    { key: "status", label: "Duty", kind: "toggle_pill", required: true, options: [
      { id: "escort", label: "Escort" }, { id: "on_watch", label: "Watch" }, { id: "active", label: "Stand down" },
    ] },
  ],
  submitLabel: "Update duty",
};
const schedule: ActionDrawerSpec = {
  ...inspect, id: "schedule", label: "Check my schedule", title: "Check my schedule",
  verb: "check_schedule", inputSchemaRef: "check_schedule",
  fields: [{ ...actor, key: "entityId" }],
  submitLabel: "Show schedule",
};

const mine = { ownerEntityId: "$povEntityId" };
const latest = { tableId: "offscreen_beats", filters: mine, sortBy: "sortNum", direction: "desc", limit: 1 } as const;
const obligations = { tableId: "obligations", filters: { ...mine, statusKey: "scheduled" }, sortBy: "sortNum", limit: 25 } as const;
const openMind = { kind: "open_mind", id: "mind", label: "Open Mind →", entityField: "memberEntityId" } as const;

export const castlifeViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "companions", title: "Companions & Crew", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "orgs-governance-people:orgs", tabId: "companions", priority: 10 },
    queries: {
      latest, obligations,
      crew: { tableId: "retinue_members", filters: mine, lens: "witnessed_only", sortBy: "sortText", limit: 25 },
      members: { tableId: "retinue_members", filters: mine, lens: "witnessed_only", aggregate: "count" },
      scheduled: { tableId: "obligations", filters: obligations.filters, aggregate: "count" },
      routines: { tableId: "routines", filters: { ...mine, statusKey: "active" }, sortBy: "sortNum", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Companions & Crew", valueAgg: "members", format: "number" },
        kpis: [
          { label: "Next commitment", valueBind: "latest.nextCommitment", mobilePriority: true },
          { label: "Scheduled", valueAgg: "scheduled", mobilePriority: true },
          { label: "Current routine", valueBind: "latest.currentRoutine", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Crew ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, grants: ["roster_assign"], personalLabel: "Myself" },
        toolbarActions: [assign, watch, provisions, schedule],
      },
      quickDockTile: { tileId: "companions", label: "Companions", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "latest.nextCommitment", secondaryBind: "latest.currentRoutine", icon: "users" },
      tabs: { type: "TabGroup", defaultTabId: "companions", localHorizontalScroll: true, tabs: [
        { id: "companions", label: "Companions & Crew", nodes: [
          { type: "CardGrid", query: "crew", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: { idField: "retinueId", titleField: "roleTitle", subtitleField: "assignment", avatarEntityField: "memberEntityId",
              badgeField: "status", footerAction: openMind, metrics: [{ label: "Wage", field: "wageMinor", format: "currency" },
                { label: "Provisions", field: "provisions" }, { label: "Morale", field: "observedMorale" }] },
            emptyNotice: { type: "EmptyNotice", title: "No companions yet", body: "Companions appear here when they join you." } },
          { type: "LedgerTable", query: "routines", primaryColumn: "title", secondaryColumn: "body",
            columns: [
              { key: "title", label: "Routine" },
              { key: "body", label: "Where and when" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No routines recorded", body: "Regular duties appear here." } },
          { type: "LedgerTable", query: "obligations", primaryColumn: "title", secondaryColumn: "placeName",
            columns: [
              { key: "title", label: "Commitment" },
              { key: "placeName", label: "Place" },
              { key: "dueClockMs", label: "Due", format: "date_story" },
            ],
            rowActions: [{ kind: "jump_atlas", id: "meeting", label: "Show on Atlas", placeField: "placeId" }],
            emptyNotice: { type: "EmptyNotice", title: "No upcoming commitments", body: "Appointments and reminders appear here." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myDay", title: "My day", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { latest, obligations },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Routine", valueBind: "latest.currentRoutine" },
      { label: "How I feel", valueBind: "latest.needs.statusSummary" },
      { label: "Next commitment", valueBind: "latest.nextCommitment" },
    ] },
      { type: "TimelineList", query: "obligations", emptyNotice: { type: "EmptyNotice",
        title: "Nothing booked", body: "Visits and duties appear here in order." } },
    ],
  }),
];
