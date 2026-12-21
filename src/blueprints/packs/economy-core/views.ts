// UX §§4.1–4.4, 6.6. Keep each collection on its own searchable cursor.
// The actor panels never use a world-wide monetary total.
import { workspaceAudiences } from "../sheets/authoring";
import { choice, form, ledger, metrics, numberField, panel, pick, words, type Panel } from "./authoring";

const account = (key: string,label: string) => pick(key,label,"economy-core:accounts");
const owner = (key: string,label: string) => pick(key,label,"person collective");
const currency = words("currency","Currency");
const amount = numberField("amountMinor","Amount in the smallest currency unit",1);
const source = account("sourceAccountId","Pay from");
const dest = account("destAccountId","Pay into");
const signatures = [pick("actorEntityId","Person authorizing payment","person"),
  pick("signatoryEntityIds","Additional signers","person",false,true)];
const trustFields = [pick("heldInTrustForEntityId","Held in trust for","person collective",false),
  {kind:"toggle" as const,key:"trustRevealed",label:"Beneficiary knows about this trust"}];
const accounts = ledger({label:"Account",balanceLabel:"Balance",statusLabel:"Status"},
  "No accounts here","Open an account or change the search to see balances.");
const accountPage = { tableId:"accounts", sortBy:"sortText", limit:25,filters:{tags:"Customer account"} } as const;
const basic = [owner("ownerEntityId","Owner"),words("label","Account name"),currency,
  numberField("minorUnits","Decimal places",0,true,100)];
const types = choice("kind","Account type",["cash wallet","checking","savings","vault","trust escrow","receivable","payable"]);
const register = form("createAccount","Open an account",[
  ...basic,types,
  numberField("balanceMinor","Opening balance in the smallest unit",0,false),
  numberField("holdsMinor","Amount on hold",0,false),pick("collectiveEntityId","Managed for","collective",false),
  ...trustFields,numberField("signatoryThreshold","Signatures required",1,false),
  pick("presumedHolderEntityId","Apparent owner","person collective",false),
  pick("bearerItemEntityId","Item that gives access","item",false),numberField("rollingDailyCapMinorUnits","Limit over 24 hours",0,false),
],{minorUnits:2,kind:"checking"});
const estimate = form("createAccount","Describe an estimated balance",[
  ...basic,types,words("vagueProse","How much is there?"),
  choice("vagueBand","Approximate size",["trivial","modest","significant","heavy","ruinous"]),
],{minorUnits:2,amountMode:"vague",kind:"cash wallet"});
const schedule = form("upsertRecurringFlow","Schedule a payment",[
  pick("flowId","Change a scheduled payment","economy-core:recurring_flows",false),words("label","Payment name"),
  owner("payerEntityId","Payer"),owner("payeeEntityId","Recipient"),source,dest,currency,amount,
  ...signatures,choice("flowKind","Reason",["wage","stipend","rent","dues","lease","allowance","dividend","tithe","tribute","tax","retainer","invoice","tab","custom"]),
  {kind:"entity",key:"cadence",label:"Frequency",options:[{id:"recurring",label:"Recurring"},{id:"one_off",label:"Once"}]},
  words("invoiceRef","Invoice reference",false),numberField("lateFeeMinorUnits","Fee per missed payment",0,false),
  choice("status","Schedule",["active","suspended","disputed","closed"]),
],{scheduleId:"payday_1_15",status:"active"});
const property = form("upsertHolding","Record property",[
  pick("holdingId","Change a holding","economy-core:holdings",false),owner("holderEntityId","Holder"),
  words("assetLabel","Property name"),pick("assetEntityId","Linked property","place parcel collective item vehicle",false),
  choice("holdingKind","Interest",["equity","property","lease","trust beneficiary","debt note","royalty right","mineral interest","option"]),
  numberField("shareBps","Share in parts per ten thousand",0,false,10000),
  ...trustFields,numberField("costBasisMinorUnits","Original cost",0,false),words("shareClass","Share class",false),
  numberField("totalShares","Total shares",1,false),numberField("votingWeightBps","Voting weight in parts per ten thousand",0,false,10000),
  currency,numberField("valuationMinor","Full value in the smallest unit"),
]);

function finances(hostSlot: Panel["hostSlot"],specId: string): Panel {
  const filters={ownerEntityId:"$selectedId"};
  const assetFilters={...filters,tags:"Asset",statusKey:["active","estate_frozen","frozen_estate","frozen"]};
  return panel(specId,"Money & Property","accounts",[
    {type:"ComparisonSplit",leftLabel:"Spendable Now",rightLabel:"Legal Net Worth",
      left:[metrics("Own funds after holds")],right:[metrics("Account assets","Less debts","Property less notes")],
      deltaSummary:"Figures use each currency’s smallest unit. Estimates and money managed for others are listed separately."},accounts,
  ],{hostSlot,audiences:hostSlot==="play.pov.folio" ? ["pov_actor"] : ["pov_actor","gm_steward","author_horizon"],
    queries:{entries:{...accountPage,filters},
      cash:{tableId:"accounts",aggregate:"sum",field:"numB",groupBy:"parentRecordId",filters:assetFilters},
      balances:{tableId:"accounts",aggregate:"sum",field:"sortNum",groupBy:"parentRecordId",filters:assetFilters},
      debts:{tableId:"accounts",aggregate:"sum",field:"sortNum",groupBy:"parentRecordId",filters:{...assetFilters,tags:"Debt"}},
      property:{tableId:"holdings",aggregate:"sum",field:"sortNum",groupBy:"parentRecordId",filters:{...filters,tags:"Owned"}}},
    $agg:{"Own funds after holds":"cash","Account assets":"balances","Less debts":"debts","Property less notes":"property"}});
}

export const economyViews: Panel[] = [
  panel("money","Money & Property","accounts",[
    metrics("Active accounts","Estate reviews","Scheduled payments"),accounts,register,estimate,
    form("calibrateVagueToExact","Count an estimated balance",[account("accountId","Account"),
      numberField("balanceMinor","Counted balance in the smallest unit"),words("memo","Reason",false)]),
    form("postTransfer","Transfer money",[source,dest,amount,numberField("fxRate","Exchange rate",0,false),
      words("memo","Reason",false),...signatures]),
    form("fx_exchange","Exchange currencies",[source,dest,amount,numberField("fxRate","Exchange rate"),...signatures]),
    form("recordIncomeOrExpense","Record income or an expense",[account("accountId","Account"),
      choice("direction","Payment",["income","expense"]),amount,words("memo","Reason",false),
      ...signatures]),
    form("actorEconomySummary","Review spending and ownership",[owner("actorEntityId","Account holder"),
      {kind:"entity",key:"lens",label:"Perspective",options:[{id:"presumed_self",label:"What the holder knows"},
        {id:"legal_omniscient",label:"Full ownership records"}]}]),
    schedule,property,
  ],{audiences:workspaceAudiences,
    workspace:{id:"money",title:"Money & Property",archetype:"ledger",query:"entries",detailQuery:"account"},
    queries:{entries:accountPage,account:{tableId:"accounts",filters:{recordId:"$selectedId"}},
      active:{tableId:"accounts",aggregate:"count",filters:{statusKey:"active",tags:"Customer account"}},
      estates:{tableId:"accounts",aggregate:"count",filters:{statusKey:["estate_frozen","frozen_estate"]}},
      upcoming:{tableId:"recurring_flows",aggregate:"count",filters:{statusKey:"active"}}},
    $agg:{"Active accounts":"active","Estate reviews":"estates","Scheduled payments":"upcoming"},
  }),
  panel("journal","Payment history","journal_postings",[
    ledger({memo:"Reason",amountLabel:"Payment",currency:"Currency"},"No payments here","Opening balances and transfers appear here."),
    form("amend_prior_ledger","Correct a payment",[pick("postingId","Original payment","economy-core:journal_postings"),
      numberField("amountMinor","Correct amount in the smallest unit"),words("memo","Reason"),...signatures]),
  ],{queries:{entries:{tableId:"journal_postings",sortBy:"sortNum",direction:"desc",limit:25}}}),
  panel("upcoming","Invoices & Upcoming","recurring_flows",[
    ledger({label:"Payment",amountMinor:"Amount",currency:"Currency",arrearsMinor:"Overdue",statusLabel:"Status"},
      "No payments scheduled","Schedule regular payments to track income and bills."),schedule,
    form("run_payday_cycle","Run scheduled payments",[owner("payerEntityId","Payer"),words("periodKey","Pay period"),...signatures])],{audiences:workspaceAudiences}),
  panel("property","Property & Shares","holdings",[
    ledger({assetLabel:"Property",worthMinor:"Share value",currency:"Currency",statusLabel:"Status"},
      "No holdings here","Record a property or share to track its value."),property],{audiences:workspaceAudiences}),
  finances("play.pov.folio","purse"),finances("cast.dossier.tab","finances"),finances("wiki.entity.infobox","assets"),
];
