// The Assistant page, from invented replies of RPE's talks routes and invented live events: the threads of the chat and of no chat;
// a thread with each kind of entry (his message, one he gave while it worked, the agent's words, a tool call with its
// receipt and an Undo per change); an answer streamed from the live socket and laid after the entries until they are read with it;
// Undo saying what it undid; a message sent while the agent works, and how it joined; an approval ask matched to the chat's waiting
// question and answered; the harness that keeps no threads (503) said in words; and the page's place in both shells.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { PageFor } from "../../src/ui/frame";
import { createStore } from "../../src/ui/store";
import { createUiSettings, UiSettingsContext } from "../../src/ui/ui-settings";
import { browserDeps } from "../../src/ui/roads";
import { createSessions } from "../../src/ui/web-signin";
import { button } from "./kept/play/mount";
import { hashOf, routeOfHash, storedTokens } from "../../src/ui/web";
import { handTimers } from "./kept/bed";
import { openPage, PageEvent } from "./kept/dom";
import { LIVE_JOBS, type ApiRoutes, type LiveEvent } from "../../src/shared/api";
import type { Saved as TalkEntryShown, Page as TalkRead, Head as TalkShown, Work as TalkWork } from "../../src/ui/pages/assistant/wire";
import { advanceWork, emptyWork as blankWork } from "../../src/shared/talk-work";
import { createClient, webConnector, type LiveListener, RpeError } from "../../src/ui/client";
import { PAGES } from "../../src/ui/page-list";
import { type AssistantShown, type Desk, openDesk } from "../../src/ui/pages/assistant/desk";
import { answerParts, changeRows, type Tool, NO_TAIL } from "../../src/ui/pages/assistant/model";
import { AssistantView, type AssistantViewProps } from "../../src/ui/pages/assistant/view";
import { type Asked, askingClient, settle } from "./asking";
import { banners, elements, expand, press, textOf } from "./vnodes";

const CHAT = "chat-harbour";
const AGENT = { id: "assistant", definition: "assistant" };

const cut = { pageGeneration: "reader", asOf: "cut", before: null };
const pin = { generation: "generation", rev: "head", epoch: "epoch" };
const emptyWork = (run: string | null): TalkWork => ({ ...blankWork(run), generation: pin.generation });
function talk(over: Partial<TalkShown> = {}): TalkShown {
  return { ...pin, ...(over.run ? { stoppable: { ...pin, run: over.run } } : {}), id: "talk-1", chat: CHAT, agent: "assistant", opened: 1_000, last: 2_000, state: "open", run: null, first: "Build me a harbour town", ...over };
}

const ENTRIES: TalkEntryShown[] = [
  { revision: "entry", kind: "user", id: "e1", at: 1_000, text: "Build me a harbour town" },
  { revision: "entry", kind: "agent", id: "e2", at: 1_100, agent: AGENT, text: "I will start with **the docks**.", thinking: "He wants a town by the sea." },
  { revision: "entry", kind: "tool", id: "e3", at: 1_200, agent: AGENT, call: "c1", tool: "world_create", arguments: { name: "Saltmere" }, answer: 'Made the world Saltmere.{"receipt":{"changed":["world Saltmere"],"changes":[7,8]}}', changes: [7, 8], undone: [], worded: [{ change: 7, op: "world.create", words: null, unitSize: 1, with: [7] }, { change: 8, op: "world.lore", words: null, unitSize: 1, with: [8] }] },
  { revision: "entry", kind: "tool", id: "e3s", at: 1_210, agent: AGENT, call: "c2", tool: "tool_search", arguments: { words: "list the worlds" }, answer: "worlds_list (worlds): Your worlds.", changes: [], undone: [], worded: [] },
  { revision: "entry", kind: "tool", id: "e3u", at: 1_220, agent: AGENT, call: "c3", tool: "tool_use", arguments: { name: "worlds_list", args: {} }, answer: "Saltmere.", changes: [], undone: [], worded: [] },
  { revision: "entry", kind: "user", id: "e4", at: 1_300, text: "Add a lighthouse too", steer: true },
  { revision: "entry", kind: "user", id: "e4b", at: 1_350, text: "And a breakwater", unanswered: true },
];

function view(shown: AssistantShown, over: Partial<AssistantViewProps> = {}) {
  const pressed: unknown[] = [];
  const props: AssistantViewProps = {
    shown,
    starting: false,
    draft: "",
    inChat: true,
    offline: null,
    onDraft: (text) => pressed.push(["draft", text]),
    onInChat: (v) => pressed.push(["in chat", v]),
    onOpen: (id) => pressed.push(["open", id]),
    onStart: () => pressed.push("start"),
    onSend: () => pressed.push("send"),
    onMore: (list) => pressed.push(["more", list]),
    onEarlier: () => pressed.push("earlier"),
    onStop: () => pressed.push("stop"),
    onClose: () => pressed.push("close"),
    onChanges: (page) => pressed.push(["changes", page.id]),
    onUndo: (change) => pressed.push(["undo", change]),
    onAnswer: (call, go) => pressed.push(["answer", call, go]),
    enterMode: "device",
    touch: false,
    onEnterMode: (mode) => pressed.push(["enter", mode]),
    enterProblem: null,
    drafting: false,
    onDrafting: (to) => pressed.push(["drafting", to]),
    whileBusy: null,
    behind: false,
    onLatest: () => pressed.push("latest"),
    ...over,
  };
  const tree = expand(h(AssistantView, props));
  return { tree, text: textOf(tree), pressed };
}

/** A desk over an asking client, with what it shows now. */
interface TestDesk {
  d: Desk;
  asked: Asked[];
  now(): AssistantShown;
  ask(key: string): Asked;
  reset(): void;
}

function desk(page?: Document | (EventTarget & { hidden: boolean }), shell?: Parameters<typeof openDesk>[5]): TestDesk {
  const { client, asked } = askingClient();
  let shown: AssistantShown | null = null;
  let live: LiveListener;
  const d = openDesk({
    ...client,
    follow(channel, listener) {
      if (channel === CHAT) live = listener;
      return () => {};
    },
  }, CHAT, (next) => (shown = next), undefined, page, shell);
  const now = (): AssistantShown => {
    if (shown === null) throw new Error("The desk showed nothing yet.");
    return shown;
  };
  const ask = (key: string) => {
    const found = asked.filter((a) => a.key === key).at(-1);
    if (found === undefined) throw new Error(`Nothing asked of ${key}`);
    return found;
  };
  return { d, asked, now, ask, reset: () => live.reset() };
}

const piece = (say: string, text?: string): LiveEvent => ({ chat: CHAT, seq: 1, kind: "talk", at: 0, data: { talk: "talk-1", say: say as "content", ...(text === undefined ? {} : { text }) } });
type Trace = Extract<LiveEvent, { kind: "trace" }>;
const record = (seq: number, event: object, helper?: string, session = "talk-1", run = "run-1"): Trace => ({
  chat: CHAT, seq, kind: "trace", at: seq * 1000,
  data: {
    seq, run, generation: pin.generation, scope: { user: "u", chat: CHAT, session }, at: seq * 1000, event,
    ...(helper ? { agent: { id: helper, definition: "reader" }, parent: { agent: AGENT.id, run, call: "pieces" } } : { agent: AGENT }),
  },
}) as Trace;
const WORK = "GET /api/v1/talks/:talk/work";

function writing(run: string, seq = 3): TalkWork {
  // The same runner, model and millisecond are not an identity for consecutive calls.
  const work = advanceWork(emptyWork(run), record(2, { kind: "agent_started" }, undefined, "talk-1", run).data);
  const call = record(3, { kind: "call_started", model: "kite" }, undefined, "talk-1", run);
  return advanceWork(work, { ...call.data, seq });
}

async function opened(running: boolean, work = emptyWork(running ? "run-1" : null), entries = ENTRIES) {
  const t = desk();
  t.ask("GET /api/v1/talks").answer({ items: [], next: null });
  t.d.open("talk-1");
  const read: TalkRead = { talk: talk(running ? { run: "run-1" } : {}), entries, ...cut };
  t.ask("GET /api/v1/talks/:talk").answer(read);
  t.ask(WORK).answer(work);
  await settle();
  return t;
}

function toolOf(t: TestDesk, id = "e3"): Tool {
  const thread = t.now().thread!;
  const entry = thread.entries.find((e) => e.id === id);
  if (entry?.kind !== "tool") throw new Error("Missing tool");
  return thread.drill?.source === entry ? thread.drill.page : entry;
}

const detail = "GET /api/v1/talks/:talk";
const reverse = "POST /api/v1/talks/:talk/changes/:change/undo";

function operation(value: unknown): string {
  if (!value || typeof value !== "object") throw Error("missing command");
  if ("press" in value) return operation(value.press);
  if (!("op" in value) || typeof value.op !== "string" || !value.op) throw Error("missing operation");
  return value.op;
}
function approved(request: Asked, target: string) {
  return { answered: true, state: "answered", receipt: { op: operation(request.body), target,
    state: "effective", requested: "approval", observed: "approved", generation: pin.generation,
    argsDigest: "synthetic", affected: [], survivors: [] } };
}

function changed(n: number, over: Partial<Tool> = {}): Tool {
  return { revision: "entry", kind: "tool", id: "e3", at: 1200, agent: AGENT, call: "c1", tool: "world_create", arguments: {}, answer: "Done.",
    changes: [n], worded: [{ change: n, op: "set", words: null, unitSize: 1, with: [n] }], undone: [], ...over };
}

describe("the Assistant page and earlier local exchanges", () => {
  const locator = (chat: string | null) => ({
    kind: "earlier", id: chat ? "earlier-here" : "earlier-none", opened: 1200, chat, selection: chat ? "choice-here" : "choice-none",
  });
  const delivered: TalkRead = { source: "recent", unavailable: "unknown", before: null,
    talk: { id: "talk-1", chat: CHAT, agent: "assistant", opened: 1000, last: 5000, state: "open", run: "not-authority", first: "More recent" },
    entries: [{ kind: "user", id: "one", text: "A new question", at: 1100, unanswered: true },
      { kind: "agent", id: "two", text: "A new answer", agent: AGENT, at: 1200, error: true }] };

  test("an opening closes on its own file activity, a refresh or a gap, independently of other files", async () => {
    const t = desk();
    t.asked[0]!.answer({ items: [locator(CHAT)], next: null });
    t.asked[1]!.answer({ items: [locator(null)], next: null });
    await settle();
    const here = t.now().lists.chat.items[0]!;
    const none = t.now().lists.none.items[0]!;
    if (!("kind" in here) || !("kind" in none)) throw Error("missing openings");
    const peer = piece("content", "fresh");
    const other = { ...peer, chat: LIVE_JOBS };
    const trace = record(2, { kind: "run_started" });
    const separate = { ...trace, chat: LIVE_JOBS, data: { ...trace.data, scope: { user: "u", session: "talk-1" } } };
    t.d.choose(here);
    t.d.heard([other], false);
    expect(t.now().history?.row).toBe(here);
    t.d.heard([peer], false);
    expect(t.now().history).toBeUndefined();
    t.d.choose(none);
    t.d.heard([peer, other, separate], false);
    expect(t.now().history?.row).toBe(none);
    expect(t.now().lists.none.displaced).toBeTrue();
    t.d.heard([{ ...separate, data: { ...separate.data, scope: { user: "u", session: none.id } } }], false);
    expect(t.now().history).toBeUndefined();
    t.d.choose(here);
    t.d.refresh();
    expect(t.now().history).toBeUndefined();
    t.ask("GET /api/v1/talks").answer({ items: [locator(null)], next: null });
    await settle();
    const renewed = t.now().lists.none.items[0]!;
    if (!("kind" in renewed)) throw Error("missing opening");
    t.d.choose(renewed);
    expect(t.now().history?.row).toBe(renewed);
    t.d.heard([], true);
    expect(t.now().history).toBeUndefined();
    expect(t.asked.every(a => a.key === "GET /api/v1/talks")).toBeTrue();
    t.d.dispose();
  });

  test("only an explicit recent response admits ordinary delivered words and never downgrades a signed page", async () => {
    const t = desk();
    t.d.address("talk-1");
    expect(t.asked.some(r => r.key === detail)).toBe(false);
    t.asked[0]!.answer({ items: [delivered.talk, locator(CHAT)], next: null });
    await settle();
    t.ask(detail).answer({ ...delivered, before: "one" });
    await settle();
    const v = view(t.now());
    expect(v.text).toContain("Recent messages only. Some history may be missing.");
    expect(v.text).toContain("Not answered");
    expect(v.text).toContain("This answer failed");
    expect(v.text).not.toContain("Stop");
    expect(v.text).not.toContain("at work");
    expect(t.now().thread?.entries).toEqual(delivered.entries);
    t.d.earlier();
    expect(t.ask(detail).query).toEqual({ after: "one", limit: 100 });
    t.ask(detail).answer({ ...delivered, entries: [{ ...delivered.entries[0], id: "zero", text: "Oldest" }] });
    await settle();
    expect(t.now().thread?.entries.map(e => e.id)).toEqual(["zero", "one", "two"]);
    t.d.stop();
    t.d.answer("q", true);
    t.d.heard([piece("content", "No replay")], false);
    expect(view(t.now()).text).not.toContain("No replay");
    expect(t.asked.some(r => r.key === WORK || r.key.startsWith("POST"))).toBe(false);
    t.d.say("New text", () => {});
    expect(t.ask("POST /api/v1/talks/:talk/messages").body).toEqual({ message: "New text" });
    t.d.dispose();

    for (const reply of [delivered, { ...delivered, source: undefined }, { ...delivered, unavailable: "stale" }]) {
      const signed = await opened(true);
      signed.d.refresh();
      signed.ask(detail).answer(reply);
      await settle();
      expect(signed.now().thread?.stale).toBe(true);
      expect(view(signed.now()).text).not.toContain("A new answer");
      signed.d.dispose();
    }
    const unavailable = desk();
    for (const r of unavailable.asked) r.fail(new RpeError(409, "unavailable"));
    await settle();
    expect(view(unavailable.now()).text).not.toContain("Your Assistant");
    unavailable.d.dispose();
  });

  const shells: UiApp["shell"][] = ["web", "drawer"];
  for (const shell of shells) test(`registered ${shell} page keeps local openings out of conversation and restores focus`, async () => {
    const page = openPage();
    const route = createStore<Route>({ page: "assistant", chat: CHAT, at: ["earlier-here"] });
    const settings = createUiSettings(null);
    const timers = handTimers();
    const session = createStore<{ ends: number } | null>({ ends: 60000 });
    const reads: string[] = [];
    const posts: { path: string; body: unknown }[] = [];
    const cold = locator(CHAT);
    const none = locator(null);
    const addresses: string[] = [];
    const deferred = Promise.withResolvers<void>();
    let response = "read";
    let sessionEligible = true;
    const client = createClient({
      timers, settings, canSwitch: false, missing: createStore(null), close() {},
      connect: async () => ({
        credential: { token: () => "", renew: async () => false },
        state: { phase: "direct", address: "local" },
        road: {
          kind: "direct", close() {}, onLive() { return () => {}; }, async follow() {}, async unfollow() {},
          async request(method, path, value) {
            const reply = (body: unknown, status = 200) => ({ status, text: JSON.stringify(body) });
            const url = new URL(path, "http://fixture.invalid");
            if (method === "POST") {
              const body: unknown = JSON.parse(value ?? "{}");
              posts.push({ path, body });
              if (response === "late") await deferred.promise;
              if (response === "refused") return reply({ kind: "unavailable" });
              if (response === "lost") return reply({ error: "unknown" }, 503);
              return reply({ kind: "unverified", exchanges: [
                { question: "<a href='/no'>Old</a>", answer: "[do nothing](https://fixture.invalid) **as written**" },
                { question: "Second question", answer: "Second answer" }] });
            }
            reads.push(path);
            if (url.pathname === "/api/v1/talks") {
              if (url.searchParams.get("chat") === "none") return reply({ items: [none], next: null });
              if (url.searchParams.get("cursor") === "older") return reply({
                items: [{ ...cold, selection: sessionEligible ? cold.selection : null }], next: null,
              });
              return reply({ items: [delivered.talk], next: "older" });
            }
            if (url.pathname === "/api/v1/talks/talk-1") return reply(delivered);
            return reply({ values: {} });
          },
        },
      }),
    });
    const app: UiApp = {
      shell, webSession: shell === "web" ? session : undefined, client, timers, route,
      keptHost() { throw Error("unexpected"); }, async kept() { throw Error("unexpected"); },
      go(next) { addresses.push(hashOf(next)); route.set(next); draw(); },
    };
    const root = document.body;
    function draw() {
      render(h(AppContext.Provider, { value: app, children: h(UiSettingsContext.Provider, { value: settings,
        children: h(PageFor, { route: routeOfHash(hashOf(route.get())) }) }) }), root);
    }
    const find = (selector: string) => {
      const row = page.document.querySelector(selector);
      if (!row) throw Error("Missing " + selector);
      return row;
    };
    const button = (label: string) => {
      const b = page.document.querySelectorAll("button").find(e => e.textContent.trim() === label);
      if (!b) throw Error("Missing " + label);
      return b;
    };
    const click = async (label: string) => { await act(() => button(label).click()); await act(settle); };
    const choose = async (id: string) => {
      await act(() => find(`[data-opening="${id}"] button`).click());
      expect(root.textContent).toContain("Unverified local history");
      expect(page.document.querySelector("[data-talk-composer]")).toBeNull();
    };
    const consent = async () => {
      const input = find("[data-local-history] input");
      expect(input.checked).toBe(false);
      expect(button("View exchange").disabled).toBe(true);
      input.checked = true;
      await act(() => { input.dispatchEvent(new PageEvent("change")); });
      await click("View exchange");
    };
    try {
      await act(draw);
      await act(settle);
      await act(() => timers.advance(100));
      await act(settle);
      expect(posts).toEqual([]);
      expect(reads.some(r => r.includes("/talks/"))).toBe(false);
      await click("More threads");
      expect(find('[data-opening="earlier-here"]').textContent).toContain("#2");
      await choose(cold.id);
      expect(posts).toEqual([]);
      await consent();
      expect(posts).toEqual([{ path: "/api/v1/talks/earlier-here/earlier", body: { chat: CHAT, selection: cold.selection, custody: true } }]);
      expect(root.textContent).toContain("<a href='/no'>Old</a>");
      expect(root.textContent).toContain("**as written**");
      expect(page.document.querySelector("[data-local-history] a")).toBeNull();
      await click("Next exchange");
      expect(root.textContent).toContain("Second answer");
      await click("Previous exchange");
      await click("Back to threads");
      expect(page.document.activeElement).toBe(find('[data-opening="earlier-here"] button'));
      expect(root.textContent).not.toContain("**as written**");
      await act(() => find('[data-talk="talk-1"] button').click());
      await act(settle);
      const box = find("[data-talk-composer] textarea");
      box.value = "Draft for today";
      await act(() => { box.dispatchEvent(new PageEvent("input")); });
      await act(() => app.go({ page: "assistant", chat: CHAT }));
      await choose(none.id);
      response = "refused";
      await consent();
      expect(posts[1]?.body).toEqual({ chat: null, selection: none.selection, custody: true });
      expect(root.textContent).toContain("This exchange is unavailable.");
      await click("Back to threads");
      response = "lost";
      await choose(none.id);
      await consent();
      expect(root.textContent).toContain("This exchange is unavailable.");
      await click("Back to threads");
      response = "late";
      await choose(none.id);
      await consent();
      await click("Back to threads");
      deferred.resolve();
      await act(settle);
      expect(root.textContent).not.toContain("**as written**");
      response = "read";
      await choose(none.id);
      await consent();
      expect(root.textContent).toContain("**as written**");
      if (shell === "drawer") return;
      sessionEligible = false;
      await act(() => session.set({ ends: 60000 }));
      await act(settle);
      expect(root.textContent).not.toContain("**as written**");
      await click("More threads");
      await choose(cold.id);
      expect(root.textContent).toContain("Sign in again with your Lumiverse account");
      await click("Back to threads");
      await choose(none.id);
      await consent();
      await act(() => session.set(null));
      expect(root.textContent).not.toContain("**as written**");
      await act(() => session.set({ ends: timers.now() + 5 }));
      await act(settle);
      await choose(none.id);
      await consent();
      await act(() => timers.advance(5));
      expect(root.textContent).not.toContain("**as written**");
      await act(() => find('[data-talk="talk-1"] button').click());
      await act(settle);
      expect(find("[data-talk-composer] textarea").value).toBe("Draft for today");
      expect(root.textContent).toContain("A new answer");
      expect(posts).toHaveLength(7);
      expect(reads.some(r => r.includes("/talks/earlier-") || r.includes("/work") || r.includes("/receipts/"))).toBe(false);
      expect(addresses.join(" ")).not.toMatch(/earlier-|choice-|written/);
    } finally {
      await act(() => render(null, root));
      client.close();
      page.close();
    }
  });
});

describe("bounded Assistant observations", () => {
  const board = "GET /api/v1/runs/:run/board";
  const range = "GET /api/v1/talks/:talk/entries/:entry/range";
  const stop = "POST /api/v1/talks/:talk/stop";
  const receipt = "GET /api/v1/live/receipts/:op";
  const player = "POST /api/v1/runs/:run/agents/:agent/answer";
  const ask = { question: "q", approval: "q", rev: "approved", agent: "east", callId: "c", tool: "edit",
    lane: "work", since: 3000, answer: null };
  const head = talk({ run: "run-1" });
  const page = { ...cut, talk: head, entries: ENTRIES };
  const worker = { name: "reader", id: "east", stint: "east-1", status: null, model: null,
    parent: { run: "run-1", agent: AGENT.id, call: "c1" }, parentInvocation: "invoked",
    tools: [], result: null, summary: null, partial: null, failure: null };
  const work = { ...writing("run-1"), agents: [...writing("run-1").agents, worker], asks: [ask] };

  test("a redraw interval coalesces streaming, bounds lists and releases reads on disposal", async () => {
    const { client, asked } = askingClient();
    const signals: AbortSignal[] = [];
    const timers = new Set<() => void>();
    let shown!: AssistantShown, draws = 0;
    const d = openDesk({
      call(key, params, options) {
        if (options?.signal) signals.push(options.signal);
        return client.call(key, params, options);
      },
    }, CHAT, next => { shown = next; draws++; }, {
      rows: () => 3, redrawMs: () => 100,
      timers: { now: () => 3000, setTimeout: fn => { timers.add(fn); return fn; },
        clearTimeout: handle => { for (const fn of timers) if (fn === handle) timers.delete(fn); } },
    });
    d.open("talk-1");
    const request = asked.find(a => a.key === detail)!;
    expect(request.query).toEqual({ limit: 3 });
    request.answer({ ...page, entries: [] });
    asked[0]!.answer({ items: [head, talk({ id: "talk-2" }), talk({ id: "talk-3" })], next: "opaque" });
    await settle();
    d.more("chat");
    asked.at(-1)?.answer({ items: [talk({ id: "talk-4" })], next: null });
    await settle();
    expect(shown.lists.chat.items).toHaveLength(3);
    expect(shown.lists.chat.displaced).toBe(true);
    const before = draws;
    for (let i = 0; i < 50; i++) d.heard([piece("content", "a")], false);
    expect(draws).toBe(before);
    expect(timers.size).toBe(1);
    for (const fn of timers) { timers.delete(fn); fn(); }
    expect(shown.thread?.tail.content).toBe("a".repeat(50));
    expect(draws).toBe(before + 1);
    d.heard([piece("content", "b")], false);
    d.dispose();
    expect(timers.size).toBe(0);
    expect(signals.length).toBeGreaterThan(3);
    expect(signals.filter(signal => signal.aborted).length).toBeGreaterThanOrEqual(3);
  });

  test("tool bursts share one reconciliation across redraws and leave no timer on close", async () => {
    const { client, asked } = askingClient();
    const timers = new Map<() => void, number>();
    const d = openDesk(client, CHAT, () => {}, {
      redrawMs: () => 100, toolMs: () => 1000,
      timers: { now: () => 3000, setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
        clearTimeout: handle => { for (const fn of timers.keys()) if (fn === handle) timers.delete(fn); } },
    });
    const tick = (ms: number) => { for (const [fn, delay] of timers) if (delay === ms) { timers.delete(fn); fn(); } };
    d.open("talk-1");
    asked.find(a => a.key === detail)!.answer({ ...page, entries: [] });
    asked.find(a => a.key === WORK)!.answer(writing("run-1"));
    await settle();
    const count = () => asked.filter(a => a.key === detail || a.key === WORK).length;
    const before = count();
    for (let seq = 4; seq < 24; seq++) {
      d.heard([record(seq, { kind: seq % 2 ? "tool_ended" : "tool_started", tool: "task",
        args: {}, result: {}, callId: String(Math.floor(seq / 2)) })], false);
      tick(100);
    }
    expect(count()).toBe(before);
    tick(1000);
    expect(count()).toBe(before + 2);
    d.heard([record(24, { kind: "tool_started", tool: "task", args: {}, callId: "later" })], false);
    d.dispose();
    expect(timers.size).toBe(0);
  });

  test("opaque pages stay bounded over a thousand messages and reject a displaced cut", async () => {
    const t = desk();
    t.d.open("talk-1");
    const entries = (n: number) => Array.from({ length: 100 }, (_, i) => ({
      revision: "revision", id: `row-${n}-${i}`, kind: "user", text: `page ${n} · ${i}`, at: 1200 - n * 100 + i,
    }));
    for (let n = 0; n < 11; n++) {
      if (n) t.d.earlier();
      const request = t.ask(detail);
      expect(request.query).toEqual({ limit: 100, ...(n ? { after: `opaque/${n}` } : {}) });
      request.answer({ ...page, entries: entries(n), next: `opaque/${n + 1}` });
      await settle();
      expect(t.now().thread?.entries.length).toBeLessThanOrEqual(300);
      expect(t.now().thread?.entries[0]?.id).toBe(`row-${n}-0`);
      expect(t.now().thread?.entries[99]?.id).toBe(`row-${n}-99`);
    }
    expect(t.now().thread?.displaced).toBe(true);
    const small = view(t.now());
    expect(elements(small.tree).filter(e => e.props["data-entry"])).toHaveLength(300);
    expect(small.text).toContain("Latest messages");
    t.d.earlier();
    t.ask(detail).answer({ ...page, entries: entries(11), asOf: "different" });
    await settle();
    expect(t.now().thread?.stale).toBe(true);
    expect(t.now().thread?.entries[0]?.id).toBe("row-10-0");
    t.d.refresh();
    t.ask(detail).answer(page);
    await settle();
    expect(t.now().thread?.displaced).toBe(false);
    expect(t.now().thread?.entries).toEqual(ENTRIES);
    t.d.dispose();
  });

  test("ranges use the reader cut, one segment and a UTF-16 boundary, never a new revision or an old opening", async () => {
    const e: TalkEntryShown = { id: "long", revision: "immutable", kind: "agent", agent: AGENT, text: "A",
      at: 10, partial: true, sizes: { text: 5 } };
    const t = await opened(true, work, [e]);
    t.d.range(e, "text");
    const query = { field: "text", revision: e.revision, generation: cut.pageGeneration, epoch: pin.epoch, from: 0, to: 5 };
    expect(t.ask(range).query).toEqual(query);
    t.ask(range).answer({ ...query, text: "A🌊", to: 3, next: 3, cursor: "part", total: 5, missing: [] });
    await settle();
    expect(view(t.now()).text).toContain("A🌊");
    t.d.range(e, "text", true);
    expect(t.ask(range).query).toEqual({ ...query, from: 3, after: "part" });
    t.ask(range).answer({ ...query, from: 3, revision: "new", text: "NO", total: 5, missing: [] });
    await settle();
    expect(t.now().thread?.part?.value).toBeUndefined();
    expect(view(t.now()).text).toContain("Part unavailable");
    t.d.range(e, "text");
    t.ask(range).answer({ ...query, text: "A\ud83c", to: 2, next: 2, cursor: "bad", total: 5, missing: [] });
    await settle();
    expect(t.now().thread?.part?.value).toBeUndefined();
    t.d.range(e, "text");
    const old = t.ask(range);
    t.d.open(null);
    t.d.open("talk-1");
    t.ask(detail).answer(page);
    old.answer({ ...query, text: "stale", total: 5, missing: [] });
    await settle();
    expect(t.now().thread?.part).toBeUndefined();
    t.d.dispose();
  });

  test("an exact parked Stop survives a lost acknowledgement and reads its own receipt once", async () => {
    const t = desk();
    t.d.open("talk-1");
    t.ask(detail).answer({ ...page, talk: { ...head, run: null } });
    await settle();
    t.d.stop();
    t.d.stop();
    const request = t.ask(stop);
    const op = operation(request.query);
    expect(request.query).toEqual({ ...pin, run: "run-1", op });
    request.fail(new Error("interrupted"));
    await settle();
    expect(t.ask(receipt).params).toEqual({ op });
    const reply = { op, requested: "stopTalk", observed: "head", generation: pin.generation, state: "effective",
      argsDigest: "digest", target: head.id, survivors: [], affected: ["run-1"] };
    t.ask(receipt).answer({ receipt: { ...reply, target: "other" } });
    await settle();
    expect(t.now().thread?.receipts?.[0]?.state).toBe("uncertain");
    t.d.stop();
    t.d.check(op);
    t.d.check(op);
    t.ask(receipt).answer({ receipt: reply });
    await settle();
    expect(t.now().thread?.receipts?.[0]?.state).toBe("effective");
    expect(t.asked.filter(r => r.key === receipt)).toHaveLength(2);
    expect(t.asked.filter(r => r.key === stop)).toHaveLength(1);
    t.d.dispose();
  });

  test("a reset recovers an interrupted approval without replaying the write or answering a reused question", async () => {
    const t = await opened(true, work);
    t.d.answer("q", true, ask);
    const action = t.ask("POST /api/v1/chats/:chat/approvals/:approval/answer");
    t.reset();
    const generation = "replacement";
    t.ask(detail).answer({ ...page, talk: { ...head, generation, stoppable: { ...pin, run: "run-1", generation } } });
    t.ask(WORK).answer({ ...work, generation, asks: [{ ...ask, rev: "new" }] });
    await settle();
    t.ask(WORK).answer({ ...work, generation, asks: [{ ...ask, rev: "new" }] });
    expect(t.ask(receipt).params).toEqual({ op: operation(action.body) });
    action.answer(approved(action, "q"));
    t.ask(receipt).answer(approved(action, "q"));
    await settle();
    t.d.answer("q", true, ask);
    t.d.stop(head.stoppable);
    expect(t.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(1);
    expect(t.now().thread?.work.asks[0]?.answer).toBeNull();
    t.d.dispose();
  });

  test("projections without target proof cannot stop, approve or offer a stale change", async () => {
    const t = desk();
    t.d.open("talk-1");
    t.ask(WORK).answer({ ...work, asks: [{ ...ask, rev: undefined }] });
    t.ask(detail).answer({ ...page, talk: { ...head, stoppable: undefined }, entries: [changed(7, { changeNext: 8 })] });
    await settle();
    t.d.stop();
    t.d.answer("q", true);
    expect(view(t.now()).text).not.toContain("Go ahead");
    t.d.changes(toolOf(t));
    t.ask(detail).answer({ ...page, entries: [changed(9, { revision: "replacement" })] });
    await settle();
    expect(t.now().thread?.drill?.problem).toBeTruthy();
    t.d.undo(9, toolOf(t));
    t.d.refresh();
    t.ask(WORK).answer({ ...work, high: 22, gaps: [{ from: 4, to: 22, reason: "expired" }] });
    t.ask(detail).answer({ ...page, gaps: [{ from: "a", to: "b", reason: "absent" }] });
    await settle();
    t.d.stop();
    t.d.answer("q", true);
    t.d.undo(7, toolOf(t));
    expect(t.asked.some(a => a.key.startsWith("POST"))).toBe(false);
    expect(t.now().thread?.stale).toBe(true);
    t.d.dispose();
  });

  test("a player decision needs this talk, generation, current question and whole preview, including chatless", async () => {
    const t = desk();
    const q = { id: "q", agent: { id: "east", definition: "reader" }, at: 5, call: "c", rev: "answer",
      size: 4, preview: "Go?" };
    const path = { ...pin, branch: "branch", space: "space" };
    const run = { run: "run-1", generation: pin.generation, what: "talk", state: "active", source: "live",
      scope: { session: "talk-1", user: "u" }, path, asking: [q] };
    const read = { ...pin, scope: path, gaps: [], waitingRev: "wait", runs: [run] };
    t.d.open("talk-1");
    const none = { ...page, talk: { ...head, chat: null } };
    t.ask(detail).answer(none);
    t.ask(WORK).answer(work);
    await settle();
    expect(t.ask(board).query).toEqual({ generation: pin.generation, session: "talk-1", from: 4 });
    t.ask(board).answer({ ...read, runs: [{ ...run, scope: { session: "talk-2" } }] });
    await settle();
    expect(t.now().thread?.board).toBeUndefined();
    for (const size of [4, 3]) {
      t.d.refresh();
      t.ask(detail).answer(none);
      t.ask(WORK).answer(work);
      await settle();
      t.ask(board).answer({ ...read, runs: [{ ...run, asking: [{ ...q, size }] }] });
      await settle();
      const observed = t.now().thread!.board!.asking![0]!;
      t.d.respond(observed, "");
      t.d.respond(observed, "again");
      t.d.answer("q", true);
      expect(t.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(size === 3 ? 1 : 0);
    }
    const sent = t.ask(player);
    expect(sent.params).toEqual({ run: "run-1", agent: "east" });
    expect(sent.body).toEqual({ question: "q", call: "c", text: "",
      press: { ...pin, chat: null, run: "run-1", rev: "answer", op: operation(sent.body) } });
    t.d.dispose();
  });

  test("reopens a five-helper tree on small and wide pages with only exact saved invocation links", async () => {
    const helpers: TalkWork["agents"] = Array.from({ length: 5 }, (_, i) => ({
      ...worker, id: `helper-${i}`, stint: `stint-${i}`, status: i ? "done" : null, result: i ? `result-${i}` : null,
      parent: i === 4 ? { ...worker.parent, agent: "helper-3" } : worker.parent,
    }));
    const call = changed(7, { work: { run: "run-1", generation: pin.generation, invocation: "invoked" } });
    const saved = changed(8, { ...call, id: "old", work: { run: "run-1", generation: "prior", invocation: "invoked" } });
    const t = await opened(true, { ...work, agents: [...writing("run-1").agents, ...helpers] }, [
      ...ENTRIES.slice(0, 2), call, saved,
      { kind: "agent", id: "helper", at: 3, revision: "helper", agent: { id: "helper-3", definition: "reader" }, text: "Separate." },
    ]);
    t.d.heard([{ chat: CHAT, kind: "talk", seq: 1, at: 5,
      data: { talk: "talk-1", agent: "helper-3", say: "content", text: "Foreign stream" } },
      piece("content", "Lead stream"), piece("thinking", "secret")], false);
    for (const wide of [false, true]) {
      const v = view(t.now(), { wide });
      const all = elements(v.tree);
      expect(all.some(e => e.props["data-layout"] === (wide ? "wide" : "small"))).toBe(true);
      const main = textOf(all.find(e => e.props["data-talk-entries"]));
      expect(main).toContain("Lead stream");
      expect(main).not.toContain("Separate.");
      expect(main).not.toContain("result-");
      expect(v.text).not.toContain("Foreign stream");
      expect(v.text).not.toContain("secret");
      expect(v.text).toContain("result-4");
      expect(all.find(e => e.props["data-worker"] === "helper-4")?.props["data-depth"]).toBe(2);
      expect(textOf(all.find(e => e.props["data-entry"] === "old"))).not.toContain("Related work");
      expect(textOf(all.find(e => e.props["data-entry"] === "e3"))).toContain("Related work");
    }
    t.d.dispose();
  });

  test("a partial read shows confirmed helpers without granting controls, then follows the pinned page", async () => {
    const id = crypto.randomUUID();
    const done = { ...worker, id, stint: "helper-2", status: "done" as const, result: "One boat." };
    const t = await opened(true, { ...work, agents: [...work.agents, done], unavailable: true, high: 7, next: "pinned" });
    const service = "GET /api/v1/service";
    t.ask(service).answer({ memory: { service: { holds: 2097152, limit: null } } });
    await settle();
    for (const wide of [false, true]) {
      const shown = view(t.now(), { wide }).text;
      expect(shown).toContain("One boat.");
      expect(shown).toContain("Service memory · 2.0 MB");
      expect(shown).not.toMatch(/pressure|unknown|#0|Go ahead|2.0 MB \/|run-1|generation/i);
      expect(shown).not.toContain(id);
    }
    t.d.answer("q", true);
    expect(t.asked.some(a => a.key.startsWith("POST"))).toBe(false);
    press(view(t.now()).tree, "Show more progress");
    expect(t.ask(WORK).query).toEqual({ after: "pinned" });
    t.ask(WORK).answer({ ...work, seq: 7, high: 7, agents: [...work.agents, done] });
    await settle();
    expect(view(t.now()).text).toContain("Go ahead");
    t.d.refresh();
    t.ask(service).answer({ memory: { service: { holds: 2097152, limit: 4194304 } } });
    t.ask(detail).answer(page);
    t.ask(WORK).answer({ ...work, unavailable: true, seq: 8, high: 8 });
    await settle();
    const shown = view(t.now()).text;
    expect(shown).toContain("One boat.");
    expect(shown).toContain("Service memory · 2.0 MB / 4.0 MB");
    expect(shown).not.toMatch(/Waiting targets unknown|Activity unknown|Go ahead/);
    t.d.dispose();
  });

  test("an approval without a revision needs the matching current Board decision", async () => {
    const path = { ...pin, branch: "branch", space: "space" };
    const run = { run: "run-1", generation: pin.generation, what: "talk", state: "active", source: "live",
      scope: { session: "talk-1", user: "u", chat: CHAT }, path };
    const decision = { kind: "approval", id: ask.question, agent: ask.agent, tool: ask.tool, lane: ask.lane,
      press: { ...pin, run: run.run, chat: CHAT, rev: "decision" } };
    for (const call of ["other", ask.callId]) {
      const t = await opened(true, { ...work, asks: [{ ...ask, rev: undefined }] });
      expect(view(t.now()).text).not.toContain("Go ahead");
      t.ask(board).answer({ ...pin, scope: path, gaps: [], waitingRev: "wait", runs: [run],
        waiting: { rev: "wait", items: [{ ...decision, call }] } });
      await settle();
      t.d.answer("q", true);
      const posts = t.asked.filter(a => a.key.startsWith("POST"));
      if (call === ask.callId) expect(posts[0]?.body).toMatchObject({ go: true, press: decision.press });
      else expect(posts).toEqual([]);
      t.d.dispose();
    }
  });

  test("a replaced generation discards the stream and late snapshots, a refusal clears private material", async () => {
    const t = await opened(true, work);
    t.d.heard([piece("content", "A".repeat(90000))], false);
    expect(t.now().thread?.tail.content.length).toBe(65536);
    t.d.refresh();
    t.ask(detail).answer({ ...page, talk: { ...head, generation: "other", stoppable: undefined }, entries: [] });
    await settle();
    t.ask(WORK).answer(work);
    await settle();
    expect(t.now().thread?.work.asks).toEqual([]);
    expect(t.now().thread?.tail.content).toBe("");
    t.d.heard([record(4, { kind: "call_ended", text: "prior", toolCalls: [] }, "east")], false);
    expect(view(t.now()).text).not.toContain("prior");
    t.ask(detail).fail(new RpeError(403, "refused"));
    await settle();
    expect(t.now().thread).toBeNull();
    expect(t.now().lists.chat.items).toEqual([]);
    t.d.dispose();
  });
});

describe("one record for one Assistant message", () => {
  const list = "GET /api/v1/chats/:chat/evidence";
  const impact = list + "/:id/impact";
  const post = "POST /api/v1/talks/:talk/messages";
  const ref = { id: "private-row", rev: "private-version" };
  const choices = { message: "private-message", items: [{ type: "release", ...ref }] };
  const source = { ref, type: "release", unavailable: false };
  const item = {
    source, focus: source, active: [], owed: [], coverageUnknown: true, truncated: true, uncertain: true,
    edges: [
      { direction: "from", related: { type: "saved" }, relation: "replacement", strength: "unknown", category: "unknown" },
      { direction: "to", related: { type: "input" }, relation: "use", strength: "direct", category: "dependent" },
      { direction: "from", related: { type: "note" }, relation: "possible_match", strength: "candidate", category: "candidate" },
    ],
  };
  const page = { items: [item], next: "private-continuation" };
  const idle = async () => opened(false, { ...emptyWork("prior"), ended: true });
  const preview = async (t: TestDesk) => {
    t.d.record("open");
    t.ask(list).answer(choices);
    await settle();
    t.d.record("release", t.now().selection);
    t.ask(impact).answer(page);
    await settle();
  };
  const attach = async (t: TestDesk) => {
    await preview(t);
    t.d.record("attach", t.now().selection);
    expect(t.now().selection).toEqual({ kind: "attached", type: "release" });
  };
  const posts = (t: TestDesk) => t.asked.filter(a => a.key === post);

  test("a compact page separates possible links, changed saves and unknown coverage without leaking the cursor", async () => {
    const t = await idle();
    expect(t.asked.some(r => r.key.startsWith(list))).toBeFalse();
    await preview(t);
    for (const wide of [true, false]) {
      const v = view(t.now(), { wide, touch: !wide, onRecord() {} });
      for (const label of ["Possible link", "Direct link", "differs", "cut short", "Writer information is incomplete",
        "separate session read access", "after access is removed"]) expect(v.text).toContain(label);
      expect(v.text).not.toContain("private-");
    }
    expect(JSON.stringify(t.now().selection)).not.toContain("private-");
    expect(t.ask(impact).query).toEqual({ rev: ref.rev });
    const first = t.now().selection;
    t.d.record("next", first);
    t.d.record("next", first);
    expect(t.asked.filter(r => r.key === impact)).toHaveLength(2);
    expect(t.ask(impact).query).toEqual({ rev: ref.rev, cursor: page.next });
    t.ask(impact).answer({ items: [{ ...item, source: { ...source, ref: { ...ref, rev: "changed" } } }], next: null });
    await settle();
    expect(t.now().selection).toMatchObject({ kind: "problem" });
    t.d.record("attach", first);
    t.d.say("A", () => {});
    expect(posts(t)).toHaveLength(0);
    t.d.dispose();
  });

  test("a changed message, revision or draft blocks Send, including its stale handler", async () => {
    for (const fresh of [{ ...choices, message: "another" },
      { ...choices, items: [{ ...choices.items[0], rev: "new" }] }, choices]) {
      const t = await idle();
      await attach(t);
      const selected = t.now().selection;
      t.d.say("A", () => {}, selected);
      if (fresh === choices) t.d.changedDraft();
      t.ask(list).answer(fresh);
      await settle();
      expect(t.now().selection).toMatchObject({ kind: "problem" });
      t.d.say("A", () => {}, selected);
      t.d.say("B", () => {});
      expect(posts(t)).toHaveLength(0);
      t.d.dispose();
    }
  });

  test("a lost selected post stays uncertain and never sends again by itself", async () => {
    const t = await idle();
    await attach(t);
    const selected = t.now().selection;
    t.d.say("  A  ", () => {}, selected);
    t.d.say("  A  ", () => {}, selected);
    t.ask(list).answer(choices);
    await settle();
    expect(t.ask(post).body).toEqual({ message: "  A  ", correction: ref });
    t.ask(post).fail(Error("private-response"));
    await settle();
    expect(t.now().selection).toEqual({ kind: "problem", reason: "uncertain" });
    expect(t.now().sendProblem).toBeNull();
    t.d.say("A", () => {}, selected);
    expect(posts(t)).toHaveLength(1);
    t.d.record("cancel", t.now().selection);
    t.d.say("B", () => {});
    expect(t.ask(post).body).toEqual({ message: "B" });
    t.d.dispose();
  });

  test("renewal and sign-out cancel a selected send before the last read returns", async () => {
    const timers = handTimers();
    const client = createClient({
      timers, settings: createUiSettings(null), canSwitch: false, missing: createStore(null), close() {},
      async connect() { throw Error("unexpected connection"); },
    });
    const route = createStore<Route>({ page: "assistant", chat: CHAT });
    const webSession = createStore<{ ends: number } | null>({ ends: Date.now() + 60000 });
    const t = desk(undefined, { shell: "web", client, timers, route, webSession });
    try {
      t.d.open("talk-1");
      t.ask(detail).answer({ talk: talk(), entries: ENTRIES, ...cut });
      t.ask(WORK).answer({ ...emptyWork("prior"), ended: true });
      await settle();
      for (const lifetime of [{ ends: Date.now() + 60000 }, null]) {
        await attach(t);
        t.d.say("A", () => {}, t.now().selection);
        const check = t.ask(list);
        webSession.set(lifetime);
        check.answer(choices);
        await settle();
        expect(posts(t)).toHaveLength(0);
        expect(t.now().selection).toMatchObject({ kind: "problem" });
        t.d.record("cancel", t.now().selection);
      }
    } finally {
      t.d.dispose();
      client.close();
    }
  });

  test("only the signed idle thread here can choose, and changing the page cancels its read", async () => {
    const t = desk();
    t.d.record("open");
    for (const head of [talk({ chat: null }), talk({ chat: "elsewhere" }), talk({ run: "busy" })]) {
      t.d.open(null);
      t.d.open(head.id);
      t.ask(detail).answer({ talk: head, entries: ENTRIES, ...cut });
      t.ask(WORK).answer({ ...emptyWork("prior"), ended: true });
      await settle();
      t.d.record("open");
    }
    expect(t.asked.some(r => r.key === list)).toBeFalse();
    t.d.dispose();
    const stored = await opened(false, emptyWork(null), [ENTRIES[0]]);
    stored.d.record("open");
    expect(stored.asked.some(r => r.key === list)).toBeFalse();
    stored.d.dispose();
    const late = await idle();
    late.d.record("open");
    late.d.open(null);
    late.ask(list).answer(choices);
    await settle();
    expect(late.now().selection).toBeUndefined();
    late.d.dispose();
    const next = await idle();
    await attach(next);
    next.d.heard([{ chat: CHAT, kind: "state", key: "state", at: 1, seq: 1, data: {} }], false);
    expect(next.now().selection).toMatchObject({ kind: "problem" });
    next.d.dispose();
  });
});

test("the installed Assistant page requests a selected Line once, then sends ordinary words after withdrawal", async () => {
  const { openTurnBed, replying, settledTurn, CHAT: chat, CONNECTION, PRESET, USER } = await import("../turn/bed");
  const reply = crypto.randomUUID();
  const b = await openTurnBed({ installed: true, allRules: true, answers: [
    { pieces: [{ call: "workflow", args: { name: "line" }, id: "choice" }] }, replying(reply),
    { pieces: [{ text: "A" }] },
  ] });
  try {
    const key = "/api/v1/agents/assistant/key";
    // Configure before play through the real Agents route. Existing
    // sessions.read is separate and gets withdrawn below.
    expect((await b.page("PUT", key, { level: "global", file: "tools", key: "tools.correction_preview", value: "held" })).status).toBe(200);
    expect((await b.page("POST", `/api/v1/chats/${chat}/requests`, { kind: "depth", choice: "line" })).status).toBe(200);
    b.host.send(chat, "A");
    const result = await b.host.generate({ chat, connection: CONNECTION, preset: PRESET });
    expect(result.error).toBeNull();
    const turn = await settledTurn(b, result.generationId!);
    await b.restart();
    const opened = await b.page<{ talk: { id: string } }>("POST", "/api/v1/talks", { chat, message: "A" });
    expect(opened.status).toBe(200);
    await b.model.received(3);
    const idle = () => b.until("the signed operation to settle", async () => (await b.app.builds.busy()) === 0);
    await idle();
    const id = opened.body.talk.id;
    const api = "/api/v1/talks/" + id;
    const base = b.listening.loopback;
    const deps = browserDeps();
    const timers = { ...deps.timers, now: b.app.now };
    const tokens = storedTokens(null);
    const settings = createUiSettings(null);
    const posts: { status: number; body: unknown }[] = [];
    const reads: URL[] = [];
    let catalog: ApiRoutes["GET /api/v1/chats/:chat/evidence"]["reply"] | undefined;
    const client = createClient(webConnector(base, tokens, {
      ...deps, timers, async fetch(url, init) {
        const request = new URL(url);
        const response = await fetch(url, { ...init, cache: "no-store" });
        if (request.pathname.includes("/evidence")) {
          reads.push(request);
          if (request.pathname.endsWith("/evidence") && response.ok) catalog = await response.clone().json();
        }
        if (request.pathname === api + "/messages")
          posts.push({ status: response.status, body: JSON.parse(String(init.body)) });
        return response;
      },
    }, settings));
    const sessions = createSessions(base, tokens, null, { ...deps, timers }, settings, () => client.reconnect());
    const route = createStore<Route>({ page: "assistant", chat, at: [id] });
    const app: UiApp = {
      shell: "web", route, timers, webSession: sessions.lifetime, client,
      keptHost() { throw Error("unexpected"); }, async kept() { throw Error("unexpected"); },
      go(next) { route.set(next); draw(); },
    };
    function draw() {
      render(h(AppContext.Provider, { value: app, children: h(UiSettingsContext.Provider, { value: settings,
        children: h(PageFor, { route: route.get() }) }) }), document.body);
    }
    const dom = openPage();
    const root = dom.document.body;
    const click = async (label: string) => { await act(() => button(root, label).click()); };
    const wait = async (label: string) => {
      await b.until(label, () => root.querySelectorAll("button").some(el => el.textContent === label && !el.disabled));
      await act(settle);
    };
    const write = async (value: string) => {
      const box = root.querySelector("[data-talk-composer] textarea")!;
      box.value = value;
      await act(() => { box.dispatchEvent(new PageEvent("input")); });
    };
    const submit = () => act(() => { root.querySelector("[data-talk-composer]")!.dispatchEvent(new PageEvent("submit")); });
    const choose = async () => {
      await click("Choose a record");
      await wait("Released reply");
      await click("Released reply");
      await wait("Use for this message");
    };
    try {
      await sessions.withAccount("marlow", "brass and lamp oil");
      client.reconnect();
      await act(draw);
      await wait("Choose a record");
      expect(reads).toHaveLength(0);
      const message = "  B\nB  ";
      await write(message);
      await choose();
      expect(reads).toHaveLength(2);
      const choices = catalog!;
      expect(choices.message).toBe(result.messageId!);
      expect(choices.items.map(item => item.type)).toEqual(["input", "release", "saved"]);
      const { id: source, rev } = choices.items[1];
      const coordinates = [reply, turn.id, choices.message, ...choices.items.flatMap(item => [item.id, item.rev])];
      const panel = () => root.querySelector("[data-record-picker]")!;
      expect(dom.document.activeElement).toBe(panel());
      expect(panel().textContent).toContain("Observed save");
      expect(panel().textContent).toContain("Direct link");
      expect(panel().textContent).toContain("Writer information is incomplete.");
      for (const value of coordinates) expect(panel().textContent + hashOf(route.get())).not.toContain(value);
      await click("Next relationships");
      await wait("Use for this message");
      expect(reads).toHaveLength(3);
      expect(reads[2].searchParams.get("cursor")).toBeTruthy();
      expect(reads[2].searchParams.get("rev")).toBe(rev);
      await click("Use for this message");
      expect(panel().textContent).toContain("This message only · Released reply");
      await click("Remove");
      expect(dom.document.activeElement).toBe(button(root, "Choose a record"));
      expect(posts).toHaveLength(0);
      await choose();
      await click("Use for this message");
      b.model.add({ pieces: [{ call: "correction_preview", args: { selected: true }, id: "preview" }] },
        { pieces: [{ text: "C" }] });
      await submit();
      await b.until("selected post", () => posts.length > 0);
      expect(posts).toEqual([{ status: 202, body: { message, correction: { id: source, rev } } }]);
      await act(settle);
      expect(panel()).toBeNull();
      expect(root.querySelector("[data-talk-composer] textarea")!.value).toBe("");
      await act(() => root.querySelectorAll("button").find(el => el.getAttribute("aria-label") === "Back to the threads")!.click());
      await idle();
      expect(b.model.requests).toHaveLength(5);
      const returned = b.model.requests[4].messages.findLast(m => m.role === "toolResult");
      if (returned?.role !== "toolResult") throw Error("no result");
      expect(returned.toolName).toBe("correction_preview");
      expect(returned.isError).toBeFalse();
      expect(returned.content.flatMap(c => c.type === "text" ? [c.text] : []).join("")).toContain(JSON.stringify({
        source: { type: "release", unavailable: false },
        edges: [
          { direction: "from", type: "saved", unavailable: false, relation: "use", strength: "direct", category: "dependent" },
          { direction: "to", type: "input", unavailable: false, relation: "use", strength: "direct", category: "dependent" },
        ],
        active: 0, owed: 0, coverageUnknown: true, truncated: false, uncertain: true, more: true,
      }));
      await act(() => root.querySelector(`[data-talk="${id}"] button`)!.click());
      await wait("Choose a record");
      expect(panel()).toBeNull();
      const stored = await b.page<ApiRoutes["GET /api/v1/talks/:talk"]["reply"]>("GET", api);
      expect(stored.body.entries.filter(e => e.kind === "user")).toMatchObject([{ text: "A" }, { text: message }]);
      expect(stored.body.entries.find(e => e.kind === "tool")).toMatchObject({ arguments: { selected: true } });
      expect((await b.page("PUT", key, { level: "global", file: "permissions", key: "sessions.read", value: "no" })).status).toBe(200);
      await write("D");
      await choose();
      await click("Use for this message");
      await submit();
      await wait("Continue without a record");
      expect(posts[1]).toEqual({ status: 404, body: { message: "D", correction: { id: source, rev } } });
      expect(panel().textContent).toContain("requested read is unavailable");
      expect(b.model.requests).toHaveLength(5);
      await click("Continue without a record");
      b.model.add({ pieces: [{ text: "E" }] });
      await submit();
      await b.until("ordinary post", () => posts.length === 3);
      expect(posts[2]).toEqual({ status: 202, body: { message: "D" } });
      await act(() => render(null, document.body));
      await idle();
      expect(b.model.requests).toHaveLength(6);
      expect(b.model.requests[5].messages.some(m => m.role === "toolResult" && JSON.stringify(m).includes("coverageUnknown"))).toBeTrue();
      expect(b.app.db.query("SELECT count(*) AS n FROM talk_authorization WHERE user=? AND invocation IS NOT NULL").get(USER))
        .toEqual({ n: 1 });
      for (const value of coordinates) expect(JSON.stringify([stored.body.entries, b.model.requests.slice(3)])).not.toContain(value);
    } finally {
      await act(() => render(null, document.body));
      sessions.stop();
      client.close();
      dom.close();
    }
  } finally {
    await b.close();
  }
});

describe("the first signed Assistant work read", () => {
  const create = "POST /api/v1/talks";
  const active = { talk: talk({ run: "run-1" }), entries: [], ...cut };
  const idle = { talk: talk({ indexState: "ready" }), entries: [], ...cut };
  const work = (t: TestDesk) => t.asked.filter(a => a.key === WORK);
  function boundary(ended = false) {
    const e = record(ended ? 4 : 1, ended ? { kind: "run_ended" } : { kind: "run_started", run: "talk" });
    return { ...e, data: { ...e.data, path: { space: "s", branch: "b", epoch: pin.epoch } } };
  }
  async function opening(...early: Trace[]) {
    const t = desk();
    t.d.start("shore", true, id => t.d.address(id));
    if (early.length) t.d.heard(early, false);
    t.ask(create).answer({ talk: talk() });
    await settle();
    expect(work(t)).toHaveLength(0);
    return t;
  }

  test("a start during detail requires a later matching read, without delaying Stop", async () => {
    const t = await opening();
    const earlier = t.ask(detail);
    t.d.heard([boundary()], false);
    earlier.answer(active);
    await settle();
    expect(t.ask(detail)).not.toBe(earlier);
    expect(work(t)).toHaveLength(0);
    expect(view(t.now()).text).toContain("Stop");
    t.ask(detail).answer(active);
    await settle();
    expect(work(t)).toHaveLength(1);
    t.d.heard([record(3, { kind: "call_started", model: "kite" })], false);
    expect(t.now().thread!.stale).toBeFalse();
    t.ask(WORK).answer({ ...emptyWork("run-1"), seq: 2 });
    await settle();
    expect(t.now().thread!.work.seq).toBe(3);
    expect(t.asked.filter(a => a.key === create)).toHaveLength(1);
    t.d.dispose();
  });

  test("only an aligned parent start can release the read, even before the opening returns", async () => {
    const e = boundary();
    const change = (fields: Partial<Trace["data"]>): Trace => ({ ...e, data: { ...e.data, ...fields } });
    const t = await opening(change({ scope: { ...e.data.scope, session: "talk-2" } }),
      change({ generation: "other" }), change({ path: { ...e.data.path, epoch: "other" } }),
      change({ parent: { agent: "chief", run: "run-1", call: "child" } }),
      change({ scope: { ...e.data.scope, chat: CHAT, turn: "turn" } }), change({ run: "old" }),
      change({ event: { kind: "run_started", run: "job", lead: "assistant" } }), change({ path: undefined }));
    t.ask(detail).answer(active);
    await settle();
    expect(work(t)).toHaveLength(0);
    t.d.heard([e], false);
    t.ask(detail).answer({ ...active, gaps: [{ from: "one", to: "two", reason: "missing" }] });
    await settle();
    expect(work(t)).toHaveLength(0);
    expect(t.now().thread!.problem).toBeTruthy();
    t.d.dispose();

    const early = await opening(e);
    early.ask(detail).answer(idle);
    await settle();
    expect(work(early)).toHaveLength(0);
    early.d.heard([record(3, { kind: "call_started", model: "kite" })], false);
    early.ask(detail).answer(active);
    await settle();
    expect(work(early)).toHaveLength(1);
    early.ask(WORK).answer({ ...emptyWork("run-1"), unavailable: true, reason: "unknown" });
    await settle();
    expect(early.now().thread!.workProblem).toBe("unknown");
    early.d.dispose();
  });

  test("Stop can settle before the start arrives and its later history is still visible", async () => {
    const t = await opening();
    t.ask(detail).answer(active);
    await settle();
    expect(work(t)).toHaveLength(0);
    t.d.stop();
    const stop = t.ask("POST /api/v1/talks/:talk/stop");
    const op = operation(stop.query);
    const receipt = { op, requested: "stopTalk", observed: pin.rev, generation: pin.generation, state: "effective",
      argsDigest: "digest", target: active.talk.id, survivors: [], affected: ["run-1"] };
    stop.answer({ op, stopped: true, state: "effective", talk: idle.talk, receipt });
    await settle();
    t.ask(detail).answer(idle);
    await settle();
    const history = { ...writing("run-1"), ended: true };
    t.ask(WORK).answer(history);
    await settle();
    expect(t.now().thread!.work).toEqual(history);
    t.d.dispose();
  });

  test("a terminal before active restores history and leaving cancels an outstanding refresh", async () => {
    const t = await opening(boundary(true));
    t.ask(detail).answer(idle);
    await settle();
    const history = { ...writing("run-1"), ended: true };
    t.ask(WORK).answer(history);
    await settle();
    expect(t.now().thread!.work).toEqual(history);
    t.d.dispose();

    const late = await opening(boundary());
    late.d.address(null);
    late.ask(detail).answer(active);
    await settle();
    expect(work(late)).toHaveLength(0);
    expect(late.now().open).toBeNull();
    late.d.address("talk-1");
    expect(work(late)).toHaveLength(1);
    late.d.dispose();
  });

  test("a missed start leaves Refresh available and a reconnect reads normally", async () => {
    const t = await opening();
    t.ask(detail).answer(idle);
    await settle();
    expect(work(t)).toHaveLength(0);
    expect(view(t.now()).text).not.toContain("Work · Activity unknown.");
    expect(view(t.now(), { wide: true }).text).toContain("Refresh");
    t.d.refresh();
    t.ask(WORK).fail(new Error("missing projection"));
    await settle();
    expect(t.now().thread!.workProblem).toContain("missing projection");
    t.d.dispose();

    const reset = await opening();
    reset.reset();
    reset.ask("GET /api/v1/talks").answer({ items: [talk()], next: null });
    await settle();
    expect(work(reset)).toHaveLength(1);
    reset.d.dispose();
  });
});

describe("the Assistant page", () => {
  test("slow detail and work drain one trailing refresh across a burst, without growing the page", async () => {
    const t = await opened(true, writing("run-1"));
    const read = "GET /api/v1/talks/:talk";
    const counts = () => [read, WORK, "GET /api/v1/talks"].map((key) => t.asked.filter((a) => a.key === key).length);
    const size = () => [elements(view(t.now()).tree).length, new TextEncoder().encode(JSON.stringify(t.now().thread?.entries)).length];
    const lists = () => t.asked.filter((a) => a.key === "GET /api/v1/talks");
    lists()[0]!.answer({ items: [talk({ run: "run-1" })], next: null });
    await settle();
    const initial = size();
    expect(counts()).toEqual([1, 1, 2]);
    const page = { talk: talk({ run: "run-1" }), entries: ENTRIES, ...cut };
    const burst = () => {
      for (let i = 0; i < 200; i++) t.d.heard([], true);
    };
    burst();
    expect(counts()).toEqual([2, 2, 4]);
    t.ask(read).answer({ ...page, entries: [] });
    t.ask(WORK).fail(new Error("disconnected"));
    await settle();
    expect(counts()).toEqual([3, 3, 4]);
    lists()[2]!.answer({ items: [page.talk], next: null });
    lists()[3]!.answer({ items: [], next: null });
    await settle();
    lists()[4]!.answer({ items: [page.talk], next: null });
    lists()[5]!.answer({ items: [], next: null });
    t.ask(read).answer(page);
    t.ask(WORK).answer(writing("run-1"));
    await settle();
    expect(counts()).toEqual([3, 3, 6]);
    expect(size()).toEqual(initial);
    t.d.dispose();
  });

  test("hot tool and approval events keep live progress and coalesce both reads", async () => {
    const t = await opened(true);
    const read = "GET /api/v1/talks/:talk";
    const counts = () => [read, WORK].map((key) => t.asked.filter((a) => a.key === key).length);
    t.d.heard([record(1, { kind: "approval_asked", question: "ap", callId: "c", tool: "lookup" })], false);
    const work = t.now().thread!.work;
    for (let seq = 2; seq <= 202; seq++) {
      t.d.heard([record(seq, { kind: "tool_ended", tool: "lookup", callId: "c", result: { content: [] } }),
        { chat: CHAT, seq, kind: "state", key: "state", data: {}, at: seq }], false);
    }
    t.d.heard([piece("progress", "Checking")], false);
    expect(t.now().thread?.tail.progress).toBe("Checking");
    expect(counts()).toEqual([2, 2]);
    const page = { talk: talk({ run: "run-1" }), entries: ENTRIES, ...cut };
    t.ask(read).answer(page);
    t.ask(WORK).answer(work);
    await settle();
    expect(t.now().thread?.work.seq).toBe(202);
    expect(counts()).toEqual([3, 3]);
    t.ask(read).answer(page);
    t.ask(WORK).answer(t.now().thread!.work);
    await settle();
    expect(counts()).toEqual([3, 3]);
    t.d.dispose();
  });

  test("earlier pages and send acknowledgements cannot cross a reopen at the same cursor", async () => {
    const t = desk();
    const read = "GET /api/v1/talks/:talk";
    const page = { talk: talk(), entries: ENTRIES.slice(2), ...cut, next: "e3" };
    const open = async () => {
      t.d.open("talk-1");
      t.ask(read).answer(page);
      t.ask(WORK).answer(emptyWork(null));
      await settle();
    };
    await open();
    t.d.earlier();
    const old = t.ask(read);
    t.d.earlier();
    expect(t.ask(read)).toBe(old);
    let cleared = false;
    t.d.say("Next", () => { cleared = true; });
    const sent = t.ask("POST /api/v1/talks/:talk/messages");
    t.d.open("talk-2");
    await open();
    old.answer({ talk: talk(), entries: ENTRIES.slice(0, 2), ...cut });
    sent.answer({ talk: talk({ run: "old" }) });
    await settle();
    expect(cleared).toBe(false);
    expect(t.now().thread).toMatchObject({ talk: page.talk, entries: page.entries, before: page.next });
    t.d.earlier();
    const stale = t.ask(read);
    t.reset();
    t.ask(read).answer({ ...page, next: "changed" });
    stale.fail(new Error("stale"));
    await settle();
    expect(t.now().thread).toMatchObject({ before: "changed", said: null });
    t.d.earlier();
    t.ask(read).answer({ ...page, talk: talk({ run: "old" }), ...cut });
    await settle();
    expect(t.now().thread?.before).toBeNull();
    expect(t.now().thread?.stale).toBe(true);
    t.d.dispose();
  });

  test("a replacement subscription can restart its sequence while a new write is in flight", async () => {
    const { client, asked } = askingClient();
    let live!: LiveListener;
    let shown!: AssistantShown;
    const d = openDesk({
      ...client,
      follow(channel, listener) {
        if (channel === CHAT) live = listener;
        return () => {};
      },
    }, CHAT, (next) => { shown = next; });
    live.attached!();
    d.open("talk-1");
    asked.find((a) => a.key === "GET /api/v1/talks/:talk")!.answer({ talk: talk({ run: "run-1" }), entries: [], ...cut });
    await settle();
    live.events([{ ...piece("progress", "first"), seq: 30 }], null);
    expect(shown.thread?.tail.progress).toBe("first");
    let taken = false;
    d.say("Next", () => { taken = true; });
    live.attached!();
    live.events([piece("progress", "second")], null);
    expect(shown.thread?.tail.progress).toBe("second");
    asked.find((a) => a.key === "POST /api/v1/talks/:talk/messages")!.answer({ talk: talk({ run: "run-1" }) });
    await settle();
    expect(taken).toBe(true);
    d.dispose();
  });

  test("a new thread belongs to the selected channel until it is accepted or dismissed", async () => {
    const { client, asked } = askingClient();
    const live = new Map<string, LiveListener>();
    let shown!: AssistantShown;
    const d = openDesk({
      ...client,
      follow(channel, listener) {
        live.set(channel, listener);
        return () => { live.delete(channel); };
      },
    }, CHAT, (next) => { shown = next; });
    const opened: string[] = [];
    const post = (inChat: boolean) => {
      d.start("Next", inChat, (id) => opened.push(id));
      return asked.filter((a) => a.key === "POST /api/v1/talks").at(-1)!;
    };
    const here = live.get(CHAT)!;
    const other = [...live.values()].find((listener) => listener !== here)!;
    const first = post(true);
    other.reset();
    expect(shown.sending).toBe(true);
    first.answer({ talk: talk() });
    await settle();
    expect(opened).toEqual(["talk-1"]);
    const second = post(false);
    here.reset();
    expect(shown.sending).toBe(true);
    other.reset();
    expect(shown.sendProblem).toBeTruthy();
    second.answer({ talk: talk({ id: "talk-2", chat: null }) });
    const dismissed = post(true);
    d.open(null);
    dismissed.answer({ talk: talk({ id: "talk-3" }) });
    await settle();
    expect(shown.sending).toBe(false);
    expect(opened).toEqual(["talk-1"]);
    d.dispose();
  });

  test("concurrent controls stay busy independently through late replies and refuse duplicate presses", async () => {
    const t = await opened(true);
    t.d.heard([record(1, { kind: "approval_asked", question: "stop", callId: "c9", tool: "world_apply", lane: "engine" })], false);
    const work = t.now().thread!.work;
    t.ask(WORK).answer({ ...work, asks: [{ ...work.asks[0]!, rev: "approved", approval: "stop" }] });
    await settle();
    const disabled = (label: string) => elements(view(t.now()).tree)
      .filter((e) => e.type === "button" && textOf(e.props.children).startsWith(label))
      .map((e) => !!e.props.disabled);
    const writes = () => t.asked.filter((a) => a.key.startsWith("POST"));
    t.d.undo(7, toolOf(t));
    t.d.answer("stop", true);
    t.d.close();
    expect(disabled("Stop")).toEqual([false]);
    t.d.stop();
    expect(disabled("Undo")).toEqual([true, false]);
    expect(disabled("Go ahead")).toEqual([true]);
    expect(disabled("Close thread")).toEqual([true]);
    expect(disabled("Stop")).toEqual([true]);
    t.d.undo(7, toolOf(t));
    t.d.answer("stop", false);
    t.d.stop();
    t.d.close();
    expect(writes()).toHaveLength(4);
    expect(writes()[2]!.query).toEqual({ ...pin, op: operation(writes()[2]!.query) });
    writes()[2]!.fail(new Error("still open"));
    await settle();
    const close = t.ask("GET /api/v1/talks/:talk/close/:op");
    expect(close.params).toEqual({ talk: "talk-1", op: operation(writes()[2]!.query) });
    close.answer({ receipt: { op: close.params.op, requested: "closeTalk", state: "refused", observed: pin.rev,
      generation: pin.generation, argsDigest: "close", target: "talk-1", affected: [], survivors: [] } });
    writes()[1]!.answer(approved(writes()[1]!, "stop"));
    await settle();
    expect(disabled("Close thread")).toEqual([false]);
    expect(disabled("Stop")).toEqual([true]);
    t.d.stop();
    t.d.undo(7, toolOf(t));
    expect(writes()).toHaveLength(4);
    const op = operation(writes()[3]!.query);
    writes()[3]!.answer({ stopped: true, talk: talk(), state: "effective", op, receipt: { op, requested: "stopTalk",
      state: "effective", observed: pin.rev, generation: pin.generation, argsDigest: "stop",
      target: "talk-1", affected: [], survivors: [] } });
    await settle();
    expect(disabled("Undo")).toEqual([true, false]);
    t.d.undo(7, toolOf(t));
    t.d.undo(8, toolOf(t));
    expect(writes()).toHaveLength(5);
    writes()[4]!.answer({ recorded: ["12"], left: [], leftWords: [] });
    await settle();
    expect(disabled("Undo")).toEqual([true]);
    t.d.undo(7, toolOf(t));
    expect(writes()).toHaveLength(5);
    writes()[0]!.answer({ recorded: ["11"], left: [], leftWords: [] });
    await settle();
    expect(disabled("Undo")).toEqual([]);
    expect(t.now().thread?.busy).toEqual([]);
    t.d.dispose();
  });

  test("a reset invalidates an uncertain write and an earlier page never overwrites current rows", async () => {
    const t = desk();
    const read = "GET /api/v1/talks/:talk";
    const page = { talk: talk(), entries: ENTRIES.slice(1), ...cut, next: "e2" };
    t.d.open("talk-1");
    t.ask(read).answer(page);
    await settle();
    t.d.earlier();
    t.ask(read).answer({ ...page, next: undefined, entries: [ENTRIES[0], { ...ENTRIES[1], text: "stale" }] });
    await settle();
    expect(t.now().thread?.entries).toEqual(ENTRIES);
    let cleared = false;
    t.d.say("Next", () => { cleared = true; });
    t.reset();
    const sent = t.ask("POST /api/v1/talks/:talk/messages");
    sent.answer({ talk: talk({ run: "old" }) });
    await settle();
    expect(cleared).toBe(false);
    expect(t.now().sending).toBe(false);
    expect(t.now().sendProblem).toBeTruthy();
    expect(t.asked.filter((a) => a.key === sent.key)).toHaveLength(1);
    t.d.dispose();
  });

  test("hidden desks release both channels and ignore late callbacks after visibility returns", async () => {
    const { client, asked } = askingClient();
    const page = Object.assign(new EventTarget(), { hidden: true });
    const live = new Map<string, LiveListener>();
    let shown!: AssistantShown;
    const d = openDesk({
      ...client,
      follow(channel, listener) {
        live.set(channel, listener);
        return () => { live.delete(channel); };
      },
    }, CHAT, (next) => { shown = next; }, undefined, page);
    d.open("talk-1");
    expect(asked).toHaveLength(0);
    const toggle = () => {
      page.hidden = !page.hidden;
      page.dispatchEvent(new Event("visibilitychange"));
    };
    toggle();
    expect(asked).toHaveLength(5);
    const old = live.get(CHAT)!;
    toggle();
    old.reset();
    expect(live.size).toBe(0);
    expect(asked).toHaveLength(5);
    toggle();
    expect(asked).toHaveLength(10);
    const read = asked.filter((a) => a.key === "GET /api/v1/talks/:talk");
    read[1]!.answer({ talk: talk({ run: "run-1" }), entries: ENTRIES, ...cut });
    read[0]!.answer({ talk: talk(), entries: [], ...cut });
    await settle();
    const wrong = [...live.values()].find((l) => l !== live.get(CHAT))!;
    old.events([piece("content", "old")], null);
    wrong.events([piece("content", "elsewhere")], null);
    wrong.reset();
    const current = piece("content", "current");
    live.get(CHAT)!.events([current, current], null);
    expect(shown.thread?.tail.content).toBe("current");
    expect(shown.thread?.entries).toEqual(ENTRIES);
    expect(asked.filter((a) => a.key === WORK)).toHaveLength(2);
    d.dispose();
    toggle();
    toggle();
    expect(live.size).toBe(0);
  });

  test("lists the chat's threads and those of no chat, each with whether it is at work; with none, says what it is for", async () => {
    const t = desk();
    const lists = t.asked.filter((a) => a.key === "GET /api/v1/talks");
    expect(lists.map((a) => a.query)).toEqual([{ chat: CHAT, limit: 100 }, { chat: "none", limit: 100 }]);
    lists[0]?.answer({ items: [talk({ run: "run-1" })], next: null });
    lists[1]?.answer({ items: [talk({ id: "talk-2", chat: null, first: "A world before any chat", state: "closed" })], next: null });
    await settle();
    const { text } = view(t.now());
    expect(text).toContain("Build me a harbour town");
    expect(text).toContain("at work");
    expect(text).toContain("A world before any chat");
    expect(text).toContain("closed");

    const empty = desk();
    for (const a of empty.asked) a.answer({ items: [], next: null });
    await settle();
    const welcome = view(empty.now());
    expect(welcome.text).toContain("Your own agent outside the story");
    expect(elements(welcome.tree).filter((e) => e.props["data-talk-asks"] !== undefined)).toHaveLength(1);
  });

  test("a harness that keeps no threads (503) is said in words", async () => {
    const t = desk();
    for (const a of t.asked) a.fail(new RpeError(503, "This RPE's harness keeps no threads: the Assistant needs RPH's build 3."));
    await settle();
    expect(banners(view(t.now()).tree)).toContainEqual({ title: "The Assistant cannot work here yet", text: "The Assistant cannot work here yetThe Assistant is not available here: This RPE's harness keeps no threads: the Assistant needs RPH's build 3." });
  });

  test("a thread shows his messages, the agent's words but not raw thinking, and Undo per tool change", async () => {
    const t = await opened(false);
    const { tree, text } = view(t.now());
    expect(text).toContain("Build me a harbour town");
    expect(text).toContain("the docks");
    expect(text).not.toContain("He wants a town by the sea.");
    expect(text).toContain("world_create");
    expect(text).toContain("It changed: world Saltmere.");
    expect(text).toContain("Given while it worked: it took this into the work it was doing.");
    // A message no run took says so, and that the next one takes it up.
    expect(elements(tree).filter((e) => e.props["data-unanswered"] === "true").map((e) => e.props["data-entry"])).toEqual(["e4b"]);
    expect(text).toContain("Not answered: your next message takes it up.");
    expect(elements(tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Undo")).toHaveLength(2);
    expect(text).toContain("Saltmere\"");
  });

  test("an answer streams in from the live socket after the entries, and once they are read with it, it shows once", async () => {
    const t = await opened(true);
    t.d.heard([piece("thinking", "The lighthouse goes "), piece("thinking", "on the point."), piece("content", "A lighthouse "), piece("content", "on the point.")], false);
    let shown = view(t.now()).text;
    expect(shown).not.toContain("The lighthouse goes on the point.");
    expect(shown).toContain("A lighthouse on the point.");
    const before = t.asked.filter((a) => a.key === "GET /api/v1/talks/:talk").length;
    t.d.heard([piece("finish")], false);
    const reads = t.asked.filter((a) => a.key === "GET /api/v1/talks/:talk");
    expect(reads.length).toBe(before + 1);
    reads.at(-1)?.answer({ talk: talk(), entries: [...ENTRIES, { revision: "entry", kind: "agent", id: "e5", at: 1_400, agent: AGENT, text: "A lighthouse on the point." }], ...cut });
    await settle();
    shown = view(t.now()).text;
    expect(shown.split("A lighthouse on the point.").length - 1).toBe(1);
    expect(t.now().thread?.tail).toEqual(NO_TAIL);
  });

  for (const prior of ["North", "North first."]) {
    for (const visible of [false, true]) {
      for (const reset of [false, true]) {
        test(`a delayed read of “${prior}” (${visible ? "already shown" : "new to the page"}) keeps the next call's prefix ${reset ? "across a reset" : "while live"}`, async () => {
          const read = "GET /api/v1/talks/:talk";
          const first: TalkEntryShown = { revision: "entry", kind: "agent", id: "first", at: 4000, agent: AGENT, text: prior };
          const tool: TalkEntryShown = { revision: "entry", kind: "tool", id: "survey", at: 4000, agent: AGENT, call: "pieces", tool: "task", arguments: {}, answer: "", changes: [], undone: [], worded: [] };
          const saved = { talk: talk({ run: "run-1" }), entries: [first, tool], ...cut };
          let t = await opened(true, emptyWork("run-1"), []);
          const start = record(1, { kind: "call_started", model: "kite" });
          const handoff = record(3, { kind: "tool_started", tool: "task", callId: "pieces", args: {} });
          t.d.heard([
            start, piece("content", prior),
            record(2, { kind: "call_ended", text: prior, toolCalls: [{ id: "pieces", tool: "task", args: {} }] }),
            handoff,
          ], false);
          if (visible) {
            const work = t.now().thread!.work;
            t.d.dispose();
            t = await opened(true, work, saved.entries);
          }
          const next = record(7, { kind: "call_started", model: "kite" });
          t.d.heard([
            record(4, { kind: "call_ended", stop: "stop", text: "East dry.", toolCalls: [] }, "east"),
            record(5, { kind: "agent_ended", status: "done" }, "east"),
            record(6, { kind: "tool_ended", tool: "task", callId: "pieces", result: { content: [] } }),
          ], false);
          const delayed = t.ask(read);
          t.d.heard([next, piece("content", "North")], false);
          if (reset) {
            t.reset();
            t.ask(WORK).answer(t.now().thread!.work);
            t.d.heard([handoff, next], false);
          }
          delayed.answer(saved);
          await settle();
          const tail = () => textOf(elements(view(t.now()).tree).find((e) => e.props["data-talk-tail"] !== undefined));
          expect(tail()).toContain("North");
          expect(tail().includes("Live answer incomplete")).toBe(reset);
          if (t.ask(read) !== delayed) {
            t.ask(read).answer(saved);
            await settle();
          }
          t.d.heard([piece("content", " again.")], false);
          expect(tail()).toContain("North again.");
          expect(tail().includes("Live answer incomplete")).toBe(reset);
          const text = reset ? "North and east again." : "North again.";
          t.d.heard([record(8, { kind: "call_ended", text, toolCalls: [] }), piece("finish")], false);
          t.ask(read).answer({ talk: talk(), entries: [...saved.entries, { ...first, id: "second", text }], ...cut });
          await settle();
          const final = view(t.now());
          expect(final.text.split(text)).toHaveLength(2);
          expect(final.text.split("East dry.")).toHaveLength(2);
          expect(final.text).not.toContain("Live answer incomplete");
          expect(t.now().thread!.tail).toEqual(NO_TAIL);
        });
      }
    }
  }

  describe("a new run on the same thread while a read is out", () => {
    const read = "GET /api/v1/talks/:talk";
    const first: TalkEntryShown = { revision: "entry", kind: "agent", id: "north", at: 4000, agent: AGENT, text: "North again." };
    const entries: TalkEntryShown[] = [first, { revision: "entry", kind: "user", id: "next", at: 5000, text: "Next." }];
    const active = { talk: talk({ run: "run-2" }), entries, ...cut };
    const start = (run: string) => [
      record(1, { kind: "run_started", run: "talk" }, undefined, "talk-1", run),
      record(2, { kind: "agent_started" }, undefined, "talk-1", run),
      record(3, { kind: "call_started", model: "kite" }, undefined, "talk-1", run),
    ];
    const tail = (t: TestDesk) => textOf(elements(view(t.now()).tree).find((e) => e.props["data-talk-tail"] !== undefined));
    const save = async (t: TestDesk) => {
      t.d.heard([piece("finish")], false);
      t.ask(read).answer({ talk: talk(), entries: [...entries, { ...first, id: "last", text: "Cobalt beacon." }], ...cut });
      await settle();
      const final = view(t.now());
      expect(final.text.split("Cobalt beacon.")).toHaveLength(2);
      expect(final.text.split("North again.")).toHaveLength(2);
      expect(final.text).not.toContain("Live answer incomplete");
      expect(t.now().thread!.tail).toEqual(NO_TAIL);
    };

    for (const running of [false, true]) {
      for (const reset of [false, true]) {
        test(`an old ${running ? "active" : "idle"} read keeps only the new prefix ${reset ? "across reset" : "while live"}`, async () => {
          const prior = running ? [] : [first];
          const t = await opened(running, { ...emptyWork("run-1"), ended: !running }, prior);
          if (running) t.d.heard([...start("run-1"), piece("content", "North again.")], false);
          t.reset();
          const delayed = t.ask(read);
          const oldWork = t.now().thread!.work;
          // One active case loses the previous finish with the reset.
          if (running && !reset) t.d.heard([piece("finish")], false);
          t.d.heard(start("run-2"), false);
          t.d.heard([piece("content", "Cobalt")], false);
          expect(tail(t)).toContain("Cobalt");
          expect(tail(t)).not.toContain("North");
          const delayedWork = t.ask(WORK);
          if (reset) t.reset();
          delayedWork.answer(oldWork);
          delayed.answer({ talk: talk({ run: running ? "run-1" : null }), entries: prior, ...cut });
          await settle();
          expect(tail(t)).toContain("Cobalt");
          expect(tail(t).includes("Live answer incomplete")).toBe(reset);
          expect(view(t.now()).text).toContain("Waiting targets unknown.");
          t.ask(read).answer(active);
          t.ask(WORK).answer(t.now().thread!.work);
          await settle();
          expect(view(t.now()).text).toContain("Waiting for kite");
          t.d.heard([...start("run-1"), record(4, { kind: "run_ended" }), ...start("run-2")], false);
          t.ask(read).answer(active);
          await settle();
          t.d.heard([piece("content", " beacon.")], false);
          expect(tail(t)).toContain("Cobalt beacon.");
          expect(tail(t).includes("Live answer incomplete")).toBe(reset);
          await save(t);
        });
      }
    }

    test("a reset can read the old work before the new start while the old entries are still out", async () => {
      const old = writing("run-1");
      const t = await opened(true, old, []);
      t.d.heard([piece("content", first.text)], false);
      t.reset();
      const delayed = t.ask(read);
      t.ask(WORK).answer(old);
      await settle();
      t.d.heard([...start("run-2"), piece("content", "Cobalt")], false);
      expect(t.now().thread!.tail.content).toBe("Cobalt");
      t.ask(WORK).answer(writing("run-2"));
      await settle();
      delayed.answer({ talk: talk({ run: "run-1" }), entries: [], ...cut });
      await settle();
      t.ask(read).answer(active);
      await settle();
      t.d.heard([piece("content", " beacon.")], false);
      expect(t.now().thread!.tail.content).toBe("Cobalt beacon.");
      expect(tail(t)).not.toContain("Live answer incomplete");
      await save(t);
    });

    test("a second loss separates the next suffix before either stale read returns", async () => {
      const old = writing("run-1");
      const t = await opened(true, old, []);
      t.d.heard([piece("content", "North")], false);
      t.d.heard([piece("content", " again.")], true);
      const earlier = t.ask(read);
      const work = t.ask(WORK);
      t.d.heard([piece("content", " beacon.")], true);
      expect(t.now().thread!.tail.content).toBe(" beacon.");
      earlier.answer({ talk: talk(), entries: [first], ...cut });
      work.answer(old);
      await settle();
      expect(t.now().thread!.tail.content).toBe(" beacon.");
      t.ask(WORK).answer(writing("run-2"));
      t.ask(read).answer(active);
      await settle();
      expect(tail(t)).toContain("Live answer incomplete");
      expect(t.now().thread!.tail.content).toBe(" beacon.");
      await save(t);
    });

    for (const order of ["work first", "entries first", "missed batch", "idle"] as const) {
      test(`after losing both run boundaries the suffix stays separate through both reads: ${order}`, async () => {
        const idle = order === "idle";
        const t = await opened(!idle, { ...writing("run-1"), ended: idle }, idle ? [first] : []);
        if (!idle) t.d.heard([piece("content", first.text)], false);
        const suffix = piece("content", " beacon.");
        t.d.heard(order === "missed batch" ? [suffix] : [], true);
        const work = writing("run-2");
        if (order === "work first") t.ask(WORK).answer(work);
        if (order === "entries first") t.ask(read).answer(active);
        await settle();
        if (order !== "missed batch") t.d.heard([suffix], false);
        const check = () => {
          expect(t.now().thread!.tail.content).toBe(" beacon.");
          expect(tail(t)).toContain("Live answer incomplete");
        };
        check();
        if (order !== "work first") t.ask(WORK).answer(work);
        await settle();
        expect(t.now().thread!.talk.run).toBe("run-2");
        check();
        if (order !== "entries first") t.ask(read).answer(active);
        await settle();
        check();
        await save(t);
      });
    }

    for (const prior of ["North", "North first."]) {
      for (const held of [false, true]) {
        test(`a missed task handoff separates “${prior}” from the next call with reads ${held ? "held" : "settled"}`, async () => {
          const t = await opened(true, writing("run-1"), []);
          t.d.heard([piece("content", prior)], false);
          const saved = { talk: talk({ run: "run-1" }), entries: [{ ...first, text: prior }], ...cut };
          const settleReads = async () => {
            t.ask(read).answer(saved);
            t.ask(WORK).answer(writing("run-1", 11));
            await settle();
          };
          t.d.heard(held ? [piece("content", "North")] : [], true);
          await settleReads();
          if (!held) t.d.heard([piece("content", "North")], false);
          t.d.heard([piece("content", " again.")], false);
          expect(t.now().thread!.tail.content).toBe("North again.");
          expect(tail(t)).toContain("Live answer incomplete");
          t.d.heard([piece("finish")], false);
          t.ask(read).answer({ talk: talk(), entries: [...saved.entries, { ...first, id: "second" }], ...cut });
          await settle();
          expect(view(t.now()).text.split("North again.")).toHaveLength(2);
          expect(t.now().thread!.tail).toEqual(NO_TAIL);
        });
      }
    }

    test("unseen earlier run replay during a late reset cannot take the current suffix", async () => {
      const t = desk();
      t.d.open("talk-1");
      const current = writing("run-2");
      t.ask(read).answer(active);
      t.ask(WORK).answer(current);
      await settle();
      t.d.heard([piece("content", " beacon.")], false);
      t.reset();
      for (const event of [...start("run-1"), record(4, { kind: "call_ended", text: first.text, toolCalls: [] }), record(5, { kind: "agent_ended", status: "done" })]) {
        t.d.heard([event], false);
        expect(t.now().thread!.talk.run).toBe("run-2");
        expect(t.now().thread!.tail.content).toBe(" beacon.");
      }
      t.ask(WORK).answer(current);
      t.ask(read).answer(active);
      await settle();
      t.ask(read).answer(active);
      await settle();
      expect(tail(t)).toContain("beacon.");
      expect(tail(t)).toContain("Live answer incomplete");
      await save(t);
    });

    test("replay up to an old call start is not authority for the next thread fragment", async () => {
      const t = desk();
      t.d.open("talk-1");
      const current = writing("run-2");
      t.ask(read).answer(active);
      t.ask(WORK).answer(current);
      await settle();
      t.d.heard([piece("content", " bea")], false);
      t.reset();
      t.d.heard([...start("run-1"), piece("content", "con.")], false);
      expect(t.now().thread!.talk.run).toBe("run-2");
      expect(tail(t)).toContain("Live answer incomplete");
      for (let i = 0; i < 2; i++) {
        t.ask(WORK).answer(current);
        t.ask(read).answer(active);
        await settle();
      }
      expect(tail(t)).toContain("beacon.");
      await save(t);
    });

    test("a late open after the prefix cannot recover it from a replay of the call start", async () => {
      const t = desk();
      t.d.open("talk-1");
      t.ask(read).answer(active);
      t.ask(WORK).answer({ ...emptyWork("run-2"), seq: 3 });
      await settle();
      t.d.heard([...start("run-2"), piece("content", " beacon.")], false);
      t.d.heard([...start("run-1"), record(4, { kind: "run_ended" })], false);
      t.ask(read).answer(active);
      await settle();
      t.ask(read).answer(active);
      await settle();
      expect(tail(t)).toContain("beacon.");
      expect(tail(t)).not.toContain("Cobalt");
      expect(tail(t)).toContain("Live answer incomplete");
      await save(t);
    });

    test("a failed older read still drains the queued read; the failed new answer stays failed", async () => {
      const t = await opened(false);
      t.reset();
      t.d.heard([...start("run-2"), piece("content", "Cobalt"), piece("error")], false);
      t.ask(read).fail(new Error("offline"));
      await settle();
      expect(tail(t)).toContain("Cobalt");
      expect(view(t.now()).text).toContain("Its answer failed");
      t.ask(read).answer({ talk: talk(), entries, ...cut });
      await settle();
      expect(view(t.now()).text).toContain("Its answer failed");
      expect(view(t.now()).text).not.toContain("Cobalt");
    });
  });

  test("a tool handoff replaces the saved answer once, and a failed next answer keeps its error through idle", async () => {
    const t = await opened(true);
    const read = "GET /api/v1/talks/:talk";
    t.d.heard([record(1, { kind: "call_started", model: "kite" }), piece("content", "West clear.")], false);
    t.reset();
    const before = t.ask(read);
    t.d.heard([
      record(2, { kind: "call_ended", text: "West clear.", toolCalls: [{ id: "pieces", tool: "task", args: {} }] }),
      record(3, { kind: "tool_started", tool: "task", callId: "pieces", args: {} }),
    ], false);
    before.answer({ talk: talk({ run: "run-1" }), entries: ENTRIES, ...cut });
    await settle();
    expect(view(t.now()).text).toContain("West clear.");
    const entries = [...ENTRIES, { revision: "entry", kind: "agent", id: "west", at: 2100, agent: AGENT, text: "West clear." }];
    t.ask(read).answer({ talk: talk({ run: "run-1" }), entries, ...cut });
    await settle();
    expect(view(t.now()).text.split("West clear.")).toHaveLength(2);
    expect(t.now().thread!.tail).toEqual(NO_TAIL);
    t.d.heard([record(4, { kind: "call_started", model: "kite" }), piece("content", "West"), piece("error")], false);
    t.ask(read).answer({ talk: talk(), entries, ...cut });
    await settle();
    expect(view(t.now()).text).toContain("Its answer failed");
    expect(t.now().thread!.tail.content).toBe("");
    t.reset();
    const old = t.ask(read);
    t.d.open("talk-2");
    t.ask(read).answer({ talk: talk({ id: "talk-2" }), entries: [], ...cut });
    old.answer({ talk: talk(), entries, ...cut });
    await settle();
    expect(view(t.now()).text).not.toContain("Its answer failed");
    expect(view(t.now()).text).not.toContain("West");
  });

  test("one bounded tool page at a time on touch and keyboard, including earlier entries and repeated calls", async () => {
    const t = desk();
    const first = changed(1, { changeNext: 1 });
    const last = changed(90, { id: "last" });
    t.d.open("talk-1");
    t.ask(detail).answer({ talk: talk(), entries: [last], ...cut, next: "last" });
    await settle();
    t.d.earlier();
    t.ask(detail).answer({ talk: talk(), entries: [ENTRIES[0], first], ...cut });
    await settle();
    const show = (touch: boolean) => view(t.now(), { draft: "still here", touch, onChanges: t.d.changes, onUndo: t.d.undo });
    const reads = () => t.asked.filter((a) => a.key === detail).length;
    const initial = show(true);
    const nav = elements(initial.tree).find((e) => textOf(e.props.children) === "Next changes" && e.type === "button")!;
    expect(nav.props.type).toBe("button");
    expect(nav.props.class).toContain("block");
    const source = toolOf(t);
    const retained = t.now().thread!.entries;
    for (let i = 1; i <= 24; ++i) {
      const { tree } = show(i % 2 === 1);
      press(tree, "Next changes");
      press(tree, "Next changes");
      expect(reads()).toBe(i + 2);
      const request = t.ask(detail);
      expect(request.query).toEqual({ limit: 100, after: "last", changeEntry: "e3", changeAfter: i });
      const next = changed(i + 1, { changeNext: i === 24 ? undefined : i + 1, answer: "ignored".repeat(100000) });
      request.answer({ talk: talk(), entries: [changed(99, { id: "other" }), next], ...cut });
      await settle();
      expect(toolOf(t).changes).toEqual([i + 1]);
      expect(t.now().thread!.entries).toBe(retained);
      expect(JSON.stringify(t.now().thread!.drill).length).toBeLessThan(1000);
      expect(elements(show(false).tree).length).toBeLessThanOrEqual(elements(initial.tree).length + 3);
    }
    const final = show(false);
    expect(final.text).not.toContain("Next changes");
    expect(elements(final.tree).find((e) => e.type === "textarea")?.props.value).toBe("still here");
    const stale = toolOf(t);
    t.d.undo(1, source);
    press(final.tree, "Back to first changes");
    t.d.undo(25, stale);
    expect(t.asked.some((a) => a.key === reverse)).toBe(false);
    expect(toolOf(t).changes).toEqual([1]);
    expect(toolOf(t, "last").changes).toEqual([90]);
    expect(reads()).toBe(26);
    t.d.dispose();
  });

  test("earlier windows keep at most 100 changes and a displaced tool can still be inspected", async () => {
    const t = desk();
    t.d.open("talk-1");
    for (let n = 0; n < 3; n++) {
      if (n) t.d.earlier();
      const entries = Array.from({ length: 50 }, (_, i) => changed(1 + i + n * 50, { id: `e${n}-${i}` }));
      t.ask(detail).answer({ talk: talk(), entries, ...cut, next: entries[0]!.id });
      await settle();
    }
    expect(t.now().thread!.entries).toHaveLength(150);
    expect(elements(view(t.now()).tree).filter((e) => e.props["data-change"])).toHaveLength(100);
    const oldest = toolOf(t, "e2-0");
    expect(oldest.changes).toEqual([]);
    t.d.changes(oldest);
    expect(t.ask(detail).query).toEqual({ limit: 100, after: "e1-0", changeEntry: "e2-0" });
    t.ask(detail).answer({ talk: talk(), entries: [changed(101, { id: oldest.id })], ...cut, next: oldest.id });
    await settle();
    expect(toolOf(t, oldest.id).changes).toEqual([101]);
    t.d.dispose();
  });

  test("pushes fence a pending page and a pre-Undo detail cannot unlock a second press", async () => {
    const tool = changed(7, { changeNext: 7 });
    const t = await opened(true, emptyWork("run-1"), [tool]);
    const chat = talk({ run: "run-1" });
    const source = toolOf(t);
    t.d.changes(source);
    const old = t.ask(detail);
    t.d.heard([record(1, { kind: "tool_ended", tool: "lookup", callId: "c", result: { content: [] } })], false);
    expect(t.ask(detail)).not.toBe(old);
    old.answer({ talk: chat, entries: [changed(8)], ...cut });
    await settle();
    expect(toolOf(t)).toBe(source);
    t.d.undo(7, source);
    t.ask(reverse).answer({ recorded: ["10"], left: [], leftWords: [] });
    await settle();
    t.ask(detail).answer({ talk: chat, entries: [tool], ...cut });
    await settle();
    t.d.undo(7, toolOf(t));
    t.ask(detail).answer({ talk: chat, entries: [{ ...tool, undone: [7] }], ...cut });
    await settle();
    expect(view(t.now()).text).toContain("Undone already.");
    t.d.undo(7, source);
    expect(t.asked.filter((a) => a.key === reverse)).toHaveLength(1);
    t.d.dispose();
  });

  test("untrusted receipts, incomplete units and withheld pages cannot offer or issue Undo", async () => {
    const receipt = 'Done.{"receipt":{"changed":["shore"],"changes":[77],"undone":[7]}}';
    const huge = receipt.repeat(20000);
    const none = changed(7, { changes: [], worded: [], answer: receipt });
    const t = await opened(false, emptyWork(null), [none, changed(77, { id: "big", answer: huge, changes: [], worded: [] })]);
    expect(view(t.now()).text).toContain("It changed: shore.");
    expect(toolOf(t, "big").answer.length).toBeLessThan(100);
    expect(view(t.now()).text).not.toContain("Undo");
    t.d.undo(77, toolOf(t));
    expect(t.asked.some((a) => a.key === reverse)).toBe(false);
    t.d.dispose();
    const partial = changed(7, { worded: [{ change: 7, op: "set", words: null, with: [7], unitSize: 52 }] });
    for (const entry of [partial, changed(7, { worded: [] }), changed(7, { undone: [7] }),
      changed(7, { worded: [{ change: 7, op: "set", words: null, with: [7, 8], unitSize: 2 }] }),
      ...(["pending", "uncertain", "malformed", "oversize"] as const).map((changeState) => changed(7, { changeState }))]) {
      const d = await opened(false, emptyWork(null), [entry]);
      if (entry === partial) expect(view(d.now()).text).toContain("1 of 52");
      expect(elements(view(d.now()).tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Undo")).toHaveLength(0);
      d.d.undo(7, toolOf(d));
      expect(d.asked.some((a) => a.key === reverse)).toBe(false);
      d.d.dispose();
    }
  });

  test("pending and skipped changes continue explicitly, reject mismatched scope and release on loss, hiding or dismissal", async () => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const t = desk(doc);
    const pending = changed(1, { changeState: "pending", changes: [], worded: [] });
    const read = { talk: talk(), entries: [pending], ...cut };
    t.d.open("talk-1");
    t.ask(detail).answer(read);
    await settle();
    press(view(t.now(), { onChanges: t.d.changes }).tree, "Load changes");
    expect(t.ask(detail).query).toEqual({ limit: 100, changeEntry: "e3" });
    t.ask(detail).answer({ ...read, entries: [{ ...pending, changeState: "oversize", changeNext: 5 }] });
    await settle();
    t.d.changes(toolOf(t));
    expect(t.ask(detail).query).toEqual({ limit: 100, changeEntry: "e3", changeAfter: 5 });
    t.ask(detail).answer({ ...read, talk: talk({ chat: null }), entries: [changed(6)] });
    await settle();
    expect(toolOf(t).changes).toEqual([]);
    for (const cause of ["back", "loss", "hidden", "dismiss"]) {
      t.d.changes(toolOf(t));
      const old = t.ask(detail);
      if (cause === "back") t.d.changes(toolOf(t), true);
      if (cause === "loss") t.reset();
      if (cause === "hidden") {
        doc.hidden = true;
        doc.dispatchEvent(new Event("visibilitychange"));
        t.d.changes(toolOf(t));
        expect(t.ask(detail)).toBe(old);
        doc.hidden = false;
        doc.dispatchEvent(new Event("visibilitychange"));
      }
      if (cause === "dismiss") t.d.open(null);
      old.answer({ ...read, entries: [changed(6)] });
      await settle();
      expect(t.now().thread?.drill).toBeUndefined();
      if (cause === "loss" || cause === "hidden") {
        expect(t.ask(detail)).not.toBe(old);
        t.ask(detail).answer(read);
        await settle();
      }
    }
    expect(t.now().thread).toBeNull();
    t.d.dispose();
  });

  test("a prior selection cannot supply a success message or permission to a repeated id", async () => {
    const first = changed(7, { changeNext: 7 });
    const t = await opened(false, emptyWork(null), [first]);
    const select = async () => {
      t.d.changes(toolOf(t));
      t.ask(detail).answer({ talk: talk(), entries: [changed(8)], ...cut });
      await settle();
    };
    await select();
    t.d.undo(8, toolOf(t));
    t.ask(reverse).answer({ recorded: ["15"], left: [], leftWords: [] });
    await settle();
    expect(view(t.now()).text).toContain("Undone:");
    t.d.changes(toolOf(t), true);
    await select();
    expect(view(t.now()).text).not.toContain("Undone:");
    t.d.undo(8, toolOf(t));
    expect(t.asked.filter((a) => a.key === reverse)).toHaveLength(1);
    t.d.dispose();
  });

  test("a partial reversal never reports success, and a late failure cannot write into a replacement scope", async () => {
    const entry = changed(7, { changeNext: 8, changes: [7, 8], worded: [
      { change: 7, op: "set", words: null, with: [7, 8], unitSize: 2 },
      { change: 8, op: "set", words: null, with: [8, 7], unitSize: 2 },
    ] });
    const t = await opened(false, emptyWork(null), [entry]);
    press(view(t.now(), { onUndo: t.d.undo }).tree, "Undo");
    t.d.changes(toolOf(t));
    t.ask(detail).answer({ talk: talk(), entries: [changed(9)], ...cut });
    await settle();
    t.d.changes(toolOf(t), true);
    t.d.undo(7, toolOf(t));
    expect(t.asked.filter((a) => a.key === reverse)).toHaveLength(1);
    t.ask(reverse).answer({ recorded: ["10"], left: [], leftWords: [] });
    await settle();
    expect(view(t.now()).text).toContain("Undo not confirmed");
    expect(view(t.now()).text).not.toContain("Undone:");
    t.ask(detail).answer({ talk: talk(), entries: [entry], ...cut });
    await settle();
    t.d.undo(7, toolOf(t));
    expect(t.asked.filter((a) => a.key === reverse)).toHaveLength(2);
    t.d.open("talk-2");
    t.ask(detail).answer({ talk: talk({ id: "talk-2", state: "closed" }), entries: [entry], ...cut });
    t.ask(reverse).fail(new Error("previous refusal"));
    await settle();
    expect(view(t.now()).text).not.toContain("previous refusal");
    t.d.undo(7, toolOf(t));
    t.d.changes(toolOf(t));
    expect(t.asked.filter((a) => a.key === reverse)).toHaveLength(2);
    expect(t.now().thread?.drill).toBeUndefined();
    t.d.dispose();
  });

  test("unavailable work suppresses approval even behind a newer local trace", async () => {
    const t = await opened(true);
    t.d.heard([record(1, { kind: "approval_asked", question: "q", callId: "c9", tool: "world_apply", lane: "engine" })], false);
    t.ask(WORK).answer({ ...emptyWork("run-1"), unavailable: true });
    await settle();
    expect(view(t.now()).text).toContain("Showing the last confirmed activity.");
    expect(view(t.now()).text).not.toContain("Go ahead");
    t.d.answer("q", true);
    expect(t.asked.some((a) => a.key.startsWith("POST"))).toBe(false);
    t.d.dispose();
  });

  test("Undo undoes one change and says what it undid", async () => {
    const t = await opened(false);
    t.d.undo(7, toolOf(t));
    const undo = t.ask("POST /api/v1/talks/:talk/changes/:change/undo");
    expect(undo.params).toEqual({ talk: "talk-1", change: "7" });
    undo.answer({ recorded: ["c-31"], left: [], leftWords: [] });
    await settle();
    expect(view(t.now()).text).toContain("Undone: 1 change was recorded to reverse it.");
    expect(elements(view(t.now()).tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Undo")).toHaveLength(1);
  });

  test("a message while the agent works joins its work, and the page says how", async () => {
    const t = await opened(true);
    let taken = false;
    t.d.say("Make the lighthouse red", () => (taken = true));
    const sent = t.ask("POST /api/v1/talks/:talk/messages");
    expect(sent.body).toEqual({ message: "Make the lighthouse red" });
    sent.answer({ talk: talk({ run: "run-1" }) });
    await settle();
    expect(taken).toBe(true);
    expect(view(t.now()).text).toContain("Sent while it works: it joins the work going on");
    const { pressed, tree } = view(t.now());
    press(tree, "Stop");
    expect(pressed).toEqual(["stop"]);
  });

  test("an approval ask of its run is matched to the chat's waiting question and answered through the approvals route", async () => {
    const t = await opened(true);
    t.d.heard([record(1, { kind: "approval_asked", question: "ap-1", callId: "c9", tool: "world_apply", lane: "engine" })], false);
    expect(view(t.now(), { now: 5600 }).text).toContain("waiting 4.6 s · approval unavailable");
    const work = t.now().thread!.work;
    const beforeCommit = t.ask(WORK);
    t.d.heard([{ chat: CHAT, seq: 2, kind: "state", key: "state", data: {}, at: 5600 }], false);
    beforeCommit.answer(work);
    await settle();
    expect(view(t.now()).text).not.toContain("Go ahead");
    t.ask(WORK).answer({ ...work, asks: [{ ...work.asks[0]!, rev: "approved", approval: "ap-1" }] } satisfies TalkWork);
    await settle();
    const { text, pressed, tree } = view(t.now());
    expect(text).toContain("It waits for your word before world_apply");
    press(tree, "Go ahead");
    expect(pressed).toEqual([["answer", "ap-1", true]]);
    t.d.answer("ap-1", true);
    const answer = t.ask("POST /api/v1/chats/:chat/approvals/:approval/answer");
    expect([answer.params, answer.body]).toEqual([{ chat: CHAT, approval: "ap-1" }, { go: true, press: { ...pin, chat: CHAT, run: "run-1", rev: "approved", op: operation(answer.body) } }]);
    answer.answer(approved(answer, "ap-1"));
    await settle();
    expect(view(t.now()).text).toContain("Your word on world_apply: go ahead.");
  });

  test("helpers return independently of the parent; a late open and replay preserve failures, waits and only labeled summaries", async () => {
    const t = await opened(true);
    const first = record(3, { kind: "call_ended", stop: "stop", text: "Two boats found.", toolCalls: [], thinking: "secret", thinkingSummary: "Counted hulls." }, "east");
    t.d.heard([
      record(1, { kind: "tool_started", tool: "task", callId: "pieces", args: {} }),
      record(2, { kind: "call_started", model: "falcon" }, "west"),
      first,
    ], false);
    let shown = view(t.now(), { now: 6200 }).text;
    expect(shown).toContain("Two boats found.");
    expect(shown).toContain("Counted hulls.");
    expect(shown).not.toContain("secret");
    expect(shown).toContain("Waiting for falcon · 4.2 s");
    expect(shown).toContain("Waiting for task: west, east · 5.2 s");
    const failed = record(5, { kind: "agent_ended", status: "failed" }, "west");
    t.d.heard([
      record(4, { kind: "agent_ended", status: "done" }, "east"), failed,
      record(6, { kind: "tool_ended", callId: "pieces", tool: "task", result: { content: [], error: true } }),
      record(7, { kind: "tool_started", callId: "c", tool: "listen", args: { from: ["keeper"], until: "gm" } }),
      record(8, { kind: "call_ended", toolCalls: [], text: "Not this thread." }, "north", "talk-2"),
    ], false);
    const snapshot = t.now().thread!.work;
    const late = await opened(true, snapshot);
    shown = view(late.now(), { now: 9700 }).text;
    expect(shown).toContain("Waiting for listen: keeper, gm · 2.7 s");
    expect(shown).toContain("task failed");
    expect(shown).not.toContain("Not this thread.");
    expect(shown).toContain("2 helpers · 1 done · 1 failed");
    expect(shown).not.toContain("Result unknown.");
    expect(shown).not.toContain("Thinking summary unavailable.");
    expect(shown).toContain("Stop");
    late.d.heard([], true);
    late.d.heard([first, failed, record(8, { kind: "run_ended" })], false);
    late.ask(WORK).answer(snapshot);
    late.ask("GET /api/v1/talks/:talk").answer({ talk: talk(), entries: [{ revision: "entry", kind: "agent", id: "last", at: 8800, agent: AGENT, text: "Parent replied." }], ...cut });
    await settle();
    const final = view(late.now());
    expect(final.text.split("Two boats found.")).toHaveLength(2);
    expect(final.text).toContain("Parent replied.");
    expect(final.text).not.toContain("Waiting for listen");
    expect(textOf(elements(final.tree).find((e) => e.props["data-worker"] === "west"))).toContain("failed");
  });

  for (const idleFirst of [true, false]) {
    const order = idleFirst ? "idle then /work" : "/work then idle";
    test(`a reset keeps completed helpers and shows the last result after ${order}`, async () => {
      const active = [
        record(1, { kind: "tool_started", tool: "task", callId: "pieces", args: {} }),
        record(2, { kind: "call_ended", stop: "stop", text: "Pier clear.", toolCalls: [] }, "east"),
        record(3, { kind: "agent_ended", status: "done" }, "east"),
        record(4, { kind: "agent_ended", status: "failed" }, "west"),
        record(5, { kind: "call_started", model: "kite" }, "north"),
      ].reduce((work, event) => advanceWork(work, event.data), emptyWork("run-1"));
      const t = await opened(true, active, []);
      t.reset();
      const thread = t.ask("GET /api/v1/talks/:talk");
      const work = t.ask(WORK);
      // Only the saved work has the last helper's answer. The talk ended without a live run_ended.
      const finished = [
        record(6, { kind: "call_ended", stop: "stop", text: "Buoy lit.", toolCalls: [] }, "north"),
        record(7, { kind: "agent_ended", status: "done" }, "north"),
        record(8, { kind: "tool_ended", tool: "task", callId: "pieces", result: { content: [] } }),
        record(9, { kind: "agent_ended", status: "done" }),
      ].reduce((work, event) => advanceWork(work, event.data), active);
      const idle = () => thread.answer({ talk: talk(), entries: [], ...cut });
      const complete = () => work.answer({ ...finished, ended: true });
      if (idleFirst) idle();
      else complete();
      await settle();
      expect(t.now().thread!.talk.run).toBe(idleFirst ? null : "run-1");
      expect(t.now().thread!.work.seq).toBe(idleFirst ? 5 : 9);
      if (idleFirst) complete();
      else idle();
      await settle();

      const shown = t.now().thread!;
      expect(shown.talk.run).toBeNull();
      expect(shown.work).toMatchObject({ run: "run-1", seq: 9, ended: true });
      expect(shown.work.agents.map(({ id, status, result }) => [id, status, result])).toEqual([
        [AGENT.id, "done", null],
        ["east", "done", "Pier clear."],
        ["west", "failed", null],
        ["north", "done", "Buoy lit."],
      ]);
      const { text } = view(t.now());
      expect(text.split("Pier clear.")).toHaveLength(2);
      expect(text.split("Buoy lit.")).toHaveLength(2);
    });
  }

  test("an unavailable activity read does not borrow another thread's results or show an invented completion", async () => {
    const t = desk();
    t.d.open("talk-1");
    const old = t.ask(WORK);
    t.d.open("talk-2");
    t.ask("GET /api/v1/talks/:talk").answer({ talk: talk({ id: "talk-2", run: "run-2" }), entries: [], ...cut });
    t.ask(WORK).fail(new Error("offline"));
    old.answer(emptyWork("run-1"));
    await settle();
    expect(view(t.now()).text).toContain("Current activity unknown: offline");
    expect(t.now().thread?.work.run).toBeNull();
  });

  test("Enter in the composer sends, the Welcome's asks fill it, and the page is in both shells' bars, with or without a chat", () => {
    const { tree, pressed } = view({ chat: CHAT, lists: { chat: { items: [], next: null, loading: false, problem: null }, none: { items: [], next: null, loading: false, problem: null } }, open: null, thread: null, unavailable: null, sending: false, sendProblem: null }, { starting: true, draft: "Hello" });
    const area = elements(tree).find((e) => e.type === "textarea");
    const onKeyDown = area?.props.onKeyDown as (event: { key: string; shiftKey: boolean; isComposing: boolean; preventDefault(): void }) => void;
    onKeyDown({ key: "Enter", shiftKey: true, isComposing: false, preventDefault: () => undefined });
    onKeyDown({ key: "Enter", shiftKey: false, isComposing: false, preventDefault: () => undefined });
    expect(pressed).toEqual(["send"]);
    expect(PAGES.find((p) => p.id === "assistant")).toMatchObject({ title: "Assistant", shells: ["web", "drawer"], needsChat: false, withChat: true, often: true, order: 15 });
  });
});

describe("the Assistant page's model", () => {
  test("a tool reached through tool_use is named in its row, with what it went through, and a search says what it looked for", async () => {
    const t = await opened(false);
    const { tree } = view(t.now());
    const row = (id: string) => elements(tree).find((e) => e.props["data-entry"] === id);
    expect(textOf(row("e3u"))).toStartWith("worlds_listthrough tool_use");
    expect(textOf(row("e3s"))).toStartWith("tool_searchLooked for tools: “list the worlds”");
  });

  test("late fragments are marked, a reset keeps known words and earlier pages until the reply commits", async () => {
    const work = writing("run-1");
    const late = await opened(true, work);
    const read = "GET /api/v1/talks/:talk";
    late.d.heard([piece("content", "First buoy.")], false);
    expect(view(late.now()).text).toContain("Live answer incomplete");
    late.d.heard([], true);
    late.d.heard([piece("content", " Last buoy.")], false);
    expect(late.now().thread!.tail.content).toBe(" Last buoy.");
    late.ask(read).answer({ talk: talk({ run: "run-1" }), entries: ENTRIES.slice(2), ...cut, next: "e3" });
    late.ask(WORK).answer(work);
    await settle();
    expect(view(late.now()).text).toContain("First buoy. Last buoy.");
    expect(late.now().thread!.entries[0]?.id).toBe("e1");
    late.d.heard([piece("finish")], false);
    late.ask(read).answer({ talk: talk(), entries: [...ENTRIES, { revision: "entry", kind: "agent", agent: AGENT, id: "e5", at: 3_000, text: "Harbour. First buoy. Last buoy." }], ...cut });
    await settle();
    const text = view(late.now()).text;
    expect(text).toContain("Harbour. First buoy. Last buoy.");
    expect(text.split("First buoy.")).toHaveLength(2);
    expect(text).not.toContain("Live answer incomplete");
  });

  test("a kept helper has a separate failed stint; an interrupted answer cannot become a final result", async () => {
    const t = await opened(true);
    const first = record(1, { kind: "call_ended", stop: "stop", text: "Pier clear.", toolCalls: [] }, "keeper");
    const next = (seq: number, event: object) => {
      const e = record(seq, event, "keeper");
      e.data.parent!.call = "again";
      return e;
    };
    const events = [
      first, record(2, { kind: "agent_ended", status: "done" }, "keeper"),
      record(3, { kind: "tool_started", tool: "agent_message", callId: "again", args: {} }),
      next(4, { kind: "call_started", model: "kite" }),
      next(5, { kind: "call_ended", stop: "length", cutShort: true, text: "Depth is", toolCalls: [], thinking: "not for display" }),
    ];
    t.d.heard(events, false);
    expect(view(t.now()).text).toContain("Waiting for agent_message: keeper");
    t.d.heard([...events, next(6, { kind: "agent_ended", status: "failed" })], false);
    const rows = elements(view(t.now()).tree).filter((e) => e.props["data-worker"] === "keeper").map((e) => textOf(e));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Pier clear.");
    expect(rows[1]).toContain("failed");
    expect(rows[1]).toContain("Partial output");
    expect(rows[1]).toContain("Depth is");
    expect(rows[1]).not.toContain("Pier clear.");
    expect(rows[1]).not.toContain("not for display");
    expect(t.now().thread!.work.agents.at(-1)?.result).toBeNull();
  });

  test("on a linked restart only the runners that returned reopen their interrupted waits", async () => {
    const t = await opened(true);
    t.d.heard([
      record(1, { kind: "tool_started", tool: "task", callId: "pieces", args: {} }),
      record(2, { kind: "agent_ended", status: "failed" }, "east"),
      record(3, { kind: "call_failed", failure: "connection" }, "west"),
      record(4, { kind: "agent_ended", status: "failed" }, "west"),
      record(5, { kind: "agent_ended", status: "failed" }),
    ], false);
    expect(view(t.now()).text).not.toContain("Waiting for task");
    t.d.heard([
      record(6, { kind: "agent_started" }),
      record(7, { kind: "agent_started" }, "west"),
      record(8, { kind: "call_failed", failure: "restarted" }, "west"),
      record(9, { kind: "call_started", model: "kite" }, "west"),
    ], false);
    const shown = view(t.now()).text;
    expect(shown).toContain("Waiting for task: west");
    expect(shown).toContain("Waiting for kite");
    expect(shown).not.toContain("Model call failed");
    expect(t.now().thread!.work.agents.filter((a) => a.status === "failed").map((a) => a.id)).toEqual(["east"]);
  });

  test("a job read names its job and elapsed waits use the server clock, never a negative duration", async () => {
    const t = await opened(true, { ...emptyWork("run-1"), now: 5_000 });
    t.d.heard([record(1, { kind: "tool_started", callId: "c", tool: "tool_use", args: { name: "owner_job_read", args: { job: "chart-3" } } })], false);
    const shown = view(t.now(), { now: Date.now() + 1000 }).text;
    expect(shown).toContain("Waiting for owner_job_read: chart-3 · 5");
    expect(view(t.now(), { now: Date.now() - 10_000 }).text).toContain("elapsed time unknown");
  });

  test("legacy asks never inherit another question's answer or allow a press", async () => {
    const t = await opened(true);
    const common = { callId: "same", tool: "world_apply", lane: "engine" };
    t.d.heard([
      record(1, { ...common, kind: "approval_asked" }),
      record(2, { ...common, kind: "approval_asked", question: "new" }),
      record(3, { ...common, kind: "approval_answered", question: "new", answer: { go: true } }),
    ], false);
    expect(t.now().thread!.work.asks.map((a) => a.answer)).toEqual([null, { go: true }]);
    t.d.answer("new", false);
    expect(t.asked.some((a) => a.key.endsWith("/answer"))).toBe(false);
    expect(view(t.now()).text).not.toContain("Go ahead");
  });

  test("a tool's answer gives up its receipt", () => {
    expect(answerParts('Done.{"receipt":{"changed":["a"],"changes":[3]}}')).toEqual({ words: "Done.", receipt: { changed: ["a"] } });
    expect(answerParts("No receipt here.")).toEqual({ words: "No receipt here.", receipt: null });
  });

  test("a tool call's Undo rows: one per edit, in the change's own words", () => {
    const call: Extract<TalkEntryShown, { kind: "tool" }> = {
      kind: "tool",
      id: "e9",
      at: 1,
      agent: AGENT,
      call: "c9",
      tool: "tool_use",
      arguments: { name: "gm_time", args: {} },
      answer: "Done.",
      changes: [1, 2, 3],
      undone: [3],
      worded: [
        { change: 1, op: "store.marker", words: "Paused the clock", unitSize: 2, with: [1, 2] },
        { change: 2, op: "engine.pause", words: null, unitSize: 2, with: [2, 1] },
        { change: 3, op: "set", words: "Mara: secret is now the heir", unitSize: 1, with: [3] },
      ],
    };
    expect(changeRows(call)).toEqual([
      { change: 1, ids: [1, 2], size: 2, words: "Paused the clock", own: true, undone: false },
      { change: 3, ids: [3], size: 1, words: "Mara: secret is now the heir", own: true, undone: true },
    ]);
    expect(changeRows({ ...call, worded: [] })).toEqual([]);
  });
});
