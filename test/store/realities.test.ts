// Realities in the store and the fold (plan §6.6): a chat of one reality folds as it always did, from its stored snapshot and from
// nothing; a reality opens from a stored world or from another as it stood at a turn; travel is one act there and back; the scene
// moves; a swipe takes an act back; a rebased turn's change of a reality its new line never opened is listed; snapshots keep every
// reality. Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { carried, engine, goTo, hashOf, inventedWorld, make, play, POV, registry, SHIPPED_LAYOUT, shown, testStore, tick, USER, type TestStore } from "./fixtures";
import { oneReality, type OneReality } from "./realities-one";
import { barred, FoldAway, type FoldJob, type StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";

/** Another stored world: the Mirror Vale, the same places, with neither Wren nor anything of hers. */
function mirrorWorld(): WorldDoc {
  const w = inventedWorld();
  const mine = new Set([POV, "satchel", "purse", "acct_wren", "knife", "cloak"]);
  // Its people have a glow there, which the Hollow Vale's do not.
  const kinds = { character: { id: "character", label: "Character", extends: "person", fields: { glow: { type: "number" as const, default: 0 } } } };
  return { ...w, id: "world-mirror", name: "The Mirror Vale", pov: "bram", tracks: {}, kinds, entities: Object.fromEntries(Object.entries(w.entities).filter(([id]) => !mine.has(id))) };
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

/**
 * What `oneReality()` (`realities-one.ts`) folds to on the code of `release/3.2.2` before realities (its `src/store` and `src/engine` at
 * 3393a2a3b, the same at 65fd8c5b2), recorded there. To record them again: put that commit's versions of `src/store/**` and
 * `src/engine/**` in place in a worktree (new files of later builds left out), run a script that prints `oneReality()` without its
 * `ts` as JSON, put this build's files back, and copy the values here.
 */
const RELEASE: OneReality = {
  head: "7d4747aad9fed36ce371ed8b4b92d525",
  parts: ["1ptc3c3dekp8z.39", "1rckfctl25q39.796", "265wc5mwalsij.406", "2d2hqfyzkbh2h.2334", "2oktolah49js1.46", "2zejt8zicg4pe.796", "31wp2ux89gwuj.406", "3scc0t5dqkwjf.631", "8z3z2xz06bjx.70", "n8mm91tfn0pe.2199", "tspprtxlepbo.436"],
  undone: "c174231e435b4aa24c70028ea1616986",
  swiped: "4802fc709b48e687cb7d79d6b7135509",
  staged: "c54c6f1766658aae5684a71e92e7a0c5",
};

describe("a chat of one reality", () => {
  test("folds to what the release branch folds it to: at its head, in its snapshot parts, after an undo, a swipe of an earlier reply and with a change staged", () => {
    const { ts, ...now } = oneReality();
    expect(now).toEqual(RELEASE);
    const held = ts.s.headState("c").state;
    expect(Object.keys(held)).not.toContain("others");
    expect(Object.keys(held)).not.toContain("reality");
  });

  test("the migration adds the column and changes no row, and the chat folds from its stored snapshot and from nothing to the state it held", () => {
    const { ts, swiped } = oneReality();
    // The database as the earlier build left it: no column for a change's reality, no trial table, at the version before.
    const db = ts.store.db;
    for (const index of ["change_invalid_undo", "change_broken_unit", "change_tap", "change_group", "change_undo", "change_owner_ord", "turn_created", "chat_created"]) db.run(`DROP INDEX ${index}`);
    db.run("ALTER TABLE change DROP COLUMN reality");
    db.run("DROP TABLE IF EXISTS trial");
    for (const name of ["entity","cast","relation","story","due","mark","turn"]) db.run(`DROP TABLE store_proj_${name}`);
    db.run("DROP TABLE store_search_word");
    db.run("PRAGMA user_version = 17");
    const tables = ["chat", "turn", "path_node", "change", "snapshot", "snapshot_part", "job", "session"];
    const dump = (): Record<string, unknown[]> => Object.fromEntries(tables.map((t) => [t, db.query(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
    const before = dump();
    expect((before.snapshot ?? []).length).toBeGreaterThan(0);
    expect(migrateStore(db)).toBe(24);
    const after = dump();
    for (const t of tables) expect(after[t]?.length).toBe(before[t]?.length);
    expect(after.change).toEqual((before.change ?? []).map((row) => ({ ...(row as object), reality: null })));
    for (const t of tables.filter((x) => x !== "change")) expect(after[t]).toEqual(before[t] ?? []);
    // Cold, from the snapshots it stored; and under another identity, from nothing: the state the release branch folds, byte for byte.
    expect(hashJson(reopened(ts).user(USER).headState("c").state)).toBe(swiped);
    expect(hashJson(reopened(ts, "other-build").user(USER).headState("c").state)).toBe(swiped);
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
    const q = ts.s.projections;
    expect(q.isCurrent("c", t2.node, "r2")).toBe(true);
    expect(q.getEntity("c", POV, { reality: "r2" })).toBeNull();
    expect(q.getEntity("c", POV, { reality: FIRST_REALITY })?.doc).toEqual(state.world.entities[POV]!);
    expect(q.getEntity("c", "bram", { reality: "r2" })?.doc).toEqual(slice(state, "r2").world.entities.bram!);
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

  test("one who comes back is as they are now; a field home does not define stays behind, readable; and out again they go as they are", () => {
    const ts = withMirror();
    const set = (field: string, value: number) => ({ type: "set" as const, entity: POV, field, value });
    play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
    play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "market_square" })]);
    play(ts.s, "c", "m3", "She is changed there.", 3, inR("r2", engine(set("wits", 5), set("glow", 3))));
    play(ts.s, "c", "m4", "She steps back.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar" })]);
    let state = ts.s.headState("c").state;
    expect(state.world.entities[POV]?.fields.wits).toBe(5);
    expect(state.world.entities[POV]?.fields.glow).toBeUndefined();
    expect(slice(state, "r2").world.entities[POV]?.fields).toMatchObject({ glow: 3, [AWAY_FIELD]: FIRST_REALITY });
    // At home she changes again, and goes out once more: there she is as she is now, her glow as she left it.
    play(ts.s, "c", "m5", "Home a while.", 5, engine(set("wits", 7)));
    play(ts.s, "c", "m6", "Out again.", 6, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "far_road" })]);
    state = ts.s.headState("c").state;
    const there = slice(state, "r2").world.entities[POV];
    expect(there?.fields).toMatchObject({ wits: 7, glow: 3, place: "far_road" });
    expect(there?.fields[AWAY_FIELD]).toBeUndefined();
    expect(carried(slice(state, "r2").world, POV)).toEqual(["acct_wren", "cloak", "knife", "purse", "satchel"]);
    expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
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

  test("one opened from another at a turn folds the same on a worker thread (`Store.afar`), which reads the reality kept with its change", async () => {
    const folder = mkdtempSync(join(tmpdir(), "rpe-realities-"));
    try {
      const file = join(folder, "store.db");
      const away = { path: file, run: async (brief: StoreBrief, job: FoldJob) => foldAway({ brief, job }, [STORY_STORE_AREA]) };
      const ts = withMirror({ db: file, away, workerFoldAt: 3, snapshotEvery: 1000, turnStatesKept: 0 });
      ts.s.putWorld(ts.revision, ts.world);
      const t1 = play(ts.s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
      play(ts.s, "c", "m2", "Down to the cellar.", 2, engine(goTo(POV, "cellar"), tick(30)));
      play(ts.s, "c", "m3", "A memory.", 3, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } })]);
      play(ts.s, "c", "m4", "It lingers.", 4, inR("r2", engine(tick(5))));
      const warm = hashJson(ts.s.headState("c").state);
      ts.store.dropCaches();
      expect(() => barred(() => ts.s.headState("c"))).toThrow(FoldAway);
      ts.store.dropCaches();
      const far = await ts.store.afar(() => ts.s.headState("c"));
      expect(hashJson(far.state)).toBe(warm);
      expect(slice(far.state, "r2").world.entities[POV]?.fields.place).toBe("market_square");
      ts.store.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("an import forgotten and made again keeps a reality his own change opened from another, under the change's new id", () => {
    const ts = withMirror();
    const importTurn = (message: string, date: number) => {
      const t = ts.s.beginTurn({ chat: "c", kind: "normal", imported: true });
      ts.s.tieTurn(t.id, { message, hash: hashOf(message), date });
      ts.s.addChanges(t.id, engine(goTo(POV, message === "m1" ? "market_square" : "cellar")).map((c) => ({ ...c, by: "import", source: "import" as const })));
      return t;
    };
    const t1 = importTurn("m1", 1);
    importTurn("m2", 2);
    ts.s.addOwnerChanges("c", [{ ...gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } }), by: "player", source: "player" }]);
    const before = ts.s.headState("c").state;
    expect(slice(before, "r2").world.entities[POV]?.fields.place).toBe("market_square");
    const { kept } = ts.s.forgetImport("c");
    expect(kept.map((k) => k.opened !== undefined)).toEqual([true]);
    ts.s.createChat({ id: "c", revision: ts.revision });
    importTurn("m1", 1);
    importTurn("m2", 2);
    expect(ts.s.restoreOwn(kept).placed).toBe(1);
    const mine = ts.s.ownerChanges("c")[0];
    const rows = ts.store.db.query<{ node: string }, []>("SELECT node FROM snapshot WHERE kind = 'reality'").all();
    expect(rows.map((r) => r.node)).toEqual([`change:${mine?.id}`]);
    // Folded from nothing, the reality opens from what was kept with it.
    const after = reopened(ts, "other-build").user(USER).headState("c").state;
    expect(slice(after, "r2").world.entities[POV]?.fields.place).toBe("market_square");
    expect(after.world.entities[POV]?.fields.place).toBe("cellar");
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
