// CORE §§3.3, 9.1–9.3, 15.6.6. Guest arithmetic is integral until the final display.
// The sender is credited and the recipient debited. A payable is credit-normal.
export const books = `
async function recordExtractedReceipt() {
  const data=event.data;
  if (data?.archetype!=="ReceiptLedger") return {};
  const {sourceArtifactId,participants,title,payload,transcript,clockMs,turnSeq,beatIndex}=data;
  const visible=participants?.visibleToEntityIds;
  if (!Array.isArray(visible) || !visible.length) return {};
  const text=value=>typeof value==="string" && value.trim() ? value : undefined;
  if (!text(sourceArtifactId) || visible.some(id=>!text(id))) throw Error("Check the receipt and its witnesses.");
  const summary=text(payload?.summary) ?? text(transcript) ?? text(payload?.memo) ?? text(title);
  if (!summary) throw Error("The receipt needs a description.");
  const facts={sourceArtifactId,title,summary,clockMs,turnSeq,beatIndex,accountId:text(payload?.accountId),
    currency:text(payload?.currency),amountMinor:payload?.amountMinor == null ? undefined : safe(payload.amountMinor)};
  const readers=[...new Set(visible)];
  let copies=0;
  for (let i=0;i<readers.length;i+=50) {
    const owners=readers.slice(i,i+50);
    const ids=owners.map(id=>JSON.stringify(["receipt",sourceArtifactId,id]));
    const existing=new Set();
    for await (const item of rows("receipt_evidence",{recordId:ids})) existing.add(item.receiptId);
    for (const [index,ownerEntityId] of owners.entries()) {
      const receiptId=ids[index];
      if (existing.has(receiptId)) continue;
      await bp.put("receipt_evidence",receiptId,{...facts,receiptId,ownerEntityId,visibleToEntityIds:[ownerEntityId]});
      copies++;
    }
  }
  return {output:{sourceArtifactId,copies},wordedSummary:"Receipt copies recorded · "+copies};
}
const system = a => a.kind === "clearing" || a.kind === "fx_clearing";
const normal = a => a.kind === "payable" ? -1 : 1;
const institution = a => a.collectiveEntityId ?? a.ownerEntityId;
const trust = a => a.kind === "trust_escrow" || a.heldInTrustForEntityId || a.holdingKind === "trust_beneficiary";
const estate = a => a.status==="estate_frozen" || a.status==="frozen_estate";
const dayMs = 86400000;
const dayOf = clock => Math.floor(clock/dayMs);
const unlimited = Number.MAX_SAFE_INTEGER;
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
  if (a.status==="frozen_estate") a={...a,status:"estate_frozen"};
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
  const grants=[];
  for await (const grant of officeGrants(actorEntityId)) grants.push(grant);
  return grants;
}
function officeCap(a,grants) {
  let cap=0;
  for (const g of grants) {
    if (g.currency && g.currency!==a.currency) continue;
    const group=g.collectiveEntityId===institution(a);
    const scoped=g.scopeEntityIds?.some(id=>id===a.accountId || id===institution(a));
    if (estate(a) ? g.kind!=="executor" || !(scoped ?? group)
                  : !grantsPower(g,"treasury_spend") || !group || scoped===false) continue;
    cap=Math.max(cap,g.capMinorUnits ?? unlimited);
  }
  return cap;
}
function access(a,id) {
  return (a.accessGrants ?? []).filter(g=>g.actorEntityId===id && ["trustee","signatory","legal_owner"].includes(g.kind));
}
function directOwner(a,id) {
  return !a.collectiveEntityId && !trust(a) && a.ownerEntityId===id;
}
// The day tags select at most two days of outgoing entries for this account.
// Account ceilings roll over 24 hours. Individual grants reset at midnight.
async function spendingRoom(a) {
  const day=dayOf(input.clockMs), spent=new Map();
  let rolling=0;
  const capped=a.rollingDailyCapMinorUnits!=null;
  if (capped || a.accessGrants?.some(g=>g.dailyCapMinorUnits!=null)) {
    for (const d of capped ? [day-1,day] : [day]) {
      for await (const p of rows("journal_postings",{parentRecordId:a.accountId,tags:"spent:"+d})) {
        if (p.worldClockMs<=input.clockMs-dayMs || p.worldClockMs>input.clockMs) continue;
        rolling=safe(rolling+p.amountMinor);
        if (d===day) for (const id of p.signatoryEntityIds ?? []) spent.set(id,safe((spent.get(id) ?? 0)+p.amountMinor));
      }
    }
  }
  return {limit:capped ? Math.max(0,a.rollingDailyCapMinorUnits-rolling) : unlimited,spent};
}
function directCap(a,id,room) {
  if (estate(a)) return 0;
  const grants=access(a,id);
  if (!grants.length) return directOwner(a,id) ? unlimited : 0;
  return grants.reduce((cap,g)=>Math.max(cap,Math.min(g.perTxCapMinorUnits ?? unlimited,
    (g.dailyCapMinorUnits ?? unlimited)-(room.spent.get(id) ?? 0))),0);
}
async function checkSigners(a,args,room,scheduled=false) {
  if (args.amountMinor>room.limit) throw Error(input.callerVerb==="record_card_spend" ?
    "The card was declined." : "This payment exceeds the account’s daily limit.");
  if (args.cardAuthorizationId!=null) {
    if (input.callerBlueprintId!=="economy-modern-banking" || !["authorizeCardPayment","record_card_spend"].includes(input.callerVerb) || a.status!=="active")
      throw Error("Authorize this payment through the card first.");
    return [];
  }
  if (scheduled && a.status==="active") return [];
  const actors=new Set([args.actorEntityId,...args.signatoryEntityIds ?? []].filter(Boolean));
  if (!actors.size && !a.signatoryThreshold && !a.collectiveEntityId && !trust(a) && !estate(a) && !a.accessGrants?.length) {
    // A stored owner can be a collective even without a management field.
    if ((await bp.readEntity(a.ownerEntityId))?.kind==="person") return [];
  }
  const signed=[];
  for (const actor of actors) {
    const signer=await bp.readEntity(actor);
    if (signer?.kind!=="person" || !signer.aliveOrIntact) throw Error("Choose a living signer.");
    if (directCap(a,actor,room)>=args.amountMinor || officeCap(a,await grantsFor(actor))>=args.amountMinor)
      signed.push(actor);
  }
  if (signed.length<(a.signatoryThreshold ?? 1)) throw Error("More spending authority is needed for this transfer.");
  return signed;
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
    memo:meta.memo ?? "Transfer",tags:[...new Set([...(meta.tags ?? []),
      ...(!system(credit) && meta.signatoryEntityIds ? ["spent:"+dayOf(input.clockMs)] : [])])],
    fxRate:meta.fxRate,periodKey:meta.periodKey,flowId:meta.flowId,amendsPostingId:meta.amendsPostingId,
    cardAuthorizationId:meta.cardAuthorizationId,signatoryEntityIds:meta.signatoryEntityIds,
    amountLabel:money(amountMinor,credit),
  });
  return {from,to};
}
async function transfer(source,dest,args,allowOverdraft=false,scheduled=false) {
  const {amountMinor,fxRate}=args;
  if (args.currency && args.currency!==source.currency) throw Error("The payment currency does not match the source.");
  if (source.status!=="active" && !estate(source) || dest.status!=="active") throw Error("This account cannot make or receive payments.");
  if (args.tags?.some(tag=>tag.startsWith("spent:"))) throw Error("Choose a different payment tag.");
  if (!system(source)) args={...args,signatoryEntityIds:await checkSigners(source,args,await spendingRoom(source),scheduled)};
  if (!system(source) && source.kind!=="payable" && !allowOverdraft && amountMinor>source.balanceMinor-(source.holdsMinor ?? 0))
    throw Error(input.callerVerb==="record_card_spend" ? "The card was declined." : "There is not enough available money.");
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
const generatedInterest = tag => tag.startsWith("trust_beneficiary:") || tag.startsWith("interest:");
async function accountTags(a) {
  const tags=new Set((a.tags ?? []).filter(tag=>!generatedInterest(tag)));
  if (a.collectiveEntityId!=null && (await bp.readEntity(a.collectiveEntityId))?.kind!=="collective")
    throw Error("Choose a group for this account.");
  const parties=new Set();
  if (a.heldInTrustForEntityId!=null) {
    parties.add(a.heldInTrustForEntityId);
    tags.add("trust_beneficiary:"+a.heldInTrustForEntityId);
  }
  if (a.presumedHolderEntityId!=null) {
    parties.add(a.presumedHolderEntityId);
    tags.add("interest:"+a.presumedHolderEntityId);
  }
  for (const g of a.accessGrants ?? []) {
    parties.add(g.actorEntityId);
    if (g.kind!=="bearer_access" && g.kind!=="view_only") tags.add("interest:"+g.actorEntityId);
  }
  for (const id of parties) if (id!==a.collectiveEntityId && !await bp.readEntity(id))
    throw Error("Choose an existing person or group for this account.");
  return [...tags];
}
async function createAccount(args) {
  args={...args,kind:args.kind.replace(" ","_")};
  const accountId=args.accountId ?? key("account");
  await fresh("accounts",accountId);
  if (system(args) || accountId.startsWith("economy.")) throw Error("The ledger manages reserve accounts.");
  const owner=await bp.readEntity(args.ownerEntityId);
  if (!owner || !["person","collective"].includes(owner.kind)) throw Error("Choose an account owner.");
  const balance=args.balanceMinor ?? 0;
  if (args.tags?.some(tag=>generatedInterest(tag) || ["Reserve","Estimate","Trust","Managed","Debt","Asset","Customer account"].includes(tag)))
    throw Error("Choose tags distinct from the account categories.");
  if (args.amountMode==="vague") {
    if (!args.vagueBand || !args.vagueProse || args.balanceMinor!=null || args.holdsMinor)
      throw Error("Describe the estimate and its size without entering an exact balance.");
  } else if (args.vagueBand || args.vagueProse) throw Error("Choose an estimated balance to describe an amount.");
  if (args.kind==="payable" && balance<0) throw Error("Enter the outstanding debt as a positive amount.");
  if ((args.holdsMinor ?? 0)>Math.max(0,balance)) throw Error("A hold cannot exceed the balance.");
  const account={amountMode:"exact",...args,accountId,status:args.status ?? "active",balanceMinor:0,tags:await accountTags(args),
    ...(owner.kind==="collective" && !args.collectiveEntityId && {collectiveEntityId:owner.entityId})};
  return opening(account,balance,"Opening balance · "+args.label,"Opened ");
}
async function update_account({accountId,...changes}) {
  const a=await find("accounts",accountId);
  if (system(a) || accountId.startsWith("economy.")) throw Error("The ledger manages reserve accounts.");
  if (!Object.keys(changes).length) throw Error("Choose at least one account detail to update.");
  if (system(changes)) throw Error("A customer account cannot become a ledger reserve.");
  const nextKind=(changes.kind ?? a.kind).replace(" ","_");
  if ((nextKind==="payable")!==(a.kind==="payable") && a.balanceMinor!==0)
    throw Error("Bring the account balance to zero before changing an account between a payable debt and an asset account.");
  if (changes.status==="closed" && (a.balanceMinor!==0 || (a.holdsMinor ?? 0)!==0))
    throw Error("Bring the account balance and holds to zero before closing this account.");
  const next={...a,...changes,kind:nextKind};
  next.tags=await accountTags(next);
  const output=await write(next);
  return {output,wordedSummary:"Updated "+output.label+" · "+output.statusLabel};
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
async function paymentSource(id) {
  const a=await find("accounts",id);
  return estate(a) && !system(a) ? a : active(a);
}
async function postTransfer(args,exchange=false) {
  const source=await paymentSource(args.sourceAccountId);
  const dest=active(await find("accounts",args.destAccountId));
  if (exchange && source.currency===dest.currency) throw Error("Choose two different currencies.");
  return transfer(source,dest,args);
}
const fx_exchange=args=>postTransfer(args,true);
async function recordIncomeOrExpense(args) {
  const a=await paymentSource(args.accountId),offset=await reserve(a);
  const income=args.direction==="income";
  return transfer(income ? offset : a,income ? a : offset,{...args,memo:args.memo ?? labelFor(args.direction)});
}
function groupReceipt(accounts,drift,label) {
  const centDrift=Object.values(drift).reduce((n,v)=>safe(n+Math.abs(v)),0);
  return {output:{accounts,centDrift,driftByCurrency:drift},centDrift:drift,wordedSummary:label+" · "+accounts.length};
}
async function set_opening_baseline({accounts}) {
  const drift=Object.create(null),opened=[];
  for (const spec of accounts) {
    const entry=await createAccount(spec);
    drift[spec.currency]=safe((drift[spec.currency] ?? 0)+(entry.centDrift[spec.currency] ?? 0));
    opened.push(entry.output);
  }
  return groupReceipt(opened,drift,"Opened accounts");
}
async function reconcile_account_group(args) {
  const drift=Object.create(null),accounts=[],seen=new Set();
  for (const {accountId,balanceMinor} of args.accounts) {
    if (seen.has(accountId)) throw Error("Enter each account only once.");
    seen.add(accountId);
    const a=active(await find("accounts",accountId));
    if (a.amountMode==="vague" || a.kind==="payable" && balanceMinor<0 || a.holdsMinor && balanceMinor<a.holdsMinor)
      throw Error("Check the counted balance, debt and holds.");
    const delta=safe((balanceMinor-a.balanceMinor)*normal(a));
    drift[a.currency] ??= 0;
    if (!delta) { accounts.push(a); continue; }
    const offset=await reserve(a),amountMinor=Math.abs(delta);
    const result=await transfer(delta<0 ? a : offset,delta<0 ? offset : a,{...args,amountMinor});
    drift[a.currency]=safe(drift[a.currency]+result.centDrift[a.currency]);
    accounts.push(await find("accounts",accountId));
  }
  return groupReceipt(accounts,drift,"Reconciled accounts");
}
async function amend_prior_ledger(args) {
  const old=await find("journal_postings",args.postingId);
  const credit=await find("accounts",old.creditAccountId),debit=await find("accounts",old.debitAccountId);
  if (credit.kind==="fx_clearing" || debit.kind==="fx_clearing")
    throw Error("Correct both sides of an exchange together through the currency reserves.");
  const delta=safe(args.amountMinor-old.amountMinor);
  if (!delta) throw Error("Enter a different amount for this correction.");
  return transfer(delta>0 ? credit : debit,delta>0 ? debit : credit,{...args,amountMinor:Math.abs(delta),
    amendsPostingId:old.postingId,postingId:"amend:"+JSON.stringify(old.postingId)});
}
async function upsertRecurringFlow({actorEntityId,signatoryEntityIds,...args}) {
  const flowId=args.flowId ?? key("flow");
  const old=(await bp.get("recurring_flows",flowId))?.data;
  // A dependent pack may stop an existing payroll payment, never rewrite its terms.
  if (input.callerBlueprintId && input.callerBlueprintId!=="economy-core") {
    if (input.callerBlueprintId!=="economy-modern-banking" || input.callerVerb!=="retire_payroll_profile" ||
        !old || args.status!=="closed" || Object.keys(args).some(k=>k!=="status" && args[k]!==old[k]))
      throw Error("Payroll can only stop its existing scheduled payment.");
    // A frozen split account or a change of management must not prevent cancellation.
    return save("recurring_flows",flowId,{...old,status:"closed",statusLabel:"Closed"},"Stopped scheduled payment · "+old.label);
  }
  const start=args.startAtClockMs===null ? undefined : (args.startAtClockMs ?? old?.startAtClockMs);
  const end=args.endAtClockMs===null ? undefined : (args.endAtClockMs ?? old?.endAtClockMs);
  if (start!=null && end!=null && end<=start) throw Error("Choose an end date after the start date.");
  const source=await find("accounts",args.sourceAccountId),dest=await find("accounts",args.destAccountId);
  if (source.accountId===dest.accountId || system(source) || system(dest) ||
    institution(source)!==args.payerEntityId || institution(dest)!==args.payeeEntityId ||
    source.currency!==args.currency || dest.currency!==args.currency || source.minorUnits!==dest.minorUnits)
    throw Error("Check the payer, recipient and currency of both accounts.");
  const status=args.status ?? old?.status ?? "active";
  if (old?.paidAhead && (old.amountMinor!==args.amountMinor || old.sourceAccountId!==args.sourceAccountId ||
    old.destAccountId!==args.destAccountId || old.scheduleId!==args.scheduleId || old.cadence!==(args.cadence ?? old.cadence)))
    throw Error("The next installment has already been paid. Wait for its due date before changing the schedule.");
  const data={paidMinor:0,arrearsMinor:0,cadence:"recurring",...old,...args,flowId,status,minorUnits:source.minorUnits,
    statusLabel:status==="active" && old?.paidAhead ? "Paid ahead" : labelFor(status)};
  if (args.startAtClockMs===null) delete data.startAtClockMs;
  if (args.endAtClockMs===null) delete data.endAtClockMs;
  if (old && (status==="disputed" || old.status==="disputed")) {
    data.daysLate=old.daysLate;
    data.lateFeeMinorUnits=old.lateFeeMinorUnits;
    if (old.status==="disputed" && status!=="disputed") data.lastAccruedClockMs=Math.floor(input.clockMs);
  }
  for (const group of [data.shares,data.splits]) {
    if (!group?.length) continue;
    if (group.reduce((n,v)=>n+v.shareBps,0)>10000 || new Set(group.map(v=>v.entityId ?? v.destAccountId)).size!==group.length)
      throw Error("Assign each share once and keep the total within the full amount.");
  }
  for (const share of data.shares ?? []) if (!await bp.readEntity(share.entityId)) throw Error("Choose an existing participant.");
  for (const part of data.splits ?? []) {
    const linked=active(await find("accounts",part.destAccountId));
    if ([source.accountId,dest.accountId].includes(linked.accountId) || linked.currency!==source.currency ||
      linked.minorUnits!==source.minorUnits) throw Error("Choose a different account in the payment currency for each split.");
  }
  if (status==="active") await checkSigners(active(source),{actorEntityId,signatoryEntityIds,amountMinor:data.amountMinor},await spendingRoom(source));
  return save("recurring_flows",flowId,data,"Scheduled "+data.label);
}
async function upsertHolding(args) {
  const holdingId=args.holdingId ?? key("holding");
  const old=(await bp.get("holdings",holdingId))?.data;
  const status=args.status ?? old?.status ?? "active";
  const reserveAccount=await bp.get("accounts","economy.clearing:"+args.currency);
  const h={...old,...args,minorUnits:reserveAccount?.data.minorUnits,holdingKind:args.holdingKind.replace(" ","_"),holdingId,status,statusLabel:labelFor(status)};
  if (h.shareBps!=null && h.percentBps!=null && h.shareBps!==h.percentBps)
    throw Error("Choose one consistent share of the property.");
  const share=Number((BigInt(h.valuationMinor)*BigInt(h.percentBps ?? h.shareBps ?? 10000)+5000n)/10000n);
  const tags=new Set();
  if (h.heldInTrustForEntityId) tags.add("trust_beneficiary:"+h.heldInTrustForEntityId);
  for (const id of [h.whoseOf?.legalEntityId,h.whoseOf?.presumedEntityId]) if (id) tags.add("interest:"+id);
  h.tags=[...tags];
  h.worthMinor=status==="disposed" ? 0 : h.holdingKind==="debt_note" ? -share : share;
  h.positionTags=[trust(h) ? "Trust" : "Owned"];
  return save("holdings",holdingId,h,"Recorded "+h.assetLabel);
}
// One row pays one obligation. A prepaid installment is consumed at its
// actual calendar boundary, so the next automatic cycle cannot charge twice.
async function payFlow({flowId,...signers}) {
  const f=await find("recurring_flows",flowId);
  if (f.status!=="active" || f.paidAhead) throw Error("Choose an unpaid, active bill.");
  if (!f.arrearsMinor && f.endAtClockMs!=null && input.clockMs>=f.endAtClockMs)
    throw Error("This scheduled payment has ended.");
  const source=active(await find("accounts",f.sourceAccountId)),dest=active(await find("accounts",f.destAccountId));
  const amount=f.arrearsMinor || f.amountMinor;
  await checkSigners(source,{...signers,amountMinor:amount},await spendingRoom(source));
  const drift=Object.create(null);
  const periodKey="manual:"+String(input.asOfStateSeq+1);
  await payParts(f,amount,source,dest,signers,periodKey,JSON.stringify([flowId,periodKey]),drift,false);
  const status=f.cadence==="one_off" ? "closed" : "active";
  const paidAhead=status==="active" && !f.arrearsMinor;
  const output={...f,paidMinor:safe(f.paidMinor+amount),arrearsMinor:0,daysLate:0,paidAhead,status,
    statusLabel:paidAhead ? "Paid ahead" : labelFor(status),lastAccruedClockMs:Math.floor(input.clockMs)};
  await bp.put("recurring_flows",flowId,output);
  return {output,centDrift:drift,wordedSummary:"Paid "+f.label+" · "+money(amount,source)};
}
async function run_payday_cycle({payerEntityId,periodKey,scheduleId,...signers}) {
  return settleFlows({entityId:payerEntityId,periodKey,scheduleId},signers);
}
async function payParts(f,amountMinor,source,dest,signers,periodKey,periodId,drift,overdraft) {
  let remaining=amountMinor,index=0;
  const payments=[];
  for (const split of f.splits ?? []) {
    const part=Number(BigInt(amountMinor)*BigInt(split.shareBps)/10000n);
    if (part) payments.push([active(await find("accounts",split.destAccountId)),part]);
    remaining-=part;
  }
  if (remaining) payments.push([dest,remaining]);
  for (const [target,part] of payments) {
    if (index) source=await find("accounts",f.sourceAccountId);
    const result=await transfer(source,target,{...signers,flowId:f.flowId,amountMinor:part,currency:f.currency,memo:f.label,
      periodKey,postingId:"flow:"+periodId+(index ? ":"+index : "")},overdraft,!signers);
    drift[f.currency]=safe((drift[f.currency] ?? 0)+result.centDrift[f.currency]);
    index++;
  }
}
async function settleFlows(event,signers) {
  const scheduleId=event.data?.scheduleId ?? event.scheduleId ?? "payday_1_15";
  const periodKey=event.periodKey,now=Math.floor(event.data?.dueClockMs ?? input.clockMs);
  const filters={ownerEntityId:event.entityId,statusKey:"active",parentRecordId:scheduleId};
  let settled=0,shortfalls=0;
  const drift=Object.create(null);
  for await (const f of rows("recurring_flows",filters)) {
    // CORE §16.7. Use the crossed payday, even when a skip ends much later.
    if (f.status!=="active" || f.startAtClockMs!=null && now<f.startAtClockMs) continue;
    if (f.endAtClockMs!=null && now>=f.endAtClockMs) {
      if (!f.arrearsMinor) await bp.put("recurring_flows",f.flowId,{...f,status:"closed",statusLabel:"Closed"});
      continue;
    }
    if (f.lastPeriodKey===periodKey || f.dueAtClockMs!=null && now<f.dueAtClockMs) continue;
    const periodId=JSON.stringify([f.flowId,scheduleId,periodKey]);
    if (await bp.get("flow_periods",periodId)) continue;
    let source=await find("accounts",f.sourceAccountId);
    const dest=await find("accounts",f.destAccountId);
    if (source.status!=="active" || dest.status!=="active" || source.amountMode==="vague" || dest.amountMode==="vague") continue;
    const policy=f.shortfallPolicy ?? "arrears";
    const once=f.cadence==="one_off",due=safe((f.paidAhead || once && f.lastPeriodKey ? 0 : f.amountMinor)+f.arrearsMinor);
    let amountMinor=due;
    if (due>available(source) && policy!=="overdraft") {
      if (policy==="block") throw Error("A scheduled payment needs funds.");
      amountMinor=policy==="partial" ? available(source) : 0;
      shortfalls++;
    }
    if (signers && due) await checkSigners(source,{...signers,amountMinor:amountMinor || due},await spendingRoom(source));
    if (amountMinor) {
      await payParts(f,amountMinor,source,dest,signers,periodKey,periodId,drift,policy==="overdraft");
      settled++;
    }
    const unpaid=policy==="forgive" ? 0 : due-amountMinor;
    const since=f.lastAccruedClockMs ?? f.dueAtClockMs ?? now;
    const daysLate=unpaid ? safe((f.daysLate ?? 0)+Math.max(0,Math.floor((now-since)/dayMs))) : 0;
    const arrearsMinor=unpaid ? safe(unpaid+(f.lateFeeMinorUnits ?? 0)) : 0;
    const status=once && !arrearsMinor ? "closed" : "active";
    await bp.put("recurring_flows",f.flowId,{...f,paidAhead:false,lastPeriodKey:periodKey,paidMinor:safe(f.paidMinor+amountMinor),
      status,statusLabel:labelFor(status),arrearsMinor,daysLate,lastAccruedClockMs:now});
    // A missed or forgiven bill has no cash posting. Remember it too so an
    // older manual cycle cannot double the arrears after another tick.
    await bp.put("flow_periods",periodId,{flowId:f.flowId,scheduleId,periodKey,amountMinor,arrearsMinor});
  }
  const centDrift=Object.values(drift).reduce((n,v)=>safe(n+Math.abs(v)),0);
  const salienceSignals=shortfalls ? await pressureFor(event.entityId) : [];
  return {output:{settled,shortfalls,periodKey,centDrift,driftByCurrency:drift},centDrift:drift,salienceSignals,
    wordedSummary:"Scheduled payments made · "+settled};
}
async function reviewEstate(id) {
  let frozen=0,claims=0;
  for await (const a of rows("accounts",{ownerEntityId:id})) {
    if (a.status==="closed" || a.collectiveEntityId || system(a)) continue;
    await write({...a,status:"estate_frozen",successionRequired:true});
    frozen++;
  }
  for await (const h of rows("holdings",{ownerEntityId:id})) {
    if (h.status==="disposed") continue;
    await bp.put("holdings",h.holdingId,{...h,status:"estate_review",statusLabel:"Estate review",successionRequired:true});
  }
  for (const field of ["ownerEntityId","targetEntityId"]) {
    for await (const f of rows("recurring_flows",{[field]:id,statusKey:"active"})) {
      const claim=f.payerEntityId===id && ["rent","dues","lease","loan_payment","tax","tithe","tribute","invoice","tab"].includes(f.flowKind);
      const status=claim ? "estate_claim" : "suspended";
      if (claim) claims++;
      await bp.put("recurring_flows",f.flowId,{...f,status,statusLabel:labelFor(status)});
    }
  }
  return {output:{frozen,claims},wordedSummary:"Reviewed personal accounts and scheduled payments for succession."};
}
async function actorEconomySummary({actorEntityId,lens="legal_omniscient"}) {
  const actor=await bp.readEntity(actorEntityId);
  if (!actor || !["person","collective"].includes(actor.kind)) throw Error("Choose an account holder.");
  const presumed=lens==="presumed_self",group=actor.kind==="collective";
  const grants=actor.aliveOrIntact && !group ? await grantsFor(actorEntityId) : [];
  const spend=new Map(),worth=new Map(),counted=new Set(),offices=new Map();
  function add(totals,currency,field,n) {
    const b=totals.get(currency) ?? {currency,personalMinor:0,institutionalMinor:0,trustMinor:0,amountMinor:0};
    b[field]=safe(b[field]+n);
    b.amountMinor=safe(b.personalMinor+b.trustMinor+(totals===spend || group ? b.institutionalMinor : 0));
    totals.set(currency,b);
  }
  function beneficiary(a,owner) {
    return (a.heldInTrustForEntityId ?? owner)===actorEntityId;
  }
  async function include(a) {
    if (system(a) || a.amountMode==="vague" || counted.has(a.accountId) || a.status==="closed" ||
      presumed && trust(a) && a.trustRevealed!==true) return;
    counted.add(a.accountId);
    const legal=institution(a);
    const owner=presumed ? a.presumedHolderEntityId ?? legal : legal;
    const right=a.accessGrants?.find(g=>g.actorEntityId===actorEntityId &&
      (g.kind==="legal_owner" && (!presumed || !a.presumedHolderEntityId) || presumed && g.kind==="presumed_owner"));
    // A right to act for a treasury never conveys its assets to the officer.
    const own=trust(a) ? beneficiary(a,owner) : a.collectiveEntityId ? legal===actorEntityId : owner===actorEntityId || !!right;
    const field=trust(a) ? "trustMinor" : group || !own ? "institutionalMinor" : "personalMinor";
    if (own) {
      const value=BigInt(normal(a)*a.balanceMinor)*BigInt(right?.shareBps ?? 10000);
      add(worth,a.currency,field,Number((value+(value<0n ? -5000n : 5000n))/10000n));
    }
    const cap=officeCap(a,grants);
    if (!own && !cap && !access(a,actorEntityId).length) return;
    const room=await spendingRoom(a);
    const funds=(a.signatoryThreshold ?? 1)>1 || !actor.aliveOrIntact ? 0 : Math.min(available(a),room.limit);
    let direct=directCap(a,actorEntityId,room);
    if (presumed && legal===actorEntityId && !own) direct=0;
    if (own && !trust(a) && (group || presumed && owner!==legal || right?.kind==="presumed_owner")) direct=unlimited;
    const individual=Math.min(funds,direct);
    if (own || individual) add(spend,a.currency,field,individual);
    if (!cap) return;
    const k=JSON.stringify([legal,a.currency]);
    const pool=offices.get(k) ?? {currency:a.currency,limit:0,available:0};
    pool.limit=Math.max(pool.limit,cap);
    pool.available=safe(pool.available+Math.max(0,Math.min(funds,cap)-individual));
    offices.set(k,pool);
  }
  const interests=[{ownerEntityId:actorEntityId},{tags:"trust_beneficiary:"+actorEntityId},{tags:"interest:"+actorEntityId}];
  for (const filter of interests) for await (const a of rows("accounts",filter)) await include(a);
  const groups=[...new Set([...(group ? [actorEntityId] : []),
    ...grants.filter(g=>grantsPower(g,"treasury_spend")).map(g=>g.collectiveEntityId)])];
  for (let i=0;i<groups.length;i+=50) {
    const ids=groups.slice(i,i+50);
    for await (const a of rows("accounts",{targetEntityId:ids})) await include(a);
    if (!group) for await (const a of rows("accounts",{ownerEntityId:ids})) await include(a);
  }
  for (const pool of offices.values()) add(spend,pool.currency,"institutionalMinor",Math.min(pool.available,pool.limit));
  counted.clear();
  for (const filter of interests) for await (const h of rows("holdings",filter)) {
    if (counted.has(h.holdingId) || h.status==="disposed" || presumed && trust(h) && h.trustRevealed!==true) continue;
    counted.add(h.holdingId);
    const legal=h.whoseOf?.legalEntityId ?? h.holderEntityId;
    const owner=presumed ? h.whoseOf?.presumedEntityId ?? legal : legal;
    if (trust(h) ? beneficiary(h,owner) : owner===actorEntityId)
      add(worth,h.currency,trust(h) ? "trustMinor" : group ? "institutionalMinor" : "personalMinor",h.worthMinor);
  }
  const output={actorEntityId,lens,spendableNowByCurrency:[...spend.values()],legalNetWorthByCurrency:[...worth.values()]};
  const salienceSignals=presumed && !group && actor.aliveOrIntact ? materialPressure(output) : [];
  return {output,salienceSignals,wordedSummary:"Reviewed spending power and ownership by currency."};
}
function materialPressure(summary) {
  if (summary.lens!=="presumed_self") throw Error("Choose the account holder’s own perspective.");
  const signals=[];
  for (const b of summary.spendableNowByCurrency) {
    const assets=summary.legalNetWorthByCurrency.find(w=>w.currency===b.currency);
    if (!assets || b.personalMinor>0 && assets.amountMinor>=0) continue;
    signals.push({actorId:summary.actorEntityId,emitterId:"material_pressure",
      text:b.currency + (assets.amountMinor<0 ? " · negative_net_worth" : " · low_funds")});
    if (signals.length===3) break;
  }
  return signals;
}
// CORE §15.4. Only the pinned card guest may substitute an instrument
// authorization for a signature. Do not expose the backing account in its receipt.
async function presumedAccount(accountId,actorId,amount) {
  const a=(await bp.get("accounts",accountId))?.data;
  const unavailable="This account is unavailable.";
  if (!a || system(a) || trust(a) && !a.trustRevealed) throw Error(unavailable);
  const rights=access(a,actorId);
  if (a.presumedHolderEntityId && a.presumedHolderEntityId!==actorId &&
      !rights.some(g=>g.kind==="signatory" || g.kind==="trustee")) throw Error(unavailable);
  // Establish standing before reading limits, counterparties or bill status.
  // Holding a card alone confers no right to examine its funding account.
  if (!directOwner(a,actorId) && !rights.length &&
      !await holdsOfficeIn(actorId,institution(a),"treasury_spend",accountId,amount,a.currency))
    throw Error(unavailable);
  return active(a);
}
async function transfer_funds({actorId,channel,cardAuthorizationId,...request}) {
  const card=input.callerBlueprintId==="economy-modern-banking" && input.callerVerb==="record_card_spend";
  if (card ? !cardAuthorizationId || !channel : cardAuthorizationId!=null || channel!=null)
    throw Error("Use the card to authorize this payment.");
  const source=card ? (await bp.get("accounts",request.sourceAccountId))?.data :
    await presumedAccount(request.sourceAccountId,actorId,request.amountMinor);
  if (card && (source?.status!=="active" || source.amountMode==="vague" ||
      !["checking","savings","cash_wallet","vault","trust_escrow"].includes(source.kind) ||
      request.currency!=null && request.currency!==source.currency)) throw Error("The card was declined.");
  if (system(source) || ["payable","receivable"].includes(source.kind))
    throw Error("Choose a spending account.");
  const dest=(await bp.get("accounts",request.destAccountId))?.data;
  if (!dest || system(dest) || trust(dest) && !dest.trustRevealed ||
      dest.kind==="payable" && institution(dest)!==actorId)
    throw Error("Choose an available destination.");
  return transfer(source,dest,{...request,actorEntityId:actorId,cardAuthorizationId,tags:card ? [channel] : []});
}
async function log_purchase_expense({actorId,...request}) {
  const account=await presumedAccount(request.accountId,actorId,request.amountMinor);
  if (["payable","receivable"].includes(account.kind)) throw Error("Choose a spending account.");
  return transfer(account,await reserve(account),{...request,actorEntityId:actorId});
}
async function calibrate_vague_note({actorId,accountId,balanceMinor,memo}) {
  const amountMinor=Math.max(1,Math.abs(balanceMinor));
  const a=await presumedAccount(accountId,actorId,amountMinor);
  await checkSigners(a,{actorEntityId:actorId,amountMinor},await spendingRoom(a));
  const receipt=await calibrateVagueToExact({accountId,balanceMinor,memo});
  return {...receipt,output:{accountId,balanceLabel:receipt.output.balanceLabel}};
}
async function obligationFor(actorId,flowId) {
  const f=await find("recurring_flows",flowId);
  const a=await presumedAccount(f.sourceAccountId,actorId,f.arrearsMinor || f.amountMinor);
  if (f.payerEntityId!==institution(a) || f.status!=="active" || f.paidAhead)
    throw Error("Choose an unpaid, active bill.");
  return {a,f};
}
async function pay_obligation({actorId,flowId}) {
  await obligationFor(actorId,flowId);
  const receipt=await payFlow({flowId,actorEntityId:actorId});
  const {status,paidAhead}=receipt.output;
  return {...receipt,output:{flowId,status,paidAhead}};
}
async function dispute_obligation({actorId,flowId}) {
  const {a,f}=await obligationFor(actorId,flowId);
  await checkSigners(a,{actorEntityId:actorId,amountMinor:f.arrearsMinor || f.amountMinor},await spendingRoom(a));
  const status="disputed";
  await bp.put("recurring_flows",flowId,{...f,status,statusLabel:labelFor(status)});
  return {output:{flowId,status},wordedSummary:"Disputed "+f.label};
}
async function sign_or_amend_contract({actorId,contractId,partyEntityId=actorId,partyEntityIds,terms}) {
  const prior=contractId && await find("contracts",contractId);
  if (prior ? partyEntityIds || ["expired","terminated"].includes(prior.status) || prior.expiryClockMs<=input.clockMs
            : !terms || !partyEntityIds) throw Error("Choose an open contract or enter the parties and terms.");
  const parties=prior?.partyEntityIds ?? partyEntityIds;
  if (!parties.includes(partyEntityId)) throw Error("Only a party to this contract may sign.");
  if (prior && terms)
    await requireAuthority(actorId,partyEntityId,"treasury_spend",contractId,prior.valueMinor,prior.currency);
  const next=terms ?? prior;
  await requireAuthority(actorId,partyEntityId,"treasury_spend",contractId,next.valueMinor,next.currency);
  if (next.expiryClockMs<=Math.max(input.clockMs,next.effectiveClockMs)) throw Error("Check the contract dates.");
  if (!prior) for (const id of parties) await live(id,"person","collective");
  const signed=new Set(terms ? [] : prior.signedPartyEntityIds ?? []);
  if (signed.has(partyEntityId) || !terms && prior.status==="signed") throw Error("These terms are already signed.");
  signed.add(partyEntityId);
  const status=signed.size===parties.length ? "signed" : "proposed";
  contractId ??= key("contract");
  const output={...prior,...terms,contractId,partyEntityIds:parties,signedPartyEntityIds:[...signed],status};
  return save("contracts",contractId,output,(terms ? "Proposed terms for " : "Signed ")+output.title);
}
async function pressureFor(actorEntityId) {
  const result=await actorEconomySummary({actorEntityId,lens:"presumed_self"});
  return result.salienceSignals;
}
`;
