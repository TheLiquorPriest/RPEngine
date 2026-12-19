// The Rules page: a rule's header said in words, why a rule is not in force in RPH's own word, the list's order, and the facts' and firings' lines.

import { describe, expect, test } from "bun:test";
import { act } from "preact/test-utils";
import { openPage } from "./kept/dom";
import { askingClient, settle } from "./asking";
import { AppContext, type UiApp } from "../../src/ui/app";
import { h, render } from "preact";
import { FiringLine, thenWords } from "../../src/ui/pages/rules/firings";
import { namesOf, ruleFileOf, triggerWords, whereWords, withAgents } from "../../src/ui/pages/rules/header";
import { RulesPage, sortedRules, whyWords } from "../../src/ui/pages/rules";
import type { RuleView } from "../../src/shared/api";
import { expand, textOf } from "./vnodes";

const rule = (name: string, over: Partial<RuleView> = {}): RuleView => ({ name, path: `@shipped/rules/${name}.md`, level: "shipped", description: "", agents: "all", inForce: true, replaces: [], ...over });

describe("a rule's header in words", () => {
  const FILE = `---\ndescription: Notices silence.\nagents: [author]\nneeds: TURN\nfact: turns.since.engine.change >= 6\nat: turn-start\nrepeat: after 6 turns\n---\nNothing has been recorded.`;
  test("the fields and the text come apart, and a moment rule says its moment, fact and repeat", () => {
    const file = ruleFileOf(FILE);
    expect(file.body).toBe("Nothing has been recorded.");
    expect(namesOf(file.fields.get("agents"))).toEqual(["author"]);
    expect(triggerWords(file.fields)).toBe("At a turn's start while turns.since.engine.change >= 6 holds. It may fire after 6 turns.");
  });

  test("a pattern says where it looks and what a match does; no trigger says it is in the briefing", () => {
    const pattern = ruleFileOf(`---\nagents: all\nscope: [reply, arguments:file_write]\ncondition: '(a|b)'\ncase: ignore\n---\ntext`);
    expect(triggerWords(pattern.fields)).toContain("looked for in the reply, a tool's arguments of file_write");
    expect(triggerWords(pattern.fields)).toContain("stops the call");
    expect(triggerWords(ruleFileOf("---\nagents: all\nturns: [swipe]\n---\nt").fields)).toContain("swipe");
    expect(triggerWords(ruleFileOf("no header at all").fields)).toContain("every turn");
  });

  test("a row says whom the rule is for, what triggers it, what it needs and the skills it puts; a list written a line an item reads as one", () => {
    const file = ruleFileOf(`---\nagents:\n  - gm\n  - keeper\nneeds: [skills/vehicles]\nat: run-start\nfact: scene.aboard > 0\n---\nt`);
    expect(namesOf(file.fields.get("agents"))).toEqual(["gm", "keeper"]);
    expect(whereWords(rule("aboard", { agents: ["gm", "keeper"], skills: ["vehicles"] }), file.fields)).toBe("for gm, keeper · at the start of each of its runs while scene.aboard > 0 · needs skills/vehicles · puts the skill vehicles");
    expect(whereWords(rule("quiet", { trigger: "pattern" }), null)).toBe("for every agent · when its pattern is found");
  });

  test("whom a rule is for is rewritten in its agents: line alone, every other line and the text as they were", () => {
    const flow = "---\r\ndescription: d\r\nagents: [author]\r\nat: run-end\r\n---\r\nBody\r\n";
    expect(withAgents(flow, ["gm", "keeper"])).toBe("---\r\ndescription: d\r\nagents: [gm, keeper]\r\nat: run-end\r\n---\r\nBody\r\n");
    expect(withAgents("---\nagents:\n  - gm\n  - keeper\nat: run-end\n---\nB", "all")).toBe("---\nagents: all\nat: run-end\n---\nB");
    expect(withAgents("---\ndescription: d\n---\nB", ["gm"])).toBe("---\nagents: [gm]\ndescription: d\n---\nB");
    expect(withAgents("No header", ["gm"])).toBe("---\nagents: [gm]\n---\nNo header");
  });
});

describe("the list", () => {
  test("RPH's word for why a rule is not in force is said, and a rule in force says none; the order is in force, not, examples", () => {
    expect(whyWords(rule("a"))).toBeNull();
    expect(whyWords(rule("b", { inForce: false, why: "needs" }))).toBe("a file it needs is not in force");
    expect(whyWords(rule("c", { inForce: false, why: "judge", judge: "yes" }))).toContain("names no yes: answer");
    expect(sortedRules([rule("z", { inForce: false, why: "example" }), rule("m", { inForce: false, why: "off" }), rule("b")]).map((r) => r.name)).toEqual(["b", "m", "z"]);
  });

  test("a firing says what happened, what it matched and what the agent did next", () => {
    const firing = { rule: "banned-phrases", path: "rules/banned-phrases.md", level: "global" as const, moment: "stream" as const, watched: "reply" as const, agent: { id: "a1", definition: "author" }, matched: "a testament to", action: "cut" as const, then: { did: "wrote" as const } };
    expect(thenWords(firing.then)).toBe("it wrote on");
    const line = textOf(expand(h(FiringLine, { firing })));
    expect(line).toContain("the call was stopped and its text added");
    expect(line).toContain("a testament to");
    expect(line).toContain("Then it wrote on.");
  });
});

test("the rules list waits for its answer before showing an empty state and never shows a zero denominator", async () => {
  const page = openPage();
  const root = page.document.body;
  const mount = root as unknown as HTMLElement;
  const { client, asked } = askingClient();
  try {
    await act(() => render(h(AppContext.Provider, { value: { client } as unknown as UiApp }, h(RulesPage, { chat: null, at: undefined })), mount));
    expect(root.querySelector("[data-skeleton]")).not.toBeNull();
    expect(root.textContent).not.toMatch(/No rules yet|0 rules in force/);
    asked.find(a => a.key === "GET /api/v1/rules")!.answer({ rules: [] });
    await act(settle);
    expect(root.textContent).toContain("No rules yet");
    expect(root.textContent).not.toContain("in force of 0");
  } finally {
    await act(() => render(null, mount));
    page.close();
  }
});
