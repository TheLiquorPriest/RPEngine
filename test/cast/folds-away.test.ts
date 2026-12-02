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
import type { FoldDone, FoldJob, StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { STORY_STORE_AREA } from "../../src/story";
import { scenesOf, type SceneRef, type Stage, stagesAt } from "../../src/turn/stage";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openBench, USER } from "./rig";

/** A thread, as RPE's worker runs it: the same fold in this process on a read-only connection of its own; each job it is given kept. */
function threadOn(file: string): { path: string; jobs: FoldJob[]; run(brief: StoreBrief, job: FoldJob): Promise<FoldDone> } {
  const jobs: FoldJob[] = [];
  return {
    path: file,
    jobs,
    run: async (brief, job) => {
      jobs.push(job);
      return foldAway({ brief, job }, [CAST_STORE_AREA, STORY_STORE_AREA]);
    },
  };
}

const folder = mkdtempSync(join(tmpdir(), "rpe-cast-away-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("dream.due over a path with no state held folds on a worker thread, never on RPE's, and answers as before", async () => {
  const file = join(folder, "store.db");
  const away = threadOn(file);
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
  away.jobs.length = 0;
  said.length = 0;
  const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: read.id }, ["dream.due"]);
  expect(factProblems(CAST_FACT_DEFS, values)).toEqual([]);
  expect(values["dream.due"]).toMatchObject({ count: 1, names: ["Bram"], fields: { due: [{ name: "Bram", casting: "principal", slept: true, dreamt: null }] } });
  expect(away.jobs.length).toBeGreaterThan(0);
  expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);
  b.t.store.close();
});

test("the stage and the scene of a backlog longer than the states a chat holds are read on from where a fold was refused: one fold on a thread for each turn", async () => {
  const file = join(folder, "backlog.db");
  const away = threadOn(file);
  const said: string[] = [];
  const world = inventedWorld();
  // Two states held for the chat, and each turn more changes than the bar: every turn's fold is refused on RPE's thread.
  const b = await openBench({}, world, { file, store: { away, workerFoldAt: 5, statesPerChat: 2, snapshotEvery: 1000, turnStatesKept: 0, log: (message) => said.push(message) } });
  await b.t.writes.run(() => b.t.s.putWorld(hashJson(world), world));
  const turns: string[] = [];
  for (let i = 0; i < 6; i++) {
    const turn = await b.t.begin();
    await b.t.writes.run(() => b.t.s.addChanges(turn.id, Array.from({ length: 6 }, () => ({ lane: "engine" as const, op: "clock", value: { type: "clock", minutes: 10, cause: "tick" } }))));
    await b.t.tie(turn);
    turns.push(turn.id);
  }

  const { store } = b.t;
  const stages = new Map<string, Stage>();
  store.dropCaches();
  away.jobs.length = 0;
  await store.afar(() => stagesAt(store, USER, CHAT, turns, stages));
  expect(away.jobs.length).toBe(turns.length);
  const scenes = new Map<string, SceneRef | null>();
  store.dropCaches();
  away.jobs.length = 0;
  await store.afar(() => scenesOf(store, USER, CHAT, turns, scenes));
  expect(away.jobs.length).toBe(turns.length);
  expect(said.filter((m) => m.startsWith("A fold over the bar ran on RPE's thread"))).toEqual([]);
  // What they read is what the same reads give with every fold in place.
  expect(stages).toEqual(stagesAt(store, USER, CHAT, turns));
  expect(scenes).toEqual(scenesOf(store, USER, CHAT, turns));
  store.close();
});
