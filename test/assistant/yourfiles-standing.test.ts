// The second part of the Assistant's `yourfiles` family, what stands over the user's files: a name switched off or on, a file pinned for an
// agent, a prompt part as typed, an agent's stack, "Apply now", and the agents' suggestions answered. Each is found and called in a talk
// of a chat; a talk of no chat gets the shipped and global levels' stack and every chat's suggestions. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const TOOLS = ["file_switch", "file_pin", "file_preview", "agent_stack", "files_apply", "suggestions_list", "suggestion_answer"];

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [], allRules: true });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  return b;
}

test("a talk of a chat and a talk of no chat each find every standing tool in the yourfiles family", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of TOOLS) expect(offer.family(name)).toBe("yourfiles");
  }
});

test("a file's name is switched off for this chat or for every chat, and on again, with no file changed", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const shipped = join(b.app.paths.files, "defaults", ".rules", "owed.md");
  const before = readFileSync(shipped, "utf8");
  const off = await offer.call("file_switch", { path: "@shipped/.rules/owed.md", off: true, level: "chat" });
  expect(off?.error).toBeUndefined();
  expect(linesOf(off)[0]).toBe("@shipped/.rules/owed.md is switched off for this chat. No file was changed.");
  expect(dataOf(off)[0]).toMatchObject({ level: "chat", off: true, file: { off: true } });
  const listed = await offer.call("files_list", { folder: "@shipped/.rules", level: "chat" });
  expect((dataOf(listed)[0] as { items: { name: string; off?: boolean }[] }).items.find((i) => i.name === "owed.md")).toMatchObject({ off: true });
  const on = await offer.call("file_switch", { path: "@shipped/.rules/owed.md", off: false, level: "chat" });
  expect(dataOf(on)[0]).toMatchObject({ off: false, file: { off: false } });
  const every = await offer.call("file_switch", { path: "@shipped/.rules/owed.md", off: true, level: "global" });
  expect(linesOf(every)[0]).toContain("for every chat");
  expect(readFileSync(b.app.paths.globalConfig, "utf8")).toContain("rules/owed");
  expect(readFileSync(shipped, "utf8")).toBe(before);
  // The character's level has no list of switched-off names: the service says so, and nothing is written.
  const none = await offer.call("file_switch", { path: "@shipped/.rules/owed.md", off: true, level: "character" });
  expect(none?.error).toBeDefined();
  expect(linesOf(none)[0]).toContain("`level` is one of global, chat.");
});

test("a file is pinned for an agent and shows in its stack's handed files, a talk of no chat reads the stack of the shared levels, and the pin is taken away", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  await offer.call("file_new", { path: "@global/.rules/kindness.md", level: "global", text: "Be kind.\n" });
  const pinned = await offer.call("file_pin", { path: "@global/.rules/kindness.md", agent: "gm", level: "chat" });
  expect(pinned?.error).toBeUndefined();
  expect(linesOf(pinned)[0]).toContain("is pinned for gm in this chat");
  const stack = await offer.call("agent_stack", { agent: "gm" });
  expect(stack?.error).toBeUndefined();
  const handed = (dataOf(stack)[0] as { agent: string; parts: unknown[]; handed: { from: string; text?: string }[] });
  expect(handed.agent).toBe("gm");
  expect(handed.parts.length).toBeGreaterThan(0);
  expect(handed.handed).toContainEqual(expect.objectContaining({ from: "pin", text: "Be kind.\n" }));
  expect(linesOf(stack)[0]).toContain("in this chat");

  const apart = await (await talkOffer(b, TALK_OF_NONE)).call("agent_stack", { agent: "gm" });
  expect(apart?.error).toBeUndefined();
  expect(linesOf(apart)[0]).toContain("at the shipped and global levels");
  expect((dataOf(apart)[0] as { handed: { from: string }[] }).handed.some((h) => h.from === "pin")).toBe(false);

  const gone = await offer.call("file_pin", { path: "@global/.rules/kindness.md", agent: "gm", level: "chat", pinned: false });
  expect(linesOf(gone)[0]).toContain("no longer pinned");
  const after = await offer.call("agent_stack", { agent: "gm" });
  expect((dataOf(after)[0] as { handed: { from: string }[] }).handed.some((h) => h.from === "pin")).toBe(false);
}, 20_000);

test("a prompt part is previewed as typed and nothing is written, and Apply now says there is no session to remake", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const path = "@shipped/.prompts/briefing.md";
  const saved = await offer.call("file_open", { path });
  const draft = "---\ndescription: A draft.\n---\nOnly the plain words.\n";
  const shown = await offer.call("file_preview", { path, text: draft });
  expect(shown?.error).toBeUndefined();
  expect(linesOf(shown)[0]).toContain("from the text you gave");
  expect(dataOf(shown)[0]).toMatchObject({ kind: "prompt", name: "briefing" });
  expect(((dataOf(shown)[0]) as { text?: string }).text).toContain("Only the plain words.");
  expect(dataOf(await offer.call("file_open", { path }))[0]).toEqual(dataOf(saved)[0] as never);
  expect(existsSync(join(b.app.paths.files, ".prompts", "briefing.md"))).toBe(false);
  // Not a part: said in the service's words.
  const wrong = await offer.call("file_preview", { path: "@shipped/.agents/gm/system-prompt.md" });
  expect(wrong?.error).toBeDefined();

  const applied = await offer.call("files_apply");
  expect(applied?.error).toBeUndefined();
  expect(linesOf(applied)[0]).toContain("No session of this chat is open");
  const lost = await (await talkOffer(b, TALK_OF_NONE)).call("files_apply");
  expect(lost?.error).toBeDefined();
  expect(linesOf(lost)[0]).toContain("works on a chat");
});

test("the agents' suggestions are listed, accepted (edited, as the user's own at a level) or dismissed, and one decided is not decided again", async () => {
  const b = await bed();
  const scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
  const author = { id: "lead-1", definition: "author" };
  const file = async (path: string, text: string, reason: string): Promise<number> => {
    const filed = await b.turns.suggestions.file(scope, author, { target: { file: path }, text, reason });
    if (filed === null || !filed.kept) throw new Error("not kept");
    return filed.id;
  };
  const head = "---\nname: gm\ndescription: Rules the scene.\n---\n";
  const gm = await file("@shipped/.agents/gm/system-prompt.md", "Keep every roll in the open.\n", "The players asked for it.");
  const tone = await file("WRITING.md", "Short sentences.\n", "The replies run long.");

  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const listed = await (await talkOffer(b, scope)).call("suggestions_list", { state: "open" });
    expect(listed?.error).toBeUndefined();
    expect(linesOf(listed)[0]).toBe("2 suggestions, newest first, all open.");
    const rows = (dataOf(listed)[0] as { suggestions: { id: number; path: string; reason: string; state: string; changes: unknown[]; levels: string[] }[] }).suggestions;
    expect(rows.map((r) => r.id)).toEqual([tone, gm]);
    expect(rows[1]).toMatchObject({ path: "@shipped/.agents/gm/system-prompt.md", reason: "The players asked for it.", state: "open" });
    expect(rows[1]?.levels).toContain("global");
    expect(rows[1]?.changes.length).toBeGreaterThan(0);
  }

  const offer = await talkOffer(b, TALK_OF_CHAT);
  const accepted = await offer.call("suggestion_answer", { id: gm, answer: "accept", text: "Keep every roll in the open, always.\n", level: "global" });
  expect(accepted?.error).toBeUndefined();
  expect(linesOf(accepted)[0]).toContain("with the text you gave in place of the agent's");
  expect(readFileSync(join(b.app.paths.files, ".agents", "gm", "system-prompt.md"), "utf8")).toBe("Keep every roll in the open, always.\n");
  expect(readFileSync(join(b.app.paths.files, "defaults", ".agents", "gm", "system-prompt.md"), "utf8")).not.toContain("Keep every roll in the open");
  expect(dataOf(accepted)[0]).toMatchObject({ suggestion: { id: gm, state: "accepted" } });

  const dismissed = await offer.call("suggestion_answer", { id: tone, answer: "dismiss" });
  expect(dismissed?.error).toBeUndefined();
  expect(linesOf(dismissed)[0]).toContain(`Dismissed suggestion ${tone}`);
  expect(dataOf(dismissed)[0]).toMatchObject({ suggestion: { id: tone, state: "dismissed" } });

  const again = await offer.call("suggestion_answer", { id: gm, answer: "dismiss" });
  expect(again?.error).toBeDefined();
  expect(linesOf(again)[0]).toContain("was accepted already");
  const none = await offer.call("suggestions_list", { state: "open" });
  expect(linesOf(none)[0]).toBe("There are no suggestions that are open.");
});
