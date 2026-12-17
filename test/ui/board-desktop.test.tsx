// Live §5.4. Exercise the real board and projection in the kept shell fixture.
// One reader over the in-memory page road owns commands through reflow.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { render } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { act } from "preact/test-utils";
import type { BoardRead, BoardRun } from "../../src/shared/board";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { PageFor } from "../../src/ui/frame";
import { hashOf, routeOfHash } from "../../src/ui/web";
import { drawerClient } from "../../src/ui/extension";
import { createClient } from "../../src/ui/client";
import type { LiveUpdate } from "../../src/ui/roads";
import { isRecord } from "../../src/shared/json";
import { useBoard } from "../../src/ui/board/data";
import { brief } from "../../src/ui/board/desktop-words";
import { handTimers } from "./kept/bed";
import { createStore } from "../../src/ui/store";
import { createUiSettings, UiSettingsContext } from "../../src/ui/ui-settings";
import { Board, type DesktopProps } from "../../src/ui/board/board";
import { Layouts, observeSelection, type BoardSelection } from "../../src/ui/board/layouts";
import { measure } from "../../src/ui/board/layout";
import { openPage, type Page, PageElement, PageEvent } from "./kept/dom";

function cut(): BoardRead {
  const path = { space: "stage", branch: "main", epoch: "one", turn: "dawn", attempt: "assignment" };
  const scope = { user: "reader", chat: "play", session: "shelf", turn: "dawn" };
  const agents = ["reed", "brook", "lake", "bay", "sea"].map((key, n) =>
    ({ key, id: "handle" + n, definition: "role", agentLane: n < 3 ? "story" : "world" }));
  const now: BoardRun = { path, scope, generation: "new", run: "north", what: "turn", source: "live",
    state: "active", started: 100, held: false, holds: [], agents, liveRev: "live",
    sessions: agents.map(a => ({ key: a.key, agent: a.id, agentLane: a.agentLane, stretch: "first", since: 150, state: "waiting" })),
    activity: { waiting: { count: 1, oldest: { kind: "player", id: "decision", at: 201, agent: agents[0].id } } },
    asking: [{ agent: agents[0], id: "decision", at: 201, rev: "ask", call: "query", preview: "Go?", size: 3 }],
    usage: { calls: 9, input: 15, output: 19, cacheRead: 0, cacheWrite: 0 },
    waits: [{ agent: agents[0], id: "pending", rev: "v", since: 200, reason: { on: "join", join: "meet", pieces: ["dock"] } }] };
  const past: BoardRun = { path, scope, generation: "old", run: "south", what: "turn", source: "history",
    state: "ended", ended: 90, agents: [{ id: "old", definition: "past", key: "river", agentLane: "world" }] };
  const press = { chat: scope.chat, epoch: path.epoch, turn: scope.turn, generation: now.generation,
    run: now.run, attempt: path.attempt, rev: "member", sessionIncarnation: "seat" };
  const stop = { affected: ["reed"], survivors: ["brook"], lead: null };
  return { scope: path, epoch: path.epoch, asOf: "cut", access: "view", waitingRev: "waiting",
    waiting: { rev: "waiting", items: [{ kind: "player", agent: agents[0].id, id: "decision",
      at: 201, call: "query", text: "Go?", press: { ...press, rev: "ask" } }] },
    choices: [
      { kind: "session", key: "reed", idle: false, held: false, press, stop },
      { kind: "session", key: "brook", idle: false, held: false, press: { ...press, sessionIncarnation: "second" } },
      { kind: "lane", lane: "story", held: true, press, stop },
      { kind: "agent", agent: "handle0", retry: "now", change: true, press: { ...press, attempt: "a".repeat(64) } },
    ],
    watermarks: [{ run: now.run, generation: now.generation, scope, epoch: path.epoch, asOf: "cut", oldest: 1, high: 7, through: 7 }],
    runs: [now, past], streamHeads: [], more: false, gaps: [],
    rows: [0, 0, 0, 1, 2, 3, 4].map((i, n) => ({ run: now.run, scope, generation: now.generation,
      seq: n + 1, agent: agents[i], kind: "agent_started", at: 300 + n })) };
}

let page: Page;
let host: HTMLElement;
let width: number;
const observers = new Set<() => void>();
const read = () => [...observers].forEach(notify => notify());
const bounds = PageElement.prototype.getBoundingClientRect;
beforeEach(() => {
  page = openPage();
  host = document.createElement("div");
  document.body.append(host);
  width = 1120;
  Object.defineProperty(page.document.documentElement, "clientHeight", { value: 800 });
  PageElement.prototype.getBoundingClientRect = function () {
    return { ...bounds.call(this), width, top: 72 };
  };
  globalThis.ResizeObserver = class extends ResizeObserver {
    notify: () => void;
    constructor(cb: ResizeObserverCallback) {
      super(cb);
      this.notify = () => cb([], this);
      observers.add(this.notify);
    }
    override disconnect() {
      super.disconnect();
      observers.delete(this.notify);
    }
  };
});
afterEach(async () => {
  try {
    await act(() => render(null, host));
    expect(page.listening()).toBe(0);
    expect(observers.size).toBe(0);
  } finally {
    PageElement.prototype.getBoundingClientRect = bounds;
    page.close();
  }
});

function find(selector: string) {
  const el = page.document.querySelector(selector);
  if (!el) throw new Error("Missing " + selector);
  return el;
}
function button(label: string) {
  const el = page.document.querySelectorAll("button").find(b => b.textContent.trim() === label || b.getAttribute("aria-label") === label);
  if (!el) throw new Error("Missing button " + label);
  return el;
}
async function key(key: string, el = find(".rpe-desktop"), extra = {}) {
  const event = Object.assign(new PageEvent("keydown", { key }), extra);
  await act(() => void el.dispatchEvent(event));
  return event.defaultPrevented;
}
const click = (el: PageElement) => act(() => el.click());

const flush = () => act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });

async function mount(drawer = false, source = cut(), writable = true, responsive: boolean | "page" = false,
  at?: readonly string[]) {
  const actions: string[] = [];
  const routes: Route[] = [];
  const live = new Set<string>();
  const timers = handTimers();
  const posts: { path: string; body: unknown }[] = [];
  const reads: string[] = [];
  const lifetime = new AbortController();
  const follows = new Set<string>();
  let attached = 0;
  let emit: ((event: LiveUpdate) => void) | undefined;
  let refuse = false;
  let lost = false;
  let receipt: unknown;
  const settings = createUiSettings(null);
  let cursor: BoardSelection | null = null;
  const chat = source.runs[0].scope.chat ?? null;
  const router = createStore<Route>({ page: "live", chat, at });
  const registered = responsive === "page";
  if (registered && source.access) source.access = "a".repeat(64);
  const grant = { signal: lifetime.signal, scope: source.scope, chat, user: "reader", access: "view" };
  const app: UiApp = {
    timers, shell: drawer ? "drawer" : "web", route: router,
    client: createClient({ timers, canSwitch: false, missing: createStore(null), settings, close() {},
      connect: async () => ({
        credential: { token: () => "", renew: async () => false }, state: { phase: "relay", why: "fixture" },
        road: {
          kind: "relay", close() {}, onLive(listener) { emit = listener; return () => { emit = undefined; }; },
          async follow(id) { follows.add(id); attached++; }, async unfollow(id) { follows.delete(id); },
          async request(method, path, value) {
            if (method === "POST") {
              const body: unknown = JSON.parse(value ?? "{}");
              posts.push({ path, body });
              if (lost) return { status: 503, text: "{}" };
              if (!isRecord(body) || !isRecord(body.press)) throw Error("Missing press");
              return { status: 200, text: JSON.stringify({ receipt: { op: body.press.op, requested: "pauseSession",
                state: refuse ? "refused" : "pending", target: "reed", generation: "new", observed: "member", argsDigest: "hash",
                affected: ["reed"], survivors: ["brook"] } }) };
            }
            reads.push(path);
            if (path.includes("/live/board-reader")) return writable ? { status: 200,
              text: JSON.stringify({ chat, user: "reader", scope: source.scope, access: source.access }) } : { status: 503, text: "{}" };
            if (registered && !source.access) return { status: 503, text: "{}" };
            if (path.includes("/whole?")) return { status: 200, text: JSON.stringify({ ...source, rows: [] }) };
            if (path.includes("/receipts/")) return { status: 200, text: JSON.stringify(receipt ?? {}) };
            const answer = path.includes("cursor=") ? { ...source, more: false, next: undefined } :
              path.includes("/board") ? source : path.endsWith("/connections") ? { connections: [] } : {};
            return { status: 200, text: JSON.stringify(answer) };
          },
        },
      }),
    }),
    keptHost() { throw new Error("No host"); }, async kept() { throw new Error("No views"); },
    go(route) {
      routes.push(route);
      if (registered && route.page === "live") {
        router.set(route);
        draw();
      }
    },
  };
  function List(p: Parameters<DesktopProps["column"]>[0]) {
    const [open, set] = useState<string>();
    useLayoutEffect(() => {
      live.add(p.id);
      return () => { live.delete(p.id); };
    }, [p.id]);
    return <div data-limit={p.limit} data-lines={p.lines}>
      <button data-board-first="" onClick={() => actions.push("first")} />
      <button data-board-last="" onClick={() => actions.push("last")} />
      <button data-board-follow="" onClick={() => actions.push("follow")} />
      {p.rows.slice(0, p.limit).map(r => <button key={r.id} data-board-row={r.id} aria-expanded={open === r.id}
        tabIndex={p.selected === r.id ? 0 : -1} onClick={() => {
          set(open === r.id ? undefined : r.id);
          p.pick(r.id);
          p.inspect(r);
        }}>{r.seq}</button>)}
    </div>;
  }
  const props: Pick<DesktopProps, "drawer" | "mode" | "columnPx" | "panePx" | "rows" | "lines" | "focusId"> = {
    drawer, mode: "wide", columnPx: 340, panePx: 440, rows: 11, lines: 8,
  };
  let data!: ReturnType<typeof useBoard>;
  function Live() {
    data = useBoard({ chat }, writable ? grant : null);
    if (responsive) return <Layouts data={data} column={p => <List {...p} />}
      selection={cursor} focus={next => { cursor = next; }}
      panes={(layout, pane, target) => <span data-slot={pane}>{layout} {target?.id}</span>}
      inspect={r => actions.push("inspect" + r.seq)} />;
    return <Board {...data} {...props}
      column={p => <List {...p} />} panes={layout => <span>{layout}</span>}
      show={name => actions.push(name)} inspect={r => actions.push("inspect" + r.seq)}
      focus={id => { props.focusId = id; draw(); }} />;
  }
  const visible = createStore(true);
  const shown = registered && drawer ? { ...app, client: drawerClient(app.client, visible, router) } : app;
  function draw() {
    render(<AppContext.Provider value={shown}><UiSettingsContext.Provider value={settings}>
      {registered ? <PageFor route={routeOfHash(hashOf(router.get()))}/> : <Live />}
    </UiSettingsContext.Provider></AppContext.Provider>, host);
  }
  async function publish() {
    await flush();
    await act(() => timers.advance(100));
  }
  await act(draw);
  await publish();
  if (!registered && !data.board.heads.length) throw Error(data.problem ?? "No page");
  return { get board() { return data.board; }, get steer() { return data.steer; }, live, props, routes, actions,
    posts, reads, follows, visible, get attached() { return attached; }, ticking: timers.waiting,
    update: (patch: Partial<typeof props>) => act(() => { Object.assign(props, patch); draw(); }),
    replace: async (next: BoardRead) => {
      source = next;
      await act(() => data.refresh());
      await publish();
    },
    refresh: () => data.refresh(), publish,
    allow() { writable = true; },
    deny: () => act(() => { emit?.({ type: "refused", message: "Denied." }); }),
    refuse() { refuse = true; },
    lose() { lost = true; },
    async recover(response: unknown) {
      receipt = response;
      if (!chat || !emit) throw Error("No chat");
      await act(() => { emit?.({ type: "reset", chat }); });
      await publish();
      await publish();
      await publish();
    },
    get cursor() { return cursor; },
    choose: (id: string) => act(() => { cursor = observeSelection(data, id); draw(); }),
    settings: (values: Record<string, number>) => act(() => settings.take(values)),
    failure: async (error: string) => {
      if (!chat || !emit) throw Error("No chat");
      emit({ type: "events", chat, events: [{ kind: "handler_failed", chat, at: 99, seq: 1,
        data: { op: "write", error, turn: "dawn", change: null } }] });
      await publish();
    },
    revoke: () => act(() => lifetime.abort()),
    resize: (px: number) => act(() => { width = px; read(); }) };
}
function limits() {
  return page.document.querySelectorAll("[data-limit]").map(el => Number(el.getAttribute("data-limit")));
}

test("container thresholds, hidden columns, folded finished work and aggregate list budget", async () => {
  expect([280, 679, 680, 1119, 1120].map(w => measure(w, 340, 440))).toEqual(["mobile", "mobile", "split", "split", "wide"]);
  expect([719, 720, 1199, 1200].map(w => measure(w, 360, 480))).toEqual(["mobile", "split", "split", "wide"]);
  const { live, board, props, resize, update } = await mount();
  const ids = board.sessions.map(s => s.id);
  expect(page.document.activeElement === find(".rpe-desktop")).toBe(true);
  expect(find(".rpe-desktop").style.height).toBe("728px");
  expect([...live]).toEqual(ids.slice(0, 2));
  expect(limits()).toEqual([6, 5]);
  const rail = find(".desk-rail");
  Object.assign(rail, { scrollLeft: 1064 });
  await act(() => void rail.dispatchEvent(new PageEvent("scroll")));
  expect([...live]).toEqual(ids.slice(3, 5));
  expect(find(".desk-cell").style.width).toBe("340px");
  expect(rail.firstChild instanceof PageElement && rail.firstChild.style.flex).toBe("0 0 1020px");
  await act(() => {
    // The drawer loads Preact compat, which maps onFocus to focusin.
    const fold = find(".desk-fold");
    fold.dispatchEvent(new PageEvent("focus"));
    fold.dispatchEvent(new PageEvent("focusin", { bubbles: false }));
  });
  expect(props.focusId).toBe(ids[5]);
  expect(live.has(ids[5])).toBe(true);
  await update({ columnPx: 360, panePx: 480, lines: 4, rows: 5 });
  await resize(1200);
  expect(find("[data-lines]").getAttribute("data-lines")).toBe("4");
  expect(limits().reduce((a, b) => a + b)).toBe(5);
  await key("1");
  expect(live.has(ids[0])).toBe(true);
  expect(page.document.activeElement.getAttribute("data-session-column")).toBe(ids[0]);
});

test("Split, pin, reflow, expand, unpin and teardown retain only mounted comparisons", async () => {
  const { live, board, update, resize, ticking } = await mount(true);
  const ids = board.sessions.map(s => s.id);
  expect(page.document.activeElement).toBe(page.document.body);
  await key("2");
  await click(button("Pin"));
  await key("3");
  expect(find(".desk-side").textContent).toContain("Pinned · brook");
  expect(limits().reduce((a, b) => a + b)).toBe(11);
  const slider = find(".desk-size input");
  Object.assign(slider, { valueAsNumber: 700 });
  await act(() => void slider.dispatchEvent(new PageEvent("input")));
  expect(find(".desk-work").style.gridTemplateColumns).toContain("700px");
  await resize(680);
  await update({ mode: "split" });
  expect(live.size).toBe(2);
  expect(live.has(ids[2])).toBe(true);
  expect(find(".desk-main").textContent).toContain("lake");
  expect(find(".desk-side").textContent).toContain("Pinned · brook");
  await click(button("Expand"));
  expect(limits()).toEqual([11]);
  await click(button("Restore"));
  await click(button("Unpin"));
  expect([...live]).toEqual([ids[2]]);
  await resize(280);
  await click(button("Inspector"));
  expect(live.size).toBe(0);
  await click(button("Restore"));
  expect([...live]).toEqual([ids[2]]);
  expect(ticking()).toBeGreaterThan(0);
  await act(() => render(null, host));
  expect(live.size).toBe(0);
  expect(ticking()).toBe(0);
  expect(page.listening()).toBe(0);
});

test("row and column keys, roving tabs, feed, pane switching, help, return and browser exit", async () => {
  const { props, actions, board } = await mount();
  for (const k of ["l", "ArrowRight", "h", "ArrowLeft"]) expect(await key(k)).toBe(true);
  expect(props.focusId).toBe(board.sessions[0].id);
  for (const k of ["j", "ArrowDown", "k", "ArrowUp"]) expect(await key(k)).toBe(true);
  expect(props.focusId).toBe(board.rows[0].id);
  await key("o");
  expect(actions.at(-1)).toBe("inspect1");
  await key("Escape");
  expect(page.document.querySelector('[data-board-row][aria-expanded="true"]')).toBeNull();
  await key("Enter");
  for (const k of ["g", "Home", "G", "End", "f"]) expect(await key(k)).toBe(true);
  expect(actions.slice(-5)).toEqual(["first", "first", "last", "last", "follow"]);
  await key("0");
  expect(page.document.querySelector(".desk-rail")).toBeNull();
  await key("w");
  expect(find('[data-pane="compare"]').getAttribute("aria-pressed")).toBe("true");
  await key("ArrowRight", find('[data-pane="compare"]'));
  expect(actions.at(-1)).toBe("campfire");
  await key("W");
  expect(await key("?")).toBe(true);
  expect(find(".desk-legend").textContent).toContain("confirm");
  expect(await key("Escape", button("Close help"))).toBe(true);
  expect(page.document.querySelector(".desk-legend")).toBeNull();
  expect(await key("Tab")).toBe(false);
  expect(await key("Tab", find(".desk-foot textarea"), { shiftKey: true })).toBe(false);
  expect(await key("Escape")).toBe(true);
  expect(await key("Escape")).toBe(true);
  expect(find(".desk-rail")).toBeDefined();
});

test("steering receives explicit destinations only and leaves edits, selection, dialogs and confirmation alone", async () => {
  const { posts, update } = await mount();
  expect(await key("p")).toBe(false);
  await key("1");
  expect(await key("a")).toBe(true);
  expect(page.document.activeElement.textContent).toContain("Go?");
  await key("Escape");
  expect(await key("/")).toBe(true);
  expect(find(".desk-foot textarea").value).toBe("/");
  expect(await key("Escape", find(".desk-foot textarea"))).toBe(true);
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { altKey: true }, { ctrlKey: true }, { repeat: true }])
    expect(await key("p", find(".rpe-desktop"), extra)).toBe(false);
  for (const selector of [".desk-foot textarea", ".desk-tools select", ".desk-size input"])
    expect(await key("s", find(selector))).toBe(false);
  Object.assign(page.window, { getSelection: () => "excerpt" });
  expect(await key("s")).toBe(false);
  Object.assign(page.window, { getSelection: () => "" });
  const modal = page.document.createElement("div");
  modal.setAttribute("class", "rpe-command-panel");
  page.document.body.append(modal);
  for (const k of ["s", "y", "Escape", "/"]) expect(await key(k)).toBe(false);
  modal.remove();
  expect(await key("y")).toBe(false);
  expect(posts.length).toBe(0);
  await update({ focusId: "gone" });
  for (const k of ["s", "p", "S", "P", "r", "m", "/", "@", "#"]) expect(await key(k)).toBe(false);
  expect(posts).toEqual([]);
  expect(page.document.querySelector(".desk-foot textarea")).toBeNull();
});

test("live facts, ended filter, source link, long content, stale and revoked views", async () => {
  const { routes, replace, live, failure } = await mount();
  await key("1");
  expect(find(".desk-head").textContent).toContain("9 calls total");
  expect(find(".desk-head").textContent).toContain("1 player question");
  expect(find(".desk-side").textContent).toContain("Join meet · dock");
  await click(button("Turn dawn"));
  expect(routes).toEqual([{ page: "turns", chat: "play", at: ["dawn"] }]);
  await click(button("Refresh"));
  await flush();
  await replace(cut());
  await click(button("turn south · ended"));
  expect(live.size).toBe(1);
  expect(find(".desk-main").textContent).toContain("river");
  await click(button("All · 2"));
  await key("1");
  await click(button("Pin"));
  await failure("x".repeat(2048));
  expect(find(".desk-error").textContent).toContain("write");
  expect(find(".desk-error").textContent.length).toBeLessThan(600);
  await replace({ ...cut(), gaps: [{ reason: "oversize" }] });
  expect(find(".desk-head").textContent).toContain("Stale");
  expect(page.document.querySelector(".desk-session details")).toBeNull();
  expect(page.document.querySelector(".desk-foot textarea")).toBeNull();
  expect(await key("s")).toBe(false);
  await replace({ ...cut(), gaps: [{ reason: "forbidden" }] });
  expect(live.size).toBe(0);
  expect(find(".rpe-desktop").textContent).not.toContain("reed");
  expect(find(".desk-error").textContent).toContain("forbidden");
  expect(find(".desk-side").textContent).not.toContain("Pinned");
});

test("one row stays usable through comparison and run or lane tab changes", async () => {
  const { board, update, props, live } = await mount();
  await key("1");
  await click(button("Pin"));
  await key("2");
  await update({ rows: 1 });
  expect([...live]).toEqual([board.sessions[1].id]);
  expect(find(".desk-side").textContent).toContain("Expand the sidecar");
  await click(button("Expand"));
  expect(limits()).toEqual([1]);
  expect(find(".desk-side").textContent).toContain("reed");
  await click(button("Restore"));
  await update({ mode: "split", rows: 7 });
  expect(await key("ArrowRight", button("story"))).toBe(true);
  expect(props.focusId).toBe(board.sessions[3].id);
  expect(await key("End", button("All · 2"))).toBe(true);
  expect(find(".desk-main").textContent).toContain("river");
  expect(find(".desk-side").textContent).toContain("Pinned · reed");
  expect(await key("Home", button("turn south · ended"))).toBe(true);
  expect(button("All · 2").getAttribute("aria-pressed")).toBe("true");
});

test("external focus survives entry, a remounted row and a closed confirmation restore focus by scope", async () => {
  const external = page.document.createElement("textarea");
  page.document.body.append(external);
  external.focus();
  const { update, board, actions, replace } = await mount();
  expect(page.document.activeElement).toBe(external);
  expect(await key("s", external)).toBe(false);
  const row = find("[data-board-row]");
  row.focus();
  row.dispatchEvent(new PageEvent("focusin"));
  await click(row);
  await update({ mode: "split" });
  expect(row.isConnected).toBe(false);
  const current = page.document.activeElement;
  expect(current.getAttribute("data-board-row")).toBe(board.rows[0].id);
  current.dispatchEvent(new PageEvent("focusin"));
  const panel = page.document.createElement("div");
  panel.setAttribute("class", "rpe-command-panel");
  page.document.body.append(panel);
  panel.focus();
  await update({});
  expect(await key("s", current)).toBe(false);
  panel.remove();
  await update({});
  expect(page.document.activeElement).toBe(current);
  expect(actions).toEqual(["inspect1"]);
  await replace({ ...cut(), gaps: [{ reason: "forbidden" }] });
  expect(find(".desk-head").textContent).toContain("forbidden");
  expect(await key("P", current)).toBe(false);
  expect(page.document.querySelector(".desk-session details")).toBeNull();
});

async function typeLine(text: string) {
  const field = find(".desk-foot textarea");
  await act(() => {
    field.value = text;
    field.dispatchEvent(new PageEvent("input"));
  });
}

test("the reader owns one follow, a pending hold and the draft through reflow, then loses access", async () => {
  const ui = await mount();
  const owner = ui.steer;
  expect(owner.board).toBe(ui.board);
  expect(ui.attached).toBe(1);
  const reads = [...ui.reads];
  expect(reads).toEqual(["/api/v1/chats/play/board"]);
  expect(await key("p")).toBe(false);
  await key("1");
  await typeLine("Save this thought");
  expect(await key("p")).toBe(true);
  await flush();
  expect(ui.posts).toEqual([{ path: "/api/v1/chats/play/sessions/reed/pause", body: { press: {
    op: expect.any(String), attempt: "assignment", generation: "new", sessionIncarnation: "seat",
    chat: "play", turn: "dawn", run: "north", epoch: "one", rev: "member",
  } } }]);
  expect(owner.entries.size).toBe(1);
  expect(await key("p")).toBe(false);
  await ui.update({ mode: "split" });
  expect(ui.steer).toBe(owner);
  expect(find(".desk-foot textarea").value).toBe("Save this thought");
  expect(find(".desk-foot").textContent).toContain("Check receipt");
  expect(ui.attached).toBe(1);
  expect(ui.reads).toEqual(reads);
  await click(button("Pin"));
  await ui.revoke();
  expect(owner.entries.size).toBe(0);
  expect(owner.drafts.size).toBe(0);
  expect(find(".rpe-desktop").textContent).not.toContain("reed");
  expect(page.document.querySelector("textarea")).toBeNull();
  expect(ui.posts.length).toBe(1);
  await act(() => render(null, host));
  expect(ui.follows.size).toBe(0);
  expect(ui.ticking()).toBe(0);
});

test("the pinned comparison composes for its own member and requires explicit Stop confirmation", async () => {
  const ui = await mount(true);
  await key("1");
  await click(button("Pin"));
  await key("2");
  const pin = find(".desk-side [data-session-column]");
  expect(find(".desk-foot").textContent).toContain("@brook");
  expect(await key("@", pin)).toBe(true);
  expect(find(".desk-foot textarea").value).toBe("@");
  expect(find(".desk-foot select").value).toContain("reed");
  await key("Escape", find(".desk-foot textarea"));
  expect(await key("s", pin)).toBe(true);
  const dialog = find(".rpe-command-panel");
  expect(dialog.textContent).toContain("@reed");
  expect(dialog.textContent).toContain("brook");
  expect(ui.posts.length).toBe(0);
  expect(await key("y", dialog, { isComposing: true })).toBe(false);
  expect(await key("S", pin, { shiftKey: true })).toBe(false);
  await key("Escape", dialog);
  expect(page.document.querySelector(".rpe-command-panel")).toBeNull();
  expect(await key("S", pin, { shiftKey: true })).toBe(true);
  expect(find(".rpe-command-panel").textContent).toContain("lane:story");
  expect(ui.posts.length).toBe(0);
  await key("y", find(".rpe-command-panel"));
  await flush();
  expect(ui.posts).toHaveLength(1);
  expect(ui.posts[0].path).toBe("/api/v1/chats/play/lanes/story/stop");
});

test("lane controls and actor shortcuts keep their own destination and enrolled attempt", async () => {
  const ui = await mount();
  await key("1");
  await click(find(".desk-lane button"));
  await flush();
  expect(ui.posts[0]?.path).toBe("/api/v1/chats/play/lanes/story/resume");
  expect(await key("m")).toBe(true);
  expect(find(".rpe-command-panel").textContent).toContain("handle0");
  await key("Escape", find(".rpe-command-panel"));
  expect(await key("r")).toBe(true);
  await flush();
  expect(ui.posts[1]).toMatchObject({ path: "/api/v1/runs/north/agents/handle0/retry",
    body: { press: { generation: "new", attempt: "a".repeat(64), sessionIncarnation: "seat" } } });
  expect(await key("P", find(".rpe-desktop"), { shiftKey: true })).toBe(false);
});

function ambiguous() {
  const wire = cut();
  const first = wire.runs[0];
  const second: BoardRun = { ...first, run: "west", generation: "later", path: { ...first.path, attempt: "later" },
    activity: { waiting: { count: 0 } }, asking: [], agents: first.agents?.slice(0, 1), sessions: first.sessions?.slice(0, 1) };
  wire.runs.push(second);
  wire.choices?.push({ kind: "session", key: "reed", idle: false, held: false,
    press: { run: "west", generation: "later", rev: "two", epoch: "one", attempt: "later",
      chat: "play", turn: "dawn", sessionIncarnation: "third" } });
  return wire;
}

test("ambiguous standing keys require the selected head, including when a pin outlives its filter", async () => {
  const ui = await mount(false, ambiguous());
  await key("1");
  for (const k of ["p", "P", "s", "r", "/", "#"]) expect(await key(k)).toBe(false);
  expect(page.document.querySelector(".desk-foot textarea")).toBeNull();
  await click(button("turn west · active"));
  await key("1");
  await click(button("Pin"));
  await click(button("turn north · active"));
  await key("2");
  expect(await key("p", find(".desk-side [data-session-column]"))).toBe(true);
  await flush();
  expect(ui.posts[0]).toMatchObject({ path: "/api/v1/chats/play/sessions/reed/pause",
    body: { press: { generation: "later", attempt: "later", run: "west", sessionIncarnation: "third" } } });
  await ui.replace(cut());
  expect(await key("p", find(".desk-side [data-session-column]"))).toBe(false);
  expect(ui.posts.length).toBe(1);
});

test("missing membership and replaced attempts cannot transfer a draft, confirmation or shortcut", async () => {
  const ui = await mount();
  await key("1");
  await typeLine("Original words");
  expect(await key("s")).toBe(true);
  const next = cut();
  const member = next.choices?.find(c => c.kind === "session");
  if (!member) throw Error("Missing observation");
  member.press = { ...member.press, sessionIncarnation: "replacement" };
  await ui.replace(next);
  expect(page.document.querySelector(".rpe-command-panel")).toBeNull();
  expect(page.document.querySelector(".desk-foot textarea")).toBeNull();
  for (const k of ["p", "s", "P", "r", "/", "y"]) expect(await key(k)).toBe(false);
  const missing = cut();
  missing.runs[0].agents = missing.runs[0].agents?.slice(1);
  missing.runs[0].sessions = missing.runs[0].sessions?.slice(1);
  missing.runs[0].asking = [];
  missing.rows = missing.rows.filter(r => r.agent?.key !== "reed");
  await ui.replace(missing);
  expect(ui.board.sessions[0].key).toBe("brook");
  for (const k of ["p", "s", "P", "/", "#"]) expect(await key(k)).toBe(false);
  expect(ui.posts.length).toBe(0);
});

test("without a grant the board stays readable and missing waiting evidence is never zero", async () => {
  const ui = await mount(false, cut(), false);
  await key("1");
  expect(find(".desk-side").textContent).toContain("reed");
  expect(page.document.querySelector(".rpe-command")).toBeNull();
  expect(find(".desk-head").textContent).toContain("Decisions unknown");
  for (const k of ["a", "/", "p", "S", "r"]) expect(await key(k)).toBe(false);
  expect(ui.posts).toEqual([]);
});

test("partial decisions, read errors and long UTF-16 captions stay bounded", async () => {
  const wire = cut();
  wire.waiting = { rev: "waiting", items: [] };
  const ui = await mount(false, wire);
  expect(find(".desk-head").textContent).toContain("Decisions unknown");
  expect(find(".desk-head").textContent).not.toContain("No open questions");
  expect(await key("a")).toBe(false);
  await ui.replace({ ...cut(), more: true, next: "later" });
  expect(find(".desk-head").textContent).toContain("Decisions unknown");
  await click(button("More records"));
  await flush();
  expect(ui.reads.some(path => path.includes("cursor=later"))).toBe(true);
  for (const value of ["x".repeat(82) + "🦆" + "x".repeat(40), "x".repeat(500) + "🦊" + "x".repeat(11)]) {
    expect(brief(value).isWellFormed()).toBe(true);
    expect(brief(value).length).toBeLessThanOrEqual(96);
  }
});

test("a refused receipt stays visible and cannot reissue the hold", async () => {
  const ui = await mount();
  await key("1");
  ui.refuse();
  await click(find(".desk-session details button"));
  await ui.publish();
  expect(ui.posts.length).toBe(1);
  expect(ui.steer.lastResult?.result.receipt.state).toBe("refused");
  expect(find(".desk-foot").textContent).toContain("Rejected");
  await ui.update({ mode: "split" });
  expect(find(".desk-foot").textContent).toContain("Rejected");
  expect(ui.posts.length).toBe(1);
});

test("retirement before repaint closes command access, and unmount drops the pending operation", async () => {
  const ui = await mount();
  await key("1");
  ui.refresh();
  expect(await key("p")).toBe(false);
  expect(ui.posts).toEqual([]);
  await ui.publish();
  await key("1");
  expect(await key("p")).toBe(true);
  await flush();
  const owner = ui.steer;
  expect(owner.entries.size).toBe(1);
  await act(() => render(null, host));
  expect(ui.follows.size).toBe(0);
  expect(owner.entries.size).toBe(0);
  expect(owner.line).toBeUndefined();
  expect(owner.waiting).toBeUndefined();
  expect(ui.ticking()).toBe(0);
});

test("the registered Live page keeps chatless job steering and explicit Stop without a session or lane", async () => {
  const wire = cut();
  const path = { space: "stage", branch: "main", epoch: "one", attempt: "work" };
  const job: BoardRun = { run: "build", scope: { user: "reader", session: "job-space" }, path, what: "job",
    generation: "work-two", source: "live", state: "active", agents: [{ id: "worker", definition: "reed" }],
    held: false, holds: [], liveRev: "live", asking: [], waits: [], activity: { waiting: { count: 0 } }, sessions: [] };
  const press = { chat: null, run: "build", generation: "work-two", epoch: "one", rev: "job", attempt: "work" };
  const ui = await mount(false, { ...wire, runs: [job], scope: path, rows: [], watermarks: [],
    waiting: { rev: "waiting", items: [] }, choices: [{ kind: "job", job: "build", press,
      stop: { lead: null, affected: ["build"], survivors: [] } }] }, true, "page");
  expect(ui.reads).toContain("/api/v1/jobs/board");
  expect(ui.reads).toContain("/api/v1/live/board-reader");
  await key("1");
  for (const k of ["p", "P", "s", "S", "r", "m"]) expect(await key(k)).toBe(false);
  const stop = find(".desk-head details").querySelectorAll("button").find(b => b.textContent === "Stop");
  if (!stop) throw Error("No job Stop");
  await click(stop);
  expect(find(".rpe-command-panel").textContent).toContain("Job build");
  await click(button("Cancel"));
  expect(ui.posts).toHaveLength(0);
  await typeLine("For this work");
  await key("Enter", find(".desk-foot textarea"));
  await flush();
  expect(ui.posts[0]).toMatchObject({ path: "/api/v1/jobs/build/word", body: { press, text: "For this work" } });
  expect(ui.posts.length).toBe(1);
});

test("a run button confirms only the selected execution, and an old panel cannot stop its replacement", async () => {
  const wire = cut();
  const run = wire.runs[0];
  const press = { chat: "play", turn: "dawn", run: run.run, generation: run.generation,
    epoch: "one", attempt: "assignment", rev: "turn" };
  wire.choices?.push({ kind: "turn", press, stop: { affected: ["reed"], survivors: [],
    lead: { run: "north", turn: "dawn" } } });
  const ui = await mount(false, wire);
  const controls = find(".desk-head details");
  const stop = controls.querySelectorAll("button").find(b => b.textContent === "Stop");
  if (!stop) throw Error("No turn stop");
  await click(stop);
  expect(find(".rpe-command-panel").textContent).toContain("dawn");
  expect(ui.posts.length).toBe(0);
  await ui.replace(cut());
  expect(page.document.querySelector(".rpe-command-panel")).toBeNull();
  expect(await key("y")).toBe(false);
  expect(ui.posts.length).toBe(0);
});

test("the oldest decision answers its own call and activation never comes from a label", async () => {
  const ui = await mount();
  expect(await key("a")).toBe(true);
  await click(button("Go on"));
  await flush();
  expect(ui.posts[0]).toMatchObject({ path: "/api/v1/runs/north/agents/handle0/answer",
    body: { question: "decision", call: "query", text: "", press: { rev: "ask",
      generation: "new", attempt: "assignment", sessionIncarnation: "seat" } } });
  expect(await key("a")).toBe(false);
  await ui.update({ focusId: "reed" });
  expect(await key("p")).toBe(false);
  expect(ui.posts.length).toBe(1);
});

test("a fresh lane selection binds a positive observation and cannot follow another attempt", async () => {
  const ui = await mount();
  await ui.update({ focusId: ui.board.lanes[0].id });
  expect(await key("S", find(".rpe-desktop"), { shiftKey: true })).toBe(true);
  await click(button("Cancel"));
  const next = cut();
  next.runs[0].path = { ...next.runs[0].path, attempt: "replacement" };
  next.choices = next.choices?.map(c => c.kind === "agent" ? c : { ...c, press: { ...c.press, attempt: "replacement" } });
  await ui.replace(next);
  expect(await key("P", find(".rpe-desktop"), { shiftKey: true })).toBe(false);
  expect(ui.posts.length).toBe(0);
});

test("an empty list of player questions cannot certify a missing decision summary", async () => {
  const wire = cut();
  wire.runs[0].activity = undefined;
  wire.runs[0].asking = [];
  wire.waiting!.items = [];
  await mount(false, wire);
  await key("1");
  expect(find(".desk-head").textContent).toContain("Decisions unknown");
  expect(find(".desk-head").textContent).not.toContain("Waiting on You · 0");
  expect(await key("/")).toBe(false);
});

test("one reader retains the selected record, sidecar, draft and unknown receipt through every measured layout", async () => {
  const ui = await mount(false, cut(), true, true);
  const owner = ui.steer;
  const reads = ui.reads.length;
  expect(find(".rpe-desktop").getAttribute("data-mode")).toBe("wide");
  await click(find("[data-board-row]"));
  const id = ui.board.rows[0].id;
  expect(ui.cursor?.id).toBe(id);
  await typeLine("Unsent words");
  await click(button("Tabletop"));
  find(".desk-content").scrollTop = 64;
  ui.lose();
  await key("p");
  await flush();
  const entry = [...owner.entries.values()][0];
  expect(entry.problem).toContain("Uncertain");
  await ui.resize(1119);
  expect(find(".rpe-desktop").getAttribute("data-mode")).toBe("split");
  await ui.resize(280);
  expect(find(".rm-body").getAttribute("data-screen")).toBe("tabletop");
  expect(find("[data-slot]").textContent).toContain(ui.board.sessions[0].id);
  expect(find(".rm-body").textContent).toContain("Check receipt");
  expect(page.document.querySelectorAll(".desk-foot")).toHaveLength(0);
  await click(button("Quick Steer"));
  expect(find(".rm-sheet textarea").value).toBe("Unsent words");
  await ui.resize(680);
  expect(find(".rpe-desktop").getAttribute("data-mode")).toBe("split");
  expect(find(".desk-content").scrollTop).toBe(64);
  expect(find(".desk-foot textarea").value).toBe("Unsent words");
  expect(find("[data-board-row]").getAttribute("tabIndex")).toBe("0");
  expect(page.document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  await ui.resize(1120);
  expect(ui.reads).toHaveLength(reads);
  expect(ui.attached).toBe(1);
  expect(ui.steer).toBe(owner);
  expect(ui.posts).toHaveLength(1);
  expect(await key("p")).toBe(false);
  await ui.recover({ done: true, receipt: { op: entry.pin.op, generation: "new", observed: "member",
    requested: "pauseSession", state: "effective", target: "reed", affected: ["reed"], survivors: ["brook"], argsDigest: "digest" } });
  expect(ui.reads.filter(path => path.endsWith("/receipts/" + entry.pin.op))).toHaveLength(1);
  expect(ui.posts).toHaveLength(1);
  expect(owner.entries.size).toBe(0);
  expect(find(".desk-foot").textContent).toContain("Effective");
  expect(find(".desk-foot textarea").value).toBe("Unsent words");
  await act(() => render(null, host));
  expect(ui.follows.size).toBe(0);
  expect(ui.ticking()).toBe(0);
  expect(observers.size).toBe(0);
});

test("drawer settings drive reflow and preserve mobile Back, scroll and an external editor", async () => {
  const outside = document.createElement("input");
  document.body.append(outside);
  outside.focus();
  width = 280;
  const ui = await mount(true, cut(), true, true);
  expect(document.activeElement === outside).toBe(true);
  await click(button("Operators"));
  find(".rm-body").scrollTop = 123;
  await click(find("[data-operator]"));
  expect(find(".rm-body").getAttribute("data-screen")).toBe("detail");
  find(".rm-body").scrollTop = 51;
  outside.focus();
  await ui.settings({ "pages.boardColumnPx": 140, "pages.boardPanePx": 180, "pages.boardRows": 17, "pages.boardStreamLines": 3 });
  expect(find(".rpe-desktop").getAttribute("data-mode")).toBe("split");
  expect(find("[data-lines]").getAttribute("data-lines")).toBe("3");
  expect(limits()).toEqual([17]);
  await ui.resize(460);
  expect(find(".rpe-desktop").getAttribute("data-mode")).toBe("wide");
  await ui.resize(279);
  expect(document.activeElement === outside).toBe(true);
  expect(find(".rm-body").scrollTop).toBe(51);
  await click(button("Back"));
  expect(find(".rm-body").getAttribute("data-screen")).toBe("operators");
  expect(find(".rm-body").scrollTop).toBe(123);
  expect(ui.attached).toBe(1);
  await ui.revoke();
  expect(find(".rpe-mobile").textContent).not.toContain("reed");
  await ui.resize(460);
  expect(find(".rpe-desktop").textContent).not.toContain("reed");
});

for (const change of ["incarnation", "attempt", "member"]) {
  test("resize and same-id " + change + " replacement never transfer confirmation or draft", async () => {
    const ui = await mount(true, cut(), true, true);
    await key("1");
    await typeLine("Only the first");
    await key("s");
    expect(page.document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await ui.resize(390);
    const next = cut();
    for (const item of [...next.choices ?? [], ...next.waiting?.items ?? []]) {
      if (change === "incarnation" && item.press.sessionIncarnation === "seat") item.press.sessionIncarnation = "other";
      if (change === "attempt" && item.kind === "agent") item.press.attempt = "b".repeat(64);
    }
    if (change === "member") next.runs[0].agents = next.runs[0].agents?.slice(1);
    await ui.replace(next);
    if (change === "member") await ui.replace(cut());
    expect(page.document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(button("Quick Steer").disabled).toBe(true);
    await key("p", find(".rpe-mobile"));
    await ui.resize(680);
    for (const k of ["p", "s", "r", "/", "y"]) expect(await key(k)).toBe(false);
    expect(page.document.querySelectorAll(".desk-foot textarea")).toHaveLength(0);
    expect(ui.posts).toHaveLength(0);
    await key("1");
    expect(find(".desk-foot textarea").value).toBe("");
    expect(await key("s")).toBe(true);
    await key("y", find(".rpe-command-panel"));
    await flush();
    expect(ui.posts).toHaveLength(1);
    expect(ui.posts[0].body).toMatchObject({ press: { sessionIncarnation: change === "incarnation" ? "other" : "seat" } });
  });
}

test("an ambiguous session stays unbound across resize until the operator explicitly chooses a run", async () => {
  const ui = await mount(false, ambiguous(), true, true);
  await ui.choose(ui.board.sessions[0].id);
  await ui.resize(320);
  expect(button("Quick Steer").disabled).toBe(true);
  expect(await key("p", find(".rpe-mobile"))).toBe(false);
  await ui.resize(1120);
  expect(await key("p")).toBe(false);
  await click(button("turn west · active"));
  await key("1");
  await typeLine("For west");
  await ui.resize(320);
  await click(button("Quick Steer"));
  expect(find(".rm-sheet textarea").value).toBe("For west");
  await key("Escape", find(".rm-sheet textarea"));
  await ui.resize(680);
  expect(find(".desk-foot textarea").value).toBe("For west");
  await ui.resize(320);
  await ui.replace(cut());
  await ui.resize(1120);
  expect(await key("p")).toBe(false);
  expect(ui.posts).toHaveLength(0);
  await ui.choose(ui.board.sessions[0].id);
  await ui.resize(320);
  expect(await key("p", find(".rpe-mobile"))).toBe(true);
  expect(ui.posts[0].body).toMatchObject({ press: { run: "north", generation: "new" } });
  expect(ui.attached).toBe(1);
});

test("a deliberate external row replaces mobile navigation and a removed row cannot reappear as a command", async () => {
  width = 390;
  const ui = await mount(false, cut(), true, true);
  await click(button("Operators"));
  await ui.choose(ui.board.rows[0].id);
  expect(find(".rm-body").getAttribute("data-screen")).toBe("record");
  await ui.resize(1120);
  await typeLine("This record");
  const next = cut();
  next.rows.shift();
  await ui.replace(next);
  await ui.resize(390);
  await ui.replace(cut());
  expect(button("Quick Steer").disabled).toBe(true);
  await ui.choose(ui.board.rows[0].id);
  await click(button("Quick Steer"));
  expect(find(".rm-sheet textarea").value).toBe("");
  expect(ui.posts).toHaveLength(0);
});

test("a hidden comparison and inactive draft cannot survive a lost member returning under the old id", async () => {
  const ui = await mount(false, cut(), true, true);
  await key("1");
  await typeLine("First member");
  await click(button("Pin"));
  await key("2");
  await typeLine("Other member");
  await ui.resize(390);
  const next = cut();
  next.runs[0].agents = next.runs[0].agents?.slice(1);
  await ui.replace(next);
  await ui.replace(cut());
  await ui.resize(1120);
  expect(await key("p", find(".desk-side [data-session-column]"))).toBe(false);
  expect(find(".desk-foot textarea").value).toBe("Other member");
  await key("1");
  expect(find(".desk-foot textarea").value).toBe("");
  expect(ui.posts).toHaveLength(0);
});

test("a partial cut cannot shift a numbered answer onto the remaining decision during reflow", async () => {
  const ui = await mount(false, cut(), true, true);
  await key("1");
  await typeLine("/answer 1 Original");
  const missing = cut();
  missing.runs[0].activity = { waiting: { count: 2, oldest: { kind: "player", id: "prior", at: 100, agent: "handle0" } } };
  await ui.replace(missing);
  expect(find(".desk-head").textContent).toContain("Decisions unknown");
  expect(await key("a")).toBe(false);
  expect(page.document.querySelectorAll("textarea")).toHaveLength(0);
  await ui.resize(320);
  await click(button("Waiting on You"));
  expect(page.document.querySelectorAll("textarea")).toHaveLength(0);
  expect(button("Quick Steer").disabled).toBe(true);
  const other = cut();
  other.runs[0].asking![0].id = "second";
  other.runs[0].activity!.waiting!.oldest!.id = "second";
  other.waiting!.items[0].id = "second";
  await ui.replace(other);
  expect(page.document.querySelectorAll("textarea")).toHaveLength(0);
  await ui.resize(1120);
  await key("1");
  const input = find(".desk-foot textarea");
  expect(input.value).toBe("/answer 1 Original");
  await key("Enter", input);
  expect(ui.posts).toHaveLength(0);
});

test("keyboard focus follows the active surface but leaves another editor and a single Stop dialog alone", async () => {
  const ui = await mount(true, cut(), true, true);
  const row = find("[data-board-row]");
  row.focus();
  row.dispatchEvent(new PageEvent("focusin"));
  await click(row);
  await ui.resize(390);
  expect(page.document.activeElement === find(".rm-body")).toBe(true);
  await key("s", find(".rm-body"));
  expect(page.document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await ui.resize(1120);
  expect(page.document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(page.document.activeElement === find(".rpe-command-panel")).toBe(true);
  await key("Escape", find(".rpe-command-panel"));
  const outside = document.createElement("textarea");
  document.body.append(outside);
  outside.focus();
  await ui.resize(390);
  expect(document.activeElement === outside).toBe(true);
  expect(ui.posts).toHaveLength(0);
});

test("the drawer retains the draft across a hidden interval and revalidates the same reader", async () => {
  const ui = await mount(true, cut(), true, "page");
  await key("1");
  await typeLine("Follow the current");
  await act(() => ui.visible.set(false));
  expect(ui.follows.size).toBe(0);
  await ui.publish();
  expect(ui.reads.filter(p => p.endsWith("/board"))).toHaveLength(1);
  await act(() => ui.visible.set(true));
  await ui.publish();
  expect(ui.reads.filter(p => p.endsWith("/board"))).toHaveLength(2);
  expect(ui.reads.filter(p => p.includes("/board-reader?"))).toHaveLength(2);
  expect(find(".desk-foot textarea").value).toBe("Follow the current");
  expect(ui.posts).toHaveLength(0);
});

test("the web Live route opens the real column and recovers one helper press after a lost response", async () => {
  const wire = cut();
  const ui = await mount(false, wire, true, "page", ["turn", "dawn"]);
  expect(ui.reads).toContain("/api/v1/chats/play/board?turn=dawn");
  expect(ui.reads.some(r => r.includes("/live/board-reader?") && r.includes("chat=play") && r.includes("turn=dawn"))).toBe(true);
  expect(find(".desk-head").textContent).toContain("Go?");
  await click(find(".rpe-feed [data-board-row]"));
  await click(button("Inspect"));
  const at = ["turn", "dawn", "run", "north", "new", "shelf", "event", "1"];
  expect(ui.routes.at(-1)).toEqual({ page: "live", chat: "play", at });
  expect(find(".desk-pane").textContent).toContain("handle0");
  expect(find(".desk-pane").textContent).toContain("Joined");
  await typeLine("Keep my place");
  ui.lose();
  expect(await key("p")).toBe(true);
  await flush();
  expect(ui.posts).toHaveLength(1);
  const { path, body } = ui.posts[0];
  expect(path).toBe("/api/v1/chats/play/sessions/reed/pause");
  if (!isRecord(body) || !isRecord(body.press) || typeof body.press.op !== "string") throw Error("Missing operation");
  const { op } = body.press;
  expect(body.press).toMatchObject({ generation: "new", sessionIncarnation: "seat", run: "north", turn: "dawn" });
  await ui.resize(280);
  expect(find(".rm-body").textContent).toContain("Check receipt");
  expect(button("Quick Steer").disabled).toBe(false);
  await ui.resize(680);
  expect(find(".desk-foot textarea").value).toBe("Keep my place");
  expect(await key("p")).toBe(false);
  await ui.recover({ done: true, receipt: { op, generation: "new", observed: "member",
    requested: "pauseSession", state: "effective", target: "reed", affected: ["reed"], survivors: ["brook"], argsDigest: "digest" } });
  expect(ui.reads.filter(p => p.endsWith("/receipts/" + op))).toHaveLength(1);
  expect(find(".desk-foot").textContent).toContain("Effective");
  expect(ui.posts).toHaveLength(1);
  expect(ui.attached).toBe(1);
  await click(button("Back"));
  expect(ui.routes.at(-1)?.at).toEqual(["turn", "dawn"]);
  await click(button("Open turn"));
  expect(ui.routes.at(-1)).toEqual({ page: "turns", chat: "play", at: ["dawn"] });
  await act(() => render(null, host));
  expect(ui.follows.size).toBe(0);
  expect(ui.ticking()).toBe(0);
});

test("a drawer link needs a current selection, including after reader recovery and replacement", async () => {
  width = 280;
  const wire = cut();
  const ui = await mount(true, wire, false, "page", ["run", "north", "new", "shelf", "event", "1"]);
  expect(find(".rm-body").getAttribute("data-screen")).toBe("operators");
  expect(find(".rm-body").textContent).toContain("reed");
  expect(button("Quick Steer").disabled).toBe(true);
  ui.allow();
  await click(button("Refresh"));
  await ui.publish();
  expect(button("Quick Steer").disabled).toBe(true);
  await ui.resize(1120);
  expect(await key("p")).toBe(false);
  await click(button("Inspect · north · 1"));
  expect(find(".desk-pane").textContent).toContain("handle0");
  expect(await key("s")).toBe(true);
  for (const c of [...wire.choices ?? [], ...wire.waiting?.items ?? []])
    if (c.press.sessionIncarnation === "seat") c.press.sessionIncarnation = "second-seat";
  await ui.recover({});
  expect(page.document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  expect(await key("p")).toBe(false);
  await click(button("Inspect · north · 1"));
  expect(await key("p")).toBe(true);
  await flush();
  expect(ui.posts).toHaveLength(1);
  expect(ui.posts[0].body).toMatchObject({ press: { sessionIncarnation: "second-seat" } });
  expect(ui.attached).toBe(1);
});

test("unavailable Live has a visible recovery path without another read or control surface", async () => {
  const wire = cut();
  wire.access = "";
  const ui = await mount(false, wire, false, "page");
  expect(find('[role="alert"]').textContent.length).toBeGreaterThan(0);
  expect(page.document.querySelectorAll(".rpe-desktop")).toHaveLength(0);
  expect(ui.reads.every(r => r.includes("/board"))).toBe(true);
  await click(button("Jobs"));
  expect(ui.routes.at(-1)).toEqual({ page: "jobs", chat: "play" });
  wire.access = "b".repeat(64);
  ui.allow();
  await click(button("Refresh"));
  await ui.publish();
  expect(find(".rpe-feed").textContent).toContain("reed");
  expect(ui.attached).toBe(1);
  expect(ui.follows.size).toBe(1);
  await flush();
  await key("1");
  expect(await key("s")).toBe(true);
  await ui.deny();
  expect(find('[role="alert"]').textContent).toContain("Denied.");
  expect(page.document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  await click(button("Refresh"));
  await ui.publish();
  expect(find(".rpe-page").textContent).toContain("reed");
  expect(ui.attached).toBe(2);
  expect(ui.follows.size).toBe(1);
  expect(await key("p")).toBe(false);
  expect(ui.posts).toHaveLength(0);
});
