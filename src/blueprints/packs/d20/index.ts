// CORE §§3.3, 9.3 #10 and UX §4. The odds and the committed card share
// a single calculation. Only a committed trial supplies a timeline projection.
import { arr, bool, int, map, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, text, type BlueprintBundle, type BlueprintViewSpecTemplate } from "../../sdk/schema";
import { povVerb, type PackV53Meta } from "../v53-domain";
import { castAudiences, companion, workspaceAudiences, details, form, ledger, metrics, ownerRef, pageSource, parentRef,
  rules, timeline, training, verb } from "../sheets/authoring";

const abilities = ["might", "agility", "stamina", "reason", "intuition", "presence"] as const;
const saves = ["fortitude", "reflex", "will"] as const;
const ability = oneOf(abilities);
const save = oneOf(saves);
const fields = {
  abilities: obj({ might: int(), agility: int(), stamina: int(), reason: int(), intuition: int(), presence: int() }),
  skills: map(obj({ rank: int({ minimum: 0 }), ability, misc: int() })),
  saves: obj({ fortitude: int(), reflex: int(), will: int() }),
  modifiers: arr(obj({ id: text, source: text, target: text, value: int(), kind: oneOf(["bonus", "penalty"]), situational: opt(bool()) })),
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
const identity = { ownerEntityId: text, status: text, label: text };
const stance = oneOf(["normal","advantage","disadvantage"]);
const profile = obj({ ...identity, ...fields, preparedStance: opt(stance), disabledModifiers: opt(arr(text,{uniqueItems:true})),
  skillSummary: text, conditionLabel: text, abilitySummary: text, slotSummary: text });
const level = int({ minimum: 1 }), capacity = int({ minimum: 0 });
const slot = obj({ ...identity, profileId: text, level, remaining: capacity, capacity });
const receipt = obj({ ...identity, profileId: text, sequence: int(), trial: card, body: text, breakdown: text });
const setup = verb("setAbilityScores", "Set training", "Set ability scores and update training and spell slots.", "gm_steward",
  obj({ entityId: text, abilities: opt(fields.abilities), ...Object.fromEntries(abilities.map(k => [k,opt(int())])),
    skills: opt(fields.skills), saves: opt(fields.saves), proficiencyBonus: opt(fields.proficiencyBonus),
    modifiers: opt(fields.modifiers), conditions: opt(fields.conditions), spellSlots: opt(arr(obj({ level, capacity, remaining: opt(capacity) }))),
    skillName: opt(text), skillRank: opt(int({ minimum: 0 })), skillAbility: opt(ability), skillBonus: opt(int()),
    slotLevel: opt(level), slotCapacity: opt(capacity) }), profile, "setAbilityScores");
const challenge = { entityId: text, dc: int(), advantage: opt(bool()), disadvantage: opt(bool()) };
const check = verb("rollCheck", "Roll a check", "Try a skill or ability against a difficulty.", "pov_actor",
  obj({ ...challenge, ability: opt(ability), skill: opt(text) }), card, "rollCheck");
const resist = verb("rollSavingThrow", "Roll a saving throw", "Resist an effect against a difficulty.", "pov_actor",
  obj({ ...challenge, save }), card, "rollSavingThrow");
const spend = verb("spendSpellSlot", "Spend a spell slot", "Use one spell slot at this level.", "pov_actor",
  obj({ entityId: text, level }), slot, "spendSpellSlot");
const rest = verb("completeRest", "Complete rest", "Restore expended spell slots.", "pov_actor",
  obj({ entityId: text }), obj({ restored: capacity, slotSummary: text }), "completeRest");
const effect = verb("apply_condition", "Change a condition", "Add or remove a named modifier.", "gm_steward",
  obj({ entityId: text, condition: text, remove: opt(bool()), value: opt(int()), target: opt(text) }), profile, "condition");
const trials = [check, resist].map(v => form(v, [
  ...(v === resist ? [{ key: "save", label: "Saving throw", kind: "enum" as const, options: [...saves], required: true }] :
    [{ key: "skill", label: "Skill", kind: "text" as const }, { key: "ability", label: "Ability", kind: "enum" as const, options: [...abilities] }]),
  { key: "dc", label: "Difficulty", kind: "number", required: true, step: 1 },
  { key: "advantage", label: "Advantage", kind: "toggle" }, { key: "disadvantage", label: "Disadvantage", kind: "toggle" },
], "Roll"));
function dossier(hostSlot: BlueprintViewSpecTemplate["hostSlot"], specId: string): BlueprintViewSpecTemplate {
  const workspace = hostSlot === "world.systems.workspace", pov = hostSlot === "play.pov.folio";
  return { hostSlot, specId, title: "Trials and training", ...companion,
    audiences: workspace ? workspaceAudiences : pov ? ["pov_actor"] : castAudiences,
    workspace: { archetype: "dossier", query: "profiles" },
    queries: { profiles: { tableId: "ability_profiles", sortBy: "sortText", limit: 16,
      ...(!workspace && { filters: { ownerEntityId: "$selectedId" } }) } },
    $bind: { Fortitude: "profiles.saves.fortitude", Reflex: "profiles.saves.reflex", Will: "profiles.saves.will",
      Abilities: "profiles.abilitySummary", Skills: "profiles.skillSummary", Conditions: "profiles.conditionLabel",
      "Spell slots": "profiles.slotSummary", Proficiency: "profiles.proficiencyBonus" },
    nodes: [metrics("Fortitude","Reflex","Will"), details("Abilities","Skills","Conditions","Proficiency","Spell slots"),
      ledger({ label: "Character", abilitySummary: "Abilities", skillSummary: "Skills", slotSummary: "Spell slots" },
        "No training recorded", "Set ability scores to begin making checks."),
      ...(pov ? [...trials, form(spend,[{ kind: "number", key: "level", label: "Spell level", min: 1, step: 1, required: true }],"Spend slot"),
        form(rest,[],"Restore slots")] : workspace ? [
        form(setup, [...abilities.map(key => ({ kind: "number" as const, key, label: key[0].toUpperCase()+key.slice(1), step: 1 })),
          { kind: "number", key: "proficiencyBonus", label: "Proficiency bonus", min: 0, step: 1 },
          { kind: "text", key: "skillName", label: "Skill" },
          { kind: "enum", key: "skillAbility", label: "Ability for this skill", options: [...abilities] },
          { kind: "number", key: "skillRank", label: "Skill rank", min: 0, step: 1 },
          { kind: "number", key: "skillBonus", label: "Other training bonus", step: 1 },
          { kind: "number", key: "slotLevel", label: "Spell level", min: 1, step: 1 },
          { kind: "number", key: "slotCapacity", label: "Slots at this level", min: 0, step: 1 }],"Save training"),
        form(effect,[{ kind: "text", key: "condition", label: "Condition", required: true },
          { kind: "number", key: "value", label: "Modifier", step: 1 }, { kind: "toggle", key: "remove", label: "Remove" }],"Save effect")] : [])] };
}

export const d20V53Meta: PackV53Meta = {
  workspaceAppId: "character-vitality-endeavors", suiteId: "character_rules",
  verbAuthority: {
    rollCheck: { authorityTargets: [{ arg: "entityId", tableId: "ability_profiles" }] },
    rollSavingThrow: { authorityTargets: [{ arg: "entityId", tableId: "ability_profiles" }] },
    spendSpellSlot: { authorityTargets: [{ arg: "entityId", tableId: "ability_profiles" }] },
    completeRest: { authorityTargets: [{ arg: "entityId", tableId: "ability_profiles" }] },
    prepare_trial_stance: { authorityTargets: [{ arg: "actorId", tableId: "ability_profiles" }] },
    toggle_situational_modifier: { authorityTargets: [{ arg: "actorId", tableId: "ability_profiles" }] },
    preview_odds: { readOnlyInspection: true, authorityTargets: [{ arg: "entityId", tableId: "ability_profiles" }] },
  },
  epistemicLenses: ["personal"], povAuthorityGrants: [],
  hostEngines: ["WorkspaceShell", "ClockAndTrackGrid"],
  artifactContracts: [],
  mapOverlayProjections: [],
  pressureEmitters: [],
};
export { d20V53Meta as v53Meta };

export const d20Blueprint: BlueprintBundle = defineBlueprint({
  ...rules("d20", "Trials and training", "Abilities, skills, saving throws and the odds of a trial."), semver: "2.1.0",
  competenceContributors: ["d20.skills"],
  components: [{ componentId: "d20Sheet", schema: sheet }, { componentId: "trialCard", schema: card }],
  tables: [
    defineBlueprintTable({ tableId: "ability_profiles", schema: profile, uniqueBy: "ownerEntityId", refs: [ownerRef],
      indexMap: { ownerEntityId: "ownerEntityId", statusKey: "status", sortText: "label" }, omnibarIndex: { label: "label", subtitle: "skillSummary" } }),
    ...(["skill_checks","spell_slots"] as const).map(tableId => defineBlueprintTable({ tableId,
      schema: tableId === "skill_checks" ? receipt : slot, refs: [ownerRef,parentRef("profileId","ability_profiles")],
      indexMap: { ownerEntityId: "ownerEntityId", parentRecordId: "profileId", statusKey: "status",
        sortNum: tableId === "skill_checks" ? "sequence" : "level", sortText: "label" },
      ...(tableId === "spell_slots" && { uniqueBy: ["ownerEntityId","level"] }), omnibarIndex: { label: "label" } })),
  ],
  verbs: [setup,check,resist,spend,rest,effect,
    povVerb("prepare_trial_stance","Prepare for a trial","Set your stance for the next roll.",
      {stance},obj({stance})),
    povVerb("toggle_situational_modifier","Change circumstances","Apply or set aside an available situational modifier.",
      {modifierId:text,enabled:bool()},obj({modifierId:text,enabled:bool()})),
    verb("preview_odds", "Check the odds", "Chance of success with each contribution.", "pov_actor", trial, odds, "preview")],
  viewSpecs: [dossier("world.systems.workspace","abilities"),dossier("cast.dossier.tab","training"),dossier("play.pov.folio","attempt"),
    { hostSlot: "timeline.receipt.card", specId: "trial", title: "Trial results", audiences: castAudiences, ...companion,
      queries: { checks: { tableId: "skill_checks", sortBy: "sortNum", direction: "desc", limit: 12 } },
      $bind: { title: "checks.label", body: "checks.body", Modifiers: "checks.breakdown",
        "ProgressBar.current": "checks.trial.oddsPercent" },
      nodes: [{ type: "ProgressBar", label: "Chance of success", current: 0, max: 100, unit: "%" }, details("Modifiers"),
        timeline("No rolls yet","Committed checks and saving throws appear here.")] }],
  guestSource: training + pageSource + `
async function current() {
  const id=args.entityId ?? args.actorId;
  const row = await bp.get("ability_profiles",id);
  if (row?.data.ownerEntityId!==id || row.data.status!=="active") throw Error("Set training first.");
  return row.data;
}
function situational(m) {
  return !m.id.startsWith("condition:") && (m.situational ?? m.id.startsWith("situational:"));
}
async function prepare_trial_stance({actorId,stance}) {
  const sheet=await current();
  await bp.put("ability_profiles",actorId,{...sheet,preparedStance:stance});
  return {output:{stance},wordedSummary:"Next trial · "+words(stance)};
}
async function toggle_situational_modifier({actorId,modifierId,enabled}) {
  const sheet=await current(),modifier=sheet.modifiers.find(m=>m.id===modifierId);
  if (!modifier || !situational(modifier)) throw Error("Choose a situational modifier on your sheet.");
  const disabled=new Set(sheet.disabledModifiers);
  if (enabled) disabled.delete(modifierId); else disabled.add(modifierId);
  await bp.put("ability_profiles",actorId,{...sheet,disabledModifiers:[...disabled]});
  return {output:{modifierId,enabled},wordedSummary:modifier.source+(enabled ? " applies" : " set aside")};
}
async function save(data) {
  if (new Set(data.modifiers.map(m=>m.id)).size !== data.modifiers.length) throw Error("Repeated modifier.");
  const list = [];
  for await (const row of records("spell_slots",{ownerEntityId:args.entityId},{sortBy:"sortNum"}))
    list.push(row.data.label+" · "+row.data.remaining+"/"+row.data.capacity);
  const optional=new Set(data.modifiers.filter(situational).map(m=>m.id));
  const disabledModifiers=data.disabledModifiers?.filter(id=>optional.has(id));
  const output = {...data,disabledModifiers,slotSummary:list.join(" · ") || "None", conditionLabel:data.conditions.map(words).join(" · ") || "None",
    abilitySummary:Object.entries(data.abilities).map(([k,v])=>words(k)+" "+v).join(" · "),
    skillSummary:Object.entries(data.skills).map(([k,s])=>words(k)+" "+s.rank).join(", ") || "None"};
  await bp.put("ability_profiles",args.entityId,output);
  return {output,wordedSummary:output.label+" · "+output.abilitySummary+" · "+output.slotSummary};
}
async function writeSlot(level,capacity,remaining) {
  if (remaining>capacity) throw Error("More slots than capacity.");
  const output = {ownerEntityId:args.entityId,profileId:args.entityId,level,capacity,remaining,
    status:remaining ? "ready" : "spent",label:"Level "+level};
  await bp.put("spell_slots",keyFor(args.entityId,level),output);
  return output;
}
async function setAbilityScores() {
  const {entityId,abilities,spellSlots,slotLevel,slotCapacity,skills,saves,conditions,proficiencyBonus,modifiers} = args;
  const actor = await requireEntity(entityId,"person");
  const old = (await bp.get("ability_profiles",entityId))?.data;
  const stats = {...old?.abilities,...abilities};
  for (const key of ["might","agility","stamina","reason","intuition","presence"]) {
    if (args[key] !== undefined) stats[key] = args[key];
    if (stats[key] === undefined) throw Error("Enter all six abilities on a new sheet.");
  }
  const data = {ownerEntityId:entityId,status:"active",label:actor.canonicalName,abilities:stats,
    preparedStance:old?.preparedStance,disabledModifiers:old?.disabledModifiers,skills:skills ?? old?.skills ?? {},
    saves:saves ?? old?.saves ?? {fortitude:0,reflex:0,will:0},conditions:conditions ?? old?.conditions ?? [],
    proficiencyBonus:proficiencyBonus ?? old?.proficiencyBonus ?? 0,modifiers:modifiers ?? old?.modifiers ?? []};
  if (args.skillName) {
    const before = data.skills[args.skillName];
    const ability = args.skillAbility ?? before?.ability;
    if (!ability) throw Error("Choose an ability for this skill.");
    data.skills = {...data.skills,[args.skillName]:{ability,rank:args.skillRank ?? before?.rank ?? 0,
      misc:args.skillBonus ?? before?.misc ?? 0}};
  } else if ([args.skillAbility,args.skillRank,args.skillBonus].some(v=>v!==undefined)) throw Error("Name the skill.");
  if ((slotLevel === undefined)!==(slotCapacity === undefined)) throw Error("Specify a spell level and its capacity.");
  const slots = [...spellSlots ?? [],...(slotLevel ? [{level:slotLevel,capacity:slotCapacity}] : [])];
  if (new Set(slots.map(r=>r.level)).size !== slots.length) throw Error("Repeated spell level.");
  if (slots.length && !old) await save(data);
  for (const s of slots) await writeSlot(s.level,s.capacity,s.remaining ?? s.capacity);
  const tiers = ["novice","competent","practitioner","expert","master"];
  const domains = Object.entries(data.skills).filter(([,s])=>s.rank>0)
    .map(([key,s])=>[key,tiers[Math.min(s.rank,tiers.length)-1],words(key)+" rank "+s.rank]);
  return {...await save(data),entityPatches:[competencePatch(actor,domains)]};
}
async function spendSpellSlot() {
  const sheet = await current();
  const slot = (await bp.get("spell_slots",keyFor(args.entityId,args.level)))?.data;
  if (!slot?.remaining) throw Error("No spell slots remain at this level.");
  const output = await writeSlot(slot.level,slot.capacity,slot.remaining-1);
  await save(sheet);
  return {output,wordedSummary:output.label+" · "+output.remaining+" remaining"};
}
async function completeRest() {
  const sheet = await current();
  let restored = 0;
  for await (const {data:s} of records("spell_slots",{ownerEntityId:args.entityId})) {
    if (s.remaining<s.capacity) { restored += s.capacity-s.remaining; await writeSlot(s.level,s.capacity,s.capacity); }
  }
  const {output} = await save(sheet);
  return {output:{restored,slotSummary:output.slotSummary},wordedSummary:"Restored "+restored+" spell slots"};
}
async function condition() {
  const sheet = await current(), name = args.condition, conditions = new Set(sheet.conditions);
  const id = "condition:" + name;
  let modifiers = [...sheet.modifiers];
  if (args.remove) {
    if (!conditions.delete(name)) throw Error("Condition not found.");
    modifiers = modifiers.filter(m => m.id !== id || m.source !== name);
  } else {
    conditions.add(name);
    if (args.value !== undefined) {
      modifiers = modifiers.filter(m => m.id !== id || m.source !== name);
      modifiers.push({ id, source: name, target: args.target ?? "all", value: args.value,
        kind: args.value < 0 ? "penalty" : "bonus" });
    } else if (args.target !== undefined) throw new Error("A targeted condition needs a value");
  }
  return save({ ...sheet, conditions: [...conditions], modifiers });
}
async function calculate() {
  const s = await current();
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
  const disabled=new Set(s.disabledModifiers);
  for (const m of s.modifiers) {
    const {source,target,kind,value}=m;
    if (!targets.has(target) || situational(m) && disabled.has(m.id)) continue;
    const key = kind + ":" + source;
    if (!applied.has(key) || Math.abs(applied.get(key).value) < Math.abs(value))
      applied.set(key, { source, value: (kind === "penalty" ? -1 : 1) * Math.abs(value) });
  }
  const explicit = new Set(s.modifiers.filter(m => m.id === "condition:" + m.source).map(m => m.source));
  for (const name of s.conditions) if (!explicit.has(name)) modifierBreakdown.push({ source: name, value: -2 });
  modifierBreakdown.push(...applied.values());
  const modifierTotal = modifierBreakdown.reduce((sum, m) => sum + m.value, 0);
  const edge = Number(advantage || s.preparedStance==="advantage") -
    Number(disadvantage || s.preparedStance==="disadvantage");
  // A natural twenty always succeeds and a one always fails. Count ordered
  // pairs as integers, avoiding floating point cancellation in the preview.
  const wins = Math.max(1, Math.min(19, 21 + modifierTotal - dc));
  const w = BigInt(wins), losses = 20n - w;
  const favorable = edge > 0 ? 400n - losses*losses : edge < 0 ? w*w : 20n*w;
  const successChancePercent = Number(favorable*100n)/400;
  return { sheet:s, edge, label, odds: { successChancePercent, modifierBreakdown, modifierTotal } };
}
async function preview() {
  const { odds } = await calculate();
  return { output: odds, wordedSummary: odds.successChancePercent + "% chance of success" };
}
async function trialRoll(isSave) {
  const { sheet, edge, label, odds } = await calculate(), { entityId, dc } = args;
  if (!!args.save !== isSave) throw Error("Choose the right kind of trial.");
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
  const sequence = snapshot.asOfStateSeq+1, key = keyFor(entityId,sequence);
  if (await bp.get("skill_checks",key)) throw Error("A roll already exists for this action.");
  if (sheet.preparedStance) {
    const {preparedStance,...spent}=sheet;
    await bp.put("ability_profiles",entityId,spent);
  }
  await bp.put("skill_checks",key,{ownerEntityId:entityId,profileId:entityId,sequence,status:outcome,
    label:words(label)+" · "+words(outcome),body:wordedSummary,trial:output,
    breakdown:odds.modifierBreakdown.map(m=>words(m.source)+" "+m.value).join(" · ")});
  return {output,wordedSummary};
}
async function rollCheck() { return trialRoll(false); }
async function rollSavingThrow() { return trialRoll(true); }
`,
});
