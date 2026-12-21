// CORE §§3.3, 9.1–9.3. Guest arithmetic is integral until the final display.
// The sender is credited and the recipient debited. A payable is credit-normal.
export const books = `
const system = a => a.kind === "clearing" || a.kind === "fx_clearing";
const normal = a => a.kind === "payable" ? -1 : 1;
const institution = a => a.collectiveEntityId ?? a.ownerEntityId;
const trust = a => a.kind === "trust_escrow" || a.heldInTrustForEntityId || a.holdingKind === "trust_beneficiary";
function available(a) {
  return a.status !== "active" || system(a) || a.amountMode==="vague" || ["payable","receivable"].includes(a.kind)
    ? 0 : Math.max(0,safe(a.balanceMinor - (a.holdsMinor ?? 0)));
}
function money(n,a) {
  const s = String(Math.abs(n)).padStart(a.minorUnits+1,"0");
  const formatted = a.minorUnits ? s.slice(0,-a.minorUnits)+"."+s.slice(-a.minorUnits) : s;
  return (n<0 ? "−" : "") + formatted + " " + a.currency;
}
function describe(a) {
  const category=system(a) ? "Reserve" : a.amountMode==="vague" ? "Estimate" : trust(a) ? "Trust" :
    a.collectiveEntityId && a.ownerEntityId!==a.collectiveEntityId ? "Managed" : a.kind==="payable" ? "Debt" : "Asset";
  const positionTags=system(a) ? [category] : ["Customer account",category];
  const balanceLabel=a.amountMode==="vague" ? a.vagueProse+" · "+a.currency : money(a.balanceMinor,a);
  return {...a,positionTags,availableMinor:(a.signatoryThreshold ?? 1)>1 ? 0 : available(a),
    worthMinor:safe(normal(a)*a.balanceMinor),statusLabel:labelFor(a.status),balanceLabel};
}
async function write(a) {
  const next = describe(a);
  await bp.put("accounts",next.accountId,next);
  return next;
}
async function reserve(a,kind="clearing") {
  const accountId = "economy."+kind+":"+a.currency;
  const row = await bp.get("accounts",accountId);
  if (row) {
    if (row.data.kind!==kind || row.data.minorUnits!==a.minorUnits || row.data.currency!==a.currency)
      throw Error("Check the number of decimal places for this currency.");
    return row.data;
  }
  // Contra accounts belong to the ledger. They never acquire personal rights
  // or an estate through the account that happened to open first.
  return write({accountId,kind,ownerEntityId:null,currency:a.currency,minorUnits:a.minorUnits,
    balanceMinor:0,status:"active",label:(kind==="clearing" ? "Reserve · " : "Exchange · ")+a.currency,tags:[]});
}
function active(a) {
  if (a.status!=="active" || system(a)) throw Error("Choose an active customer account.");
  return a;
}
async function grantsFor(actorEntityId) {
  const grants = [];
  let cursor;
  do {
    const page = await bp.authorityGrants(actorEntityId,{cursor});
    grants.push(...page.items);
    cursor=page.nextCursor;
  } while (cursor);
  return grants;
}
function spendingCap(a,grants) {
  let cap = 0;
  for (const g of grants) {
    if (g.kind!=="disburse_up_to" || g.collectiveEntityId!==institution(a) || g.currency && g.currency!==a.currency ||
      g.scopeEntityIds && !g.scopeEntityIds.includes(a.accountId) && !g.scopeEntityIds.includes(institution(a))) continue;
    cap=Math.max(cap,g.capMinorUnits ?? Number.MAX_SAFE_INTEGER);
  }
  return cap;
}
async function checkSigners(a,args) {
  const actors = new Set([args.actorEntityId,...args.signatoryEntityIds ?? []].filter(Boolean));
  if (!actors.size && !a.signatoryThreshold) return;
  let signed = 0;
  for (const actor of actors) {
    const signer=await bp.readEntity(actor);
    if (signer?.kind!=="person" || !signer.aliveOrIntact) throw Error("Choose a living signer.");
    if (actor===institution(a) && !trust(a) || spendingCap(a,await grantsFor(actor))>=args.amountMinor) signed++;
  }
  if (signed<(a.signatoryThreshold ?? 1)) throw Error("More spending authority is needed for this transfer.");
}
function convert(n,source,dest,rate) {
  if (!Number.isFinite(rate) || rate<=0) throw Error("Enter a positive exchange rate.");
  const [mantissa,exp="0"]=String(rate).split("e");
  const [whole,fraction=""]=mantissa.split(".");
  const places=dest.minorUnits-source.minorUnits+Number(exp)-fraction.length;
  const top=BigInt(n)*BigInt(whole+fraction)*10n**BigInt(Math.max(0,places));
  const bottom=10n**BigInt(Math.max(0,-places));
  const amount=safe(Number((top+bottom/2n)/bottom));
  if (!amount) throw Error("The converted payment is smaller than one unit.");
  return amount;
}
async function post(credit,debit,amountMinor,postingId,meta,drift) {
  if (credit.accountId===debit.accountId || credit.currency!==debit.currency || credit.minorUnits!==debit.minorUnits ||
    safe(amountMinor)<=0) throw Error("Choose different accounts with matching currencies and decimal places.");
  await fresh("journal_postings",postingId);
  const adjust = (a,delta) => {
    const balanceMinor=safe(a.balanceMinor+normal(a)*delta);
    const side=normal(a)*(balanceMinor-a.balanceMinor);
    drift[a.currency]=safe((drift[a.currency] ?? 0)+side);
    return {...a,balanceMinor};
  };
  const from=await write(adjust(credit,-amountMinor));
  const to=await write(adjust(debit,amountMinor));
  await bp.put("journal_postings",postingId,{
    postingId,currency:credit.currency,minorUnits:credit.minorUnits,amountMinor,creditAccountId:credit.accountId,
    debitAccountId:debit.accountId,stateSeq:input.asOfStateSeq+1,worldClockMs:input.clockMs,
    memo:meta.memo ?? "Transfer",tags:meta.tags ?? [],fxRate:meta.fxRate,periodKey:meta.periodKey,flowId:meta.flowId,
    amountLabel:money(amountMinor,credit),
  });
  return {from,to};
}
async function transfer(source,dest,args,allowOverdraft=false) {
  const {amountMinor,fxRate}=args;
  if (args.currency && args.currency!==source.currency) throw Error("The payment currency does not match the source.");
  if (source.status!=="active" || dest.status!=="active") throw Error("This account cannot make or receive payments.");
  if (!system(source) && source.kind!=="payable" && !allowOverdraft && amountMinor>source.balanceMinor-(source.holdsMinor ?? 0))
    throw Error("There is not enough available money.");
  if (source.amountMode==="vague" || dest.amountMode==="vague") throw Error("Count the estimated balance before using this account.");
  const id=args.postingId ?? key("payment");
  const drift=Object.create(null);
  const postingIds=[id];
  let receivedMinor=amountMinor;
  if (source.currency!==dest.currency) receivedMinor=convert(amountMinor,source,dest,fxRate);
  if (dest.kind==="payable" && receivedMinor>dest.balanceMinor) throw Error("This payment exceeds the debt.");
  if (source.currency===dest.currency) {
    if (fxRate!=null && fxRate!==1) throw Error("An exchange rate only applies between currencies.");
    await post(source,dest,amountMinor,id,args,drift);
  } else {
    const sold=await reserve(source,"fx_clearing"),bought=await reserve(dest,"fx_clearing");
    await post(source,sold,amountMinor,id,args,drift);
    postingIds.push(id+":exchange");
    await post(bought,dest,receivedMinor,postingIds[1],args,drift);
  }
  const centDrift=Object.values(drift).reduce((sum,n)=>sum+Math.abs(n),0);
  return {centDrift:drift,output:{postingIds,amountMinor,receivedMinor,centDrift,driftByCurrency:drift},
    wordedSummary:(args.memo ?? "Transferred")+" · "+money(amountMinor,source)+
      (source.currency!==dest.currency ? " → "+money(receivedMinor,dest) : "")};
}
async function createAccount(args) {
  args={...args,kind:args.kind.replace(" ","_")};
  const accountId=args.accountId ?? key("account");
  await fresh("accounts",accountId);
  if (system(args) || accountId.startsWith("economy.")) throw Error("The ledger manages reserve accounts.");
  const owner=await bp.readEntity(args.ownerEntityId);
  if (!owner || !["person","collective"].includes(owner.kind)) throw Error("Choose an account owner.");
  if (args.collectiveEntityId && (await bp.readEntity(args.collectiveEntityId))?.kind!=="collective")
    throw Error("Choose a group for this account.");
  const balance=args.balanceMinor ?? 0;
  if (args.tags?.some(tag=>["Reserve","Estimate","Trust","Managed","Debt","Asset","Customer account"].includes(tag)))
    throw Error("Choose tags distinct from the account categories.");
  if (args.amountMode==="vague") {
    if (!args.vagueBand || !args.vagueProse || args.balanceMinor!=null || args.holdsMinor)
      throw Error("Describe the estimate and its size without entering an exact balance.");
  } else if (args.vagueBand || args.vagueProse) throw Error("Choose an estimated balance to describe an amount.");
  if (args.kind==="payable" && balance<0) throw Error("Enter the outstanding debt as a positive amount.");
  if ((args.holdsMinor ?? 0)>Math.max(0,balance)) throw Error("A hold cannot exceed the balance.");
  const account={amountMode:"exact",...args,accountId,status:args.status ?? "active",balanceMinor:0,tags:args.tags ?? [],
    ...(owner.kind==="collective" && !args.collectiveEntityId && {collectiveEntityId:owner.entityId})};
  return opening(account,balance,"Opening balance · "+args.label,"Opened ");
}
async function calibrateVagueToExact({accountId,balanceMinor,memo}) {
  const a=active(await find("accounts",accountId));
  if (a.amountMode!=="vague" || a.kind==="payable" && balanceMinor<0) throw Error("Check the estimate and amount.");
  return opening({...a,amountMode:"exact"},balanceMinor,memo ?? "Counted balance · "+a.label,"Counted ");
}
async function opening(account,balance,memo,action) {
  const offset=await reserve(account);
  const drift=Object.create(null);
  let output;
  if (balance) {
    const credit=balance*normal(account)<0;
    const pair=await post(credit ? account : offset,credit ? offset : account,Math.abs(balance),
      key("opening"),{memo},drift);
    output=credit ? pair.from : pair.to;
  } else output=await write(account);
  return {output,centDrift:drift,wordedSummary:action+account.label+" · "+output.balanceLabel};
}
async function postTransfer(args) {
  const source=active(await find("accounts",args.sourceAccountId));
  const dest=active(await find("accounts",args.destAccountId));
  await checkSigners(source,args);
  return transfer(source,dest,args);
}
async function recordIncomeOrExpense(args) {
  const a=active(await find("accounts",args.accountId)), offset=await reserve(a);
  const income=args.direction==="income";
  if (!income) await checkSigners(a,args);
  return transfer(income ? offset : a,income ? a : offset,{...args,memo:args.memo ?? labelFor(args.direction)});
}
async function upsertRecurringFlow(args) {
  const flowId=args.flowId ?? key("flow");
  const old=(await bp.get("recurring_flows",flowId))?.data;
  const source=await find("accounts",args.sourceAccountId),dest=await find("accounts",args.destAccountId);
  if (source.accountId===dest.accountId || system(source) || system(dest) ||
    institution(source)!==args.payerEntityId || institution(dest)!==args.payeeEntityId ||
    source.currency!==args.currency || dest.currency!==args.currency || source.minorUnits!==dest.minorUnits)
    throw Error("Check the payer, recipient and currency of both accounts.");
  const status=args.status ?? old?.status ?? "active";
  const data={paidMinor:0,arrearsMinor:0,...old,...args,flowId,status,statusLabel:labelFor(status)};
  return save("recurring_flows",flowId,data,"Scheduled "+data.label);
}
async function upsertHolding(args) {
  const holdingId=args.holdingId ?? key("holding");
  const old=(await bp.get("holdings",holdingId))?.data;
  const status=args.status ?? old?.status ?? "active";
  const h={...old,...args,holdingKind:args.holdingKind.replace(" ","_"),holdingId,status,statusLabel:labelFor(status)};
  const share=Number((BigInt(h.valuationMinor)*BigInt(h.shareBps ?? 10000)+5000n)/10000n);
  h.worthMinor=status==="disposed" ? 0 : h.holdingKind==="debt_note" ? -share : share;
  h.positionTags=[trust(h) ? "Trust" : "Owned"];
  return save("holdings",holdingId,h,"Recorded "+h.assetLabel);
}
async function settleFlows(event) {
  const scheduleId=event.data?.scheduleId ?? event.scheduleId ?? "payday_1_15";
  const periodKey=event.periodKey;
  const filters={ownerEntityId:event.entityId,statusKey:"active",parentRecordId:scheduleId};
  let settled=0,shortfalls=0;
  const drift=Object.create(null);
  for await (const f of rows("recurring_flows",filters)) {
    if (f.lastPeriodKey===periodKey) continue;
    const source=await find("accounts",f.sourceAccountId),dest=await find("accounts",f.destAccountId);
    if (source.status!=="active" || dest.status!=="active" || source.amountMode==="vague" || dest.amountMode==="vague") continue;
    const policy=f.shortfallPolicy ?? "arrears";
    const due=safe(f.amountMinor+f.arrearsMinor);
    let amountMinor=due;
    if (due>available(source) && policy!=="overdraft") {
      if (policy==="block") throw Error("A scheduled payment needs funds.");
      amountMinor=policy==="partial" ? available(source) : 0;
      shortfalls++;
    }
    if (amountMinor) {
      const result=await transfer(source,dest,{...f,amountMinor,memo:f.label,periodKey,
        postingId:"flow:"+JSON.stringify([f.flowId,scheduleId,periodKey])},policy==="overdraft");
      drift[f.currency]=safe((drift[f.currency] ?? 0)+result.centDrift[f.currency]);
      settled++;
    }
    await bp.put("recurring_flows",f.flowId,{...f,lastPeriodKey:periodKey,paidMinor:safe(f.paidMinor+amountMinor),
      arrearsMinor:policy==="forgive" ? 0 : due-amountMinor});
  }
  return {output:{settled,shortfalls,periodKey},centDrift:drift,wordedSummary:"Scheduled payments made · "+settled};
}
async function reviewEstate(id) {
  let frozen=0,claims=0;
  for await (const a of rows("accounts",{ownerEntityId:id})) {
    if (a.status==="closed" || a.collectiveEntityId || system(a)) continue;
    await write({...a,status:trust(a) ? a.status : "frozen_estate",successionRequired:true});
    if (!trust(a)) frozen++;
  }
  for await (const h of rows("holdings",{ownerEntityId:id})) {
    if (h.status==="disposed") continue;
    await bp.put("holdings",h.holdingId,{...h,status:"estate_review",statusLabel:"Estate review",successionRequired:true});
  }
  for (const field of ["ownerEntityId","targetEntityId"]) {
    for await (const f of rows("recurring_flows",{[field]:id,statusKey:"active"})) {
      const claim=f.payerEntityId===id && ["rent","dues","lease","loan_payment"].includes(f.flowKind);
      const status=claim ? "estate_claim" : "suspended";
      if (claim) claims++;
      await bp.put("recurring_flows",f.flowId,{...f,status,statusLabel:labelFor(status)});
    }
  }
  return {output:{frozen,claims},wordedSummary:"Reviewed personal accounts and scheduled payments for succession."};
}
async function actorEconomySummary({actorEntityId,lens="legal_omniscient"}) {
  const actor=await bp.readEntity(actorEntityId);
  if (!actor) throw Error("Choose an account holder.");
  const grants=actor.aliveOrIntact ? await grantsFor(actorEntityId) : [];
  const spend=new Map(),worth=new Map(),counted=new Set();
  function add(totals,currency,field,n) {
    const b=totals.get(currency) ?? {currency,personalMinor:0,institutionalMinor:0,trustMinor:0,amountMinor:0};
    b[field]=safe(b[field]+n);
    b.amountMinor=safe(b.personalMinor+(actor.kind==="collective" ? b.institutionalMinor : 0));
    if (totals===spend) b.amountMinor=safe(b.personalMinor+b.institutionalMinor+b.trustMinor);
    totals.set(currency,b);
  }
  function include(a) {
    if (system(a) || a.amountMode==="vague" || counted.has(a.accountId) || a.status==="closed" ||
      lens==="presumed_self" && trust(a) && !a.trustRevealed) return;
    counted.add(a.accountId);
    const own=institution(a)===actorEntityId;
    const field=trust(a) ? "trustMinor" : a.collectiveEntityId || !own ? "institutionalMinor" : "personalMinor";
    const cap=own && !trust(a) ? Number.MAX_SAFE_INTEGER : spendingCap(a,grants);
    if (!own && !cap) return;
    if (own || lens==="legal_omniscient") add(worth,a.currency,field,normal(a)*a.balanceMinor);
    add(spend,a.currency,field,(a.signatoryThreshold ?? 1)>1 ? 0 : Math.min(available(a),cap));
  }
  for await (const a of rows("accounts",{ownerEntityId:actorEntityId})) include(a);
  const groups=[...new Set([actorEntityId,...grants.filter(g=>g.kind==="disburse_up_to").map(g=>g.collectiveEntityId)])];
  for (let i=0;i<groups.length;i+=50) {
    const ids=groups.slice(i,i+50);
    for await (const a of rows("accounts",{targetEntityId:ids})) include(a);
    if (ids.some(id=>id!==actorEntityId))
      for await (const a of rows("accounts",{ownerEntityId:ids})) include(a);
  }
  for await (const h of rows("holdings",{ownerEntityId:actorEntityId})) {
    if (h.status==="disposed" || lens==="presumed_self" && trust(h) && !h.trustRevealed) continue;
    add(worth,h.currency,trust(h) ? "trustMinor" : actor.kind==="collective" ? "institutionalMinor" : "personalMinor",h.worthMinor);
  }
  return {output:{actorEntityId,lens,spendableNowByCurrency:[...spend.values()],legalNetWorthByCurrency:[...worth.values()]},
    wordedSummary:"Reviewed spending power and ownership by currency."};
}
`;
