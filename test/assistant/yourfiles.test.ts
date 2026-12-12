// The Assistant's `yourfiles` family, the tools of the user's files that call the service the Files page's routes call: a talk of a chat
// and a talk of no chat each find them in their family, a save sends the hash it read (a file changed since is not written over), a
// save, a move, a copy and a delete are seen in the tree on disk, and a talk of no chat reaches the shipped and global levels. Every
// name is invented.

import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inventedWorld } from "../store/fixtures";
import { openTurnBed, playsWorld, type TurnBed } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const LIMIT_MS = Number(process.env.RPE_TEST_LIMIT_MS ?? 30_000);

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const TOOLS = ["files_list", "file_open", "file_save", "file_new", "file_move", "file_copy", "file_delete", "file_compare"];
const RULE = "@global/.rules/kindness.md";
const diskOf = (b: TurnBed, ...names: string[]) => join(b.app.paths.files, ...names);

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  return b;
}

test("a talk of a chat and a talk of no chat each find every tool of the user's files in the yourfiles family", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of TOOLS) expect(offer.family(name)).toBe("yourfiles");
  }
});

test("a file is made, read, saved with the hash it was read by, and a save by a stale hash writes nothing", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const made = await offer.call("file_new", { path: RULE, level: "global", text: "Be kind.\n" });
  expect(made?.error).toBeUndefined();
  expect(linesOf(made)[0]).toContain(`Made ${RULE}`);
  expect(readFileSync(diskOf(b, ".rules", "kindness.md"), "utf8")).toBe("Be kind.\n");
  // A file that is there is not written over by a new one.
  const again = await offer.call("file_new", { path: RULE, level: "global", text: "Be cruel.\n" });
  expect(linesOf(again)[0]).toContain("is there already");
  expect(readFileSync(diskOf(b, ".rules", "kindness.md"), "utf8")).toBe("Be kind.\n");

  const opened = await offer.call("file_open", { path: RULE });
  const read = dataOf(opened)[0] as { text: string; hash: string; level: string };
  expect(read).toMatchObject({ text: "Be kind.\n", level: "global" });
  expect(linesOf(opened)[0]).toContain(`Its hash is ${read.hash}`);

  const saved = await offer.call("file_save", { path: RULE, level: "global", text: "Be kind, always.\n", hash: read.hash });
  expect(saved?.error).toBeUndefined();
  expect(dataOf(saved)[0]).toMatchObject({ path: RULE, level: "global" });
  expect(readFileSync(diskOf(b, ".rules", "kindness.md"), "utf8")).toBe("Be kind, always.\n");
  const fresh = (dataOf(saved)[0] as { hash: string }).hash;
  expect(fresh).toBe(((dataOf(await offer.call("file_open", { path: RULE }))[0]) as { hash: string }).hash);

  // The old hash is stale now: nothing is written, and the answer says the hash the file has.
  const stale = await offer.call("file_save", { path: RULE, level: "global", text: "Be cruel.\n", hash: read.hash });
  expect(stale?.error).toBeDefined();
  expect(linesOf(stale)[0]).toContain(`Its hash now is ${fresh}`);
  expect(readFileSync(diskOf(b, ".rules", "kindness.md"), "utf8")).toBe("Be kind, always.\n");

  // The text the save replaced is kept as an earlier version, which a comparison with it names.
  const listed = await offer.call("file_compare", { path: RULE, with: "version" });
  const versions = (dataOf(listed)[0] as { versions: { at: number }[] }).versions;
  expect(versions).toHaveLength(1);
  const compared = await offer.call("file_compare", { path: RULE, with: "version", at: versions[0]?.at });
  expect(dataOf(compared)[0]).toMatchObject({ changes: [{ op: "removed", line: 1, text: "Be kind." }, { op: "added", line: 1, text: "Be kind, always." }] });
}, LIMIT_MS);

test("a move, a copy and a delete are seen in the tree, and a delete keeps the file's versions", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  await offer.call("file_new", { path: RULE, level: "global", text: "Be kind.\n" });
  const folder = await offer.call("file_new", { path: "@global/.rules/more", level: "global", folder: true });
  expect(linesOf(folder)[0]).toContain("Made the folder");
  expect(existsSync(diskOf(b, ".rules", "more"))).toBe(true);

  const moved = await offer.call("file_move", { from: RULE, to: "@global/.rules/gentleness.md" });
  expect(moved?.error).toBeUndefined();
  expect(existsSync(diskOf(b, ".rules", "kindness.md"))).toBe(false);
  expect(readFileSync(diskOf(b, ".rules", "gentleness.md"), "utf8")).toBe("Be kind.\n");

  const copied = await offer.call("file_copy", { from: "@global/.rules/gentleness.md", to: "@global/.rules/more/warmth.md" });
  expect(copied?.error).toBeUndefined();
  expect(readFileSync(diskOf(b, ".rules", "gentleness.md"), "utf8")).toBe("Be kind.\n");
  expect(readFileSync(diskOf(b, ".rules", "more", "warmth.md"), "utf8")).toBe("Be kind.\n");

  const listed = await offer.call("files_list", { folder: "@global/.rules" });
  const names = (dataOf(listed)[0] as { items: { name: string }[] }).items.map((i) => i.name).sort();
  expect(names).toEqual(expect.arrayContaining(["gentleness.md", "more"]));
  const found = await offer.call("files_list", { search: "warmth" });
  expect((dataOf(found)[0] as { items: { path: string }[] }).items.map((i) => i.path)).toContain("@global/.rules/more/warmth.md");

  // A folder that holds files is not deleted without `contents`; a file is deleted and its versions stay.
  const held = await offer.call("file_delete", { path: "@global/.rules/more" });
  expect(held?.error).toBeDefined();
  expect(existsSync(diskOf(b, ".rules", "more", "warmth.md"))).toBe(true);
  const saved = await offer.call("file_save", { path: "@global/.rules/gentleness.md", level: "global", text: "Be gentle.\n", hash: (dataOf(await offer.call("file_open", { path: "@global/.rules/gentleness.md" }))[0] as { hash: string }).hash });
  expect(saved?.error).toBeUndefined();
  const deleted = await offer.call("file_delete", { path: "@global/.rules/gentleness.md" });
  expect(deleted?.error).toBeUndefined();
  expect(existsSync(diskOf(b, ".rules", "gentleness.md"))).toBe(false);
  const kept = await offer.call("file_compare", { path: "@global/.rules/gentleness.md", with: "version" });
  // The text the save replaced, and the last text the delete took, are both kept.
  expect(dataOf(kept)[0]).toMatchObject({ gone: true, versions: [{ bytes: "Be gentle.\n".length }, { bytes: "Be kind.\n".length }] });
  const all = await offer.call("file_delete", { path: "@global/.rules/more", contents: true });
  expect(all?.error).toBeUndefined();
  expect(existsSync(diskOf(b, ".rules", "more"))).toBe(false);
}, LIMIT_MS);

test("a talk of no chat reaches the shipped and global levels: a shipped file is read and compared, and saved only as the user's own", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const top = await offer.call("files_list", { folder: "@shipped/.agents" });
  const items = (dataOf(top)[0] as { items: { name: string; level: string }[] }).items;
  expect(items.map((i) => i.name)).toContain("gm");
  expect(items.every((i) => i.level === "shipped")).toBe(true);

  const shipped = join(b.app.paths.files, "defaults", ".agents", "gm", "system-prompt.md");
  const before = readFileSync(shipped, "utf8");
  const opened = await offer.call("file_open", { path: "@shipped/.agents/gm/system-prompt.md" });
  const read = dataOf(opened)[0] as { hash: string; editable: boolean; level: string };
  expect(read).toMatchObject({ level: "shipped", editable: false });
  const saved = await offer.call("file_save", { path: "@shipped/.agents/gm/system-prompt.md", level: "global", text: `${before}\nMine.\n`, hash: read.hash });
  expect(saved?.error).toBeUndefined();
  expect(dataOf(saved)[0]).toMatchObject({ path: "@global/.agents/gm/system-prompt.md", level: "global" });
  expect(readFileSync(shipped, "utf8")).toBe(before);
  expect(readFileSync(diskOf(b, ".agents", "gm", "system-prompt.md"), "utf8")).toBe(`${before}\nMine.\n`);

  const compared = await offer.call("file_compare", { path: "@global/.agents/gm/system-prompt.md", with: "shipped" });
  expect(dataOf(compared)[0]).toMatchObject({ shipped: "@shipped/.agents/gm/system-prompt.md", changes: expect.arrayContaining([expect.objectContaining({ op: "added", text: "Mine." })]) });
  const none = await offer.call("file_compare", { path: "@global/.agents/gm/system-prompt.md", with: "update" });
  expect(linesOf(none)[0]).toContain("No update has changed");

  // A level of a chat is not reached by a thread of no chat unless it names one.
  const lost = await offer.call("files_list", { level: "chat" });
  expect(lost?.error).toBeDefined();
  expect(linesOf(lost)[0]).toContain("works on a chat");
}, LIMIT_MS);
