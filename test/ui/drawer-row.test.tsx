// The drawer's row of pages, drawn as the drawer draws it: every tab, More last among them, stands in the one row, and the style rule
// of that row wraps it within the drawer's width rather than letting it run on past the edge, where More was cut off. The web shell's
// bars keep their own rules.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { PagesBar } from "../../src/ui/frame";
import { UI_CSS } from "../../src/ui/styles";
import { openPage, type Page, type PageElement } from "./kept/dom";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

/** The declarations the style sheet gives a selector exactly, as one rule. */
function rule(selector: string): Record<string, string> {
  const found = UI_CSS.split("\n").find((line) => line.startsWith(`${selector}{`));
  if (found === undefined) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(found.slice(selector.length + 1, found.lastIndexOf("}")).split(";").map((d) => d.split(":") as [string, string]));
}

describe("the drawer's row of pages", () => {
  test("lays every tab, More among them, in a row that wraps within the drawer's width and never runs past its edge", async () => {
    const root = page.document.createElement("div");
    await act(() => render(<PagesBar place="drawer" current="world" disabled={() => false} go={() => undefined} />, root as unknown as HTMLElement));
    const nav = root.querySelector("nav") as PageElement;
    expect(nav.className).toBe("rpe-drawer-nav");
    const row = nav.children[0] as PageElement;
    expect(row.className).toBe("lre-tabs");
    const tabs = row.children.map((el) => el.textContent.trim());
    expect(tabs.at(-1)).toBe("More");
    expect(tabs.length).toBeGreaterThan(5);
    expect(rule(".rpe-drawer-nav>.lre-tabs")).toEqual({ "flex-wrap": "wrap", "overflow-x": "visible" });
    expect(rule(".rpe-drawer-nav")["min-width"]).toBe("0");
    await act(() => render(null, root as unknown as HTMLElement));
  });
});
