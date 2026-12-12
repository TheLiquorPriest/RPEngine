// A fold too long for RPE's thread (`store.workerFoldAt`) is refused there inside work that can be made again (`barred`): through `afar`
// it is answered from a thread's fold, inside a write the write is rolled back, the fold made on a thread, and the write made again
// once, landing as if it had found the state held; asked for anywhere else it runs in place, as before the bar, and the log says so.

import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WriteQueue } from "../../src/app/database";
import { barred, FoldAway, type FoldJob, type StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { STORE_DEFAULTS } from "../../src/store/store";
import { STORY_STORE_AREA } from "../../src/story";
import { engine, goTo, play, POV, shown, testStore, tick } from "./fixtures";

const folder = mkdtempSync(join(tmpdir(), "rpe-away-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a fold over the bar is refused where it can be made again, answered from a thread, run in place elsewhere, and a write that needs it lands once", async () => {
  const file = join(folder, "store.db");
  // A thread here is the same fold run in this process on a read-only connection of its own, as RPE's worker runs it.
  const away = { path: file, run: async (brief: StoreBrief, job: FoldJob) => foldAway({ brief, job }, [STORY_STORE_AREA]) };
  const said: string[] = [];
  const { store, s, world, revision } = testStore({ db: file, away, workerFoldAt: 5, snapshotEvery: 1000, turnStatesKept: 0, log: (message) => said.push(message) });
  s.putWorld(revision, world);
  s.createChat({ id: "c", revision });
  const start = s.headState("c").state.world.clock;
  let last = play(s, "c", "m1", "Wren comes in from the rain.", 1, engine(tick(10), goTo(POV, "cellar")));
  for (let i = 2; i <= 4; i++) last = play(s, "c", `m${i}`, `Wren waits ${i}.`, i, engine(tick(10), goTo(POV, "cellar")));

  // Nothing held: the head folds from the chat's start over eight changes, past the bar. Refused where it can be made again; in place,
  // and said, anywhere else.
  store.dropCaches();
  expect(() => barred(() => s.headState("c"))).toThrow(FoldAway);
  expect(s.headState("c").state.world.clock).toBe(start + 40);
  expect(said).toContain("A fold over the bar ran on RPE's thread: what asked for it cannot wait for a worker thread.");
  store.dropCaches();
  expect((await store.afar(() => s.headState("c"))).state.world.clock).toBe(start + 40);

  // Inside a write: rolled back, folded on a thread, made again once.
  store.dropCaches();
  const writes = new WriteQueue(store.db, 50);
  let runs = 0;
  await writes.run(() => {
    runs++;
    return s.addChanges(last.id, engine(tick(5)));
  }, "a late change");
  expect(runs).toBe(2);
  expect(s.changes(last.id).length).toBe(3);
  expect((await store.offThread(() => s.headState("c"))).state.world.clock).toBe(start + 45);
  store.close();
});

test("offThread over more than 64 distinct long-fold historical turns completes without falling back to RPE's thread", async () => {
  const file = join(folder, "many-turns.db");
  const away = { path: file, run: async (brief: StoreBrief, job: FoldJob) => foldAway({ brief, job }, [STORY_STORE_AREA]) };
  const said: string[] = [];
  const { store, s, world, revision } = testStore({
    db: file,
    away,
    workerFoldAt: 2,
    snapshotEvery: 1000,
    turnStatesKept: 0,
    log: (message) => said.push(message),
  });
  try {
    s.putWorld(revision, world);
    s.createChat({ id: "c", revision });
    const turns: string[] = [];
    // 70 distinct turns, each adding 3 changes so every uncached historical fold exceeds `workerFoldAt` (2).
    for (let i = 1; i <= 70; i++) {
      const t = play(s, "c", `m-${i}`, `Turn ${i}.`, i, engine(tick(5), tick(5), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")));
      turns.push(t.id);
    }
    store.dropCaches();
    // Memoize clocks across `offThread` retries (as `placeLinesAt` / `factReader` does with `times`).
    const clocks = new Map<string, number>();
    const result = await store.offThread(() =>
      turns.map((turnId) => {
        let clock = clocks.get(turnId);
        if (clock === undefined) {
          clock = s.stateAt(turnId).state.world.clock;
          clocks.set(turnId, clock);
        }
        return clock;
      }),
    );
    expect(result).toHaveLength(70);
    expect(result.at(-1)! - result[0]!).toBe(69 * 10);
    expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
  } finally {
    store.close();
  }
});

test("foldAwayNow keeps an untouched historical node across a concurrent write on the tip turn, and rejects a stale fold of the modified turn", async () => {
  const file = join(folder, "concurrent-write.db");
  let onAway: (() => void) | null = null;
  let jobs = 0;
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      jobs++;
      const done = foldAway({ brief, job }, [STORY_STORE_AREA]);
      // Simulate a concurrent write committing on the main thread while the worker was folding.
      const hook = onAway;
      onAway = null;
      hook?.();
      return done;
    },
  };
  const said: string[] = [];
  const { store, s, world, revision } = testStore({
    db: file,
    away,
    workerFoldAt: 2,
    snapshotEvery: 1000,
    turnStatesKept: 0,
    log: (message) => said.push(message),
  });
  try {
    s.putWorld(revision, world);
    s.createChat({ id: "c", revision });
    const turns: string[] = [];
    for (let i = 1; i <= 10; i++) {
      const t = play(s, "c", `m-${i}`, `Turn ${i}.`, i, engine(tick(5), tick(5), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")));
      turns.push(t.id);
    }
    const historical = turns[4]!;
    const tip = turns[9]!;

    // 1. Concurrent write on `tip` while worker folds `historical`: `historical` is untouched so the worker fold is accepted on the first try!
    store.dropCaches();
    jobs = 0;
    said.length = 0;
    onAway = () => {
      // Taking back `tip`'s later changes advances `fold_mark` and marks `tip`'s node without touching `historical`.
      s.takeBack(tip, 0);
    };
    const histClock = await store.afar(() => s.stateAt(historical).state.world.clock);
    expect(histClock).toBeGreaterThan(0);
    expect(jobs).toBe(1);
    expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);

    // 2. Concurrent write on `tip` while worker folds `tip` itself: first stale fold is rejected, second fold reflects the dropped change!
    store.dropCaches();
    jobs = 0;
    said.length = 0;
    onAway = () => {
      s.takeBack(tip, -1);
    };
    const tipClock = await store.afar(() => s.stateAt(tip).state.world.clock);
    expect(jobs).toBe(2);
    // Both 5-minute ticks on `tip` were taken back, so `tip` now sits 4 full turns (40 min) after `historical`.
    expect(tipClock).toBe(histClock + 4 * 10);
    expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);

    // 3. `prewarmStates` warms multiple turns off-thread with 0 guardLong warnings.
    store.dropCaches();
    said.length = 0;
    await store.prewarmStates(s.id, turns);
    expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
  } finally {
    store.close();
  }
});

test("foldAwayNow rejects a stale unstored-path fold when addEarlier and sync land concurrently before the worker resolves", async () => {
  const file = join(folder, "unstored-path-race.db");
  let onAway: (() => void) | null = null;
  let unstoredJobs = 0;
  let totalJobs = 0;
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      totalJobs++;
      if (!("node" in job)) unstoredJobs++;
      const done = foldAway({ brief, job }, [STORY_STORE_AREA]);
      const hook = onAway;
      onAway = null;
      hook?.();
      return done;
    },
  };
  const { store, s, world, revision } = testStore({
    db: file,
    away,
    workerFoldAt: 2,
    snapshotEvery: 1000,
    turnStatesKept: 0,
  });
  try {
    s.putWorld(revision, world);
    s.createChat({ id: "c", revision });
    const startClock = s.headState("c").state.world.clock;
    play(s, "c", "m1", "Turn 1.", 1, engine(tick(10)));
    play(s, "c", "m2", "Turn 2.", 2, engine(tick(10)));
    const t3 = play(s, "c", "m3", "Turn 3.", 3, engine(tick(10), tick(10), goTo(POV, "cellar")));
    // Removing `m2` produces an unstored path `[m1, m3]` whose end node is not yet in `path_node`.
    const altShown = shown(["m1", "Turn 1.", 1], ["m3", "Turn 3.", 3]);
    const altSeen = altShown.map((m, index) => ({ id: m.id, index, user: m.user, hash: m.hash, swipe: 0, ...(m.date === undefined ? {} : { date: m.date }) }));

    store.dropCaches();
    onAway = () => {
      // Mutate `t3` BEFORE `altShown` is synced into `path_node`, so `nodesThrough(t3.id)` does not include the new `end` node,
      // then `sync()` inserts that new `end` node into `path_node` before `away.run` resolves.
      s.addEarlier(t3.id, engine(tick(50)));
      s.sync("c", altShown);
      // Clear any cache entry `sync()` left so the retry proves `foldAwayNow` did not keep the stale worker fold.
      store.dropCaches();
    };

    const started = await store.afar(() => s.turnStart("c", altSeen, { follows: "m3" }));
    expect(unstoredJobs).toBe(1);
    expect(totalJobs).toBe(2);
    // Expected clock: start + 10 (m1) + 20 (m3 original) + 50 (m3 addEarlier) = start + 80 (never stale start + 30).
    expect(started.state.world.clock).toBe(startClock + 80);
    expect(s.headState("c").state.world.clock).toBe(startClock + 80);
  } finally {
    store.close();
  }
});

test("cost-based cache snapshotting persists costly settled mid-interval folds, skips open turns, and raises default statesPerChat to 24", async () => {
  expect(STORE_DEFAULTS.statesPerChat).toBe(24);
  const file = join(folder, "costly-snap.db");
  const { store, s, world, revision } = testStore({
    db: file,
    snapshotEvery: 25,
  });
  try {
    s.putWorld(revision, world);
    s.createChat({ id: "c", revision });
    const turns: string[] = [];
    // 8 settled turns (`steps.length = 8 >= 6`, `step.n = 8`, `8 % 25 !== 0`).
    for (let i = 1; i <= 8; i++) {
      const t = play(s, "c", `m-${i}`, `Turn ${i}.`, i, engine(tick(10), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")));
      turns.push(t.id);
    }
    const targetTurn = turns[7]!;
    const targetNode = s.turn(targetTurn)!.node!;

    // Confirm no cache snapshot exists yet for targetNode.
    const cacheSnaps = () =>
      store.db
        .query<{ node: string }, [string]>("SELECT node FROM snapshot WHERE user = ?1 AND kind = 'cache'")
        .all(s.id)
        .map((r) => r.node);
    expect(cacheSnaps()).not.toContain(targetNode);

    // Simulate a costly fold (> LONG_FOLD_MS = 1000 ms) of targetTurn.
    store.dropCaches();
    let nowCall = 0;
    const nowSpy = spyOn(performance, "now").mockImplementation(() => {
      nowCall += 1;
      // First call is `began = performance.now()`; subsequent calls inside foldSteps see 1,500 ms elapsed.
      return nowCall === 1 ? 10_000 : 11_500;
    });
    try {
      s.stateAt(targetTurn);
    } finally {
      nowSpy.mockRestore();
    }

    const held = store.takeHeld(s.id);
    expect(held.map(([node]) => node)).toContain(targetNode);
    // Re-hold and flush into SQLite to verify the persisted cache snapshot row.
    store.hold(s.id, held);
    s.storeHeld();
    expect(cacheSnaps()).toContain(targetNode);

    // An open turn at depth % 25 !== 0 is NOT cached as a cache snapshot even if the fold is costly.
    const openRow = s.beginTurn({ chat: "c", kind: "normal" });
    s.addChanges(openRow.id, engine(tick(10)));
    const openNode = s.turn(openRow.id)!.node!;
    store.dropCaches();
    let openCalls = 0;
    const openSpy = spyOn(performance, "now").mockImplementation(() => {
      openCalls += 1;
      return openCalls === 1 ? 20_000 : 21_500;
    });
    try {
      s.stateAt(openRow.id);
    } finally {
      openSpy.mockRestore();
    }
    expect(store.takeHeld(s.id).map(([node]) => node)).not.toContain(openNode);

    // Verify `foldAway` closes its idle read-only connection cleanly after `idleCloseMs` and reopens on the next fold.
    const brief: StoreBrief = { path: file, fingerprint: undefined, snapshotEvery: 25, statesPerChat: 24, snapshotsHeld: 32, kindChain: undefined, holderDepth: undefined, visitDepth: undefined };
    const firstAway = foldAway({ brief, job: { user: s.id, node: targetNode } }, [STORY_STORE_AREA], 20);
    expect(firstAway.folds.length).toBeGreaterThan(0);
    await Bun.sleep(60);
    const secondAway = foldAway({ brief, job: { user: s.id, node: targetNode } }, [STORY_STORE_AREA], 20);
    expect(secondAway.folds.length).toBeGreaterThan(0);
  } finally {
    store.close();
  }
});
