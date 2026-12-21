// CORE §§3.3, 9.3 #9 and UX §4. Custom character fields, dependent
// arithmetic and bounded clocks run in the same guest transaction.
import { arr, int, map, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text, type BlueprintBundle, type BlueprintViewSpecTemplate } from "../../sdk/schema";
import { castAudiences, companion, workspaceAudiences, details, form, ledger, metrics, ownerRef, pageSource, parentRef,
  record, rules, training, verb } from "./authoring";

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
const identity = { ownerEntityId: text, status: text };
const parent = { ...identity, sheetId: text };
const indexMap = { ownerEntityId: "ownerEntityId", statusKey: "status", sortText: "label" };
const refs = [ownerRef, parentRef("sheetId", "character_sheets")];
const dial = obj({ label: text, filled: int({ minimum: 0 }), segments: int({ minimum: 1 }), phase: text });
const summary = obj({ ...identity, label: text, templateTitle: text, numericFields, textFields, tags: labels,
  conditions: labels, formulas, derived: numericFields, fieldSummary: text, traitSummary: text, badgeLabel: text,
  provenance: text, currentClock: opt(dial), clockSummary: text, clockCount: int(), traitCount: int() });
const clock = obj({ ...parent, id: text, label: text, filled: int({ minimum: 0 }), segments: int({ minimum: 1 }),
  progress: text, phase: text });
const upsert = verb("upsertSheet", "Edit character sheet", "Set fields, calculations, clocks and traits.", "gm_steward",
  obj({ entityId: text, templateTitle: opt(text), numericFields: opt(numericFields), textFields: opt(textFields),
    tags: opt(labels), conditions: opt(labels), formulas: opt(formulas), clocks: opt(clocks), traitBlocks: opt(traitBlocks),
    clockName: opt(text), segments: opt(int({ minimum: 1 })), trait: opt(text), description: opt(text) }), summary, "upsertSheet");
const tick = verb("tickClock", "Adjust a clock", "Advance or rewind a named clock.", "pov_actor",
  obj({ entityId: text, clockId: text, delta: int() }), clock, "tickClock");
const attribute = verb("updateAttribute", "Change an attribute", "Recalculate fields that use this value.", "gm_steward",
  obj({ entityId: text, attribute: text, value: opt(num()), description: opt(text) }), summary, "updateAttribute");
const condition = (add: boolean) => verb(add ? "addCondition" : "removeCondition",
  add ? "Add a condition" : "Remove a condition", "Change the effects listed on the sheet.", "gm_steward",
  obj({ entityId: text, condition: text }), summary, add ? "addCondition" : "removeCondition");
const add = condition(true), remove = condition(false);
const clockForm = form(tick, [record("clockId","Clock","sheets:sheet_clocks"),
  { key: "delta", label: "Segments to add or remove", kind: "number", step: 1, required: true }], "Change progress");
const sheetForms = [
  form(upsert, [{ key: "templateTitle", label: "Sheet title", kind: "text" },
    { key: "clockName", label: "New clock", kind: "text" },
    { key: "segments", label: "Clock segments", kind: "number", step: 1, min: 1 },
    { key: "trait", label: "Trait", kind: "text" }, { key: "description", label: "Trait description", kind: "text" }], "Save sheet"),
  form(attribute, [{ key: "attribute", label: "Attribute", kind: "text", required: true },
    { key: "value", label: "Number", kind: "number" }, { key: "description", label: "Text instead", kind: "text" }], "Save attribute"),
  ...[add,remove].map(action => form(action, [{ key: "condition", label: "Condition", kind: "text", required: true }], action.title)),
];
const clockDial = { type: "CycleDial" as const, label: "Progress", segments: 1, filled: 0, currentPhaseLabel: "No clock selected" };
function dialBindings(path: string) {
  return { "CycleDial.label": path+".label", "CycleDial.filled": path+".filled", "CycleDial.segments": path+".segments",
    "CycleDial.currentPhaseLabel": path+".phase" };
}
function dossier(hostSlot: BlueprintViewSpecTemplate["hostSlot"], specId: string): BlueprintViewSpecTemplate {
  const workspace = hostSlot === "world.systems.workspace", pov = hostSlot === "play.pov.folio";
  const filters = workspace ? undefined : { ownerEntityId: "$selectedId" };
  return { hostSlot, specId, title: pov ? "My sheet" : "Character sheets", ...companion,
    audiences: workspace ? workspaceAudiences : pov ? ["pov_actor"] : castAudiences,
    workspace: { archetype: "dossier", query: "sheets", ...(workspace && {detailQuery:"selected"}) },
    queries: { sheets: { tableId: "character_sheets", sortBy: "sortText", filters, limit: 12 },
      clocks: { tableId:"sheet_clocks",sortBy:"sortText",limit:50,filters:{parentRecordId:"$pageIds"} },
      ...(workspace && {selected: { tableId: "character_sheets", filters: { ownerEntityId: "$selectedId" } }}) },
    $bind: { ...dialBindings("clocks"),
      "FolioCard.cards.id":"sheets.recordId","FolioCard.cards.title":"sheets.label",
      "FolioCard.cards.subtitle":"sheets.templateTitle","FolioCard.cards.body":"sheets.fieldSummary",
      "FolioCard.cards.provenance":"sheets.provenance","FolioCard.cards.flavorCue":"sheets.traitSummary",
      Attributes: "sheets.fieldSummary", Training: "sheets.traitSummary", Effects: "sheets.badgeLabel",
      Calculations: "sheets.provenance", Progress: "sheets.clockSummary", Clocks: "sheets.clockCount", Traits: "sheets.traitCount",
      ...(workspace && {"Selected sheet":"selected.templateTitle","Selected details":"selected.fieldSummary"}) },
    nodes: [{type:"FolioCard",layout:"grid",cards:[],emptyNotice:{type:"EmptyNotice",
      title:"No sheet to display",body:"Create a character sheet to see abilities and traits."}},
      metrics("Traits","Clocks"), clockDial, details("Attributes","Training","Effects","Calculations","Progress"),
      ledger({ label: "Character", templateTitle: "Sheet", badgeLabel: "Effects", clockSummary: "Clocks" },
        "No character sheets", "Create a sheet to follow traits, abilities and progress."),
      ...(workspace ? [details("Selected sheet","Selected details"), ...sheetForms] : pov ? [clockForm] : [])] };
}
function progress(hostSlot: BlueprintViewSpecTemplate["hostSlot"], specId: string): BlueprintViewSpecTemplate {
  const workspace = hostSlot === "world.systems.workspace";
  const filters = workspace ? undefined : { ownerEntityId: "$selectedId" };
  return { hostSlot, specId, title: "Personal clocks", ...companion, audiences: workspace ? workspaceAudiences :
    hostSlot === "play.pov.folio" ? ["pov_actor"] : castAudiences,
    workspace: { archetype: "dossier", query: "clocks" },
    // One clock per record, with the same cursor on dials and rows.
    queries: { clocks: { tableId: "sheet_clocks", sortBy: "sortText", limit: 20, filters },
      total: { tableId: "sheet_clocks", aggregate: "count", filters } },
    $bind: dialBindings("clocks"), $agg: { Clocks: "total" },
    nodes: [metrics("Clocks"),clockDial,
      ledger({ label: "Clock", progress: "Progress", phase: "Stage" }, "No clocks", "Add a clock on the character sheet.")] };
}

export const sheetsBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("sheets", "Character sheets", "Skills, traits, personal clocks and calculated fields."), semver: "2.0.0",
  components: [{ componentId: "customSheet", schema: sheet }], competenceContributors: ["sheets.traits"],
  tables: [
    defineBlueprintTable({ tableId: "character_sheets", schema: summary, indexMap, uniqueBy: "ownerEntityId",
      refs: [ownerRef], omnibarIndex: { label: "label", subtitle: "templateTitle", tags: "tags" } }),
    defineBlueprintTable({ tableId: "sheet_clocks", schema: clock, indexMap: { ...indexMap, parentRecordId: "sheetId" },
      uniqueBy: ["sheetId","id"], refs, omnibarIndex: { label: "label", subtitle: "progress" } }),
    defineBlueprintTable({ tableId: "sheet_traits", schema: obj({ ...parent, id: text, title: text, summary: text }),
      indexMap: { ...indexMap, parentRecordId: "sheetId", sortText: "title" }, uniqueBy: ["sheetId","id"], refs,
      omnibarIndex: { label: "title", subtitle: "summary" } }),
  ],
  verbs: [upsert,tick,attribute,add,remove],
  viewSpecs: [dossier("world.systems.workspace","characters"), progress("world.systems.workspace","clocks"),
    dossier("cast.dossier.tab","traits"), progress("cast.dossier.tab","progress"),
    dossier("play.pov.folio","personal"), progress("play.pov.folio","personalClock")],
  guestSource: training + pageSource + `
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
async function load() {
  const id = args.entityId;
  const sheet = (await bp.get("character_sheets", id))?.data;
  if (!sheet) throw Error("Create a sheet first.");
  return sheet;
}
async function children(table) {
  const rows = [];
  for await (const row of records(table, {parentRecordId:args.entityId})) rows.push(row.data);
  return rows;
}
function clockData(c) {
  if (c.filled > c.segments) throw Error("Clock exceeds its segments.");
  const progress = c.filled + "/" + c.segments, phase = c.filled === c.segments ? "Complete" : c.filled ? "In progress" : "Not started";
  return {...c, ownerEntityId:args.entityId, sheetId:args.entityId, status:phase, phase, progress};
}
function clockSummary(clocks,selected) {
  const active = selected ?? clocks.find(c=>c.filled<c.segments) ?? clocks[0];
  const currentClock = active && {label:active.label,filled:active.filled,segments:active.segments,phase:active.phase};
  return {currentClock,clockCount:clocks.length, clockSummary:clocks.map(c=>c.label+" "+c.progress).join(" · ") || "No clocks"};
}
async function save(sheet) {
  const derived = calculate(sheet.numericFields, sheet.formulas);
  if (Object.keys(sheet.textFields).some(key=>Object.hasOwn(sheet.numericFields,key) || Object.hasOwn(derived,key)))
    throw Error("Use a different name for each attribute.");
  const fields = [sheet.numericFields,sheet.textFields,derived].flatMap(group =>
    Object.entries(group).map(([k,v]) => words(k)+" "+v));
  const provenance = sheet.formulas.map(f=>words(f.targetKey)+" = "+f.expr+" ("+f.sourceKeys.map(words).join(", ")+")");
  const data = {...sheet,derived, fieldSummary:fields.join(" · ") || "No attributes", provenance:provenance.join(" · ") || "None",
    badgeLabel:[...sheet.tags,...sheet.conditions].map(words).join(" · ") || "No tags or conditions"};
  await bp.put("character_sheets",args.entityId,data);
  return data;
}
async function replace(table, old, next) {
  const previous = new Map(old.map(row=>[row.id,row]));
  const keep = new Set(next.map(row=>row.id));
  if (keep.size !== next.length) throw Error("Repeated clock or trait.");
  for (const row of old) if (!keep.has(row.id)) await bp.tombstone(table,keyFor(args.entityId,row.id));
  for (const row of next) {
    const before = previous.get(row.id);
    if (!before || Object.keys(row).some(key=>before[key]!==row[key])) await bp.put(table,keyFor(args.entityId,row.id),row);
  }
}
async function upsertSheet() {
  const {entityId, clockName, segments, trait, description, clocks, traitBlocks, ...change} = args;
  if (!Object.keys(change).length && !clocks && !traitBlocks && !clockName && !trait) throw Error("Choose fields to change.");
  if (!!clockName !== !!segments || !!trait !== !!description) throw Error("Complete the clock or trait details.");
  const actor = await requireEntity(entityId,"person");
  const old = (await bp.get("character_sheets",entityId))?.data;
  const before = await children("sheet_clocks"), prior = await children("sheet_traits");
  const next = (clocks ?? before).map(clockData);
  if (clockName) next.push(clockData({label:clockName,id:clockName,segments,filled:0}));
  const traits = (traitBlocks ?? prior).map(t=>({...t,ownerEntityId:entityId,sheetId:entityId,status:"active"}));
  if (trait) traits.push({ownerEntityId:entityId,sheetId:entityId,status:"active",id:trait,title:trait,summary:description});
  const output = await save({templateTitle:"Character",tags:[],conditions:[],formulas:[],...old,...change,
    ownerEntityId:entityId,label:actor.canonicalName,status:"active",...clockSummary(next),traitCount:traits.length,
    numericFields:{...old?.numericFields,...change.numericFields}, textFields:{...old?.textFields,...change.textFields},
    traitSummary:traits.map(t=>t.title+" — "+t.summary).join(" · ") || "No traits"});
  if (clocks || clockName) await replace("sheet_clocks",before,next);
  if (traitBlocks || trait) await replace("sheet_traits",prior,traits);
  const patch = competencePatch(actor,traits.map(t=>[t.id,"competent",t.title+" — "+t.summary]));
  return {output,entityPatches:[patch],wordedSummary:actor.canonicalName+" · "+output.templateTitle+" · "+output.clockSummary};
}
async function tickClock() {
  const sheet = await load();
  const list = await children("sheet_clocks");
  const found = list.find(c=>keyFor(args.entityId,c.id)===args.clockId) ?? list.find(c=>c.id===args.clockId);
  if (!found || !args.delta) throw Error("Choose a clock on this sheet and a nonzero change.");
  const output = clockData({...found,filled:Math.max(0,Math.min(found.segments,found.filled+args.delta))});
  if (output.filled===found.filled) throw Error("The clock has reached its limit.");
  await bp.put("sheet_clocks",keyFor(args.entityId,found.id),output);
  await bp.put("character_sheets",args.entityId,{...sheet,...clockSummary(list.map(c=>c===found ? output : c),output)});
  return {output,wordedSummary:output.label+" · "+output.progress};
}
async function updateAttribute() {
  const sheet = await load(), {attribute, value, description} = args;
  if ((value===undefined) === (description===undefined)) throw Error("Choose a number or a text value.");
  const numericFields = {...sheet.numericFields}, textFields = {...sheet.textFields};
  delete numericFields[attribute]; delete textFields[attribute];
  const output = await save({...sheet,numericFields:{...numericFields,...(value!==undefined && {[attribute]:value})},
    textFields:{...textFields,...(description && {[attribute]:description})}});
  return {output,wordedSummary:words(attribute)+" · "+(value ?? description)};
}
async function changeCondition(add) {
  const sheet = await load(), names = new Set(sheet.conditions);
  if (names.has(args.condition)===add) throw Error(add ? "Condition already present." : "Condition not found.");
  if (add) names.add(args.condition); else names.delete(args.condition);
  const output = await save({...sheet,conditions:[...names]});
  return {output,wordedSummary:(add ? "Added " : "Removed ")+args.condition};
}
async function addCondition() { return changeCondition(true); }
async function removeCondition() { return changeCondition(false); }
`,
});
