// A chat of one reality, played the same way on any build of the store, with the clock and every id fixed: what it folds to, as hashes.
// It uses nothing the store had not before realities, so the same function, run on the code of an earlier build, records what that
// build folds to (`test/store/realities.test.ts` holds this build to those values). Every name here is invented.

import { hashJson } from "../../src/shared/hash";
import { engine, goTo, make, play, POV, shown, testStore, tick, type TestStore } from "./fixtures";

/** What the chat folds to: at its head and the snapshot parts stored by then; after an undo; after a swipe of its fifth reply shows; inside a staged turn. */
export interface OneReality {
  head: string;
  parts: string[];
  undone: string;
  swiped: string;
  staged: string;
}

const PLACES = ["cellar", "market_square", "far_road", "common_room"];

/** The chat as the application shows it, the fifth reply by `fifth` ([text, date, hash]; absent: as played). */
function showing(fifth?: [string, number, string]) {
  const all = shown(...Array.from({ length: 10 }, (_, i) => [[`u${i + 1}`, `Go on ${i + 1}.`], [`m${i + 1}`, `Reply ${i + 1}.`, i + 1]] as ([string, string] | [string, string, number])[]).flat());
  return fifth === undefined ? all : all.map((m) => (m.id === "m5" ? { ...m, hash: fifth[2], date: fifth[1] } : m));
}

/** Plays the chat in a fresh store and reads what it folds to. Ids come from a counter while it runs, the clock from another. */
export async function oneReality(): Promise<OneReality & { ts: TestStore }> {
  const was = crypto.randomUUID;
  let id = 0;
  crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`;
  try {
    let at = 1_000;
    const ts = await testStore({ snapshotEvery: 4, turnStatesKept: 0, now: () => ++at });
    const { s } = ts;
    await s.createChat({ id: "c", revision: ts.revision, seed: "seed-c" });
    const turns = [];
    for (let i = 0; i < 10; i++) {
      turns.push(await play(s, "c", `m${i + 1}`, `Reply ${i + 1}.`, i + 1, engine(tick(i + 1), goTo(POV, PLACES[i % PLACES.length] ?? "cellar"), ...(i === 4 ? [make("lamp", "Lamp", POV)] : []))));
    }
    await s.sync("c", showing());
    const head = hashJson((await s.headState("c")).state);
    const parts = (await ts.store.db.all<{ hash: string }>("SELECT hash FROM snapshot_part ORDER BY hash")).map((r) => r.hash);
    // An undo of the tenth reply's move, which nothing wrote over since.
    if ((await s.undo((await s.changes(turns[9]?.id ?? "")).find((c) => c.op === "set")?.id ?? 0)).changes.length !== 1) throw new Error("the undo recorded nothing");
    const undone = hashJson((await s.headState("c")).state);
    // Another swipe of the fifth reply, shown: the later turns stand rebased on it.
    const other = await s.beginTurn({ chat: "c", kind: "swipe", on: turns[3]?.node ?? null });
    await s.addChanges(other.id, engine(tick(3), goTo(POV, "cellar")));
    await s.tieTurn(other.id, { message: "m5", hash: "h-other", date: 55 });
    await s.sync("c", showing(["", 55, "h-other"]));
    const swiped = hashJson((await s.headState("c")).state);
    // A turn begun after it, with a change staged.
    const open = await s.beginTurn({ chat: "c", kind: "normal" });
    await s.addChanges(open.id, engine(tick(7), goTo(POV, "far_road")));
    const staged = hashJson((await s.stateAt(open.id)).state);
    return { head, parts, undone, swiped, staged, ts };
  } finally {
    crypto.randomUUID = was;
  }
}
