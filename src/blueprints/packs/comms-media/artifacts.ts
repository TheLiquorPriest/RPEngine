// CORE §15.4.4, UX §§2, 13.4. Historical and live messages share the same
// one-to-one and group skins. A delivery label grants no access to another person's mail.
import { defineArtifactSkin, SURFACE_VOICE_IDS, type ArtifactSkinSpec } from "../views-v3-contract";

const common = {
  packId: "comms-media",
  voiceCompat: SURFACE_VOICE_IDS,
  pinToCaseboardEnabled: true,
  keeperWitnessContract: {
    witnessFields: ["senderEntityId", "recipientEntityIds", "visibleToEntityIds"],
    overTheShoulderRequiresVisualClear: true,
    syncBlueprintTable: "comms-media:message_records",
  },
} as const;

const ink = {
  cardBg: "--bg-surface", headerBg: "--bg-elevated", bodyFg: "--fg-primary",
  mutedFg: "--fg-muted", border: "--border-subtle", accent: "--accent",
} as const;

const thread = {
  ...common,
  archetype: "MessageThread",
  typography: { headerFont: "ui", bodyFont: "ui", tabularNums: true },
  tokens: {
    ...ink,
    incomingBubbleBg: "--bg-elevated", incomingBubbleFg: "--fg-primary",
    outgoingBubbleBg: "--accent", outgoingBubbleFg: "--fg-on-accent",
  },
  layout: {
    maxWidthPx: 448, narrowSafe356px: true, borderStyle: "hairline",
    showTimestamp: true, showDeliveryStatus: true, supportInlineMedia: true,
  },
} as const;

const log = {
  ...common,
  archetype: "TransmissionLog",
  typography: { headerFont: "ui", bodyFont: "mono", tabularNums: true },
  tokens: { ...ink, cardBg: "--bg-canvas", headerBg: "--bg-surface" },
  layout: { maxWidthPx: 560, narrowSafe356px: true, borderStyle: "terminal_frame", showTimestamp: true },
} as const;

export const commsMediaArtifacts: readonly ArtifactSkinSpec[] = [
  defineArtifactSkin({
    ...thread,
    skinId: "phone-thread", artifactKind: "phone-thread",
    label: "Phone messages",
    description: "A private conversation with a time and delivery mark on each message.",
    genreTags: ["contemporary_drama", "pure_literary"], eraTags: ["modern"],
    historicalAdapterTokens: ["[phone]", "[/phone]", "[imsg]", "[/imsg]"],
    plainTranscriptHeaderTemplate: "Phone messages · {title}",
    samplePayload: {
      archetype: thread.archetype, title: "The last ferry",
      participants: {
        medium: "SMS", channelId: "ferry", senderEntityId: "nella",
        recipientEntityIds: ["tomis"], visibleToEntityIds: ["nella", "tomis"],
      },
      payload: {
        messages: [
          { senderEntityId: "nella", senderName: "Nella", deviceTime: "21:14", text: "Are you on it?", deliveryStatus: "Read" },
          { senderEntityId: "tomis", senderName: "Tomis", deviceTime: "21:15", text: "On the pier. They took the gangway up early.", deliveryStatus: "Delivered" },
          { senderEntityId: "nella", senderName: "Nella", deviceTime: "21:16", text: "Stay by the ticket window. I’ll come round by road.", deliveryStatus: "Sent" },
        ],
      },
    },
  }),
  defineArtifactSkin({
    ...thread,
    skinId: "group-channel", artifactKind: "group-channel",
    label: "Group conversation",
    description: "Each message carries its sender’s name and a contrasting badge.",
    genreTags: ["contemporary_drama", "scifi_frontier"], eraTags: ["modern", "future"],
    // Clamp each senderEntityId badge to the neutral surface outside solid accent fills.
    historicalAdapterTokens: ["[dcmsg]", "[/dcmsg]"],
    plainTranscriptHeaderTemplate: "Group conversation · {title}",
    samplePayload: {
      archetype: thread.archetype, title: "Roof garden volunteers",
      participants: {
        medium: "Group chat", channelId: "roof-garden", senderEntityId: "orin",
        recipientEntityIds: ["ves", "kay", "june"], visibleToEntityIds: ["orin", "ves", "kay"],
      },
      payload: {
        messages: [
          { senderEntityId: "orin", senderName: "Orin", deviceTime: "06:51", text: "The east beds froze overnight.", deliveryStatus: "Read" },
          { senderEntityId: "ves", senderName: "Ves", deviceTime: "06:53", text: "Leave the covers on until the ice melts.", deliveryStatus: "Read" },
          { senderEntityId: "kay", senderName: "Kay", deviceTime: "06:58", text: "I have two spare rolls. Who has the roof key?", deliveryStatus: "Delivered" },
        ],
      },
    },
  }),
  defineArtifactSkin({
    ...thread,
    skinId: "encrypted-drop", artifactKind: "encrypted-drop",
    label: "Encrypted messages",
    description: "A short-lived exchange with a visible expiry notice.",
    genreTags: ["noir_mystery", "scifi_frontier"], eraTags: ["modern", "future"],
    typography: { ...thread.typography, headerFont: "mono" },
    layout: { ...thread.layout, borderStyle: "terminal_frame", supportInlineMedia: false },
    plainTranscriptHeaderTemplate: "Encrypted messages · {title}",
    samplePayload: {
      archetype: thread.archetype, title: "One reading only",
      participants: {
        medium: "Encrypted messenger", channelId: "relay", senderEntityId: "petrel",
        recipientEntityIds: ["dusk"], visibleToEntityIds: ["petrel", "dusk"],
      },
      payload: {
        expiryNotice: "Closes at 03:10 station time",
        messages: [
          { senderEntityId: "petrel", senderName: "Petrel", deviceTime: "03:07", text: "I left the film in the lost property bin.", deliveryStatus: "Read" },
          { senderEntityId: "dusk", senderName: "Dusk", deviceTime: "03:08", text: "Which concourse?", deliveryStatus: "Sent" },
        ],
      },
    },
  }),
  defineArtifactSkin({
    ...log,
    skinId: "radio-transcript", artifactKind: "radio-transcript",
    label: "Radio transcript",
    description: "A timed exchange in call signs, with breaks in reception marked in words.",
    genreTags: ["noir_mystery", "contemporary_drama"], eraTags: ["industrial", "modern"],
    plainTranscriptHeaderTemplate: "Radio · {title}",
    samplePayload: {
      archetype: log.archetype, title: "North ridge repeater",
      participants: {
        medium: "Radio", channelId: "ridge", senderEntityId: "lookout",
        recipientEntityIds: ["base"], visibleToEntityIds: ["lookout", "base"],
      },
      payload: { entries: [
        { time: "16:42", source: "Lookout", text: "Base, one lamp moving below the snow line." },
        { time: "16:43", source: "Base", text: "Lost you after ‘lamp’. Say again." },
      ] },
    },
  }),
  defineArtifactSkin({
    ...log,
    skinId: "ship-intercom", artifactKind: "ship-intercom",
    label: "Ship intercom",
    description: "An announcement with the originating station and decks reached.",
    genreTags: ["scifi_frontier", "contemporary_drama"], eraTags: ["modern", "future"],
    typography: { ...log.typography, bodyFont: "ui" },
    plainTranscriptHeaderTemplate: "Intercom · {title}",
    samplePayload: {
      archetype: log.archetype, title: "Aft passenger decks",
      participants: {
        medium: "Intercom", channelId: "aft", senderEntityId: "mate",
        recipientEntityIds: ["ren", "ilo"], visibleToEntityIds: ["mate", "ren"],
      },
      payload: { entries: [
        { time: "04:02", source: "Bridge", text: "We’ll lose gravity for six minutes. Secure all loose articles and stay in your bunks." },
      ] },
    },
  }),
  defineArtifactSkin({
    ...log,
    skinId: "terminal-log", artifactKind: "terminal-log",
    label: "Terminal log",
    description: "Time, station and output appear in reading order.",
    genreTags: ["scifi_frontier", "noir_mystery"], eraTags: ["modern", "future"],
    typography: { ...log.typography, headerFont: "mono" },
    tokens: { ...ink, border: "--border-control" },
    plainTranscriptHeaderTemplate: "Terminal · {title}",
    samplePayload: {
      archetype: log.archetype, title: "Observatory night shift",
      participants: {
        medium: "Console", channelId: "dome", senderEntityId: "dome",
        recipientEntityIds: ["leni"], visibleToEntityIds: ["leni"],
      },
      payload: { entries: [
        { time: "01:03:38", source: "Shutter", text: "Rain sensor wet. Dome closing." },
        { time: "01:03:51", source: "Drive", text: "Motor stopped. Three degrees open." },
      ] },
    },
  }),
  defineArtifactSkin({
    ...log,
    skinId: "telegraph-wire", artifactKind: "telegraph-wire",
    label: "Telegraph",
    description: "A short wire with the sending office and time of receipt.",
    genreTags: ["pure_literary", "noir_mystery"], eraTags: ["industrial"],
    typography: { ...log.typography, headerFont: "editorial" },
    layout: { ...log.layout, borderStyle: "editorial_rule", showDeliveryStatus: true },
    plainTranscriptHeaderTemplate: "Telegram · {title}",
    samplePayload: {
      archetype: log.archetype, title: "Elm Junction to South Quay",
      participants: {
        medium: "Telegraph", channelId: "quay", senderEntityId: "flo",
        recipientEntityIds: ["bev"], visibleToEntityIds: ["flo", "bev"],
      },
      payload: { deliveryStatus: "Received", entries: [
        { time: "11:08", source: "Elm Junction", text: "WAIT FOR SECOND TRAIN STOP CASE TRAVELS WITH PORTER STOP FLO" },
      ] },
    },
  }),
];
