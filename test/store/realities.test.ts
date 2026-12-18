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
import type { OffloadFoldInput } from "../../src/store/away";
import { foldSteps } from "../../src/store/fold";
import { migrateStore } from "../../src/store/schema";
import { inReality, realitiesOf } from "../../src/store/realities";
import { readSnapshot, snapshotRows } from "../../src/store/snapshot";
import { openStore, type Store } from "../../src/store/store";
import { FIRST_REALITY, STORE_OPS, type ChangeInput, type StoreState } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { carried, engine, goTo, hashOf, inventedWorld, make, play, POV, registry, SHIPPED_LAYOUT, shown, testStore, tick, USER, type TestStore } from "./fixtures";
import { oneReality, type OneReality } from "./realities-one";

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

async function withMirror(options: Parameters<typeof testStore>[0] = {}): Promise<TestStore & { mirror: { id: string; revision: string }; barren: { id: string; revision: string } }> {
  const mirror = mirrorWorld();
  const barren = barrenWorld();
  const ts = await testStore({ ...options, more: [mirror, barren] });
  await ts.s.createChat({ id: "c", revision: ts.revision });
  return { ...ts, mirror: { id: mirror.id, revision: hashJson(mirror) }, barren: { id: barren.id, revision: hashJson(barren) } };
}

/** Another store over the same database: nothing held in memory, as after a restart; another fingerprint folds from nothing. */
const reopened = (ts: TestStore, fingerprint?: string): Store => openStore({ db: ts.store.db, registry: registry(), worlds: (r) => ts.worlds.get(r), areas: [STORY_STORE_AREA], ...(fingerprint ? { fingerprint } : {}) });

const slice = (state: StoreState, id: string) => inReality(state, id) as StoreState;

/**
 * What `oneReality()` (`realities-one.ts`) folds to on the code of `release/3.2.2` before realities (its `src/store` and `src/engine` at
 * 3393a2a3b, the same at 65fd8c5b2), recorded there.
 */
const RELEASE: OneReality = {
  head: "7d4747aad9fed36ce371ed8b4b92d525",
  parts: ["1ptc3c3dekp8z.39", "1rckfctl25q39.796", "265wc5mwalsij.406", "2d2hqfyzkbh2h.2334", "2oktolah49js1.46", "2zejt8zicg4pe.796", "31wp2ux89gwuj.406", "3scc0t5dqkwjf.631", "8z3z2xz06bjx.70", "n8mm91tfn0pe.2199", "tspprtxlepbo.436"],
  undone: "c174231e435b4aa24c70028ea1616986",
  swiped: "4802fc709b48e687cb7d79d6b7135509",
  staged: "c54c6f1766658aae5684a71e92e7a0c5",
};

describe("a chat of one reality", () => {
  test("folds to what the release branch folds it to: at its head, in its snapshot parts, after an undo, a swipe of an earlier reply and with a change staged", async () => {
    const { ts, ...now } = await oneReality();
    try {
      expect(now).toEqual(RELEASE);
      const held = (await ts.s.headState("c")).state;
      expect(Object.keys(held)).not.toContain("others");
      expect(Object.keys(held)).not.toContain("reality");
    } finally {
      await ts.close();
    }
  });

  test("the store schema stays at version 24 and cold / other-build reopens fold the same state", async () => {
    const { ts, swiped } = await oneReality();
    try {
      expect(await migrateStore(ts.store.db)).toBe(24);
      expect(hashJson((await reopened(ts).user(USER).headState("c")).state)).toBe(swiped);
      expect(hashJson((await reopened(ts, "other-build").user(USER).headState("c")).state)).toBe(swiped);
      expect((await reopened(ts).user(USER).changes((await ts.s.line("c"))[0]?.turn ?? "")).every((c) => c.reality === FIRST_REALITY)).toBe(true);
    } finally {
      await ts.close();
    }
  });
});

describe("realities", () => {
  test("one opened from a stored world starts as a chat of that world starts, beside the scene's, with an id of the store's making", async () => {
    const ts = await withMirror();
    try {
      const t1 = await play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
      const t2 = await play(ts.s, "c", "m2", "A door opens.", 2, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      const opened = (await ts.s.changes(t2.id))[0];
      expect(opened?.applied).toBe(true);
      expect(opened?.value).toMatchObject({ id: "r2", name: "Through the door" });
      const state = (await ts.s.headState("c")).state;
      const mirror = ts.worlds.get(ts.mirror.revision) as WorldDoc;
      const q = ts.s.projections;
      expect(await q.isCurrent("c", t2.node, "r2")).toBe(true);
      expect(await q.getEntity("c", POV, { reality: "r2" })).toBeNull();
      expect((await q.getEntity("c", POV, { reality: FIRST_REALITY }))?.doc).toEqual(state.world.entities[POV]!);
      expect((await q.getEntity("c", "bram", { reality: "r2" }))?.doc).toEqual(slice(state, "r2").world.entities.bram!);
      expect(hashJson(slice(state, "r2").world)).toBe(hashJson(initialState(mirror, ts.mirror.revision, registry())));
      expect(realitiesOf(state).map((r) => [r.id, r.name, r.world.id, r.scene])).toEqual([
        [FIRST_REALITY, "The Hollow Vale", "world-thornbury", true],
        ["r2", "Through the door", "world-mirror", false],
      ]);
      expect(state.others?.r2?.reality.opened).toEqual({ turn: t2.id });
      // The scene's reality is where it was, with the turn before's clock.
      expect(state.world.clock).toBe((await ts.s.stateAt(t1.id)).state.world.clock);
      // A second chat's reality gets an id no chat of the user's has.
      await ts.s.createChat({ id: "d", revision: ts.revision });
      const d1 = await play(ts.s, "d", "n1", "Elsewhere.", 1, [gm(STORE_OPS.realityOpen, { name: "Another door", world: ts.mirror })]);
      expect((await ts.s.changes(d1.id))[0]?.value).toMatchObject({ id: "r3" });
    } finally {
      await ts.close();
    }
  });

  test("one opened from another at a turn is that reality as it stood then, read again after a restart and from nothing", async () => {
    const ts = await withMirror();
    try {
      const t1 = await play(ts.s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
      await play(ts.s, "c", "m2", "Down to the cellar.", 2, engine(goTo(POV, "cellar"), tick(30)));
      const t3 = await play(ts.s, "c", "m3", "A memory.", 3, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } })]);
      const value = (await ts.s.changes(t3.id))[0]?.value;
      const id = isRecord(value) ? String(value.id) : "";
      const state = (await ts.s.headState("c")).state;
      expect(slice(state, id).world.entities[POV]?.fields.place).toBe("market_square");
      expect(slice(state, id).world.clock).toBe((await ts.s.stateAt(t1.id)).state.world.clock);
      expect(state.world.entities[POV]?.fields.place).toBe("cellar");
      expect(state.others?.[id]?.reality).toMatchObject({ name: "As it was", world: { id: "world-thornbury" }, opened: { turn: t3.id, from: { reality: FIRST_REALITY, turn: t1.id } } });
      const kept = await ts.store.db.all<{ node: string }>("SELECT node FROM snapshot WHERE kind = 'reality'");
      expect(kept.map((r) => r.node)).toEqual([`change:${(await ts.s.changes(t3.id))[0]?.id}`]);
      const warm = hashJson(state);
      expect(hashJson((await reopened(ts).user(USER).headState("c")).state)).toBe(warm);
      expect(hashJson((await reopened(ts, "other-build").user(USER).headState("c")).state)).toBe(warm);
      // A turn not on the line is refused.
      const loose = await ts.s.beginTurn({ chat: "c", kind: "normal" });
      await expect((async () => await ts.s.addChanges(loose.id, [gm(STORE_OPS.realityOpen, { name: "Nowhere", from: { reality: FIRST_REALITY, turn: "no-such-turn" } })]))()).rejects.toThrow(/not on the line/);
    } finally {
      await ts.close();
    }
  });

  test("travel there and back: what was carried goes and comes back, what stayed stayed, and a thing found there comes too", async () => {
    const ts = await withMirror();
    try {
      await play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      // She goes with her satchel (and the knife in it); her purse and cloak stay behind with her.
      await play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "market_square", carry: ["satchel"] })]);
      let state = (await ts.s.headState("c")).state;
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
      await play(ts.s, "c", "m3", "A gem in the gutter.", 3, inR("r2", engine(make("gem", "Gem", POV), tick(20))));
      await play(ts.s, "c", "m4", "She steps back.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar" })]);
      state = (await ts.s.headState("c")).state;
      const back = state.world;
      expect(back.entities[POV]?.fields.place).toBe("cellar");
      for (const id of [POV, "satchel", "knife", "gem"]) expect(back.entities[id]?.fields[AWAY_FIELD]).toBeUndefined();
      expect(carried(back, POV)).toEqual(["acct_wren", "cloak", "gem", "knife", "purse", "satchel"]);
      expect(isGone(back, POV)).toBe(false);
      // Each reality kept its own clock: the twenty minutes passed there alone.
      expect(slice(state, "r2").world.clock - back.clock).toBe(20);
      const left = slice(state, "r2").world;
      for (const id of [POV, "satchel", "knife", "gem"]) expect(left.entities[id]?.fields[AWAY_FIELD]).toBe(FIRST_REALITY);
    } finally {
      await ts.close();
    }
  });

  test("one who comes back is as they are now; a field home does not define stays behind, readable; and out again they go as they are", async () => {
    const ts = await withMirror();
    try {
      const set = (field: string, value: number) => ({ type: "set" as const, entity: POV, field, value });
      await play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      await play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "market_square" })]);
      await play(ts.s, "c", "m3", "She is changed there.", 3, inR("r2", engine(set("wits", 5), set("glow", 3))));
      await play(ts.s, "c", "m4", "She steps back.", 4, [gm(STORE_OPS.travel, { who: POV, from: "r2", to: FIRST_REALITY, at: "cellar" })]);
      let state = (await ts.s.headState("c")).state;
      expect(state.world.entities[POV]?.fields.wits).toBe(5);
      expect(state.world.entities[POV]?.fields.glow).toBeUndefined();
      expect(slice(state, "r2").world.entities[POV]?.fields).toMatchObject({ glow: 3, [AWAY_FIELD]: FIRST_REALITY });
      // At home she changes again, and goes out once more: there she is as she is now, her glow as she left it.
      await play(ts.s, "c", "m5", "Home a while.", 5, engine(set("wits", 7)));
      await play(ts.s, "c", "m6", "Out again.", 6, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "far_road" })]);
      state = (await ts.s.headState("c")).state;
      const there = slice(state, "r2").world.entities[POV];
      expect(there?.fields).toMatchObject({ wits: 7, glow: 3, place: "far_road" });
      expect(there?.fields[AWAY_FIELD]).toBeUndefined();
      expect(carried(slice(state, "r2").world, POV)).toEqual(["acct_wren", "cloak", "knife", "purse", "satchel"]);
      expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBe("r2");
    } finally {
      await ts.close();
    }
  });

  test("travel to a world that lacks a traveller's kind does not apply, and names the kinds", async () => {
    const ts = await withMirror();
    try {
      await play(ts.s, "c", "m1", "A bleak door.", 1, [gm(STORE_OPS.realityOpen, { name: "Bleak", world: ts.barren })]);
      const t2 = await play(ts.s, "c", "m2", "She tries it.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "cellar" })]);
      const c = (await ts.s.changes(t2.id))[0];
      expect(c?.applied).toBe(false);
      expect(c?.reports).toEqual([{ code: "missing_kinds", values: { kinds: ["character"], reality: "r2" } }]);
      expect((await ts.s.headState("c")).state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
    } finally {
      await ts.close();
    }
  });

  test("the scene moves: the other reality is at the top, the first beside it, and a change naming none is the scene's", async () => {
    const ts = await withMirror({ snapshotEvery: 1 });
    try {
      await play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      const clock = (await ts.s.headState("c")).state.world.clock;
      await play(ts.s, "c", "m2", "The scene goes with her.", 2, [gm(STORE_OPS.realityScene, { id: "r2" })]);
      const t3 = await play(ts.s, "c", "m3", "An hour there.", 3, engine(tick(60)));
      expect((await ts.s.changes(t3.id))[0]?.reality).toBe("r2");
      const state = (await ts.s.headState("c")).state;
      expect(state.reality?.id).toBe("r2");
      expect(state.world.entities[POV]).toBeUndefined();
      expect(state.others?.[FIRST_REALITY]?.world.entities[POV]?.fields.place).toBe("common_room");
      expect(state.others?.[FIRST_REALITY]?.world.clock).toBe(clock);
      expect(realitiesOf(state).map((r) => [r.id, r.scene])).toEqual([
        ["r2", true],
        [FIRST_REALITY, false],
      ]);
      // The world state names the scene's reality where there is more than one.
      const t4 = await ts.s.beginTurn({ chat: "c", kind: "normal" });
      expect((await worldState(ts.s, { chat: "c", turn: t4.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 })).reality).toEqual({ id: "r2", name: "Through the door", world: { id: "world-mirror", name: "The Mirror Vale", revision: ts.mirror.revision } });
      // Snapshots keep every reality: cold, and from nothing, the same state.
      const warm = hashJson(state);
      expect(hashJson((await reopened(ts).user(USER).headState("c")).state)).toBe(warm);
      expect(hashJson((await reopened(ts, "other-build").user(USER).headState("c")).state)).toBe(warm);
    } finally {
      await ts.close();
    }
  });

  test("a swipe of the travel's turn takes the act back", async () => {
    const ts = await withMirror();
    try {
      const t1 = await play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      await play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "cellar", scene: true })]);
      const chat = (second: [string, string, number]) => shown(["u1", "go"], ["m1", "A door opens.", 1], ["u2", "step"], second);
      await ts.s.sync("c", chat(["m2", "She steps through.", 2]));
      expect((await ts.s.headState("c")).state.reality?.id).toBe("r2");
      const stay = await ts.s.beginTurn({ chat: "c", kind: "swipe", on: t1.node });
      await ts.s.addChanges(stay.id, engine(tick(5)));
      await ts.s.tieTurn(stay.id, { message: "m2", hash: "h-stay", date: 22 });
      await ts.s.sync("c", chat(["m2", "", 22]).map((m) => (m.id === "m2" ? { ...m, hash: "h-stay" } : m)));
      const state = (await ts.s.headState("c")).state;
      expect(state.reality?.id).toBe(FIRST_REALITY);
      expect(state.world.entities[POV]?.fields[AWAY_FIELD]).toBeUndefined();
      expect(slice(state, "r2").world.entities[POV]).toBeUndefined();
    } finally {
      await ts.close();
    }
  });

  test("a rebased turn's change of a reality its new line never opened is listed, never applied elsewhere", async () => {
    const ts = await withMirror();
    try {
      const t1 = await play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
      await play(ts.s, "c", "m2", "A door opens.", 2, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      const t3 = await play(ts.s, "c", "m3", "Bram, there, goes out.", 3, inR("r2", engine(goTo("bram", "market_square"))));
      // The other swipe of the second reply opens a reality of its own, which is another.
      const other = await ts.s.beginTurn({ chat: "c", kind: "swipe", on: t1.node });
      await ts.s.addChanges(other.id, [gm(STORE_OPS.realityOpen, { name: "Another door", world: ts.mirror })]);
      await ts.s.tieTurn(other.id, { message: "m2", hash: "h-other", date: 22 });
      const chat = (second: [string, string, number]) => shown(["u1", "go"], ["m1", "Rain.", 1], ["u2", "door"], second, ["u3", "out"], ["m3", "Bram, there, goes out.", 3]);
      await ts.s.sync("c", chat(["m2", "A door opens.", 2]));
      const flipped = await ts.s.sync("c", chat(["m2", "", 22]).map((m) => (m.id === "m2" ? { ...m, hash: "h-other" } : m)));
      expect(flipped.rebased?.turns).toEqual([t3.id]);
      expect(flipped.notApplied.map((n) => [n.turn, n.op, n.reports])).toEqual([[t3.id, "set", [{ code: "unknown_reality", values: { reality: "r2" } }]]]);
      const state = (await ts.s.headState("c")).state;
      expect(Object.keys(state.others ?? {})).toEqual(["r3"]);
      expect(state.world.entities.bram?.fields.place).toBe("common_room");
      expect(slice(state, "r3").world.entities.bram?.fields.place).toBe("common_room");
    } finally {
      await ts.close();
    }
  });

  test("an Undo of a change in another reality is recorded in that reality and puts it back there", async () => {
    const ts = await withMirror();
    try {
      await play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      const t2 = await play(ts.s, "c", "m2", "Bram, there, goes out.", 2, inR("r2", engine(goTo("bram", "market_square"))));
      const { changes } = await ts.s.undo((await ts.s.changes(t2.id))[0]?.id ?? 0);
      expect(changes.map((c) => [c.op, c.reality, c.applied])).toEqual([["set", "r2", true]]);
      const state = (await ts.s.headState("c")).state;
      expect(slice(state, "r2").world.entities.bram?.fields.place).toBe("common_room");
      expect(state.world.entities.bram?.fields.place).toBe("common_room");
    } finally {
      await ts.close();
    }
  });

  test("one opened from another at a turn folds the same through offloadFold, which receives the reality kept with its change", async () => {
    const offloads: OffloadFoldInput[] = [];
    const ts = await withMirror({
      workerFoldAt: 3,
      snapshotEvery: 1000,
      turnStatesKept: 0,
      offloadFold: async (input) => {
        offloads.push(input);
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      },
    });
    try {
      await ts.s.putWorld(ts.revision, ts.world);
      const t1 = await play(ts.s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
      await play(ts.s, "c", "m2", "Down to the cellar.", 2, engine(goTo(POV, "cellar"), tick(30)));
      await play(ts.s, "c", "m3", "A memory.", 3, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } })]);
      await play(ts.s, "c", "m4", "It lingers.", 4, inR("r2", engine(tick(5))));
      const warm = hashJson((await ts.s.headState("c")).state);
      ts.store.dropCaches();
      offloads.length = 0;
      const far = await ts.s.headState("c");
      expect(offloads.length).toBeGreaterThan(0);
      expect(hashJson(far.state)).toBe(warm);
      expect(slice(far.state, "r2").world.entities[POV]?.fields.place).toBe("market_square");
    } finally {
      await ts.close();
    }
  });

  test("an import forgotten and made again keeps a reality his own change opened from another, under the change's new id", async () => {
    const ts = await withMirror();
    try {
      const importTurn = async (message: string, date: number) => {
        const t = await ts.s.beginTurn({ chat: "c", kind: "normal", imported: true });
        await ts.s.tieTurn(t.id, { message, hash: hashOf(message), date });
        await ts.s.addChanges(t.id, engine(goTo(POV, message === "m1" ? "market_square" : "cellar")).map((c) => ({ ...c, by: "import", source: "import" as const })));
        return t;
      };
      const t1 = await importTurn("m1", 1);
      await importTurn("m2", 2);
      await ts.s.addOwnerChanges("c", [{ ...gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } }), by: "player", source: "player" }]);
      const before = (await ts.s.headState("c")).state;
      expect(slice(before, "r2").world.entities[POV]?.fields.place).toBe("market_square");
      const { kept } = await ts.s.forgetImport("c");
      expect(kept.map((k) => k.opened !== undefined)).toEqual([true]);
      await ts.s.createChat({ id: "c", revision: ts.revision });
      await importTurn("m1", 1);
      await importTurn("m2", 2);
      expect((await ts.s.restoreOwn(kept)).placed).toBe(1);
      const mine = (await ts.s.ownerChanges("c"))[0];
      const rows = await ts.store.db.all<{ node: string }>("SELECT node FROM snapshot WHERE kind = 'reality'");
      expect(rows.map((r) => r.node)).toEqual([`change:${mine?.id}`]);
      // Folded from nothing, the reality opens from what was kept with it.
      const after = (await reopened(ts, "other-build").user(USER).headState("c")).state;
      expect(slice(after, "r2").world.entities[POV]?.fields.place).toBe("market_square");
      expect(after.world.entities[POV]?.fields.place).toBe("cellar");
    } finally {
      await ts.close();
    }
  });

  test("a snapshot's parts keep every reality, and read back to the same state", async () => {
    const ts = await withMirror();
    try {
      await play(ts.s, "c", "m1", "A door opens.", 1, [gm(STORE_OPS.realityOpen, { name: "Through the door", world: ts.mirror })]);
      await play(ts.s, "c", "m2", "She steps through.", 2, [gm(STORE_OPS.travel, { who: POV, from: FIRST_REALITY, to: "r2", at: "cellar" }), gm(STORE_OPS.note, { at: "world", text: "a note there" }, "r2")]);
      const state = (await ts.s.headState("c")).state;
      expect(state.others?.r2?.notes.world?.text).toBe("a note there");
      const rows = snapshotRows({ state, notApplied: [], rebased: [] });
      const bodies = new Map(rows.parts);
      const keys = Object.keys((JSON.parse(rows.manifest) as { parts: Record<string, string> }).parts);
      expect(keys).toContain("r:r2/w");
      expect(keys).toContain("r:r2/s");
      expect(hashJson(readSnapshot(rows.manifest, () => bodies).state)).toBe(hashJson(state));
    } finally {
      await ts.close();
    }
  });
});
