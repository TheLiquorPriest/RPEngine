// CORE §9.3. The rules set is independently mountable, with training before combat.
import { d20Blueprint } from "./d20";
import { combatBlueprint } from "./combat";
import { sheetsBlueprint } from "./sheets";
import { travelTacticsBlueprint } from "./travel-tactics";
import { outfitsEdcBlueprint } from "./outfits-edc";

export const RULES_TACTICS_BLUEPRINTS = [
  d20Blueprint, combatBlueprint, sheetsBlueprint, travelTacticsBlueprint, outfitsEdcBlueprint,
] as const;
