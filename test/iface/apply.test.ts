// `world_apply` as a model meets it: squares counted as the map prints them, with what the grid says
// of a move in the answer; one call that builds on what its earlier operations made; a world with
// nothing in it; and answers that say what would have worked. Every name here is made up.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../src/app/database";
import { Workers } from "../../src/app/workers/pool";
import type { JsonObject } from "rp-harness/contracts";
import type { AreaCtx } from "../../src/iface/kit";
import { playedWorld } from "../../src/engine/places-in-play";
import { gridMoves, mapLines, shippedTexts } from "../../src/iface/index";
import { horizonOf } from "../../src/store";
import { inReality } from "../../src/store/realities";
import { SCENE_FROM_NOTHING } from "../../src/iface/apply";
import { compileMaps } from "../../src/shared/maps";
import type { WorldDoc } from "../../src/shared/world";
import { INN } from "./map/fixtures";
import { CHAT, dataOf, type Rig, rig, texts, USER, wordsFromFiles, world } from "./rig";

/** The invented world with the inn's common room drawn as a map. */
function mapped(): WorldDoc {
  const w = world();
  w.maps = { ...w.maps, [INN.id]: INN };
  return compileMaps(w);
}

describe("squares on a map", () => {
  test("a square counts from 1, and what the grid says of a move is said in the answer", async () => {
    const t = await rig({ grid: gridMoves(await mapLines(shippedTexts())) }, mapped());
    const src = { from: "prose", message: "m-7" };
    const set = await t.call("world_apply", { operations: [{ op: "place", what: "bram", square: [4, 3], source: src }] });
    expect(set.error).toBeUndefined();
    const crossed = await t.call("world_apply", { operations: [{ op: "move", who: "bram", to: "common_room", square: [11, 3], source: src }] });
    expect(texts(crossed)).toContain("Operation 1 (move): Bram [bram]: from (4,3) to (11,3) is 7 squares (35 ft), 7 squares of movement, 2 rounds, 12 seconds.");
    const walled = await t.call("world_apply", { operations: [{ op: "move", who: "tam", to: "common_room", square: [1, 4], source: src }] });
    expect(walled.reports?.some((x) => x.includes("Tam [tam] stands on (1,4), which block the way; it was put there all the same."))).toBe(true);
    expect(t.s.stateAt(t.turn.id).state.world.entities.tam?.fields).toMatchObject({ place: "common_room", x: 0, y: 3 });
    const recorded = t.s.changes(t.turn.id).length;
    const zero = await t.call("world_apply", { operations: [{ op: "place", what: "tam", square: [0, 3], source: src }] });
    expect(zero.error).toBe(true);
    expect(texts(zero).some((x) => x.startsWith("Operation 1 (place): square cannot be read"))).toBe(true);
    expect(t.s.changes(t.turn.id).length).toBe(recorded);
    for (const r of [crossed, zero]) wordsFromFiles(r);
  });

  test("whoever changes place stands on no square of the new one; a companion named with a square gets it", async () => {
    const t = await rig({ grid: gridMoves(await mapLines(shippedTexts())) }, mapped());
    const src = { from: "prose", message: "m-7" };
    const fieldsOf = (id: string): JsonObject => (t.s.stateAt(t.turn.id).state.world.entities[id]?.fields ?? {}) as JsonObject;
    const set = await t.call("world_apply", { operations: [{ op: "place", what: "bram", square: [4, 3], source: src }, { op: "place", what: "tam", at: "common_room", square: [5, 3], source: src }] });
    expect(set.error).toBeUndefined();
    expect(fieldsOf("tam")).toMatchObject({ x: 4, y: 2 });
    const left = await t.call("world_apply", { operations: [{ op: "move", who: "bram", to: "market_square", with: ["tam"], source: src }] });
    expect(left.error).toBeUndefined();
    for (const id of ["bram", "tam"]) {
      expect(fieldsOf(id)).toMatchObject({ place: "market_square" });
      expect(fieldsOf(id)).not.toHaveProperty("x");
    }
    const back = await t.call("world_apply", { operations: [{ op: "move", who: "bram", to: "common_room", with: [{ who: "tam", square: [6, 3] }], source: src }] });
    expect(back.error).toBeUndefined();
    expect(fieldsOf("tam")).toMatchObject({ place: "common_room", x: 5, y: 2 });
    expect(fieldsOf("bram")).toMatchObject({ place: "common_room" });
    expect(fieldsOf("bram")).not.toHaveProperty("x");
  });
});

describe("one call builds on itself", () => {
  test("a later operation names what an earlier one of the same call made, and the call is recorded as one", async () => {
    const t = await rig();
    const src = { from: "prose", message: "m-8" };
    const r = await t.call("world_apply", {
      operations: [
        { op: "spawn", name: "Kitchen table", at: "common_room", source: src },
        { op: "spawn", name: "Clay jug", on: "Kitchen table", source: src },
        { op: "spawn", name: "Brass key", in: "bell", source: src },
        { op: "spawn", name: "Ines Varga", kind: "character", at: "cellar", source: src },
        { op: "move", who: "Ines Varga", to: "common_room", with: ["odile"], source: src },
        { op: "give", what: "Clay jug", to: "Ines Varga", how: "handed", source: src },
        { op: "horizon", list: ["common_room", "Ines Varga", "Brass key"], source: { from: "author" } },
      ],
    });
    expect(r.error).toBeUndefined();
    const stored = t.s.stateAt(t.turn.id).state;
    const byName = (name: string): string => Object.entries(stored.world.entities).find(([, e]) => e.name === name)?.[0] ?? "";
    const ines = byName("Ines Varga");
    expect(stored.world.entities[ines]?.fields.place).toBe("common_room");
    expect(stored.world.entities.odile?.fields.place).toBe("common_room");
    expect(stored.world.entities[byName("Clay jug")]?.relations).toContainEqual({ type: "in", to: ines });
    // A bell holds nothing: the key is put in it all the same, and the answer says which rule that bent.
    expect(stored.world.entities[byName("Brass key")]?.relations).toContainEqual({ type: "in", to: "bell" });
    expect((r.reports ?? []).some((x) => x.startsWith("Operation 3 (spawn): Brass key") && x.includes("cant_hold"))).toBe(true);
    expect(horizonOf(t.deps.env, stored).map((h) => h.at)).toEqual(["place:common_room", `entity:${ines}`, `entity:${byName("Brass key")}`]);
    wordsFromFiles(r);
  });

  test("an operation that names what only a later one makes is refused, and nothing of the call is recorded", async () => {
    const t = await rig();
    const src = { from: "prose", message: "m-9" };
    const r = await t.call("world_apply", {
      operations: [
        { op: "move", who: "Pell Ardent", to: "common_room", source: src },
        { op: "spawn", name: "Pell Ardent", kind: "character", at: "cellar", source: src },
      ],
    });
    expect(r.error).toBe(true);
    expect(texts(r).some((x) => x.startsWith("Operation 1 (move): Pell Ardent is not recorded yet"))).toBe(true);
    expect(t.s.changes(t.turn.id)).toEqual([]);
    wordsFromFiles(r);
  });
});

describe("a world with nothing in it", () => {
  test("its first place is made with no container, and the same call puts places, people and the horizon in it", async () => {
    const t = await rig({}, "blank");
    const src = { from: "prose", message: "m-1" };
    const r = await t.call("world_apply", {
      operations: [
        { op: "place", kind: "place", name: "Gull Skerry", description: "A bare rock with a light on it.", source: src },
        { op: "place", kind: "place", name: "Keeper's kitchen", at: "Gull Skerry", source: src },
        { op: "place", kind: "room", name: "Lamp room", at: "Gull Skerry", source: src },
        { op: "spawn", kind: "person", name: "Ada Lorne", at: "Keeper's kitchen", source: src },
        { op: "horizon", list: ["Keeper's kitchen", "Ada Lorne", "Lamp room"], source: { from: "author" } },
      ],
    });
    expect(r.error).toBeUndefined();
    const state = t.s.stateAt(t.turn.id).state;
    const doc = t.deps.env.worlds(state.world.revision);
    if (!doc) throw new Error("no blank world");
    const places = playedWorld(doc, state.world).places;
    const id = (name: string): string => Object.values(places).find((p) => p.name === name)?.id ?? "";
    expect(places[id("Gull Skerry")]?.parent).toBeUndefined();
    expect(places[id("Keeper's kitchen")]?.parent).toBe(id("Gull Skerry"));
    expect(places[id("Lamp room")]?.parent).toBe(id("Gull Skerry"));
    expect(state.world.entities.ada_lorne?.fields.place).toBe(id("Keeper's kitchen"));
    expect(horizonOf(t.deps.env, state).map((h) => h.at)).toEqual([`place:${id("Keeper's kitchen")}`, "entity:ada_lorne", `place:${id("Lamp room")}`]);
    const data = dataOf(r);
    expect((data.changed as JsonObject[]).filter((c) => String(c.at).startsWith("place:") && c.new === true).map((c) => c.name)).toEqual(expect.arrayContaining(["Gull Skerry", "Keeper's kitchen", "Lamp room"]));
    expect((data.now as JsonObject[]).some((n) => n.ref === `place:${id("Keeper's kitchen")}`)).toBe(true);
    wordsFromFiles(r);

    // Made again, a place of that name in the same place is a second one, and the first is told of in a report.
    const again = await t.call("world_apply", { operations: [{ op: "place", kind: "place", name: "Gull Skerry", source: src }] });
    expect(again.error).toBeUndefined();
    expect(again.reports).toHaveLength(1);
    expect(again.reports?.[0]).toContain("stood under that name already");
    const after = t.s.stateAt(t.turn.id).state;
    expect(Object.values(playedWorld(doc, after.world).places).filter((p) => p.name === "Gull Skerry")).toHaveLength(2);
  });

  test("a place is made with the fields the call gives, and what a place has none of is said not to be kept", async () => {
    const t = await rig({}, "blank");
    const src = { from: "prose", message: "m-3" };
    const r = await t.call("world_apply", {
      operations: [
        { op: "place", kind: "place", name: "Gull Skerry", fields: { law: "curfew at dusk" }, tier: "notable", source: src },
        { op: "place", kind: "room", name: "Lamp room", at: "Gull Skerry", description: "Glass on every side.", fields: { smell: "paraffin", description: "never read over the call's own" }, source: src },
      ],
    });
    expect(r.error).toBeUndefined();
    expect(r.reports).toEqual(["Operation 1 (place): a place has no tier, so that was not kept."]);
    expect(r.reports?.filter((x) => x.includes("so that was not kept"))).toHaveLength(1);
    const state = t.s.stateAt(t.turn.id).state;
    const doc = t.deps.env.worlds(state.world.revision);
    if (!doc) throw new Error("no blank world");
    const places = Object.values(playedWorld(doc, state.world).places);
    expect(places.find((p) => p.name === "Gull Skerry")?.fields).toEqual({ law: "curfew at dusk" });
    expect(places.find((p) => p.name === "Lamp room")?.fields).toEqual({ smell: "paraffin" });
    wordsFromFiles(r);
  });
});

describe("answers that say what would work", () => {
  const src = { from: "prose", message: "m-2" };

  test("a value that is none of the choices names the whole list, once, and what that kind of operation takes", async () => {
    const t = await rig();
    const r = await t.call("world_apply", { operations: [{ op: "spawn", kind: "building", name: "Tide mill", at: "common_room", source: src }] });
    expect(r.error).toBe(true);
    const said = texts(r).join("\n");
    expect(said.split("It is one of:")).toHaveLength(2);
    expect(said).toMatch(/kind cannot be read, you sent "building"\. It is one of: character, thing, person, .*, region \(Weather region\), .*\./);
    expect(said).toContain("spawn needs name, and also takes kind, at, in, on, beside, tier, fields, bestiary, type, class, qty, owner, description, why, near.");
    expect(t.s.changes(t.turn.id)).toEqual([]);
    wordsFromFiles(r);
  });

  test("a name that is not there says what goes by it, the near names, and that it can be made earlier in the call", async () => {
    const t = await rig();
    const r = await t.call("world_apply", {
      operations: [
        { op: "spawn", kind: "region", name: "Skerry Rock", source: src },
        { op: "move", who: "bram", to: "Skerry Rock", source: src },
      ],
    });
    expect(r.error).toBe(true);
    expect(texts(r)).toEqual([
      "Operation 2 (move): there is nothing called Skerry Rock that is a place. By that name there is Skerry Rock [skerry_rock] (Weather region). Near: The Far Road [far_road], The Cellar [cellar], The Common Room [common_room], Thornbury [thornbury], Hollow Vale [vale].",
      "A place can be made earlier in this same call: place with a kind of place and its name, before the operation that names it.",
      "move needs who, to, and also takes with, square, beside, zone, why.",
      "Nothing was recorded. Send the call again with that put right.",
    ]);
    const near = await t.call("world_apply", { operations: [{ op: "move", who: "bram", to: "Celler", source: src }] });
    expect(texts(near)[0]).toContain("Operation 1 (move): there is nothing called Celler that is a place. Near: The Cellar [cellar]");
    wordsFromFiles(r);
  });

  test("an operation sent without what it needs says what that kind needs and takes, and what it was sent that it does not read", async () => {
    const t = await rig();
    const r = await t.call("world_apply", { operations: [{ op: "fact", subject: "bram", value: "Keeps a ledger of every debt.", source: src }] });
    expect(texts(r)).toEqual(["Operation 1 (fact) needs about, key.", "fact needs about, key, value, and also takes replaces, part, beat, near. It does not read subject.", "Nothing was recorded. Send the call again with that put right."]);
    const empty = await t.call("world_apply", {});
    expect(texts(empty)).toEqual(["operations cannot be read. It is a list of operations, each with its op, one of: move, place, give, wear, store, pay, pass_time, set, fact, quest, relate, spawn, stage, promise, deliver, horizon, act, merge."]);
    for (const x of [r, empty]) wordsFromFiles(x);
  });

  test("every word of those answers is the answers' file's: changed there, the answer changes; switched off, it holds no words", async () => {
    const shipped = shippedTexts();
    const edited = (await shipped.read("prompts", "engine-answers"))?.replace("want_place: a place", "want_place: somewhere on the map").replace(/^make_place: .*$/m, "make_place: Spawn it first.");
    const t = await rig({ files: { read: async (kind, name) => (kind === "prompts" && name === "engine-answers" ? edited : shipped.read(kind, name)) } });
    const r = await t.call("world_apply", { operations: [{ op: "move", who: "bram", to: "Gull Skerry", source: src }] });
    expect(texts(r).slice(0, 2)).toEqual(["Operation 1 (move): there is nothing called Gull Skerry that is somewhere on the map. Near: The Cellar [cellar], Hollow Vale [vale], Thornbury [thornbury], Market Square [market_square], The Common Room [common_room].", "Spawn it first."]);
    const off = await rig({ files: { read: async (kind, name) => (kind === "prompts" && name === "engine-answers" ? undefined : shipped.read(kind, name)) } });
    const calls: JsonObject[] = [{ operations: [{ op: "move", who: "bram", to: "Gull Skerry" }] }, { operations: [{ op: "spawn", kind: "building", name: "Mill" }] }, {}];
    for (const call of calls) {
      const quiet = await off.call("world_apply", call);
      expect(quiet.error).toBe(true);
      expect(texts(quiet)).toEqual([]);
    }
  });
});

describe("reviewed item merges", () => {
  const folder = mkdtempSync(join(tmpdir(), "item-review-"));
  const workers = new Workers({ threads: 1, name: "item-review", log: { debug() {}, info() {}, warn() {}, error() {} } });
  const reviews: Rig[] = [];
  async function withReader(more: Partial<Rig["deps"]> = {}, doc = world()) {
    const db = openDatabase(join(folder, crypto.randomUUID() + ".db"), 2000);
    const t = await rig(more, doc, db);
    reviews.push(t);
    t.deps.reads = { workers, store: t.store, scope: () => ({ user: USER, chat: CHAT, session: "s-1", turn: t.turn.id }) };
    return t;
  }
  afterEach(async () => {
    for (const t of reviews.splice(0)) {
      await t.writes.close();
      t.store.close();
      t.store.db.close();
    }
  });
  afterAll(async () => {
    await workers.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const source = { from: "prose", message: "m-42" };
  const merge = { op: "merge", keep: "purse", drop: "satchel", source };
  function context(t: Rig, key = "author"): AreaCtx {
    return {
      scope: { user: USER, chat: CHAT, session: "s-1", turn: t.turn.id },
      agent: { id: "reviewer", key, definition: key }, run: "run-1", callId: "call-merge",
      right: "yes", permissions: { engine: { lane: "engine", setting: "auto" } },
      signal: new AbortController().signal, onUpdate: () => undefined,
    };
  }

  test("dry run, reviewed change, receipt, repeat and staged Undo share the original item writer", async () => {
    const doc = world();
    const grant = { type: "uses", to: "satchel", fields: { basis: "loan" }, until: 5000 };
    doc.entities.odile!.relations.push(grant);
    const t = await rig({ receipts: { chars: 380, keep: async () => "receipt.md" } }, doc);
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t, "keeper");
    const before = t.s.stateAt(t.turn.id).state.world.entities;
    const args = { operations: [merge] };
    expect(await tool.lanes!(args, ctx)).toEqual([{ lane: "engine", args }]);
    const dry = await tool.run({ ...args, trial: true }, ctx);
    expect(dry.error).toBeUndefined();
    const expected = (dataOf(dry).operations as JsonObject[])[0]!.expected;
    expect(expected).toBeString();
    expect(t.s.changes(t.turn.id)).toEqual([]);
    const kept: number[] = [];
    ctx.keepChanges = (_, ids) => { kept.push(...ids); };
    const reviewed = { operations: [{ ...merge, expected }] };
    const result = await tool.run(reviewed, ctx);
    expect(result.error).toBeUndefined();
    const rows = t.s.changes(t.turn.id);
    expect(kept).toEqual(rows.map((r) => r.id));
    expect(kept.length).toBeGreaterThan(4);
    expect(result.kept).toBe("receipt.md");
    expect(result.details).toMatchObject({ changes: kept });
    expect(dataOf(result).operations).toMatchObject([{ op: "merge", applied: true, keep: "purse", drop: "satchel", changes: kept }]);
    for (const row of rows) expect(row).toMatchObject({ applied: true, lane: "engine", source: "prose", cite: { message: "m-42" }, handle: "reviewer" });
    const after = t.s.stateAt(t.turn.id).state.world.entities;
    expect(after.purse?.fields.qty).toBe(2);
    expect(after.satchel?.fields.merged_into).toBe("purse");
    expect(after.knife?.relations).toContainEqual({ type: "in", to: "purse" });
    expect(after.odile?.relations).toContainEqual({ ...grant, to: "purse" });
    expect(after.odile?.relations).not.toContainEqual(grant);
    expect((await tool.run(args, ctx)).error).toBe(true);
    expect(t.s.changes(t.turn.id)).toEqual(rows);
    expect(await t.writes.run(() => t.s.dropStaged(t.turn.id, ctx.agent.id))).toBe(rows.length);
    expect(t.s.stateAt(t.turn.id).state.world.entities).toEqual(before);
  });

  const confirmed: AreaCtx["permissions"] = { engine: { lane: "engine", setting: "confirm", answer: { go: true } } };

  test("the narrow right rejects unrelated operations, probes and callers before reading the world", async () => {
    let reads = 0;
    const t = await rig({ offThread: async (read) => { reads++; return read(); } });
    const tool = t.tools.get("world_apply")!;
    const ctx = { ...context(t, "keeper"), right: "merge" };
    expect(tool.rightStates).toEqual(["merge"]);
    expect([...t.tools.values()].filter((x) => x.rightStates).map((x) => x.name)).toEqual(["world_apply"]);
    const place = { op: "place", what: "knife", at: "cellar", source };
    const { right, ...missing } = ctx;
    for (const caller of [missing, { ...ctx, right: "other" }, { ...ctx, right: "no" }, { ...ctx, scope: { ...ctx.scope, user: "other" } }]) {
      const args = { operations: [place], right: "yes", reality: "unknown" };
      expect(await tool.lanes!(args, caller)).toEqual([]);
      expect((await tool.run(args, caller)).error).toBe(true);
      expect((await tool.run({ operations: [place] }, caller)).error).toBe(true);
    }
    for (const key of ["author", "keeper"]) {
      const standing = context(t, key).agent;
      for (const agent of [{ ...standing, job: "maintain" }, { ...standing, parent: "helper" }, { ...standing, key: "wrong" }]) {
        const caller = { ...ctx, agent };
        expect((await tool.run({ operations: [merge], trial: true }, caller)).error).toBe(true);
        expect(await tool.lanes!({ operations: [{ ...merge, expected: "prior" }] }, caller)).toEqual([]);
      }
    }
    for (const name of ["trial", "item_merge", "roll"]) {
      expect((await t.tools.get(name)!.run({ ...merge, right: "yes", reality: "unknown" }, ctx)).error).toBe(true);
    }
    const near = { op: "spawn", name: "Knife", near: true };
    const reviewed = { ...merge, expected: "0".repeat(32) };
    const invalid: JsonObject[] = [
      { operations: [place] }, { operations: [place], trial: true }, { operations: [near] },
      { operations: [reviewed, place] }, { operations: [near, reviewed] }, { operations: [{ ...reviewed, near: true }] },
      { operations: [reviewed], trial: "named" }, { operations: [merge] },
      { operations: [{ ...reviewed, drop: reviewed.keep }] }, { operations: [{ ...reviewed, keep: 4 }] },
      { operations: [reviewed, { ...reviewed, drop: "  " }] }, { operations: [{ ...reviewed, expected: "truncated" }] },
      { operations: [{ ...reviewed, expected: "    " }] }, { operations: [{ ...merge, keep: [] }], trial: true },
      { operations: [place], reality: "unknown" }, { operations: [reviewed, place], reality: "unknown" },
    ];
    for (const args of invalid) {
      expect(await tool.lanes!(args, ctx)).toEqual([]);
      expect((await tool.run(args, ctx)).error).toBe(true);
    }
    const author = { ...context(t), permissions: confirmed };
    for (const op of [merge, { ...reviewed, keep: reviewed.drop }, { ...reviewed, expected: "bad" }]) {
      expect((await tool.run({ operations: [place, op] }, author)).error).toBe(true);
    }
    const args = { operations: [reviewed] };
    for (const agent of [{ id: "other", definition: "clerk", key: "clerk" }, { ...ctx.agent, plays: "wren" }, { id: "helper", definition: "keeper", parent: "keeper" }]) {
      expect(await tool.lanes!(args, { ...ctx, agent })).toEqual([]);
      expect((await tool.run(args, { ...ctx, agent })).error).toBe(true);
    }
    const files = shippedTexts();
    for (const disabled of ["item_merge", "world_apply"]) {
      t.deps.files = { read: async (kind, name) => name === disabled ? undefined : files.read(kind, name) };
      expect(await tool.lanes!(args, ctx)).toEqual([]);
      expect((await tool.run(args, ctx)).error).toBe(true);
      expect((await tool.run({ operations: [merge], trial: true }, ctx)).error).toBe(true);
    }
    expect(reads).toBe(0);
    expect(t.s.changes(t.turn.id)).toEqual([]);
  });

  test("the narrow right reviews a dry run and stages only the approved batch", async () => {
    const t = await rig();
    const tool = t.tools.get("world_apply")!;
    const ctx = { ...context(t, "keeper"), right: "merge" };
    const operations = [merge, { ...merge, keep: "bell", drop: "cloak" }];
    const dry = await tool.run({ operations, trial: true }, { ...ctx, permissions: {} });
    expect(dry.error).toBeUndefined();
    const expected = dataOf(dry).operations as JsonObject[];
    const reviewed = { operations: operations.map((op, i) => ({ ...op, expected: expected[i]!.expected })) };
    expect(await tool.lanes!(reviewed, { ...ctx, permissions: {} })).toEqual([{ lane: "engine", args: reviewed }]);
    expect(await tool.lanes!(reviewed, { ...ctx, agent: context(t).agent })).toHaveLength(1);
    expect((await tool.run(reviewed, { ...ctx, permissions: {} })).error).toBe(true);
    expect((await tool.run(reviewed, { ...ctx, permissions: { engine: { lane: "engine", setting: "confirm" } } })).error).toBe(true);
    const stale = { operations: [reviewed.operations[0]!, { ...reviewed.operations[1]!, expected: expected[0]!.expected }] };
    expect(await tool.lanes!(stale, ctx)).toEqual([]);
    expect((await tool.run(stale, { ...ctx, permissions: confirmed })).details).toMatchObject({ refused: { n: 2, code: "stale" } });
    const no = await tool.run(reviewed, { ...ctx, permissions: { engine: { lane: "engine", setting: "confirm", answer: { go: false } } } });
    expect(dataOf(no).operations).toMatchObject([{ held: "declined" }, { held: "declined" }]);
    expect(t.s.changes(t.turn.id)).toEqual([]);
    const result = await tool.run(reviewed, { ...ctx, permissions: confirmed });
    expect(result.data).toMatchObject({ operations: [{ applied: true, keep: "purse" }, { applied: true, keep: "bell" }] });
    expect(t.s.changes(t.turn.id).every((row) => row.lane === "engine" && row.handle === ctx.agent.id)).toBe(true);
  });

  for (const batch of [false, true]) test(`confirmation cannot refresh an unreviewed ${batch ? "second merge" : "pair"} after a concurrent edit`, async () => {
    const t = await rig();
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    const first = { ...merge, keep: "bell", drop: "cloak" };
    const dry = await tool.run({ operations: [first, merge], trial: true }, ctx);
    const [a, b] = dataOf(dry).operations as JsonObject[];
    const prior = batch ? [{ ...first, expected: a!.expected }] : [];
    const args = { operations: [...prior, merge] };
    const pinned = { operations: [...prior, { ...merge, expected: b!.expected }] };
    expect(await tool.lanes!(args, ctx)).toEqual([{ lane: "engine", args }]);
    expect(await tool.lanes!(pinned, ctx)).toEqual([{ lane: "engine", args: pinned }]);
    const moved = await t.call("world_apply", { operations: [{ op: "place", what: "satchel", at: "cellar", source }] });
    expect(moved.error).toBeUndefined();
    const before = t.s.changes(t.turn.id);
    for (const request of [pinned, args]) {
      const result = await tool.run(request, { ...ctx, permissions: confirmed });
      expect(result.details).toMatchObject({ refused: { n: prior.length + 1, op: "merge", code: "stale" } });
      expect(JSON.stringify(result)).not.toContain("knife");
      expect(t.s.changes(t.turn.id)).toEqual(before);
    }
    const retry = await tool.run({ ...args, trial: true }, ctx);
    const reviewed = (dataOf(retry).operations as JsonObject[]).map(({ keep, drop, expected }) => ({ op: "merge", keep, drop, expected, source }));
    const result = await tool.run({ operations: reviewed }, { ...ctx, permissions: confirmed });
    expect(result.error).toBeUndefined();
    expect((dataOf(result).operations as JsonObject[]).every((op) => op.applied)).toBe(true);
  });

  test("a confirmed fingerprint still fences the queued write", async () => {
    const t = await rig();
    const ctx = context(t);
    const tool = t.tools.get("world_apply")!;
    const dry = await tool.run({ operations: [merge], trial: true }, ctx);
    const expected = (dataOf(dry).operations as JsonObject[])[0]!.expected;
    t.deps.writes = { async run(write, label) {
      t.deps.writes = t.writes;
      await t.call("world_apply", { operations: [{ op: "place", what: "knife", at: "cellar", source }] });
      return t.writes.run(write, label);
    } };
    const result = await tool.run({ operations: [{ ...merge, expected }] }, { ...ctx, permissions: confirmed });
    expect(result.details).toMatchObject({ refused: { n: 1, op: "merge", code: "stale" } });
    expect(t.s.changes(t.turn.id).some((row) => row.handle === ctx.agent.id)).toBe(false);
  });

  test("invalid, secret, ambiguous, stale and conflicting pairs fail the entire batch", async () => {
    const doc = world();
    doc.entities.bell!.visibility = "secret";
    doc.entities.bram!.relations.push({ type: "uses", to: "purse" }, { type: "uses", to: "satchel" });
    const t = await rig({}, doc);
    const tool = t.tools.get("world_apply")!;
    const bad: JsonObject[] = [{ drop: "purse" }, { drop: "absent" }, { drop: "bell" }, { drop: "Satchel" }, { drop: "bram" }, { drop: "" }, { keep: "knife" }, {}, { drop: "cask", expected: "stale" }];
    for (const fields of bad) {
      const result = await tool.run({ operations: [{ op: "place", what: "cloak", at: "cellar", source }, { ...merge, ...fields }] }, context(t));
      expect(result.error).toBe(true);
      expect(JSON.stringify(result)).not.toContain("bell");
    }
    const stale = { operations: [{ ...merge, drop: "cask", expected: "stale" }] };
    expect(await tool.lanes!(stale, context(t))).toEqual([]);
    expect((await tool.run(stale, { ...context(t), permissions: {} })).details).toMatchObject({ refused: { n: 1, op: "merge", code: "stale" } });
    expect(t.s.changes(t.turn.id)).toEqual([]);
  });

  test("the standing reviewer needs the right, enabled capability and engine permission", async () => {
    const t = await rig();
    const ctx = context(t);
    const tool = t.tools.get("world_apply")!;
    const args = { operations: [merge] };
    for (const denied of [context(t, "clerk"), { ...ctx, agent: { ...ctx.agent, plays: "wren" } }, { ...ctx, agent: { id: "helper", definition: "author", parent: "author" } }, { ...ctx, right: "no" }, { ...ctx, permissions: {} }]) {
      expect((await tool.run(args, denied)).error).toBe(true);
    }
    const never = await tool.run(args, { ...ctx, permissions: { engine: { lane: "engine", setting: "never" } } });
    expect(dataOf(never).operations).toMatchObject([{ op: "merge", applied: false, held: "never" }]);
    const no = await tool.run(args, { ...ctx, permissions: { engine: { lane: "engine", setting: "confirm", answer: { go: false } } } });
    expect(dataOf(no).operations).toMatchObject([{ op: "merge", applied: false, held: "declined" }]);
    expect((await tool.run({ ...args, trial: "preview" }, ctx)).error).toBe(true);
    const files = shippedTexts();
    t.deps.files = { read: async (kind, name) => name === "item_merge" ? undefined : files.read(kind, name) };
    expect((await tool.run(args, ctx)).error).toBe(true);
    expect(t.s.changes(t.turn.id)).toEqual([]);
  });

  test("only visible turn matches reach a review and its exact pair is actionable by the keeper", async () => {
    const doc = world();
    doc.entities.private_cask = { ...doc.entities.cask!, id: "private_cask", visibility: "secret" };
    const t = await withReader({}, doc);
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    const spawned = await tool.run({ operations: [{ op: "spawn", name: "Cask of cider", at: "cellar", source }] }, ctx);
    expect(spawned.error).toBeUndefined();
    const drop = (dataOf(spawned).operations as JsonObject[])[0]!.made as string;
    const findings = (spawned.data as JsonObject).tidy as JsonObject[];
    const pairs = findings.filter((f) => f.kind === "duplicate");
    expect(pairs).toMatchObject([{ keep: "cask", drop, exact: true, merge: { op: "merge", keep: "cask", drop } }]);
    expect((pairs[0]!.merge as JsonObject).expected).toBeString();
    expect(JSON.stringify([spawned, t.s.changes(t.turn.id)])).not.toContain("private_cask");
    expect(t.s.stateAt(t.turn.id).state.world.entities[drop]?.fields.merged_into).toBeUndefined();
    const other = await tool.run({ operations: [{ op: "place", what: "knife", at: "cellar", source }] }, context(t, "clerk"));
    expect(other.data).not.toHaveProperty("tidy");
    const result = await tool.run({ operations: [{ ...(pairs[0]!.merge as JsonObject), source }] }, { ...context(t, "keeper"), permissions: confirmed });
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({ operations: [{ keep: "cask", drop, applied: true, source }] });
    expect(t.s.stateAt(t.turn.id).state.world.entities[drop]?.fields.merged_into).toBe("cask");
    expect(result.data).not.toHaveProperty("tidy");
  });

  test("a hidden match adds no ids, counts or advice, even to a shortened answer", async () => {
    const doc = world();
    doc.entities.cask!.visibility = "secret";
    const t = await withReader({ receipts: { chars: 1000, keep: async () => "receipt.md" } }, doc);
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    const spawn = { op: "spawn", name: "Cask of cider", at: "cellar", source };
    const checked = await tool.run({ operations: [{ ...spawn, near: true }] }, ctx);
    expect(checked.data).toMatchObject({ operations: [{ near: { stands: [], bears: [] } }] });
    const result = await tool.run({ operations: [spawn] }, ctx);
    expect(result.error).toBeUndefined();
    expect(result.kept).toBe("receipt.md");
    expect(result.data).not.toHaveProperty("tidy", expect.arrayContaining([expect.objectContaining({ kind: "duplicate" })]));
    expect(JSON.stringify(result)).not.toContain('"cask"');
    expect(JSON.stringify(result)).not.toContain("[cask]");
    expect(JSON.stringify(t.s.changes(t.turn.id))).not.toContain("same_name");
  });

  test("a later write never lists the turn or repeats an earlier duplicate", async () => {
    const t = await withReader();
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    const spawn = await tool.run({ operations: [{ op: "spawn", name: "Cask of cider", at: "cellar", source }] }, ctx);
    expect(spawn.data).toHaveProperty("tidy");
    await t.writes.run(() => t.s.addChanges(t.turn.id, Array.from({ length: 400 }, (_, n) => ({
      lane: "engine", op: "set", value: { type: "set", entity: "bram", field: "mood", value: String(n) },
    }))));
    const changes = t.s.changes.bind(t.s);
    let recorded = false;
    let reread = 0;
    ctx.keepChanges = () => { recorded = true; };
    t.s.changes = (id) => {
      const rows = changes(id);
      if (recorded) reread += rows.length;
      return rows;
    };
    const moved = await tool.run({ operations: [{ op: "place", what: "knife", at: "cellar", source }] }, ctx);
    expect(moved.error).toBeUndefined();
    expect(recorded).toBe(true);
    expect(reread).toBe(0);
    expect(moved.data).not.toHaveProperty("tidy");
  });

  test("turn findings respect the selected reply, reader, cancellation and change budget", async () => {
    const t = await withReader({ settings: { itemAdviceChanges: 4 } });
    const read = t.tools.get("world_query")!;
    const spawn = { operations: [{ op: "spawn", name: "Cask of cider", at: "cellar", source }] };
    const args = { at: "world", depth: 0 };
    const clerk = context(t, "clerk");
    const keeper = context(t, "keeper");
    const write = t.tools.get("world_apply")!;
    expect((await write.run(spawn, clerk)).error).toBeUndefined();
    expect((await read.run(args, keeper)).data).toHaveProperty("tidy");
    const forwarded: string[] = [];
    await read.run({ ...args, question: "?" }, { ...keeper, reader: async (_question, sources) => {
      forwarded.push(...sources.map((s) => s.text));
      return { content: [] };
    } });
    expect(forwarded.length).toBeGreaterThan(0);
    expect(forwarded.join("")).not.toContain('"expected"');
    const aborted = new AbortController();
    aborted.abort();
    await expect(read.run(args, { ...keeper, signal: aborted.signal })).rejects.toThrow();
    const at = t.turn.id;
    await t.writes.run(() => t.s.tieTurn(at, { message: "m1", hash: "one" }));
    const other = await t.writes.run(() => t.s.beginTurn({ chat: CHAT, kind: "swipe", on: null }));
    await t.writes.run(() => t.s.tieTurn(other.id, { message: "m1", hash: "other" }));
    expect((await read.run(args, keeper)).data).not.toHaveProperty("tidy");
    t.turn = other;
    const author = context(t);
    expect((await read.run(args, author)).data).not.toHaveProperty("tidy");
    expect((await write.run(spawn, context(t, "clerk"))).error).toBeUndefined();
    expect((await read.run(args, author)).data).toHaveProperty("tidy");
    await t.writes.run(() => t.s.addChanges(other.id, Array.from({ length: 5 }, () => ({
      lane: "engine", op: "set", value: { type: "set", entity: "bram", field: "mood", value: "quiet" },
    }))));
    const later = await read.run(args, author);
    expect(later.error).toBeUndefined();
    expect(later.data).not.toHaveProperty("tidy");
  });

  test("duplicate advice obeys read limits and preserves whole identities", async () => {
    const doc = world();
    for (let i = 0; i < 30; i++) {
      const id = "barrel_" + i;
      doc.entities[id] = { ...doc.entities.cask!, id, visibility: i < 15 ? "secret" : "public" };
    }
    const t = await withReader({ settings: { nearMatches: 2, worldListed: 3, worldChars: 2000 } }, doc);
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    const spawn = await tool.run({ operations: [{ op: "spawn", name: "Cask of cider", at: "cellar", source }] }, ctx);
    const tidy = (spawn.data as JsonObject).tidy as JsonObject[];
    const pairs = tidy.filter(({ kind }) => kind === "duplicate");
    expect(pairs.length).toBe(2);
    expect(tidy.length).toBeLessThanOrEqual(3);
    expect(JSON.stringify({ tidy }).length).toBeLessThanOrEqual(2000);
    expect(JSON.stringify(spawn)).not.toMatch(/barrel_(?:[0-9]|1[0-4])\b/);
    const reviewed = pairs[0]!.merge as JsonObject;
    expect(reviewed.expected).toBeString();
    const result = await tool.run({ operations: [{ ...reviewed, source }] }, { ...ctx, permissions: confirmed });
    expect(result.error).toBeUndefined();
  });

  test("optional advice skips oversized worlds and never cuts a fingerprint to fit", async () => {
    for (const large of [false, true]) {
      const doc = world();
      if (large) for (let i = 0; i < 1024; i++) {
        const id = "other_" + i;
        doc.entities[id] = { ...doc.entities.bell!, id };
      }
      const t = await withReader({ settings: { worldChars: large ? 6000 : 24 } }, doc);
      const ctx = context(t);
      const tool = t.tools.get("world_apply")!;
      const result = await tool.run({ operations: [{ op: "spawn", name: "Cask of cider", at: "cellar", source }] }, ctx);
      expect(result.error).toBeUndefined();
      expect(result.data).not.toHaveProperty("tidy");
      const drop = (dataOf(result).operations as JsonObject[])[0]!.made;
      const direct = await tool.run({ operations: [{ op: "merge", keep: "cask", drop, source }] }, ctx);
      expect(direct.data).toMatchObject({ operations: [{ op: "merge", applied: true, keep: "cask", drop }] });
    }
  });

  test("editable advice budgets can suppress a finding without affecting the write", async () => {
    for (const settings of [{ itemAdviceChanges: 0 }, { itemAdviceLinks: 0 }, { itemAdviceEntities: 1 }, { itemAdviceNameChars: 1 }, { itemAdviceGroup: 1 }]) {
      const t = await withReader({ settings });
      const write = t.tools.get("world_apply")!;
      const result = await write.run({ operations: [{ op: "spawn", name: "Cask of cider", at: "cellar", source }] }, context(t));
      expect(result.error).toBeUndefined();
      expect(result.data).not.toHaveProperty("tidy", expect.arrayContaining([expect.objectContaining({ kind: "duplicate" })]));
      expect(t.s.changes(t.turn.id).length).toBeGreaterThan(0);
    }
  });

  test("a missing optional capability read cannot block an ordinary write or replace its receipt", async () => {
    const t = await withReader();
    const ctx = context(t);
    const files = t.deps.files;
    let recorded = false;
    let reported = false;
    ctx.keepChanges = () => { recorded = true; };
    t.deps.files = { read: async (kind, name) => {
      if (name === "item_merge") throw new Error("unavailable");
      return files.read(kind, name);
    } };
    t.deps.env.failed = (failure) => {
      reported = recorded && failure.op === "thing-tidy";
      throw new Error("report unavailable");
    };
    const moved = await t.tools.get("world_apply")!.run({ operations: [{ op: "place", what: "knife", at: "cellar", source }] }, ctx);
    expect(reported).toBe(true);
    expect(moved.error).toBeUndefined();
    expect(moved.details).toMatchObject({ changes: t.s.changes(t.turn.id).map(({ id }) => id) });
  });

  for (const stop of [false, true]) test(`a committed receipt survives ${stop ? "cancellation" : "a failed advice read"}`, async () => {
    const t = await withReader({ receipts: { chars: 380, keep: async () => "receipt.md" } });
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    const spawn = await tool.run({ operations: [{ op: "spawn", name: "Cask of cider", at: "market_square", source }] }, ctx);
    const what = ((spawn.data as JsonObject).operations as JsonObject[])[0]!.made;
    const controller = new AbortController();
    const files = t.deps.files;
    let afterCommit = false;
    let fault = false;
    const ids: number[] = [];
    ctx.signal = controller.signal;
    ctx.keepChanges = (_, rows) => { ids.push(...rows); };
    t.deps.writes = { async run(write, label) {
      const written = await t.writes.run(write, label);
      afterCommit = true;
      if (stop) controller.abort();
      return written;
    } };
    t.deps.files = { read: async (kind, name) => {
      if (afterCommit && !stop && name === "engine-answers") {
        fault = true;
        throw new Error("read failed");
      }
      return files.read(kind, name);
    } };
    const moved = await tool.run({ operations: [{ op: "place", what, at: "cellar", source }] }, ctx);
    expect(afterCommit).toBe(true);
    expect(fault).toBe(!stop);
    expect(moved.error).toBeUndefined();
    expect(moved.kept).toBe("receipt.md");
    expect(ids.length).toBeGreaterThan(0);
    expect(moved.details).toMatchObject({ changes: ids });
    expect(dataOf(moved).operations).toMatchObject([{ applied: true, changes: ids }]);
    expect(moved.data).not.toHaveProperty("tidy");
  });

  test("historical turns cannot merge and identical ids in a selected reality stay separate", async () => {
    const t = await rig();
    const earlier = t.turn.id;
    const abandoned = await t.writes.run(() => t.s.beginTurn({ chat: CHAT, kind: "new" }));
    await t.writes.run(() => t.s.tieTurn(earlier, { message: "m-1", hash: "first" }));
    t.turn = await t.writes.run(() => t.s.beginTurn({ chat: CHAT, kind: "new" }));
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    expect((await tool.run({ operations: [merge] }, { ...ctx, scope: { user: USER, chat: CHAT, session: "s-1", turn: abandoned.id } })).error).toBe(true);
    expect(t.s.changes(abandoned.id)).toEqual([]);
    const opened = await t.tools.get("reality_open")!.run({ name: "Mirror", from: { reality: "r1", turn: earlier }, source }, ctx);
    expect(opened.error).toBeUndefined();
    const dry = await tool.run({ operations: [merge], trial: true }, ctx);
    const expected = (dataOf(dry).operations as JsonObject[])[0]!.expected;
    expect((await tool.run({ reality: "r2", operations: [{ ...merge, expected }] }, ctx)).error).toBe(true);
    const written = await tool.run({ reality: "r2", operations: [merge] }, ctx);
    expect(written.error).toBeUndefined();
    const state = t.s.stateAt(t.turn.id).state;
    expect(inReality(state, "r2")?.world.entities.satchel?.fields.merged_into).toBe("purse");
    expect(state.world.entities.satchel?.fields.merged_into).toBeUndefined();
    await t.writes.run(() => t.s.tieTurn(t.turn.id, { message: "m-2", hash: "second" }));
    expect((await tool.run({ operations: [merge] }, { ...ctx, scope: { user: USER, chat: CHAT, session: "s-1", turn: earlier } })).error).toBe(true);
    expect(t.s.changes(earlier)).toEqual([]);
  });

  test("a concurrent edit invalidates the read, cancellation and failed receipt storage leave no merge", async () => {
    const t = await rig();
    const tool = t.tools.get("world_apply")!;
    const ctx = context(t);
    const args = { operations: [merge] };
    t.deps.writes = { async run(write, label) {
      t.deps.writes = t.writes;
      const moved = await t.call("world_apply", { operations: [{ op: "place", what: "satchel", at: "cellar", source }] });
      expect(moved.error).toBeUndefined();
      return t.writes.run(write, label);
    } };
    const stale = await tool.run(args, ctx);
    expect(stale.details).toMatchObject({ refused: { op: "merge", code: "stale" } });
    const staged = t.s.changes(t.turn.id);
    const controller = new AbortController();
    t.deps.writes = { run(write, label) {
      controller.abort(new Error("interrupted"));
      return t.writes.run(write, label);
    } };
    await expect(tool.run(args, { ...ctx, signal: controller.signal })).rejects.toThrow("interrupted");
    t.deps.writes = t.writes;
    const late = new AbortController();
    const interrupted = { ...ctx, signal: late.signal, keepChanges: () => late.abort(new Error("late stop")) };
    await expect(tool.run(args, interrupted)).rejects.toThrow("late stop");
    ctx.keepChanges = () => { throw new Error("interrupted"); };
    expect((await tool.run(args, ctx)).error).toBe(true);
    expect(t.s.changes(t.turn.id)).toEqual(staged);
    expect(t.s.stateAt(t.turn.id).state.world.entities.satchel?.fields.merged_into).toBeUndefined();
  });
});

describe("the tool's worked example", () => {
  test("the scene the operation reference shows is set from nothing in one call, as it says", async () => {
    const t = await rig({}, "blank");
    const r = await t.call("world_apply", SCENE_FROM_NOTHING);
    expect(r.error).toBeUndefined();
    expect(r.reports ?? []).toEqual([]);
    expect((dataOf(r).operations as JsonObject[]).every((o) => o.applied === true)).toBe(true);
    const state = t.s.stateAt(t.turn.id).state;
    const doc = t.deps.env.worlds(state.world.revision);
    if (!doc) throw new Error("no blank world");
    const places = Object.values(playedWorld(doc, state.world).places);
    const outer = places.find((p) => p.parent === undefined);
    const inner = places.find((p) => p.parent !== undefined && p.parent === outer?.id);
    expect(places).toHaveLength(2);
    const there = Object.values(state.world.entities).filter((e) => e.fields.place === inner?.id);
    expect(there.filter((e) => e.kind === "person")).toHaveLength(2);
    expect(there.filter((e) => e.kind !== "person")).toHaveLength(1);
  });
});
