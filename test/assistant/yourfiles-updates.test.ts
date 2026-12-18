// The Assistant's tools over what an update left waiting for the user's own files (D58), which call the service the Files page's
// routes call: a talk finds them in the `yourfiles` family; the list names each copy of his that stands behind the shipped file of its
// name; one file is read with what a merge comes to, each place to settle between marks worded by the family's own lines; and an update
// is applied as he chose, seen in the tree on disk: kept, merged, left unwritten where a place is his to settle, and written as he
// settled it. The shipped files are the bed's own; the update, the copies and every line of theirs are invented.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const OLD_LINE = "The harbour bell is rung at dusk.";

/** A shipped file as it stands, the line of it an invented update reworded, and the file as it was before that update. */
function updated(b: TurnBed, ...names: string[]): { now: string; line: string; before: string } {
  const now = readFileSync(join(b.app.paths.files, "defaults", ...names), "utf8");
  const lines = now.split("\n");
  const at = lines.findLastIndex((line) => line.trim().length > 20);
  return { now, line: lines[at] ?? "", before: lines.map((line, i) => (i === at ? OLD_LINE : line)).join("\n") };
}

interface Listed {
  waiting: number;
  files: { path: string; level: string; hash: string; untouched: boolean; settled: number | null; merge: { clean: boolean; conflicts: number; same: boolean } | null }[];
}

test("a talk lists the user's files an update left behind, reads one with its places to settle, and applies what he chose", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of ["file_updates_list", "file_update_apply"]) expect(offer.family(name)).toBe("yourfiles");
  expect(linesOf(await offer.call("file_updates_list", {}))[0]).toContain("No file of the user's own stands behind a shipped file an update changed, at the user's global level or this chat's levels.");

  // He holds a copy of two shipped files, each made from the text an earlier build shipped: one with a block of his own above it, one
  // with a line written his own way. Then an update rewords that very line in both shipped files, and RPE keeps each as it was before.
  const all = updated(b, "ALL-AGENTS.md");
  const rule = updated(b, ".rules", "perceptions-owed.md");
  const MINE = "@global/ALL-AGENTS.md";
  const RULE = "rules/perceptions-owed.md";
  const mine = `At my table the dice are rolled in the open.\n\n${all.before}`;
  const ruleMine = rule.before.replace(OLD_LINE, "The harbour bell is never rung.");
  expect((await offer.call("file_new", { path: MINE, level: "global", text: mine }))?.error).toBeUndefined();
  expect((await offer.call("file_new", { path: RULE, level: "chat", text: ruleMine }))?.error).toBeUndefined();
  await b.app.writes.run(async (db) => {
    for (const [path, before] of [["ALL-AGENTS.md", all.before], [".rules/perceptions-owed.md", rule.before]]) await db.run('INSERT INTO tree_default ("user", path, before, removed, at) VALUES ($1, $2, $3, 0, $4)', [USER, path ?? "", before ?? "", Date.now()]);
  }, "an update, for the test");

  const listed = await offer.call("file_updates_list", {});
  expect(linesOf(listed)[0]).toContain("2 of the user's own files stand behind the shipped files of their names, at the user's global level and this chat's levels");
  expect(linesOf(listed)[0]).toContain("2 wait for the user's word.");
  const waiting = dataOf(listed)[0] as unknown as Listed;
  const byPath = new Map(waiting.files.map((f) => [f.path, f]));
  expect(byPath.get(MINE)).toMatchObject({ level: "global", untouched: false, settled: null, merge: { clean: true, conflicts: 0, same: false } });
  expect(byPath.get(RULE)).toMatchObject({ level: "chat", untouched: false, settled: null, merge: { clean: false, conflicts: 1 } });
  const hashOf = (path: string): string => byPath.get(path)?.hash ?? "";

  // One file read: what the update changed, and the merged text with the place both changed between marks the family's lines word.
  const read = await offer.call("file_updates_list", { path: RULE });
  expect(linesOf(read)[0]).toContain("1 place was changed by both the user and the update.");
  expect(linesOf(read)[0]).toContain(`the user's lines after "<<<<<<< the user's lines", the update's after "=======", down to ">>>>>>> the update's lines"`);
  expect(linesOf(read)[0]).toContain(`Its hash is ${hashOf(RULE)}; send it as \`hash\` to file_update_apply.`);
  const one = dataOf(read)[0] as unknown as { merged: { text: string } };
  expect(one.merged.text).toContain(`<<<<<<< the user's lines\nThe harbour bell is never rung.\n=======\n${rule.line}\n>>>>>>> the update's lines`);

  // Keep: no file is changed, and the list says he settled it; the update can still be taken after.
  const kept = await offer.call("file_update_apply", { path: MINE, how: "keep", hash: hashOf(MINE) });
  expect(linesOf(kept)[0]).toContain(`${MINE} stands as it is. The update is settled for it`);
  expect(readFileSync(join(b.app.paths.files, "ALL-AGENTS.md"), "utf8")).toBe(mine);
  expect(linesOf(await offer.call("file_updates_list", {}))[0]).toContain("1 waits for the user's word, and 1 the user settled already.");

  // Merge: his file holds the update's changes with his own, and a file that changed since the hash was read is not written.
  const stale = await offer.call("file_update_apply", { path: MINE, how: "merge", hash: "not-its-hash" });
  expect(stale?.error).toBeDefined();
  expect(linesOf(stale)[0]).toContain(`Its hash now is ${hashOf(MINE)}`);
  const merged = await offer.call("file_update_apply", { path: MINE, how: "merge", hash: hashOf(MINE) });
  expect(merged?.error).toBeUndefined();
  expect(linesOf(merged)[0]).toContain(`Applied the update to ${MINE}: it now holds the update's changes with the user's own`);
  expect(dataOf(merged)[0]).toMatchObject({ path: MINE, level: "global", did: "merged", gone: false });
  expect(readFileSync(join(b.app.paths.files, "ALL-AGENTS.md"), "utf8")).toBe(`At my table the dice are rolled in the open.\n\n${all.now}`);

  // A place both changed is his to settle: the merge writes nothing, and the text he settled is written with `how` text.
  const folder = await waitingFolder(b);
  const ruleOnDisk = () => readFileSync(join(b.app.paths.files, "chats", folder, "rules", "perceptions-owed.md"), "utf8");
  const unsettled = await offer.call("file_update_apply", { path: RULE, how: "merge", hash: hashOf(RULE) });
  expect(linesOf(unsettled)[0]).toContain(`The update does not go into ${RULE} cleanly: 1 place was changed by both the user and the update. Nothing was written.`);
  expect(dataOf(unsettled)[0]).toMatchObject({ did: "none", merged: { conflicts: [{ part: "body", mine: ["The harbour bell is never rung."], theirs: [rule.line] }] } });
  expect(ruleOnDisk()).toBe(ruleMine);
  const settled = `${rule.now}\nThe harbour bell is mine to ring.\n`;
  const written = await offer.call("file_update_apply", { path: RULE, how: "text", hash: hashOf(RULE), text: settled });
  expect(written?.error).toBeUndefined();
  expect(linesOf(written)[0]).toContain(`Wrote ${RULE} as the user settled it`);
  expect(ruleOnDisk()).toBe(settled);

  // A way no update is settled by is said, and nothing more waits.
  expect(linesOf(await offer.call("file_update_apply", { path: RULE, how: "sideways", hash: "x" }))[0]).toContain(`"sideways" is no way to settle an update`);
  expect(linesOf(await offer.call("file_updates_list", { all: true }))[0]).toContain("No file of the user's own stands behind a shipped file an update changed, at any level of any chat.");
}, 60_000);

/** The chat's own folder below `chats/`, as the tree placed it: its character's folder, then its own. */
async function waitingFolder(b: TurnBed): Promise<string> {
  const placed = await b.app.db.get<{ character: string; folder: string }>('SELECT character, folder FROM tree_chat WHERE "user" = ? AND chat = ?', [USER, CHAT]);
  if (placed === null) throw new Error("the bed's chat has no folder in the tree");
  return join(placed.character, placed.folder);
}
