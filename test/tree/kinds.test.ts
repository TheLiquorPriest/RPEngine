// What the Storage page measures of each kind (item 10): the lasting workspace apart from the notes, the
// sessions' databases, the session files of earlier builds and the sessions' other files apart, the sessions
// of jobs of no chat (which no chat counts), the empty folders a tidy would remove, and what the migration
// carried apart from his own files; each with the setting that keeps it, as its level says now. Every name
// and text is invented.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { KIT_SEED } from "rp-harness/testing/kit";
import { storageKinds } from "../../src/tree/kinds";
import { type LaidTree, layTree } from "./fixtures";

const user = KIT_SEED.scope.user;
let place: string;
let tree: LaidTree;

beforeEach(async () => {
  place = await mkdtemp(join(tmpdir(), "rpe-kinds-"));
  tree = await layTree(KIT_SEED, place);
});

afterEach(async () => {
  await tree.close();
  await rm(place, { recursive: true, force: true });
});

async function put(at: string, text: string): Promise<void> {
  await mkdir(dirname(at), { recursive: true });
  await writeFile(at, text);
}

test("each kind is measured apart: the workspace, the chats' databases, earlier per-session databases, earlier session files, the sessions' other files, jobs' sessions, empty folders and what the migration carried", async () => {
  const chat = tree.levelDir("chat");
  await put(join(chat, "workspace", "shared", "tides.md"), "w".repeat(30));
  for (const [name, bytes] of [["rph.sqlite", 100], ["rph.sqlite-wal", 20], ["rph.sqlite-shm", 8]] as const) await put(join(chat, name), "d".repeat(bytes));
  for (const [name, bytes] of [["rph.sqlite", 70], ["rph.sqlite-wal", 10]] as const) await put(join(chat, "sessions", "s-old-db", name), "e".repeat(bytes));
  await put(join(chat, "sessions", "s-new", "cache", "base-wren-1.md"), "c".repeat(12));
  await put(join(chat, "sessions", "s-old", "s-old.jsonl"), "j".repeat(50));
  // A pruned turn's working folders, and a session folder emptied whole: what a tidy removes.
  await mkdir(join(chat, "sessions", "s-new", "turns", "turn-1-abc", "queries"), { recursive: true });
  await put(join(chat, "sessions", "s-new", "turns", "turn-1-abc", "turn.json"), "{}");
  await mkdir(join(chat, "sessions", "s-gone", "scratch"), { recursive: true });
  await put(join(tree.files, "jobs", "sessions", "j-1", "rph.sqlite"), "q".repeat(64));
  await put(join(tree.files, "jobs", "sessions", "j-2", "rph.sqlite"), "q".repeat(36));
  await put(join(tree.files, "imported", "agents", "scout.md"), "i".repeat(40));
  await writeFile(join(tree.files, "RPE-global.yml"), "retention:\n  closedSessions: 3\n  jobSessionsDays: 30\nstorage:\n  tidy:\n    emptyFolders: false\n");

  const { kinds } = await storageKinds({ files: tree.files, chats: tree.chats, db: tree.db, backups: join(place, "backups"), copiesKept: 3 }, user);
  const of = (kind: string) => kinds.find((k) => k.kind === kind);
  expect([of("workspace")?.count, of("workspace")?.bytes]).toEqual([1, 30]);
  expect([of("session-stores")?.count, of("session-stores")?.bytes]).toEqual([1, 128]);
  expect(of("session-stores")?.note).toContain("rewrites the file");
  expect([of("session-stores-earlier")?.count, of("session-stores-earlier")?.bytes]).toEqual([1, 80]);
  expect(of("session-stores-earlier")?.kept).toEqual({ by: "chat" });
  expect([of("session-files-earlier")?.count, of("session-files-earlier")?.bytes]).toEqual([1, 50]);
  expect([of("sessions")?.bytes]).toEqual([12]);
  expect([of("job-sessions")?.count, of("job-sessions")?.bytes]).toEqual([2, 100]);
  expect(of("empty-folders")?.count).toBe(2);
  expect([of("imported")?.count, of("imported")?.bytes]).toEqual([1, 40]);
  // Each with its setting as the global level says it now.
  expect(of("session-stores")?.kept).toEqual({ by: "setting", setting: "retention.closedSessions", value: 3 });
  expect(of("workspace")?.kept).toEqual({ by: "setting", setting: "retention.workspaceDays", value: null });
  expect(of("job-sessions")?.kept).toEqual({ by: "setting", setting: "retention.jobSessionsDays", value: 30 });
  expect(of("empty-folders")?.kept).toEqual({ by: "setting", setting: "storage.tidy.emptyFolders", value: false });
  expect(of("imported")?.kept).toEqual({ by: "never" });
});
