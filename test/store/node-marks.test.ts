// What names a turn's state (`foldKey`) and what the store holds for it, as writes come: a write of one turn's changes or starting
// state renews the marks of that turn's nodes and every node after them, and of no node before; any other write that changes folds
// renews every node's; a write the database takes back leaves no key or held state naming what it wrote; a store opened again keeps
// what its first write did not change; and what `offloadFold` folds is held here under the node's mark. Each key is checked against
// the state read afresh, so a key kept past a change it should have followed shows as a state that differs.

import { describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import { foldSteps } from "../../src/store/fold";
import { openStore, type UserStore } from "../../src/store/store";
import { JoinedTurnError, StoreInputError, type SeenMessage, type TurnRow } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { engine, goTo, hashOf, inventedWorld, make, play, POV, registry, shown, testStore, tick, USER, type TestStore } from "./fixtures";

/** Every turn's key and state as read now, by turn. */
async function readings(s: UserStore, turns: readonly TurnRow[]): Promise<Map<string, { key: string; state: unknown }>> {
  const out = new Map<string, { key: string; state: unknown }>();
  for (const t of turns) out.set(t.id, { key: await s.foldKey(t.id), state: await s.stateAt(t.id) });
  return out;
}

/** Which turns' keys moved from `before` to `after`. */
function moved(before: Map<string, { key: string }>, after: Map<string, { key: string }>): string[] {
  return [...after].filter(([id, r]) => before.get(id)?.key !== r.key).map(([id]) => id);
}

/** Each turn's state as a store with nothing held folds it: the same, part for part, as `s` gives it. */
async function sameAsAfresh(s: UserStore, db: Parameters<typeof openStore>[0]["db"], turns: readonly TurnRow[], worlds: (r: string) => unknown): Promise<void> {
  const fresh = openStore({ areas: [STORY_STORE_AREA], db, registry: registry(), worlds: worlds as never }).user(USER);
  for (const t of turns) {
    expect(JSON.parse(JSON.stringify((await s.stateAt(t.id)).state))).toEqual(JSON.parse(JSON.stringify((await fresh.stateAt(t.id)).state)));
  }
}

/** The chat's own reading of its head, as a store with nothing held reads it: the same as `s` gives it. */
async function headAsAfresh(s: UserStore, db: Parameters<typeof openStore>[0]["db"], worlds: (r: string) => unknown): Promise<void> {
  const fresh = openStore({ areas: [STORY_STORE_AREA], db, registry: registry(), worlds: worlds as never }).user(USER);
  expect(JSON.parse(JSON.stringify((await s.headState("c")).state))).toEqual(JSON.parse(JSON.stringify((await fresh.headState("c")).state)));
}

async function fourTurns(): Promise<TestStore & { turns: TurnRow[] }> {
  let at = 0;
  const ts = await testStore({ now: () => ++at });
  await ts.s.createChat({ id: "c", revision: ts.revision });
  const turns = [
    await play(ts.s, "c", "m1", "Morning.", 1, engine(tick(10))),
    await play(ts.s, "c", "m2", "To the cellar.", 2, engine(goTo(POV, "cellar"))),
    await play(ts.s, "c", "m3", "A lamp.", 3, engine(make("lamp", "Lamp", POV))),
    await play(ts.s, "c", "m4", "Later.", 4, engine(tick(5))),
  ];
  return { ...ts, turns };
}

describe("node marks", () => {
  test("a new turn renews no earlier turn's key, and the earlier states held are the same objects; its own key moves with each change it records", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      const before = await readings(s, turns);
      const next = await s.beginTurn({ chat: "c", kind: "normal" });
      const begun = await s.foldKey(next.id);
      expect((await s.stateAt(next.id)).state.world.clock).toBe((await s.stateAt(turns[3]!.id)).state.world.clock);
      await s.addChanges(next.id, engine(tick(60)));
      const recorded = await s.foldKey(next.id);
      expect(recorded).not.toBe(begun);
      await s.tieTurn(next.id, { message: "m5", hash: "hash-m5", date: 5 });
      expect(await s.foldKey(next.id)).toBe(recorded);
      const after = await readings(s, turns);
      expect(moved(before, after)).toEqual([]);
      for (const t of turns.slice(-2)) expect(after.get(t.id)?.state).toBe(before.get(t.id)?.state);
      expect((await s.stateAt(next.id)).state.world.clock).toBe((await s.stateAt(turns[3]!.id)).state.world.clock + 60);
      await sameAsAfresh(s, store.db, [...turns, next], (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("changes added to an earlier turn renew its key and every later one's, none before it, and each state read after holds them", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      const [t1, t2, t3, t4] = turns as [TurnRow, TurnRow, TurnRow, TurnRow];
      const before = await readings(s, turns);
      await s.addChanges(t2.id, engine(make("coin", "Coin", POV)));
      const after = await readings(s, turns);
      expect(moved(before, after)).toEqual([t2.id, t3.id, t4.id]);
      expect(after.get(t1.id)?.state).toBe(before.get(t1.id)?.state);
      for (const t of [t2, t3, t4]) expect((await s.stateAt(t.id)).state.world.entities.coin).toBeDefined();
      expect((await s.stateAt(t1.id)).state.world.entities.coin).toBeUndefined();
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("taking back a turn's changes and setting a turn's starting state renew that turn's key and every later one's only", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      const [t1, t2, t3, t4] = turns as [TurnRow, TurnRow, TurnRow, TurnRow];
      let before = await readings(s, turns);
      expect(await s.takeBack(t3.id, -1)).toBe(1);
      let after = await readings(s, turns);
      expect(moved(before, after)).toEqual([t3.id, t4.id]);
      expect((await s.stateAt(t4.id)).state.world.entities.lamp).toBeUndefined();
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
      before = after;
      const start = (await s.stateAt(t2.id)).state.world;
      await s.setBase(t2.id, { ...start, clock: start.clock + 1000 });
      after = await readings(s, turns);
      expect(moved(before, after)).toEqual([t2.id, t3.id, t4.id]);
      expect(after.get(t1.id)?.state).toBe(before.get(t1.id)?.state);
      expect((await s.stateAt(t4.id)).state.world.clock).toBe(start.clock + 1000 + 5);
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("a staged change taken back from an open turn renews only that turn's key", async () => {
    const ts = await fourTurns();
    try {
      const { s, turns } = ts;
      const open = await s.beginTurn({ chat: "c", kind: "normal" });
      await s.addChanges(open.id, engine(make("rope", "Rope", POV)));
      const all = [...turns, open];
      const before = await readings(s, all);
      expect(await s.dropStaged(open.id)).toBe(1);
      const after = await readings(s, all);
      expect(moved(before, after)).toEqual([open.id]);
      expect((await s.stateAt(open.id)).state.world.entities.rope).toBeUndefined();
    } finally {
      await ts.close();
    }
  });

  test("a change of his own and an Undo renew no turn's key: the head's own reading has them, and every turn begun after them", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      let before = await readings(s, turns);
      await s.addOwnerChanges("c", engine(goTo(POV, "market")));
      let after = await readings(s, turns);
      expect(moved(before, after)).toEqual([]);
      expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("market");
      before = after;
      const lamp = (await s.changes((turns[2] as TurnRow).id))[0]!.id;
      await s.undo(lamp);
      after = await readings(s, turns);
      expect(moved(before, after)).toEqual([]);
      expect((await s.headState("c")).state.world.entities.lamp?.fields.gone).toBe(true);
      const next = await play(s, "c", "m5", "Night.", 5, engine(tick(60)));
      expect((await s.stateAt(next.id)).state.world.entities[POV]?.fields.place).toBe("market");
      await sameAsAfresh(s, store.db, [...turns, next], (r) => worlds.get(r));
      await headAsAfresh(s, store.db, (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("a change of his own where a turn was begun at its moment or after (a clock set back) renews every turn's key", async () => {
    let at = 1000;
    const ts = await testStore({ now: () => at++ });
    try {
      const { s, store, revision, worlds } = ts;
      await s.createChat({ id: "c", revision });
      const turns = [
        await play(s, "c", "m1", "Morning.", 1, engine(tick(10))),
        await play(s, "c", "m2", "To the cellar.", 2, engine(goTo(POV, "cellar"))),
      ];
      const before = await readings(s, turns);
      at = 10;
      await s.addOwnerChanges("c", engine(goTo(POV, "market")));
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
      await headAsAfresh(s, store.db, (r) => worlds.get(r));
      expect(moved(before, await readings(s, turns))).toEqual(turns.map((t) => t.id));
    } finally {
      await ts.close();
    }
  });

  test("a job's end renews no turn's key where no turn was begun since: the next turn begun has its change, and every state is a fresh store's", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      await s.addChanges((turns[1] as TurnRow).id, engine(make("note", "Note", POV)).map((c) => ({ ...c, job: "job-1" })));
      const before = await readings(s, turns);
      await s.endJob("job-1");
      expect(moved(before, await readings(s, turns))).toEqual([]);
      for (const t of turns) expect((await s.stateAt(t.id)).state.world.entities.note).toBeUndefined();
      const next = await play(s, "c", "m5", "Night.", 5, engine(tick(60)));
      expect((await s.stateAt(next.id)).state.world.entities.note).toBeDefined();
      await sameAsAfresh(s, store.db, [...turns, next], (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("a job's end where a turn was begun at its moment or after (a clock set back) renews every turn's key", async () => {
    let at = 1000;
    const ts = await testStore({ now: () => at++ });
    try {
      const { s, store, revision, worlds } = ts;
      await s.createChat({ id: "c", revision });
      const turns = [
        await play(s, "c", "m1", "Morning.", 1, engine(tick(10))),
        await play(s, "c", "m2", "To the cellar.", 2, engine(goTo(POV, "cellar"))),
      ];
      await s.addChanges((turns[0] as TurnRow).id, engine(make("note", "Note", POV)).map((c) => ({ ...c, job: "job-1" })));
      const before = await readings(s, turns);
      at = 10;
      await s.endJob("job-1");
      expect((await s.stateAt((turns[1] as TurnRow).id)).state.world.entities.note).toBeDefined();
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
      expect(moved(before, await readings(s, turns))).toEqual(turns.map((t) => t.id));
    } finally {
      await ts.close();
    }
  });

  test("a continue joined to its turn renews that turn's key and every later one's, none before it, and each state read after is a fresh store's", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      const [t1, t2] = turns as [TurnRow, TurnRow, TurnRow, TurnRow];
      const held = await s.beginTurn({ chat: "c", kind: "continue", on: (turns[3] as TurnRow).node });
      await s.addChanges(held.id, engine(make("rope", "Rope", POV)));
      await s.addChanges(held.id, engine(make("knot", "Knot", POV)).map((c) => ({ ...c, job: "job-2" })));
      const before = await readings(s, turns);
      await s.joinTurn(held.id, t2.id);
      expect(moved(before, await readings(s, turns))).toEqual(turns.slice(1).map((t) => t.id));
      expect(await s.foldKey(t1.id)).toBe(before.get(t1.id)?.key ?? "");
      for (const t of turns.slice(1)) expect((await s.stateAt(t.id)).state.world.entities.rope).toBeDefined();
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("a job's changes placed before a later turn, and his own changes placed among them: each turn's state and the head's are a fresh store's", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      await s.addChanges((turns[3] as TurnRow).id, engine(make("note", "Note", POV)).map((c) => ({ ...c, job: "job-1" })));
      await s.endJob("job-1");
      await s.addOwnerChanges("c", engine(goTo(POV, "market")));
      const t5 = await play(s, "c", "m5", "Night.", 5, engine(tick(60)));
      await s.addOwnerChanges("c", engine(make("map", "Folded map", POV)));
      const t6 = await play(s, "c", "m6", "Dawn.", 6, engine(tick(30)));
      const all = [...turns, t5, t6];
      const before = await readings(s, all);
      await s.addOwnerChanges("c", engine(goTo(POV, "cellar")));
      expect(moved(before, await readings(s, all))).toEqual([]);
      expect((await s.stateAt(t5.id)).state.world.entities.note).toBeDefined();
      expect((await s.stateAt(t5.id)).state.world.entities[POV]?.fields.place).toBe("market");
      expect((await s.stateAt(t5.id)).state.world.entities.map).toBeUndefined();
      expect((await s.stateAt(t6.id)).state.world.entities.map).toBeDefined();
      expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("cellar");
      await sameAsAfresh(s, store.db, all, (r) => worlds.get(r));
      await headAsAfresh(s, store.db, (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("a write the database takes back leaves no key or held state naming what it wrote", async () => {
    const ts = await fourTurns();
    try {
      const { s, store, turns, worlds } = ts;
      const [, t2, , t4] = turns as [TurnRow, TurnRow, TurnRow, TurnRow];
      const before = await readings(s, turns);
      await expect(
        store.withTx(async () => {
          await s.addChanges(t2.id, engine(make("ghost", "Ghost", POV)));
          expect((await s.stateAt(t4.id)).state.world.entities.ghost).toBeDefined();
          throw new Error("taken back");
        }),
      ).rejects.toThrow("taken back");
      const after = await readings(s, turns);
      for (const t of turns) expect((await s.stateAt(t.id)).state.world.entities.ghost).toBeUndefined();
      expect(after.get(t4.id)?.key).not.toBe(undefined);
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
      await s.addChanges(t4.id, engine(make("bell", "Bell", POV)));
      expect((await s.stateAt(t4.id)).state.world.entities.bell).toBeDefined();
      expect(moved(before, await readings(s, turns)).length).toBeGreaterThan(0);
      await sameAsAfresh(s, store.db, turns, (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("a store opened again on the database names the turns its first write does not reach as it did before it", async () => {
    const ts = await fourTurns();
    try {
      const { store, turns, worlds } = ts;
      const again = openStore({ areas: [STORY_STORE_AREA], db: store.db, registry: registry(), worlds: (r) => worlds.get(r) }).user(USER);
      const before = await readings(again, turns);
      const next = await play(again, "c", "m5", "Night.", 5, engine(tick(60)));
      expect(moved(before, await readings(again, turns))).toEqual([]);
      await sameAsAfresh(again, store.db, [...turns, next], (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });
});

describe("branches that share history", () => {
  async function forked(): Promise<TestStore & { t1: TurnRow; t2: TurnRow; t3: TurnRow }> {
    let at = 0;
    const ts = await testStore({ now: () => ++at });
    const { s, revision } = ts;
    await s.createChat({ id: "source", revision });
    const t1 = await play(s, "source", "m1", "Into the inn.", 1, engine(tick(15)));
    const t2 = await play(s, "source", "m2", "Down the stairs.", 2, engine(goTo(POV, "cellar")));
    const t3 = await play(s, "source", "m3", "A long rest.", 3, engine(tick(120)));
    await s.sync("source", shown(["u1", "in"], ["m1", "Into the inn.", 1], ["u2", "down"], ["m2", "Down the stairs.", 2], ["u3", "rest"], ["m3", "A long rest.", 3]));
    await s.branchChat({ id: "branch", from: "source", map: { u1: "b-u1", m1: "b-m1", u2: "b-u2", m2: "b-m2" } });
    return { ...ts, t1, t2, t3 };
  }

  test("a change landed on a shared turn renews a branch's turn made after it that now stands rebased off it", async () => {
    const ts = await forked();
    try {
      const { s, store, worlds, t2 } = ts;
      const u3 = await play(s, "branch", "b-m3", "Up to the roof.", 4, engine(make("rope", "Rope", POV)));
      await s.sync("branch", shown(["b-u1", "in"], ["b-m1", "Into the inn.", 1], ["b-u2", "down"], ["b-m2", "Down the stairs.", 2], ["b-u3", "up"], ["b-m3", "Up to the roof.", 4]));
      await s.sync("branch", shown(["b-u1", "in"], ["b-m1", "Into the inn.", 1], ["b-u3", "up"], ["b-m3", "Up to the roof.", 4]));
      expect((await s.path("branch")).some((e) => e.turn === t2.id)).toBe(false);
      const key = await s.foldKey(u3.id);
      expect((await s.stateAt(u3.id)).state.world.entities.coin).toBeUndefined();
      await s.addEarlier(t2.id, engine(make("coin", "Coin", POV)));
      expect(await s.foldKey(u3.id)).not.toBe(key);
      expect((await s.stateAt(u3.id)).state.world.entities.coin).toBeDefined();
      await sameAsAfresh(s, store.db, [u3, t2], (r) => worlds.get(r));
    } finally {
      await ts.close();
    }
  });

  test("a job of a shared turn that ends renews the branch's own reading, which holds a change of his", async () => {
    const ts = await forked();
    try {
      const { s, store, worlds, t2 } = ts;
      await s.addChanges(t2.id, engine(make("note", "Note", POV)).map((c) => ({ ...c, job: "job-1" })));
      await s.addOwnerChanges("branch", engine(goTo(POV, "market")));
      const lines: SeenMessage[] = [["b-u1", "in"], ["b-m1", "Into the inn."], ["b-u2", "down"], ["b-m2", "Down the stairs."]].map(([id, text], index) => ({ id: id as string, user: index % 2 === 0, index, swipe: 0, hash: hashOf(text as string) }));
      const ask = () => s.turnStart("branch", lines, { follows: "b-m2" });
      const before = await ask();
      expect(before.state.world.entities.note).toBeUndefined();
      await s.endJob("job-1");
      const after = await ask();
      expect(after.state.world.entities.note).toBeDefined();
      const fresh = openStore({ areas: [STORY_STORE_AREA], db: store.db, registry: registry(), worlds: (r) => worlds.get(r) }).user(USER);
      const afresh = await fresh.turnStart("branch", lines, { follows: "b-m2" });
      expect(JSON.parse(JSON.stringify(after.state))).toEqual(JSON.parse(JSON.stringify(afresh.state)));
    } finally {
      await ts.close();
    }
  });

  test("a change of his own on the source, at or before the moment a branch was made (a clock set back), renews the branch's reading of its head", async () => {
    let at = 0;
    const ts = await testStore({ now: () => ++at });
    try {
      const { s, store, revision, worlds } = ts;
      await s.createChat({ id: "source", revision });
      await play(s, "source", "m1", "Into the inn.", 1, engine(tick(15)));
      await s.sync("source", shown(["u1", "in"], ["m1", "Into the inn.", 1]));
      await s.branchChat({ id: "branch", from: "source", map: { u1: "b-u1", m1: "b-m1" } });
      const made = at;
      await s.addOwnerChanges("branch", engine(make("map", "Folded map", POV)));
      expect((await s.headState("branch")).state.world.entities[POV]?.fields.place).not.toBe("market");
      at = made - 1;
      await s.addOwnerChanges("source", engine(goTo(POV, "market")));
      const fresh = openStore({ areas: [STORY_STORE_AREA], db: store.db, registry: registry(), worlds: (r) => worlds.get(r) }).user(USER);
      expect((await fresh.headState("branch")).state.world.entities[POV]?.fields.place).toBe("market");
      expect(JSON.parse(JSON.stringify((await s.headState("branch")).state))).toEqual(JSON.parse(JSON.stringify((await fresh.headState("branch")).state)));
    } finally {
      await ts.close();
    }
  });

  test("his own change written again before a shared turn renews a branch's turn made after it, and the branch's reading of its head", async () => {
    const ts = await forked();
    try {
      const { s, store, worlds, t2 } = ts;
      const u3 = await play(s, "branch", "b-m3", "Up to the roof.", 4, engine(tick(5)));
      await s.sync("branch", shown(["b-u1", "in"], ["b-m1", "Into the inn.", 1], ["b-u2", "down"], ["b-m2", "Down the stairs.", 2], ["b-u3", "up"], ["b-m3", "Up to the roof.", 4]));
      expect((await s.stateAt(u3.id)).state.world.entities.coin).toBeUndefined();
      expect((await s.headState("branch")).state.world.entities.coin).toBeUndefined();
      const [coin] = engine(make("coin", "Coin", POV));
      if (coin === undefined) throw new Error("no change");
      const { placed } = await s.restoreOwn([{ chat: "source", lane: coin.lane, op: coin.op, value: coin.value, by: "player", handle: null, standing: null, precision: null, source: "player", cite: null, job: null, applied: true, reports: [], told: [], created: 0, at: 0, ended: null, before: { message: "m2", hash: hashOf("Down the stairs."), date: 2 } }]);
      expect(placed).toBe(1);
      expect((await s.stateAt(t2.id)).state.world.entities.coin).toBeDefined();
      expect((await s.stateAt(u3.id)).state.world.entities.coin).toBeDefined();
      await sameAsAfresh(s, store.db, [t2, u3], (r) => worlds.get(r));
      const fresh = openStore({ areas: [STORY_STORE_AREA], db: store.db, registry: registry(), worlds: (r) => worlds.get(r) }).user(USER);
      expect(JSON.parse(JSON.stringify((await s.headState("branch")).state))).toEqual(JSON.parse(JSON.stringify((await fresh.headState("branch")).state)));
    } finally {
      await ts.close();
    }
  });

  test("a change on a source's swipe that a branch's question shows, on a path no comparison stored, renews that question's answer", async () => {
    let at = 0;
    const ts = await testStore({ now: () => ++at });
    try {
      const { s, store, revision, worlds } = ts;
      await s.createChat({ id: "source", revision });
      await play(s, "source", "m1", "Into the inn.", 1, engine(tick(15)));
      await play(s, "source", "m2", "Down the stairs.", 2, engine(goTo(POV, "cellar")));
      await s.sync("source", shown(["u1", "in"], ["m1", "Into the inn.", 1], ["u2", "down"], ["m2", "Down the stairs.", 2]));
      const hall = await play(s, "source", "m1", "Into the hall.", 11, engine(make("coin", "Coin", POV)), { target: "m1" });
      await s.branchChat({ id: "branch", from: "source", map: { u1: "b-u1", m1: "b-m1", u2: "b-u2", m2: "b-m2" } });
      await play(s, "branch", "b-m3", "Up to the roof.", 3, engine(make("rope", "Rope", POV)));
      await s.sync("branch", shown(["b-u1", "in"], ["b-m1", "Into the inn.", 1], ["b-u2", "down"], ["b-m2", "Down the stairs.", 2], ["b-u3", "up"], ["b-m3", "Up to the roof.", 3]));
      const lines: SeenMessage[] = [["b-u1", "in"], ["b-m1", "Into the hall."], ["b-u2", "down"], ["b-m2", "Down the stairs."], ["b-u3", "up"], ["b-m3", "Up to the roof."]].map(([id, text], index) => ({ id: id as string, user: index % 2 === 0, index, swipe: 0, hash: hashOf(text as string) }));
      const ask = () => s.turnStart("branch", lines, { follows: "b-m3" });
      const before = await ask();
      expect(before.state.world.entities.coin).toBeDefined();
      expect(before.state.world.entities.lamp).toBeUndefined();
      await s.addChanges(hall.id, engine(make("lamp", "Lamp", POV)));
      const after = await ask();
      expect(after.state.world.entities.lamp).toBeDefined();
      const fresh = openStore({ areas: [STORY_STORE_AREA], db: store.db, registry: registry(), worlds: (r) => worlds.get(r) }).user(USER);
      expect(JSON.parse(JSON.stringify(after.state))).toEqual(JSON.parse(JSON.stringify((await fresh.turnStart("branch", lines, { follows: "b-m3" })).state)));
    } finally {
      await ts.close();
    }
  });

  test("a question on a path no comparison stored starts with a job's change pending and his own after the head, as once the path is stored", async () => {
    let at = 0;
    const ts = await testStore({ now: () => ++at });
    try {
      const { s, store, revision, worlds } = ts;
      await s.createChat({ id: "c", revision });
      await play(s, "c", "m1", "Into the inn.", 1, engine(tick(15)));
      await play(s, "c", "m1", "Into the hall.", 11, engine(make("coin", "Coin", POV)), { target: "m1" });
      const t2 = await play(s, "c", "m2", "Down the stairs.", 2, engine(goTo(POV, "cellar")));
      await s.sync("c", shown(["u1", "in"], ["m1", "Into the inn.", 1], ["u2", "down"], ["m2", "Down the stairs.", 2]));
      await s.addChanges(t2.id, engine(make("note", "Note", POV)).map((c) => ({ ...c, job: "job-1" })));
      await s.endJob("job-1");
      await s.addOwnerChanges("c", engine(make("map", "Folded map", POV)));
      const lines: SeenMessage[] = [["u1", "in"], ["m1", "Into the hall."], ["u2", "down"], ["m2", "Down the stairs."]].map(([id, text], index) => ({ id: id as string, user: index % 2 === 0, index, swipe: 0, hash: hashOf(text as string) }));
      const asked = await s.turnStart("c", lines, { follows: "m2" });
      expect(asked.state.world.entities.coin).toBeDefined();
      expect(asked.state.world.entities.note).toBeDefined();
      expect(asked.state.world.entities.map).toBeDefined();
      await s.sync("c", shown(["u1", "in"], ["m1", "Into the hall.", 11], ["u2", "down"], ["m2", "Down the stairs.", 2]));
      const stored = await openStore({ areas: [STORY_STORE_AREA], db: store.db, registry: registry(), worlds: (r) => worlds.get(r) }).user(USER).turnStart("c", lines, { follows: "m2" });
      expect(JSON.parse(JSON.stringify(asked.state))).toEqual(JSON.parse(JSON.stringify(stored.state)));
    } finally {
      await ts.close();
    }
  });

  test("stateKey(chat, null) distinguishes an actual same-tail swipe rebase without advancing fold_mark while preserving fixed-turn and mark semantics", async () => {
    let at = 100;
    const ts = await testStore({ now: () => ++at });
    try {
      const { s, store, revision } = ts;
      await s.createChat({ id: "c", revision });
      const emptyKey = await s.stateKey("c", null);
      const start = (await s.headState("c")).state.world.clock;
      const t1 = await play(s, "c", "m1", "At the gate.", 1, engine(tick(10)));
      await play(s, "c", "m2", "Left path.", 2, engine(tick(20)));
      await play(s, "c", "m2", "Right path.", 12, engine(tick(80)), { target: "m2" });
      await s.sync("c", shown(["u1", "start"], ["m1", "At the gate.", 1], ["u2", "choose"], ["m2", "Left path.", 2]));
      const t3 = await play(s, "c", "m3", "At the bridge.", 3, engine(tick(5)));
      await s.sync("c", shown(["u1", "start"], ["m1", "At the gate.", 1], ["u2", "choose"], ["m2", "Left path.", 2], ["u3", "go"], ["m3", "At the bridge.", 3]));

      const headA = (await s.chat("c"))?.head ?? null;
      expect(headA).not.toBeNull();
      const markBefore = await store.markOf(s.id, "c");
      const headKeyBefore = await s.stateKey("c", null);
      const turnKeyBefore = await s.stateKey("c", t3.id);
      expect(headKeyBefore).not.toBe(emptyKey);
      expect((await s.headState("c")).state.world.clock).toBe(start + 35);

      await s.sync("c", shown(["u1", "start"], ["m1", "At the gate.", 1], ["u2", "choose"], ["m2", "Right path.", 12], ["u3", "go"], ["m3", "At the bridge.", 3]));

      const headB = (await s.chat("c"))?.head ?? null;
      expect(headB).not.toBeNull();
      expect(headB).not.toBe(headA);
      const headTurnA = (await store.db.get<{ turn: string }>('SELECT turn FROM path_node WHERE "user" = ? AND key = ?', [s.id, headA as string]))?.turn;
      const headTurnB = (await store.db.get<{ turn: string }>('SELECT turn FROM path_node WHERE "user" = ? AND key = ?', [s.id, headB as string]))?.turn;
      expect(headTurnA).toBe(t3.id);
      expect(headTurnB).toBe(t3.id);
      expect((await s.turn(t3.id))?.node).toBe(headA as string);
      expect(await store.markOf(s.id, "c")).toBe(markBefore);

      const headKeyAfter = await s.stateKey("c", null);
      expect(headKeyAfter).not.toBe(headKeyBefore);
      expect((await s.headState("c")).state.world.clock).toBe(start + 95);
      expect(await s.stateKey("c", t3.id)).toBe(turnKeyBefore);

      await s.addOwnerChanges("c", engine(tick(3)));
      const headKeyAfterOwner = await s.stateKey("c", null);
      expect(headKeyAfterOwner).not.toBe(headKeyAfter);

      const branch = await s.branchChat({ id: "b", from: "c", map: { u1: "bu1", m1: "bm1", u2: "bu2", m2: "bm2", u3: "bu3", m3: "bm3" } });
      expect(branch.head).toBe(headB);
      const branchKeyBefore = await s.stateKey("b", null);
      await s.addChanges(t1.id, engine(tick(1)));
      expect(await s.stateKey("b", null)).not.toBe(branchKeyBefore);

      await expect(s.stateKey("c", "no-such-turn")).rejects.toThrow(StoreInputError);
      const held = await s.beginTurn({ chat: "c", kind: "continue", target: null });
      await s.joinTurn(held.id, t3.id);
      let joinedErr: unknown = null;
      try {
        await s.stateKey("c", held.id);
      } catch (e) {
        joinedErr = e;
      }
      expect(joinedErr).toBeInstanceOf(JoinedTurnError);
      expect((joinedErr as JoinedTurnError).turn).toBe(held.id);
      expect((joinedErr as JoinedTurnError).joined).toBe(t3.id);

      const keyBeforeClear = await s.stateKey("c", null);
      await s.sync("c", []);
      expect((await s.chat("c"))?.head).toBeNull();
      expect(await s.stateKey("c", null)).not.toBe(keyBeforeClear);
    } finally {
      await ts.close();
    }
  });
});

describe("an offloaded fold", () => {
  test("is held here under the node's mark after later turns, so a long read hands its fold to offloadFold once", async () => {
    let runs = 0;
    let at = 0;
    const ts = await testStore({
      workerFoldAt: 1,
      now: () => ++at,
      offloadFold: async (input) => {
        runs++;
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      },
    });
    try {
      const { store, s } = ts;
      const world = inventedWorld();
      const revision = hashJson(world);
      await s.putWorld(revision, world);
      await s.createChat({ id: "c", revision });
      const turns = [
        await play(s, "c", "m1", "Morning.", 1, engine(tick(10), goTo(POV, "cellar"))),
        await play(s, "c", "m2", "A lamp.", 2, engine(make("lamp", "Lamp", POV), tick(5))),
        await play(s, "c", "m3", "Later.", 3, engine(tick(5), tick(5))),
      ];
      const t2 = turns[1] as TurnRow;
      const key = await s.foldKey(t2.id);
      store.dropCaches();
      const read = await s.stateAt(t2.id);
      expect(runs).toBe(1);
      expect(await s.stateAt(t2.id)).toBe(read);
      expect(await s.foldKey(t2.id)).toBe(key);
      expect(read.state.world.entities.lamp).toBeDefined();
    } finally {
      await ts.close();
    }
  });
});
