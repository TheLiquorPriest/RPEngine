// The lines a migrated decision chip carries apart (`Chip.spoilers`: an outline gate's lines carrying a secret): shown as plain lines,
// nothing folded away; a chip without any shows none.

import { describe, expect, test } from "bun:test";
import { h, type VNode } from "preact";
import { DetailLines } from "../../src/frontend/chips";
import { expand, propsOf, type Props } from "../support/tree";

/** Every text in a rendered tree, in order. */
function textsOf(node: unknown): string[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textsOf);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  return textsOf((node as VNode<Props>).props.children);
}

describe("a decision's lines carrying a secret", () => {
  test("each shows as a plain line, with nothing to tap open", () => {
    const held = ["Brief: Sam waits for Vex Morrow. [secret; kept from Sam]", "Vex Morrow steps off the ferry. [secret; kept from Sam]"];
    const tree = expand(h(DetailLines, { lines: held }));
    expect(textsOf(tree)).toEqual(held);
    expect(propsOf(tree, "details")).toEqual([]);
  });

  test("a chip holding none shows nothing", () => {
    expect(expand(h(DetailLines, { lines: undefined }))).toBeNull();
    expect(expand(h(DetailLines, { lines: [] }))).toBeNull();
  });
});
