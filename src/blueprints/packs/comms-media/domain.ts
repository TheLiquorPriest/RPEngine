// CORE §§9.1–2, 15.3–4. Only put witnessed mail in a device copy. Queueing never changes another inbox.
export const commsSource = `
async function register() {
  if (args.targetEntityId) {
    const d = await find("comm_devices",args.deviceId);
    const contactId = args.contactId ?? key("contact");
    const old = (await bp.get("contact_entries",contactId))?.data;
    if (old && old.deviceId !== d.deviceId) throw Error("Choose a contact from this address book.");
    return save("contact_entries",contactId,{...args,contactId,ownerEntityId:d.ownerEntityId},"Saved " + args.displayName + ".");
  }
  const deviceId = args.deviceId ?? key("device");
  const old = (await bp.get("comm_devices",deviceId))?.data;
  if (old && (old.ownerEntityId !== args.ownerEntityId || old.medium !== args.medium))
    throw Error("Register a separate device to keep the existing correspondence private.");
  if ((await bp.readEntity(args.ownerEntityId))?.kind !== "person") throw Error("Choose a person for this device.");
  return save("comm_devices",deviceId,{...args,deviceId},"Registered " + args.label + ".");
}
async function channel(actor, create, receiving = false) {
  const t = !args.deviceId && await find("channel_threads",args.threadId);
  if (!t && !create) throw Error("Select a conversation.");
  const d = await find("comm_devices",t ? t.deviceId : args.deviceId);
  if (d.status === "lost" || d.status === "retired" || receiving && d.status !== "active")
    throw Error("This device is unavailable.");
  const owner = d.ownerEntityId;
  const participants = t ? t.participantEntityIds : args.participantEntityIds;
  if (actor && actor !== owner || t && t.ownerEntityId !== owner || !participants.includes(owner))
    throw Error("Choose a conversation on your own device.");
  if (t) return t;
  const threadId = args.threadId ?? key("thread");
  await fresh("channel_threads",threadId);
  return {threadId,deviceId:d.deviceId,ownerEntityId:owner,title:args.title,medium:d.medium,
    participantEntityIds:participants,unreadCount:0,muted:false,pinned:false,lastMessageClockMs:clockMs};
}
async function recordWitnesses(messageId,visibleToEntityIds) {
  await bp.put("message_witnesses",messageId,{messageId,lens:"legal_omniscient",visibleToEntityIds});
}
async function append(t, sender, visibleToEntityIds, incoming) {
  const {ownerEntityId,threadId,participantEntityIds} = t;
  if (!participantEntityIds.includes(sender) || !visibleToEntityIds.includes(ownerEntityId))
    throw Error("Choose a sender in the conversation and a device that received the message.");
  const messageId = args.messageId ?? key("message");
  await fresh("message_records",messageId);
  const unread = incoming && ownerEntityId !== sender;
  if (unread) t.unreadCount = safe(t.unreadCount + 1);
  await bp.put("channel_threads",threadId,{...t,lastMessageClockMs:clockMs});
  const m = {threadId,threadTitle:t.title,messageId,ownerEntityId,senderEntityId:sender,
    visibleToEntityIds:[ownerEntityId],clockMs,body:args.body,messageIndex:args.messageIndex ?? 0,
    sourceArtifactId:args.sourceArtifactId,status:incoming ? "delivered" : "queued",inboxState:unread ? "unread" : "outgoing"};
  const result = await save("message_records",messageId,m,(incoming ? "Delivered to " : "Queued for ") + t.title + ".");
  if (incoming) await recordWitnesses(messageId,visibleToEntityIds);
  if (unread && !t.muted) {
    await bp.readEntity(ownerEntityId);
    result.salienceSignals = [{actorId:ownerEntityId,emitterId:"unread_alert",text:t.title + " · unread"}];
  }
  return result;
}
async function queueMessage() {
  const t = await channel(args.actorEntityId,true);
  return append(t,t.ownerEntityId,[t.ownerEntityId],false);
}
async function deliver() {
  if (args.status) {
    const m = await find("message_records",args.messageId);
    const states = ["queued","sent","delivered","read"];
    if (m.inboxState !== "outgoing" || states.indexOf(args.status) <= states.indexOf(m.status)
        || m.sourceArtifactId && (args.sourceArtifactId && m.sourceArtifactId !== args.sourceArtifactId ||
          args.messageIndex != null && (m.messageIndex ?? 0) !== args.messageIndex))
      throw Error("Choose a later receipt for the same outgoing message.");
    const result = await save("message_records",m.messageId,{...m,status:args.status,
      sourceArtifactId:m.sourceArtifactId ?? args.sourceArtifactId,messageIndex:args.messageIndex ?? m.messageIndex ?? 0,
      visibleToEntityIds:[m.ownerEntityId]},"Message " + args.status + ".");
    if (args.visibleToEntityIds) {
      const prior = (await bp.get("message_witnesses",m.messageId))?.data;
      const witnesses = new Set(prior?.visibleToEntityIds ?? m.visibleToEntityIds);
      for (const id of args.visibleToEntityIds) witnesses.add(id);
      await recordWitnesses(m.messageId,Array.from(witnesses));
    }
    return result;
  }
  const t = await channel(null,true,true);
  return append(t,args.senderEntityId,args.visibleToEntityIds,true);
}
async function markRead() {
  const t = await channel(args.actorEntityId,false);
  // Each restricted write also reads the old and new versions through the viewer boundary.
  // Keep room within the 64-query envelope and leave an explicit unread continuation.
  const page = await bp.query("message_records",{filters:{parentRecordId:t.threadId,statusKey:"unread"},limit:16});
  for (const {data:m} of page.items) {
    if (m.ownerEntityId !== t.ownerEntityId || !m.visibleToEntityIds.includes(t.ownerEntityId))
      throw Error("This message belongs to a different inbox.");
    await bp.put("message_records",m.messageId,{...m,messageIndex:m.messageIndex ?? 0,
      visibleToEntityIds:[t.ownerEntityId],status:"read",inboxState:"read"});
  }
  t.unreadCount -= page.items.length;
  if ((t.unreadCount > 0) !== Boolean(page.nextCursor)) throw Error("Refresh the inbox to check the unread count.");
  return save("channel_threads",t.threadId,t,t.unreadCount ? t.unreadCount + " more unread. Continue marking as read." : t.title + " marked as read.");
}
async function preferences() {
  const t = await channel(args.actorEntityId,false);
  if (args.muted == null && args.pinned == null) throw Error("Choose an alert or pin setting.");
  t.muted = args.muted ?? t.muted;
  t.pinned = args.pinned ?? t.pinned;
  return save("channel_threads",t.threadId,t,"Updated preferences for " + t.title + ".");
}
async function queueNotice() {
  const {actorEntityId,...notice} = args;
  if (!await holdsOfficeIn(actorEntityId,notice.collectiveEntityId,"comms_broadcast",notice.collectiveEntityId))
    throw Error("You need permission to publish for this organization.");
  const broadcastId = key("notice");
  return save("broadcast_feeds",broadcastId,{...notice,broadcastId,ownerEntityId:actorEntityId,
    status:"queued",visibleToEntityIds:[actorEntityId]},"Queued " + notice.headline + " for publication.");
}
async function publish() {
  const old = args.broadcastId && await find("broadcast_feeds",args.broadcastId);
  const continuing = old?.lens === "legal_omniscient" && old.hasMore;
  if (old && (args.visibleToEntityIds ? old.status !== "queued" : !continuing))
    throw Error("Choose a queued notice or a publication awaiting delivery.");
  const broadcastId = args.broadcastId ?? key("broadcast");
  const publisherEntityId = continuing ? old.publisherEntityId : old?.ownerEntityId;
  if (old?.collectiveEntityId &&
      !await holdsOfficeIn(publisherEntityId,old.collectiveEntityId,"comms_broadcast",old.collectiveEntityId))
    throw Error("The publisher needs a current appointment with permission to publish.");
  const visibleToEntityIds = continuing ? old.visibleToEntityIds : args.visibleToEntityIds;
  const {recipients,nextRecipientIndex,hasMore} = recipientBatch(visibleToEntityIds,old?.nextRecipientIndex);
  // Project from a fixed list of public fields. Neither the signer nor the
  // delivery cursor nor any other witness belongs in a reader's copy.
  const {outletLabel,medium,headline,body,audienceScope,collectiveEntityId} = old || args;
  const publication = {outletLabel,medium,headline,body,audienceScope,collectiveEntityId,status:"published",
    sourceArtifactId:old?.sourceArtifactId ?? args.sourceArtifactId,publishedClockMs:old?.publishedClockMs ?? clockMs};
  const item = {...publication,broadcastId,lens:"legal_omniscient",copyScope:"master",publisherEntityId,
    visibleToEntityIds,nextRecipientIndex,hasMore};
  const result = await save("broadcast_feeds",broadcastId,item,hasMore ? "Delivery in progress · " + headline : "Published " + headline + ".");
  for (const observerEntityId of recipients) {
    const copy = key("broadcast");
    await bp.put("broadcast_feeds",copy,{...publication,broadcastId:copy,copyScope:"reader:" + observerEntityId,
      ownerEntityId:observerEntityId,visibleToEntityIds:[observerEntityId]});
  }
  return result;
}
`;
