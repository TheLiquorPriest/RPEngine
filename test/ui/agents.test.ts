// The Agents page: a definition's file made again from the form (fields set, added or taken out, the rest of the header and the comments left as they
// were, a field over several lines left alone), what a definition runs on and where each comes from in words, the writes of the table and of a
// profile, and a tool nobody registers marked.

import { describe, expect, test } from "bun:test";
import type { ListedDefinition, RegisteredTool } from "rp-harness/contract";
import { sortedAgents, toolStanding } from "../../src/ui/pages/agents";
import { chosenWrites, fieldWords, removeWrites, renameWrites, sourceWords } from "../../src/ui/pages/agents/profiles";
import type { SettingView } from "../../src/shared/api";
import { listLine, rewrite, splitFile } from "../../src/shared/definition-file";

const FILE = `---\nname: gm\ndescription: Runs the world.\nmodel: default\n# the effort\neffort: medium\ntools: [world_apply, archive_search]\nreads:\n  - ALL-AGENTS\n---\nYou run the world.\n`;

describe("a definition's file made again", () => {
  test("a field set is changed on its own line, a new one added, one taken out; the comment, the other lines and the text stay", () => {
    const made = rewrite(FILE, { model: "Flash", effort: null, tools: listLine(["world_apply"]), given: listLine(["world:scene"]) });
    expect(made.text).toBe(`---\nname: gm\ndescription: Runs the world.\nmodel: Flash\n# the effort\ntools: [world_apply]\nreads:\n  - ALL-AGENTS\ngiven: [world:scene]\n---\nYou run the world.\n`);
    expect(made.kept).toEqual([]);
  });

  test("a field written over several lines is left as it is and named, and the text is replaced where the page edited it", () => {
    const made = rewrite(FILE, { reads: listLine(["TURN"]) }, "You run it all.\n");
    expect(made.kept).toEqual(["reads"]);
    expect(splitFile(made.text).body).toBe("You run it all.\n");
    expect(made.text).toContain("  - ALL-AGENTS");
  });
});

describe("what a definition runs on", () => {
  const agent = (over: Partial<ListedDefinition> = {}): ListedDefinition => ({ name: "gm", description: "", path: "p", level: "shipped", replaces: [], off: false, tools: [], reads: [], given: [], runsOn: { connection: { id: "c1", name: "Flash" }, model: "deepseek-v4-flash", effort: "medium", sent: "medium", from: { connection: { by: "setting" }, model: { by: "connection" }, effort: { by: "definition" } }, profile: null }, ...over });

  test("the connection, model and effort are said with where each comes from, and a definition with no connection says so; those in force come first", () => {
    expect(["connection", "model", "effort"].map((f) => fieldWords(agent(), f as "connection"))).toEqual(["Flash", "deepseek-v4-flash", "medium"]);
    expect(fieldWords(agent({ runsOn: { ...agent().runsOn, effort: "max", sent: "high" } }), "effort")).toBe("max (sent high)");
    expect(fieldWords(agent({ runsOn: { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null } }), "connection")).toBe("none resolves");
    expect(sourceWords({ by: "setting" }, "chat")).toBe("its own setting, for this chat");
    expect(sourceWords({ by: "profile", profile: "quick", selector: "*" }, null)).toBe("the profile quick, every agent's row");
    expect(sortedAgents([agent({ name: "b", off: true }), agent({ name: "c" }), agent({ name: "a" })]).map((a) => a.name)).toEqual(["a", "c", "b"]);
  });

  test("three agents chosen and one press set nine keys; a field left as it is writes nothing, and back takes each away", () => {
    const set = chosenWrites(["a", "b", "c"], { connection: { do: "set", value: "Flash" }, model: { do: "none" }, effort: { do: "set", value: "low" } });
    expect(set.length).toBe(9);
    expect(set.slice(0, 3)).toEqual([{ key: "agents.a.connection", value: "Flash" }, { key: "agents.a.model", value: null }, { key: "agents.a.effort", value: "low" }]);
    expect(chosenWrites(["a"], { connection: { do: "leave" }, model: { do: "leave" }, effort: { do: "back" } })).toEqual([{ key: "agents.a.effort", value: null, remove: true }]);
  });

  test("a profile renamed moves every level that names it; removed, every level that names it is taken back on the same press", () => {
    const profileSet = { key: "profile", set: [{ level: "global", file: "g", value: "quick" }, { level: "chat", file: "c", value: "quick" }] } as unknown as SettingView;
    const rows = new Map([["*", { effort: "low" }]]);
    expect(renameWrites([profileSet], rows, "quick", "brisk")).toEqual([
      { level: "global", writes: [{ key: "profiles.brisk.*.effort", value: "low" }, { key: "profiles.quick.*.effort", value: null, remove: true }, { key: "profile", value: "brisk" }] },
      { level: "chat", writes: [{ key: "profile", value: "brisk" }] },
    ]);
    expect(removeWrites([profileSet], rows, "quick").map((at) => at.writes.at(-1))).toEqual([{ key: "profile", value: null, remove: true }, { key: "profile", value: null, remove: true }]);
  });

  test("a tool nobody registers is marked, one the registry holds says its family and whose it is", () => {
    const registered: RegisteredTool[] = [{ name: "world_apply", family: "world", from: "rph" }];
    expect(toolStanding("archive_search", registered)).toMatchObject({ tool: null, text: "nobody registers it, so it is not offered" });
    expect(toolStanding("world_apply", registered).text).toBe("world, RPH's own");
  });
});
