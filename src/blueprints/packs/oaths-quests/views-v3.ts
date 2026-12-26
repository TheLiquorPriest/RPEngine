// CORE §15.4 and UX §§4, 13.3, 13.9. The commitment owns the Story Promise link and its place pin.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec } from "../views-v3-contract";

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
const promise: ActionDrawerSpec = {
  ...edit, id: "promise", label: "+ Record a vow", title: "Record a promise, debt or quest", variant: "primary",
  verb: "record_promise_or_vow", inputSchemaRef: "record_promise_or_vow",
  fields: [
    actor, { key: "kind", label: "Commitment", kind: "toggle_pill", required: true, options: [
      { id: "promise", label: "Promise" }, { id: "vow", label: "Vow" }, { id: "quest", label: "Quest" },
      { id: "favor_owed", label: "I owe" }, { id: "favor_held", label: "Owed to me" },
    ] },
    { key: "title", label: "Name", kind: "text", required: true }, otherParty,
    { key: "body", label: "What was promised?", kind: "text", multiline: true, required: true },
    { key: "dueClockMs", label: "Due by", kind: "date_story", includeTime: true },
    { key: "placeId", label: "Related place", kind: "entity_query", entityKinds: ["place"] },
  ],
  submitLabel: "Save commitment",
};
const settle: ActionDrawerSpec = {
  ...edit, id: "settle", label: "Settle favor", title: "Settle favor",
  verb: "mark_favor_settled", inputSchemaRef: "mark_favor_settled",
  recordArg: "commitmentId", when: { field: "kind", equals: ["favor_owed", "favor_held"] },
  fields: [actor, { key: "note", label: "How was it settled?", kind: "text", multiline: true, required: true }],
  submitLabel: "Mark settled",
};
const milestone: ActionDrawerSpec = {
  ...edit, id: "milestone", label: "Update milestone", title: "Update milestone",
  verb: "update_ambition_milestone", inputSchemaRef: "update_ambition_milestone",
  fields: [
    actor, { key: "commitmentId", label: "Commitment", kind: "entity_query", blueprintTable: "oaths-quests:commitment_record", required: true },
    { key: "milestoneId", label: "Existing milestone", kind: "entity_query", blueprintTable: "oaths-quests:milestone_entry" },
    { key: "label", label: "Milestone", kind: "text", required: true },
    { key: "filled", label: "Steps complete", kind: "number", min: 0, step: 1, required: true },
    { key: "segments", label: "Total steps", kind: "number", min: 1, step: 1, required: true },
  ],
  submitLabel: "Save progress",
};

const mine = { ownerEntityId: "$povEntityId" };
const active = { ...mine, statusKey: "active" };
const commitments = { tableId: "commitment_record", sortBy: "sortNum", lens: "witnessed_only", limit: 25 } as const;
const locate = { kind: "jump_atlas", id: "locate", label: "Show on Atlas", placeField: "placeId" } as const;

export const oathsViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "vows", title: "Vows, Debts & Quests", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "caseboard-vows-calendar:caseboard", tabId: "vows", priority: 10 },
    queries: {
      commitments,
      next: { ...commitments, filters: active, limit: 1 },
      open: { tableId: "commitment_record", aggregate: "count", filters: active, lens: "witnessed_only" },
      milestones: { tableId: "milestone_entry", sortBy: "sortNum", limit: 25, lens: "witnessed_only" },
    },
    mapOverlayProjections: [{
      layerId: "quests", label: "Quests", blueprintId: "oaths-quests", tableId: "commitment_record",
      geometryField: "place_centroid", placeRefField: "placeId", fogPolicy: "last_known_turn",
      iconGlyph: "⚑", semanticToken: "--tone-warn", defaultVisible: true,
      scales: ["world_region", "settlement_compound", "interior_floorplan"],
    }],
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Next commitment", valueBind: "next.title" },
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
        primaryBind: "next.title", secondaryBind: "next.counterpartyLabel", alertAggKey: "open", icon: "bookmark" },
      tabs: { type: "TabGroup", defaultTabId: "vows", localHorizontalScroll: true, tabs: [
        { id: "vows", label: "Vows, Debts & Quests", nodes: [
          { type: "CardGrid", query: "commitments", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: { idField: "commitmentId", titleField: "title", subtitleField: "body", badgeField: "status",
              statusToneMap: { active: "info", settled: "pos", overdue: "warn", broken: "neg" },
              metrics: [{ label: "Other party", field: "counterpartyLabel" },
                { label: "Due", field: "dueClockMs", format: "date_story" }], footerAction: locate },
            rowActions: [settle],
            emptyNotice: { type: "EmptyNotice", title: "No commitments in view",
              body: "Record a promise you made, a favor owed or a goal to follow.", primaryAction: promise } },
          { type: "ClockAndTrackGrid", query: "milestones", layout: "clocks",
            titleField: "label", currentField: "filled", maxField: "segments",
            subtitleField: "commitmentTitle", stageLabelField: "stageLabel",
            emptyNotice: { type: "EmptyNotice", title: "No milestones yet", body: "Add milestones to follow your progress.", primaryAction: milestone } },
        ] },
      ] },
      detailDrawer: { titleField: "title", subtitleField: "counterpartyLabel",
        sections: [{ id: "promise", title: "What was promised", query: "commitments", fields: [
          { label: "Terms", field: "body" }, { label: "Due", field: "dueClockMs", format: "date_story" },
          { label: "Story promise", field: "promiseSummary" },
        ] }], actions: [locate, settle] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myVows", title: "My commitments", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { commitments: { ...commitments, filters: active } },
    nodes: [
      { type: "LedgerTable", query: "commitments", primaryColumn: "title", secondaryColumn: "counterpartyLabel",
        columns: [
          { key: "title", label: "Commitment" },
          { key: "counterpartyLabel", label: "Other party" },
          { key: "dueClockMs", label: "Due", format: "date_story" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "No open commitments", body: "Promises and favors appear here." } },
    ],
  }),
];
