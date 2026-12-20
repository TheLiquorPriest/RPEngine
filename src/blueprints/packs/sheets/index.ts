// CORE §§3.3, 9.2 #8 and UX §4. Custom character fields, dependent
// arithmetic and bounded clocks run in the same guest transaction.
import { arr, int, map, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";
import { bind, castAudiences, form, rules, training, verb } from "./authoring";

const numericFields = map(num()), textFields = map(str());
const clocks = arr(obj({ id: text, label: text, filled: int({ minimum: 0 }), segments: int({ minimum: 1 }) }));
const labels = arr(text, { uniqueItems: true });
const traitBlocks = arr(obj({ id: text, title: text, summary: text }));
const formulas = arr(obj({ targetKey: text, expr: oneOf(["sum", "avg", "max", "diff"]),
  sourceKeys: arr(text, { minItems: 1 }) }));
const sheet = obj({
  templateTitle: text, numericFields, textFields, clocks, tags: labels, traitBlocks, conditions: labels,
  derived: numericFields, formulas, fieldSummary: opt(text), traitSummary: opt(text), badgeLabel: opt(text),
});
const tick = verb("tick_sheet_clock", "Adjust a clock", "Advance or rewind a character clock.", "pov_actor",
  obj({ entityId: text, clockId: text, delta: int() }), sheet, "tickClock");

export const sheetsBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("sheets", "Character sheets", "Skills, traits, personal clocks and calculated fields."),
  components: [{ componentId: "customSheet", schema: sheet }],
  competenceContributors: ["sheets.traits"],
  verbs: [
    verb("set_sheet_fields", "Edit sheet", "Change fields and recalculate the sheet.", "gm_steward",
      obj({ entityId: text, templateTitle: opt(text), numericFields: opt(numericFields), textFields: opt(textFields),
        clocks: opt(clocks), tags: opt(labels), traitBlocks: opt(traitBlocks), conditions: opt(labels),
        formulas: opt(formulas) }), sheet, "setFields"),
    tick,
  ],
  viewSpecs: [
    { hostSlot: "cast.dossier.tab", specId: "traits", title: "Character sheet", audiences: castAudiences,
      nodes: [
        { type: "KeyValueList", entries: [{ label: "Sheet", value: "Character" }, { label: "Details", value: "None" },
          { label: "Traits", value: "None" }] },
        { type: "BadgeStrip", badges: [{ label: "No tags or conditions" }] },
      ],
      bindings: bind("customSheet", { "0.entries.0.value": "templateTitle", "0.entries.1.value": "fieldSummary",
        "0.entries.2.value": "traitSummary", "1.badges.0.label": "badgeLabel" }) },
    // The dial binds separately so an unclocked sheet still renders its fields.
    { hostSlot: "cast.dossier.tab", specId: "progress", title: "Progress", audiences: castAudiences,
      nodes: [{ type: "CycleDial", label: "Progress", filled: 0, segments: 1, currentPhaseLabel: "First clock" }],
      bindings: bind("customSheet", { "0.segments": "clocks.0.segments", "0.filled": "clocks.0.filled",
        "0.currentPhaseLabel": "clocks.0.label" }) },
    { hostSlot: "play.pov.folio", specId: "personal", title: "My sheet", audiences: ["pov_actor"],
      nodes: [{ type: "KeyValueList", entries: [{ label: "Details", value: "None" }, { label: "Traits", value: "None" }] },
        { type: "BadgeStrip", badges: [{ label: "No tags or conditions" }] }],
      bindings: bind("customSheet", { "0.entries.0.value": "fieldSummary", "0.entries.1.value": "traitSummary",
        "1.badges.0.label": "badgeLabel" }) },
    { hostSlot: "play.pov.folio", specId: "personalClock", title: "My clocks", audiences: ["pov_actor"],
      nodes: [{ type: "CycleDial", label: "Progress", filled: 0, segments: 1, currentPhaseLabel: "First clock",
        interactiveVerb: form(tick, [{ kind: "text", key: "clockId", label: "Clock", required: true },
          { kind: "number", key: "delta", label: "Segments to add or remove", required: true, step: 1 }], "Change progress") }],
      bindings: bind("customSheet", { "0.segments": "clocks.0.segments", "0.filled": "clocks.0.filled",
        "0.currentPhaseLabel": "clocks.0.label" }) },
  ],
  guestSource: training + `
function calculate(fields, formulas) {
  const definitions = new Map(), visiting = new Set(), values = new Map();
  for (const formula of formulas) {
    const key = formula.targetKey;
    if (Object.hasOwn(fields, key) || definitions.has(key)) throw new Error("Duplicate field " + key);
    definitions.set(key, formula);
  }
  function resolve(key) {
    if (Object.hasOwn(fields, key)) return fields[key];
    if (values.has(key)) return values.get(key);
    if (visiting.has(key)) throw new Error("Circular calculation");
    const formula = definitions.get(key);
    if (!formula) throw new Error("Unknown source field " + key);
    visiting.add(key);
    const numbers = formula.sourceKeys.map(resolve);
    const value = numbers.reduce((a, b) => formula.expr === "diff" ? a - b :
      formula.expr === "max" ? Math.max(a,b) : a + b) / (formula.expr === "avg" ? numbers.length : 1);
    if (!Number.isFinite(value)) throw new Error("Calculation overflow");
    visiting.delete(key);
    values.set(key, value);
    return value;
  }
  for (const key of definitions.keys()) resolve(key);
  return Object.fromEntries(values);
}
function save(sheet, entityPatches) {
  const details = [sheet.numericFields, sheet.textFields, sheet.derived].flatMap(fields =>
    Object.entries(fields).map(([k,v]) => words(k) + " " + v));
  for (const c of sheet.clocks) details.push(c.label + " " + c.filled + "/" + c.segments);
  const data = { ...sheet, fieldSummary: details.join(" · ") || "No fields",
    traitSummary: sheet.traitBlocks.map(t => t.title + " — " + t.summary).join(" · ") || "No traits",
    badgeLabel: [...sheet.tags, ...sheet.conditions].map(words).join(" · ") || "No tags or conditions" };
  return { output: data, entityPatches, componentWrites: [{ entityId: args.entityId, componentId: "customSheet", data }] };
}
function setFields() {
  const { entityId, ...change } = args;
  const old = bp.component(entityId, "customSheet");
  if (!Object.keys(change).length) throw new Error("Missing sheet fields");
  const sheet = { templateTitle: "Character", clocks: [], tags: [], traitBlocks: [], conditions: [], formulas: [], ...old, ...change,
    numericFields: { ...old?.numericFields, ...change.numericFields },
    textFields: { ...old?.textFields, ...change.textFields } };
  for (const list of [sheet.clocks, sheet.traitBlocks])
    if (new Set(list.map(v => v.id)).size !== list.length) throw new Error("Repeated clock or trait");
  if (sheet.clocks.some(c => c.filled > c.segments)) throw new Error("Clock exceeds its segments");
  sheet.derived = calculate(sheet.numericFields, sheet.formulas);
  const traits = sheet.traitBlocks.map(t => [t.id, "competent", t.title + " — " + t.summary]);
  return save(sheet, [competencePatch(entityId, traits)]);
}
function tickClock() {
  const sheet = bp.component(args.entityId, "customSheet");
  const named = sheet?.clocks.filter(c => c.label === args.clockId);
  const clock = sheet?.clocks.find(c => c.id === args.clockId) ?? (named?.length === 1 && named[0]);
  if (!clock || !args.delta) throw new Error("Select a clock and a nonzero change");
  const filled = Math.max(0, Math.min(clock.segments, clock.filled + args.delta));
  return save({ ...sheet, clocks: sheet.clocks.map(c => c === clock ? { ...c, filled } : c) }, []);
}
`,
});
