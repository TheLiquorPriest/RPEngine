// `file_find({ by: "glob" })` bounds traversal cleanly by `grepMs`, visited-entry cap (`GLOB_MAX_ENTRIES`),
// and optional `AbortSignal`, returning partial hits with `stopped.time` instead of hanging on large turn folders.
// Every name and word here is invented.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KIT_SEED } from "./fixtures";
import type { AgentRef } from "../../src/shared/host-contracts";
import { CHATS_FOLDER, GLOB_MAX_ENTRIES, type HostDisk, NOTES_FOLDER, treeFiles } from "../../src/tree/index";
import { type LaidTree, layTree } from "./fixtures";

const LEAD: AgentRef = { id: "lead-1", definition: "author" };

let place: string;
let tree: LaidTree;

beforeEach(async () => {
  place = await mkdtemp(join(tmpdir(), "rpe-glob-bounds-"));
  tree = await layTree(KIT_SEED, place);
});

afterEach(async () => {
  await tree.close();
  await rm(place, { recursive: true, force: true });
});

test("file_find by glob stops with partial results and stopped.time when directory traversal exceeds grepMs", async () => {
  // Set a tight grepMs budget so a slow directory walk stops cleanly well within milliseconds.
  await writeFile(join(tree.files, "RPE-global.yml"), "files:\n  grepMs: 25\n");

  const base = tree.port.disk;
  const slowDisk: HostDisk = Object.assign(Object.create(base) as HostDisk, {
    list: async (path: string) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return await base.list(path);
    },
  });
  const port = treeFiles({
    user: KIT_SEED.scope.user,
    files: tree.files,
    chats: tree.chats,
    turnFolder: async () => null,
    writes: tree.writes,
    now: () => Date.now(),
    disk: slowDisk,
  });

  // Create several nested folders under NOTES_FOLDER so traversal crosses the 25ms deadline.
  for (let i = 0; i < 6; i++) {
    const written = await tree.port.write(KIT_SEED.scope, `${NOTES_FOLDER}/dir-${i}/reply-${i}.md`, { op: "write", text: `line ${i}\n` }, LEAD);
    expect(written.status).toBe("written");
  }

  const started = performance.now();
  const res = await port.find(KIT_SEED.scope, { by: "glob", path: NOTES_FOLDER, pattern: "**/*reply*.md", limit: 20 });
  const elapsed = performance.now() - started;

  expect(res.status).toBe("found");
  if (res.status !== "found") return;
  expect(res.stopped?.time).toEqual({ ms: 25 });
  expect(elapsed).toBeLessThan(2_000);
});

test("file_find by glob stops with stopped.time when visited entries reach GLOB_MAX_ENTRIES", async () => {
  const base = tree.port.disk;
  const at = (await tree.chats.folders(KIT_SEED.scope.user, KIT_SEED.scope.chat))!;
  const targetDir = join(tree.files, CHATS_FOLDER, at.character, at.chat, NOTES_FOLDER, "huge");
  const seed = await tree.port.write(KIT_SEED.scope, `${NOTES_FOLDER}/huge/seed.md`, { op: "write", text: "seed\n" }, LEAD);
  expect(seed.status).toBe("written");

  const syntheticEntries = Array.from({ length: GLOB_MAX_ENTRIES + 50 }, (_, i) => ({
    name: `entry-${String(i).padStart(5, "0")}.txt`,
    kind: "file" as const,
    size: 12,
  }));

  const statEntryPaths: string[] = [];
  const syntheticDisk: HostDisk = Object.assign(Object.create(base) as HostDisk, {
    list: async (path: string) => {
      if (path === targetDir) return syntheticEntries;
      return await base.list(path);
    },
    info: async (path: string) => {
      if (path.includes("entry-")) statEntryPaths.push(path);
      return await base.info(path);
    },
  });
  const port = treeFiles({
    user: KIT_SEED.scope.user,
    files: tree.files,
    chats: tree.chats,
    turnFolder: async () => null,
    writes: tree.writes,
    now: () => Date.now(),
    disk: syntheticDisk,
  });

  const res = await port.find(KIT_SEED.scope, { by: "glob", path: `${NOTES_FOLDER}/huge`, pattern: "**/*never-matches*", limit: 20 });
  expect(res.status).toBe("found");
  if (res.status !== "found") return;
  expect(res.hits).toEqual([]);
  expect(res.stopped?.time).toBeDefined();
  // Unmatched files must not trigger redundant stat/info calls.
  expect(statEntryPaths).toEqual([]);
});

test("file_find by glob respects an aborted AbortSignal", async () => {
  const written = await tree.port.write(KIT_SEED.scope, `${NOTES_FOLDER}/a/one.md`, { op: "write", text: "one\n" }, LEAD);
  expect(written.status).toBe("written");
  const ac = new AbortController();
  ac.abort();
  const res = await tree.port.find(KIT_SEED.scope, { by: "glob", path: NOTES_FOLDER, pattern: "**/*.md", limit: 20 }, ac.signal);
  expect(res.status).toBe("found");
  if (res.status !== "found") return;
  expect(res.hits).toEqual([]);
  expect(res.stopped?.time).toBeDefined();
});
