// Native async PostgreSQL folding and `offloadFold` (plan 4.1.1.3 W2):
// Exception-replay bailouts (`FoldAway` / `barred` / `awayAgain`) are retired; heavy pure-CPU
// folds (> `workerFoldAt` changes) delegate cleanly through `StoreOptions.offloadFold` with
// plain data and ZERO database handles, and normal folds complete asynchronously without blocking
// or warning.

import { describe, expect, test } from "bun:test";
import { Workers } from "../../src/app/workers/pool";
import { lineLog } from "../../src/app";
import { hashJson } from "../../src/shared/hash";
import type { OffloadFoldInput } from "../../src/store/away";
import { foldSteps } from "../../src/store/fold";
import { inStretches } from "../../src/store/prepare";
import { openStore } from "../../src/store/store";
import { JoinedTurnError, StoreInputError } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { engine, goTo, make, play, POV, registry, testStore, tick, USER } from "./fixtures";

describe("async PostgreSQL folding and offloadFold", () => {
  test("folds over workerFoldAt delegate to offloadFold with plain data and match inline folding", async () => {
    const offloads: OffloadFoldInput[] = [];
    const pool = new Workers({ threads: 1, name: "fold", log: lineLog(() => undefined) });
    const ts = await testStore({
      workerFoldAt: 5,
      snapshotEvery: 1000,
      turnStatesKept: 0,
      offloadFold: async (input) => {
        // Pure data only: no database handle passed to the worker callback.
        expect("db" in (input as unknown as Record<string, unknown>)).toBe(false);
        offloads.push(input);
        return pool.run("offloadFold", input);
      },
    });
    try {
      const { store, s, world, revision } = ts;
      await s.putWorld(revision, world);
      await s.createChat({ id: "c", revision });
      const start = (await s.headState("c")).state.world.clock;
      for (let i = 1; i <= 4; i++) {
        await play(s, "c", `m${i}`, `Wren waits ${i}.`, i, engine(tick(10), goTo(POV, "cellar")));
      }

      store.dropCaches();
      offloads.length = 0;
      const offloaded = await s.headState("c");
      expect(offloads.length).toBe(1);
      expect(offloaded.state.world.clock).toBe(start + 40);

      // Compare against a fresh store with no offloadFold callback.
      const inlineStore = openStore({
        db: store.db,
        registry: registry(),
        worlds: (r) => ts.worlds.get(r),
        areas: [STORY_STORE_AREA],
        snapshotEvery: 1000,
        turnStatesKept: 0,
      });
      const inline = await inlineStore.user(USER).headState("c");
      expect(hashJson(offloaded.state)).toBe(hashJson(inline.state));
    } finally {
      await pool.close();
      await ts.close();
    }
  });

  test("small folds under workerFoldAt run inline without invoking offloadFold", async () => {
    const offloads: OffloadFoldInput[] = [];
    const ts = await testStore({
      workerFoldAt: 50,
      offloadFold: async (input) => {
        offloads.push(input);
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      },
    });
    try {
      const { store, s, revision } = ts;
      await s.createChat({ id: "c", revision });
      const t1 = await play(s, "c", "m1", "Morning.", 1, engine(tick(5), goTo(POV, "cellar")));
      store.dropCaches();
      offloads.length = 0;
      expect((await s.stateAt(t1.id)).state.world.entities[POV]?.fields.place).toBe("cellar");
      expect(offloads.length).toBe(0);
    } finally {
      await ts.close();
    }
  });

  test("reading historical turns past workerFoldAt completes cleanly without throwing or warning", async () => {
    const offloads: OffloadFoldInput[] = [];
    const logs: string[] = [];
    const ts = await testStore({
      workerFoldAt: 2,
      snapshotEvery: 1000,
      turnStatesKept: 0,
      log: (m) => logs.push(m),
      offloadFold: async (input) => {
        offloads.push(input);
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      },
    });
    try {
      const { store, s, revision } = ts;
      await s.createChat({ id: "c", revision });
      const turns: string[] = [];
      for (let i = 1; i <= 15; i++) {
        const t = await play(s, "c", `m-${i}`, `Turn ${i}.`, i, engine(tick(5), tick(5), make(`item_${i}`, `Item ${i}`, POV)));
        turns.push(t.id);
      }
      store.dropCaches();
      offloads.length = 0;
      const clocks = await inStretches(turns, async (id) => (await s.stateAt(id)).state.world.clock);
      expect(clocks).toHaveLength(15);
      expect(clocks.at(-1)! - clocks[0]!).toBe(14 * 10);
      expect(offloads.length).toBeGreaterThan(0);
      expect(logs).toEqual([]);
    } finally {
      await ts.close();
    }
  });

  test("offloadFold errors propagate cleanly without silent fallback, and domain errors are preserved", async () => {
    const failing = await testStore({
      workerFoldAt: 1,
      snapshotEvery: 1000,
      turnStatesKept: 0,
      offloadFold: async () => {
        throw new Error("worker unavailable");
      },
    });
    try {
      await failing.s.createChat({ id: "c", revision: failing.revision });
      const t1 = await play(failing.s, "c", "m1", "One.", 1, engine(tick(5), tick(5)));
      failing.store.dropCaches();
      await expect(failing.s.stateAt(t1.id)).rejects.toThrow("worker unavailable");
    } finally {
      await failing.close();
    }

    const clean = await testStore();
    try {
      await clean.s.createChat({ id: "c", revision: clean.revision });
      const t1 = await play(clean.s, "c", "m1", "One.", 1, engine(tick(5)));
      const j = await clean.s.beginTurn({ chat: "c", kind: "continue", on: t1.node });
      await clean.s.joinTurn(j.id, t1.id);
      await expect(clean.s.stateAt(j.id)).rejects.toThrow(JoinedTurnError);
      await expect(clean.s.stateAt("missing-turn")).rejects.toThrow(StoreInputError);
    } finally {
      await clean.close();
    }
  });
});
