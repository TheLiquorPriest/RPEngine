// RPE's record of the messages it hid in Lumiverse (`src/story/hide/record.ts`) on real PostgreSQL:
// rows are kept, released, dropped, dropped with their chat and copied by a fork. Every user, chat and message is invented.

import { afterEach, expect, test } from "bun:test";
import { dropChatHidden, dropHidden, forkHidden, hiddenRows, hiddenSets, keepHidden, landHidden, releaseHidden, unlandHidden } from "../../../src/story/hide/record";
import { openTestPgDb, type TestPgDatabase } from "../../helpers/pg-test";

const USER = "user-wren";
const dbs: TestPgDatabase[] = [];
afterEach(async () => {
  for (const d of dbs.splice(0)) await d.close();
});

test("rows are kept, released, dropped and copied by a fork on PostgreSQL", async () => {
  const testDb = await openTestPgDb();
  dbs.push(testDb);
  const { db } = testDb;
  await keepHidden(db, USER, "chat-a", ["m1", "m2", "m3"], 10, "turn-1");
  // A row RPE holds already stays as it was.
  await keepHidden(db, USER, "chat-a", ["m3", "m4"], 20, "turn-2");
  expect((await hiddenRows(db, USER, "chat-a")).map((r) => [r.message, r.hiddenAt, r.turn])).toEqual([
    ["m1", 10, "turn-1"],
    ["m2", 10, "turn-1"],
    ["m3", 10, "turn-1"],
    ["m4", 20, "turn-2"],
  ]);

  // A row whose call had no answer is never released: only one Lumiverse answered it hid.
  expect(await releaseHidden(db, USER, "chat-a", ["m2"], 25)).toBe(0);
  await landHidden(db, USER, "chat-a", ["m1", "m2", "m3"], 22);
  expect(await releaseHidden(db, USER, "chat-a", ["m2", "m9"], 30)).toBe(1);
  // Released once is released: a second word of it changes nothing.
  expect(await releaseHidden(db, USER, "chat-a", ["m2"], 40)).toBe(0);
  const sets = await hiddenSets(db, USER, "chat-a");
  expect([...sets.landed]).toEqual(["m1", "m3"]);
  expect([...sets.unlanded]).toEqual(["m4"]);
  expect([...sets.released]).toEqual(["m2"]);
  // An unhide asked: the row says nothing of Lumiverse until it answers.
  await unlandHidden(db, USER, "chat-a", ["m3"]);
  expect([...(await hiddenSets(db, USER, "chat-a")).unlanded]).toEqual(["m3", "m4"]);
  await landHidden(db, USER, "chat-a", ["m3"], 45);

  await forkHidden(db, USER, "chat-a", "chat-b", { m1: "n1", m2: "n2" });
  expect((await hiddenRows(db, USER, "chat-b")).map((r) => [r.message, r.hiddenAt, r.landedAt, r.releasedAt])).toEqual([
    ["n1", 10, 22, null],
    ["n2", 10, 22, 30],
  ]);

  await dropHidden(db, USER, "chat-a", ["m1", "m2"]);
  expect((await hiddenRows(db, USER, "chat-a")).map((r) => r.message)).toEqual(["m3", "m4"]);
  // Another user's rows are his alone.
  await keepHidden(db, "user-other", "chat-a", ["m3"], 50, null);
  await dropChatHidden(db, USER, "chat-a");
  expect(await hiddenRows(db, USER, "chat-a")).toEqual([]);
  expect((await hiddenRows(db, "user-other", "chat-a")).map((r) => r.message)).toEqual(["m3"]);
});
