// CORE §§9.2, 15.3–4. A deadline changes urgency. Only a witnessed outcome can settle a promise.
export const oathSource = `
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
  // Only the explicitly disclosed terms cross into the holder's journal.
  return storeVow({...fields,commitmentId,status:old?.status ?? "active",overdue:old?.overdue ?? false,
    lens:discoveredByHolder ? "presumed_self" : "legal_omniscient"},
    discoveredByHolder ? "Discovered " + fields.title + "." : "Recorded a hidden commitment.");
}
async function activeVow(personal) {
  const c = await find("commitment_records",args.commitmentId);
  if (c.status !== "active" || personal && (c.holderEntityId !== args.actorEntityId || c.lens !== "presumed_self"))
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
  const horizonUpdates = [], urgent = new Map();
  for await (const c of rows("commitment_records",{ownerEntityId:actorId,statusKey:"active"})) {
    if (c.dueClockMs == null) continue;
    const due = c.dueClockMs <= clockMs;
    if (due && !c.overdue) {
      c.overdue = true;
      await bp.put("commitment_records",c.commitmentId,c);
      horizonUpdates.push(horizon(c));
    }
    if (c.lens !== "presumed_self") continue;
    const emitterId = c.kind.startsWith("favor_") ? "favor_due" : "vow_due";
    const prior = urgent.get(emitterId);
    if (!prior || c.dueClockMs < prior.dueClockMs) urgent.set(emitterId,c);
  }
  const salienceSignals = Array.from(urgent,([emitterId,c]) => ({actorId,emitterId,
    text:c.title + (c.overdue ? " is overdue. " : " is coming due. ") + c.termsSummary}));
  return {horizonUpdates,salienceSignals,output:{newlyDue:horizonUpdates.length},
    wordedSummary:"Commitments reaching their deadline · " + horizonUpdates.length};
}
`;
