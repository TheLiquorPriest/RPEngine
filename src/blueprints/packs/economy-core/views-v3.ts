// CORE §§15.4, 15.6.6 and UX §§4, 13.3, 13.8–9. A balance stays in its own currency and lens.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec, type ViewSpecV3Field } from "../views-v3-contract";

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
    workspaceAppId: "finances-holdings", title: "Finances & Holdings",
    summarySlot: "spendable_cash", alertSlot: "card_alert", order: 2,
  },
} as const satisfies PackStudioBindings;

const workspace = { suiteId: "material-economy", workspaceAppId: "finances-holdings" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "economy-core", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

const account = (key: string, label: string): ViewSpecV3Field => ({
  key, label, kind: "entity_query", blueprintTable: "economy-core:accounts", required: true,
});
const from = account("sourceAccountId", "Pay from");
const amount = { key: "amountMinor", label: "Amount", kind: "currency", currencyKey: "currency", minMajor: 0, required: true } as const;
const memo = { key: "memo", label: "Note", kind: "text" } as const;
const currency = { key: "currency", label: "Currency", kind: "text", helpText: "Leave blank to use the account currency." } as const;
const transfer: ActionDrawerSpec = {
  ...edit, id: "transfer", label: "+ Transfer", title: "Transfer money", variant: "primary",
  verb: "transfer_funds", inputSchemaRef: "transfer_funds", requiredAuthorityGrant: "treasury_spend",
  fields: [actor, from, account("destAccountId", "Pay into"), currency, amount,
    { key: "fxRate", label: "Exchange rate", kind: "number", min: 0, helpText: "Only for different currencies." },
    memo],
  submitLabel: "Transfer money",
};
const expense: ActionDrawerSpec = {
  ...edit, id: "expense", label: "Log a purchase", title: "Record a purchase or expense",
  verb: "log_purchase_expense", inputSchemaRef: "log_purchase_expense", requiredAuthorityGrant: "treasury_spend",
  fields: [actor, account("accountId", "Paid from"), currency, amount, { ...memo, label: "Purchase description", required: true }], submitLabel: "Record expense",
};
const count: ActionDrawerSpec = {
  ...edit, id: "count", label: "Count balance", title: "Replace an estimate with a counted balance",
  verb: "calibrate_vague_note", inputSchemaRef: "calibrate_vague_note", recordArg: "accountId",
  when: { field: "amountMode", equals: "vague" },
  fields: [actor, { kind: "currency", key: "balanceMinor", label: "Counted balance", required: true }, memo],
  submitLabel: "Use counted balance",
};
const updateAccount: ActionDrawerSpec = {
  ...edit, audience: "gm_steward", id: "updateAccount", label: "Edit account", title: "Update account",
  verb: "update_account", inputSchemaRef: "update_account", recordArg: "accountId",
  when: { field: "tableId", equals: "accounts" },
  fields: [
    { key: "label", label: "Account name", kind: "text", placeholder: "New account name" },
    { key: "status", label: "Account status", kind: "toggle_pill", options: [
      { id: "active", label: "Active" }, { id: "frozen", label: "Frozen" }, { id: "closed", label: "Closed" },
    ], helpText: "To close the account, first bring its balance and holds to zero." },
    { key: "collectiveEntityId", label: "Managing organization", kind: "entity_query", entityKinds: ["collective"] },
    { key: "heldInTrustForEntityId", label: "Held in trust for", kind: "entity_query", entityKinds: ["person", "collective"] },
    { key: "presumedHolderEntityId", label: "Presumed holder", kind: "entity_query", entityKinds: ["person", "collective"] },
  ],
  submitLabel: "Update account",
};
const pay: ActionDrawerSpec = {
  ...edit, id: "pay", label: "Pay now", title: "Pay this installment", recordArg: "flowId",
  verb: "pay_obligation", inputSchemaRef: "pay_obligation", requiredAuthorityGrant: "treasury_spend",
  when: { field: "statusLabel", equals: "Active" }, fields: [actor], submitLabel: "Make payment",
};
const dispute: ActionDrawerSpec = {
  ...edit, id: "dispute", label: "Dispute payment", title: "Dispute a payment", recordArg: "flowId",
  verb: "dispute_obligation", inputSchemaRef: "dispute_obligation", when: { field: "status", equals: "active" },
  fields: [actor],
  submitLabel: "Open dispute",
};
const contract: ActionDrawerSpec = {
  ...edit, id: "contract", label: "Sign contract", title: "Sign an existing agreement",
  verb: "sign_or_amend_contract", inputSchemaRef: "sign_or_amend_contract", requiredAuthorityGrant: "treasury_spend",
  fields: [actor, { key: "contractId", label: "Contract", kind: "entity_query", blueprintTable: "economy-core:contracts", required: true },
    { key: "partyEntityId", label: "Signing for", kind: "entity_query", entityKinds: ["person", "collective"],
      helpText: "Leave blank to sign for yourself." }],
  submitLabel: "Sign contract",
};
// CORE §16.7. The activation window and the first due date are independent.
const storyTime = { kind: "date_story", includeTime: true, format: "clock_ms" } as const;
const recurringPayment = {
  ...edit, audience: "gm_steward", verb: "upsertRecurringFlow", inputSchemaRef: "upsertRecurringFlow",
  defaults: { scheduleId: "payday_1_15", cadence: "recurring", status: "active" },
  fields: [
    { key: "label", label: "Payment name", kind: "text", required: true },
    { key: "payerEntityId", label: "Payer", kind: "entity_query", entityKinds: ["person", "collective"], required: true },
    { key: "payeeEntityId", label: "Recipient", kind: "entity_query", entityKinds: ["person", "collective"], required: true },
    from, account("destAccountId", "Pay into"),
    { key: "signatoryEntityIds", label: "Authorized signers", kind: "entity_query", entityKinds: ["person"], allowMultiple: true,
      helpText: "Choose living signers for organization, trust or multi-signature accounts." },
    { key: "currency", label: "Currency", kind: "text", required: true },
    amount,
    { key: "scheduleId", label: "Pay schedule", kind: "toggle_pill", required: true,
      options: [{ id: "payday_1_15", label: "1st and 15th" }],
      helpText: "Settled automatically on the 1st and 15th of each month." },
    { key: "cadence", label: "Frequency", kind: "toggle_pill", options: [
      { id: "recurring", label: "Recurring" }, { id: "one_off", label: "One-time" },
    ] },
    { key: "flowKind", label: "Category", kind: "entity", options: [
      { id: "wage", label: "Wage" }, { id: "stipend", label: "Stipend" }, { id: "rent", label: "Rent" },
      { id: "dues", label: "Dues" }, { id: "lease", label: "Lease" }, { id: "allowance", label: "Allowance" },
      { id: "dividend", label: "Dividend" }, { id: "loan_payment", label: "Loan payment" }, { id: "tithe", label: "Tithe" },
      { id: "tribute", label: "Tribute" }, { id: "tax", label: "Tax" }, { id: "retainer", label: "Retainer" },
      { id: "invoice", label: "Invoice" }, { id: "tab", label: "Tab" }, { id: "custom", label: "Custom" },
    ] },
    { key: "status", label: "Status", kind: "toggle_pill", options: [
      { id: "active", label: "Active" }, { id: "suspended", label: "Suspended" },
      { id: "disputed", label: "Disputed" }, { id: "closed", label: "Closed" },
    ] },
    { key: "dueAtClockMs", label: "First due date", ...storyTime },
    { key: "startAtClockMs", label: "Active from", ...storyTime, helpText: "Leave blank to start right away." },
    { key: "endAtClockMs", label: "Active until", ...storyTime, helpText: "Leave blank to continue until stopped." },
  ],
} as const;
const schedulePayment: ActionDrawerSpec = {
  ...recurringPayment, id: "schedulePayment", label: "Schedule payment", title: "Schedule a recurring payment", variant: "secondary",
  fields: [
    { key: "flowId", label: "Existing payment", kind: "entity_query", blueprintTable: "economy-core:recurring_flows",
      helpText: "Leave blank to schedule a new payment." },
    ...recurringPayment.fields,
  ],
  submitLabel: "Save payment",
};
const editPayment: ActionDrawerSpec = {
  ...recurringPayment, id: "editPayment", label: "Edit schedule", title: "Edit recurring payment",
  recordArg: "flowId", submitLabel: "Update payment",
};
const holding: ActionDrawerSpec = {
  ...edit, audience: "gm_steward", id: "holding", label: "Record holding", title: "Record a property or investment",
  verb: "upsertHolding", inputSchemaRef: "upsertHolding",
  fields: [
    { key: "holdingId", label: "Existing holding", kind: "entity_query", blueprintTable: "economy-core:holdings" },
    { key: "holderEntityId", label: "Holder", kind: "entity_query", entityKinds: ["person", "collective"], required: true },
    { key: "assetLabel", label: "Name", kind: "text", required: true },
    { key: "assetEntityId", label: "Property or company", kind: "entity_query", entityKinds: ["place", "parcel", "collective", "item", "vehicle"] },
    { key: "holdingKind", label: "Interest", kind: "enum", required: true,
      options: ["equity", "property", "lease", "trust beneficiary", "debt note", "royalty right", "mineral interest", "option"] },
    { key: "shareBps", label: "Share (%)", kind: "percent_bps", minPct: 0, maxPct: 100, stepPct: 0.01 },
    { key: "currency", label: "Currency", kind: "text", required: true },
    { key: "valuationMinor", label: "Full value", kind: "currency", currencyKey: "currency", minMajor: 0, required: true },
    { key: "heldInTrustForEntityId", label: "Held in trust for", kind: "entity_query", entityKinds: ["person", "collective"] },
    { key: "trustRevealed", label: "Beneficiary knows about this trust", kind: "toggle" }],
  submitLabel: "Save holding",
};

const mine = { ownerEntityId: "$povEntityId" };
const byCurrency = { aggregate: "sum", groupBy: "parentRecordId", byCurrency: true } as const;
const spendable = {
  ...byCurrency, tableId: "accounts", field: "numB", lens: "presumed_self",
  filters: { ...mine, tags: "Asset", statusKey: "active" },
} as const;
const held = { ...mine, statusKey: ["active", "estate_frozen", "frozen_estate", "frozen"] } as const;
const legal = {
  ...byCurrency, tableId: "accounts", field: "sortNum", lens: "legal_omniscient", veilOpenOnly: true,
} as const;
const due = { tableId: "recurring_flows", lens: "presumed_self", filters: { ...mine, statusKey: "active" }, aggregate: "count" } as const;
const accounts = { tableId: "accounts", lens: "presumed_self", filters: { ...mine, tags: "Customer account" }, sortBy: "sortText", limit: 25 } as const;

export const economyViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "money", title: "Finances & Holdings", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward"],
    queries: {
      accounts, spendable, due,
      active: { tableId: "accounts", lens: "presumed_self", aggregate: "count", filters: { ...mine, tags: "Customer account", statusKey: "active" } },
      frozen: { tableId: "accounts", lens: "presumed_self", aggregate: "count", filters: { ...mine, statusKey: ["estate_frozen", "frozen_estate", "frozen"] } },
      assets: { ...legal, filters: { ...held, tags: "Asset" } },
      liabilities: { ...legal, filters: { ...held, tags: "Debt" } },
      equity: { ...legal, tableId: "holdings", filters: { ...mine, tags: "Owned" } },
      holdings: { tableId: "holdings", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 },
      payments: { tableId: "recurring_flows", lens: "presumed_self", filters: mine, sortBy: "sortText", limit: 25 },
      // Contracts index all parties by tag. There is no single owner.
      contracts: { tableId: "contracts", lens: "presumed_self", filters: { tags: "$povEntityId" }, sortBy: "sortText", limit: 25 },
      journal: { tableId: "journal_postings", lens: "legal_omniscient", sortBy: "sortNum", direction: "desc", limit: 25, veilOpenOnly: true },
    },
    $agg: { spendable: "spendable", netWorth: "assets", "netWorth.plus": "equity", "netWorth.minus": "liabilities" },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Spendable now", valueAgg: "spendable", format: "currency",
          subtitle: "After holds, grouped by currency",
          veilSplit: { povLabel: "Spendable now", gmLabel: "Legal net worth", gmAggKey: "netWorth",
            deltaSummary: "Net worth includes property and subtracts debts. Managed funds and estimates are separate." } },
        kpis: [
          { label: "Active accounts", valueAgg: "active", mobilePriority: true },
          { label: "Scheduled payments", valueAgg: "due", mobilePriority: true },
          { label: "Frozen accounts", valueAgg: "frozen", tone: "warn", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Finances ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, grants: ["treasury_spend"], personalLabel: "Myself" },
        toolbarActions: [transfer, expense, contract, schedulePayment, holding],
      },
      quickDockTile: { tileId: "spendable", label: "Spendable", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "spendable", alertAggKey: "frozen", icon: "wallet" },
      tabs: { type: "TabGroup", defaultTabId: "accounts", localHorizontalScroll: true, tabs: [
        { id: "accounts", label: "Accounts & Cash", nodes: [{
          type: "LedgerTable", query: "accounts", primaryColumn: "label", secondaryColumn: "balanceLabel",
          columns: [{ key: "label", label: "Account" }, { key: "balanceLabel", label: "Balance", align: "right" },
            { key: "statusLabel", label: "Status" }],
          rowActions: [count, updateAccount],
          emptyNotice: { type: "EmptyNotice", title: "No accounts in view", body: "Cash and accounts appear here as you gain access." },
        }] },
        { id: "holdings", label: "Investments, Trusts & Property", nodes: [{
          type: "LedgerTable", query: "holdings", primaryColumn: "assetLabel", secondaryColumn: "worthMinor",
          columns: [{ key: "assetLabel", label: "Holding" }, { key: "worthMinor", label: "Share value", format: "currency", align: "right" },
            { key: "shareBps", label: "Share (%)", format: "percent_bps" }, { key: "statusLabel", label: "Status" }],
          emptyNotice: { type: "EmptyNotice", title: "No holdings in view", body: "Property, shares and trust interests appear here." },
        }] },
        { id: "recurring", label: "Recurring & Contracts", badgeAggKey: "due", nodes: [
          { type: "LedgerTable", query: "payments", primaryColumn: "label", secondaryColumn: "amountMinor",
            columns: [{ key: "label", label: "Payment" }, { key: "amountMinor", label: "Amount", format: "currency" },
              { key: "startAtClockMs", label: "Starts", format: "date_story" },
              { key: "endAtClockMs", label: "Ends", format: "date_story" },
              { key: "dueAtClockMs", label: "Due", format: "date_story" }, { key: "arrearsMinor", label: "Overdue", format: "currency" },
              { key: "statusLabel", label: "Status" }], rowActions: [pay, dispute, editPayment],
            emptyNotice: { type: "EmptyNotice", title: "No scheduled payments", body: "Income and bills appear here with their due dates." } },
          { type: "LedgerTable", query: "contracts", primaryColumn: "title", secondaryColumn: "termsSummary",
            columns: [{ key: "title", label: "Contract" }, { key: "termsSummary", label: "Terms" },
              { key: "valueMinor", label: "Value", format: "currency" }, { key: "status", label: "Status" },
              { key: "effectiveClockMs", label: "Starts", format: "date_story" },
              { key: "expiryClockMs", label: "Expires", format: "date_story" }],
            emptyNotice: { type: "EmptyNotice", title: "No contracts", body: "Agreements you can sign or have signed appear here." } },
        ] },
        { id: "ledger", label: "Ledger & Receipts", nodes: [
          { type: "LedgerTable", query: "payments", primaryColumn: "label", secondaryColumn: "paidMinor",
            columns: [{ key: "label", label: "Payment" }, { key: "paidMinor", label: "Paid to date", format: "currency", align: "right" },
              { key: "arrearsMinor", label: "Still owed", format: "currency" }, { key: "statusLabel", label: "Status" }],
            rowActions: [dispute],
            emptyNotice: { type: "EmptyNotice", title: "No payments in view", body: "Track amounts paid and overdue for each agreement." } },
          { type: "LedgerTable", query: "journal", primaryColumn: "memo", secondaryColumn: "amountLabel",
            columns: [{ key: "memo", label: "Reason" }, { key: "amountLabel", label: "Payment" },
              { key: "worldClockMs", label: "Paid on", format: "date_story" }],
            emptyNotice: { type: "EmptyNotice", title: "No entries yet", body: "Opening balances, payments and corrections appear here." } },
        ] },
      ] },
      detailDrawer: { titleField: "label", subtitleField: "statusLabel",
        sections: [{ id: "balance", title: "Account details", query: "accounts", fields: [
          { label: "Balance", field: "balanceLabel" }, { label: "Holds", field: "holdsMinor", format: "currency" },
          { label: "Signatures required", field: "signatoryThreshold", format: "number" },
          { label: "Legal owner", field: "ownerEntityId", format: "entity_link", veilOpenOnly: true },
        ] }], actions: [count, updateAccount] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "purse", title: "My finances", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { spendable, due },
    $agg: { spendable: "spendable", due: "due" },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Spendable now", valueBind: "spendable", format: "currency" },
      { label: "Scheduled payments", valueBind: "due", format: "number" },
    ] }],
  }),
];
