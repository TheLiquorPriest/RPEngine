// CORE §15.4.4, UX §§2, 13.4. Documents can refer to a property without
// transferring possession or granting the reader access.
import { defineArtifactSkin, SURFACE_VOICE_IDS, type ArtifactSkinSpec } from "../views-v3-contract";

const record = {
  packId: "properties-strongholds", archetype: "PaperDocument",
  voiceCompat: SURFACE_VOICE_IDS, pinToCaseboardEnabled: true,
  typography: { headerFont: "editorial", bodyFont: "editorial", tabularNums: true },
  tokens: {
    cardBg: "--bg-elevated", headerBg: "--bg-canvas", bodyFg: "--fg-primary",
    mutedFg: "--fg-muted", border: "--border-subtle", accent: "--accent", stampTone: "--accent",
  },
  layout: {
    maxWidthPx: 608, narrowSafe356px: true, borderStyle: "editorial_rule",
    showTimestamp: true, showSealOrStamp: true,
  },
  keeperWitnessContract: {
    witnessFields: ["senderEntityId", "recipientEntityIds", "visibleToEntityIds"],
    overTheShoulderRequiresVisualClear: true,
    syncBlueprintTable: "properties-strongholds:property_records",
  },
} as const;

export const propertiesStrongholdsArtifacts: readonly ArtifactSkinSpec[] = [
  defineArtifactSkin({
    ...record,
    skinId: "property-deed", artifactKind: "property-deed",
    label: "Property deed",
    description: "A signed conveyance with boundaries, retained rights and a registry seal.",
    genreTags: ["pure_literary", "noir_mystery"], eraTags: ["industrial", "modern"],
    plainTranscriptHeaderTemplate: "Deed · {title}",
    samplePayload: {
      archetype: record.archetype, title: "Salt Street dyehouse",
      participants: {
        medium: "Registered deed", senderEntityId: "ida", recipientEntityIds: ["paol"], visibleToEntityIds: ["ida", "paol"],
      },
      payload: {
        date: "14 May 1924", grantor: "Ida Beech", grantee: "Paol Fenn",
        body: "The sale includes the dyehouse and yard up to the mill race. The cottages retain a footpath to the well.",
        signature: "Ida Beech", seal: "Entered at the river registry",
      },
    },
  }),
  defineArtifactSkin({
    ...record,
    skinId: "lease-agreement", artifactKind: "lease-agreement",
    label: "Lease agreement",
    description: "A rental term with named parties, payment dates and agreed use.",
    genreTags: ["contemporary_drama", "pure_literary"], eraTags: ["modern"],
    typography: { ...record.typography, headerFont: "ui" },
    tokens: { ...record.tokens, headerBg: "--bg-surface" },
    plainTranscriptHeaderTemplate: "Lease · {title}",
    samplePayload: {
      archetype: record.archetype, title: "Studio above the bakery",
      participants: {
        medium: "Signed lease", senderEntityId: "gia", recipientEntityIds: ["olav"], visibleToEntityIds: ["gia", "olav"],
      },
      payload: {
        date: "1 April", term: "1 April through 30 September", rent: "$740.00 a month",
        body: "Rent falls due on the first. The tenant may teach afternoon classes. Access to the ovens is reserved to bakery staff.",
        signature: "Gia Lake and Olav Reed", seal: "Signed by both parties",
      },
    },
  }),
  defineArtifactSkin({
    ...record,
    skinId: "estate-charter", artifactKind: "estate-charter",
    label: "Estate charter",
    description: "A charter records the land, succession and obligations attached to a grant.",
    genreTags: ["fantasy_intrigue", "pure_literary"], eraTags: ["preindustrial"],
    layout: { ...record.layout, borderStyle: "masthead" },
    plainTranscriptHeaderTemplate: "Charter · {title}",
    samplePayload: {
      archetype: record.archetype, title: "The three islands of Fenlow",
      participants: {
        medium: "Illuminated charter", senderEntityId: "cairn", recipientEntityIds: ["dara"], visibleToEntityIds: ["cairn", "dara"],
      },
      payload: {
        date: "Spring court, year nine", body: "Dara and her heirs may cut reed on the three islands so long as they maintain a free ferry at each bank.",
        signature: "Cairn of the Low Court", seal: "The brass ferry bell",
      },
    },
  }),
  defineArtifactSkin({
    ...record,
    skinId: "access-ledger", artifactKind: "access-ledger",
    label: "Access ledger",
    description: "A chronological record of key issues, entries and returns.",
    genreTags: ["scifi_frontier", "noir_mystery"], eraTags: ["modern", "future"],
    typography: { headerFont: "ui", bodyFont: "mono", tabularNums: true },
    tokens: { ...record.tokens, cardBg: "--bg-surface", headerBg: "--bg-elevated" },
    layout: { ...record.layout, borderStyle: "hairline" },
    plainTranscriptHeaderTemplate: "Access ledger · {title}",
    samplePayload: {
      archetype: record.archetype, title: "Polar archive vault",
      participants: {
        medium: "Watch register", senderEntityId: "warden", recipientEntityIds: ["ellis"], visibleToEntityIds: ["warden", "ellis"],
      },
      payload: {
        date: "Watch 17", entries: [
          { time: "22:04", holder: "Mina Bell", text: "Outer key issued for seal inspection." },
          { time: "22:39", holder: "Mina Bell", text: "Key returned. Inner door still sealed." },
        ], seal: "Countersigned by Ellis",
      },
    },
  }),
];
