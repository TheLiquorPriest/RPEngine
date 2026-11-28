// RPE's record of the messages it hid in Lumiverse (`src/story/hide/record.ts`) and the story area's step that makes its table: the step
// runs forward in its own transaction on a database the story's first step brought up, after a copy of the file is taken; then rows are
// kept, released, dropped, dropped with their chat and copied by a fork. Every user, chat and message is invented.

import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Migrations, migrate } from "../../../src/app/migrations";
import { dropChatHidden, dropHidden, forkHidden, hiddenRows, hiddenSets, keepHidden, landHidden, releaseHidden, unlandHidden } from "../../../src/story/hide/record";
import { STORY_MIGRATIONS } from "../../../src/story/schema";

const USER = "user-wren";
const folders: string[] = [];
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
});

function brought(): { db: Database; backups: string } {
  const folder = mkdtempSync(join(tmpdir(), "rpe-hidden-"));
  folders.push(folder);
  const db = new Database(join(folder, "rpe.db"));
  const backups = join(folder, "backups");
  // The story's tables as the build before this one left them: its first step alone.
  const before = new Migrations();
  before.add("story", STORY_MIGRATIONS.filter((m) => m.version === 1));
  migrate(db, before, { user: USER, version: "1.0.0", backups, now: () => 1_000 });
  const now = new Migrations();
  now.add("story", STORY_MIGRATIONS);
  const outcome = migrate(db, now, { user: USER, version: "2.0.0", backups, now: () => 2_000 });
  expect(outcome.applied).toEqual([{ area: "story", version: 2, name: "the messages RPE hid in Lumiverse" }]);
  expect(outcome.backup).not.toBeNull();
  return { db, backups };
}

test("the story's second step makes the table after a copy of the file, and rows are kept, released, dropped and copied by a fork", () => {
  const { db, backups } = brought();
  expect(readdirSync(backups)).toHaveLength(1);
  keepHidden(db, USER, "chat-a", ["m1", "m2", "m3"], 10, "turn-1");
  // A row RPE holds already stays as it was.
  keepHidden(db, USER, "chat-a", ["m3", "m4"], 20, "turn-2");
  expect(hiddenRows(db, USER, "chat-a").map((r) => [r.message, r.hiddenAt, r.turn])).toEqual([
    ["m1", 10, "turn-1"],
    ["m2", 10, "turn-1"],
    ["m3", 10, "turn-1"],
    ["m4", 20, "turn-2"],
  ]);

  // A row whose call had no answer is never released: only one Lumiverse answered it hid.
  expect(releaseHidden(db, USER, "chat-a", ["m2"], 25)).toBe(0);
  landHidden(db, USER, "chat-a", ["m1", "m2", "m3"], 22);
  expect(releaseHidden(db, USER, "chat-a", ["m2", "m9"], 30)).toBe(1);
  // Released once is released: a second word of it changes nothing.
  expect(releaseHidden(db, USER, "chat-a", ["m2"], 40)).toBe(0);
  const sets = hiddenSets(db, USER, "chat-a");
  expect([...sets.landed]).toEqual(["m1", "m3"]);
  expect([...sets.unlanded]).toEqual(["m4"]);
  expect([...sets.released]).toEqual(["m2"]);
  // An unhide asked: the row says nothing of Lumiverse until it answers.
  unlandHidden(db, USER, "chat-a", ["m3"]);
  expect([...hiddenSets(db, USER, "chat-a").unlanded]).toEqual(["m3", "m4"]);
  landHidden(db, USER, "chat-a", ["m3"], 45);

  forkHidden(db, USER, "chat-a", "chat-b", { m1: "n1", m2: "n2" });
  expect(hiddenRows(db, USER, "chat-b").map((r) => [r.message, r.hiddenAt, r.landedAt, r.releasedAt])).toEqual([
    ["n1", 10, 22, null],
    ["n2", 10, 22, 30],
  ]);

  dropHidden(db, USER, "chat-a", ["m1", "m2"]);
  expect(hiddenRows(db, USER, "chat-a").map((r) => r.message)).toEqual(["m3", "m4"]);
  // Another user's rows are his alone.
  keepHidden(db, "user-other", "chat-a", ["m3"], 50, null);
  dropChatHidden(db, USER, "chat-a");
  expect(hiddenRows(db, USER, "chat-a")).toEqual([]);
  expect(hiddenRows(db, "user-other", "chat-a").map((r) => r.message)).toEqual(["m3"]);
  db.close();
});
