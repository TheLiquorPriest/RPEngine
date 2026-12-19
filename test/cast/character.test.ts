// The shipped character definition names its tools and the views it is given by name. Each must be
// there under exactly that name: a tool the cast offers with its file, or one of RPH's own; a view
// of `cast:self(…)` or `cast:members(…)` the cast lays out with its shipped part (4.1.1.3 W7).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { TAKE_IN_VIEW, viewNames } from "../../src/cast/take-in";
import { CAST_VIEWS } from "../../src/cast/views";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import { castLayouts } from "../../src/turn/turns";
import { openSet, shippedTexts } from "../guidance/set";
import { openBench } from "./rig";

const TIER_TOOLS = (Bun.YAML.parse(readFileSync(join(SHIPPED_GUIDANCE, ".agents", "_tier.cast", "tools.yml"), "utf8")) as { tools?: Record<string, string> }).tools ?? {};
interface Context {
  opening?: Record<string, string>;
  given?: Record<string, string>;
  for?: Record<string, { given?: Record<string, string> }>;
}

describe("the shipped cast definitions", () => {
  test("every tool it names is offered: the cast's with its file, or RPH's own", async () => {
    const named = Object.entries(TIER_TOOLS)
      .filter(([name, reach]) => name !== "*" && reach !== "off")
      .map(([name]) => name);
    const b = await openBench();
    expect(named.filter((name) => !b.tools.has(name) && !["window", "window_write", "say", "listen", "task", "delegate", "tool_search", "tool_use", "skill_load", "todo", "file_read", "file_write", "file_find", "ask_author"].includes(name))).toEqual([]);
    // The character's own writes are the cast's, not RPH's.
    expect(["mind_set", "relate"].filter((name) => !b.tools.has(name))).toEqual([]);
  });

  test.each([["character", "self"], ["ensemble", "members"]])("%s resolves every cast:%s view with its layout", async (definition, scope) => {
    const context = Bun.YAML.parse(readFileSync(join(SHIPPED_GUIDANCE, ".agents", definition, "context.yml"), "utf8")) as Context;
    const extract = (entries: Record<string, string> | undefined, filter: (mode: string) => boolean): string[] =>
      Object.entries(entries ?? {}).flatMap(([key, mode]) => {
        if (!filter(mode)) return [];
        const m = /^cast:(self|members)\((.*)\)$/.exec(key);
        if (!m) return [];
        expect(m[1]).toBe(scope);
        return viewNames(m[2]!);
      });
    const opening = extract(context.opening, (m) => m !== "off");
    const each = extract(context.given, (m) => m === "on");
    const first = extract(context.given, (m) => m === "first");
    const purposed = Object.values(context.for ?? {}).flatMap((p) => extract(p.given, (m) => m !== "off"));
    expect(opening).toEqual(expect.arrayContaining(["base", definition === "character" ? "growth" : "role"]));
    expect(each).toEqual(expect.arrayContaining(["mind", "stakes"]));
    expect(first).toEqual(expect.arrayContaining(definition === "character" ? ["imported", "outline"] : ["outline"]));
    const named = [...new Set([...opening, ...each, ...first, ...purposed])].filter((name) => name !== TAKE_IN_VIEW);
    expect(named.filter((name) => !Object.hasOwn(CAST_VIEWS, name))).toEqual([]);
    const set = await openSet(shippedTexts());
    try {
      const layouts = await castLayouts(set.guidance().as(definition), named);
      expect(named.filter((name) => layouts[name as keyof typeof CAST_VIEWS] === undefined)).toEqual([]);
      expect(layouts.stakes?.source.path).toEndWith(`.prompts/${definition}/cast-stakes.md`);
    } finally {
      await set.close();
    }
  });
});
