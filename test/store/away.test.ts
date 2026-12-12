// A fold too long for RPE's thread (`store.workerFoldAt`) is refused there inside work that can be made again (`barred`): through `afar`
// it is answered from a thread's fold, inside a write the write is rolled back, the fold made on a thread, and the write made again
// once, landing as if it had found the state held; asked for anywhere else it runs in place, as before the bar, and the log says so.

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WriteQueue } from "../../src/app/database";
import { barred, FoldAway, type FoldJob, type StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { STORY_STORE_AREA } from "../../src/story";
import { engine, goTo, play, POV, testStore, tick } from "./fixtures";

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
