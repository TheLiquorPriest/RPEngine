// CORE §9.2. The rules set is independently mountable, with training before combat.
import { d20Blueprint } from "./d20";
import { combatBlueprint } from "./combat";
import { sheetsBlueprint } from "./sheets";
import { travelTacticsBlueprint } from "./travel-tactics";
import { gearRulesBlueprint } from "./gear-rules";

export const RULES_TACTICS_BLUEPRINTS = [
  d20Blueprint, combatBlueprint, sheetsBlueprint, travelTacticsBlueprint, gearRulesBlueprint,
] as const;
