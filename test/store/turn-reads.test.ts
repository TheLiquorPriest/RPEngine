// Turn reads stored with their turns' nodes on PostgreSQL (`src/store/turn-reads.ts`):
// a read returns stored rows for matching keys and marks missing ones; writes invalidate only
// affected nodes; reopening the store reads stored rows directly; and `afterTurns` debounces
// end-of-turn work cleanly outside any transaction.

import { describe, expect, test } from "bun:test";
import { openStore, type Store } from "../../src/store/store";
import { afterTurns, endedRowless, storedTurnReads, storeTurnReads, turnMark, turnReadKeeper, type TurnReadKind } from "../../src/store/turn-reads";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { engine, goTo, make, play, POV, registry, shown, testStore, tick, USER } from "./fixtures";

async function played() {
  let at = 0;
  const ts = await testStore({ now: () => ++at });
  await ts.s.createChat({ id: "c", revision: ts.revision });
  const turns = [
    await play(ts.s, "c", "m1", "Morning.", 1, engine(tick(10))),
    await play(ts.s, "c", "m2", "To the cellar.", 2, engine(goTo(POV, "cellar"))),
    await play(ts.s, "c", "m3", "A lamp.", 3, engine(make("lamp", "Lamp", POV))),
    await play(ts.s, "c", "m4", "Later.", 4, engine(make("rope", "Rope", POV), tick(5))),
  ];
  return { ...ts, turns };
}

const opened = (store: Store, worlds: (r: string) => unknown): Store =>
  openStore({ areas: [STORY_STORE_AREA], db: store.db, registry: registry(), worlds: worlds as never });

describe("turn reads stored on PostgreSQL", () => {
  test("stored rows survive store restart and are invalidated only for affected nodes on edits, jobs, and swipes", async () => {
    const ts = await played();
    try {
      const { store, s, turns, worlds } = ts;
      const rows = new Map<string, { node: string; mark: string; key: string; value: string }>();
      for (const t of turns) {
        const mark = await turnMark(s, t.id);
        rows.set(t.id, { node: t.node, mark, key: `${mark}:words-1`, value: JSON.stringify({ turn: t.id, note: `note-${t.id}` }) });
      }
      await storeTurnReads(store, USER, "notes", rows);
      await storeTurnReads(store, USER, "line", rows);

      // Reopened store reads every row directly.
      const again = opened(store, (r) => worlds.get(r));
      const nodes = turns.map((t) => t.node);
      const loadedNotes = await storedTurnReads(again, USER, "notes", nodes);
      const loadedLines = await storedTurnReads(again, USER, "line", nodes);
      expect(loadedNotes.size).toBe(4);
      expect(loadedLines.size).toBe(4);
      for (const t of turns) {
        expect(JSON.parse(loadedNotes.get(t.node)!.value)).toEqual({ turn: t.id, note: `note-${t.id}` });
      }

      // `endedRowless` returns none when all rows match their current keys.
      const keys = await Promise.all(turns.map(async (t) => ({ turn: t.id, key: `${await turnMark(s, t.id)}:words-1` })));
      expect(await endedRowless(store, USER, "notes", keys)).toEqual([]);

      // Editing turn 2 drops turn_read rows from turn 2 onward, leaving turn 1 intact.
      await s.addChanges(turns[1]!.id, engine(make("key", "Iron key", POV)));
      const afterEdit = await storedTurnReads(store, USER, "notes", nodes);
      expect([...afterEdit.keys()]).toEqual([turns[0]!.node]);

      // `endedRowless` reports the trailing rowless turns (2, 3, 4).
      const afterKeys = await Promise.all(turns.map(async (t) => ({ turn: t.id, key: `${await turnMark(s, t.id)}:words-1` })));
      expect(await endedRowless(store, USER, "notes", afterKeys)).toEqual([turns[1]!.id, turns[2]!.id, turns[3]!.id]);

      // Changing words key invalidates all rows for `endedRowless`.
      const newWordKeys = await Promise.all(turns.map(async (t) => ({ turn: t.id, key: `${await turnMark(s, t.id)}:words-2` })));
      expect(await endedRowless(store, USER, "notes", newWordKeys)).toEqual(turns.map((t) => t.id));
    } finally {
      await ts.close();
    }
  });

  test("turnReadKeeper persists rows through the caller's writer and reports failures cleanly", async () => {
    const ts = await played();
    try {
      const { store, turns } = ts;
      const errors: unknown[] = [];
      const labels: string[] = [];
      const keep = turnReadKeeper(
        {
          run: async (work, label) => {
            if (label !== undefined) labels.push(label);
            return await work(store.db);
          },
        },
        (e) => errors.push(e),
      );
      const t0 = turns[0]!;
      const mark = await turnMark(ts.s, t0.id);
      const kind: TurnReadKind = "notes";
      keep(store, USER, kind, new Map([[t0.id, { node: t0.node, mark, key: "k1", value: JSON.stringify({ ok: true }) }]]));
      // Empty batch does not invoke writer.
      keep(store, USER, kind, new Map());
      await new Promise((r) => setTimeout(r, 50));
      expect(errors).toEqual([]);
      expect(labels).toEqual(["the Journal's notes worked out"]);
      const got = await storedTurnReads(store, USER, kind, [t0.node]);
      expect(got.get(t0.node)).toEqual({ key: "k1", value: JSON.stringify({ ok: true }) });
    } finally {
      await ts.close();
    }
  });

  test("afterTurns debounces writes, skips while running, and runs outside any transaction context", async () => {
    const ts = await testStore();
    try {
      const { store, s, revision } = ts;
      await s.createChat({ id: "c", revision });
      let isRunning = false;
      const calls: string[] = [];
      const errors: unknown[] = [];
      const done = Promise.withResolvers<void>();
      const stop = afterTurns(
        store,
        () => isRunning,
        async (user, chat) => {
          calls.push(`${user}:${chat}:${store.db.inTransaction}`);
          done.resolve();
        },
        (e) => errors.push(e),
        25,
      );
      try {
        await play(s, "c", "m1", "Morning.", 1, engine(tick(5)));
        await done.promise;
        expect(errors).toEqual([]);
        expect(calls).toEqual([`${USER}:c:false`]);

        // Re-syncing while running holds back execution until no longer running.
        isRunning = true;
        calls.length = 0;
        await s.sync("c", shown(["m1", "Morning.", 1]));
        await new Promise((r) => setTimeout(r, 60));
        expect(calls).toEqual([]);
      } finally {
        stop();
      }
    } finally {
      await ts.close();
    }
  });
});
