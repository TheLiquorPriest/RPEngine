// The Agents page: what a definition runs on and where each comes from in words, the writes of the table and of a profile, a tool nobody
// registers marked; the table grouped by tier and by the agent's lane; the whole form's header written through the one writer, the
// fields he left alone keeping their lines; and what an agent is handed, part by part, with his own text offered for a prompt part and a
// tool's description. Every definition, tool and name is invented.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { ListedDefinition, RegisteredTool } from "rp-harness/contract";
import type { Handed } from "../../src/shared/api";
import { readHeader, rewrite } from "../../src/shared/definition-file";
import { sortedAgents, toolStanding } from "../../src/ui/pages/agents";
import { copyOf, draftOf, headerChanges, limitProblem } from "../../src/ui/pages/agents/form";
import { HandedView, type HandedViewProps, levelOfPath, reachedFamilies, toolPlaces } from "../../src/ui/pages/agents/handed";
import { chosenWrites, fieldWords, levelsWords, profileNameProblem, sourceWords } from "../../src/ui/pages/agents/profiles";
import { agentGroups } from "../../src/ui/pages/agents/table";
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

const listed = (name: string, over: Partial<ListedDefinition> = {}): ListedDefinition => ({ name, description: "", path: `@shipped/.agents/${name}.md`, level: "shipped", replaces: [], off: false, tools: [], reads: [], given: [], outOfReach: [], runsOn: { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null }, ...over });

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

const FILE = [
  "---",
  "name: arbiter",
  "description: Rules on what is attempted.",
  "tools: [world_query, roll]",
  "# What it is handed at a run's start.",
  "given:",
  "  - chat:history[scene-window]",
  "  - world:scene(full, map)",
  "limits: { calls: 12 }",
  "skills:",
  '  "*": listed',
  "  verse: off",
  "---",
  "Rule fairly.",
  "",
].join("\n");

describe("the whole form", () => {
  test("each field he changes is written, a block list stays a block with its comment, and every field he left keeps its lines", () => {
    const header = readHeader(FILE);
    const draft = draftOf(header, listed("arbiter"));
    expect(draft.given).toBe("chat:history[scene-window]\nworld:scene(full, map)");
    expect(draft.startsAny).toBe(true);
    const changed = { ...draft, given: `${draft.given}\nruleset:index`, limits: { ...draft.limits, calls: "", toolRounds: "40" }, skills: { ...draft.skills, verse: "brief" }, tier: "head", lane: "gm", startsAny: false, starts: "arbiter" };
    const set = headerChanges(header, changed, new Set(["given", "limits", "skills", "tier", "lane", "starts", "description"]));
    // The description was touched and left as it was: it is not written.
    expect(Object.keys(set)).toEqual(["given", "limits", "skills", "tier", "lane", "starts"]);
    const written = rewrite(FILE, set);
    expect(written).toContain("# What it is handed at a run's start.\ngiven:\n  - chat:history[scene-window]\n  - world:scene(full, map)\n  - ruleset:index\n");
    expect(written).toContain("tools: [world_query, roll]\n");
    expect(readHeader(written).fields).toMatchObject({ limits: { toolRounds: 40 }, skills: { "*": "listed", verse: "brief" }, tier: "head", lane: "gm", starts: ["arbiter"] });
    // A field he empties goes from the header.
    expect(headerChanges(header, { ...draft, skills: {} }, new Set(["skills"]))).toEqual({ skills: null });
    expect(limitProblem("calls", "1.5")).toContain("whole number above 0");
    expect(limitProblem("calls", "100000")).toBeNull();
  });

  test("Make a copy writes the new agent at his level with its new name in its header, every other line as it was", () => {
    const made = copyOf(FILE, "arbiter-quick");
    expect(made.path).toBe("@global/.agents/arbiter-quick.md");
    expect(made.text).toBe(FILE.replace("name: arbiter\n", "name: arbiter-quick\n"));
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
    expect(text).toContain("Before it does anything it is handed 2,400 tokens");
    expect(text).toContain("3,200 characters, 1,000 tokens");
    expect(text).toContain("200 over");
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
    expect(under.text).toContain("The tools that write the reply (write_reply, reply_release), 500 tokens, do not count against your mark, since every lead holds them; the rest counts: 700 of the 1,000 you allow");
    expect(under.text).not.toContain(" over");
    const past = view({ handed: { ...HANDED, tools: tools(600) } });
    expect(past.text).toContain("100 over");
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
