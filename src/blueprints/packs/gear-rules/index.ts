// CORE §§3.3, 9.2 #11 and UX §4. Physical edges remain the sole location
// authority. Audit the projected forest before submitting one set of moves.
import { arr, bool, int, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { defineBlueprint, text, type BlueprintBundle } from "../../sdk/schema";
import { bind, castAudiences, form, rules, verb } from "../sheets/authoring";

const ids = arr(text, { uniqueItems: true });
const natural = int({ minimum: 0 }), positive = num({ exclusiveMinimum: 0 });
const limits = { maxCarryKg: positive, maxVolumeL: positive };
const outfits = arr(obj({ outfitId: text, label: text, itemEntityIds: ids, readySlotItemIds: ids }));
const load = {
  currentMassKg: num({ minimum: 0 }), currentVolumeL: num({ minimum: 0 }),
  encumbranceTier: oneOf(["unencumbered", "light", "heavy", "overloaded"]),
  loadSpeedMultiplier: opt(positive), carriedItemIds: opt(ids), readinessLabel: opt(text),
};
const loadout = obj({ ...limits, ...load, activeOutfitId: text, outfits, readyItemIds: ids,
  activeOutfitLabel: opt(text), outfitChoices: opt(text) });
const condition = obj({ durabilityCurrent: natural, durabilityMax: int({ minimum: 1 }),
  wearState: oneOf(["pristine", "worn", "damaged", "broken"]), consumableCharges: opt(natural) });
const swap = verb("swap_outfit", "Change outfit", "Exchange a named outfit or everyday carry set in one move.",
  "pov_actor", obj({ entityId: text, outfitId: text, storageEntityId: opt(text), outfits: opt(outfits),
    initialLimits: opt(obj(limits)) }), loadout, "swap");

export const gearRulesBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("gear-rules", "Outfits and equipment", "Carrying limits, ready items, wear and supplies."),
  components: [{ componentId: "loadoutState", schema: loadout }, { componentId: "itemCondition", schema: condition }],
  salienceEmitters: [{ emitterId: "encumbrance_strain", maxSlotsPerActor: 1 }],
  verbs: [
    swap,
    verb("set_readiness", "Change readiness", "Draw a carried item or put it away.", "pov_actor",
      obj({ entityId: text, itemId: text, ready: bool() }), loadout, "readiness"),
    verb("apply_wear", "Record wear", "Deduct durability or expend charges.", "gm_steward",
      obj({ entityId: text, durabilityLoss: opt(natural), chargesUsed: opt(natural),
        initialDurability: opt(int({ minimum: 1 })), initialCharges: opt(natural) }), condition, "wear"),
    verb("lint_loadout", "Inspect equipment", "Check load, containment and equipment condition.", "gm_steward",
      obj({ entityId: text }), obj({ ...load, valid: bool(), issues: arr(obj({ code: text, entityId: text })) }), "lint"),
  ],
  viewSpecs: [
    { hostSlot: "play.pov.folio", specId: "load", title: "Everyday carry", audiences: ["pov_actor"],
      nodes: [{ type: "ProgressBar", label: "Carried weight", current: 0, max: 1, unit: "kg" },
        { type: "BadgeStrip", badges: [{ label: "Nothing ready" }] },
        { type: "KeyValueList", entries: [{ label: "Wearing", value: "None" }, { label: "Outfits", value: "None" }] },
        form(swap, [{ kind: "text", key: "outfitId", label: "Outfit name", required: true },
          { kind: "text", key: "storageEntityId", label: "Wardrobe" }], "Change outfit")],
      bindings: bind("loadoutState", { "0.current": "currentMassKg", "0.max": "maxCarryKg",
        "1.badges.0.label": "readinessLabel", "2.entries.0.value": "activeOutfitLabel", "2.entries.1.value": "outfitChoices" }) },
    { hostSlot: "cast.dossier.tab", specId: "equipment", title: "Equipment", audiences: castAudiences,
      nodes: [{ type: "ProgressBar", label: "Carried weight", current: 0, max: 1, unit: "kg" },
        { type: "ProgressBar", label: "Packed volume", current: 0, max: 1, unit: "L" },
        { type: "BadgeStrip", badges: [{ label: "Unencumbered" }, { label: "Nothing ready" }] }],
      bindings: bind("loadoutState", { "0.current": "currentMassKg", "0.max": "maxCarryKg",
        "1.current": "currentVolumeL", "1.max": "maxVolumeL", "2.badges.0.label": "encumbranceTier",
        "2.badges.1.label": "readinessLabel" }) },
  ],
  guestSource: `
let inventory;
function selected() {
  return inventory ??= new Map(entities.map(e => [e.entityId, e]));
}
const moves = new Map();
function item(id) {
  const e = selected().get(id);
  if (!e || !["container","item"].includes(e.kind)) throw new Error("Missing equipment");
  return e;
}
function edge(id) {
  return moves.get(id) ?? selected().get(id)?.physicalParent;
}
function parent(p) {
  return p?.parentEntityId ?? p?.surfaceEntityId ?? p?.hostEntityId;
}
function carrier() {
  const actor = selected().get(args.entityId);
  if (actor?.kind !== "person") throw new Error("Missing carrier");
  return actor;
}
function carried(id, actorId, original = false) {
  const visited = new Set();
  while (id && !visited.has(id)) {
    if (id === actorId) return true;
    visited.add(id);
    id = parent(original ? selected().get(id)?.physicalParent : edge(id));
  }
  return false;
}
function accessible(id, actor) {
  const visited = new Set();
  while (id !== actor.entityId) {
    const e = item(id), p = edge(id);
    if (visited.has(id) || !e.aliveOrIntact || e.attributes?.locked || e.presence === "away" ||
        !p || p.mode === "part_of") throw new Error("Equipment unavailable");
    visited.add(id);
    if (p.mode === "at_place") {
      const here = actor.physicalParent?.pose;
      if (!here || p.pose.placeId !== here.placeId || p.pose.realityId !== here.realityId)
        throw new Error("Equipment out of reach");
      return;
    }
    id = parent(p);
  }
}
function inspect(actor, loadout) {
  const issues = [], carriedItemIds = [], readyItemIds = [];
  const issue = (code, entityId = actor.entityId) => issues.push({ code, entityId });
  const expected = new Set([...(loadout.carriedItemIds ?? []), ...(loadout.readyItemIds ?? []),
    ...(loadout.outfits.find(o => o.outfitId === loadout.activeOutfitId)?.itemEntityIds ?? [])]);
  for (const id of expected) if (!selected().has(id)) issue("missing_item", id);
  let currentMassKg = 0, currentVolumeL = 0;
  for (const e of entities) {
    const id = e.entityId, p = edge(id);
    if (!["item","container"].includes(e.kind)) continue;
    if (!carried(id, actor.entityId)) {
      if (expected.has(id) && !carried(id, actor.entityId, true)) issue("invalid_parent", id);
      continue;
    }
    const scalar = e.physical;
    carriedItemIds.push(id);
    currentMassKg += (scalar?.massKg ?? 0) * (scalar?.quantity ?? 1);
    currentVolumeL += (scalar?.volumeL ?? 0) * (scalar?.quantity ?? 1);
    if (p?.mode === "inside" && p.parentEntityId === actor.entityId && ["worn","ready"].includes(p.slot)) {
      if (p.slot === "ready") readyItemIds.push(id);
      if (!e.aliveOrIntact || bp.component(id,"itemCondition")?.wearState === "broken") issue("broken_equipped", id);
    }
  }
  if (currentMassKg > loadout.maxCarryKg) issue("overweight");
  if (currentVolumeL > loadout.maxVolumeL) issue("overvolume");
  const ratio = Math.max(currentMassKg / loadout.maxCarryKg, currentVolumeL / loadout.maxVolumeL);
  const encumbranceTier = ratio > 1 ? "overloaded" : ratio > 0.75 ? "heavy" : ratio > 0.5 ? "light" : "unencumbered";
  const loadSpeedMultiplier = ({ unencumbered: 1, light: 0.9, heavy: 0.7, overloaded: 0.4 })[encumbranceTier];
  const readinessLabel = readyItemIds.length ? readyItemIds.length + " ready" : "Nothing ready";
  return { issues, readyItemIds, load: { carriedItemIds, currentMassKg, currentVolumeL, readinessLabel,
    encumbranceTier, loadSpeedMultiplier } };
}
function signals(actor, load) {
  if (load.loadSpeedMultiplier >= 0.9) return [];
  return [{ actorId: actor.entityId, emitterId: "encumbrance_strain",
    text: load.currentMassKg + " kg · " + load.currentVolumeL + " L · " + load.encumbranceTier }];
}
function finish(actor, loadout) {
  const { issues, readyItemIds, load } = inspect(actor, loadout);
  if (issues.some(i => ["missing_item","invalid_parent"].includes(i.code))) throw new Error("Incomplete carried inventory");
  const activeOutfitLabel = loadout.outfits.find(o => o.outfitId === loadout.activeOutfitId).label;
  const outfitChoices = loadout.outfits.map(o => o.label).join(" · ");
  const output = { ...loadout, ...load, readyItemIds, activeOutfitLabel, outfitChoices };
  return { output, componentWrites: [{ entityId: actor.entityId, componentId: "loadoutState", data: output }],
    entityPatches: Array.from(moves, ([entityId, physicalParent]) => ({ entityId, physicalParent })),
    salienceSignals: signals(actor, load), wordedSummary: output.readinessLabel + " · " + output.currentMassKg + " kg" };
}
function swap() {
  const actor = carrier(), { entityId, outfitId, storageEntityId, initialLimits } = args;
  const old = bp.component(entityId, "loadoutState");
  if (!old && !initialLimits) throw new Error("Set initial carrying limits");
  if (old && initialLimits) throw new Error("Carrying limits already established");
  const outfits = args.outfits ?? old?.outfits;
  const named = outfits?.filter(o => o.label === outfitId);
  const outfit = outfits?.find(o => o.outfitId === outfitId) ?? (named?.length === 1 && named[0]);
  if (!outfit || new Set(outfits.map(o => o.outfitId)).size !== outfits.length ||
      outfits.some(o => o.readySlotItemIds.some(id => !o.itemEntityIds.includes(id)))) throw new Error("Invalid outfit");
  const incoming = new Set(outfit.itemEntityIds);
  if (storageEntityId) {
    if (item(storageEntityId).kind !== "container" || incoming.has(storageEntityId) || carried(storageEntityId, entityId))
      throw new Error("Invalid wardrobe");
    accessible(storageEntityId, actor);
  }
  for (const id of incoming) {
    accessible(id, actor);
    if (bp.component(id, "itemCondition")?.wearState === "broken") throw new Error("Broken equipment");
  }
  const replaced = new Set(old?.outfits.find(o => o.outfitId === old.activeOutfitId)?.itemEntityIds ?? []);
  for (const e of entities) {
    const p = e.physicalParent;
    if (p?.parentEntityId === entityId && ["ready","worn"].includes(p.slot)) replaced.add(e.entityId);
  }
  for (const id of replaced) {
    if (incoming.has(id)) continue;
    if (!carried(id, entityId)) throw new Error("Missing outfit piece");
    accessible(id, actor);
    if (storageEntityId) moves.set(id, { mode: "inside", parentEntityId: storageEntityId, slot: "wardrobe" });
    else {
      const pose = actor.physicalParent?.pose;
      if (!pose) throw new Error("Choose a wardrobe");
      moves.set(id, { mode: "at_place", pose: { realityId: pose.realityId, placeId: pose.placeId,
        posM: pose.posM, anchorZone: pose.anchorZone } });
    }
  }
  for (const id of incoming) moves.set(id, { mode: "inside", parentEntityId: entityId,
    slot: outfit.readySlotItemIds.includes(id) ? "ready" : "worn" });
  return finish(actor, { ...(old ?? initialLimits), activeOutfitId: outfit.outfitId, outfits });
}
function readiness() {
  const actor = carrier(), { entityId, itemId, ready } = args;
  const loadout = bp.component(entityId, "loadoutState");
  if (!loadout || !carried(itemId, entityId) || itemId === entityId) throw new Error("Item is not carried");
  accessible(itemId, actor);
  if (ready && bp.component(itemId, "itemCondition")?.wearState === "broken") throw new Error("Broken equipment");
  moves.set(itemId, { mode: "inside", parentEntityId: entityId, slot: ready ? "ready" : "stowed" });
  return finish(actor, loadout);
}
function wear() {
  const { entityId, durabilityLoss = 0, chargesUsed = 0, initialDurability, initialCharges } = args;
  item(entityId);
  const old = bp.component(entityId, "itemCondition");
  if (old && (initialDurability !== undefined || initialCharges !== undefined)) throw new Error("Already initialized");
  const durabilityMax = old?.durabilityMax ?? initialDurability;
  const charges = old?.consumableCharges ?? initialCharges;
  if (!durabilityMax || !(durabilityLoss || chargesUsed) || chargesUsed > (charges ?? 0))
    throw new Error("Missing durability or insufficient charges");
  const durabilityCurrent = Math.max(0, (old?.durabilityCurrent ?? durabilityMax) - durabilityLoss);
  const wearState = !durabilityCurrent ? "broken" : durabilityCurrent === durabilityMax ? "pristine" :
    durabilityCurrent * 2 <= durabilityMax ? "damaged" : "worn";
  const output = { durabilityCurrent, durabilityMax, wearState,
    consumableCharges: charges === undefined ? undefined : charges - chargesUsed };
  return { output, componentWrites: [{ entityId, componentId: "itemCondition", data: output }] };
}
function lint() {
  const actor = carrier(), loadout = bp.component(args.entityId, "loadoutState");
  if (!loadout) throw new Error("Missing loadout");
  const { load, issues, readyItemIds } = inspect(actor, loadout);
  if (readyItemIds.length !== loadout.readyItemIds.length || loadout.readyItemIds.some(id => !readyItemIds.includes(id)))
    issues.push({ code: "readiness_mismatch", entityId: args.entityId });
  return { output: { ...load, valid: !issues.length, issues }, salienceSignals: signals(actor, load) };
}
`,
});
