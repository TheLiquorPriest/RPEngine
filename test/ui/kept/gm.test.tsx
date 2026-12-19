// The GM view's Entities, Money and Orgs sections, mounted from the kept chunk as the GM page mounts them, over RPE's own GM parts route run in
// this process on a starter world with no turn yet (test/play/bed.ts): Whose money lists the parties and one opens its money with the
// GM's controls, its money read by id; Orgs lists the organizations and one opens its page with the GM's tabs (Money drawing the same
// hub) and who may do what there; leaving takes all of it away. And Cast → Money, mounted as the Cast page mounts it: a character's
// person's money with the GM's controls, and a plain line for a world that plays without the economy.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { act } from "preact/test-utils";
import { shippedTexts } from "../../../src/iface/index";
import { gmRoutes } from "../../../src/play/gm-read";
import { playRoutes } from "../../../src/play/routes";
import { TAP_DEFAULTS } from "../../../src/play/settings";
import { MAP_DEFAULTS } from "../../../src/shared/map-config";
import { type RpeClient, RpeError } from "../../../src/ui/client";
import { keptApp } from "../../../src/ui/kept/app";
import { mountGm } from "../../../src/ui/kept/gm/mount";
import { mountMoney } from "../../../src/ui/kept/money";
import type { GmPlace } from "../../../src/ui/kept/gm/section";
import { webHost } from "../../../src/ui/kept/host";
import { createStore } from "../../../src/ui/store";
import { callRoute } from "../../app/call";
import { CHAT, makeBed, USER } from "../../play/bed";
import type { WorldDoc } from "../../../src/shared/world";
import { handTimers } from "./bed";
import { openPage, type Page, type PageElement } from "./dom";
import { button, until, words } from "./play/mount";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

const COMPANY = "alder_automotive_co";

/** RPE as the GM view reaches it, and each call made of it. */
interface GmRpe {
  client: Pick<RpeClient, "call" | "follow">;
  asked: { key: string; query: unknown }[];
}

/** RPE as the GM view reaches it: the settings it bounds its edits by, the chat's state, its world (as `world` makes it), and the GM's parts, each as the route answers. */
async function gmRpe(world: (doc: WorldDoc) => WorldDoc = (doc) => doc, settingsReady?: Promise<void>): Promise<GmRpe> {
  const bed = await makeBed();
  const { doc } = await bed.plays("modern_slice_of_life");
  const parts = gmRoutes({ store: bed.store, settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }), texts: () => shippedTexts(), writeChatSetting: async () => {} }).find((r) => r.path === "/api/v1/chats/:chat/gm/parts/:part");
  if (parts === undefined) throw new Error("RPE serves no GM parts route");
  const asked: { key: string; query: unknown }[] = [];
  const call = async (key: string, params: Record<string, string>, options?: { query?: Record<string, string>; body?: unknown }): Promise<unknown> => {
    asked.push({ key, query: options?.query });
    if (key === "GET /api/v1/settings/values") {
      if (settingsReady) await settingsReady;
      return { values: { "engine.maxEditOps": 64, "taps.maxThingsPerFix": 50 }, meta: { "things.maxTidyFindings": { takes: { least: 1 } } } };
    }
    if (key === "POST /api/v1/chats/:chat/taps") {
      const taps = playRoutes(bed.service).find(r => r.path === "/api/v1/chats/:chat/taps");
      if (!taps) throw new Error("RPE serves no taps route");
      return callRoute(taps, { params, body: options?.body, user: USER });
    }
    if (key === "GET /api/v1/chats/:chat/state") return JSON.parse(JSON.stringify(await bed.state({}, USER, params.chat)));
    if (key === "GET /api/v1/chats/:chat/gm/parts/:part") return JSON.parse(JSON.stringify(await callRoute(parts, { params, query: options?.query ?? {}, user: USER })));
    if (key === "GET /api/v1/chats/:chat/turns") return { turns: [], next: null };
    if (key === "GET /api/v1/worlds/:world") return JSON.parse(JSON.stringify({ world: world(doc), packKinds: {} }));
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

describe("the GM view's Entities, Money and Orgs", () => {
  test("Entities opens a person before settings arrive and enables edits only once they do", async () => {
    const limits = Promise.withResolvers<void>();
    const rpe = await gmRpe(undefined, limits.promise);
    const root = page.document.createElement("div");
    page.document.body.append(root);
    const place = createStore<GmPlace>({ section: null, id: null });
    const remove = () => root.querySelectorAll('[data-lre-gm-entity="danny_okafor"] button').find(b => words(b) === "Remove from the world");
    let stop!: () => void;
    try {
      await act(() => {
        stop = mountGm(root as unknown as HTMLElement, { client: rpe.client, chat: CHAT, host: webHost({ revokeMs: () => 1000 }),
          timers: handTimers(), settings: () => ({ toastsShown: 3, errorToastMs: 1000, toastMs: 1000 }), openBuild() {}, open() {}, place });
      });
      await until("the first Entities page", () => words(root).includes("Load more"));
      await act(() => button(root, "Load more").click());
      await until("Entities before settings", () => row(root, "danny_okafor") !== null);
      await act(() => row(root, "danny_okafor")?.click());
      await until("Danny's page before settings", () => remove() !== undefined);
      expect(rpe.asked.filter(a => a.key.includes("/settings"))).toEqual([{
        key: "GET /api/v1/settings/values", query: { chat: CHAT, under: "engine.maxEditOps,taps.maxThingsPerFix,things.maxTidyFindings", meta: true },
      }]);
      expect(remove()?.disabled).toBe(true);
      await act(() => remove()?.click());
      expect(rpe.asked.some(a => a.key.endsWith("/taps"))).toBe(false);
      limits.resolve();
      await until("edits enabled", () => remove()?.disabled === false);
      await act(() => remove()?.click());
      await until("Undo for the edit", () => words(root.querySelector("[data-lre-gm-notice]")).includes("Undo"));
      expect(rpe.asked.filter(a => a.key.endsWith("/taps"))).toHaveLength(1);
    } finally { limits.resolve(); stop?.(); root.remove(); }
  });

  test("GM borrows the chat follower and starts Money while settings are pending", async () => {
    const limits = Promise.withResolvers<void>();
    const rpe = await gmRpe(undefined, limits.promise);
    const root = page.document.createElement("div");
    page.document.body.append(root);
    const timers = handTimers();
    const host = webHost({ revokeMs: () => 1000 });
    const settings = () => ({ toastsShown: 3, errorToastMs: 1000, toastMs: 1000 });
    const shared = keptApp({ client: rpe.client, chat: createStore<string | null>(CHAT), mode: "play", host, timers, settings });
    const place = createStore<GmPlace>({ section: "money", id: null });
    const client: GmRpe["client"] = {
      follow() { throw Error("Second chat follower"); },
      call: rpe.client.call,
    };
    let stop!: () => void;
    try {
      await act(() => {
        stop = mountGm(root as unknown as HTMLElement, { client, shared, chat: CHAT, host: webHost({ revokeMs: () => 1000 }),
          timers, settings, openBuild() {}, open() {}, place });
      });
      await until("Money before settings", () => row(root, COMPANY) !== null);
      expect(words(root)).toContain("Money");
      expect(rpe.asked.filter(a => a.key.endsWith("/state"))).toHaveLength(1);
      expect(rpe.asked.filter(a => a.key.endsWith("/activity"))).toHaveLength(1);
      limits.resolve();
      await until("Money with settings", () => row(root, COMPANY) !== null);
    } finally { limits.resolve(); stop?.(); shared.stop(); host.dispose(); root.remove(); }
  });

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

/** Cast → Money for `party`, mounted in a fresh root as the Cast page's slot mounts it. */
async function castMoney(rpe: GmRpe, party: string) {
  const root = page.document.createElement("div");
  page.document.body.append(root);
  let stop = (): void => undefined;
  await act(() => {
    stop = mountMoney(root as unknown as HTMLElement, { client: rpe.client, chat: CHAT, party, host: webHost({ revokeMs: () => 1000 }), timers: handTimers(), settings: () => ({ toastsShown: 3, errorToastMs: 1000, toastMs: 1000 }), openBuild: () => undefined, open: () => undefined });
  });
  return { root, stop };
}

describe("Cast → Money", () => {
  test("a character's person's money, read by id, with the GM's controls; leaving takes it away", async () => {
    const rpe = await gmRpe();
    const { root, stop } = await castMoney(rpe, "danny_okafor");
    await until("Danny's money", () => root.querySelector('[data-lre-kept-money="danny_okafor"] [data-lre-gm-money="danny_okafor"]') !== null);
    expect(rpe.asked.some((a) => a.key === "GET /api/v1/chats/:chat/gm/parts/:part" && (a.query as { ids?: string } | undefined)?.ids === "danny_okafor")).toBe(true);
    expect(words(root)).toContain("Summary");
    await act(() => stop());
    expect(root.children).toHaveLength(0);
    root.remove();
  });

  test("a world that plays without the economy says so in a plain line, with no frame of money", async () => {
    const rpe = await gmRpe((doc) => {
      const { economy: _economy, ...packs } = doc.packs;
      return { ...doc, packs };
    });
    const { root, stop } = await castMoney(rpe, "danny_okafor");
    await until("the line", () => root.querySelector('[data-lre-money-none="world"]') !== null);
    expect(root.querySelector("[data-lre-gm-money]")).toBeNull();
    await act(() => stop());
    root.remove();
  });
});
