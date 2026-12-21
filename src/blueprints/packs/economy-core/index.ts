// CORE §§3.3, 9.1–9.3. One currency and scale per account, with append-only
// paired postings and separate schedules and interests in property.
import { arr, bool, int, map, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { bps, entity, guestTools, integer, link, names, natural, positive, record, verb } from "./authoring";
import { books } from "./ledger";
import { economyViews } from "./views";

const currency = str({ pattern: "^[^\\s:]+$" });
const scale = int({ minimum: 0, maximum: 100 });
const kind = oneOf(["cash_wallet","vault","checking","savings","clearing","fx_clearing","trust_escrow","receivable","payable"]);
const status = oneOf(["active","frozen_estate","frozen","closed"]);
const interest = { heldInTrustForEntityId: link, trustRevealed: opt(bool()), successionRequired: opt(bool()) };
const estimate = {
  amountMode: opt(oneOf(["exact","vague"])), vagueProse: opt(text),
  vagueBand: opt(oneOf(["trivial","modest","significant","heavy","ruinous"])),
};
const accountFields = {
  kind, currency, minorUnits: scale, collectiveEntityId: link, label: text, ...interest, ...estimate,
  holdsMinor: opt(natural), signatoryThreshold: opt(positive),
};
const account = obj({
  ...accountFields, accountId: text, ownerEntityId: nullable(text), balanceMinor: integer, tags: names, status,
  availableMinor: natural, worthMinor: integer, statusLabel: text, balanceLabel: text, positionTags: names,
});
const posting = obj({
  postingId: text, currency, minorUnits: scale, debitAccountId: text, creditAccountId: text, amountMinor: positive,
  fxRate: opt(num({exclusiveMinimum:0})), memo: text, stateSeq: natural, worldClockMs: num(), tags: names,
  periodKey: opt(text), flowId: opt(text), amountLabel: text,
});
const flowFields = {
  payerEntityId: text, payeeEntityId: text, sourceAccountId: text, destAccountId: text, currency,
  amountMinor: positive, scheduleId: text, label: text, status: opt(oneOf(["active","suspended","disputed","estate_claim","closed"])),
  flowKind: opt(oneOf(["wage","stipend","rent","dues","lease","allowance","dividend","loan_payment","custom"])),
  shortfallPolicy: opt(oneOf(["arrears","partial","block","forgive","overdraft"])),
};
const flow = obj({ ...flowFields, flowId: text, lastPeriodKey: opt(text), paidMinor: natural, arrearsMinor: natural, statusLabel: text });
const holdingFields = {
  holderEntityId: text, assetEntityId: link, assetLabel: text, ...interest,
  holdingKind: oneOf(["equity","property","lease","trust_beneficiary","debt_note"]),
  shareBps: opt(bps), valuationMinor: natural, currency, status: opt(oneOf(["active","estate_review","disposed"])),
};
const holding = obj({ ...holdingFields, holdingId: text, statusLabel: text, worthMinor: integer, positionTags: names });
const payment = { amountMinor: positive, currency: opt(currency), memo: opt(text), tags: opt(names), postingId: opt(text) };
const transfer = obj({
  ...payment, sourceAccountId: text, destAccountId: text, fxRate: opt(num({exclusiveMinimum:0})),
  actorEntityId: opt(text), signatoryEntityIds: opt(names),
});
const result = obj({ postingIds: names, amountMinor: positive, receivedMinor: positive, centDrift: integer,
  driftByCurrency: map(integer) });
const buckets = arr(obj({ currency, amountMinor: integer, personalMinor: integer, institutionalMinor: integer, trustMinor: integer }));
const lens = oneOf(["legal_omniscient","presumed_self"]);
const summary = obj({ actorEntityId: text, lens, spendableNowByCurrency: buckets, legalNetWorthByCurrency: buckets });
const estateRefs = [entity("heldInTrustForEntityId")];

export const economyCoreBlueprint = defineBlueprint({
  id: "economy-core", semver: "2.0.0", title: "Money & Property", dependencies: [],
  description: "Track balances, payments, property and spending rights in each currency.",
  defaultGranularity: "detailed", defaultRuleBindingPolicy: "log_and_reconcile",
  components: [], relations: [], archetypes: [], guidanceFragments: [], guestSource: guestTools + books,
  tables: [
    defineBlueprintTable({
      tableId: "accounts", schema: account, public: true, uniqueBy: "accountId",
      indexMap: { ownerEntityId: "ownerEntityId", targetEntityId: "collectiveEntityId", parentRecordId: "currency",
        statusKey: "status", sortNum: "balanceMinor", numB: "availableMinor", sortText: "label", tags: "tags" },
      refs: [entity("ownerEntityId"),entity("collectiveEntityId"),...estateRefs],
      omnibarIndex: { label: "label", subtitle: "currency", tags: "positionTags" },
    }),
    defineBlueprintTable({
      tableId: "journal_postings", schema: posting, uniqueBy: "postingId", audiences: ["gm_steward"],
      indexMap: { parentRecordId: "creditAccountId", targetEntityId: "debitAccountId", statusKey: "currency",
        sortNum: "stateSeq", numB: "amountMinor", sortText: "memo", tags: "tags" },
      refs: [record("debitAccountId","accounts"),record("creditAccountId","accounts")],
    }),
    defineBlueprintTable({
      tableId: "recurring_flows", schema: flow, uniqueBy: "flowId",
      indexMap: { ownerEntityId: "payerEntityId", targetEntityId: "payeeEntityId", parentRecordId: "scheduleId",
        statusKey: "status", sortNum: "amountMinor", numB: "arrearsMinor", sortText: "label" },
      refs: [entity("payerEntityId"),entity("payeeEntityId"),record("sourceAccountId","accounts"),record("destAccountId","accounts")],
      omnibarIndex: { label: "label", subtitle: "currency" },
    }),
    defineBlueprintTable({
      tableId: "holdings", schema: holding, uniqueBy: "holdingId",
      indexMap: { ownerEntityId: "holderEntityId", targetEntityId: "assetEntityId", parentRecordId: "currency",
        statusKey: "status", sortNum: "worthMinor", sortText: "assetLabel" },
      refs: [entity("holderEntityId"),entity("assetEntityId","set_null"),...estateRefs],
      omnibarIndex: { label: "assetLabel", subtitle: "currency", tags: "positionTags" },
    }),
  ],
  verbs: [
    verb("createAccount","Open an account","Record an opening balance against the currency reserve.",
      obj({ ...accountFields, kind:union([kind,oneOf(["cash wallet","trust escrow"])]),
        accountId: opt(text), ownerEntityId: text, balanceMinor: opt(integer), status: opt(status), tags: opt(names) }),account,true),
    verb("calibrateVagueToExact","Count an estimated balance","Replace an estimate with a counted balance and a matching entry.",
      obj({accountId:text,balanceMinor:integer,memo:opt(text)}),account),
    verb("postTransfer","Transfer money","Move money between accounts at the agreed exchange rate.",transfer,result,true),
    verb("recordIncomeOrExpense","Record income or an expense","Balance an outside payment against the currency reserve.",
      obj({ ...payment, accountId: text, direction: oneOf(["income","expense"]),
        actorEntityId:opt(text),signatoryEntityIds:opt(names) }),result,true),
    verb("upsertRecurringFlow","Schedule a payment","Set or amend a salary, rent, allowance or other regular payment.",
      obj({ ...flowFields, flowId: opt(text) }),flow),
    verb("upsertHolding","Record property","Update a share, lease, trust interest or debt.",
      obj({ ...holdingFields, holdingKind:union([holdingFields.holdingKind,oneOf(["trust beneficiary","debt note"])]),
        holdingId: opt(text) }),holding),
    verb("actorEconomySummary","Review finances","Separate spending power from personal, institutional and trust assets.",
      obj({ actorEntityId: text, lens: opt(lens) }),summary,true),
  ],
  hooks: [
    { hookId:"settleFlows", event:"onPeriodTick", priority:0, scheduleId:"payday_1_15", minGranularity:"narrative",
      handlerSource:"async (input, bp) => settleFlows(input.event)" },
    { hookId:"reviewEstate", event:"onEntityDeath", priority:0, minGranularity:"narrative",
      handlerSource:"async (input, bp) => reviewEstate(input.event.entityId)" },
  ],
  viewSpecs: economyViews,
});
