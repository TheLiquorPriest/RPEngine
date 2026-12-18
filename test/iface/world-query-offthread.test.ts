// Regression tests for main-thread `guardLong` fold warnings and throws on long (>600-change) chats:
// `compiledSpot` (in HTTP route `awayAgain` mode, e.g. Agents page `world:spot` previews) and
// `WORLD_QUERY` (`spot`, `at: "place:..."`, and `at: "quests"`) offload long historical folds to the
// worker thread with 0 errors and 0 `guardLong` warnings.

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject, Scope } from "rp-harness/contracts";
import type { ToolCtx, ToolResult } from "../../src/shared/host-contracts";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { Workers } from "../../src/app/workers/pool";
import { readLimits } from "../../src/app/workers/reads";
import { loadGuidance } from "../../src/app/guidance";
import { engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { answerLines } from "../../src/iface/tools";
import { CAST_MIGRATIONS } from "../../src/cast/schema";
import { sliceOf } from "../../src/store/realities";
import { putBindings } from "../../src/lore/bindings";
import { LORE_MIGRATIONS } from "../../src/lore/schema";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { hashJson } from "../../src/shared/hash";
import { awayAgain, type FoldDone, type FoldJob, type StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { timeDue } from "../../src/store/due";
import { migrateStore } from "../../src/store/schema";
import { openStore } from "../../src/store/store";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { RPE_GUIDANCE } from "../../src/tree/shipped";
import { compiledSpot } from "../../src/turn/world-overview";
import { CHAT, DUE, PORTS, registry, USER, world } from "./rig";

const folder = mkdtempSync(join(tmpdir(), "rpe-wq-offthread-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function threadOn(file: string): { path: string; jobs: FoldJob[]; run(brief: StoreBrief, job: FoldJob): Promise<FoldDone> } {
  const jobs: FoldJob[] = [];
  return {
    path: file,
    jobs,
    run: async (brief, job) => {
      jobs.push(job);
      return foldAway({ brief, job }, [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA]);
    },
  };
}

// These tests exercise the actual callable surface returned by engineTools.
function assertRunnable(tool: unknown): asserts tool is { run(args: JsonObject, ctx: ToolCtx): Promise<ToolResult> } {
  if (!tool || typeof tool !== "object" || !("run" in tool) || typeof tool.run !== "function") {
    throw new Error("Expected a runnable world tool");
  }
}

type FilesPort = Parameters<typeof compiledSpot>[0]["files"] & Parameters<typeof loadGuidance>[0];

/** Minimal read-only FilesPort backed by shipped RPE guidance for `compiledSpot`. */
function shippedFilesPort(): FilesPort {
  const readShipped = async (path: string) => {
    const rel = path.replace(/^@shipped\//, "");
    const file = Bun.file(join(RPE_GUIDANCE, rel));
    if (!(await file.exists())) return { status: "missing" as const };
    return { status: "read" as const, text: await file.text() };
  };
  return {
    layers: () => [{ level: "shipped", mount: "@shipped/", folders: { prompts: ".prompts", agents: ".agents", rules: ".rules", skills: ".skills", tools: ".tools" }, config: "RPE-global.yml" }],
    places: () => ({ notes: "notes/", session: "sessions/s-1/", writable: [] }),
    read: async (_scope: unknown, path: string) => await readShipped(path),
    list: async () => [],
    write: async () => ({ ok: false, reason: "mounted" }),
    remove: async () => ({ ok: false, reason: "mounted" }),
  } as unknown as FilesPort;
}

test("compiledSpot (in route awayAgain mode) and WORLD_QUERY (spot, place, quests) fold >600-change history off-thread with 0 errors and 0 guardLong warnings", async () => {
  const file = join(folder, "long-chat.db");
  const away = threadOn(file);
  const said: string[] = [];
  const doc = world();
  const revision = hashJson(doc);
  const db = openDatabase(file, 2_000);
  migrateStore(db);

  // Default workerFoldAt is 500; we record >600 changes before setting a place fact and a quest stage
  // so folding historical turns for `placeLines` -> `factReader` -> `timeOf` and `queryQuests` -> `trailsOf`
  // exceeds `guardLong`'s bar!
  const store = openStore({
    db,
    registry: registry(),
    worlds: (r: string) => (r === revision ? doc : undefined),
    areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA],
    away,
    workerFoldAt: 500,
    snapshotEvery: 10_000,
    turnStatesKept: 0,
    log: (message) => said.push(message),
  });
  const writes = new WriteQueue(db, 10);
  const s = store.user(USER);
  const workers = new Workers({ threads: 1, name: "read", log: { debug() {}, info() {}, warn() {}, error() {} } });

  try {
    await writes.run(() => {
      s.putWorld(revision, doc);
      s.createChat({ id: CHAT, world: doc.id, revision });
    });

    // Build >600 changes along the chat path before recording a place fact and a quest update.
    let prevNode: string | null | undefined;
    for (let t = 0; t < 13; t++) {
      const turn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new", ...(prevNode !== undefined ? { on: prevNode } : {}) }));
      await writes.run(() =>
        s.addChanges(
          turn.id,
          Array.from({ length: 50 }, () => ({ lane: "engine" as const, op: "clock", value: { type: "clock", minutes: 1, cause: "tick" } })),
        ),
      );
      const tied = await writes.run(() => s.tieTurn(turn.id, { message: `m-${t}`, hash: `h-${t}` }));
      prevNode = tied.node;
    }

    const tools = new Map(
      (
        await engineTools({
          store: s,
          offThread: <T>(read: () => T) => store.offThread(read),
          env: store.env,
          writes,
          files: shippedTexts(),
          search: stateScan,
          ...PORTS, due: timeDue(store),
          placeSources: { bindings: () => [], entry: async () => null },
          spotOf: (_user, _turn, key) => key === "table" ? "place:common_room" : null,
        })
      ).map((t) => [t.name, t]),
    );
    const callTool = async (name: string, args: JsonObject, turnId: string) => {
      const tool = tools.get(name)!;
      assertRunnable(tool);
      const ctx: ToolCtx = {
        scope: { user: USER, chat: CHAT, session: "s-1", turn: turnId },
        agent: { id: "gm-1", definition: "gm" },
        run: "run-1",
        callId: `call-${Math.random()}`,
        signal: new AbortController().signal,
        right: "yes",
        onUpdate: () => undefined,
      };
      return await tool.run(args, ctx);
    };

    // Turn 14 (>650 changes deep): record a place fact on `common_room` and advance track `errand`.
    const factTurn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new", ...(prevNode !== undefined ? { on: prevNode } : {}) }));
    const applied = await callTool(
      "world_apply",
      {
        operations: [
          { op: "fact", about: "common_room", key: "roof", value: "Patched after the storm.", part: "feature", source: { from: "default" } },
          { op: "quest", quest: "errand", stage: "done", outcome: "met", why: "Delivered to the harbor.", source: { from: "default" } },
        ],
      },
      factTurn.id,
    );
    expect(applied.error).toBeFalsy();
    const tiedFact = await writes.run(() => s.tieTurn(factTurn.id, { message: "m-fact", hash: "h-fact" }));

    // Turn 15: current turn (head).
    const headTurn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new", on: tiedFact.node }));
    await writes.run(() => s.addChanges(headTurn.id, [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 5, cause: "tick" } }]));
    await writes.run(() => s.tieTurn(headTurn.id, { message: "m-head", hash: "h-head" }));

    const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: headTurn.id };
    const filesPort = shippedFilesPort();
    const guidance = loadGuidance(filesPort, scope);
    const noopLog = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

    // 1. `compiledSpot` inside `awayAgain` (non-turn route mode, e.g. Agents page preview):
    // Even if a caller catches errors (as Agents page previews do), `compiledSpot` must NOT throw FoldAway!
    store.dropCaches();
    away.jobs.length = 0;
    said.length = 0;
    const spotBlock = await awayAgain(async () => {
      try {
        return await compiledSpot(
          { store, files: filesPort, due: DUE, log: noopLog },
          { user: USER, chat: CHAT, session: "no-session" },
          guidance,
          ["common_room"],
        );
      } catch (error) {
        throw new Error(`compiledSpot threw inside route preview: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    expect(spotBlock).not.toBeNull();
    expect(spotBlock?.text).toContain("Patched after the storm.");
    expect(away.jobs.length).toBeGreaterThan(0);
    expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);

    // 2. `WORLD_QUERY` in turn mode (outside `awayAgain`) for `spot`, `at: "place:common_room"`, and `at: "quests"`:
    const callWq = (args: JsonObject) => callTool("world_query", args, headTurn.id);

    // 2a. `world_query({ spot: "common_room" })`
    store.dropCaches();
    away.jobs.length = 0;
    said.length = 0;
    const resSpot = await callWq({ spot: "common_room" });
    expect(resSpot.error).toBeFalsy();
    expect(resSpot.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")).toContain("Patched after the storm.");
    expect(away.jobs.length).toBeGreaterThan(0);
    expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);

    // 2b. `world_query({ at: "place:common_room" })`
    store.dropCaches();
    away.jobs.length = 0;
    said.length = 0;
    const resPlace = await callWq({ at: "place:common_room" });
    expect(resPlace.error).toBeFalsy();
    expect(resPlace.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")).toContain("Patched after the storm.");
    expect(away.jobs.length).toBeGreaterThan(0);
    expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);

    // 2c. `world_query({ at: "quests" })`
    store.dropCaches();
    away.jobs.length = 0;
    said.length = 0;
    const resQuests = await callWq({ at: "quests" });
    expect(resQuests.error).toBeFalsy();
    expect(resQuests.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")).toContain("The sealed letter");
    // Unlike historical place evidence, current quest status is materialized.
    expect(s.projections.native(CHAT, headTurn.id)).toBe(true);
    expect(away.jobs).toHaveLength(0);
    expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);

    const binding = LORE_MIGRATIONS.find((m) => m.version === 10)!;
    if ("sql" in binding) await writes.run(() => db.run(binding.sql));
    let source = { title: "Atlas", revision: "v2" };
    const looked: string[] = [];
    const aliases: string[] = [];
    const workerTool = (await engineTools({
      spotOf: (_user, _turn, key) => { aliases.push(key); return key === "table" ? "place:common_room" : null; },
      placeSources: {
        bindings: () => { throw new Error("main thread"); },
        entry: async (_scope, entry) => { looked.push(entry); return source; },
      },
      reads: { workers, store, files: filesPort }, store: s, env: store.env, writes,
      files: shippedTexts(), search: stateScan, ...PORTS, due: timeDue(store) })).find((tool) => tool.name === "world_query")!;
    assertRunnable(workerTool);
    const query = (args: JsonObject) => workerTool.run(args, { scope, agent: { id: "gm-1", definition: "gm" }, run: "run-1",
      callId: "read", signal: new AbortController().signal, onUpdate() {} });
    store.dropCaches();
    away.jobs.length = 0;

    expect((await query({ spot: "common_room" })).content).toEqual(resSpot.content);
    expect((await query({ at: "place:common_room" })).content).toEqual(resPlace.content);
    expect((await query({ at: "quests" })).content).toEqual(resQuests.content);
    expect(away.jobs).toHaveLength(0);
    expect((await query({ spot: "table" })).content).toEqual((await callWq({ spot: "table" })).content);
    await writes.run(() => {
      const place = [{ record: "place:common_room", linked: true, aspect: "layout" }];
      putBindings(db, USER, "e-1", "owner", place, null, 1);
      putBindings(db, USER, "e-2", "run", place, null, 2);
      putBindings(db, USER, "e-2", "owner", [{ ...place[0]!, record: "place:cellar" }], null, 3);
      putBindings(db, "other", "e-3", "owner", place, null, 4);
    });
    expect((await query({ at: "place:common_room" })).error).toBeFalsy();
    expect(looked).toEqual(["e-1"]);
    const handed: string[] = [];
    const held: ToolCtx = {
      scope, agent: { id: "gm-1", definition: "gm" }, run: "run-1", callId: "held", signal: new AbortController().signal, onUpdate() {},
      reader: async (_question, given) => {
        handed.push(given[0]!.text);
        return { content: [], park: {} } as unknown as ToolResult;
      },
    };
    const asked = { at: "place:common_room", question: "?" };
    await workerTool.run(asked, held);
    source = { title: "Charts", revision: "v3" };
    await workerTool.run(asked, held);
    expect(handed[0]).toContain("Atlas");
    expect(handed[1]).toContain("Charts");
    expect(handed[1]).not.toContain("Atlas");
    expect(looked).toHaveLength(3);
    expect((await query({ spot: ["common_room", 2] })).error).toBeTruthy();
    expect((await query({ spot: "common_room", at: "quests" })).error).toBeTruthy();
    const refused = await query({ spot: Array(readLimits().perCall + 1).fill("common_room") });
    expect(refused.error).toBeTruthy();
    const refusal = (await answerLines({ files: shippedTexts() })).line("query_refused", { reason: "oversized", retryable: false });
    expect(refusal).toBeTruthy();
    expect(refused.content).toContainEqual({ type: "text", text: refusal! });
    expect(JSON.stringify(refused.content)).toContain("oversized");
    expect(aliases).toEqual(["common_room", "table"]);

    // 2d. `world_query({ at: "common_room", due: "six hours" })` formats multi-line pretty JSON when serialized > 200 chars.
    const resDue = await callWq({ at: "common_room", due: "six hours" });
    expect(resDue.error).toBeFalsy();
    const dueJsonPart = resDue.content.find((c) => c.type === "text" && c.text.includes('"due"'));
    expect(dueJsonPart?.type === "text" && dueJsonPart.text.includes("\n")).toBe(true);
    expect(() => JSON.parse(dueJsonPart?.type === "text" ? dueJsonPart.text : "")).not.toThrow();
  } finally {
    await workers.close();
    await writes.close();
    store.close();
  }
});

test("compiledSpot and WORLD_QUERY fold 12+ distinct historical fact turns (> statesPerChat = 8) on a cold cache with 0 LRU thrashing and 0 guardLong warnings", async () => {
  const file = join(folder, "many-fact-turns.db");
  const away = threadOn(file);
  const said: string[] = [];
  const doc = world();
  const revision = hashJson(doc);
  const db = openDatabase(file, 2_000);
  migrateStore(db);

  const store = openStore({
    db,
    registry: registry(),
    worlds: (r: string) => (r === revision ? doc : undefined),
    areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA],
    away,
    workerFoldAt: 500,
    statesPerChat: 8,
    snapshotEvery: 10_000,
    turnStatesKept: 0,
    log: (message) => said.push(message),
  });
  const writes = new WriteQueue(db, 10);
  const s = store.user(USER);

  try {
    await writes.run(() => {
      s.putWorld(revision, doc);
      s.createChat({ id: CHAT, world: doc.id, revision });
    });

    // Build >550 changes along the chat path so every subsequent turn exceeds `workerFoldAt = 500`.
    let prevNode: string | null | undefined;
    for (let t = 0; t < 11; t++) {
      const turn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new", ...(prevNode !== undefined ? { on: prevNode } : {}) }));
      await writes.run(() =>
        s.addChanges(
          turn.id,
          Array.from({ length: 50 }, () => ({ lane: "engine" as const, op: "clock", value: { type: "clock", minutes: 1, cause: "tick" } })),
        ),
      );
      const tied = await writes.run(() => s.tieTurn(turn.id, { message: `m-base-${t}`, hash: `h-base-${t}` }));
      prevNode = tied.node;
    }

    const tools = new Map(
      (
        await engineTools({
          store: s,
          offThread: <T>(read: () => T) => store.offThread(read),
          env: store.env,
          writes,
          files: shippedTexts(),
          search: stateScan,
          ...PORTS,
        })
      ).map((t) => [t.name, t]),
    );
    const callTool = async (name: string, args: JsonObject, turnId: string) => {
      const tool = tools.get(name)!;
      assertRunnable(tool);
      const ctx: ToolCtx = {
        scope: { user: USER, chat: CHAT, session: "s-1", turn: turnId },
        agent: { id: "gm-1", definition: "gm" },
        run: "run-1",
        callId: `call-${Math.random()}`,
        signal: new AbortController().signal,
        right: "yes",
        onUpdate: () => undefined,
      };
      return await tool.run(args, ctx);
    };

    // Record 13 distinct standing facts (`since` and `feature`) across 13 distinct historical turns (> statesPerChat = 8).
    const factTurns = 13;
    for (let i = 0; i < factTurns; i++) {
      const turn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new", ...(prevNode !== undefined ? { on: prevNode } : {}) }));
      await writes.run(() => s.addChanges(turn.id, [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 10, cause: `step-${i}` } }]));
      const part = i % 2 === 0 ? "since" : "feature";
      const applied = await callTool(
        "world_apply",
        {
          operations: [
            { op: "fact", about: "common_room", key: `mark_${i}`, value: `Room mark number ${i}.`, part, source: { from: "default" } },
          ],
        },
        turn.id,
      );
      expect(applied.error).toBeFalsy();
      const tied = await writes.run(() => s.tieTurn(turn.id, { message: `m-fact-${i}`, hash: `h-fact-${i}` }));
      prevNode = tied.node;
    }

    const headTurn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new", ...(prevNode !== undefined ? { on: prevNode } : {}) }));
    await writes.run(() => s.addChanges(headTurn.id, [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 5, cause: "head" } }]));
    await writes.run(() => s.tieTurn(headTurn.id, { message: "m-head", hash: "h-head" }));

    const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: headTurn.id };
    const filesPort = shippedFilesPort();
    const guidance = loadGuidance(filesPort, scope);
    const noopLog = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

    // 1. Cold-cache `compiledSpot` must fold each historical turn at most once with 0 `guardLong` warnings!
    store.dropCaches();
    away.jobs.length = 0;
    said.length = 0;
    const spotBlock = await compiledSpot({ store, files: filesPort, due: DUE, log: noopLog }, scope, guidance, ["common_room"]);
    expect(spotBlock).not.toBeNull();
    expect(spotBlock?.text).toContain("Room mark number 0.");
    expect(spotBlock?.text).toContain("Room mark number 12.");
    expect(away.jobs.length).toBeLessThanOrEqual(factTurns + 2);
    expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);

    // 2. Cold-cache `WORLD_QUERY` (`spot` and `at: "place:common_room"`) must also finish with 0 `guardLong` warnings!
    store.dropCaches();
    away.jobs.length = 0;
    said.length = 0;
    const resSpot = await callTool("world_query", { spot: "common_room" }, headTurn.id);
    expect(resSpot.error).toBeFalsy();
    const spotText = resSpot.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    expect(spotText).toContain("Room mark number 0.");
    expect(spotText).toContain("Room mark number 12.");
    expect(away.jobs.length).toBeLessThanOrEqual(factTurns + 2);
    expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);

    store.dropCaches();
    away.jobs.length = 0;
    said.length = 0;
    const resPlace = await callTool("world_query", { at: "place:common_room" }, headTurn.id);
    expect(resPlace.error).toBeFalsy();
    const placeText = resPlace.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    expect(placeText).toContain("Room mark number 0.");
    expect(placeText).toContain("Room mark number 12.");
    expect(away.jobs.length).toBeLessThanOrEqual(factTurns + 2);
    expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);
  } finally {
    await writes.close();
    store.close();
  }
});

test("a held question rechecks the actual trial, reality, authorization and generation before handing a source to its reader", async () => {
  const db = openDatabase(join(folder, "trials.db"), 2000);
  migrateStore(db);
  const doc = world();
  const revision = hashJson(doc);
  const store = openStore({ db, registry: registry(), worlds: (r) => r === revision ? doc : undefined });
  const writes = new WriteQueue(db, 10);
  const s = store.user(USER);
  const workers = new Workers({ threads: 1, name: "trial", log: { debug() {}, info() {}, warn() {}, error() {} } });
  try {
    const turn = await writes.run(() => {
      for (const m of CAST_MIGRATIONS) {
        if ("sql" in m) db.run(m.sql);
        else m.up(db, USER);
      }
      s.putWorld(revision, doc);
      s.createChat({ id: CHAT, world: doc.id, revision });
      return s.beginTurn({ chat: CHAT, kind: "new" });
    });
    const scope = { user: USER, chat: CHAT, turn: turn.id, session: "s" };
    const state = structuredClone(s.stateFor(turn.id, null).state);
    const other = structuredClone(sliceOf(state));
    other.reality = { ...other.reality, id: "r2", name: "Hidden inlet" };
    other.world.entities.bram!.fields.mood = "trial-only";
    state.others = { r2: other };
    const trial = await writes.run(() => s.trials.open({
      turn: turn.id, chat: CHAT, name: "test", owner: "gm", who: "gm", seed: "seed", baseUpto: 0, openState: state, baseState: state,
      atClock: null, atLabel: null, beat: null, purpose: null, isTable: true, now: 1,
    }));
    let swap = false;
    const tools = await engineTools({
      store: s, env: store.env, writes, files: shippedTexts(), reads: { store, workers, scope: () => scope }, search: stateScan, ...PORTS,
      spotOf: async () => {
        if (swap) await writes.run(() => db.run("UPDATE turn SET generation = ? WHERE user = ? AND id = ?", ["replacement", USER, turn.id]));
        return null;
      },
    });
    const tool = tools.find((t) => t.name === "world_query")!;
    assertRunnable(tool);
    const ctx: ToolCtx = { scope, agent: { id: "a", definition: "gm" }, signal: new AbortController().signal, run: "r", callId: "c", onUpdate() {} };
    const named = { at: "bram", reality: "r2", depth: "full" };
    const args = { ...named, trial: "test" };
    const actual = await tool.run(args, ctx);
    expect(actual.error).toBeUndefined();
    expect(JSON.stringify(actual.content)).toContain("trial-only");
    expect((await tool.run(named, { ...ctx, wakingWindow: "test" })).content).toEqual(actual.content);
    expect((await tool.run(named, ctx)).error).toBe(true);
    const sources: string[] = [];
    const parked: ToolCtx = { ...ctx, reader: async (_q, given) => {
      sources.push(given[0]!.text);
      return { content: [], park: {} } as unknown as ToolResult;
    } };
    const ask = { ...args, question: "?" };
    await tool.run(ask, parked);
    expect(sources[0]).toContain("trial-only");
    const denied = await tool.run(ask, { ...parked, agent: { ...ctx.agent, definition: "character", plays: "unknown" } });
    expect(denied.error).toBe(true);
    expect(JSON.stringify(denied)).not.toContain("Hidden inlet");
    expect(JSON.stringify(denied)).not.toContain("trial-only");
    await writes.run(() => s.trials.setStatus(trial.id, "dropped", 2));
    expect((await tool.run(ask, parked)).error).toBe(true);
    expect(sources).toHaveLength(1);
    swap = true;
    const stale = await tool.run({ spot: "common_room" }, ctx);
    expect(stale.details).toMatchObject({ refused: { reason: "stale", retryable: true } });
    const refusal = (await answerLines({ files: shippedTexts() })).line("query_refused", { reason: "stale", retryable: true });
    expect(stale.content).toContainEqual({ type: "text", text: refusal! });
  } finally {
    await workers.close();
    await writes.close();
    store.close();
  }
});
