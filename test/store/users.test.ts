// Two users over one database (plan §4.4, Appendix B: every table carries the user). With chats and
// messages of the same ids, neither sees, folds or changes the other's rows through any call of the
// store's API: a call given the other's id refuses it as it would an id that is not there.

import { describe, expect, test } from "bun:test";
import type { WorldState } from "../../src/engine/state";
import { hashJson } from "../../src/shared/hash";
import { STORE_TABLES } from "../../src/store/schema";
import type { SessionRow, Store, UserStore } from "../../src/store/store";
import { StoreInputError, type TurnRow } from "../../src/store/types";
import { engine, goTo, hashOf, play, POV, shown, testStore, tick } from "./fixtures";

interface Played {
  t1: TurnRow;
  t2: TurnRow;
  t3: TurnRow;
  /** A turn begun and not tied, with a staged change. */
  open: TurnRow;
  session: SessionRow;
}

/** A chat "c" of three replies m1 to m3 (the second moving Wren to `place`), and an imported chat "imp". */
async function playAs(s: UserStore, revision: string, place: string): Promise<Played> {
  await s.createChat({ id: "c", revision });
  const t1 = await play(s, "c", "m1", "Morning.", 1, engine(tick(10)));
  const t2 = await play(s, "c", "m2", "Off she goes.", 2, engine(goTo(POV, place)));
  const t3 = await play(s, "c", "m3", "Evening.", 3, engine(tick(60)));
  const open = await s.beginTurn({ chat: "c", kind: "normal" });
  await s.addChanges(open.id, engine(tick(5)));
  const session = await s.openSession({ chat: "c", scene: "evening", turn: t3.id });
  await s.createChat({ id: "imp", revision });
  const imported = await s.beginTurn({ chat: "imp", kind: "normal", imported: true });
  await s.tieTurn(imported.id, { message: "i1", hash: hashOf("Imported."), date: 1 });
  await s.addChanges(imported.id, engine(tick(1)).map((c) => ({ ...c, by: "import", source: "import" as const })));
  return { t1, t2, t3, open, session };
}

/** Every row of `user`'s, table by table, as stored. */
const rowsOf = async (store: Store, user: string): Promise<string> => {
  const out: unknown[] = [];
  for (const table of STORE_TABLES) {
    const rows = await store.db.all(`SELECT * FROM ${table} WHERE "user" = ?`, [user]);
    out.push(rows.map((r) => JSON.stringify(r)).sort());
  }
  return JSON.stringify(out);
};

const placeOf = async (s: UserStore, chat: string): Promise<unknown> => (await s.headState(chat)).state.world.entities[POV]?.fields.place;

async function exercise(store: Store, me: UserStore, mine: Played, theirs: Played): Promise<void> {
  expect(await me.turn(theirs.t2.id)).toBeNull();
  expect(await me.changes(theirs.t2.id)).toEqual([]);
  expect(await me.session(theirs.session.id)).toBeNull();
  expect((await me.swipes("c", "m2")).map((t) => t.id)).toEqual([mine.t2.id]);
  expect((await me.path("c")).flatMap((e) => (e.turn === null ? [] : [e.turn]))).toEqual([mine.t1.id, mine.t2.id, mine.t3.id]);
  expect((await me.sessions("c")).map((x) => x.id)).toEqual([mine.session.id]);
  expect(await me.isPlayed("c")).toBe(true);
  expect(await me.isPlayed("imp")).toBe(false);
  (await me.view("c")).query(POV, "full");
  (await me.viewAt(mine.t2.id)).query(POV, "full");
  const world: WorldState = structuredClone((await me.stateAt(mine.t3.id)).state.world);
  const refused: [string, () => Promise<unknown>][] = [
    ["stateAt", () => me.stateAt(theirs.t2.id)],
    ["viewAt", () => me.viewAt(theirs.t2.id)],
    ["addChanges", () => me.addChanges(theirs.t2.id, engine(tick(1)))],
    ["tieTurn", () => me.tieTurn(theirs.open.id, { message: "m4", hash: hashOf("Night."), date: 4 })],
    ["dropTurn", () => me.dropTurn(theirs.open.id)],
    ["dropStaged", () => me.dropStaged(theirs.open.id)],
    ["updateTurn", () => me.updateTurn(theirs.t3.id, { intent: "theirs" })],
    ["setBase", () => me.setBase(theirs.t3.id, world)],
    ["extendPath from their node", () => me.extendPath(theirs.t1.node, mine.t2.id)],
    ["extendPath with their turn", () => me.extendPath(null, theirs.t2.id)],
    ["beginTurn on their node", () => me.beginTurn({ chat: "c", kind: "normal", on: theirs.t3.node })],
    ["openSession by their turn", () => me.openSession({ chat: "c", scene: "theirs", turn: theirs.t1.id })],
    ["closeSession of theirs", () => me.closeSession(theirs.session.id, mine.t3.id)],
  ];
  for (const [name, call] of refused) {
    let error: unknown = null;
    try {
      await call();
    } catch (caught) {
      error = caught;
    }
    expect([name, error instanceof StoreInputError]).toEqual([name, true]);
  }
  const edit = await me.sync("c", shown(["m1", "Morning.", 1], ["m2", "Off she goes, quickly.", 2], ["m3", "Evening.", 3]));
  expect(edit.edited.map((e) => e.turn)).toEqual([mine.t2.id]);
  const max = async (): Promise<number | null> => (await store.db.get<{ n: number | null }>('SELECT max(id) AS n FROM change WHERE "user" = ?', [me.id]))?.n ?? null;
  const newest = await max();
  await me.setBase(mine.t3.id, world);
  expect((await store.db.get<{ upto: number }>('SELECT upto FROM snapshot WHERE "user" = ? AND node = ? AND kind = \'base\'', [me.id, mine.t3.node]))?.upto).toBe(newest ?? 0);
  await me.addChanges(mine.t3.id, engine(goTo(POV, "common_room")));
  expect(await placeOf(me, "c")).toBe("common_room");
  await me.updateTurn(mine.t3.id, { intent: "mine" });
  await me.closeSession(mine.session.id, mine.t3.id);
  await me.openSession({ chat: "c", scene: "night", turn: mine.t3.id });
  await me.branchChat({ id: "b", from: "c", map: { m1: "b1", m2: "b2", m3: "b3" } });
  await me.sync("b", shown(["b1", "Morning.", 1], ["b2", "Off she goes, quickly.", 2], ["b3", "Evening.", 3]));
  expect(await placeOf(me, "b")).toBe("common_room");
  const step = await me.beginTurn({ chat: "b", kind: "normal" });
  expect(await me.extendPath(mine.t2.node, step.id)).not.toBe(step.node);
  await me.dropTurn(step.id);
  expect(await me.forgetImport("imp")).toEqual({ removed: ["imp"], played: [], kept: [] });
}

describe("two users over one database", () => {
  test("with chats and messages of the same ids, neither sees, folds or changes the other's rows through any call", async () => {
    const { store, revision } = await testStore({ snapshotEvery: 2 });
    const ann = store.user("ann");
    const bob = store.user("bob");
    const a = await playAs(ann, revision, "cellar");
    const b = await playAs(bob, revision, "far_road");
    expect([await placeOf(ann, "c"), await placeOf(bob, "c")]).toEqual(["cellar", "far_road"]);
    for (const [me, mine, other, theirs] of [
      [ann, a, bob, b],
      [bob, b, ann, a],
    ] as const) {
      const rows = await rowsOf(store, other.id);
      const state = hashJson((await other.headState("c")).state);
      await exercise(store, me, mine, theirs);
      expect(await rowsOf(store, other.id)).toBe(rows);
      expect(hashJson((await other.headState("c")).state)).toBe(state);
    }
    const bobs = await rowsOf(store, "bob");
    expect(await ann.dropStaged(a.open.id)).toBe(1);
    await ann.deleteChat("b");
    await ann.deleteChat("c");
    expect(await ann.chat("c")).toBeNull();
    expect(await rowsOf(store, "bob")).toBe(bobs);
    expect(await placeOf(bob, "c")).toBe("common_room");
    expect((await bob.swipes("c", "m2")).map((t) => t.id)).toEqual([b.t2.id]);
  });
});
