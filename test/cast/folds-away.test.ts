// A cast fact read inside a turn folds no long state on RPE's thread. `dream.due` reads whether each character slept at each turn since
// it last dreamt: a walk along the path whose states the store no longer holds. With a thread given, each fold of it too long for RPE's
// thread, or with no state held on its path, runs there, the walk going on from where it was refused, and the fact answers as it did
// with every fold in place.

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "rp-harness/contract";
import { factProblems } from "rp-harness/testing/kit";
import { CAST_FACT_DEFS, castFacts } from "../../src/cast/facts";
import { CAST_STORE_AREA } from "../../src/cast/index";
import { CAST_DEFAULTS } from "../../src/cast/kit";
import { hashJson } from "../../src/shared/hash";
import type { FoldJob, StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { STORY_STORE_AREA } from "../../src/story";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openBench, USER } from "./rig";

const folder = mkdtempSync(join(tmpdir(), "rpe-cast-away-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("dream.due over a path with no state held folds on a worker thread, never on RPE's, and answers as before", async () => {
  const file = join(folder, "store.db");
  // A thread here is the same fold run in this process on a read-only connection of its own, as RPE's worker runs it.
  const jobs: FoldJob[] = [];
  const away = {
    path: file,
    run: async (brief: StoreBrief, job: FoldJob) => {
      jobs.push(job);
      return foldAway({ brief, job }, [CAST_STORE_AREA, STORY_STORE_AREA]);
    },
  };
  const said: string[] = [];
  const world = inventedWorld();
  const b = await openBench({}, world, { file, store: { away, workerFoldAt: 5, snapshotEvery: 1000, turnStatesKept: 0, log: (message) => said.push(message) } });
  await b.t.writes.run(() => b.t.s.putWorld(hashJson(world), world));
  const engine = (turn: string, value: JsonObject) => b.t.writes.run(() => b.t.s.addChanges(turn, [{ lane: "engine", op: String(value.type), value }]));
  const facts = castFacts({
    store: b.t.store,
    sources: b.t.shelf.reader,
    onStage: async () => new Map(),
    scenes: async () => ({ of: new Map(), closed: new Map() }),
    jobs: async () => [],
    settings: async () => CAST_DEFAULTS,
    playerMind: async () => false,
  });

  const first = await b.t.begin();
  await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id);
  await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "The last guest goes up." }] }, first.id);
  await b.t.tie(first);
  // An evening of turns, more changes along them than the bar, though none past it on its own; Bram goes to bed at the last.
  for (let i = 0; i < 4; i++) {
    const evening = await b.t.begin();
    for (let k = 0; k < 3; k++) await engine(evening.id, { type: "clock", minutes: 10, cause: "tick" });
    await b.t.tie(evening);
  }
  const night = await b.t.begin();
  await engine(night.id, { type: "set", entity: "bram", field: "activity", value: "sleep" });
  await b.t.tie(night);
  const read = await b.t.begin();

  // Nothing held but the state of the turn read, as inside that turn.
  b.t.store.dropCaches();
  await b.t.store.afar(() => b.t.s.stateAt(read.id));
  jobs.length = 0;
  said.length = 0;
  const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: read.id }, ["dream.due"]);
  expect(factProblems(CAST_FACT_DEFS, values)).toEqual([]);
  expect(values["dream.due"]).toMatchObject({ count: 1, names: ["Bram"], fields: { due: [{ name: "Bram", casting: "principal", slept: true, dreamt: null }] } });
  expect(jobs.length).toBeGreaterThan(0);
  expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);
  b.t.store.close();
});
