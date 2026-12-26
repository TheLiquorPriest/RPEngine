// CORE §15.4 #3, API caseboard/pins and UX §§4, 11, 13.3–4.
// A shortcut keeps its witnessed source. A theory is a separate, revisable
// card, even when it points at the same person, place or passage as a clue.
import type {
  ActionDrawerSpec, CaseboardSourceKind, GraphCanvasNode, GraphEdgeGrammar, GraphNodeGrammar,
  RowActionSpec, ViewSpecV3Document, ViewSpecV3Field,
} from "../views-v3-contract";

const sources = [
  "chronicle_beat", "diegetic_artifact", "wiki_article", "entity", "manual",
] as const satisfies readonly CaseboardSourceKind[];
const sourceCards = {
  chronicle_beat: { label: "Chronicle passage", glyph: "❝", borderToken: "--tone-info", badgeField: "turnLabel" },
  diegetic_artifact: { label: "Exhibit", glyph: "▤", borderToken: "--accent", badgeField: "mediumLabel" },
  wiki_article: { label: "Wiki article", glyph: "¶", borderToken: "--tone-pos", badgeField: "bookLabel" },
  entity: { label: "Person, place or thing", glyph: "◆", borderToken: "--border-control", badgeField: "entityLabel" },
  manual: { label: "Personal note", glyph: "✎", borderToken: "--tone-warn", badgeField: "statusLabel" },
} satisfies Record<CaseboardSourceKind, Omit<GraphNodeGrammar, "kind" | "fillToken">>;

const links: readonly GraphEdgeGrammar[] = [
  { kind: "supports", label: "Supports", strokeStyle: "solid", strokeToken: "--tone-pos",
    polarity: "positive", arrowHead: "target" },
  { kind: "contradicts", label: "Contradicts", strokeStyle: "dashed", strokeToken: "--tone-neg",
    polarity: "negative", arrowHead: "target" },
  { kind: "suspect", label: "Suspect", strokeStyle: "dotted", strokeToken: "--tone-warn",
    polarity: "neutral", arrowHead: "target" },
  { kind: "timeline", label: "Timeline", strokeStyle: "solid", strokeToken: "--tone-info",
    polarity: "neutral", arrowHead: "target" },
];

const investigator: ViewSpecV3Field = {
  kind: "entity_query", key: "actorEntityId", label: "Investigator", entityKinds: ["person"],
  required: true, autoBind: "$povEntityId",
};
const board: ViewSpecV3Field = {
  kind: "entity_query", key: "boardId", label: "Case", blueprintTable: "investigations-mysteries:case_board",
  helpText: "Leave blank to pin to your current caseboard.",
};
const clue = { kind: "entity_query", blueprintTable: "investigations-mysteries:clue_pin" } as const;
const pinNote: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.pin", label: "+ Pin Clue / Note", title: "Pin a clue or note",
  verb: "pin_clue_to_caseboard", inputSchemaRef: "pin_clue_to_caseboard", audience: "pov_actor",
  defaults: { sourceKind: "manual" }, icon: "✎", variant: "primary",
  fields: [
    investigator, board,
    { kind: "text", key: "title", label: "Title", required: true },
    { kind: "text", key: "excerptMd", label: "What caught your attention?", multiline: true, required: true },
    { kind: "entity_query", key: "personEntityId", label: "Person involved", entityKinds: ["person"] },
    { kind: "entity_query", key: "placeId", label: "Where it happened", entityKinds: ["place"] },
  ],
  previewMode: "dry_run", submitLabel: "Pin to Caseboard", writesManualWorldEdit: true,
};
const connect: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.link", label: "Link Evidence Nodes", title: "How do the clues connect?",
  verb: "link_evidence_nodes", inputSchemaRef: "link_evidence_nodes", audience: "pov_actor",
  fields: [
    investigator,
    { ...clue, key: "fromNodeId", label: "From clue", required: true },
    { kind: "toggle_pill", key: "kind", label: "Link", required: true,
      options: links.map(({ kind, label }) => ({ id: kind, label })) },
    { ...clue, key: "toNodeId", label: "To clue", required: true },
    { kind: "text", key: "note", label: "Why this link matters", multiline: true },
  ],
  previewMode: "dry_run", submitLabel: "Link evidence", writesManualWorldEdit: true,
};
const logIdea: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.idea", label: "Log Hypothesis or Contradiction",
  title: "Log Hypothesis or Contradiction", verb: "log_hypothesis_or_contradiction",
  inputSchemaRef: "log_hypothesis_or_contradiction", audience: "pov_actor",
  fields: [
    investigator, { ...board, helpText: "Choose the case these clues belong to." },
    { kind: "toggle_pill", key: "kind", label: "Record a", required: true, options: [
      { id: "working_hypothesis", label: "Working hypothesis" }, { id: "contradiction_flag", label: "Contradiction" },
    ] },
    { kind: "text", key: "title", label: "Title", required: true },
    { kind: "text", key: "summary", label: "What fits, or what conflicts?", required: true, multiline: true },
    { ...clue, key: "clueIds", label: "Related clues", allowMultiple: true },
  ],
  previewMode: "dry_run", submitLabel: "Save to case", writesManualWorldEdit: true,
};
const archive: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.archive", label: "Archive Solved Lead", title: "Archive Solved Lead",
  verb: "archive_solved_lead", inputSchemaRef: "archive_solved_lead", audience: "pov_actor",
  recordArg: "clueId", when: { field: "kind", equals: sources },
  fields: [investigator, { kind: "text", key: "resolution", label: "How was this resolved?", required: true, multiline: true }],
  previewMode: "dry_run", submitLabel: "Archive lead", writesManualWorldEdit: true,
  confirm: { title: "Archive this lead?", body: "The lead will move out of the active case. Its original source stays intact." },
};
const jumps: readonly RowActionSpec[] = [
  { kind: "open_mind", id: "investigations-mysteries.mind", label: "Open Mind", entityField: "personEntityId" },
  { kind: "jump_atlas", id: "investigations-mysteries.atlas", label: "Jump to Atlas", placeField: "placeId" },
];

const canvas: GraphCanvasNode = {
  type: "GraphCanvas", mode: "caseboard", layoutAlgorithm: "spatial_corkboard",
  nodeQuery: "clues", edgeQuery: "links", pinToCaseboardSources: sources,
  mobileDefaultView: "list_grouped", fullscreenCanvasToggle: true, rovingTabIndex: true,
  nodeGrammars: [
    ...sources.map(kind => ({ kind, ...sourceCards[kind], fillToken: "--bg-elevated" as const })),
    { kind: "working_hypothesis", label: "Working hypothesis", glyph: "?",
      borderToken: "--accent", fillToken: "--bg-surface", badgeField: "statusLabel" },
  ],
  edgeGrammars: links, toolbarActions: [pinNote, connect, logIdea],
  nodeInspectorActions: [
    ...jumps,
    { ...connect, id: "investigations-mysteries.linkFrom", when: { field: "kind", equals: sources },
      recordArg: "fromNodeId", fields: connect.fields.filter(field => field.key !== "fromNodeId") },
    archive,
  ],
  emptyNotice: { type: "EmptyNotice", title: "No clues pinned yet",
    body: "Choose Pin to Caseboard on a passage, exhibit, Wiki article or person. You can also write a note here.",
    primaryAction: pinNote },
};

// The selected board scopes every page, including the working theories.
// Do not take the first visible board as permission to read other cases.
const selectedBoard = { parentRecordId: "$selectedId" } as const;
export const investigationsMysteriesViewsV3: readonly ViewSpecV3Document[] = [{
  version: 3, specId: "caseboard", blueprintId: "investigations-mysteries", title: "Caseboard, Vows & Calendar",
  workspaceAppId: "caseboard-vows-calendar", suiteId: "society-intrigue", hostSlot: "world.systems.workspace",
  audiences: ["pov_actor", "gm_steward"], partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Browse the clues and theories in this case. Open the caseboard in Full Studio to add a link.",
  queries: {
    boards: { tableId: "case_board", filters: { ownerEntityId: "$povEntityId" }, lens: "witnessed_only",
      sortBy: "sortText", limit: 25 },
    clues: { tableId: "clue_pin", filters: selectedBoard, lens: "witnessed_only", sortBy: "sortNum", limit: 50 },
    links: { tableId: "evidence_edge", filters: selectedBoard, lens: "witnessed_only", limit: 50 },
    hypotheses: { tableId: "working_hypothesis", filters: selectedBoard, lens: "witnessed_only",
      sortBy: "sortNum", direction: "desc", limit: 25 },
    contradictions: { tableId: "contradiction_flag", filters: selectedBoard, lens: "witnessed_only",
      sortBy: "sortNum", direction: "desc", limit: 25 },
  },
  nodes: [{
    type: "WorkspaceShell", workspaceAppId: "caseboard-vows-calendar", suiteId: "society-intrigue",
    header: {
      type: "PortfolioHeader", hero: { label: "Current case", valueBind: "boards.title" },
      scopeSwitcher: { enabled: true, povLabelTemplate: "My Cases ($povName)", worldLabel: "Whole World", defaultScope: "pov" },
      kpis: [], toolbarActions: [],
    },
    tabs: {
      type: "TabGroup", defaultTabId: "caseboard", localHorizontalScroll: true, tabs: [
        { id: "caseboard", label: "Caseboard", icon: "◆", nodes: [
          canvas,
          {
            type: "CardGrid", query: "hypotheses", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: {
              idField: "recordId", titleField: "title", subtitleField: "summary", badgeField: "statusLabel",
              metrics: [{ label: "Reasoning", field: "basis" }, { label: "Open question", field: "openQuestion" }],
            },
            rowActions: jumps,
            emptyNotice: { type: "EmptyNotice", title: "No working hypotheses",
              body: "When you have a theory, link it to the clues that led you there." },
          },
          {
            type: "TimelineList", query: "contradictions", rowActions: jumps,
            emptyNotice: { type: "EmptyNotice", title: "No contradictions flagged",
              body: "Conflicting accounts you flag in this case will appear here." },
          },
        ] },
        { id: "cases", label: "Cases", icon: "▤", nodes: [{
          type: "CardGrid", query: "boards", columns: { desktop: 3, tablet: 2, mobile: 1 },
          card: { idField: "boardId", titleField: "title", subtitleField: "summary", badgeField: "statusLabel" },
          emptyNotice: { type: "EmptyNotice", title: "No cases yet",
            body: "Pin a source or add a note to begin.", primaryAction: pinNote },
        }] },
      ],
    },
  }],
}];
