// The Play page, as the shells' page switch shows it, drawn by Preact in a page of its own (../dom.ts)
// against recorded answers of RPE's routes (recorded.ts, bed.ts): today's HUD strip and today's Play
// with every pack's panel, on the chat's state as RPE gives it; a newer state after the chat's live
// view says it changed; and nothing left behind once the page is left. On RPE's own routes: served.test.tsx.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { act } from "preact/test-utils";
import { chatFrame, type FrameEnv } from "../../../../src/ui/chat";
import { surface as hud } from "../../../../src/ui/chat/surfaces/hud";
import { surface as marker } from "../../../../src/ui/chat/surfaces/working";
import { webHost } from "../../../../src/ui/kept/host";
import { createStore } from "../../../../src/ui/store";
import { createUiSettings } from "../../../../src/ui/ui-settings";
import { cashText } from "../../../../src/frontend/hud";
import { UI_PACKS } from "../../../../src/frontend/packs";
import { buildCatalog } from "../../../../src/frontend/ui-registry";
import type { StateView } from "../../../../src/shared/state-view";
import { type HandTimers, handTimers } from "../bed";
import { openPage, type Page, PageElement } from "../dom";
import { ACTIVITY, activityPage, type RecordedRpe, recordedRpe, stopReply, trace } from "./bed";
import { button, leave, openPlay, until, words } from "./mount";
import { CHAT, LATER, recordedView, refused } from "./recorded";

let page: Page;
beforeAll(() => {
  page = openPage();
  // A browser whose canvas draws nothing: the map panel paints on a 2D canvas, which this page has not.
  Object.assign(PageElement.prototype, { getContext: () => null });
});
afterAll(() => {
  Reflect.deleteProperty(PageElement.prototype, "getContext");
  page.close();
});

/** The Play page for `chat` in a fresh root, as the page switch shows it. */
async function open(rpe: RecordedRpe, timers: HandTimers, chat = CHAT): Promise<PageElement> {
  return (await openPlay(page.document, rpe.client, timers, chat)).root;
}

/** Goes to a destination of Play's bar, and to one of its tabs where it has several. */
async function goTo(root: PageElement, dest: string, tab?: string): Promise<void> {
  await act(() => button(root.querySelector(".lre-play .lre-bottomnav") as PageElement, dest).click());
  if (tab !== undefined) await act(() => button(root.querySelector(".lre-play-tabs") as PageElement, tab).click());
  await until(`${tab ?? dest}`, () => root.querySelector(".lre-play-host") !== null);
}

/** The HUD's values as the state holds them: the time, the place, the weather and the cash. */
function hudValues(view: StateView): string[] {
  const hud = view.hud;
  if (hud === null) throw new Error("The recorded state has no HUD");
  return [hud.clock.label, hud.place?.name ?? "", hud.weather ?? "", cashText(hud.cash) ?? ""];
}

const FIRST = await recordedView();
const SECOND = await recordedView({ at: LATER });
/** Invented sentence of RPE's for what it does not serve; RPE's own come from its guidance files. */
const NOT_SERVED = "RPE does not play this from a panel yet.";

describe("the Play page", () => {
  test("mounts on the chat's state: one scene card with the player's values, and a panel for every pack the state holds, each through its pack's own component", async () => {
    const rpe = recordedRpe(CHAT, FIRST);
    rpe.answer = (_route, message) => refused(message.reqId, NOT_SERVED);
    const root = await open(rpe, handTimers());
    await until("the HUD", () => root.querySelector(".rpe-play-hud .lre-hud") !== null);
    const scene = words(root.querySelector(".lre-play-scene"));
    expect(scene).toContain("Player Lens");
    for (const value of hudValues(FIRST)) {
      expect(scene.split(value)).toHaveLength(2);
      expect(words(root.querySelector(".lre-hud"))).not.toContain(value);
    }

    const shown = new Set<string>();
    const look = (): void => {
      for (const host of root.querySelectorAll(".lre-play-host")) {
        // Each panel draws something of its own in its host.
        if (host.children.length > 0) shown.add(host.getAttribute("data-lre-panel-host") ?? "");
      }
    };
    look();
    const dests = root.querySelectorAll(".lre-play .lre-bottomnav button").map(words);
    for (const dest of dests) {
      await goTo(root, dest);
      look();
      for (const tab of (root.querySelector(".lre-play-tabs")?.querySelectorAll("button") ?? []).map(words)) {
        await goTo(root, dest, tab);
        look();
      }
    }
    const catalog = buildCatalog(UI_PACKS);
    const held = catalog.panels.filter((panel) => !panel.id.startsWith("core.") && FIRST.panels[panel.id] !== undefined && FIRST.panels[panel.id] !== null).map((panel) => panel.id);
    expect(held.length).toBeGreaterThan(0);
    expect([...shown].filter((id) => !id.startsWith("core.")).sort()).toEqual([...held].sort());
    // Every pack whose panel the state holds and today's frontend draws: the weather's is shown in the HUD alone, and with the tabletop rules on in the recorded chat, You is d20's sheet, not the sheets pack's.
    expect(new Set(held.map((id) => id.split(".")[0]))).toEqual(new Set(["calendar", "space", "economy", "gear", "vehicles", "castlife", "d20", "story", "orgs"]));
    expect(shown.has("core.scene") && shown.has("core.journal")).toBe(true);
    await leave(root);
  });

  test("a newer state, read once the chat's live view says the state changed, replaces the first", async () => {
    const rpe = recordedRpe(CHAT, FIRST);
    rpe.answer = (_route, message) => refused(message.reqId, NOT_SERVED);
    const root = await open(rpe, handTimers());
    const [time] = hudValues(FIRST);
    const [later] = hudValues(SECOND);
    await until("the first state's time", () => words(root.querySelector(".lre-play-scene")).includes(time as string));
    rpe.state = SECOND;
    rpe.publish([{ kind: "state", data: {} }]);
    await until("the newer state's time", () => words(root.querySelector(".lre-play-scene")).includes(later as string));
    expect(words(root.querySelector(".lre-play-scene"))).not.toContain(time as string);
    await leave(root);
  });

  test("the HUD opens this chat’s Live and confirms a separate, single Stop only while its turn still owns the line", async () => {
    const rpe = recordedRpe(CHAT, FIRST);
    let stopped = true;
    const post = "POST /api/v1/chats/:chat/turns/:turn/stop";
    let active = activityPage(CHAT, "turn-1");
    const operations = new Set<string>();
    rpe.answer = (key, _, query) => {
      if (key !== post) return active;
      const result = stopReply(query, stopped ? "effective" : "refused");
      operations.add(result.receipt.op);
      return result;
    };
    const { root, route } = await openPlay(page.document, rpe.client, handTimers(), CHAT);
    try {
      await until("HUD", () => !!root.querySelector(".lre-hud"));
      const start = { kind: "run_started", run: "turn", lead: "author" } satisfies import("../../../../src/shared/api").TraceEvent;

      const line = () => root.querySelector('.lre-hud [data-lre-activity="running"]');
      const stop = () => root.querySelector('.lre-hud [data-lre-activity="stop"]')!;
      const sent = () => rpe.asked.filter((a) => a.key === post);
      await until("the active turn", () => !!line());
      expect(words(line())).toContain("Author");
      await act(() => line()!.click());
      expect(route()).toMatchObject({ page: "live", chat: CHAT });
      page.window.answer = false;
      await act(() => stop().click());
      expect(sent()).toHaveLength(0);
      page.window.answer = true;
      await act(() => {
        stop().click();
        active = activityPage(CHAT, "turn-1", "run-1", "replacement");
        rpe.publish([trace(CHAT, 2, start, undefined, "run-1", "turn-1", "replacement")]);
      });
      expect(sent()).toHaveLength(0);
      await until("same turn replaced", () => !!stop() && !stop().disabled);
      await act(() => {
        stop().click();
        active = activityPage(CHAT, "turn-2", "next");
        rpe.publish([trace(CHAT, 3, start, undefined, "next", "turn-2")]);
      });
      expect(sent()).toHaveLength(0);
      await until("different turn", () => !!stop() && !stop().disabled);
      await act(() => { stop().click(); stop().click(); });
      await until("Stop receipt", () => words(root).includes("Stop requested."));
      expect(sent()).toEqual([{ key: post, chat: CHAT, turn: "turn-2", singleAttempt: true, body: undefined,
        query: { run: "next", generation: "gen", confirmTurn: "turn-2", epoch: "path", attempt: "attempt", rev: "active", op: expect.any(String) } }]);
      expect(stop().disabled).toBe(true);
      active = activityPage(CHAT, "turn-3", "third");
      await act(() => rpe.publish([trace(CHAT, 4, start, undefined, "third", "turn-3")]));
      await until("third turn", () => !!stop() && !stop().disabled);
      stopped = false;
      await act(() => stop().click());
      await until("negative receipt", () => words(root).includes("No turn was stopped."));
      expect(sent()).toHaveLength(2);
      expect(operations.size).toBe(2);
      // The successful stop can take down the line before the route answers.
      const receipt = Promise.withResolvers<void>();
      active = activityPage(CHAT, "turn-4", "last", "gen");
      rpe.answer = (key, _, query) => key === post ? receipt.promise.then(() => stopReply(query)) : active;
      await act(() => rpe.publish([trace(CHAT, 5, start, undefined, "last", "turn-4")]));
      await until("last turn", () => !!stop() && !stop().disabled);
      await act(() => stop().click());
      const outcome = { status: "stopped", released: false, usage: { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } satisfies import("../../../../src/shared/api").RunOutcome;
      await act(() => rpe.publish([trace(CHAT, 6, { kind: "run_ended", outcome }, undefined, "last", "turn-4")]));
      expect(line()).toBeNull();
      receipt.resolve();
      await until("late Stop receipt", () => words(root).split("Stop requested.").length === 3);
      active = activityPage(CHAT, "turn-5", "fifth");
      rpe.answer = (key, _, query) => key === post ? stopReply(query, "uncertain") : active;
      await act(() => rpe.reset());
      await until("uncertain turn", () => !!stop() && !stop().disabled);
      await act(() => stop().click());
      await until("uncertain Stop", () => words(root).includes("uncertain"));
      expect(stop().disabled).toBe(true);
      expect(sent()).toHaveLength(4);
    } finally {
      page.window.answer = true;
      await leave(root);
    }
    expect(rpe.followers()).toBe(0);
  });

  test("compact HUD keeps the warning count and time", async () => {
    const rpe = recordedRpe(CHAT, FIRST);
    const active = activityPage(CHAT, "turn-1", "run-1", "gen");
    active.active[0]!.waits = ["a", "b"].map(id => ({
      scope: active.active[0]!.scope, what: "turn", run: "run-1", id, rev: "1", since: 1, agent: { id: "lead", definition: "author" }, reason: { on: "approval", id, call: "c" },
    }));
    rpe.answer = () => active;
    const width = page.window.innerWidth;
    page.window.innerWidth = 360;
    const root = await open(rpe, handTimers());
    try {
      await until("HUD", () => !!root.querySelector(".lre-hud"));
      const ask = { tool: "edit", lane: "gm", callId: "c" };
      rpe.publish([
        trace(CHAT, 1, { kind: "run_started", run: "turn", lead: "author" }),
        trace(CHAT, 2, { kind: "approval_asked", ...ask, question: "a" }),
        trace(CHAT, 3, { kind: "approval_asked", ...ask, question: "b" }),
      ]);
      await until("compact warning", () => !!root.querySelector('.lre-hud [data-tone="warn"]'));
      const line = root.querySelector('.lre-hud [data-lre-activity="running"]')!;
      expect(words(line)).toStartWith("2");
      expect(words(line.querySelector(".lre-activity-time"))).toEndWith(" s");
      expect(line.getAttribute("aria-label")).toContain("Waiting on you (2)");
      expect(line.querySelector("button")).toBeNull();
      rpe.answer = () => { throw Error("expired"); };
      rpe.reset();
      await until("expired inventory", () => words(root.querySelector(".lre-hud")).includes("expired"));
      expect(root.querySelector('.lre-hud [data-lre-activity="stop"]')).toBeNull();
      expect(words(root)).not.toContain("Waiting on you");
    } finally {
      page.window.innerWidth = width;
      await leave(root);
    }
  });

  test("the extension marker follows the shared run through release, row reuse, unrelated ends and cleanup", async () => {
    const rpe = recordedRpe(CHAT, FIRST);
    const late = Promise.withResolvers<unknown>();
    const active = activityPage(CHAT, "turn-1", "run-1", "gen");
    const turn = { id: "turn-1", status: "running", onPath: true, message: "reply", timings: { released: 3 }, runs: [{ kind: "new", status: "running", timings: { released: 3, ended: null } }] };
    rpe.answer = key => key === ACTIVITY ? active : { turns: [turn] };
    const host = webHost({ revokeMs: () => 1000 });
    const chat = createStore<string | null>(CHAT);
    const opened: unknown[] = [];
    const env: FrameEnv = {
      client: {
        ...rpe.client, state: createStore({ phase: "idle" }), missing: createStore(null), preparing: createStore(new Map()),
        raw: async () => "", rawJson: async () => { throw Error("Unexpected request"); }, rphTransport: async () => { throw Error("Unexpected connection"); }, rawBytes: async () => ({ bytes: new Uint8Array(), contentType: null }),
        connect() {}, reconnect() {}, close() {}, onReset: () => () => undefined,
      },
      host: { ...host, get ui(): never { throw new Error("unexpected float"); } },
      chat, settings: createUiSettings(null), timers: handTimers(), open: (route) => opened.push(route), kept: () => import("../../../../src/ui/kept/chunk"),
    };
    const frame = chatFrame(env, [marker, hud]);
    const surface = frame.surfaces.current()[0];
    if (surface?.placement !== "dom-decorator") throw new Error("missing reply decorator");
    const { options } = surface;
    const first = document.createElement("div");
    const second = document.createElement("div");
    const anchor = (id: string) => ({ scope: `message:${id}:bubble:body-after`, mount: options.mount, liveAnchorId: id });
    let release: void | (() => void) = undefined;
    const unmount = options.render?.(first, anchor("reply"));
    const remove = options.render?.(second, anchor("reply"));
    try {
      await until("one follower", () => rpe.followers() === 1);
      const float = frame.surfaces.current().find((s) => s.placement === "float-widget");
      if (!float || float.placement !== "float-widget") throw new Error("missing HUD");
      const pill = document.createElement("div");
      release = float.render({ root: pill, setSize() {}, setVisible() {}, setFullscreen() {}, destroy() {} });
      const start = trace(CHAT, 1, { kind: "run_started", run: "turn", lead: "author" });
      rpe.publish([start, { kind: "released", data: { run: "other", at: 2 } }]);
      await until("the extension HUD", () => !!pill.querySelector('[data-lre-activity="running"]'));
      expect(first.textContent).toBe("");
      pill.querySelector<HTMLButtonElement>('[data-lre-activity="running"]')!.click();
      expect(opened.pop()).toEqual({ page: "live", chat: CHAT });
      const following = rpe.followers();
      rpe.publish([{ kind: "released", data: { run: "run-1", at: 3 } }]);
      await until("released reply", () => !!first.querySelector("button"));
      expect(second.textContent).toBe("");
      expect(rpe.followers()).toBe(following);
      options.update?.(first, anchor("different"));
      expect(first.textContent).toBe("");
      second.querySelector("button")!.click();
      expect(opened).toEqual([{ page: "live", chat: CHAT }]);
      const outcome = { status: "released", released: true, usage: { calls: 1, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } } satisfies import("../../../../src/shared/api").RunOutcome;
      rpe.publish([trace(CHAT, 4, { kind: "run_ended", outcome }, undefined, "other")]);
      expect(second.textContent).toContain("Live");
      rpe.publish([trace(CHAT, 5, { kind: "run_ended", outcome })]);
      expect(second.textContent).toBe("");
      release?.();
      release = undefined;
      rpe.answer = () => late.promise;
      rpe.publish([start, { kind: "released", data: { run: "run-1", at: 6 } }]);
      chat.set(null);
      late.resolve(active);
      await until("late result", () => true);
      expect(second.textContent).toBe("");
      expect(rpe.asked.some(c => c.key.endsWith("/:turn") || c.key.endsWith("/live/runs"))).toBe(false);
    } finally {
      release?.();
      unmount?.();
      remove?.();
      frame.stop();
      host.dispose();
    }
    expect(rpe.followers()).toBe(0);
  });

  test("leaving the page leaves nothing behind: no follower, no handler, no timer, no stylesheet, and nothing more asked", async () => {
    const rpe = recordedRpe(CHAT, FIRST);
    rpe.answer = (_route, message) => refused(message.reqId, NOT_SERVED);
    const timers = handTimers();
    const root = await open(rpe, timers);
    await until("the HUD", () => root.querySelector(".lre-hud") !== null);
    expect({ followers: rpe.followers(), styles: page.document.head.querySelectorAll("style").length }).toEqual({ followers: 1, styles: 1 });
    await leave(root);
    const asked = rpe.asked.length;
    rpe.publish([{ kind: "state", data: {} }]);
    timers.advance(60_000);
    await until("nothing more", () => true);
    expect({ followers: rpe.followers(), asked: rpe.asked.length, waiting: timers.waiting(), listening: page.listening(), styles: page.document.head.querySelectorAll("style").length, drawn: root.childNodes.length }).toEqual({ followers: 0, asked, waiting: 0, listening: 0, styles: 0, drawn: 0 });
  });
});
