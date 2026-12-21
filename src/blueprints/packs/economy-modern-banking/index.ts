// CORE §§3.3 and 9.3, UX §4.3. Cards grant a payment channel, never a
// second balance. A draw or repayment posts to a paired payable in the ledger.
import { arr, bool, int, lit, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { bps, entity, guestTools, integer, link, natural, positive, record, verb } from "../economy-core/authoring";
import { guidanceFragments } from "../sheets/authoring";
import { bankingViews } from "./views";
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
const bankingFacility = obj({...facilityFields,facilityId:text,label:text,policyLabel:text,autopayLabel:text});
const payrollFields = {employerEntityId:text,employeeEntityId:text,flowId:link,payBasis:text,
  withholdingBps:opt(bps),employerMatchBps:opt(bps),tipsPerHourMinorUnits:opt(natural)};
const payrollProfile = obj({...payrollFields,profileId:text,label:text,basisLabel:text,withholdingLabel:text,matchLabel:text});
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

export const economyModernBankingBlueprint = defineBlueprint({
  id: "economy-modern-banking", semver: "2.0.0", title: "Cards & Credit",
  description: "Manage cards, authorized users and borrowing alongside the accounts they use.",
  dependencies: [{blueprintId:"economy-core",semverRange:"^2.0.0"}],
  defaultGranularity:"detailed", defaultRuleBindingPolicy:"log_and_reconcile",
  components:[], relations:[], archetypes:[], guidanceFragments:guidanceFragments("economy-modern-banking"), guestSource:guestTools+banking,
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
      indexMap:{parentRecordId:"accountId",targetEntityId:"securedByEntityId",statusKey:"overdraftPolicy",sortText:"label"},
      refs:[record("accountId","accounts","cascade","economy-core"),account("overdraftLinkStoreId"),
        account("pairedNoteStoreId"),entity("securedByEntityId","set_null")],
      omnibarIndex:{label:"label",subtitle:"policyLabel"}}),
    defineBlueprintTable({tableId:"payroll_profiles",schema:payrollProfile,uniqueBy:"profileId",
      indexMap:{ownerEntityId:"employeeEntityId",targetEntityId:"employerEntityId",parentRecordId:"flowId",sortText:"label"},
      refs:[entity("employerEntityId"),entity("employeeEntityId"),record("flowId","recurring_flows","set_null","economy-core")],
      omnibarIndex:{label:"label",subtitle:"basisLabel"}}),
  ],
  verbs:[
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
  ],
  hooks:[{hookId:"reviewCards",event:"onEntityDeath",priority:10,minGranularity:"narrative",
    handlerSource:"async (input, bp) => reviewCards(input.event.entityId)"}],
  extendsWorkspace:{
    target:"economy-core:money",query:"cards",tableId:"payment_cards",
    subTabs:[{key:"economy-modern-banking.banking",label:"Cards & Credit",specId:"banking"},
      {key:"economy-modern-banking.terms",label:"Banking terms",specId:"facilities"},
      {key:"economy-modern-banking.payroll",label:"Payroll",specId:"payroll"}],
    joinedColumns:[{key:"economy-modern-banking.card",label:"Card",field:"label",query:"cards",sortable:false}],
    badges:[{key:"economy-modern-banking.state",label:"Card status",field:"statusLabel",query:"cards"}],
    detailSections:[{key:"economy-modern-banking.credit",label:"Credit lines",query:"creditLines",specId:"credit"},
      {key:"economy-modern-banking.users",label:"Authorized users",specId:"users"}],
    rowActions:[{key:"economy-modern-banking.issue",label:"Issue a card",verb:"issuePaymentCard"}],
  },
  viewSpecs:bankingViews,
});
