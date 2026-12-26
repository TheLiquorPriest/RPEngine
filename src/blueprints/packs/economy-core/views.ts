// UX §§4.1–4.4, 6.6. Keep each collection on its own searchable cursor.
// The actor panels never use a world-wide monetary total.
import { workspaceAudiences } from "../sheets/authoring";
import { form, ledger, metrics, panel, pick, type Panel } from "./authoring";

const manage = {
  type:"Callout",tone:"info",title:"Manage finances",
  body:"Open Finances in Full Studio to manage accounts, transfers, payments and holdings.",
} as const;
function amounts(table:ReturnType<typeof ledger>,...keys:string[]) {
  for (const column of table.columns) if (keys.includes(column.key)) column.format="amount";
  return table;
}
const accounts = amounts(ledger({label:"Account",balanceMinor:"Balance",statusLabel:"Status"},
  "No accounts here","Open an account or change the search to see balances."),"balanceMinor");
const accountPage = { tableId:"accounts", sortBy:"sortText", limit:25,filters:{tags:"Customer account"} } as const;
const totals:Panel["nodes"][number]={
  type:"ComparisonSplit",leftLabel:"Spendable Now",rightLabel:"Legal Net Worth",rightVeilOpenOnly:true,
  left:[metrics("Spendable Now")],right:[metrics("Legal Net Worth")],
  deltaSummary:"Available funds exclude holds. Net worth includes property and subtracts debts. Estimates and managed funds are separate.",
};
function balances(filters:Record<string,string>) {
  const assets={...filters,tags:"Asset",statusKey:["active","estate_frozen","frozen_estate","frozen"]};
  const sum={tableId:"accounts",aggregate:"sum",field:"sortNum",byCurrency:true,
    groupBy:"parentRecordId",veilOpenOnly:true} as const;
  return {
    // A visible statement need not be the viewer's money. Keep the account
    // list broad while summing the current holder's own available funds.
    spendable:{...sum,field:"numB" as const,filters:{ownerEntityId:"$povEntityId",...assets},veilOpenOnly:false},
    balances:{...sum,filters:assets},
    debts:{...sum,filters:{...assets,tags:"Debt"}},
    property:{...sum,tableId:"holdings",filters:{...filters,tags:"Owned"}},
  };
}
const byCurrency={"Spendable Now":"spendable","Legal Net Worth":"balances",
  "Legal Net Worth.minus":"debts","Legal Net Worth.plus":"property"};
function finances(hostSlot: Panel["hostSlot"],specId: string): Panel {
  const filters={ownerEntityId:"$selectedId"};
  return panel(specId,"Money & Property","accounts",[totals,accounts],
    {hostSlot,audiences:hostSlot==="play.pov.folio" ? ["pov_actor"] : ["pov_actor","gm_steward","author_horizon"],
      queries:{entries:{...accountPage,filters},...balances(filters)},$agg:byCurrency});
}
const invoices=amounts(ledger({label:"Payment",amountMinor:"Amount",arrearsMinor:"Overdue",statusLabel:"Status"},
  "No payments scheduled","Schedule regular payments to track income and bills."),"amountMinor","arrearsMinor");
invoices.rowAction={recordArg:"flowId",when:{field:"statusLabel",equals:"Active"},
  button:{type:"ActionButton",label:"Pay / Mark Settled",verb:"payFlow",variant:"primary",audience:"gm_steward"}};

export const economyViews: Panel[] = [
  panel("money","Money & Property","accounts",[
    metrics("Active accounts","Estate reviews","Scheduled payments"),totals,accounts,
    manage,
  ],{audiences:workspaceAudiences,
    workspace:{id:"money",title:"Money & Property",archetype:"ledger",query:"entries",detailQuery:"account"},
    queries:{entries:accountPage,...balances({}),account:{tableId:"accounts",filters:{recordId:"$selectedId"}},
      active:{tableId:"accounts",aggregate:"count",filters:{statusKey:"active",tags:"Customer account"}},
      estates:{tableId:"accounts",aggregate:"count",filters:{statusKey:["estate_frozen","frozen_estate"]}},
      upcoming:{tableId:"recurring_flows",aggregate:"count",filters:{statusKey:"active"}}},
    $agg:{...byCurrency,"Active accounts":"active","Estate reviews":"estates","Scheduled payments":"upcoming"},
  }),
  panel("accountsAndAccess","Account details","accounts",[
    accounts,
    form("actorEconomySummary","Review spending and ownership",[pick("actorEntityId","Account holder","person collective"),
      {kind:"entity",key:"lens",label:"Perspective",options:[{id:"presumed_self",label:"What the holder knows"},
        {id:"legal_omniscient",label:"Full ownership records"}]}]),
    manage,
  ],{queries:{entries:accountPage}}),
  panel("journal","Payment history","journal_postings",[
    amounts(ledger({memo:"Reason",amountMinor:"Payment",currency:"Currency"},"No payments here","Opening balances and transfers appear here."),"amountMinor"),
    manage,
  ],{queries:{entries:{tableId:"journal_postings",sortBy:"sortNum",direction:"desc",limit:25}}}),
  panel("upcoming","Invoices & Upcoming","recurring_flows",[
    invoices,manage,
  ],{audiences:workspaceAudiences}),
  panel("property","Property & Shares","holdings",[
    amounts(ledger({assetLabel:"Property",worthMinor:"Share value",currency:"Currency",statusLabel:"Status"},
      "No holdings here","Record a property or share to track its value."),"worthMinor"),manage],{audiences:workspaceAudiences}),
  finances("play.pov.folio","purse"),finances("cast.dossier.tab","finances"),finances("wiki.entity.infobox","assets"),
];
