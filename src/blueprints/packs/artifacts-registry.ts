// CORE-LOGIC-SPEC §15.4 #4, UX-SPEC §13.4. Canonical barrel indexing all 29
// first-party ArtifactSpec skins across all 6 declarative host archetypes.
import { calendarCultureArtifacts } from "./calendar-culture/artifacts";
import { commsMediaArtifacts } from "./comms-media/artifacts";
import { economyCoreArtifacts } from "./economy-core/artifacts";
import { investigationsMysteriesArtifacts } from "./investigations-mysteries/artifacts";
import { propertiesStrongholdsArtifacts } from "./properties-strongholds/artifacts";
import { socialReputationArtifacts } from "./social-reputation/artifacts";
import type { ArtifactArchetype, ArtifactSkinSpec } from "./views-v3-contract";

export const ALL_ARTIFACT_SKINS: readonly ArtifactSkinSpec[] = [
  ...commsMediaArtifacts,
  ...calendarCultureArtifacts,
  ...propertiesStrongholdsArtifacts,
  ...economyCoreArtifacts,
  ...socialReputationArtifacts,
  ...investigationsMysteriesArtifacts,
];

export const ARTIFACT_SKIN_MAP: ReadonlyMap<string, ArtifactSkinSpec> = new Map(
  ALL_ARTIFACT_SKINS.map((skin) => [`${skin.packId}:${skin.artifactKind}`, skin]),
);

const byArchetype = (archetype: ArtifactArchetype): readonly ArtifactSkinSpec[] =>
  ALL_ARTIFACT_SKINS.filter((skin) => skin.archetype === archetype);

export const ARTIFACT_SKINS_BY_ARCHETYPE: Readonly<Record<ArtifactArchetype, readonly ArtifactSkinSpec[]>> = {
  MessageThread: byArchetype("MessageThread"),
  PaperDocument: byArchetype("PaperDocument"),
  ReceiptLedger: byArchetype("ReceiptLedger"),
  BroadcastClip: byArchetype("BroadcastClip"),
  TransmissionLog: byArchetype("TransmissionLog"),
  CaseExhibit: byArchetype("CaseExhibit"),
};

export const HISTORICAL_ARTIFACT_TOKEN_SKIN_MAP: ReadonlyMap<string, ArtifactSkinSpec> = new Map(
  ALL_ARTIFACT_SKINS.flatMap((skin) =>
    (skin.historicalAdapterTokens ?? []).map((token) => [token, skin] as const),
  ),
);
