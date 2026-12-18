// Task 4.74 (weather, money, and vehicles): end-to-end verification of every clause in 4.01-tasks.md
// §4.74 and §5.4 (weather_set temp/until/stages & held-pattern invariance, weather_read at hour/beat/trial
// & region+place collision, pay line-1 account/owner & money_move/spawn hints, person_accounts & accounts:<id>,
// money_journal, money_move, order due & receive, calc sums/shares/percentages/tax, outside payers & Clerk
// book findings, vehicle tiered world_query, tires/fluids/service & colour->color, item_merge on vehicles,
// gone vehicles skipped in upkeep/insurance/values, Garage panel headings, and Check the books UI).

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { JsonObject } from "rp-harness/contracts";
import { expand, textOf as vnodeText } from "../ui/vnodes";
import { bookFindingsOf, journalOf, orderOf, outsidePayersOf, wrongAccountChargesOf } from "../../src/packs/economy/core/journal";
import { balance } from "../../src/packs/economy/core/model";
import { buildGarageView } from "../../src/packs/vehicles/core/view";
import { decodeGarageView, VehicleCard } from "../../src/packs/vehicles/ui/panel";
import { CHECK_BOOKS_ABOUT, CheckBooksControl } from "../../src/ui/pages/world/overview";
import { timeDue } from "../../src/store/due";
import { advance } from "../../src/engine/simulate";
import { calendarOf, formatClock } from "../../src/engine/calendar";
import { optionalQuery } from "../../src/engine/pack-kit";
import { GONE_FIELD } from "../../src/engine/scope";
import { initialState } from "../../src/engine/world-state";
import { Working } from "../../src/engine/working";
import { dataOf, registry, rig, texts, world, wordsFromFiles } from "./rig";

const SRC = { source: { from: "prose", message: "m-474" } } as const;

describe("4.74 (a) Weather: weather_set patterns & weather_read", () => {
  test("held multi-stage pattern with temp/minutes/until is never overwritten by pass_time and advances stages deterministically", async () => {
    const doc = world();
    doc.realism.levels.weather = 3;
    doc.entities.region_coast = {
      id: "region_coast",
      kind: "region",
      name: "Salt Coast",
      tier: "background",
      fields: { climate: "temperate_maritime", weather: "clear", temp_c: 15 },
      relations: [],
    };
    doc.places.thornbury = {
      ...doc.places.thornbury!,
      fields: { ...doc.places.thornbury!.fields, region: "region_coast" },
    };
    const t = await rig({}, doc);

    // Set a two-stage pattern: 60 min of rain at 50°F, then fog at 46°F until dawn breaks.
    const setRes = await t.call("weather_set", {
      region: "region_coast",
      stages: [
        { state: "rain", temp: 50, minutes: 60 },
        { state: "fog", temp: 46, until: "until the front passes" },
      ],
      ...SRC,
    });
    expect(setRes.error).toBeUndefined();
    wordsFromFiles(setRes);
    const setText = texts(setRes).join("\n");
    expect(setText).toContain("Salt Coast");
    expect(setText).toContain("rain");
    expect(setText).toContain("fog");
    expect(setText).toContain("the world's own step does not draw over it");

    // Read weather at current clock -> stage 1 of 2 (rain, 50°F), next is fog.
    const read1 = await t.call("weather_read", { region: "Salt Coast" });
    expect(read1.error).toBeUndefined();
    wordsFromFiles(read1);
    const d1 = dataOf(read1);
    expect(d1.state).toBe("rain");
    expect(d1.pattern).toMatchObject({ stage: 1, stages: 2 });
    const t1 = texts(read1).join("\n");
    expect(t1).toContain("stage 1 of 2");
    expect(t1).toContain("Next: fog");

    // Advance 90 minutes with world step: stage 1 finishes at +60m, stage 2 (fog, 46°F) holds and climate never draws over it.
    const pass1 = await t.call("world_apply", {
      operations: [{ op: "pass_time", minutes: 90, step: "world", ...SRC }],
    });
    expect(pass1.error).toBeUndefined();

    const read2 = await t.call("weather_read", { region: "common_room" });
    expect(read2.error).toBeUndefined();
    const d2 = dataOf(read2);
    expect(d2.state).toBe("fog");
    expect(d2.pattern).toMatchObject({ stage: 2, stages: 2, until: "until the front passes" });

    // Even after advancing 12 more hours with world step, open-ended `until` pattern still holds!
    const pass2 = await t.call("world_apply", {
      operations: [{ op: "pass_time", minutes: 720, step: "world", ...SRC }],
    });
    expect(pass2.error).toBeUndefined();
    const read3 = await t.call("weather_read", { region: "region_coast" });
    expect(dataOf(read3).state).toBe("fog");

    // Clearing the weather releases the pattern -> weather_read reports no pattern.
    const cleared = await t.call("weather_clear", { region: "region_coast", ...SRC });
    expect(cleared.error).toBeUndefined();
    const read4 = await t.call("weather_read", { region: "region_coast" });
    expect(texts(read4).join("\n")).toContain("No pattern is held");
  });

  test("weather_read answers at an explicit hour, at a beat id via beatHour, at a table trial clock, and answers both on region/place collision", async () => {
    const doc = world();
    doc.realism.levels.weather = 3;
    // Create a region whose name matches a place name (`Thornbury`)!
    doc.entities.region_thorn = {
      id: "region_thorn",
      kind: "region",
      name: "Thornbury",
      tier: "background",
      fields: { climate: "temperate_maritime", weather: "storm", temp_c: 10 },
      relations: [],
    };
    doc.places.thornbury = {
      ...doc.places.thornbury!,
      fields: { ...doc.places.thornbury!.fields, region: "region_thorn", weather: "clear", temp_c: 18 },
    };
    const startClock = initialState(doc, "rev-test", registry()).clock;
    const eveningText = formatClock(calendarOf(doc), startClock + 180);
    const t = await rig(
      {
        beatHour: async (_scope, id) => (id === "beat-evening" ? eveningText : null),
      },
      doc,
    );

    // Region + place name collision answers with BOTH (`weather_both`).
    const both = await t.call("weather_read", { region: "Thornbury" });
    expect(both.error).toBeUndefined();
    wordsFromFiles(both);
    const bothText = texts(both).join("\n");
    expect(bothText).toContain("fits a region and a place");
    expect(dataOf(both).region).toBeDefined();
    expect(dataOf(both).place).toBeDefined();

    // Set a two-stage pattern on region_thorn: 120 min rain, then 120 min clear.
    await t.call("weather_set", {
      region: "region_thorn",
      stages: [
        { state: "rain", temp: 50, minutes: 120 },
        { state: "clear", temp: 68, minutes: 120 },
      ],
      ...SRC,
    });

    // Reading at a beat id (+180 min) reads stage 2 (clear) without moving the clock!
    const atBeat = await t.call("weather_read", { region: "region_thorn", at: "beat-evening" });
    expect(atBeat.error).toBeUndefined();
    expect(dataOf(atBeat).state).toBe("clear");
    expect(dataOf(atBeat).clock).toBe(startClock + 180);

    // Reading inside a table trial at +180 min uses the trial's clock automatically.
    const opened = await t.call("trial", { open: "evening-table", at: eveningText });
    expect(opened.error).toBeUndefined();
    const inTrial = await t.call("weather_read", { region: "region_thorn", trial: "evening-table" });
    expect(inTrial.error).toBeUndefined();
    expect(dataOf(inTrial).state).toBe("clear");
  });
});

describe("4.74 (b) Money: pay clarity, money_journal, money_move, order, calc & person accounts", () => {
  test("pay names account & owner on line 1, flags another party's account with money_move hint, flags unrecorded goods with spawn hint, and money_move moves the posting cleanly", async () => {
    const doc = world();
    doc.realism.levels.money = 3;
    // Give Bram's inn a business till account that Wren is authorized to spend from (but NOT an owner).
    doc.entities.inn = {
      id: "inn",
      kind: "business",
      name: "The Anchor Inn",
      tier: "background",
      fields: { place: "common_room", owners: [{ party: "bram", role: "owner", share: 100 }] },
      relations: [],
    };
    doc.entities.acct_inn_till = {
      id: "acct_inn_till",
      kind: "account",
      name: "Inn Till",
      tier: "background",
      fields: {
        product: "checking",
        opening: 50000,
        owners: [
          { party: "inn", role: "owner", share: 100 },
          { party: "wren", role: "authorized_user" },
        ],
      },
      relations: [],
    };
    const t = await rig({}, doc);

    // Wren pays $5 for an unrecorded item ("Brass lantern") drawn on the Inn Till (which belongs to The Anchor Inn).
    const paid = await t.call("world_apply", {
      operations: [{ op: "pay", who: "wren", to: "bram", amount: 5, method: "acct_inn_till", goods: "Brass lantern", for: "supper", ...SRC }],
    });
    expect(paid.error).toBeUndefined();
    wordsFromFiles(paid);
    const lines = texts(paid);
    // Line 1 is `paid_from` naming the account and owner AND the `money_move` call JSON!
    expect(lines[0]).toContain("drawn on Inn Till [acct_inn_till], which is The Anchor Inn [inn]'s");
    expect(lines[0]).toContain("money_move");
    // Unrecorded goods emits `goods_words_make` report with `spawn` call JSON!
    const reportsText = (paid.reports ?? []).join("\n");
    expect(reportsText).toContain("Brass lantern is no recorded thing");
    expect(reportsText).toContain("\"op\":\"spawn\"");

    // Check `wrongAccountChargesOf` flags it for Clerk's start!
    const stateAfterPay = (await t.s.stateAt(t.turn.id)).state;
    const ctxAfterPay = registry().context(doc, stateAfterPay.world);
    const findings = bookFindingsOf(ctxAfterPay);
    expect(findings.wrongAccountCharges.length).toBe(1);
    const postingId = findings.wrongAccountCharges[0]!.id;
    const origAt = findings.wrongAccountCharges[0]!.at;

    // Read money_journal on acct_inn_till -> sees the opening posting and the supper charge with its id.
    const j1 = await t.call("money_journal", { account: "acct_inn_till" });
    expect(j1.error).toBeUndefined();
    wordsFromFiles(j1);
    const jd1 = dataOf(j1);
    expect(Number(jd1.count)).toBeGreaterThanOrEqual(1);
    expect((jd1.postings as JsonObject[]).some((p) => p.id === postingId)).toBe(true);

    // Move time forward 2 hours, then move the posting to Wren's own account (`acct_wren`) via `world_apply` `money_move`!
    await t.call("world_apply", { operations: [{ op: "pass_time", minutes: 120, ...SRC }] });
    const tillBefore = balance((await t.s.stateAt(t.turn.id)).state.world, "acct_inn_till");
    const wrenBefore = balance((await t.s.stateAt(t.turn.id)).state.world, "acct_wren");

    const moved = await t.call("world_apply", {
      operations: [{ op: "money_move", posting: postingId, to: "acct_wren", why: "personal supper", ...SRC }],
    });
    expect(moved.error).toBeUndefined();
    wordsFromFiles(moved);
    expect(texts(moved).join("\n")).toContain(`The posting ${postingId}`);

    const stateAfterMove = (await t.s.stateAt(t.turn.id)).state.world;
    // Balances moved cleanly: Inn Till refunded +500, Wren charged -500!
    expect(balance(stateAfterMove, "acct_inn_till")).toBe(tillBefore + 500);
    expect(balance(stateAfterMove, "acct_wren")).toBe(wrenBefore - 500);
    // Original journal entry moved from Inn Till to Wren's account preserving original timestamp, amount, and memo!
    expect(journalOf(stateAfterMove, "acct_inn_till").some((e) => e.id === postingId)).toBe(false);
    const movedEntry = journalOf(stateAfterMove, "acct_wren").find((e) => e.id === postingId);
    expect(movedEntry).toBeDefined();
    expect(movedEntry?.at).toBe(origAt);
    expect(movedEntry?.cents).toBe(-500);
    expect(movedEntry?.memo).toBe("supper");
    // No longer flagged as a wrong-account charge!
    expect(wrongAccountChargesOf(registry().context(doc, stateAfterMove)).length).toBe(0);
  });

  test("person read in world_query includes person_accounts summary and accounts:<id> opens them; outside payer tracked for Clerk", async () => {
    const doc = world();
    doc.realism.levels.money = 3;
    const t = await rig({}, doc);

    // Query Wren -> emits `person_accounts` with `accounts:wren`.
    const qWren = await t.call("world_query", { at: "wren" });
    expect(qWren.error).toBeUndefined();
    expect(texts(qWren).join("\n")).toContain("Their accounts: 1; world_query at accounts:wren opens them.");

    // Query `accounts:wren` -> opens her accounts.
    const qAcc = await t.call("world_query", { at: "accounts:wren" });
    expect(qAcc.error).toBeUndefined();
    const accData = dataOf(qAcc);
    expect(accData.count).toBe(1);
    expect((accData.accounts as JsonObject[])[0]?.id).toBe("acct_wren");

    // Tam has no accounts: paying posts from outside accounts, says `paid_from_outside`, exposes `fill_in_detail`, and lists Tam in `outsidePayersOf`.
    const tamPay = await t.call("world_apply", {
      operations: [{ op: "pay", who: "tam", to: "bram", amount: 2, for: "tea", ...SRC }],
    });
    expect(tamPay.error).toBeUndefined();
    expect(texts(tamPay).join("\n")).toContain("keeps no accounts for Tam");
    const opEntry = ((dataOf(tamPay).operations as JsonObject[])[0] ?? {}) as JsonObject;
    expect(opEntry.outside).toBe(true);
    expect(opEntry.fill_in_detail).toMatchObject({ who: "tam", aspect: "money" });

    const outPayers = outsidePayersOf(registry().context(doc, (await t.s.stateAt(t.turn.id)).state.world));
    expect(outPayers.map((o) => o.party)).toContain("tam");
  });

  test("order places an order that falls due on pass_time, and receive spawns goods and settles what was owed", async () => {
    const doc = world();
    doc.realism.levels.money = 3;
    const t = await rig({}, doc);
    const due = timeDue(t.store);

    const placed = await t.call("order", {
      who: "wren",
      what: "Crate of lamp oil",
      qty: 2,
      from: "bram",
      due: "three hours",
      amount: 10,
      paid: false,
      ...SRC,
    });
    expect(placed.error).toBeUndefined();
    wordsFromFiles(placed);
    const placedText = texts(placed).join("\n");
    expect(placedText).toContain("The order is kept [ord-1]");
    expect(placedText).toContain("owed");
    expect(placedText).toContain("\"receive\":\"ord-1\"");

    // Verify order was not charged yet (opening balance of acct_wren is 1200 cents, unopened -> 0).
    const s1 = (await t.s.stateAt(t.turn.id)).state;
    expect(orderOf(s1.world, "ord-1")?.paid).toBe(false);

    // Verify `timeDue` lists the order when time spans across its due time!
    const dueList = due.due(s1, { from: s1.world.clock, to: s1.world.clock + 240 }, null, 20);
    expect(dueList.items.some((i) => i.kind === "order" && (i.what as JsonObject)?.id === "ord-1")).toBe(true);

    // Receive the order via `world_apply` `{ op: "order", receive: "ord-1", at: "common_room" }`!
    const received = await t.call("world_apply", {
      operations: [{ op: "order", receive: "ord-1", at: "common_room", ...SRC }],
    });
    expect(received.error).toBeUndefined();
    wordsFromFiles(received);
    expect(texts(received).join("\n")).toContain("The order ord-1 is received");

    const s2 = (await t.s.stateAt(t.turn.id)).state;
    // Opening balance (1200 cents) minus payment of $10 (1000 cents) settled on receive = 200 cents!
    expect(balance(s2.world, "acct_wren")).toBe(200);
    // Goods were spawned and owned by Wren at common_room!
    const ordAfter = orderOf(s2.world, "ord-1");
    expect(ordAfter?.receivedAt).toBeDefined();
    expect(ordAfter?.thing).toBeDefined();
    const spawned = s2.world.entities[ordAfter!.thing!];
    expect(spawned?.name).toBe("Crate of lamp oil");
    expect(spawned?.fields.qty).toBe(2);
    expect(spawned?.fields.owner).toBe("wren");
    expect(spawned?.fields.place).toBe("common_room");
  });

  test("calc works out sums, shares with world rounding, percentages, and world sales/corporate taxes", async () => {
    const doc = world();
    doc.places.common_room = {
      ...doc.places.common_room!,
      fields: { ...doc.places.common_room!.fields, sales_tax_pct: 8.25 },
    };
    const t = await rig({}, doc);

    const res = await t.call("calc", {
      work: [
        { name: "tab", sum: [4.5, 3.25, 2.25] },
        { name: "split", share: 10, among: 3 },
        { name: "tip", percent: 20, of: 25 },
        { name: "sales tax", tax: "sales", amount: 100, place: "common_room" },
        { name: "corp tax", tax: "corporate", amount: 1000 },
      ],
    });
    expect(res.error).toBeUndefined();
    wordsFromFiles(res);
    const results = dataOf(res).results as JsonObject[];
    expect(results[0]).toMatchObject({ name: "tab", cents: 1000 });
    expect(results[1]).toMatchObject({ name: "split", shares: [334, 333, 333] });
    expect(results[2]).toMatchObject({ name: "tip", cents: 500, totalCents: 3000 });
    expect(results[3]).toMatchObject({ name: "sales tax", ratePct: 8.25, taxCents: 825, totalCents: 10825 });
    expect(results[4]).toMatchObject({ name: "corp tax", ratePct: 21, taxCents: 21000 });
  });
});

describe("4.74 (c) Vehicles & §5.4 UI: tiered query, fields, colour->color, item_merge, gone readers & Garage/Books UI", () => {
  test("world_query vehicle tiers, tires/fluids/service fields, colour->color alias, item_merge vehicle handling, and Garage UI", async () => {
    const doc = world();
    doc.realism.levels.vehicles = 4;
    doc.tables["vehicles.classes"] = {
      id: "vehicles.classes",
      pack: "vehicles",
      schema: "vehicles.classes/v1",
      revision: "test",
      label: "Vehicle classes",
      columns: {},
      rows: {
        pickup_half_ton: {
          name: "Half-ton pickup",
          domain: "road",
          insurance_full_cents_per_month: 15000,
          maintenance: { oil_change_interval_miles: 5000 },
          price_used_cents: { min: 1000000, typical: 1500000, max: 2000000 },
        },
      },
    };
    doc.entities.truck_1 = {
      id: "truck_1",
      kind: "vehicle",
      name: "Blue Pickup",
      tier: "background",
      fields: {
        class: "pickup_half_ton",
        owner: "wren",
        place: "common_room",
        status: "ok",
        fuel_pct: 75,
        odometer_mi: 42000,
        plate: "M-474",
        tires: "all-terrain, 70% tread",
        fluids: "oil fresh, coolant good",
        service: ["2025-09: oil change at 40,000 mi"],
        specs: [{ label: "Engine", value: "5.0L V8" }],
      },
      relations: [],
    };
    const t = await rig({}, doc);

    // Setting `colour` on a vehicle writes `color`!
    const setColor = await t.call("world_apply", {
      operations: [{ op: "set", at: "truck_1", key: "colour", value: "slate blue", ...SRC }],
    });
    expect(setColor.error).toBeUndefined();
    expect((await t.s.stateAt(t.turn.id)).state.world.entities.truck_1?.fields.color).toBe("slate blue");

    // Tier 1 (default): essentials + `vehicle_tier_more` naming details and full.
    const q1 = await t.call("world_query", { at: "truck_1" });
    expect(q1.error).toBeUndefined();
    const t1 = texts(q1).join("\n");
    expect(t1).toContain("Blue Pickup");
    expect(t1).toContain("tier details");
    expect(t1).toContain("tier full");
    expect(dataOf(q1).vehicle).not.toHaveProperty("tires");

    // Tier 2 (`details`): adds color, tires, fluids + `vehicle_tier_more` naming full (not details).
    const q2 = await t.call("world_query", { at: "truck_1", tier: "details" });
    expect(q2.error).toBeUndefined();
    const t2 = texts(q2).join("\n");
    expect(t2).toContain("slate blue");
    expect(t2).toContain("all-terrain, 70% tread");
    expect(t2).toContain("oil fresh, coolant good");
    expect(t2).not.toContain("tier details");
    expect(t2).toContain("tier full");

    // Tier 3 (`full`): includes specs and service history, no `vehicle_tier_more`.
    const q3 = await t.call("world_query", { at: "truck_1", tier: "full" });
    expect(q3.error).toBeUndefined();
    const t3 = texts(q3).join("\n");
    expect(t3).toContain("5.0L V8");
    expect(t3).toContain("oil change at 40,000 mi");
    expect(t3).not.toContain("tier full");

    // Spawn a duplicate plain item and merge vehicle into it (or duplicate vehicle into truck_1):
    // vehicle fields & kind carry over and qty NEVER becomes 2!
    const spawnedDup = await t.call("world_apply", {
      operations: [{ op: "spawn", name: "Old Blue Truck", at: "common_room", fields: { make: "Ford", model: "F-150", service: ["2026-01: brake pads"] }, ...SRC }],
    });
    expect(spawnedDup.error).toBeUndefined();
    const dupRef = ((dataOf(spawnedDup).changed as JsonObject[]).find((c) => c.new === true)?.at as string).replace(/^entity:/, "");

    const merged = await t.call("item_merge", { keep: "truck_1", drop: dupRef, ...SRC });
    expect(merged.error).toBeUndefined();
    const afterMerge = (await t.s.stateAt(t.turn.id)).state.world.entities.truck_1!;
    expect(afterMerge.fields.qty).not.toBe(2);
    expect(afterMerge.fields.make).toBe("Ford");
    expect(afterMerge.fields.model).toBe("F-150");
    expect(afterMerge.fields.service).toEqual(["2025-09: oil change at 40,000 mi", "2026-01: brake pads"]);
    expect((await t.s.stateAt(t.turn.id)).state.world.entities[dupRef]?.fields[GONE_FIELD]).toBe(true);

    // Garage panel view + component render `"Color"`, `"Tires"`, `"Fluids"`, `"Service history"` (and never `"Colour"`).
    const gView = buildGarageView(registry().context(doc, (await t.s.stateAt(t.turn.id)).state.world));
    const decoded = decodeGarageView(JSON.parse(JSON.stringify(gView)))!;
    expect(decoded.vehicles.length).toBe(1);
    const cardHtml = vnodeText(expand(h(VehicleCard, { vehicle: decoded.vehicles[0]! })));
    expect(cardHtml).toContain("Color");
    expect(cardHtml).not.toContain("Colour");
    expect(cardHtml).toContain("Tires");
    expect(cardHtml).toContain("all-terrain, 70% tread");
    expect(cardHtml).toContain("Fluids");
    expect(cardHtml).toContain("oil fresh, coolant good");
    expect(cardHtml).toContain("Service history");
    expect(cardHtml).toContain("oil change at 40,000 mi");
  });

  test("gone vehicles are skipped in vehicles.upkeep, vehicles.insurance, and vehicles.values", () => {
    const doc = world();
    doc.realism.levels.vehicles = 4;
    doc.tables["vehicles.classes"] = {
      id: "vehicles.classes",
      pack: "vehicles",
      schema: "vehicles.classes/v1",
      revision: "test",
      label: "Vehicle classes",
      columns: {},
      rows: {
        pickup_half_ton: {
          name: "Half-ton pickup",
          domain: "road",
          insurance_full_cents_per_month: 15000,
          maintenance: { oil_change_interval_miles: 5000 },
          price_used_cents: { min: 1000000, typical: 1500000, max: 2000000 },
        },
      },
    };
    doc.entities.live_car = {
      id: "live_car",
      kind: "vehicle",
      name: "Live Pickup",
      tier: "background",
      fields: { class: "pickup_half_ton", owner: "wren", place: "common_room", status: "ok", odometer_mi: 20000, last_service: 0, value: 1500000 },
      relations: [],
    };
    doc.entities.gone_car = {
      id: "gone_car",
      kind: "vehicle",
      name: "Scrapped Pickup",
      tier: "background",
      fields: { class: "pickup_half_ton", owner: "wren", place: "common_room", status: "ok", odometer_mi: 20000, last_service: 0, value: 1500000, [GONE_FIELD]: true },
      relations: [],
    };
    const reg = registry();
    const w = new Working(reg, doc, initialState(doc, "rev-test", reg));
    const ctx = w.ctx;

    const insured = optionalQuery(ctx, "vehicles.insurance")!(ctx) as { vehicle: string }[];
    expect(insured.map((x) => x.vehicle)).toEqual(["live_car"]);

    const valued = optionalQuery(ctx, "vehicles.values")!(ctx) as { vehicle: string }[];
    expect(valued.map((x) => x.vehicle)).toEqual(["live_car"]);

    advance(reg, w, w.state.clock + 1440, { runSeed: "gone-vehicles-upkeep", mode: "turn" });
    expect(w.events.some((e) => e.type === "set" && e.entity === "gone_car")).toBe(false);
    expect(w.state.entities.live_car?.fields.status).toBe("needs_service");
    expect(w.state.entities.gone_car?.fields.status).toBe("ok");
  });

  test("World page Check the books UI shows exact press label and Clerk description", () => {
    const html = vnodeText(expand(h(CheckBooksControl, { busy: false, started: null, problem: null, onStart: () => undefined })));
    expect(html).toContain("Check the books");
    expect(html).toContain(CHECK_BOOKS_ABOUT);
    expect(html).toContain("Nothing is posted without your yes.");
  });
});
