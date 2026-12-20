// CORE §9.2. The server and terminal workers share one ordered first-party catalog.
import { calendarCultureBlueprint } from "./calendar-culture";
import { orgsBlueprint } from "./orgs";
import { economyBlueprint } from "./economy";
import { castlifeBlueprint } from "./castlife";
import { weatherBlueprint } from "./weather";
import { vehiclesBlueprint } from "./vehicles";
import { d20Blueprint } from "./d20";
import { combatBlueprint } from "./combat";
import { sheetsBlueprint } from "./sheets";
import { travelTacticsBlueprint } from "./travel-tactics";
import { gearRulesBlueprint } from "./gear-rules";
export { RULES_TACTICS_BLUEPRINTS } from "./rules-registry";
export { computeWeatherPortalPermeability } from "./weather";
export { calendarCultureBlueprint, orgsBlueprint, economyBlueprint, castlifeBlueprint, weatherBlueprint, vehiclesBlueprint, d20Blueprint, combatBlueprint, sheetsBlueprint, travelTacticsBlueprint, gearRulesBlueprint };
export const ALL_FIRST_PARTY_BLUEPRINTS = [
  calendarCultureBlueprint, orgsBlueprint, economyBlueprint, castlifeBlueprint, weatherBlueprint, vehiclesBlueprint,
  d20Blueprint, combatBlueprint, sheetsBlueprint, travelTacticsBlueprint, gearRulesBlueprint,
] as const;
export const FIRST_PARTY_BLUEPRINT_MAP = new Map(ALL_FIRST_PARTY_BLUEPRINTS.map(b => [b.id,b]));
