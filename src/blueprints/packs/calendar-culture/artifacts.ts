// CORE §15.4.4, UX §§2, 13.4. Correspondence uses the world's paper and ink.
// Addressing an invitation does not give an absent guest firsthand knowledge.
import { defineArtifactSkin, SURFACE_VOICE_IDS, type ArtifactSkinSpec } from "../views-v3-contract";

const paper = {
  packId: "calendar-culture", archetype: "PaperDocument",
  voiceCompat: SURFACE_VOICE_IDS, pinToCaseboardEnabled: true,
  typography: { headerFont: "editorial", bodyFont: "editorial", tabularNums: false },
  tokens: {
    cardBg: "--bg-elevated", headerBg: "--bg-surface", bodyFg: "--fg-primary",
    mutedFg: "--fg-muted", border: "--border-subtle", accent: "--accent",
  },
  layout: { maxWidthPx: 580, narrowSafe356px: true, borderStyle: "editorial_rule", showTimestamp: true },
  keeperWitnessContract: {
    witnessFields: ["senderEntityId", "recipientEntityIds", "visibleToEntityIds"],
    overTheShoulderRequiresVisualClear: true,
  },
} as const;

export const calendarCultureArtifacts: readonly ArtifactSkinSpec[] = [
  defineArtifactSkin({
    ...paper,
    skinId: "personal-letter", artifactKind: "personal-letter",
    label: "Personal letter",
    description: "Dated correspondence with a salutation, paragraphs and signature.",
    genreTags: ["pure_literary", "contemporary_drama"], eraTags: ["historical", "modern"],
    plainTranscriptHeaderTemplate: "Letter · {title}",
    samplePayload: {
      archetype: paper.archetype, title: "From the winter house",
      participants: {
        medium: "Letter", senderEntityId: "alma", recipientEntityIds: ["nell"], visibleToEntityIds: ["alma", "nell"],
      },
      payload: {
        date: "8 February", salutation: "Dear Nell,",
        body: "The pear tree split down the middle in the frost. I kept the branch with our initials.\n\nCould you bring the photograph when you come? I want to see how tall we were.",
        signature: "With love, Alma",
      },
    },
  }),
  defineArtifactSkin({
    ...paper,
    skinId: "handwritten-note", artifactKind: "handwritten-note",
    label: "Handwritten note",
    description: "A small folded note with room for uneven lines and a short signature.",
    genreTags: ["pure_literary", "noir_mystery"], eraTags: ["historical", "modern"],
    layout: { ...paper.layout, maxWidthPx: 368, borderStyle: "hairline", showTimestamp: false },
    tokens: { ...paper.tokens, cardBg: "--bg-surface" },
    plainTranscriptHeaderTemplate: "Note · {title}",
    samplePayload: {
      archetype: paper.archetype, title: "Under the sugar bowl",
      participants: {
        medium: "Pencil on scrap paper", senderEntityId: "cy", recipientEntityIds: ["eve"], visibleToEntityIds: ["cy", "eve"],
      },
      payload: { body: "Your coat is dry.\nThe key in the lining isn’t mine.", signature: "Cy" },
    },
  }),
  defineArtifactSkin({
    ...paper,
    skinId: "sealed-dispatch", artifactKind: "sealed-dispatch",
    label: "Sealed dispatch",
    description: "A dated order with the issuer’s seal and a named addressee.",
    genreTags: ["fantasy_intrigue", "noir_mystery"], eraTags: ["preindustrial", "industrial"],
    layout: { ...paper.layout, showSealOrStamp: true },
    tokens: { ...paper.tokens, stampTone: "--accent" },
    plainTranscriptHeaderTemplate: "Sealed dispatch · {title}",
    samplePayload: {
      archetype: paper.archetype, title: "To the keeper of the west gate",
      participants: {
        medium: "Sealed dispatch", senderEntityId: "regent", recipientEntityIds: ["warden"], visibleToEntityIds: ["regent"],
      },
      payload: {
        date: "Fifth day of the thaw", body: "Admit the grain wagons before dawn. Hold the escorts outside until the council meets.",
        signature: "Seyra, Regent", seal: "Two herons in black wax",
      },
    },
  }),
  defineArtifactSkin({
    ...paper,
    skinId: "formal-memo", artifactKind: "formal-memo",
    label: "Formal memo",
    description: "Office correspondence with a subject, date and distribution list.",
    genreTags: ["contemporary_drama", "scifi_frontier"], eraTags: ["modern", "future"],
    typography: { headerFont: "ui", bodyFont: "ui", tabularNums: true },
    layout: { ...paper.layout, borderStyle: "hairline" },
    plainTranscriptHeaderTemplate: "Memo · {title}",
    samplePayload: {
      archetype: paper.archetype, title: "Quiet hours in the nursery ring",
      participants: {
        medium: "Office memo", senderEntityId: "sato", recipientEntityIds: ["night-lead", "day-lead"],
        visibleToEntityIds: ["sato", "night-lead"],
      },
      payload: {
        date: "Cycle 81, day 3", from: "Station Services", to: "Day and night crews",
        body: "Schedule pressure drills between 10:00 and 14:00. Call the duty nurse before sounding the alarm.",
        signature: "E. Sato",
      },
    },
  }),
  defineArtifactSkin({
    ...paper,
    skinId: "event-invitation", artifactKind: "event-invitation",
    label: "Invitation",
    description: "An occasion, its time and place, and how to reply.",
    genreTags: ["fantasy_intrigue", "pure_literary"], eraTags: ["preindustrial", "modern"],
    layout: { ...paper.layout, maxWidthPx: 464, borderStyle: "masthead" },
    tokens: { ...paper.tokens, headerBg: "--bg-canvas" },
    plainTranscriptHeaderTemplate: "Invitation · {title}",
    samplePayload: {
      archetype: paper.archetype, title: "The first lantern supper",
      participants: {
        medium: "Printed invitation", senderEntityId: "ines", recipientEntityIds: ["elm", "vi"],
        visibleToEntityIds: ["ines", "elm"],
      },
      payload: {
        date: "Harvest Eve at sundown", place: "The old glassworks",
        body: "Bring a lantern and the name of a person you miss.", reply: "Send word to Ines by the new moon.",
      },
    },
  }),
];
