// Off-thread fold verification for WS4 (Part C):
// Verifies that multi-turn cold-cache reads across `sceneOpenedCarried` / `scenesOf`, `dreamDue` / `castClock` / `worldAt`,
// `stagesAt`, `BuildFurtherService` (`#playedPlaces`, `candidates`, `renderPromiseContext`, `renderBuildFurtherContext`),
// `promisesRead`, `compiledPromises`, `PROMISES`, and `ROLL` offload cleanly with 0 main-thread `guardLong` warnings and
// memoize `scenesOf` / `stagesAt` across multiple characters on the same turn.
// Every name and word here is invented.

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, FilesPort, JsonObject, Scope, ToolCtx } from "rp-harness/contract";
import { lineLog } from "../../src/app";
import { WriteQueue } from "../../src/app/database";
import { Workers } from "../../src/app/workers/pool";
import { loadGuidance } from "../../src/app/guidance";
import { CAST_MIGRATIONS, CAST_STORE_AREA, castFacts } from "../../src/cast";
import { castClockOffThread } from "../../src/cast/kit";
import { addCharacter, castingItemId, writeCast } from "../../src/cast/record";
import { worldAtOffThread } from "../../src/cast/secrets";
import { engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { EntryNumbers, LORE_MIGRATIONS, Lore, LoreIndex, lorePort, storePath, storeWorlds, type LoreBooks, type LoreTurns } from "../../src/lore";
import { PLACE_OPS, PLACE_STORE_AREA } from "../../src/places";
import { promisesRead } from "../../src/places/promises";
import { QUEST_STORE_AREA } from "../../src/quests";
import { hashJson } from "../../src/shared/hash";
import { migrateStore, openStore, timeDue } from "../../src/store";
import { foldAway } from "../../src/store/away-thread";
import type { FoldJob, StoreBrief } from "../../src/store/away";
import { STORY_STORE_AREA, writeStory } from "../../src/story";
import { openSceneOf, storySliceOf } from "../../src/story/fold";
import { RPE_GUIDANCE } from "../../src/tree/shipped";
import { BuildFurtherService } from "../../src/turn/build-further";
import { givenViews, type EventsDeps } from "../../src/turn/events";
import { TurnLedgerStore, promisesOfTurnOffThread } from "../../src/turn/ledger";
import { createNearLook } from "../../src/turn/near";
import { OwnJobs } from "../../src/turn/own-jobs";
import { Runs } from "../../src/turn/runs";
import { closedScenesAt, countedOn, scenesOf, stageAt, stagesAt, stagesAtOffThread, type SceneRef, type Stage } from "../../src/turn/stage";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { compiledPromises } from "../../src/turn/world-overview";
import { PORTS } from "../iface/rig";
import { CHAT as TABLE_CHAT, openTable, USER as TABLE_USER } from "../cast/rig";
import { engine, goTo, inventedWorld, play, POV, registry, tick } from "../store/fixtures";

const USER = "u-offthread";
const CHAT = "c-offthread";
const NO_LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const ALL_AREAS = [STORY_STORE_AREA, CAST_STORE_AREA, PLACE_STORE_AREA, QUEST_STORE_AREA] as const;

const folder = mkdtempSync(join(tmpdir(), "rpe-offthread-folds-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function shippedFilesPort(): FilesPort {
  return {
    layers: () => [
      {
        level: "shipped",
        mount: "@shipped/",
        config: "RPE-global.yml",
        folders: { prompts: ".prompts", agents: ".agents", rules: ".rules", skills: ".skills", tools: ".tools" },
      },
    ],
    places: () => ({ notes: "notes/", session: "sessions/s-1/", writable: [] }),
    read: async (_scope: Scope, path: string) => {
      const clean = path.replace(/^@shipped\//, "").replace(/^\/+/, "");
      const file = Bun.file(join(RPE_GUIDANCE, clean));
      if (await file.exists()) return { status: "read" as const, text: await file.text() };
      return { status: "missing" as const };
    },
    list: async () => [],
    write: async () => ({ ok: false, reason: "mounted" }),
    remove: async () => ({ ok: false, reason: "mounted" }),
  } as unknown as FilesPort;
}

function migrateAll(db: Database): void {
  migrateStore(db);
  for (const step of HARNESS_MIGRATIONS) db.exec(step.sql);
  for (const step of CAST_MIGRATIONS) {
    if ("sql" in step && typeof step.sql === "string") db.exec(step.sql);
    else if ("up" in step && typeof step.up === "function") step.up(db, USER);
  }
  for (const step of LORE_MIGRATIONS) {
    if ("sql" in step && typeof step.sql === "string") db.exec(step.sql);
  }
}

function guardWarnings(logs: readonly string[]): string[] {
  return logs.filter(
    (m) =>
      m.includes("A fold over the bar ran on RPE's thread") ||
      m.includes("A long fold could not run on a worker thread"),
  );
}

/** Builds a 26-turn on-disk SQLite store with a recording worker (`workerFoldAt: 2`) for off-thread assertions. */
async function buildHeavyChat(name: string) {
  const file = join(folder, `${name}.db`);
  const db = new Database(file, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  migrateAll(db);

  const jobs: FoldJob[] = [];
  const logs: string[] = [];
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      jobs.push(job);
      return foldAway({ brief, job }, ALL_AREAS);
    },
  };

  const doc = inventedWorld();
  const revision = hashJson(doc);
  const store = openStore({
    db,
    registry: registry(),
    worlds: (r) => (r === revision ? doc : undefined),
    areas: ALL_AREAS,
    away,
    workerFoldAt: 2,
    snapshotEvery: 10,
    turnStatesKept: 0,
    log: (message) => logs.push(message),
  });
  const u = store.user(USER);
  u.putWorld(revision, doc);
  u.createChat({ id: CHAT, world: doc.id, revision });

  // Create 26 turns (> 20 turns, > statesPerChat = 8), each with 3+ changes so uncached folds always cross `workerFoldAt = 2`.
  const turns: string[] = [];
  for (let i = 1; i <= 26; i++) {
    const place = i % 2 === 0 ? "common_room" : "cellar";
    const t = play(
      u,
      CHAT,
      `m-${i}`,
      `Exchange ${i} in the ${place}.`,
      i,
      engine(tick(60), tick(30), goTo(POV, place)),
    );
    turns.push(t.id);
  }

  // Cast Bram, Wren Mercer, and Odile on turn 1; record perceptions, sleep transition, carried wants, scenes, and a Promise.
  const firstTurn = turns[0]!;
  const midTurn = turns[12]!;
  const prevTurn = turns[24]!;
  const headTurn = turns[25]!;

  const bramId = addCharacter(db, USER, CHAT, "Bram", 1, "bram").id;
  const wrenId = addCharacter(db, USER, CHAT, "Wren Mercer", 2, POV).id;
  const odileId = addCharacter(db, USER, CHAT, "Odile", 3, "odile").id;

  writeCast(store, { user: USER, chat: CHAT, turn: firstTurn, by: "author", agent: "author-1", job: null, at: null, now: 1 }, [
    { character: bramId, part: "casting", item: castingItemId(bramId), value: { as: "principal" } },
    { character: wrenId, part: "casting", item: castingItemId(wrenId), value: { as: "principal" } },
    { character: odileId, part: "casting", item: castingItemId(odileId), value: { as: "principal" } },
    { character: bramId, part: "perception", item: null, value: { text: "Bram noticed Wren arrive at dusk.", reach: "direct", turn: firstTurn } },
    { character: bramId, part: "mind", item: null, value: { kind: "want", text: "Ask Wren Mercer about the sealed letter.", about: "Wren Mercer" } },
    { character: wrenId, part: "mind", item: null, value: { kind: "want", text: "Watch Bram closely near the hearth.", about: "Bram" } },
    { character: odileId, part: "mind", item: null, value: { kind: "plan", text: "Corner Bram before the cellar locks.", about: "Bram" } },
  ]);

  // Put Bram asleep on turn 13 after being awake on turn 12 so `dream.due` exercises `sleepersAlong` + `castClock` + `worldAt`.
  u.addChanges(midTurn, [
    { lane: "engine", op: "set", value: { type: "set", entity: "bram", field: "activity", value: "sleep" } },
  ]);

  // Open an earlier scene on turn 5, close it on turn 10, and open a live scene on turn 26 (first turn of the scene).
  const earlyScene = writeStory(store, { user: USER, chat: CHAT, turn: turns[4]!, by: "author", agent: "author-1", job: null }, [
    { part: "scene", item: null, value: { title: "Dusk in the Cellar", place: "The Cellar", who: ["Bram", "Odile"] } },
  ])[0]!;
  writeStory(store, { user: USER, chat: CHAT, turn: turns[9]!, by: "author", agent: "author-1", job: null }, [
    { part: "scene", item: earlyScene.item, value: { close: true } },
  ]);
  writeStory(store, { user: USER, chat: CHAT, turn: headTurn, by: "author", agent: "author-1", job: null }, [
    { part: "scene", item: null, value: { title: "Hearthside Reckoning", place: "The Common Room", who: ["Bram", "Wren Mercer", "Odile"] } },
  ]);

  // Record an outstanding Promise on turn 25 so `PROMISES`, `promisesRead`, `compiledPromises`, and `BuildFurtherService` find it.
  u.addChanges(prevTurn, [
    {
      lane: "engine",
      op: PLACE_OPS.promise,
      value: {
        ref: "place:cellar",
        id: "cellar",
        name: "The Cellar",
        what: "room",
        for: "b-07",
        settled: ["Cool flagstone floor and oak racks"],
        owed: ["a way to it", "its grid and fixtures"],
        at: 0,
        merge: true,
      },
      by: "author",
      handle: "a-1",
      standing: "established",
      source: "author",
      job: null,
    },
  ]);

  // Create WriteQueue after initial seed so read-only enforcement applies cleanly during test assertions.
  const writes = new WriteQueue(db, 50);

  return {
    db,
    store,
    u,
    writes,
    turns,
    headTurn,
    jobs,
    logs,
    close: async () => {
      await writes.close();
      store.close();
      db.close();
    },
  };
}

describe("WS4 (Part C): off-thread folds with 0 main-thread guardLong fallbacks", () => {
  test("a rebased closing reply starts after the owner's edit and only its own path's ended job", async () => {
    const file = join(folder, "stage-rebase.db");
    const jobs: FoldJob[] = [];
    const logs: string[] = [];
    const workers = new Workers({ threads: 1, name: "stage-rebase", log: lineLog(() => {}) });
    const away = {
      path: file,
      run: (brief: StoreBrief, job: FoldJob) => {
        jobs.push(job);
        return workers.run("fold", { brief, job });
      },
    };
    const doc = inventedWorld();
    const t = await openTable(doc, { file, store: { away, workerFoldAt: 2, log: (message) => logs.push(message) } });
    try {
      const user = TABLE_USER;
      const chat = TABLE_CHAT;
      const writer = { user, chat, by: "author", agent: "author-1", job: null };
      await t.writes.run(() => t.s.putWorld(hashJson(doc), doc));
      const opening = await t.begin();
      const [scene] = await t.writes.run(() => writeStory(t.store, { ...writer, turn: opening.id }, [{ part: "scene", item: null, value: { place: "The Common Room", who: ["Hale"] } }]));
      await t.tie(opening);
      const first = await t.begin();
      await t.writes.run(() => t.s.addChanges(first.id, engine(goTo("bram", "far_road"))));
      await t.tie(first);
      const sibling = await t.swipe();
      await t.tie(sibling, "Other reply.");

      // Both arrivals fall between the swipes and the next reply. The job belongs only to first.
      await t.writes.run(() => {
        t.s.addChanges(first.id, engine(goTo("odile", "common_room")).map((c) => ({ ...c, job: "visit" })));
        t.s.endJob("visit");
        t.s.addOwnerChanges(chat, engine(goTo("tam", "common_room"), tick(1)));
      });
      const reply = await t.begin();
      await t.writes.run(() => t.s.addChanges(reply.id, engine(goTo("odile", "cellar"), goTo("tam", "market_square"))));
      await t.writes.run(() => writeStory(t.store, { ...writer, turn: reply.id }, [{ part: "scene", item: scene!.item, value: { close: true } }]));
      await t.tie(reply);
      const read = () => countedOn(stageAt(t.store, user, chat, reply.id)!);
      const original = await t.store.afar(read);
      expect(original).toMatchObject({ participants: ["Hale", "Tam"], who: ["Bram"], how: "owner" });

      await t.showSwipe(first);
      const served = t.s.path(chat).find((entry) => entry.turn === reply.id)!;
      expect(served.own).toBe(false);
      const node = served.node!;
      expect(node).not.toBeNull();
      expect(node).not.toBe(reply.node);
      const rebased = await t.store.afar(read);
      t.store.dropCaches();
      jobs.length = 0;
      logs.length = 0;
      const cold = await stagesAtOffThread(t.store, user, chat, [reply.id]);
      expect(countedOn(cold.get(reply.id)!)).toEqual(rebased);
      expect(rebased).toMatchObject({ participants: ["Hale", "Odile", "Tam"], who: [], how: "none" });
      expect(jobs).toContainEqual({ user, node });
      expect(jobs.filter((job) => "startOf" in job)).toEqual([{ user, startOf: reply.id, atNode: node }]);
      const count = jobs.length;
      expect(await stagesAtOffThread(t.store, user, chat, [reply.id])).toEqual(cold);
      const start = await t.store.afar(() => t.s.startOf(reply.id, node).state);
      const end = await t.store.afar(() => t.s.stateAt(reply.id, node).state);
      expect(jobs.length).toBe(count);
      expect(openSceneOf(storySliceOf(start))?.id).toBe(scene!.item);
      expect(storySliceOf(end).items[scene!.item]?.closedBy).toBe(reply.id);
      const positions = (state: typeof start) => ["bram", "odile", "tam"].map((id) => state.world.entities[id]!.fields.place);
      expect(positions(start)).toEqual(["far_road", "common_room", "common_room"]);
      expect(positions(end)).toEqual(["far_road", "cellar", "market_square"]);
      expect(positions(await t.store.afar(() => t.s.startOf(reply.id).state))).toEqual(["common_room", "cellar", "common_room"]);
      expect(guardWarnings(logs)).toEqual([]);

      await t.writes.run(() => t.s.addOwnerChanges(chat, engine(goTo("bram", "common_room"))));
      await t.play();
      expect(await t.store.afar(() => stageAt(t.store, user, chat, null)?.who)).toEqual(["Bram"]);
      expect(await t.store.afar(read)).toEqual(rebased);
      await t.showSwipe(sibling);
      expect(await t.store.afar(read)).toEqual(original);
      await t.showSwipe(first);
      expect(await t.store.afar(read)).toEqual(rebased);
      expect(guardWarnings(logs)).toEqual([]);
    } finally {
      await t.writes.close();
      await workers.close();
      t.store.close();
      t.db.close();
      expect(workers.running).toBe(0);
    }
  });

  test("sceneOpenedCarried / scenesOf offloads cleanly and memoizes across multiple characters on the same turn", async () => {
    const h = await buildHeavyChat("scenes-and-carried");
    try {
      const facts = castFacts({
        store: h.store,
        sources: async () => null,
        onStage: async ({ user, chat }, turns) => {
          const read = new Map<string, Stage>();
          await h.store.afar(() => stagesAt(h.store, user, chat, turns, read));
          return new Map([...read].map(([turn, stage]) => [turn, countedOn(stage)]));
        },
        scenes: ({ user, chat }, turns, at) => {
          const of = new Map<string, SceneRef | null>();
          return h.store.afar(() => ({
            of: scenesOf(h.store, user, chat, turns, of),
            closed: closedScenesAt(h.store, user, chat, at),
          }));
        },
        jobs: async () => [],
        playerMind: async () => true,
        settings: async () => ({ dreamAfterHours: 24 }),
      });

      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: h.headTurn };
      const bram: AgentRef = { id: "bram-1", definition: "character", plays: "Bram" };
      const wren: AgentRef = { id: "wren-1", definition: "character", plays: "Wren Mercer" };
      const odile: AgentRef = { id: "odile-1", definition: "character", plays: "Odile" };

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;

      // 1. First character warms `scenesOf` / `stagesAt` off-thread on a completely cold 26-turn store.
      const first = (await facts.read(scope, ["scene.opened.carried"], bram))["scene.opened.carried"];
      expect(first).toEqual({ count: 1, names: ["Wren Mercer"] });
      expect(guardWarnings(h.logs)).toEqual([]);
      const jobsAfterFirst = h.jobs.length;
      expect(jobsAfterFirst).toBeGreaterThan(0);

      // 2. Second and third characters on the same turn reuse memoized `scenesOf` / `stagesAt` with 0 additional worker folds!
      const second = (await facts.read(scope, ["scene.opened.carried"], wren))["scene.opened.carried"];
      expect(second).toEqual({ count: 1, names: ["Bram"] });
      const third = (await facts.read(scope, ["scene.opened.carried"], odile))["scene.opened.carried"];
      expect(third).toEqual({ count: 1, names: ["Bram"] });
      expect(h.jobs.length).toBe(jobsAfterFirst);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 3. Even after a new write lands on the tip turn, historical turns 1..25 stay memoized (no full 25-turn refold!).
      await h.writes.run(() => h.u.addChanges(h.headTurn, engine(tick(5))));
      const jobsBeforeWriteCheck = h.jobs.length;
      const fourth = (await facts.read(scope, ["scene.opened.carried"], odile))["scene.opened.carried"];
      expect(fourth).toEqual({ count: 1, names: ["Bram"] });
      expect(h.jobs.length - jobsBeforeWriteCheck).toBeLessThanOrEqual(2);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("dreamDue, castClockOffThread, worldAtOffThread, and stagesAtOffThread run off-thread with 0 guardLong warnings", async () => {
    const h = await buildHeavyChat("dream-and-stages");
    try {
      const facts = castFacts({
        store: h.store,
        sources: async () => null,
        onStage: async ({ user, chat }, turns) => {
          const read = await stagesAtOffThread(h.store, user, chat, turns);
          return new Map([...read].map(([turn, stage]) => [turn, countedOn(stage)]));
        },
        scenes: ({ user, chat }, turns, at) => {
          const of = new Map<string, SceneRef | null>();
          return h.store.afar(() => ({
            of: scenesOf(h.store, user, chat, turns, of),
            closed: closedScenesAt(h.store, user, chat, at),
          }));
        },
        jobs: async () => [],
        playerMind: async () => true,
        settings: async () => ({ dreamAfterHours: 12 }),
      });

      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: h.headTurn };

      // 1. Cold `dream.due` (calls `CastRecord.read`, `castClock`, `worldAt`, and `sleepersAlong`).
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const dream = (await facts.read(scope, ["dream.due"]))["dream.due"];
      expect(dream?.count).toBe(1);
      expect(dream?.names).toEqual(["Bram"]);
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 2. Cold `castClockOffThread` and `worldAtOffThread`.
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const clock = await castClockOffThread(h.store, USER, CHAT, h.headTurn);
      expect(clock).not.toBeNull();
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const worldCtx = await worldAtOffThread(h.store, USER, h.headTurn, null, CHAT);
      expect(worldCtx).not.toBeNull();
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 3. Cold `stagesAtOffThread` across all 26 turns, then memoized second call with 0 worker jobs.
      const visit = h.turns[12]!;
      await h.writes.run(() => h.u.addChanges(visit, engine(goTo("tam", "cellar"), goTo("tam", "market_square"))));
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const stages1 = await stagesAtOffThread(h.store, USER, CHAT, h.turns);
      expect(stages1.size).toBe(26);
      expect(stages1.get(h.headTurn)?.how).toBe("scene");
      expect(countedOn(stages1.get(visit)!)).toMatchObject({ participants: ["Bram", "Odile", "Tam"], who: ["Odile"] });
      expect(countedOn(stages1.get(h.turns[9]!)!).participants).toEqual(["Bram", "Odile"]);
      expect(stages1.get(h.turns[11]!)?.participants).not.toContain("Tam");
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      const jobsAfterStages = h.jobs.length;
      const stages2 = await stagesAtOffThread(h.store, USER, CHAT, h.turns);
      expect(stages2.size).toBe(26);
      expect(stages2.get(visit)?.participants).toEqual(stages1.get(visit)?.participants);
      expect(stages2.get(visit)?.participants).not.toBe(stages1.get(visit)?.participants);
      expect(h.jobs.length).toBe(jobsAfterStages);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("BuildFurtherService (#playedPlaces / candidates / renderPromiseContext / renderBuildFurtherContext) never swallows FoldAway or blocks main thread", async () => {
    const h = await buildHeavyChat("build-further");
    try {
      const files = shippedFilesPort();
      const service = new BuildFurtherService({
        db: h.db,
        writes: h.writes,
        store: h.store,
        runs: new Runs(h.db, h.writes),
        ledger: {
          begunDeliveriesOfChat: () => new Set(),
          deliveryFailuresOfChat: () => new Map(),
        } as unknown as TurnLedgerStore,
        files: files as never,
        harness: () => ({
          jobs: {
            start: async () => ({ refused: "off" as const }),
            get: async () => undefined,
          } as never,
          definitions: { list: async () => [] },
          windows: { read: async () => undefined },
        }),
        ownJobs: new OwnJobs({
          db: h.db,
          writes: h.writes,
          log: NO_LOG,
          now: () => Date.now(),
          jobs: () => ({ list: async () => ({ jobs: [] }) }),
        }),
        due: timeDue(h.store),
        now: () => Date.now(),
        log: NO_LOG,
      });

      // 1. Cold `candidates` calls `#playedPlaces` across all 26 turns; must not swallow `FoldAway` and must return live non-promised places!
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const cand = await service.candidates(USER, CHAT);
      expect(cand.places.map((p) => p.ref)).toContain("place:common_room");
      // `place:cellar` is currently promised, so `#playedPlaces` filters it out cleanly.
      expect(cand.places.map((p) => p.ref)).not.toContain("place:cellar");
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 2. Cold `renderPromiseContext` and `renderBuildFurtherContext`.
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: h.headTurn };
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const promiseCtx = await service.renderPromiseContext(scope, "place:cellar");
      expect(promiseCtx).toContain("The Cellar");
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const buildCtx = await service.renderBuildFurtherContext(scope, "place:common_room");
      expect(buildCtx).toContain("The Common Room");
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("promisesRead, compiledPromises, PROMISES tool, and ROLL tool offload cold folds with 0 guardLong warnings", async () => {
    const h = await buildHeavyChat("promises-and-roll");
    try {
      const files = shippedFilesPort();
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: h.headTurn };

      // 1. `promisesRead` (src/places/promises.ts)
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const read = await promisesRead(h.store, USER, CHAT, h.headTurn);
      expect(read?.promises.map((p) => p.ref)).toEqual(["place:cellar"]);
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 2. `compiledPromises` (src/turn/world-overview.ts)
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const compiled = await compiledPromises(
        { store: h.store, files, due: timeDue(h.store), log: NO_LOG },
        scope,
        loadGuidance(files, scope),
      );
      expect(compiled).toContain("The Cellar");
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 3. `PROMISES` tool and `ROLL` tool via `engineTools` with `offThread` wired
      const tools = new Map(
        (
          await engineTools({
            store: h.u,
            offThread: <T>(fn: () => T) => h.store.offThread(fn),
            env: h.store.env,
            writes: h.writes,
            files: shippedTexts(),
            search: stateScan,
            ...PORTS,
          })
        ).map((t) => [t.name, t]),
      );
      const callTool = async (name: string, args: JsonObject) => {
        const tool = tools.get(name)!;
        const ctx: ToolCtx = {
          scope,
          agent: { id: "gm-1", definition: "gm" },
          run: "run-1",
          callId: `call-${name}`,
          right: "yes",
          signal: new AbortController().signal,
          onUpdate: () => undefined,
        };
        return await tool.run(args, ctx);
      };

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const promisesRes = await callTool("promises", {});
      expect(promisesRes.error).toBeFalsy();
      expect(promisesRes.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")).toContain("The Cellar");
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const rollRes = await callTool("roll", { who: "Bram", for: "spot the hidden latch", dice: "1d20+2", against: 12 });
      expect(rollRes.error).toBeFalsy();
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("Lore.find / catalog / held / loreMap and TurnLedgerStore.read (promisesOfTurnOffThread) offload folds with 0 main-thread guardLong warnings", async () => {
    const h = await buildHeavyChat("lore-and-ledger");
    try {
      const files = shippedFilesPort();
      const emptyBooks: LoreBooks = {
        attached: async () => [],
        book: async () => null,
        entries: async () => [],
        entry: async () => null,
      };
      const emptyTurns: LoreTurns = {
        activated: async () => null,
      };
      const lore = new Lore({
        worlds: storeWorlds(h.store),
        books: emptyBooks,
        turns: emptyTurns,
        numbers: new EntryNumbers(h.db, h.writes),
      });

      // 1. Lore.find (via search) on cold cache
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      await lore.search({ user: USER, chat: CHAT, turn: h.headTurn }, { text: "cellar" });
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 2. Lore.catalog on cold cache
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      await lore.catalog({ user: USER, chat: CHAT, turn: h.headTurn });
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 3. Lore.held on cold cache
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      await lore.held({ user: USER, chat: CHAT, turn: h.headTurn }, "Wren Mercer");
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 4. promisesOfTurnOffThread & TurnLedgerStore.read on cold cache (promise recorded on turns[24])
      const promiseTurn = h.turns[24]!;
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const directPromises = await promisesOfTurnOffThread(h.store, USER, CHAT, promiseTurn);
      expect(directPromises.map((p) => p.ref)).toEqual(["place:cellar"]);
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      const ledger = new TurnLedgerStore({
        db: h.db,
        writes: h.writes,
        store: h.store,
        runs: new Runs(h.db, h.writes),
        files,
        windows: () => ({ read: async () => undefined }),
        live: () => ({ waiting: async () => [], running: () => [] }),
        now: () => 50_000,
        log: NO_LOG,
      });

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const readLedger = await ledger.read(USER, CHAT, promiseTurn);
      expect(readLedger.promises.map((p) => p.ref)).toEqual(["place:cellar"]);
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("pending-job writes preserve turn.node fold cache with 0 guardLong warnings across subsequent non-job writes and reads", async () => {
    const h = await buildHeavyChat("pending-job-cache");
    try {
      // Warm headTurn off-thread first so turn.node is cached in memory.
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      await h.store.offThread(() => h.u.stateAt(h.headTurn));
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      const jobsBeforePending = h.jobs.length;
      const bramId = (await h.writes.run(() => addCharacter(h.db, USER, CHAT, "Tamsin", 4, "tamsin"))).id;

      // Record several pending-job changes on headTurn (like an offscreen director job during post-reply settling).
      for (let i = 0; i < 5; i++) {
        await h.writes.run(() =>
          h.u.addChanges(
            h.headTurn,
            engine(tick(1)).map((c) => ({ ...c, job: "offscreen-dir-1" })),
          ),
        );
      }

      // Immediately perform non-job reads (`stateAt`, `stateFor`) and a non-job `writeCast` on `headTurn`:
      // `turn.node` must still be hot in memory -> 0 worker refolds and 0 main-thread guardLong warnings!
      const stateAfter = h.u.stateAt(h.headTurn);
      expect(stateAfter.state.world.clock).toBeGreaterThan(0);
      const jobState = h.u.stateFor(h.headTurn, "offscreen-dir-1");
      expect(jobState.state.world.clock).toBe(stateAfter.state.world.clock + 5);

      await h.writes.run(() =>
        writeCast(h.store, { user: USER, chat: CHAT, turn: h.headTurn, by: "keeper", agent: "keeper-1", job: null, at: null, now: 10 }, [
          { character: bramId, part: "perception", item: null, value: { text: "Tamsin heard the bell.", reach: "direct", turn: h.headTurn } },
        ]),
      );

      expect(h.jobs.length).toBe(jobsBeforePending);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("LoreIndex.entries (bindings), createNearLook (runWorldNear/runStoryNear), TurnLedgerStore #handleTrace (spoke), and givenViews (castNamed) trigger 0 guardLong warnings", async () => {
    const h = await buildHeavyChat("post-reply-stacks");
    try {
      const files = shippedFilesPort();
      const emptyBooks: LoreBooks = {
        attached: async () => [],
        book: async () => null,
        entries: async () => [],
        entry: async () => null,
      };
      const emptyTurns: LoreTurns = { activated: async () => null };
      const lore = new Lore({
        worlds: storeWorlds(h.store),
        books: emptyBooks,
        turns: emptyTurns,
        numbers: new EntryNumbers(h.db, h.writes),
      });
      const loreIndex = new LoreIndex({
        db: h.db,
        writes: h.writes,
        lore,
        path: storePath(h.store),
      });
      const ports = lorePort(lore, loreIndex, undefined, async (scope) => {
        await lore.worldAtOffThread({ user: scope.user, chat: scope.chat, ...(scope.turn !== undefined ? { turn: scope.turn } : {}) });
        return null;
      });
      const nearLook = createNearLook({
        store: h.store,
        loreIndex,
        lorePorts: { read: ports.read, search: ports.search },
        personPlayed: (at, plays) => lore.personPlayedOffThread(at, plays),
      });

      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: h.headTurn };
      const agent: AgentRef = { id: "clerk-1", definition: "clerk", key: "clerk" };

      // 1. Cold `LoreIndex.entries` (`bindings`) + `createNearLook` (`runWorldNear` / `runStoryNear`).
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      await nearLook({ scope, agent, name: "cellar", kind: "place", words: "stone floor" });
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 2. Cold `TurnLedgerStore` `#handleTrace` on a `spoke` event (`ChatSessionNamer` / `isUserCharacter`).
      const ledger = new TurnLedgerStore({
        db: h.db,
        writes: h.writes,
        store: h.store,
        runs: new Runs(h.db, h.writes),
        files,
        windows: () => ({ read: async () => undefined }),
        live: () => ({ waiting: async () => [], running: () => [] }),
        now: () => 50_000,
        log: NO_LOG,
      });
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      ledger.record({
        seq: 1,
        run: "run-spoke",
        at: 50_100,
        scope,
        agent: { id: "char-1", definition: "character", key: "character:bram", plays: "Bram" },
        event: { kind: "spoke", to: "keeper", text: "I would not have left the hearth so soon.", wait: false, wake: false, urgent: false },
      });
      await ledger.settled();
      expect(guardWarnings(h.logs)).toEqual([]);

      // 3. Cold `givenViews` -> `castNamed` -> `castText` -> `stageAt`.
      const eventsDeps = {
        db: h.db,
        writes: h.writes,
        store: h.store,
        files,
        sources: async () => null,
        loreIndex,
        tools: async () => [],
        log: NO_LOG,
      } as unknown as EventsDeps;
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const views = await givenViews(eventsDeps, scope, { id: "bram-1", definition: "character", plays: "Bram" }, ["cast:self(base,mind)"], {
        task: "Take in the scene at the cellar.",
      });
      expect(views).toHaveLength(1);
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("world_apply post-commit answerDraft resolves post-commit view off-thread with 0 main-thread guardLong warnings", async () => {
    const h = await buildHeavyChat("answer-draft-offthread");
    try {
      let beatHookCalled = false;
      const tools = new Map(
        (
          await engineTools({
            store: h.u,
            offThread: <T>(fn: () => T) => h.store.offThread(fn),
            env: h.store.env,
            writes: h.writes,
            files: shippedTexts(),
            search: stateScan,
            // Evict store fold caches right between `commit(...)` and `answerDraftOffThread(...)` to force a post-commit refold!
            recordBeatHour: async () => {
              beatHookCalled = true;
              h.store.dropCaches();
              h.jobs.length = 0;
              h.logs.length = 0;
            },
            ...PORTS,
          })
        ).map((t) => [t.name, t]),
      );

      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: h.headTurn };
      const applyTool = tools.get("world_apply")!;
      const ctx: ToolCtx = {
        scope,
        agent: { id: "clerk-1", definition: "clerk", key: "clerk" },
        run: "run-apply-1",
        callId: "call-apply-1",
        right: "yes",
        signal: new AbortController().signal,
        onUpdate: () => undefined,
      };

      const res = await applyTool.run(
        { operations: [{ op: "pass_time", minutes: 10, beat: "b01" }] },
        ctx,
      );
      expect(res.error).toBeFalsy();
      expect(beatHookCalled).toBe(true);
      // Post-commit `viewFor` inside `answerDraftOffThread` offloaded to a worker thread with 0 main-thread guardLong warnings!
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
