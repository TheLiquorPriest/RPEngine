// CORE §§15.1, 15.4.3–4, UX §§13.3–4. Caseboard pins refer to the original
// exhibit. Captions carry the observations even when the reader hides media.
import { defineArtifactSkin, SURFACE_VOICE_IDS, type ArtifactSkinSpec } from "../views-v3-contract";

const exhibit = {
  packId: "investigations-mysteries", archetype: "CaseExhibit",
  voiceCompat: SURFACE_VOICE_IDS, pinToCaseboardEnabled: true,
  typography: { headerFont: "ui", bodyFont: "ui", tabularNums: true },
  tokens: {
    cardBg: "--bg-elevated", headerBg: "--bg-surface", bodyFg: "--fg-primary",
    mutedFg: "--fg-muted", border: "--border-subtle", accent: "--accent",
  },
  layout: {
    maxWidthPx: 520, narrowSafe356px: true, borderStyle: "hairline",
    showTimestamp: true, supportInlineMedia: true,
  },
  keeperWitnessContract: {
    witnessFields: ["senderEntityId", "recipientEntityIds", "visibleToEntityIds"],
    overTheShoulderRequiresVisualClear: true,
    syncBlueprintTable: "investigations-mysteries:clue_pins",
  },
} as const;

export const investigationsMysteriesArtifacts: readonly ArtifactSkinSpec[] = [
  defineArtifactSkin({
    ...exhibit,
    skinId: "identity-passport", artifactKind: "identity-passport",
    label: "Passport or identity card",
    description: "A portrait, holder’s details, issuing authority and expiry date.",
    genreTags: ["noir_mystery", "scifi_frontier"], eraTags: ["modern", "future"],
    layout: { ...exhibit.layout, maxWidthPx: 400, showSealOrStamp: true },
    tokens: { ...exhibit.tokens, stampTone: "--accent" },
    plainTranscriptHeaderTemplate: "Identity document · {title}",
    samplePayload: {
      archetype: exhibit.archetype, title: "Strait crossing permit",
      participants: {
        medium: "Travel permit", senderEntityId: "port-office", recipientEntityIds: ["cass"], visibleToEntityIds: ["cass", "porter"],
      },
      payload: {
        issuer: "Free Port of Calden", holder: "Cass Wren", date: "4 May", expires: "4 June",
        caption: "The portrait shows a notch in the left eyebrow.", seal: "Valid for one crossing",
      },
    },
  }),
  defineArtifactSkin({
    ...exhibit,
    skinId: "dossier-handout", artifactKind: "dossier-handout",
    label: "Dossier handout",
    description: "A dated case summary with a source and a captioned enclosure.",
    genreTags: ["fantasy_intrigue", "noir_mystery"], eraTags: ["preindustrial", "modern"],
    typography: { ...exhibit.typography, headerFont: "editorial", bodyFont: "editorial" },
    layout: { ...exhibit.layout, maxWidthPx: 600, borderStyle: "editorial_rule" },
    plainTranscriptHeaderTemplate: "Dossier · {title}",
    samplePayload: {
      archetype: exhibit.archetype, title: "The missing bell founder",
      participants: {
        medium: "Case file", senderEntityId: "tavi", recipientEntityIds: ["oren"], visibleToEntityIds: ["tavi", "oren"],
      },
      payload: {
        source: "Tavi, guild archivist", date: "Day after the fair",
        body: "The founder collected wages on the last market day. His apprentice took delivery of the bronze a week later.",
        caption: "Both wage slips carry the same thumbprint.",
      },
    },
  }),
  defineArtifactSkin({
    ...exhibit,
    skinId: "forensic-clue-card", artifactKind: "forensic-clue-card",
    label: "Forensic clue card",
    description: "A field observation with collection time, location and scale.",
    genreTags: ["contemporary_drama", "scifi_frontier"], eraTags: ["modern", "future"],
    typography: { ...exhibit.typography, headerFont: "mono" },
    tokens: { ...exhibit.tokens, cardBg: "--bg-surface", headerBg: "--bg-canvas" },
    plainTranscriptHeaderTemplate: "Field observation · {title}",
    samplePayload: {
      archetype: exhibit.archetype, title: "Copper dust on the hatch",
      participants: {
        medium: "Field card", senderEntityId: "sol", recipientEntityIds: ["emi"], visibleToEntityIds: ["sol", "emi"],
      },
      payload: {
        source: "Sol Ren", date: "Dock watch, 05:34", place: "Inner lock",
        body: "Loose dust lifts from the handle. The rim is clean.", caption: "Three parallel scratches beside a millimeter scale.",
      },
    },
  }),
  defineArtifactSkin({
    ...exhibit,
    skinId: "annotated-photograph", artifactKind: "annotated-photograph",
    label: "Annotated photograph",
    description: "A photograph with a caption and notes keyed to visible details.",
    genreTags: ["noir_mystery", "pure_literary"], eraTags: ["industrial", "modern"],
    typography: { ...exhibit.typography, bodyFont: "editorial" },
    layout: { ...exhibit.layout, maxWidthPx: 624 },
    tokens: { ...exhibit.tokens, cardBg: "--bg-canvas" },
    plainTranscriptHeaderTemplate: "Photograph · {title}",
    samplePayload: {
      archetype: exhibit.archetype, title: "Closing time at the arcade",
      participants: {
        medium: "Marked print", senderEntityId: "siv", recipientEntityIds: ["kit"], visibleToEntityIds: ["siv", "kit"],
      },
      payload: {
        source: "Siv Lane", date: "12 March", caption: "A shuttered arcade reflected in a rain puddle.",
        annotations: [
          { location: "Upper left", text: "The clock reads five past nine." },
          { location: "In the reflection", text: "A second pair of shoes faces the shop." },
        ],
      },
    },
  }),
];
