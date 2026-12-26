// CORE §15.4 and UX §§4, 13.3, 13.9. ThreadedChannelDeck owns the InboxSplit and its mobile back stack.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec, type ThreadedChannelDeckNode } from "../views-v3-contract";

const workspace = { suiteId: "society-intrigue", workspaceAppId: "comms-broadcasts" } as const;
const base = {
  ...workspace, version: 3, blueprintId: "comms-media", partialAudienceStrip: true,
  readOnlyMode: "strip_with_fallback", readOnlyCopy: "Manage in Full Studio ↗",
} as const;
const edit = {
  kind: "drawer", audience: "pov_actor", previewMode: "dry_run", writesManualWorldEdit: true,
} as const;
const actor = {
  key: "actorEntityId", label: "Acting as", kind: "entity_query", entityKinds: ["person"],
  autoBind: "$povEntityId", hiddenInVeilDown: true, required: true,
} as const;

// Queuing is a world edit. On the next turn the MessageThread ArtifactSpec binds
// sender and recipients. Keeper derives witnesses from the delivered artifact,
// never from the list of contacts or a player-supplied visibility list.
const device = { key: "deviceId", label: "Send from", kind: "entity_query", blueprintTable: "comms-media:comm_device", required: true } as const;
const sender = { ...actor, key: "senderEntityId", label: "Sender" } as const;
const body = { key: "body", kind: "text", label: "Message", multiline: true, required: true } as const;
const draft: ActionDrawerSpec = {
  ...edit, id: "draft", label: "+ Draft / Queue Message", title: "Draft a message", variant: "primary",
  verb: "draft_and_queue_message", inputSchemaRef: "draft_and_queue_message",
  fields: [
    sender, device,
    { key: "channelId", label: "Existing conversation", kind: "entity_query", blueprintTable: "comms-media:channel_thread" },
    { key: "recipientEntityIds", label: "To", kind: "entity_query", entityKinds: ["person", "collective"], allowMultiple: true, required: true },
    { ...body, helpText: "Your message will be queued for the next turn." },
  ],
  submitLabel: "Queue for next turn",
};
const markRead: ActionDrawerSpec = {
  ...edit, id: "markRead", label: "Mark as read", title: "Mark as read",
  verb: "mark_thread_read", inputSchemaRef: "mark_thread_read",
  recordArg: "channelId",
  fields: [actor],
  submitLabel: "Mark as read",
};
const preference: ActionDrawerSpec = {
  ...edit, id: "preference", label: "Thread settings", title: "Thread settings",
  verb: "mute_or_pin_channel", inputSchemaRef: "mute_or_pin_channel",
  fields: [
    actor, { key: "channelId", label: "Conversation", kind: "entity_query", blueprintTable: "comms-media:channel_thread", required: true },
    { key: "action", label: "Change", kind: "toggle_pill", required: true, options: [
      { id: "mute", label: "Mute" }, { id: "unmute", label: "Unmute" },
      { id: "pin", label: "Keep at top" }, { id: "unpin", label: "Remove from top" },
    ] },
  ],
  submitLabel: "Update conversation",
};
const broadcast: ActionDrawerSpec = {
  ...edit, id: "broadcast", label: "Broadcast notice", title: "Broadcast notice",
  verb: "broadcast_org_notice", inputSchemaRef: "broadcast_org_notice", requiredAuthorityGrant: "comms_broadcast",
  fields: [
    sender, device, { key: "officeId", label: "Office", autoBind: "$activeOfficeId", kind: "entity_query",
      blueprintTable: "collectives-governance:offices", required: true },
    { key: "title", label: "Headline", kind: "text", required: true }, body,
  ],
  submitLabel: "Queue broadcast",
};

const mine = { ownerEntityId: "$povEntityId" };
const threads = {
  tableId: "channel_thread", sortBy: "sortNum", direction: "desc", limit: 25, lens: "witnessed_only",
} as const;
const unread = {
  tableId: "channel_thread", aggregate: "count", filters: { ...mine, statusKey: "unread" }, lens: "witnessed_only",
} as const;
const inbox: ThreadedChannelDeckNode = {
  type: "ThreadedChannelDeck", deviceFilterQuery: "devices", threadsQuery: "threads",
  messagesQuery: "messages", broadcastsQuery: "news", composeAction: draft, markReadAction: markRead,
  broadcastAction: broadcast, pinToCaseboardEnabled: true, mobileBackLabel: "← Back to Inbox",
  emptyNotice: { type: "EmptyNotice", title: "No conversations here",
    body: "Choose another device or draft a message to start a conversation.", primaryAction: draft },
};
const pin = { kind: "pin_to_caseboard", id: "pin", label: "Pin to Caseboard", sourceKind: "diegetic_artifact", recordArg: "artifactId" } as const;

export const commsViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "inbox", title: "Comms, News & Broadcasts", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    queries: {
      threads, unread,
      devices: { tableId: "comm_device", filters: mine, sortBy: "sortText", limit: 25, lens: "presumed_self" },
      contacts: { tableId: "contact_entry", filters: mine, sortBy: "sortText", limit: 25, lens: "witnessed_only" },
      messages: { tableId: "message_record", sortBy: "sortNum", direction: "desc", filters: { parentRecordId: "$selectedId" },
        limit: 25, lens: "witnessed_only" },
      news: { tableId: "broadcast_feed", sortBy: "sortNum", direction: "desc", limit: 25, lens: "witnessed_only" },
      queued: { tableId: "message_record", aggregate: "count", filters: { ...mine, statusKey: "queued" } },
      deviceCount: { tableId: "comm_device", aggregate: "count", filters: mine },
    },
    $agg: { unread: "unread" },
    nodes: [{
      type: "WorkspaceShell", ...workspace,
      header: {
        type: "PortfolioHeader",
        hero: { label: "Unread conversations", valueAgg: "unread", format: "number" },
        kpis: [
          { label: "Queued for next turn", valueAgg: "queued", mobilePriority: true },
          { label: "Devices", valueAgg: "deviceCount", mobilePriority: true },
          { label: "Latest headline", valueBind: "news.title", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Messages ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, grants: ["comms_broadcast"], personalLabel: "Myself" },
        toolbarActions: [draft, preference, broadcast],
      },
      quickDockTile: { tileId: "unread", label: "Unread messages", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "unread", secondaryBind: "threads.title", alertAggKey: "unread", icon: "mail" },
      tabs: { type: "TabGroup", defaultTabId: "messages", localHorizontalScroll: true, tabs: [
        { id: "messages", label: "Messages & Threads", badgeAggKey: "unread", nodes: [
          inbox,
        ] },
        { id: "news", label: "News & Broadcasts", nodes: [
          { type: "TimelineList", query: "news", rowActions: [pin],
            emptyNotice: { type: "EmptyNotice", title: "No news yet", body: "Notices and broadcasts appear here when you receive them." } },
        ] },
        { id: "devices", label: "Devices & Contacts", nodes: [
          { type: "LedgerTable", query: "devices", primaryColumn: "label", secondaryColumn: "medium",
            columns: [
              { key: "label", label: "Device" },
              { key: "medium", label: "Channel" },
              { key: "status", label: "Availability" },
            ],
            emptyNotice: { type: "EmptyNotice", title: "No devices in view", body: "Your available ways to send and receive messages appear here." } },
          { type: "LedgerTable", query: "contacts", primaryColumn: "label", secondaryColumn: "address",
            columns: [
              { key: "label", label: "Contact" },
              { key: "address", label: "Reach at" },
              { key: "medium", label: "Channel" },
            ],
            rowActions: [{ kind: "open_mind", id: "contact", label: "Open Mind →", entityField: "contactEntityId" }],
            emptyNotice: { type: "EmptyNotice", title: "No contacts yet", body: "People you can reach appear here." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myInbox", title: "My inbox", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { threads: { ...threads, filters: mine }, unread },
    $agg: { unread: "unread" },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Unread conversations", valueBind: "unread", format: "number" },
    ] },
      { type: "LedgerTable", query: "threads", primaryColumn: "title", secondaryColumn: "preview",
        columns: [
          { key: "title", label: "Conversation" },
          { key: "preview", label: "Latest message" },
          { key: "unreadCount", label: "Unread", format: "number" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "No messages yet", body: "Conversations appear here when you receive a message." } },
    ],
  }),
];
