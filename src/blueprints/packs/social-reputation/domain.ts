// CORE §§9, 15.4. Follow only introductions in the same observer's notebook.
// No reader projection ever contains the original source, truth assessment or the rest of the audience.
export const socialSource = `
function impressionId(observer,person) { return JSON.stringify([observer,person]); }
async function remembered(person) {
  const i = await find("relationship_impressions",impressionId(args.actorEntityId,person));
  if (i.observerEntityId !== args.actorEntityId || i.targetEntityId !== person)
    throw Error("Choose a person you remember.");
  return i;
}
async function noteImpression() {
  const {actorEntityId:observerEntityId,...feelings} = args;
  if (observerEntityId === feelings.targetEntityId) throw Error("Choose someone else.");
  if (feelings.introducedByEntityId) {
    if (feelings.introducedByEntityId === feelings.targetEntityId) throw Error("Choose a different person for the introduction.");
    await remembered(feelings.introducedByEntityId);
  }
  const id = impressionId(observerEntityId,feelings.targetEntityId);
  return save("relationship_impressions",id,{...feelings,impressionId:id,observerEntityId,updatedClockMs:clockMs},
    "Saved your impression of " + feelings.targetLabel + ".");
}
async function traceBridge() {
  const person = await remembered(args.targetEntityId);
  if (!person.introducedByEntityId) throw Error("No introduction is recorded in your notes.");
  const bridge = await remembered(person.introducedByEntityId);
  return {output:{contact:person.targetLabel,through:bridge.targetLabel,introduction:person.privateSummary},
    wordedSummary:person.targetLabel + " through " + bridge.targetLabel + "."};
}
async function flagReport() {
  const rumor = args.kind === "rumor";
  const table = rumor ? "rumor_waves" : "press_items";
  const item = await find(table,args.recordId);
  const readers = rumor ? item.heardByEntityIds : item.visibleToEntityIds;
  if (item.observerEntityId !== args.actorEntityId || !readers.includes(args.actorEntityId))
    throw Error("Choose a report you have received.");
  await bp.put(table,args.recordId,{...item,...(rumor && {updatedClockMs:clockMs}),flagged:args.flagged,flagNote:args.note});
  return {output:{headline:item.headline,flagged:args.flagged},wordedSummary:(args.flagged ? "Flagged " : "Unflagged ") + item.headline + "."};
}
async function pendingDelivery(table,id) {
  const master = await find(table,id);
  if (master.lens !== "legal_omniscient" || !master.hasMore)
    throw Error("Choose a report still awaiting delivery.");
  return master;
}
async function seedRumor() {
  const rumorId = args.rumorId ?? key("rumor");
  if (args.heardByEntityIds) await fresh("rumor_waves",rumorId);
  const facts = args.heardByEntityIds ? args : await pendingDelivery("rumor_waves",rumorId);
  const {recipients,nextRecipientIndex,hasMore} = recipientBatch(facts.heardByEntityIds,facts.nextRecipientIndex);
  const result = await save("rumor_waves",rumorId,{...facts,rumorId,updatedClockMs:clockMs,lens:"legal_omniscient",nextRecipientIndex,hasMore},
    hasMore ? "Rumor still spreading." : "Recorded a rumor.");
  for (const observerEntityId of recipients) {
    const copy = key("heard");
    // No observer learns a hidden subject's identity from the pressure predicate.
    const subject = observerEntityId === facts.scandalSubjectEntityId;
    await bp.put("rumor_waves",copy,{rumorId:copy,updatedClockMs:clockMs,observerEntityId,heardByEntityIds:[observerEntityId],
      headline:facts.headline,claimText:facts.claimText,status:facts.status,flagged:false,
      scandalSubjectEntityId:subject ? observerEntityId : undefined});
    if (subject) {
      await live(observerEntityId,"person");
      result.salienceSignals = [{actorId:observerEntityId,emitterId:"scandal",text:facts.headline}];
    }
  }
  return result;
}
async function publishPress() {
  const itemId = args.itemId ?? key("publication");
  const facts = args.itemId ? await pendingDelivery("press_items",itemId) : args;
  if (!facts.visibleToEntityIds.length) throw Error("Choose who has seen this report.");
  const {recipients,nextRecipientIndex,hasMore} = recipientBatch(facts.visibleToEntityIds,facts.nextRecipientIndex);
  const {outletLabel,headline,summary,subjectEntityIds,tone,sourceArtifactId,publishedClockMs = clockMs} = facts;
  const article = {outletLabel,headline,summary,subjectEntityIds,tone,sourceArtifactId,publishedClockMs};
  await bp.put("press_items",itemId,{...article,itemId,visibleToEntityIds:facts.visibleToEntityIds,
    lens:"legal_omniscient",nextRecipientIndex,hasMore});
  for (const observerEntityId of recipients) {
    const copy = key("press");
    await bp.put("press_items",copy,{...article,visibleToEntityIds:[observerEntityId],observerEntityId,itemId:copy,flagged:false});
  }
  return {output:{itemId,headline,readers:nextRecipientIndex,hasMore},
    wordedSummary:hasMore ? "Delivery in progress · " + headline : "Published " + headline + "."};
}
async function updateStanding() {
  const {visibleToEntityIds = [],...fields} = args;
  if (!fields.publiclyKnown && visibleToEntityIds.length) throw Error("Keep a private standing with its subject.");
  const actorId = fields.actorEntityId;
  await live(actorId,"person");
  await live(fields.collectiveOrPlaceId,"collective","place");
  const trackId = JSON.stringify([actorId,fields.collectiveOrPlaceId,fields.label]);
  const previous = (await bp.get("standing_tracks",trackId))?.data;
  const result = await save("standing_tracks",trackId,{...fields,trackId,useGrants:visibleToEntityIds},
    "Updated " + fields.label + " · " + fields.reputationLabel);
  if (fields.reputationLabel !== previous?.reputationLabel)
    result.salienceSignals = [{actorId,emitterId:"reputation_change",text:fields.label + " · " + fields.reputationLabel}];
  return result;
}
`;
