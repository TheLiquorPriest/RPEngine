// GM → Edits, mounted from the kept chunk as the GM page mounts it, over RPE's own state and GM parts routes run in this process on a
// starter world (test/play/bed.ts): a time control pressed elsewhere (another tab, Time) shows in Edits once the chat's live view says its
// state changed, with no Refresh; and once the hub says words were dropped, Edits is read again.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { act } from "preact/test-utils";
import { shippedTexts } from "../../../src/iface/index";
import { gmRoutes } from "../../../src/play/gm-read";
import { TAP_DEFAULTS } from "../../../src/play/settings";
import type { LiveEvent } from "../../../src/shared/api";
import { MAP_DEFAULTS } from "../../../src/shared/map-config";
import { type LiveListener, type RpeClient, RpeError } from "../../../src/ui/client";
import { mountGm } from "../../../src/ui/kept/gm/mount";
import type { GmPlace } from "../../../src/ui/kept/gm/section";
import { webHost } from "../../../src/ui/kept/host";
import { createStore } from "../../../src/ui/store";
import { callRoute } from "../../app/call";
import { type Bed, CHAT, makeBed, USER } from "../../play/bed";
import { handTimers } from "./bed";
import { openPage, type Page, type PageElement } from "./dom";
import { until } from "./play/mount";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

/** RPE as the GM view reaches it, the chat's live listeners held so the test can speak for the hub. */
async function edits(): Promise<{ bed: Bed; root: PageElement; listeners: LiveListener[]; stop(): void }> {
  const bed = await makeBed();
  await bed.plays("modern_slice_of_life");
  const parts = gmRoutes({ store: bed.store, settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }), texts: () => shippedTexts(), writeChatSetting: async () => {} }).find((r) => r.path === "/api/v1/chats/:chat/gm/parts/:part");
  if (parts === undefined) throw new Error("RPE serves no GM parts route");
  const call = async (key: string, params: Record<string, string>, options?: { query?: Record<string, string> }): Promise<unknown> => {
    if (key === "GET /api/v1/settings") return { settings: [{ key: "engine.maxEditOps", value: 64 }, { key: "taps.maxThingsPerFix", value: 50 }, { key: "things.maxTidyFindings", value: 20, takes: { least: 1 } }] };
    if (key === "GET /api/v1/chats/:chat/state") return JSON.parse(JSON.stringify(await bed.state({}, USER, params.chat)));
    if (key === "GET /api/v1/chats/:chat/gm/parts/:part") return JSON.parse(JSON.stringify(await callRoute(parts, { params, query: options?.query ?? {}, user: USER })));
    if (key === "GET /api/v1/chats/:chat/turns") return { turns: [], next: null };
    if (key === "GET /api/v1/chats/:chat/halted") return { halted: [] };
    throw new RpeError(404, `No route ${key}.`);
  };
  const listeners: LiveListener[] = [];
  const follow: RpeClient["follow"] = (_chat, listener) => {
    listeners.push(listener);
    queueMicrotask(() => listener.reset());
    return () => undefined;
  };
  const root = page.document.createElement("div");
  page.document.body.append(root);
  const place = createStore<GmPlace>({ section: "edits", id: null });
  let stop = (): void => undefined;
  await act(() => {
    stop = mountGm(root as unknown as HTMLElement, { client: { call: call as RpeClient["call"], follow }, chat: CHAT, host: webHost({ revokeMs: () => 1000 }), timers: handTimers(), settings: () => ({ toastsShown: 3, errorToastMs: 1000, toastMs: 1000 }), openBuild: () => undefined, open: () => undefined, place });
  });
  return { bed, root, listeners, stop: () => (stop(), root.remove()) };
}

const editRows = (root: PageElement): number => root.querySelectorAll('[role="listitem"]').filter((row) => row.closest("[data-lre-gm-edits]") !== null).length;
const STATE: LiveEvent = { chat: CHAT, seq: 1, kind: "state", key: "state", at: 0, data: {} };

describe("GM → Edits", () => {
  test("a time control pressed elsewhere shows once the chat says its state changed, and again after words were dropped, without Refresh", async () => {
    const { bed, root, listeners, stop } = await edits();
    await until("Edits", () => root.querySelector("[data-lre-gm-edits]") !== null && (root.textContent ?? "").includes("No edit of yours is in force."));

    // Pause the clock as another tab would: RPE records it as his edit and tells the chat its state changed.
    const paused = await bed.service.time(USER, CHAT, { control: "pause", scope: { all: true }, to: true });
    expect(paused.undo).not.toBeNull();
    await act(() => {
      for (const l of listeners) l.events([STATE], null);
    });
    await until("the pause in Edits", () => editRows(root) === 1);

    // Resume it; the hub drops the word of it for this page and says only that words were dropped.
    await bed.service.time(USER, CHAT, { control: "pause", scope: { all: true }, to: false });
    await act(() => {
      for (const l of listeners) l.events([], { from: 2, to: 2 });
    });
    await until("the resume in Edits", () => editRows(root) === 2);

    await act(() => stop());
  });
});
