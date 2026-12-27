// CORE §§9.3, 15.4, 16.4 and UX §13.3. Providers precede their extensions in the shared first-party catalog.
import type { PackV53Meta, PackV54Declarations, V53WorkspaceAppId } from "./v53-domain";
export type { PackV53Meta, PackV54Declarations, PackStudioBindings, VerbAuthorityTargetResolver, V53WorkspaceAppId } from "./v53-domain";
import { economyCoreBlueprint, v53Meta as economyCoreMeta } from "./economy-core";
import { economyModernBankingBlueprint, v53Meta as economyModernBankingMeta } from "./economy-modern-banking";
import { collectivesGovernanceBlueprint, v53Meta as collectivesGovernanceMeta } from "./collectives-governance";
import { outfitsEdcBlueprint, v53Meta as outfitsEdcMeta } from "./outfits-edc";
import { vehiclesBlueprint, v53Meta as vehiclesMeta } from "./vehicles";
import { travelTacticsBlueprint, v53Meta as travelTacticsMeta } from "./travel-tactics";
import { weatherBlueprint, v53Meta as weatherMeta } from "./weather";
import { calendarCultureBlueprint, v53Meta as calendarCultureMeta } from "./calendar-culture";
import { sheetsBlueprint, v53Meta as sheetsMeta } from "./sheets";
import { d20Blueprint, v53Meta as d20Meta } from "./d20";
import { combatBlueprint, v53Meta as combatMeta } from "./combat";
import { castlifeBlueprint, v53Meta as castlifeMeta } from "./castlife";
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

// defineBlueprint validates a bundle at load time and returns a string ID.
// Keep the literal catalog keys so an omitted domain is a compilation error.
const catalog = {
  "economy-core": economyCoreBlueprint,
  "economy-modern-banking": economyModernBankingBlueprint,
  "collectives-governance": collectivesGovernanceBlueprint,
  "outfits-edc": outfitsEdcBlueprint,
  "vehicles": vehiclesBlueprint,
  "travel-tactics": travelTacticsBlueprint,
  "weather": weatherBlueprint,
  "calendar-culture": calendarCultureBlueprint,
  "sheets": sheetsBlueprint,
  "d20": d20Blueprint,
  "combat": combatBlueprint,
  "castlife": castlifeBlueprint,
  "properties-strongholds": propertiesStrongholdsBlueprint,
  "health-vitality": healthVitalityBlueprint,
  "endeavors-crafting": endeavorsCraftingBlueprint,
  "comms-media": commsMediaBlueprint,
  "social-reputation": socialReputationBlueprint,
  "investigations-mysteries": investigationsMysteriesBlueprint,
  "oaths-quests": oathsQuestsBlueprint,
} as const;
export type FirstPartyBlueprintId = keyof typeof catalog;
export const ALL_FIRST_PARTY_BLUEPRINTS = Object.freeze(Object.values(catalog));
export const FIRST_PARTY_BLUEPRINT_MAP = new Map(ALL_FIRST_PARTY_BLUEPRINTS.map(b => [b.id, b]));

export const BLUEPRINT_DOMAIN_METADATA: Readonly<Record<FirstPartyBlueprintId, PackV53Meta>> = {
  "economy-core": economyCoreMeta,
  "economy-modern-banking": economyModernBankingMeta,
  "collectives-governance": collectivesGovernanceMeta,
  "outfits-edc": outfitsEdcMeta,
  "vehicles": vehiclesMeta,
  "travel-tactics": travelTacticsMeta,
  "weather": weatherMeta,
  "calendar-culture": calendarCultureMeta,
  "sheets": sheetsMeta,
  "d20": d20Meta,
  "combat": combatMeta,
  "castlife": castlifeMeta,
  "properties-strongholds": propertiesStrongholdsMeta,
  "health-vitality": healthVitalityMeta,
  "endeavors-crafting": endeavorsCraftingMeta,
  "comms-media": commsMediaMeta,
  "social-reputation": socialReputationMeta,
  "investigations-mysteries": investigationsMysteriesMeta,
  "oaths-quests": oathsQuestsMeta,
};

export const BLUEPRINT_V54_DECLARATIONS = Object.fromEntries(
  Object.entries(catalog).map(([id, bundle]) => {
    const meta = BLUEPRINT_DOMAIN_METADATA[id as FirstPartyBlueprintId];
    return [id, bundle.v54 ?? meta.v54 ?? meta.declarations];
  }),
) as Readonly<Record<FirstPartyBlueprintId, PackV54Declarations>>;

export const BLUEPRINT_WORKSPACE_REGISTRY = Object.fromEntries(
  Object.entries(BLUEPRINT_DOMAIN_METADATA).map(([id, meta]) => [id, meta.workspaceAppId]),
) as Readonly<Record<FirstPartyBlueprintId, V53WorkspaceAppId>>;
