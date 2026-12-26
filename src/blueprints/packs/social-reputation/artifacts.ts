// CORE §15.4.4, UX §§2, 13.4. Publication and witnessing are separate.
// Preserve the source, date and wording in both presentation modes.
import { defineArtifactSkin, SURFACE_VOICE_IDS, type ArtifactSkinSpec } from "../views-v3-contract";

const clip = {
  packId: "social-reputation", archetype: "BroadcastClip",
  voiceCompat: SURFACE_VOICE_IDS, pinToCaseboardEnabled: true,
  typography: { headerFont: "editorial", bodyFont: "editorial", tabularNums: false },
  tokens: {
    cardBg: "--bg-elevated", headerBg: "--bg-surface", bodyFg: "--fg-primary",
    mutedFg: "--fg-muted", border: "--border-subtle", accent: "--accent",
  },
  layout: { maxWidthPx: 592, narrowSafe356px: true, borderStyle: "masthead", showTimestamp: true },
  keeperWitnessContract: {
    witnessFields: ["senderEntityId", "recipientEntityIds", "visibleToEntityIds"],
    overTheShoulderRequiresVisualClear: true,
    syncBlueprintTable: "social-reputation:press_items",
  },
} as const;

export const socialReputationArtifacts: readonly ArtifactSkinSpec[] = [
  defineArtifactSkin({
    ...clip,
    skinId: "newspaper-clipping", artifactKind: "newspaper-clipping",
    label: "Newspaper clipping",
    description: "A headline and byline over a single column of news.",
    genreTags: ["noir_mystery", "pure_literary"], eraTags: ["industrial", "modern"],
    layout: { ...clip.layout, supportInlineMedia: true },
    plainTranscriptHeaderTemplate: "Newspaper · {title}",
    samplePayload: {
      archetype: clip.archetype, title: "Night train runs empty for a third week",
      participants: {
        medium: "Newspaper", senderEntityId: "edda", recipientEntityIds: [], visibleToEntityIds: ["edda", "vic"],
      },
      payload: {
        source: "The Narrows Gazette", byline: "Edda Ash", date: "18 October, evening edition",
        body: "The stationmaster counted no passengers on Tuesday. The dining car still took on bread and coffee for twelve.",
      },
    },
  }),
  defineArtifactSkin({
    ...clip,
    skinId: "broadsheet-notice", artifactKind: "broadsheet-notice",
    label: "Broadsheet notice",
    description: "A public notice with its issuing office and seal.",
    genreTags: ["fantasy_intrigue", "pure_literary"], eraTags: ["preindustrial", "industrial"],
    tokens: { ...clip.tokens, headerBg: "--bg-canvas", stampTone: "--accent" },
    layout: { ...clip.layout, maxWidthPx: 496, showSealOrStamp: true },
    plainTranscriptHeaderTemplate: "Posted notice · {title}",
    samplePayload: {
      archetype: clip.archetype, title: "Market moves to the north field",
      participants: {
        medium: "Posted notice", senderEntityId: "bailiff", recipientEntityIds: [], visibleToEntityIds: ["bailiff", "roo"],
      },
      payload: {
        source: "Hall of Weights", date: "First day of rain",
        body: "Until the bridge is sound, bring carts by the orchard gate. The old toll tickets will be honored.",
        seal: "The scales of the borough",
      },
    },
  }),
  defineArtifactSkin({
    ...clip,
    skinId: "social-feed-post", artifactKind: "social-feed-post",
    label: "Social feed post",
    description: "A short post with a display name, publication time and media caption.",
    genreTags: ["contemporary_drama", "scifi_frontier"], eraTags: ["modern", "future"],
    typography: { headerFont: "ui", bodyFont: "ui", tabularNums: true },
    layout: { ...clip.layout, maxWidthPx: 464, borderStyle: "hairline", supportInlineMedia: true },
    tokens: { ...clip.tokens, cardBg: "--bg-surface", headerBg: "--bg-elevated" },
    plainTranscriptHeaderTemplate: "Feed post · {title}",
    samplePayload: {
      archetype: clip.archetype, title: "Anyone else awake?",
      participants: {
        medium: "Community feed", channelId: "east-dock", senderEntityId: "koa",
        recipientEntityIds: [], visibleToEntityIds: ["koa", "sabine"],
      },
      payload: {
        source: "East Dock neighbors", byline: "Koa Flint", date: "Today at 03:18",
        body: "The lighthouse just turned inland. I can see the beam on my kitchen wall.",
        caption: "A stripe of light across the tiles, well above the sink.",
      },
    },
  }),
  defineArtifactSkin({
    ...clip,
    skinId: "town-crier-proclamation", artifactKind: "town-crier-proclamation",
    label: "Town crier’s proclamation",
    description: "A spoken announcement with the crier’s name, place and hour.",
    genreTags: ["fantasy_intrigue", "pure_literary"], eraTags: ["preindustrial"],
    layout: { ...clip.layout, borderStyle: "editorial_rule" },
    plainTranscriptHeaderTemplate: "Proclamation · {title}",
    samplePayload: {
      archetype: clip.archetype, title: "Return of the fishing boats",
      participants: {
        medium: "Town crier", senderEntityId: "bess", recipientEntityIds: [], visibleToEntityIds: ["bess", "lin"],
      },
      payload: {
        source: "Bell Square", byline: "Bess of the Steps", date: "At the noon bell",
        body: "Four boats have crossed the bar! Families of the missing, bring your tallies to the harbor stairs.",
      },
    },
  }),
];
