// CORE §§3.3, 9.2 #5 and UX §4. A single encounter owner holds the order.
// Participants retain their own condition before and after the exchange.
import { arr, bool, int, lit, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { portalPermeabilitySchema } from "../../../kernel/types";
import { defineBlueprint, text, type BlueprintArchetype, type BlueprintBundle } from "../../sdk/schema";
import { bind, castAudiences, form, rules, training, verb } from "../sheets/authoring";

const natural = int({ minimum: 0 });
const wound = obj({ id: text, label: text, severity: oneOf(["minor", "serious", "critical"]) });
const combatant = obj({
  maxHealth: int({ minimum: 1 }), currentHealth: natural, wounds: arr(wound), stress: natural, armorClass: int(),
  cover: oneOf(["none", "half", "three_quarters", "full"]),
  stance: oneOf(["standard", "defensive", "aggressive", "incapacitated"]),
  woundLabel: opt(text), coverLabel: opt(text),
});
const encounter = obj({
  active: bool(), round: int({ minimum: 1 }), regime: lit("micro_beat"), activeTurnIndex: natural,
  recoveringIds: opt(arr(text, { uniqueItems: true })),
  initiativeOrder: arr(obj({ entityId: text, initiative: int(), actionsRemaining: natural,
    reactionAvailable: bool(), acted: bool() }), { minItems: 2 }),
});
function stencil(archetypeId: string, label: string, maxHealth: number, armorClass: number,
  competenceTags: string[], stance: string, cover: string): BlueprintArchetype {
  return { archetypeId, label, entityKind: "person", competenceTags, defaultComponents: { combatantState: {
    maxHealth, currentHealth: maxHealth, wounds: [], stress: 0, armorClass, stance, cover,
    woundLabel: "Unhurt", coverLabel: cover === "none" ? "No cover" : "Half cover",
  } } };
}
const archetypes = [
  stencil("harbor_watchman", "Harbor watchman", 14, 12, ["patrol", "restraint"], "defensive", "none"),
  stencil("dockside_cutthroat", "Dockside cutthroat", 10, 10, ["stealth", "knives"], "aggressive", "half"),
  stencil("iron_sentinel", "Iron sentinel", 22, 16, ["guard", "shields"], "standard", "none"),
];
const stamp = verb("stamp_archetype", "Apply an archetype", "Give a new character training and a combat record.",
  "gm_steward", obj({ entityId: text, archetypeId: text }), combatant, "stamp");
const point = obj({ x: num(), y: num(), z: num() });
// Adjacent rooms have distinct metric origins. The host supplies the live
// portal in the direction of travel with both floor plan landing positions.
const crossing = obj({ portalId: text, fromPlaceId: text, toPlaceId: text, fromPosM: point, toPosM: point,
  permeability: portalPermeabilitySchema });

export const combatBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("combat", "Encounters", "Initiative, actions, protection and recovery in Heartbeat time."),
  dependencies: ["d20"], archetypes, bestiaryTables: [{ tableId: "bestiary", schemaRef: "combatantState" }],
  salienceEmitters: [{ emitterId: "combat_wound", maxSlotsPerActor: 2 }],
  components: [{ componentId: "combatantState", schema: combatant }, { componentId: "combatEncounter", schema: encounter }],
  verbs: [
    stamp,
    verb("start_encounter", "Begin encounter", "Roll initiative for the selected participants.", "gm_steward",
      obj({ entityId: text, participantIds: arr(text, { minItems: 2, uniqueItems: true }) }), encounter, "start"),
    verb("take_action", "Take action", "Strike or maneuver within reach.", "pov_actor",
      obj({ entityId: text, encounterId: text, targetId: text, action: oneOf(["strike", "maneuver"]),
        rangeMeters: opt(num({ exclusiveMinimum: 0 })), reaction: opt(bool()), crossing: opt(crossing) }),
      obj({ distanceMeters: num(), attackRoll: int(), total: int(), defense: int(), hit: bool(),
        damage: natural, stress: natural, wound: opt(wound), heard: opt(bool()) }), "act"),
    verb("resolve_aftermath", "Resolve aftermath", "Close the encounter and ease immediate stress.", "gm_steward",
      obj({ entityId: text }), encounter, "aftermath", "preview_before_commit"),
  ],
  hooks: [{ hookId: "combat_round_advance", event: "onTurnClose", priority: 0, minGranularity: "detailed",
    handlerSource: "advance" }],
  viewSpecs: [
    { hostSlot: "play.pov.folio", specId: "health", title: "Health and cover", audiences: ["pov_actor"],
      nodes: [{ type: "ProgressBar", label: "Health", current: 0, max: 1 },
        { type: "BadgeStrip", badges: [{ label: "Unhurt" }, { label: "No cover" }] }],
      bindings: bind("combatantState", { "0.current": "currentHealth", "0.max": "maxHealth",
        "1.badges.0.label": "woundLabel", "1.badges.1.label": "coverLabel" }) },
    { hostSlot: "cast.dossier.tab", specId: "injuries", title: "Combat record", audiences: castAudiences,
      nodes: [{ type: "ProgressBar", label: "Health", current: 0, max: 1 },
        { type: "KeyValueList", entries: [{ label: "Wounds", value: "None" }, { label: "Stress", value: 0 },
          { label: "Armor", value: 0 }] }],
      bindings: bind("combatantState", { "0.current": "currentHealth", "0.max": "maxHealth",
        "1.entries.0.value": "woundLabel", "1.entries.1.value": "stress", "1.entries.2.value": "armorClass" }) },
    { hostSlot: "gm.desk.panel", specId: "bestiary", title: "Bestiary", audiences: ["gm_steward"],
      nodes: [form(stamp, [{ kind: "entity", key: "archetypeId", label: "Archetype", required: true,
        options: archetypes.map(a => ({ id: a.archetypeId, label: a.label })) }], "Apply")] },
  ],
  guestSource: training + `
function fighter(entityId) {
  const state = bp.component(entityId, "combatantState");
  if (!state) throw new Error("Missing combatant");
  return state;
}
function standing(entityId) {
  const actor = bp.entity(entityId), state = fighter(entityId);
  return actor.aliveOrIntact && actor.presence !== "away" && state.currentHealth > 0 && state.stance !== "incapacitated";
}
function record(entityId, state) {
  const woundLabel = state.wounds.map(w => w.label).join(" · ") || "Unhurt";
  const coverLabel = state.cover === "none" ? "No cover" : words(state.cover) + " cover";
  return { entityId, componentId: "combatantState", data: { ...state, woundLabel, coverLabel } };
}
function order(entityId, data) {
  return { entityId, componentId: "combatEncounter", data };
}
function stamp() {
  const { entityId, archetypeId } = args;
  const pattern = bp.archetype(archetypeId);
  if (!pattern || pattern.entityKind !== bp.entity(entityId)?.kind) throw new Error("Unknown or incompatible archetype");
  if (bp.component(entityId, "combatantState")) throw new Error("Already has a combat record");
  const training = (pattern.competenceTags ?? []).map(key => [key, "competent", pattern.label]);
  const write = record(entityId, pattern.defaultComponents.combatantState);
  return { output: write.data, componentWrites: [write], entityPatches: [competencePatch(entityId, training)] };
}
function modifier(id, ability) {
  const score = bp.component(id, "d20Sheet", "d20")?.abilities[ability] ?? 10;
  return Math.floor((score - 10) / 2);
}
function start() {
  const { entityId, participantIds } = args;
  if (bp.component(entityId, "combatEncounter")?.active) throw new Error("Encounter in progress");
  const initiativeOrder = participantIds.map(id => {
    if (!standing(id) || !bp.entity(id).physicalParent?.pose?.posM) throw new Error("Participant unavailable");
    return { entityId: id, initiative: bp.roll(20) + modifier(id, "agility"),
      actionsRemaining: 1, reactionAvailable: true, acted: false };
  }).sort((a,b) => b.initiative - a.initiative);
  const output = { active: true, regime: "micro_beat", round: 1, initiativeOrder, activeTurnIndex: 0 };
  return { output, componentWrites: [order(entityId, output)] };
}
function active(id) {
  const encounter = bp.component(id, "combatEncounter");
  if (!encounter?.active) throw new Error("No active encounter");
  return encounter;
}
function distance(a,b) {
  return Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
}
function reach() {
  const { entityId, targetId, crossing, rangeMeters = 1.5 } = args;
  const a = bp.entity(entityId).physicalParent?.pose, b = bp.entity(targetId).physicalParent?.pose;
  if (!a?.posM || !b?.posM || a.realityId !== b.realityId) throw new Error("Missing shared metric position");
  let distanceMeters = distance(a.posM, b.posM), heard;
  if (a.placeId !== b.placeId) {
    if (crossing?.fromPlaceId !== a.placeId || crossing.toPlaceId !== b.placeId) throw new Error("Missing connecting portal");
    const { traversal, visual, acoustic } = crossing.permeability;
    distanceMeters = distance(a.posM, crossing.fromPosM) + distance(b.posM, crossing.toPosM);
    if (traversal.state !== "open" || traversal.clearanceM === 0 || ["opaque","obscured"].includes(visual.state) ||
      visual.ambientLux === 0 || distanceMeters > (visual.lineOfSightMaxM ?? Infinity)) throw new Error("Blocked by portal");
    heard = 62 - 20 * Math.log10(Math.max(1, distanceMeters)) - acoustic.attenuationDb >= acoustic.inaudibleThresholdDb;
  } else if (crossing) throw new Error("Unexpected portal");
  if (distanceMeters > rangeMeters) throw new Error("Beyond reach");
  return { distanceMeters, heard };
}
function act() {
  const { entityId, encounterId, targetId, action, reaction } = args;
  const e = active(encounterId), turn = e.initiativeOrder[e.activeTurnIndex];
  const actor = e.initiativeOrder.find(p => p.entityId === entityId);
  if (!actor || entityId === targetId || !e.initiativeOrder.some(p => p.entityId === targetId) ||
      !standing(entityId) || !standing(targetId)) throw new Error("Invalid participants");
  if (reaction ? !actor.reactionAvailable || targetId !== turn.entityId : actor !== turn || actor.actionsRemaining < 1)
    throw new Error("Action unavailable");
  const target = fighter(targetId), attacker = fighter(entityId);
  if (target.cover === "full") throw new Error("Full cover");
  const spatial = reach();
  const attackRoll = bp.roll(20);
  const total = attackRoll + modifier(entityId, action === "strike" ? "might" : "agility") +
    (bp.component(entityId, "d20Sheet", "d20")?.proficiencyBonus ?? 0) + (attacker.stance === "aggressive" ? 2 : 0);
  const defense = target.armorClass + ({ none: 0, half: 2, three_quarters: 5 })[target.cover] +
    (target.stance === "defensive" ? 2 : target.stance === "aggressive" ? -2 : 0);
  const hit = attackRoll === 20 || (attackRoll !== 1 && total >= defense);
  const damage = hit && action === "strike" ? Math.max(1, bp.roll(6) + modifier(entityId,"might")) * (attackRoll === 20 ? 2 : 1) : 0;
  const currentHealth = Math.max(0, target.currentHealth - damage);
  const stress = target.stress + (hit ? action === "maneuver" ? 2 : 1 : 0);
  let wound;
  const salienceSignals = [];
  if (damage) {
    const severity = !currentHealth || attackRoll === 20 ? "critical" :
      damage * 3 >= target.maxHealth || currentHealth * 2 <= target.maxHealth ? "serious" : "minor";
    wound = { id: targetId + "-" + (target.wounds.length + 1), label: severity + " wound", severity };
    if (severity !== "minor") salienceSignals.push({ actorId: targetId, emitterId: "combat_wound", text: wound.label });
  }
  const initiativeOrder = e.initiativeOrder.map(p => p !== actor ? p : reaction ?
    { ...p, reactionAvailable: false } : { ...p, acted: true, actionsRemaining: p.actionsRemaining - 1 });
  const componentWrites = [order(encounterId, { ...e, initiativeOrder })];
  if (hit) componentWrites.push(record(targetId, { ...target, currentHealth, stress,
    cover: action === "maneuver" ? "none" : target.cover, stance: currentHealth ? target.stance : "incapacitated",
    wounds: wound ? [...target.wounds, wound] : target.wounds }));
  return { output: { ...spatial, attackRoll, total, defense, hit, damage, stress, wound }, componentWrites, salienceSignals,
    wordedSummary: hit ? wound?.label ?? "Cover lost" : "Miss" };
}
// Recover immediate stress once per close. An old encounter cannot erase
// wounds or relieve somebody fighting in another selected encounter.
function ease(ids, componentWrites, occupied) {
  const recoveringIds = [];
  for (const id of ids) {
    if (occupied.has(id)) continue;
    occupied.add(id);
    const state = fighter(id);
    if (state.stress > 0) componentWrites.push(record(id, { ...state, stress: state.stress - 1 }));
    if (state.stress > 1) recoveringIds.push(id);
  }
  return recoveringIds;
}
function advance() {
  const componentWrites = [];
  const encounters = components.filter(c => c.blueprintId === snapshot.blueprintId && c.componentId === "combatEncounter");
  const occupied = new Set(encounters.flatMap(c => c.data.active ? c.data.initiativeOrder.map(p => p.entityId) : []));
  for (const { entityId, data: e } of encounters) {
    if (event.entityId && event.entityId !== entityId) continue;
    if (!e.active) {
      if (e.recoveringIds?.length) {
        const recoveringIds = ease(e.recoveringIds, componentWrites, occupied);
        if (recoveringIds.length !== e.recoveringIds.length) componentWrites.push(order(entityId, { ...e, recoveringIds }));
      }
      continue;
    }
    const entries = e.initiativeOrder;
    let next = e.activeTurnIndex + 1;
    while (next <= e.activeTurnIndex + entries.length && !standing(entries[next % entries.length].entityId)) next++;
    if (next > e.activeTurnIndex + entries.length) continue;
    const wrap = next >= entries.length;
    const initiativeOrder = wrap ? entries.map(p => ({ ...p, acted: false, actionsRemaining: 1, reactionAvailable: true })) : entries;
    componentWrites.push(order(entityId, { ...e, initiativeOrder,
      round: e.round + Number(wrap), activeTurnIndex: next % entries.length }));
  }
  return { componentWrites };
}
function aftermath() {
  const e = active(args.entityId), componentWrites = [];
  const recoveringIds = ease(e.initiativeOrder.map(p => p.entityId), componentWrites, new Set());
  const output = { ...e, active: false, recoveringIds };
  componentWrites.push(order(args.entityId, output));
  return { output, componentWrites };
}
`,
});
