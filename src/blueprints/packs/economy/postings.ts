// CORE §9.2 #1–2 and CR1.7. QuickJS guest entry points share one posting
// path. Scheduled flows are standing instructions, distinct from card use.
import { authoritySource } from "../orgs/governance";
import { bookSource } from "./books";

export const economySource = authoritySource + bookSource + String.raw`
function authorize(input,root,source,card,amount) {
  const {args:a,bp,clockMs} = input;
  const actor = a.entityId;
  const owner = source.ownerEntityId ?? root;
  const ownerEntity = bp.entity(owner);
  if (!ownerEntity) throw Error("Include the account owner");
  const org = source.orgId ?? (ownerEntity.kind==="organization" || bp.component(owner,"orgCharter","orgs")
    ? owner : bp.entity(root)?.kind==="organization" || source.kind==="trust_account" ? root : undefined);
  if (card && (card.accountId!==source.accountId || !card.authorizedEntityIds.includes(actor)))
    throw Error("Card unavailable to this user");
  if (org) {
    const canSign = person=>authorityOf(bp,person,org,"signatory",clockMs) || authorityOf(bp,person,org,"disburse",clockMs);
    if (!canSign(actor)) throw Error("Missing disbursement authority");
    const charter = bp.component(org,"orgCharter","orgs");
    if (charter.signatoryThreshold>1) {
      const motion = charter.motions.find(m=>m.motionId===a.motionId && m.status==="passed");
      const p = motion?.payment;
      if (!p || p.bookEntityId!==root || p.accountId!==source.accountId || p.spendId!==a.id ||
          p.amountMinorUnits!==amount || !motion.signatoryEntityIds?.includes(actor) ||
          motion.signatoryEntityIds.filter(canSign).length<charter.signatoryThreshold)
        throw Error("More signatures required");
    }
  } else if (actor!==owner && !card) throw Error("Not the account owner");
  if (card?.frozen) throw Error("Payment card frozen");
  if (card && amount!==undefined && (amount>card.limitMinorUnits ||
      source.kind==="credit_line" && source.balanceMinorUnits+amount>card.limitMinorUnits))
    throw Error("Card limit exceeded");
}
function recordSpend(input) {
  const {args:a,bp,clockMs} = input;
  const actor = bp.entity(a.entityId);
  if (actor?.kind!=="person" || !actor.aliveOrIntact) throw Error("Select the acting person");
  const root = a.bookEntityId ?? a.entityId;
  // A personal estimate can precede a counted purse. A named account, card
  // or another party's book must still resolve through the live grant check.
  const personalEstimate = a.amount.kind==="vague" && root===a.entityId && !a.accountId && !a.cardId;
  const firstEstimate = personalEstimate && !bp.component(root,"financialBook");
  const b = firstEstimate ? blank(undefined,2) : readBook(bp,root);
  const card = a.cardId ? b.cards.find(c=>c.cardId===a.cardId) : undefined;
  if (a.cardId && !card) throw Error("Unknown payment card");
  const wallets = b.accounts.filter(t=>t.kind==="cash_wallet");
  const amount = a.amount.kind==="exact" ? amountOf(a.amount,b) : undefined;
  const sourceId = a.accountId ?? card?.accountId ?? (wallets.length===1 ? wallets[0].accountId : undefined);
  if (!personalEstimate || sourceId) {
    const source = account(b,sourceId);
    if (![...liquid,"credit_line"].includes(source.kind)) throw Error("Not a spending account");
    authorize(input,root,source,card,amount);
  }
  const used = id=>b.vagueSpends.some(v=>v.id===id) || b.ledger.some(e=>e.reference==="spend:"+id);
  let serial = b.vagueSpends.length+b.ledger.length+1;
  while (!a.id && used("spend-"+serial)) serial++;
  const id = a.id ?? "spend-"+serial;
  if (used(id)) throw Error("Spend already recorded");
  const description = a.description;
  if (amount===undefined) {
    if (!a.amount.prose.trim() || a.expenseAccountId) throw Error("An estimate requires prose and no expense entry");
    b.vagueSpends.push({id,amount:a.amount,description,clockMs});
  } else {
    let expense = a.expenseAccountId ? account(b,a.expenseAccountId) : b.accounts.find(t=>t.kind==="expense");
    if (!expense) {
      let accountId = "spending";
      for (let n=2;b.accounts.some(t=>t.accountId===accountId);n++) accountId = "spending-"+n;
      expense = {accountId,kind:"expense",currency:b.currency,minorUnits:b.minorUnits,balanceMinorUnits:0};
      b.accounts.push(expense);
    }
    if (expense.kind!=="expense") throw Error("Choose an expense account");
    post(b,expense.accountId,sourceId,amount,"spend:"+id,description,clockMs);
  }
  const receipt = description+" · "+(amount===undefined ? a.amount.prose : display(b,amount));
  return {...publish(input,root,b,holdings(bp,root),receipt,{actorId:a.entityId,amount:a.amount,holdingsChanged:firstEstimate}),
    output:{id,amount:a.amount,amountMinorUnits:amount,description}};
}

function cycle(input,entityId,periodKey,scheduleId,now) {
  const b = readBook(input.bp,entityId);
  // Direct retries and earlier books may use the bare nominal date.
  const prefix = scheduleId==="payday_1_15" ? "" : scheduleId+":";
  if (prefix && !periodKey.startsWith(prefix)) periodKey = prefix+periodKey;
  const samePeriod = p=>p.periodKey===periodKey || p.periodKey===periodKey.slice(prefix.length);
  const output = {periodKey,posted:[],skipped:[],overdue:[],transferredMinorUnits:0};
  const posted = new Set(b.postedPeriods.filter(samePeriod).map(p=>p.flowId));
  for (const f of b.flows) {
    const {flowId,amountMinorUnits} = f;
    if (!f.active || f.scheduleId!==scheduleId) continue;
    if (posted.has(flowId)) {
      output.skipped.push(flowId);
      continue;
    }
    const payer = account(b,f.payerAccountId);
    const payee = account(b,f.payeeAccountId);
    if (f.kind==="wage" && (payee.ownerEntityId ?? entityId)===entityId &&
        input.bp.entity(entityId)?.kind==="person" && b.employment!=="employed") {
      output.skipped.push(flowId);
      continue;
    }
    const due = {flowId,periodKey};
    const same = d=>d.flowId===flowId && samePeriod(d);
    if (liquid.includes(payer.kind) && payer.balanceMinorUnits<amountMinorUnits) {
      output.overdue.push(flowId);
      if (!b.arrears.some(same)) b.arrears.push(due);
      continue;
    }
    if (f.kind==="loan_payment" && (!debt.includes(payee.kind) || payee.balanceMinorUnits<amountMinorUnits))
      throw Error("Payment exceeds outstanding debt");
    post(b,f.payeeAccountId,f.payerAccountId,amountMinorUnits,JSON.stringify([flowId,periodKey]),
      f.kind.replace(/_/g," "),now,periodKey);
    b.postedPeriods.push(due);
    b.arrears = b.arrears.filter(d=>!same(d));
    output.posted.push(flowId);
    output.transferredMinorUnits = minor(output.transferredMinorUnits+amountMinorUnits);
  }
  const receipt = periodKey+" · "+output.posted.length+" posted, "+output.overdue.length+" overdue";
  if (!output.posted.length && !output.overdue.length) return {output,wordedSummary:receipt};
  return {...publish(input,entityId,b,holdings(input.bp,entityId),receipt,output),output};
}
function runPayday(input) {
  const {entityId,periodKey,scheduleId} = input.args;
  return cycle(input,entityId,periodKey,scheduleId ?? "payday_1_15",input.clockMs);
}
function paydayTick(input) {
  const {entityId,periodKey,data,scheduleId} = input.event;
  if (!input.bp.component(entityId,"financialBook") && data?.calendarEntityId===entityId)
    return {wordedSummary:"No financial book at this location."};
  return cycle(input,entityId,periodKey,data?.scheduleId ?? scheduleId ?? "payday_1_15",data?.dueClockMs ?? input.clockMs);
}

function closeYear(input) {
  const {args:a,bp} = input;
  const b = readBook(bp,a.entityId);
  if (!b.currency) throw Error("Set opening balances before closing a year");
  const h = holdings(bp,a.entityId);
  if (a.sales && a.capitalGainsMinorUnits!==undefined) throw Error("Capital gains counted twice");
  const capitalGainsMinorUnits = a.capitalGainsMinorUnits ?? sum(a.sales ?? [],sale=>sale.proceedsMinorUnits-sale.basisMinorUnits);
  // Difference of rounded cumulative recoveries gives the final year its
  // exact remainder. Neither salvage nor a prior year's expense is deducted twice.
  const depreciationMinorUnits = a.depreciationMinorUnits ?? sum(h.properties,p=>{
    const age = a.year-p.serviceYear;
    if (!p.usefulLifeYears || age<0 || age>=p.usefulLifeYears) return 0;
    const basis = (p.costMinorUnits ?? p.valueMinorUnits)-(p.salvageMinorUnits ?? 0);
    return portion(basis,age+1,p.usefulLifeYears)-portion(basis,age,p.usefulLifeYears);
  });
  const income = b.annualTotals.find(t=>t.year===a.year) ?? {year:a.year,revenueMinorUnits:0,expenseMinorUnits:0};
  const taxableIncomeMinorUnits = Math.max(0,sum([income.revenueMinorUnits,-income.expenseMinorUnits,
    capitalGainsMinorUnits,-depreciationMinorUnits],n=>n));
  const taxLiabilityMinorUnits = portion(taxableIncomeMinorUnits,a.taxRateBps,10000);
  const output = {...income,capitalGainsMinorUnits,depreciationMinorUnits,taxableIncomeMinorUnits,taxLiabilityMinorUnits,
    netWorthMinorUnits:totals(b,h,a.entityId).netWorthMinorUnits};
  b.fiscalYears = [...b.fiscalYears.filter(t=>t.year!==a.year),output];
  return {...publish(input,a.entityId,b,h,a.year+" · Tax due "+display(b,taxLiabilityMinorUnits)),output};
}

function transfer(input) {
  const {args:a,bp} = input;
  const b = readBook(bp,a.entityId);
  const h = holdings(bp,a.entityId);
  if (!(a.whoseOf || a.heldInTrustFor || a.leasedTo || a.releaseTrust || a.endLease)
      || a.heldInTrustFor && a.releaseTrust || a.leasedTo && a.endLease) throw Error("Invalid ownership change");
  const target = !a.assetId ? h : h.properties.find(p=>p.propertyId===a.assetId) ?? h.holdings.find(p=>p.entityId===a.assetId);
  if (!target) throw Error("Unknown holding or property");
  const rights = {whoseOf:a.whoseOf ?? target.whoseOf,heldInTrustFor:a.releaseTrust ? undefined : a.heldInTrustFor ?? target.heldInTrustFor,
    leasedTo:a.endLease ? undefined : a.leasedTo ?? target.leasedTo};
  const replace = t=>t===target ? {...t,...rights} : t;
  const next = {...replace(h),properties:h.properties.map(replace),holdings:h.holdings.map(replace)};
  balanceOpening(b,next,a.entityId);
  const output = {...rights,ownershipDisplay:ownershipDisplay(bp,rights)};
  return {...publish(input,a.entityId,b,next,output.ownershipDisplay,{holdingsChanged:true}),output};
}
`;
