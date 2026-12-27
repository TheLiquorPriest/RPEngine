// CORE §§3.3, 9.3, 15.6.6, UX §§4.3, 13.8. Cards grant a payment channel, never a
// second balance. A draw or repayment posts to a paired payable in the ledger.
import { arr, bool, int, lit, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { bps, entity, guestTools, integer, link, natural, positive, record, verb } from "../economy-core/authoring";
import { guidanceFragments } from "../sheets/authoring";
import { officeAuthorityGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { banking } from "./payments";

const last4 = str({ pattern: "^[0-9]{4}$" });
const limits = {spendingLimitMinor: opt(natural),dailySpendLimitMinorUnits: opt(natural),dailyAtmLimitMinorUnits: opt(natural)};
const cardFields = {
  accountId: text, holderEntityId: text, itemEntityId: link, network: text, last4, ...limits, label: text,
};
const card = obj({ ...cardFields, cardId: text, replacesCardId: link, status: oneOf(["active","frozen","lost","replaced","cancelled"]),
  statusLabel:opt(text),seriesId:opt(text),seriesTags:opt(arr(text)),day:opt(integer),spentToday:opt(natural),withdrawnToday:opt(natural) });
const day = int({minimum:1,maximum:31});
const facilityFields = {
  accountId:text,institution:opt(text),accountClass:text,overdraftLimitMinorUnits:opt(natural),
  overdraftPolicy:oneOf(["decline","allow_fee","sweep"]),overdraftLinkStoreId:link,
  aprBps:opt(natural),apyBps:opt(natural),penaltyAprBps:opt(natural),creditLimitMinorUnits:opt(natural),
  statementDay:opt(day),dueDay:opt(day),minPaymentBps:opt(bps),securedByEntityId:link,pairedNoteStoreId:link,
  autopayMode:text,creditScore:opt(natural),
};
const bankingFacility = obj({...facilityFields,facilityId:text,ownerEntityId:opt(text),label:text,policyLabel:text,autopayLabel:text});
const payrollFields = {employerEntityId:text,employeeEntityId:text,flowId:link,payBasis:text,
  withholdingBps:opt(bps),employerMatchBps:opt(bps),tipsPerHourMinorUnits:opt(natural)};
const payrollProfile = obj({...payrollFields,profileId:text,label:text,basisLabel:text,withholdingLabel:text,matchLabel:text,
  status:opt(oneOf(["active","retired"])),statusLabel:opt(text),retiredNote:opt(text)});
const loanFields = {
  borrowerEntityId: text, lenderEntityId: link, currency: text, limitMinor: positive, aprBps: natural, label: text, accountId: text,
};
const line = obj({ ...loanFields, lineId: text, debtAccountId: text, drawnMinor: natural,
  status: oneOf(["active","frozen","estate_review","closed"]), statusLabel: text });
const userFields = { cardId: text, actorEntityId: text, monthlyCapMinor: opt(natural), status: oneOf(["active","revoked"]) };
const user = obj({ ...userFields, authId: text, spentMinor: natural, month: text, label: text });
const payment = obj({ cardId: text, actorEntityId: text, destAccountId: text, amountMinor: positive,
  currency: opt(text), channel: oneOf(["card_present","card_not_present","account_transfer"]), atmWithdrawal:opt(bool()),
  memo: opt(text), fxRate: opt(num({exclusiveMinimum:0})) });
const paid = obj({ postingIds: arr(text,{minItems:1}), amountMinor: positive, centDrift: lit(0), cardId: text });
const credit = obj({ lineId:text, amountMinor:positive, memo:opt(text),actorEntityId:opt(text),
  signatoryEntityIds:opt(arr(text,{uniqueItems:true})) });
const account = (field:string) => record(field,"accounts","restrict","economy-core");

const cardReceipt = obj({cardId:text,status:text,...limits});
const cardAuthority = {
  authorityTargets: [{ arg: "cardId", tableId: "payment_cards" }],
  authorityTargetResolvers: [{ arg: "cardId", blueprintId: "economy-modern-banking", tableId: "payment_cards", lookupMode: "record_id" }],
} as const;

const economyModernBankingV54 = {
  studioBindings: STUDIO_BINDINGS,
  actorBriefProjectors: [{
    slot: "card_alert", tableId: "payment_cards", matchMode: "owner", includeStatuses: ["lost", "frozen"],
    excludeStatuses: ["active", "replaced", "cancelled", "closed", "archived"], textFields: ["label", "statusLabel"],
  }],
} as const;

export const economyModernBankingV53Meta: PackV53Meta = {
  workspaceAppId: "finances-holdings", suiteId: "material_economy",
  v54: economyModernBankingV54,
  declarations: economyModernBankingV54,
  verbAuthority: {
    freeze_or_unfreeze_card: { ...cardAuthority, authorityGrant: "treasury_spend" },
    adjust_card_limit: { ...cardAuthority, authorityGrant: "treasury_spend" },
    manage_authorized_user: { ...cardAuthority, authorityGrant: "treasury_spend" },
    set_autopay_preference: {
      authorityGrant: "treasury_spend",
      authorityTargets: [{ arg: "facilityId", tableId: "banking_facilities" }],
      authorityTargetResolvers: [{ arg: "facilityId", blueprintId: "economy-modern-banking", tableId: "banking_facilities", lookupMode: "record_id" }],
    },
    record_card_spend: cardAuthority,
  },
  epistemicLenses: ["presumed_self", "bearer_access"], povAuthorityGrants: ["treasury_spend"],
  hostEngines: ["WorkspaceShell"],
  mapOverlayProjections: [],
  pressureEmitters: [
    { emitterId:"card_pressure",tableId:"payment_cards",lens:"bearer_access",
      templateKey:"card_declined",fields:["label","status"] },
    { emitterId:"card_pressure",tableId:"banking_facilities",lens:"presumed_self",
      templateKey:"statement_due",fields:["label","statementDay","dueDay","autopayMode"] },
  ],
  artifactContracts: [
    { archetype:"ReceiptLedger",artifactKind:"card_decline",tableId:"payment_cards",fields:["network","last4","label"] },
    { archetype:"ReceiptLedger",artifactKind:"statement",tableId:"banking_facilities",
      fields:["institution","statementDay","dueDay","autopayLabel"] },
  ],
};
export { economyModernBankingV53Meta as v53Meta };

export const economyModernBankingBlueprint = definePackV54({
  id: "economy-modern-banking", semver: "2.2.0", title: "Cards & Credit",
  description: "Manage cards, authorized users and borrowing alongside the accounts they use.",
  dependencies: [{blueprintId:"economy-core",semverRange:"^2.0.0"}],
  defaultGranularity:"detailed", defaultRuleBindingPolicy:"log_and_reconcile",
  components:[], relations:[], archetypes:[], guidanceFragments:guidanceFragments("economy-modern-banking"), guestSource:guestTools+officeAuthorityGuestHelper+banking,
  evolveState:"evolveBanking",
  salienceEmitters:[{emitterId:"card_pressure",maxSlotsPerActor:2}],
  tables:[
    defineBlueprintTable({tableId:"payment_cards",schema:card,uniqueBy:"cardId",
      indexMap:{ownerEntityId:"holderEntityId",parentRecordId:"accountId",targetEntityId:"itemEntityId",
        statusKey:"status",sortNum:"spendingLimitMinor",sortText:"label",tags:"seriesTags"},
      refs:[account("accountId"),entity("holderEntityId"),entity("itemEntityId","set_null"),
        record("replacesCardId","payment_cards","set_null")],
      omnibarIndex:{label:"label",subtitle:"network"},
    }),
    defineBlueprintTable({tableId:"credit_lines",schema:line,uniqueBy:"lineId",
      indexMap:{ownerEntityId:"borrowerEntityId",targetEntityId:"lenderEntityId",parentRecordId:"accountId",
        statusKey:"status",sortText:"label",sortNum:"drawnMinor",numB:"limitMinor"},
      refs:[entity("borrowerEntityId"),entity("lenderEntityId","set_null"),account("accountId"),account("debtAccountId")],
      omnibarIndex:{label:"label",subtitle:"currency"},
    }),
    defineBlueprintTable({tableId:"authorized_users",schema:user,uniqueBy:["cardId","actorEntityId"],
      indexMap:{ownerEntityId:"actorEntityId",parentRecordId:"cardId",sortNum:"monthlyCapMinor",statusKey:"status",sortText:"label"},
      refs:[record("cardId","payment_cards","cascade"),entity("actorEntityId")],
    }),
    defineBlueprintTable({tableId:"banking_facilities",schema:bankingFacility,uniqueBy:"accountId",
      indexMap:{ownerEntityId:"ownerEntityId",parentRecordId:"accountId",targetEntityId:"securedByEntityId",statusKey:"overdraftPolicy",sortText:"label"},
      refs:[record("accountId","accounts","cascade","economy-core"),account("overdraftLinkStoreId"),
        account("pairedNoteStoreId"),entity("securedByEntityId","set_null")],
      omnibarIndex:{label:"label",subtitle:"policyLabel"}}),
    defineBlueprintTable({tableId:"payroll_profiles",schema:payrollProfile,uniqueBy:"profileId",
      indexMap:{ownerEntityId:"employeeEntityId",targetEntityId:"employerEntityId",parentRecordId:"flowId",sortText:"label",statusKey:"status"},
      refs:[entity("employerEntityId"),entity("employeeEntityId"),record("flowId","recurring_flows","set_null","economy-core")],
      omnibarIndex:{label:"label",subtitle:"basisLabel"}}),
  ],
  verbs:[
    povVerb("freeze_or_unfreeze_card","Freeze or unfreeze a card","Suspend card purchases or resume them.",
      {cardId:text,frozen:bool()},cardReceipt),
    povVerb("adjust_card_limit","Change card limits","Set a purchase, daily spending or withdrawal limit.",
      {cardId:text,...limits},cardReceipt),
    povVerb("manage_authorized_user","Manage a card user","Grant or revoke spending rights on your card.",
      {cardId:text,userEntityId:text,monthlyCapMinor:opt(natural),status:userFields.status},
      obj({cardId:text,userEntityId:text,status:userFields.status})),
    povVerb("set_autopay_preference","Change automatic payments","Choose how to pay the statement.",
      {facilityId:text,autopayMode:oneOf(["off","minimum","full"])},obj({facilityId:text,autopayMode:text})),
    povVerb("record_card_spend","Pay by card","Check the card, its spending limits and the payment channel.",
      {cardId:text,destAccountId:text,amountMinor:positive,currency:opt(text),memo:opt(text),
        channel:oneOf(["card_present","card_not_present"]),atmWithdrawal:opt(bool())},paid),
    verb("issuePaymentCard","Issue a card","Link a new payment card to an active account.",
      obj({...cardFields,cardId:opt(text)}),card),
    verb("replacePaymentCard","Replace a card","Retire the old card and link its replacement.",
      obj({cardId:text,newCardId:opt(text),itemEntityId:link,last4,label:opt(text),network:opt(text),...limits}),card),
    verb("setCardStatus","Change card status","Report a loss, freeze, reactivate or cancel a card.",
      obj({cardId:text,status:oneOf(["active","frozen","lost","cancelled"])}),card),
    verb("setAuthorizedUser","Manage card access","Grant or withdraw permission to use a card.",obj(userFields),user),
    verb("authorizeCardPayment","Pay by card","Check the user, payment limit and physical card when presented.",payment,paid),
    verb("openCreditLine","Open a credit line","Link a borrowing limit and a debt account to the borrower.",
      obj({...loanFields,lineId:opt(text)}),line),
    verb("drawCreditLine","Draw on credit","Transfer borrowed money into the linked account.",credit,line),
    verb("repayCreditLine","Repay credit","Reduce the outstanding debt from the linked account.",credit,line),
    verb("upsertBankingFacility","Set banking terms","Record account rates, payment dates, collateral and overdraft terms.",
      obj({...facilityFields,facilityId:opt(text)}),bankingFacility),
    verb("upsertPayrollProfile","Set payroll terms","Link an employee and pay schedule to withholding, tips and employer contributions.",
      obj({...payrollFields,profileId:opt(text)}),payrollProfile),
    verb("retire_payroll_profile","Retire payroll profile","Remove a profile from active payroll and optionally stop its scheduled payment.",
      obj({profileId:text,retireLinkedRecurringFlow:opt(bool()),note:opt(text)}),payrollProfile),
  ],
  hooks:[{hookId:"reviewCards",event:"onEntityDeath",priority:10,minGranularity:"narrative",
    handlerSource:"async (input, bp) => reviewCards(input.event.entityId)"}],
  extendsWorkspace:{
    target:"finances-holdings:money",query:"cards",tableId:"payment_cards",
    joinedColumns:[{key:"economy-modern-banking.card",label:"Card",field:"label",query:"cards",sortable:false}],
    badges:[{key:"economy-modern-banking.state",label:"Card status",field:"statusLabel",query:"cards"}],
    rowActions:[{key:"economy-modern-banking.issue",label:"Issue a card",verb:"issuePaymentCard"}],
  },
  viewSpecs: packViews("economy-modern-banking"),
}, economyModernBankingV53Meta);
