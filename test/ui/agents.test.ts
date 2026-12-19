// The Agents page (`4.01-tasks.md` §4.64, §5.5): what a definition runs on and where each comes
// from in words, the writes of the table and of a profile, a tool nobody registers marked; the table
// grouped by tier and by the agent's lane; the scenario-aware six-part inspector with exact state
// words, twelve right names, shadowed keys, tool/right disagreements, and runs that fell to general
// keys; words editor ordering ("Add your own words" before "Replace ours"); before-first-turn summary;
// and what an agent is handed, part by part. Every definition, tool and name is invented.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { openPage, PageEvent } from "./kept/dom";
import type { AgentShown as ListedDefinition, RegisteredTool } from "../../src/shared/api";
import type { AgentDetailReply, Handed } from "../../src/shared/api";
import { CarryReport, beforeFirstTurnRows, BeforeFirstTurnSummary, sortedAgents, toolStanding } from "../../src/ui/pages/agents";
import { ADD_OWN_WORDS_HINT, ADD_OWN_WORDS_TITLE, AgentWordsView, parseSingleKeyValue, REPLACE_OURS_HINT, REPLACE_OURS_TITLE } from "../../src/ui/pages/agents/form";
import { HandedView, type HandedViewProps, levelOfPath, reachedFamilies, toolPlaces } from "../../src/ui/pages/agents/handed";
import { AgentInspectorView, FAMILY_STATE_WORDS, generalRunWords, LAID_STATE_WORDS, RIGHT_LABELS, RIGHT_STATE_WORDS, SKILL_STATE_WORDS, TOOL_STATE_WORDS } from "../../src/ui/pages/agents/inspector";
import { chosenWrites, fieldWords, levelsWords, profileNameProblem, sourceWords } from "../../src/ui/pages/agents/profiles";
import { agentGroups, AgentsTable } from "../../src/ui/pages/agents/table";
import { SettingName } from "../../src/ui/pages/settings/names";
import { elements, expand, press, type Stand, textOf } from "./vnodes";

describe("what a definition runs on", () => {
  const agent = (over: Partial<ListedDefinition> = {}): ListedDefinition => ({ name: "gm", description: "", path: "p", level: "shipped", replaces: [], off: false, tools: [], reads: [], given: [], outOfReach: [], runsOn: { connection: { id: "c1", name: "Flash" }, model: "deepseek-v4-flash", effort: "medium", sent: "medium", from: { connection: { by: "setting" }, model: { by: "connection" }, effort: { by: "definition" } }, profile: null }, ...over });

  test("the connection, model and effort are said with where each comes from, and a definition with no connection says so; those in force come first", () => {
    expect(["connection", "model", "effort"].map((f) => fieldWords(agent(), f as "connection"))).toEqual(["Flash", "deepseek-v4-flash", "medium"]);
    expect(fieldWords(agent({ runsOn: { ...agent().runsOn, effort: "max", sent: "high" } }), "effort")).toBe("max (sent high, the highest its model is known to take)");
    expect(fieldWords(agent({ runsOn: { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null } }), "connection")).toBe("none resolves");
    expect(sourceWords({ by: "setting" }, "chat")).toBe("its own setting, for this chat");
    expect(sourceWords({ by: "profile", profile: "quick", selector: "*" }, null)).toBe("the profile quick, every agent's row");
    expect(sourceWords({ by: "key", ours: false, source: { key: "effort", path: "@global/.agents/gm/config.yml", level: "global" } }, null)).toBe("from @global/.agents/gm/config.yml, global");
    expect(sortedAgents([agent({ name: "b", off: true }), agent({ name: "c" }), agent({ name: "a" })]).map((a) => a.name)).toEqual(["a", "c", "b"]);
  });

  test("an effort a model has no level for says the level it is sent and why: low on a model listed only at high and max is sent high, not lowered", () => {
    expect(fieldWords(agent({ runsOn: { ...agent().runsOn, model: "deepseek-v4-pro", effort: "low", sent: "high", from: { ...agent().runsOn.from, model: { by: "setting" } } } }), "effort")).toBe("low (sent high, the lowest its model takes)");
    expect(fieldWords(agent({ runsOn: { ...agent().runsOn, effort: "low", sent: "off" } }), "effort")).toBe("low (sent off: its model does not think)");
    expect(fieldWords(agent({ runsOn: { ...agent().runsOn, effort: "low", sent: "low" } }), "effort")).toBe("low");
  });

  test("three agents chosen and one press set nine keys; a field left as it is writes nothing, and back takes each away", () => {
    const set = chosenWrites(["a", "b", "c"], { connection: { do: "set", value: "Flash" }, model: { do: "none" }, effort: { do: "set", value: "low" } });
    expect(set.length).toBe(9);
    expect(set.slice(0, 3)).toEqual([{ key: "agents.a.connection", value: "Flash" }, { key: "agents.a.model", value: null }, { key: "agents.a.effort", value: "low" }]);
    expect(chosenWrites(["a"], { connection: { do: "leave" }, model: { do: "leave" }, effort: { do: "back" } })).toEqual([{ key: "agents.a.effort", value: null, remove: true }]);
  });

  test("a profile's name with a dot is refused in plain words; the levels moved are counted and named", () => {
    expect(profileNameProblem("quick.2", new Set())).toBe("A profile's name can't hold a dot: leave the dot out.");
    expect(profileNameProblem("quick", new Set(["quick"]))).toContain("is there already");
    expect(levelsWords([{ where: "every chat" }, { where: "the chat The quay" }])).toBe("2 levels: every chat, the chat The quay");
  });

  test("a tool nobody registers is marked, one the registry holds says its family and whose it is", () => {
    const registered: RegisteredTool[] = [{ name: "world_apply", family: "world", from: "rph" }];
    expect(toolStanding("archive_search", registered)).toMatchObject({ tool: null, text: "nobody registers it, so it is not offered" });
    expect(toolStanding("world_apply", registered).text).toBe("world, RPH's own");
  });
});

const listed = (name: string, over: Partial<ListedDefinition> = {}): ListedDefinition => ({ name, description: "", path: `@shipped/.agents/${name}/agent.yml`, level: "shipped", replaces: [], off: false, tools: [], reads: [], given: [], outOfReach: [], runsOn: { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null }, ...over });

describe("the table by tier and lane", () => {
  test("tiers in the design's order with their headings, an unnamed one last; within a tier, lanes in their order; agents keep theirs", () => {
    const groups = agentGroups([
      listed("plain"),
      listed("tally", { tier: "none", lane: "build" }),
      listed("warden", { tier: "head", lane: "record" }),
      listed("bard", { tier: "head", lane: "reply" }),
      listed("arbiter", { tier: "head", lane: "gm" }),
      listed("chief", { tier: "top", lane: "none" }),
      listed("scribe", { tier: "staff", lane: "record" }),
      listed("clerk", { tier: "staff", lane: "record" }),
      listed("odd", { tier: "guild" }),
    ]);
    expect(groups.map((g) => g.words)).toEqual(["Top", "Heads", "Staff", "Outside the company", "The tier guild", "No tier in its header"]);
    expect(groups[1]?.lanes.map((l) => [l.words, l.agents.map((a) => a.name)])).toEqual([
      ["The agent's lane: gm", ["arbiter"]],
      ["The agent's lane: record", ["warden"]],
      ["The agent's lane: reply", ["bard"]],
    ]);
    expect(groups[2]?.agents.map((a) => a.name)).toEqual(["scribe", "clerk"]);
    expect(groups[0]?.lanes[0]?.words).toBe("No lane");
    expect(groups[4]?.lanes[0]?.words).toBe("No lane in its header");
  });
});

describe("the scenario-aware six-part inspector, words editor, and before-first-turn summary", () => {
  const makeDetail = (scenario: "general" | "table"): AgentDetailReply => ({
    chat: "chat-quay",
    agent: listed("arbiter", {
      standing: true,
      effort: scenario === "table" ? "high" : "medium",
      sources: [
        { key: "description", path: "@shipped/.agents/arbiter/agent.yml", level: "shipped", value: "Rules on what is attempted." },
        { key: "standing", path: "@shipped/.agents/arbiter/agent.yml", level: "shipped", value: true },
        scenario === "table"
          ? { key: "for.table.effort", path: "@global/.agents/arbiter/config.yml", level: "global", value: "high" }
          : { key: "effort", path: "@shipped/.agents/arbiter/config.yml", level: "shipped", value: "medium" },
        scenario === "table"
          ? { key: "for.table.tools.say", path: "@global/.agents/arbiter/tools.yml", level: "global", value: "held" }
          : { key: "tools.world_apply", path: "@shipped/.agents/arbiter/tools.yml", level: "shipped", value: "held" },
        { key: "tools.story_record", path: "@global/.agents/arbiter/tools.yml", level: "global", value: "off" },
        { key: "families.definitions", path: "@shipped/.agents/_all/tools.yml", level: "shipped", value: "out" },
        { key: "skills.tides", path: "@chat/agents/arbiter/skills.yml", level: "chat", value: "always" },
        { key: "skills.verse", path: "@shipped/.agents/arbiter/skills.yml", level: "shipped", value: "when" },
        { key: "speak.@gm", path: "@shipped/.agents/arbiter/permissions.yml", level: "shipped", value: "yes" },
        { key: "records.world", path: "@shipped/.agents/arbiter/permissions.yml", level: "shipped", value: "no" },
        { key: "records.story", path: "@global/.agents/arbiter/permissions.yml", level: "global", value: "yes" },
        { key: "records.cast", path: "@shipped/.agents/arbiter/permissions.yml", level: "shipped", value: "own" },
        { key: "sessions.read", path: "@shipped/.agents/arbiter/permissions.yml", level: "shipped", value: "own-table" },
        { key: "reply.mend", path: "@shipped/.agents/arbiter/permissions.yml", level: "shipped", value: "lent" },
        { key: 'given."story:brief"', path: "@shipped/.agents/arbiter/context.yml", level: "shipped", value: "first-at-hand" },
      ],
    }),
    scenario: scenario === "table" ? { for: "table" } : {},
    scenarios: [
      { id: "", label: "General" },
      { id: "for.table", label: "For table", for: "table" },
    ],
    files: [
      { name: "agent.yml", folder: "arbiter", path: "@shipped/.agents/arbiter/agent.yml", level: "shipped", kind: "yaml", shared: false },
      { name: "config.yml", folder: "arbiter", path: "@global/.agents/arbiter/config.yml", level: "global", kind: "yaml", shared: false },
    ],
    shadowed: [{ file: "config", key: "effort", scenarios: ["for.table"] }],
    disagreements: [
      { tool: "world_apply", right: "records.world", kind: "held-closed", message: "Held, and its right is closed" },
      { tool: "story_record", right: "records.story", kind: "open-off", message: "Its right is open, and it is off" },
    ],
    generalRuns: [{ agent: "arbiter", ways: ["job"], purpose: "offscreen", missingWays: ["job"], missingPurpose: "offscreen", at: 1000 }],
    ownWords: [],
    shippedParts: [
      { name: "identity", path: "@shipped/.agents/arbiter/identity.md", level: "shipped", replaced: false },
      { name: "system-prompt", path: "@shipped/.agents/arbiter/system-prompt.md", level: "shipped", replaced: false },
    ],
  });

  test("shows all six parts, exact state words, twelve right names, shadowed keys, disagreements, general runs, and two different resolved lists for two scenarios", () => {
    expect(TOOL_STATE_WORDS).toEqual({ held: "held", reach: "within reach", off: "off" });
    expect(FAMILY_STATE_WORDS).toEqual({ reach: "within reach", out: "out of reach" });
    expect(SKILL_STATE_WORDS).toEqual({ off: "off", listed: "listed", brief: "in brief", always: "whole", when: "loaded when asked for" });
    expect(LAID_STATE_WORDS).toEqual({ on: "on", off: "off", first: "at its first piece", "at-hand": "at hand", "first-at-hand": "at hand at its first piece" });
    expect(RIGHT_LABELS.filter(({ values }) => values.includes("merge")).map(({ key }) => key)).toEqual(["records.world"]);
    expect(RIGHT_STATE_WORDS.merge).toBe("merge only");
    expect(RIGHT_STATE_WORDS.own).toBe("its own person's");
    expect(RIGHT_STATE_WORDS.perceive).toBe("what reached a person");
    expect(RIGHT_STATE_WORDS["own-table"]).toBe("its own table");
    expect(RIGHT_LABELS.map((r) => r.label)).toEqual([
      "Whom it may speak to",
      "Whom it may start",
      "Shared windows",
      "Mending the reply",
      "Releasing the reply",
      "Reading another session's work",
      "Pausing another session",
      "Stopping another session",
      "Tidying another session",
      "Writing the world's record",
      "Writing the story's record",
      "Writing a person's record",
    ]);
    expect(generalRunWords({ ways: ["job"], purpose: "offscreen" })).toBe("job, for offscreen");

    const page = openPage();
    try {
      const container = page.document.createElement("div");
      render(
        h(AgentInspectorView, {
          chat: "chat-quay",
          detail: makeDetail("general"),
          scenarioId: "",
          onScenario: () => undefined,
          onWriteKey: async () => undefined,
          onFile: () => undefined,
        }),
        container as unknown as Element,
      );
      const generalText = container.textContent ?? "";
      for (const heading of ["What it is", "What it runs on", "Tools", "Skills", "Rights", "What is laid before it", "Runs that fell to general keys"]) {
        expect(generalText).toContain(heading);
      }
      expect(generalText).toContain("from shipped");
      expect(generalText).toContain("from @shipped/.agents/arbiter/config.yml, shipped");
      expect(generalText).toContain("Does not reach: for.table.");
      expect(generalText).toContain("Held, and its right is closed");
      expect(generalText).toContain("Its right is open, and it is off");
      expect(generalText).toContain("job, for offscreen");
      expect(generalText).toContain("whole");
      expect(generalText).toContain("loaded when asked for");
      expect(generalText).toContain("its own person's");
      expect(generalText).toContain("its own table");
      expect(generalText).toContain("at hand at its first piece");
      expect(generalText).toContain("out of reach");
      expect(generalText).toContain("tools.world_apply");

      // Second scenario (`for.table`) shows a different resolved list with the file and level each line comes from.
      render(
        h(AgentInspectorView, {
          chat: "chat-quay",
          detail: makeDetail("table"),
          scenarioId: "for.table",
          onScenario: () => undefined,
          onWriteKey: async () => undefined,
          onFile: () => undefined,
        }),
        container as unknown as Element,
      );
      const tableText = container.textContent ?? "";
      expect(tableText).toContain("effort: high");
      expect(tableText).toContain("from @global/.agents/arbiter/config.yml, global");
      expect(tableText).toContain("tools.say: held");
      expect(tableText).toContain("from @global/.agents/arbiter/tools.yml, global");
      expect(tableText).not.toContain("tools.world_apply");
    } finally {
      page.close();
    }
  });

  test("for an agent's words, offers Add your own words BEFORE Replace ours with exact §5.5 hints", () => {
    const tree = expand(
      h(AgentWordsView, {
        chat: "chat-quay",
        agent: listed("arbiter"),
        detail: makeDetail("general"),
        ownText: "",
        onOwnText: () => undefined,
        ownLevel: "chat",
        onOwnLevel: () => undefined,
        onSaveOwn: () => undefined,
        replacePart: "identity",
        onReplacePart: () => undefined,
        replaceText: "",
        onReplaceText: () => undefined,
        replaceLevel: "chat",
        onReplaceLevel: () => undefined,
        onLoadReplacePart: () => undefined,
        onSaveReplace: () => undefined,
        busy: null,
      }),
    );
    const text = textOf(tree);
    const ownIdx = text.indexOf(ADD_OWN_WORDS_TITLE);
    const replaceIdx = text.indexOf(REPLACE_OURS_TITLE);
    expect(ownIdx).toBeGreaterThanOrEqual(0);
    expect(replaceIdx).toBeGreaterThan(ownIdx);
    expect(text).toContain(ADD_OWN_WORDS_HINT);
    expect(text).toContain(REPLACE_OURS_HINT);
    expect(parseSingleKeyValue("true")).toBe(true);
    expect(parseSingleKeyValue("42")).toBe(42);
    expect(parseSingleKeyValue("~")).toBeNull();
    expect(parseSingleKeyValue("high")).toBe("high");
  });

  test("before the first turn after an update shows every company agent with its connection, model, effort, and where it comes from", () => {
    const rows = beforeFirstTurnRows([
      listed("author", {
        tier: "top",
        runsOn: {
          connection: { id: "c1", name: "Harbor" },
          model: "claude-sonnet",
          effort: "high",
          sent: "high",
          from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "key", ours: true, source: { key: "effort", path: "@shipped/.agents/author/config.yml", level: "shipped" } } },
          profile: null,
        },
      }),
      listed("keeper", {
        tier: "head",
        runsOn: {
          connection: { id: "c2", name: "Flash" },
          model: "deepseek-chat",
          effort: "medium",
          sent: "medium",
          from: { connection: { by: "key", ours: false, source: { key: "connection", path: "@global/.agents/keeper/config.yml", level: "global" } }, model: { by: "connection" }, effort: { by: "key", ours: true, source: { key: "effort", path: "@shipped/.agents/keeper/config.yml", level: "shipped" } } },
          profile: null,
        },
      }),
      listed("assistant", { tier: "none" }),
    ]);
    expect(rows).toEqual([
      { agent: "author", line: "author: Harbor, claude-sonnet, effort high; from your default connection" },
      { agent: "keeper", line: "keeper: Flash, deepseek-chat, effort medium; from @global/.agents/keeper/config.yml, global" },
    ]);
    const tree = expand(h(BeforeFirstTurnSummary, { agents: [listed("author", { tier: "top" })] }));
    expect(textOf(tree)).toContain("What each agent will run on");
    expect(textOf(tree)).toContain("your default connection");
  });
});

const HANDED: Handed = {
  agent: "arbiter",
  opening: {
    parts: [
      { kind: "definition", part: "agents/arbiter", path: "@shipped/.agents/arbiter.md", level: "shipped", where: "opening", chars: 3200, tokens: 1000 },
      { kind: "contract", part: "prompts/reply-contract", path: "@global/.prompts/reply-contract.md", level: "global", where: "opening", chars: 640, tokens: 200 },
      { kind: "workflow", part: "workflows/swipe", path: "@shipped/workflows/swipe.md", level: "shipped", where: "briefing", situations: ["swipe"], chars: 320, tokens: 100 },
    ],
    chars: 3840,
    tokens: 1200,
  },
  tools: { list: [{ name: "roll", family: "dice", chars: 3200, tokens: 1000 }, { name: "ledger_add", family: "ledger", chars: 640, tokens: 200 }], chars: 3840, tokens: 1200, most: 1000 },
  total: 2400,
  kept: { opening: 900, tools: 1200 },
};

const REGISTERED: RegisteredTool[] = [
  { name: "roll", family: "dice", from: "host" },
  { name: "dice_stats", family: "dice", from: "host" },
  { name: "map_view", family: "map", from: "host" },
  { name: "inbox_read", family: "inbox", from: "rph" },
];

describe("what an agent is handed", () => {
  function view(over: Partial<HandedViewProps> = {}) {
    const done: unknown[] = [];
    const props: HandedViewProps = {
      chat: "chat-quay",
      agent: listed("arbiter", { tools: ["roll", "ledger_add", "tool_search", "tool_use"], outOfReach: ["inbox"] }),
      handed: HANDED,
      problem: null,
      registered: REGISTERED,
      stack: { agent: "arbiter", parts: [{ kind: "instruction", part: "WORLD", path: "WORLD.md", level: "chat", where: "opening", left: "missing" }], handed: [] },
      writing: null,
      onOwn: (key, label, target) => done.push(["own", key, label, target]),
      onText: (text) => done.push(["text", text]),
      onSave: (level) => done.push(["save", level]),
      onClose: () => done.push(["close"]),
      apply: { busy: false, note: null },
      onApply: () => done.push(["apply"]),
      ...over,
    };
    const stand: Stand = new Map([[SettingName, (p) => p.settingKey]]);
    const tree = expand(h(HandedView, props), stand);
    return { tree, text: textOf(tree), done };
  }

  test("its parts in order with their sizes, its tools against what he allows, what its search reaches, the briefing's parts not counted, and its open session", () => {
    const { tree, text, done } = view();
    expect(elements(tree).filter((e) => e.props["data-handed-part"] !== undefined).map((e) => e.props["data-handed-part"])).toEqual(["agents/arbiter", "prompts/reply-contract", "workflows/swipe"]);
    expect(text).toContain("2,400 tokens (1,200 prompt · 1,200 tools)");
    expect(text).toContain("3,200 characters, 1,000 tokens");
    expect(text).toContain("Tools over budget (+200 tokens)");
    expect(text).toContain("ledger_add ledger not registered");
    expect(text).toContain("it reaches the rest of dice (1), map (1).");
    expect(text).toContain("Out of its reach: inbox.");
    expect(text).toContain("when the turn is swipe");
    expect(text).toContain("900 and 1,200 tokens, until Apply now or a new session.");
    expect(text).toContain("WORLD WORLD.md · no level holds its file");
    press(tree, "Apply now");
    expect(done).toEqual([["apply"]]);
  });

  test("a lead's list is shown whole, the reply's tools are left out of what counts against the mark, and it is marked only where what counts passes it", () => {
    const tools = (most: number): Handed["tools"] => ({
      list: [
        { name: "roll", family: "dice", chars: 2400, tokens: 700 },
        { name: "write_reply", family: "reply", chars: 1200, tokens: 300 },
        { name: "reply_release", family: "reply", chars: 800, tokens: 200 },
      ],
      chars: 4400,
      tokens: 1200,
      most,
    });
    const under = view({ handed: { ...HANDED, tools: tools(1000) } });
    expect(under.text).toContain("Its list whole: 3 tools, 1,200 tokens, all of it sent with every call.");
    expect(under.text).toContain("Reply tools (write_reply, reply_release) are excluded from the budget (500 tokens). Tool budget: 700 / 1,000 tokens");
    expect(under.text).not.toContain(" over");
    const past = view({ handed: { ...HANDED, tools: tools(600) } });
    expect(past.text).toContain("Tools over budget (+100 tokens)");
  });

  test("a prompt part and a tool's description are offered as his own; another part is not", () => {
    const { tree, done } = view();
    const writes = elements(tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Write it as yours");
    expect(writes.length).toBe(1);
    (writes[0]?.props.onClick as () => void)();
    press(elements(tree).find((e) => e.props["data-handed-tool"] === "roll"), "Write its description as yours");
    expect(done).toEqual([
      ["own", "part:@global/.prompts/reply-contract.md", "The text of prompts/reply-contract", { kind: "part", path: "@global/.prompts/reply-contract.md" }],
      ["own", "tool:roll", "The description of roll", { kind: "tool", name: "roll" }],
    ]);
    const open = view({ writing: { key: "tool:roll", label: "The description of roll", from: { path: "@shipped/.tools/roll.md", level: "shipped" }, text: "Roll the dice.", busy: null, problem: null, said: null } });
    press(open.tree, "Save for this chat");
    press(open.tree, "Save for every chat");
    expect(open.done).toEqual([["save", "chat"], ["save", "global"]]);
    // With no chat open, only every chat.
    const none = view({ chat: null, writing: { key: "tool:roll", label: "The description of roll", from: { path: "@shipped/.tools/roll.md", level: "shipped" }, text: "", busy: null, problem: null, said: null } });
    expect(elements(none.tree).some((e) => e.type === "button" && textOf(e.props.children) === "Save for this chat")).toBe(false);
  });

  test("a tool's description is looked for nearest first, its own wording for the agent before the general one", () => {
    expect(toolPlaces("c", "arbiter", "roll")).toEqual(["tools/arbiter/roll.md", "tools/roll.md", "@global/.tools/arbiter/roll.md", "@global/.tools/roll.md", "@shipped/.tools/arbiter/roll.md", "@shipped/.tools/roll.md"]);
    expect(toolPlaces(null, "arbiter", "roll")[0]).toBe("@global/.tools/arbiter/roll.md");
    expect([levelOfPath("tools/roll.md"), levelOfPath("@global/.tools/roll.md")]).toEqual(["chat", "global"]);
    expect(reachedFamilies(listed("x", { tools: ["roll"] }), REGISTERED)).toEqual([]);
  });
});

test("the carry report opens on request and bulk edits only appear with a selection", async () => {
  const page = openPage();
  const root = page.document.body;
  const mount = root as unknown as HTMLElement;
  try {
    const diffs = Array.from({ length: 65 }, (_, id) => ({ id, chat: null, at: 123, agent: "guide", key: "tools", scenario: "Opening", before: ["lookup"], now: ["roll"], seen: false }));
    await act(() => render(h(CarryReport, { report: { chat: null, diffs } }), mount));
    expect(root.textContent).toContain("Update carry report: 65 items · View details");
    expect(root.querySelector("li")).toBeNull();
    await act(() => root.querySelector("button")!.click());
    expect(root.querySelectorAll("li")).toHaveLength(65);
    await act(() => root.querySelectorAll("button")[1]!.click());
    expect(root.textContent).toBe("");
    const row = { agent: "guide", total: 12450, opening: 9893, tools: 2557, held: 2200 };
    await act(() => render(h(AgentsTable, { agents: [listed("guide")], chat: null, settings: [], connections: [], open: null, waits: () => null,
      handed: { most: 2000, rows: new Map([["guide", row]]) }, onOpen() {}, onWrite: async () => [] }), mount));
    expect(root.textContent).toContain("12,450 tokens (9,893 prompt · 2,557 tools)");
    expect(root.textContent).toContain("Tool budget: 2,200 / 2,000 tokens");
    expect(root.textContent).toContain("Tools over budget (+200 tokens)");
    const choose = () => act(() => void root.querySelector("[data-agent-row] input")!.dispatchEvent(new PageEvent("change")));
    expect(root.querySelector("[data-bulk]")).toBeNull();
    await choose();
    expect(root.querySelector("[data-bulk]")).not.toBeNull();
    await choose();
    expect(root.querySelector("[data-bulk]")).toBeNull();
  } finally {
    await act(() => render(null, mount));
    page.close();
  }
});
