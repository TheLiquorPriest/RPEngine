// CORE §§9, 15.3–4 and UX §§13.3–4. A channel is a device owner's copy. Participants are never read grants.
import { arr, bool, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { entity, guestTools, integer, link, natural, panel, record } from "../economy-core/authoring";
import { ledger, rules, verb, workspaceAudiences } from "../sheets/authoring";
import { officeSource } from "../properties-strongholds/domain";
import type { BlueprintWorkspaceMeta } from "..";
import { commsSource } from "./domain";

const id = "comms-media";
const archetypes = ["MessageThread","PaperDocument","TransmissionLog","BroadcastClip"] as const;
export const v53Meta = {
  suiteId: "communications", workspaceAppId: "comms-broadcasts", mapOverlayProjections: [],
  artifactContracts: archetypes.map(archetype => ({
    archetype, tableId: archetype === "BroadcastClip" ? "broadcast_feeds" : "message_records",
    witnessField: "visibleToEntityIds" as const, sourceField: "sourceArtifactId" as const,
  })),
  pressureEmitters: [{ emitterId: "unread_alert", tableId: "channel_threads", actorField: "ownerEntityId",
    field: "unreadCount", requires: { muted: false } }],
  povAuthorityGrants: ["comms_broadcast","speak_for"],
} as const satisfies BlueprintWorkspaceMeta;

const medium = oneOf(["phone","radio","mail","courier","terminal","intercom","carrier"]);
const witnesses = arr(text,{ uniqueItems: true, minItems: 1 });
const deviceFields = {
  ownerEntityId: text, itemEntityId: link, medium, label: text, addressHandle: text,
  status: oneOf(["active","offline","lost","retired"]),
};
const device = obj({ ...deviceFields, deviceId: text });
const contactFields = { deviceId: text, targetEntityId: text, displayName: text, handle: text, notes: opt(text) };
const contact = obj({ ...contactFields, ownerEntityId: text, contactId: text });
const newThread = { deviceId: text, title: text, participantEntityIds: witnesses };
const thread = obj({ ...newThread, threadId: text, ownerEntityId: text, medium,
  unreadCount: natural, muted: bool(), pinned: bool(), lastMessageClockMs: integer });
const delivery = oneOf(["queued","sent","delivered","read"]);
const message = obj({
  messageId: text, threadId: text, ownerEntityId: text, senderEntityId: text, visibleToEntityIds: witnesses,
  threadTitle: text, body: text, status: delivery, clockMs: integer, sourceArtifactId: opt(text),
  inboxState: oneOf(["unread","read","outgoing"]),
});
const notice = { outletLabel: text, medium: text, headline: text, body: text, audienceScope: text };
const feed = obj({ ...notice, broadcastId: text, collectiveEntityId: opt(text), ownerEntityId: opt(text),
  visibleToEntityIds: witnesses, status: oneOf(["queued","published"]), publishedClockMs: opt(integer), sourceArtifactId: opt(text) });
const inThread = { actorEntityId: text, threadId: text };
const incoming = { senderEntityId: text, body: text, visibleToEntityIds: witnesses, sourceArtifactId: opt(text), messageId: opt(text) };
const ownerIndex = { ownerEntityId: "ownerEntityId" };
const deviceRef = record("deviceId","comm_devices","cascade");

export const commsMediaBlueprint = defineBlueprint({
  ...rules(id,"Messages and broadcasts","Keep contacts, send messages and follow the news on your devices."),
  components: [], guestSource: guestTools + officeSource + commsSource,
  tables: [
    defineBlueprintTable({ tableId: "comm_devices", schema: device, uniqueBy: "deviceId",
      indexMap: { ...ownerIndex, targetEntityId: "itemEntityId", sortText: "label", statusKey: "status" },
      refs: [entity("ownerEntityId"),entity("itemEntityId")], omnibarIndex: { label: "label", subtitle: "addressHandle" } }),
    defineBlueprintTable({ tableId: "contact_entries", schema: contact, uniqueBy: ["deviceId","handle"],
      indexMap: { ...ownerIndex, targetEntityId: "targetEntityId", parentRecordId: "deviceId", sortText: "displayName" },
      refs: [deviceRef,entity("ownerEntityId"),entity("targetEntityId")], omnibarIndex: { label: "displayName", subtitle: "handle" } }),
    defineBlueprintTable({ tableId: "channel_threads", schema: thread, uniqueBy: "threadId",
      indexMap: { ...ownerIndex, parentRecordId: "deviceId", sortText: "title", numA: "lastMessageClockMs", numB: "unreadCount" },
      refs: [deviceRef,entity("ownerEntityId")], omnibarIndex: { label: "title", subtitle: "medium" } }),
    defineBlueprintTable({ tableId: "message_records", schema: message, uniqueBy: ["threadId","sourceArtifactId"],
      indexMap: { ...ownerIndex, parentRecordId: "threadId", targetEntityId: "senderEntityId", statusKey: "inboxState",
        numA: "clockMs", sortText: "threadTitle" },
      refs: [record("threadId","channel_threads","cascade"),entity("ownerEntityId"),entity("senderEntityId")],
      omnibarIndex: { label: "threadTitle", subtitle: "status" } }),
    defineBlueprintTable({ tableId: "broadcast_feeds", schema: feed, uniqueBy: "sourceArtifactId",
      indexMap: { ...ownerIndex, targetEntityId: "collectiveEntityId", sortText: "headline", statusKey: "status",
        tags: "visibleToEntityIds", numA: "publishedClockMs" },
      refs: [entity("collectiveEntityId"),entity("ownerEntityId")], omnibarIndex: { label: "headline", subtitle: "outletLabel" } }),
  ],
  verbs: [
    verb("draft_and_queue_message","Queue a message","Keep the message on your device until it goes out.","pov_actor",
      union([obj({ ...inThread, body: text }),obj({ ...newThread, actorEntityId: text, body: text })]),message,"queueMessage"),
    verb("mark_thread_read","Mark as read","Mark the next unread messages on this device as read.","pov_actor",
      obj(inThread),thread,"markRead"),
    verb("mute_or_pin_channel","Change alerts","Mute a conversation or pin it for quick access.","pov_actor",
      obj({ ...inThread, muted: opt(bool()), pinned: opt(bool()) }),thread,"preferences"),
    verb("broadcast_org_notice","Queue a notice","Prepare an announcement on behalf of your organization.","pov_actor",
      obj({ ...notice, actorEntityId: text, collectiveEntityId: text }),feed,"queueNotice"),
    verb("register_device_or_contact","Add a device or contact","Record a device or a contact in its address book.","gm_steward",
      union([obj({ ...deviceFields, deviceId: opt(text) }),obj({ ...contactFields, contactId: opt(text) })]),
      union([device,contact]),"register"),
    verb("deliver_incoming_message","Update delivery","Deliver a witnessed message or record an outgoing receipt.","gm_steward",
      union([obj({ ...incoming, threadId: text }),obj({ ...incoming, ...newThread, threadId: opt(text) }),
        obj({ messageId: text, status: oneOf(["sent","delivered","read"]), sourceArtifactId: opt(text) })]),message,"deliver"),
    verb("publish_broadcast","Publish news","Publish a notice for the people who saw or heard it.","gm_steward",
      union([obj({ ...notice, visibleToEntityIds: witnesses, sourceArtifactId: opt(text) }),
        obj({ broadcastId: text, visibleToEntityIds: witnesses, sourceArtifactId: opt(text) })]),feed,"publish"),
  ],
  salienceEmitters: [{ emitterId: "unread_alert", maxSlotsPerActor: 3 }],
  viewSpecs: [panel("inbox","Messages and broadcasts","channel_threads",[
    ledger({title:"Conversation",medium:"Channel",unreadCount:"Unread"},"No conversations yet","Messages on your devices will appear here."),
  ], { audiences: workspaceAudiences, queries: { entries: { tableId: "channel_threads", sortBy: "sortNum", direction: "desc", limit: 25 } } })],
});
