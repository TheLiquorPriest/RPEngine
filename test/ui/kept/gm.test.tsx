// The GM view's Money and Orgs sections, mounted from the kept chunk as the GM page mounts them, over RPE's own GM parts route run in
// this process on a starter world with no turn yet (test/play/bed.ts): Whose money lists the parties and one opens its money with the
// GM's controls, its money read by id; Orgs lists the organizations and one opens its page with the GM's tabs (Money drawing the same
// hub) and who may do what there; leaving takes all of it away.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { act } from "preact/test-utils";
import { shippedTexts } from "../../../src/iface/index";
import { gmRoutes } from "../../../src/play/gm-read";
import { TAP_DEFAULTS } from "../../../src/play/settings";
import { MAP_DEFAULTS } from "../../../src/shared/map-config";
import { type RpeClient, RpeError } from "../../../src/ui/client";
import { mountGm } from "../../../src/ui/kept/gm/mount";
import type { GmPlace } from "../../../src/ui/kept/gm/section";
import { webHost } from "../../../src/ui/kept/host";
import { createStore } from "../../../src/ui/store";
import { callRoute } from "../../app/call";
import { CHAT, makeBed, USER } from "../../play/bed";
import { handTimers } from "./bed";
import { openPage, type Page, type PageElement } from "./dom";
import { until, words } from "./play/mount";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

const COMPANY = "alder_automotive_co";

/** RPE as the GM view reaches it: the settings it bounds its edits by, the chat's state, and the GM's parts, each as the route answers. */
async function gmRpe(): Promise<{ client: Pick<RpeClient, "call" | "follow">; asked: { key: string; query: unknown }[] }> {
  const bed = makeBed();
  await bed.plays("modern_slice_of_life");
  const parts = gmRoutes({ store: bed.store, settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }), texts: () => shippedTexts(), writeChatSetting: async () => {} }).find((r) => r.path === "/api/v1/chats/:chat/gm/parts/:part");
  if (parts === undefined) throw new Error("RPE serves no GM parts route");
  const asked: { key: string; query: unknown }[] = [];
  const call = async (key: string, params: Record<string, string>, options?: { query?: Record<string, string> }): Promise<unknown> => {
    asked.push({ key, query: options?.query });
    if (key === "GET /api/v1/settings") return { settings: [{ key: "engine.maxEditOps", value: 64 }, { key: "taps.maxThingsPerFix", value: 50 }, { key: "things.maxTidyFindings", value: 20, takes: { least: 1 } }] };
    if (key === "GET /api/v1/chats/:chat/state") return JSON.parse(JSON.stringify(await bed.state({}, USER, params.chat)));
    if (key === "GET /api/v1/chats/:chat/gm/parts/:part") return JSON.parse(JSON.stringify(await callRoute(parts, { params, query: options?.query ?? {}, user: USER })));
    if (key === "GET /api/v1/chats/:chat/turns") return { turns: [], next: null };
    throw new RpeError(404, `No route ${key}.`);
  };
  // As the client does once following has begun: the first read.
  const follow: RpeClient["follow"] = (_chat, listener) => {
    queueMicrotask(() => listener.reset());
    return () => undefined;
  };
  return { client: { call: call as RpeClient["call"], follow }, asked };
}

const row = (root: PageElement, id: string): PageElement | null => root.querySelector(`[data-lre-row="${id}"] button`);

describe("the GM view's Money and Orgs", () => {
  test("Whose money opens a party's money with the GM's controls; Orgs opens a company's page with its GM tabs and who may do what", async () => {
    const rpe = await gmRpe();
    const root = page.document.createElement("div");
    page.document.body.append(root);
    const place = createStore<GmPlace>({ section: "money", id: null });
    let stop = (): void => undefined;
    await act(() => {
      stop = mountGm(root as unknown as HTMLElement, { client: rpe.client, chat: CHAT, host: webHost({ revokeMs: () => 1000 }), timers: handTimers(), settings: () => ({ toastsShown: 3, errorToastMs: 1000, toastMs: 1000 }), openBuild: () => undefined, open: () => undefined, place });
    });

    await until("Whose money", () => row(root, COMPANY) !== null);
    await act(() => row(root, COMPANY)?.click());
    expect(place.get()).toEqual({ section: "money", id: COMPANY });
    await until("the company's money", () => root.querySelector(`[data-lre-gm-money="${COMPANY}"]`) !== null);
    expect(rpe.asked.some((a) => a.key === "GET /api/v1/chats/:chat/gm/parts/:part" && (a.query as { ids?: string } | undefined)?.ids === COMPANY)).toBe(true);
    expect(root.querySelectorAll("button").some((b) => (b.getAttribute("aria-label") ?? "").includes("Whose money"))).toBe(true);

    await act(() => place.set({ section: "orgs", id: null }));
    await until("the organizations", () => row(root, COMPANY) !== null && root.querySelector("[data-lre-gm-orgs]") !== null);
    await act(() => row(root, COMPANY)?.click());
    await until("the company's page", () => root.querySelector(`[data-lre-sheet-org="${COMPANY}"]`) !== null);
    expect(root.querySelector("[data-lre-gm-org-may]") !== null || words(root).includes("No one holds a power here.")).toBe(true);
    const tab = root.querySelectorAll('[role="tab"]').find((b) => words(b) === "Money" && b.closest(`[data-lre-sheet-org="${COMPANY}"]`) !== null);
    if (tab === undefined) throw new Error("The company's page has no Money tab");
    await act(() => tab.click());
    await until("the company's money in its Money tab", () => root.querySelector(`[data-lre-org-tab="economy.money"] [data-lre-gm-money="${COMPANY}"]`) !== null);
    // Every other tab draws, as the GM's where its pack gives one.
    const tabs = () => root.querySelectorAll('[role="tab"]').filter((b) => b.parentElement?.parentElement?.getAttribute("data-lre-sheet-org") === COMPANY);
    expect(tabs().map(words)).toEqual(expect.arrayContaining(["Ownership", "Taxes", "Projects"]));
    for (const label of tabs().map(words)) {
      await act(() => tabs().find((b) => words(b) === label)?.click());
      await until(`the ${label} tab`, () => tabs().find((b) => words(b) === label)?.getAttribute("aria-selected") === "true" && root.querySelector(`[data-lre-sheet-org="${COMPANY}"] [role="tabpanel"]`)?.textContent !== "");
    }

    await act(() => stop());
    expect(root.children).toHaveLength(0);
    root.remove();
  });
});
