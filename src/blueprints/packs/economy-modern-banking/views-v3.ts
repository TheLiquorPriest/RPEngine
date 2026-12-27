// CORE §§15.4, 15.6.6 and UX §§4, 13.3, 13.8–9. Cards are access to a balance, never a second source of funds.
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
  workspaceTitleOverride: {
    targetWorkspaceAppId: "finances-holdings", title: "Finances, Banking & Holdings", priority: 100,
  },
} as const satisfies PackStudioBindings;

const workspace = { suiteId: "material-economy", workspaceAppId: "finances-holdings" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "economy-modern-banking", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const card = { key: "cardId", label: "Card", kind: "entity_query", blueprintTable: "economy-modern-banking:payment_cards", required: true } as const;
const account = { key: "accountId", label: "Account", kind: "entity_query", blueprintTable: "economy-core:accounts", required: true } as const;
const limits = [
  { key: "spendingLimitMinor", label: "Per payment", kind: "currency", minMajor: 0 },
  { key: "dailySpendLimitMinorUnits", label: "Daily spending limit", kind: "currency", minMajor: 0 },
  { key: "dailyAtmLimitMinorUnits", label: "Daily cash withdrawal limit", kind: "currency", minMajor: 0 },
] as const;
const spend: ActionDrawerSpec = {
  ...edit, id: "spend", label: "+ Card payment", title: "Record a card payment", variant: "primary",
  verb: "record_card_spend", inputSchemaRef: "record_card_spend", requiredAuthorityGrant: "treasury_spend",
  fields: [
    actor, card, { ...account, key: "destAccountId", label: "Pay into" },
    { key: "amountMinor", label: "Amount", kind: "currency", minMajor: 0, required: true },
    { key: "channel", label: "Payment method", kind: "toggle_pill", required: true, options: [
      { id: "card_present", label: "In person" }, { id: "card_not_present", label: "Remote" },
    ] },
    { key: "atmWithdrawal", label: "Cash withdrawal", kind: "toggle" },
    { key: "memo", label: "Note", kind: "text" },
  ],
  submitLabel: "Record payment",
};
const freeze: ActionDrawerSpec = {
  ...edit, id: "freeze", label: "Freeze or unfreeze", title: "Freeze or unfreeze",
  verb: "freeze_or_unfreeze_card", inputSchemaRef: "freeze_or_unfreeze_card",
  recordArg: "cardId", when: { field: "status", equals: ["active", "frozen"] },
  fields: [actor, { key: "frozen", label: "Freeze this card", kind: "toggle", required: true }],
  submitLabel: "Update access",
};
const adjust: ActionDrawerSpec = {
  ...edit, id: "adjust", label: "Adjust limits", title: "Adjust limits",
  verb: "adjust_card_limit", inputSchemaRef: "adjust_card_limit",
  recordArg: "cardId",
  fields: [actor, ...limits],
  submitLabel: "Save limits",
};
const authorize: ActionDrawerSpec = {
  ...edit, id: "authorize", label: "Manage card access", title: "Manage card access",
  verb: "manage_authorized_user", inputSchemaRef: "manage_authorized_user",
  fields: [
    actor, card, { key: "userEntityId", label: "Card user", kind: "entity_query", entityKinds: ["person"], required: true },
    { key: "monthlyCapMinor", label: "Monthly spending limit", kind: "currency", minMajor: 0 },
    { key: "status", label: "Permission", kind: "toggle_pill", required: true,
      options: [{ id: "active", label: "Allow payments" }, { id: "revoked", label: "Revoke access" }] },
  ],
  submitLabel: "Save access",
};
const autopay: ActionDrawerSpec = {
  ...edit, id: "autopay", label: "Automatic payments", title: "Automatic payments",
  verb: "set_autopay_preference", inputSchemaRef: "set_autopay_preference",
  fields: [
    actor, { key: "facilityId", label: "Banking agreement", kind: "entity_query", blueprintTable: "economy-modern-banking:banking_facilities", required: true },
    { key: "autopayMode", label: "Each payment", kind: "toggle_pill", required: true, options: [
      { id: "off", label: "Off" }, { id: "minimum", label: "Minimum" }, { id: "full", label: "Full balance" },
    ] },
  ],
  submitLabel: "Save preference",
};
const retirePayroll: ActionDrawerSpec = {
  ...edit, audience: "gm_steward", id: "retirePayroll", label: "Retire payroll", title: "Retire payroll profile",
  verb: "retire_payroll_profile", inputSchemaRef: "retire_payroll_profile", recordArg: "profileId",
  when: { field: "status", equals: "active" },
  defaults: { retireLinkedRecurringFlow: true },
  fields: [
    { key: "retireLinkedRecurringFlow", label: "Also stop the linked scheduled payment", kind: "toggle",
      helpText: "Turn this off to keep the scheduled payment running." },
    { key: "note", label: "Retirement note", kind: "text", multiline: true },
  ],
  submitLabel: "Retire payroll",
};

const mine = { ownerEntityId: "$povEntityId" };
const payrollColumns = [
  { key: "label", label: "Payroll" },
  { key: "basisLabel", label: "Pay basis" },
  { key: "withholdingLabel", label: "Withholding" },
  { key: "matchLabel", label: "Employer match" },
];
const cards = { tableId: "payment_cards", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 } as const;
const active = { tableId: "payment_cards", lens: "presumed_self", aggregate: "count", filters: { ...mine, statusKey: "active" } } as const;
const frozen = { tableId: "payment_cards", lens: "presumed_self", aggregate: "count", filters: { ...mine, statusKey: "frozen" } } as const;

export const bankingViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "banking", title: "Cards & Access", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    extendsWorkspace: { target: "finances-holdings:money", tabId: "cards", priority: 10 },
    queries: {
      cards, active, frozen,
      lines: { tableId: "credit_lines", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 },
      credit: { tableId: "credit_lines", lens: "presumed_self", aggregate: "count", filters: { ...mine, statusKey: "active" } },
      users: { tableId: "authorized_users", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 },
      terms: { tableId: "banking_facilities", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 },
      payroll: { tableId: "payroll_profiles", lens: "presumed_self", filters: { ...mine, statusKey: "active" }, sortBy: "sortText", limit: 25 },
    },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Active cards", valueAgg: "active", format: "number" },
        kpis: [
          { label: "Frozen", valueAgg: "frozen", tone: "warn", mobilePriority: true },
          { label: "Open credit lines", valueAgg: "credit", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Cards ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, grants: ["treasury_spend"], personalLabel: "Myself" },
        toolbarActions: [spend, authorize, autopay],
      },
      quickDockTile: { tileId: "cards", label: "Cards", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "cards.label", secondaryBind: "cards.status", alertAggKey: "frozen", icon: "credit-card" },
      tabs: { type: "TabGroup", defaultTabId: "cards", localHorizontalScroll: true, tabs: [
        { id: "cards", label: "Cards & Access", nodes: [
          { type: "CardGrid", query: "cards", columns: { desktop: 3, tablet: 2, mobile: 1 },
            card: { idField: "cardId", titleField: "label", subtitleField: "network", badgeField: "status",
              statusToneMap: { active: "pos", frozen: "warn", lost: "neg", cancelled: "neg", replaced: "info" },
              metrics: [{ label: "Ending in", field: "last4" }, { label: "Payment limit", field: "spendingLimitMinor", format: "currency" }] },
            rowActions: [freeze, adjust],
            emptyNotice: { type: "EmptyNotice", title: "No cards in view", body: "Cards appear here when issued or shared with you." } },
          { type: "LedgerTable", query: "users", primaryColumn: "label", secondaryColumn: "status",
            columns: [
              { key: "label", label: "Person and card" },
              { key: "status", label: "Access" },
              { key: "monthlyCapMinor", label: "Monthly limit", format: "currency" },
              { key: "spentMinor", label: "Spent", format: "currency" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No shared cards", body: "Choose who can pay with a card and set a monthly limit.", primaryAction: authorize } },
          { type: "LedgerTable", query: "lines", primaryColumn: "label", secondaryColumn: "drawnMinor",
            columns: [
              { key: "label", label: "Credit line" },
              { key: "drawnMinor", label: "Borrowed", format: "currency" },
              { key: "limitMinor", label: "Limit", format: "currency" },
              { key: "aprBps", label: "Annual rate (%)", format: "percent_bps" },
              { key: "statusLabel", label: "Status" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No borrowing", body: "Credit limits and outstanding balances appear here." } },
          { type: "LedgerTable", query: "terms", primaryColumn: "label", secondaryColumn: "autopayLabel",
            columns: [
              { key: "label", label: "Account" },
              { key: "autopayLabel", label: "Automatic payment" },
              { key: "policyLabel", label: "Overdrafts" },
              { key: "apyBps", label: "Annual yield (%)", format: "percent_bps" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No banking terms", body: "Payment preferences and rates appear alongside each account." } },
          { type: "LedgerTable", query: "payroll", primaryColumn: "label", secondaryColumn: "basisLabel",
            columns: payrollColumns,
            rowActions: [retirePayroll],
            emptyNotice: { type: "EmptyNotice", title: "No payroll details", body: "Pay schedules and deductions appear here." } },
        ] },
      ] },
    }],
  }),
  // Keep the history searchable on its own cursor without reading it on the active payroll page.
  defineViewSpecV3({
    ...base, specId: "payrollHistory", title: "Retired payroll", hostSlot: "world.systems.workspace",
    audiences: ["gm_steward"],
    extendsWorkspace: { target: "finances-holdings:money", tabId: "payrollHistory", priority: 20 },
    queries: {
      retiredPayroll: { tableId: "payroll_profiles", lens: "legal_omniscient", veilOpenOnly: true,
        filters: { ...mine, statusKey: "retired" }, sortBy: "sortText", limit: 25 },
    },
    nodes: [{
      type: "LedgerTable", query: "retiredPayroll", primaryColumn: "label", secondaryColumn: "basisLabel",
      columns: [...payrollColumns, { key: "retiredNote", label: "Retirement note" }],
      emptyNotice: { type: "EmptyNotice", title: "No retired payroll profiles", body: "Retired profiles and their notes appear here." },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myCards", title: "My cards", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { cards, active, frozen },
    $agg: { active: "active", frozen: "frozen" },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Active cards", valueBind: "active", format: "number" },
      { label: "Frozen cards", valueBind: "frozen", format: "number" },
      { label: "Card", valueBind: "cards.label" },
      { label: "Ending in", valueBind: "cards.last4" },
    ] }],
  }),
];
