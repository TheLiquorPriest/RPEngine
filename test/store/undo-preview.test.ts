// What undoing a change would do, read without recording it (`undoPreview`), as the Jobs page lists a job's changes with it: a job's
// change on a turn of the chat's story has the operations that would reverse it; once that turn is swiped away, it has none, and what
// would be left says the change is no longer on the chat's path, as the undo itself finds. Every name is invented.

import { expect, test } from "bun:test";
import type { ChangeInput } from "../../src/store";
import { engine, goTo, hand, POV, make, play, shown, testStore } from "./fixtures";

const JOB = "job-lamp";

test("the incremental card agrees with individual previews for grouped and overwritten changes", async () => {
  const { s, revision, close } = await testStore();
  try {
    await s.createChat({ id: "c", revision });
    const turn = await play(s, "c", "m1", "She takes the lantern.", 1, engine(
      make("lamp", "Lamp", "odile"), ...hand("lamp", "odile", POV), goTo(POV, "market_square"), goTo(POV, "lamp_ladle")));
    await s.sync("c", shown(["m1", "She takes the lantern.", 1]));
    const rows = (await s.reviewCard(turn.id)).flatMap(lane => lane.changes);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row.undo).toEqual(await s.undoPreview(row.change.id));
  } finally { await close(); }
});

test("a job's change can be undone while its turn is in the story, and is taken back by nothing once a swipe took that turn out", async () => {
  let now = 0;
  const { s, revision } = await testStore({ now: () => ++now });
  await s.createChat({ id: "c", revision });
  const t1 = await play(s, "c", "m1", "Odile goes down to the cellar.", 1, []);
  const [lamp] = (await s.addChanges(t1.id, engine(make("lamp", "Lamp", "odile")).map((c): ChangeInput => ({ ...c, job: JOB })))).changes;
  await s.endJob(JOB);
  await play(s, "c", "m2", "She lights it.", 2, []);
  const chat = shown(["u1", "down"], ["m1", "Odile goes down to the cellar.", 1], ["u2", "light"], ["m2", "She lights it.", 2]);
  await s.sync("c", chat);
  expect(await s.undoPreview(lamp!.id)).toMatchObject({ ops: expect.arrayContaining([expect.any(String)]), left: [] });

  // The first reply swiped: the job's turn is no longer on the path, and an Undo would record nothing.
  const other = await s.beginTurn({ chat: "c", kind: "swipe", on: null });
  await s.tieTurn(other.id, { message: "m1", hash: "h-upstairs", date: 3 });
  await s.sync("c", chat.map((m) => (m.id === "m1" ? { ...m, hash: "h-upstairs" } : m)));
  const preview = await s.undoPreview(lamp!.id);
  expect(preview).toEqual({ ops: [], left: [{ code: "not_on_path", values: { change: lamp!.id, op: lamp!.op } }] });
  expect(await s.undo(lamp!.id)).toEqual({ changes: [], left: preview.left });
});
