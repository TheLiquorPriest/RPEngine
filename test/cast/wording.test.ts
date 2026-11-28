// The cast's answers in a definition's own wording (series 3.2.1's design of agents, item 6): read as the calling agent's
// definition, by the rule RPH exports for a host (`ownName`, `wordingOf`, `mergedLineSet`), a `.prompts/character/cast-answers.md`
// laid at a level answers a character's own agent in its lines, each other line the general file's, while the Author's call is
// answered in the general file alone; with no such file, every agent's answer is byte for byte what it is today. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef } from "rp-harness/contract";
import { createFolderHost } from "rp-harness/hosts/folder";
import { lineLog } from "../../src/app";
import { castLines } from "../../src/cast/kit";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import { guidanceTexts } from "../../src/turn/texts";
import { type Bench, openBench, texts } from "./rig";

const AUTHOR: AgentRef = { id: "author-1", definition: "author" };
const BRAM: AgentRef = { id: "bram-1", definition: "character", plays: "Bram" };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * A folder host's files with the shipped tools and prompts at its shipped level, without the character's own wording that ships (so
 * the general files alone are what a character reads), and, where given, a character's own answers at the global level.
 */
async function filesWith(own?: string) {
  const dir = await mkdtemp(join(tmpdir(), "rpe-cast-wording-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  for (const kind of [".prompts", ".tools"]) {
    await cp(join(SHIPPED_GUIDANCE, kind), join(dir, "files", "defaults", kind), { recursive: true });
    await rm(join(dir, "files", "defaults", kind, "character"), { recursive: true, force: true });
  }
  if (own !== undefined) {
    await mkdir(join(dir, "files", ".prompts", "character"), { recursive: true });
    await writeFile(join(dir, "files", ".prompts", "character", "cast-answers.md"), own, "utf8");
  }
  await mkdir(join(dir, "files", "chats", "hero", "c1"), { recursive: true });
  await mkdir(join(dir, "host", "chats", "c1"), { recursive: true });
  await writeFile(join(dir, "host", "chats", "c1", "chat.json"), JSON.stringify({ character: "hero" }));
  const host = await createFolderHost({ dir, user: "u1" });
  cleanups.push(() => host.close());
  return guidanceTexts(host.files, { user: "u1", chat: "c1", session: "s1" }, lineLog(() => undefined));
}

async function bench(own?: string): Promise<Bench> {
  const b = await openBench({ files: await filesWith(own) });
  cleanups.push(async () => b.t.db.close());
  return b;
}

test("a character's own lines answer its agent, each other line the general file's, and the Author is answered in the general file", async () => {
  const b = await bench("---\nformat: lines\n---\nno_cast: VARIANT-OWN You know no one here yet.\n");
  const turn = await b.t.begin();
  expect(texts(await b.call("cast_query", {}, turn.id, BRAM))).toEqual(["VARIANT-OWN You know no one here yet."]);
  expect(texts(await b.call("cast_query", {}, turn.id, AUTHOR))).toEqual(["No one is cast on this path yet."]);
  // A line its own file does not have is the general file's.
  expect(texts(await b.call("cast_query", {}, "turn-none", BRAM))).toEqual(texts(await b.call("cast_query", {}, "turn-none", AUTHOR)));
});

test("with no file of its own, a character is answered byte for byte as every agent is, and its lines are the general file's", async () => {
  const files = await filesWith();
  expect((await castLines(files, "character")).source).toEqual((await castLines(files)).source);
  const b = await openBench({ files });
  cleanups.push(async () => b.t.db.close());
  const turn = await b.t.begin();
  expect(texts(await b.call("cast_query", {}, turn.id, BRAM))).toEqual(texts(await b.call("cast_query", {}, turn.id, AUTHOR)));
});
