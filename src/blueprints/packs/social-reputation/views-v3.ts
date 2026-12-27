// CORE §§3.3, 15.4 #3 and UX §§4.2, 11.2, 13.3. The viewer's
// impressions are directed. Hearing a story does not establish its truth.
import type {
  ActionDrawerSpec, CardGridNode, GraphCanvasNode, GraphEdgeGrammar, RowActionSpec, TimelineListV3Node,
  ViewSpecV3Document, ViewSpecV3Field,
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
  quickDockTile: {
    workspaceAppId: "orgs-governance-people", title: "Organizations, Governance & People", summarySlot: "offices", order: 5,
  },
} as const satisfies PackStudioBindings;

const connections: readonly GraphEdgeGrammar[] = [
  { kind: "trust", label: "Trust", strokeStyle: "solid", strokeToken: "--tone-pos",
    polarity: "positive", arrowHead: "target" },
  { kind: "affection", label: "Affection", strokeStyle: "solid", strokeToken: "--accent",
    polarity: "positive", arrowHead: "target" },
  { kind: "tension", label: "Tension", strokeStyle: "dotted", strokeToken: "--tone-neg",
    polarity: "negative", arrowHead: "target" },
  { kind: "rivalry", label: "Rivalry", strokeStyle: "dashed", strokeToken: "--tone-neg",
    polarity: "negative", arrowHead: "target" },
  { kind: "debt_obligation", label: "Debt or obligation", strokeStyle: "dotted", strokeToken: "--tone-warn",
    polarity: "neutral", arrowHead: "target" },
  { kind: "rumor_bridge", label: "Heard from", strokeStyle: "dashed", strokeToken: "--tone-info",
    polarity: "neutral", arrowHead: "target" },
  { kind: "kinship", label: "Kinship", strokeStyle: "solid", strokeToken: "--border-control",
    polarity: "neutral", arrowHead: "none" },
];

const observer: ViewSpecV3Field = {
  kind: "entity_query", key: "actorEntityId", label: "Through whose eyes?", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
};
const subject: ViewSpecV3Field = {
  kind: "entity_query", key: "targetEntityId", label: "Person or group", entityKinds: ["person", "collective"], required: true,
};
const impression: ActionDrawerSpec = {
  kind: "drawer", id: "social-reputation.impression", label: "Record Personal Impression",
  title: "Record Personal Impression", verb: "record_personal_impression", inputSchemaRef: "record_personal_impression",
  audience: "pov_actor", variant: "primary", previewMode: "dry_run", writesManualWorldEdit: true,
  fields: [
    observer, subject,
    { kind: "text", key: "targetLabel", label: "Name you know them by", required: true },
    { kind: "text", key: "trustBand", label: "How much do you trust them?", required: true },
    { kind: "text", key: "affectionBand", label: "How do you feel about them?", required: true },
    { kind: "text", key: "leverageNote", label: "Leverage", multiline: true },
    { kind: "text", key: "privateSummary", label: "Private impression", multiline: true, required: true },
    { kind: "entity_query", key: "introducedByEntityId", label: "Introduced by", entityKinds: ["person"] },
  ],
  submitLabel: "Save impression",
};
const trace: ActionDrawerSpec = {
  kind: "drawer", id: "social-reputation.trace", label: "Trace Known Bridge", title: "How are you connected?",
  verb: "trace_known_bridge", inputSchemaRef: "trace_known_bridge", audience: "pov_actor",
  previewMode: "none", writesManualWorldEdit: false, fields: [observer, subject], submitLabel: "Trace connection",
};
function flag(kind: "rumor" | "press"): ActionDrawerSpec {
  return {
    kind: "drawer", id: "social-reputation.flag-" + kind, label: "Flag for Follow-up",
    title: kind === "rumor" ? "Flag a rumor" : "Flag a press item",
    verb: "flag_rumor_or_press_item", inputSchemaRef: "flag_rumor_or_press_item", audience: "pov_actor",
    defaults: { kind, flagged: true }, recordArg: "recordId", fields: [
      observer,
      { kind: "toggle", key: "flagged", label: "Flag for follow-up" },
      { kind: "text", key: "note", label: "What do you want to check?", multiline: true },
    ],
    previewMode: "dry_run", writesManualWorldEdit: true, submitLabel: "Save flag",
  };
}
const mind: RowActionSpec = {
  kind: "open_mind", id: "social-reputation.mind", label: "Open Mind →", entityField: "targetEntityId",
};

const web: GraphCanvasNode = {
  type: "GraphCanvas", mode: "network", layoutAlgorithm: "force",
  nodeQuery: "impressions", edgeQuery: "impressions", mobileDefaultView: "list_grouped",
  fullscreenCanvasToggle: true, rovingTabIndex: true,
  nodeGrammars: [
    { kind: "pov", label: "You", glyph: "◎", borderToken: "--accent", fillToken: "--bg-elevated" },
    { kind: "person", label: "Person", glyph: "●", borderToken: "--border-control",
      fillToken: "--bg-elevated", badgeField: "trustBand" },
    { kind: "collective", label: "Group", glyph: "⬡", borderToken: "--tone-pos",
      fillToken: "--bg-surface", badgeField: "affectionBand" },
    { kind: "rumor_wave", label: "Rumor", glyph: "≈", borderToken: "--tone-warn",
      fillToken: "--bg-surface", badgeField: "status" },
    { kind: "press_item", label: "Press item", glyph: "▤", borderToken: "--tone-info",
      fillToken: "--bg-elevated", badgeField: "outletLabel" },
  ],
  edgeGrammars: connections,
  toolbarActions: [impression, trace],
  nodeInspectorActions: [
    mind,
    { ...trace, id: "social-reputation.traceHere", when: { field: "kind", equals: ["person", "collective"] },
      recordArg: "targetEntityId", fields: [observer] },
    { kind: "pin_to_caseboard", id: "social-reputation.pinPerson", label: "Pin to Caseboard",
      sourceKind: "entity", recordArg: "targetEntityId" },
  ],
  emptyNotice: { type: "EmptyNotice", title: "No known connections yet",
    body: "Record how someone struck you to start your web.", primaryAction: impression },
};

const standingCardGrid: CardGridNode = {
  type: "CardGrid", query: "standing", columns: { desktop: 3, tablet: 2, mobile: 1 },
  card: {
    idField: "trackId", titleField: "label", badgeField: "reputationLabel",
    metrics: [{ label: "Standing", field: "standingScore", format: "number" }],
  },
  emptyNotice: { type: "EmptyNotice", title: "No standing recorded",
    body: "How groups respond to you will appear here as you learn it." },
};
const rumorsCardGrid: CardGridNode = {
  type: "CardGrid", query: "rumors", columns: { desktop: 3, tablet: 2, mobile: 1 },
  card: {
    idField: "recordId", titleField: "headline", subtitleField: "claimText", badgeField: "status",
    metrics: [{ label: "Follow-up", field: "flagNote" }],
  },
  rowActions: [
    { kind: "pin_to_caseboard", id: "social-reputation.pinRumor", label: "Pin to Caseboard",
      sourceKind: "manual", recordArg: "recordId" },
    flag("rumor"),
  ],
  emptyNotice: { type: "EmptyNotice", title: "No rumors heard", body: "Stories that reach you will appear here." },
};
const pressTimeline: TimelineListV3Node = {
  type: "TimelineList", query: "press",
  rowActions: [
    { kind: "pin_to_caseboard", id: "social-reputation.pinPress", label: "Pin to Caseboard",
      sourceKind: "manual", recordArg: "recordId" },
    flag("press"),
  ],
  emptyNotice: { type: "EmptyNotice", title: "No press items",
    body: "Reports you read or hear will appear in order, newest first." },
};

// The owner index stores observerEntityId for impressions, rumors and press,
// and actorEntityId for standing. Counts must use the same subjective slice.
const perspective = { filters: { ownerEntityId: "$povEntityId" }, lens: "witnessed_only" } as const;
export const socialReputationViewsV3: readonly ViewSpecV3Document[] = [{
  version: 3, specId: "social", blueprintId: "social-reputation", title: "Social & Reputation",
  suiteId: "society-intrigue", workspaceAppId: "orgs-governance-people", hostSlot: "world.systems.workspace",
  extendsWorkspace: { target: "orgs-governance-people:orgs", tabId: "social", priority: 30 },
  audiences: ["pov_actor", "gm_steward", "author_horizon"], partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Open Social & Reputation in Full Studio to record impressions and follow up on reports.",
  queries: {
    impressions: { tableId: "relationship_impressions", ...perspective, sortBy: "sortText", limit: 50 },
    standing: { tableId: "standing_tracks", ...perspective, sortBy: "sortText", limit: 25 },
    rumors: { tableId: "rumor_waves", ...perspective, sortBy: "sortNum", direction: "desc", limit: 25 },
    press: { tableId: "press_items", ...perspective, sortBy: "sortNum", direction: "desc", limit: 25 },
    known: { tableId: "relationship_impressions", ...perspective, aggregate: "count" },
  },
  $bind: { title: "press.headline", body: "press.summary" },
  nodes: [{
    type: "WorkspaceShell", workspaceAppId: "orgs-governance-people", suiteId: "society-intrigue",
    header: {
      type: "PortfolioHeader", hero: { label: "Known connections", valueAgg: "known", format: "number" },
      kpis: [], toolbarActions: [],
      scopeSwitcher: { enabled: true, povLabelTemplate: "My Connections ($povName)", worldLabel: "Whole World", defaultScope: "pov" },
    },
    body: [web, standingCardGrid, rumorsCardGrid, pressTimeline],
    detailDrawer: {
      titleField: "headline", subtitleField: "outletLabel",
      sections: [{
        id: "social-reputation.report", title: "Press report", fields: [
          { label: "Published", field: "publishedClockMs", format: "date_story" },
          { label: "Report", field: "summary" },
          { label: "Follow-up", field: "flagNote" },
        ],
      }],
      actions: [],
    },
  }],
}];
