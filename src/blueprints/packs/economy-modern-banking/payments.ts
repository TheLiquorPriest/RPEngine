// CORE §§3.3, 9.2–9.3. Check physical custody at presentation. A digital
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
    if (await bp.count("payment_cards",{filters:{targetEntityId:args.itemEntityId,statusKey:["active","frozen"]}}))
      throw Error("This physical card has already been issued.");
  }
  const card={...args,cardId,status:"active",replacesCardId:prior};
  return save("payment_cards",cardId,card,(prior ? "Replaced card · " : "Issued card · ")+card.label);
}
async function replacePaymentCard(args) {
  const old=await getCard(args.cardId);
  if (!["active","frozen"].includes(old.status)) throw Error("This card has already been retired.");
  if (old.itemEntityId && old.itemEntityId===args.itemEntityId) throw Error("Choose the new physical card.");
  await bp.put("payment_cards",old.cardId,{...old,status:"replaced"});
  return issuePaymentCard({cardId:args.newCardId,accountId:old.accountId,holderEntityId:old.holderEntityId,
    network:args.network ?? old.network,last4:args.last4,itemEntityId:args.itemEntityId,
    label:args.label ?? old.label,spendingLimitMinor:args.spendingLimitMinor ?? old.spendingLimitMinor},old.cardId);
}
async function setCardStatus({cardId,status}) {
  const card=await getCard(cardId);
  if (!["active","frozen"].includes(card.status)) throw Error("The card has been retired.");
  if (status==="active") {
    if (!(await bp.readEntity(card.holderEntityId))?.aliveOrIntact) throw Error("The estate must be reviewed first.");
    await usableAccount(card.accountId);
  }
  return save("payment_cards",cardId,{...card,status},card.label+" · "+labelFor(status));
}
async function setAuthorizedUser(args) {
  const card=await getCard(args.cardId);
  const actor=await bp.readEntity(args.actorEntityId);
  if (actor?.kind!=="person" || card.holderEntityId===args.actorEntityId ||
    args.status==="active" && (!actor.aliveOrIntact || card.status!=="active"))
    throw Error("Choose another person and an active card.");
  const authId=JSON.stringify([card.cardId,args.actorEntityId]);
  const old=(await bp.get("authorized_users",authId))?.data;
  const data={...args,authId,label:actor.canonicalName+" · "+card.label,spentMinor:old?.spentMinor ?? 0,month:old?.month ?? monthKey()};
  return save("authorized_users",authId,data,"Changed card access for "+actor.canonicalName);
}
async function authorizeCardPayment(args) {
  const {cardId,actorEntityId,destAccountId,amountMinor,channel}=args;
  const card=await getCard(cardId);
  if (card.status!=="active") throw Error("This card is unavailable.");
  const actor=await bp.readEntity(actorEntityId);
  if (actor?.kind!=="person" || !actor.aliveOrIntact) throw Error("Choose a living card user.");
  if (amountMinor>(card.spendingLimitMinor ?? Infinity)) throw Error("The payment exceeds the card limit.");
  if (card.holderEntityId!==actorEntityId) {
    const filters={parentRecordId:cardId,ownerEntityId:actorEntityId,statusKey:"active"};
    const user=(await bp.query("authorized_users",{filters,limit:2})).items[0]?.data;
    if (!user) throw Error("The person paying cannot use this card.");
    const month=monthKey(),spentMinor=safe((user.month===month ? user.spentMinor : 0)+amountMinor);
    if (spentMinor>(user.monthlyCapMinor ?? Infinity)) throw Error("This would exceed the monthly spending limit.");
    await bp.put("authorized_users",user.authId,{...user,month,spentMinor});
  }
  if (channel==="card_present" && card.itemEntityId) await physical(card.itemEntityId,actorEntityId);
  const a=await usableAccount(card.accountId);
  const {postingIds,centDrift}=await bp.callVerb("economy-core","postTransfer",{
    sourceAccountId:card.accountId,destAccountId,amountMinor,currency:args.currency ?? a.currency,
    fxRate:args.fxRate,memo:args.memo ?? card.label,tags:[channel],
    ...((a.collectiveEntityId || a.signatoryThreshold || a.heldInTrustForEntityId || a.kind==="trust_escrow") && {actorEntityId}),
  });
  return {output:{cardId,postingIds,amountMinor,centDrift},centDrift,wordedSummary:"Paid by "+card.label+" ending in "+card.last4};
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
async function changeDebt({lineId,amountMinor,memo},draw) {
  const line=await find("credit_lines",lineId);
  if (line.status!=="active") throw Error("This credit line needs review.");
  const debt=await getAccount(line.debtAccountId);
  if (debt.kind!=="payable" || debt.balanceMinor!==line.drawnMinor) throw Error("Reconcile the debt account first.");
  const drawnMinor=safe(line.drawnMinor+(draw ? amountMinor : -amountMinor));
  if (drawnMinor<0 || drawnMinor>line.limitMinor) throw Error("Check the outstanding debt and the credit limit.");
  const {centDrift}=await bp.callVerb("economy-core","postTransfer",{
    sourceAccountId:draw ? line.debtAccountId : line.accountId,destAccountId:draw ? line.accountId : line.debtAccountId,
    amountMinor,currency:line.currency,memo:memo ?? line.label,
  });
  return {...await save("credit_lines",lineId,{...line,drawnMinor},draw ? "Drew on credit." : "Repaid credit."),centDrift};
}
const drawCreditLine=args=>changeDebt(args,true);
const repayCreditLine=args=>changeDebt(args,false);
async function reviewCards(id) {
  let frozen=0,lines=0,revoked=0;
  for await (const c of rows("payment_cards",{ownerEntityId:id,statusKey:"active"})) {
    await bp.put("payment_cards",c.cardId,{...c,status:"frozen"});
    frozen++;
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
