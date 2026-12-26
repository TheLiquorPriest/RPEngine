// UX §4.3. Banking, account terms and payroll live within Money & Property.
import { castAudiences as workspaceAudiences } from "../sheets/authoring";
import { choice, form, ledger, metrics, panel, pick, type Panel } from "../economy-core/authoring";

const manage = {
  type:"Callout",tone:"info",title:"Manage banking",
  body:"Open Cards & Credit in Full Studio to manage cards, limits and payment preferences.",
} as const;
const creditLines = {tableId:"credit_lines",sortBy:"sortText",limit:25} as const;
const loans = ledger({label:"Loan",drawnMinor:"Outstanding",currency:"Currency",limitMinor:"Limit",statusLabel:"Status"},
  "No credit lines","Open a line to track borrowing and repayments.");
for (const column of loans.columns) {
  if (column.key==="drawnMinor" || column.key==="limitMinor") column.format="amount";
}

export const bankingViews: Panel[] = [
  panel("banking","Cards & Credit","payment_cards",[
    metrics("Active cards","Open credit lines"),
    ledger({label:"Card",last4:"Ending in",network:"Network",status:"Status"},"No cards here","Issue a card against an active account."),
    manage,
  ],{audiences:workspaceAudiences,
    workspace:{id:"banking",archetype:"ledger",query:"cards"},
    queries:{cards:{tableId:"payment_cards",sortBy:"sortText",limit:25},
      creditLines,
      lines:{tableId:"credit_lines",aggregate:"count",filters:{statusKey:"active"}},
      issued:{tableId:"payment_cards",aggregate:"count",filters:{statusKey:"active"}}},
    $agg:{"Active cards":"issued","Open credit lines":"lines"},
  }),
  panel("credit","Credit lines","credit_lines",[
    loans,manage,
  ],{workspace:{id:"credit",archetype:"ledger",query:"creditLines"},queries:{creditLines}}),
  panel("facilities","Banking terms","banking_facilities",[
    ledger({label:"Account",policyLabel:"Overdrafts",autopayLabel:"Automatic payments"},
      "No banking terms","Choose an account to record its rates and payment terms."),manage],{audiences:workspaceAudiences}),
  panel("payroll","Payroll","payroll_profiles",[
    ledger({label:"Employee and employer",basisLabel:"Basis of pay",withholdingLabel:"Withholding",matchLabel:"Employer match"},
      "No payroll terms","Link a pay schedule to the employee and employer."),manage],{audiences:workspaceAudiences}),
  panel("users","Authorized users","authorized_users",[
    ledger({label:"Person and card",status:"Access",month:"Last active month"},
      "No additional card users","Choose who may pay with a card and how much they can spend."),
    form("setCardStatus","Change card status",[pick("cardId","Card","economy-modern-banking:payment_cards"),
      choice("status","Status",["active","frozen","lost","cancelled"])]),
    manage,
  ]),
];
