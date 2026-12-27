// CORE §§3.3, 9.1–9.3, 15.6.6. One currency and scale per account, with append-only
// paired postings and separate schedules and interests in property.
import { arr, bool, int, map, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { bps, entity, guestTools, integer, link, names, natural, positive, record, verb } from "./authoring";
import { officeAuthorityGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { books } from "./ledger";
import { economyViews } from "./views";
import { guidanceFragments } from "../sheets/authoring";

const currency = str({ pattern: "^[^\\s:]+$" });
const scale = int({ minimum: 0, maximum: 100 });
const kind = oneOf(["cash_wallet","vault","checking","savings","clearing","fx_clearing","trust_escrow","receivable","payable"]);
const status = oneOf(["active","estate_frozen","frozen_estate","frozen","closed"]);
const signatures = { actorEntityId: opt(text), signatoryEntityIds: opt(names) };
const grant = obj({
  actorEntityId: text, kind: oneOf(["legal_owner","presumed_owner","trustee","signatory","bearer_access","view_only"]),
  perTxCapMinorUnits: opt(natural), dailyCapMinorUnits: opt(natural), shareBps: opt(bps),
});
const interest = { heldInTrustForEntityId: link, trustRevealed: opt(bool()), successionRequired: opt(bool()) };
const estimate = {
  amountMode: opt(oneOf(["exact","vague"])), vagueProse: opt(text),
  vagueBand: opt(oneOf(["trivial","modest","significant","heavy","ruinous"])),
};
const accountFields = {
  kind, currency, minorUnits: scale, collectiveEntityId: link, label: text, ...interest, ...estimate,
  holdsMinor: opt(natural), signatoryThreshold: opt(positive),
  presumedHolderEntityId: link, bearerItemEntityId: link, rollingDailyCapMinorUnits: opt(natural), accessGrants: opt(arr(grant)),
};
const account = obj({
  ...accountFields, accountId: text, ownerEntityId: nullable(text), balanceMinor: integer, tags: names, status,
  availableMinor: natural, worthMinor: integer, statusLabel: text, balanceLabel: text, positionTags: names,
});
const posting = obj({
  postingId: text, currency, minorUnits: scale, debitAccountId: text, creditAccountId: text, amountMinor: positive,
  fxRate: opt(num({exclusiveMinimum:0})), memo: text, stateSeq: natural, worldClockMs: num(), tags: names,
  periodKey: opt(text), flowId: opt(text), amountLabel: text, amendsPostingId: opt(text), cardAuthorizationId: opt(text),
  signatoryEntityIds: opt(names),
});
const share = obj({entityId:text,shareBps:bps});
const split = obj({destAccountId:text,shareBps:bps});
const flowFields = {
  payerEntityId: text, payeeEntityId: text, sourceAccountId: text, destAccountId: text, currency,
  amountMinor: positive, scheduleId: text, label: text, status: opt(oneOf(["active","suspended","disputed","estate_claim","closed"])),
  flowKind: opt(oneOf(["wage","stipend","rent","dues","lease","allowance","dividend","loan_payment","tithe","tribute",
    "tax","retainer","invoice","tab","custom"])),
  cadence: opt(oneOf(["recurring","one_off"])), dueAtClockMs: opt(integer), invoiceRef: opt(text),
  startAtClockMs: opt(integer), endAtClockMs: opt(integer),
  shares: opt(arr(share)), splits: opt(arr(split)), lateFeeMinorUnits: opt(natural), daysLate: opt(natural),
  shortfallPolicy: opt(oneOf(["arrears","partial","block","forgive","overdraft"])),
};
const flow = obj({ ...flowFields, minorUnits:opt(scale), paidAhead:opt(bool()), flowId: text, lastPeriodKey: opt(text), paidMinor: natural, arrearsMinor: natural,
  statusLabel: text, lastAccruedClockMs:opt(integer) });
const holdingFields = {
  holderEntityId: text, assetEntityId: link, assetLabel: text, ...interest, accessGrants: opt(arr(grant)),
  holdingKind: oneOf(["equity","property","lease","trust_beneficiary","debt_note","royalty_right","mineral_interest","option",
    "real_property","equity_stake"]),
  whoseOf: opt(obj({legalEntityId:text,presumedEntityId:link})), costBasisMinorUnits: opt(natural), shareClass: opt(text),
  totalShares: opt(positive), percentBps: opt(bps), votingWeightBps: opt(bps),
  shareBps: opt(bps), valuationMinor: natural, currency, status: opt(oneOf(["active","estate_review","disposed"])),
};
const holding = obj({ ...holdingFields, minorUnits:opt(scale), holdingId: text, statusLabel: text, worthMinor: integer, positionTags: names,tags:opt(names) });
const payment = { amountMinor: positive, currency: opt(currency), memo: opt(text), tags: opt(names), postingId: opt(text) };
const transferFields = {
  ...payment, sourceAccountId: text, destAccountId: text, fxRate: opt(num({exclusiveMinimum:0})),
  ...signatures,
};
const transfer = obj({...transferFields,cardAuthorizationId:opt(text)});
const accountKind = union([kind,oneOf(["cash wallet","trust escrow"])]);
const openAccount = obj({ ...accountFields, kind:accountKind,
  accountId: opt(text), ownerEntityId: text, balanceMinor: opt(integer), status: opt(status), tags: opt(names) });
const updateAccount = obj({
  accountId:text, status:opt(oneOf(["active","frozen","closed"])), label:opt(text), kind:opt(accountKind),
  collectiveEntityId:link, heldInTrustForEntityId:link, trustRevealed:opt(bool()),
  presumedHolderEntityId:link, accessGrants:opt(arr(grant)),
});
const groupResult = obj({accounts:arr(account),centDrift:integer,driftByCurrency:map(integer)});
const result = obj({ postingIds: names, amountMinor: positive, receivedMinor: positive, centDrift: integer,
  driftByCurrency: map(integer) });
const buckets = arr(obj({ currency, amountMinor: integer, personalMinor: integer, institutionalMinor: integer, trustMinor: integer }));
const lens = oneOf(["legal_omniscient","presumed_self"]);
const summary = obj({ actorEntityId: text, lens, spendableNowByCurrency: buckets, legalNetWorthByCurrency: buckets });
const estateRefs = [entity("heldInTrustForEntityId")];

const contractTerms = {
  title: text, termsSummary: text, valueMinor: natural, currency, effectiveClockMs: integer, expiryClockMs: integer,
};
const parties = arr(text, { minItems: 2, uniqueItems: true });
const contract_record = obj({
  contractId: text, partyEntityIds: parties, ...contractTerms, status: oneOf(["proposed","signed","expired","terminated"]),
  signedPartyEntityIds: opt(names),
});
// Receipt text is evidence of what someone saw. Its account reference
// never joins a reader to an account, a posting or a balance.
const receipt = obj({
  receiptId: text, sourceArtifactId: text, ownerEntityId: text, visibleToEntityIds: arr(text,{minItems:1,maxItems:1}),
  accountId: opt(text), title: text, currency: opt(text), amountMinor: opt(integer), summary: text,
  clockMs: integer, turnSeq: natural, beatIndex: natural,
});
const receiptArtifact = { archetype: "ReceiptLedger", artifactKind: "receipt", tableId: "receipt_evidence",
  witnessField: "visibleToEntityIds", sourceField: "sourceArtifactId",
  fields: ["receiptId","sourceArtifactId","ownerEntityId","visibleToEntityIds","accountId","title","summary",
    "currency","amountMinor","clockMs","turnSeq","beatIndex"] } as const;
const flowReceipt = obj({ flowId: text, status: text, paidAhead: opt(bool()) });

const flowAuthority = {
  authorityGrant: "treasury_spend",
  authorityTargets: [{ arg: "flowId", tableId: "recurring_flows" }],
  authorityTargetResolvers: [{ arg: "flowId", blueprintId: "economy-core", tableId: "recurring_flows", lookupMode: "record_id" }],
} as const;
const accountAuthority = {
  authorityGrant: "treasury_spend",
  authorityTargets: [{ arg: "accountId", tableId: "accounts" }],
  authorityTargetResolvers: [{ arg: "accountId", blueprintId: "economy-core", tableId: "accounts", lookupMode: "record_id" }],
} as const;

const economyCoreV54 = {
  studioBindings: STUDIO_BINDINGS,
  periodSchedules: [{
    scheduleId: "payday_1_15", event: "onPeriodTick", cadence: "payday_1_15", minGranularity: "narrative",
    sourceTableId: "recurring_flows", activeStatuses: ["active"], excludedStatuses: ["suspended", "disputed", "estate_claim", "closed"],
    entitySelector: "owner", startAtField: "startAtClockMs", endAtField: "endAtClockMs",
    participantClosure: { linkFields: ["sourceAccountId", "destAccountId"], targetTableId: "accounts", parentFilterValue: "payday_1_15" },
  }],
  actorBriefProjectors: [
    {
      slot: "spendable_cash", tableId: "accounts", matchMode: "owner",
      includeStatuses: ["active"], excludeStatuses: ["closed", "frozen", "estate_frozen", "frozen_estate", "archived"],
      currencyFields: ["currency", "minorUnits", "availableMinor", "balanceMinor", "holdsMinor"],
    },
    {
      slot: "spendable_cash", tableId: "accounts", matchMode: "field_equals_actor", matchField: "presumedHolderEntityId",
      includeStatuses: ["active"], excludeStatuses: ["closed", "frozen", "estate_frozen", "frozen_estate", "archived"],
      currencyFields: ["currency", "minorUnits", "availableMinor", "balanceMinor", "holdsMinor"],
    },
  ],
  promiseBindings: [{
    promiseKinds: ["inventory_currency", "clock_obligation"], tableId: "recurring_flows", hookId: "settleFlows",
  }],
  artifactArchetypeBindings: [{ archetypes: ["ReceiptLedger"], deliveryMode: "advisory_hook", fallbackTableId: "receipt_evidence" }],
} as const;

export const economyCoreV53Meta: PackV53Meta = {
  workspaceAppId: "finances-holdings", suiteId: "material_economy",
  v54: economyCoreV54,
  declarations: economyCoreV54,
  verbAuthority: {
    transfer_funds: {
      authorityGrant: "treasury_spend",
      authorityTargets: [{ arg: "sourceAccountId", tableId: "accounts" }],
      authorityTargetResolvers: [{ arg: "sourceAccountId", blueprintId: "economy-core", tableId: "accounts", lookupMode: "record_id" }],
    },
    pay_obligation: flowAuthority,
    log_purchase_expense: accountAuthority,
    sign_or_amend_contract: {
      authorityGrant: "treasury_spend",
      authorityTargets: [{ arg: "actorId" }, { arg: "partyEntityId" }, { arg: "contractId", tableId: "contracts" }],
      authorityTargetResolvers: [
        { arg: "actorId" },
        { arg: "partyEntityId" },
        { arg: "contractId", blueprintId: "economy-core", tableId: "contracts", lookupMode: "record_id" },
      ],
    },
    calibrate_vague_note: accountAuthority,
    dispute_obligation: flowAuthority,
  },
  epistemicLenses: ["presumed_self"], povAuthorityGrants: ["treasury_spend"],
  hostEngines: ["WorkspaceShell"],
  mapOverlayProjections: [],
  artifacts: [receiptArtifact],
  artifactContracts: [
    receiptArtifact,
    { archetype: "ReceiptLedger", artifactKind: "posting", tableId: "journal_postings",
      fields: ["memo", "amountLabel", "currency", "worldClockMs"] },
  ],
  pressureEmitters: [
    { emitterId: "material_pressure", lens: "presumed_self", templateKey: "money_strain",
      tableId: "accounts", fields: ["currency", "availableMinor", "holdsMinor"] },
    { emitterId: "material_pressure", lens: "presumed_self", templateKey: "debt_strain",
      tableId: "recurring_flows", fields: ["label", "currency", "arrearsMinor", "dueAtClockMs"] },
  ],
};
export { economyCoreV53Meta as v53Meta };

export const economyCoreBlueprint = definePackV54({
  id: "economy-core", semver: "2.2.0", title: "Money & Property", dependencies: [],
  description: "Track balances, payments, property and spending rights in each currency.",
  defaultGranularity: "detailed", defaultRuleBindingPolicy: "log_and_reconcile",
  components: [], relations: [], archetypes: [], guidanceFragments: guidanceFragments("economy-core"), guestSource: guestTools + officeAuthorityGuestHelper + books,
  salienceEmitters: [{emitterId:"material_pressure",maxSlotsPerActor:3}],
  tables: [
    defineBlueprintTable({
      tableId: "receipt_evidence", schema: receipt, uniqueBy: ["sourceArtifactId","ownerEntityId"],
      audiences: ["pov_actor","gm_steward"], refs: [entity("ownerEntityId")],
      indexMap: { ownerEntityId: "ownerEntityId", sortNum: "clockMs", sortText: "title" },
      omnibarIndex: { label: "title", subtitle: "summary" },
    }),
    defineBlueprintTable({
      tableId: "contracts", schema: contract_record, uniqueBy: "contractId",
      indexMap: { tags: "partyEntityIds", statusKey: "status", sortText: "title",
        sortNum: "effectiveClockMs", numB: "expiryClockMs" },
    }),
    defineBlueprintTable({
      tableId: "accounts", schema: account, public: true, uniqueBy: "accountId",
      indexMap: { ownerEntityId: "ownerEntityId", targetEntityId: "collectiveEntityId", parentRecordId: "currency",
        statusKey: "status", sortNum: "balanceMinor", numB: "availableMinor", sortText: "label", tags: "tags" },
      refs: [entity("ownerEntityId"),entity("collectiveEntityId"),entity("presumedHolderEntityId","set_null"),
        entity("bearerItemEntityId","set_null"),...estateRefs],
      omnibarIndex: { label: "label", subtitle: "currency", tags: "positionTags" },
    }),
    defineBlueprintTable({
      tableId: "journal_postings", schema: posting, uniqueBy: "postingId", audiences: ["gm_steward"],
      indexMap: { parentRecordId: "creditAccountId", targetEntityId: "debitAccountId", statusKey: "currency",
        sortNum: "stateSeq", numB: "amountMinor", sortText: "memo", tags: "tags" },
      refs: [record("debitAccountId","accounts"),record("creditAccountId","accounts"),record("amendsPostingId","journal_postings")],
    }),
    defineBlueprintTable({
      tableId: "recurring_flows", schema: flow, uniqueBy: "flowId", public:true,
      indexMap: { ownerEntityId: "payerEntityId", targetEntityId: "payeeEntityId", parentRecordId: "scheduleId",
        statusKey: "status", sortNum: "amountMinor", numB: "arrearsMinor", sortText: "label" },
      refs: [entity("payerEntityId"),entity("payeeEntityId"),record("sourceAccountId","accounts"),record("destAccountId","accounts")],
      omnibarIndex: { label: "label", subtitle: "currency" },
    }),
    defineBlueprintTable({
      tableId:"flow_periods",audiences:["gm_steward"],uniqueBy:["flowId","scheduleId","periodKey"],
      schema:obj({flowId:text,scheduleId:text,periodKey:text,amountMinor:natural,arrearsMinor:natural}),
      indexMap:{parentRecordId:"flowId",sortText:"periodKey",numB:"amountMinor"},
      refs:[record("flowId","recurring_flows")],
    }),
    defineBlueprintTable({
      tableId: "holdings", schema: holding, uniqueBy: "holdingId",
      indexMap: { ownerEntityId: "holderEntityId", targetEntityId: "assetEntityId", parentRecordId: "currency",
        statusKey: "status", sortNum: "worthMinor", sortText: "assetLabel", tags:"tags" },
      refs: [entity("holderEntityId"),entity("assetEntityId","set_null"),entity("whoseOf.legalEntityId"),
        entity("whoseOf.presumedEntityId","set_null"),...estateRefs],
      omnibarIndex: { label: "assetLabel", subtitle: "currency", tags: "positionTags" },
    }),
  ],
  verbs: [
    povVerb("transfer_funds","Transfer funds","Send money with your own or delegated spending rights.",{
      sourceAccountId:text,destAccountId:text,amountMinor:positive,currency:opt(currency),memo:opt(text),
      fxRate:opt(num({exclusiveMinimum:0})),cardAuthorizationId:opt(text),
      channel:opt(oneOf(["card_present","card_not_present","account_transfer"])),
    },result,true),
    povVerb("pay_obligation","Pay a bill","Pay the outstanding balance or next installment.",{flowId:text},flowReceipt),
    povVerb("log_purchase_expense","Record a purchase","Record an outside expense against your account.",
      {accountId:text,amountMinor:positive,currency:opt(currency),memo:text},result),
    povVerb("sign_or_amend_contract","Sign or amend a contract","Sign the current terms or propose revised terms for everyone to sign.",
      {contractId:opt(text),partyEntityId:opt(text),partyEntityIds:opt(parties),terms:opt(obj(contractTerms))},contract_record),
    povVerb("calibrate_vague_note","Count an estimate","Replace your estimate with a counted balance.",
      {accountId:text,balanceMinor:integer,memo:opt(text)},obj({accountId:text,balanceLabel:text})),
    povVerb("dispute_obligation","Dispute a bill","Suspend collection and late fees while the bill is in dispute.",
      {flowId:text},flowReceipt),
    verb("createAccount","Open an account","Record an opening balance against the currency reserve.",
      openAccount,account,true),
    verb("update_account","Update account","Change account details, access or status while keeping the payment history.",
      updateAccount,account),
    verb("calibrateVagueToExact","Count an estimated balance","Replace an estimate with a counted balance and a matching entry.",
      obj({accountId:text,balanceMinor:integer,memo:opt(text)}),account),
    verb("postTransfer","Transfer money","Move money between accounts at the agreed exchange rate.",transfer,result,true),
    verb("recordIncomeOrExpense","Record income or an expense","Balance an outside payment against the currency reserve.",
      obj({ ...payment, accountId: text, direction: oneOf(["income","expense"]),...signatures }),result,true),
    verb("upsertRecurringFlow","Schedule a payment","Set or amend a salary, rent, allowance or other regular payment.",
      obj({ ...flowFields, startAtClockMs: opt(nullable(integer)), endAtClockMs: opt(nullable(integer)), flowId: opt(text), ...signatures }),flow,true),
    verb("upsertHolding","Record property","Update a share, lease, trust interest or debt.",
      obj({ ...holdingFields, holdingKind:union([holdingFields.holdingKind,oneOf(["trust beneficiary","debt note","royalty right","mineral interest"])]),
        holdingId: opt(text) }),holding),
    verb("actorEconomySummary","Review finances","Separate spending power from personal, institutional and trust assets.",
      obj({ actorEntityId: text, lens: opt(lens) }),summary,true),
    verb("set_opening_baseline","Set opening balances","Open a group of accounts with balanced starting entries.",
      obj({accounts:arr(openAccount,{minItems:1})}),groupResult),
    verb("amend_prior_ledger","Correct a payment","Post the difference without changing the original entry.",
      obj({postingId:text,amountMinor:natural,memo:text,...signatures}),result),
    verb("reconcile_account_group","Reconcile accounts","Match each counted balance with an entry against its currency reserve.",
      obj({accounts:arr(obj({accountId:text,balanceMinor:integer}),{minItems:1}),memo:text,...signatures}),groupResult),
    verb("payFlow","Pay / Mark Settled","Pay this invoice or the next scheduled installment.",
      obj({flowId:text,...signatures}),flow),
    verb("run_payday_cycle","Run scheduled payments","Pay outstanding obligations once for a given period.",
      obj({payerEntityId:text,scheduleId:opt(text),periodKey:text,...signatures}),
      obj({settled:natural,shortfalls:natural,periodKey:text,centDrift:integer,driftByCurrency:map(integer)})),
    verb("fx_exchange","Exchange currencies","Exchange funds through both currency reserves.",
      obj({...transferFields,fxRate:num({exclusiveMinimum:0})}),result),
  ],
  hooks: [
    { hookId:"recordExtractedReceipt", event:"onEvent", eventFilter:"artifact.extracted", hookClass:"advisory",
      priority:20, minGranularity:"narrative", handlerSource:"recordExtractedReceipt" },
    { hookId:"settleFlows", event:"onPeriodTick", priority:0, scheduleId:"payday_1_15", minGranularity:"narrative",
      hookClass:"transactional", handlerSource:"async (input, bp) => settleFlows(input.event)" },
    { hookId:"reviewEstate", event:"onEntityDeath", priority:0, minGranularity:"narrative",
      handlerSource:"async (input, bp) => reviewEstate(input.event.entityId)" },
  ],
  viewSpecs: [...packViews("economy-core"), ...economyViews],
}, economyCoreV53Meta);
