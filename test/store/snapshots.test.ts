// Snapshots (plan §6.3, 4.1.1.3 W2): every N turns along a path, N a setting, a cold start begins
// at the nearest one; a change added before a snapshot drops it; a stored starting state stands for
// a turn's state.

import { describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import { openStore, type Store } from "../../src/store/store";
import { afterTurns } from "../../src/store/turn-reads";
import type { SeenMessage, ShownMessage, TurnRow } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { carried, engine, goTo, hand, hashOf, moveStoredClock, play, POV, registry, testStore, tick, USER, type TestStore } from "./fixtures";

const places = ["cellar", "market_square", "far_road", "common_room"];

/** `n` played turns, each passing time and moving Wren on; the snapshots every `every` turns alone (no newest turns' states kept). */
async function playMany(every: number, n: number): Promise<TestStore & { turns: TurnRow[] }> {
  let at = 0;
  const ts = await testStore({ snapshotEvery: every, turnStatesKept: 0, now: () => ++at });
  await ts.s.createChat({ id: "c", revision: ts.revision });
  const turns: TurnRow[] = [];
  for (let i = 0; i < n; i++) {
    turns.push(await play(ts.s, "c", `m${i + 1}`, `Reply ${i + 1}.`, i + 1, engine(tick(i + 1), goTo(POV, places[i % places.length] ?? "cellar"))));
  }
  return { ...ts, turns };
}

/** Another store over the same database: nothing held in memory, as after a restart. */
function reopened(ts: TestStore, fingerprint?: string): Store {
  return openStore({ db: ts.store.db, registry: registry(), worlds: (r) => ts.worlds.get(r), areas: [STORY_STORE_AREA], ...(fingerprint ? { fingerprint } : {}) });
}

const snapshotDepths = async (store: Store): Promise<number[]> =>
  (await store.db.all<{ depth: number }>(
    'SELECT n.depth FROM snapshot s JOIN path_node n ON n."user" = s."user" AND n.key = s.node WHERE s.kind = \'cache\' ORDER BY n.depth',
  )).map((r) => Number(r.depth) + 1);

describe("snapshots", () => {
  test("one is kept every N turns along a path, N being the store's setting", async () => {
    const four = await playMany(4, 10);
    try {
      await four.s.headState("c");
      expect(await snapshotDepths(four.store)).toEqual([4, 8]);
    } finally {
      await four.close();
    }
    const three = await playMany(3, 10);
    try {
      await three.s.headState("c");
      expect(await snapshotDepths(three.store)).toEqual([3, 6, 9]);
    } finally {
      await three.close();
    }
  });

  test("a cold start begins at the nearest snapshot and ends where a fold from the start ends", async () => {
    const ts = await playMany(4, 10);
    try {
      const warm = hashJson((await ts.s.headState("c")).state);
      const cold = reopened(ts).user(USER);
      expect(hashJson((await cold.headState("c")).state)).toBe(warm);
      // Code with another fingerprint uses no snapshot and folds from the world's start: the same state.
      expect(hashJson((await reopened(ts, "other-build").user(USER).headState("c")).state)).toBe(warm);
      // What a cold start builds on is the snapshot: a state stored there is what it continues from.
      const at8 = await ts.store.db.get<{ node: string }>(
        'SELECT s.node FROM snapshot s JOIN path_node n ON n."user" = s."user" AND n.key = s.node WHERE n.depth = 7',
      );
      if (!at8) throw new Error("no snapshot at turn 8");
      await moveStoredClock(ts.store.db, at8.node, 1000);
      expect((await reopened(ts).user(USER).headState("c")).state.world.clock - (await cold.headState("c")).state.world.clock).toBe(1000);
    } finally {
      await ts.close();
    }
  });

  test("a job's change on an earlier turn drops the snapshots after it, changes no turn played, and once the job ends the next turn starts with it, cold or warm", async () => {
    const ts = await playMany(4, 10);
    try {
      await ts.s.headState("c");
      expect(await snapshotDepths(ts.store)).toEqual([4, 8]);
      const second = ts.turns[1];
      if (!second) throw new Error("no second turn");
      const head = hashJson((await ts.s.headState("c")).state.world);
      await ts.s.addChanges(second.id, engine(...hand("knife", "satchel", "odile")).map((c) => ({ ...c, job: "late-job" })));
      expect(await snapshotDepths(ts.store)).toEqual([]);
      await ts.s.endJob("late-job");
      expect(hashJson((await reopened(ts).user(USER).headState("c")).state.world)).toBe(head);
      const next = await ts.s.beginTurn({ chat: "c", kind: "normal" });
      const cold = (await reopened(ts).user(USER).stateAt(next.id)).state.world;
      expect(carried(cold, "odile")).toEqual(["knife"]);
      expect(hashJson(cold)).toBe(hashJson((await ts.s.stateAt(next.id)).state.world));
    } finally {
      await ts.close();
    }
  });

  test("a read writes nothing: the snapshots its fold finds are stored by the user's next write", async () => {
    const ts = await playMany(4, 10);
    try {
      const second = ts.turns[1];
      if (!second) throw new Error("no second turn");
      await ts.s.addChanges(second.id, engine(tick(1)));
      expect(await snapshotDepths(ts.store)).toEqual([]);
      await ts.s.headState("c");
      await ts.s.view("c");
      expect(await snapshotDepths(ts.store)).toEqual([]);
      await ts.s.updateTurn(second.id, { intent: "noted" });
      expect(await snapshotDepths(ts.store)).toEqual([4, 8]);
      expect(hashJson((await reopened(ts).user(USER).headState("c")).state)).toBe(hashJson((await ts.s.headState("c")).state));
    } finally {
      await ts.close();
    }
  });

  test("after a delete far back, the comparison leaves the same snapshots with or without a question before it", async () => {
    const exchanges = Array.from({ length: 120 }, (_, i) => i + 1);
    const shownList = (ns: readonly number[]): ShownMessage[] =>
      ns.flatMap((n) => [
        { id: `u${n}`, user: true, hash: hashOf(`Line ${n}.`), hidden: false },
        { id: `m${n}`, user: false, hash: hashOf(`Reply ${n}.`), date: n, hidden: false },
      ]);
    const kept = [...shownList(exchanges.filter((n) => n !== 10)), { id: "u121", user: true, hash: hashOf("Line 121."), hidden: false }];

    const leftAfter = async (askFirst: boolean) => {
      const copy = await playMany(25, 120);
      try {
        await copy.s.sync("c", shownList(exchanges));
        if (askFirst) {
          await copy.s.turnStart(
            "c",
            kept.map((m, index): SeenMessage => ({ id: m.id, user: m.user, index, swipe: 0, hash: m.hash })),
            { follows: "u121" },
          );
        }
        await copy.s.sync("c", kept);
        return {
          depths: await snapshotDepths(copy.store),
          rows: (await copy.store.db.all<{ kind: string; upto: number; state: string }>(
            "SELECT kind, upto, state FROM snapshot ORDER BY kind, upto, state",
          )).map((r) => {
            const parsed = JSON.parse(r.state) as { parts: Record<string, string>; notApplied: unknown[]; rebased: unknown[] };
            const { s: _s, ...stableParts } = parsed.parts;
            return { kind: r.kind, upto: r.upto, parts: stableParts, notApplied: parsed.notApplied.length, rebased: parsed.rebased.length };
          }),
        };
      } finally {
        await copy.close();
      }
    };

    const alone = await leftAfter(false);
    // The 110 turns after the delete stand rebased one place earlier: those at 25, 50, 75 and 100 keep their states there too.
    expect(alone.depths).toEqual([25, 25, 50, 50, 75, 75, 100, 100]);
    const withAsk = await leftAfter(true);
    expect(withAsk.depths).toEqual(alone.depths);
    expect(withAsk.rows).toEqual(alone.rows);
  }, 30_000);

  test("a stored starting state stands for a turn's state on its own path, whatever the turns before it hold", async () => {
    const ts = await playMany(25, 6);
    try {
      const third = ts.turns[2];
      const fifth = ts.turns[4];
      if (!third || !fifth) throw new Error("missing turns");
      const base = structuredClone((await ts.s.stateAt(third.id)).state.world);
      const pov = base.entities[POV];
      if (!pov) throw new Error("no POV");
      pov.fields.mood = "wary";
      await ts.s.setBase(third.id, base);
      expect((await ts.s.stateAt(third.id)).state.world.entities[POV]?.fields.mood).toBe("wary");
      const later = (await ts.s.stateAt(fifth.id)).state.world;
      expect(later.entities[POV]?.fields.mood).toBe("wary");
      expect(later.clock - base.clock).toBe(4 + 5);
    } finally {
      await ts.close();
    }
  });

  test("a change recorded on a turn after its starting state was set is folded on top of it, after a restart too", async () => {
    const ts = await playMany(25, 3);
    try {
      const head = ts.turns[2];
      if (!head) throw new Error("no third turn");
      expect((await ts.s.headState("c")).state.world.entities[POV]?.fields.place).toBe("far_road");
      await ts.s.setBase(head.id, structuredClone((await ts.s.stateAt(head.id)).state.world));
      await ts.s.addChanges(head.id, engine(goTo(POV, "cellar")).map((c) => ({ ...c, by: "player", source: "player" as const })));
      expect((await ts.s.headState("c")).state.world.entities[POV]?.fields.place).toBe("cellar");
      expect((await reopened(ts).user(USER).headState("c")).state.world.entities[POV]?.fields.place).toBe("cellar");
      await ts.s.addChanges(head.id, engine(tick(30)));
      const warm = (await ts.s.headState("c")).state.world;
      expect(warm.clock - (await ts.s.stateAt(ts.turns[1]?.id ?? "")).state.world.clock).toBe(3 + 30);
      expect(hashJson((await reopened(ts).user(USER).headState("c")).state.world)).toBe(hashJson(warm));
    } finally {
      await ts.close();
    }
  });

  test("a turn's end stores the chat's head once its writes settle, not while a job of it writes, again once the job ends, and a restart reads it folding nothing", async () => {
    let at = 0;
    const ts = await testStore({ snapshotEvery: 25, now: () => ++at });
    const { s, store } = ts;
    try {
      await s.createChat({ id: "c", revision: ts.revision });
      let settled = Promise.withResolvers<void>();
      let runs = 0;
      const stop = afterTurns(
        store,
        () => false,
        async (user, chat) => {
          runs++;
          await store.user(user).storeHead(chat, async (work) => work());
          settled.resolve();
        },
        (error) => settled.reject(error),
        30,
      );
      const turns: TurnRow[] = [];
      for (let n = 1; n <= 6; n++) {
        turns.push(await play(s, "c", `m${n}`, `Reply ${n}.`, n, engine(tick(n), goTo(POV, places[n % places.length] ?? "cellar"))));
      }
      const head = turns[5];
      if (!head) throw new Error("no sixth turn");
      const stored = async (): Promise<boolean> =>
        Number((await store.db.get<{ n: string | number }>('SELECT count(*)::bigint AS n FROM snapshot WHERE "user" = ? AND node = ?', [USER, head.node]))?.n ?? 0) === 1;
      expect(await stored()).toBe(false);
      // Wait until the debounced settle pass runs after turn 6's writes.
      for (let attempt = 0; attempt < 5 && !(await stored()); attempt++) {
        settled = Promise.withResolvers<void>();
        await settled.promise;
      }
      expect(runs).toBeGreaterThan(0);
      expect(await stored()).toBe(true);
      await store.db.run(
        'INSERT INTO job ("user", id, started, chat, turn, state, value) VALUES (?, \'job-after\', 0, \'c\', ?, \'running\', \'{}\')',
        [USER, head.id],
      );
      settled = Promise.withResolvers<void>();
      await s.addChanges(head.id, engine(goTo(POV, "common_room")).map((c) => ({ ...c, job: "job-after" })));
      await settled.promise;
      expect(await stored()).toBe(false);
      settled = Promise.withResolvers<void>();
      await store.db.run('UPDATE job SET state = \'done\' WHERE "user" = ? AND id = \'job-after\'', [USER]);
      await s.endJob("job-after");
      await settled.promise;
      expect(await stored()).toBe(true);
      stop();
      const warm = (await s.headState("c")).state;
      const folded: unknown[] = [];
      const again = openStore({ db: store.db, registry: registry(), worlds: (r) => ts.worlds.get(r), areas: [STORY_STORE_AREA], workerFoldAt: 0, log: (message, data) => folded.push([message, data]) });
      expect(hashJson((await again.user(USER).headState("c")).state)).toBe(hashJson(warm));
      expect(folded).toEqual([]);
    } finally {
      await ts.close();
    }
  });
});
