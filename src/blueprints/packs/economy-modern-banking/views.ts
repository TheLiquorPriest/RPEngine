// UX §4.3. Banking, account terms and payroll live within Money & Property.
import { castAudiences as workspaceAudiences } from "../sheets/authoring";
import { choice, form, ledger, metrics, numberField, panel, pick, words, type Panel } from "../economy-core/authoring";

const card = pick("cardId","Card","economy-modern-banking:payment_cards");
const account = pick("accountId","Account","economy-core:accounts");
const holder = pick("holderEntityId","Cardholder","person");
const actor = pick("actorEntityId","Person","person");
const item = pick("itemEntityId","Physical card","item",false);
const digits = words("last4","Last four digits");
const amount = numberField("amountMinor","Amount",1);
const limits = [numberField("spendingLimitMinor","Limit per payment",0,false),
  numberField("dailySpendLimitMinorUnits","Daily spending limit",0,false),
  numberField("dailyAtmLimitMinorUnits","Daily cash withdrawal limit",0,false)];
const debt = pick("lineId","Credit line","economy-modern-banking:credit_lines");
const creditLines = {tableId:"credit_lines",sortBy:"sortText",limit:25} as const;
const open = form("openCreditLine","Open a credit line",[
  account,pick("borrowerEntityId","Borrower","person collective"),pick("lenderEntityId","Lender","person collective",false),
  words("label","Loan name"),words("currency","Currency"),numberField("limitMinor","Credit limit",1),
  numberField("aprBps","Annual rate (%)"),
]);
const access = form("setAuthorizedUser","Manage card access",[card,actor,numberField("monthlyCapMinor","Monthly limit",0,false),
  choice("status","Permission",["active","revoked"])]);
const signers = [actor,pick("signatoryEntityIds","Additional signers","person",false,true)];
const facility = form("upsertBankingFacility","Set banking terms",[
  account,words("institution","Bank or institution",false),words("accountClass","Account type"),
  {kind:"entity",key:"overdraftPolicy",label:"When funds run short",required:true,options:[
    {id:"decline",label:"Decline payment"},{id:"allow_fee",label:"Allow for a fee"},{id:"sweep",label:"Transfer from another account"}]},
  numberField("overdraftLimitMinorUnits","Overdraft limit",0,false),
  pick("overdraftLinkStoreId","Cover overdrafts from","economy-core:accounts",false),
  numberField("aprBps","Annual interest rate (%)",0,false),
  numberField("apyBps","Annual yield (%)",0,false),
  numberField("penaltyAprBps","Penalty rate (%)",0,false),
  numberField("creditLimitMinorUnits","Credit limit",0,false),
  numberField("statementDay","Statement day of the month",1,false,31),numberField("dueDay","Payment day of the month",1,false,31),
  numberField("minPaymentBps","Minimum payment (%)",0,false,10000),
  pick("securedByEntityId","Collateral","item vehicle place parcel",false),
  pick("pairedNoteStoreId","Linked loan","economy-core:accounts",false),
  choice("autopayMode","Automatic payment",["off","minimum","full"]),numberField("creditScore","Credit score",0,false),
],{overdraftPolicy:"decline",autopayMode:"off"});
const payroll = form("upsertPayrollProfile","Set payroll terms",[
  pick("profileId","Existing payroll terms","economy-modern-banking:payroll_profiles",false),
  pick("employerEntityId","Employer","person collective"),pick("employeeEntityId","Employee","person"),
  pick("flowId","Pay schedule","economy-core:recurring_flows",false),
  words("payBasis","Basis of pay"),numberField("withholdingBps","Withholding (%)",0,false,10000),
  numberField("employerMatchBps","Employer match (%)",0,false,10000),
  numberField("tipsPerHourMinorUnits","Tips per hour",0,false),
]);
function pay(channel: "card_present" | "card_not_present" | "account_transfer", title: string) {
  return form("authorizeCardPayment",title,[
    card,actor,pick("destAccountId","Pay into","economy-core:accounts"),amount,numberField("fxRate","Exchange rate",0,false),
    words("memo","Reason",false),
    ...(channel==="card_present" ? [{kind:"toggle" as const,key:"atmWithdrawal",label:"Cash withdrawal"}] : []),
  ],{channel});
}
const loans = ledger({label:"Loan",drawnMinor:"Outstanding",currency:"Currency",limitMinor:"Limit",statusLabel:"Status"},
  "No credit lines","Open a line to track borrowing and repayments.");
for (const column of loans.columns) {
  if (column.key==="drawnMinor" || column.key==="limitMinor") column.format="amount";
}

export const bankingViews: Panel[] = [
  panel("banking","Cards & Credit","payment_cards",[
    metrics("Active cards","Open credit lines"),
    ledger({label:"Card",last4:"Ending in",network:"Network",status:"Status"},"No cards here","Issue a card against an active account."),
    form("issuePaymentCard","Issue a card",[account,holder,words("label","Card name"),words("network","Network"),digits,item,...limits]),
  ],{audiences:workspaceAudiences,
    workspace:{id:"banking",archetype:"ledger",query:"cards"},
    queries:{cards:{tableId:"payment_cards",sortBy:"sortText",limit:25},
      creditLines,
      lines:{tableId:"credit_lines",aggregate:"count",filters:{statusKey:"active"}},
      issued:{tableId:"payment_cards",aggregate:"count",filters:{statusKey:"active"}}},
    $agg:{"Active cards":"issued","Open credit lines":"lines"},
  }),
  panel("credit","Credit lines","credit_lines",[
    loans,open,
    {type:"Accordion",summary:"Borrow or repay",defaultOpen:false,children:[
      form("drawCreditLine","Draw on credit",[debt,amount,...signers]),
      form("repayCreditLine","Repay credit",[debt,amount,...signers]),
    ]},
  ],{workspace:{id:"credit",archetype:"ledger",query:"creditLines"},queries:{creditLines}}),
  panel("facilities","Banking terms","banking_facilities",[
    ledger({label:"Account",policyLabel:"Overdrafts",autopayLabel:"Automatic payments"},
      "No banking terms","Choose an account to record its rates and payment terms."),facility],{audiences:workspaceAudiences}),
  panel("payroll","Payroll","payroll_profiles",[
    ledger({label:"Employee and employer",basisLabel:"Basis of pay",withholdingLabel:"Withholding",matchLabel:"Employer match"},
      "No payroll terms","Link a pay schedule to the employee and employer."),payroll],{audiences:workspaceAudiences}),
  panel("users","Authorized users","authorized_users",[
    ledger({label:"Person and card",status:"Access",month:"Last active month"},
      "No additional card users","Choose who may pay with a card and how much they can spend."),access,
    {type:"Accordion",summary:"Card status and replacement",defaultOpen:false,children:[
      form("replacePaymentCard","Replace a card",[card,digits,item,...limits]),
      form("setCardStatus","Change card status",[card,choice("status","Status",["active","frozen","lost","cancelled"])]),
    ]},
    {type:"Accordion",summary:"Make a payment",defaultOpen:false,children:[
      pay("card_present","Pay in person"),pay("card_not_present","Pay remotely"),pay("account_transfer","Pay from account"),
    ]},
  ]),
];
