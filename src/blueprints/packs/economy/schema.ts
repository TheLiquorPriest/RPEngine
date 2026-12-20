// CORE §9.2 #1, CR1.7–8. Each consolidated book has one currency and scale.
// Balances use the normal side of the account, including debts owed as credits.
import { arr, bool, int, num, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { id, scalarAmountSchema, text } from "../../sdk/schema";

const max = Number.MAX_SAFE_INTEGER;
export const money = int({ minimum: -max, maximum: max });
export const nonnegative = int({ minimum: 0, maximum: max });
const positive = int({ minimum: 1, maximum: max });
const precision = int({ minimum: 0, maximum: 100 });
const bps = int({ minimum: 0, maximum: 10000 });
const ids = arr(text, { uniqueItems: true });
export const ownership = {
  whoseOf: opt(obj({ legalEntityId: text, presumedEntityId: opt(text) })),
  heldInTrustFor: opt(text), leasedTo: opt(text),
};
const stake = obj({ holderEntityId: text, shareClass: text, shares: positive, percentBps: bps });
const holding = obj({
  entityId: text, name: text, orgType: oneOf(["company", "llc", "llp", "trust", "subsidiary"]),
  parentOrgId: opt(text), stakes: arr(stake), ...ownership,
});
const property = obj({
  propertyId: text, name: text, valueMinorUnits: nonnegative, ...ownership,
  costMinorUnits: opt(nonnegative), salvageMinorUnits: opt(nonnegative), serviceYear: opt(int()), usefulLifeYears: opt(positive),
});
const lease = obj({
  leaseId: text, propertyId: text, kind: oneOf(["mineral", "agrarian", "commercial"]), leasedTo: text,
  rentMinorUnits: nonnegative, royaltyBps: bps, scheduleId: id,
});
const structure = { ...ownership, holdings: arr(holding), properties: arr(property), leases: arr(lease) };
export const holdingStructure = obj({ ...structure, ownershipDisplay: text, holdingsDisplay: text });
export const accountKinds = ["checking", "savings", "cash_wallet", "trust_account", "credit_line",
  "loan", "note", "revenue", "expense", "equity"] as const;
const accountKind = oneOf(accountKinds);
const accountFields = {
  accountId: text, kind: accountKind, balanceMinorUnits: money, ownerEntityId: opt(text), orgId: opt(text),
};
const account = obj({ ...accountFields, currency: text, minorUnits: precision });
const card = obj({
  cardId: text, accountId: text, authorizedEntityIds: ids, limitMinorUnits: nonnegative, frozen: bool(),
});
const flow = obj({
  flowId: text, kind: oneOf(["wage", "allowance", "rent", "lease", "loan_payment", "dividend", "tax"]),
  payerAccountId: text, payeeAccountId: text, amountMinorUnits: positive, scheduleId: id, active: bool(),
  leaseId: opt(text), productionMinorUnits: opt(nonnegative),
});
const employment = oneOf(["employed", "unemployed", "retired"]);
const amendment = {
  reason: text, targetAccountId: text, deltaMinorUnits: money, originalRef: text,
};
const entry = obj({
  reference: text, debitAccountId: text, creditAccountId: text, amountMinorUnits: positive,
  clockMs: num(), description: text, periodKey: opt(text),
});
const income = { year: int(), revenueMinorUnits: money, expenseMinorUnits: money };
export const statement = obj({
  ...income, capitalGainsMinorUnits: money, depreciationMinorUnits: nonnegative,
  taxLiabilityMinorUnits: nonnegative, taxableIncomeMinorUnits: nonnegative, netWorthMinorUnits: money,
});
const period = obj({ flowId: text, periodKey: text });
export const totals = obj({
  assetsMinorUnits: money, liabilitiesMinorUnits: money, equityMinorUnits: money,
  openingEquityOffsetMinorUnits: money, netWorthMinorUnits: money, liquidMinorUnits: money,
});
export const financialBook = obj({
  currency: opt(text), minorUnits: precision, accounts: arr(account), cards: arr(card), flows: arr(flow), employment,
  openingEquityOffsetMinorUnits: money, totals, netWorthMinorUnits: money,
  ledger: arr(entry), amendments: arr(obj(amendment)), postedPeriods: arr(period), arrears: arr(period),
  vagueSpends: arr(obj({ id: text, amount: scalarAmountSchema, description: text, clockMs: num() })),
  annualTotals: arr(obj(income)), fiscalYears: arr(statement),
});
export const walletSummary = obj({
  liquidDisplay: text, acutePressure: text, cardStatus: text, recentSpend: union([scalarAmountSchema, text]),
  employmentDisplay: text, netWorthDisplay: text, receipt: text,
});
export const spend = obj({
  entityId: text, bookEntityId: opt(text), id: opt(text), accountId: opt(text), cardId: opt(text),
  expenseAccountId: opt(text), amount: scalarAmountSchema, description: text, motionId: opt(text),
});
export const spendResult = obj({ id: text, amount: scalarAmountSchema, amountMinorUnits: opt(positive), description: text });
export const baseline = union([
  obj({
    entityId: text, currency: opt(text), minorUnits: opt(precision),
    accounts: arr(obj({ ...accountFields, currency: opt(text), minorUnits: opt(precision) }), { minItems: 1 }),
    cards: opt(arr(card)), flows: opt(arr(flow)), employment: opt(employment),
    holdingStructure: opt(obj(structure)), openingEquityOffsetMinorUnits: opt(money), fiscalYear: opt(int()),
  }),
  // The flat drawer can open or reset a single account without replacing its siblings.
  obj({ entityId: text, accountId: text, kind: accountKind, balanceMinorUnits: money, currency: text, minorUnits: opt(precision) }),
]);
export const amend = obj({ entityId: text, ...amendment });
export const amendResult = obj({ beforeMinorUnits: money, afterMinorUnits: money, applied: bool() });
export const reconcile = obj({
  entityId: text, balances: opt(arr(obj({ accountId: text, balanceMinorUnits: money }))),
  cards: opt(arr(card)), expectedNetWorthMinorUnits: opt(money), openingEquityOffsetMinorUnits: opt(money),
});
export const reconciliation = obj({ before: totals, after: totals, balanced: bool() });
export const payday = obj({ entityId: text, periodKey: text, scheduleId: opt(id) });
export const payments = obj({ periodKey: text, posted: ids, skipped: ids, overdue: ids, transferredMinorUnits: nonnegative });
export const fiscal = obj({
  entityId: text, year: int(), taxRateBps: bps,
  sales: opt(arr(obj({ proceedsMinorUnits: nonnegative, basisMinorUnits: nonnegative }))),
  capitalGainsMinorUnits: opt(money), depreciationMinorUnits: opt(nonnegative),
});
export const transfer = obj({ entityId: text, assetId: opt(text), ...ownership,
  releaseTrust: opt(bool()), endLease: opt(bool()) });
export const ownershipResult = obj({ ...ownership, ownershipDisplay: text });
