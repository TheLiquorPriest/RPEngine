// CORE §§9.3, 15.4 and UX §13.3. Providers precede their extensions in the shared first-party catalog.
import { economyCoreBlueprint } from "./economy-core";
import { economyModernBankingBlueprint } from "./economy-modern-banking";
import { collectivesGovernanceBlueprint } from "./collectives-governance";
import { outfitsEdcBlueprint } from "./outfits-edc";
import { vehiclesBlueprint } from "./vehicles";
import { travelTacticsBlueprint } from "./travel-tactics";
import { weatherBlueprint } from "./weather";
import { calendarCultureBlueprint } from "./calendar-culture";
import { sheetsBlueprint } from "./sheets";
import { d20Blueprint } from "./d20";
import { combatBlueprint } from "./combat";
import { castlifeBlueprint } from "./castlife";
import { propertiesStrongholdsBlueprint, v53Meta as propertiesStrongholdsMeta } from "./properties-strongholds";
import { healthVitalityBlueprint, v53Meta as healthVitalityMeta } from "./health-vitality";
import { endeavorsCraftingBlueprint, v53Meta as endeavorsCraftingMeta } from "./endeavors-crafting";
import { commsMediaBlueprint, v53Meta as commsMediaMeta } from "./comms-media";
import { socialReputationBlueprint, v53Meta as socialReputationMeta } from "./social-reputation";
import { investigationsMysteriesBlueprint, v53Meta as investigationsMysteriesMeta } from "./investigations-mysteries";
import { oathsQuestsBlueprint, v53Meta as oathsQuestsMeta } from "./oaths-quests";

export { RULES_TACTICS_BLUEPRINTS } from "./rules-registry";
export { computeWeatherPortalPermeability } from "./weather";
export {
  economyCoreBlueprint, economyModernBankingBlueprint, collectivesGovernanceBlueprint, outfitsEdcBlueprint,
  vehiclesBlueprint, travelTacticsBlueprint, weatherBlueprint, calendarCultureBlueprint,
  sheetsBlueprint, d20Blueprint, combatBlueprint, castlifeBlueprint,
  propertiesStrongholdsBlueprint, healthVitalityBlueprint, endeavorsCraftingBlueprint, commsMediaBlueprint,
  socialReputationBlueprint, investigationsMysteriesBlueprint, oathsQuestsBlueprint,
};

export const ALL_FIRST_PARTY_BLUEPRINTS = [
  economyCoreBlueprint, economyModernBankingBlueprint, collectivesGovernanceBlueprint, outfitsEdcBlueprint,
  vehiclesBlueprint, travelTacticsBlueprint, weatherBlueprint, calendarCultureBlueprint,
  sheetsBlueprint, d20Blueprint, combatBlueprint, castlifeBlueprint,
  propertiesStrongholdsBlueprint, healthVitalityBlueprint, endeavorsCraftingBlueprint, commsMediaBlueprint,
  socialReputationBlueprint, investigationsMysteriesBlueprint, oathsQuestsBlueprint,
] as const;
export const FIRST_PARTY_BLUEPRINT_MAP = new Map(ALL_FIRST_PARTY_BLUEPRINTS.map(b => [b.id, b]));

export type BlueprintWorkspaceId = "atlas-maps" | "finances-holdings" | "fleet-transit" | "belongings-wardrobe"
  | "orgs-governance-people" | "character-vitality-endeavors" | "comms-broadcasts" | "caseboard-vows-calendar";

// Keep host projection metadata separate from the installed v2 bundle schema.
export interface BlueprintWorkspaceMeta {
  readonly suiteId: string;
  readonly workspaceAppId: BlueprintWorkspaceId;
  readonly mapOverlayProjections: readonly {
    layerId: string; label: string; tableId: string; geometryField: string; placeRefField?: string;
    fogPolicy: "witnessed_only" | "last_known_turn" | "public_territory";
  }[];
  readonly artifactContracts: readonly {
    archetype: "MessageThread" | "PaperDocument" | "TransmissionLog" | "BroadcastClip" | "CaseExhibit" | "ReceiptLedger";
    tableId: string; witnessField: "visibleToEntityIds"; sourceField: "sourceArtifactId" | "sourceRef";
  }[];
  readonly pressureEmitters: readonly {
    emitterId: string; tableId: string; actorField: string; field: string; requires?: Readonly<Record<string, string | boolean>>;
  }[];
  readonly povAuthorityGrants: readonly ("property_access" | "enter_restricted_place" | "comms_broadcast" | "speak_for")[];
  readonly graphCanvas?: {
    mode: "network" | "caseboard"; tableId: string; edgeTableId?: string; fromField: string; toField: string;
    labelField: string; polarityField?: string; xField?: string; yField?: string;
  };
}

export const BLUEPRINT_DOMAIN_METADATA = {
  "properties-strongholds": propertiesStrongholdsMeta,
  "health-vitality": healthVitalityMeta,
  "endeavors-crafting": endeavorsCraftingMeta,
  "comms-media": commsMediaMeta,
  "social-reputation": socialReputationMeta,
  "investigations-mysteries": investigationsMysteriesMeta,
  "oaths-quests": oathsQuestsMeta,
} as const satisfies Record<string, BlueprintWorkspaceMeta>;

export const BLUEPRINT_WORKSPACE_REGISTRY = {
  "travel-tactics": "atlas-maps",
  "properties-strongholds": propertiesStrongholdsMeta.workspaceAppId,
  weather: "atlas-maps",
  "economy-core": "finances-holdings",
  "economy-modern-banking": "finances-holdings",
  vehicles: "fleet-transit",
  "outfits-edc": "belongings-wardrobe",
  "collectives-governance": "orgs-governance-people",
  castlife: "orgs-governance-people",
  "social-reputation": socialReputationMeta.workspaceAppId,
  sheets: "character-vitality-endeavors",
  d20: "character-vitality-endeavors",
  "health-vitality": healthVitalityMeta.workspaceAppId,
  combat: "character-vitality-endeavors",
  "endeavors-crafting": endeavorsCraftingMeta.workspaceAppId,
  "comms-media": commsMediaMeta.workspaceAppId,
  "investigations-mysteries": investigationsMysteriesMeta.workspaceAppId,
  "oaths-quests": oathsQuestsMeta.workspaceAppId,
  "calendar-culture": "caseboard-vows-calendar",
} as const satisfies Record<string, BlueprintWorkspaceId>;
