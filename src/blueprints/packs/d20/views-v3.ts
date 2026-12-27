// CORE §15.4 and UX §§4, 13.3, 13.9. Optional trials share the Character Sheet. Each roll keeps its own receipt.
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
  ...workspace, version: 3, blueprintId: "d20", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "entityId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const abilities = ["might", "agility", "stamina", "reason", "intuition", "presence"];
const challenge = [
  { key: "dc", label: "Difficulty", kind: "number", step: 1, required: true },
  { key: "advantage", label: "Advantage", kind: "toggle" },
  { key: "disadvantage", label: "Disadvantage", kind: "toggle" },
] as const;
const check: ActionDrawerSpec = {
  ...edit, id: "check", label: "Roll a check", title: "Roll a check", variant: "primary",
  verb: "rollCheck", inputSchemaRef: "rollCheck",
  fields: [
    actor, { key: "ability", label: "Ability", kind: "enum", options: abilities },
    { key: "skill", label: "Skill", kind: "text", helpText: "Choose one ability or enter a trained skill." },
    ...challenge,
  ],
  submitLabel: "Roll",
};
const save: ActionDrawerSpec = {
  ...edit, id: "save", label: "Saving throw", title: "Saving throw",
  verb: "rollSavingThrow", inputSchemaRef: "rollSavingThrow",
  fields: [
    actor, { key: "save", label: "Saving throw", kind: "enum", options: ["fortitude", "reflex", "will"], required: true },
    ...challenge,
  ],
  submitLabel: "Roll saving throw",
};
const pov = { ...actor, key: "actorId" } as const;
const prepare: ActionDrawerSpec = {
  ...edit, id: "prepare", label: "Prepare a trial", title: "Prepare a trial",
  verb: "prepare_trial_stance", inputSchemaRef: "prepare_trial_stance",
  fields: [pov, { key: "stance", label: "Approach", kind: "enum", options: ["normal", "advantage", "disadvantage"], required: true }],
  submitLabel: "Save approach",
};
const modifier: ActionDrawerSpec = {
  ...edit, id: "modifier", label: "Situational modifier", title: "Situational modifier",
  verb: "toggle_situational_modifier", inputSchemaRef: "toggle_situational_modifier",
  defaults: { enabled: true },
  fields: [
    pov, { key: "modifierId", label: "Situational modifier", kind: "entity_query", blueprintTable: "d20:ability_profiles", required: true },
    { key: "enabled", label: "Apply modifier", kind: "toggle", required: true },
  ],
  submitLabel: "Save modifier",
};
const spend: ActionDrawerSpec = {
  ...edit, id: "spend", label: "Use a spell slot", title: "Use a spell slot",
  verb: "spendSpellSlot", inputSchemaRef: "spendSpellSlot",
  fields: [actor, { key: "level", label: "Spell level", kind: "number", step: 1, min: 1, required: true }],
  submitLabel: "Use slot",
};
const rest: ActionDrawerSpec = {
  ...edit, id: "rest", label: "Complete rest", title: "Complete rest",
  verb: "completeRest", inputSchemaRef: "completeRest",
  fields: [actor],
  submitLabel: "Restore slots",
};

const mine = { ownerEntityId: "$povEntityId" };
const profiles = { tableId: "ability_profiles", filters: mine, sortBy: "sortText", limit: 20 } as const;
const checks = { tableId: "skill_checks", filters: mine, sortBy: "sortNum", direction: "desc", limit: 20 } as const;
const slots = { tableId: "spell_slots", filters: mine, sortBy: "sortNum", limit: 25 } as const;

export const d20ViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "abilities", title: "Trials & Training", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "character-vitality-endeavors:characters", tabId: "sheet", priority: 5 },
    queries: {
      profiles, checks, slots,
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Training", valueBind: "profiles.label" },
        kpis: [
          { label: "Fortitude", valueBind: "profiles.saves.fortitude", mobilePriority: true },
          { label: "Reflex", valueBind: "profiles.saves.reflex", mobilePriority: true },
          { label: "Will", valueBind: "profiles.saves.will", mobilePriority: true },
          { label: "Proficiency", valueBind: "profiles.proficiencyBonus" },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Trials ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        toolbarActions: [check, save, prepare, modifier, spend, rest],
      },
      quickDockTile: { tileId: "trials", label: "Trials", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "checks.label", secondaryBind: "checks.body", icon: "dice" },
      tabs: { type: "TabGroup", defaultTabId: "sheet", localHorizontalScroll: true, tabs: [
        { id: "sheet", label: "Character Sheet", nodes: [
          { type: "LedgerTable", query: "profiles", primaryColumn: "label", secondaryColumn: "abilitySummary",
            columns: [
              { key: "label", label: "Character" },
              { key: "abilitySummary", label: "Abilities" },
              { key: "skillSummary", label: "Skills" },
              { key: "conditionLabel", label: "Conditions" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No training recorded", body: "Abilities and skills appear here once training is recorded." } },
          { type: "ClockAndTrackGrid", query: "slots", layout: "tracks",
            titleField: "label", currentField: "remaining", maxField: "capacity",
            stageLabelField: "status",
            emptyNotice: { type: "EmptyNotice", title: "No spell slots", body: "Spell slots appear here for characters who use them." } },
          { type: "LedgerTable", query: "checks", primaryColumn: "label", secondaryColumn: "body",
            columns: [
              { key: "label", label: "Trial" },
              { key: "body", label: "Result and odds" },
              { key: "breakdown", label: "Modifiers" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No rolls yet", body: "Checks and saving throws appear here with their odds.", primaryAction: check } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "attempt", title: "My trials", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { profiles, checks },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Skills", valueBind: "profiles.skillSummary" },
      { label: "Spell slots", valueBind: "profiles.slotSummary" },
      { label: "Last roll", valueBind: "checks.body" },
    ] }],
  }),
];
