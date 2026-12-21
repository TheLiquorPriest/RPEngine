// CORE §§3.3, 9.1–9.2, 14.1 and UX §4. Exercise the mounted packs on
// committed PG cuts, including the real sensory solver and the UI read plane.
import { latencyLimit } from "../../scripts/test/limits";
import { expect, test } from "bun:test";
import { openV5TestDb } from "../helpers/pg-v5";
import { BlueprintWorkerPool, KernelSupervisor } from "../../src/supervisor";
import { commitKernelMutation, createWorld, undoKernelReceipt, type Database, type EntityState } from "../../src/kernel/cow";
import { readCut, readState, storyRevisions } from "../../src/kernel/cow/read";
import { listPlaceSubtree, portalAt, savePlaceFloorPlan, solveSensoryEnvelope, upsertPortal } from "../../src/kernel/spatial";
import type { PortalPermeability, Pose } from "../../src/kernel/types";
import {
  bindHostSlotViewSpecs, blueprintHooksOp, defineBlueprintReadOperations, getBlueprintRecord, invokeBlueprintVerb,
  mountBlueprint, queryBlueprintRecords, runBlueprintHooks, validateBlueprintBundle, type BlueprintBundle,
  type BlueprintEvent, type BlueprintSuccess, type BlueprintInvocation, type HostSlot, type HostSlotQuery,
} from "../../src/blueprints";
import { castlifeBlueprint as cast } from "../../src/blueprints/packs/castlife";
import { weatherBlueprint as weather, computeWeatherPortalPermeability } from "../../src/blueprints/packs/weather";
import { vehiclesBlueprint as vehicles } from "../../src/blueprints/packs/vehicles";
import { ALL_FIRST_PARTY_BLUEPRINTS, buildCustomForgeStarter, instantiateStarterWorld, readBlueprintTick } from "../../src/blueprints";
import { listTier1Slots } from "../../src/minds/tiers";
import { runPhaseA1Turn } from "../../src/pipeline/phase-a";
import { runPhaseB1Settlement } from "../../src/pipeline/phase-b1";
import { fixture, narrator } from "../pipeline/fixture";
import { seatPrompt } from "./seat";

const scope = { worldId: "port", branchId: "day", actorSeat: "GM" };
const hour = 3_600_000;
const actor = "mariner";
const vehicleId = "van";
const xyz = { x: 7, y: 4, z: 1 };
const entrance = { x: 1.5, y: 1, z: 0 };
const dry: PortalPermeability = { traversal: { state: "open", clearanceM: 2, keyEntityIds: ["gateKey"] },
  visual: { state: "clear", ambientLux: 150, lineOfSightMaxM: 500 },
  acoustic: { attenuationDb: 2 } };
const portals = [{ portalId: "walk", basePermeability: dry }];
const all = [cast,weather,vehicles];

function entity(kind: EntityState["kind"], entityId: string, placeId?: string): EntityState {
  return { kind, entityId, canonicalName: entityId === vehicleId ? "Harbour delivery van" : entityId,
    aliases: [], standing: "established", createdAtTurnSeq: 1, aliveOrIntact: true,
    pronouns: { subj: "they", obj: "them", poss: "their", refl: "themself" },
    ...(placeId && { physicalParent: { mode: "at_place", pose: {
      realityId: "r1", placeId, anchorZone: "quay", posM: xyz, facingDeg: 40,
    } } }) };
}

async function world(sql: Database, pool: BlueprintWorkerPool, bundles: BlueprintBundle[]) {
  await createWorld(sql,{ ...scope, title: "Harbour", rphSessionId: "tide" });
  await commitKernelMutation(sql,{ ...scope, expectedHeadSeq: 0, opKind: "opening", entities: [
    ...["dock","market","hill"].map(id => entity("place",id)),
    entity("person",actor,"dock"),entity("person","porter","dock"),entity("vehicle",vehicleId,"dock"),
    { ...entity("place","cabin"), place: { level: "room", parentPlaceIds: [], mobileFrameEntityId: vehicleId } },
    entity("item","crate","cabin"),
    { ...entity("item","letter"), physicalParent: { mode: "inside", parentEntityId: "crate" } },
  ] });
  await upsertPortal(sql,{ ...scope, expectedHeadSeq: 1, portal: { portalId: "walk", permeability: dry,
    fromRealityId: "r1", toRealityId: "r1", fromPlaceId: "dock", toPlaceId: "market", bidirectional: true } });
  let seq = 2;
  for (const placeId of ["dock","market","hill","cabin"]) {
    await savePlaceFloorPlan(sql,{ ...scope, expectedHeadSeq: seq++, placeId, plan: {
      scaleMeters: 1, walls: [], rooms: [{ id: placeId, label: placeId, x: 0, y: 0, width: 10, height: 10, anchorZone: "entrance" }],
      fixtures: [], anchorZones: [{ name: "entrance", posM: entrance }],
    } });
  }
  for (const bundle of bundles) await mountBlueprint(sql,{ ...scope,bundle },pool);
  return {
    async call(b: BlueprintBundle, verb: string, args: Record<string, unknown>,
      options: Partial<BlueprintInvocation> = {}) {
      const audience = b.verbs.find(v => v.name === verb)!.audience;
      const subject = String(args.entityId ?? args.actorEntityId ?? actor);
      const actorSeat = audience === "pov_actor" ? subject : scope.actorSeat;
      const r = await invokeBlueprintVerb(sql,{ ...scope, actorSeat, blueprintId: b.id, audience, verb, args, ...options },pool);
      if (!r.ok) throw Error(JSON.stringify(r));
      return r;
    },
    async events(clockMs: number, events: BlueprintEvent[], entityIds?: string[], dryRun = false): Promise<BlueprintSuccess> {
      const r = await runBlueprintHooks(sql,{ ...scope, clockMs, events, entityIds, dryRun, seed: 71n },pool);
      if (!r.ok) throw Error(JSON.stringify(r));
      return r;
    },
    async state(id: string) { return readState(sql,await readCut(sql,scope),id); },
    async pose(id: string): Promise<Pose> {
      const p = (await this.state(id))?.physicalParent;
      if (p?.mode !== "at_place" || !p.pose.posM) throw Error("Missing metric pose");
      expect(Object.values(p.pose.posM).every(Number.isFinite)).toBe(true);
      return p.pose;
    },
    async record(blueprintId: string, tableId: string, recordId: string) {
      return (await getBlueprintRecord(sql,{ ...scope,blueprintId,tableId,recordId }))?.data;
    },
    async latest(blueprintId: string, tableId: string, ownerEntityId: string) {
      return (await queryBlueprintRecords(sql,{ ...scope,blueprintId,tableId,sortBy: "sortNum",direction: "desc",
        filters: { ownerEntityId },limit: 1 })).items[0]?.data;
    },
  };
}

const earlyRoutine = { entityId: actor, routineId: "early", label: "Open the fish stall", startHour: 7, endHour: 12,
  placeId: "market", anchorZone: "counter", defaultPosM: entrance, priority: 4 };
const lateRoutine = { entityId: actor, routineId: "late", label: "Watch the tide", startHour: 22, endHour: 8,
  placeId: "dock", anchorZone: "entrance", defaultPosM: entrance, priority: 2 };
const chartDuty = { entityId: actor, label: "Collect the charts", dueClockMs: 9*hour,
  placeId: "hill", anchorZone: "window", defaultPosM: xyz, alertHours: 1 };
const lunchDuty = { entityId: actor, label: "Lunch", dueClockMs: 12*hour,
  placeId: "dock", anchorZone: "entrance", defaultPosM: entrance, alertHours: 1 };
const tick = (entityId: string, scheduleId: string, periodKey: string) => ({ type: "onClockTick",entityId,scheduleId,periodKey });

test("off-stage clock and intersection share a metric landing, need crossings and one posting per period",async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  await using supervisor = new KernelSupervisor();
  const w = await world(db.sql,pool,[cast]);
  const who = { entityId: actor };
  await w.call(cast,"upsertRoutine",earlyRoutine,{ clockMs: 6*hour });
  await w.call(cast,"upsertRoutine",lateRoutine,{ clockMs: 6*hour });
  await w.call(cast,"addObligation",chartDuty,{ clockMs: 6*hour });
  await w.call(cast,"addObligation",lunchDuty,{ clockMs: 6*hour });
  await w.call(cast,"simulateOffscreenBeat",{ ...who, hunger: 71, fatigue: 72, storyHold: true },{ clockMs: 6*hour });
  const seven = tick(actor,"castlife_hourly","07");
  const start = performance.now();
  const morning = await w.events(7*hour,[seven,seven]);
  expect(performance.now()-start).toBeLessThan(500);
  expect(morning.hookOrder).toEqual(["castlife.castlife_waypoint_tick"]);
  expect(morning.salienceSignals.map(s => s.text)).toEqual(["Hungry","Exhausted"]);
  for (const s of morning.salienceSignals) expect(s).toMatchObject({ actorId: actor, emitterId: "physical_need_pressure" });
  expect(await w.pose(actor)).toMatchObject({ placeId: "market", anchorZone: "counter", posM: entrance, facingDeg: 40 });
  const repeat = await w.events(7*hour,[seven]);
  expect(repeat).toMatchObject({ headSeq: morning.headSeq, hookCalls: 0, salienceSignals: [] });
  expect(repeat.receiptId).toBeUndefined();
  expect(await w.latest("castlife","offscreen_beats",actor)).toMatchObject({
    needs: { hunger: 75, fatigue: 75, lastUpdatedClockMs: 7*hour },
  });
  const schedule = await w.call(cast,"check_schedule",who,{ clockMs: 7*hour });
  expect(schedule.output).toMatchObject({ currentRoutine: earlyRoutine.label, nextCommitment: "Collect the charts",
    physicalNeeds: { hunger: 75, fatigue: 75 } });
  expect(JSON.stringify(schedule.output)).not.toMatch(/usualHaunts|hill|targetPlaceId|occasionId/);
  await expect(w.call(cast,"check_schedule",{ entityId: "porter" },{ actorSeat: actor, clockMs: 7*hour })).rejects.toThrow();
  const barrier = { type: "castlife.causal_intersection",entityId: actor };
  await w.events(9*hour,[{ ...barrier,data: { placeId: "dock" } }]);
  expect((await w.pose(actor)).placeId).toBe("market");
  // A.0 waits for settlement to commit before the scene reads the actor's pose.
  const arrived = await supervisor.dispatch(blueprintHooksOp,{ ...scope,connectionUrl: db.connectionUrl,
    clockMs: 9*hour,events: [{ ...barrier,data: { placeId: "hill" } }] });
  if (!arrived.ok) throw Error(JSON.stringify(arrived));
  expect(arrived.hookOrder).toEqual(["castlife.castlife_intersection_settle"]);
  expect(arrived.salienceSignals).toEqual([]);
  expect(await w.pose(actor)).toMatchObject({ placeId: "hill", anchorZone: "window", posM: xyz });
  await w.events(9*hour,[barrier]);
  expect((await w.pose(actor)).placeId).toBe("hill");
  await w.call(cast,"upsertRoutine",{ ...earlyRoutine,placeId: "hill",defaultPosM: entrance },{ clockMs: 9*hour });
  await w.call(cast,"simulateOffscreenBeat",who,{ clockMs: 10*hour });
  expect(await w.pose(actor)).toMatchObject({ placeId: "hill", posM: xyz, anchorZone: "window" });
  const relief = await w.call(cast,"simulateOffscreenBeat",{ ...who, meal: true, restHours: 8 },{ clockMs: 10*hour });
  expect(relief.output).toMatchObject({ needs: { hunger: 0, fatigue: 0, stress: 0 } });
  expect(relief.salienceSignals).toEqual([]);
  const strain = await w.call(cast,"simulateOffscreenBeat",{ ...who, strain: 75 },{ clockMs: 10*hour });
  expect(strain.output).toMatchObject({ needs: { stress: 75 } });
  expect(strain.salienceSignals).toHaveLength(1);
  await w.events(12*hour,[tick(actor,"castlife_hourly","12")]);
  expect(await w.pose(actor)).toMatchObject({ placeId: "dock", anchorZone: "entrance", posM: entrance });
});

test("outdoor loss is added once, a stage survives an override, and the seasonal draw is reproducible",async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  await using supervisor = new KernelSupervisor();
  const { sql } = db;
  const w = await world(sql,pool,[weather]);
  const live = async () => (await portalAt(sql,await readCut(sql,scope),"walk"))!.permeability;
  const clarity = (link: PortalPermeability) => supervisor.runSync(solveSensoryEnvelope,{
    source: { realityId: "r1",placeId: "dock",posM: { x: 0,y: 0,z: 0 } },
    listener: { realityId: "r1",placeId: "market",posM: { x: 5,y: 0,z: 0 } },
    voice: "normal_speech", portals: [link],
  }).clarity;
  const area = { placeId: "dock" };
  expect(clarity(await live())).toBe("clear");
  await w.call(weather,"setRegionWeather",{ ...area,condition: "storm",observerEntityIds: [actor] });
  expect(await live()).toEqual(dry);
  await w.call(weather,"applyPortalSensoryModifiers",{ ...area,portals });
  expect(await live()).toMatchObject({ visual: { state: "obscured" }, acoustic: { attenuationDb: 24 } });
  expect(clarity(await live())).toBe("muffled");
  await w.call(weather,"setRegionWeather",{ ...area,condition: "heavy_rain",
    seasonalBaseline: { condition: "clear",temperatureC: 18,windKph: 10 },
    stagedCourse: [{ atClockMs: hour,condition: "fog",temperatureC: 12,windKph: 2 }] });
  const rain = await live();
  expect(rain).toEqual(computeWeatherPortalPermeability(dry,{
    condition: "heavy_rain",ambientNoiseDb: 14,visualModifier: "tinted",visibilityMeters: 250 }));
  expect(rain).toMatchObject({ traversal: dry.traversal, visual: { state: "tinted",ambientLux: 150,lineOfSightMaxM: 250 },
    acoustic: { ...dry.acoustic,attenuationDb: 16 } });
  expect(clarity(rain)).toBe("muffled");
  await w.call(weather,"applyPortalSensoryModifiers",{ ...area,portals });
  expect(await live()).toEqual(rain);
  await w.call(weather,"setRegionWeather",{ ...area,abnormalOverride: {
    reason: "Unseen front",condition: "storm",expiresAtClockMs: 2*hour } });
  expect(await live()).toMatchObject({ visual: { state: "obscured" }, acoustic: { attenuationDb: 24 } });
  const view = await w.call(weather,"read_sky",{ entityId: actor });
  expect(view.output).toMatchObject({ condition: "storm",ambientNoiseDb: 22 });
  expect(JSON.stringify(view)).not.toMatch(/Unseen front|stagedCourse|seasonalBaseline/);
  const step = (n: number,dryRun = false) => w.events(n*hour,[tick("dock","weather_step",String(n))],[],dryRun);
  expect((await step(1)).rolls).toEqual([]);
  expect(await w.record("weather","region_weather","dock")).toMatchObject({ condition: "storm",underlying: { condition: "fog" } });
  await step(2);
  const fog = await w.record("weather","region_weather","dock");
  expect(fog).toMatchObject({ condition: "fog",temperatureC: 12,windKph: 2,stagedCourse: [] });
  expect(fog).not.toHaveProperty("abnormalOverride");
  const [h] = await sql`SELECT payload_jsonb FROM (${storyRevisions(sql,await readCut(sql,scope),{ horizonId: "weather.dock" })}) s LIMIT 1`;
  expect(h.payload_jsonb.active).toBe(false);
  expect(await live()).toMatchObject({ visual: { lineOfSightMaxM: 35 }, acoustic: dry.acoustic });
  const preview = await step(3,true);
  expect(preview.rolls.length).toBeGreaterThan(0);
  expect((await step(3)).rolls).toEqual(preview.rolls);
  expect((await step(3)).hookCalls).toBe(0);
  expect(await live()).toEqual(dry);
  const covered = { ...dry,visual: { state: "opaque" as const,lineOfSightMaxM: 1 } };
  expect(computeWeatherPortalPermeability(covered,{ condition: "fog",ambientNoiseDb: 0,
    visualModifier: "obscured",visibilityMeters: 25 })).toEqual(covered);
});

const registration = {
  vehicleRecordId: vehicleId, vehicleEntityId: vehicleId, ownerEntityId: actor,
  label: "Harbour delivery van", vehicleClass: "car", interiorPlaceId: "cabin", placeId: "dock",
  propulsion: "electric", fuelPct: 12, fuelCapacity: 100, fuelPerKm: 0.2, wearPerKm: 0.01,
  conditionPct: 15.2, passengerSeatCount: 2, cargoCapacityKg: 500, status: "parked",
  cruiseSpeedKph: 60, useGrants: [actor],
};
const driver = { vehicleRecordId: vehicleId, actorEntityId: actor, role: "driver" };

test("A.1 preserves the scene prefix and B1 applies daily wear with independent needs and driver alerts",async () => {
  await using f = await fixture();
  await using pool = new BlueprintWorkerPool();
  const { sql } = f, host = await f.openHost("weekend");
  const customStarter = buildCustomForgeStarter({baseStarterId:"modern_slice_of_life"});
  const boat = customStarter.initialRecords.find(r=>r.blueprintId==="vehicles" && r.tableId==="fleet_records")!;
  boat.data = { ...boat.data, ownerEntityId:customStarter.povEntityId, status:"in_transit", fuelPct:1, conditionPct:14 };
  const main = await instantiateStarterWorld(sql,{ worldId:"lake", starterId:customStarter.starterId,
    customStarter, availableBlueprints:ALL_FIRST_PARTY_BLUEPRINTS, rphSessionId:"weekend" });
  const ref = { worldId:main.worldId, branchId:main.branchId }, actorId = main.povEntityId;
  const turn = await runPhaseA1Turn(sql,{ ...ref, expectedHeadSeq:main.headSeq, advanceMs:24*hour,
    actorIds:[actorId], entityIds:[boat.recordId] },{ ...host,blueprintExecutor:pool,play(plan) {
      const guidanceFragments = plan.guidanceFor("Director");
      expect(guidanceFragments.length).toBeGreaterThan(1);
      const {prompt} = plan.preparePrompt("Director",{ ...seatPrompt,guidanceFragments });
      const blocks = prompt.blocks.filter(b=>b.slot==="blueprint");
      expect(blocks.map(b=>b.content)).toEqual(guidanceFragments);
      expect(blocks.every(b=>b.zone===2)).toBeTrue();
      return [narrator("The boat drifted.")];
    } });
  const settled = await runPhaseB1Settlement(sql,turn,pool);
  expect(settled).toMatchObject({ status:"settled", ticks:4 });
  expect(settled.elapsedMs).toBeLessThan(500);
  expect((await runPhaseB1Settlement(sql,turn,pool)).ticks).toBe(0);
  const key = { ...ref,blueprintId:"vehicles",entityId:boat.recordId };
  expect(await readBlueprintTick(sql,{ ...key,scheduleId:"vehicle_daily",periodKey:"day-"+Math.floor(turn.worldClockMs/(24*hour)) }))
    .toMatchObject({clockMs:turn.worldClockMs});
  const spec = async ()=>(await getBlueprintRecord(sql,{ ...ref,blueprintId:"vehicles",tableId:"fleet_records",recordId:boat.recordId }))?.data;
  expect(await spec()).toMatchObject({conditionPct:13.9});
  const slots = await listTier1Slots(sql,{ ...ref,actorId });
  expect(slots.map(s=>s.sourceBlueprintId).sort()).toEqual(["castlife","castlife","castlife","vehicles","vehicles"]);
  expect(new Set(slots.map(s=>s.text)).size).toBe(5);
  const service = (args:object)=>invokeBlueprintVerb(sql,{ ...ref,blueprintId:"vehicles",actorSeat:"GM",
    audience:"gm_steward",approved:true,verb:"serviceVehicle",args:{vehicleRecordId:boat.recordId,...args} },pool);
  await expect(service({action:"repair"})).rejects.toThrow("amount");
  expect((await service({action:"seize"})).ok).toBeTrue();
  expect(await spec()).toMatchObject({status:"disabled",seized:true,useGrants:[]});
});

test("real mobile frame carries driver, passenger and nested cargo through preview, transit, Undo and disembarkation",async () => {
  await using db = await openV5TestDb();
  await using pool = new BlueprintWorkerPool();
  const { sql } = db;
  const w = await world(sql,pool,all);
  await w.call(cast,"upsertRoutine",earlyRoutine);
  await w.call(cast,"addObligation",chartDuty);
  await w.call(weather,"setRegionWeather",{ placeId: "dock",condition: "fog" });
  await w.call(weather,"setRegionWeather",{ placeId: "hill",condition: "clear" });
  const service = (action: string,amountPct?: number) => w.call(vehicles,"serviceVehicle",
    { vehicleRecordId: vehicleId, action, ...(amountPct && { amountPct }) });
  await w.call(vehicles,"registerVehicle",registration);
  await expect(w.call(vehicles,"boardPassenger",{ ...driver,actorEntityId: "porter" })).rejects.toThrow("permission");
  expect((await w.pose("porter")).placeId).toBe("dock");
  const travel = { vehicleRecordId: vehicleId,destinationPlaceId: "hill",distanceKm: 30 };
  await expect(w.call(vehicles,"moveVehicle",travel)).rejects.toThrow("driver");
  await w.call(vehicles,"boardPassenger",driver);
  expect(await w.record("weather","sensory_conditions",actor)).toMatchObject({ condition: "fog" });
  await w.call(vehicles,"boardPassenger",{ ...driver,actorEntityId: "porter",role: "passenger" });
  const pilot = await w.pose(actor), rider = await w.pose("porter"), cargo = await w.pose("crate");
  await w.events(10*hour,[tick(actor,"castlife_hourly","10")]);
  expect(await w.pose(actor)).toEqual(pilot);
  expect(await w.latest("castlife","offscreen_beats",actor)).toMatchObject({ nextCommitment: "Nothing booked" });
  expect(pilot).toMatchObject({ placeId: "cabin",anchorZone: "driver",posture: "seated" });
  const cabinAt = async (placeId: string) => (await listPlaceSubtree(sql,{ ...scope,placeId })).map(p => p.entityId);
  expect(await cabinAt("dock")).toContain("cabin");
  await expect(w.call(vehicles,"moveVehicle",{ ...travel,distanceKm: 200 })).rejects.toThrow("fuel");
  const preview = await w.call(vehicles,"moveVehicle",travel,{ dryRun: true });
  expect(preview.dryRun).toBe(true);
  expect(preview.wordedPreview).toContain("30 km · 30 minutes");
  expect(await cabinAt("hill")).not.toContain("cabin");
  expect(await w.record("weather","sensory_conditions",actor)).toMatchObject({ condition: "fog" });
  expect(await w.record("vehicles","fleet_records",vehicleId)).toMatchObject({ fuelPct: 12,placeId: "dock" });
  const moved = await w.call(vehicles,"moveVehicle",travel);
  expect(await w.record("weather","sensory_conditions",actor)).toMatchObject({ condition: "clear" });
  expect(await w.record("weather","sensory_conditions","porter")).toMatchObject({ condition: "clear" });
  expect(moved.output).toMatchObject({ fuelPct: 6, conditionPct: expect.closeTo(14.9), odometerKm: 30 });
  expect(await w.pose(vehicleId)).toMatchObject({ placeId: "hill" });
  expect(await cabinAt("hill")).toContain("cabin");
  expect(await cabinAt("dock")).not.toContain("cabin");
  expect(await w.pose(actor)).toEqual(pilot);
  expect(await w.pose("porter")).toEqual(rider);
  expect(await w.pose("crate")).toEqual(cargo);
  expect((await w.state("letter"))?.physicalParent).toEqual({ mode: "inside",parentEntityId: "crate" });
  expect(await w.record("vehicles","fleet_records",vehicleId)).toMatchObject({ placeId: "hill",
    fuelPct: 6, conditionPct: expect.closeTo(14.9) });
  await undoKernelReceipt(sql,{ ...scope,receiptId: moved.receiptId!,expectedHeadSeq: moved.headSeq });
  expect(await w.record("weather","sensory_conditions",actor)).toMatchObject({ condition: "fog" });
  expect(await cabinAt("dock")).toContain("cabin");
  expect(await w.record("vehicles","fleet_records",vehicleId)).toMatchObject({ fuelPct: 12,conditionPct: 15.2 });
  await w.call(vehicles,"moveVehicle",travel);
  const day = tick(vehicleId,"vehicle_daily","day");
  const upkeep = await w.events(24*hour,[day]);
  expect(upkeep.salienceSignals.map(s => s.emitterId)).toEqual(["vehicle_alert","vehicle_alert"]);
  expect((await w.events(24*hour,[day])).hookCalls).toBe(0);
  expect(await w.record("vehicles","fleet_records",vehicleId)).toMatchObject({ fuelPct: 5.5 });
  await w.call(vehicles,"disembarkPassenger",{ actorEntityId: actor,vehicleRecordId: vehicleId });
  expect(await w.pose(actor)).toMatchObject({ placeId: "hill",posture: "standing" });
  const aboard = await queryBlueprintRecords(sql,{ ...scope,blueprintId: "vehicles",tableId: "passengers",
    filters: { parentRecordId: vehicleId, statusKey: "boarded" } });
  expect(aboard.items.map(r => r.data)).toEqual([expect.objectContaining({ actorEntityId: "porter", role: "passenger" })]);
  expect((await service("damage",25)).output).toMatchObject({ status: "disabled" });
  expect((await service("repair",100)).output).toMatchObject({ conditionPct: 100,status: "parked" });
  expect((await w.call(vehicles,"refuelOrCharge",{ vehicleRecordId: vehicleId,amountPct: 100 })).output).toMatchObject({ fuelPct: 100 });
  await service("seize");
  expect(await w.record("vehicles","fleet_records",vehicleId)).toMatchObject({ seized: true,status: "disabled",useGrants: [] });
  await expect(w.call(vehicles,"boardPassenger",driver)).rejects.toThrow("Meet the vehicle");
});

test("all exports validate and five populated slots bind on control-main in under five milliseconds without QuickJS",async () => {
  await using db = await openV5TestDb();
  await using supervisor = new KernelSupervisor();
  const { sql } = db;
  {
    await using pool = new BlueprintWorkerPool();
    for (const b of all) expect((await validateBlueprintBundle(b,pool,all)).valid).toBe(true);
    const w = await world(sql,pool,all);
    await w.call(cast,"upsertRoutine",earlyRoutine);
    await w.call(cast,"addObligation",chartDuty);
    await w.call(cast,"simulateOffscreenBeat",{ entityId: actor, storyHold: true });
    await w.call(vehicles,"registerVehicle",registration);
    await w.call(vehicles,"boardPassenger",driver);
    await w.call(weather,"setRegionWeather",{ placeId: "dock",condition: "heavy_rain",observerEntityIds: [actor] });
  }
  const query = (hostSlot: HostSlot,entityId: string): HostSlotQuery => ({ ...scope,hostSlot,entityId,
    viewerMembrane: { audiences: hostSlot === "play.pov.folio" ? ["pov_actor"] : ["gm_steward"],
      veilState: hostSlot === "play.pov.folio" ? "down" : "open",povEntityId: actor } });
  const op = defineBlueprintReadOperations(sql).bindHostSlotViewSpecs;
  const timings: Record<string,number> = {};
  for (const [slot,id,expected] of [
    ["play.pov.folio",actor,["myDay","aboard","outside"]],["cast.dossier.tab",actor,["dailyLife"]],
    ["wiki.entity.infobox",vehicleId,["vehicle"]],["world.atlas.lens","dock",["localWeather"]],
    ["gm.desk.panel",actor,["schedule"]],
  ] as const) {
    const { viewerMembrane } = query(slot,id);
    const request = { worldId: scope.worldId,branchId: scope.branchId,entityId: id,hostSlot: slot,
      viewerMembrane: { veilState: viewerMembrane.veilState,povEntityId: actor,audiences: [...viewerMembrane.audiences] } };
    const times = [];
    for (let n = 0; n < 11; n++) {
      const start = performance.now();
      const views = await supervisor.runAsync(op,request);
      times.push(performance.now()-start);
      expect(views.map(v => v.specId).sort()).toEqual([...expected].sort());
      if (slot === "play.pov.folio") {
        expect(JSON.stringify(views)).toContain("Collect the charts");
        expect(JSON.stringify(views)).toContain("Rain drums");
        expect(JSON.stringify(views)).not.toMatch(/keyHolder|weatherState|staff|usualHaunts|porter/);
      }
    }
    timings[slot] = times.sort((a,b) => a-b)[5];
  }
  console.log("World simulation ViewSpec medians (ms)",timings);
  expect(Math.max(...Object.values(timings))).toBeLessThan(latencyLimit(5));
  expect(await bindHostSlotViewSpecs(sql,query("play.pov.folio","porter"))).toEqual([]);
});
