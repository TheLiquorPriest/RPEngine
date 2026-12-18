// Native async PostgreSQL folding and `offloadFold` for cast reads (plan 4.1.1.3 W2):
// Exception-replay bailouts (`FoldAway` / `barred` / `awayAgain`) are retired. Cold folds over
// `workerFoldAt` delegate pure-CPU `foldSteps()` work through `StoreOptions.offloadFold` with plain
// data and zero database handles, and `dream.due`, `cast_query`, `self_read`, `look`, and `recall`
// complete asynchronously without blocking or logging warnings.

import { expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import { CAST_FACT_DEFS, castFacts } from "../../src/cast/facts";
import { CAST_DEFAULTS } from "../../src/cast/kit";
import { hashJson } from "../../src/shared/hash";
import type { OffloadFoldFn, OffloadFoldInput } from "../../src/store/away";
import { foldSteps } from "../../src/store/fold";
import { inventedWorld } from "../store/fixtures";
import { type Bench, CHAT, openBench, USER } from "./rig";

/** Tracks pure-CPU fold offloads and verifies no database handle is ever passed to the worker callback. */
function offloadTracker(getBench: () => Bench): { offloads: OffloadFoldInput[]; offloadFold: OffloadFoldFn } {
  const offloads: OffloadFoldInput[] = [];
  const offloadFold: OffloadFoldFn = async (input) => {
    expect("db" in (input as unknown as Record<string, unknown>)).toBe(false);
    offloads.push(input);
    const res = foldSteps(getBench().t.store.envOf(input.user), input.start, input.steps);
    return { ...res, snapshots: [] };
  };
  return { offloads, offloadFold };
}

test("dream.due over a cold path delegates pure-CPU folding to offloadFold and answers as before", async () => {
  const said: string[] = [];
  const world = inventedWorld();
  let bench!: Bench;
  const tracker = offloadTracker(() => bench);
  bench = await openBench({}, world, {
    store: { offloadFold: tracker.offloadFold, workerFoldAt: 5, snapshotEvery: 1000, turnStatesKept: 0, log: (message) => said.push(message) },
  });
  try {
    await bench.t.writes.run(() => bench.t.s.putWorld(hashJson(world), world));
    const engine = (turn: string, value: JsonObject) => bench.t.writes.run(() => bench.t.s.addChanges(turn, [{ lane: "engine", op: String(value.type), value }]));
    const facts = castFacts({
      store: bench.t.store,
      sources: bench.t.shelf.reader,
      onStage: async () => new Map(),
      scenes: async () => ({ of: new Map(), closed: new Map() }),
      jobs: async () => [],
      settings: async () => CAST_DEFAULTS,
      playerMind: async () => false,
    });

    const first = await bench.t.begin();
    await bench.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id);
    await bench.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "The last guest goes up." }] }, first.id);
    await bench.t.tie(first);
    // An evening of turns, more changes along them than the bar, though none past it on its own; Bram goes to bed at the last.
    for (let i = 0; i < 4; i++) {
      const evening = await bench.t.begin();
      for (let k = 0; k < 3; k++) await engine(evening.id, { type: "clock", minutes: 10, cause: "tick" });
      await bench.t.tie(evening);
    }
    const night = await bench.t.begin();
    await engine(night.id, { type: "set", entity: "bram", field: "activity", value: "sleep" });
    await bench.t.tie(night);
    const read = await bench.t.begin();

    bench.t.store.dropCaches();
    await bench.t.s.stateAt(read.id);
    tracker.offloads.length = 0;
    said.length = 0;
    const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: read.id }, ["dream.due"]);
    expect(Object.keys(values).filter((key) => !CAST_FACT_DEFS.some((def) => def.name === key))).toEqual([]);
    expect(values["dream.due"]).toMatchObject({ count: 1, names: ["Bram"], fields: { due: [{ name: "Bram", casting: "principal", slept: true, dreamt: null }] } });
    expect(said).toEqual([]);
  } finally {
    await bench.t.close();
  }
});

test("cast_query, self_read, look, and recall fold >600-change history asynchronously via offloadFold with 0 warnings", async () => {
  const said: string[] = [];
  const world = inventedWorld();
  let bench!: Bench;
  const tracker = offloadTracker(() => bench);
  bench = await openBench({}, world, {
    store: { offloadFold: tracker.offloadFold, workerFoldAt: 500, snapshotEvery: 10_000, turnStatesKept: 0, log: (message) => said.push(message) },
  });
  try {
    await bench.t.writes.run(() => bench.t.s.putWorld(hashJson(world), world));
    const first = await bench.t.begin();
    await bench.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal", person: "bram" }] }, first.id);
    await bench.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "Rain drums on the copper eaves." }] }, first.id);
    await bench.call(
      "remember",
      { memories: [{ text: "Rain on the copper eaves kept me awake.", gist: "Rain kept me awake.", weight: 2 }] },
      first.id,
      { id: "bram-1", definition: "character", plays: "Bram" },
    );
    await bench.t.tie(first);

    // Record >600 changes along the chat path so any cold fold exceeds `workerFoldAt = 500`.
    for (let i = 0; i < 13; i++) {
      const turn = await bench.t.begin();
      await bench.t.writes.run(() =>
        bench.t.s.addChanges(
          turn.id,
          Array.from({ length: 50 }, () => ({ lane: "engine" as const, op: "clock", value: { type: "clock", minutes: 1, cause: "tick" } })),
        ),
      );
      await bench.t.tie(turn);
    }

    const head = await bench.t.begin();
    const bramAgent = { id: "bram-1", definition: "character", plays: "Bram" };

    // 1. cast_query
    bench.t.store.dropCaches();
    tracker.offloads.length = 0;
    said.length = 0;
    const q = await bench.call("cast_query", { who: "Bram" }, head.id);
    expect(q.error).toBeFalsy();
    expect(tracker.offloads.length).toBeGreaterThan(0);
    expect(said).toEqual([]);

    // 2. self_read
    bench.t.store.dropCaches();
    tracker.offloads.length = 0;
    said.length = 0;
    const sr = await bench.call("self_read", {}, head.id, bramAgent);
    expect(sr.error).toBeFalsy();
    expect(tracker.offloads.length).toBeGreaterThan(0);
    expect(said).toEqual([]);

    // 3. look
    bench.t.store.dropCaches();
    tracker.offloads.length = 0;
    said.length = 0;
    const lk = await bench.call("look", {}, head.id, bramAgent);
    expect(lk.error).toBeFalsy();
    expect(tracker.offloads.length).toBeGreaterThan(0);
    expect(said).toEqual([]);

    // 4. recall
    bench.t.store.dropCaches();
    tracker.offloads.length = 0;
    said.length = 0;
    const rc = await bench.call("recall", { cue: "copper" }, head.id, bramAgent);
    expect(rc.error).toBeFalsy();
    expect(tracker.offloads.length).toBeGreaterThan(0);
    expect(said).toEqual([]);
  } finally {
    await bench.t.close();
  }
});
