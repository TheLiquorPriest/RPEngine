// Patch 3.2.2.4.12 (p412-sweep) regression tests:
// Verifies that every repaired exposed path across the turn/iface sweep inventory
// (`world-routes`, `map/routes`, `systems`, `owed-views`, `routes`, `part-view`,
// `owner-changes`, `review`, `events`, `turn-start`, plus `world-pages` `chat_between` /
// `level_systems` and `lane` `ownTo`) offloads both cold (`workerFoldAt = 1000`) and
// over-bar (`workerFoldAt = 2`) reads via `Store.afar` with 0 main-thread `guardLong`
// warnings, exact output parity with no-worker stores, no side-effect duplication,
// and no masking of worker/store failures.
// Every name, place, and word here is invented.

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, AttachMoment, FilesPort, JsonObject, Scope, SharedWindowView } from "rp-harness/contract";
import { WriteQueue } from "../../src/app/database";
import { loadGuidance } from "../../src/app/guidance";
import { CAST_MIGRATIONS, CAST_STORE_AREA } from "../../src/cast";
import { addCharacter, castingItemId, setSheetSetting, writeCast } from "../../src/cast/record";
import { mapRoutes } from "../../src/iface/map/routes";
import { stateScan } from "../../src/iface/search";
import { systemsAt, systemsRoutes } from "../../src/iface/systems";
import { LORE_MIGRATIONS, Lore, LoreIndex, storePath, storeWorlds, type LoreBooks, type LoreTurns } from "../../src/lore";
import { PLACE_OPS, PLACE_STORE_AREA } from "../../src/places";
import { QUEST_STORE_AREA } from "../../src/quests";
import { hashJson } from "../../src/shared/hash";
import { MAP_DEFAULTS } from "../../src/shared/map-config";
import { TAP_DEFAULTS } from "../../src/play/settings";
import { JoinedTurnError, migrateStore, openStore, StateIndex, StoreInputError, timeDue } from "../../src/store";
import { foldAway } from "../../src/store/away-thread";
import type { FoldJob, StoreBrief } from "../../src/store/away";
import { STORY_STORE_AREA, writeStory } from "../../src/story";
import { RPE_GUIDANCE } from "../../src/tree/shipped";
import { Approvals } from "../../src/turn/approvals";
import { BuildFurtherService } from "../../src/turn/build-further";
import { givenViews, ownTo, toldOf, turnEvents, type EventsDeps } from "../../src/turn/events";
import { promisesOfTurnOffThread, TurnLedgerStore } from "../../src/turn/ledger";
import { createNearLook } from "../../src/turn/near";
import { renderTurnOwed, renderTurnStaged, type OwedViewDeps } from "../../src/turn/owed-views";
import { ownerEditsBefore } from "../../src/turn/owner-changes";
import { OwnJobs } from "../../src/turn/own-jobs";
import { renderReplyPart, type PartViewDeps } from "../../src/turn/part-view";
import { reviewOps, reviewRoutes } from "../../src/turn/review";
import { turnOps, turnRoutes } from "../../src/turn/routes";
import { Runs } from "../../src/turn/runs";
import { ChatSessionNamer } from "../../src/turn/session-names";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { renderTurnStart, TurnStartStore, type TurnStartDeps } from "../../src/turn/turn-start";
import { worldOps, worldRoutes } from "../../src/turn/world-routes";
import { family as worldPagesFamily } from "../../src/assistant/tools/world-pages";
import { INN, worldWith } from "../iface/map/fixtures";
import { engine, goTo, play, POV, registry, tick } from "../store/fixtures";

const USER = "u-sweep";
const CHAT = "c-sweep";
const NO_LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const ALL_AREAS = [STORY_STORE_AREA, CAST_STORE_AREA, PLACE_STORE_AREA, QUEST_STORE_AREA] as const;

const folder = mkdtempSync(join(tmpdir(), "rpe-p412-sweep-"));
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
    places: async () => ({ notes: "notes/", session: "sessions/s-1/", turn: "turns/t-1/", windows: "windows/", writable: [] }),
    read: async (_scope: Scope, path: string) => {
      const clean = path.replace(/^@shipped\//, "").replace(/^\/+/, "");
      const file = Bun.file(join(RPE_GUIDANCE, clean));
      if (await file.exists()) return { status: "read" as const, path, level: "shipped" as const, kind: "prompts" as const, text: await file.text() };
      return { status: "missing" as const, path };
    },
    find: async (_scope: Scope, query: { by: string; path?: string }) => {
      const raw = query.path ?? "";
      if (!raw.startsWith("@shipped/")) return { status: "found" as const, hits: [] };
      const clean = raw.replace(/^@shipped\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
      const dir = join(RPE_GUIDANCE, clean);
      try {
        const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        const hits = entries.map((e) => ({
          path: `@shipped/${clean === "" ? e.name : `${clean}/${e.name}`}${e.isDirectory() ? "/" : ""}`,
          type: e.isDirectory() ? ("folder" as const) : ("file" as const),
          level: "shipped" as const,
          kind: "prompts" as const,
        }));
        return { status: "found" as const, hits };
      } catch {
        return { status: "found" as const, hits: [] };
      }
    },
    write: async () => ({ status: "written" as const, path: "turns/t-1/out.md", bytes: 0 }),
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

type RouteHandler = (req: unknown) => Promise<unknown> | unknown;

function findRoute(routes: readonly { method: string; path: string; handle?: unknown }[], method: string, path: string): RouteHandler {
  const hit = routes.find((r) => r.method === method && r.path === path);
  if (!hit || typeof hit.handle !== "function") throw new Error(`No route ${method} ${path}`);
  return hit.handle as RouteHandler;
}

/**
 * Builds an on-disk SQLite chat with 10 played turns (each carrying 3+ changes),
 * an inn map, cast principals + an ensemble group, story scene + thread + quest + record,
 * an outstanding Promise, a weather state, and both:
 *  - a worker-backed store (`workerFoldAt` configurable: 2 for over-bar, 1000 for cold-only)
 *  - a no-worker baseline store over a read-only connection to the exact same DB file for parity checks.
 */
async function buildSweepBed(name: string, workerFoldAt: number) {
  const file = join(folder, `${name}-${workerFoldAt}.db`);
  const db = new Database(file, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  migrateAll(db);

  const doc = worldWith(INN);
  const revision = hashJson(doc);
  const jobs: FoldJob[] = [];
  const logs: string[] = [];
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      jobs.push(job);
      return foldAway({ brief, job }, ALL_AREAS);
    },
  };

  const store = openStore({
    db,
    registry: registry(),
    worlds: (r) => (r === revision ? doc : undefined),
    areas: ALL_AREAS,
    away,
    workerFoldAt,
    snapshotEvery: 5,
    turnStatesKept: 0,
    log: (message) => logs.push(message),
  });

  const u = store.user(USER);
  u.worlds.putRevision(doc.id, JSON.stringify(doc), revision);
  u.worlds.putIndex(doc.id, JSON.stringify({ id: doc.id, name: doc.name, head: revision, loreBookId: null, revisions: [revision] }));
  u.createChat({ id: CHAT, world: doc.id, revision });

  const turns: string[] = [];
  for (let i = 1; i <= 10; i++) {
    const place = i % 2 === 0 ? "common_room" : "cellar";
    const t = play(
      u,
      CHAT,
      `m-${i}`,
      `Exchange ${i} at ${place}.`,
      i,
      engine(tick(60), tick(30), goTo(POV, place)),
    );
    turns.push(t.id);
  }

  const firstTurn = turns[0]!;
  const prevTurn = turns[8]!;
  const headTurn = turns[9]!;

  // Cast characters: Bram (principal with line trust, created first so chars.find(isUserCharacter) must fold via worldAt), Wren (POV/player character), Tessa (supporting in ensemble).
  const bramId = addCharacter(db, USER, CHAT, "Bram", 1, "bram").id;
  const wrenId = addCharacter(db, USER, CHAT, "Wren Mercer", 2, POV).id;
  const tessaId = addCharacter(db, USER, CHAT, "Tessa", 3, "tessa").id;
  setSheetSetting(db, USER, CHAT, bramId, "line", true, 10);

  writeCast(store, { user: USER, chat: CHAT, turn: firstTurn, by: "author", agent: "author-1", job: null, at: null, now: 1 }, [
    { character: wrenId, part: "casting", item: castingItemId(wrenId), value: { as: "principal" } },
    { character: bramId, part: "casting", item: castingItemId(bramId), value: { as: "principal" } },
    { character: tessaId, part: "casting", item: castingItemId(tessaId), value: { as: "supporting", group: "Hearth Crew" } },
    { character: bramId, part: "knowledge", item: null, value: { text: "Bram knows the cellar latch sticks in damp air." } },
    { character: tessaId, part: "perception", item: null, value: { text: "Tessa heard the rain rattle the shutters.", reach: "direct", turn: firstTurn } },
  ]);

  // Story: open scene, thread with commitment `by`, beat, and turn record on headTurn.
  writeStory(store, { user: USER, chat: CHAT, turn: prevTurn, by: "author", agent: "author-1", job: null }, [
    { part: "scene", item: null, value: { title: "Lantern Light", place: "The Common Room", who: ["Bram", "Wren Mercer", "Tessa"] } },
    { part: "thread", item: null, value: { title: "Check the cellar lock", by: "Bram", status: "open", hot: true } },
    { part: "beat", item: null, value: { text: "Bram sets down the brass lantern." } },
  ]);
  writeStory(store, { user: USER, chat: CHAT, turn: headTurn, by: "author", agent: "author-1", job: null }, [
    { part: "record", item: `rec:${headTurn}`, value: { intent: "Inspect the shutters.", decided: "Check the latch." } },
    { part: "beat", item: null, value: { text: "Wren tests the iron latch." } },
  ]);

  // Record a Promise on prevTurn and a move + non-applicable change on headTurn (for unsettled / reviewCard / staged).
  u.addChanges(prevTurn, [
    {
      lane: "engine",
      op: PLACE_OPS.promise,
      value: {
        ref: "place:cellar",
        id: "cellar",
        name: "The Cellar",
        what: "room",
        for: "b01",
        settled: ["Cool stone floor and oak casks"],
        owed: ["a way to it"],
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

  const headChange = u.addChanges(headTurn, [
    ...engine(goTo("bram", "cellar")),
    { lane: "engine", op: "set", value: { type: "set", entity: "missing_phantom", field: "mood", value: "odd" }, by: "gm", handle: "gm-1", source: "prose" },
  ]);

  const writes = new WriteQueue(db, 50);

  // Parallel no-worker baseline store for exact output parity checks.
  const baseDb = new Database(file, { readonly: true });
  baseDb.run("PRAGMA query_only = ON");
  const baseStore = openStore({
    db: baseDb,
    registry: registry(),
    worlds: (r) => (r === revision ? doc : undefined),
    areas: ALL_AREAS,
  });

  const reset = async () => {
    await writes.run((d) => {
      d.run("DELETE FROM snapshot WHERE kind != 'reality'");
    });
    store.dropCaches();
    baseStore.dropCaches();
    jobs.length = 0;
    logs.length = 0;
  };

  return {
    file,
    db,
    store,
    u,
    baseStore,
    baseDb,
    writes,
    doc,
    revision,
    turns,
    firstTurn,
    prevTurn,
    headTurn,
    headMoveChangeId: headChange.changes[0]!.id,
    wrenId,
    bramId,
    tessaId,
    jobs,
    logs,
    reset,
    close: async () => {
      await writes.close();
      store.close();
      baseStore.close();
      db.close();
      baseDb.close();
    },
  };
}

describe("p412-sweep: cold & over-bar Store.afar offload across all 10 files and caller boundaries", () => {
  for (const mode of [
    { label: "cold (workerFoldAt=1000)", workerFoldAt: 1000 },
    { label: "over-bar (workerFoldAt=2)", workerFoldAt: 2 },
  ]) {
    test(`[${mode.label}] world-routes, systems, world-pages (chat_between & level_systems), map/routes, routes, review`, async () => {
      const b = await buildSweepBed(`routes-${mode.workerFoldAt}`, mode.workerFoldAt);
      try {
        const files = shippedFilesPort();
        const runs = new Runs(b.db, b.writes);
        // Record a run row for headTurn so turnOps.read and turnOps.list see it cleanly.
        await b.writes.run((db) => {
          runs.put(db, {
            id: "run-head",
            user: USER,
            traceRun: null,
            turn: b.headTurn,
            chat: CHAT,
            session: "s-1",
            generation: null,
            target: null,
            swipe: null,
            kind: "new",
            status: "released",
            received: 1000,
            started: 1001,
            firstWord: null,
            released: Date.now() + 60_000,
            finished: Date.now() + 60_001,
            ended: Date.now() + 60_000,
            intent: null,
            thinking: [],
            withoutIntent: false,
            intake: null,
            wait: null,
            folder: null,
            usage: null,
            lookups: { searches: 0, reads: 0 },
            reply: "Bram bolts the shutters.",
            progress: [],
            error: null,
            stoppedBy: null,
            lastText: false,
            notGiven: [],
            base: "",
            saved: null,
            settled: 1003,
            held: null,
            mark: null,
            intentRecord: null,
          });
        });

        let checkBooksStarts = 0;
        const ledger = new TurnLedgerStore({
          db: b.db,
          writes: b.writes,
          store: b.store,
          runs,
          files,
          windows: () => ({ read: async () => undefined }),
          live: () => ({ waiting: async () => [], running: () => [] }),
          now: () => 50_000,
          log: NO_LOG,
        });
        const ownJobs = new OwnJobs({
          db: b.db,
          writes: b.writes,
          log: NO_LOG,
          now: () => 50_000,
          jobs: () => ({ list: async () => ({ jobs: [] }) }),
        });
        const buildFurther = new BuildFurtherService({
          db: b.db,
          writes: b.writes,
          store: b.store,
          runs,
          ledger,
          files: files as never,
          harness: () => ({
            jobs: { start: async () => ({ refused: "off" as const }), get: async () => undefined } as never,
            definitions: { list: async () => [] },
            windows: { read: async () => undefined },
          }),
          ownJobs,
          due: timeDue(b.store),
          now: () => 50_000,
          log: NO_LOG,
        });
        const approvals = new Approvals({ db: b.db, writes: b.writes, files, log: NO_LOG, now: () => 50_000 });
        const stateIndex = {
          search: async (_u: string, _c: string, state: Parameters<typeof stateScan.search>[0], env: Parameters<typeof stateScan.search>[1], words: string, opts: Parameters<typeof stateScan.search>[3]) =>
            stateScan.search(state, env, words, opts).map((h) => ({ ...h, score: 1 })),
        } as unknown as StateIndex;

        const makeTurnsStub = (storeRef: typeof b.store) =>
          ({
            store: storeRef,
            writes: b.writes,
            files,
            env: { log: NO_LOG },
            runs,
            ledger: {
              ...ledger,
              read: async (u: string, c: string, t: string) => {
                const res = await ledger.read(u, c, t);
                if (storeRef === b.store) await b.reset();
                return res;
              },
            },
            ownJobs,
            buildFurther,
            approvals,
            stateIndex,
            marks: { ofTurn: () => [] },
            calls: { settled: async () => undefined, weighedOfTurns: () => new Map(), ofTurns: () => [] },
            prompts: { located: () => [] },
            requests: { ofTurn: () => [] },
            trace: { records: async () => [], kept: async () => [] },
            lane: { emptyReplyLeft: async () => false },
            harness: {
              definitions: { list: async () => [{ name: "clerk", off: false }] },
              jobs: {
                start: async () => {
                  checkBooksStarts++;
                  return { id: "job-books-1", scope: { user: USER, chat: CHAT }, agent: "clerk", brief: "check", state: "running", started: 50_000, usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } };
                },
              },
            },
          }) as never;

        const turns = makeTurnsStub(b.store);
        const baseTurns = makeTurnsStub(b.baseStore);

        // 1. world-routes: GET /state/between, GET /world/search, GET /world/kinds/:kind (places + quests), GET /world/promises, POST /world/check-books
        const wRoutes = worldRoutes(turns);
        const baseWRoutes = worldRoutes(baseTurns);

        await b.reset();
        const between = await findRoute(wRoutes, "GET", "/api/v1/chats/:chat/state/between")({ user: USER, params: { chat: CHAT }, query: { from: b.firstTurn } });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(between).toEqual(await findRoute(baseWRoutes, "GET", "/api/v1/chats/:chat/state/between")({ user: USER, params: { chat: CHAT }, query: { from: b.firstTurn } }));

        await b.reset();
        const search = await findRoute(wRoutes, "GET", "/api/v1/chats/:chat/world/search")({ user: USER, params: { chat: CHAT }, query: { words: "cellar" } });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(search).toEqual(await findRoute(baseWRoutes, "GET", "/api/v1/chats/:chat/world/search")({ user: USER, params: { chat: CHAT }, query: { words: "cellar" } }));

        await b.reset();
        const placesKind = await findRoute(wRoutes, "GET", "/api/v1/chats/:chat/world/kinds/:kind")({ user: USER, params: { chat: CHAT, kind: "places" }, query: {} });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(placesKind).toEqual(await findRoute(baseWRoutes, "GET", "/api/v1/chats/:chat/world/kinds/:kind")({ user: USER, params: { chat: CHAT, kind: "places" }, query: {} }));

        await b.reset();
        const questsKind = await findRoute(wRoutes, "GET", "/api/v1/chats/:chat/world/kinds/:kind")({ user: USER, params: { chat: CHAT, kind: "quests" }, query: {} });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(questsKind).toEqual(await findRoute(baseWRoutes, "GET", "/api/v1/chats/:chat/world/kinds/:kind")({ user: USER, params: { chat: CHAT, kind: "quests" }, query: {} }));

        await b.reset();
        const promises = await findRoute(wRoutes, "GET", "/api/v1/chats/:chat/world/promises")({ user: USER, params: { chat: CHAT }, query: {} });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect((promises as { promises: { ref: string }[] }).promises.map((p) => p.ref)).toEqual(["place:cellar"]);

        await b.reset();
        checkBooksStarts = 0;
        const checked = await worldOps(turns).checkBooks(USER, CHAT, { all: true });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(checkBooksStarts).toBe(1); // No side-effect duplication!
        expect(checked.job.id).toBe("job-books-1");

        // 2. Assistant world-pages: chat_between & level_systems
        const makeAssistantCall = (tool: string) => {
          const data: unknown[] = [];
          const replyObj = {
            line() {
              return replyObj;
            },
            data(d: unknown) {
              data.push(d);
              return replyObj;
            },
            fail() {
              return replyObj;
            },
            _data: data,
          };
          return {
            tool,
            chat: CHAT,
            scope: { user: USER, chat: CHAT, session: "s-1" },
            settings: { worldChars: 100_000 },
            deps: { turns: () => turns, services: {} },
            reply: () => replyObj,
          } as never;
        };
        const chatBetweenTool = worldPagesFamily.tools.find((t) => t.name === "chat_between")!;
        await b.reset();
        await chatBetweenTool.run({ from: b.firstTurn }, makeAssistantCall("chat_between"));
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);

        const levelSystemsTool = worldPagesFamily.tools.find((t) => t.name === "level_systems")!;
        await b.reset();
        await levelSystemsTool.run({ ref: "world" }, makeAssistantCall("level_systems"));
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);

        // 3. systems.ts: GET /state/systems (and verify parity with sync systemsAt)
        const sRoutes = systemsRoutes({ store: b.store });
        await b.reset();
        const sysOut = await findRoute(sRoutes, "GET", "/api/v1/chats/:chat/state/systems")({ user: USER, params: { chat: CHAT }, query: { at: "world" } });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(sysOut).toEqual(systemsAt(b.baseStore, USER, CHAT, "world", null));

        // 4. map/routes.ts: GET /maps, GET /maps/:place, POST /maps/:place/keep, POST /maps/:place/moves
        const mRoutes = mapRoutes({ store: b.store, writes: b.writes, live: { publish: () => ({}) as never }, config: async () => MAP_DEFAULTS });
        const baseMRoutes = mapRoutes({ store: b.baseStore, writes: b.writes, live: { publish: () => ({}) as never }, config: async () => MAP_DEFAULTS });

        await b.reset();
        const mapsList = await findRoute(mRoutes, "GET", "/api/v1/chats/:chat/maps")({ user: USER, params: { chat: CHAT }, query: {} });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(mapsList).toEqual(await findRoute(baseMRoutes, "GET", "/api/v1/chats/:chat/maps")({ user: USER, params: { chat: CHAT }, query: {} }));

        await b.reset();
        const mapOne = await findRoute(mRoutes, "GET", "/api/v1/chats/:chat/maps/:place")({ user: USER, params: { chat: CHAT, place: "common_room" }, query: {} });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(mapOne).toEqual(await findRoute(baseMRoutes, "GET", "/api/v1/chats/:chat/maps/:place")({ user: USER, params: { chat: CHAT, place: "common_room" }, query: {} }));

        await b.reset();
        const moved = (await findRoute(mRoutes, "POST", "/api/v1/chats/:chat/maps/:place/moves")({
          user: USER,
          params: { chat: CHAT, place: "common_room" },
          body: { who: POV, square: [5, 3] },
        })) as { undo: string | null };
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(moved.undo).not.toBeNull();
        const ownerAfterMove = b.u.ownerChanges(CHAT).filter((c) => c.by === "player");
        expect(ownerAfterMove).toHaveLength(1); // No side-effect duplication!

        await b.reset();
        const squared = (await findRoute(mRoutes, "POST", "/api/v1/chats/:chat/maps/:place/squares")({
          user: USER,
          params: { chat: CHAT, place: "common_room" },
          body: { strokes: [{ symbol: "B", squares: [[3, 2]] }] },
        })) as { undo: string | null };
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(squared.undo).not.toBeNull();

        await b.reset();
        const kept = (await findRoute(mRoutes, "POST", "/api/v1/chats/:chat/maps/:place/keep")({
          user: USER,
          params: { chat: CHAT, place: "common_room" },
          body: {},
        })) as { draft: { version: number; written: boolean } };
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(kept.draft).toEqual({ version: 1, written: true });

        // 5. routes.ts: turnOps.read (quests, threads, record, unsettled), turnOps.list, GET /chats/:chat/world
        const turnDeps = { turns, chatName: async () => "Sweep", shared: () => ({ value: () => 200 }) as never, weights: async () => ({}) as never };
        const baseTurnDeps = { turns: baseTurns, chatName: async () => "Sweep", shared: () => ({ value: () => 200 }) as never, weights: async () => ({}) as never };
        const tOps = turnOps(turnDeps);
        const baseTOps = turnOps(baseTurnDeps);
        const tRoutes = turnRoutes(turnDeps);

        await b.reset();
        const turnDetail = await tOps.read(USER, CHAT, b.headTurn, undefined, 1, "none");
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(turnDetail.record).not.toBeNull();
        expect(turnDetail.unsettled.length).toBeGreaterThan(0);

        await b.reset();
        const turnList = await tOps.list(USER, CHAT, {});
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(turnList.turns.length).toBe(1);
        expect(turnList.realities).toEqual((await baseTOps.list(USER, CHAT, {})).realities);

        await b.reset();
        const worldTree = await findRoute(tRoutes, "GET", "/api/v1/chats/:chat/world")({ user: USER, params: { chat: CHAT }, query: {} });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect((worldTree as { at: string }).at).toBe("world");

        // 6. review.ts: reviewOps.card and reviewOps.undoChange (no reviewCard fold for membership, prewarmed undo, 1x reversal)
        const rOps = reviewOps(turns);
        const rRoutes = reviewRoutes(turns);
        await b.reset();
        const card = await findRoute(rRoutes, "GET", "/api/v1/chats/:chat/turns/:turn/card")({ user: USER, params: { chat: CHAT, turn: b.headTurn } });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect((card as { lanes: unknown[] }).lanes.length).toBeGreaterThan(0);

        // Unknown change id fails 404 with 0 folds!
        await b.reset();
        await expect(rOps.undoChange(USER, CHAT, b.headTurn, "999999")).rejects.toThrow("has no change 999999");
        expect(b.jobs.length).toBe(0);

        const ownerBeforeUndo = b.u.ownerChanges(CHAT).length;
        await b.reset();
        const undone = await rOps.undoChange(USER, CHAT, b.headTurn, String(b.headMoveChangeId));
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(undone.recorded.length).toBeGreaterThan(0);
        expect(b.u.ownerChanges(CHAT).length - ownerBeforeUndo).toBe(undone.recorded.length); // Exact 1x write!
      } finally {
        await b.close();
      }
    });
  }

  for (const mode of [
    { label: "cold (workerFoldAt=1000)", workerFoldAt: 1000 },
    { label: "over-bar (workerFoldAt=2)", workerFoldAt: 2 },
  ]) {
    test(`[${mode.label}] owed-views, part-view, owner-changes, events, turn-start (and failure non-masking)`, async () => {
      const b = await buildSweepBed(`views-${mode.workerFoldAt}`, mode.workerFoldAt);
      try {
        const files = shippedFilesPort();
        const runs = new Runs(b.db, b.writes);
        await b.writes.run((db) => {
          runs.put(db, {
            id: "run-head",
            user: USER,
            traceRun: null,
            turn: b.headTurn,
            chat: CHAT,
            session: "s-1",
            generation: null,
            target: null,
            swipe: null,
            kind: "new",
            status: "released",
            received: 1000,
            started: 1001,
            firstWord: null,
            released: Date.now() + 60_000,
            finished: Date.now() + 60_001,
            ended: Date.now() + 60_000,
            intent: null,
            thinking: [],
            withoutIntent: false,
            intake: null,
            wait: null,
            folder: null,
            usage: null,
            lookups: { searches: 0, reads: 0 },
            reply: "Bram bolts the shutters.",
            progress: [],
            error: null,
            stoppedBy: null,
            lastText: false,
            notGiven: [],
            base: "",
            saved: null,
            settled: 1003,
            held: null,
            mark: null,
            intentRecord: null,
          });
        });

        const scope: Scope & { turn: string } = { user: USER, chat: CHAT, session: "s-1", turn: b.headTurn };
        const moment: AttachMoment = { task: "Inspect the cellar latch." };

        // 1. owed-views: renderTurnStaged + renderTurnOwed (keeper & clerk), 1x recordOwedStart
        let owedStartCalls = 0;
        const makeLedgerStub = (storeRef: typeof b.store) => {
          const real = new TurnLedgerStore({
            db: b.db,
            writes: b.writes,
            store: storeRef,
            runs,
            files,
            windows: () => ({ read: async () => undefined }),
            live: () => ({ waiting: async () => [], running: () => [] }),
            now: () => 50_000,
            log: NO_LOG,
          });
          return {
            settled: () => real.settled(),
            read: async (u: string, c: string, t: string) => {
              const res = await real.read(u, c, t);
              // Drop store caches after ledger.read so owed-views' own Store.afar path is exercised cold
              // (TurnLedgerStore.read calls promisesOfTurnOffThread via store.offThread in src/turn/ledger.ts, outside sweep scope).
              if (storeRef === b.store) await b.reset();
              return res;
            },
            owedTurnsForLane: () => [{ turn: b.headTurn, behind: 0 }],
            recordOwedStart: async () => {
              owedStartCalls++;
            },
            begunSummaryFor: () => null,
            releaseWatermark: (user: string, turn: string) => real.releaseWatermark(user, turn),
            beatsForPart: () => null,
            beatsGivenBefore: () => new Set<string>(),
            notePartBeats: () => undefined,
            playedForUser: () => null,
            understudyPlayForTurn: () => null,
            setUserCharacterPlay: async () => undefined,
            beatHour: async () => null,
            turnReleasedAt: async () => null,
            owedOnPath: () => [],
            isFirstUnderstudyTurn: () => true,
            ensureFirstUnderstudyTurn: async () => true,
          };
        };

        const owedLedger = makeLedgerStub(b.store);
        const owedDeps: OwedViewDeps = {
          store: b.store,
          runs,
          files: files as never,
          ledger: owedLedger as unknown as TurnLedgerStore,
          windows: () => ({ read: async () => undefined }),
          log: NO_LOG,
        };
        const baseOwedDeps: OwedViewDeps = {
          ...owedDeps,
          store: b.baseStore,
          ledger: makeLedgerStub(b.baseStore) as unknown as TurnLedgerStore,
        };

        await b.reset();
        const stagedText = await renderTurnStaged(owedDeps, scope, b.headTurn);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(stagedText).toContain("Bram"); // Resolved display name, not raw id!
        expect(stagedText).toEqual(await renderTurnStaged(baseOwedDeps, scope, b.headTurn));

        await b.reset();
        owedStartCalls = 0;
        const keeperOwed = await renderTurnOwed(owedDeps, scope, { id: "keeper-1", definition: "keeper", key: "keeper" }, "keeper", moment);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(owedStartCalls).toBe(1); // No side-effect duplication!
        expect(keeperOwed).toEqual(await renderTurnOwed(baseOwedDeps, scope, { id: "keeper-1", definition: "keeper", key: "keeper" }, "keeper", moment));

        await b.reset();
        owedStartCalls = 0;
        const clerkOwed = await renderTurnOwed(owedDeps, scope, { id: "clerk-1", definition: "clerk", key: "clerk" }, "clerk", moment);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(owedStartCalls).toBe(1);
        expect(clerkOwed).toEqual(await renderTurnOwed(baseOwedDeps, scope, { id: "clerk-1", definition: "clerk", key: "clerk" }, "clerk", moment));

        // 2. part-view: renderReplyPart with campfire table conversation (NPC + player character) & 1x side effects
        let notePartBeatsCalls = 0;
        let setUserPlayCalls = 0;
        const outlineWin: SharedWindowView = {
          name: "outline",
          life: "turn",
          members: { owner: "author", writers: ["author"], readers: [] },
          parts: [{ name: "b01", order: 1, versions: [{ version: 1, by: "author", at: 1, turn: b.headTurn, text: "play/hearth\nBram and Wren test the latch." }] }],
          conversation: [],
          lock: null,
          inside: [],
        };
        const tableWin: SharedWindowView = {
          name: "play/hearth",
          life: "turn",
          members: { owner: "gm", writers: ["gm"], readers: ["character:bram", `character:${b.wrenId}`] },
          parts: [],
          conversation: [
            { at: 1, turn: b.headTurn, from: `character:${b.bramId}`, text: "The iron latch is rusted shut." },
            { at: 2, turn: b.headTurn, from: `character:${b.wrenId}`, text: "Hold the lantern higher while I pry it." },
          ],
          lock: null,
          inside: [],
        };
        const partDeps: PartViewDeps = {
          store: b.store,
          files: files as never,
          ledger: {
            ...owedLedger,
            notePartBeats: () => {
              notePartBeatsCalls++;
            },
            setUserCharacterPlay: async () => {
              setUserPlayCalls++;
            },
          } as unknown as TurnLedgerStore,
          windows: () => ({
            read: async (_s, name) => (name === "outline" ? outlineWin : name === "play/hearth" ? tableWin : undefined),
          }),
          log: NO_LOG,
        };
        const basePartDeps: PartViewDeps = {
          ...partDeps,
          store: b.baseStore,
          ledger: { ...makeLedgerStub(b.baseStore) } as unknown as TurnLedgerStore,
        };

        await b.reset();
        notePartBeatsCalls = 0;
        setUserPlayCalls = 0;
        const partText = await renderReplyPart(partDeps, scope, { id: "narrator-1", definition: "narrator", key: "narrator" }, "p1", {
          task: "",
          reply: { part: "p1", beats: ["b01"] },
        });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(notePartBeatsCalls).toBe(1);
        expect(setUserPlayCalls).toBe(1);
        expect(partText).toContain("Played for the player's character by their understudy");
        expect(partText).toContain("Wren Mercer");
        expect(partText).toEqual(
          await renderReplyPart(basePartDeps, scope, { id: "narrator-1", definition: "narrator", key: "narrator" }, "p1", {
            task: "",
            reply: { part: "p1", beats: ["b01"] },
          }),
        );

        // 3. owner-changes: ownerEditsBefore with required Store
        const editTime = Date.now() + 2000;
        await b.writes.run(() =>
          b.u.addOwnerChanges(CHAT, [
            {
              lane: "engine",
              op: "store.value",
              value: { at: "world", key: "shutter_bolt", value: "oiled" },
              by: "player",
              source: "player",
              cite: { tap: "edit-1", request: { kind: "edit", ops: ["set"] }, tell: true },
            },
          ]),
        );
        const afterEditTurn = await b.writes.run(() => b.u.beginTurn({ chat: CHAT, kind: "normal" }));
        // Bump created timestamp of afterEditTurn past the owner change so it is placed before it.
        await b.writes.run((db) => {
          db.run("UPDATE turn SET created = ? WHERE user = ? AND id = ?", [editTime, USER, afterEditTurn.id]);
        });
        await b.reset();
        const edits = await ownerEditsBefore(b.store, USER, CHAT, afterEditTurn.id, TAP_DEFAULTS.tell, b.doc, registry());
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(edits.length).toBe(1);
        expect(edits).toEqual(await ownerEditsBefore(b.baseStore, USER, CHAT, afterEditTurn.id, TAP_DEFAULTS.tell, b.doc, registry()));

        // 4. events.ts: givenViews across world:due, world:books, ruleset, ruleset:index, story:brief, story:scene-digest,
        //    map:drawn, cast:prepare, cast:known, turn:result, cast:members(...), index:known-to-self, AND turnEvents.attachments (ownTo)
        const emptyBooks: LoreBooks = { attached: async () => [], book: async () => null, entries: async () => [], entry: async () => null };
        const emptyTurns: LoreTurns = { activated: async () => null };
        const makeEventsDeps = (storeRef: typeof b.store): EventsDeps => {
          const lore = new Lore({ worlds: storeWorlds(storeRef), books: emptyBooks, turns: emptyTurns, numbers: { next: async () => 1 } as never });
          const loreIndex = new LoreIndex({ db: storeRef.db, writes: b.writes, lore, path: storePath(storeRef) });
          return {
            db: storeRef.db,
            writes: b.writes,
            store: storeRef,
            runs,
            files,
            sources: async () => null,
            loreIndex,
            notes: { drop: async () => undefined } as never,
            suggestions: { file: async () => null } as never,
            tools: async () => [],
            proposals: () => ({ suggested: async () => null }),
            now: () => 50_000,
            jobEnded: async () => undefined,
            jobTold: () => undefined,
            due: timeDue(storeRef),
            kept: () => null,
            log: NO_LOG,
          };
        };

        const evDeps = makeEventsDeps(b.store);
        const baseEvDeps = makeEventsDeps(b.baseStore);
        const gmAgent: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };
        const ensembleAgent: AgentRef = { id: "ens-1", definition: "ensemble", key: "ensemble:hearth-crew", plays: "hearth-crew" };

        const refsToCheck: [string, AgentRef][] = [
          ["world:due", gmAgent],
          ["world:books", gmAgent],
          ["ruleset", gmAgent],
          ["ruleset:index", gmAgent],
          ["story:brief", gmAgent],
          ["story:scene-digest", gmAgent],
          ["map:drawn", gmAgent],
          ["cast:prepare", gmAgent],
          ["cast:known", gmAgent],
          ["turn:result", gmAgent],
          ["cast:members(base)", ensembleAgent],
          ["index:known-to-self", ensembleAgent],
        ];

        for (const [ref, ag] of refsToCheck) {
          await b.reset();
          const got = await givenViews(evDeps, scope, ag, [ref], moment);
          expect({ ref, jobs: b.jobs.length }).toEqual({ ref, jobs: expect.any(Number) });
          if (b.jobs.length === 0) throw new Error(`No worker job for givenView ${ref} (got=${JSON.stringify(got)})`);
          expect(guardWarnings(b.logs)).toEqual([]);
          const expected = await givenViews(baseEvDeps, scope, ag, [ref], moment);
          expect(got).toEqual(expected);
        }

        // turnEvents.attachments with handedBy delegate -> guards ownTo via Store.afar and writes turn_told 1x!
        const toldBefore = toldOf(b.db, USER, b.headTurn).length;
        await b.reset();
        const ev = turnEvents(evDeps);
        const blocks = await ev.attachments(
          scope,
          ensembleAgent,
          [
            { ref: "cast:members(base)", from: "delegate", own: false },
            { ref: "world:due", from: "delegate", own: false },
          ],
          { task: "Hearth check", handedBy: "hearth-crew" },
        );
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(blocks.map((bl) => bl.name)).toEqual(["cast:members(base)"]); // world:due filtered out by ownTo!
        expect(toldOf(b.db, USER, b.headTurn).length - toldBefore).toBe(1); // Exact 1x turn_told write!

        // Guarded ownTo directly (as lane.ts canRead does).
        await b.reset();
        const allowed = await b.store.afar(() => ownTo(evDeps, scope, { plays: "hearth-crew", definition: "ensemble" }, "cast:members(base)"));
        expect(allowed).toBe(true);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);

        // 5. turn-start.ts: renderTurnStart (cast.line + estimateWorldTokens + estimateStoryTokens) & 1x side effects
        let understudyEnsureCalls = 0;
        // Begin an open in-flight turn for renderTurnStart (tied/released turns intentionally return null).
        const openTurn = await b.writes.run(() => b.u.beginTurn({ chat: CHAT, kind: "normal", target: null }).id);
        const openScope: Scope & { turn: string } = { user: USER, chat: CHAT, session: "s-1", turn: openTurn };
        const starts = new TurnStartStore();
        starts.set(USER, openTurn, {
          kind: "new",
          speaker: "Wren Mercer",
          messageRef: "m-11",
          storyTime: "Sat 1 Mar 2031, 8:00 AM",
          parent: b.headTurn,
          workflowAsked: null,
          press: null,
          regenerateWords: null,
          asked: [],
          message: "Did we lock the cellar?",
          lastReply: "Bram bolts the shutters.",
          since: [],
          ended: [],
          situations: [],
          promptTokens: 500,
          chatBeforeMessages: 0,
          chatMessages: 10,
          loreMap: null,
          scene: null,
          heldLoreTexts: [],
        });
        const makeStartDeps = (storeRef: typeof b.store, countEnsure: boolean): TurnStartDeps => ({
          store: storeRef,
          runs,
          files: files as never,
          facts: { defs: () => [], read: async () => ({}) },
          ledger: {
            ...owedLedger,
            turnReleasedAt: async () => null,
            ensureFirstUnderstudyTurn: async () => {
              if (countEnsure) understudyEnsureCalls++;
              return true;
            },
          } as unknown as TurnLedgerStore,
          starts,
          harness: () => ({
            definitions: { list: async () => [], workflows: async () => [], stack: async () => [] } as never,
            sessions: { standing: async () => [], carried: async () => "" } as never,
          }),
          kept: async () => [],
          now: () => 50_000,
          log: NO_LOG,
        });

        const authorAgent: AgentRef = { id: "author-1", definition: "author", key: "author" };
        await b.reset();
        understudyEnsureCalls = 0;
        const startText = await renderTurnStart(makeStartDeps(b.store, true), openScope, authorAgent, { task: "", stretch: { key: "author", first: true } });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(understudyEnsureCalls).toBe(1);
        expect(startText).toContain("Bram"); // cast.line allowed name resolved via Store.afar!
        expect(startText).toContain("The world as it stands");
        expect(startText).toContain("The story's record");

        // Reset delivered flag to compare exact output against no-worker store.
        starts.get(USER, openTurn)!.delivered = false;
        const baseStartText = await renderTurnStart(makeStartDeps(b.baseStore, false), openScope, authorAgent, { task: "", stretch: { key: "author", first: true } });
        expect(startText).toEqual(baseStartText);

        // 6. Failure non-masking + M1 missing-world/joined-turn degradation in part-view loadWorldCtx
        const missingWorldStore = Object.assign(Object.create(Object.getPrototypeOf(b.store)), b.store, {
          afar: async () => {
            throw new StoreInputError("Simulated missing world revision");
          },
        });
        const joinedTurnStore = Object.assign(Object.create(Object.getPrototypeOf(b.store)), b.store, {
          afar: async () => {
            throw new JoinedTurnError(b.headTurn, b.prevTurn);
          },
        });
        const degradedMissing = await renderReplyPart(
          { ...partDeps, store: missingWorldStore },
          scope,
          { id: "narrator-1", definition: "narrator", key: "narrator" },
          "p1",
          { task: "", reply: { part: "p1", beats: ["b01"] } },
        );
        expect(degradedMissing).toContain("## What the part p1 stands on");
        const degradedJoined = await renderReplyPart(
          { ...partDeps, store: joinedTurnStore },
          scope,
          { id: "narrator-1", definition: "narrator", key: "narrator" },
          "p1",
          { task: "", reply: { part: "p1", beats: ["b01"] } },
        );
        expect(degradedJoined).toContain("## What the part p1 stands on");

        const failingStore = Object.assign(Object.create(Object.getPrototypeOf(b.store)), b.store, {
          afar: async () => {
            throw new Error("Simulated worker failure");
          },
        });
        await expect(renderTurnStaged({ ...owedDeps, store: failingStore }, scope, b.headTurn)).rejects.toThrow("Simulated worker failure");
        await expect(renderTurnOwed({ ...owedDeps, store: failingStore }, scope, { id: "keeper-1", definition: "keeper", key: "keeper" }, "keeper", moment)).rejects.toThrow("Simulated worker failure");
        await expect(
          renderReplyPart(
            { ...partDeps, store: failingStore },
            scope,
            { id: "narrator-1", definition: "narrator", key: "narrator" },
            "p1",
            { task: "", reply: { part: "p1", beats: ["b01"] } },
          ),
        ).rejects.toThrow("Simulated worker failure");
        starts.get(USER, openTurn)!.delivered = false;
        await expect(renderTurnStart(makeStartDeps(failingStore, false), openScope, authorAgent, { task: "", stretch: { key: "author", first: true } })).rejects.toThrow("Simulated worker failure");
      } finally {
        await b.close();
      }
    });

    test(`[${mode.label}] ledger (read & onReleased), session-names, near, build-further cold entry points`, async () => {
      const b = await buildSweepBed(`delta-${mode.workerFoldAt}`, mode.workerFoldAt);
      try {
        const files = shippedFilesPort();
        const runs = new Runs(b.db, b.writes);
        const makeLedger = (storeRef: typeof b.store) =>
          new TurnLedgerStore({
            db: b.db,
            writes: b.writes,
            store: storeRef,
            runs,
            files,
            windows: () => ({ read: async () => undefined }),
            live: () => ({ waiting: async () => [], running: () => [] }),
            now: () => 50_000,
            log: NO_LOG,
          });
        const ledger = makeLedger(b.store);
        const baseLedger = makeLedger(b.baseStore);

        // 1. ledger.ts:657 promisesOfTurnOffThread + TurnLedgerStore.read
        await b.reset();
        const promises = await promisesOfTurnOffThread(b.store, USER, CHAT, b.prevTurn);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(promises.map((p) => p.ref)).toEqual(["place:cellar"]);
        expect(promises).toEqual(await promisesOfTurnOffThread(b.baseStore, USER, CHAT, b.prevTurn));

        await b.reset();
        const readSnap = await ledger.read(USER, CHAT, b.prevTurn);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(readSnap.promises.map((p) => p.ref)).toEqual(["place:cellar"]);
        expect(readSnap.promises).toEqual((await baseLedger.read(USER, CHAT, b.prevTurn)).promises);

        // 2. ledger.ts:2693,2700,2725 onReleased (CastRecord + StoryRecord + promisesOfTurnOffThread + clockMoved)
        const relTurn = await b.writes.run(() => {
          const t = b.u.beginTurn({ chat: CHAT, kind: "normal", target: null });
          b.u.addChanges(t.id, engine(tick(45)));
          return t.id;
        });
        await b.reset();
        await ledger.onReleased({ user: USER, chat: CHAT, session: "s-1", turn: relTurn }, { by: { id: "author-1", definition: "author" }, form: "tags", length: 24 }, 60_000);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        const relLedger = await ledger.read(USER, CHAT, relTurn);
        expect(relLedger.owed.some((o) => o.item === "engine")).toBe(true);

        // 3. session-names.ts:30 ChatSessionNamer.createOffThread
        await b.reset();
        const namer = await ChatSessionNamer.createOffThread(b.store, USER, CHAT);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        const baseNamer = await ChatSessionNamer.createOffThread(b.baseStore, USER, CHAT);
        expect(namer.resolve({ key: `character:${b.wrenId}` })).toEqual(baseNamer.resolve({ key: `character:${b.wrenId}` }));
        expect(namer.resolve({ key: `character:${b.bramId}` })).toEqual(baseNamer.resolve({ key: `character:${b.bramId}` }));

        // 4. near.ts:129,175 createNearLook (foldedStateOf + CastRecord.read)
        const emptyLoreIndex = {
          entries: async () => [],
          search: async () => [],
        } as unknown as LoreIndex;
        const makeNear = (storeRef: typeof b.store) =>
          createNearLook({
            store: storeRef,
            loreIndex: emptyLoreIndex,
            lorePorts: { read: async () => [], search: async () => [] },
          });
        const near = makeNear(b.store);
        const baseNear = makeNear(b.baseStore);
        await b.reset();
        const nearRes = await near({
          scope: { user: USER, chat: CHAT, session: "s-1", turn: b.headTurn },
          agent: { id: "keeper-1", definition: "keeper" },
          name: "Bram",
          kind: "knowledge",
          words: "cellar latch",
          readTool: "cast_query",
        });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(nearRes.stands.some((s) => s.in === "cast")).toBe(true);
        expect(nearRes).toEqual(
          await baseNear({
            scope: { user: USER, chat: CHAT, session: "s-1", turn: b.headTurn },
            agent: { id: "keeper-1", definition: "keeper" },
            name: "Bram",
            kind: "knowledge",
            words: "cellar latch",
            readTool: "cast_query",
          }),
        );

        // 5. build-further.ts:464,500,708,752,888,976 (candidates, renderPromiseContext, renderBuildFurtherContext, startBuildFurther activeTurnAtPlace, releaseHeld)
        const ownJobs = new OwnJobs({ db: b.db, writes: b.writes, log: NO_LOG, now: () => 50_000, jobs: () => ({ list: async () => ({ jobs: [] }) }) });
        let launchedJobs = 0;
        const makeBuildFurther = (storeRef: typeof b.store) =>
          new BuildFurtherService({
            db: b.db,
            writes: b.writes,
            store: storeRef,
            runs,
            ledger: makeLedger(storeRef),
            files: files as never,
            harness: () => ({
              jobs: {
                start: async () => {
                  launchedJobs++;
                  return { id: `bf-job-${launchedJobs}`, scope: { user: USER, chat: CHAT }, agent: "clerk", brief: "bf", startedBy: "user", state: "running", started: 50_000, usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } as never;
                },
              } as never,
              definitions: { list: async () => [{ name: "clerk", off: false }] as never },
              windows: { read: async () => undefined },
            }),
            ownJobs,
            due: timeDue(storeRef),
            now: () => 50_000,
            log: NO_LOG,
          });
        const bf = makeBuildFurther(b.store);
        const baseBf = makeBuildFurther(b.baseStore);

        await b.reset();
        const cands = await bf.candidates(USER, CHAT);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(cands).toEqual(await baseBf.candidates(USER, CHAT));

        const scope: Scope = { user: USER, chat: CHAT, session: "s-1" };
        await b.reset();
        const promCtx = await bf.renderPromiseContext(scope, "place:cellar");
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(promCtx).toContain("# Promise: The Cellar [cellar]");
        expect(promCtx).toEqual(await baseBf.renderPromiseContext(scope, "place:cellar"));

        await b.reset();
        const bfCtx = await bf.renderBuildFurtherContext(scope, "place:common_room");
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(bfCtx).toContain("# Place to build further:");
        expect(bfCtx).toEqual(await baseBf.renderBuildFurtherContext(scope, "place:common_room"));

        // startBuildFurther via live external entry worldOps.startBuildFurther holds when active open turn `relTurn` is at common_room,
        // then releaseHeld with another open turn `otherOpenTurn` (at cellar) exercises :752 activeTurnAtPlace cold fold and releases the held job!
        const otherOpenTurn = await b.writes.run(() => {
          const t = b.u.beginTurn({ chat: CHAT, kind: "normal", target: null });
          b.u.addChanges(t.id, engine(goTo(POV, "cellar")));
          return t.id;
        });
        await b.writes.run((db) => {
          db.run("INSERT OR REPLACE INTO turn_ledger (user, turn, chat, session, message, released_at, created) VALUES (?, ?, ?, 's-1', '{}', NULL, 50000)", [USER, relTurn, CHAT]);
          db.run("INSERT OR REPLACE INTO turn_ledger (user, turn, chat, session, message, released_at, created) VALUES (?, ?, ?, 's-1', '{}', NULL, 50001)", [USER, otherOpenTurn, CHAT]);
        });
        const wOps = worldOps({ store: b.store, buildFurther: bf } as never);
        await b.reset();
        const started = await wOps.startBuildFurther(USER, CHAT, { place: "common_room" });
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(started.held).toBe(true);
        expect(started.heldForTurn).toBe(relTurn);

        await b.reset();
        launchedJobs = 0;
        const released = await bf.releaseHeld(USER, CHAT, relTurn);
        expect(b.jobs.length).toBeGreaterThan(0);
        expect(guardWarnings(b.logs)).toEqual([]);
        expect(released).toHaveLength(1);
        expect(launchedJobs).toBe(1);

        // 6. Failure non-masking on ledger.ts:657 & :2693/:2725
        const failingStore = Object.assign(Object.create(Object.getPrototypeOf(b.store)), b.store, {
          afar: async () => {
            throw new Error("Simulated worker failure");
          },
        });
        await expect(promisesOfTurnOffThread(failingStore, USER, CHAT, b.prevTurn)).rejects.toThrow("Simulated worker failure");
        const failTurn = await b.writes.run(() => b.u.beginTurn({ chat: CHAT, kind: "normal", target: null }).id);
        const failWarnings: string[] = [];
        const failingLedger = new TurnLedgerStore({
          db: b.db,
          writes: b.writes,
          store: failingStore,
          runs,
          files,
          windows: () => ({ read: async () => undefined }),
          live: () => ({ waiting: async () => [], running: () => [] }),
          now: () => 50_000,
          log: { ...NO_LOG, warn: (m, f) => failWarnings.push(`${m} ${JSON.stringify(f ?? {})}`) },
        });
        await failingLedger.onReleased({ user: USER, chat: CHAT, session: "s-1", turn: failTurn }, { by: { id: "author-1", definition: "author" }, form: "tags", length: 11 }, 61_000);
        expect(failWarnings.some((w) => w.includes("Simulated worker failure"))).toBe(true);
        const failRow = b.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(USER, failTurn);
        expect(failRow?.released_at ?? null).toBeNull();
      } finally {
        await b.close();
      }
    });
  }
});
