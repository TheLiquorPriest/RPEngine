// UX §§4.1–4.4, 6.6. Keep each collection on its own searchable cursor.
// The actor panels never use a world-wide monetary total.
import { ledger, metrics, panel, type Panel } from "./authoring";

function amounts(table:ReturnType<typeof ledger>,...keys:string[]) {
  for (const column of table.columns) if (keys.includes(column.key)) column.format="amount";
  return table;
}
const accounts = amounts(ledger({label:"Account",balanceMinor:"Balance",statusLabel:"Status"},
  "No accounts here","Open an account or change the search to see balances."),"balanceMinor");
const accountPage = { tableId:"accounts", sortBy:"sortText", limit:25 } as const;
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
function finances(hostSlot: "cast.dossier.tab" | "wiki.entity.infobox",specId: string): Panel {
  const filters={ownerEntityId:"$selectedId"};
  return panel(specId,"Money & Property","accounts",[totals,accounts],
    {hostSlot,audiences:["pov_actor","gm_steward","author_horizon"],
      queries:{entries:{...accountPage,filters},...balances(filters)},$agg:byCurrency});
}

export const economyViews: Panel[] = [
  finances("cast.dossier.tab","finances"), finances("wiki.entity.infobox","assets"),
];
