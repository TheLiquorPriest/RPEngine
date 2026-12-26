// CORE §§9.2, 15.3–4. A deadline changes urgency. Only a witnessed outcome can settle a promise.
export const oathSource = `
function projectVow(c) {
  const revealed = c.lens === "presumed_self";
  const visibleToEntityIds = revealed ? [c.holderEntityId] : [];
  const geometry = mapPoint(c.geometry,c.title,{entityId:c.placeId,visibleToEntityIds,lastKnownBy:visibleToEntityIds});
  return {...c,hidden:!revealed,revealed,geometry};
}
function horizon(c) {
  const known = c.lens === "presumed_self";
  return {horizonId:"commitment:" + c.commitmentId,kind:c.kind === "quest_thread" ? "quest" : "thread",
    title:c.title,dueClockMs:c.dueClockMs,discoveredBySeatIds:known ? [c.holderEntityId] : [],
    // Horizon payloads merge with the prior revision. Clear links omitted at discovery.
    payload:{commitmentId:c.commitmentId,storyPromiseId:c.storyPromiseId ?? null,status:c.status,overdue:c.overdue,
      weight:c.weight,termsSummary:c.termsSummary,publicVisibility:c.publicVisibility,shown:known ? "holder" : "none"}};
}
async function storeVow(c,summary) {
  if (c.geometry && !c.placeId) throw Error("Choose a place for the map marker.");
  if (c.kind.startsWith("favor_") && (!c.counterpartyEntityId || c.counterpartyEntityId === c.holderEntityId))
    throw Error("Choose who owes or holds this favor.");
  c = projectVow(c);
  c.pendingDueClockMs = c.status === "active" && !c.overdue ? c.dueClockMs : undefined;
  c.pressureGroup = c.lens === "presumed_self" && c.status === "active" && c.dueClockMs != null
    ? (c.kind.startsWith("favor_") ? "favor_due" : "vow_due") : undefined;
  const result = await save("commitment_records",c.commitmentId,c,summary);
  return {...result,horizonUpdates:[horizon(c)]};
}
async function makeVow() {
  const {actorEntityId:holderEntityId,...terms} = args;
  return storeVow({...terms,holderEntityId,commitmentId:key("vow"),status:"active",lens:"presumed_self",overdue:false},
    "Recorded " + terms.title + ".");
}
async function registerQuest() {
  const {discoveredByHolder = false,commitmentId = key("quest"),...fields} = args;
  const old = (await bp.get("commitment_records",commitmentId))?.data;
  if (old && (old.holderEntityId !== fields.holderEntityId || old.kind !== fields.kind ||
      old.lens !== "legal_omniscient" || !discoveredByHolder))
    throw Error("Choose a hidden commitment of this holder to reveal.");
  if (!discoveredByHolder && fields.publicVisibility) throw Error("Keep a hidden quest private.");
  if (old && old.dueClockMs !== fields.dueClockMs) throw Error("Preserve the original deadline on discovery.");
  // Only a steward may derive a pin from a disclosed place. A personal
  // promise cannot turn a place identifier into new spatial knowledge.
  if (fields.placeId && !fields.geometry) fields.geometry = (await bp.readEntity(fields.placeId))?.physicalParent?.pose?.posM;
  // Only the explicitly disclosed terms cross into the holder's journal.
  return storeVow({...fields,commitmentId,status:old?.status ?? "active",overdue:old?.overdue ?? false,
    lens:discoveredByHolder ? "presumed_self" : "legal_omniscient"},
    discoveredByHolder ? "Discovered " + fields.title + "." : "Recorded a hidden commitment.");
}
async function activeVow(personal) {
  const c = await find("commitment_records",args.commitmentId);
  if (c.status !== "active" || personal && (c.holderEntityId !== args.actorEntityId || c.hidden || c.revealed === false || c.lens !== "presumed_self"))
    throw Error("Choose an active commitment you hold.");
  return c;
}
async function settleFavor() {
  const c = await activeVow(true);
  if (!c.kind.startsWith("favor_")) throw Error("Choose a favor you owe or hold.");
  return storeVow({...c,status:args.outcome,resolution:args.resolution,overdue:false},"Settled " + c.title + ".");
}
async function breach() {
  const c = await activeVow(false);
  return storeVow({...c,status:"broken",resolution:args.resolution,overdue:false},"Recorded a breach of " + c.title + ".");
}
async function updateMilestone() {
  const c = await activeVow(true);
  if (c.kind.startsWith("favor_")) throw Error("Settle the favor directly.");
  const {ordinal,label,completed,note} = args;
  const milestoneId = JSON.stringify([c.commitmentId,ordinal]);
  const item = {milestoneId,commitmentId:c.commitmentId,ordinal,label,completed,note};
  const result = await save("milestone_entries",milestoneId,item,c.title + " · " + label);
  if (args.final) {
    if (!completed) throw Error("Complete the final milestone first.");
    const done = await storeVow({...c,status:"fulfilled",resolution:label,overdue:false},"Fulfilled " + c.title + ".");
    return {...done,output:item};
  }
  return result;
}
async function deadlines() {
  const actorId = event.entityId;
  const horizonUpdates = [], salienceSignals = [];
  // A horizon update costs a second write in this same envelope.
  for (const c of await dueBatch("commitment_records","pendingDueClockMs",16)) {
    c.overdue = true;
    delete c.pendingDueClockMs;
    await bp.put("commitment_records",c.commitmentId,projectVow(c));
    horizonUpdates.push(horizon(c));
  }
  for (const emitterId of ["favor_due","vow_due"]) {
    const c = await firstDeadline("commitment_records",emitterId);
    if (c?.lens === "presumed_self" && !c.hidden && c.revealed !== false) salienceSignals.push({actorId,emitterId,
      text:c.title + " · " + (c.overdue ? "overdue" : "due")});
  }
  const hasMore = (await dueBatch("commitment_records","pendingDueClockMs",1)).length > 0;
  return {horizonUpdates,salienceSignals,output:{newlyDue:horizonUpdates.length,hasMore},
    wordedSummary:"Commitments reaching their deadline · " + horizonUpdates.length};
}
`;
