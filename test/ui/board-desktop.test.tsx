// Live §5.4. Exercise the real board and projection in the kept shell fixture.
// The feed and steering slots record their inputs and own their own teardown.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { render } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { act } from "preact/test-utils";
import type { BoardRead, BoardRun } from "../../src/shared/board";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { createClient } from "../../src/ui/client";
import { EMPTY_LIVE } from "../../src/ui/live-model";
import { createStore } from "../../src/ui/store";
import { createUiSettings } from "../../src/ui/ui-settings";
import { Board, type DesktopProps } from "../../src/ui/board/board";
import { boardOf } from "../../src/ui/board/model";
import { measure } from "../../src/ui/board/layout";
import { openPage, type Page, PageElement, PageEvent } from "./kept/dom";

function cut() {
  const path = { space: "stage", branch: "main", epoch: "one", turn: "dawn" };
  const scope = { user: "reader", chat: "play", session: "shelf", turn: "dawn" };
  const agents = ["reed", "brook", "lake", "bay", "sea"].map((key, n) =>
    ({ key, id: "handle" + n, definition: "role", agentLane: n < 3 ? "story" : "world" }));
  const now: BoardRun = { path, scope, generation: "new", run: "north", what: "turn", source: "live",
    state: "active", started: 100, held: true, holds: ["lane"], agents,
    sessions: [{ key: "reed", agent: "handle0", stretch: "first", since: 150, state: "waiting" }],
    usage: { calls: 9, input: 15, output: 19, cacheRead: 0, cacheWrite: 0 },
    waits: [{ agent: agents[0], id: "pending", rev: "v", since: 200, reason: { on: "join", join: "meet", pieces: ["dock"] } }] };
  const past: BoardRun = { path, scope, generation: "old", run: "south", what: "turn", source: "history",
    state: "ended", ended: 90, agents: [{ id: "old", definition: "past", key: "river", agentLane: "world" }] };
  const board: BoardRead = { scope: path, epoch: path.epoch, asOf: "cut", waitingRev: "waiting", watermarks: [],
    runs: [now, past], streamHeads: [], more: false, gaps: [],
    rows: [0, 0, 0, 1, 2, 3, 4].map((i, n) => ({ run: now.run, scope, generation: now.generation,
      seq: n + 1, agent: agents[i], kind: "agent_started", at: 300 + n })) };
  return boardOf({ ...EMPTY_LIVE, board }, false);
}

let page: Page;
let host: HTMLElement;
let width: number;
let read: () => void;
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
    constructor(cb: ResizeObserverCallback) {
      super(cb);
      read = () => cb([], this);
    }
  };
});
afterEach(async () => {
  try {
    await act(() => render(null, host));
    expect(page.listening()).toBe(0);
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
  const el = page.document.querySelectorAll("button").find(b => b.textContent.trim() === label);
  if (!el) throw new Error("Missing button " + label);
  return el;
}
async function key(key: string, el = find(".rpe-desktop"), extra = {}) {
  const event = Object.assign(new PageEvent("keydown", { key }), extra);
  await act(() => void el.dispatchEvent(event));
  return event.defaultPrevented;
}
const click = (el: PageElement) => act(() => el.click());

async function mount(drawer = false) {
  const actions: string[] = [];
  const routes: Route[] = [];
  const live = new Set<string>();
  let ticks = 0;
  const timers = { now: () => 1500, setTimeout: () => ++ticks, clearTimeout: () => { ticks--; } };
  const app: UiApp = {
    timers, shell: drawer ? "drawer" : "web", route: createStore<Route>({ page: "live" }),
    client: createClient({ connect: async () => { throw new Error("Offline fixture"); }, timers, canSwitch: false,
      missing: createStore<null>(null), settings: createUiSettings(null), close() {} }),
    keptHost() { throw new Error("No host"); }, async kept() { throw new Error("No views"); },
    go(route) { routes.push(route); },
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
  const board = cut();
  const props: DesktopProps = {
    board, drawer, mode: "wide", columnPx: 340, panePx: 440, rows: 11, lines: 8, stale: false,
    loading: false, behind: 0, failures: [], problem: null, streams: null, whole: null, more: true,
    next: () => actions.push("more"), refresh: () => actions.push("refresh"),
    column: p => <List {...p} />, line: t => <input data-target={t?.id ?? ""} />,
    panes: layout => <span>{layout}</span>, show: name => actions.push(name),
    sessionControls: t => <button data-control={t.id}>Action</button>, waiting: () => <button>Decide</button>,
    shortcut: (k, t) => { actions.push(k + (t?.id ?? "")); return k !== "r"; },
    inspect: r => actions.push("inspect" + r.seq),
    focus(id) { props.focusId = id; draw(); },
  };
  function draw() {
    render(<AppContext.Provider value={app}><Board {...props} /></AppContext.Provider>, host);
  }
  await act(draw);
  return { board, live, props, routes, actions, ticking: () => ticks,
    update: (patch: Partial<DesktopProps>) => act(() => { Object.assign(props, patch); draw(); }),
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
  expect(page.document.activeElement).toBe(find(".rpe-desktop"));
  expect(find(".rpe-desktop").style.height).toBe("728px");
  expect([...live]).toEqual(ids.slice(0, 2));
  expect(limits()).toEqual([6, 5]);
  const rail = find(".desk-rail");
  Object.assign(rail, { scrollLeft: 1064 });
  await act(() => void rail.dispatchEvent(new PageEvent("scroll")));
  expect([...live]).toEqual(ids.slice(3, 5));
  expect(find(".desk-cell").style.width).toBe("340px");
  expect(rail.firstChild instanceof PageElement && rail.firstChild.style.flex).toBe("0 0 1020px");
  await act(() => void find(".desk-fold").dispatchEvent(new PageEvent("focus")));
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
  expect(ticking()).toBe(1);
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
  expect(await key("Tab", find(".desk-foot input"), { shiftKey: true })).toBe(false);
  expect(await key("Escape")).toBe(true);
  expect(await key("Escape")).toBe(true);
  expect(find(".desk-rail")).toBeDefined();
});

test("steering receives explicit destinations only and leaves edits, selection, dialogs and confirmation alone", async () => {
  const { actions, board, update } = await mount();
  await key("p");
  expect(actions).toEqual(["p"]);
  await key("2");
  for (const k of ["/", "@", "#", "p", "s", "m"]) {
    expect(await key(k)).toBe(true);
    expect(actions.at(-1)).toBe(k + board.sessions[1].id);
  }
  for (const k of ["P", "S"]) {
    expect(await key(k, find(".rpe-desktop"), { shiftKey: true })).toBe(true);
    expect(actions.at(-1)).toBe(k + board.lanes[0].id);
  }
  await key("a");
  expect(actions.at(-1)).toBe("a");
  expect(await key("r")).toBe(false);
  expect(find(".desk-tools").textContent).toContain("Unavailable");
  const count = actions.length;
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { altKey: true }, { ctrlKey: true }, { repeat: true }])
    expect(await key("p", find(".rpe-desktop"), extra)).toBe(false);
  for (const selector of [".desk-foot input", ".desk-tools select", ".desk-size input"])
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
  expect(actions.length).toBe(count);
  await update({ focusId: "gone" });
  await key("s");
  expect(actions.at(-1)).toBe("s");
});

test("live facts, ended filter, source link, long content, stale and revoked views", async () => {
  const { actions, routes, update, props, live } = await mount();
  await key("1");
  expect(find(".desk-head").textContent).toContain("9 calls total");
  expect(find(".desk-head").textContent).toContain("Held · lane");
  expect(find(".desk-side").textContent).toContain("Join meet · dock");
  await click(button("Turn dawn"));
  expect(routes).toEqual([{ page: "turns", chat: "play", at: ["dawn"] }]);
  await click(button("More records"));
  await click(button("Refresh"));
  expect(actions).toEqual(["more", "refresh"]);
  await click(button("turn south · ended"));
  expect(live.size).toBe(1);
  expect(find(".desk-main").textContent).toContain("river");
  await click(button("All · 2"));
  await key("1");
  await click(button("Pin"));
  await update({ stale: true, behind: 2, failures: [{ op: "write", at: 700, seq: 1, change: null, turn: "dawn", error: "x".repeat(2048) }] });
  expect(find(".desk-head").textContent).toContain("Stale");
  expect(find(".desk-error").textContent).toContain("write");
  expect(find(".desk-error").textContent.length).toBeLessThan(600);
  expect(page.document.querySelector("[data-control]")).toBeNull();
  expect(find(".desk-foot fieldset").hasAttribute("disabled")).toBe(true);
  expect(await key("s")).toBe(false);
  expect(actions).toEqual(["more", "refresh"]);
  await update({ board: boardOf(EMPTY_LIVE), failures: [], problem: "Access refused" });
  expect(live.size).toBe(0);
  expect(find(".rpe-desktop").textContent).not.toContain("reed");
  expect(find(".desk-error").textContent).toContain("Access refused");
  expect(find(".desk-foot input").getAttribute("data-target")).toBe("");
  await update({ stale: false, behind: 0, problem: null, loading: true, focusId: undefined });
  expect(find(".desk-main").textContent).toContain("Reading sessions");
  await update({ loading: false, board: cut() });
  expect(props.focusId).toBeUndefined();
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
  const { update, board, actions } = await mount();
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
  await update({ board: { ...board, gaps: [{ reason: "forbidden" }] } });
  expect(find(".desk-head").textContent).toContain("forbidden");
  expect(await key("P", current)).toBe(false);
  expect(page.document.querySelector("[data-control]")).toBeNull();
});
