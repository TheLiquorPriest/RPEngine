// CORE §15.4 and UX §§4, 13.3, 13.8–9. ThreadedChannelDeck owns the InboxSplit and its mobile back stack.
import { defineViewSpecV3, type ViewSpecV3Document, type ActionDrawerSpec, type ThreadedChannelDeckNode } from "../views-v3-contract";

// CORE §16.4 and UX §14.1. Studio reads these bindings from the mounted pack.
interface PackStudioBindings {
  readonly quickDockTile?: {
    readonly workspaceAppId?: string;
    readonly title: string;
    readonly coreRoute?: string;
    readonly summarySlot?: string;
    readonly alertSlot?: string;
    readonly order: number;
  };
  readonly workspaceTitleOverride?: {
    readonly targetWorkspaceAppId: string;
    readonly title: string;
    readonly priority: number;
  };
  readonly entityInspectorTargets?: readonly {
    readonly entityKind: "collective" | "place" | "item" | "vehicle" | "person";
    readonly workspaceAppId: string;
    readonly targetSpecId: string;
    readonly priority?: number;
    readonly label?: string;
  }[];
  readonly conservationSlotActions?: readonly {
    readonly slotKind?: string;
    readonly label: string;
    readonly verb: string;
    readonly argKey?: string;
    readonly recordTableId?: string;
    readonly icon?: string;
  }[];
  readonly sceneHeaderSlots?: {
    readonly storyDate?: { readonly label?: string; readonly timeLabel?: string; readonly tableId?: string; readonly projectorSlot?: string };
    readonly weather?: { readonly label?: string; readonly projectorSlot?: string };
  };
}

export const STUDIO_BINDINGS = {
  quickDockTile: {
    workspaceAppId: "comms-broadcasts", title: "Comms, News & Broadcasts",
    summarySlot: "unread_comms", alertSlot: "unread_comms", order: 7,
  },
} as const satisfies PackStudioBindings;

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
const device = { key: "deviceId", label: "Send from", kind: "entity_query", blueprintTable: "comms-media:comm_devices", required: true } as const;
const thread = { key: "threadId", label: "Conversation", kind: "entity_query", blueprintTable: "comms-media:channel_threads", required: true } as const;
const body = { key: "body", kind: "text", label: "Message", multiline: true, required: true } as const;
const draft: ActionDrawerSpec = {
  ...edit, id: "draft", label: "+ Draft / Queue Message", title: "Draft a message", variant: "primary",
  verb: "draft_and_queue_message", inputSchemaRef: "draft_and_queue_message",
  fields: [
    actor, device,
    { key: "title", label: "Conversation name", kind: "text", required: true },
    { key: "participantEntityIds", label: "Participants", kind: "entity_query", entityKinds: ["person", "collective"],
      allowMultiple: true, required: true, helpText: "Include yourself and everyone you want to reach." },
    { ...body, helpText: "Your message will be queued for the next turn." },
  ],
  submitLabel: "Queue for next turn",
};
const reply: ActionDrawerSpec = {
  ...edit, id: "reply", label: "Reply", title: "Reply to a conversation",
  verb: "draft_and_queue_message", inputSchemaRef: "draft_and_queue_message",
  fields: [actor, thread, body], submitLabel: "Queue reply for next turn",
};
const markRead: ActionDrawerSpec = {
  ...edit, id: "markRead", label: "Mark as read", title: "Mark as read",
  verb: "mark_thread_read", inputSchemaRef: "mark_thread_read",
  recordArg: "threadId",
  fields: [actor],
  submitLabel: "Mark as read",
};
const preference: ActionDrawerSpec = {
  ...edit, id: "preference", label: "Thread settings", title: "Thread settings",
  verb: "mute_or_pin_channel", inputSchemaRef: "mute_or_pin_channel",
  fields: [
    actor, thread,
    { key: "muted", label: "Mute alerts", kind: "toggle" },
    { key: "pinned", label: "Keep at top", kind: "toggle" },
  ],
  submitLabel: "Update conversation",
};
const broadcast: ActionDrawerSpec = {
  ...edit, id: "broadcast", label: "Broadcast notice", title: "Broadcast notice",
  verb: "broadcast_org_notice", inputSchemaRef: "broadcast_org_notice", requiredAuthorityGrant: "comms_broadcast",
  fields: [
    actor, { key: "collectiveEntityId", label: "Organization", kind: "entity_query", entityKinds: ["collective"], required: true },
    { key: "outletLabel", label: "Published by", kind: "text", required: true },
    { key: "medium", label: "Channel", kind: "text", required: true },
    { key: "audienceScope", label: "Who should receive this?", kind: "text", required: true },
    { key: "headline", label: "Headline", kind: "text", required: true }, body,
  ],
  submitLabel: "Queue broadcast",
};

const mine = { ownerEntityId: "$povEntityId" };
const threads = {
  tableId: "channel_threads", filters: mine, sortBy: "sortText", limit: 25, lens: "witnessed_only",
} as const;
const unread = {
  tableId: "channel_threads", aggregate: "count", filters: { ...mine, statusKey: "unread" }, lens: "witnessed_only",
} as const;
const inbox: ThreadedChannelDeckNode = {
  type: "ThreadedChannelDeck", deviceFilterQuery: "devices", threadsQuery: "threads",
  messagesQuery: "messages", broadcastsQuery: "news", composeAction: draft, markReadAction: markRead,
  broadcastAction: broadcast, pinToCaseboardEnabled: true, mobileBackLabel: "← Back to Inbox",
  emptyNotice: { type: "EmptyNotice", title: "No conversations here",
    body: "Choose another device or draft a message to start a conversation.", primaryAction: draft },
};
const pin = { kind: "pin_to_caseboard", id: "pin", label: "Pin to Caseboard", sourceKind: "diegetic_artifact", recordArg: "sourceArtifactId" } as const;

export const commsViewsV3: readonly ViewSpecV3Document[] = [
  defineViewSpecV3({
    ...base, specId: "inbox", title: "Comms, News & Broadcasts", hostSlot: "world.systems.workspace",
    audiences: ["pov_actor", "gm_steward", "author_horizon"],
    queries: {
      threads, unread,
      devices: { tableId: "comm_devices", filters: mine, sortBy: "sortText", limit: 25, lens: "presumed_self" },
      contacts: { tableId: "contact_entries", filters: mine, sortBy: "sortText", limit: 25, lens: "witnessed_only" },
      messages: { tableId: "message_records", filters: { ...mine, parentRecordId: "$selectedId" },
        limit: 25, lens: "witnessed_only" },
      news: { tableId: "broadcast_feeds", filters: mine, limit: 25, lens: "witnessed_only" },
      queued: { tableId: "message_records", aggregate: "count", filters: { ...mine, statusKey: "queued" }, lens: "witnessed_only" },
      deviceCount: { tableId: "comm_devices", aggregate: "count", filters: mine, lens: "presumed_self" },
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
          { label: "In the news", valueBind: "news.headline", mobilePriority: true },
        ],
        scopeSwitcher: {
          enabled: true, povLabelTemplate: "My Messages ($povName)", worldLabel: "Whole World", defaultScope: "pov",
        },
        actingAs: { enabled: true, grants: ["comms_broadcast"], personalLabel: "Myself" },
        toolbarActions: [draft, reply, preference, broadcast],
      },
      quickDockTile: { tileId: "unread", label: "Unread messages", workspaceAppId: workspace.workspaceAppId,
        primaryBind: "unread", secondaryBind: "threads.title", alertAggKey: "unread", icon: "mail" },
      tabs: { type: "TabGroup", defaultTabId: "messages", localHorizontalScroll: true, tabs: [
        { id: "messages", label: "Messages & Threads", badgeAggKey: "unread", nodes: [
          inbox,
        ] },
        { id: "news", label: "News & Broadcasts", nodes: [
          { type: "LedgerTable", query: "news", primaryColumn: "headline", secondaryColumn: "outletLabel",
            columns: [
              { key: "headline", label: "Headline" },
              { key: "outletLabel", label: "Source" },
              { key: "body", label: "News" },
              { key: "publishedClockMs", label: "Published", format: "date_story" },
              { key: "status", label: "Status" },
            ],
            rowActions: [pin],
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
          { type: "LedgerTable", query: "contacts", primaryColumn: "displayName", secondaryColumn: "handle",
            columns: [
              { key: "displayName", label: "Contact" },
              { key: "handle", label: "Reach at" },
              { key: "notes", label: "Notes" },
            ],
            rowActions: [{ kind: "open_mind", id: "contact", label: "Open Mind →", entityField: "targetEntityId" }],
            emptyNotice: { type: "EmptyNotice", title: "No contacts yet", body: "People you can reach appear here." } },
        ] },
      ] },
    }],
  }),
  defineViewSpecV3({
    ...base, specId: "myInbox", title: "My inbox", hostSlot: "play.pov.folio", audiences: ["pov_actor"],
    queries: { threads, unread },
    $agg: { unread: "unread" },
    nodes: [{ type: "KeyValueList", dense: true, entries: [
      { label: "Unread conversations", valueBind: "unread", format: "number" },
    ] },
      { type: "LedgerTable", query: "threads", primaryColumn: "title", secondaryColumn: "lastMessageClockMs",
        columns: [
          { key: "title", label: "Conversation" },
          { key: "lastMessageClockMs", label: "Last message", format: "date_story" },
          { key: "unreadCount", label: "Unread", format: "number" },
        ],
        emptyNotice: { type: "EmptyNotice", title: "No messages yet", body: "Conversations appear here when you receive a message." } },
    ],
  }),
];
