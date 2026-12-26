// CORE §15.4 and UX §§4, 13.3, 13.9. UX §6.2. Fill bars and contents share the same perceived inventory.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec, type TransferAndSlotBoardNode } from "../views-v3-contract";

const workspace = { suiteId: "material-economy", workspaceAppId: "belongings-wardrobe" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "outfits-edc", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorEntityId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const item = { kind: "entity_query", key: "itemEntityId", label: "Item", entityKinds: ["item", "container"], required: true } as const;
const slots = ["head", "outer", "mid", "base", "hands", "legs", "feet", "accessory", "holster_bag"];
const swap: ActionDrawerSpec = {
  ...edit, id: "swap", label: "Swap Outfit Preset", title: "Swap Outfit Preset", variant: "primary",
  verb: "swap_outfit_preset", inputSchemaRef: "swap_outfit_preset",
  fields: [actor, { key: "presetId", kind: "entity_query", label: "Outfit", blueprintTable: "outfits-edc:outfit_preset", required: true }],
  submitLabel: "Wear this outfit",
};
const move: ActionDrawerSpec = {
  ...edit, id: "move", label: "Move to…", title: "Move a belonging",
  verb: "transfer_item_between_containers", inputSchemaRef: "transfer_item_between_containers",
  fields: [
    actor, item,
    { key: "destinationContainerEntityId", kind: "entity_query", label: "Move to", required: true,
      entityKinds: ["person", "container", "vehicle", "place"] },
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
  fields: [actor, item],
  submitLabel: "Put away",
};
const note: ActionDrawerSpec = {
  ...edit, id: "note", label: "Add to item history", title: "Add to item history",
  verb: "annotate_provenance", inputSchemaRef: "annotate_provenance",
  fields: [
    actor, item, { key: "note", label: "Where did it come from?", kind: "text", multiline: true, required: true },
    { key: "sourceEntityId", label: "Received from", kind: "entity_query", entityKinds: ["person", "collective"] },
  ],
  submitLabel: "Add note",
};

const worn = { tableId: "worn_slot_binding", lens: "presumed_self", sortBy: "sortNum", limit: 25 } as const;
const carried = {
  tableId: "edc_loadouts", lens: "presumed_self", filters: { ownerEntityId: "$povEntityId", statusKey: "Active" }, limit: 1,
} as const;
const layers = { tableId: "garments", filters: { ownerEntityId: "$povEntityId", statusKey: "Wearing" } } as const;
const presumedLensNote = "Contents and weight reflect what you last saw here.";
const person = {
  id: "on_person", label: "On person", query: "on_person", unit: "g", presumedLensNote,
  capacityUsedField: "currentCarryGrams", capacityMaxField: "maxCarryGrams",
};
const bags = {
  id: "bags", label: "Bags", query: "bags", unit: "kg", presumedLensNote,
  capacityUsedField: "massKg", capacityMaxField: "capacityKg",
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
      outfit_presets: { tableId: "outfit_preset", sortBy: "sortText", limit: 25, lens: "presumed_self" },
      bags: { tableId: "container_link", sortBy: "sortText", limit: 25, lens: "presumed_self" },
      vehicle_trunks: { blueprintId: "vehicles", tableId: "compartments", sortBy: "sortText", limit: 25, lens: "presumed_self" },
      property_stashes: { blueprintId: "properties-strongholds", tableId: "room_stash_link", sortBy: "sortText", limit: 25, lens: "presumed_self" },
      history: { tableId: "item_provenance", sortBy: "sortNum", direction: "desc", limit: 25, lens: "witnessed_only" },
      garments: { tableId: "garments", sortBy: "sortNum", limit: 25, lens: "presumed_self" },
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
          { type: "TimelineList", query: "history", emptyNotice: { type: "EmptyNotice", title: "No item histories yet",
            body: "Keep a note about a gift, loan or discovery.", primaryAction: note } },
        ] },
        { id: "storage", label: "Vehicles & Properties", nodes: [
          { ...transfer, containers: [person, bags,
              { id: "vehicle_trunks", label: "Vehicle trunks", query: "vehicle_trunks", capacityUsedField: "loadKg",
                capacityMaxField: "capacityKg", unit: "kg", presumedLensNote },
              { id: "property_stashes", label: "Property stashes", query: "property_stashes", capacityUsedField: "massKg",
                capacityMaxField: "capacityKg", unit: "kg", presumedLensNote },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No storage in view", body: "Accessible trunks and room stashes appear here." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "worn", title: "What I’m carrying", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { on_person: carried, worn: { ...layers, sortBy: "sortNum", lens: "presumed_self", limit: 25 } },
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
