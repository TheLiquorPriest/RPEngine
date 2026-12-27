// CORE §§3.3, 9.2–9.3, 16.7. The electorate and rules are fixed when a question
// opens. Powers, vacancies and outstanding decisions change with the receipt.
export const proceedings = `
function evolveGovernance(row) {
  return input.tableId==="directives" ? {...row,status:row.status ?? "active"} : row;
}
async function charterFor(id) {
  return (await bp.query("charters",{filters:{uniqueKey:id},limit:2})).items[0]?.data;
}
async function activeCharter(id) {
  const charter=await charterFor(id);
  if (charter?.status!=="active") throw Error("Adopt an active charter first.");
  return charter;
}
async function checkParent(collectiveEntityId,parentId) {
  const seen=new Set([collectiveEntityId]);
  const parent=await bp.readEntity(parentId);
  if (parent?.kind!=="collective" || !parent.aliveOrIntact) throw Error("Choose an active parent organization.");
  for (let depth=0;parentId!=null;depth++) {
    if (seen.has(parentId)) throw Error("An organization cannot be its own ancestor.");
    if (depth>=16) throw Error("Choose a parent within 16 levels of the top organization.");
    seen.add(parentId);
    parentId=(await charterFor(parentId))?.parentCollectiveEntityId;
  }
}
async function adoptCharter(args) {
  const old=args.charterId ? (await bp.get("charters",args.charterId))?.data :
    args.collectiveEntityId && await charterFor(args.collectiveEntityId);
  const collectiveEntityId=args.collectiveEntityId ?? old?.collectiveEntityId;
  if (!collectiveEntityId || old && old.collectiveEntityId!==collectiveEntityId)
    throw Error("Choose the organization that owns this charter.");
  const group=await bp.readEntity(collectiveEntityId);
  if (group?.kind!=="collective" || !group.aliveOrIntact) throw Error("Choose an active group.");
  const charterId=args.charterId ?? old?.charterId ?? key("charter");
  if (!old && args.charterId && await charterFor(collectiveEntityId)) throw Error("This group already has a charter.");
  if (!old && !args.charterId) await fresh("charters",charterId);
  const charter={...old,...args,charterId,collectiveEntityId,
    label:args.label ?? old?.label ?? group.canonicalName,orgKind:args.orgKind ?? old?.orgKind ?? "organization",
    quorumBps:args.quorumBps ?? old?.quorumBps ?? 5000,passThresholdBps:args.passThresholdBps ?? old?.passThresholdBps ?? 5001,
    signatoryThreshold:args.signatoryThreshold ?? old?.signatoryThreshold ?? 1,
    voteBasis:args.voteBasis ?? old?.voteBasis ?? "members",status:args.status ?? old?.status ?? "active"};
  if (charter.parentCollectiveEntityId!=null) await checkParent(collectiveEntityId,charter.parentCollectiveEntityId);
  if (charter.headquartersPlaceId) {
    const site=await live(charter.headquartersPlaceId,"place");
    const previous=old?.headquartersPlaceId===site.entityId ? old.geometry : undefined;
    charter.geometry=placePoint(site,args.geometry ?? previous,charter.label);
  } else {
    if (args.geometry) throw Error("Choose a place for the headquarters.");
    delete charter.geometry;
  }
  const saved=await save("charters",charterId,charter,"Adopted "+charter.label);
  const {orgKind,governanceStructure,summary,tags,headquartersPlaceId,parentCollectiveEntityId,primaryStoreId}=charter;
  const attributes=Object.fromEntries(Object.entries({
    orgKind,charterId,governanceStructure,summary,tags,headquartersPlaceId,parentCollectiveEntityId,primaryStoreId,
  }).filter(([,value])=>value!==undefined));
  return (group || bp.entity(collectiveEntityId)) ? {...saved,entityPatches:[{entityId:collectiveEntityId,attributes}]} : saved;
}
async function upsert_collective({officers,...args}) {
  const saved=await adoptCharter(args);
  const {collectiveEntityId,label}=saved.output;
  const signals=new Map(),horizonUpdates=[],appointed=new Set();
  for (const officer of officers ?? []) {
    if (officer.officeId && appointed.has(officer.officeId)) throw Error("Assign each office only once.");
    const result=await assignOffice({...officer,collectiveEntityId});
    appointed.add(result.output.officeId);
    // One reminder per holder keeps every title within the office duty budget.
    for (const signal of result.salienceSignals ?? []) {
      const prior=signals.get(signal.actorId);
      signals.set(signal.actorId,prior ? {...prior,text:prior.text+" · "+signal.text} : signal);
    }
    horizonUpdates.push(...result.horizonUpdates ?? []);
  }
  return {...saved,salienceSignals:[...signals.values()],horizonUpdates,wordedSummary:"Saved "+label};
}
const officePower=g=>typeof g==="string" ? {kind:g} : g;
async function installOffice(office) {
  await bp.assignOffice({officeId:office.officeId,collectiveEntityId:office.collectiveEntityId,
    holderEntityId:office.status==="filled" ? office.holderEntityId : null,officeTitle:office.title,
    authorityGrants:office.authorityGrants.map(officePower),validUntilClockMs:office.validUntilClockMs});
  await bp.put("offices",office.officeId,office);
}
function succession(office) {
  return {horizonId:"succession:"+office.officeId,kind:"horizon",title:"Succession · "+office.title,
    payload:{collectiveEntityId:office.collectiveEntityId,officeId:office.officeId,status:office.status==="vacant" ? "open" : "resolved"}};
}
async function assignOffice(args) {
  const {spendingLimitMinor,currency,canVote,authorityGrants,...fields}=args;
  const officeId=fields.officeId ?? key("office");
  const old=(await bp.get("offices",officeId))?.data;
  if (old && old.collectiveEntityId!==fields.collectiveEntityId) throw Error("Choose an office in this group.");
  await activeCharter(fields.collectiveEntityId);
  const status=fields.status ?? (fields.holderEntityId ? "filled" : "vacant");
  if ((status==="vacant" && fields.holderEntityId) || (status==="filled" && !fields.holderEntityId))
    throw Error("Choose a holder for a filled office and leave a vacancy empty.");
  const holder=fields.holderEntityId && await bp.readEntity(fields.holderEntityId);
  if (fields.holderEntityId && (holder?.kind!=="person" || !holder.aliveOrIntact)) throw Error("Choose a living officer.");
  const powers=(authorityGrants ?? old?.authorityGrants ?? []).map(officePower)
    .filter(g=>!(spendingLimitMinor!=null && grantsPower(g,"treasury_spend") || canVote!=null && g.kind==="vote"));
  if (canVote) powers.push({kind:"vote"});
  if (currency && spendingLimitMinor==null) throw Error("Set a spending limit for this currency.");
  if (spendingLimitMinor!=null) powers.push({kind:"disburse_up_to",capMinorUnits:spendingLimitMinor,currency});
  const office={...fields,officeId,authorityGrants:powers,status,holderLabel:holder?.canonicalName ?? labelFor(status)};
  await installOffice(office);
  const current=status==="filled" && (office.validUntilClockMs==null || office.validUntilClockMs>input.clockMs);
  return {output:office,wordedSummary:office.title+" · "+office.holderLabel,
    ...(current && {salienceSignals:[{actorId:holder.entityId,emitterId:"office_duty",text:office.title}]}),
    ...(status==="vacant" || old?.status==="vacant" ? {horizonUpdates:[succession(office)]} : {})};
}
async function publishLaw(args) {
  await activeCharter(args.collectiveEntityId);
  const place=await live(args.placeId,"place");
  const lawId=args.lawId ?? key("law");
  const old=(await bp.get("jurisdiction_laws",lawId))?.data;
  if (old && old.collectiveEntityId!==args.collectiveEntityId) throw Error("Select a law of this group.");
  const previous=old?.placeId===place.entityId ? old.geometry : undefined;
  const geometry=placePoint(place,args.geometry ?? previous,args.title);
  return save("jurisdiction_laws",lawId,{...args,lawId,geometry},"Published "+args.title);
}
function directiveWindow({startAtClockMs,endAtClockMs,dueClockMs},now) {
  if (startAtClockMs!=null && endAtClockMs!=null && endAtClockMs<=startAtClockMs)
    throw Error("Choose an end date after the start date.");
  if (dueClockMs!=null && startAtClockMs!=null && dueClockMs<startAtClockMs)
    throw Error("Choose a deadline on or after the start date.");
  if (startAtClockMs!=null && now<startAtClockMs) return "scheduled";
  return endAtClockMs!=null && now>=endAtClockMs ? "expired" : "active";
}
async function issue_office_directive({actorId,...fields}) {
  const office=await find("offices",fields.officeId);
  const group=office.collectiveEntityId;
  if (office.holderEntityId!==actorId || office.status!=="filled" ||
      office.validUntilClockMs!=null && office.validUntilClockMs<=input.clockMs ||
      !office.authorityGrants.map(officePower).some(g=>grantsPower(g,"policy_directive") &&
        appliesTo({...g,collectiveEntityId:group},group,office.officeId)) ||
      !await holdsOfficeIn(actorId,group,"policy_directive",office.officeId))
    throw Error("This office cannot issue directives.");
  await activeCharter(group);
  if (fields.endAtClockMs!=null && fields.endAtClockMs<=input.clockMs) throw Error("Choose an upcoming end date.");
  const status=directiveWindow(fields,input.clockMs);
  if (fields.dueClockMs!=null && fields.dueClockMs<input.clockMs) throw Error("Choose an upcoming deadline.");
  const directiveId=key("directive");
  return save("directives",directiveId,{...fields,directiveId,collectiveEntityId:group,issuerEntityId:actorId,
    issuedClockMs:Math.floor(input.clockMs),status},"Issued "+fields.title);
}
async function upsertDirective(args) {
  const directiveId=args.directiveId ?? key("directive");
  const old=(await bp.get("directives",directiveId))?.data;
  const next={issuedClockMs:Math.floor(input.clockMs),...old,...args,directiveId};
  if (args.startAtClockMs===null) delete next.startAtClockMs;
  if (args.endAtClockMs===null) delete next.endAtClockMs;
  if (!next.officeId || !next.title || !next.instruction) throw Error("Choose an office and enter a title and instructions.");
  const office=await find("offices",next.officeId);
  if (next.collectiveEntityId && next.collectiveEntityId!==office.collectiveEntityId)
    throw Error("Choose an office in this organization.");
  next.collectiveEntityId=office.collectiveEntityId;
  next.issuerEntityId ??= office.holderEntityId;
  if (!next.issuerEntityId || (await bp.readEntity(next.issuerEntityId))?.kind!=="person")
    throw Error("Choose the person who issued the directive.");
  const status=directiveWindow(next,input.clockMs);
  if ((args.status==="active" || args.status==="scheduled") && args.status!==status)
    throw Error("Choose a status that matches the effective dates.");
  if (!["expired","fulfilled","revoked"].includes(next.status)) next.status=status;
  return save("directives",directiveId,next,"Saved "+next.title+" · "+labelFor(next.status));
}
async function settleDirectives(event) {
  const now=event.data?.dueClockMs ?? input.clockMs;
  let activated=0,expired=0;
  const filters=event.entityId ? {ownerEntityId:event.entityId,statusKey:["scheduled","active"]} : {statusKey:["scheduled","active"]};
  for await (const row of rows("directives",filters)) {
    const status=directiveWindow(row,now);
    if (row.status===status) continue;
    await bp.put("directives",row.directiveId,{...row,status});
    if (status==="expired") expired++;
    else if (status==="active") activated++;
  }
  return {output:{activated,expired},wordedSummary:"Directives activated · "+activated+" · Expired · "+expired};
}
async function memberCharter(actorId,group) {
  let cursor;
  do {
    const page=await bp.queryRelations({rootEntityIds:[actorId],types:["member_of","holds_office_in"],cursor,limit:50});
    if (page.items.some(r=>r.fromEntityId===actorId && r.toEntityId===group &&
      (r.attributes.validUntilClockMs==null || r.attributes.validUntilClockMs>input.clockMs)))
      return activeCharter(group);
    cursor=page.nextCursor;
  } while(cursor);
  throw Error("Choose one of your groups.");
}
async function inspect_charter_and_laws({actorId,collectiveEntityId,cursor,q}) {
  const {label,bylawsSummary,quorumBps,passThresholdBps,voteBasis}=await memberCharter(actorId,collectiveEntityId);
  const page=await bp.query("jurisdiction_laws",{filters:{ownerEntityId:collectiveEntityId},cursor,q,sortBy:"sortText",limit:25});
  return {output:{label,bylawsSummary,quorumBps,passThresholdBps,voteBasis,laws:page.items.map(r=>r.data),
    nextCursor:page.nextCursor},wordedSummary:label};
}
async function propose_or_vote_motion({actorId,collectiveEntityId,motionId,vote,title,summary,dueClockMs}) {
  await memberCharter(actorId,collectiveEntityId);
  let result;
  if (motionId) {
    const motion=await find("motions",motionId);
    if (motion.collectiveEntityId!==collectiveEntityId || !vote || title || summary || dueClockMs!=null)
      throw Error("Choose an open vote in this group.");
    result=await castVote({motionId,actorEntityId:actorId,vote});
  } else {
    if (vote || !title || !summary || dueClockMs!=null && dueClockMs<=input.clockMs)
      throw Error("Describe a new motion and check the deadline.");
    result=await proposeMotion({collectiveEntityId,proposerEntityId:actorId,title,summary,dueClockMs});
  }
  const m=result.output;
  return {...result,output:{motionId:m.motionId,title:m.title,status:m.status,voteLabel:m.voteLabel}};
}
async function vacateOffices(id) {
  const horizonUpdates=[];
  for await (const old of rows("offices",{ownerEntityId:id})) {
    const office={...old,holderEntityId:null,status:"vacant",holderLabel:"Vacant"};
    await installOffice(office);
    horizonUpdates.push(succession(office));
  }
  const vacancies=horizonUpdates.length;
  // Retain the original electorate and any votes already cast. The inbox
  // stops requesting a decision from someone who can no longer give one.
  for await (const m of rows("motions",{statusKey:"open",tags:[id]})) {
    m.unavailableActorIds=[...m.unavailableActorIds ?? [],id];
    const result=await publish(m);
    horizonUpdates.push(...result.horizonUpdates);
  }
  return {output:{vacancies},horizonUpdates,wordedSummary:"Reviewed offices and outstanding votes for succession."};
}
async function members(charter,selection) {
  const group=charter.collectiveEntityId;
  const weights=new Map();
  let cursor;
  do {
    const page=await bp.queryRelations({rootEntityIds:[group],types:["member_of","holds_office_in"],cursor});
    for (const r of page.items) {
      if (r.toEntityId!==group || selection && !selection.includes(r.fromEntityId)) continue;
      const a=r.attributes;
      if (r.type==="holds_office_in" && (a.validUntilClockMs!=null && input.clockMs>=a.validUntilClockMs ||
        !a.authorityGrants?.some(g=>g.kind==="vote" && (!g.scopeEntityIds || g.scopeEntityIds.includes(group))))) continue;
      if (charter.voteBasis==="trustees" && r.type!=="holds_office_in") continue;
      const weight=charter.voteBasis==="shares" ? a.shareBps : 1;
      if (Number.isSafeInteger(weight) && weight>0) weights.set(r.fromEntityId,weight);
    }
    cursor=page.nextCursor;
  } while(cursor);
  const eligible=[];
  for (const [actorEntityId,weight] of weights) {
    const actor=await bp.readEntity(actorEntityId);
    if (actor?.kind==="person" && actor.aliveOrIntact) eligible.push({actorEntityId,weight,label:actor.canonicalName});
  }
  if (!eligible.length || selection && selection.length!==eligible.length) throw Error("Check voting membership and office powers.");
  return eligible;
}
async function publish(m) {
  const {motionId,collectiveEntityId,title,electorate,votesFor,votesAgainst,unavailableActorIds=[]}=m;
  const pending=m.status==="open" ? electorate.filter(p=>!votesFor.includes(p.actorEntityId)
    && !votesAgainst.includes(p.actorEntityId) && !unavailableActorIds.includes(p.actorEntityId)) : [];
  if (m.status==="open" && !pending.length) m.status="tabled";
  const status=m.status;
  const needsDecisionActorIds=pending.map(p=>p.actorEntityId);
  const decisionLabel=pending.length ? pending.map(p=>p.label).join(", ") : "Vote closed";
  const voteLabel=votesFor.length+" for · "+votesAgainst.length+" against";
  const group="group:"+collectiveEntityId,motion="motion:"+motionId;
  const graphNodes=[
    {id:group,entityId:collectiveEntityId,label:m.groupLabel,summary:"Voting body",rank:0,maxRank:1,domainBadge:{label:"Group",icon:"◆",tone:"info"}},
    {id:motion,label:title,summary:voteLabel,rank:votesFor.length+votesAgainst.length,maxRank:electorate.length,
      domainBadge:{label:labelFor(status),icon:status==="passed" ? "✓" : status==="open" ? "◷" : "×",
        tone:status==="passed" ? "pos" : status==="open" ? "warn" : "neg"}},
  ];
  const graphEdges=[{from:group,to:motion,kind:"deliberation",label:"Considers",polarity:"neutral"}];
  for (const voter of electorate) {
    const actor="person:"+voter.actorEntityId;
    const yes=votesFor.includes(voter.actorEntityId),no=votesAgainst.includes(voter.actorEntityId);
    graphNodes.push({id:actor,entityId:voter.actorEntityId,label:voter.label,summary:"Eligible voter",rank:1,maxRank:1,
      domainBadge:{label:"Voter",icon:"●",tone:"info"}});
    graphEdges.push({from:motion,to:actor,kind:"ballot",label:yes ? "For" : no ? "Against" :
      needsDecisionActorIds.includes(voter.actorEntityId) ? "Awaiting vote" : "Did not vote",
      polarity:yes ? "positive" : no ? "negative" : "neutral"});
  }
  const output={...m,needsDecisionActorIds,decisionLabel,voteLabel,graphNodes,graphEdges};
  await bp.put("motions",motionId,output);
  // The private ballot belongs to a group. Each outstanding invitation
  // belongs to just one voter, with no roster or other members' ballots.
  const waiting=new Set(needsDecisionActorIds);
  for await (const row of rows("pending_votes",{parentRecordId:motionId})) {
    if (!waiting.delete(row.actorEntityId)) await bp.tombstone("pending_votes",JSON.stringify([motionId,row.actorEntityId]));
  }
  for (const actorEntityId of waiting) {
    await bp.put("pending_votes",JSON.stringify([motionId,actorEntityId]),{
      motionId,actorEntityId,title,summary:m.summary,groupLabel:m.groupLabel,status:"open"});
  }
  return {output,wordedSummary:title+" · "+labelFor(status)+" · "+voteLabel,
    horizonUpdates:[{horizonId:"motion:"+motionId,kind:"horizon",title,dueClockMs:m.dueClockMs,
      payload:{collectiveEntityId,motionId,status,needsDecisionActorIds,summary:m.summary}}]};
}
async function proposeMotion(args) {
  const {eligibleActorIds,...proposal}=args;
  const motionId=proposal.motionId ?? key("motion");
  await fresh("motions",motionId);
  const charter=await activeCharter(proposal.collectiveEntityId);
  const actor=await bp.readEntity(proposal.proposerEntityId);
  if (actor?.kind!=="person" || !actor.aliveOrIntact) throw Error("Choose a living proposer.");
  const electorate=await members(charter,eligibleActorIds);
  return publish({...proposal,motionId,groupLabel:charter.label,quorumBps:charter.quorumBps,passThresholdBps:charter.passThresholdBps,
    electorate,votesFor:[],votesAgainst:[],status:"open"});
}
async function castVote({motionId,actorEntityId,vote}) {
  const m=await find("motions",motionId);
  if (m.status!=="open" || !m.needsDecisionActorIds.includes(actorEntityId)) throw Error("No vote is due from this person.");
  if (!(await bp.readEntity(actorEntityId))?.aliveOrIntact) throw Error("Choose a living voter.");
  if (m.dueClockMs!=null && m.dueClockMs<input.clockMs) throw Error("The voting period has ended.");
  (vote==="for" ? m.votesFor : m.votesAgainst).push(actorEntityId);
  let total=0n,yes=0n,no=0n,remaining=0n;
  for (const voter of m.electorate) {
    const w=BigInt(voter.weight);
    total+=w;
    if (m.votesFor.includes(voter.actorEntityId)) yes+=w;
    else if (m.votesAgainst.includes(voter.actorEntityId)) no+=w;
    else if (!m.unavailableActorIds?.includes(voter.actorEntityId)) remaining+=w;
  }
  const cast=yes+no;
  const required=BigInt(m.passThresholdBps),quorum=total*BigInt(m.quorumBps);
  if (cast*10000n>=quorum && yes*10000n>=total*required)
    m.status="passed";
  else if ((yes+remaining)*10000n<total*required) m.status="rejected";
  return publish(m);
}
`;
