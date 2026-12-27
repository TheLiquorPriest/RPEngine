// CORE §§3.3, 9.2–9.3, 15.6.6. Check physical custody at presentation. A digital
// payment and a credit posting instead use the linked account directly.
export const banking = `
const getCard=id=>find("payment_cards",id);
const getAccount=id=>find("economy-core:accounts",id);
function monthKey() {
  const now=new Date(input.clockMs);
  return now.getUTCFullYear()+"-"+(now.getUTCMonth()+1);
}
async function usableAccount(id) {
  const a=await getAccount(id);
  if (a.status!=="active" || a.amountMode==="vague" || !["checking","savings","cash_wallet","vault","trust_escrow"].includes(a.kind))
    throw Error("Choose an active payment account.");
  return a;
}
async function physical(itemEntityId,actorEntityId) {
  let item=await live(itemEntityId,"item");
  const seen=new Set([itemEntityId]);
  while (item.physicalParent?.mode==="inside") {
    const parent=item.physicalParent.parentEntityId;
    if (parent===actorEntityId) return;
    if (seen.has(parent) || seen.size>=32) throw Error("Check the containers holding this card.");
    seen.add(parent);
    item=await live(parent,"item","container");
    if (item.attributes?.locked) break;
  }
  throw Error("The person paying must have the card with them.");
}
async function issuePaymentCard(args,prior) {
  const cardId=args.cardId ?? key("card");
  await fresh("payment_cards",cardId);
  await usableAccount(args.accountId);
  const holder=await bp.readEntity(args.holderEntityId);
  if (holder?.kind!=="person" || !holder.aliveOrIntact) throw Error("Choose a living cardholder.");
  if (args.itemEntityId) {
    await live(args.itemEntityId,"item");
    if (await bp.count("payment_cards",{filters:{targetEntityId:args.itemEntityId,statusKey:["active","frozen","lost"]}}))
      throw Error("This physical card has already been issued.");
  }
  const seriesId=prior?.seriesId ?? prior?.cardId ?? cardId;
  const card={...args,cardId,status:"active",statusLabel:labelFor("active"),replacesCardId:prior?.cardId,seriesId,seriesTags:["series:"+seriesId],
    day:prior?.day,spentToday:prior?.spentToday,withdrawnToday:prior?.withdrawnToday};
  return save("payment_cards",cardId,card,(prior ? "Replaced card · " : "Issued card · ")+card.label);
}
async function replacePaymentCard(args) {
  const old=await getCard(args.cardId);
  if (!["active","frozen","lost"].includes(old.status)) throw Error("This card has already been retired.");
  if (old.itemEntityId && old.itemEntityId===args.itemEntityId) throw Error("Choose the new physical card.");
  await bp.put("payment_cards",old.cardId,{...old,status:"replaced",statusLabel:labelFor("replaced")});
  return issuePaymentCard({cardId:args.newCardId,accountId:old.accountId,holderEntityId:old.holderEntityId,
    network:args.network ?? old.network,last4:args.last4,itemEntityId:args.itemEntityId,
    label:args.label ?? old.label,spendingLimitMinor:args.spendingLimitMinor ?? old.spendingLimitMinor,
    dailySpendLimitMinorUnits:args.dailySpendLimitMinorUnits ?? old.dailySpendLimitMinorUnits,
    dailyAtmLimitMinorUnits:args.dailyAtmLimitMinorUnits ?? old.dailyAtmLimitMinorUnits},old);
}
async function setCardStatus({cardId,status}) {
  const card=await getCard(cardId);
  if (!["active","frozen","lost"].includes(card.status)) throw Error("The card has been retired.");
  if (status==="active") {
    if (!(await bp.readEntity(card.holderEntityId))?.aliveOrIntact) throw Error("The estate must be reviewed first.");
    await usableAccount(card.accountId);
  }
  const statusLabel=labelFor(status);
  return save("payment_cards",cardId,{...card,status,statusLabel},card.label+" · "+statusLabel);
}
async function setAuthorizedUser(args) {
  const card=await getCard(args.cardId);
  const actor=await bp.readEntity(args.actorEntityId);
  if (actor?.kind!=="person" || card.holderEntityId===args.actorEntityId ||
    args.status==="active" && (!actor.aliveOrIntact || card.status!=="active"))
    throw Error("Choose another person and an active card.");
  // The mandate and its monthly counter survive replacement of the plastic.
  const cardId=card.seriesId ?? card.cardId;
  const authId=JSON.stringify([cardId,args.actorEntityId]);
  const old=(await bp.get("authorized_users",authId))?.data;
  const data={...args,cardId,authId,label:actor.canonicalName+" · "+card.label,spentMinor:old?.spentMinor ?? 0,month:old?.month ?? monthKey()};
  return save("authorized_users",authId,data,"Changed card access for "+actor.canonicalName);
}
function cardReceipt(card) {
  const {cardId,status,spendingLimitMinor,dailySpendLimitMinorUnits,dailyAtmLimitMinorUnits}=card;
  return {cardId,status,spendingLimitMinor,dailySpendLimitMinorUnits,dailyAtmLimitMinorUnits};
}
async function manageAccount(actorId,accountId) {
  const a=await getAccount(accountId);
  if (a.status!=="active" || (a.kind==="trust_escrow" || a.heldInTrustForEntityId) && !a.trustRevealed ||
    a.presumedHolderEntityId && a.presumedHolderEntityId!==actorId || (a.signatoryThreshold ?? 1)>1)
    throw Error("This account is unavailable.");
  // A capped mandate cannot authorize an open-ended limit or delegate new rights.
  await requireAuthority(actorId,a.collectiveEntityId ?? a.ownerEntityId,"treasury_spend",accountId,undefined,a.currency);
  return a;
}
async function managedCard(actorId,cardId,holderOnly=false) {
  const card=await getCard(cardId);
  if (!holderOnly || actorId!==card.holderEntityId) await manageAccount(actorId,card.accountId);
  if (!["active","frozen"].includes(card.status)) throw Error("Choose an active or frozen card.");
  return card;
}
async function freeze_or_unfreeze_card({actorId,cardId,frozen}) {
  const card=await managedCard(actorId,cardId,true);
  const status=frozen ? "frozen" : "active";
  if (card.status===status) throw Error("That card already has this status.");
  const result=await setCardStatus({cardId,status});
  return {...result,output:cardReceipt(result.output)};
}
async function adjust_card_limit({actorId,cardId,...limits}) {
  const card=await managedCard(actorId,cardId);
  if (!Object.keys(limits).some(k=>limits[k]!==card[k])) throw Error("Enter a new card limit.");
  const data={...card,...limits};
  await bp.put("payment_cards",cardId,data);
  return {output:cardReceipt(data),wordedSummary:"Changed spending limits on "+card.label};
}
async function manage_authorized_user({actorId,cardId,userEntityId,status,monthlyCapMinor}) {
  const card=await managedCard(actorId,cardId);
  const old=(await bp.get("authorized_users",JSON.stringify([card.seriesId ?? cardId,userEntityId])))?.data;
  if (status==="revoked" && (old?.status!=="active" || monthlyCapMinor!=null))
    throw Error("Choose an active card user to remove.");
  const result=await setAuthorizedUser({cardId,actorEntityId:userEntityId,status,monthlyCapMinor:monthlyCapMinor ?? old?.monthlyCapMinor});
  return {...result,output:{cardId,userEntityId,status}};
}
async function set_autopay_preference({actorId,facilityId,autopayMode}) {
  const terms=await find("banking_facilities",facilityId);
  const account=await manageAccount(actorId,terms.accountId);
  if (terms.autopayMode===autopayMode) throw Error("Choose a different payment preference.");
  const autopayLabel=labelFor(autopayMode);
  await bp.put("banking_facilities",facilityId,{...terms,ownerEntityId:account.ownerEntityId,autopayMode,autopayLabel});
  return {output:{facilityId,autopayMode},wordedSummary:"Automatic payments · "+autopayLabel};
}
async function record_card_spend({actorId,...payment}) {
  return authorizeCardPayment({...payment,actorEntityId:actorId},true);
}
async function authorizeCardPayment(args,pov=false) {
  const {cardId,actorEntityId,destAccountId,amountMinor,channel}=args;
  let card=await getCard(cardId);
  const actor=await bp.readEntity(actorEntityId);
  if (actor?.kind!=="person" || !actor.aliveOrIntact) throw Error("Choose a living card user.");
  let authorization;
  if (channel==="card_present") {
    if (card.status!=="active" || !card.itemEntityId) throw Error("Present an active physical card.");
    await physical(card.itemEntityId,actorEntityId);
  } else {
    if (args.atmWithdrawal) throw Error("Present the physical card to withdraw cash.");
    if (card.status==="replaced") {
      const filters={tags:"series:"+(card.seriesId ?? card.cardId),statusKey:["active","frozen","lost"]};
      const current=await bp.query("payment_cards",{filters,limit:2});
      if (current.items.length!==1) throw Error("This payment agreement is unavailable.");
      card=current.items[0].data;
    }
    if (card.status==="cancelled") throw Error("This card was cancelled.");
  }
  // A physical bearer can present a card until it is frozen. An active
  // mandate's monthly counter follows its user across both channels.
  if (card.holderEntityId!==actorEntityId && (pov || channel!=="card_present")) {
    const authId=JSON.stringify([card.seriesId ?? card.cardId,actorEntityId]);
    const user=(await bp.get("authorized_users",authId))?.data;
    if (user?.status==="active" && user.actorEntityId===actorEntityId) {
      if (!(await bp.readEntity(card.holderEntityId))?.aliveOrIntact) throw Error("The card was declined.");
      const month=monthKey(),spentMinor=safe((user.month===month ? user.spentMinor : 0)+amountMinor);
      if (spentMinor>(user.monthlyCapMinor ?? Infinity)) throw Error("This would exceed the monthly spending limit.");
      authorization={...user,month,spentMinor};
    } else if (channel!=="card_present") throw Error("The person paying cannot use this card.");
  }
  if (pov && card.status!=="active") throw Error("The card was declined.");
  if (amountMinor>(card.spendingLimitMinor ?? Infinity)) throw Error("The payment exceeds the card limit.");
  const day=Math.floor(input.clockMs/86400000);
  const spentToday=safe((card.day===day ? card.spentToday ?? 0 : 0)+amountMinor);
  const withdrawnToday=safe((card.day===day ? card.withdrawnToday ?? 0 : 0)+(args.atmWithdrawal ? amountMinor : 0));
  if (spentToday>(card.dailySpendLimitMinorUnits ?? Infinity)) throw Error("This would exceed the daily spending limit.");
  if (withdrawnToday>(card.dailyAtmLimitMinorUnits ?? Infinity)) throw Error("This would exceed the daily withdrawal limit.");
  // Settle the instrument inside the ledger. The card user's payment
  // requires no read of the linked account or its balance in this guest.
  const settlement=pov ? undefined : await usableAccount(card.accountId);
  const currency=args.currency ?? settlement?.currency;
  const {postingIds,centDrift}=await bp.callVerb("economy-core",pov ? "transfer_funds" : "postTransfer",{
    sourceAccountId:card.accountId,destAccountId,amountMinor,currency,
    memo:args.memo ?? card.label,cardAuthorizationId:card.cardId,
    ...(pov ? {actorId:actorEntityId,channel} : {tags:[channel],fxRate:args.fxRate}),
  });
  if (authorization) await bp.put("authorized_users",authorization.authId,authorization);
  await bp.put("payment_cards",card.cardId,{...card,statusLabel:labelFor(card.status),day,spentToday,withdrawnToday});
  return {output:{cardId,postingIds,amountMinor,centDrift},centDrift,wordedSummary:"Paid by "+card.label+" ending in "+card.last4};
}
async function upsertBankingFacility(args) {
  const a=await getAccount(args.accountId);
  if (a.status==="closed" || !a.ownerEntityId) throw Error("Choose a customer account that is still open.");
  const old=(await bp.query("banking_facilities",{filters:{uniqueKey:a.accountId},limit:1})).items[0]?.data;
  const facilityId=args.facilityId ?? old?.facilityId ?? key("facility");
  if (!old) await fresh("banking_facilities",facilityId);
  else if (facilityId!==old.facilityId) throw Error("Choose the existing terms for this account.");
  const data={...old,...args,facilityId,ownerEntityId:a.ownerEntityId};
  if (data.overdraftPolicy==="sweep" && !data.overdraftLinkStoreId) throw Error("Choose an account to cover overdrafts.");
  for (const id of [data.overdraftLinkStoreId,data.pairedNoteStoreId]) {
    if (!id) continue;
    const linked=await getAccount(id);
    if (!linked.ownerEntityId || linked.status==="closed" || id===a.accountId ||
      linked.currency!==a.currency || linked.minorUnits!==a.minorUnits)
      throw Error("Link a different open account with the same currency and decimal places.");
  }
  data.label=[data.institution,a.label,labelFor(data.accountClass)].filter(Boolean).join(" · ");
  data.policyLabel=labelFor(data.overdraftPolicy);
  data.autopayLabel=labelFor(data.autopayMode);
  return save("banking_facilities",facilityId,data,"Updated banking terms for "+a.label);
}
function evolveBanking(state) {
  if (input.tableId!=="payroll_profiles") return state;
  // CORE §16.7. Preserve existing terms, including explicit zero rates.
  const filled=(value,fallback)=>typeof value==="string" && value.trim() ? value : fallback;
  const clean={...state};
  for (const field of ["withholdingBps","employerMatchBps","tipsPerHourMinorUnits","retiredNote"]) {
    if (clean[field]===null) delete clean[field];
  }
  if (typeof clean.flowId==="string" && !clean.flowId.trim()) clean.flowId=null;
  const payBasis=filled(clean.payBasis,"salary"),status=clean.status==="retired" ? "retired" : "active";
  return {...clean,profileId:filled(clean.profileId,input.recordId),payBasis,status,label:filled(clean.label,"Payroll profile"),
    basisLabel:filled(clean.basisLabel,labelFor(payBasis)),
    withholdingLabel:filled(clean.withholdingLabel,clean.withholdingBps==null ? "Unspecified" : clean.withholdingBps/100+"%"),
    matchLabel:filled(clean.matchLabel,clean.employerMatchBps==null ? "Unspecified" : clean.employerMatchBps/100+"%"),
    statusLabel:filled(clean.statusLabel,labelFor(status))};
}
async function upsertPayrollProfile(args) {
  const profileId=args.profileId ?? key("payroll");
  const old=(await bp.get("payroll_profiles",profileId))?.data;
  const data={...old,...args,profileId,status:old?.status ?? "active"};
  data.statusLabel=labelFor(data.status);
  const employer=await bp.readEntity(data.employerEntityId),employee=await bp.readEntity(data.employeeEntityId);
  if (!["person","collective"].includes(employer?.kind) || employee?.kind!=="person" || employer.entityId===employee.entityId)
    throw Error("Choose an employer and an employee.");
  if (data.flowId) {
    const flow=await find("economy-core:recurring_flows",data.flowId);
    if (flow.payerEntityId!==employer.entityId || flow.payeeEntityId!==employee.entityId)
      throw Error("Choose a pay schedule for this employer and employee.");
  }
  data.label=employee.canonicalName+" · "+employer.canonicalName;
  data.basisLabel=labelFor(data.payBasis);
  data.withholdingLabel=data.withholdingBps==null ? "Unspecified" : data.withholdingBps/100+"%";
  data.matchLabel=data.employerMatchBps==null ? "Unspecified" : data.employerMatchBps/100+"%";
  return save("payroll_profiles",profileId,data,"Updated payroll for "+employee.canonicalName);
}
async function retire_payroll_profile({profileId,retireLinkedRecurringFlow,note}) {
  const profile=await find("payroll_profiles",profileId);
  if (profile.status==="retired") throw Error("This payroll profile is already retired.");
  const next={...profile,status:"retired",statusLabel:"Retired",...(note!=null && {retiredNote:note})};
  // Payday runs from the core schedule. Stop it unless the steward opts out,
  // and always clear a broken link to a removed schedule.
  if (profile.flowId) {
    const flow=(await bp.get("economy-core:recurring_flows",profile.flowId))?.data;
    if (!flow) next.flowId=null;
    else if (retireLinkedRecurringFlow!==false && flow.status!=="closed") {
      // Send only the required terms. Core keeps the splits, accruals and payment history.
      const {flowId,payerEntityId,payeeEntityId,sourceAccountId,destAccountId,currency,amountMinor,scheduleId,label}=flow;
      await bp.callVerb("economy-core","upsertRecurringFlow",{
        flowId,payerEntityId,payeeEntityId,sourceAccountId,destAccountId,currency,amountMinor,scheduleId,label,status:"closed",
      });
    }
  }
  return save("payroll_profiles",profileId,next,"Retired payroll · "+next.label);
}
async function openCreditLine(args) {
  const lineId=args.lineId ?? key("line");
  await fresh("credit_lines",lineId);
  const a=await usableAccount(args.accountId);
  if ((a.collectiveEntityId ?? a.ownerEntityId)!==args.borrowerEntityId || a.currency!==args.currency)
    throw Error("The payment account must match the borrower and currency.");
  const debt=await bp.callVerb("economy-core","createAccount",{kind:"payable",ownerEntityId:args.borrowerEntityId,
    currency:a.currency,minorUnits:a.minorUnits,label:args.label+" · Outstanding debt"});
  return save("credit_lines",lineId,{...args,lineId,debtAccountId:debt.accountId,drawnMinor:0,status:"active",
    statusLabel:"Active"},"Opened "+args.label);
}
async function changeDebt({lineId,amountMinor,memo,actorEntityId,signatoryEntityIds},draw) {
  const line=await find("credit_lines",lineId);
  if (line.status!=="active") throw Error("This credit line needs review.");
  const debt=await getAccount(line.debtAccountId);
  if (debt.kind!=="payable" || debt.balanceMinor!==line.drawnMinor) throw Error("Reconcile the debt account first.");
  const drawnMinor=safe(line.drawnMinor+(draw ? amountMinor : -amountMinor));
  if (drawnMinor<0 || drawnMinor>line.limitMinor) throw Error("Check the outstanding debt and the credit limit.");
  const {centDrift}=await bp.callVerb("economy-core","postTransfer",{
    sourceAccountId:draw ? line.debtAccountId : line.accountId,destAccountId:draw ? line.accountId : line.debtAccountId,
    amountMinor,currency:line.currency,memo:memo ?? line.label,actorEntityId,signatoryEntityIds,
  });
  return {...await save("credit_lines",lineId,{...line,drawnMinor},draw ? "Drew on credit." : "Repaid credit."),centDrift};
}
const drawCreditLine=args=>changeDebt(args,true);
const repayCreditLine=args=>changeDebt(args,false);
async function reviewCards(id) {
  let frozen=0,lines=0,revoked=0;
  const cards=new Set();
  for await (const c of rows("payment_cards",{ownerEntityId:id,statusKey:["active","lost","frozen"]})) {
    if (c.status!=="frozen") {
      await bp.put("payment_cards",c.cardId,{...c,status:"frozen",statusLabel:labelFor("frozen")});
      frozen++;
    }
    cards.add(c.seriesId ?? c.cardId);
    cards.add(c.cardId);
  }
  const ids=[...cards];
  for (let i=0;i<ids.length;i+=50) {
    for await (const u of rows("authorized_users",{parentRecordId:ids.slice(i,i+50),statusKey:"active"})) {
      await bp.put("authorized_users",u.authId,{...u,status:"revoked"});
      revoked++;
    }
  }
  for await (const l of rows("credit_lines",{ownerEntityId:id,statusKey:["active","frozen"]})) {
    await bp.put("credit_lines",l.lineId,{...l,status:"estate_review",statusLabel:"Estate review"});
    lines++;
  }
  for await (const u of rows("authorized_users",{ownerEntityId:id,statusKey:"active"})) {
    await bp.put("authorized_users",u.authId,{...u,status:"revoked"});
    revoked++;
  }
  return {output:{frozen,lines,revoked},wordedSummary:"Reviewed cards and debts for the estate."};
}
`;
