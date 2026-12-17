// A fold too long for RPE's thread (`store.workerFoldAt`) is refused there inside work that can be made again (`barred`): through `afar`
// it is answered from a thread's fold, inside a write the write is rolled back, the fold made on a thread, and the write made again
// once, landing as if it had found the state held; asked for anywhere else it runs in place, as before the bar, and the log says so.

import { Database } from "bun:sqlite";
import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineLog, route, shape } from "../../src/app";
import { WriteQueue, WriteRefused, WritesClosed } from "../../src/app/database";
import { JOINED_STATUS } from "../../src/app/routes";
import { Workers } from "../../src/app/workers/pool";
import { awayAgain, barred, FoldAway, FoldAwayFailed, type FoldJob, type StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { inStretches } from "../../src/store/prepare";
import { migrateStore } from "../../src/store/schema";
import { openStore, STORE_DEFAULTS } from "../../src/store/store";
import { JoinedTurnError, StoreInputError } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story";
import { bearer, makeBed, makeKey } from "../app/helpers";
import { engine, goTo, make, play, POV, registry, shown, testStore, tick, USER } from "./fixtures";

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

test("cost-based cache snapshotting persists costly settled mid-interval folds, skips open turns, and bounds retained states across workers", async () => {
  expect(STORE_DEFAULTS.statesPerChat).toBe(6);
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

test("afar offloads cold and long startOf (including open turn, first turn, and placed changes), stateAt (open turn), headState (empty chat and trailing owner changes), and afterHead", async () => {
  const file = join(folder, "cold-and-long-paths.db");
  const jobs: FoldJob[] = [];
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      jobs.push(job);
      return foldAway({ brief, job }, [STORY_STORE_AREA]);
    },
  };
  const said: string[] = [];
  let now = 100;
  const { store, s, world, revision } = testStore({
    db: file,
    away,
    workerFoldAt: 3,
    snapshotEvery: 1000,
    turnStatesKept: 0,
    now: () => (now += 10),
    log: (message) => said.push(message),
  });
  try {
    s.putWorld(revision, world);
    s.createChat({ id: "c", revision });

    // 1. Cold `headState` on an empty chat offloads the world revision initial state.
    store.dropCaches();
    jobs.length = 0;
    const emptyHead = await store.afar(() => s.headState("c"));
    expect(emptyHead.node).toBeNull();
    expect(jobs.some((j) => "revision" in j && j.revision === revision)).toBe(true);

    // 2. Cold `startOf` on a first turn (open, prev === null) offloads the world revision.
    const t1 = s.beginTurn({ chat: "c", kind: "normal" });
    s.addChanges(t1.id, engine(tick(10), goTo(POV, "cellar")));
    store.dropCaches();
    jobs.length = 0;
    const t1Start = await store.afar(() => s.startOf(t1.id));
    expect(t1Start.state.world.clock).toBe(emptyHead.state.world.clock);
    expect(jobs.some((j) => "revision" in j && j.revision === revision)).toBe(true);
    s.tieTurn(t1.id, { message: "m1", hash: "h1", date: 1 });

    // 3. Play a second settled turn, add an open turn after it with staged changes, and verify both `startOf(open)` and `stateAt(open)` hit the worker cleanly.
    const t2 = play(s, "c", "m2", "Wait in cellar.", 2, engine(tick(20), make("lantern", "Lantern", POV)));
    const open = s.beginTurn({ chat: "c", kind: "normal" });
    s.addChanges(open.id, engine(tick(5), tick(5), tick(5), tick(5)));

    store.dropCaches();
    jobs.length = 0;
    const openPair = await store.afar(() => ({
      start: s.startOf(open.id).state.world.clock,
      end: s.stateAt(open.id).state.world.clock,
      parent: s.startOf(t2.id).state.world.clock,
    }));
    expect(openPair.parent).toBe(emptyHead.state.world.clock + 10);
    expect(openPair.start).toBe(emptyHead.state.world.clock + 30);
    expect(openPair.end).toBe(emptyHead.state.world.clock + 50);
    expect(jobs.some((j) => "node" in j && !("head" in j) && j.node === t2.node)).toBe(true);
    expect(jobs.some((j) => "node" in j && !("head" in j) && j.node === open.node)).toBe(true);
    expect(jobs.some((j) => "node" in j && !("head" in j) && j.node === t1.node)).toBe(true);

    // 4. `startOf(open)` with > `workerFoldAt` owner changes placed before the open turn hits a `startOf` worker job and serves retry.
    s.dropTurn(open.id);
    for (let i = 0; i < 4; i++) s.addOwnerChanges("c", engine(tick(3)));
    const openAfterOwner = s.beginTurn({ chat: "c", kind: "normal" });
    s.addChanges(openAfterOwner.id, engine(tick(7)));
    said.length = 0;
    store.dropCaches();
    jobs.length = 0;
    const startWithOwner = await store.afar(() => s.startOf(openAfterOwner.id));
    expect(startWithOwner.state.world.clock).toBe(emptyHead.state.world.clock + 30 + 12);
    expect(jobs.some((j) => "startOf" in j && j.startOf === openAfterOwner.id)).toBe(true);
    // Warm retry serves from cache with zero additional worker jobs.
    const jobsBeforeWarm = jobs.length;
    expect((await store.afar(() => s.startOf(openAfterOwner.id))).state.world.clock).toBe(emptyHead.state.world.clock + 42);
    expect(jobs.length).toBe(jobsBeforeWarm);

    // 5. `headState` and `afterHead` with > `workerFoldAt` trailing owner changes hit `head` worker jobs and serve retry.
    store.dropCaches();
    jobs.length = 0;
    const headRead = await store.afar(() => s.headState("c"));
    expect(headRead.state.world.clock).toBe(emptyHead.state.world.clock + 42);
    expect(jobs.some((j) => "head" in j && j.head === "c" && j.jobs === false)).toBe(true);

    store.dropCaches();
    jobs.length = 0;
    const afterRead = await store.afar(() => s.afterHead("c"));
    expect(afterRead.state.state.world.clock).toBe(emptyHead.state.world.clock + 42);
    expect(jobs.some((j) => "head" in j && j.head === "c" && j.jobs === true)).toBe(true);

    // 6. Late changes after a `base` snapshot exceeding `workerFoldAt` also offload in `offThread`.
    const snapBase = structuredClone(s.stateAt(t2.id).state.world);
    s.setBase(t2.id, snapBase);
    s.addChanges(t2.id, engine(tick(1), tick(1), tick(1), tick(1)));
    store.dropCaches();
    jobs.length = 0;
    const afterBaseLate = await store.offThread(() => s.stateAt(t2.id));
    expect(afterBaseLate.state.world.clock).toBe(snapBase.clock + 4);
    expect(jobs.some((j) => "node" in j && !("head" in j) && j.node === t2.node)).toBe(true);

    expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
  } finally {
    store.close();
  }
});

test("transient worker failures recover off-thread without main-thread fallback; persistent failures surface FoldAwayFailed cleanly across afar, offThread, awayAgain, and inStretches", async () => {
  const file = join(folder, "worker-failures.db");
  let failRemaining = 0;
  let attempts = 0;
  let failWith: (() => Error) | null = null;
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      attempts++;
      if (failRemaining > 0) {
        failRemaining--;
        throw failWith ? failWith() : new Error("transient worker disconnect");
      }
      return foldAway({ brief, job }, [STORY_STORE_AREA]);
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
    const start = s.headState("c").state.world.clock;
    const t1 = play(s, "c", "m1", "First.", 1, engine(tick(10), tick(5), goTo(POV, "cellar")));
    const t2 = play(s, "c", "m2", "Second.", 2, engine(tick(10), tick(5), goTo(POV, "common_room")));

    // 1. Transient failure (2 failures then success): `afar` recovers off-thread and returns exact result.
    store.dropCaches();
    attempts = 0;
    failRemaining = 2;
    failWith = null;
    const recoveredAfar = await store.afar(() => s.stateAt(t2.id));
    expect(recoveredAfar.state.world.clock).toBe(start + 30);
    expect(attempts).toBe(3);

    // 2. Transient failure (1 failure then success) under `offThread` and `awayAgain`.
    store.dropCaches();
    attempts = 0;
    failRemaining = 1;
    const recoveredOff = await store.offThread(() => s.stateAt(t2.id));
    expect(recoveredOff.state.world.clock).toBe(start + 30);
    expect(attempts).toBe(2);

    store.dropCaches();
    attempts = 0;
    failRemaining = 1;
    let routeRuns = 0;
    const recoveredRoute = await awayAgain(async () => {
      routeRuns++;
      return s.stateAt(t2.id).state.world.clock;
    });
    expect(recoveredRoute).toBe(start + 30);
    expect(attempts).toBe(2);
    // `awayFor` recovered transiently off-thread so the route itself only ran once before recovery and once after!
    expect(routeRuns).toBe(2);

    // 3. Persistent worker failure: `afar` rejects with `FoldAwayFailed("worker_failed")` and NEVER runs a main-thread fallback.
    store.dropCaches();
    attempts = 0;
    failRemaining = 99;
    failWith = () => new Error("worker permanently broken");
    let afarError: unknown;
    try {
      await store.afar(() => s.stateAt(t2.id));
    } catch (error) {
      afarError = error;
    }
    expect(afarError).toBeInstanceOf(FoldAwayFailed);
    expect((afarError as FoldAwayFailed).reason).toBe("worker_failed");
    expect((afarError as FoldAwayFailed).cause).toBeInstanceOf(Error);
    expect(attempts).toBe(3);

    // 4. Persistent failure inside `afar` nested inside `awayAgain`: `awayAgain` does NOT replay the route or fall back to main thread!
    store.dropCaches();
    attempts = 0;
    failRemaining = 99;
    let nestedRouteRuns = 0;
    let nestedError: unknown;
    try {
      await awayAgain(async () => {
        nestedRouteRuns++;
        return await store.afar(() => s.stateAt(t2.id));
      });
    } catch (error) {
      nestedError = error;
    }
    expect(nestedError).toBeInstanceOf(FoldAwayFailed);
    expect(nestedRouteRuns).toBe(1);

    // 5. Persistent failure under `offThread`, `awayAgain`, and `inStretches`: all surface `FoldAwayFailed("worker_failed")` cleanly.
    store.dropCaches();
    attempts = 0;
    failRemaining = 99;
    await expect(store.offThread(() => s.stateAt(t2.id))).rejects.toBeInstanceOf(FoldAwayFailed);
    expect(attempts).toBe(3);

    store.dropCaches();
    attempts = 0;
    failRemaining = 99;
    await expect(awayAgain(async () => s.stateAt(t2.id))).rejects.toBeInstanceOf(FoldAwayFailed);
    expect(attempts).toBe(3);

    store.dropCaches();
    attempts = 0;
    failRemaining = 99;
    await expect(inStretches([t1.id, t2.id], (id) => s.stateAt(id))).rejects.toBeInstanceOf(FoldAwayFailed);
    expect(attempts).toBe(3);

    // 6. Deterministic `StoreInputError` from worker is NOT retried and propagates directly (not masked).
    store.dropCaches();
    attempts = 0;
    failRemaining = 99;
    failWith = () => new StoreInputError("the world revision missing is not available");
    await expect(store.afar(() => s.stateAt(t2.id))).rejects.toBeInstanceOf(StoreInputError);
    expect(attempts).toBe(1);

    // 7. Subsequent healthy request succeeds after prior rejections (`lastAway` queue was not poisoned).
    store.dropCaches();
    attempts = 0;
    failRemaining = 0;
    failWith = null;
    expect((await store.afar(() => s.stateAt(t2.id))).state.world.clock).toBe(start + 30);
    expect(attempts).toBe(1);

    expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
  } finally {
    store.close();
  }
});

test("stale marks, concurrent requests, cache-too-small overlay, and repeated refusal never return stale state or fall back to main thread", async () => {
  const file = join(folder, "concurrency-and-refusal.db");
  let onAway: ((job: FoldJob) => void) | null = null;
  let returnEmpty = false;
  let failOnce = false;
  let workerCalls = 0;
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      workerCalls++;
      if (failOnce) {
        failOnce = false;
        throw new Error("transient glitch");
      }
      const done = foldAway({ brief, job }, [STORY_STORE_AREA]);
      onAway?.(job);
      if (returnEmpty) return { folds: [], held: [], failures: [], logs: [] };
      return done;
    },
  };
  const said: string[] = [];
  let now = 500;
  const { store, s, world, revision } = testStore({
    db: file,
    away,
    workerFoldAt: 2,
    statesPerChat: 1,
    chatsHeld: 1,
    snapshotEvery: 1000,
    turnStatesKept: 0,
    now: () => (now += 10),
    log: (message) => said.push(message),
  });
  try {
    s.putWorld(revision, world);
    s.createChat({ id: "c1", revision });
    s.createChat({ id: "c2", revision });
    const startClock = s.headState("c1").state.world.clock;
    const c1Turns: string[] = [];
    for (let i = 1; i <= 12; i++) {
      c1Turns.push(play(s, "c1", `m1-${i}`, `C1 turn ${i}.`, i, engine(tick(10), tick(5), goTo(POV, i % 2 === 0 ? "cellar" : "common_room"))).id);
    }
    const c2Turn = play(s, "c2", "m2-1", "C2 turn 1.", 1, engine(tick(7), tick(7), tick(7))).id;

    // 1. Small cache (`statesPerChat = 1`): multi-node read (`startOf` + `stateAt`) succeeds via bounded per-call overlay, and no pin leaks after completion.
    const tip = c1Turns.at(-1)!;
    store.dropCaches();
    workerCalls = 0;
    const span = await store.afar(() => ({
      from: s.startOf(tip).state.world.clock,
      to: s.stateAt(tip).state.world.clock,
    }));
    expect(span.to - span.from).toBe(15);
    expect(workerCalls).toBe(2);
    // Shared cache still obeys `statesPerChat: 1` after `afar` returns (the earlier `prev` node was evicted from `folds` and overlay was cleared).
    expect(() => barred(() => s.startOf(tip))).toThrow(FoldAway);

    // 2. Concurrent requests for the SAME node coalesce onto one worker job; with a transient failure, they coalesce on both attempts and all succeed.
    store.dropCaches();
    workerCalls = 0;
    failOnce = true;
    const sameResults = await Promise.all(Array.from({ length: 4 }, () => store.afar(() => s.stateAt(tip).state.world.clock)));
    expect(sameResults).toEqual([startClock + 180, startClock + 180, startClock + 180, startClock + 180]);
    expect(workerCalls).toBe(2);

    // 3. Concurrent requests across DIFFERENT chats under `chatsHeld = 1, statesPerChat = 1` do not evict each other into failure.
    store.dropCaches();
    workerCalls = 0;
    const [r1, r2] = await Promise.all([
      store.afar(() => ({ a: s.startOf(tip).state.world.clock, b: s.stateAt(tip).state.world.clock })),
      store.afar(() => s.stateAt(c2Turn).state.world.clock),
    ]);
    expect(r1.b - r1.a).toBe(15);
    expect(r2).toBe(startClock + 21);

    // 4. Open turn concurrent write: stale worker fold of open turn is rejected and retried; untouched parent (`startOf`) is accepted on first try.
    const open = s.beginTurn({ chat: "c1", kind: "normal" });
    s.addChanges(open.id, engine(tick(2), tick(2), tick(2)));
    store.dropCaches();
    workerCalls = 0;
    let mutatedOnce = false;
    onAway = () => {
      if (!mutatedOnce) {
        mutatedOnce = true;
        s.addChanges(open.id, engine(tick(100)));
      }
    };
    const openStart = await store.afar(() => s.startOf(open.id).state.world.clock);
    // Parent node was untouched by `addChanges(open.id)` -> accepted on first try!
    expect(openStart).toBe(startClock + 180);
    expect(workerCalls).toBe(1);

    // 4a. Concurrent `addChanges` on open turn while worker folds `open.node`: stale worker fold does NOT overwrite `addChanges`'s fresh cached state!
    store.dropCaches();
    workerCalls = 0;
    mutatedOnce = false;
    onAway = () => {
      if (!mutatedOnce) {
        mutatedOnce = true;
        s.addChanges(open.id, engine(tick(40)));
      }
    };
    const openEnd = await store.afar(() => s.stateAt(open.id).state.world.clock);
    expect(openEnd).toBe(startClock + 180 + 6 + 100 + 40);
    expect(workerCalls).toBe(1);

    // 4b. Concurrent `addChanges` + cache eviction while worker folds `open.node`: stale worker fold is rejected and a second worker fold runs for the fresh state!
    store.dropCaches();
    workerCalls = 0;
    mutatedOnce = false;
    onAway = () => {
      if (!mutatedOnce) {
        mutatedOnce = true;
        s.addChanges(open.id, engine(tick(25)));
        store.dropCaches();
      }
    };
    const openEndAfterDrop = await store.afar(() => s.stateAt(open.id).state.world.clock);
    expect(openEndAfterDrop).toBe(startClock + 180 + 6 + 100 + 40 + 25);
    expect(workerCalls).toBe(2);
    s.dropTurn(open.id);

    // 5. Continuous concurrent writes invalidating `tip` on every worker fold (mutating an earlier turn `c1Turns[0]` invalidates `tip` without caching `tip`):
    // stops after bounded retries with `FoldAwayFailed("repeated_refusal")` and never returns stale state or falls back to main thread.
    store.dropCaches();
    workerCalls = 0;
    onAway = () => {
      s.addChanges(c1Turns[0]!, engine(tick(1)));
    };
    let staleErr: unknown;
    try {
      await store.afar(() => s.stateAt(tip));
    } catch (error) {
      staleErr = error;
    }
    onAway = null;
    expect(staleErr).toBeInstanceOf(FoldAwayFailed);
    expect((staleErr as FoldAwayFailed).reason).toBe("repeated_refusal");
    expect(workerCalls).toBe(3);

    // 6. Concurrent owner change during `head` worker job: stale chat-marked fold is rejected and retry reflects the new owner change.
    for (let i = 0; i < 4; i++) s.addOwnerChanges("c1", engine(tick(2)));
    store.dropCaches();
    workerCalls = 0;
    let ownerMutated = false;
    onAway = (job) => {
      if ("head" in job && !ownerMutated) {
        ownerMutated = true;
        // Unguarded direct write simulating another writer landing while the worker folded `head`.
        s.addOwnerChanges("c1", engine(tick(50)));
        said.length = 0;
      }
    };
    const freshHead = await store.afar(() => s.headState("c1").state.world.clock);
    onAway = null;
    expect(ownerMutated).toBe(true);
    expect(freshHead).toBe(startClock + 180 + 3 + 8 + 50);

    // 7. Pathological cache-too-small (12 unmemoized distinct cold turns exceeding both `statesPerChat: 1` and bounded `OVERLAY_MAX: 8`):
    // fails cleanly with `FoldAwayFailed("repeated_refusal")` rather than pinning unboundedly or falling back to main thread.
    store.dropCaches();
    workerCalls = 0;
    let tooSmallErr: unknown;
    try {
      await store.afar(() => c1Turns.map((id) => s.stateAt(id).state.world.clock));
    } catch (error) {
      tooSmallErr = error;
    }
    expect(tooSmallErr).toBeInstanceOf(FoldAwayFailed);
    expect((tooSmallErr as FoldAwayFailed).reason).toBe("repeated_refusal");

    // 8. Worker returning empty folds repeatedly: fails cleanly with `FoldAwayFailed("repeated_refusal")`.
    store.dropCaches();
    workerCalls = 0;
    returnEmpty = true;
    await expect(store.afar(() => s.stateAt(tip))).rejects.toBeInstanceOf(FoldAwayFailed);
    expect(workerCalls).toBe(3);

    // 9. `awayAgain` catches oscillating `A -> B -> A -> B` refusals without falling back to `inPlace`.
    store.dropCaches();
    workerCalls = 0;
    returnEmpty = false;
    let oscErr: unknown;
    try {
      await awayAgain(async () => [s.stateAt(c1Turns[0]!).state.world.clock, s.stateAt(c1Turns[1]!).state.world.clock]);
    } catch (error) {
      oscErr = error;
    }
    expect(oscErr).toBeInstanceOf(FoldAwayFailed);
    expect((oscErr as FoldAwayFailed).reason).toBe("repeated_refusal");
    expect(workerCalls).toBeLessThanOrEqual(6);

    // 10. `inStretches` resets its refusal budget as items advance: legitimately re-reading an evicted node > 3 times across distinct items succeeds,
    // while a single item oscillating between 2 uncached nodes under `statesPerChat: 1` fails fast with `FoldAwayFailed("repeated_refusal")`.
    store.dropCaches();
    workerCalls = 0;
    const alternating = [tip, c2Turn, tip, c2Turn, tip, c2Turn, tip, c2Turn, tip];
    const stretchClocks = await inStretches(alternating, (id) => s.stateAt(id).state.world.clock);
    expect(stretchClocks).toHaveLength(alternating.length);
    expect(stretchClocks[0]).toBe(startClock + 180 + 3);
    expect(stretchClocks[1]).toBe(startClock + 21);
    expect(stretchClocks.at(-1)).toBe(startClock + 180 + 3);
    expect(workerCalls).toBe(alternating.length);

    store.dropCaches();
    workerCalls = 0;
    let stuckItemErr: unknown;
    try {
      await inStretches([0], () => [s.stateAt(c1Turns[0]!).state.world.clock, s.stateAt(c1Turns[1]!).state.world.clock]);
    } catch (error) {
      stuckItemErr = error;
    }
    expect(stuckItemErr).toBeInstanceOf(FoldAwayFailed);
    expect((stuckItemErr as FoldAwayFailed).reason).toBe("repeated_refusal");
    expect(workerCalls).toBeLessThanOrEqual(6);

    expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
  } finally {
    store.close();
  }
});

test("no-worker behavior, async-in-guard refusal, non-masking caller errors, and bounded snapshot/flushed/worker retention", async () => {
  // 1. No-worker store preserves synchronous behavior and rejects async closures inside guard.
  const noWorker = testStore({ snapshotEvery: 2, turnStatesKept: 0 });
  try {
    noWorker.s.createChat({ id: "c", revision: noWorker.revision });
    const t1 = play(noWorker.s, "c", "m1", "One.", 1, engine(tick(10)));
    const t2 = play(noWorker.s, "c", "m2", "Two.", 2, engine(tick(15)));
    expect((await noWorker.store.afar(() => noWorker.s.stateAt(t2.id))).state.world.clock).toBe(noWorker.s.startOf(t1.id).state.world.clock + 25);
    expect((await noWorker.store.offThread(() => noWorker.s.headState("c"))).state.world.clock).toBe(noWorker.s.startOf(t1.id).state.world.clock + 25);
    await expect(noWorker.store.afar((async () => noWorker.s.headState("c")) as unknown as () => unknown)).rejects.toBeInstanceOf(StoreInputError);
    await expect(noWorker.store.offThread((async () => noWorker.s.headState("c")) as unknown as () => unknown)).rejects.toBeInstanceOf(StoreInputError);
    await expect(
      noWorker.store.afar(() => {
        throw new Error("caller domain boom");
      }),
    ).rejects.toThrow("caller domain boom");

    // 2. Snapshot flush buffers release after commit without losing snapshots on rollback.
    noWorker.store.dropCaches();
    noWorker.s.dropSnapshots("c");
    noWorker.s.stateAt(t2.id); // Holds periodic snapshot at depth 2 in memory.
    expect(noWorker.store.takeHeld(noWorker.s.id).length).toBe(1);
    // Re-hold and roll back a transaction that flushes it: snapshot must be restored to `held`, never silently lost!
    noWorker.s.stateAt(t2.id);
    noWorker.store.dropCaches();
    noWorker.s.stateAt(t2.id);
    expect(() =>
      noWorker.store.db.transaction(() => {
        noWorker.s.storeHeld();
        throw new Error("rollback flush");
      })(),
    ).toThrow("rollback flush");
    await Bun.sleep(5);
    expect(noWorker.store.takeHeld(noWorker.s.id).length).toBe(1);
    // Now commit `storeHeld`: snapshot lands in SQLite and `flushed` buffers release on the next microtask.
    noWorker.s.storeHeld();
    await Bun.sleep(5);
    const persisted = noWorker.store.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM snapshot WHERE user = ? AND kind = 'cache'").get(noWorker.s.id)?.n;
    expect(persisted).toBe(1);
    expect(noWorker.store.takeHeld(noWorker.s.id).length).toBe(0);
  } finally {
    noWorker.store.close();
  }

  // 3. `snapshotsHeld: 0` holds nothing and never triggers `heldWaiting`.
  let waits = 0;
  const zeroHeld = testStore({ snapshotEvery: 2, snapshotsHeld: 0, heldWaiting: () => waits++ });
  try {
    zeroHeld.s.createChat({ id: "c", revision: zeroHeld.revision });
    play(zeroHeld.s, "c", "m1", "One.", 1, engine(tick(5)));
    const t2 = play(zeroHeld.s, "c", "m2", "Two.", 2, engine(tick(5)));
    zeroHeld.store.dropCaches();
    zeroHeld.s.dropSnapshots("c");
    zeroHeld.s.stateAt(t2.id);
    expect(zeroHeld.store.takeHeld(zeroHeld.s.id)).toEqual([]);
    expect(waits).toBe(0);
  } finally {
    zeroHeld.store.close();
  }

  // 4. `foldAway` on the worker cleans up read transaction, caches, and idle timer even when a job throws.
  const file = join(folder, "worker-error-cleanup.db");
  const ts = testStore({ db: file });
  try {
    ts.s.putWorld(ts.revision, ts.world);
    ts.s.createChat({ id: "c", revision: ts.revision });
    const t1 = play(ts.s, "c", "m1", "One.", 1, engine(tick(5)));
    const brief: StoreBrief = { path: file, fingerprint: undefined, snapshotEvery: 25, statesPerChat: 24, snapshotsHeld: 32, kindChain: undefined, holderDepth: undefined, visitDepth: undefined };
    const refused = foldAway({ brief, job: { user: ts.s.id, node: "nonexistent-node" } }, [STORY_STORE_AREA], 20);
    expect(refused.refused).toEqual({ kind: "input", message: "no path node nonexistent-node" });
    expect(refused.folds).toEqual([]);
    // Next valid job on the same worker connection succeeds cleanly (no dangling SQLite transaction!).
    const ok = foldAway({ brief, job: { user: ts.s.id, node: t1.node } }, [STORY_STORE_AREA], 20);
    expect(ok.folds.length).toBe(1);
    await Bun.sleep(50);
  } finally {
    ts.store.close();
  }

  // 5. Closing an externally owned `Database` BEFORE the post-flush release microtask fires (without calling `store.close()`) raises zero unhandled exceptions.
  const externalDb = new Database(":memory:");
  migrateStore(externalDb);
  const extLogs: string[] = [];
  const extStore = openStore({
    db: externalDb,
    registry: registry(),
    worlds: () => undefined,
    areas: [STORY_STORE_AREA],
    snapshotEvery: 2,
    turnStatesKept: 0,
    log: (message) => extLogs.push(message),
  });
  const extUser = extStore.user(USER);
  extUser.createChat({ id: "c" });
  play(extUser, "c", "m1", "One.", 1, engine(tick(5)));
  const extT2 = play(extUser, "c", "m2", "Two.", 2, engine(tick(5)));
  extStore.dropCaches();
  extUser.dropSnapshots("c");
  extUser.stateAt(extT2.id); // Holds snapshot for flush.
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => uncaught.push(err);
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);
  try {
    extUser.storeHeld(); // Schedules `releaseFlushed` microtask.
    externalDb.close(); // Close externally owned connection BEFORE microtask runs!
    await Bun.sleep(10);
    // Subsequent `dropCaches()` on already-closed external connection also succeeds cleanly.
    extStore.dropCaches();
    expect(uncaught).toEqual([]);
    expect(extLogs).toEqual([]);
  } finally {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onUncaught);
  }

  // 6. Consolidated rollback recovery in `flush()` enforces `snapshotsHeld` cap.
  const capped = testStore({ snapshotEvery: 2, turnStatesKept: 0, snapshotsHeld: 1 });
  try {
    capped.s.createChat({ id: "c", revision: capped.revision });
    play(capped.s, "c", "m1", "One.", 1, engine(tick(5)));
    const ct2 = play(capped.s, "c", "m2", "Two.", 2, engine(tick(5)));
    play(capped.s, "c", "m3", "Three.", 3, engine(tick(5)));
    const ct4 = play(capped.s, "c", "m4", "Four.", 4, engine(tick(5)));
    capped.store.dropCaches();
    capped.s.dropSnapshots("c");
    capped.s.stateAt(ct2.id); // Holds snapshot at depth 2.
    expect(() =>
      capped.store.db.transaction(() => {
        capped.s.storeHeld(); // Flushes depth 2 -> `flushed` has depth 2.
        throw new Error("rollback capped flush");
      })(),
    ).toThrow("rollback capped flush");
    // Before microtask runs, fold depth 4 (holds depth 4 in `held`, size 1 == cap) and immediately flush synchronously:
    // `reconcileFlushed` restores rolled-back depth 2 while respecting `snapshotsHeld = 1` cap.
    capped.store.hold(capped.s.id, [[ct4.node, 0, { manifest: "{}", parts: [] }, "c", capped.store.nodeMark(capped.s.id, "c", ct4.node)]]);
    capped.s.storeHeld();
    await Bun.sleep(5);
    expect(capped.store.takeHeld(capped.s.id).length).toBeLessThanOrEqual(1);
    // Newer held snapshot (`ct4.node`) survives cap ahead of older rolled-back (`ct2.node`) and is persisted.
    const keptSnaps = capped.store.db.query<{ node: string }, [string]>("SELECT node FROM snapshot WHERE user = ? AND kind = 'cache'").all(capped.s.id).map((r) => r.node);
    expect(keptSnaps).toEqual([ct4.node]);
  } finally {
    capped.store.close();
  }
});

test("real Workers pool preserves deterministic StoreInputError and JoinedTurnError identity/fields across serialization without retries or replay", async () => {
  const file = join(folder, "real-worker-errors.db");
  const workers = new Workers({ threads: 1, name: "p412-errors", log: lineLog(() => {}) });
  let workerCalls = 0;
  let joinBeforeNextStartOf: (() => void) | null = null;
  const away = {
    path: file,
    run: (brief: StoreBrief, job: FoldJob) => {
      workerCalls++;
      if ("startOf" in job && joinBeforeNextStartOf !== null) {
        const trigger = joinBeforeNextStartOf;
        joinBeforeNextStartOf = null;
        trigger();
      }
      return workers.run("fold", { brief, job });
    },
  };
  let now = 500;
  const ts = testStore({ db: file, away, workerFoldAt: 2, snapshotEvery: 1000, turnStatesKept: 0, now: () => ++now });
  try {
    ts.s.putWorld(ts.revision, ts.world);
    // 1. Missing world revision on a cold `headState` and cold `stateAt` through real `Workers`:
    //    deterministic `StoreInputError` crosses structured clone with class and message intact, 1 worker attempt, zero retries.
    ts.s.createChat({ id: "c-missing", revision: ts.revision });
    const tm = play(ts.s, "c-missing", "mm1", "Turn before missing world.", 1, engine(tick(5), tick(5), tick(5)));
    ts.s.createChat({ id: "c-missing-empty", revision: ts.revision });
    ts.store.db.run("DELETE FROM world_part WHERE file = ?", [`rev/${ts.revision}.json`]);
    ts.store.dropCaches();

    workerCalls = 0;
    let emptyRuns = 0;
    const emptyErr = await ts.store
      .afar(() => {
        emptyRuns++;
        return ts.s.headState("c-missing-empty");
      })
      .then(() => null, (e: unknown) => e);
    expect(emptyErr).toBeInstanceOf(StoreInputError);
    expect(emptyErr).not.toBeInstanceOf(FoldAwayFailed);
    expect((emptyErr as StoreInputError).message).toContain(`the world revision ${ts.revision} is not available`);
    expect(workerCalls).toBe(1);
    expect(emptyRuns).toBe(1);

    workerCalls = 0;
    let nodeRuns = 0;
    const nodeErr = await ts.store
      .afar(() => {
        nodeRuns++;
        return ts.s.stateAt(tm.id);
      })
      .then(() => null, (e: unknown) => e);
    expect(nodeErr).toBeInstanceOf(StoreInputError);
    expect(nodeErr).not.toBeInstanceOf(FoldAwayFailed);
    expect((nodeErr as StoreInputError).message).toContain(`the world revision ${ts.revision} is not available`);
    expect(workerCalls).toBe(1);
    expect(nodeRuns).toBe(1);

    // 2. Concurrent `joinTurn` before a real worker executes `startOf` preserves `JoinedTurnError` identity and `.turn`/`.joined` fields.
    ts.s.putWorld(ts.revision, ts.world);
    ts.s.createChat({ id: "c-join", revision: ts.revision });
    const t1 = play(ts.s, "c-join", "mj1", "First turn.", 1, engine(tick(5)));
    ts.s.addChanges(t1.id, engine(tick(5), tick(5), tick(5)).map((c) => ({ ...c, job: "j-join" })));
    ts.s.endJob("j-join");
    const held = ts.s.beginTurn({ chat: "c-join", kind: "continue", target: null });
    // Warm `t1.node` so `startOf(held.id)` immediately offloads `{ startOf: held.id }` to the real worker.
    ts.s.stateAt(t1.id);

    workerCalls = 0;
    let startRuns = 0;
    let sideEffects = 0;
    joinBeforeNextStartOf = () => {
      ts.s.joinTurn(held.id, t1.id);
    };
    const joinErr = await ts.store
      .afar(() => {
        startRuns++;
        const out = ts.s.startOf(held.id);
        sideEffects++;
        return out;
      })
      .then(() => null, (e: unknown) => e);
    expect(joinErr).toBeInstanceOf(JoinedTurnError);
    expect(joinErr).toBeInstanceOf(StoreInputError);
    expect(joinErr).not.toBeInstanceOf(FoldAwayFailed);
    expect((joinErr as JoinedTurnError).turn).toBe(held.id);
    expect((joinErr as JoinedTurnError).joined).toBe(t1.id);
    expect(workerCalls).toBe(1);
    expect(startRuns).toBe(1);
    expect(sideEffects).toBe(0);

    // 3. Persistent non-domain worker failure (unreadable DB path) still runs bounded retries and surfaces `FoldAwayFailed`.
    const brokenAway = {
      path: join(folder, "does-not-exist-dir", "missing.db"),
      run: (brief: StoreBrief, job: FoldJob) => {
        workerCalls++;
        return workers.run("fold", { brief, job });
      },
    };
    const brokenTs = testStore({ db: file, away: brokenAway, workerFoldAt: 2, snapshotEvery: 1000, turnStatesKept: 0 });
    try {
      workerCalls = 0;
      const failErr = await brokenTs.store.afar(() => brokenTs.s.headState("c-join")).then(() => null, (e: unknown) => e);
      expect(failErr).toBeInstanceOf(FoldAwayFailed);
      expect((failErr as FoldAwayFailed).reason).toBe("worker_failed");
      expect(workerCalls).toBe(3); // 1 initial + 2 bounded retries
    } finally {
      brokenTs.store.close();
    }
  } finally {
    ts.store.close();
    await workers.close();
  }
});

test("real Workers pool with statesPerChat=1 hits mark-verified full head cache in withOwner before foldNode across awayAgain, inStretches, afar, jobs flag, and invalidation", async () => {
  const file = join(folder, "real-worker-head-cache.db");
  const workers = new Workers({ threads: 1, name: "p412-head", log: lineLog(() => {}) });
  const jobsRun: FoldJob[] = [];
  const away = {
    path: file,
    run: (brief: StoreBrief, job: FoldJob) => {
      jobsRun.push(job);
      return workers.run("fold", { brief, job });
    },
  };
  let now = 1_000;
  const ts = testStore({ db: file, away, statesPerChat: 1, workerFoldAt: 2, snapshotEvery: 1000, turnStatesKept: 0, now: () => ++now });
  try {
    ts.s.putWorld(ts.revision, ts.world);
    ts.s.createChat({ id: "c", revision: ts.revision });
    const start = ts.s.headState("c").state.world.clock;
    // Turn adds 4 changes (+40), trailing owner changes add 3 (+30), ended pending job adds 3 (+300).
    const t1 = play(ts.s, "c", "m1", "Turn one.", 1, engine(tick(10), tick(10), tick(10), tick(10)));
    ts.s.addOwnerChanges("c", engine(tick(10), tick(10), tick(10)));
    ts.s.addChanges(t1.id, engine(tick(100), tick(100), tick(100)).map((c) => ({ ...c, job: "j1" })));
    ts.s.endJob("j1");

    // 1. `awayAgain` at `statesPerChat=1`: succeeds without node<->head eviction ping-pong, and warm repeat makes 0 worker calls.
    ts.store.dropCaches();
    jobsRun.length = 0;
    const head1 = await awayAgain(async () => ts.s.headState("c"));
    expect(head1.state.world.clock).toBe(start + 70);
    expect(jobsRun.some((j) => "head" in j && !j.jobs)).toBe(true);

    jobsRun.length = 0;
    const head1Warm = await awayAgain(async () => ts.s.headState("c"));
    expect(head1Warm.state.world.clock).toBe(start + 70);
    expect(jobsRun).toEqual([]);

    // 2. `jobs` flag separation under the same chat mark: `afterHead` (`jobs: true`) does NOT hit the `jobs: false` head cache.
    jobsRun.length = 0;
    const after1 = await awayAgain(async () => ts.s.afterHead("c"));
    expect(after1.state.state.world.clock).toBe(start + 370);
    expect(jobsRun.some((j) => "head" in j && j.jobs)).toBe(true);

    jobsRun.length = 0;
    const after1Warm = await awayAgain(async () => ts.s.afterHead("c"));
    expect(after1Warm.state.state.world.clock).toBe(start + 370);
    expect(jobsRun).toEqual([]);

    // 3. `inStretches` at `statesPerChat=1` reading both `headState` (`jobs: false`) and `afterHead` (`jobs: true`).
    ts.store.dropCaches();
    const stretchClocks = await inStretches([false, true], (withJobs) => (withJobs ? ts.s.afterHead("c").state.state.world.clock : ts.s.headState("c").state.world.clock));
    expect(stretchClocks).toEqual([start + 70, start + 370]);

    // 4. `Store.afar` at `statesPerChat=1`: cold read succeeds, warm second `afar` hits full head cache with 0 worker calls.
    ts.store.dropCaches();
    jobsRun.length = 0;
    expect((await ts.store.afar(() => ts.s.headState("c"))).state.world.clock).toBe(start + 70);
    expect(jobsRun.length).toBeGreaterThan(0);

    jobsRun.length = 0;
    expect((await ts.store.afar(() => ts.s.headState("c"))).state.world.clock).toBe(start + 70);
    expect(jobsRun).toEqual([]);

    // 5. Mark invalidation: new owner change invalidates `headState`, and new ended job invalidates `afterHead` without colliding with `headState`.
    ts.s.addOwnerChanges("c", engine(tick(5)));
    expect((await ts.store.afar(() => ts.s.headState("c"))).state.world.clock).toBe(start + 75);

    ts.s.addChanges(t1.id, engine(tick(100)).map((c) => ({ ...c, job: "j2" })));
    ts.s.endJob("j2");
    expect((await ts.store.afar(() => ts.s.afterHead("c"))).state.state.world.clock).toBe(start + 475);
    expect((await ts.store.afar(() => ts.s.headState("c"))).state.world.clock).toBe(start + 75);

    // 6. Advancing `head` with a new turn invalidates the prior node's head cache cleanly.
    play(ts.s, "c", "m2", "Turn two.", 2, engine(tick(10), tick(10), tick(10)));
    expect((await ts.store.afar(() => ts.s.headState("c"))).state.world.clock).toBe(start + 505);
  } finally {
    ts.store.close();
    await workers.close();
  }
});

test("typed HTTP GET routes through real startServer and real Workers pool return 409 for worker-side JoinedTurnError without replay and 200 for statesPerChat=1 head/jobs reads", async () => {
  const file = join(folder, "real-http-store.db");
  const bed = await makeBed();
  let ts: ReturnType<typeof testStore> | null = null;
  try {
    const app = await bed.open();
    let now = 2_000;
    let joinBeforeNextStartOf: (() => void) | null = null;
    ts = testStore({
      db: file,
      statesPerChat: 1,
      workerFoldAt: 2,
      snapshotEvery: 1000,
      turnStatesKept: 0,
      now: () => ++now,
      away: {
        path: file,
        run: (brief, job) => {
          if ("startOf" in job && joinBeforeNextStartOf !== null) {
            const trigger = joinBeforeNextStartOf;
            joinBeforeNextStartOf = null;
            trigger();
          }
          return app.workers.run("fold", { brief, job });
        },
      },
    });
    const { store, s: u, world, revision } = ts;
    u.putWorld(revision, world);
    u.createChat({ id: "c", revision });
    const start = u.headState("c").state.world.clock;
    const t1 = play(u, "c", "m1", "Turn one.", 1, engine(tick(10), tick(10), tick(10), tick(10)));
    u.addOwnerChanges("c", engine(tick(10), tick(10), tick(10)));
    u.addChanges(t1.id, engine(tick(100), tick(100), tick(100)).map((c) => ({ ...c, job: "j1" })));
    u.endJob("j1");
    const held = u.beginTurn({ chat: "c", kind: "continue", target: null });
    const held2 = u.beginTurn({ chat: "c", kind: "continue", target: null });

    let startHandlerRuns = 0;
    let startSideEffects = 0;
    let directStartRuns = 0;
    let directSideEffects = 0;
    app.routes.add("p412", [
      route({
        method: "GET",
        path: "/api/v1/probe/p412/start/:turn",
        access: "page",
        group: "service",
        does: "Reads a turn starting state off-thread via Store.afar.",
        joined: true,
        reply: shape.object({ clock: shape.whole() }),
        handle: async ({ params }) => {
          startHandlerRuns++;
          const folded = await store.afar(() => u.startOf(params.turn ?? ""));
          startSideEffects++;
          return { clock: folded.state.world.clock };
        },
      }),
      route({
        method: "GET",
        path: "/api/v1/probe/p412/start-direct/:turn",
        access: "page",
        group: "service",
        does: "Reads a turn starting state directly under server GET awayAgain.",
        joined: true,
        reply: shape.object({ clock: shape.whole() }),
        handle: ({ params }) => {
          directStartRuns++;
          const folded = u.startOf(params.turn ?? "");
          directSideEffects++;
          return { clock: folded.state.world.clock };
        },
      }),
      route({
        method: "GET",
        path: "/api/v1/probe/p412/head/:chat",
        access: "page",
        group: "service",
        does: "Reads a chat head state under the server GET awayAgain guard.",
        query: { jobs: shape.optional(shape.yesNo()) },
        reply: shape.object({ clock: shape.whole() }),
        handle: ({ params, query }) => {
          const chat = params.chat ?? "";
          const clock = query.jobs === true ? u.afterHead(chat).state.state.world.clock : u.headState(chat).state.world.clock;
          return { clock };
        },
      }),
    ]);

    const server = await app.start();
    const page = bearer(await makeKey(app, "web"));

    // 1. Concurrent `joinTurn` during real worker `startOf` yields typed HTTP 409 `{ joined: { turn, joined } }` with zero replay / zero side effects / zero 500 logs.
    u.stateAt(t1.id);
    joinBeforeNextStartOf = () => {
      u.joinTurn(held.id, t1.id);
    };
    const joinedRes = await fetch(`${server.url}/api/v1/probe/p412/start/${held.id}`, { headers: page });
    expect(joinedRes.status).toBe(JOINED_STATUS);
    expect(joinedRes.headers.get("cache-control")).toBe("no-store");
    expect(await joinedRes.json()).toEqual({ joined: { turn: held.id, joined: t1.id } });
    expect(startHandlerRuns).toBe(1);
    expect(startSideEffects).toBe(0);
    expect(bed.logs.filter((line) => line.includes(" error "))).toEqual([]);

    // 1b. Same worker-side `JoinedTurnError` under server `awayAgain` directly (no `Store.afar` wrapper) returns 409 without replay.
    u.stateAt(t1.id);
    joinBeforeNextStartOf = () => {
      u.joinTurn(held2.id, t1.id);
    };
    const directJoinedRes = await fetch(`${server.url}/api/v1/probe/p412/start-direct/${held2.id}`, { headers: page });
    expect(directJoinedRes.status).toBe(JOINED_STATUS);
    expect(directJoinedRes.headers.get("cache-control")).toBe("no-store");
    expect(await directJoinedRes.json()).toEqual({ joined: { turn: held2.id, joined: t1.id } });
    expect(directStartRuns).toBe(1);
    expect(directSideEffects).toBe(0);
    expect(bed.logs.filter((line) => line.includes(" error "))).toEqual([]);

    // 2. Typed HTTP GET routes exercising server `awayAgain` at `statesPerChat=1`, `jobs` flag separation, and invalidation.
    store.dropCaches();
    const headRes = await fetch(`${server.url}/api/v1/probe/p412/head/c`, { headers: page });
    expect(headRes.status).toBe(200);
    expect(await headRes.json()).toEqual({ clock: start + 70 });

    const jobsRes = await fetch(`${server.url}/api/v1/probe/p412/head/c?jobs=true`, { headers: page });
    expect(jobsRes.status).toBe(200);
    expect(await jobsRes.json()).toEqual({ clock: start + 370 });

    u.addOwnerChanges("c", engine(tick(5)));
    const updatedRes = await fetch(`${server.url}/api/v1/probe/p412/head/c`, { headers: page });
    expect(updatedRes.status).toBe(200);
    expect(await updatedRes.json()).toEqual({ clock: start + 75 });
  } finally {
    ts?.store.close();
    await bed.remove();
  }
});

test("real Workers pool never installs a pre-rebase head fold under a post-rebase row.head when concurrent same-tail sync leaves fold_mark unchanged", async () => {
  const file = join(folder, "real-worker-head-rebase.db");
  const workers = new Workers({ threads: 1, name: "p412-head-rebase", log: lineLog(() => {}) });
  const jobsRun: FoldJob[] = [];
  let rebaseBeforeHeadJob: (() => void) | null = null;
  const away = {
    path: file,
    run: (brief: StoreBrief, job: FoldJob) => {
      jobsRun.push(job);
      if ("head" in job && rebaseBeforeHeadJob !== null) {
        const trigger = rebaseBeforeHeadJob;
        rebaseBeforeHeadJob = null;
        trigger();
      }
      return workers.run("fold", { brief, job });
    },
  };
  let now = 3_000;
  const ts = testStore({ db: file, away, statesPerChat: 1, workerFoldAt: 2, snapshotEvery: 1000, turnStatesKept: 0, now: () => ++now });
  try {
    ts.s.putWorld(ts.revision, ts.world);
    ts.s.createChat({ id: "c", revision: ts.revision });
    const start = ts.s.headState("c").state.world.clock;
    play(ts.s, "c", "m1", "Start.", 1, engine(tick(10)));
    play(ts.s, "c", "m2", "Swipe A.", 2, engine(tick(10), tick(10), tick(10)));
    play(ts.s, "c", "m2", "Swipe B.", 12, engine(tick(100), tick(100), tick(100)), { target: "m2" });
    ts.s.sync("c", shown(["u1", "a"], ["m1", "Start.", 1], ["u2", "b"], ["m2", "Swipe A.", 2]));
    const t3 = play(ts.s, "c", "m3", "End.", 3, engine(tick(5), tick(5), tick(5)));
    ts.s.sync("c", shown(["u1", "a"], ["m1", "Start.", 1], ["u2", "b"], ["m2", "Swipe A.", 2], ["u3", "c"], ["m3", "End.", 3]));
    // Trailing owner changes exceed `workerFoldAt` (2) so `headState` dispatches a `{ head, node }` job.
    ts.s.addOwnerChanges("c", engine(tick(1), tick(1), tick(1)));

    const headA = ts.s.chat("c")?.head ?? null;
    expect(headA).not.toBeNull();
    const markBefore = ts.store.markOf(ts.s.id, "c");
    const keyBefore = ts.s.stateKey("c", null);

    // Warm `headA` so the first offload is `{ head: "c", node: headA, jobs: false }`, then race a same-tail swipe rebase right before the worker runs.
    ts.store.dropCaches();
    ts.s.stateAt(t3.id);
    jobsRun.length = 0;
    let headB: string | null = null;
    rebaseBeforeHeadJob = () => {
      ts.s.sync("c", shown(["u1", "a"], ["m1", "Start.", 1], ["u2", "b"], ["m2", "Swipe B.", 12], ["u3", "c"], ["m3", "End.", 3]));
      headB = ts.s.chat("c")?.head ?? null;
    };

    const afarFolded = await ts.store.afar(() => ts.s.headState("c"));
    expect(headB).not.toBeNull();
    expect(headB).not.toBe(headA);
    expect(ts.store.markOf(ts.s.id, "c")).toBe(markBefore);
    expect(ts.s.stateKey("c", null)).not.toBe(keyBefore);
    // Worker ran `{ head: "c", node: headA }` first, installed it ONLY under `headA`, and retry resolved true post-rebase `headB`.
    expect(jobsRun.some((j) => "head" in j && j.node === headA)).toBe(true);
    expect(jobsRun.some((j) => "head" in j && j.node === headB)).toBe(true);
    expect(afarFolded.node).toBe(headB);
    expect(afarFolded.state.world.clock).toBe(start + 328);

    // Same concurrent race from cold under `awayAgain` (flipping back `headB -> headA` while `fold_mark` stays unchanged).
    ts.store.dropCaches();
    jobsRun.length = 0;
    rebaseBeforeHeadJob = () => {
      ts.s.sync("c", shown(["u1", "a"], ["m1", "Start.", 1], ["u2", "b"], ["m2", "Swipe A.", 2], ["u3", "c"], ["m3", "End.", 3]));
    };
    const againFolded = await awayAgain(async () => ts.s.headState("c"));
    expect(ts.store.markOf(ts.s.id, "c")).toBe(markBefore);
    expect(ts.s.stateKey("c", null)).toBe(keyBefore);
    expect(jobsRun.some((j) => "head" in j && j.node === headB)).toBe(true);
    expect(jobsRun.some((j) => "head" in j && j.node === headA)).toBe(true);
    expect(againFolded.node).toBe(headA);
    expect(againFolded.state.world.clock).toBe(start + 58);
  } finally {
    ts.store.close();
    await workers.close();
  }
});

test("a missing, failed or repeatedly refused fold leaves no writes and releases the next writer", async () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE marks (n INTEGER)");
  const queue = new WriteQueue(db, 10);
  try {
    for (const reason of ["unavailable", "worker_failed", "repeated_refusal"] as const) {
      let attempts = 0;
      const refused = queue.run(() => {
        attempts++;
        db.run("INSERT INTO marks VALUES (1)");
        throw new FoldAway({ user: USER, node: "pier" }, null, {
          awayFor: () => reason === "unavailable" ? null : reason === "worker_failed" ? Promise.reject(new Error("failed")) : Promise.resolve(),
        });
      }).catch((error: unknown) => error);
      const next = queue.run(() => db.run("INSERT INTO marks VALUES (2)"));
      const error = await refused;
      expect(error).toBeInstanceOf(WriteRefused);
      expect(error).toMatchObject({ reason, retryable: true });
      expect(attempts).toBe(reason === "repeated_refusal" ? 4 : 1);
      await next;
    }
    expect(db.query("SELECT n FROM marks").values()).toEqual([[2], [2], [2]]);
  } finally {
    await queue.close();
    db.close();
  }
});

test("changed input, Stop and close fence a completed worker before any replay", async () => {
  for (const action of ["change", "abort", "close"] as const) {
    const file = join(folder, action + ".db");
    const db = new Database(file, { create: true });
    db.run("CREATE TABLE marks (n INTEGER)");
    const other = new Database(file);
    const queue = new WriteQueue(db, 10);
    const began = Promise.withResolvers<void>();
    const fold = Promise.withResolvers<void>();
    const stop = new AbortController();
    let attempts = 0;
    try {
      const refused = queue.run(() => {
        db.run("INSERT INTO marks VALUES (1)");
        if (++attempts === 1) throw new FoldAway({ user: USER, node: "pier" }, null, {
          awayFor: () => { began.resolve(); return fold.promise; },
        });
      }, "mark", stop.signal).catch((error: unknown) => error);
      const next = queue.run(() => db.run("INSERT INTO marks VALUES (2)"));
      await began.promise;
      expect(db.inTransaction).toBe(false);
      if (action === "change") other.run("INSERT INTO marks VALUES (3)");
      if (action === "abort") {
        stop.abort();
        await next;
      }
      if (action === "close") void queue.close();
      fold.resolve();
      const error = await refused;
      if (action === "change") expect(error).toMatchObject({ reason: "stale" });
      if (action === "abort") expect(error).toBe(stop.signal.reason);
      if (action === "close") expect(error).toBeInstanceOf(WritesClosed);
      await next;
      expect(attempts).toBe(1);
      expect(db.query("SELECT n FROM marks").values()).toEqual(action === "change" ? [[3], [2]] : [[2]]);
    } finally {
      fold.resolve();
      await queue.close();
      other.close();
      db.close();
    }
  }
});

test("a write that queued another effect is not replayed and the next cheap write still lands once", async () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE marks (n INTEGER)");
  const queue = new WriteQueue(db, 10);
  let attempts = 0;
  let folded = false;
  let nested: Promise<unknown> | undefined;
  try {
    const result = queue.run(() => {
      attempts++;
      db.run("INSERT INTO marks VALUES (1)");
      nested = queue.run(() => db.run("INSERT INTO marks VALUES (3)")).catch((error: unknown) => error);
      throw new FoldAway({ user: USER, node: "pier" }, null, { awayFor: async () => { folded = true; } });
    }).catch((error: unknown) => error);
    const later = queue.run(() => db.run("INSERT INTO marks VALUES (2)"));
    expect(await result).toBeInstanceOf(WriteRefused);
    expect(await nested).toBeInstanceOf(WriteRefused);
    await later;
    expect(folded).toBe(false);
    expect(attempts).toBe(1);
    expect(db.query("SELECT n FROM marks").values()).toEqual([[2]]);
  } finally {
    await queue.close();
    db.close();
  }
});
