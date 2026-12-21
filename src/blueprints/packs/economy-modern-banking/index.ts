// CORE §§3.3 and 9.3, UX §4.3. Cards grant a payment channel, never a
// second balance. A draw or repayment posts to a paired payable in the ledger.
import { arr, lit, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { entity, guestTools, link, natural, positive, record, verb } from "../economy-core/authoring";
import { bankingViews } from "./views";
import { banking } from "./payments";

const last4 = str({ pattern: "^[0-9]{4}$" });
const cardFields = {
  accountId: text, holderEntityId: text, itemEntityId: link, network: text, last4, spendingLimitMinor: opt(natural), label: text,
};
const card = obj({ ...cardFields, cardId: text, replacesCardId: link, status: oneOf(["active","frozen","replaced","cancelled"]) });
const loanFields = {
  borrowerEntityId: text, lenderEntityId: link, currency: text, limitMinor: positive, aprBps: natural, label: text, accountId: text,
};
const line = obj({ ...loanFields, lineId: text, debtAccountId: text, drawnMinor: natural,
  status: oneOf(["active","frozen","estate_review","closed"]), statusLabel: text });
const userFields = { cardId: text, actorEntityId: text, monthlyCapMinor: opt(natural), status: oneOf(["active","revoked"]) };
const user = obj({ ...userFields, authId: text, spentMinor: natural, month: text, label: text });
const payment = obj({ cardId: text, actorEntityId: text, destAccountId: text, amountMinor: positive,
  currency: opt(text), channel: oneOf(["card_present","card_not_present"]), memo: opt(text), fxRate: opt(num({exclusiveMinimum:0})) });
const paid = obj({ postingIds: arr(text,{minItems:1}), amountMinor: positive, centDrift: lit(0), cardId: text });
const credit = obj({ lineId:text, amountMinor:positive, memo:opt(text) });
const account = (field:string) => record(field,"accounts","restrict","economy-core");

export const economyModernBankingBlueprint = defineBlueprint({
  id: "economy-modern-banking", semver: "2.0.0", title: "Cards & Credit",
  description: "Manage cards, authorized users and borrowing alongside the accounts they use.",
  dependencies: [{blueprintId:"economy-core",semverRange:"^2.0.0"}],
  defaultGranularity:"detailed", defaultRuleBindingPolicy:"log_and_reconcile",
  components:[], relations:[], archetypes:[], guidanceFragments:[], guestSource:guestTools+banking,
  tables:[
    defineBlueprintTable({tableId:"payment_cards",schema:card,uniqueBy:"cardId",
      indexMap:{ownerEntityId:"holderEntityId",parentRecordId:"accountId",targetEntityId:"itemEntityId",
        statusKey:"status",sortNum:"spendingLimitMinor",sortText:"label"},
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
  ],
  verbs:[
    verb("issuePaymentCard","Issue a card","Link a new payment card to an active account.",
      obj({...cardFields,cardId:opt(text)}),card),
    verb("replacePaymentCard","Replace a card","Retire the old card and link its replacement.",
      obj({cardId:text,newCardId:opt(text),itemEntityId:link,last4,label:opt(text),network:opt(text),spendingLimitMinor:opt(natural)}),card),
    verb("setCardStatus","Change card status","Freeze, reactivate or cancel a card.",
      obj({cardId:text,status:oneOf(["active","frozen","cancelled"])}),card),
    verb("setAuthorizedUser","Manage card access","Grant or withdraw permission to use a card.",obj(userFields),user),
    verb("authorizeCardPayment","Pay by card","Check the user, payment limit and physical card when presented.",payment,paid),
    verb("openCreditLine","Open a credit line","Link a borrowing limit and a debt account to the borrower.",
      obj({...loanFields,lineId:opt(text)}),line),
    verb("drawCreditLine","Draw on credit","Transfer borrowed money into the linked account.",credit,line),
    verb("repayCreditLine","Repay credit","Reduce the outstanding debt from the linked account.",credit,line),
  ],
  hooks:[{hookId:"reviewCards",event:"onEntityDeath",priority:10,minGranularity:"narrative",
    handlerSource:"async (input, bp) => reviewCards(input.event.entityId)"}],
  extendsWorkspace:{
    target:"economy-core:money",query:"cards",tableId:"payment_cards",
    subTabs:[{key:"economy-modern-banking.banking",label:"Cards & Credit",specId:"banking"}],
    joinedColumns:[{key:"economy-modern-banking.card",label:"Card",field:"label",query:"cards",sortable:false}],
    badges:[{key:"economy-modern-banking.state",label:"Card status",field:"status",query:"cards"}],
    detailSections:[{key:"economy-modern-banking.credit",label:"Credit lines",query:"lines",specId:"credit"},
      {key:"economy-modern-banking.users",label:"Authorized users",specId:"users"}],
    rowActions:[{key:"economy-modern-banking.issue",label:"Issue a card",verb:"issuePaymentCard"}],
  },
  viewSpecs:bankingViews,
});
