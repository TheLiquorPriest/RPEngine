// Guarded off-thread reads across `src/play/` and `PlayService.due` / `turnDue` (Patch 3.2.2.4.12):
// proves over-bar cold folds offload pure-CPU `foldSteps()` via `StoreOptions.offloadFold`, async I/O and writes are never replayed,
// small held-state caches preserve spans, order, quest trails, path events and stale-mark consistency without
// whole-walk thrash or mixed pre/post-write output, bounded stale retries reject under continuous writes, and
// concurrent `GET /api/v1/status` stays responsive in an in-process `openApp` rig. Every name, chat and turn here is invented.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { Scope } from "rp-harness/contracts";
import { dataPaths, lineLog, LiveHub, openApp, WriteQueue } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf, prepareDataFolder } from "../../src/app/config";
import { shippedTexts } from "../../src/iface/texts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { PlayService, type PlayDeps } from "../../src/play";
import { turnDue } from "../../src/play/due";
import { changeWords, gmReads, gmThingsOps } from "../../src/play/gm-read";
import { mapTravelRoutes } from "../../src/play/map-travel";
import { mapWalkRoutes } from "../../src/play/map-walk";
import { OwnService } from "../../src/play/own";
import { pathEventsBefore } from "../../src/play/path-events";
import { TAP_DEFAULTS } from "../../src/play/settings";
import { thingsOps } from "../../src/play/things";
import { QUEST_STORE_AREA } from "../../src/quests";
import { CAST_STORE_AREA } from "../../src/cast";
import { PLACE_STORE_AREA } from "../../src/places";
import { STORY_STORE_AREA } from "../../src/story";
import { hashJson } from "../../src/shared/hash";
import { MAP_DEFAULTS } from "../../src/shared/map-config";
import { JoinedTurnError, openStore, readPart, storedWorlds, type ChangeInput, type Store, type TurnRow } from "../../src/store";
import { STORE_OPS } from "../../src/store/types";
import type { OffloadFoldInput } from "../../src/store/away";
import { foldSteps } from "../../src/store/fold";
import { openRpePgPool, PgDb } from "../../src/store/postgres";
import { keepCarriedRun } from "../../src/turn/runs";
import { Requests } from "../../src/turn/requests";
import { callRoute } from "../app/call";
import { openTestPgDb } from "../helpers/pg-test";
import { CHAT, GUIDANCE, registry, USER } from "./bed";

const ALL_AREAS = [STORY_STORE_AREA, CAST_STORE_AREA, PLACE_STORE_AREA, QUEST_STORE_AREA] as const;
const NO_LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const PLAY_PART = readPart(readFileSync(join(GUIDANCE, ".prompts", "play-answers.md"), "utf8"));
const SAY = (line: string, fields: Record<string, unknown> = {}): string => PLAY_PART.lines.get(line)?.render(PLAY_PART.header, fields) ?? "";

const rootDir = mkdtempSync(join(tmpdir(), "rpe-play-due-offthread-"));
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
afterAll(() => rmSync(rootDir, { recursive: true, force: true }));

function guardWarnings(logs: readonly string[]): string[] {
  return logs.filter(
    (m) =>
      m.includes("A fold over the bar ran on RPE's thread") ||
      m.includes("A long fold could not run on a worker thread"),
  );
}

function engineChange(value: ChangeInput["value"]): ChangeInput {
  const op = typeof value === "object" && value !== null && !Array.isArray(value) && typeof value.type === "string" ? value.type : "set";
  return { lane: "engine", op, value, by: "author", source: "author" };
}

async function openPlayFixture(_name: string, options: { workerFoldAt: number; snapshotEvery: number; statesPerChat?: number; onAway?: (job: OffloadFoldInput) => Promise<void> | void }) {
  const pg = await openTestPgDb();
  const db = pg.db;

  let nowMs = 1_700_000_000_000;
  const now = (): number => (nowMs += 100);
  const jobs: OffloadFoldInput[] = [];
  const logs: string[] = [];
  let store!: Store;

  store = openStore({
    db,
    registry: registry(),
    worlds: storedWorlds(db),
    areas: ALL_AREAS,
    offloadFold: async (input) => {
      jobs.push(input);
      const res = foldSteps(store.envOf(input.user), input.start, input.steps);
      await options.onAway?.(input);
      return { ...res, snapshots: [] };
    },
    now,
    workerFoldAt: options.workerFoldAt,
    snapshotEvery: options.snapshotEvery,
    ...(options.statesPerChat === undefined ? {} : { statesPerChat: options.statesPerChat }),
    turnStatesKept: 0,
    log: (message) => logs.push(message),
  });
  const writes = new WriteQueue(db, 10);
  store.projections.enqueue = (write, label) => writes.run(write, label);
  const live = new LiveHub({ queueEvents: 64, now: () => 0 });
  const requests = new Requests(db, writes, () => undefined);
  let settingsCalls = 0;
  let writeChatSettingCalls = 0;

  const deps: PlayDeps = {
    store,
    writes,
    live,
    db,
    guidance: GUIDANCE,
    texts: () => shippedTexts(),
    turning: () => false,
    settings: async () => {
      settingsCalls++;
      return { dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS };
    },
    requests,
    lumiverse: () => {
      throw new Error("no lumiverse");
    },
    writeChatSetting: async () => {
      writeChatSettingCalls++;
    },
    log: NO_LOG,
  };
  const service = new PlayService(deps);

  cleanups.push(async () => {
    await store.projections.settled();
    await writes.close();
    store.close();
    await pg.close();
  });

  const makeWorld = async (template = "modern_slice_of_life") => {
    const doc = STARTER_WORLDS[template]?.(template, template);
    if (doc === undefined) throw new Error(`missing starter ${template}`);
    const revision = hashJson(doc);
    await writes.run(async () => {
      const s = store.user(USER);
      await s.putWorld(revision, doc);
      await s.createChat({ id: CHAT, world: doc.id, revision });
    });
    return { doc, revision };
  };

  let msgN = 0;
  const playTurn = async (changes: ChangeInput[]): Promise<TurnRow> => {
    const s = store.user(USER);
    const begun = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "normal" }));
    if (changes.length > 0) await writes.run(() => s.addChanges(begun.id, changes));
    const msg = `msg-due-${++msgN}`;
    return await writes.run(() => s.tieTurn(begun.id, { message: msg, hash: `hash-${msg}`, date: msgN }));
  };

  return {
    connectionUrl: pg.connectionUrl,
    db,
    store,
    writes,
    live,
    deps,
    service,
    jobs,
    logs,
    makeWorld,
    playTurn,
    counts: () => ({ settingsCalls, writeChatSettingCalls }),
    resetCounts: () => {
      settingsCalls = 0;
      writeChatSettingCalls = 0;
      jobs.length = 0;
      logs.length = 0;
    },
  };
}

function openNoWorkerService(connectionUrl: string): { store: Store; service: PlayService; close: () => Promise<void> } {
  const pool = openRpePgPool(connectionUrl, { max: 4 });
  const db = new PgDb(pool, true);
  const store = openStore({ db, registry: registry(), worlds: storedWorlds(db), areas: ALL_AREAS, turnStatesKept: 0 });
  const writes = new WriteQueue(db, 10);
  const live = new LiveHub({ queueEvents: 64, now: () => 0 });
  const requests = new Requests(db, writes, () => undefined);
  const service = new PlayService({
    store,
    writes,
    live,
    db,
    guidance: GUIDANCE,
    texts: () => shippedTexts(),
    turning: () => false,
    settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }),
    requests,
    lumiverse: () => {
      throw new Error("no lumiverse");
    },
    writeChatSetting: async () => {},
    log: NO_LOG,
  });
  return {
    store,
    service,
    close: async () => {
      await writes.close();
      store.close();
      await db.close();
    },
  };
}

describe("PlayService.due and turnDue", () => {
  test("guards both over-bar and merely-cold snapshot reads via Store.afar, preserves spans/order/repeated parity, isolates async I/O, and never masks refusals", async () => {
    const f = await openPlayFixture("due-over-bar-and-cold", { workerFoldAt: 30, snapshotEvery: 5 });
    await f.makeWorld("modern_slice_of_life");
    const turns: TurnRow[] = [];
    // Turns 1..4 accumulate > 30 changes with no prior snapshot -> over-bar (startOf(turn 4) folds 31 > 30 changes).
    for (let i = 1; i <= 4; i++) {
      const batch: ChangeInput[] = Array.from({ length: i === 1 ? 11 : 10 }, () => engineChange({ type: "clock", minutes: 10, cause: "advance" }));
      if (i === 4) {
        batch.push(engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: "alder_automotive" }));
      }
      turns.push(await f.playTurn(batch));
    }
    // Turn 5 gets a stored snapshot; Turn 6 has only 3 changes (<= workerFoldAt 30) -> merely cold when caches drop.
    turns.push(await f.playTurn([engineChange({ type: "clock", minutes: 30, cause: "advance" })]));
    await f.writes.run(async () => {
      await f.store.user(USER).stateAt(turns[4]!.id);
      await f.store.user(USER).storeHeld();
    });
    turns.push(
      await f.playTurn([
        engineChange({ type: "clock", minutes: 1440, cause: "advance" }),
        engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: "alder_automotive" }),
        engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: "bluebird_coffee" }),
      ]),
    );

    const baseline = openNoWorkerService(f.connectionUrl);
    cleanups.push(() => baseline.close());

    // 1. Over-bar read (turn 4, > 30 changes from chat start).
    f.store.dropCaches();
    f.resetCounts();
    const overBar = await f.service.due(USER, CHAT, turns[3]!.id);
    const overBarBase = await baseline.service.due(USER, CHAT, turns[3]!.id);
    expect(overBar).toEqual(overBarBase);
    expect(overBar.span).not.toBeNull();
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(f.counts().settingsCalls).toBe(1);
    expect(guardWarnings(f.logs)).toEqual([]);

    // 2. Merely cold read (turn 6, 3 changes <= workerFoldAt 30 after stored snapshot at turn 5).
    f.store.dropCaches();
    f.resetCounts();
    const cold = await f.service.due(USER, CHAT, turns[5]!.id);
    const coldBase = await baseline.service.due(USER, CHAT, turns[5]!.id);
    expect(cold).toEqual(coldBase);
    expect(cold.items.length).toBeGreaterThan(0);
    const marcus = cold.items.find((item) => item.words.startsWith("Marcus Delgado is due at "));
    expect(marcus?.changes).toHaveLength(2);
    expect(await f.store.projections.turnDue(USER, CHAT, turns[5]!.id, 50)).toBeDefined();
    expect(f.jobs).toHaveLength(0);
    expect(f.counts().settingsCalls).toBe(1);
    expect(guardWarnings(f.logs)).toEqual([]);

    // 3. Repeated request hits warm cache with 0 additional worker jobs and identical result.
    const jobsAfterCold = f.jobs.length;
    const repeated = await f.service.due(USER, CHAT, turns[5]!.id);
    expect(repeated).toEqual(cold);
    expect(f.jobs.length).toBe(jobsAfterCold);

    // 4. Refusals propagate without masking: unknown turn -> 404, joined turn -> JoinedTurnError.
    await expect(f.service.due(USER, CHAT, "turn-missing")).rejects.toMatchObject({ status: 404 });
    const openCont = await f.writes.run(() => f.store.user(USER).beginTurn({ chat: CHAT, kind: "continue" }));
    await f.writes.run(() => f.store.user(USER).joinTurn(openCont.id, turns[5]!.id));
    await expect(f.service.due(USER, CHAT, openCont.id)).rejects.toBeInstanceOf(JoinedTurnError);
  });

  test("turnDue runs in one guarded closure under small cache and stays consistent when a concurrent write lands mid-fold", async () => {
    let injectWrite: (() => Promise<void>) | null = null;
    const f = await openPlayFixture("due-small-cache-stale", {
      workerFoldAt: 2,
      snapshotEvery: 10_000,
      statesPerChat: 1,
      onAway: async () => {
        const hook = injectWrite;
        injectWrite = null;
        await hook?.();
      },
    });
    await f.makeWorld("modern_slice_of_life");
    const turns: TurnRow[] = [];
    for (let i = 1; i <= 5; i++) {
      turns.push(
        await f.playTurn([
          engineChange({ type: "clock", minutes: 30, cause: "advance" }),
          engineChange({ type: "clock", minutes: 30, cause: "advance" }),
          engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: i % 2 === 0 ? "alder_automotive" : "bluebird_coffee" }),
        ]),
      );
    }
    // Pick a non-head turn so turnDue genuinely folds startOf(target) (9 > 2) and stateAt(target) (3 > 2) rather than reading the head projection.
    const target = turns[3]!;
    const baseline = openNoWorkerService(f.connectionUrl);
    cleanups.push(() => baseline.close());

    // 1. Cold read with statesPerChat: 1 (< 2 states needed in one closure; served by the bounded per-call overlay) where both startOf(target) and stateAt(target) exceed workerFoldAt (2).
    f.store.dropCaches();
    f.resetCounts();
    const res = await turnDue(f.store, USER, target.id, 50, SAY);
    expect(res.span).not.toBeNull();
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(f.jobs.length).toBeLessThanOrEqual(2);
    expect(guardWarnings(f.logs)).toEqual([]);
    expect(res).toEqual(await turnDue(baseline.store, USER, target.id, 50, SAY));

    // 2. Concurrent write lands after startOf folds -> turnDue folds the updated target atomically in one closure without mixing spans/changes.
    const beforeSpan = res.span!;
    f.store.dropCaches();
    f.resetCounts();
    injectWrite = async () => {
      await f.store.user(USER).takeBack(target.id, 0);
    };
    const updated = await turnDue(f.store, USER, target.id, 50, SAY);
    expect(updated.span).not.toBeNull();
    expect(updated.span!.to).not.toBe(beforeSpan.to);
    expect(f.jobs.length).toBeGreaterThanOrEqual(1);
    expect(guardWarnings(f.logs)).toEqual([]);
    expect(updated).toEqual(await turnDue(baseline.store, USER, target.id, 50, SAY));
  });

  test("chatView never mixes old folded state with new quest trails, bounds stale retries on view and headWithPath, and pathEventsBefore projects ancestor missedCache by foldKey", async () => {
    let onAwayJob: ((job: OffloadFoldInput) => Promise<void> | void) | null = null;
    const f = await openPlayFixture("bounded-retries-and-projections", {
      workerFoldAt: 2,
      snapshotEvery: 10_000,
      statesPerChat: 3,
      onAway: (job) => onAwayJob?.(job),
    });
    const { doc } = await f.makeWorld("modern_slice_of_life");
    const trackId = Object.keys(doc.tracks)[0]!;
    const track = doc.tracks[trackId]!;
    const stageIds = Object.keys(track.stages).filter((k) => k !== track.start);
    const stage1 = stageIds[0] ?? track.start;
    const stage2 = stageIds[1] ?? stage1;

    const turns: TurnRow[] = [];
    for (let i = 1; i <= 5; i++) {
      if (i === 2 && stage1 !== track.start) {
        // Place the initial quest stage move as an owner change before turn 2 so `trailsOf` -> `valueHistories` must fold turn 2 off-thread.
        await f.writes.run(() =>
          f.store.user(USER).addOwnerChanges(CHAT, [
            { lane: "engine", op: "stage", value: { type: "stage", track: trackId, from: track.start, to: stage1, outcome: "met", why: "first clue logged" }, by: "player", source: "player" },
          ]),
        );
      }
      const changes: ChangeInput[] = [
        engineChange({ type: "clock", minutes: 30, cause: "advance" }),
        engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: i % 2 === 0 ? "alder_automotive" : "bluebird_coffee" }),
      ];
      if (i === 1) {
        // Record an invalid engine change that ends up in cumulative `notApplied` so we can verify ancestor projection skips it.
        changes.push(engineChange({ type: "set", entity: "nonexistent_ghost", field: "place", value: "bluebird_coffee" }));
      }
      turns.push(await f.playTurn(changes));
      if (i === 2 || i === 3) {
        await f.writes.run(() =>
          f.store.user(USER).addOwnerChanges(CHAT, [
            { lane: "engine", op: "set", value: { type: "set", entity: "danny_okafor", field: "place", value: i === 2 ? "alder_automotive" : "bluebird_coffee" }, by: "player", source: "player" },
          ]),
        );
      }
    }

    // 1. chatView mid-build write: inject a realistic queued clock + quest-stage owner write right when `trailsOf` folds turn 2 (`turns[1]`).
    const preHead = (await f.store.user(USER).headState(CHAT)).state.world;
    const questTurnNode = turns[1]!.node;
    // A separate writer has its own fold cache. The indexed reader no longer
    // warms write validation before it asks for a historical trail.
    const writer = (db: PgDb) => openStore({ db, registry: registry(), worlds: storedWorlds(db), areas: ALL_AREAS });
    const once = writer(f.db);
    const writeOnce = async (extraMinutes: number): Promise<void> => {
      const batch: ChangeInput[] = [
        { lane: "engine", op: "clock", value: { type: "clock", minutes: extraMinutes, cause: "advance" }, by: "player", source: "player" },
      ];
      if (stage2 !== stage1) {
        batch.push({ lane: "engine", op: "stage", value: { type: "stage", track: trackId, from: stage1, to: stage2, outcome: "met", why: "concurrent stage move" }, by: "player", source: "player" });
      }
      await f.writes.run(() => once.user(USER).addOwnerChanges(CHAT, batch));
    };
    f.store.dropCaches();
    f.resetCounts();
    let injectedViewWrite = false;
    onAwayJob = async (job) => {
      if (!injectedViewWrite && job.node === questTurnNode) {
        injectedViewWrite = true;
        await writeOnce(45);
      }
    };
    const retriedView = await f.service.state(USER, CHAT, null);
    onAwayJob = null;
    expect(injectedViewWrite).toBe(true);
    expect(guardWarnings(f.logs)).toEqual([]);
    // The returned view reflects the post-write clock AND post-write quest stage/trail (never old folded state mixed with new trails),
    // and IS cached under the new stateKey.
    const postHead = (await f.store.user(USER).headState(CHAT)).state.world;
    expect(postHead.clock).toBe(preHead.clock + 45);
    expect(retriedView.hud?.clock.minutes).toBe(postHead.clock);
    const questsPanel = retriedView.panels["story.quests"] as { active?: { id: string; stage?: string; past?: { why: string | null }[] }[] };
    const shownTrack = questsPanel.active?.find((t) => t.id === trackId);
    expect(shownTrack).toBeDefined();
    expect(shownTrack?.stage).toBe(track.stages[stage2]?.label ?? stage2);
    expect(shownTrack?.past?.some((p) => p.why === "first clue logged")).toBe(true);
    expect(shownTrack?.past?.some((p) => p.why === "concurrent stage move")).toBe(true);
    const jobsAfterRetry = f.jobs.length;
    const cachedView = await f.service.state(USER, CHAT, null);
    expect(cachedView.panels).toBe(retriedView.panels);
    expect(f.jobs.length).toBe(jobsAfterRetry);

    // 2. Continuous writes on every `trailsOf` fold of turn 2 cause chatView to reject cleanly with 409 after bounded retries (never spinning forever).
    // Use a 2-slot cache so `headState` + `startOf` naturally evict the historical quest turn on every retry attempt.
    let contAway: ((job: OffloadFoldInput) => Promise<void> | void) | null = null;
    const fc = await openPlayFixture("bounded-retries-continuous", {
      workerFoldAt: 2,
      snapshotEvery: 10_000,
      statesPerChat: 2,
      onAway: (job) => contAway?.(job),
    });
    await fc.makeWorld("modern_slice_of_life");
    const fcTurns: TurnRow[] = [];
    for (let i = 1; i <= 5; i++) {
      if (i === 2 && stage1 !== track.start) {
        await fc.writes.run(() =>
          fc.store.user(USER).addOwnerChanges(CHAT, [
            { lane: "engine", op: "stage", value: { type: "stage", track: trackId, from: track.start, to: stage1, outcome: "met", why: "first clue logged" }, by: "player", source: "player" },
          ]),
        );
      }
      fcTurns.push(
        await fc.playTurn([
          engineChange({ type: "clock", minutes: 30, cause: "advance" }),
          engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: i % 2 === 0 ? "alder_automotive" : "bluebird_coffee" }),
        ]),
      );
      if (i === 2 || i === 3) {
        await fc.writes.run(() =>
          fc.store.user(USER).addOwnerChanges(CHAT, [
            { lane: "engine", op: "set", value: { type: "set", entity: "danny_okafor", field: "place", value: i === 2 ? "alder_automotive" : "bluebird_coffee" }, by: "player", source: "player" },
          ]),
        );
      }
    }
    const other = writer(fc.db);
    const mutateCont = async (n: number): Promise<void> => {
      await fc.writes.run(() =>
        other.user(USER).addOwnerChanges(CHAT, [
          { lane: "engine", op: "clock", value: { type: "clock", minutes: 1, cause: "advance" }, by: "player", source: "player" },
          { lane: "engine", op: "set", value: { type: "set", entity: "danny_okafor", field: "place", value: n % 2 === 0 ? "alder_automotive" : "bluebird_coffee" }, by: "player", source: "player" },
        ]),
      );
    };
    // Drain PlayService's 500 ms `afterTurns` journal-warming timer from setup turns before arming `contAway`.
    await Bun.sleep(550);
    await fc.writes.run(() => {});
    const fcQuestNode = fcTurns[1]!.node;
    fc.store.dropCaches();
    fc.resetCounts();
    let viewWrites = 0;
    contAway = async (job) => {
      if ("node" in job && job.node === fcQuestNode) {
        viewWrites++;
        await mutateCont(viewWrites);
      }
    };
    await expect(fc.service.state(USER, CHAT, null)).rejects.toMatchObject({ status: 409 });
    contAway = null;
    expect(viewWrites).toBe(4);
    expect(guardWarnings(fc.logs)).toEqual([]);

    // 3. Continuous writes between head context and pathEventsAtHead (when folding the first placed ancestor, turn 2) cause gmThingsOps.tidy (`headWithPath`) to reject cleanly with 409 after bounded retries.
    const gmThings = gmThingsOps(fc.deps);
    fc.store.dropCaches();
    fc.resetCounts();
    let headPathWrites = 0;
    contAway = async (job) => {
      if ("node" in job && job.node === fcQuestNode) {
        headPathWrites++;
        await mutateCont(headPathWrites);
      }
    };
    await expect(gmThings.tidy(USER, CHAT)).rejects.toMatchObject({ status: 409 });
    contAway = null;
    expect(headPathWrites).toBe(4);
    expect(guardWarnings(fc.logs)).toEqual([]);

    once.close();
    other.close();

    // 4. pathEventsBefore projects ancestor missedCache entries onto actual placed change IDs only (not cumulative notApplied) and keys by foldKey.
    const s = f.store.user(USER);
    const missedCache = new Map<string, Set<number>>();
    const headId = turns[4]!.id;
    await pathEventsBefore(s, headId, missedCache);
    const placedEntries = [...missedCache.entries()].filter(([k]) => k.startsWith("placed:"));
    const turnEntries = [...missedCache.entries()].filter(([k]) => k.startsWith("turn:"));
    expect(placedEntries.length).toBeGreaterThan(0);
    expect(turnEntries).toHaveLength(1);
    const ghostChange = (await s.changes(turns[0]!.id)).find((c) => !c.applied || (typeof c.value === "object" && c.value !== null && "entity" in c.value && c.value.entity === "nonexistent_ghost"));
    expect(ghostChange).toBeDefined();
    // Cumulative notApplied id from turn 1 must NOT be retained inside later ancestors' placed projection sets.
    for (const [key, set] of placedEntries) {
      expect(key).toContain(USER);
      expect(set.has(ghostChange!.id)).toBe(false);
    }
    // Mutating head turn changes its foldKey, so reusing missedCache creates a fresh turn entry rather than serving the old key.
    const oldTurnKey = turnEntries[0]![0];
    await f.writes.run(() => s.takeBack(headId, 0));
    await pathEventsBefore(s, headId, missedCache);
    const newTurnKey = `turn:${await s.foldKey(headId)}`;
    expect(newTurnKey).not.toBe(oldTurnKey);
    expect(missedCache.has(newTurnKey)).toBe(true);
  });
});

describe("guarded play views, quests, journal, GM/things/map/own readers and write non-replay", () => {
  test("chatView (with quest trails), realities, orgPage, journal, GM/things/map/own readers, and owner edits offload cold reads without thrash or write replay", async () => {
    const f = await openPlayFixture("play-inventory-afar", { workerFoldAt: 3, snapshotEvery: 5, statesPerChat: 2 });
    const { doc } = await f.makeWorld("modern_slice_of_life");
    const turns: TurnRow[] = [];
    // Advance a world quest track and sprinkle owner edits across > statesPerChat turns to exercise trailsOf + pathEventsBefore caches.
    const trackId = Object.keys(doc.tracks)[0]!;
    const track = doc.tracks[trackId]!;
    const nextStage = Object.keys(track.stages).find((k) => k !== track.start) ?? track.start;
    for (let i = 1; i <= 7; i++) {
      const changes: ChangeInput[] = [
        engineChange({ type: "clock", minutes: 15, cause: "advance" }),
        engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: i % 2 === 0 ? "alder_automotive" : "bluebird_coffee" }),
      ];
      if (i === 2 && nextStage !== track.start) {
        changes.push(engineChange({ type: "stage", track: trackId, from: track.start, to: nextStage, outcome: "met", why: "checked the shop logs" }));
      }
      turns.push(await f.playTurn(changes));
      if (i <= 5) {
        await f.writes.run(() =>
          f.store.user(USER).addOwnerChanges(CHAT, [
            { lane: "engine", op: "set", value: { type: "set", entity: "danny_okafor", field: "place", value: i % 2 === 0 ? "alder_automotive" : "bluebird_coffee" }, by: "player", source: "player" },
          ]),
        );
      }
    }
    // Persist snapshot at turn 5 so head is cold and near-snapshot.
    await f.writes.run(async () => {
      await f.store.user(USER).stateAt(turns[4]!.id);
      await f.store.user(USER).storeHeld();
    });

    // 1. PlayService.state (`chatView` + `startOf` + `trailsOf` quest trails) on cold cache with statesPerChat: 2.
    f.store.dropCaches();
    f.resetCounts();
    const view = await f.service.state(USER, CHAT, null);
    expect(view.status).toBe("idle");
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    // 2. PlayService.realities on cold cache.
    f.store.dropCaches();
    f.resetCounts();
    const realities = await f.service.realities(USER, CHAT, null);
    expect(realities).toHaveLength(1);
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    // 3. PlayService.orgPage and PlayService.thingUse on cold cache (with settings called once).
    const orgId = Object.keys(view.panels["orgs.summary"] as Record<string, unknown>)[0]!;
    f.store.dropCaches();
    f.resetCounts();
    const org = await f.service.orgPage(USER, CHAT, orgId);
    expect(org).not.toBeNull();
    expect(f.counts().settingsCalls).toBe(1);
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    // 4. PlayService.journal across 7 turns with statesPerChat: 2.
    f.store.dropCaches();
    f.resetCounts();
    const notes = await f.service.journal(USER, CHAT);
    expect(Array.isArray(notes)).toBe(true);
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    // 5. GM reads (`part`, `day`, `changed`), `gmThingsOps` (`list`, `tidy`, `leave`), `thingsOps`, `map-travel`, `map-walk`, `OwnService.values`, `changeWords`.
    const gm = gmReads(f.deps);
    f.store.dropCaches();
    f.resetCounts();
    expect(await gm.part(USER, CHAT, { part: "outline" }, null)).toBeDefined();
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    f.store.dropCaches();
    f.resetCounts();
    expect(await gm.day(USER, CHAT, "marcus_delgado", "gm")).toBeDefined();
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    f.store.dropCaches();
    f.resetCounts();
    expect(await gm.changed(USER, CHAT)).toBeDefined();
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    const gmThings = gmThingsOps(f.deps);
    f.store.dropCaches();
    f.resetCounts();
    expect(await gmThings.list(USER, CHAT)).toBeDefined();
    // Dropping JS folds no longer forces a worker to replay a materialized head.
    expect(await f.store.user(USER).projections.isCurrent(CHAT)).toBe(true);
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    f.store.dropCaches();
    f.resetCounts();
    expect(await gmThings.tidy(USER, CHAT)).toBeDefined();
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    // `gmThings.leave` writes setting ONCE, then tidies via Store.afar without replaying the setting write.
    f.store.dropCaches();
    f.resetCounts();
    expect(await gmThings.leave(USER, CHAT, { key: "k-invented", left: true })).toBeDefined();
    expect(f.counts().writeChatSettingCalls).toBe(1);
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    const things = thingsOps(f.store);
    f.store.dropCaches();
    f.resetCounts();
    expect(await things.list(USER, CHAT)).toBeDefined();
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    const [travelAll] = mapTravelRoutes(f.store);
    f.store.dropCaches();
    f.resetCounts();
    expect(await callRoute(travelAll!, { params: { chat: CHAT }, user: USER })).toBeDefined();
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    const [walkRoute] = mapWalkRoutes(f.store);
    f.store.dropCaches();
    f.resetCounts();
    expect(await callRoute(walkRoute!, { params: { chat: CHAT }, query: { x: 0, y: 0 }, user: USER })).toBeDefined();
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    const own = new OwnService({ store: f.store, writes: f.writes, live: f.live, guidance: GUIDANCE });
    f.store.dropCaches();
    f.resetCounts();
    expect((await own.values(USER, CHAT)).world).toBe(true);
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    const ownerChangeIds = (await f.store.user(USER).ownerChanges(CHAT)).map((c) => c.id);
    f.store.dropCaches();
    f.resetCounts();
    const worded = await changeWords(f.store, USER, ownerChangeIds);
    expect(worded.size).toBeGreaterThan(0);
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    // 6. Owner edit (`tap` -> `recordOwnerEdit`) and `undoEdit` prewarm cold head off-thread without replaying writes, and repeat undo skips redundant prewarm.
    f.store.dropCaches();
    f.resetCounts();
    const beforeOwnerCount = (await f.store.user(USER).ownerChanges(CHAT)).length;
    const tapped = await f.service.tap(USER, CHAT, { kind: "fix", fix: { entity: "danny_okafor", field: "activity", value: "resting" } });
    expect(tapped.applied).toBe(true);
    expect(tapped.undo).not.toBeNull();
    expect((await f.store.user(USER).ownerChanges(CHAT)).length).toBe(beforeOwnerCount + 1);
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    f.store.dropCaches();
    f.resetCounts();
    const afterTapCount = (await f.store.user(USER).ownerChanges(CHAT)).length;
    const undone = await f.service.undoEdit(USER, CHAT, tapped.undo!);
    expect(undone.applied).toBe(true);
    expect((await f.store.user(USER).ownerChanges(CHAT)).length).toBe(afterTapCount + 1);
    expect(f.jobs.length).toBeGreaterThan(0);
    expect(guardWarnings(f.logs)).toEqual([]);

    // Repeat undo of an already-undone edit is a no-op and does not trigger a redundant prewarm fold.
    f.store.dropCaches();
    f.resetCounts();
    const repeatUndone = await f.service.undoEdit(USER, CHAT, tapped.undo!);
    expect(repeatUndone.applied).toBe(false);
    expect(f.jobs).toHaveLength(0);
    expect(guardWarnings(f.logs)).toEqual([]);
  });
});

describe("concurrent GET /api/v1/status in an in-process openApp rig", () => {
  test("GET /api/v1/status stays responsive while cold and over-bar /state/due and world:since fold, GM parts and Turns read on workers", async () => {
    const pg = await openTestPgDb();
    cleanups.push(() => pg.close());
    const appDir = join(rootDir, "in-process-app");
    const paths = dataPaths(join(appDir, "rpe"));
    await prepareDataFolder(paths);
    const lines: string[] = [];
    const composition = compose();
    const app = await openApp({
      paths,
      config: configOf({ port: 0, lumiverse: { url: null, user: USER } }, {}, "the test's config"),
      version: "p412-test",
      areas: composition.areas,
      postgres: pg.handle,
      ui: null,
      log: lineLog((line) => lines.push(line), () => 0),
    });
    cleanups.push(() => app.close());

    const turns = composition.turns();
    expect(turns).not.toBeNull();
    const store = turns!.store;
    const doc = STARTER_WORLDS.modern_slice_of_life?.("modern_slice_of_life", "Port Alder");
    if (doc === undefined) throw new Error("missing starter world");
    const revision = hashJson(doc);
    await app.writes.run(async () => {
      const s = store.user(USER);
      await s.putWorld(revision, doc);
      await s.createChat({ id: CHAT, world: doc.id, revision });
    });

    // Seed 26 clock-advancing turns with > 500 total changes so cold and over-bar reads genuinely exercise worker folds.
    const createdTurns: TurnRow[] = [];
    for (let i = 1; i <= 26; i++) {
      const s = store.user(USER);
      const begun = await app.writes.run(() => s.beginTurn({ chat: CHAT, kind: "normal" }));
      const batch: ChangeInput[] = Array.from({ length: 24 }, () => engineChange({ type: "clock", minutes: 5, cause: "advance" }));
      batch.push(engineChange({ type: "set", entity: "marcus_delgado", field: "place", value: i % 2 === 0 ? "alder_automotive" : "bluebird_coffee" }));
      await app.writes.run(() => s.addChanges(begun.id, batch));
      const msg = `msg-app-${i}`;
      createdTurns.push(await app.writes.run(() => s.tieTurn(begun.id, { message: msg, hash: `hash-${msg}`, date: i })));
    }
    const lastTurn = createdTurns[createdTurns.length - 1]!;
    const prevTurn = createdTurns[createdTurns.length - 2]!;

    const pageToken = (await app.auth.mintPageToken(USER, "extension")).token;
    const listening = await app.start();
    cleanups.push(() => listening.stop());

    // Drop caches so both `/state/due` and `world:since` start completely cold and over-bar.
    store.dropCaches();
    lines.length = 0;

    const statusLatenciesMs: number[] = [];
    let keepPolling = true;
    const pollStatus = (async () => {
      while (keepPolling) {
        const t0 = performance.now();
        const res = await fetch(`${listening.url}/api/v1/status`);
        const dt = performance.now() - t0;
        expect(res.status).toBe(200);
        statusLatenciesMs.push(dt);
        await Bun.sleep(5);
      }
    })();

    const duePath = `/api/v1/chats/${CHAT}/state/due?turn=${encodeURIComponent(lastTurn.id)}`;
    const companyAreaObj = composition.areas.find((a) => a.name === "company");
    const viewsFiller = companyAreaObj?.fills?.views;
    expect(viewsFiller).toBeDefined();
    const scope: Scope = { user: USER, chat: CHAT, session: "s-app", turn: lastTurn.id };
    const gm: AgentRef = { id: "gm-app", definition: "gm", key: "gm" };

    const [dueRes, sinceText] = await Promise.all([
      fetch(`${listening.url}${duePath}`, { headers: { authorization: `Bearer ${pageToken}` } }),
      viewsFiller!(scope, gm, "world:since", { task: "Check world:since.", stretch: { key: "gm", first: false, since: prevTurn.id, sinceAt: 0 } }),
    ]);

    keepPolling = false;
    await pollStatus;

    expect(dueRes.status).toBe(200);
    const dueBody = (await dueRes.json()) as { turn: string; span: { from: string; to: string } | null; items: unknown[] };
    expect(dueBody.turn).toBe(lastTurn.id);
    expect(dueBody.span).not.toBeNull();
    expect(dueBody.items.length).toBeGreaterThan(0);

    expect(sinceText).toBeString();
    expect(sinceText).toContain(lastTurn.id);

    // Repeated request matches identically.
    const dueRepeat = await fetch(`${listening.url}${duePath}`, { headers: { authorization: `Bearer ${pageToken}` } });
    expect(dueRepeat.status).toBe(200);
    expect(await dueRepeat.json()).toEqual(dueBody);

    // Every concurrent `/api/v1/status` stayed well under 3 s and zero main-thread over-bar warnings were logged.
    expect(statusLatenciesMs.length).toBeGreaterThan(0);
    expect(Math.max(...statusLatenciesMs)).toBeLessThan(3_000);

    // One timestamp across page boundaries. No first-page read needs the reply bodies.
    await app.writes.run(async (db) => {
      for (const turn of createdTurns) await keepCarriedRun(db, { user: USER, chat: CHAT, turn: turn.id, at: 100, released: "A long reply. ".repeat(2000), saved: null });
    });
    const get = (path: string) => fetch(`${listening.url}/api/v1/chats/${CHAT}/${path}`, { headers: { authorization: `Bearer ${pageToken}` } });
    const read = async <T>(path: string): Promise<T> => {
      const answer = await get(path);
      if (!answer.ok) throw Error(`${path} ${answer.status} ${await answer.text()}`);
      return answer.json() as Promise<T>;
    };
    async function during<T>(work: () => Promise<T>) {
      const times: number[] = [];
      let active = true;
      const polling = (async () => {
        while (active) {
          const t = performance.now();
          const status = await fetch(`${listening.url}/api/v1/status`);
          await status.text();
          expect(status.status).toBe(200);
          times.push(performance.now() - t);
          await Bun.sleep(5);
        }
      })();
      try {
        return await work();
      } finally {
        active = false;
        await polling;
        expect(times.length).toBeGreaterThan(0);
        expect(Math.max(...times)).toBeLessThan(100);
      }
    }
    type Outline = { key: string; value: { part: string; count: number; bytes?: number }[] };
    const outline = await during(() => read<Outline>("gm/parts/outline"));
    const world = ["roster", "kinds", "tiers", "lifeStates", "domains", "classifications", "places", "relationTypes", "encounter", "routineRoles", "edits"];
    const parts = await during(() => Promise.all(world.map(part => read<{ key: string; part: string; value: unknown }>(`gm/parts/${part}`))));
    type Page = { turns: { id: string; onPath: boolean }[]; more: boolean };
    const page = await during(() => read<Page>("turns"));
    expect(page.turns).toHaveLength(10);
    expect(page.more).toBe(true);
    const rest = await read<Page>(`turns?before=${page.turns.at(-1)!.id}&limit=20`);
    expect(rest.more).toBe(false);
    expect([...page.turns, ...rest.turns].map(t => t.id)).toEqual(createdTurns.map(t => t.id).reverse());
    expect(page.turns.every(t => t.onPath)).toBe(true);
    const bytes = await read<Outline>("gm/parts/outline?bytes=true");
    for (const { key, part, value } of parts) {
      expect(key).toBe(outline.key);
      const count = part === "classifications" ? Object.keys(value as object).length : Array.isArray(value) ? value.length : value === null ? 0 : 1;
      expect(outline.value).toContainEqual({ part, count });
      expect(bytes.value).toContainEqual({ part, count, bytes: Buffer.byteLength(JSON.stringify(value)) });
    }
    expect(await read(`gm/parts/places?since=${encodeURIComponent(outline.key)}`)).toMatchObject({ same: true });
    await app.writes.run(() => store.user(USER).addOwnerChanges(CHAT, [{
      lane: "engine", op: STORE_OPS.marker, value: { kind: "time", control: "pause", scope: { all: true }, to: true },
      cite: { tap: "pause-1" }, source: "player", by: "player",
    }]));
    const changed = await read<{ key: string; value: unknown }>(`gm/parts/edits?since=${encodeURIComponent(outline.key)}`);
    expect(changed.key).not.toBe(outline.key);
    expect(changed.value).toEqual([{ messageId: lastTurn.message, seq: 0, lines: ["Paused the clock"], undo: "pause-1" }]);
    expect((await get("gm/parts/minds")).status).toBe(400);
    expect((await get("gm/parts/places?reality=no-such-reality")).status).toBe(404);
    expect(guardWarnings(lines)).toEqual([]);
  });
});
