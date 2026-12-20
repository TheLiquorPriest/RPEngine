// CORE §§3.3, 9.2 #4 and UX §4. The odds and the committed card share
// a single calculation. Only a committed trial supplies a timeline projection.
import { arr, bool, int, map, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";
import { bind, castAudiences, form, rules, training, verb } from "../sheets/authoring";

const ability = oneOf(["might", "agility", "stamina", "reason", "intuition", "presence"]);
const save = oneOf(["fortitude", "reflex", "will"]);
const fields = {
  abilities: obj({ might: int(), agility: int(), stamina: int(), reason: int(), intuition: int(), presence: int() }),
  skills: map(obj({ rank: int({ minimum: 0 }), ability, misc: int() })),
  saves: obj({ fortitude: int(), reflex: int(), will: int() }),
  modifiers: arr(obj({ id: text, source: text, target: text, value: int(), kind: oneOf(["bonus", "penalty"]) })),
  conditions: arr(text, { uniqueItems: true }), proficiencyBonus: int({ minimum: 0 }),
};
const sheet = obj({ ...fields, conditionLabel: opt(text), skillSummary: opt(text) });
const trial = obj({ entityId: text, ability: opt(ability), skill: opt(text), save: opt(save), dc: int(),
  advantage: opt(bool()), disadvantage: opt(bool()) });
const modifierBreakdown = arr(obj({ source: text, value: int() }));
const odds = obj({ successChancePercent: num(), modifierTotal: int(), modifierBreakdown });
const card = obj({
  dieRolls: arr(int({ minimum: 1, maximum: 20 }), { minItems: 1, maxItems: 2 }), chosenRoll: int(),
  modifierTotal: int(), modifierBreakdown, total: int(), dc: int(), margin: int(), oddsPercent: num(),
  outcome: oneOf(["critical_success", "success", "failure", "critical_failure"]), wordedSummary: text,
});
const roll = verb("roll_trial", "Roll a trial", "Ability, skill or saving throw against a difficulty.", "pov_actor",
  trial, card, "rollTrial");
const choices = (names: string[]) => names.map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) }));

export const d20Blueprint: BlueprintBundle = defineBlueprint({
  ...rules("d20", "Trials and training", "Ability scores, skills, saving throws and the odds of a trial."),
  competenceContributors: ["d20.skills"],
  components: [{ componentId: "d20Sheet", schema: sheet }, { componentId: "trialCard", schema: card }],
  verbs: [
    verb("set_d20_sheet", "Set training", "Replace scores and training for a character.", "gm_steward",
      obj({ entityId: text, ...fields }), sheet, "setSheet"),
    roll,
    verb("preview_odds", "Check the odds", "Chance of success with each contribution.", "pov_actor", trial, odds, "preview"),
    verb("apply_condition", "Change a condition", "Add or remove a named effect on trials.", "gm_steward",
      obj({ entityId: text, condition: text, remove: opt(bool()), value: opt(int()), target: opt(text) }), sheet, "condition"),
  ],
  viewSpecs: [
    { hostSlot: "cast.dossier.tab", specId: "training", title: "Trials and training", audiences: castAudiences,
      nodes: [
        { type: "MetricRow", items: [{ label: "Fortitude", value: 0 }, { label: "Reflex", value: 0 }, { label: "Will", value: 0 }] },
        { type: "KeyValueList", entries: [{ label: "Skills", value: "None" }, { label: "Proficiency", value: 0 }] },
        { type: "BadgeStrip", badges: [{ label: "No conditions" }] },
      ],
      bindings: bind("d20Sheet", { "0.items.0.value": "saves.fortitude", "0.items.1.value": "saves.reflex",
        "0.items.2.value": "saves.will", "1.entries.0.value": "skillSummary", "1.entries.1.value": "proficiencyBonus",
        "2.badges.0.label": "conditionLabel" }) },
    { hostSlot: "play.pov.folio", specId: "attempt", title: "Trials", audiences: ["pov_actor"],
      nodes: [form(roll, [
        { key: "skill", kind: "text", label: "Skill" },
        { key: "ability", kind: "entity", label: "Ability", options: choices(["might","agility","stamina","reason","intuition","presence"]) },
        { key: "save", kind: "entity", label: "Saving throw", options: choices(["fortitude","reflex","will"]) },
        { key: "dc", kind: "number", label: "Difficulty", required: true, step: 1 },
        { key: "advantage", kind: "toggle", label: "Advantage" },
        { key: "disadvantage", kind: "toggle", label: "Disadvantage" },
      ], "Roll")] },
    { hostSlot: "timeline.receipt.card", specId: "trial", title: "Trial", audiences: castAudiences,
      nodes: [{ type: "Callout", title: "Trial", tone: "info", body: "Trial result" }],
      bindings: bind("trialCard", { "0.body": "wordedSummary" }) },
  ],
  guestSource: training + `
function current() {
  const sheet = bp.component(args.entityId, "d20Sheet");
  if (!sheet) throw new Error("Missing training sheet");
  return sheet;
}
function store(entityId, sheet, entityPatches) {
  if (new Set(sheet.modifiers.map(m => m.id)).size !== sheet.modifiers.length) throw new Error("Repeated modifier");
  const data = { ...sheet, conditionLabel: sheet.conditions.map(words).join(" · ") || "No conditions",
    skillSummary: Object.entries(sheet.skills).map(([k,s]) => words(k) + " " + s.rank).join(", ") || "None" };
  return { output: data, componentWrites: [{ entityId, componentId: "d20Sheet", data }], entityPatches };
}
function setSheet() {
  const { entityId, ...sheet } = args;
  const tiers = ["novice", "competent", "practitioner", "expert", "master"];
  const domains = Object.entries(sheet.skills).filter(([,s]) => s.rank > 0)
    .map(([key,s]) => [key, tiers[Math.min(s.rank, tiers.length)-1], words(key) + " rank " + s.rank]);
  return store(entityId, sheet, [competencePatch(entityId, domains)]);
}
function condition() {
  const sheet = current(), name = args.condition, conditions = new Set(sheet.conditions);
  const id = "condition:" + name;
  let modifiers = [...sheet.modifiers];
  if (args.remove) {
    conditions.delete(name);
    modifiers = modifiers.filter(m => m.id !== id || m.source !== name);
  } else {
    conditions.add(name);
    if (args.value !== undefined) {
      modifiers = modifiers.filter(m => m.id !== id || m.source !== name);
      modifiers.push({ id, source: name, target: args.target ?? "all", value: args.value,
        kind: args.value < 0 ? "penalty" : "bonus" });
    } else if (args.target !== undefined) throw new Error("A targeted condition needs a value");
  }
  return store(args.entityId, { ...sheet, conditions: [...conditions], modifiers }, []);
}
function calculate() {
  const s = current();
  const { skill, save, ability, dc, advantage, disadvantage } = args;
  if ([skill, save, ability].filter(Boolean).length !== 1) throw new Error("Choose one skill, ability or saving throw");
  if (skill && !Object.hasOwn(s.skills, skill)) throw new Error("Unknown skill");
  const trained = skill && s.skills[skill];
  const stat = ability ?? trained?.ability ?? ({ fortitude: "stamina", reflex: "agility", will: "intuition" })[save];
  const label = skill ?? save ?? stat;
  const modifierBreakdown = [{ source: stat, value: Math.floor((s.abilities[stat] - 10) / 2) }];
  if (trained) {
    modifierBreakdown.push({ source: "Rank", value: trained.rank }, { source: "Other training", value: trained.misc });
    if (trained.rank > 0) modifierBreakdown.push({ source: "Proficiency", value: s.proficiencyBonus });
  }
  if (save) modifierBreakdown.push({ source: save, value: s.saves[save] });
  const group = skill ? "skill" : save ? "save" : "ability";
  const targets = new Set(["all", group, label, stat, group + "." + label, "ability." + stat]);
  // A source applying at both broad and narrow scopes contributes its strongest
  // applicable bonus and worst penalty once each.
  const applied = new Map();
  for (const { source, target, kind, value } of s.modifiers) {
    if (!targets.has(target)) continue;
    const key = kind + ":" + source;
    if (!applied.has(key) || Math.abs(applied.get(key).value) < Math.abs(value))
      applied.set(key, { source, value: (kind === "penalty" ? -1 : 1) * Math.abs(value) });
  }
  const explicit = new Set(s.modifiers.filter(m => m.id === "condition:" + m.source).map(m => m.source));
  for (const name of s.conditions) if (!explicit.has(name)) modifierBreakdown.push({ source: name, value: -2 });
  modifierBreakdown.push(...applied.values());
  const modifierTotal = modifierBreakdown.reduce((sum, m) => sum + m.value, 0);
  const edge = Number(!!advantage) - Number(!!disadvantage);
  // A natural twenty always succeeds and a one always fails. Count ordered
  // pairs as integers, avoiding floating point cancellation in the preview.
  const wins = Math.max(1, Math.min(19, 21 + modifierTotal - dc));
  const successChancePercent = edge > 0 ? (400 - (20 - wins) ** 2) / 4 : edge < 0 ? wins ** 2 / 4 : wins * 5;
  return { edge, label, odds: { successChancePercent, modifierBreakdown, modifierTotal } };
}
function preview() {
  const { odds } = calculate();
  return { output: odds, wordedSummary: odds.successChancePercent + "% chance of success" };
}
function rollTrial() {
  const { edge, label, odds } = calculate(), { entityId, dc } = args;
  const dieRolls = [bp.roll(20)];
  if (edge) dieRolls.push(bp.roll(20));
  const chosenRoll = edge > 0 ? Math.max(...dieRolls) : Math.min(...dieRolls);
  const total = chosenRoll + odds.modifierTotal;
  const outcome = chosenRoll === 20 ? "critical_success" : chosenRoll === 1 ? "critical_failure" :
    total >= dc ? "success" : "failure";
  const sign = odds.modifierTotal < 0 ? " − " : " + ";
  const wordedSummary = words(label) + " · " + words(outcome) + " · " + chosenRoll + sign +
    Math.abs(odds.modifierTotal) + " = " + total + " against " + dc + " · " + odds.successChancePercent + "% chance";
  const output = { dieRolls, chosenRoll, modifierTotal: odds.modifierTotal, modifierBreakdown: odds.modifierBreakdown,
    total, dc, outcome, margin: total - dc, oddsPercent: odds.successChancePercent, wordedSummary };
  return { output, wordedSummary, componentWrites: [{ entityId, componentId: "trialCard", data: output }] };
}
`,
});
