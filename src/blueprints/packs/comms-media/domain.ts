// CORE §§9.1–2, 15.3–4. Only put witnessed mail in a device copy. Queueing never changes another inbox.
export const commsSource = `
// Muting moves the count out of active pressure, without marking any mail read.
function pending(t) {
  return t.mutedUnreadCount ?? t.unreadCount;
}
function threadCopy(t) {
  const count = pending(t);
  return {...t,visibleToEntityIds:[t.ownerEntityId],unreadCount:t.muted ? 0 : count,
    mutedUnreadCount:t.muted ? count : undefined,threadStatus:t.muted ? "muted" : count > 0 ? "unread" : "clear"};
}
function messageCopy(m) {
  const {senderEntityId,fromEntityId,...fields} = m;
  const sender = fromEntityId ?? senderEntityId;
  const outgoing = sender === m.ownerEntityId;
  const inboxState = outgoing ? "outgoing" : m.inboxState === "read" ? "read" : "unread";
  const messageState = outgoing ? (m.status === "queued" ? "queued" : "sent") : inboxState;
  return {...fields,...(outgoing ? {senderEntityId:sender} : {fromEntityId:sender}),
    visibleToEntityIds:[m.ownerEntityId],inboxState,messageState};
}
function evolveInbox(row) {
  if (input.tableId === "channel_threads") return threadCopy(row);
  if (input.tableId === "message_records") return messageCopy(row);
  return row;
}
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
  if (t) return {...t,unreadCount:pending(t),mutedUnreadCount:undefined};
  const threadId = args.threadId ?? key("thread");
  await fresh("channel_threads",threadId);
  return {threadId,deviceId:d.deviceId,ownerEntityId:owner,title:args.title,medium:d.medium,
    participantEntityIds:participants,unreadCount:0,muted:false,pinned:false,lastMessageClockMs:clockMs};
}
async function recordWitnesses(messageId,visibleToEntityIds) {
  await bp.put("message_witnesses",messageId,{messageId,lens:"legal_omniscient",visibleToEntityIds});
}
function prepareMessage(t, sender, item, outgoingQueue) {
  const {ownerEntityId,threadId} = t;
  const m = messageCopy({...item,threadId,threadTitle:t.title,ownerEntityId,senderEntityId:sender,
    status:outgoingQueue ? "queued" : sender === ownerEntityId ? "sent" : "delivered"});
  if (m.inboxState === "unread") t.unreadCount = safe(t.unreadCount + 1);
  t.lastMessageClockMs = Math.max(t.lastMessageClockMs,m.clockMs);
  return m;
}
async function append(t, sender, visibleToEntityIds, incoming) {
  if (!t.participantEntityIds.includes(sender) || !visibleToEntityIds.includes(t.ownerEntityId))
    throw Error("Choose a sender in the conversation and a device that received the message.");
  const messageId = args.messageId ?? key("message");
  await fresh("message_records",messageId);
  const m = prepareMessage(t,sender,{messageId,clockMs,body:args.body,messageIndex:args.messageIndex ?? 0,
    sourceArtifactId:args.sourceArtifactId},!incoming);
  await bp.put("channel_threads",t.threadId,threadCopy(t));
  const result = await save("message_records",messageId,m,(incoming ? "Delivered to " : "Queued for ") + t.title + ".");
  if (incoming) await recordWitnesses(messageId,visibleToEntityIds);
  if (m.messageState === "unread" && !t.muted && t.unreadCount === 1) {
    await bp.readEntity(t.ownerEntityId);
    result.salienceSignals = [{actorId:t.ownerEntityId,emitterId:"unread_alert",text:t.title + " · unread"}];
  }
  return result;
}
async function queueMessage() {
  if (args.threadId ? args.deviceId || args.title || args.participantEntityIds :
      !args.deviceId || !args.title || !args.participantEntityIds?.length)
    throw Error("Choose a conversation or enter a device, title and participants.");
  const t = await channel(args.actorEntityId,true);
  return append(t,t.ownerEntityId,[t.ownerEntityId],false);
}
async function deliver() {
  if (args.status) {
    const m = await find("message_records",args.messageId);
    const states = ["queued","sent","delivered","read"];
    if (m.inboxState !== "outgoing" || m.ownerEntityId !== m.senderEntityId || states.indexOf(args.status) <= states.indexOf(m.status)
        || m.sourceArtifactId && (args.sourceArtifactId && m.sourceArtifactId !== args.sourceArtifactId ||
          args.messageIndex != null && (m.messageIndex ?? 0) !== args.messageIndex))
      throw Error("Choose a later receipt for the same outgoing message.");
    const result = await save("message_records",m.messageId,messageCopy({...m,status:args.status,
      sourceArtifactId:m.sourceArtifactId ?? args.sourceArtifactId,messageIndex:args.messageIndex ?? m.messageIndex ?? 0,
      visibleToEntityIds:[m.ownerEntityId]}),"Message " + args.status + ".");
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
    await bp.put("message_records",m.messageId,messageCopy({...m,messageIndex:m.messageIndex ?? 0,
      status:"read",inboxState:"read"}));
  }
  t.unreadCount -= page.items.length;
  if ((t.unreadCount > 0) !== Boolean(page.nextCursor)) throw Error("Refresh the inbox to check the unread count.");
  return save("channel_threads",t.threadId,threadCopy(t),t.unreadCount ? t.unreadCount + " more unread. Continue marking as read." : t.title + " marked as read.");
}
async function preferences() {
  const t = await channel(args.actorEntityId,false);
  if (args.muted == null && args.pinned == null) throw Error("Choose an alert or pin setting.");
  t.muted = args.muted ?? t.muted;
  t.pinned = args.pinned ?? t.pinned;
  return save("channel_threads",t.threadId,threadCopy(t),"Updated preferences for " + t.title + ".");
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
  return publishNotice(args,clockMs);
}
async function publishNotice(args,publishedAt,extracted=false) {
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
  const {recipients,nextRecipientIndex,hasMore} = extracted
    ? {recipients:visibleToEntityIds,nextRecipientIndex:visibleToEntityIds.length,hasMore:false}
    : recipientBatch(visibleToEntityIds,old?.nextRecipientIndex);
  // Project from a fixed list of public fields. Neither the signer nor the
  // delivery cursor nor any other witness belongs in a reader's copy.
  const {outletLabel,medium,headline,body,audienceScope,collectiveEntityId} = old || args;
  const publication = {outletLabel,medium,headline,body,audienceScope,collectiveEntityId,status:"published",
    sourceArtifactId:old?.sourceArtifactId ?? args.sourceArtifactId,publishedClockMs:old?.publishedClockMs ?? publishedAt};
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
function nonblank(value) {
  return typeof value === "string" && value.trim() ? value : undefined;
}
function orderedMessages(data) {
  const {payload,participants,transcript} = data;
  const list = payload?.messages?.length && Array.isArray(payload.messages) ? payload.messages : [payload];
  return list.map((part,messageIndex) => {
    const body = nonblank(part) ?? nonblank(part?.body) ?? nonblank(part?.text) ?? nonblank(part?.content)
      ?? nonblank(part?.transcript) ?? (list.length === 1 ? nonblank(transcript) : undefined);
    if (!body) throw Error("Each message needs its own text.");
    const sender = nonblank(part?.senderEntityId) ?? nonblank(part?.fromEntityId) ?? nonblank(participants.senderEntityId);
    return {sender,body,messageIndex};
  });
}
async function importConversation(device,data,messages,readers) {
  const {sourceArtifactId,participants,title,turnSeq,beatIndex} = data;
  const {deviceId,ownerEntityId,medium} = device;
  const channelId = nonblank(participants.channelId);
  // Reuse an addressed local thread only on its own device. Never copy
  // another device's private title, preferences or read acknowledgements.
  const local = channelId && (await bp.query("channel_threads",{limit:1,
    filters:{recordId:channelId,ownerEntityId,parentRecordId:deviceId}})).items[0]?.data;
  const threadId = local?.deviceId === deviceId && local.ownerEntityId === ownerEntityId ? channelId :
    JSON.stringify(["channel",deviceId,channelId ?? sourceArtifactId]);
  const prior = threadId === channelId ? local : (await bp.get("channel_threads",threadId))?.data;
  if (prior && (prior.ownerEntityId !== ownerEntityId || prior.deviceId !== deviceId))
    throw Error("This conversation belongs to another device.");
  const t = prior ? {...prior,unreadCount:pending(prior),mutedUnreadCount:undefined} :
    {threadId,deviceId,ownerEntityId,title,medium,participantEntityIds:[ownerEntityId],
      unreadCount:0,muted:false,pinned:false,lastMessageClockMs:data.clockMs};
  const participantsHere = new Set(t.participantEntityIds);
  const additions = [];
  // A manual delivery may already have the same source under another
  // message ID. Seek the compound index in host-sized pages before writing.
  for (let i=0;i<messages.length;i+=50) {
    const page = messages.slice(i,i+50);
    const uniqueKey = page.map(m=>JSON.stringify([threadId,sourceArtifactId,m.messageIndex]));
    const existing = new Set();
    for await (const m of rows("message_records",{uniqueKey})) existing.add(m.messageIndex);
    for (const {sender,body,messageIndex} of page) {
      if (existing.has(messageIndex)) continue;
      if (sender) participantsHere.add(sender);
      const messageId = JSON.stringify(["message",threadId,sourceArtifactId,String(messageIndex).padStart(16,"0")]);
      additions.push(prepareMessage(t,sender,{messageId,body,sourceArtifactId,messageIndex,turnSeq,beatIndex,
        clockMs:data.clockMs},false));
    }
  }
  if (!additions.length) return 0;
  if (additions.some(m=>m.senderEntityId===ownerEntityId) && Array.isArray(participants.recipientEntityIds)) {
    for (const id of participants.recipientEntityIds) if (nonblank(id)) participantsHere.add(id);
  }
  t.participantEntityIds = [...participantsHere];
  await bp.put("channel_threads",threadId,threadCopy(t));
  for (const m of additions) {
    await bp.put("message_records",m.messageId,m);
    await recordWitnesses(m.messageId,readers);
  }
  return additions.length;
}
function normalizeDeviceMedium(raw,archetype) {
  const medium = nonblank(raw)?.trim().replace(/\\s+/g," ").toLowerCase();
  switch (medium) {
    case "text message": case "sms": case "imsg": case "chat": case "group chat":
    case "encrypted messenger": case "phone": return "phone";
    case "console": case "terminal": return "terminal";
    case "telegraph": case "wire": case "carrier": return "carrier";
    case "radio": case "intercom": return medium;
    case "mail": case "letter": case "post": return "mail";
    case "courier": case "dispatch": return "courier";
    default: return archetype === "MessageThread" ? "phone" : medium;
  }
}
async function syncExtractedArtifact() {
  const data = event.data;
  if (!["MessageThread","TransmissionLog","BroadcastClip"].includes(data?.archetype)) return {};
  const {archetype,sourceArtifactId,participants,payload,title,transcript} = data;
  const list = participants?.visibleToEntityIds;
  if (!Array.isArray(list) || !list.length) return {};
  if (!nonblank(sourceArtifactId) || list.some(id=>!nonblank(id))) throw Error("Check the source and its witnesses.");
  const readers = [...new Set(list)];
  if (archetype === "BroadcastClip") {
    const uniqueKey = JSON.stringify([sourceArtifactId,"master"]);
    if (await bp.count("broadcast_feeds",{filters:{uniqueKey}})) return {output:{copies:0}};
    const body = nonblank(payload?.body) ?? nonblank(transcript) ?? nonblank(payload?.summary) ?? nonblank(payload?.text);
    if (!body) throw Error("The broadcast needs a transcript.");
    const publication = {sourceArtifactId,visibleToEntityIds:readers,body,headline:nonblank(payload?.headline) ?? title,
      outletLabel:nonblank(payload?.outletLabel) ?? title,medium:participants.medium,
      audienceScope:nonblank(payload?.audienceScope) ?? "Witnesses"};
    return publishNotice(publication,data.clockMs,true);
  }
  const messages = orderedMessages(data);
  const expectedMedium = normalizeDeviceMedium(participants.medium, archetype);
  let copies = 0;
  for (let i=0;i<readers.length;i+=50) {
    const ownerEntityId = readers.slice(i,i+50);
    for await (const device of rows("comm_devices",{ownerEntityId,statusKey:"active"})) {
      if (device.status !== "active" || !ownerEntityId.includes(device.ownerEntityId) ||
          expectedMedium && expectedMedium !== device.medium) continue;
      copies += await importConversation(device,data,messages,readers);
    }
  }
  return {output:{sourceArtifactId,copies},wordedSummary:"Messages received · " + copies};
}
`;
