// CORE §9.2 #1 and CR1.8. QuickJS conservation and reconciliation. Cash,
// trust funds and costs are debit-normal. Debt, equity and income are credits.
// The opening offset is explicit and persists independently of earned income.
export const bookSource = String.raw`
const liquid = ["checking","savings","cash_wallet","trust_account"];
const debt = ["credit_line","loan","note"];
const creditNormal = k=>debt.includes(k) || k==="equity" || k==="revenue";
const minor = n=>{
  if (!Number.isSafeInteger(n)) throw Error("Amount outside exact minor units");
  return n;
};
const sum = (rows,fn)=>minor(Number(rows.reduce((n,r)=>n+BigInt(fn(r)),0n)));
function portion(value,multiplier,denominator) {
  const d = BigInt(denominator);
  return minor(Number((BigInt(value)*BigInt(multiplier)+d/2n)/d));
}
function display(b,value) {
  const n = String(Math.abs(value)).padStart(b.minorUnits+1,"0");
  const digits = b.minorUnits;
  return (value<0 ? "-" : "")+(digits ? n.slice(0,-digits)+"."+n.slice(-digits) : n)+" "+b.currency;
}
function amountOf(amount,b) {
  if (amount.unit!==b.currency || (amount.minorUnits ?? b.minorUnits)!==b.minorUnits || !(amount.value>0))
    throw Error("Spend must match the account currency and precision");
  // Shift the scalar's decimal representation, never binary floating point.
  const [mantissa,exponent] = String(amount.value).split("e");
  const [whole,fraction=""] = mantissa.split(".");
  const scale = b.minorUnits+Number(exponent ?? 0)-fraction.length;
  if (scale<0) throw Error("Spend includes a fraction of a minor unit");
  return minor(Number(BigInt(whole+fraction)*10n**BigInt(scale)));
}
function unique(rows,key) {
  if (new Set(rows.map(row=>row[key])).size!==rows.length) throw Error("Duplicate "+key);
}
function account(b,id) {
  const a = b.accounts.find(a=>a.accountId===id);
  if (!a) throw Error("Unknown account");
  return a;
}
function checkLinks(b,h) {
  unique(b.accounts,"accountId");
  unique(b.cards,"cardId");
  unique(b.flows,"flowId");
  unique(h.holdings,"entityId");
  unique(h.properties,"propertyId");
  unique(h.leases,"leaseId");
  const parents = new Map(h.holdings.map(a=>[a.entityId,a.parentOrgId]));
  for (const company of h.holdings) {
    const seen = new Set();
    for (let k=company.entityId;k;k=parents.get(k)) {
      if (seen.has(k)) throw Error("Circular holding structure");
      seen.add(k);
    }
    if (sum(company.stakes,s=>s.percentBps)>10000) throw Error("Equity exceeds one hundred percent");
  }
  for (const property of h.properties) {
    if (parents.has(property.propertyId)) throw Error("Ambiguous asset");
    if ((property.salvageMinorUnits ?? 0)>(property.costMinorUnits ?? property.valueMinorUnits) ||
        (property.usefulLifeYears!==undefined)!==(property.serviceYear!==undefined)) throw Error("Invalid depreciation basis");
  }
  for (const lease of h.leases) {
    if (!h.properties.some(p=>p.propertyId===lease.propertyId)) throw Error("Unknown leased property");
  }
  for (const a of b.accounts) {
    minor(a.balanceMinorUnits);
    if (a.accountId===offsetId || a.currency!==b.currency || a.minorUnits!==b.minorUnits)
      throw Error("Invalid account or mixed units in consolidated book");
  }
  for (const card of b.cards) {
    if (![...liquid,"credit_line"].includes(account(b,card.accountId).kind)) throw Error("Invalid payment card account");
  }
  for (const flow of b.flows) {
    account(b,flow.payerAccountId);
    account(b,flow.payeeAccountId);
    if (flow.payerAccountId===flow.payeeAccountId) throw Error("Flow must have two accounts");
    if (flow.leaseId) {
      const lease = h.leases.find(l=>l.leaseId===flow.leaseId);
      if (!lease || lease.scheduleId!==flow.scheduleId || flow.kind!=="lease" ||
          flow.amountMinorUnits!==lease.rentMinorUnits+portion(flow.productionMinorUnits ?? 0,lease.royaltyBps,10000))
        throw Error("Flow does not match lease terms");
    } else if (flow.productionMinorUnits!==undefined) throw Error("Royalty production needs a lease");
  }
}
function totals(b,h,root) {
  const group = new Set([root,...h.holdings.map(a=>a.entityId)]);
  const property = sum(h.properties,p=>{
    const owner = p.heldInTrustFor ?? p.whoseOf?.legalEntityId;
    return owner && !group.has(owner) ? 0 : p.valueMinorUnits;
  });
  const liquidMinorUnits = sum(b.accounts,a=>liquid.includes(a.kind) ? a.balanceMinorUnits : 0);
  const assetsMinorUnits = minor(liquidMinorUnits+property);
  const liabilitiesMinorUnits = sum(b.accounts,a=>debt.includes(a.kind) ? a.balanceMinorUnits : 0);
  const netWorthMinorUnits = minor(assetsMinorUnits-liabilitiesMinorUnits);
  const equityMinorUnits = minor(b.openingEquityOffsetMinorUnits+sum(b.accounts,a=>
    ["revenue","equity"].includes(a.kind) ? a.balanceMinorUnits : a.kind==="expense" ? -a.balanceMinorUnits : 0));
  return {assetsMinorUnits,liabilitiesMinorUnits,netWorthMinorUnits,equityMinorUnits,liquidMinorUnits,
    openingEquityOffsetMinorUnits:b.openingEquityOffsetMinorUnits};
}
function balanceOpening(book,structure,root,declared) {
  const t = totals(book,structure,root);
  const offset = minor(book.openingEquityOffsetMinorUnits + minor(t.netWorthMinorUnits-t.equityMinorUnits));
  if (declared!==undefined && declared!==offset) throw Error("Opening equity does not balance");
  book.openingEquityOffsetMinorUnits = offset;
}
const offsetId = "opening-equity";
function shift(b,id,delta,year) {
  if (id===offsetId) {
    b.openingEquityOffsetMinorUnits = minor(b.openingEquityOffsetMinorUnits-delta);
    return;
  }
  const a = account(b,id);
  const change = creditNormal(a.kind) ? -delta : delta;
  a.balanceMinorUnits = minor(a.balanceMinorUnits+change);
  if (a.kind==="revenue" || a.kind==="expense") {
    let row = b.annualTotals.find(t=>t.year===year);
    if (!row) {
      row = {year,revenueMinorUnits:0,expenseMinorUnits:0};
      b.annualTotals.push(row);
    }
    const key = a.kind+"MinorUnits";
    row[key] = minor(row[key]+change);
  }
}
function post(b,debitAccountId,creditAccountId,amountMinorUnits,reference,description,clockMs,periodKey) {
  if (debitAccountId===creditAccountId || minor(amountMinorUnits)<=0) throw Error("Invalid posting");
  const nominal = periodKey?.split(":").at(-1);
  const year = nominal && /^-?\d+-\d+-\d+$/.test(nominal) ? parseInt(nominal,10) : new Date(clockMs).getUTCFullYear();
  shift(b,debitAccountId,amountMinorUnits,year);
  shift(b,creditAccountId,-amountMinorUnits,year);
  b.ledger.push({reference,debitAccountId,creditAccountId,amountMinorUnits,clockMs,description,periodKey});
}
function adjust(b,id,delta,ref,description,now) {
  if (!delta) return;
  const debit = (delta>0)!==creditNormal(account(b,id).kind);
  post(b,debit ? id : offsetId,debit ? offsetId : id,Math.abs(delta),ref,description,now);
}
function blank(currency,minorUnits) {
  return {currency,minorUnits,accounts:[],cards:[],flows:[],employment:"unemployed",openingEquityOffsetMinorUnits:0,
    ledger:[],amendments:[],postedPeriods:[],arrears:[],vagueSpends:[],annualTotals:[],fiscalYears:[]};
}
function readBook(bp,root) {
  const b = bp.component(root,"financialBook");
  if (!b) throw Error("Select a financial book");
  return {...b,accounts:b.accounts.map(a=>({...a})),annualTotals:b.annualTotals.map(t=>({...t})),
    ledger:[...b.ledger],amendments:[...b.amendments],postedPeriods:[...b.postedPeriods],arrears:[...b.arrears],
    vagueSpends:[...b.vagueSpends],fiscalYears:[...b.fiscalYears]};
}
function holdings(bp,root) {
  return bp.component(root,"holdingStructure") ?? {holdings:[],properties:[],leases:[]};
}
function ownershipDisplay(bp,h) {
  const label = id=>bp.entity(id)?.canonicalName ?? "Unlisted owner";
  return [h.whoseOf && "Legal owner — "+label(h.whoseOf.legalEntityId),
    h.whoseOf?.presumedEntityId && "Presumed owner — "+label(h.whoseOf.presumedEntityId),
    h.heldInTrustFor && "Held for "+label(h.heldInTrustFor),h.leasedTo && "Leased to "+label(h.leasedTo)]
    .filter(Boolean).join("; ") || "No recorded owner";
}
function publish(input,root,b,h,receipt,options={}) {
  const {bp} = input;
  const before = bp.component(root,"financialBook");
  const wallet = bp.component(root,"walletSummary");
  checkLinks(b,h);
  b.totals = totals(b,h,root);
  b.netWorthMinorUnits = b.totals.netWorthMinorUnits;
  if (b.netWorthMinorUnits!==b.totals.equityMinorUnits) throw Error("Unbalanced book");
  const pressure = new Set();
  const alerts = new Map();
  function warn(person,text,fresh) {
    pressure.add(text);
    if (!fresh) return;
    const actorId = person ?? options.actorId ?? root;
    if (!bp.entity(actorId)) throw Error("Select the debtor");
    if (!alerts.has(actorId)) alerts.set(actorId,new Set());
    alerts.get(actorId).add(text);
  }
  for (const a of b.accounts) if (liquid.includes(a.kind) && a.balanceMinorUnits<0) {
    const prior = before?.accounts.find(q=>q.accountId===a.accountId)?.balanceMinorUnits ?? 0;
    warn(a.ownerEntityId,"Account overdrawn",a.balanceMinorUnits<prior);
  }
  const frozen = b.cards.filter(c=>c.frozen);
  for (const card of frozen) {
    const fresh = !before?.cards.find(c=>c.cardId===card.cardId)?.frozen;
    const owner = account(b,card.accountId).ownerEntityId;
    const persons = card.authorizedEntityIds.length ? card.authorizedEntityIds : [owner];
    for (const person of persons) warn(person,"Payment card frozen",fresh);
  }
  for (const due of b.arrears) {
    const flow = b.flows.find(f=>f.flowId===due.flowId);
    if (flow) warn(account(b,flow.payerAccountId).ownerEntityId,"Payment overdue",
      options.overdue?.includes(due.flowId) && options.periodKey===due.periodKey &&
        !before?.arrears.some(a=>a.flowId===due.flowId));
  }
  const recentSpend = options.amount ?? wallet?.recentSpend ?? "No recent spending";
  if (recentSpend.kind==="vague" && ["heavy","ruinous"].includes(recentSpend.band))
    warn(options.actorId,recentSpend.prose,!!options.amount);
  const summary = {
    netWorthDisplay:b.currency ? display(b,b.netWorthMinorUnits) : "Uncounted",
    liquidDisplay:b.accounts.some(a=>liquid.includes(a.kind)) ? display(b,b.totals.liquidMinorUnits) : "Uncounted",
    acutePressure:[...pressure].join("; ") || "None",
    cardStatus:!b.cards.length ? "No cards" : frozen.length ? frozen.length+" frozen" : "Available",
    recentSpend,employmentDisplay:({employed:"Employed",unemployed:"Unemployed",retired:"Retired"})[b.employment],receipt
  };
  const componentWrites = [{entityId:root,componentId:"financialBook",data:b},
    {entityId:root,componentId:"walletSummary",data:summary}];
  if (options.holdingsChanged) {
    const names = [...h.holdings,...h.properties].map(a=>a.name);
    componentWrites.push({entityId:root,componentId:"holdingStructure",data:{...h,
      ownershipDisplay:ownershipDisplay(bp,h),holdingsDisplay:names.join(", ") || "No holdings"}});
  }
  return {componentWrites,wordedSummary:receipt,salienceSignals:Array.from(alerts,([actorId,messages])=>({
    actorId,emitterId:"financial_pressure",text:[...messages].join("; ")
  }))};
}

function openBaseline(input) {
  const {args:a,bp,clockMs} = input;
  const root = a.entityId;
  const previous = bp.component(root,"financialBook");
  const prior = holdings(bp,root);
  const h = a.holdingStructure ?? prior;
  const single = !a.accounts;
  const first = single ? a : a.accounts[0];
  const currency = a.currency ?? first.currency ?? previous?.currency;
  if (!currency) throw Error("An opening currency is required");
  const precision = a.minorUnits ?? first.minorUnits ?? previous?.minorUnits ?? 2;
  const before = previous?.totals ?? totals(blank(currency,precision),prior,root);
  const b = previous ? readBook(bp,root) : blank(currency,precision);
  if (previous?.currency && (previous.currency!==currency || previous.minorUnits!==precision))
    throw Error("Cannot relabel a book in different units");
  b.currency = currency;
  b.minorUnits = precision;
  const year = a.fiscalYear ?? new Date(clockMs).getUTCFullYear();
  if (single) {
    const old = b.accounts.find(t=>t.accountId===a.accountId);
    if (old && old.kind!==a.kind) throw Error("Cannot change an existing account type");
    const record = {...old,accountId:a.accountId,kind:a.kind,balanceMinorUnits:a.balanceMinorUnits,currency,minorUnits:precision};
    b.accounts = [...b.accounts.filter(t=>t!==old),record];
    if (a.kind==="expense" || a.kind==="revenue") {
      record.balanceMinorUnits = old?.balanceMinorUnits ?? 0;
      shift(b,a.accountId,(a.kind==="expense" ? 1 : -1)*minor(a.balanceMinorUnits-record.balanceMinorUnits),year);
    }
  } else {
    b.accounts = a.accounts.map(t=>({currency,minorUnits:precision,...t}));
    b.cards = a.cards ?? [];
    b.flows = a.flows ?? [];
    b.employment = a.employment ?? previous?.employment ?? "unemployed";
    b.arrears = b.arrears.filter(d=>b.flows.some(f=>f.flowId===d.flowId));
    b.annualTotals = [...b.annualTotals.filter(t=>t.year!==year),{
      year,revenueMinorUnits:sum(b.accounts,t=>t.kind==="revenue" ? t.balanceMinorUnits : 0),
      expenseMinorUnits:sum(b.accounts,t=>t.kind==="expense" ? t.balanceMinorUnits : 0)}];
  }
  balanceOpening(b,h,root,a.openingEquityOffsetMinorUnits);
  const changes = publish(input,root,b,h,"Opening net worth · "+display(b,totals(b,h,root).netWorthMinorUnits),{holdingsChanged:true});
  return {...changes,output:{before,after:b.totals,balanced:true}};
}
function amend(input) {
  const {args:{entityId:root,...edit},bp,clockMs} = input;
  const b = readBook(bp,root);
  const a = account(b,edit.targetAccountId);
  const beforeMinorUnits = a.balanceMinorUnits;
  const prior = b.amendments.find(m=>m.originalRef===edit.originalRef);
  if (prior) {
    if (prior.targetAccountId!==edit.targetAccountId || prior.deltaMinorUnits!==edit.deltaMinorUnits || prior.reason!==edit.reason)
      throw Error("Conflicting amendment");
    return {output:{beforeMinorUnits,afterMinorUnits:beforeMinorUnits,applied:false},wordedSummary:"Already amended."};
  }
  if (!edit.deltaMinorUnits) throw Error("Amendment must change the balance");
  adjust(b,a.accountId,edit.deltaMinorUnits,edit.originalRef,edit.reason,clockMs);
  b.amendments.push(edit);
  return {...publish(input,root,b,holdings(bp,root),edit.reason+" · "+display(b,edit.deltaMinorUnits)),
    output:{beforeMinorUnits,afterMinorUnits:a.balanceMinorUnits,applied:true}};
}
function reconcile(input) {
  const {args:a,bp,clockMs} = input;
  const b = readBook(bp,a.entityId);
  const before = b.totals;
  unique(a.balances ?? [],"accountId");
  for (const target of a.balances ?? []) {
    const delta = minor(target.balanceMinorUnits-account(b,target.accountId).balanceMinorUnits);
    adjust(b,target.accountId,delta,"balance-"+b.ledger.length,"Group reconciliation",clockMs);
  }
  if (a.cards) b.cards = a.cards;
  if (a.openingEquityOffsetMinorUnits!==undefined) b.openingEquityOffsetMinorUnits = a.openingEquityOffsetMinorUnits;
  const h = holdings(bp,a.entityId);
  const after = totals(b,h,a.entityId);
  if (a.expectedNetWorthMinorUnits!==undefined && a.expectedNetWorthMinorUnits!==after.netWorthMinorUnits)
    throw Error("Net worth does not match");
  return {...publish(input,a.entityId,b,h,"Reconciled net worth · "+display(b,after.netWorthMinorUnits)),
    output:{before,after,balanced:true}};
}
`;
