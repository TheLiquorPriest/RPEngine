// The web search provider's section of the Connections page, drawn and pressed: the sentence that says what
// RPE asks the address for stands under the address field; a Test press sits in the row of Save once a
// provider is saved, calls its route and puts the sentence the route answers on a line under the row, none
// where the route had none, and RPE's refusal in its words where the call failed; and a press changes
// nothing it did not ask for. The client here answers as RPE does, and everything is invented.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { AppContext, type UiApp } from "../../src/ui/app";
import type { RpeClient } from "../../src/ui/client";
import { WebSearchSection } from "../../src/ui/pages/connections/web";
import { createStore } from "../../src/ui/store";
import { openPage, type Page, type PageElement } from "./kept/dom";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

const SENTENCE = "RPE asks this address for JSON: ?q=<words>&limit=<n>&format=json. A SearXNG instance answers at /search, with JSON switched on in its settings.";
const words = (el: PageElement | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

/** The section drawn over a client that answers by route: what the page read of the provider, what the press was answered, and each call made. */
async function drawn(provider: { address: string | null; key: boolean }, tested: () => Promise<unknown>) {
  const asked: string[] = [];
  const client = {
    call: async (key: string) => {
      asked.push(key);
      if (key === "GET /api/v1/connections/web") return provider;
      if (key === "POST /api/v1/connections/web/test") return await tested();
      throw new Error(`The section asked for ${key}.`);
    },
  } as unknown as RpeClient;
  const app: UiApp = {
    shell: "drawer",
    client,
    route: createStore({ page: "connections" } as never),
    timers: { now: () => 10, setTimeout: () => 0, clearTimeout: () => undefined },
    keptHost: () => {
      throw new Error("No kept view is opened here.");
    },
    kept: () => Promise.withResolvers<never>().promise,
    go: () => undefined,
  };
  const root = page.document.createElement("div");
  await act(() =>
    render(
      <AppContext.Provider value={app}>
        <WebSearchSection />
      </AppContext.Provider>,
      root as unknown as HTMLElement,
    ),
  );
  await act(async () => {
    await Promise.resolve();
  });
  const section = root.querySelector(".lre-section-body") ?? root;
  return {
    asked,
    root,
    /** The section's own children, in order: the page's words as laid out. */
    children: (): PageElement[] => (section as PageElement).children,
    button: (text: string): PageElement | undefined => root.querySelectorAll("button").find((b) => words(b) === text),
    line: (mark: string): PageElement | null => root.querySelector(`[${mark}]`),
  };
}

describe("the web search provider's section", () => {
  test("the sentence on what RPE asks the address for stands directly under the address field, and no Test press is offered while no provider is saved", async () => {
    const shown = await drawn({ address: null, key: false }, async () => ({}));
    const kids = shown.children();
    const at = kids.findIndex((el) => words(el).startsWith("Address of the provider"));

    expect(at).toBeGreaterThanOrEqual(0);
    expect(words(kids[at + 1])).toBe(SENTENCE);
    expect(shown.button("Test")).toBeUndefined();
  });

  test("with a provider saved, Test is in the row of Save, calls the route once, and the sentence it answers is on a line under the row", async () => {
    const answers = [{ ok: true, ms: 41, said: "The web search provider answered a test search in 41 ms with 3 results." }];
    const shown = await drawn({ address: "https://search.example/search", key: true }, async () => answers.shift());
    const test = shown.button("Test");
    const row = shown.button("Save")?.parentNode as PageElement | null;

    expect(test).toBeDefined();
    expect(row?.children.map((el) => words(el))).toEqual(["Save", "Switch web search off", "Test"]);
    expect(shown.line("data-web-test")).toBeNull();

    await act(() => test?.click());
    await act(async () => {
      await Promise.resolve();
    });

    expect(shown.asked.filter((key) => key.startsWith("POST"))).toEqual(["POST /api/v1/connections/web/test"]);
    expect(words(shown.line("data-web-test"))).toBe("The web search provider answered a test search in 41 ms with 3 results.");
    const kids = shown.children();
    const at = kids.findIndex((el) => el === row);
    expect(kids[at + 1]?.getAttribute("data-web-test")).not.toBeNull();
  });

  test("a press the route answers with no sentence shows none, and one that failed shows RPE's refusal in its words", async () => {
    const answers: (() => unknown)[] = [
      () => ({ ok: false, ms: 9, said: null }),
      () => {
        throw new Error("RPE could not read the web search provider.");
      },
    ];
    const shown = await drawn({ address: "https://search.example/search", key: false }, async () => answers.shift()?.());
    const press = async (): Promise<void> => {
      await act(() => shown.button("Test")?.click());
      await act(async () => {
        await Promise.resolve();
      });
    };

    await press();
    expect(shown.line("data-web-test")).toBeNull();
    await press();
    expect(words(shown.line("data-web-test"))).toBe("RPE could not read the web search provider.");
  });
});
