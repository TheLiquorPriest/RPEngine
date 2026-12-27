// CORE §15.4 and UX §§4, 13.3, 13.9. Sheet scores, traits and each separate progress clock.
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
  ...workspace, version: 3, blueprintId: "sheets", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "entityId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const pov = { ...actor, key: "actorId" } as const;
const clock = { key: "clockId", label: "Clock", kind: "entity_query", blueprintTable: "sheets:sheet_clocks", required: true } as const;
const advance: ActionDrawerSpec = {
  ...edit, id: "advance", label: "Advance clock", title: "Advance clock", variant: "primary",
  verb: "advance_personal_clock", inputSchemaRef: "advance_personal_clock",
  fields: [pov, clock, { key: "delta", label: "Steps forward", kind: "number", min: 1, step: 1, required: true }],
  submitLabel: "Advance clock",
};
const adjust: ActionDrawerSpec = {
  ...edit, id: "adjust", label: "Adjust progress", title: "Adjust progress",
  verb: "tickClock", inputSchemaRef: "tickClock",
  recordArg: "clockId",
  fields: [actor, { key: "delta", label: "Segments to add or remove", kind: "number", step: 1, required: true }],
  submitLabel: "Adjust clock",
};
const annotate: ActionDrawerSpec = {
  ...edit, id: "annotate", label: "Add a note", title: "Add a note",
  verb: "annotate_trait_or_note", inputSchemaRef: "annotate_trait_or_note",
  fields: [
    pov, { key: "traitId", label: "Related trait", kind: "entity_query", blueprintTable: "sheets:sheet_traits" },
    { key: "note", label: "Note", kind: "text", multiline: true, required: true },
  ],
  submitLabel: "Save note",
};
const invoke: ActionDrawerSpec = {
  ...edit, id: "invoke", label: "Use a talent", title: "Use a talent",
  verb: "invoke_signature_capability", inputSchemaRef: "invoke_signature_capability",
  fields: [
    pov, { key: "traitId", label: "Talent", kind: "entity_query", blueprintTable: "sheets:sheet_traits", required: true },
    { key: "intent", label: "What are you trying to do?", kind: "text", multiline: true, required: true },
  ],
  submitLabel: "Use talent",
};
const sheet: ActionDrawerSpec = {
  ...edit, id: "sheet", label: "Edit sheet", title: "Edit sheet",
  verb: "upsertSheet", inputSchemaRef: "upsertSheet",
  audience: "gm_steward",
  fields: [
    actor, { key: "templateTitle", label: "Sheet name", kind: "text" },
    { key: "clockName", label: "New clock", kind: "text" }, { key: "segments", label: "Segments", kind: "number", min: 1, step: 1 },
    { key: "trait", label: "New trait", kind: "text" }, { key: "description", label: "Trait description", kind: "text", multiline: true },
  ],
  submitLabel: "Save sheet",
};

const mine = { ownerEntityId: "$povEntityId" };
const sheets = { tableId: "character_sheets", filters: mine, sortBy: "sortText", limit: 20 } as const;
const clocks = { tableId: "sheet_clocks", filters: mine, sortBy: "sortText", limit: 25 } as const;

export const sheetsViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "characters", title: "Character, Vitality & Endeavors", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    queries: {
      sheets, clocks,
      notes: { tableId: "sheet_notes", filters: mine, sortBy: "sortNum", direction: "desc", limit: 25 },
      traits: { tableId: "sheet_traits", filters: mine, sortBy: "sortText", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Character Sheet", valueBind: "sheets.label" },
        kpis: [
          { label: "Traits", valueBind: "sheets.traitCount", format: "number", mobilePriority: true },
          { label: "Clocks", valueBind: "sheets.clockCount", format: "number", mobilePriority: true },
          { label: "Effects", valueBind: "sheets.badgeLabel", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Character ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [advance, annotate, invoke, sheet],
      },
      quickDockTile: { tileId: "character", label: "Character", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "sheets.label", secondaryBind: "sheets.clockSummary", icon: "user" },
      tabs: { type: "TabGroup", defaultTabId: "sheet", localHorizontalScroll: true, tabs: [
        { id: "sheet", label: "Character Sheet", nodes: [
          { type: "CardGrid", query: "sheets", columns: { desktop: 2, tablet: 2, mobile: 1 },
            card: { idField: "ownerEntityId", titleField: "label", subtitleField: "templateTitle", avatarEntityField: "ownerEntityId",
              badgeField: "badgeLabel", metrics: [
                { label: "Attributes", field: "fieldSummary" }, { label: "Traits", field: "traitSummary" },
                { label: "Calculations", field: "provenance" },
              ], footerAction: { kind: "open_mind", id: "mind", label: "Open Mind →", entityField: "ownerEntityId" } },
            emptyNotice: { type: "EmptyNotice", title: "No character sheet", body: "Abilities and traits appear when a sheet is created." } },
          { type: "ClockAndTrackGrid", query: "clocks", layout: "clocks",
            titleField: "label", currentField: "filled", maxField: "segments",
            stageLabelField: "phase", subtitleField: "progress", stepActions: [adjust],
            emptyNotice: { type: "EmptyNotice", title: "No personal clocks", body: "Add a clock to a sheet to follow progress." } },
          { type: "LedgerTable", query: "notes", primaryColumn: "label", secondaryColumn: "body",
            columns: [{ key: "label", label: "Note" }, { key: "body", label: "Details" }],
            emptyNotice: { type: "EmptyNotice", title: "No notes yet", body: "Notes and uses of your talents appear here.", primaryAction: annotate } },
          { type: "LedgerTable", query: "traits", primaryColumn: "title", secondaryColumn: "summary",
            columns: [
              { key: "title", label: "Trait" },
              { key: "summary", label: "Description" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No traits recorded", body: "Each trait and its effects appear here." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "personal", title: "My sheet", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { sheets, clocks },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Attributes", valueBind: "sheets.fieldSummary" },
      { label: "Effects", valueBind: "sheets.badgeLabel" },
    ] },
      { type: "ClockAndTrackGrid", query: "clocks", layout: "clocks",
        titleField: "label", currentField: "filled", maxField: "segments",
        stageLabelField: "phase",
        emptyNotice: { type: "EmptyNotice", title: "No clocks", body: "Personal progress appears here." } },
    ],
  }),
];
