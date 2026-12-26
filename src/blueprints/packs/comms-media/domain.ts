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
async function append(t, sender, visibleToEntityIds, incoming) {
  const {ownerEntityId,threadId,participantEntityIds} = t;
  if (!participantEntityIds.includes(sender) || !visibleToEntityIds.includes(ownerEntityId))
    throw Error("Choose a sender in the conversation and a device that received the message.");
  const messageId = args.messageId ?? key("message");
  await fresh("message_records",messageId);
  const unread = incoming && ownerEntityId !== sender;
  if (unread) t.unreadCount = safe(t.unreadCount + 1);
  await bp.put("channel_threads",threadId,{...t,lastMessageClockMs:clockMs});
  const m = {threadId,threadTitle:t.title,messageId,ownerEntityId,senderEntityId:sender,visibleToEntityIds,clockMs,body:args.body,
    sourceArtifactId:args.sourceArtifactId,status:incoming ? "delivered" : "queued",inboxState:unread ? "unread" : "outgoing"};
  const result = await save("message_records",messageId,m,(incoming ? "Delivered to " : "Queued for ") + t.title + ".");
  if (unread && !t.muted) {
    await bp.readEntity(ownerEntityId);
    result.salienceSignals = [{actorId:ownerEntityId,emitterId:"unread_alert",text:t.title + " · A message is waiting for me."}];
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
        || m.sourceArtifactId && args.sourceArtifactId && m.sourceArtifactId !== args.sourceArtifactId)
      throw Error("Choose a later receipt for the same outgoing message.");
    return save("message_records",m.messageId,{...m,...args},"Message " + args.status + ".");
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
    await bp.put("message_records",m.messageId,{...m,status:"read",inboxState:"read"});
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
  await requireOffice(actorEntityId,notice.collectiveEntityId,["comms_broadcast","speak_for"],[]);
  const broadcastId = key("notice");
  return save("broadcast_feeds",broadcastId,{...notice,broadcastId,ownerEntityId:actorEntityId,
    status:"queued",visibleToEntityIds:[actorEntityId]},"Queued " + notice.headline + " for publication.");
}
async function publish() {
  const old = args.broadcastId && await find("broadcast_feeds",args.broadcastId);
  if (old) {
    if (old.status !== "queued") throw Error("This notice has already been published.");
    await requireOffice(old.ownerEntityId,old.collectiveEntityId,["comms_broadcast","speak_for"],[]);
  }
  const broadcastId = args.broadcastId ?? key("broadcast");
  const item = {...old,...args,broadcastId,status:"published",publishedClockMs:clockMs};
  // The author of the queued copy isn't necessarily in the publication audience.
  delete item.ownerEntityId;
  return save("broadcast_feeds",broadcastId,item,"Published " + item.headline + ".");
}
`;
