// CORE §15.4 and UX §§4, 13.3, 13.9. UX §6.2. Fill bars and contents share the same perceived inventory.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec, type TransferAndSlotBoardNode } from "../views-v3-contract";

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
    workspaceAppId: "belongings-wardrobe", title: "Belongings, Wardrobe & Stashes", coreRoute: "belongings", order: 4,
  },
  conservationSlotActions: [{
    slotKind: "loadout", label: "Switch loadout", verb: "switchActiveLoadout", argKey: "loadoutId", recordTableId: "edc_loadouts",
  }],
} as const satisfies PackStudioBindings;

const workspace = { suiteId: "material-economy", workspaceAppId: "belongings-wardrobe" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "outfits-edc", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const item = { kind: "entity_query", key: "itemEntityId", label: "Item", entityKinds: ["item", "container"], required: true } as const;
const slots = ["head", "outer", "mid", "base", "hands", "legs", "feet", "accessory", "holster_bag"];
const swap: ActionDrawerSpec = {
  ...edit, id: "swap", label: "Swap Outfit Preset", title: "Swap Outfit Preset", variant: "primary",
  verb: "swap_outfit_preset", inputSchemaRef: "swap_outfit_preset",
  fields: [actor, { key: "loadoutId", kind: "entity_query", label: "Outfit", blueprintTable: "outfits-edc:edc_loadouts", required: true }],
  submitLabel: "Wear this outfit",
};
const container = { kind: "entity_query", required: true, entityKinds: ["person", "container"] } as const;
const move: ActionDrawerSpec = {
  ...edit, id: "move", label: "Move to…", title: "Move a belonging",
  verb: "transfer_item_between_containers", inputSchemaRef: "transfer_item_between_containers",
  fields: [
    actor, item,
    { ...container, key: "fromContainerId", label: "Move from" },
    { ...container, key: "toContainerId", label: "Move to" },
  ],
  submitLabel: "Move item",
};
const equip: ActionDrawerSpec = {
  ...edit, id: "equip", label: "Equip or stow", title: "Equip or stow",
  verb: "equip_or_stow_edc", inputSchemaRef: "equip_or_stow_edc",
  fields: [
    actor, item, { key: "action", label: "Carry", kind: "toggle_pill", required: true,
      options: [{ id: "equip", label: "Keep ready" }, { id: "stow", label: "Stow" }] },
  ],
  submitLabel: "Change how I carry this",
};
const rest: ActionDrawerSpec = {
  ...edit, id: "rest", label: "Put away", title: "Return an item to its usual place",
  verb: "put_away_at_rest_spot", inputSchemaRef: "put_away_at_rest_spot",
  fields: [actor, item, { ...container, entityKinds: ["container"], key: "restSpotContainerId", label: "Storage at this stop" }],
  submitLabel: "Put away",
};
const note: ActionDrawerSpec = {
  ...edit, id: "note", label: "Add to item history", title: "Add to item history",
  verb: "annotate_provenance", inputSchemaRef: "annotate_provenance",
  fields: [
    actor, item, { key: "note", label: "Where did it come from?", kind: "text", multiline: true, required: true },
  ],
  submitLabel: "Add note",
};

const mine = { ownerEntityId: "$povEntityId" };
const layers = { tableId: "garments", filters: { ...mine, statusKey: "Wearing" }, lens: "presumed_self" } as const;
const worn = { ...layers, sortBy: "sortNum", limit: 25 } as const;
const carried = {
  tableId: "edc_loadouts", lens: "presumed_self", filters: { ...mine, statusKey: "Active" }, limit: 1,
} as const;
const presumedLensNote = "Contents and weight reflect what you last saw here.";
const person = {
  id: "on_person", label: "On person", query: "on_person", unit: "g", presumedLensNote,
  capacityUsedField: "currentCarryGrams", capacityMaxField: "maxCarryGrams",
};
const bags = {
  id: "bags", label: "Bags", query: "bags", presumedLensNote,
};
const transfer = {
  type: "TransferAndSlotBoard", transferAction: move, itemActions: [equip, rest, note], mobileMoveSheetLabel: "Move to…",
} as const;
const wardrobe: TransferAndSlotBoardNode = {
  ...transfer, containers: [person],
  slotDeck: { label: "Worn layers", query: "worn_slots", slots, presetQuery: "outfit_presets", swapPresetAction: swap },
  emptyNotice: { type: "EmptyNotice", title: "Nothing worn yet", body: "Choose a saved outfit or equip an item.", primaryAction: equip },
};

export const outfitViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "belongings", title: "Belongings, Wardrobe & Stashes", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    queries: {
      worn_slots: worn, on_person: carried,
      outfit_presets: { tableId: "edc_loadouts", filters: mine, sortBy: "sortText", limit: 25, lens: "presumed_self" },
      bags: { tableId: "container_links", filters: mine, sortBy: "sortNum", limit: 25, lens: "presumed_self" },
      vehicle_trunks: { blueprintId: "vehicles", tableId: "vehicles:compartments", sortBy: "sortText", limit: 25, lens: "presumed_self" },
      property_stashes: { blueprintId: "properties-strongholds", tableId: "properties-strongholds:room_stash_links", sortBy: "sortText", limit: 25, lens: "presumed_self" },
      history: { tableId: "item_provenance", filters: mine, sortBy: "sortNum", direction: "desc", limit: 25, lens: "witnessed_only" },
      garments: { tableId: "garments", filters: mine, sortBy: "sortNum", limit: 25, lens: "presumed_self" },
      layerCount: { ...layers, aggregate: "count", lens: "presumed_self" },
      warmth: { ...layers, aggregate: "sum", field: "numB", lens: "presumed_self" },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Wearing now", valueBind: "on_person.title" },
        kpis: [
          { label: "Layers worn", valueAgg: "layerCount", mobilePriority: true },
          { label: "Warmth", valueAgg: "warmth", mobilePriority: true },
          { label: "Carried", valueBind: "on_person.currentCarryGrams", unit: "g", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Belongings ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, personalLabel: "Myself", grants: ["property_access", "fleet_dispatch"] },
        toolbarActions: [swap, move, equip, { kind: "navigate", id: "fleet", label: "Open Fleet", targetWorkspaceAppId: "fleet-transit" }],
      },
      quickDockTile: { tileId: "wardrobe", label: "Belongings", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "on_person.title", secondaryBind: "on_person.itemLabel", icon: "backpack" },
      tabs: { type: "TabGroup", defaultTabId: "worn", localHorizontalScroll: true, tabs: [
        { id: "worn", label: "Worn & Presets", nodes: [
          wardrobe,
          { type: "LedgerTable", query: "garments", primaryColumn: "label", secondaryColumn: "slotLabel",
            columns: [
              { key: "label", label: "Clothing" },
              { key: "slotLabel", label: "Position" },
              { key: "condition", label: "Condition" },
              { key: "wearStatus", label: "Use" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No garments in view", body: "Clothing appears here with its condition and layer." } },
        ] },
        { id: "carry", label: "On Person & Bags", nodes: [
          { ...transfer, containers: [person, bags],
            emptyNotice: { type: "EmptyNotice", title: "Nothing packed", body: "Move something into a bag or keep it ready.", primaryAction: move } },
          { type: "LedgerTable", query: "history", primaryColumn: "note", secondaryColumn: "recordedTurnSeq",
            columns: [
              { key: "note", label: "Item history" },
              { key: "recordedTurnSeq", label: "Turn", format: "number" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No item histories yet",
              body: "Keep a note about a gift, loan or discovery.", primaryAction: note } },
        ] },
        { id: "storage", label: "Vehicles & Properties", nodes: [
          { ...transfer,
            itemActions: [
              ...transfer.itemActions,
              { ...move, id: "moveCargo", label: "Move vehicle cargo", title: "Move vehicle cargo", requiredAuthorityGrant: "fleet_dispatch" },
              { ...move, id: "moveStash", label: "Move stored items", title: "Move items at a property", requiredAuthorityGrant: "property_access" },
            ],
            containers: [person, bags,
              { id: "vehicle_trunks", label: "Vehicle trunks", query: "vehicle_trunks", capacityUsedField: "loadKg",
                capacityMaxField: "capacityKg", unit: "kg", presumedLensNote },
              { id: "property_stashes", label: "Property stashes", query: "property_stashes", presumedLensNote },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No storage in view", body: "Accessible trunks and room stashes appear here." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "worn", title: "What I’m carrying", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { on_person: carried, worn },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Active set", valueBind: "on_person.title" },
      { label: "Carrying", valueBind: "on_person.itemLabel" },
      { label: "Weight in grams", valueBind: "on_person.currentCarryGrams", format: "number" },
    ] },
      { type: "LedgerTable", query: "worn", primaryColumn: "label", secondaryColumn: "slotLabel",
        columns: [
          { key: "label", label: "Clothing" },
          { key: "slotLabel", label: "Position" },
          { key: "condition", label: "Condition" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "Nothing worn", body: "Equipped clothing appears here." } },
    ],
  }),
];
