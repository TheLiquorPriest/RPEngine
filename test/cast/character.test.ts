// The shipped character definition names its tools and the views it is given by name. Each must be
// there under exactly that name: a tool the cast offers with its file, or one of RPH's own; a view
// of `cast:self(…)` the cast lays out with its shipped part.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { TAKE_IN_VIEW } from "../../src/cast/take-in";
import { CAST_VIEWS } from "../../src/cast/views";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import { openBench, shippedLayouts } from "./rig";

const TIER_TOOLS = (Bun.YAML.parse(readFileSync(join(SHIPPED_GUIDANCE, ".agents", "_tier.cast", "tools.yml"), "utf8")) as { tools?: Record<string, string> }).tools ?? {};
const CHAR_CONTEXT = Bun.YAML.parse(readFileSync(join(SHIPPED_GUIDANCE, ".agents", "character", "context.yml"), "utf8")) as {
  opening?: Record<string, string>;
  given?: Record<string, string>;
  for?: Record<string, { given?: Record<string, string> }>;
};

describe("the shipped character definition", () => {
  test("every tool it names is offered: the cast's with its file, or RPH's own", async () => {
    const named = Object.entries(TIER_TOOLS)
      .filter(([name, reach]) => name !== "*" && reach !== "off")
      .map(([name]) => name);
    const b = await openBench();
    expect(named.filter((name) => !b.tools.has(name) && !["window", "window_write", "say", "listen", "task", "delegate", "tool_search", "tool_use", "skill_load", "todo", "file_read", "file_write", "file_find", "ask_author"].includes(name))).toEqual([]);
    // The character's own writes are the cast's, not RPH's.
    expect(["mind_set", "relate"].filter((name) => !b.tools.has(name))).toEqual([]);
  });

  test("every view its `cast:self(…)` names, in opening, each stretch, on the first alone, and across purposes, is the cast's, with its shipped layout", async () => {
    const extract = (entries: Record<string, string> | undefined, filter: (mode: string) => boolean): string[] =>
      Object.entries(entries ?? {}).flatMap(([key, mode]) => {
        if (!filter(mode)) return [];
        const m = /^cast:self\((.*)\)$/.exec(key);
        return m === null ? [] : m[1]!.split(",").map((name) => name.trim()).filter(Boolean);
      });
    const opening = extract(CHAR_CONTEXT.opening, (m) => m !== "off");
    const each = extract(CHAR_CONTEXT.given, (m) => m === "on");
    const first = extract(CHAR_CONTEXT.given, (m) => m === "first");
    const purposed = Object.values(CHAR_CONTEXT.for ?? {}).flatMap((p) => extract(p.given, (m) => m !== "off"));
    expect(opening).toEqual(expect.arrayContaining(["base", "growth"]));
    expect(each).toContain("mind");
    expect(first).toEqual(expect.arrayContaining(["imported", "outline"]));
    const named = [...new Set([...opening, ...each, ...first, ...purposed])].filter((name) => name !== TAKE_IN_VIEW);
    expect(named.filter((name) => !Object.hasOwn(CAST_VIEWS, name))).toEqual([]);
    const { layouts, dispose } = await shippedLayouts();
    dispose();
    expect(named.filter((name) => layouts[name as keyof typeof CAST_VIEWS] === undefined)).toEqual([]);
  });
});
