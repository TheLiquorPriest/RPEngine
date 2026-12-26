// CORE §15.4.4, UX §§2.3, 13.4, 13.9. Worded, tabular receipts describe
// transactions. Their advisory links never authorize a posting.
import { defineArtifactSkin, SURFACE_VOICE_IDS, type ArtifactSkinSpec } from "../views-v3-contract";

const ledger = {
  packId: "economy-core", archetype: "ReceiptLedger",
  voiceCompat: SURFACE_VOICE_IDS, pinToCaseboardEnabled: true,
  typography: { headerFont: "ui", bodyFont: "ui", tabularNums: true },
  layout: {
    maxWidthPx: 480, narrowSafe356px: true, borderStyle: "receipt_edge",
    showTimestamp: true, showSealOrStamp: true,
  },
  keeperWitnessContract: {
    witnessFields: ["senderEntityId", "recipientEntityIds", "visibleToEntityIds"],
    overTheShoulderRequiresVisualClear: true,
    syncBlueprintTable: "economy-core:journal_postings",
  },
} as const;

const ink = {
  cardBg: "--bg-elevated", headerBg: "--bg-surface", bodyFg: "--fg-primary",
  mutedFg: "--fg-muted", border: "--border-subtle", accent: "--accent",
} as const;

// The sample stamp follows the sample transaction. Live stamps follow the
// received status across all five skins, as specified by the theme registry.
const stamps = {
  Paid: "--tone-pos", Pending: "--tone-warn", Declined: "--tone-neg",
} as const;

export const economyCoreArtifacts: readonly ArtifactSkinSpec[] = [
  defineArtifactSkin({
    ...ledger,
    skinId: "bank-statement-alert", artifactKind: "bank-statement-alert",
    label: "Bank alert",
    description: "A transaction notice showing the amount, outcome and account nickname.",
    genreTags: ["contemporary_drama", "noir_mystery"], eraTags: ["modern"],
    layout: { ...ledger.layout, maxWidthPx: 400, borderStyle: "hairline" },
    tokens: { ...ink, stampTone: stamps.Declined },
    plainTranscriptHeaderTemplate: "Bank alert · {title}",
    samplePayload: {
      archetype: ledger.archetype, title: "Pier Street Credit Union",
      participants: {
        medium: "Bank alert", senderEntityId: "credit-union", recipientEntityIds: ["mai"], visibleToEntityIds: ["mai"],
      },
      payload: {
        time: "08:32", account: "Travel account", status: "Declined",
        items: [{ label: "Harbor ticket office", amount: "$38.00" }], total: "$38.00",
        note: "Card locked. No money left your account.",
      },
    },
  }),
  defineArtifactSkin({
    ...ledger,
    skinId: "wire-confirmation", artifactKind: "wire-confirmation",
    label: "Wire confirmation",
    description: "A transfer acknowledgment with the destination, fee and settlement status.",
    genreTags: ["contemporary_drama", "scifi_frontier"], eraTags: ["modern", "future"],
    tokens: { ...ink, stampTone: stamps.Pending },
    plainTranscriptHeaderTemplate: "Transfer · {title}",
    samplePayload: {
      archetype: ledger.archetype, title: "Outbound transfer to Haven Station",
      participants: {
        medium: "Transfer slip", senderEntityId: "clearing-house", recipientEntityIds: ["mari"], visibleToEntityIds: ["mari"],
      },
      payload: {
        time: "Third watch", status: "Pending",
        items: [{ label: "Berth deposit", amount: "260 credits" }, { label: "Relay fee", amount: "2 credits" }],
        total: "262 credits", note: "Awaiting the next relay window.",
      },
    },
  }),
  defineArtifactSkin({
    ...ledger,
    skinId: "shop-receipt", artifactKind: "shop-receipt",
    label: "Shop receipt",
    description: "A narrow till slip with itemized purchases and a paid total.",
    genreTags: ["pure_literary", "contemporary_drama"], eraTags: ["modern"],
    typography: { ...ledger.typography, bodyFont: "mono" },
    layout: { ...ledger.layout, maxWidthPx: 360 },
    tokens: { ...ink, headerBg: "--bg-canvas", stampTone: stamps.Paid },
    plainTranscriptHeaderTemplate: "Receipt · {title}",
    samplePayload: {
      archetype: ledger.archetype, title: "Corner Cycle Works",
      participants: {
        medium: "Till slip", senderEntityId: "pax", recipientEntityIds: ["jin"], visibleToEntityIds: ["pax", "jin"],
      },
      payload: {
        time: "17:20", status: "Paid",
        items: [{ label: "Two inner tubes", amount: "$16.00" }, { label: "Patch kit", amount: "$4.50" }],
        total: "$20.50", note: "Cash received $25.00. Change $4.50.",
      },
    },
  }),
  defineArtifactSkin({
    ...ledger,
    skinId: "merchant-invoice", artifactKind: "merchant-invoice",
    label: "Merchant invoice",
    description: "Goods and carriage appear separately above the amount due.",
    genreTags: ["fantasy_intrigue", "pure_literary"], eraTags: ["preindustrial", "industrial"],
    typography: { ...ledger.typography, headerFont: "editorial" },
    layout: { ...ledger.layout, maxWidthPx: 568, borderStyle: "editorial_rule" },
    tokens: { ...ink, stampTone: stamps.Pending },
    plainTranscriptHeaderTemplate: "Invoice · {title}",
    samplePayload: {
      archetype: ledger.archetype, title: "Cedar Street Chandlery",
      participants: {
        medium: "Invoice", senderEntityId: "sela", recipientEntityIds: ["bren"], visibleToEntityIds: ["sela", "bren"],
      },
      payload: {
        time: "Second market day", status: "Pending",
        items: [{ label: "Six coils of hemp", amount: "18 crowns" }, { label: "Cartage to the quay", amount: "3 crowns" }],
        total: "21 crowns", note: "Due before the ship clears port.",
      },
    },
  }),
  defineArtifactSkin({
    ...ledger,
    skinId: "guild-tally", artifactKind: "guild-tally",
    label: "Guild tally",
    description: "A countersigned reckoning of dues and allowances.",
    genreTags: ["fantasy_intrigue", "scifi_frontier"], eraTags: ["preindustrial", "future"],
    typography: { ...ledger.typography, headerFont: "editorial", bodyFont: "editorial" },
    tokens: { ...ink, cardBg: "--bg-surface", headerBg: "--bg-elevated", stampTone: stamps.Paid },
    plainTranscriptHeaderTemplate: "Guild tally · {title}",
    samplePayload: {
      archetype: ledger.archetype, title: "Lamplighters’ winter dues",
      participants: {
        medium: "Tally book", senderEntityId: "reeve", recipientEntityIds: ["yarrow"], visibleToEntityIds: ["reeve", "yarrow"],
      },
      payload: {
        time: "Last frost", status: "Paid",
        items: [{ label: "Winter dues", amount: "12 marks" }, { label: "Night watch allowance", amount: "−4 marks" }],
        total: "8 marks", note: "Received in full by the reeve.",
      },
    },
  }),
];
