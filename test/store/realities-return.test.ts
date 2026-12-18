// A traveller who returns (the lead's ruling on build 3's realities): they come back as the person they are now, the same person by the
// same id, no longer away, with what their kind there defines taken from them and the rest left on the self they leave, marked away. A
// return never leaves two people where one stood, in either reality: back from a copy the scene was moved into, back from a reality
// they travelled to, home from a third they went on to; and a swipe of the return's reply puts all as it stood before, the away mark
// included. Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { AWAY_FIELD } from "../../src/engine/scope";
import type { WorldState } from "../../src/engine/state";
import { inReality } from "../../src/store/realities";
import { FIRST_REALITY, STORE_OPS, type ChangeInput, type StoreState } from "../../src/store/types";
import { carried, engine, goTo, inventedWorld, make, play, POV, shown, testStore, tick, type TestStore } from "./fixtures";

/** Another stored world: the same places, with neither Wren nor anything of hers. */
function mirrorWorld(): WorldDoc {
  const w = inventedWorld();
  const hers = new Set([POV, "satchel", "purse", "acct_wren", "knife", "cloak"]);
  return { ...w, id: "world-mirror", name: "The Mirror Vale", pov: "bram", tracks: {}, entities: Object.fromEntries(Object.entries(w.entities).filter(([id]) => !hers.has(id))) };
}

const gm = (op: string, value: ChangeInput["value"]): ChangeInput => ({ lane: "engine", op, value, by: "gm", source: "gm" });
const inR = (reality: string, changes: ChangeInput[]): ChangeInput[] => changes.map((c) => ({ ...c, reality }));
const set = (entity: string, field: string, value: number) => ({ type: "set" as const, entity, field, value });

async function chat(): Promise<TestStore & { mirror: { id: string; revision: string } }> {
  const mirror = mirrorWorld();
  const ts = await testStore({ more: [mirror] });
  await ts.s.createChat({ id: "c", revision: ts.revision });
  return { ...ts, mirror: { id: mirror.id, revision: hashJson(mirror) } };
}

const world = (state: StoreState, reality: string): WorldState => (inReality(state, reality) as StoreState).world;
/** Everyone of a name in a reality, present or away, by id. */
const called = (w: WorldState, name: string): string[] => Object.keys(w.entities).filter((id) => w.entities[id]?.name === name).sort();

describe("one who comes back", () => {
  test("from a copy the scene was moved into, the played person and another are each one person in each reality, by the same id", async () => {
    const ts = await chat();
    const t1 = await play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
    const home = (await ts.s.headState("c")).state.world;
    // A copy of the first reality at the first turn, the scene moved into it; there Wren grows sharper and Bram walks to the market.
    await play(ts.s, "c", "m2", "A dream.", 2, [gm(STORE_OPS.realityOpen, { name: "The dream", from: { reality: FIRST_REALITY, turn: t1.id }, scene: true })]);
    await play(ts.s, "c", "m3", "In the dream.", 3, inR("r2", engine(set(POV, "wits", 5), goTo("bram", "market_square"))));
    const t4 = await play(ts.s, "c", "m4", "Awake.", 4, [gm(STORE_OPS.travel, { who: [POV, "bram"], from: "r2", to: FIRST_REALITY, at: "cellar", scene: true })]);
    expect((await ts.s.changes(t4.id))[0]?.applied).toBe(true);
    const state = (await ts.s.headState("c")).state;
    expect(state.reality?.id).toBe(FIRST_REALITY);
    const back = state.world;
    expect(Object.keys(back.entities).sort()).toEqual(Object.keys(home.entities).sort());
    expect(called(back, "Wren")).toEqual([POV]);
    expect(called(back, "Bram")).toEqual(["bram"]);
    expect(back.entities[POV]?.fields).toMatchObject({ place: "cellar", wits: 5 });
    expect(back.entities.bram?.fields.place).toBe("cellar");
    for (const id of [POV, "bram", "satchel", "knife"]) expect(back.entities[id]?.fields[AWAY_FIELD]).toBeUndefined();
    expect(carried(back, POV)).toEqual(carried(home, POV));
    // In the copy they stay known, marked away, under their own ids; nobody there was made.
    const dream = world(state, "r2");
    expect(Object.keys(dream.entities).sort()).toEqual(Object.keys(home.entities).sort());
    for (const id of [POV, "bram"]) expect(dream.entities[id]?.fields[AWAY_FIELD]).toBe(FIRST_REALITY);
  });

  test("travelled into a copy and back, the played person is the same person there and here, never a second", async () => {
    const ts = await chat();
    const t1 = await play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
    await play(ts.s, "c", "m2", "A dream.", 2, [gm(STORE_OPS.realityOpen, { name: "The dream", from: { reality: FIRST_REALITY, turn: t1.id } })]);
    const people = Object.keys((await ts.s.headState("c")).state.world.entities).sort();
    const went = await play(ts.s, "c", "m3", "She drifts off.", 3, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "far_road" })]);
    expect((await ts.s.changes(went.id))[0]?.applied).toBe(true);
    let state = (await ts.s.headState("c")).state;
    expect(called(world(state, "r2"), "Wren")).toEqual([POV]);
    expect(world(state, "r2").entities[POV]?.fields.place).toBe("far_road");
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
    await play(ts.s, "c", "m4", "She wakes.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar" })]);
    state = (await ts.s.headState("c")).state;
    for (const r of [FIRST_REALITY, "r2"]) expect(Object.keys(world(state, r).entities).sort()).toEqual(people);
    expect(state.world.entities[POV]?.fields.place).toBe("cellar");
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
    expect(world(state, "r2").entities[POV]?.fields[AWAY_FIELD]).toBe(FIRST_REALITY);
  });

  test("home from a third reality they went on to, they are their own self again, not a stranger by their id", async () => {
    const ts = await chat();
    await play(ts.s, "c", "m1", "Two doors.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror }), gm(STORE_OPS.realityOpen, { name: "Further on", world: ts.mirror })]);
    const people = Object.keys((await ts.s.headState("c")).state.world.entities).sort();
    await play(ts.s, "c", "m2", "Through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "market_square" })]);
    await play(ts.s, "c", "m3", "On.", 3, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: "r3", at: "far_road" }), ...inR("r3", engine(set(POV, "wits", 4)))]);
    const t4 = await play(ts.s, "c", "m4", "Home.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r3", to: FIRST_REALITY, at: "cellar" })]);
    expect((await ts.s.changes(t4.id))[0]?.applied).toBe(true);
    const state = (await ts.s.headState("c")).state;
    expect(Object.keys(state.world.entities).sort()).toEqual(people);
    expect(state.world.entities[POV]?.fields).toMatchObject({ place: "cellar", wits: 4 });
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
    // Where she passed through she stays known, away to where she went next.
    expect(world(state, "r2").entities[POV]?.fields[AWAY_FIELD]).toBe("r3");
    expect(world(state, "r3").entities[POV]?.fields[AWAY_FIELD]).toBe(FIRST_REALITY);
  });

  test("a swipe of the return's reply puts both realities as they stood before it, the away mark included", async () => {
    const ts = await chat();
    const t1 = await play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
    await play(ts.s, "c", "m2", "A dream.", 2, [gm(STORE_OPS.realityOpen, { name: "The dream", from: { reality: FIRST_REALITY, turn: t1.id } })]);
    const t3 = await play(ts.s, "c", "m3", "She drifts off.", 3, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "far_road" })]);
    const before = hashJson((await ts.s.headState("c")).state);
    await play(ts.s, "c", "m4", "She wakes.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar", scene: false })]);
    const shownWith = (last: [string, string, number]) => shown(["u1", "a"], ["m1", "Rain.", 1], ["u2", "b"], ["m2", "A dream.", 2], ["u3", "c"], ["m3", "She drifts off.", 3], ["u4", "d"], last);
    await ts.s.sync("c", shownWith(["m4", "She wakes.", 4]));
    expect((await ts.s.headState("c")).state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
    const again = await ts.s.beginTurn({ chat: "c", kind: "swipe", on: t3.node });
    await ts.s.tieTurn(again.id, { message: "m4", hash: "h-again", date: 44 });
    await ts.s.sync("c", shownWith(["m4", "", 44]).map((m) => (m.id === "m4" ? { ...m, hash: "h-again" } : m)));
    const state = (await ts.s.headState("c")).state;
    expect(hashJson(state)).toBe(before);
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
    expect(world(state, "r2").entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
  });
});

describe("someone made in play since two realities parted", () => {
  /** A person a tool or narration makes in play: its id is its name's, so each reality's own may share it. */
  const guard = (place: string) => ({ type: "spawn" as const, entity: { id: "the_guard", kind: "character", name: "The guard", tier: "background", fields: { place }, relations: [] } });

  /** A copy of the first reality at its first turn, each then making a guard and a lantern of its own, alike in name and id. */
  async function parted(): Promise<TestStore> {
    const ts = await chat();
    const t1 = await play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
    await play(ts.s, "c", "m2", "A dream.", 2, [gm(STORE_OPS.realityOpen, { name: "The dream", from: { reality: FIRST_REALITY, turn: t1.id } })]);
    await play(ts.s, "c", "m3", "Each finds a guard and a lantern.", 3, [...engine(guard("cellar"), make("lantern", "Lantern", "bram")), ...inR("r2", engine(guard("far_road"), make("lantern", "Lantern", POV)))]);
    return ts;
  }

  test("is someone else: their travel is refused, and neither guard is written over", async () => {
    const ts = await parted();
    const before = hashJson((await ts.s.headState("c")).state);
    const t4 = await play(ts.s, "c", "m4", "The guard steps through.", 4, [gm(STORE_OPS.travel, { who: "the_guard", from: "r2", to: FIRST_REALITY, at: "market_square" })]);
    expect((await ts.s.changes(t4.id))[0]).toMatchObject({ applied: false, reports: [{ code: "id_taken", values: { id: "the_guard", reality: FIRST_REALITY } }] });
    const state = (await ts.s.headState("c")).state;
    expect(hashJson(state)).toBe(before);
    expect(state.world.entities.the_guard?.fields.place).toBe("cellar");
    expect(world(state, "r2").entities.the_guard?.fields.place).toBe("far_road");
  });

  test("so is a thing made since: carried there, the act is refused, though she herself stood in the copy at its making", async () => {
    const ts = await parted();
    const t4 = await play(ts.s, "c", "m4", "She wakes with her lantern.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar", carry: ["lantern"] })]);
    expect((await ts.s.changes(t4.id))[0]).toMatchObject({ applied: false, reports: [{ code: "id_taken", values: { id: "lantern", reality: FIRST_REALITY } }] });
    expect(carried((await ts.s.headState("c")).state.world, "bram")).toContain("lantern");
    // Without it, she comes back as herself.
    const t5 = await play(ts.s, "c", "m5", "She wakes.", 5, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar", carry: ["satchel"] })]);
    expect((await ts.s.changes(t5.id))[0]?.applied).toBe(true);
    const state = (await ts.s.headState("c")).state;
    expect(called(state.world, "Wren")).toEqual([POV]);
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
  });

  test("one of the world's own document, in a reality opened from that world, is the same person there and back", async () => {
    const ts = await chat();
    await play(ts.s, "c", "m1", "The vale again.", 1, [gm(STORE_OPS.realityOpen, { name: "The vale again", world: { id: ts.world.id, revision: ts.revision } })]);
    const people = Object.keys((await ts.s.headState("c")).state.world.entities).sort();
    await play(ts.s, "c", "m2", "Bram crosses.", 2, [gm(STORE_OPS.travel, { who: "bram", from: FIRST_REALITY, to: "r2", at: "far_road" })]);
    const t3 = await play(ts.s, "c", "m3", "Bram returns.", 3, [gm(STORE_OPS.travel, { who: "bram", from: "r2", to: FIRST_REALITY, at: "cellar" })]);
    expect((await ts.s.changes(t3.id))[0]?.applied).toBe(true);
    const state = (await ts.s.headState("c")).state;
    expect(Object.keys(state.world.entities).sort()).toEqual(people);
    expect(called(world(state, "r2"), "Bram")).toEqual(["bram"]);
    expect(world(state, "r2").entities.bram?.fields[AWAY_FIELD]).toBe(FIRST_REALITY);
  });
});
