// The Author's fixed list (plan 3.2.2.2 §2.0, `agent_message` added by the owner's leave): the twenty-three tools its turns use most, the reply's three among them, by name, the same on every call of a session; every other tool it reaches with `tool_search` and `tool_use`.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT, openTurnBed, type TurnBed, USER } from "./bed";

/** Plan 3.2.2.2 §2.0's list, by name, with `agent_message`: the reply's three stay declared by the lead's ruling. */
const FIXED = [
  "window", "workflow", "skill_load", "todo", "tool_search", "tool_use", "delegate", "task", "agent_message", "write_reply", "reply_edit", "reply_release",
  "gap_check", "prompt", "lore_read", "file_write", "world_query", "world_apply", "story_query", "story_record", "cast_query", "cast_update", "perceive",
];

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

describe("the Author's tools", () => {
  test("the shipped Author carries exactly the twenty-three of its turns by name, and the same list when asked again", async () => {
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
