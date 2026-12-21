// CORE §§3.3, 9.1–9.2, API chs. 2, 7 and UX §4. Exercise real first-party
// mounts, guest calls and read projections on the same PostgreSQL cuts.
import { latencyLimit } from "../../scripts/test/limits";
import { expect, test } from "bun:test";
import { BlueprintWorkerPool, KernelSupervisor } from "../../src/supervisor";
import { openV5TestDb } from "../helpers/pg-v5";
import { branch, commitKernelMutation, undoKernelReceipt, type Database } from "../../src/kernel/cow";
import { readCut, readState } from "../../src/kernel/cow/read";
import { getPlaceFloorPlan, portalAt, setEntityPose } from "../../src/kernel/spatial";
import { fencedImproviseEntity } from "../../src/kernel/entities";
import { inspectConservation } from "../../src/kernel/conservation";
import { ALL_FIRST_PARTY_BLUEPRINTS as packs, combatBlueprint, d20Blueprint, sheetsBlueprint } from "../../src/blueprints/packs";
import { STARTER_WORLD_MANIFESTS as starters, buildCustomForgeStarter, instantiateStarterWorld } from "../../src/blueprints/starters";
import { bindValue, validatePanel } from "../../src/blueprints/forge/validate";
import * as sdk from "../../src/blueprints";

const scope = { worldId: "town", branchId: "town:main", actorSeat: "host" };
const entityId = "rowan";
const viewerMembrane = { audiences: ["pov_actor"] as sdk.BlueprintAudience[], veilState: "down" as const, povEntityId: entityId };
const town = { worldId: "town", starterId: "fantasy_town", rphSessionId: "session", availableBlueprints: packs };
async function setup(sql: Database, pool: BlueprintWorkerPool) {
  await instantiateStarterWorld(sql, town);
  return async (blueprintId: string, verb: string, args: object,
    options: Pick<sdk.BlueprintInvocation, "entityIds" | "dryRun" | "approved" | "seed"> = {}) => {
    const audience = packs.find(p => p.id === blueprintId)!.verbs.find(v => v.name === verb)!.audience;
    const r = await sdk.invokeBlueprintVerb(sql, { ...scope, blueprintId, verb, args, audience, ...options }, pool);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r;
  };
}
async function entity(sql: Database, id = entityId) {
  return (await readState(sql, await readCut(sql, scope), id))!;
}

test("all eleven bundles validate, forms name local verbs and only presentation fields can bind", async () => {
  await using pool = new BlueprintWorkerPool();
  expect(packs).toHaveLength(11);
  expect(new Set(starters.flatMap(m=>m.blueprintIds))).toEqual(new Set(packs.map(b=>b.id)));
  for (const b of packs) {
    const { valid, creativeExports } = await sdk.validateBlueprintBundle(b, pool, packs);
    expect(valid).toBe(true);
    expect(creativeExports.viewSpecs.length).toBe(b.viewSpecs.length);
    expect(b.guidanceFragments.map(f => f.markdownPath)).toEqual(["actor","steward"].map(role =>
      ".skills/blueprints/fragments/" + b.id + "-" + role + ".md"));
    for (const h of b.hooks) expect(h.event === "onClockTick").toBe(!!h.scheduleId);
    function checkForms(value: unknown) {
      if (!value || typeof value !== "object") return;
      if ("type" in value && value.type === "VerbForm")
        expect("verb" in value && b.verbs.some(v=>v.name === value.verb)).toBe(true);
      for (const child of Object.values(value)) checkForms(child);
    }
    checkForms(b.viewSpecs);
  }
  expect(d20Blueprint.competenceContributors).toEqual(["d20.skills"]);
  expect(sheetsBlueprint.competenceContributors).toEqual(["sheets.traits"]);
  expect(() => sdk.defineBlueprint({ ...d20Blueprint, id: "bad.id" })).toThrow();
  const panel = structuredClone(d20Blueprint.viewSpecs[0]);
  expect(() => bindValue(panel.nodes, "0.items.0.label", "Private")).toThrow();
  expect(() => bindValue(d20Blueprint.viewSpecs[1].nodes, "0.verb", "change")).toThrow();
  bindValue(panel.nodes, "2.badges.0.label", "internal_key");
  expect(() => validatePanel(panel, {})).toThrow("readable");
});

test("a preview has no effects and paired rolls agree with exact odds and immutable historical cards", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const invoke = await setup(sql, pool);
  const sheet = {
    entityId, abilities: { might: 11, agility: 16, stamina: 10, reason: 14, intuition: 12, presence: 9 },
    skills: { climbing: { rank: 4, ability: "agility", misc: -1 } }, saves: { fortitude: 1, reflex: 2, will: 1 },
    modifiers: [{ id: "boots", target: "climbing", source: "grip", value: 2, kind: "bonus" },
      { id: "sole", target: "all", source: "grip", value: 1, kind: "bonus" },
      { id: "wind", target: "skill", source: "gale", value: 1, kind: "penalty" }],
    conditions: [], proficiencyBonus: 2,
  };
  await invoke("d20", "set_d20_sheet", sheet);
  expect((await entity(sql)).competence).toMatchObject({ backgroundLensIds: ["rowan-origin"],
    domains: { climbing: { tier: "expert", source: "blueprint", blueprintId: "d20" }, Milling: { source: "tier0_bio" } } });
  const added = await invoke("d20", "apply_condition", { entityId, condition: "Dizzy", value: -2 });
  const ask = { entityId, skill: "climbing", dc: 17, advantage: true };
  const preview = await invoke("d20", "preview_odds", ask, { dryRun: true });
  expect(preview.receiptId).toBeUndefined();
  expect(preview.rolls).toEqual([]);
  expect(preview.output).toMatchObject({ successChancePercent: 79.75, modifierTotal: 7,
    modifierBreakdown: expect.arrayContaining([{ source: "Dizzy", value: -2 }, { source: "grip", value: 2 }]) });
  expect((await branch(sql, scope)).headSeq).toBe(added.headSeq);
  const rolled = await invoke("d20", "roll_trial", ask, { seed: 1n });
  expect(rolled.rolls.map(r => r.value)).toEqual([16, 9]);
  expect(rolled.output).toMatchObject({ dieRolls: [16, 9], chosenRoll: 16, modifierTotal: 7, total: 23,
    dc: 17, outcome: "success", margin: 6, oddsPercent: 79.75, wordedSummary: rolled.wordedPreview });
  const harder = await invoke("d20", "roll_trial", { ...ask, advantage: false, disadvantage: true }, { seed: 1n });
  expect(harder.output).toMatchObject({ dieRolls: [16, 9], chosenRoll: 9, oddsPercent: 30.25, outcome: "failure" });
  const [receipt] = await sql`SELECT after_slice->'blueprintCalls'->0->'envelope'->'output' AS card
    FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${rolled.receiptId!}`;
  expect(receipt.card).toEqual(rolled.output);
  const [panel] = await sdk.bindHostSlotViewSpecs(sql, { ...scope, entityId, viewerMembrane,
    asOfTurnSeq: rolled.headSeq, hostSlot: "timeline.receipt.card" });
  expect(panel.nodes[0]).toMatchObject({ type: "Callout", body: rolled.wordedPreview });
  await invoke("d20", "apply_condition", { entityId, condition: "Dizzy", remove: true });
  const saved = await invoke("d20", "roll_trial", { entityId, save: "reflex", dc: 80, advantage: true }, { seed: 2n });
  expect(saved.output).toMatchObject({ chosenRoll: 20, outcome: "critical_success", oddsPercent: 9.75, modifierTotal: 6 });
  await invoke("d20", "apply_condition", { entityId, condition: "Cold" });
  const single = await invoke("d20", "roll_trial", { ...ask, disadvantage: true }, { seed: 1n });
  expect(single.output).toMatchObject({ dieRolls: [16], modifierTotal: 7, oddsPercent: 55 });
  await invoke("d20", "apply_condition", { entityId, condition: "Cold", remove: true });
  expect((await invoke("d20", "preview_odds", ask, { dryRun: true })).output).toMatchObject({ modifierTotal: 9 });
});

test("a provisional opponent gets a stencil, real reach, initiative, harm, recovery and an approved aftermath", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const invoke = await setup(sql, pool);
  const { headSeq } = await branch(sql, scope);
  const targetId = "newcomer", participantIds = [entityId, targetId], entityIds = [...participantIds, "mill"];
  const pose = { realityId: "r1", placeId: "mill", posM: { x: 6, y: 1.6, z: 0 } };
  await fencedImproviseEntity(sql, { ...scope, expectedHeadSeq: headSeq, claimSummary: "A stranger arrives", entity: {
    entityId: targetId, kind: "person", canonicalName: "Tern", aliases: [], standing: "provisional",
    aliveOrIntact: true, originBlueprintId: "combat", createdAtTurnSeq: headSeq + 1,
    pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" },
    physicalParent: { mode: "at_place", pose },
  } });
  expect(await sdk.readBlueprintArchetypes(sql, scope)).toHaveLength(combatBlueprint.archetypes.length);
  await invoke("combat", "stamp_archetype", { entityId: targetId, archetypeId: "dockside_cutthroat" });
  expect((await entity(sql, targetId)).competence?.domains.stealth).toMatchObject({ blueprintId: "combat" });
  const begin = await invoke("combat", "start_encounter", { entityId: "mill", participantIds }, { entityIds, seed: 1n });
  expect(begin.output).toMatchObject({ regime: "micro_beat", round: 1, activeTurnIndex: 0,
    initiativeOrder: [{ entityId, initiative: 18 }, { entityId: targetId, initiative: 9 }] });
  const strike = { entityId, encounterId: "mill", targetId, action: "strike" };
  await expect(invoke("combat", "take_action", strike, { entityIds })).rejects.toThrow("reach");
  await setEntityPose(sql, { ...scope, entityId: targetId, expectedHeadSeq: begin.headSeq,
    pose: { ...pose, posM: { x: 2.125, y: 2.6, z: 0 } } });
  const result = await invoke("combat", "take_action", strike, { entityIds, seed: 2n });
  expect(result.output).toMatchObject({ distanceMeters: 1, attackRoll: 13, defense: 10, damage: 7, wound: { severity: "serious" } });
  expect(result.salienceSignals).toMatchObject([{ actorId: targetId, emitterId: "combat_wound", blueprintId: "combat" }]);
  await expect(invoke("combat", "take_action", strike, { entityIds })).rejects.toThrow("unavailable");
  const close = () => sdk.runBlueprintHooks(sql, { ...scope, entityIds, events: [{ type: "onTurnClose", entityId: "mill" }] }, pool);
  expect(await close()).toMatchObject({ ok: true, hookOrder: ["combat.combat_round_advance"] });
  await invoke("combat", "take_action", { ...strike, action: "maneuver", reaction: true }, { entityIds, seed: 1n });
  await expect(invoke("combat", "take_action", { ...strike, reaction: true }, { entityIds })).rejects.toThrow("unavailable");
  await close();
  const preview = await invoke("combat", "resolve_aftermath", { entityId: "mill" }, { entityIds });
  expect(preview).toMatchObject({ dryRun: true, output: { active: false, round: 2 } });
  const ended = await invoke("combat", "resolve_aftermath", { entityId: "mill" }, { entityIds, approved: true });
  expect(ended.dryRun).toBe(false);
  const [injury] = await sdk.readBlueprintComponents(sql, { ...scope, componentId: "combatantState", entityIds: [targetId] });
  expect(injury.data).toMatchObject({ currentHealth: 3, stress: 2, cover: "none", wounds: [{ severity: "serious" }] });
  await close();
  const [recovered] = await sdk.readBlueprintComponents(sql, { ...scope, componentId: "combatantState", entityIds: [targetId] });
  expect(recovered.data).toMatchObject({ currentHealth: 3, stress: 1, wounds: [{ severity: "serious" }] });
});

test("cross-room actions require a clear connecting portal and measure both landings", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const invoke = await setup(sql, pool);
  const participantIds = [entityId, "nella"], entityIds = [...participantIds, "mill"];
  await invoke("combat", "start_encounter", { entityId: "mill", participantIds }, { entityIds, seed: 1n });
  const portal = (await portalAt(sql, await readCut(sql, scope), "passage"))!;
  async function landing(placeId: string) {
    const plan = await getPlaceFloorPlan(sql, { ...scope, placeId });
    return plan!.anchorZones.find(z => z.portalId === portal.portalId)!.posM;
  }
  const crossing = { portalId: portal.portalId, fromPlaceId: portal.fromPlaceId, toPlaceId: portal.toPlaceId,
    fromPosM: await landing(portal.fromPlaceId), toPosM: await landing(portal.toPlaceId), permeability: portal.permeability };
  const act = (extra: object) => invoke("combat", "take_action", { entityId, encounterId: "mill",
    targetId: "nella", action: "maneuver", rangeMeters: 12, ...extra }, { entityIds, seed: 1n });
  await expect(act({})).rejects.toThrow("connecting portal");
  await expect(act({ crossing: { ...crossing, permeability: starters[2].portals[0].permeability } })).rejects.toThrow("Blocked");
  await expect(act({ crossing, rangeMeters: 8 })).rejects.toThrow("Beyond reach");
  const hit = await act({ crossing });
  expect(hit.output).toMatchObject({ heard: true, hit: true,
    distanceMeters: expect.closeTo(Math.hypot(8 - 2.125, 1.4) + Math.hypot(4.625, 1.4), 6) });
});

test("sheet calculations follow the dependency graph and character clocks stay in bounds", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const invoke = await setup(sql, pool);
  const set = (fields: object) => invoke("sheets", "set_sheet_fields", { entityId, ...fields });
  const formulas = [
    { targetKey: "combined", expr: "sum", sourceKeys: ["best", "average"] },
    { targetKey: "best", expr: "max", sourceKeys: ["depth", "pace"] },
    { targetKey: "average", expr: "avg", sourceKeys: ["depth", "pace"] },
    { targetKey: "gap", expr: "diff", sourceKeys: ["best", "average"] },
  ];
  const initial = await set({ templateTitle: "Apprentice", numericFields: { depth: 3, pace: 5 }, formulas,
    textFields: { mentor: "Bryn" }, tags: ["Swimmer"], conditions: ["Tired"],
    traitBlocks: [{ id: "diving", title: "Diving", summary: "Finds lost anchors by touch." }],
    clocks: [{ id: "practice", label: "Practice", filled: 1, segments: 8 }] });
  expect(initial.output).toMatchObject({ derived: { combined: 9, best: 5, average: 4, gap: 1 } });
  const edited = await set({ numericFields: { depth: 10 } });
  expect(edited.output).toMatchObject({ derived: { combined: 17.5, best: 10, average: 7.5, gap: 2.5 },
    textFields: { mentor: "Bryn" }, numericFields: { depth: 10, pace: 5 } });
  expect((await entity(sql)).competence?.domains).toMatchObject({ diving: { tier: "competent", blueprintId: "sheets" },
    Milling: { source: "tier0_bio" } });
  await expect(set({ formulas: [{ ...formulas[0], sourceKeys: ["combined"] }] })).rejects.toThrow("Circular");
  await expect(set({ formulas: [{ ...formulas[0], sourceKeys: ["missing"] }] })).rejects.toThrow("Unknown source");
  expect((await branch(sql, scope)).headSeq).toBe(edited.headSeq);
  const tick = (delta: number) => invoke("sheets", "tick_sheet_clock", { entityId, clockId: "practice", delta });
  expect((await tick(12)).output).toMatchObject({ clocks: [{ filled: 8 }] });
  const dossier = await sdk.bindHostSlotViewSpecs(sql, { ...scope, entityId, viewerMembrane, hostSlot: "cast.dossier.tab" });
  const nodes = dossier.flatMap(p => p.nodes);
  expect(nodes.find(n => n.type === "CycleDial")).toMatchObject({ filled: 8, segments: 8, currentPhaseLabel: "Practice" });
  expect(nodes).toContainEqual({ type: "BadgeStrip", badges: [{ label: "Swimmer · Tired" }] });
  expect((await tick(-10)).output).toMatchObject({ clocks: [{ filled: 0 }] });
  await set({ traitBlocks: [] });
  expect((await entity(sql)).competence?.domains.diving).toBeUndefined();
});

test("grid projection preserves the full metric pose and routes use pace, terrain, light and open gates", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const invoke = await setup(sql, pool);
  const original = (await entity(sql)).physicalParent;
  for (const [gridScaleMeters, x, y, reachCells] of [[0.74, 3, 2, 2], [1.5, 1, 1, 1], [1, 2, 2, 1]]) {
    const projection = await invoke("travel-tactics", "snap_to_grid", { entityId, gridScaleMeters });
    expect(projection.output).toMatchObject({ gridScaleMeters, gridCoordinates: { x, y, z: 0 },
      snappedPosM: { x: x * gridScaleMeters, y: y * gridScaleMeters, z: 0 }, reachCells,
      opportunityBounds: { min: { x: 0.625 }, max: { x: 3.625 } } });
    expect((await entity(sql)).physicalParent).toEqual(original);
  }
  const route = (args: object) => invoke("travel-tactics", "plan_travel",
    { entityId, fromPlaceId: "mill", toPlaceId: "store", baseSpeedKph: 4, weatherMultiplier: 1.5, pace: "cautious", ...args });
  const direct = await route({ terrainKind: "mud", lightingLevel: "dim", distanceKm: 6 });
  expect(direct.output).toMatchObject({ estimatedHours: 6, effectiveSpeedKph: 1, sightlineMeters: 30 });
  const portal = (await portalAt(sql, await readCut(sql, scope), "passage"))!;
  const shortcut = { fromPlaceId: "mill", toPlaceId: "store", terrainKind: "interior", distanceKm: 0.1,
    permeability: { ...portal.permeability, traversal: { state: "closed" } } };
  await expect(route({ legs: [shortcut] })).rejects.toThrow("No open route");
  const network = await route({ pace: "forced", weatherMultiplier: 1, lightingLevel: "bright", legs: [shortcut,
    { fromPlaceId: "mill", toPlaceId: "store", distanceKm: 3, terrainKind: "mountain" },
    { fromPlaceId: "mill", toPlaceId: "yard", distanceKm: 2, terrainKind: "road", permeability: portal.permeability },
    { fromPlaceId: "yard", toPlaceId: "store", distanceKm: 3, terrainKind: "road" }] });
  expect(network.output).toMatchObject({ path: ["mill", "yard", "store"], distanceKm: 5, effectiveSpeedKph: 5,
    estimatedHours: 1, sightlineMeters: 12 });
  expect((await entity(sql)).physicalParent).toEqual(original);
});

test("outfit changes and Undo move one edge per item, count nested contents and expose wear and overload", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using pool = new BlueprintWorkerPool();
  const invoke = await setup(sql, pool);
  const { headSeq } = await branch(sql, scope);
  const tool = await entity(sql, "tool");
  await commitKernelMutation(sql, { ...scope, expectedHeadSeq: headSeq, opKind: "equipment", entities: [{
    ...tool, entityId: "weights", canonicalName: "Counterweights", createdAtTurnSeq: headSeq + 1,
    physical: { massKg: 8, volumeL: 13, quantity: 2, stackable: true },
    physicalParent: { mode: "inside", parentEntityId: "tool" },
  }] });
  const entityIds = [entityId, "wardrobe", "tool", "coat", "weights"];
  const gear = (verb: string, args: object) => invoke("gear-rules", verb, { entityId, ...args }, { entityIds });
  const swap = () => gear("swap_outfit", { outfitId: "work", storageEntityId: "wardrobe" });
  const inspect = (entityId: string) => inspectConservation(sql, { ...scope, entityId });
  const locked = await commitKernelMutation(sql,{ ...scope, expectedHeadSeq:headSeq+1, opKind:"equipment",
    entities:[{ ...await entity(sql,"coat"), attributes:{locked:true} }] });
  await expect(swap()).rejects.toThrow("Equipment unavailable");
  await undoKernelReceipt(sql,{ ...scope,expectedHeadSeq:locked.headSeq,receiptId:locked.receiptId });
  expect((await gear("lint_loadout", {})).output).toMatchObject({ valid: true, currentMassKg: 1, currentVolumeL: 3 });
  const change = await swap();
  expect(change.output).toMatchObject({ activeOutfitId: "work", readyItemIds: ["tool"], currentMassKg: 18,
    currentVolumeL: 27, encumbranceTier: "overloaded" });
  expect(change.salienceSignals).toMatchObject([{ actorId: entityId, emitterId: "encumbrance_strain" }]);
  const coat = await inspect("coat"), weights = await inspect("weights");
  expect(coat.physicalParent).toEqual({ mode: "inside", parentEntityId: "wardrobe", slot: "wardrobe" });
  expect(weights.breadcrumb.map((e: { entityId: string }) => e.entityId)).toEqual(["tool", entityId, "mill"]);
  expect(weights.rollups.at(-1)).toMatchObject({ entityId, massKg: 18, volumeL: 27 });
  expect((await inspect("tool")).physicalParent).toEqual({ mode: "inside", parentEntityId: entityId, slot: "ready" });
  const parents = await sql`SELECT entity_id,parent_entity_id FROM rpe_v5.rpe_kernel_head_ptr
    WHERE world_id='town' AND branch_id='town:main' AND entity_id IN ('tool','coat') ORDER BY entity_id`;
  expect([...parents]).toEqual([{ entity_id: "coat", parent_entity_id: "wardrobe" }, { entity_id: "tool", parent_entity_id: entityId }]);
  await undoKernelReceipt(sql, { ...scope, expectedHeadSeq: change.headSeq, receiptId: change.receiptId! });
  expect((await inspect("tool")).physicalParent).toEqual(tool.physicalParent!);
  expect((await inspect("coat")).physicalParent).toMatchObject({ parentEntityId: entityId, slot: "worn" });
  expect((await gear("lint_loadout", {})).output).toMatchObject({ valid: true });
  await swap();
  for (const ready of [false, true]) {
    const result = await gear("set_readiness", { itemId: "tool", ready });
    expect(result.output).toMatchObject({ readyItemIds: ready ? ["tool"] : [] });
    expect((await inspect("tool")).physicalParent).toEqual({ mode: "inside", parentEntityId: entityId, slot: ready ? "ready" : "stowed" });
  }
  const drained = await gear("apply_wear", { entityId: "weights", initialDurability: 6, initialCharges: 5,
    durabilityLoss: 3, chargesUsed: 2 });
  expect(drained.output).toMatchObject({ wearState: "damaged", durabilityCurrent: 3, consumableCharges: 3 });
  await expect(gear("apply_wear", { entityId: "weights", chargesUsed: 4 })).rejects.toThrow("insufficient charges");
  const broken = await gear("apply_wear", { entityId: "tool", durabilityLoss: 11 });
  expect(broken.output).toMatchObject({ durabilityCurrent: 0, wearState: "broken" });
  const lint = await gear("lint_loadout", {});
  expect(lint.output).toMatchObject({ valid: false, issues: expect.arrayContaining([
    { code: "overweight", entityId }, { code: "overvolume", entityId }, { code: "broken_equipped", entityId: "tool" },
  ]) });
  const stowed = await gear("swap_outfit", { outfitId: "Street clothes" });
  expect(stowed.output).toMatchObject({ currentMassKg: 1, currentVolumeL: 3, readyItemIds: [] });
  expect((await inspect("tool")).physicalParent).toMatchObject({ mode: "at_place", pose: { placeId: "mill" } });
  await expect(swap()).rejects.toThrow("Broken equipment");
  expect((await branch(sql, scope)).headSeq).toBe(stowed.headSeq);
});

test("every opening date agrees with its mounted calendar for the viewpoint", async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  for (const m of starters) {
    const worldId = m.starterId, entityId = m.povEntityId, calendarEntityId = m.openings[0].initialPlaceId!;
    const { branchId } = await instantiateStarterWorld(db.sql, { worldId, starterId: worldId,
      rphSessionId: worldId + "-date", availableBlueprints: packs });
    const result = await sdk.invokeBlueprintVerb(db.sql, { worldId, branchId, actorSeat:"character:"+entityId,
      blueprintId:"calendar-culture", audience:"pov_actor", verb:"project_date", dryRun:true,
      entityIds:[entityId,calendarEntityId], args:{entityId,calendarEntityId} }, pool);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const opening = m.initialComponents.find(c=>c.entityId===entityId && c.componentId==="clockProjection");
    expect(result.output).toEqual(opening?.data);
  }
});

test("each starter persists its opening and binds folio, Atlas and GM panels on control-main without a VM", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  await using supervisor = new KernelSupervisor();
  const op = sdk.defineBlueprintReadOperations(sql).bindHostSlotViewSpecs;
  const medians: Record<string, number> = {};
  expect(starters.map(m => m.starterId)).toEqual(["fantasy_town", "modern_slice_of_life", "mystery_manor"]);
  for (const m of starters) {
    const worldId = m.starterId, branchId = worldId + ":main", rphSessionId = worldId + "-session";
    const q = { worldId, branchId };
    const main = await instantiateStarterWorld(sql, { worldId, rphSessionId, starterId: m.starterId, availableBlueprints: packs });
    expect(main).toMatchObject({ ...q, label: "main", activeRealityId: "r1", sovereigntyProfile: m.defaultSovereignty,
      rphSessionId, disposition: "live", povEntityId: m.povEntityId });
    const [world] = await sql`SELECT w.title,w.surface_voice,r.active_scene FROM rpe_v5.rpe_world w
      JOIN rpe_v5.rpe_reality r USING(world_id) WHERE world_id=${worldId} AND branch_id=${branchId} AND reality_id='r1'`;
    expect(world).toEqual({ title: m.title, surface_voice: m.surfaceVoice, active_scene: true });
    const scenes = await sql`SELECT opening_id AS "openingId",label,mode_preset AS "modePreset",
      prose_template AS "proseTemplate",initial_place_id AS "initialPlaceId",initial_clock_ms AS "initialClockMs",sort_order AS "sortOrder"
      FROM rpe_v5.rpe_world_opening WHERE world_id=${worldId} ORDER BY sort_order`;
    expect([...scenes]).toEqual(m.openings);
    const cut = await readCut(sql, q);
    for (const p of m.initialPlaces) {
      const placeId = p.entity.entityId;
      expect((await readState(sql, cut, placeId))?.kind).toBe("place");
      expect(await getPlaceFloorPlan(sql, { ...q, placeId })).toEqual(p.floorPlan);
    }
    for (const p of m.portals) expect(await portalAt(sql, cut, p.portalId)).toEqual(p);
    for (const lens of m.originLenses) {
      const person = await readState(sql, cut, lens.entityId);
      expect(person).toMatchObject({ kind: "person", competence: { backgroundLensIds: [lens.lensId] },
        physicalParent: { mode: "at_place", pose: { realityId: "r1", posM: { x: expect.any(Number) } } },
        attributes: { originLenses: [lens], pov: lens.entityId === m.povEntityId } });
    }
    const mounts = await sdk.readBlueprintMounts(sql, q);
    expect(mounts.filter(b => b.enabled).map(b => b.blueprintId).sort()).toEqual([...m.blueprintIds].sort());
    const components = await sdk.readBlueprintComponents(sql, q);
    expect(components).toHaveLength(m.initialComponents.length);
    for (const c of m.initialComponents) expect(components).toContainEqual(expect.objectContaining(c));
    const pov = { ...viewerMembrane, povEntityId: m.povEntityId };
    const gm = { audiences: ["gm_steward"] as sdk.BlueprintAudience[], veilState: "open" as const };
    const rendered = new Set<string>();
    for (const hostSlot of ["play.pov.folio", "world.atlas.lens", "gm.desk.panel"] as const) {
      const folio = hostSlot === "play.pov.folio";
      const request = { ...q, hostSlot, entityId: folio ? m.povEntityId : undefined, viewerMembrane: folio ? pov : gm };
      const times: number[] = [];
      const rows = await supervisor.runAsync(op, request);
      for (let i = 0; i < 11; i++) {
        const start = performance.now();
        const next = await supervisor.runAsync(op, request);
        times.push(performance.now() - start);
        expect(next).toEqual(rows);
      }
      medians[worldId + " " + hostSlot] = times.sort((a,b)=>a-b)[5];
      const ids = rows.map(r=>r.specId);
      const expected = folio ? ["today", "myDay", "outside", "reach", "personal", "load"] :
        hostSlot==="world.atlas.lens" ? ["localCalendar", "localWeather", "terrain"] : ["governance", "schedule"];
      if (m.blueprintIds.includes("economy") && hostSlot!=="world.atlas.lens") expected.push(folio ? "wallet" : "accounts");
      expect(ids).toEqual(expect.arrayContaining(expected));
      for (const row of rows) {
        rendered.add(row.blueprintId);
        expect(row.nodes.length).toBeGreaterThan(0);
        expect(JSON.stringify(row.nodes)).not.toMatch(/"Unknown"|"Uncounted"|"No observation yet"/);
      }
    }
    expect(rendered).toEqual(new Set(m.blueprintIds));
    expect(await supervisor.runAsync(op,{ ...q, hostSlot:"play.pov.folio", entityId:m.originLenses[1].entityId,
      viewerMembrane:pov })).toEqual([]);
    const atlas = { ...q, hostSlot:"world.atlas.lens" as const, blueprintId:"weather", viewerMembrane:gm };
    expect((await supervisor.runAsync(op,atlas))[0].specId).toBe("localWeather");
    expect(await supervisor.runAsync(op,{ ...atlas,viewerMembrane:{ ...gm,visibleEntityIds:[m.povEntityId] } })).toEqual([]);
    expect(await supervisor.runAsync(op,{ ...atlas,entityId:m.povEntityId })).toEqual([]);
  }
  console.log("Starter ViewSpec medians in ms", medians);
  expect(Math.max(...Object.values(medians))).toBeLessThan(latencyLimit(5));
  expect(supervisor.resources()["worker-blueprint"].completed).toBe(0);
});

test("a late component error rolls back the entire Forge world and the same identity can be retried", async () => {
  await using db = await openV5TestDb();
  const { sql } = db;
  const customStarter = buildCustomForgeStarter({ baseStarterId: town.starterId, blueprintIds: ["sheets", "gear-rules"] });
  customStarter.originLenses[0] = { entityId, lensId: "shipyard", title: "Boat building", background: "Built two skiffs." };
  const q = { ...town, starterId: customStarter.starterId, customStarter, title: "At the inlet", surfaceVoice: "arcane" as const };
  const invalid = structuredClone(customStarter);
  invalid.initialComponents.find(c => c.componentId === "loadoutState")!.data = {};
  await expect(instantiateStarterWorld(sql, { ...q, customStarter: invalid })).rejects.toThrow("Invalid component loadoutState");
  const rows = await sql`SELECT world_id FROM rpe_v5.rpe_world UNION ALL SELECT world_id FROM rpe_v5.rpe_branch
    UNION ALL SELECT world_id FROM rpe_v5.rpe_reality UNION ALL SELECT world_id FROM rpe_v5.rpe_world_opening
    UNION ALL SELECT world_id FROM rpe_v5.rpe_place_floor_plan UNION ALL SELECT world_id FROM rpe_v5.rpe_portal
    UNION ALL SELECT world_id FROM rpe_v5.rpe_kernel_head_ptr UNION ALL SELECT world_id FROM rpe_v5.rpe_blueprint_mount
    UNION ALL SELECT world_id FROM rpe_v5.rpe_kernel_receipt`;
  expect(rows).toHaveLength(0);
  const made = await instantiateStarterWorld(sql, q);
  expect(made).toMatchObject({ starterId: "custom_forge", title: q.title, surfaceVoice: q.surfaceVoice });
  expect((await entity(sql)).competence).toMatchObject({ backgroundLensIds: ["shipyard"],
    domains: { "Boat building": { source: "tier0_bio", basis: "Built two skiffs." } } });
  expect(starters[0].originLenses[0].title).toBe("Milling");
  expect(await sdk.readBlueprintMounts(sql, scope)).toHaveLength(2);
});
