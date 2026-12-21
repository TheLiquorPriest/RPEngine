// UX §4.3. The banking extension contributes one tab to Money & Property.
import { choice, form, ledger, metrics, numberField, panel, pick, words, type Panel } from "../economy-core/authoring";

const card = pick("cardId","Card","economy-modern-banking:payment_cards");
const account = pick("accountId","Account","economy-core:accounts");
const holder = pick("holderEntityId","Cardholder","person");
const actor = pick("actorEntityId","Person","person");
const item = pick("itemEntityId","Physical card","item",false);
const digits = words("last4","Last four digits");
const amount = numberField("amountMinor","Amount in the smallest currency unit",1);
const limit = numberField("spendingLimitMinor","Limit per payment",0,false);
const debt = pick("lineId","Credit line","economy-modern-banking:credit_lines");
const open = form("openCreditLine","Open a credit line",[
  account,pick("borrowerEntityId","Borrower","person collective"),pick("lenderEntityId","Lender","person collective",false),
  words("label","Loan name"),words("currency","Currency"),numberField("limitMinor","Credit limit",1),
  numberField("aprBps","Annual rate in parts per ten thousand"),
]);
const access = form("setAuthorizedUser","Manage card access",[card,actor,numberField("monthlyCapMinor","Monthly limit",0,false),
  choice("status","Permission",["active","revoked"])]);
function pay(present: boolean) {
  return form("authorizeCardPayment",present ? "Pay in person" : "Pay remotely",[
    card,actor,pick("destAccountId","Pay into","economy-core:accounts"),amount,numberField("fxRate","Exchange rate",0,false),
    words("memo","Reason",false),
  ],{channel:present ? "card_present" : "card_not_present"});
}
export const bankingViews: Panel[] = [
  panel("banking","Cards & Credit","payment_cards",[
    metrics("Active cards","Open credit lines"),
    ledger({label:"Card",last4:"Ending in",network:"Network",status:"Status"},"No cards here","Issue a card against an active account."),
    form("issuePaymentCard","Issue a card",[account,holder,words("label","Card name"),words("network","Network"),digits,item,limit]),
    form("replacePaymentCard","Replace a card",[card,digits,item,limit]),
    form("setCardStatus","Change card status",[card,choice("status","Status",["active","frozen","cancelled"])]),
    pay(true),pay(false),access,open,
  ],{
    workspace:{id:"banking",archetype:"ledger",query:"cards"},
    queries:{cards:{tableId:"payment_cards",sortBy:"sortText",limit:25},
      lines:{tableId:"credit_lines",aggregate:"count",filters:{statusKey:"active"}},
      issued:{tableId:"payment_cards",aggregate:"count",filters:{statusKey:"active"}}},
    $agg:{"Active cards":"issued","Open credit lines":"lines"},
  }),
  panel("credit","Credit lines","credit_lines",[
    ledger({label:"Loan",drawnMinor:"Outstanding",currency:"Currency",limitMinor:"Limit",statusLabel:"Status"},
      "No credit lines","Open a line to track borrowing and repayments."),open,
    form("drawCreditLine","Draw on credit",[debt,amount]),form("repayCreditLine","Repay credit",[debt,amount])]),
  panel("users","Authorized users","authorized_users",[
    ledger({label:"Person and card",status:"Access",spentMinor:"Spending in the last active month"},
      "No additional card users","Choose who may pay with a card and how much they can spend."),access]),
];
