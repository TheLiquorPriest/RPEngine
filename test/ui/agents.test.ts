// The Agents page: what a definition runs on in words, and a tool nobody registers marked. Its form's file is made by `src/shared/definition-file.ts`,
// whose own test holds it.

import { describe, expect, test } from "bun:test";
import type { ListedDefinition, RegisteredTool } from "rp-harness/contract";
import { runsWords, sortedAgents, toolStanding } from "../../src/ui/pages/agents";

describe("what a definition runs on", () => {
  const agent = (over: Partial<ListedDefinition> = {}): ListedDefinition => ({ name: "gm", description: "", path: "p", level: "shipped", replaces: [], off: false, tools: [], reads: [], given: [], runsOn: { connection: { id: "c1", name: "Flash" }, model: "deepseek-v4-flash", effort: "medium", sent: "medium" }, ...over });

  test("the connection, model and effort are said, and a definition with no connection says so; those in force come first", () => {
    expect(runsWords(agent())).toBe("Flash · deepseek-v4-flash · medium");
    expect(runsWords(agent({ runsOn: { connection: null, model: null, effort: null, sent: null } }))).toBe("no connection resolves");
    expect(sortedAgents([agent({ name: "b", off: true }), agent({ name: "c" }), agent({ name: "a" })]).map((a) => a.name)).toEqual(["a", "c", "b"]);
  });

  test("a tool nobody registers is marked, one the registry holds says its family and whose it is", () => {
    const registered: RegisteredTool[] = [{ name: "world_apply", family: "world", from: "rph" }];
    expect(toolStanding("archive_search", registered)).toMatchObject({ tool: null, text: "nobody registers it, so it is not offered" });
    expect(toolStanding("world_apply", registered).text).toBe("world, RPH's own");
  });
});
