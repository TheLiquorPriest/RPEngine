// The realities on the World, GM and Map pages, as drawn (plan §6.6): a chat of one reality shows no picker and no note; with more, the
// picker offers each, the scene's first, a pick the chat no longer holds falls back to the scene's, and while another is shown the page
// says it only looks; Browse names where one away went and, looking into another reality, offers no search. Every name is invented.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { type App, AppContext as KeptContext } from "../../src/frontend/app";
import { LookingNote, RealityNamed, RealityPicker, type RealityOffered, realityLook } from "../../src/frontend/realities";
import { shippedTexts } from "../../src/iface/index";
import { MapPanel } from "../../src/packs/space/ui/map";
import { gmRoutes } from "../../src/play/gm-read";
import { TAP_DEFAULTS } from "../../src/play/settings";
import { MAP_DEFAULTS } from "../../src/shared/map-config";
import { AppContext, type UiApp } from "../../src/ui/app";
import { type RpeClient, RpeError } from "../../src/ui/client";
// The kept client first: it lists the call files, which the things calls are one of.
import { Refusal } from "../../src/ui/kept/client";
import { calls as thingsCalls } from "../../src/ui/kept/calls/things";
import { mountGm } from "../../src/ui/kept/gm/mount";
import { webHost } from "../../src/ui/kept/host";
import { keptMapHand } from "../../src/ui/kept/maps";
import { GmPage } from "../../src/ui/pages/gm";
import { WorldPage } from "../../src/ui/pages/world";
import { BrowseView, type BrowseViewProps } from "../../src/ui/pages/world/browse";
import { NO_FILTER } from "../../src/ui/pages/world/read";
import { callRoute } from "../app/call";
import { CHAT as PLAYED, makeBed, USER } from "../play/bed";
import { handTimers } from "./kept/bed";
import { openPage, type PageElement } from "./kept/dom";
import { until } from "./kept/play/mount";
import { worldAt } from "./recorded";
import { banners, elements, expand, textOf } from "./vnodes";

const HOLLOW: RealityOffered = { id: "r1", name: "The Hollow", world: "The Hollow", scene: true };
const MIRROR: RealityOffered = { id: "r2", name: "The Mirror", world: "Mirror Vale", scene: false };

describe("the realities a page offers", () => {
  test("a chat of one reality shows no picker and no note, whatever was picked", () => {
    const look = realityLook([HOLLOW], "r2");
    expect(look).toEqual({ shown: null, looking: false, named: null });
    expect(expand(h(RealityPicker, { offered: [HOLLOW], look, onPick: () => undefined }))).toBeNull();
    expect(expand(h(LookingNote, { look }))).toBeNull();
  });

  test("with more, the scene's is shown first and by default, another is looked into when picked, and a pick no longer held falls back to the scene's", () => {
    const offered = [HOLLOW, MIRROR];
    expect(realityLook(offered, null)).toMatchObject({ shown: "r1", looking: false });
    expect(realityLook(offered, "r3")).toMatchObject({ shown: "r1", looking: false });
    const look = realityLook(offered, "r2");
    expect(look).toMatchObject({ shown: "r2", looking: true });
    const picked: string[] = [];
    const picker = expand(h(RealityPicker, { offered, look, onPick: (id: string) => picked.push(id) }));
    expect(elements(picker).filter((e) => e.type === "option").map((e) => textOf(e.props.children))).toEqual(["The Hollow (the scene)", "The Mirror · Mirror Vale"]);
    const note = banners(expand(h(LookingNote, { look })));
    expect(note.map((b) => b.title)).toEqual(["Looking at The Mirror"]);
    expect(note[0]?.text).toContain("The scene is in The Hollow");
    expect(expand(h(LookingNote, { look: realityLook(offered, null) }))).toBeNull();
  });

  test("the Map's bar names the reality its map is of, in the picker's words: the scene's at first, the one looked into once picked; nothing for a chat of one reality", () => {
    const offered = [HOLLOW, MIRROR];
    expect(textOf(expand(h(RealityNamed, { look: realityLook(offered, null) })))).toBe("The Hollow (the scene)");
    const looked = expand(h(RealityNamed, { look: realityLook(offered, "r2") }));
    expect(textOf(looked)).toBe("The Mirror · Mirror Vale");
    expect(elements(looked)[0]?.props["data-reality-shown"]).toBe("r2");
    expect(expand(h(RealityNamed, { look: realityLook([HOLLOW], null) }))).toBeNull();
  });
});

describe("Browse looking into another reality", () => {
  const props = (over: Partial<BrowseViewProps>): BrowseViewProps => ({
    kind: "people",
    onKind: () => undefined,
    filter: NO_FILTER,
    onFilter: () => undefined,
    draft: "",
    onDraft: () => undefined,
    words: "",
    onSearch: () => undefined,
    onClear: () => undefined,
    searchKind: "any",
    onSearchKind: () => undefined,
    list: {
      items: [{ ref: "entity:wren", id: "wren", name: "Wren Ashdown", what: "Person", where: "place:mill", whereName: "The mill", place: "place:mill", placeName: "The mill", tier: "principal", gone: true, away: "The Mirror", open: null, stage: null }],
      total: 1,
      more: false,
      loading: false,
      problem: null,
      onMore: () => undefined,
    },
    found: { reply: null, loading: false, problem: null, onAll: () => undefined },
    onDetail: () => undefined,
    onTree: () => undefined,
    ...over,
  });

  test("one away is named away, with where they went, not gone", () => {
    const row = elements(expand(h(BrowseView, props({})))).find((e) => e.type === "li" && e.props["data-ref"] === "entity:wren");
    const text = textOf(row?.props.children);
    expect(text).toContain("away in The Mirror");
    expect(text).not.toContain("gone");
  });

  test("no search is offered, and why is said", () => {
    const tree = expand(h(BrowseView, props({ noSearch: "Search finds in the scene's reality: pick it to search." })));
    expect(elements(tree).some((e) => e.type === "form")).toBe(false);
    expect(textOf(tree)).toContain("Search finds in the scene's reality");
    expect(elements(expand(h(BrowseView, props({})))).some((e) => e.type === "form")).toBe(true);
  });
});

describe("what the pages send and ask where realities are concerned", () => {
  test("the map's every change says the reality it shows, where it names one, and says none where it does not", async () => {
    const bodies: unknown[] = [];
    const client = { call: (async (_key: string, _params: unknown, options?: { body?: unknown }) => (bodies.push(options?.body), { undo: "edit-1", advised: [] })) as RpeClient["call"] };
    const hand = keptMapHand(client, () => undefined);
    await hand.move(PLAYED, "mill", "wren", [2, 3], "r1");
    await hand.paint(PLAYED, "mill", [{ symbol: "#", squares: [[1, 1]] }], "r1");
    await hand.lay(PLAYED, "mill", { width: 4, height: 4, feet: 5 }, "r1");
    await hand.move(PLAYED, "mill", "wren", [2, 3], null);
    expect(bodies.map((b) => (typeof b === "object" && b !== null && "reality" in b ? b.reality : "none"))).toEqual(["r1", "r1", "r1", "none"]);
  });

  test("a chat of one reality makes no request for its realities from the World, GM or Map page", async () => {
    const bed = await makeBed();
    const page = openPage();
    try {
      await bed.plays("modern_slice_of_life");
      const state = await bed.state();
      expect("realities" in state).toBe(false);
      const parts = gmRoutes({ store: bed.store, settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }), texts: () => shippedTexts(), writeChatSetting: async () => {} }).find((r) => r.path === "/api/v1/chats/:chat/gm/parts/:part");
      if (parts === undefined) throw new Error("RPE serves no GM parts route");
      const asked: string[] = [];
      const pages: Record<string, string>[] = [];
      const call = async (key: string, params: Record<string, string>, options?: { query?: Record<string, string> }): Promise<unknown> => {
        asked.push(key);
        if (key === "GET /api/v1/settings") return { settings: [{ key: "engine.maxEditOps", value: 64 }, { key: "taps.maxThingsPerFix", value: 50 }, { key: "things.maxTidyFindings", value: 20, takes: { least: 1 } }] };
        if (key === "GET /api/v1/chats/:chat/state") return JSON.parse(JSON.stringify(state));
        if (key === "GET /api/v1/chats/:chat/gm/parts/:part") {
          if (params.part === "roster" || params.part === "entities" && !options?.query?.ids) pages.push({ part: params.part, ...options?.query });
          return JSON.parse(JSON.stringify(await callRoute(parts, { params, query: options?.query ?? {}, user: USER })));
        }
        if (key === "GET /api/v1/chats/:chat/turns") return { turns: [], more: false };
        if (key === "GET /api/v1/chats/:chat/world") return worldAt("world", 1);
        throw new RpeError(404, `No route ${key}.`);
      };
      const client = { call: call as RpeClient["call"], follow: ((_chat: string, listener: { reset(): void }) => (queueMicrotask(() => listener.reset()), () => undefined)) as unknown as RpeClient["follow"] };
      // The World page's things browser is another kept view, which asks nothing of realities: it is left out here.
      const app = { client, kept: async () => ({ mountGm, mountThings: () => () => undefined }), keptHost: () => webHost({ revokeMs: () => 1000 }), timers: handTimers(), go: () => undefined } as unknown as UiApp;
      const realities: string[] = [];
      const hand = { realities: async () => (realities.push("map"), []), look: async () => state } as unknown as App["maps"];
      const root = page.document.createElement("div") as PageElement;
      page.document.body.append(root);
      await act(() => {
        render(
          h(AppContext.Provider, { value: app }, h("div", {}, h(GmPage, { chat: PLAYED }), h(WorldPage, { chat: PLAYED, at: ["world"] }), h(KeptContext.Provider, { value: { maps: hand } as unknown as App }, h(MapPanel, { chatId: PLAYED, view: null, state, send: async () => ({}) as never })))),
          root as unknown as HTMLElement,
        );
      });
      // The GM view has read the chat's state and its people; the World page its turns and its tree.
      await until("the GM view's people", () => root.querySelector("[data-lre-gm-people]") !== null);
      await until("a bounded entity read", () => pages.length > 0);
      expect(pages).toEqual([{ part: "entities", limit: "50", includeGone: "false" }]);
      expect(root.textContent).toContain("GM Objective Lens");
      expect(asked).toContain("GET /api/v1/chats/:chat/turns");
      expect(asked.filter((key) => key === "GET /api/v1/chats/:chat/realities")).toEqual([]);
      expect(realities).toEqual([]);
      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
      await bed.close();
    }
  });

  test("the lean things list and on-demand pickers use separate reads in the selected reality", async () => {
    const asked: unknown[] = [];
    const client = { call: (async (key, _params, options) => {
      asked.push([key, options?.query]);
      return {};
    }) as RpeClient["call"] };
    const ctx = { client, chat: () => PLAYED, world: () => "port", reality: () => "r2", looking: () => true };
    const request = { type: "lre.things", scope: "gm", chatId: PLAYED, op: "list" } as const;
    await thingsCalls.serve(request, ctx);
    expect(asked).toEqual([["GET /api/v1/chats/:chat/gm/things", { reality: "r2" }]]);
    await thingsCalls.serve({ ...request, picks: true }, ctx);
    expect(asked[1]).toEqual(["GET /api/v1/chats/:chat/gm/things/picks", { reality: "r2" }]);
  });

  test("Keep in the world is neither read nor sent while the GM view looks into another reality than the scene's", async () => {
    const asked: string[] = [];
    const client = { call: (async (key: string) => (asked.push(key), {})) as RpeClient["call"] };
    const ctx = { client, chat: () => PLAYED, world: () => "world-hollow", reality: () => "r2", looking: () => true };
    for (const op of ["made", "keep"] as const) {
      const request = op === "made" ? { type: "lre.things" as const, scope: "gm" as const, chatId: PLAYED, op } : { type: "lre.things" as const, scope: "gm" as const, chatId: PLAYED, op, things: ["lantern"], places: [] };
      expect(await thingsCalls.serve(request as never, ctx).catch((error: unknown) => error)).toBeInstanceOf(Refusal);
    }
    expect(asked).toEqual([]);
  });
});
