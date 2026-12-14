// A cast character's own folder of the chat's workspace (item 10), played through the stand-in Lumiverse on the scripted model: the
// agent that plays the character writes and reads `workspace/cast/<character id8>/` from turn to turn and across a swipe, and its
// file tools reach nothing else of the chat's level. Another character's agent finds nothing of what it keeps, by any way in: the
// folder, the turn's transcripts, the reads the turn saved. The story's other agents read and write the folder as they do the shared
// workspace (the Author leaves her a letter there); the player sees it on the Files page. The definition is the user's own,
// laid at the global level as one from before the build would be: what holds the folder is that its agent plays a character, not
// which definition it is. Every name and text is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "rp-harness/contract";
import type { Answer, RecordedRequest, Reply } from "rp-harness/testing/rig";
import { id8, type TreeFileEntry, type TreeFileText } from "../../src/tree";
import { acceptWholeFiles, CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** The user's own definition of the character agent, as one written before this build: it holds the file tools. */
const OWN_CHARACTER = `---
name: character
description: One character of the story, in their own voice.
tools: [file_read, file_write, file_find]
given:
  - cast:self(base)
---
You are the character the brief names. Keep what you want to remember in your own folder.
`;

const NOTE = "persistent-workspace/harbour.md";
const SHARED = "workspace/shared/map.md";

/** What the tools answered the calls just before `request`, in the order they were called: each answer's text. */
function results(request: RecordedRequest | undefined): string[] {
  const messages = request?.messages ?? [];
  const from = messages.findLastIndex((m) => m.role === "assistant");
  return messages.slice(from + 1).flatMap((m) => (m.role === "toolResult" ? [m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n")] : []));
}

/** One answer that makes these calls at once, each a tool and its arguments. */
function calls(...made: [string, JsonObject][]): Reply {
  return { pieces: made.map(([call, args]) => ({ call, args })) };
}

test("the agent that plays a character keeps its own folder from turn to turn and across a swipe, no other character reaches it, and the story's other agents read and write it", async () => {
  let b: TurnBed | undefined;
  /** A cast character's own folder, by the id the cast gave the character named `name`. */
  const folderOf = (name: string): string => {
    const row = b?.app.db.query<{ id: string }, [string, string]>("SELECT id FROM character WHERE user = ? AND name = ?").get(USER, name);
    if (row === null || row === undefined) throw new Error(`The cast holds no ${name}.`);
    return `workspace/cast/${id8(row.id)}/`;
  };
  const wren = (): string => `${folderOf("Wren Hale")}diary.md`;
  const bram = (): string => `${folderOf("Bram Tull")}ledger.md`;
  const delegate = (plays: string): Answer => calls(["delegate", { agent: "character", brief: "The player waits on the pier.", plays }]);
  const readsDiary = (): Answer => () => calls(["file_read", { path: wren() }]);
  b = await openTurnBed({
    legacyAuthor: true,
    // A window that holds the Author's opening with its skills, so that no tool's answer is cut for room.
    contextWindow: 200_000,
    off: ["rules/unsourced", "rules/perceptions-owed"],
    answers: [
      // Turn 1. The Author casts both, and writes a note and a shared file.
      calls(
        ["cast_update", { operations: [{ op: "cast", who: "Wren Hale", as: "principal", line: "The keeper of the light." }, { op: "cast", who: "Bram Tull", as: "principal", line: "The harbourmaster." }] }],
        ["file_write", { path: NOTE, op: "write", text: "NOTE-AUTHOR The boat sank off the point." }],
        ["file_write", { path: SHARED, op: "write", text: "SHARED-MAP The harbour, drawn." }],
      ),
      delegate("Bram Tull"),
      () => calls(["file_write", { path: bram(), op: "write", text: "LEDGER-BRAM Two boats are owed." }]),
      { pieces: [{ text: "I mark the ledger." }] },
      delegate("Wren Hale"),
      () => calls(["file_write", { path: wren(), op: "write", text: "DIARY-WREN The boat is late again." }]),
      // 6: what the character's file tools refuse, and what they leave out.
      () => calls(["file_read", { path: NOTE }], ["file_read", { path: SHARED }], ["file_read", { path: bram() }], ["file_find", { by: "grep", pattern: "NOTE-AUTHOR|SHARED-MAP|LEDGER-BRAM" }], ["file_find", { by: "list", path: "workspace/" }]),
      { pieces: [{ text: "I write it down and say nothing." }] },
      // 8: Bram's agent, after her: it finds nothing of what she keeps, in her folder or in what the turn kept of her calls.
      delegate("Bram Tull"),
      () => calls(["file_read", { path: wren() }], ["file_find", { by: "grep", pattern: "late again" }], ["file_find", { by: "glob", pattern: "**/*" }]),
      { pieces: [{ text: "I look at the sea." }] },
      // 11: the Author reads her folder, leaves her a note there, and lists it; it holds file_write, and reaches file_read and file_find
      // through tool_use.
      () => calls(["tool_use", { name: "file_read", args: { path: wren() } }], ["file_write", { path: `${folderOf("Wren Hale")}letter.md`, op: "write", text: "LETTER-AUTHOR A letter under the door." }], ["tool_use", { name: "file_find", args: { by: "list", path: folderOf("Wren Hale") } }]),
      replying("Wren watches the water."),
      // Turn 2, and then its swipe: her diary is there in each.
      delegate("Wren Hale"),
      readsDiary(),
      { pieces: [{ text: "I read what I wrote." }] },
      replying("Wren reads her diary."),
      delegate("Wren Hale"),
      readsDiary(),
      { pieces: [{ text: "I read it again." }] },
      replying("Wren reads her diary once more."),
    ],
  });
  beds.push(b);
  await mkdir(join(b.app.paths.files, ".agents"), { recursive: true });
  await writeFile(join(b.app.paths.files, ".agents", "character.md"), OWN_CHARACTER, "utf8");
  await acceptWholeFiles(b);
  const play = async (type: "normal" | "swipe", said?: string) => {
    if (said !== undefined) b.host.send(CHAT, said);
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type });
    expect(out.error).toBeNull();
    const turn = await settledTurn(b, out.generationId!);
    const run = b.turns.runs.byGeneration(USER, out.generationId!)!;
    return { turn, run };
  };

  const first = await play("normal", "I wait on the pier.");
  const sent = b.model.requests;
  // Each opening names the agent's own folder: a character's in the character's own words (`.prompts/character/own-folder.md`), the
  // Author's in RPH's general line (`.prompts/own-folder.md`).
  const opened = (r: RecordedRequest | undefined): string => JSON.stringify(r?.messages.filter((m) => m.role === "system") ?? []);
  expect(opened(sent[5])).toContain(`Your own place to keep things is ${folderOf("Wren Hale")}`);
  expect(opened(sent[5])).not.toContain("Your own folder is");
  expect(opened(sent[0])).toContain("Your own folder is workspace/agents/author/");
  // The Files page lists RPH's general line among the shipped files, and the character's own wording of it beside.
  const shipped = await b.page<{ items: { path: string }[] }>("GET", "/api/v1/files-list?search=own-folder");
  expect(shipped.body.items.map((i) => i.path)).toEqual(expect.arrayContaining(["@shipped/.prompts/own-folder.md", "@shipped/.prompts/character/own-folder.md"]));
  // Each character's write is taken, in its own folder.
  expect(results(sent[3])[0]).toContain(bram());
  expect(results(sent[6])[0]).toContain(wren());
  // Her tools reach neither the notes, nor the shared workspace, nor another character's folder, and a search finds nothing there.
  const hers = results(sent[7]);
  expect(hers).toHaveLength(5);
  for (const refused of hers.slice(0, 3)) expect(refused).toContain("is outside the files you can see");
  // A refusal names the path it was asked; nothing else of what it holds. The finds name nothing of those folders.
  for (const said of hers) for (const word of ["NOTE-AUTHOR", "SHARED-MAP", "LEDGER-BRAM"]) expect(said).not.toContain(word);
  for (const said of hers.slice(3)) for (const word of ["shared/", folderOf("Bram Tull"), "persistent-workspace/harbour"]) expect(said).not.toContain(word);
  // Bram's agent reads, searches and sees nothing of hers: her folder, the turn's transcripts, and every other agent's saved reads are all out of its reach; its own per-agent saved reads (`queries/character-<own id>.`) stay reachable per `placesOf`.
  const kept = await b.turns.trace.kept({ user: USER, chat: CHAT, session: first.run.session, turn: first.turn.id });
  const charAgents = kept.filter((rec) => rec.event.kind === "agent_started" && rec.agent?.definition === "character").map((rec) => rec.agent!.id);
  expect(charAgents).toHaveLength(3);
  const [bramFirstId, wrenAgentId, bramSecondId] = charAgents as [string, string, string];
  const his = results(sent[10]);
  expect(his).toHaveLength(3);
  expect(his[0]).toContain("is outside the files you can see");
  for (const said of his) expect(said).not.toContain("The boat is late again");
  for (const word of [folderOf("Wren Hale"), "transcripts/", `queries/character-${wrenAgentId}.`, `queries/character-${bramFirstId}.`, "queries/author-"]) {
    expect(his[2]).not.toContain(word);
  }
  const bramGlobPaths = his[2]!.split("\n").filter(Boolean).map((line) => line.replace(/, about \d+ tokens$/, ""));
  expect(bramGlobPaths).toContain(bram());
  const bramOwnQuery = new RegExp(`^sessions/[^/]+/turns/[^/]+/queries/character-${bramSecondId}\\.`);
  for (const path of bramGlobPaths) {
    expect(path === bram() || bramOwnQuery.test(path)).toBe(true);
  }
  // Wren's own saved reads actually exist in the turn's `queries/` folder, confirming they were excluded rather than absent.
  const turnListing = await b.page<{ files: TreeFileEntry[] }>("GET", `/api/v1/files?chat=${CHAT}`);
  expect(turnListing.body.files.some((f) => f.path.includes(`/queries/character-${wrenAgentId}.`))).toBe(true);
  // The Author reads and writes her folder as it does the shared workspace (the owner's ruling): its read finds her diary, it leaves her
  // a letter there, and the listing names both.
  const authors = results(sent[12]);
  expect(authors).toHaveLength(3);
  expect(authors[0]).toContain("DIARY-WREN The boat is late again.");
  expect(authors[1]).not.toContain("is outside the files you can see");
  expect(authors[2]).toContain("diary.md");

  await play("normal", "I wait for the tide.");
  expect(results(sent[15])[0]).toContain("DIARY-WREN The boat is late again.");
  await play("swipe");
  expect(results(sent[19])[0]).toContain("DIARY-WREN The boat is late again.");

  // The player sees both folders on the Files page, each file as its character wrote it.
  const listing = await b.page<{ files: TreeFileEntry[] }>("GET", `/api/v1/files?chat=${CHAT}`);
  expect(listing.body.files.map((f) => f.path)).toEqual(expect.arrayContaining([wren(), bram()]));
  const diary = await b.page<TreeFileText>("GET", `/api/v1/files/${wren()}?chat=${CHAT}`);
  expect(diary.body.text).toBe("DIARY-WREN The boat is late again.");
  const letter = await b.page<TreeFileText>("GET", `/api/v1/files/${folderOf("Wren Hale")}letter.md?chat=${CHAT}`);
  expect(letter.body.text).toBe("LETTER-AUTHOR A letter under the door.");
}, 60_000);
