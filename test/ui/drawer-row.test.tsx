// Keep every drawer tab and More in one row without scrolling.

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
  test("lays every tab, More among them, in a single row that fits within the drawer", async () => {
    const root = page.document.createElement("div");
    await act(() => render(<PagesBar place="drawer" current="world" disabled={() => false} go={() => undefined} />, root as unknown as HTMLElement));
    const nav = root.querySelector("nav") as PageElement;
    expect(nav.className).toBe("rpe-drawer-nav");
    const row = nav.children[0] as PageElement;
    expect(row.className).toBe("lre-tabs");
    const tabs = row.children.map((el) => el.textContent.trim());
    expect(tabs.at(-1)).toBe("More");
    expect(tabs.length).toBeGreaterThan(5);
    expect(rule(".rpe-drawer-nav>.lre-tabs")).toMatchObject({ "flex-wrap": "nowrap" });
    expect(rule(".rpe .rpe-drawer-nav>.lre-tabs>button")).toMatchObject({ "min-width": "0", "white-space": "nowrap" });
    expect(rule(".rpe-more-list")["overflow-y"]).toBe("auto");
    expect(rule(".rpe-drawer-nav")["min-width"]).toBe("0");
    await act(() => render(null, root as unknown as HTMLElement));
  });
});
