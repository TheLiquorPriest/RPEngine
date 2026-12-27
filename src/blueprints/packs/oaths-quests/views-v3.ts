// CORE §15.4 and UX §§4, 13.3, 13.9. The commitment owns the Story Promise link and its place pin.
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
  quickDockTile: {
    workspaceAppId: "caseboard-vows-calendar", title: "Caseboard, Vows & Calendar", summarySlot: "urgent_vows", order: 8,
  },
} as const satisfies PackStudioBindings;

export const questOverlay: MapOverlayProjection = {
  layerId: "quests", label: "Quests & Pins", blueprintId: "oaths-quests", tableId: "commitment_records",
  geometryField: "geometry", placeRefField: "placeId", fogPolicy: "witnessed_only",
  iconGlyph: "⚑", semanticToken: "--tone-warn", defaultVisible: true,
  scales: ["world_region", "settlement_compound", "interior_floorplan", "vehicle_vessel_interior"],
};

const workspace = { suiteId: "society-intrigue", workspaceAppId: "caseboard-vows-calendar" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "oaths-quests", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorEntityId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const otherParty = {
  key: "counterpartyEntityId", label: "Other party", kind: "entity_query", entityKinds: ["person", "collective"],
} as const;
const storyTime = { kind: "date_story", includeTime: true, format: "clock_ms" } as const;
const promise: ActionDrawerSpec = {
  ...edit, id: "promise", label: "+ Record a vow", title: "Record a promise, debt or quest", variant: "primary",
  verb: "record_promise_or_vow", inputSchemaRef: "record_promise_or_vow",
  fields: [
    actor, { key: "kind", label: "Commitment", kind: "toggle_pill", required: true, options: [
      { id: "spoken_promise", label: "Promise" }, { id: "blood_oath", label: "Oath" }, { id: "quest_thread", label: "Quest" },
      { id: "personal_ambition", label: "Personal goal" }, { id: "contractual_duty", label: "Contract" },
      { id: "favor_owed", label: "I owe" }, { id: "favor_held", label: "Owed to me" },
    ] },
    { key: "title", label: "Name", kind: "text", required: true }, otherParty,
    { key: "weight", label: "Weight", kind: "enum", options: ["minor", "binding", "sacred"], required: true },
    { key: "publicVisibility", label: "Public commitment", kind: "toggle", required: true },
    { key: "termsSummary", label: "What was promised?", kind: "text", multiline: true, required: true },
    { key: "dueClockMs", ...storyTime, label: "Due by" },
    { key: "placeId", label: "Related place", kind: "entity_query", entityKinds: ["place"] },
  ],
  defaults: { publicVisibility: false }, submitLabel: "Save commitment",
};
const settle: ActionDrawerSpec = {
  ...edit, id: "settle", label: "Settle favor", title: "Settle favor",
  verb: "mark_favor_settled", inputSchemaRef: "mark_favor_settled",
  recordArg: "commitmentId", when: { field: "kind", equals: ["favor_owed", "favor_held"] },
  fields: [actor, { key: "outcome", label: "Outcome", kind: "enum", options: ["fulfilled", "waived"], required: true },
    { key: "resolution", label: "How was it settled?", kind: "text", multiline: true, required: true }],
  submitLabel: "Mark settled",
};
const milestone: ActionDrawerSpec = {
  ...edit, id: "milestone", label: "Update milestone", title: "Update milestone",
  verb: "update_ambition_milestone", inputSchemaRef: "update_ambition_milestone",
  fields: [
    actor, { key: "commitmentId", label: "Commitment", kind: "entity_query", blueprintTable: "oaths-quests:commitment_records", required: true },
    { key: "ordinal", label: "Step number", kind: "number", min: 1, step: 1, required: true,
      helpText: "Use the same number to update an existing step." },
    { key: "label", label: "Milestone", kind: "text", required: true },
    { key: "completed", label: "Step complete", kind: "toggle", required: true },
    { key: "note", label: "Notes", kind: "text", multiline: true },
    { key: "final", label: "This completes the commitment", kind: "toggle" },
  ],
  submitLabel: "Save progress",
};

const mine = { ownerEntityId: "$povEntityId" };
const active = { ...mine, statusKey: "active" };
const commitments = { tableId: "commitment_records", filters: mine, sortBy: "sortText", lens: "presumed_self", limit: 25 } as const;
const locate = { kind: "jump_atlas", id: "locate", label: "Show on Atlas", placeField: "placeId" } as const;

export const oathsViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "vows", title: "Vows, Debts & Quests", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "caseboard-vows-calendar:caseboard", tabId: "vows", priority: 10 },
    queries: {
      commitments,
      next: { ...commitments, filters: active, limit: 1 },
      open: { tableId: "commitment_records", aggregate: "count", filters: active, lens: "presumed_self" },
      milestones: { tableId: "milestone_entries", filters: { parentRecordId: "$selectedId" }, sortBy: "sortText", limit: 25, lens: "witnessed_only" },
    },
    mapOverlayProjections: [questOverlay],
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Active commitment", valueBind: "next.title" },
        kpis: [
          { label: "Due by", valueBind: "next.dueClockMs", format: "date_story", mobilePriority: true },
          { label: "Active commitments", valueAgg: "open", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Commitments ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [promise, milestone, { kind: "navigate", id: "dates", label: "Open calendar", targetWorkspaceAppId: "caseboard-vows-calendar", targetTabId: "calendar" }],
      },
      quickDockTile: { tileId: "vows", label: "Vows and debts", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "next.title", secondaryBind: "next.termsSummary", alertAggKey: "open", icon: "bookmark" },
      tabs: { type: "TabGroup", defaultTabId: "vows", localHorizontalScroll: true, tabs: [
        { id: "vows", label: "Vows, Debts & Quests", nodes: [
          { type: "CardGrid", query: "commitments", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: { idField: "commitmentId", titleField: "title", subtitleField: "termsSummary", badgeField: "status",
              statusToneMap: { active: "info", fulfilled: "pos", waived: "info", broken: "neg" },
              metrics: [{ label: "Weight", field: "weight" },
                { label: "Due", field: "dueClockMs", format: "date_story" }], footerAction: locate },
            rowActions: [settle],
            emptyNotice: { type: "EmptyNotice", title: "No commitments in view",
              body: "Record a promise you made, a favor owed or a goal to follow.", primaryAction: promise } },
          { type: "LedgerTable", query: "milestones", primaryColumn: "label", secondaryColumn: "ordinal",
            columns: [
              { key: "label", label: "Milestone" }, { key: "ordinal", label: "Step", format: "number" },
              { key: "completed", label: "Complete" }, { key: "note", label: "Notes" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No milestones yet", body: "Add milestones to follow your progress.", primaryAction: milestone } },
        ] },
      ] },
      detailDrawer: { titleField: "title", subtitleField: "status",
        sections: [{ id: "promise", title: "What was promised", query: "commitments", fields: [
          { label: "Terms", field: "termsSummary" }, { label: "Due", field: "dueClockMs", format: "date_story" },
          { label: "Other party", field: "counterpartyEntityId", format: "entity_link" },
          { label: "Outcome", field: "resolution" },
        ] }], actions: [locate, settle] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myVows", title: "My commitments", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { commitments: { ...commitments, filters: active } },
    nodes: [
      { type: "LedgerTable", query: "commitments", primaryColumn: "title", secondaryColumn: "termsSummary",
        columns: [
          { key: "title", label: "Commitment" },
          { key: "termsSummary", label: "Terms" },
          { key: "dueClockMs", label: "Due", format: "date_story" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "No open commitments", body: "Promises and favors appear here." } },
    ],
  }),
];
