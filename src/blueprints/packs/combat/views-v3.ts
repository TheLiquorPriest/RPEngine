// CORE §15.4 and UX §§4, 13.3, 13.9. Use witnessed reports under the veil. Exact initiative, wounds and cover stay backstage.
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
    workspaceAppId: "character-vitality-endeavors", title: "Character, Vitality & Endeavors", summarySlot: "conditions", order: 6,
  },
} as const satisfies PackStudioBindings;

export const combatOverlay: MapOverlayProjection = {
  layerId: "encounters", label: "Encounters", blueprintId: "combat", tableId: "encounters",
  geometryField: "placeId", placeRefField: "placeId", fogPolicy: "witnessed_only",
  iconGlyph: "◇", semanticToken: "--tone-neg", defaultVisible: false,
  scales: ["settlement_compound", "interior_floorplan", "vehicle_vessel_interior"],
};

const workspace = { suiteId: "character-vitality", workspaceAppId: "character-vitality-endeavors" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "combat", partialAudienceStrip: true,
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

const encounter = { key: "encounterId", label: "Encounter", kind: "entity_query", blueprintTable: "combat:encounters", required: true } as const;
const atlas = { kind: "jump_atlas", id: "cover", label: "Sightlines and cover", placeField: "placeId" } as const;
const stance: ActionDrawerSpec = {
  ...edit, id: "stance", label: "Choose stance", title: "Choose stance", variant: "primary",
  verb: "declare_tactical_stance", inputSchemaRef: "declare_tactical_stance",
  fields: [
    actor, encounter,
    { key: "stance", label: "Stance", kind: "toggle_pill", required: true, options: [
      { id: "standard", label: "Balanced" }, { id: "defensive", label: "Defensive" }, { id: "aggressive", label: "Aggressive" },
    ] },
  ],
  submitLabel: "Take stance",
};
const commit: ActionDrawerSpec = {
  ...edit, id: "commit", label: "Commit a resource", title: "Commit a resource",
  verb: "commit_stakes_resource", inputSchemaRef: "commit_stakes_resource",
  fields: [
    actor, encounter, { key: "resource", label: "Resource", kind: "toggle_pill", required: true,
      options: [{ id: "action", label: "Action" }, { id: "reaction", label: "Reaction" }] },
    { key: "purpose", kind: "text", label: "What are you doing?", required: true },
  ],
  submitLabel: "Commit resource",
};
const range: ActionDrawerSpec = {
  ...inspect, id: "range", label: "Check range and cover", title: "Check range and cover",
  verb: "inspect_cover_and_range", inputSchemaRef: "inspect_cover_and_range",
  fields: [actor, encounter, { key: "targetEntityId", label: "Target", kind: "entity_query", entityKinds: ["person"], helpText: "Leave blank to check your own position." }],
  submitLabel: "Show reach and cover",
};

const injuries = {
  tableId: "combat_log", filters: { ownerEntityId: "$povEntityId", statusKey: "condition" },
  lens: "witnessed_only", sortBy: "sortNum", direction: "desc", limit: 20,
} as const;

export const combatViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "tactics", title: "Tactical Stakes", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward"],
    extendsWorkspace: { target: "character-vitality-endeavors:characters", tabId: "tactics", priority: 30 },
    queries: {
      injuries,
      history: { tableId: "combat_log", lens: "witnessed_only", sortBy: "sortNum", direction: "desc", limit: 25 },
      encounters: { tableId: "encounters", sortBy: "sortNum", filters: { statusKey: ["open", "active"] }, limit: 25, veilOpenOnly: true },
      fighters: { tableId: "combatants", sortBy: "sortNum", direction: "desc", limit: 25, veilOpenOnly: true,
        filters: { statusKey: ["waiting", "ready", "turn", "down"] } },
    },
    mapOverlayProjections: [combatOverlay],
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Latest exchange", valueBind: "history.title" },
        kpis: [
          { label: "Condition", valueBind: "injuries.band", mobilePriority: true },
          { label: "Round", valueBind: "history.round", mobilePriority: true },
          { label: "Acting now", valueBind: "encounters.acting", mobilePriority: true, veilOpenOnly: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Encounters ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [stance, commit, range, { kind: "navigate", id: "atlas", label: "Open Atlas", targetWorkspaceAppId: "atlas-maps" }],
      },
      quickDockTile: { tileId: "tactics", label: "Tactical stakes", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "history.title", secondaryBind: "injuries.band", icon: "shield" },
      tabs: { type: "TabGroup", defaultTabId: "tactics", localHorizontalScroll: true, tabs: [
        { id: "tactics", label: "Tactical Stakes", nodes: [
          { type: "TimelineList", query: "history", rowActions: [atlas],
            emptyNotice: { type: "EmptyNotice", title: "No exchanges witnessed", body: "Actions you witness appear here in order." } },
          { type: "LedgerTable", query: "encounters", primaryColumn: "name", secondaryColumn: "acting",
            columns: [
              { key: "name", label: "Encounter" },
              { key: "acting", label: "Acting now" },
              { key: "round", label: "Round", format: "number" },
            ],
            rowActions: [atlas],
            emptyNotice: { type: "EmptyNotice", title: "No open encounters", body: "Initiative appears here when an encounter begins." } },
          { type: "LedgerTable", query: "fighters", primaryColumn: "label", secondaryColumn: "coverLabel",
            columns: [
              { key: "label", label: "Participant" },
              { key: "coverLabel", label: "Cover" },
              { key: "stance", label: "Stance" },
              { key: "initiative", label: "Initiative" },
              { key: "actionsRemaining", label: "Actions left" },
              { key: "vitality", label: "Health" },
            ],
            rowActions: [atlas],
            emptyNotice: { type: "EmptyNotice", title: "Nobody in the order", body: "Participants appear here by initiative." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "health", title: "My tactical situation", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { injuries },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Condition", valueBind: "injuries.band" },
      { label: "Round", valueBind: "injuries.round", format: "number" },
    ] },
      { type: "TimelineList", query: "injuries", emptyNotice: { type: "EmptyNotice",
        title: "No injuries recorded", body: "Your condition appears here during an encounter." } },
    ],
  }),
];
