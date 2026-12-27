// CORE §§9, 15.3–4 and UX §§13.3–4. A channel is a device owner's copy. Participants are never read grants.
import { arr, bool, lit, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, integer, link, natural, record } from "../economy-core/authoring";
import { rules, verb } from "../sheets/authoring";
import { officeAuthorityGuestHelper, recipientBatchGuestHelper, type PackV53Meta } from "../v53-domain";
import { commsSource } from "./domain";

const id = "comms-media";
// Paper documents remain linkable to correspondence without an automatic inbox delivery.
const archetypes = ["MessageThread","PaperDocument","TransmissionLog","BroadcastClip"] as const;
const threadAuthority = {
  authorityTargets: [{ arg: "threadId", tableId: "channel_threads" }],
  authorityTargetResolvers: [{ arg: "threadId", blueprintId: id, tableId: "channel_threads", lookupMode: "record_id" }],
} as const;

const v54 = {
  studioBindings: STUDIO_BINDINGS,
  actorBriefProjectors: [{
    slot: "unread_comms", tableId: "channel_threads", matchMode: "owner", excludeStatuses: ["muted", "archived", "closed"],
    countField: "unreadCount", textFields: ["title"],
  }],
  artifactArchetypeBindings: [{
    archetypes: ["MessageThread", "TransmissionLog", "BroadcastClip"], deliveryMode: "advisory_hook",
    fallbackTableId: "message_records", threadTableId: "channel_threads",
  }],
} as const;

export const v53Meta = {
  v54,
  declarations: v54,
  verbAuthority: {
    draft_and_queue_message: {
      authorityTargets: [{ arg: "threadId", tableId: "channel_threads" }, { arg: "deviceId", tableId: "comm_devices" }],
      authorityTargetResolvers: [
        { arg: "threadId", blueprintId: id, tableId: "channel_threads", lookupMode: "record_id" },
        { arg: "deviceId", blueprintId: id, tableId: "comm_devices", lookupMode: "record_id" },
      ],
    },
    mark_thread_read: threadAuthority,
    mute_or_pin_channel: threadAuthority,
    broadcast_org_notice: {
      authorityGrant: "comms_broadcast",
      authorityTargets: [{ arg: "collectiveEntityId" }],
      authorityTargetResolvers: [{ arg: "collectiveEntityId" }],
    },
  },
  epistemicLenses: ["personal", "witnessed_only", "active_office"], hostEngines: ["WorkspaceShell", "ThreadedChannelDeck"],
  suiteId: "communications", workspaceAppId: "comms-broadcasts", mapOverlayProjections: [],
  artifactContracts: archetypes.map(archetype => ({
    archetype, tableId: archetype === "BroadcastClip" ? "broadcast_feeds" : "message_records",
    witnessField: "visibleToEntityIds" as const, sourceField: "sourceArtifactId" as const,
  })),
  pressureEmitters: [{ emitterId: "unread_alert", tableId: "channel_threads", actorField: "ownerEntityId",
    lens: "personal", templateKey: "unread_alert", fields: ["title", "unreadCount"],
    requires: { threadStatus: "unread", muted: false, unreadCount: { minValue: 1 } } }],
  povAuthorityGrants: ["comms_broadcast"],
} as const satisfies PackV53Meta;

const medium = oneOf(["phone","radio","mail","courier","terminal","intercom","carrier"]);
const witnesses = arr(text,{ uniqueItems: true, minItems: 1 });
const onlyReader = arr(text,{ minItems: 1, maxItems: 1 });
const deviceFields = {
  ownerEntityId: text, itemEntityId: link, medium, label: text, addressHandle: text,
  status: oneOf(["active","offline","lost","retired"]),
};
const device = obj({ ...deviceFields, deviceId: text });
const contactFields = { deviceId: text, targetEntityId: text, displayName: text, handle: text, notes: opt(text) };
const contact = obj({ ...contactFields, ownerEntityId: text, contactId: text });
const newThread = { deviceId: text, title: text, participantEntityIds: witnesses };
const thread = obj({ ...newThread, threadId: text, ownerEntityId: text, medium,
  unreadCount: natural, mutedUnreadCount: opt(natural), muted: bool(), pinned: bool(), lastMessageClockMs: integer,
  threadStatus: oneOf(["muted","unread","clear"]), visibleToEntityIds: opt(onlyReader) });
const delivery = oneOf(["queued","sent","delivered","read"]);
const message = obj({
  messageId: text, threadId: text, ownerEntityId: text, senderEntityId: opt(text), fromEntityId: opt(text), visibleToEntityIds: onlyReader,
  threadTitle: text, body: text, status: delivery, clockMs: integer, sourceArtifactId: opt(text), messageIndex: opt(natural),
  inboxState: oneOf(["unread","read","outgoing"]), messageState: oneOf(["queued","unread","read","sent"]),
  turnSeq: opt(natural), beatIndex: opt(natural),
});
const notice = { outletLabel: text, medium: text, headline: text, body: text, audienceScope: text };
const published = { ...notice, broadcastId: text, collectiveEntityId: opt(text), status: lit("published"),
  publishedClockMs: integer, sourceArtifactId: opt(text) };
const queued = obj({ ...notice, broadcastId: text, collectiveEntityId: text, ownerEntityId: text,
  visibleToEntityIds: onlyReader, status: lit("queued") });
const master = obj({ ...published, lens: lit("legal_omniscient"), visibleToEntityIds: witnesses, copyScope: lit("master"),
  publisherEntityId: opt(text), nextRecipientIndex: natural, hasMore: bool() });
const reader = obj({ ...published, ownerEntityId: text, visibleToEntityIds: onlyReader, copyScope: text });
const feed = union([queued,master,reader]);
const inThread = { actorEntityId: text, threadId: text };
const incoming = { senderEntityId: text, body: text, visibleToEntityIds: witnesses, sourceArtifactId: opt(text), messageId: opt(text), messageIndex: opt(natural) };
const ownerIndex = { ownerEntityId: "ownerEntityId" };
const deviceRef = record("deviceId","comm_devices","cascade");

export const commsMediaBlueprint = definePackV54({
  ...rules(id,"Messages and broadcasts","Keep contacts, send messages and follow the news on your devices."),
  components: [], guestSource: guestTools + officeAuthorityGuestHelper + recipientBatchGuestHelper + commsSource,
  evolveState: "evolveInbox",
  hooks: [{ hookId: "syncExtractedArtifact", event: "onEvent", eventFilter: "artifact.extracted",
    hookClass: "advisory", minGranularity: "narrative", priority: 20, handlerSource: "syncExtractedArtifact" }],
  tables: [
    defineBlueprintTable({ tableId: "comm_devices", schema: device, uniqueBy: "deviceId",
      indexMap: { ...ownerIndex, targetEntityId: "itemEntityId", sortText: "label", statusKey: "status" },
      refs: [entity("ownerEntityId"),entity("itemEntityId")], omnibarIndex: { label: "label", subtitle: "addressHandle" } }),
    defineBlueprintTable({ tableId: "contact_entries", schema: contact, uniqueBy: ["deviceId","handle"],
      indexMap: { ...ownerIndex, targetEntityId: "targetEntityId", parentRecordId: "deviceId", sortText: "displayName" },
      refs: [deviceRef,entity("ownerEntityId"),entity("targetEntityId")], omnibarIndex: { label: "displayName", subtitle: "handle" } }),
    defineBlueprintTable({ tableId: "channel_threads", schema: thread, uniqueBy: "threadId",
      indexMap: { ...ownerIndex, parentRecordId: "deviceId", sortText: "title", statusKey: "threadStatus", numA: "lastMessageClockMs", numB: "unreadCount" },
      refs: [deviceRef,entity("ownerEntityId")], omnibarIndex: { label: "title", subtitle: "medium" } }),
    defineBlueprintTable({ tableId: "message_records", schema: message, uniqueBy: ["threadId","sourceArtifactId","messageIndex"],
      indexMap: { ...ownerIndex, parentRecordId: "threadId", statusKey: "messageState",
        numA: "clockMs", numB: "messageIndex", sortText: "threadTitle" },
      refs: [record("threadId","channel_threads","cascade"),entity("ownerEntityId"),entity("senderEntityId"),entity("fromEntityId")],
      omnibarIndex: { label: "threadTitle", subtitle: "status" } }),
    defineBlueprintTable({ tableId: "message_witnesses", audiences: ["gm_steward"], uniqueBy: "messageId",
      schema: obj({ messageId: text, lens: lit("legal_omniscient"), visibleToEntityIds: witnesses }),
      refs: [record("messageId","message_records","cascade")] }),
    defineBlueprintTable({ tableId: "broadcast_feeds", schema: feed, uniqueBy: ["sourceArtifactId","copyScope"],
      indexMap: { ...ownerIndex, targetEntityId: "collectiveEntityId", sortText: "headline", statusKey: "status",
        numA: "publishedClockMs" },
      refs: [entity("collectiveEntityId"),entity("ownerEntityId")], omnibarIndex: { label: "headline", subtitle: "outletLabel" } }),
  ],
  verbs: [
    verb("draft_and_queue_message","Queue a message","Keep the message on your device until it goes out.","pov_actor",
      obj({ actorEntityId: text, body: text, threadId: opt(text), deviceId: opt(text), title: opt(text),
        participantEntityIds: opt(witnesses) }),message,"queueMessage"),
    verb("mark_thread_read","Mark as read","Mark the next unread messages on this device as read.","pov_actor",
      obj(inThread),thread,"markRead"),
    verb("mute_or_pin_channel","Change alerts","Mute a conversation or pin it for quick access.","pov_actor",
      obj({ ...inThread, muted: opt(bool()), pinned: opt(bool()) }),thread,"preferences"),
    verb("broadcast_org_notice","Queue a notice","Prepare an announcement on behalf of your organization.","pov_actor",
      obj({ ...notice, actorEntityId: text, collectiveEntityId: text }),queued,"queueNotice"),
    verb("register_device_or_contact","Add a device or contact","Record a device or a contact in its address book.","gm_steward",
      union([obj({ ...deviceFields, deviceId: opt(text) }),obj({ ...contactFields, contactId: opt(text) })]),
      union([device,contact]),"register"),
    verb("deliver_incoming_message","Update delivery","Deliver a witnessed message or record an outgoing receipt.","gm_steward",
      union([obj({ ...incoming, threadId: text }),obj({ ...incoming, ...newThread, threadId: opt(text) }),
        obj({ messageId: text, status: oneOf(["sent","delivered","read"]), sourceArtifactId: opt(text),
          messageIndex: opt(natural), visibleToEntityIds: opt(witnesses) })]),message,"deliver"),
    verb("publish_broadcast","Publish news","Publish a notice for the people who saw or heard it.","gm_steward",
      union([obj({ ...notice, visibleToEntityIds: witnesses, sourceArtifactId: opt(text) }),
        obj({ broadcastId: text, visibleToEntityIds: witnesses, sourceArtifactId: opt(text) }),
        obj({ broadcastId: text })]),master,"publish"),
  ],
  salienceEmitters: [{ emitterId: "unread_alert", maxSlotsPerActor: 3 }],
  viewSpecs: packViews(id),
}, v53Meta);
