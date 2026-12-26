// CORE §§3.3, 15.4 #3 and UX §§4.2, 11.2, 13.3. The viewer's
// impressions are directed. Hearing a story does not establish its truth.
import type {
  ActionDrawerSpec, GraphCanvasNode, GraphEdgeGrammar, RowActionSpec, ViewSpecV3Document, ViewSpecV3Field,
} from "../views-v3-contract";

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
  autoBind: "$povEntityId", required: true,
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
    { kind: "toggle_pill", key: "kind", label: "Connection", required: true,
      options: connections.map(({ kind, label }) => ({ id: kind, label })) },
    { kind: "text", key: "impression", label: "How do they seem to you?", multiline: true, required: true },
    { kind: "text", key: "basis", label: "What led you to think so?", multiline: true },
  ],
  submitLabel: "Save impression",
};
const trace: ActionDrawerSpec = {
  kind: "drawer", id: "social-reputation.trace", label: "Trace Known Bridge", title: "How are you connected?",
  verb: "trace_known_bridge", inputSchemaRef: "trace_known_bridge", audience: "pov_actor",
  previewMode: "none", writesManualWorldEdit: false, fields: [observer, subject], submitLabel: "Trace connection",
};
function flag(kind: "rumor_wave" | "press_item"): ActionDrawerSpec {
  return {
    kind: "drawer", id: "social-reputation.flag-" + kind, label: "Flag Rumor or Press Item",
    title: kind === "rumor_wave" ? "Flag a rumor" : "Flag a press item",
    verb: "flag_rumor_or_press_item", inputSchemaRef: "flag_rumor_or_press_item", audience: "pov_actor",
    defaults: { kind }, recordArg: "recordId", fields: [
      observer,
      { kind: "toggle_pill", key: "flag", label: "Follow up", required: true, options: [
        { id: "verify", label: "Check source" }, { id: "watch", label: "Keep watching" }, { id: "clear", label: "Clear flag" },
      ] },
      { kind: "text", key: "note", label: "What do you want to check?", multiline: true },
    ],
    previewMode: "dry_run", writesManualWorldEdit: true, submitLabel: "Save flag",
  };
}
const mind: RowActionSpec = {
  kind: "open_mind", id: "social-reputation.mind", label: "Open Mind", entityField: "personEntityId",
};

const web: GraphCanvasNode = {
  type: "GraphCanvas", mode: "network", layoutAlgorithm: "force",
  nodeQuery: "contacts", edgeQuery: "impressions", mobileDefaultView: "list_grouped",
  fullscreenCanvasToggle: true, rovingTabIndex: true,
  nodeGrammars: [
    { kind: "pov", label: "You", glyph: "◎", borderToken: "--accent", fillToken: "--bg-elevated" },
    { kind: "person", label: "Person", glyph: "●", borderToken: "--border-control",
      fillToken: "--bg-elevated", badgeField: "impressionLabel" },
    { kind: "collective", label: "Group", glyph: "⬡", borderToken: "--tone-pos",
      fillToken: "--bg-surface", badgeField: "standingLabel" },
    { kind: "rumor_wave", label: "Rumor", glyph: "≈", borderToken: "--tone-warn",
      fillToken: "--bg-surface", badgeField: "sourceLabel" },
    { kind: "press_item", label: "Press item", glyph: "▤", borderToken: "--tone-info",
      fillToken: "--bg-elevated", badgeField: "sourceLabel" },
  ],
  edgeGrammars: connections,
  toolbarActions: [impression, trace],
  nodeInspectorActions: [
    mind,
    { ...trace, id: "social-reputation.traceHere", when: { field: "kind", equals: ["person", "collective"] },
      fields: [observer, { ...subject, autoBind: "$selectedId" }] },
    { kind: "pin_to_caseboard", id: "social-reputation.pinPerson", label: "Pin to Caseboard",
      sourceKind: "entity", recordArg: "entityId" },
  ],
  emptyNotice: { type: "EmptyNotice", title: "No known connections yet",
    body: "Record how someone struck you to start your web.", primaryAction: impression },
};

const perspective = { ownerEntityId: "$povEntityId" } as const;
export const socialReputationViewsV3: readonly ViewSpecV3Document[] = [{
  version: 3, specId: "social", blueprintId: "social-reputation", title: "Social & Reputation",
  suiteId: "society-intrigue", workspaceAppId: "orgs-governance-people", hostSlot: "world.systems.workspace",
  extendsWorkspace: { target: "orgs-governance-people:governance", tabId: "social", priority: 30 },
  audiences: ["pov_actor", "gm_steward"], partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Open Social & Reputation in Full Studio to record impressions and follow up on reports.",
  queries: {
    contacts: { tableId: "reputation_lens", filters: perspective, lens: "witnessed_only", sortBy: "sortText", limit: 50 },
    impressions: { tableId: "relationship_impression", filters: perspective, lens: "witnessed_only", limit: 50 },
    standing: { tableId: "standing_track", filters: perspective, lens: "witnessed_only", sortBy: "sortText", limit: 25 },
    rumors: { tableId: "rumor_wave", lens: "witnessed_only", sortBy: "sortNum", direction: "desc", limit: 25 },
    press: { tableId: "press_item", lens: "witnessed_only", sortBy: "sortNum", direction: "desc", limit: 25 },
    known: { tableId: "reputation_lens", filters: perspective, lens: "witnessed_only", aggregate: "count" },
  },
  nodes: [{
    type: "WorkspaceShell", workspaceAppId: "orgs-governance-people", suiteId: "society-intrigue",
    header: {
      type: "PortfolioHeader", hero: { label: "Known connections", valueAgg: "known", format: "number" },
      kpis: [], toolbarActions: [],
      scopeSwitcher: { enabled: true, povLabelTemplate: "My Connections ($povName)", worldLabel: "Whole World", defaultScope: "pov" },
    },
    tabs: {
      type: "TabGroup", localHorizontalScroll: true, defaultTabId: "connections", tabs: [
        { id: "connections", label: "Connections", icon: "◎", nodes: [web] },
        { id: "standing", label: "Standing", icon: "⬡", nodes: [{
          type: "CardGrid", query: "standing", columns: { desktop: 3, tablet: 2, mobile: 1 },
          card: {
            idField: "recordId", titleField: "label", subtitleField: "summary", badgeField: "standingLabel",
            metrics: [{ label: "Last change", field: "lastChangeLabel" }],
          },
          emptyNotice: { type: "EmptyNotice", title: "No standing recorded",
            body: "How groups respond to you will appear here as you learn it." },
        }] },
        { id: "reports", label: "Rumors & Press", icon: "▤", nodes: [
          {
            type: "CardGrid", query: "rumors", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: {
              idField: "recordId", titleField: "title", subtitleField: "summary", badgeField: "sourceLabel",
              metrics: [{ label: "Heard", field: "heardAtClockMs", format: "date_story" }],
            },
            rowActions: [
              { kind: "pin_to_caseboard", id: "social-reputation.pinRumor", label: "Pin to Caseboard",
                sourceKind: "manual", recordArg: "recordId" },
              flag("rumor_wave"),
            ],
            emptyNotice: { type: "EmptyNotice", title: "No rumors heard", body: "Stories that reach you will appear here." },
          },
          {
            type: "TimelineList", query: "press",
            rowActions: [
              { kind: "pin_to_caseboard", id: "social-reputation.pinPress", label: "Pin to Caseboard",
                sourceKind: "manual", recordArg: "recordId" },
              flag("press_item"),
            ],
            emptyNotice: { type: "EmptyNotice", title: "No press items",
              body: "Reports you read or hear will appear in order, newest first." },
          },
        ] },
      ],
    },
  }],
}];
