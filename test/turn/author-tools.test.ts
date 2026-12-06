// The Author's fixed list (plan 3.2.2.4 §2.1.1, as its workflows use it): the twenty-four tools its turns use most, the reply's three and the company's speaking among them, by name, the same on every call of a session; every other tool it reaches with `tool_search` and `tool_use`, `agent_message` among them, which no workflow has it call.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT, openTurnBed, type TurnBed, USER } from "./bed";

/** Plan 3.2.2.4 §2.1.1's list, by name: the reply's three stay declared by the lead's ruling, and `world_apply` and `story_record` with them, which `TURN.md` has the Author call in most turns; `cast_update` is declared because its family is out of the Author's search. */
const FIXED = [
  "window", "window_write", "workflow", "say", "listen", "skill_load", "todo", "tool_search", "tool_use", "delegate", "task", "write_reply", "reply_edit", "reply_release",
  "gap_check", "prompt", "file_write", "world_apply", "story_query", "story_record", "cast_query", "cast_update", "file_read", "perceive",
];

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

describe("the Author's tools", () => {
  test("the shipped Author carries exactly the twenty-four of its turns by name, and the same list when asked again", async () => {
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
    expect(held.find((t) => t.name === "dice_pool")).toEqual({ name: "dice_pool", family: "dice", from: "owner" });
    const after = await b.turns.harness.definitions.declared(scope, "author");
    expect(after.tools.map((t) => t.name)).toEqual(before.tools.map((t) => t.name));
  });
});
