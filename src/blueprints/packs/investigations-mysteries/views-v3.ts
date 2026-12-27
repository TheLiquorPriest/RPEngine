// CORE §15.4 #3, API §13.1 and UX §§4, 11, 13.3–4.
// A shortcut keeps its witnessed source. A theory is a separate, revisable
// card, even when it points at the same person, place or passage as a clue.
import type {
  ActionDrawerSpec, CaseboardSourceKind, GraphCanvasNode, GraphEdgeGrammar, GraphNodeGrammar,
  QuickDockTileSpec, ViewSpecV3Document, ViewSpecV3Field,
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
    workspaceAppId: "caseboard-vows-calendar", title: "Caseboard, Vows & Calendar", summarySlot: "urgent_vows", order: 8,
  },
} as const satisfies PackStudioBindings;

const sources = [
  "chronicle_beat", "diegetic_artifact", "wiki_article", "entity", "manual",
] as const satisfies readonly CaseboardSourceKind[];
const sourceCards = {
  chronicle_beat: { label: "Chronicle passage", glyph: "❝", borderToken: "--tone-info" },
  diegetic_artifact: { label: "Exhibit", glyph: "▤", borderToken: "--accent" },
  wiki_article: { label: "Wiki article", glyph: "¶", borderToken: "--tone-pos" },
  entity: { label: "Person, place or thing", glyph: "◆", borderToken: "--border-control" },
  manual: { label: "Personal note", glyph: "✎", borderToken: "--tone-warn" },
} satisfies Record<CaseboardSourceKind, Omit<GraphNodeGrammar, "kind" | "fillToken">>;

const links: readonly GraphEdgeGrammar[] = [
  { kind: "supports", label: "Supports", strokeStyle: "solid", strokeToken: "--tone-pos",
    polarity: "positive", arrowHead: "target" },
  { kind: "contradicts", label: "Contradicts", strokeStyle: "dashed", strokeToken: "--tone-neg",
    polarity: "negative", arrowHead: "target" },
  { kind: "suspect", label: "Suspect", strokeStyle: "dotted", strokeToken: "--tone-warn",
    polarity: "neutral", arrowHead: "target" },
  { kind: "alibi", label: "Alibi", strokeStyle: "dashed", strokeToken: "--tone-pos",
    polarity: "positive", arrowHead: "target" },
  { kind: "motive", label: "Motive", strokeStyle: "dotted", strokeToken: "--accent",
    polarity: "neutral", arrowHead: "target" },
  { kind: "timeline", label: "Timeline", strokeStyle: "solid", strokeToken: "--tone-info",
    polarity: "neutral", arrowHead: "target" },
];

const investigator: ViewSpecV3Field = {
  kind: "entity_query", key: "actorEntityId", label: "Investigator", entityKinds: ["person"],
  required: true, autoBind: "$povEntityId", hiddenInVeilDown: true,
};
const board: ViewSpecV3Field = {
  kind: "entity_query", key: "boardId", label: "Case", blueprintTable: "investigations-mysteries:case_boards",
  required: true, autoBind: "$selectedId",
};
const clue = { kind: "entity_query", blueprintTable: "investigations-mysteries:clue_pins" } as const;
const createCase: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.create", label: "+ New Case", title: "Open a case",
  verb: "create_case_board", inputSchemaRef: "create_case_board", audience: "gm_steward",
  fields: [
    { ...investigator, key: "ownerEntityId" },
    { kind: "text", key: "title", label: "Case name", required: true },
    { kind: "text", key: "focusQuestion", label: "What are you trying to find out?", multiline: true, required: true },
  ],
  previewMode: "dry_run", submitLabel: "Open case", writesManualWorldEdit: true,
};
const pinNote: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.pin", label: "+ Pin Note", title: "Pin a note",
  verb: "pin_clue_to_caseboard", inputSchemaRef: "pin_clue_to_caseboard", audience: "pov_actor",
  defaults: { sourceKind: "manual" }, icon: "✎", variant: "primary",
  fields: [
    investigator, board,
    { kind: "text", key: "title", label: "Title", required: true },
    { kind: "text", key: "excerptMd", label: "What caught your attention?", multiline: true },
  ],
  previewMode: "dry_run", submitLabel: "Pin to Caseboard", writesManualWorldEdit: true,
};
const pinEntity: ActionDrawerSpec = {
  ...pinNote, id: "investigations-mysteries.pinEntity", label: "Pin a Clue", title: "Pin a person, place or thing",
  defaults: { sourceKind: "entity" }, icon: "◆", variant: "secondary",
  fields: [
    { kind: "entity_query", key: "sourceRef", label: "Person, place or thing", required: true,
      entityKinds: ["person", "place", "item", "container", "vehicle", "collective", "parcel", "phenomenon"] },
    ...pinNote.fields,
  ],
};
const connect: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.link", label: "Link Clues", title: "How do the clues connect?",
  verb: "link_evidence_nodes", inputSchemaRef: "link_evidence_nodes", audience: "pov_actor",
  fields: [
    investigator, board,
    { ...clue, key: "fromPinId", label: "From clue", required: true },
    { kind: "toggle_pill", key: "relationKind", label: "Link", required: true,
      options: links.map(({ kind, label }) => ({ id: kind, label })) },
    { ...clue, key: "toPinId", label: "To clue", required: true },
    { kind: "text", key: "label", label: "Why this link matters", required: true },
  ],
  previewMode: "dry_run", submitLabel: "Link clues", writesManualWorldEdit: true,
};
const logIdea: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.idea", label: "Log Hypothesis or Contradiction",
  title: "Log Hypothesis or Contradiction", verb: "log_hypothesis_or_contradiction",
  inputSchemaRef: "log_hypothesis_or_contradiction", audience: "pov_actor",
  fields: [
    investigator, board,
    { kind: "text", key: "statement", label: "What do you think happened?", required: true, multiline: true },
    { kind: "toggle_pill", key: "confidence", label: "Confidence", required: true, options: [
      { id: "hunch", label: "Hunch" }, { id: "working_theory", label: "Working theory" },
      { id: "confirmed", label: "Confirmed" }, { id: "refuted", label: "Refuted" },
    ] },
    { kind: "text", key: "contradictionNote", label: "What conflicts with this theory?", multiline: true },
  ],
  previewMode: "dry_run", submitLabel: "Save to case", writesManualWorldEdit: true,
};
const archive: ActionDrawerSpec = {
  kind: "drawer", id: "investigations-mysteries.archive", label: "Archive Solved Lead", title: "Archive Solved Lead",
  verb: "archive_solved_lead", inputSchemaRef: "archive_solved_lead", audience: "pov_actor",
  recordArg: "pinId", when: { field: "sourceKind", equals: sources },
  fields: [investigator, board],
  previewMode: "dry_run", submitLabel: "Archive lead", writesManualWorldEdit: true,
  confirm: { title: "Archive this lead?", body: "The lead will move out of the active case. Its original source stays intact." },
};

const canvas: GraphCanvasNode = {
  type: "GraphCanvas", mode: "caseboard", layoutAlgorithm: "spatial_corkboard",
  nodeQuery: "clues", edgeQuery: "links", pinToCaseboardSources: sources,
  mobileDefaultView: "list_grouped", fullscreenCanvasToggle: true, rovingTabIndex: true,
  nodeGrammars: [
    ...sources.map(kind => ({ kind, ...sourceCards[kind], fillToken: "--bg-elevated" as const, badgeField: "status" })),
    { kind: "working_hypothesis", label: "Working hypothesis", glyph: "?",
      borderToken: "--accent", fillToken: "--bg-surface", badgeField: "confidence" },
  ],
  edgeGrammars: links, toolbarActions: [pinNote, pinEntity, connect, logIdea],
  nodeInspectorActions: [
    { kind: "open_mind", id: "investigations-mysteries.mind", label: "Open Mind →", entityField: "sourceRef" },
    { kind: "jump_atlas", id: "investigations-mysteries.atlas", label: "Jump to Atlas", placeField: "sourceRef" },
    { ...connect, id: "investigations-mysteries.linkFrom", when: { field: "sourceKind", equals: sources },
      recordArg: "fromPinId", fields: connect.fields.filter(field => field.key !== "fromPinId") },
    archive,
  ],
  emptyNotice: { type: "EmptyNotice", title: "No clues pinned yet",
    body: "Choose Pin to Caseboard on a passage, exhibit, Wiki article or person. You can also write a note here.",
    primaryAction: pinNote },
};

// Keep the case selection separate from the pin delivered through recordArg.
const selectedBoard = { parentRecordId: "$selectedId" } as const;
const cases = {
  tableId: "case_boards", filters: { ownerEntityId: "$povEntityId" }, lens: "witnessed_only", sortBy: "sortText", limit: 25,
} as const;
const boards = {
  ...cases, filters: { ...cases.filters, recordId: "$selectedId" }, limit: 1,
} as const;
const clues = {
  tableId: "clue_pins", filters: { ...selectedBoard, statusKey: "active" }, lens: "witnessed_only", sortBy: "sortText",
} as const;
const quickDockTile: QuickDockTileSpec = {
  tileId: "caseboard", label: "Caseboard", icon: "◆", workspaceAppId: "caseboard-vows-calendar",
  primaryBind: "boards.title", secondaryBind: "clues.title",
};
const scopeSwitcher = {
  enabled: true, povLabelTemplate: "My Cases ($povName)", worldLabel: "Whole World", defaultScope: "pov",
} as const;
const identity = {
  version: 3, blueprintId: "investigations-mysteries", workspaceAppId: "caseboard-vows-calendar", suiteId: "society-intrigue",
  partialAudienceStrip: true, readOnlyMode: "strip_with_fallback",
  readOnlyCopy: "Browse the clues and theories in this case. Open the caseboard in Full Studio to add a link.",
} as const;

export const investigationsMysteriesViewsV3: readonly ViewSpecV3Document[] = [{
  ...identity, specId: "caseboard", title: "Caseboard, Vows & Calendar", hostSlot: "world.systems.workspace",
  audiences: ["pov_actor", "gm_steward", "author_horizon"],
  queries: {
    cases, boards,
    clues: { ...clues, limit: 50 },
    links: { tableId: "evidence_edges", filters: selectedBoard, lens: "witnessed_only", limit: 50 },
    hypotheses: { tableId: "working_hypotheses", filters: selectedBoard, lens: "witnessed_only",
      sortBy: "sortText", limit: 25 },
    contradictions: { tableId: "evidence_edges", filters: { ...selectedBoard, statusKey: "contradicts" },
      lens: "witnessed_only", sortBy: "sortText", limit: 25 },
  },
  nodes: [{
    type: "WorkspaceShell", workspaceAppId: "caseboard-vows-calendar", suiteId: "society-intrigue", quickDockTile,
    header: {
      type: "PortfolioHeader", hero: { label: "Current case", valueBind: "boards.title" },
      scopeSwitcher, kpis: [], toolbarActions: [createCase],
    },
    tabs: {
      type: "TabGroup", defaultTabId: "caseboard", localHorizontalScroll: true, tabs: [
        { id: "caseboard", label: "Caseboard", icon: "◆", nodes: [
          canvas,
          {
            type: "CardGrid", query: "hypotheses", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: {
              idField: "hypothesisId", titleField: "statement", badgeField: "confidence",
              metrics: [{ label: "Contradiction", field: "contradictionNote" }],
            },
            emptyNotice: { type: "EmptyNotice", title: "No working hypotheses",
              body: "When you have a theory, note what fits and what conflicts with it." },
          },
          {
            type: "CardGrid", query: "contradictions", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: { idField: "edgeId", titleField: "label", badgeField: "relationKind" },
            emptyNotice: { type: "EmptyNotice", title: "No contradictory links",
              body: "Clues linked as contradictions will appear here." },
          },
        ] },
        { id: "cases", label: "Cases", icon: "▤", nodes: [{
          type: "CardGrid", query: "cases", columns: { desktop: 3, tablet: 2, mobile: 1 },
          card: { idField: "boardId", titleField: "title", subtitleField: "focusQuestion", badgeField: "status" },
          emptyNotice: { type: "EmptyNotice", title: "No cases yet",
            body: "Cases will appear here with the question you are trying to answer.", primaryAction: createCase },
        }] },
      ],
    },
  }],
}, {
  ...identity, specId: "myCaseboard", title: "Active Caseboard", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
  queries: {
    boards: { ...boards, filters: { ...boards.filters, statusKey: "open" } },
    clues: { ...clues, limit: 1 },
    pinned: { tableId: "clue_pins", filters: clues.filters, lens: "witnessed_only", aggregate: "count" },
  },
  nodes: [{
    type: "WorkspaceShell", workspaceAppId: "caseboard-vows-calendar", suiteId: "society-intrigue", quickDockTile,
    header: {
      type: "PortfolioHeader", hero: { label: "Case question", valueBind: "boards.focusQuestion" },
      scopeSwitcher: { ...scopeSwitcher, enabled: false },
      kpis: [{ label: "Pinned clues", valueAgg: "pinned", format: "number", mobilePriority: true }],
      toolbarActions: [{ kind: "navigate", id: "investigations-mysteries.open", label: "Open Caseboard",
        targetWorkspaceAppId: "caseboard-vows-calendar", targetSpecId: "caseboard", targetTabId: "caseboard" }],
    },
    body: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Current case", valueBind: "boards.title" },
      { label: "Pinned clue", valueBind: "clues.title" },
    ] }],
  }],
}];
