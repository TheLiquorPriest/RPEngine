// Realities in the store and the fold (plan §6.6): a chat of one reality folds as it always did, from its stored snapshot and from
// nothing; a reality opens from a stored world or from another as it stood at a turn; travel is one act there and back; the scene
// moves; a swipe takes an act back; a rebased turn's change of a reality its new line never opened is listed; snapshots keep every
// reality. Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import { isRecord } from "../../src/shared/json";
import type { WorldDoc } from "../../src/shared/world";
import { isGone, AWAY_FIELD } from "../../src/engine/scope";
import { initialState } from "../../src/engine/world-state";
import { migrateStore } from "../../src/store/schema";
import { inReality, realitiesOf } from "../../src/store/realities";
import { readSnapshot, snapshotRows } from "../../src/store/snapshot";
import { openStore, type Store } from "../../src/store/store";
import { FIRST_REALITY, STORE_OPS, type ChangeInput, type StoreState } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { STORY_STORE_AREA } from "../../src/story";
import { carried, engine, goTo, inventedWorld, make, play, POV, registry, SHIPPED_LAYOUT, shown, testStore, tick, USER, type TestStore } from "./fixtures";

/** Another stored world: the Mirror Vale, the same places, with neither Wren nor anything of hers. */
function mirrorWorld(): WorldDoc {
  const w = inventedWorld();
  const mine = new Set([POV, "satchel", "purse", "acct_wren", "knife", "cloak"]);
  return { ...w, id: "world-mirror", name: "The Mirror Vale", pov: "bram", tracks: {}, entities: Object.fromEntries(Object.entries(w.entities).filter(([id]) => !mine.has(id))) };
}

/** The Mirror Vale with no kind of its own: a character cannot go there. */
function barrenWorld(): WorldDoc {
  return { ...mirrorWorld(), id: "world-barren", name: "The Barren Vale", kinds: {} };
}

const gm = (op: string, value: ChangeInput["value"], reality?: string): ChangeInput => ({ lane: "engine", op, value, by: "gm", source: "gm", ...(reality === undefined ? {} : { reality }) });
const inR = (reality: string, changes: ChangeInput[]): ChangeInput[] => changes.map((c) => ({ ...c, reality }));

function withMirror(options: Parameters<typeof testStore>[0] = {}): TestStore & { mirror: { id: string; revision: string }; barren: { id: string; revision: string } } {
  const mirror = mirrorWorld();
  const barren = barrenWorld();
  const ts = testStore({ ...options, more: [mirror, barren] });
  ts.s.createChat({ id: "c", revision: ts.revision });
  return { ...ts, mirror: { id: mirror.id, revision: hashJson(mirror) }, barren: { id: barren.id, revision: hashJson(barren) } };
}

/** Another store over the same database: nothing held in memory, as after a restart; another fingerprint folds from nothing. */
const reopened = (ts: TestStore, fingerprint?: string): Store => openStore({ db: ts.store.db, registry: registry(), worlds: (r) => ts.worlds.get(r), areas: [STORY_STORE_AREA], ...(fingerprint ? { fingerprint } : {}) });

const slice = (state: StoreState, id: string) => inReality(state, id) as StoreState;

describe("a chat of one reality", () => {
  test("the migration adds the column and changes no row, and the chat folds from its stored snapshot and from nothing to the state it held", () => {
    const ts = testStore({ snapshotEvery: 4, turnStatesKept: 0 });
    ts.s.createChat({ id: "c", revision: ts.revision });
    const places = ["cellar", "market_square", "far_road", "common_room"];
    for (let i = 0; i < 10; i++) play(ts.s, "c", `m${i + 1}`, `Reply ${i + 1}.`, i + 1, engine(tick(i + 1), goTo(POV, places[i % places.length] ?? "cellar"), ...(i === 4 ? [make("lamp", "Lamp", POV)] : [])));
    const held = ts.s.headState("c").state;
    expect(Object.keys(held)).not.toContain("others");
    expect(Object.keys(held)).not.toContain("reality");
    const warm = hashJson(held);
    // The database as the earlier build left it: no column for a change's reality, at the version before.
    const db = ts.store.db;
    db.run("ALTER TABLE change DROP COLUMN reality");
    db.run("PRAGMA user_version = 17");
    const tables = ["chat", "turn", "path_node", "change", "snapshot", "snapshot_part", "job", "session"];
    const dump = (): Record<string, unknown[]> => Object.fromEntries(tables.map((t) => [t, db.query(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
    const before = dump();
    expect((before.snapshot ?? []).length).toBeGreaterThan(0);
    expect(migrateStore(db)).toBe(18);
    const after = dump();
    for (const t of tables) expect(after[t]?.length).toBe(before[t]?.length);
    expect(after.change).toEqual((before.change ?? []).map((row) => ({ ...(row as object), reality: null })));
    for (const t of tables.filter((x) => x !== "change")) expect(after[t]).toEqual(before[t] ?? []);
    // Cold, from the snapshot it stored; and under another identity, from nothing: the state it held, byte for byte.
    expect(hashJson(reopened(ts).user(USER).headState("c").state)).toBe(warm);
    expect(hashJson(reopened(ts, "other-build").user(USER).headState("c").state)).toBe(warm);
    expect(reopened(ts).user(USER).changes(ts.s.line("c")[0]?.turn ?? "").every((c) => c.reality === FIRST_REALITY)).toBe(true);
  });
});

describe("realities", () => {
  test("one opened from a stored world starts as a chat of that world starts, beside the scene's, with an id of the store's making", () => {
    const ts = withMirror();
    const t1 = play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
    const t2 = play(ts.s, "c", "m2", "A door opens.", 2, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    const opened = ts.s.changes(t2.id)[0];
    expect(opened?.applied).toBe(true);
    expect(opened?.value).toMatchObject({ id: "r2", name: "Through the door" });
    const state = ts.s.headState("c").state;
    const mirror = ts.worlds.get(ts.mirror.revision) as WorldDoc;
    expect(hashJson(slice(state, "r2").world)).toBe(hashJson(initialState(mirror, ts.mirror.revision, registry())));
    expect(realitiesOf(state).map((r) => [r.id, r.name, r.world.id, r.scene])).toEqual([
      [FIRST_REALITY, "The Hollow Vale", "world-thornbury", true],
      ["r2", "Through the door", "world-mirror", false],
    ]);
    expect(state.others?.r2?.reality.opened).toEqual({ turn: t2.id });
    // The scene's reality is where it was, with the turn before's clock.
    expect(state.world.clock).toBe(ts.s.stateAt(t1.id).state.world.clock);
    // A second chat's reality gets an id no chat of the user's has.
    ts.s.createChat({ id: "d", revision: ts.revision });
    const d1 = play(ts.s, "d", "n1", "Elsewhere.", 1, [gm(STORE_OPS.realityOpen, { name: "Another door", world: ts.mirror })]);
    expect(ts.s.changes(d1.id)[0]?.value).toMatchObject({ id: "r3" });
  });

  test("one opened from another at a turn is that reality as it stood then, read again after a restart and from nothing", () => {
    const ts = withMirror();
    const t1 = play(ts.s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
    play(ts.s, "c", "m2", "Down to the cellar.", 2, engine(goTo(POV, "cellar"), tick(30)));
    const t3 = play(ts.s, "c", "m3", "A memory.", 3, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } })]);
    const value = ts.s.changes(t3.id)[0]?.value;
    const id = isRecord(value) ? String(value.id) : "";
    const state = ts.s.headState("c").state;
    expect(slice(state, id).world.entities[POV]?.fields.place).toBe("market_square");
    expect(slice(state, id).world.clock).toBe(ts.s.stateAt(t1.id).state.world.clock);
    expect(state.world.entities[POV]?.fields.place).toBe("cellar");
    expect(state.others?.[id]?.reality).toMatchObject({ name: "As it was", world: { id: "world-thornbury" }, opened: { turn: t3.id, from: { reality: FIRST_REALITY, turn: t1.id } } });
    const kept = ts.store.db.query<{ node: string }, []>("SELECT node FROM snapshot WHERE kind = 'reality'").all();
    expect(kept.map((r) => r.node)).toEqual([`change:${ts.s.changes(t3.id)[0]?.id}`]);
    const warm = hashJson(state);
    expect(hashJson(reopened(ts).user(USER).headState("c").state)).toBe(warm);
    expect(hashJson(reopened(ts, "other-build").user(USER).headState("c").state)).toBe(warm);
    // A turn not on the line is refused.
    const loose = ts.s.beginTurn({ chat: "c", kind: "normal" });
    expect(() => ts.s.addChanges(loose.id, [gm(STORE_OPS.realityOpen, { name: "Nowhere", from: { reality: FIRST_REALITY, turn: "no-such-turn" } })])).toThrow(/not on the line/);
  });

  test("travel there and back: what was carried goes and comes back, what stayed stayed, and a thing found there comes too", () => {
    const ts = withMirror();
    play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    // She goes with her satchel (and the knife in it); her purse and cloak stay behind with her.
    play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "market_square", carry: ["satchel"] })]);
    let state = ts.s.headState("c").state;
    const home = state.world;
    for (const id of [POV, "satchel", "knife"]) expect(home.entities[id]?.fields[AWAY_FIELD]).toBe("r2");
    for (const id of ["purse", "cloak", "acct_wren"]) expect(home.entities[id]?.fields[AWAY_FIELD]).toBeUndefined();
    expect(isGone(home, POV)).toBe(true);
    expect(isGone(home, "cloak")).toBe(true);
    const there = slice(state, "r2").world;
    expect(there.entities[POV]?.fields.place).toBe("market_square");
    expect(carried(there, POV)).toEqual(["knife", "satchel"]);
    expect(isGone(there, POV)).toBe(false);
    // There she finds a gem; then she goes back to the cellar with all she holds.
    play(ts.s, "c", "m3", "A gem in the gutter.", 3, inR("r2", engine(make("gem", "Gem", POV), tick(20))));
    play(ts.s, "c", "m4", "She steps back.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar" })]);
    state = ts.s.headState("c").state;
    const back = state.world;
    expect(back.entities[POV]?.fields.place).toBe("cellar");
    for (const id of [POV, "satchel", "knife", "gem"]) expect(back.entities[id]?.fields[AWAY_FIELD]).toBeUndefined();
    expect(carried(back, POV)).toEqual(["acct_wren", "cloak", "gem", "knife", "purse", "satchel"]);
    expect(isGone(back, POV)).toBe(false);
    // Each reality kept its own clock: the twenty minutes passed there alone.
    expect(slice(state, "r2").world.clock - back.clock).toBe(20);
    const left = slice(state, "r2").world;
    for (const id of [POV, "satchel", "knife", "gem"]) expect(left.entities[id]?.fields[AWAY_FIELD]).toBe(FIRST_REALITY);
  });

  test("travel to a world that lacks a traveller's kind does not apply, and names the kinds", () => {
    const ts = withMirror();
    play(ts.s, "c", "m1", "A bleak door.", 1, [gm(STORE_OPS.realityOpen, { name: "Bleak", world: ts.barren })]);
    const t2 = play(ts.s, "c", "m2", "She tries it.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "cellar" })]);
    const c = ts.s.changes(t2.id)[0];
    expect(c?.applied).toBe(false);
    expect(c?.reports).toEqual([{ code: "missing_kinds", values: { kinds: ["character"], reality: "r2" } }]);
    expect(ts.s.headState("c").state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
  });

  test("the scene moves: the other reality is at the top, the first beside it, and a change naming none is the scene's", () => {
    const ts = withMirror({ snapshotEvery: 1 });
    play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    const clock = ts.s.headState("c").state.world.clock;
    play(ts.s, "c", "m2", "The scene goes with her.", 2, [gm(STORE_OPS.realityScene, { id: "r2" })]);
    const t3 = play(ts.s, "c", "m3", "An hour there.", 3, engine(tick(60)));
    expect(ts.s.changes(t3.id)[0]?.reality).toBe("r2");
    const state = ts.s.headState("c").state;
    expect(state.reality?.id).toBe("r2");
    expect(state.world.entities[POV]).toBeUndefined();
    expect(state.others?.[FIRST_REALITY]?.world.entities[POV]?.fields.place).toBe("common_room");
    expect(state.others?.[FIRST_REALITY]?.world.clock).toBe(clock);
    expect(realitiesOf(state).map((r) => [r.id, r.scene])).toEqual([
      ["r2", true],
      [FIRST_REALITY, false],
    ]);
    // The world state names the scene's reality where there is more than one.
    const t4 = ts.s.beginTurn({ chat: "c", kind: "normal" });
    expect(worldState(ts.s, { chat: "c", turn: t4.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 }).reality).toEqual({ id: "r2", name: "Through the door", world: { id: "world-mirror", name: "The Mirror Vale", revision: ts.mirror.revision } });
    // Snapshots keep every reality: cold, and from nothing, the same state.
    const warm = hashJson(state);
    expect(hashJson(reopened(ts).user(USER).headState("c").state)).toBe(warm);
    expect(hashJson(reopened(ts, "other-build").user(USER).headState("c").state)).toBe(warm);
  });

  test("a swipe of the travel's turn takes the act back", () => {
    const ts = withMirror();
    const t1 = play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "cellar", scene: true })]);
    const chat = (second: [string, string, number]) => shown(["u1", "go"], ["m1", "A door opens.", 1], ["u2", "step"], second);
    ts.s.sync("c", chat(["m2", "She steps through.", 2]));
    expect(ts.s.headState("c").state.reality?.id).toBe("r2");
    const stay = ts.s.beginTurn({ chat: "c", kind: "swipe", on: t1.node });
    ts.s.addChanges(stay.id, engine(tick(5)));
    ts.s.tieTurn(stay.id, { message: "m2", hash: "h-stay", date: 22 });
    ts.s.sync("c", chat(["m2", "", 22]).map((m) => (m.id === "m2" ? { ...m, hash: "h-stay" } : m)));
    const state = ts.s.headState("c").state;
    expect(state.reality?.id).toBe(FIRST_REALITY);
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
    expect(slice(state, "r2").world.entities[POV]).toBeUndefined();
  });

  test("a rebased turn's change of a reality its new line never opened is listed, never applied elsewhere", () => {
    const ts = withMirror();
    const t1 = play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
    play(ts.s, "c", "m2", "A door opens.", 2, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    const t3 = play(ts.s, "c", "m3", "Bram, there, goes out.", 3, inR("r2", engine(goTo("bram", "market_square"))));
    // The other swipe of the second reply opens a reality of its own, which is another.
    const other = ts.s.beginTurn({ chat: "c", kind: "swipe", on: t1.node });
    ts.s.addChanges(other.id, [gm(STORE_OPS.realityOpen, { name: "Another door", world: ts.mirror })]);
    ts.s.tieTurn(other.id, { message: "m2", hash: "h-other", date: 22 });
    const chat = (second: [string, string, number]) => shown(["u1", "go"], ["m1", "Rain.", 1], ["u2", "door"], second, ["u3", "out"], ["m3", "Bram, there, goes out.", 3]);
    ts.s.sync("c", chat(["m2", "A door opens.", 2]));
    const flipped = ts.s.sync("c", chat(["m2", "", 22]).map((m) => (m.id === "m2" ? { ...m, hash: "h-other" } : m)));
    expect(flipped.rebased?.turns).toEqual([t3.id]);
    expect(flipped.notApplied.map((n) => [n.turn, n.op, n.reports])).toEqual([[t3.id, "set", [{ code: "unknown_reality", values: { reality: "r2" } }]]]);
    const state = ts.s.headState("c").state;
    expect(Object.keys(state.others ?? {})).toEqual(["r3"]);
    expect(state.world.entities.bram?.fields.place).toBe("common_room");
    expect(slice(state, "r3").world.entities.bram?.fields.place).toBe("common_room");
  });

  test("an Undo of a change in another reality is recorded in that reality and puts it back there", () => {
    const ts = withMirror();
    play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    const t2 = play(ts.s, "c", "m2", "Bram, there, goes out.", 2, inR("r2", engine(goTo("bram", "market_square"))));
    const { changes } = ts.s.undo(ts.s.changes(t2.id)[0]?.id ?? 0);
    expect(changes.map((c) => [c.op, c.reality, c.applied])).toEqual([["set", "r2", true]]);
    const state = ts.s.headState("c").state;
    expect(slice(state, "r2").world.entities.bram?.fields.place).toBe("common_room");
    expect(state.world.entities.bram?.fields.place).toBe("common_room");
  });

  test("a snapshot's parts keep every reality, and read back to the same state", () => {
    const ts = withMirror();
    play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "cellar" }), gm(STORE_OPS.note, { at: "world", text: "a note there" }, "r2")]);
    const state = ts.s.headState("c").state;
    expect(state.others?.r2?.notes.world?.text).toBe("a note there");
    const rows = snapshotRows({ state, notApplied: [], rebased: [] });
    const bodies = new Map(rows.parts);
    const keys = Object.keys((JSON.parse(rows.manifest) as { parts: Record<string, string> }).parts);
    expect(keys).toContain("r:r2/w");
    expect(keys).toContain("r:r2/s");
    expect(hashJson(readSnapshot(rows.manifest, () => bodies).state)).toBe(hashJson(state));
  });
});
