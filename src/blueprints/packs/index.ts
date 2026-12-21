// CORE §9.3. Providers precede their extensions in the shared first-party catalog.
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

export { RULES_TACTICS_BLUEPRINTS } from "./rules-registry";
export { computeWeatherPortalPermeability } from "./weather";
export {
  economyCoreBlueprint, economyModernBankingBlueprint, collectivesGovernanceBlueprint, outfitsEdcBlueprint,
  vehiclesBlueprint, travelTacticsBlueprint, weatherBlueprint, calendarCultureBlueprint,
  sheetsBlueprint, d20Blueprint, combatBlueprint, castlifeBlueprint,
};

export const ALL_FIRST_PARTY_BLUEPRINTS = [
  economyCoreBlueprint, economyModernBankingBlueprint, collectivesGovernanceBlueprint, outfitsEdcBlueprint,
  vehiclesBlueprint, travelTacticsBlueprint, weatherBlueprint, calendarCultureBlueprint,
  sheetsBlueprint, d20Blueprint, combatBlueprint, castlifeBlueprint,
] as const;
export const FIRST_PARTY_BLUEPRINT_MAP = new Map(ALL_FIRST_PARTY_BLUEPRINTS.map(b => [b.id, b]));
