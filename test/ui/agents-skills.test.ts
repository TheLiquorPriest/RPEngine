// The Agents page's Skills, from an invented reply of `GET /api/v1/agents/skills` and invented settings: the grid of skills by agents
// with each cell's mode, where it comes from and what Always and In brief add; a cell changed writes `agents.<definition>.skills` at the
// level the page is set to, that level's other choices kept; `when` is set like any mode and shown with its rules, linked to the Rules
// page; a row set for every agent or for the agents chosen, and a column for every skill of one agent, in one press; "Back to the shipped
// choice" takes his choice away at each level that makes it; an agent that cannot load skills says so; and in the drawer, one agent at a
// time. Every name is invented.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { AgentSkillsReply, DefinitionSkill, JsonValue, LayerLevel, SettingView } from "../../src/shared/api";
import { backWrites, cellWrite, costWords, fromWords, LAY_BEFORE_CAST_LABEL, type ManyPress, manyWrites, modeCostWords, SkillsView, type SkillsViewProps, usedWhere } from "../../src/ui/pages/agents/skills";
import { elements, expand, press, textOf } from "./vnodes";

const shipped = (definition: string, skill: string, mode: DefinitionSkill["mode"], rules: DefinitionSkill["rules"] = []): DefinitionSkill => ({ definition, skill, mode, from: { by: "header", entry: skill, level: "shipped", path: `.agents/${definition}.md` }, rules, phases: [] });

const REPLY: AgentSkillsReply = {
  chat: "chat-harbour",
  skills: [
    { name: "tides", description: "When the tide turns at the harbour mouth.", level: "global", tokens: 420, briefTokens: 90 },
    { name: "voice", description: "How a character sounds.", level: "shipped", tokens: 1800 },
  ],
  definitions: [
    { name: "keeper", loads: true },
    { name: "narrator", loads: false },
  ],
  cells: [
    { definition: "keeper", skill: "tides", mode: "always", from: { by: "setting", entry: "tides", level: "chat", path: "RPE.yml" }, rules: [], phases: [] },
    shipped("keeper", "voice", "listed"),
    shipped("narrator", "tides", "off"),
    shipped("narrator", "voice", "when", [{ name: "speak-in-verse", path: ".rules/speak-in-verse.md", level: "shipped", trigger: "pattern" }]),
  ],
};

function skillsSetting(definition: string, set: { level: LayerLevel; value: JsonValue }[]): SettingView {
  return {
    key: `agents.${definition}.skills`,
    pattern: "agents.<definition>.skills",
    name: "Skills",
    about: "How each skill stands before this agent.",
    section: "Agents",
    group: "Skills, for each agent",
    unit: null,
    effect: "turn",
    effectWords: "from the next turn",
    row: null,
    value: null,
    default: null,
    from: set.at(-1)?.level ?? null,
    file: null,
    set: set.map((s) => ({ ...s, file: s.level === "chat" ? "RPE.yml" : "RPE-global.yml" })),
    joined: false,
    takes: { type: "choices", values: ["off", "listed", "always", "when"] },
    takesWords: "a mapping of names, each to one of off, listed, always, when",
    none: "as its definition says",
    unset: null,
    orNone: true,
    levels: ["global", "character", "chat"],
    advice: [],
    passed: null,
  };
}

const SETTINGS = [
  skillsSetting("keeper", [
    { level: "global", value: { voice: "off", tides: "listed" } },
    { level: "chat", value: { tides: "always" } },
  ]),
  skillsSetting("narrator", []),
];

function view(over: Partial<SkillsViewProps> = {}) {
  const done: unknown[] = [];
  const props: SkillsViewProps = {
    chat: "chat-harbour",
    reply: REPLY,
    settings: SETTINGS,
    level: "global",
    onLevel: (level) => done.push(["level", level]),
    narrow: false,
    agent: null,
    onAgent: (name) => done.push(["agent", name]),
    busy: null,
    refusal: null,
    onWrite: (key, level, value, none) => done.push(["write", key, level, value, none]),
    onTakeAway: (key, level) => done.push(["away", key, level]),
    onRule: (name) => done.push(["rule", name]),
    chosen: new Set<string>(),
    onChoose: (names, on) => done.push(["choose", names, on]),
    onMany: (asked: ManyPress) => done.push(["many", asked]),
    many: { busy: false, said: null, problem: null },
    ...over,
  };
  const tree = expand(h(SkillsView, props));
  return { tree, text: textOf(tree), done };
}

const cellOf = (tree: unknown, at: string) => elements(tree).find((e) => e.props["data-cell"] === at);

describe("the Skills grid", () => {
  test("skills down, agents across: each cell its mode, where it comes from where it is not the shipped header's, and what Always costs", () => {
    const { tree, text } = view();
    expect(elements(tree).filter((e) => e.props["data-agent"] !== undefined).map((e) => e.props["data-agent"])).toEqual(["keeper", "narrator"]);
    expect(elements(tree).filter((e) => e.type === "tr" && e.props["data-skill"] !== undefined).map((e) => e.props["data-skill"])).toEqual(["tides", "voice"]);
    // His own skill is in the grid like a shipped one, marked his, with its size.
    expect(text).toContain("tides yours");
    expect(text).toContain("420 tokens whole, 90 in briefWhen the tide turns at the harbour mouth.");
    expect(text).toContain("1,800 tokens whole, no brief");
    const kept = cellOf(tree, "keeper/tides");
    expect(textOf(kept)).toContain("+420 tokens on every call");
    expect(textOf(kept)).toContain("your choice for this chat");
    expect(textOf(cellOf(tree, "keeper/voice"))).not.toContain("your choice");
    // The narrator cannot load skills, and says so; RPH's mode stands in its cells all the same.
    expect(text).toContain("(cannot load skills)");
    expect(cellOf(tree, "narrator/tides")?.props["data-mode"]).toBe("off");
  });

  test("a cell changed writes the agent's skills setting at the level the page is set to, that level's other choices kept", () => {
    const { tree, done } = view({ level: "global" });
    const select = elements(cellOf(tree, "keeper/voice")).find((e) => e.type === "select");
    (select?.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "always" } });
    expect(done).toEqual([["write", "agents.keeper.skills", "global", { voice: "always", tides: "listed" }, false]]);

    const chat = view({ level: "chat" });
    const there = elements(cellOf(chat.tree, "keeper/voice")).find((e) => e.type === "select");
    (there?.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "off" } });
    expect(chat.done).toEqual([["write", "agents.keeper.skills", "chat", { tides: "always", voice: "off" }, false]]);
    expect(cellWrite(SETTINGS[1], "character", "voice", "listed")).toEqual({ level: "character", value: { voice: "listed" } });
  });

  test("`when` is set like any mode, and shown with the rules that give it, linked to the Rules page", () => {
    const { tree, done } = view();
    const when = cellOf(tree, "narrator/voice");
    const select = elements(when).find((e) => e.type === "select");
    expect(elements(select).filter((e) => e.type === "option").map((e) => e.props.value)).toEqual(["off", "listed", "brief", "always", "when"]);
    expect(textOf(when)).toContain("Put before it by the rule");
    press(when, "speak-in-verse");
    expect(done).toEqual([["rule", "speak-in-verse"]]);
  });

  test("a skill's row is set for every agent, or for the agents chosen, and an agent's column for every skill, each in one press", () => {
    const pick = (tree: unknown, label: string, value: string) => {
      const select = elements(tree).find((e) => e.type === "select" && e.props["aria-label"] === label);
      (select?.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value } });
    };
    const all = view({ level: "chat" });
    pick(all.tree, "voice for every agent", "brief");
    pick(all.tree, "Every skill of keeper", "off");
    expect(all.done).toEqual([
      ["many", { agents: ["keeper", "narrator"], skills: ["voice"], mode: "brief", words: "voice In brief for every agent, for this chat" }],
      ["many", { agents: ["keeper"], skills: ["tides", "voice"], mode: "off", words: "every skill Off for keeper, for this chat" }],
    ]);
    // With none chosen, no row offers "for the agents chosen"; with some, each row does.
    expect(elements(all.tree).some((e) => e.props["aria-label"] === "tides for the agents chosen")).toBe(false);
    const some = view({ chosen: new Set(["narrator"]) });
    pick(some.tree, "tides for the agents chosen", "listed");
    expect(some.done).toEqual([["many", { agents: ["narrator"], skills: ["tides"], mode: "listed", words: "tides Listed for narrator, for every chat" }]]);
    // One write of the level's file: each agent's choices there, the others kept.
    expect(manyWrites(SETTINGS, "global", ["keeper", "narrator"], ["research"], "listed")).toEqual([
      { key: "agents.keeper.skills", value: { voice: "off", tides: "listed", research: "listed" } },
      { key: "agents.narrator.skills", value: { research: "listed" } },
    ]);
  });

  test("what each mode adds to every call, and where a skill is used", () => {
    expect(modeCostWords("brief", { tokens: 420, briefTokens: 90 })).toBe("+90 tokens on every call, the whole on load");
    expect(modeCostWords("brief", { tokens: 420 })).toContain("no brief written");
    expect(modeCostWords("always", { tokens: 420 })).toBe("+420 tokens on every call");
    const used = usedWhere([
      { ...shipped("keeper", "sandbox", "listed"), phases: [{ workflow: "full", phase: "moment", path: "workflows/full.md", level: "shipped" }] },
      shipped("gm", "sandbox", "brief", [{ name: "fight-open", path: ".rules/fight-open.md", level: "shipped", trigger: "always" }]),
      shipped("narrator", "sandbox", "off"),
    ]);
    expect(used).toEqual({ listed: ["keeper"], brief: ["gm"], always: [], rules: ["fight-open"], phases: ["full, its phase moment"] });
  });

  test("Back to the shipped choice takes his choice for the cell away at each level of his that makes it", () => {
    const { tree, done } = view();
    press(cellOf(tree, "keeper/tides"), "Back to the shipped choice");
    expect(done).toEqual([
      ["write", "agents.keeper.skills", "global", { voice: "off" }, false],
      ["away", "agents.keeper.skills", "chat"],
    ]);
    expect(backWrites(SETTINGS[1], "voice")).toEqual([]);
    // A cell the shipped header decides offers no way back.
    expect(elements(cellOf(tree, "keeper/voice")).some((e) => e.type === "button" && textOf(e.props.children) === "Back to the shipped choice")).toBe(false);
  });

  test("in the drawer, one agent at a time, its skills listed, and the agent changed by a pick", () => {
    const { tree, done, text } = view({ narrow: true, agent: "narrator" });
    expect(elements(tree).some((e) => e.props["data-skills-grid"] !== undefined)).toBe(false);
    expect(elements(tree).find((e) => e.props["data-skills-agent"] !== undefined)?.props["data-skills-agent"]).toBe("narrator");
    expect(text).toContain("It holds no tool that loads skills");
    expect(cellOf(tree, "narrator/voice")).toBeDefined();
    expect(cellOf(tree, "keeper/voice")).toBeUndefined();
    const pick = elements(tree).find((e) => e.type === "select" && e.props["aria-label"] === "Agent");
    (pick?.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "keeper" } });
    expect(done).toEqual([["agent", "keeper"]]);
  });

  test("where a mode comes from, in words, and the cost of Always", () => {
    expect(fromWords(shipped("keeper", "voice", "listed"))).toBeNull();
    expect(fromWords({ ...shipped("keeper", "voice", "off"), from: { by: "header", entry: "*", level: "global", path: "@global/.agents/keeper.md" } })).toBe("its definition, your copy, for every skill not named");
    expect(fromWords({ ...shipped("keeper", "voice", "off"), from: { by: "setting", entry: "voice", level: "character", path: "RPE.yml" } })).toBe("your choice for this character's chats");
    expect(costWords(12_000)).toBe("+12,000 tokens on every call");
  });

  test("one press on a skill row offers Lay it before everyone who plays, leads, settles, tells or reads people", () => {
    const laid: string[] = [];
    const { tree } = view({ onLayBeforeCast: (skill) => laid.push(skill) });
    const row = elements(tree).find((e) => e.type === "tr" && e.props["data-skill"] === "tides");
    press(row, LAY_BEFORE_CAST_LABEL);
    expect(laid).toEqual(["tides"]);
  });
});
