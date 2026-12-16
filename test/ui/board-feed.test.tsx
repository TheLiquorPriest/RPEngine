// Live §5.4. Mount both kinds of event list with the existing browser and
// recorded-client fixtures. All scopes, events and range replies are invented.
import { expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { LiveEvent, LiveMissed } from "../../src/shared/api";
import { PAGE_DEFAULTS } from "../../src/shared/page-settings";
import type { BoardRange, BoardRead, BoardRow } from "../../src/shared/board";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { Column, type ColumnProps } from "../../src/ui/board/column";
import { boardOf, type BoardProps } from "../../src/ui/board/model";
import { useReaderBoard } from "../../src/ui/board/reader";
import { createClient, RpeError, type ClientState, type LiveListener, type RpeClient } from "../../src/ui/client";
import { applyBoard, EMPTY_LIVE } from "../../src/ui/live-model";
import { createStore } from "../../src/ui/store";
import { Streams } from "../../src/ui/streams";
import { createUiSettings } from "../../src/ui/ui-settings";
import { Whole } from "../../src/ui/whole";
import { askingClient, settle } from "./asking";
import { handTimers } from "./kept/bed";
import { openPage, PageEvent } from "./kept/dom";
import { AUTHOR, CHAT, RUN, SESSION, T0, TOTAL, USER } from "./recorded";

const key = { run: RUN, generation: "g1", scope: { user: USER, chat: CHAT, session: SESSION, turn: "opening" } };
const path = { space: "harbor", branch: "north", epoch: "dawn" };
const detail = { space: path.space, kind: "trace", rev: "r1", id: "entry", digest: "r1" };
const stream = { ...key, agent: AUTHOR.id, call: 7, attempt: 1 };
const access = "a".repeat(64);
function row(seq: number, extra: Partial<BoardRow> = {}): BoardRow {
  return { ...key, agent: AUTHOR, at: T0 + seq * 1000, seq, kind: "intent", gist: "Entry " + seq, ...extra };
}
function snapshot(rows: BoardRow[], live = false): BoardRead {
  return { access, scope: path, epoch: path.epoch, asOf: "cut", waitingRev: null, more: false,
    watermarks: [{ ...key, asOf: "a", epoch: path.epoch, oldest: 1, high: 5000, through: 5000 }],
    runs: [{ ...key, path, what: "turn", started: T0, state: live ? "active" : "ended", source: live ? "live" : "history" }],
    streamHeads: live && rows.some(r => r.kind === "call_started") ? [stream] : [], gaps: [], rows };
}
function range(seq: number, text: string, field: BoardRange["field"] = "event"): BoardRange {
  return { run: key.run, generation: key.generation, seq, text, field, revision: detail.rev, scope: path,
    epoch: path.epoch, from: 0, to: text.length, missing: [] };
}

function fixture() {
  const page = openPage();
  const root = document.createElement("main");
  document.body.append(root);
  const timers = handTimers();
  const requests = askingClient();
  const client = { ...createClient({ canSwitch: false, timers, missing: createStore(null),
    settings: createUiSettings(null), async connect() { throw new Error("Unexpected connection"); }, close() {} }),
    ...requests.client };
  const limits = () => ({ rows: 24, chars: 2048, parallel: 4, timers, readMs: 10000 });
  const failures: number[] = [];
  const failed = (error: RpeError) => failures.push(error.status);
  const whole = new Whole(client, limits, failed);
  const streams = new Streams(client, limits, () => {}, failed);
  const selected: string[] = [];
  const inspected: string[] = [];
  let pages = 0;
  function props(read: BoardRead): ColumnProps {
    const board = boardOf(applyBoard(EMPTY_LIVE, read, 5000), false);
    streams.sync(read);
    const data: BoardProps = { board, streams, whole, problem: null, stale: false, loading: false, failures: [],
      behind: 0, more: read.more, next() { pages++; }, refresh() {} };
    return { data, active: !!board.heads[0]?.active, id: "list", title: "Events", rows: board.rows, lines: 3,
      limit: 5, pick: id => selected.push(id), inspect: item => inspected.push(item.id) };
  }
  const visits: Route[] = [];
  const app: UiApp = {
    shell: "drawer", client, timers, route: createStore<Route>({ page: "live", chat: CHAT }),
    go(route) { visits.push(route); },
    keptHost() { throw new Error("Unexpected host"); },
    async kept() { throw new Error("Unexpected page"); },
  };
  const draw = (...lists: ColumnProps[]) => act(() => render(<AppContext.Provider value={app}>
    {lists.map(p => <Column key={p.id} {...p}/>)}
  </AppContext.Provider>, root));
  const find = (selector: string) => {
    const el = page.document.querySelector(selector);
    if (!el) throw new Error("Missing " + selector);
    return el;
  };
  const press = (label: string) => act(() => {
    const button = page.document.querySelectorAll("button").find(b => b.textContent === label);
    if (!button) throw new Error("Missing " + label);
    button.click();
  });
  return { page, root, props, streams, whole, draw, find, press, failures, selected, inspected, timers, app,
    asked: requests.asked, pages: () => pages, visits,
    async close() {
      try {
        await act(() => render(null, root));
        whole.close();
        streams.clear();
        client.close();
        expect(page.listening()).toBe(0);
        expect(timers.waiting()).toBe(0);
      } finally { page.close(); }
    },
  };
}

test("independent live and historical windows, roving keys, return after reflow and no replay counts", async () => {
  const f = fixture();
  try {
    const rows = Array.from({ length: 1000 }, (_, i) => row(i + 1));
    const first = f.props(snapshot(rows, true));
    const second = { ...first, id: "history", active: false, limit: 3 };
    await f.draw(first, second);
    const list = () => f.find('[data-board-list="list"]');
    const buttons = () => list().querySelectorAll("[data-board-row]");
    expect(f.page.document.querySelectorAll("[data-board-row]")).toHaveLength(8);
    expect(buttons()[0].textContent).toContain("Entry 996");
    expect(f.find('[data-board-list="history"] [data-board-row]').textContent).toContain("Entry 1");
    const last = buttons()[4];
    await act(() => { last.dispatchEvent(new PageEvent("keydown", { key: "k" })); });
    expect(f.page.document.activeElement.getAttribute("data-board-row")).toBe(first.rows[998].id);
    const keyEvent = Object.assign(new PageEvent("keydown", { key: "j" }), { isComposing: true });
    await act(() => { f.page.document.activeElement.dispatchEvent(keyEvent); });
    expect(keyEvent.defaultPrevented).toBe(false);
    await act(() => list().querySelector("[data-board-first]")!.click());
    expect(f.selected.at(-1)).toBe(first.rows[0].id);
    const next = f.props(snapshot([...rows, row(1001), row(1002)], true));
    await f.draw(next, second);
    await f.draw({ ...next }, second);
    expect(list().textContent).toContain("2 new");
    expect(buttons()[0].textContent).toContain("Entry 1");
    await f.draw(second);
    await f.draw({ ...next, limit: 2 }, second);
    expect(buttons()[0].textContent).toContain("Entry 1");
    await f.press("Return live");
    expect(buttons().at(-1)?.textContent).toContain("Entry 1002");
    expect(f.asked).toHaveLength(0);
    expect(f.root.querySelectorAll("button").length).toBeLessThan(25);
  } finally { await f.close(); }
});

test("an open call survives delayed writing and finalization, collapses without a body and releases pending reads", async () => {
  const f = fixture();
  try {
    const first = row(1, { kind: "call_started", call: 7, attempt: 1, gist: undefined });
    const p = f.props(snapshot([first], true));
    await f.draw(p);
    const button = f.find("[data-board-row]");
    await act(() => button.click());
    expect(f.asked).toHaveLength(1);
    expect(f.timers.waiting()).toBe(1);
    const writing = "a".repeat(30000) + "🌊 last words";
    f.streams.piece(stream, { ...stream, path, thinking: "Summary", thinkingAt: 0, at: T0 });
    f.streams.piece(stream, { ...stream, path, text: writing, textAt: 0, at: T0 });
    expect(f.root.textContent).not.toContain("last words");
    await f.draw({ ...p });
    expect(f.root.textContent).toContain("last words");
    expect(f.root.textContent).toContain("Summary");
    expect(f.root.textContent!.length).toBeLessThan(650);
    expect(f.root.textContent).toContain("Partial stream");
    await f.press("Previous section");
    expect(f.root.textContent).not.toContain("last words");
    await f.press("Next section");
    expect(f.root.textContent).toContain("last words");
    expect(f.find("[data-board-row]")).toBe(button);
    const text = "**Complete** <img src=x>\n" + "🌊".repeat(40000);
    const final = row(2, { kind: "call_ended", call: 7, attempt: 1, detail, truncated: [{ field: "text", size: text.length, ref: detail }] });
    const q = f.props(snapshot([first, final]));
    await f.draw(q);
    expect(f.asked).toHaveLength(2);
    expect(f.timers.waiting()).toBe(1);
    expect(f.find("[data-board-row]")).toBe(button);
    await act(async () => {
      f.asked[0].answer(snapshot([first]));
      f.asked[1].answer(range(2, text, "text"));
      await settle();
    });
    expect(f.root.textContent).toContain("Complete");
    expect(f.root.querySelector("img")).toBeNull();
    await f.press("Next section");
    expect(f.root.textContent).not.toContain("Complete");
    expect(f.root.textContent!.isWellFormed()).toBe(true);
    expect(f.root.textContent!.length).toBeLessThan(650);
    await f.press("Inspect");
    expect(f.inspected).toEqual([q.rows[0].id]);
    await f.press("Open turn");
    await f.press("Open run session");
    expect(f.visits).toEqual([{ page: "turns", chat: CHAT, at: ["opening"] }, { page: "sessions", chat: CHAT, at: [SESSION] }]);
    await act(() => button.click());
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    await act(() => button.click());
    await act(() => button.click());
    expect(f.timers.waiting()).toBe(0);
    expect(f.asked).toHaveLength(3);
    f.asked[2].answer(range(2, text, "text"));
    await act(settle);
    expect(f.root.textContent).not.toContain("Complete");
  } finally { await f.close(); }
});

test("range denial, scoped tool results, missing authority, busy state and page controls", async () => {
  const f = fixture();
  try {
    const value = JSON.stringify({ kind: "tool_ended", tool: "measure", ms: 78, private: "excluded",
      refused: { by: "declined", reason: "Not today" }, result: { data: "withheld" } });
    const r = row(3, { kind: "tool_ended", invocation: "same", callId: "one", result: null, detail,
      truncated: [{ field: "event", size: value.length, ref: detail }] });
    const prior = row(1, { kind: "tool_started", invocation: "same" });
    const p = f.props(snapshot([prior, row(2, { kind: "tool_started", callId: "one", invocation: null }), r]));
    p.data.more = true;
    await f.draw(p);
    await f.press("Load more events");
    expect(f.pages()).toBe(1);
    const button = f.page.document.querySelectorAll("[data-board-row]")[2];
    await act(() => button.click());
    await act(async () => { f.asked[0].answer(range(3, value)); await settle(); });
    expect(f.root.textContent).toContain("78 ms");
    await f.press("Next section");
    expect(f.root.textContent).toContain("Not today");
    expect(f.root.textContent).not.toContain("excluded");
    expect(f.root.textContent).not.toContain("withheld");
    await f.press("Related event · Tool started");
    expect(f.inspected).toEqual([p.rows[0].id]);
    await act(() => f.find("[data-board-row]").click());
    await act(async () => { f.asked.at(-1)!.fail(new RpeError(403, "forbidden")); await settle(); });
    expect(f.failures).toEqual([403]);
    await f.draw({ ...p, rows: [], data: { ...p.data, whole: null, streams: null, board: boardOf(EMPTY_LIVE),
      stale: true, loading: true, problem: "Access refused" } });
    expect(f.root.textContent).toContain("Access refused");
    expect(f.root.querySelector("[data-board-row]")).toBeNull();
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
  } finally { await f.close(); }
});

test("a scroll into a spacer freezes just that viewer and unmounts the displaced detail", async () => {
  const f = fixture();
  try {
    const rows = Array.from({ length: 200 }, (_, i) => row(i + 1));
    const p = { ...f.props(snapshot(rows, true)), limit: 100 };
    await f.draw(p);
    const el = f.find(".rf-scroll");
    Object.defineProperties(el, { clientHeight: { value: 160 }, scrollHeight: { value: 8000 } });
    await f.draw({ ...p });
    const buttons = () => el.querySelectorAll("[data-board-row]");
    expect(buttons()).toHaveLength(6);
    expect(el.scrollTop).toBe(7840);
    await act(() => {
      el.scrollTop = 800;
      el.dispatchEvent(new PageEvent("scroll"));
    });
    expect(buttons()[1].textContent).toContain("Entry 21");
    await act(() => buttons()[1].click());
    expect(f.timers.waiting()).toBe(1);
    const q = { ...f.props(snapshot([...rows.slice(2), row(201), row(202)], true)), limit: 4 };
    await f.draw(q);
    expect(f.find("[data-board-detail]").getAttribute("data-board-detail")).toBe(p.rows[20].id);
    expect(f.root.textContent).toContain("2 new");
    await f.press("Newer");
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    expect(f.timers.waiting()).toBe(0);
    await f.press("Earlier");
    expect(f.find("[data-board-detail]").getAttribute("data-board-detail")).toBe(p.rows[20].id);
    await f.draw({ ...q, selected: q.rows[88].id });
    expect(buttons()[1].getAttribute("data-board-row")).toBe(q.rows[88].id);
    await f.press("Latest");
    expect(f.page.document.activeElement.getAttribute("data-board-row")).toBe(q.rows[q.rows.length - 1].id);
    expect(f.root.textContent).not.toContain("2 new");
    expect(f.root.querySelectorAll("[data-board-row]")).toHaveLength(4);
    expect(f.timers.waiting()).toBe(0);
    for (const ask of f.asked) ask.answer(snapshot([]));
    await act(settle);
  } finally { await f.close(); }
});

test("a pinned text continuation replaces the range and a new reader forgets the disclosure", async () => {
  const f = fixture();
  try {
    const p = f.props(snapshot([row(1, { kind: "call_ended", detail, truncated: [{ field: "text", size: 10, ref: detail }] })]));
    await f.draw(p);
    await act(() => f.find("[data-board-row]").click());
    await act(async () => {
      f.asked[0].answer({ ...range(1, "first", "text"), next: 5, cursor: "next" });
      await settle();
    });
    expect(f.root.textContent).toContain("first");
    await f.press("Next range");
    expect(f.asked[1].query).toMatchObject({ from: 5, to: 10, cursor: "next", rev: "r1" });
    await act(async () => {
      f.asked[1].answer({ ...range(1, "after", "text"), from: 5, to: 10 });
      await settle();
    });
    expect(f.root.textContent).toContain("after");
    expect(f.root.textContent).not.toContain("first");
    await f.draw({ ...p, data: { ...p.data, whole: null } });
    expect(f.root.textContent).not.toContain("after");
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
  } finally { await f.close(); }
});

test("empty to live, folded widths and a temporarily displaced page preserve the selected disclosure", async () => {
  const f = fixture();
  try {
    const empty = f.props(snapshot([]));
    await f.draw(empty);
    expect(f.root.textContent).toContain("No events");
    await f.draw({ ...empty, data: { ...empty.data, stale: true } });
    expect(f.root.textContent).toContain("Updates paused");
    const rows = Array.from({ length: 30 }, (_, i) => row(i + 1, { gist: "x".repeat(20000) + (i + 1) }));
    const live = f.props(snapshot(rows, true));
    await f.draw(live);
    const list = f.find(".rf-scroll");
    const buttons = () => list.querySelectorAll("[data-board-row]");
    expect(buttons()[4].getAttribute("data-board-row")).toBe(live.rows[29].id);
    await act(() => buttons()[3].click());
    const selected = live.rows[28].id;
    const panel = f.find("[data-board-detail]");
    for (const [width, limit] of [[1120, 5], [680, 3], [390, 2], [280, 1]]) {
      f.root.style.width = width + "px";
      await f.draw({ ...live, limit, selected });
      expect(buttons()).toHaveLength(limit);
      expect(f.find("[data-board-detail]")).toBe(panel);
      expect(panel.getAttribute("data-board-detail")).toBe(selected);
      expect(f.root.textContent!.length).toBeLessThan(2000);
    }
    await f.draw({ ...live, rows: live.rows.slice(0, 10), selected });
    expect(buttons()[0].getAttribute("data-board-row")).toBe(live.rows[0].id);
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    expect(f.timers.waiting()).toBe(0);
    await f.draw({ ...live, selected });
    expect(f.find("[data-board-detail]").getAttribute("data-board-detail")).toBe(selected);
    const button = f.find('button[aria-expanded="true"]');
    await act(() => { button.dispatchEvent(new PageEvent("keydown", { key: "Escape" })); });
    expect(f.page.document.activeElement).toBe(button);
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    for (const ask of f.asked) ask.answer(snapshot([]));
    await act(settle);
  } finally { await f.close(); }
});

test("a chatless job links only to its observed job and displays only public result content", async () => {
  const f = fixture();
  try {
    const text = JSON.stringify({ content: [{ type: "text", text: "Measured" }, { type: "image", data: "excluded" }],
      reports: ["Draft"], sources: ["excluded"], receipts: ["excluded"], data: "excluded" });
    const scope = { user: USER, session: SESSION };
    const agent = { ...AUTHOR, job: "job-1" };
    const read = snapshot([row(1, { scope, agent, kind: "tool_ended", detail, truncated: [{ field: "result", size: text.length, ref: detail }] })]);
    read.runs[0] = { ...read.runs[0], scope, what: "job" };
    read.watermarks[0] = { ...read.watermarks[0], scope };
    await f.draw(f.props(read));
    await act(() => f.find("[data-board-row]").click());
    await act(async () => { f.asked[0].answer(range(1, text, "result")); await settle(); });
    expect(f.root.textContent).toContain("Measured");
    expect(f.root.textContent).toContain("Draft");
    expect(f.root.textContent).not.toContain("excluded");
    expect(f.root.textContent).not.toContain("Open turn");
    expect(f.root.textContent).not.toContain("Open run session");
    await f.press("Open job");
    expect(f.visits).toEqual([{ page: "jobs", chat: null, at: ["job-1"] }]);
  } finally { await f.close(); }
});

// Exercise the page path with one real reader and two independently moving
// lists. The existing held replies let us deliver ranges out of order.
function joined() {
  const f = fixture();
  const state = createStore<ClientState>({ phase: "relay", why: "fixture" });
  const signals: (AbortSignal | undefined)[] = [];
  const listeners = new Set<LiveListener>();
  let follows = 0;
  const client: RpeClient = {
    ...f.app.client, state,
    call(key, params, options) {
      signals.push(options?.signal);
      return f.app.client.call(key, params, options);
    },
    follow(chat, listener) {
      expect(chat).toBe(CHAT);
      follows++;
      listeners.add(listener);
      listener.attached?.();
      return () => listeners.delete(listener);
    },
  };
  const app = { ...f.app, client };
  let data: ReturnType<typeof useReaderBoard>;
  let renders = 0;
  function Page() {
    data = useReaderBoard({ chat: CHAT });
    renders++;
    const session = data.board.sessions[0];
    const shared = { data, reader: data.steer.source, active: data.board.heads.some(h => h.active),
      lines: 3, limit: 3, pick: (id: string) => f.selected.push(id), inspect() {} };
    return <>
      <Column {...shared} id="all" title="All" rows={data.board.rows}/>
      {session && <Column {...shared} id={session.id} title="Session" rows={session.rows}/>}
    </>;
  }
  const tick = () => act(async () => {
    await settle();
    f.timers.advance(PAGE_DEFAULTS.redrawMs);
    await settle();
  });
  const request = (end: string) => {
    const index = f.asked.findLastIndex(a => a.key.endsWith(end));
    const value = f.asked[index];
    if (!value) throw new Error("Missing " + end);
    return { ...value, signal: signals[index] };
  };
  async function start(read: BoardRead) {
    await act(() => render(<AppContext.Provider value={app}><Page/></AppContext.Provider>, f.root));
    expect(f.asked).toHaveLength(2);
    request("/board-reader").answer({ user: USER, chat: CHAT, access, scope: path });
    request("/board").answer(read);
    await tick();
    expect(data.steer.source.signal?.aborted).toBe(false);
    expect(listeners.size).toBe(1);
  }
  function send(events: LiveEvent[], missed: LiveMissed | null = null) {
    for (const listener of listeners) listener.events(events, missed);
  }
  async function close() {
    await f.close();
    expect(listeners.size).toBe(0);
    expect(follows).toBe(1);
  }
  return { ...f, start, close, send, tick, request, state, data: () => data, renders: () => renders,
    all: () => f.find('[data-board-list="all"]'), session: () => f.find('[aria-label="Session"]') };
}

const started = row(1, { kind: "call_started", call: 7, attempt: 1, gist: undefined });
function activePage(rows: BoardRow[]) {
  const page = snapshot(rows, true);
  const high = Math.max(...rows.map(r => r.seq));
  page.watermarks[0] = { ...page.watermarks[0], high, through: high };
  return page;
}

test("one reader keeps a late prefix visibly partial through missing spans and delayed positioned deltas", async () => {
  const f = joined();
  try {
    const cut = activePage([started]);
    cut.streamHeads = [{ ...stream, textAt: 4, thinkingAt: 1 }];
    await f.start(cut);
    const first = f.request("/stream");
    expect(first.query).toMatchObject({ from: 0, to: 4, generation: "g1", agent: AUTHOR.id, call: 7, attempt: 1, field: "text" });
    const button = f.find("[data-board-row]");
    expect(button.textContent).toContain("Partial stream");
    const piece = (textAt: number, text: string, attempt = 1): LiveEvent => ({
      kind: "delta", chat: CHAT, at: T0, seq: 2,
      data: { ...stream, attempt, path, at: T0, fromSeq: 2, toSeq: 2, textAt, text },
    });
    const part: BoardRange = { ...stream, scope: path, epoch: path.epoch, field: "text",
      revision: "bytes", from: 0, to: 2, total: 4, missing: [] };
    f.send([piece(4, "tail"), piece(0, "foreign", 2)]);
    first.answer({ ...part, text: "ab", next: 2, cursor: "continue" });
    await f.tick();
    const second = f.request("/stream");
    expect(second.query).toMatchObject({ from: 2, to: 4, cursor: "continue" });
    expect(button.textContent).toContain("ab");
    expect(button.textContent).not.toContain("tail");
    expect(button.textContent).toContain("Partial stream");
    second.answer({ ...part, from: 2, to: 4, missing: [{ from: 2, to: 4 }] });
    await f.tick();
    const thought = f.request("/stream");
    expect(thought.query).toMatchObject({ from: 0, to: 1, field: "thinking" });
    thought.answer({ ...part, field: "thinking", to: 1, total: 1, text: "Q" });
    await f.tick();
    await act(() => button.click());
    const opening = f.request("/whole");
    expect(f.all().textContent).toContain("Q");
    expect(f.all().textContent).toContain("Partial stream");
    const before = f.renders();
    f.send([piece(2, "🌊"), piece(2, "🌊")]);
    expect(f.renders()).toBe(before);
    await f.tick();
    expect(f.renders()).toBe(before + 1);
    expect(f.all().textContent).toContain("ab🌊tail");
    expect(f.session().textContent).toContain("ab🌊tail");
    expect(f.root.textContent).not.toContain("Partial stream");
    expect(f.root.textContent).not.toContain("foreign");
    const end: LiveEvent = { kind: "trace", chat: CHAT, at: T0 + 2, seq: 3, data: {
      ...key, agent: AUTHOR, at: T0 + 2, seq: 2, attempt: 1, path,
      event: { kind: "call_ended", call: 7, model: "fixture", text: "omitted", usage: TOTAL, ms: 7, stop: "end", toolCalls: [] },
    } };
    f.send([end, end, piece(8, "late")]);
    await f.tick();
    expect(opening.signal?.aborted).toBe(true);
    expect(f.find("[data-board-row]")).toBe(button);
    expect(f.all().textContent).not.toContain("ab🌊tail");
    expect(f.all().textContent).not.toContain("omitted");
    const completed = row(2, { kind: "call_ended", call: 7, attempt: 1, detail,
      truncated: [{ field: "text", size: 5, ref: detail }] });
    const whole = f.request("/whole");
    expect(whole.query).toMatchObject({ seqs: "2", generation: "g1" });
    opening.answer(cut);
    whole.answer(activePage([completed]));
    await f.tick();
    const reading = f.request("/range");
    expect(reading.query).toMatchObject({ seq: 2, field: "text", from: 0, to: 5, rev: detail.rev });
    reading.answer({ ...range(2, "Final", "text"), total: 5 });
    await f.tick();
    expect(f.all().textContent).toContain("Final");
    expect(f.session().textContent).not.toContain("Final");
    expect(f.all().textContent).not.toContain("1 new");
  } finally { await f.close(); }
});

test("replacement caches reread only the same reader's anchored disclosure across refresh, repair and displacement", async () => {
  const f = joined();
  try {
    const text = JSON.stringify({ kind: "intent", text: "first detail" });
    const first = row(1, { detail, truncated: [{ field: "event", size: text.length, ref: detail }] });
    const rows = [first, row(2), row(3), row(4), row(5)];
    await f.start(activePage(rows));
    const signal = f.data().steer.source.signal;
    const original = f.data().whole;
    await act(() => f.all().querySelector("[data-board-first]")!.click());
    const button = f.find("[data-board-row]");
    await act(() => button.click());
    const id = button.getAttribute("data-board-row");
    const initial = f.request("/range");
    initial.answer(range(1, text));
    await f.tick();
    expect(f.all().textContent).toContain("first detail");
    f.data().refresh();
    await f.tick();
    expect(f.root.textContent).not.toContain("first detail");
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    const current = [...rows, row(6, { at: first.at })];
    f.request("/board").answer(activePage(current));
    await f.tick();
    expect(f.data().whole).not.toBe(original);
    expect(f.data().steer.source.signal).toBe(signal);
    expect(f.find("[data-board-detail]").getAttribute("data-board-detail")).toBe(id);
    expect(f.all().textContent).toContain("1 new");
    expect(f.session().textContent).not.toContain("1 new");
    const pending = f.request("/range");
    expect(pending.signal).not.toBe(initial.signal);
    const changed = f.data().whole;
    const anchor = f.find("[data-board-row]");
    const missed: LiveMissed = { from: 7, to: 7, run: RUN, generation: key.generation };
    f.send([], missed);
    const repair = f.request("/board");
    expect(repair.query).toMatchObject({ from: 7, generation: key.generation });
    repair.answer({ ...activePage([row(7)]), asOf: "repair" });
    // A different inventory cut forces a full catalog refresh. Resolve it
    // before the watch's next publication so the anchor can stay mounted.
    await settle();
    const refresh = f.request("/board");
    expect(refresh.key).toBe("GET /api/v1/chats/:chat/board");
    refresh.answer({ ...activePage([...current, row(7)]), asOf: "repair" });
    await f.tick();
    expect(f.data().whole).not.toBe(changed);
    expect(pending.signal?.aborted).toBe(true);
    expect(f.find("[data-board-row]")).toBe(anchor);
    expect(f.all().textContent).toContain("2 new");
    expect(f.session().textContent).not.toContain("2 new");
    const repaired = f.request("/range");
    expect(repaired.signal).not.toBe(pending.signal);
    pending.answer(range(1, text));
    await f.tick();
    expect(f.root.textContent).not.toContain("first detail");
    f.data().refresh();
    expect(repaired.signal?.aborted).toBe(true);
    const displaced = { ...activePage(current.slice(1)), more: true, next: "here" };
    f.request("/board").answer(displaced);
    await f.tick();
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    await f.press("Load more events");
    expect(f.request("/board").query).toMatchObject({ cursor: "here" });
    f.request("/board").answer(activePage([first]));
    await f.tick();
    expect(f.find("[data-board-detail]").getAttribute("data-board-detail")).toBe(id);
    expect(f.all().textContent).toContain("2 new");
    const last = f.request("/range");
    f.data().refresh();
    f.request("/board").answer({ ...activePage(rows), access: "b".repeat(64) });
    await f.tick();
    expect(signal?.aborted).toBe(true);
    expect(last.signal?.aborted).toBe(true);
    f.request("/board-reader").answer({ user: USER, chat: CHAT, access: "b".repeat(64), scope: path });
    repaired.answer(range(1, text));
    last.answer(range(1, text));
    await f.tick();
    expect(f.data().steer.source.signal).not.toBe(signal);
    expect(f.root.textContent).not.toContain("first detail");
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    expect(f.all().textContent).not.toContain("2 new");
    expect(f.request("/range").signal).toBe(last.signal);
    await act(() => f.state.set({ phase: "signed-out", error: null }));
    expect(f.root.querySelector("[data-board-row]")).toBeNull();
  } finally { await f.close(); }
});

test("tied executions and repeated call numbers keep attempts, links and selection apart", async () => {
  const f = joined();
  try {
    const rows = [started, row(2, { kind: "call_failed", call: 7, attempt: 1, at: started.at }),
      row(3, { kind: "call_started", call: 7, attempt: 2, at: started.at })];
    const cut = activePage(rows);
    cut.streamHeads = [{ ...stream, attempt: 2, textAt: 5 }];
    await f.start(cut);
    const buttons = () => f.all().querySelectorAll("[data-board-row]");
    expect(buttons()).toHaveLength(2);
    const open = buttons()[1];
    await act(() => open.click());
    expect(f.all().textContent).not.toContain("Related event");
    const old = f.request("/stream");
    expect(old.query).toMatchObject({ attempt: 2, from: 0, to: 5 });
    const historical = { ...cut.runs[0], state: "ended", source: "history" } satisfies BoardRead["runs"][number];
    const newer = { ...key, generation: "g2" };
    const tied = activePage(rows);
    tied.runs = [historical, { ...cut.runs[0], ...newer }];
    tied.rows.push({ ...rows[2], ...newer });
    tied.watermarks.push({ ...tied.watermarks[0], ...newer });
    tied.streamHeads = [{ ...stream, ...newer, attempt: 2, textAt: 3 }];
    f.data().refresh();
    f.request("/board").answer(tied);
    await f.tick();
    expect(old.signal?.aborted).toBe(true);
    expect(buttons()).toHaveLength(3);
    expect(buttons()[1]).toBe(open);
    expect(buttons()[2].getAttribute("aria-expanded")).toBe("false");
    expect(buttons()[2].textContent).toContain("Partial stream");
    expect(f.all().textContent).toContain("1 new");
    const current = f.request("/stream");
    expect(current.query).toMatchObject({ generation: "g2", attempt: 2, to: 3 });
    const part: BoardRange = { ...stream, attempt: 2, field: "text", scope: path, epoch: path.epoch,
      revision: "one", from: 0, to: 5, missing: [], text: "stale" };
    old.answer(part);
    current.answer({ ...part, generation: "g2", to: 0, revision: "", text: undefined, unavailable: "absent" });
    await f.tick();
    expect(f.root.textContent).not.toContain("stale");
    expect(buttons()[2].textContent).toContain("Partial stream");
    const selected = open.getAttribute("data-board-row");
    f.data().refresh();
    f.request("/board").answer({ ...tied, rows: tied.rows.slice(-1) });
    await f.tick();
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    const finished = { ...rows[2], seq: 4, kind: "call_ended" } satisfies BoardRow;
    const final = { ...tied, rows: [rows[1], finished, ...tied.rows.slice(-1)],
      watermarks: [{ ...tied.watermarks[0], through: 4, high: 4 }, tied.watermarks[1]] };
    f.data().refresh();
    f.request("/board").answer(final);
    await f.tick();
    expect(f.find("[data-board-detail]").getAttribute("data-board-detail")).toBe(selected);
    expect(f.all().textContent).toContain("1 new");
    f.data().refresh();
    f.request("/board").answer({ ...final, runs: final.runs.map(r => ({ ...r, path: { ...path, take: "other" } })) });
    await f.tick();
    expect(f.root.querySelector("[data-board-detail]")).toBeNull();
    expect(f.all().textContent).not.toContain("2 new");
  } finally { await f.close(); }
});
