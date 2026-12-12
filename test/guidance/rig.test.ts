// What the shipped definitions do in a turn, played through the composed application on the stand-in
// Lumiverse and the scripted model: the Author starts on the effort its definition names; the indexer,
// which holds tools, is given the improvising rule in its first request; a GM's search finds no tool
// of the reply, cast, or Assistant families; `write_reply` hands the prose to the writer the Author's
// definition names; the Author starts under 60,000 tokens and every head under 50,000; and a whole-file
// Author given the briefing sees `pictures_not_taken` from `notices.md`. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TraceRecord } from "rp-harness/contract";
import type { RecordedRequest } from "rp-harness/testing/rig";
import type { AgentsHandedReply, Handed, TurnReply } from "../../src/shared/api";
import { harnessSettings } from "../../src/app/setting-list";
import { REPLY_TOOLS, toolMark } from "../../src/shared/tool-mark";
import { wholeFilesKvKey } from "../../src/shared/state-view";
import { NO_SESSION } from "../../src/turn";
import { detectWholeFiles, wholeFileSignature } from "../../src/turn/whole-files";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { shippedTexts } from "./set";

const SHIPPED = shippedTexts();

let bed: TurnBed | null = null;
afterEach(async () => {
  await bed?.close();
  bed = null;
});

/** Every text a request holds, its messages' in order, from the message `from` counted as `slice` counts. */
function textsOf(r: RecordedRequest | undefined, from = 0): string {
  return (r?.messages.slice(from) ?? []).flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])))).join("\n");
}

/** The player says something and asks for a reply; gives the turn's id once it is settled. */
async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

/** What each agent of a turn was started with, by its definition: the records of `agent_started`. */
async function started(b: TurnBed, turn: string): Promise<Record<string, { effort?: string; model: string }>> {
  const detail = await b.page<TurnReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn}`);
  const out: Record<string, { effort?: string; model: string }> = {};
  for (const record of detail.body.trace as TraceRecord[]) if (record.event.kind === "agent_started") out[record.event.definition] = { model: record.event.model, ...(record.event.effort !== undefined ? { effort: record.event.effort } : {}) };
  return out;
}

test("the Author starts on the effort its definition names", async () => {
  const b = (bed = await openTurnBed({ answers: [replying("Wren looks up.")] }));
  const turn = await play(b, "I wave.");
  expect((await started(b, turn)).author).toMatchObject({ effort: "max" });
});

test("the indexer, which holds tools, is given the improvising rule and the file for every agent in its first request", async () => {
  const b = (bed = await openTurnBed({
    answers: [
      { pieces: [{ text: "<intent>Have the lore indexed.</intent>" }, { call: "delegate", args: { agent: "indexer", brief: "Index the batch you are given." } }] },
      { pieces: [{ text: "Nothing to index." }] },
      replying("Wren looks up."),
    ],
  }));
  await play(b, "I wave.");
  const indexer = textsOf(b.model.requests[1]);
  expect(indexer).toContain("# Improvising");
  expect(indexer).toContain("Look first, every time.");
  expect(indexer).toContain("## Say where things come from");
});

test("a GM's search finds no tool of the reply, cast, or Assistant families", async () => {
  const b = (bed = await openTurnBed({
    answers: [
      { pieces: [{ text: "<intent>Ask the GM what a search finds.</intent>" }, { call: "delegate", args: { agent: "gm", brief: "Search for tools." } }] },
      { pieces: [{ call: "tool_search", args: { words: "write_reply reply_release reply_edit cast_update settings_set" } }] },
      { pieces: [{ text: "Searched." }] },
      replying("Wren looks up."),
    ],
  }));
  await play(b, "I wave.");
  // Each tool a search finds is a line that begins with its name and its family.
  const found = [...textsOf(b.model.requests[2], -1).matchAll(/^(\w+) \(/gm)].map((m) => m[1]);
  for (const name of ["write_reply", "reply_edit", "reply_release", "cast_update", "settings_set"]) expect(found).not.toContain(name);
});

test("`write_reply` hands the prose to the writer the Author's definition names", async () => {
  const b = (bed = await openTurnBed({
    answers: [
      { pieces: [{ text: "<intent>The narrator writes this one.</intent>" }, { call: "write_reply", args: { brief: "Wren looks up from the lamp.", live: true } }] },
      { pieces: [{ text: "Wren looks up from the lamp." }] },
      { pieces: [{ text: "Done." }] },
    ],
  }));
  const turn = await play(b, "I wave.");
  expect(Object.keys(await started(b, turn))).toEqual(["author", "narrator"]);
  const narrator = b.model.requests[1];
  expect(textsOf(narrator)).toContain("Wren looks up from the lamp.");
  expect(narrator?.messages.at(-1)).toMatchObject({ role: "user" });
});

/** The mark's default as the registry lists it. */
const MARK = harnessSettings().find((s) => s.key === "tools.fixedTokens")?.default;

const HEADS = new Set(["co-writer", "gm", "director", "narrator", "keeper", "clerk"]);

test("the Author is handed under 60,000 tokens and every head under 50,000, and every definition's held count matches the Agents page's rule", async () => {
  const b = (bed = await openTurnBed({ answers: [] }));
  const all = await b.page<AgentsHandedReply>("GET", `/api/v1/agents/handed?chat=${CHAT}`);
  expect(typeof MARK).toBe("number");
  expect(all.body.most).toBe(MARK as number);
  for (const row of all.body.agents) {
    const one = await b.page<Handed>("GET", `/api/v1/agents/${row.agent}/handed?chat=${CHAT}`);
    const mark = toolMark(one.body.tools.list, one.body.tools.tokens);
    expect(row.held).toBe(mark.held);
    if (row.agent === "author") {
      expect(mark.left.names.sort()).toEqual([...REPLY_TOOLS].sort());
      expect(one.body.total).toBeLessThan(60_000);
    }
    if (HEADS.has(row.agent)) {
      expect(one.body.total).toBeLessThan(50_000);
    }
  }
  // Twenty-one definitions, each read whole through the page: more than the default five seconds under load.
}, 30_000);

test("the standing Author's start lays out # This turn with the reply contract in both the opening block and turn:start and names the turn's folder", async () => {
  const b = (bed = await openTurnBed({ answers: [replying("Wren looks up.")] }));
  await play(b, "I wave.");
  const first = textsOf(b.model.requests[0]);
  expect(first).toContain("# This turn");
  expect(first).toContain("## How the reply is marked");
  expect(first.split("# The reply contract").length - 1).toBe(2);
  expect(first).toContain("This turn's folder: sessions/");
});

/** Installs a legacy whole-file Author (`given: [briefing]`, pre-accepted) so the briefing's `pictures_not_taken` path is exercised. */
async function installBriefingAuthor(b: TurnBed): Promise<void> {
  await mkdir(join(b.app.paths.files, ".agents"), { recursive: true });
  await writeFile(
    join(b.app.paths.files, ".agents", "author.md"),
    "---\ndescription: Legacy briefing Author for picture notice test.\nmodel: default\neffort: max\ntier: top\nlane: none\ntools: [window, write_reply, reply_release]\nreads: [ALL-AGENTS]\ngiven: [briefing]\n---\nYou are the Author.\n",
    "utf8",
  );
  const defs = await b.turns.harness.definitions.list({ user: USER, chat: CHAT, session: NO_SESSION });
  const items = detectWholeFiles(defs);
  if (items.length > 0) {
    await b.app.writes.run((db) => {
      db.run("INSERT OR REPLACE INTO kv (user, key, value) VALUES (?, ?, ?)", [
        USER,
        wholeFilesKvKey("accepted", CHAT),
        JSON.stringify({ signature: wholeFileSignature(items), choice: "play_as_is", at: Date.now() }),
      ]);
    }, "accepting test whole-file author");
  }
}

/** The turn of a bed, played with a picture added to the player's last message, which the stand-in's model does not take; the Author's first request, as text. */
async function picturedFirst(b: TurnBed): Promise<string> {
  await installBriefingAuthor(b);
  const lane = b.turns.lane;
  const lanePlay = lane.play.bind(lane);
  lane.play = (turn, out, signal) => {
    const last = turn.prompt.findLastIndex((m) => m.role === "user");
    const prompt = turn.prompt.map((m, i) => (i !== last ? m : { ...m, content: [...(typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content), { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] }));
    return lanePlay({ ...turn, prompt }, out, signal);
  };
  await play(b, "I hold up the sketch.");
  return textsOf(b.model.requests[0]);
}

test("a picture the Author's model takes none of is told in the notices file's words, shown with its message's place; with that line deleted nothing is told and nothing else changes", async () => {
  const told = (bed = await openTurnBed({ answers: [replying("The gull circles.")] }));
  const first = await picturedFirst(told);
  expect(first).toMatch(/## Not given to you\n\nPictures in the prompt were left out: 1, in messages \d+, counting the prompt's first message as 0\. Your model is not known to take pictures\./);
  await told.close();

  const own = (bed = await openTurnBed({ answers: [replying("The gull circles.")] }));
  const notices = SHIPPED.get(".prompts/notices.md") ?? "";
  await mkdir(join(own.app.paths.files, ".prompts"), { recursive: true });
  await writeFile(join(own.app.paths.files, ".prompts", "notices.md"), notices.replace(/^pictures_not_taken: .*\n/m, ""), "utf8");
  const without = await picturedFirst(own);
  expect(without).not.toContain("Not given to you");
  expect(without).not.toContain("were left out");
  // Nothing else changed: the two requests are alike but for the section the line gave, and the ids each run makes for itself.
  const alike = (text: string): string => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID").replace(/turn-1-[0-9a-f]{8}/g, "TURN");
  expect(alike(first.replace(/\n*## Not given to you\n\n[^\n]*\n/, "\n"))).toBe(alike(without));
});
