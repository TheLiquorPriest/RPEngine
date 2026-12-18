// Guarded off-thread world overview, briefing `worldStateBeside` -> `tidyHolds`, `compiledSpot`, `drawnLayer`, and `stageAt`
// reads (Patch 3.2.2.4.12 integration): proves long-path / small-cache (`statesPerChat: 1`) reads with many earlier placed
// changes and a `too_big` hold finish without thrashing or stale state across retries, `compiledSpot` uses only `placeLinesAt`
// without walking discarded hold history, `rendered` output effects stay outside retryable reads (no duplicate writes), and
// cold `compiledPromises`, `drawnLayer`, and `stageAt` reads offload cleanly. Every name, chat and turn here is invented.

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FilesPort, JsonObject, Scope } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import { loadGuidance } from "../../src/app/guidance";
import { CAST_STORE_AREA } from "../../src/cast";
import { mapView, mapWording } from "../../src/iface";
import { PLACE_OPS, PLACE_STORE_AREA } from "../../src/places";
import { QUEST_STORE_AREA } from "../../src/quests";
import { hashJson } from "../../src/shared/hash";
import type { LedgerEvent } from "../../src/shared/ledger";
import { migrateStore, openStore, storedWorlds, timeDue, worldState } from "../../src/store";
import type { FoldJob, StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { STORY_STORE_AREA } from "../../src/story";
import { RPE_GUIDANCE } from "../../src/tree/shipped";
import { turnSettings } from "../../src/turn/settings";
import { stageAt } from "../../src/turn/stage";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { guidanceTexts } from "../../src/turn/texts";
import { drawnLayer, PARTS, worldStateBeside } from "../../src/turn/turns";
import { compiledPromises, compiledSpot, compiledWorld } from "../../src/turn/world-overview";
import { engine, inventedWorld, POV, registry, tick } from "../store/fixtures";

const USER = "u-overview-join";
const CHAT = "c-overview-join";
const NO_LOG = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const ALL_AREAS = [STORY_STORE_AREA, CAST_STORE_AREA, PLACE_STORE_AREA, QUEST_STORE_AREA] as const;

const folder = mkdtempSync(join(tmpdir(), "rpe-world-overview-offthread-"));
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

function guardWarnings(logs: readonly string[]): string[] {
  return logs.filter(
    (m) =>
      m.includes("A fold over the bar ran on RPE's thread") ||
      m.includes("A long fold could not run on a worker thread"),
  );
}

/** Builds a long invented chat with 22 placed-change ancestors, a `too_big` wardrobe hold, and an open Promise. */
async function buildLongPlacedChat(name: string, options: { statesPerChat: number; onAway?: (job: FoldJob) => void }) {
  const file = join(folder, `${name}.db`);
  const db = new Database(file, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  migrateStore(db);
  for (const step of HARNESS_MIGRATIONS) db.exec(step.sql);

  const jobs: FoldJob[] = [];
  const logs: string[] = [];
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      jobs.push(job);
      const done = foldAway({ brief, job }, ALL_AREAS);
      options.onAway?.(job);
      return done;
    },
  };

  const doc = inventedWorld();
  const revision = hashJson(doc);
  const store = openStore({
    db,
    registry: registry(),
    worlds: storedWorlds(db),
    areas: ALL_AREAS,
    away,
    workerFoldAt: 2,
    snapshotEvery: 10_000,
    statesPerChat: options.statesPerChat,
    turnStatesKept: 0,
    log: (message) => logs.push(message),
  });
  const writes = new WriteQueue(db, 10);
  const u = store.user(USER);

  await writes.run(() => {
    u.putWorld(revision, doc);
    u.createChat({ id: CHAT, world: doc.id, revision });
  });

  // Use monotonically increasing timestamps on owner changes and turns so every placed change lands deterministically before the next turn.
  let stamp = 1_700_000_000_000;
  const setTurnCreated = (turnId: string, created: number): void => {
    db.run("UPDATE turn SET created = ? WHERE user = ? AND id = ?", [created, USER, turnId]);
  };
  const setLatestOwnerCreated = (created: number): void => {
    db.run("UPDATE change SET created = ? WHERE id = (SELECT MAX(id) FROM change WHERE user = ? AND chat = ?)", [created, USER, CHAT]);
  };

  // Turn 1: spawn an oversized item carried by POV so `tidyHolds` finds `too_big:wardrobe` and must walk `pathEventsBefore`.
  const t1 = await writes.run(() => {
    const begun = u.beginTurn({ chat: CHAT, kind: "normal" });
    setTurnCreated(begun.id, (stamp += 1000));
    return begun;
  });
  const wardrobe = {
    type: "spawn",
    entity: { id: "wardrobe", kind: "item", name: "Oak wardrobe", tier: "background", fields: { size: "furniture" }, relations: [{ type: "in", to: POV }] },
  } as unknown as LedgerEvent;
  await writes.run(() =>
    u.addChanges(t1.id, [
      ...engine(tick(10)),
      ...engine(wardrobe),
      { lane: "story", op: "store.fact", value: { id: "f-hearth", about: "place:common_room", key: "hearth", value: "Crackling oak fire.", part: "since" }, by: "author", source: "author" },
      {
        lane: "engine",
        op: PLACE_OPS.promise,
        value: {
          ref: "place:cellar",
          id: "cellar",
          name: "The Cellar",
          what: "room",
          for: "b-01",
          settled: ["Cool flagstone floor and oak racks"],
          owed: ["a way to it"],
          at: 0,
          merge: true,
        },
        by: "gm",
        source: "gm",
      },
    ]),
  );
  await writes.run(() => u.tieTurn(t1.id, { message: "m-1", hash: "h-1", date: 1 }));

  // Turns 2..23: place an owner change strictly before each turn (22 distinct placed ancestors > OVERLAY_MAX * 2) plus a place fact on every 5th turn.
  let headTurn = t1.id;
  for (let i = 2; i <= 23; i++) {
    await writes.run(() => {
      u.addOwnerChanges(CHAT, [
        { lane: "engine", op: "clock", value: { type: "clock", minutes: 1, cause: `owner-step-${i}` }, by: "player", source: "player" },
      ]);
      setLatestOwnerCreated((stamp += 1000));
    });

    const b = await writes.run(() => {
      const begun = u.beginTurn({ chat: CHAT, kind: "normal" });
      setTurnCreated(begun.id, (stamp += 1000));
      return begun;
    });
    const changes = [
      ...engine(tick(5)),
      ...engine(tick(5)),
      ...(i % 5 === 0
        ? [{ lane: "story" as const, op: "store.fact", value: { id: `f-mark-${i}`, about: "place:common_room", key: `mark_${i}`, value: `Room detail ${i}.`, part: "feature" }, by: "author", source: "author" as const }]
        : []),
    ];
    await writes.run(() => u.addChanges(b.id, changes));
    await writes.run(() => u.tieTurn(b.id, { message: `m-${i}`, hash: `h-${i}`, date: i }));
    headTurn = b.id;
  }

  // Trailing owner change after the head turn so `afterHead` exercises `laidOn`.
  await writes.run(() => {
    u.addOwnerChanges(CHAT, [
      { lane: "engine", op: "clock", value: { type: "clock", minutes: 3, cause: "trailing-owner" }, by: "player", source: "player" },
    ]);
    setLatestOwnerCreated((stamp += 1000));
  });

  const openBaseline = () => {
    const bdb = new Database(file, { readonly: true });
    const bstore = openStore({ db: bdb, registry: registry(), worlds: storedWorlds(bdb), areas: ALL_AREAS, turnStatesKept: 0 });
    return {
      store: bstore,
      close: () => {
        bstore.close();
        bdb.close();
      },
    };
  };

  return {
    file,
    db,
    store,
    writes,
    u,
    jobs,
    logs,
    headTurn,
    nextStamp: () => (stamp += 1000),
    setLatestOwnerCreated,
    openBaseline,
    close: async () => {
      await writes.close();
      store.close();
      db.close();
    },
  };
}

describe("world-overview and briefing Store.afar integration under long path and small cache", () => {
  test("compiledWorld, briefing worldStateBeside/rendered, compiledSpot, compiledPromises, drawnLayer, and stageAt offload cleanly with statesPerChat: 1", async () => {
    const h = await buildLongPlacedChat("long-placed-small-cache", { statesPerChat: 1 });
    const baseline = h.openBaseline();
    try {
      const files = shippedFilesPort();
      const headScope: Scope = { user: USER, chat: CHAT, session: "s-1" };
      const turnScope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: h.headTurn };
      const guidance = loadGuidance(files, turnScope);
      const deps = { store: h.store, files, due: timeDue(h.store), log: NO_LOG };
      const baseDeps = { store: baseline.store, files, due: timeDue(baseline.store), log: NO_LOG };

      // 1. compiledWorld (head + asBriefing) walks 22 placed ancestors for `too_big:wardrobe` under `statesPerChat: 1` without thrashing or warnings.
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const headCompiled = await compiledWorld(deps, headScope, guidance, true, { asBriefing: true, head: true });
      const headBase = await compiledWorld(baseDeps, headScope, guidance, true, { asBriefing: true, head: true });
      expect(headCompiled).not.toBeNull();
      expect(headCompiled!.turn).toBe(h.headTurn);
      expect(headCompiled!.state.text).toBe(headBase!.state.text);
      expect(headCompiled!.state.sections).toEqual(headBase!.state.sections);
      expect(headCompiled!.state.text).toContain("Oak wardrobe");
      expect(h.jobs.length).toBeGreaterThanOrEqual(22);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 2. compiledWorld (turn-scoped + asBriefing) matches baseline with 0 warnings.
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const turnCompiled = await compiledWorld(deps, turnScope, guidance, true, { asBriefing: true });
      const turnBase = await compiledWorld(baseDeps, turnScope, guidance, true, { asBriefing: true });
      expect(turnCompiled).not.toBeNull();
      expect(turnCompiled!.state.text).toBe(turnBase!.state.text);
      expect(turnCompiled!.state.text).toContain("Oak wardrobe");
      expect(guardWarnings(h.logs)).toEqual([]);

      // 3. Briefing pattern: worldStateBeside (with missedCache) + worldState inside Store.afar keeps `rendered` effect outside retryable reads (exactly 1 write).
      const statePart = await guidance.part(PARTS.worldState);
      expect(statePart).toBeDefined();
      const layout = await files.read(turnScope, statePart!.source.path);
      expect(layout.status).toBe("read");
      if (layout.status !== "read") throw new Error("missing world-state layout");
      const settings = await turnSettings(files, turnScope, NO_LOG);
      const maps = mapView(await mapWording(guidanceTexts(files, turnScope, NO_LOG)), settings.map);

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const times = new Map<string, string | null>();
      const missedCache = new Map<string, Set<number>>();
      let timesMark: string | null = null;
      let renderedFields: JsonObject | null = null;
      let keepCalls = 0;
      const briefingState = await h.store.afar(() => {
        const mark = h.u.stateKey(CHAT, h.headTurn);
        if (mark !== timesMark) {
          times.clear();
          timesMark = mark;
        }
        renderedFields = null;
        const given = h.u.stateAt(h.headTurn).state;
        const { placeLines, holds } = worldStateBeside(h.store, USER, CHAT, h.headTurn, settings, given, times, missedCache);
        return worldState(h.u, {
          chat: CHAT,
          turn: h.headTurn,
          layout: layout.text,
          map: maps,
          placeLines,
          holds,
          due: timeDue(h.store),
          settings: settings.worldState,
          charsPerToken: settings.charsPerToken,
          rendered: (fields) => {
            renderedFields = fields;
          },
        });
      });
      if (renderedFields !== null) keepCalls++;
      expect(keepCalls).toBe(1);
      expect(briefingState.text).toBe(turnBase!.state.text);
      expect(h.jobs.length).toBeGreaterThanOrEqual(22);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 4. compiledSpot uses ONLY placeLinesAt, never walking discarded hold history across the 22 placed ancestors.
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const spot = await compiledSpot(deps, turnScope, guidance, ["common_room"]);
      const spotBase = await compiledSpot(baseDeps, turnScope, guidance, ["common_room"]);
      expect(spot).not.toBeNull();
      expect(spot!.text).toBe(spotBase!.text);
      expect(spot!.text).toContain("Room detail 20.");
      // Only target turn + the 5 distinct fact turns (1, 5, 10, 15, 20) fold — far fewer than the 22 placed-change ancestors.
      expect(h.jobs.length).toBeLessThanOrEqual(8);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 5. compiledSpot with no turn (`turn === null`, untouched chat) offloads cold headState cleanly.
      const untouchedScope: Scope = { user: USER, chat: "c-untouched", session: "s-1" };
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const untouchedSpot = await compiledSpot(deps, untouchedScope, loadGuidance(files, untouchedScope), []);
      expect(untouchedSpot).not.toBeNull();
      expect(guardWarnings(h.logs)).toEqual([]);

      // 6. compiledPromises under `statesPerChat: 1` offloads cold read cleanly without eviction thrash.
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const promises = await compiledPromises(deps, turnScope, guidance);
      expect(promises).toContain("The Cellar");
      expect(h.jobs.length).toBe(1);
      expect(guardWarnings(h.logs)).toEqual([]);

      // 7. drawnLayer and stageAt offload cold reads under Store.afar with 0 guardLong warnings.
      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const drawn = await h.store.afar(() => drawnLayer(h.store, turnScope, maps));
      const drawnBase = drawnLayer(baseline.store, turnScope, maps);
      expect(drawn).toEqual(drawnBase);
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      const stage = await h.store.afar(() => stageAt(h.store, USER, CHAT, h.headTurn));
      const stageBase = stageAt(baseline.store, USER, CHAT, h.headTurn);
      expect(stage).toEqual(stageBase);
      expect(h.jobs.length).toBeGreaterThan(0);
      expect(guardWarnings(h.logs)).toEqual([]);
    } finally {
      baseline.close();
      await h.close();
    }
  });

  test("compiledWorld refreshes head, times, and missedCache cleanly when a concurrent write lands mid-retry", async () => {
    let onAwayHook: (() => void) | null = null;
    const h = await buildLongPlacedChat("concurrent-write-overview", {
      statesPerChat: 1,
      onAway: () => {
        const hook = onAwayHook;
        onAwayHook = null;
        hook?.();
      },
    });
    try {
      const files = shippedFilesPort();
      const headScope: Scope = { user: USER, chat: CHAT, session: "s-1" };
      const guidance = loadGuidance(files, headScope);
      const deps = { store: h.store, files, due: timeDue(h.store), log: NO_LOG };

      h.store.dropCaches();
      h.jobs.length = 0;
      h.logs.length = 0;
      let awayCalls = 0;
      let injected = false;
      onAwayHook = () => {
        awayCalls++;
        if (awayCalls === 1) {
          // Wait until a placed-ancestor fold triggers (the 2nd job, after head folds).
          onAwayHook = () => {
            injected = true;
            h.db.run("PRAGMA query_only = OFF");
            try {
              h.u.addOwnerChanges(CHAT, [
                { lane: "engine", op: "clock", value: { type: "clock", minutes: 60, cause: "mid-retry-clock" }, by: "player", source: "player" },
                { lane: "story", op: "store.fact", value: { id: "f-mid-retry", about: "place:common_room", key: "mid_retry_fact", value: "Fresh lantern hung at noon.", part: "since" }, by: "player", source: "player" },
              ]);
              h.setLatestOwnerCreated(h.nextStamp());
            } finally {
              h.db.run("PRAGMA query_only = ON");
            }
          };
        }
      };

      const compiled = await compiledWorld(deps, headScope, guidance, true, { asBriefing: true, head: true });
      expect(injected).toBe(true);
      expect(compiled).not.toBeNull();
      expect(compiled!.state.text).toContain("Fresh lantern hung at noon.");
      expect(compiled!.state.text).toContain("Oak wardrobe");

      const baseline = h.openBaseline();
      try {
        const postBase = await compiledWorld({ store: baseline.store, files, due: timeDue(baseline.store), log: NO_LOG }, headScope, guidance, true, { asBriefing: true, head: true });
        expect(compiled!.state.text).toBe(postBase!.state.text);
        expect(compiled!.head?.state.state.world.clock).toBe(postBase!.head?.state.state.world.clock);
      } finally {
        baseline.close();
      }
    } finally {
      await h.close();
    }
  });
});
