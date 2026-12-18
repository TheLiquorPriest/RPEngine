// The Author's fixed list (plan 3.2.2.4 §2.1.1, as its workflows use it): the twenty-four tools its turns use most, the reply's three and the company's speaking among them, by name, the same on every call of a session; every other tool it reaches with `tool_search` and `tool_use`, `agent_message` among them, which no workflow has it call.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT, openTurnBed, type TurnBed, USER } from "./bed";

/** Patch 4.01 `guidance/.agents/author/tools.yml` held list: session machinery plus executive, reply, direction and core story/cast tools. */
const FIXED = [
  "window", "window_write", "say", "listen", "task", "delegate", "tool_search", "tool_use", "skill_load", "todo", "file_read", "file_write", "file_find",
  "workflow", "write_reply", "reply_edit", "reply_release", "session", "gap_check", "story_query", "story_record", "cast_query",
];

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

describe("the Author's tools", () => {
  test("the shipped Author carries its twenty-two held tools by name, and the same list when asked again", async () => {
    const b = await openTurnBed({ answers: [] });
    beds.push(b);
    const scope = { user: USER, chat: CHAT, session: "s-author" };
    const first = await b.turns.harness.definitions.declared(scope, "author");
    expect(first.tools.map((t) => t.name).sort()).toEqual([...FIXED].sort());
    const again = await b.turns.harness.definitions.declared(scope, "author");
    expect(again.tools).toEqual(first.tools);
  });
});

describe("his own tools", () => {
  test("a command tool of his is held among the registry's tools as his own, outside the Author's fixed list, which stays as it was", async () => {
    const b = await openTurnBed({ answers: [] });
    beds.push(b);
    const scope = { user: USER, chat: CHAT, session: "s-author" };
    const before = await b.turns.harness.definitions.declared(scope, "author");
    mkdirSync(join(b.app.paths.files, ".tools"), { recursive: true });
    writeFileSync(join(b.app.paths.files, ".tools", "dice_pool.json"), JSON.stringify({ family: "dice", description: "Rolls a pool of dice for a tabletop game", takes: { type: "object", properties: { sides: { type: "number" } } }, command: "dice --sides {{sides}}" }));
    const held = await b.turns.harness.definitions.tools(scope);
    expect(held.find((t) => t.name === "dice_pool")).toMatchObject({ name: "dice_pool", family: "dice", from: "owner" });
    const after = await b.turns.harness.definitions.declared(scope, "author");
    expect(after.tools.map((t) => t.name)).toEqual(before.tools.map((t) => t.name));
  });
});
