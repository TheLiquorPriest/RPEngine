// The turn's folder (plan §5.3), played through the stand-in Lumiverse: at the start of every turn RPE
// writes what the Author is shown as files for the agents it delegates to, each laid out by its prompt
// part, and an agent cannot write them; the harness's prompt map writes its views of the prompt there,
// from the request RPE gives it. Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FileRead, Scope } from "rp-harness/contract";
import { KIT_AGENT } from "rp-harness/testing/kit";
import { TURN_FILES } from "../../src/turn/folder";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

/** The harness's views of the prompt in a turn's folder, as RPH's shipped `prompt-map` part names them. */
const PROMPT_VIEW = "assembled-preset-prompt.md";
const HISTORY_VIEW = "visible-chat-history.md";
/** The persona's and the character's views, which the harness writes alone (one writer of each). */
const PERSONA_VIEW = "persona.md";
const CHARACTER_VIEW = "character.md";
/** What the lead was told at its run's start, as sent: the harness's file of the turn's folder. */
const BRIEFING_FILE = "briefing.md";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed({ legacyAuthor: true, ...options });
  beds.push(b);
  return b;
}

const CARD = "Wren Hale keeps the Gannet Rock light. She is fifty, wiry, and trusts no barometer.";
const PERSONA = "Marlow is the relief keeper, new to the rock and afraid of heights.";

/** The preset as Lumiverse holds it: a block with no marker, the character's description and the persona's, each by Lumiverse's own marker. */
function presetWithCard(b: TurnBed): void {
  const blocks = [
    { id: "b-main", name: "Main", role: "system" as const, content: "You narrate a lighthouse on Gannet Rock, one scene at a time.", marker: null },
    { id: "b-card", name: "Wren's card", role: "system" as const, content: CARD, marker: "char_description" },
    { id: "b-persona", name: "Who you are", role: "system" as const, content: PERSONA, marker: "persona_description" },
  ];
  b.host.presets.set(PRESET, { id: PRESET, name: "Lamp", blocks: [...blocks.map(({ marker: _, ...block }) => block), { id: "b-history", name: "Chat History", role: "system", content: "", marker: "chat_history" }] });
  b.db.run("INSERT INTO presets (id, name, provider, prompt_order, user_id) VALUES (?, ?, ?, ?, ?)", PRESET, "Lamp", "custom", JSON.stringify(blocks), USER);
}

async function play(b: TurnBed, type: "normal" | "swipe", said?: string): Promise<string> {
  if (said !== undefined) b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type });
  expect(out.error).toBeNull();
  return out.generationId!;
}

/** The turn's scope and its folder's path in the agents' view. */
async function folderOf(b: TurnBed, turn: string): Promise<{ scope: Scope & { turn: string }; folder: string }> {
  const session = b.turns.runs.record(USER, turn)?.session ?? "";
  const scope = { user: USER, chat: CHAT, session, turn };
  return { scope, folder: (await b.turns.files.places(scope)).turn ?? "" };
}

async function text(b: TurnBed, scope: Scope, path: string): Promise<string> {
  const read: FileRead = await b.turns.files.read(scope, path);
  if (read.status !== "read") throw new Error(`${path} was not written: ${read.status}`);
  return read.text;
}

function inOrder(whole: string, parts: readonly string[]): void {
  const at = parts.map((p) => whole.indexOf(p));
  expect(at.every((i) => i >= 0)).toBe(true);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
}

describe("the turn's folder", () => {
  test("holds the prompt, the history it keeps, the persona and the character as it has them, the briefing and turn.json, none of which an agent may write", async () => {
    const b = await bed({ answers: [replying("The lamp turns."), replying("Wren points at the stairs.")], global: "history:\n  window: 2\n" });
    presetWithCard(b);
    await settledTurn(b, await play(b, "normal", "I climb the stairs."));
    const turn = await settledTurn(b, await play(b, "normal", "I ask where the oil is kept."));
    const { scope, folder } = await folderOf(b, turn.id);
    const messages = b.host.chats.get(CHAT)!.messages;
    const [greeting, said, reply, asked] = messages;

    // Every message the prompt held, in order, as the harness's map lays it out: the preset's blocks, then the history the window kept.
    const prompt = await text(b, scope, `${folder}${PROMPT_VIEW}`);
    inOrder(prompt, ["You narrate a lighthouse", CARD, PERSONA, "The lamp turns.", "I ask where the oil is kept."]);
    expect(prompt).not.toContain("I climb the stairs.");

    // The history the window left in, and no other message, by the chat's places and ids; the harness is given the stretch the window
    // left out, and its view says so.
    expect(b.requests[1]!.leftOut).toEqual([{ from: 0, to: 2, covered: false }]);
    const history = await text(b, scope, `${folder}${HISTORY_VIEW}`);
    inOrder(history, [`#2 (${reply!.id})`, "The lamp turns.", `#3 (${asked!.id})`, "I ask where the oil is kept."]);
    expect(history).toContain("Messages #0 to #1 of the chat are not in this prompt.");
    expect(history).not.toContain(greeting!.id);
    expect(history).not.toContain(said!.id);
    expect(history).not.toContain("I climb the stairs.");
    expect(history).not.toContain("You narrate a lighthouse");

    // The card and the persona, the harness's views of them alone, named by the kinds the door gives their blocks from Lumiverse's own markers.
    expect(await text(b, scope, `${folder}${CHARACTER_VIEW}`)).toContain(CARD);
    expect(await text(b, scope, `${folder}${PERSONA_VIEW}`)).toContain(PERSONA);
    expect(await text(b, scope, `${folder}${CHARACTER_VIEW}`)).not.toContain(PERSONA);

    // The briefing as the Author was told it at its run's start, which the harness writes as it was sent.
    const briefing = await text(b, scope, `${folder}${BRIEFING_FILE}`);
    expect(briefing).toContain("# Briefing for this turn");
    expect(briefing).toContain("- This turn: new, replying as Wren Hale.");
    // The world state as the store compiles it for the chat's world (the blank one, for a chat that names none), laid out by its own part: in the briefing, and on its own.
    const state = await text(b, scope, `${folder}${TURN_FILES.worldState}`);
    expect(state.trim()).not.toBe("");
    expect(briefing).toContain(`## World state\n\n${state.trimEnd()}\n`);
    expect(JSON.stringify(b.model.requests[1])).toContain(JSON.stringify(`## World state\n\n${state.trimEnd()}`).slice(1, -1));

    const data = JSON.parse(await text(b, scope, `${folder}${TURN_FILES.turn}`)) as { turn: string; kind: string; parent: string | null; files: string[]; prompt: { leftOut: unknown } };
    expect(data).toMatchObject({ turn: turn.id, kind: "new", parent: turn.parent, prompt: { leftOut: [{ from: 0, to: 2, covered: false }] } });
    expect(data.files).toEqual([`${folder}${TURN_FILES.worldState}`]);

    // Generated: an agent's write to any of them is refused, and changes nothing.
    for (const file of [PROMPT_VIEW, BRIEFING_FILE, TURN_FILES.turn]) {
      expect(await b.turns.files.write(scope, `${folder}${file}`, { op: "write", text: "overwritten\n" }, KIT_AGENT)).toMatchObject({ status: "refused", reason: "generated" });
    }
    expect(await text(b, scope, `${folder}${BRIEFING_FILE}`)).toBe(briefing);
  });

  test("records in turn.json the first message the prompt holds, past the messages he hid at the start of the history, where the window cut nothing", async () => {
    const b = await bed({ answers: [replying("The lamp turns."), replying("Wren points at the stairs.")] });
    await settledTurn(b, await play(b, "normal", "I climb the stairs."));
    const [greeting, said, reply] = b.host.chats.get(CHAT)!.messages;
    b.host.hideMessages(CHAT, [greeting!.id, said!.id], true);
    const turn = await settledTurn(b, await play(b, "normal", "I ask where the oil is kept."));
    const { scope, folder } = await folderOf(b, turn.id);
    const data = JSON.parse(await text(b, scope, `${folder}${TURN_FILES.turn}`)) as { prompt: { keptFrom: { id: string } | null } };
    expect(data.prompt.keptFrom?.id).toBe(reply!.id);
  });

  test("a swipe's folder holds each earlier attempt at the reply, with its intent record", async () => {
    const b = await bed({ answers: [replying("The lamp turns.", "Show the light first."), replying("Wren trims the wick.", "Show her hands."), replying("Wren hums at the brass.")] });
    const first = await settledTurn(b, await play(b, "normal", "I climb the stairs."));
    const second = await settledTurn(b, await play(b, "swipe"));
    const third = await settledTurn(b, await play(b, "swipe"));
    expect([second.message, third.message]).toEqual([first.message, first.message]);

    const { scope, folder } = await folderOf(b, third.id);
    expect(await text(b, scope, `${folder}${TURN_FILES.attempts}attempt-1.md`)).toBe(`# Attempt 1 (turn ${first.id})\n\n## Its intent record\n\nShow the light first.\n\n## Its reply\n\nThe lamp turns.\n`);
    expect(await text(b, scope, `${folder}${TURN_FILES.attempts}attempt-2.md`)).toContain("Show her hands.");
    expect(await text(b, scope, `${folder}${TURN_FILES.attempts}attempt-2.md`)).toContain("Wren trims the wick.");
    // A new turn has none.
    const firstFolder = await folderOf(b, first.id);
    expect(await b.turns.files.read(firstFolder.scope, `${firstFolder.folder}${TURN_FILES.attempts}attempt-1.md`)).toMatchObject({ status: "missing" });
  });

  test("the lore file holds the lore map, then each entry that activated for the prompt by its size and the file that holds its text, and no text", async () => {
    const b = await bed({ answers: [replying("Wren points down the stairs.")] });
    const content = "Whale oil is kept in the cellar under the lamp room, six barrels, the oldest nearest the door.";
    b.db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", "wb-keep", "Keeper's Book", USER);
    b.db.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment) VALUES (?, ?, ?, ?, ?, ?)", "wbe-oil", "wb-keep", "1", JSON.stringify(["oil"]), content, "The oil store");
    // Lumiverse activates an entry only from a book the chat reads: here the chat's own.
    b.db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: ["wb-keep"] }), CHAT);
    const turn = await settledTurn(b, await play(b, "normal", "I ask where the oil is kept."));

    const { scope, folder } = await folderOf(b, turn.id);
    const lore = await text(b, scope, `${folder}${TURN_FILES.lore}`);
    const id = /^- \[(e-\d+)\] The oil store, \d+ tokens \(by a key\) \(not indexed yet; keys: oil\)$/m.exec(lore)?.[1];
    expect(id).toBeDefined();
    const cache = `${(await b.turns.files.places(scope)).session}cache/`;
    inOrder(lore, ["# Lore map", "### In the prompt", `- [${id}] The oil store, `, "# The lore that activated for this prompt", `${cache}ACTIVATED-LORE.md`, `- [${id}] The oil store, from Keeper's Book, activated by keyword, `]);
    // The entry's text is in the session's cache, written once by RPH, in the file its line names; the turn's own file holds none of it (plan 3.2 §6.2).
    const file = new RegExp(`^- \\[${id}\\] The oil store, from Keeper's Book, activated by keyword, \\d+ tokens: (\\S+)$`, "m").exec(lore)?.[1] ?? "";
    expect(file.startsWith(cache)).toBe(true);
    expect(await text(b, scope, file)).toBe(content);
    expect(lore).not.toContain(content);
  });
});

describe("a chat's folders, whichever layout placed it", () => {
  test("a chat placed by an earlier layout, with no lasting workspace, has it from its next turn, and from a Files page read; nothing of its own moves, and a write into each folder lands", async () => {
    const b = await bed({ answers: [replying("The lamp turns."), replying("Wren points at the stairs.")] });
    await settledTurn(b, await play(b, "normal", "I climb the stairs."));
    const folders = b.turns.chats.folders(USER, CHAT)!;
    const chatDir = join(b.app.paths.files, "chats", folders.character, folders.chat);
    // As the layout before the lasting workspace left the chat: its folders and its notes, no workspace/.
    await rm(join(chatDir, "workspace"), { recursive: true });
    await mkdir(join(chatDir, "persistent-workspace", "notes"), { recursive: true });
    await writeFile(join(chatDir, "persistent-workspace", "notes", "tide.md"), "High water at dusk.\n");

    const turn = await settledTurn(b, await play(b, "normal", "I ask where the oil is kept."));
    expect([existsSync(join(chatDir, "workspace", "shared")), existsSync(join(chatDir, "workspace", "agents"))]).toEqual([true, true]);
    expect(await readFile(join(chatDir, "persistent-workspace", "notes", "tide.md"), "utf8")).toBe("High water at dusk.\n");

    // The Files page's read of the chat lays it too, should it have gone.
    await rm(join(chatDir, "workspace"), { recursive: true });
    const listed = await b.page<{ items: { name: string }[] }>("GET", `/api/v1/files-list?chat=${CHAT}`);
    expect(listed.status).toBe(200);
    expect(existsSync(join(chatDir, "workspace", "shared"))).toBe(true);

    // An agent's writes into the shared workspace, its own folder of it and the notes land, and read back.
    const { scope } = await folderOf(b, turn.id);
    for (const path of ["workspace/shared/chart.md", `workspace/agents/${KIT_AGENT.definition}/draft.md`, "persistent-workspace/notes/oil.md"]) {
      expect(await b.turns.files.write(scope, path, { op: "write", text: `Kept in ${path}.\n` }, KIT_AGENT)).toMatchObject({ status: "written" });
      expect(await text(b, scope, path)).toBe(`Kept in ${path}.\n`);
    }
  });
});
