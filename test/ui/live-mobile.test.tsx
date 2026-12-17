// Live §5.4. Mount the compact layout with the shared board and the existing
// simulated page. All work and people here are invented. Slots record the
// exact destinations crossing the boundary into the other views.
import { expect, test } from "bun:test";
import { render } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { act } from "preact/test-utils";
import type { BoardRead } from "../../src/shared/board";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { createClient } from "../../src/ui/client";
import type { LiveUpdate } from "../../src/ui/roads";
import { createStore } from "../../src/ui/store";
import { createUiSettings } from "../../src/ui/ui-settings";
import { useBoard } from "../../src/ui/board/data";
import type { CommandGrant } from "../../src/ui/board/steer";
import { handTimers } from "./kept/bed";
import { mobilePin, Mobile, MobileStatus, type MobileProps, useMobileNavigation } from "../../src/ui/board/mobile/home";
import { mobileStyles } from "../../src/ui/board/mobile/styles";
import { openPage, PageEvent, type PageElement } from "./kept/dom";

const name = "Aster" + "🌙".repeat(400);
function read(size = 1, generation = "one"): BoardRead {
  const path = { space: "room", branch: "oak", epoch: "winter", turn: "morning" };
  const key = { run: "dawn", generation, scope: { user: "watcher", chat: "orchard", session: "brook", turn: path.turn } };
  const agent = { id: "player", definition: "singer", key: "aster", agentLane: "cast" };
  const execution = { ...path, attempt: "first" };
  const press = { run: key.run, generation, epoch: path.epoch, chat: "orchard", turn: path.turn,
    attempt: execution.attempt, rev: "revision", sessionIncarnation: "member" };
  const stop = { affected: ["member"], survivors: [], lead: null };
  return {
    access: "reader", choices: [
      { kind: "session", key: agent.key, idle: false, held: false, stop, press },
      { kind: "lane", lane: "cast", held: false, stop, press },
      { kind: "agent", agent: agent.id, retry: "now", press: { ...press, attempt: "a".repeat(64) } },
    ],
    waiting: { rev: "question-set", items: [{ kind: "player", id: "ask", agent: agent.id, call: "say",
      at: 2, text: "Any changes?", press: { ...press, rev: "asked" } }] },
    scope: { space: "room", branch: "oak", epoch: "winter" }, epoch: path.epoch, asOf: "cut", waitingRev: "question-set",
    runs: [{ ...key, path: execution, held: false, source: "live", state: "active", what: "turn", holds: [], liveRev: "revision",
      agents: [agent, { id: "echo", definition: "helper", parent: agent.id }],
      sessions: [{ agent: agent.id, key: "aster", agentLane: "cast", since: 1, stretch: "first", state: "working" }],
      waits: [], activity: { waiting: { count: 1, oldest: { kind: "player", id: "ask", at: 2, agent: agent.id } } },
      asking: [{ agent, id: "ask", call: "say", at: 2, rev: "asked", size: 12 }] }],
    watermarks: [{ ...key, epoch: path.epoch, asOf: "cut", oldest: 1, high: size, through: size }],
    rows: Array.from({ length: size }, (_, i) => ({ ...key, seq: i + 1, at: i + 1, agent, kind: "call_failed", gist: "Small note" })),
    streamHeads: [], gaps: [], more: false,
  };
}

async function mounted(run: (fixture: ReturnType<typeof start>) => Promise<void>) {
  const page = openPage();
  const timers = handTimers();
  const fixture = start();
  function start() {
    const root = page.document.body;
    const events: string[] = [];
    const posts: { path: string; body: unknown }[] = [];
    const reads: string[] = [];
    const lifetime = new AbortController();
    const grant: CommandGrant = { user: "watcher", chat: "orchard", access: "reader",
      signal: lifetime.signal, scope: { space: "room", branch: "oak", epoch: "winter" } };
    const props: { view: BoardRead; grant: CommandGrant | null; rows: number; focusId?: string; focusPin?: string;
      drawer?: boolean; jobs?: boolean; denied?: boolean; hold?: Promise<void>; hidden?: boolean; receipt?: unknown } = { view: read(), grant, rows: 4 };
    let live: ((event: LiveUpdate) => void) | undefined;
    let follows = 0;
    let loaded = 0;
    const client = createClient({
      canSwitch: false, timers, settings: createUiSettings(null), missing: createStore(null), close() {},
      connect: async () => ({
        state: { phase: "relay", why: "fixture" }, credential: { token: () => "", renew: async () => false },
        road: {
          kind: "relay", close() {}, onLive(listener) { live = listener; return () => { live = undefined; }; },
          async follow() { follows++; }, async unfollow() { follows--; },
          async request(method, path, body) {
            if (method === "POST") {
              posts.push({ path, body: JSON.parse(body ?? "{}") });
              return { status: 503, text: "{}" };
            }
            reads.push(path);
            if (path.includes("/receipts/")) return { status: 200, text: JSON.stringify(props.receipt ?? {}) };
            if (!path.includes("/board")) throw Error("unexpected read");
            if (props.hold) await props.hold;
            if (props.denied) return { status: 403, text: JSON.stringify({ error: "Access refused" }) };
            return { status: 200, text: JSON.stringify(props.view) };
          },
        },
      }),
    });
    const app: UiApp = { shell: "web", timers, client, route: createStore<Route>({ page: "live" }), go() {},
      keptHost() { throw Error(); }, kept() { throw Error(); } };
    let data!: ReturnType<typeof useBoard>;
    function Pane() {
      const { pane, open } = useMobileNavigation();
      const [frozen, freeze] = useState(false);
      useLayoutEffect(() => { loaded++; return () => { loaded--; }; }, []);
      return <section><span>{pane} view</span>
        <button onClick={() => freeze(!frozen)}>{frozen ? "Catch up" : "Freeze"}</button>
        <button onClick={() => open(data.board.sessions[0].id)}>Speaker</button>
      </section>;
    }
    const column: MobileProps["column"] = c => <section>
      <span>{c.title} · {c.limit} · {c.lines} · {c.rows.length}</span>
      {c.rows.slice(0, c.limit).map(r => <button data-board-row={r.id} key={r.id}
        onClick={() => { c.pick(r.id); c.inspect(r); }}>Inspect {r.seq}</button>)}
    </section>;
    function Live({ layout }: { layout: string }) {
      data = useBoard({ chat: props.jobs ? null : "orchard" }, props.grant);
      return props.hidden ? null : <MobileStatus.Provider value={{ beat: "First beat",
        speakers: [{ name: "Singer", sessionId: data.board.sessions[0]?.id }, { name }],
        returnLive: () => events.push("live") }}>
        <Mobile key={layout} {...data} rows={props.rows} lines={7} column={column}
          focusId={props.focusId} focusPin={props.focusPin} focus={(id, pin) => {
            props.focusId = id;
            props.focusPin = pin;
            events.push("focus " + id);
          }} show={(p, t) => events.push(p + " " + (t?.id ?? ""))} inspect={i => events.push("inspect " + i.id)}
          panes={mode => <div data-layout={mode}><Pane/></div>}/>
      </MobileStatus.Provider>;
    }
    const flush = () => act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      timers.advance(200);
    });
    const draw = async (layout = "grant") => {
      await act(() => render(<AppContext.Provider value={props.drawer ? { ...app, shell: "drawer" } : app}><Live layout={layout}/></AppContext.Provider>, document.body));
      await flush();
    };
    const reset = async (view = props.view) => {
      props.view = view;
      await act(() => { live?.({ type: "reset", chat: "orchard" }); });
      await flush();
    };
    const button = (words: string) => {
      const found = root.querySelectorAll("button").find(b => b.textContent.trim() === words || b.getAttribute("aria-label") === words);
      if (!found) throw new Error(words + " missing from " + root.textContent.slice(0, 500));
      return found;
    };
    const press = (words: string) => act(() => { const b = button(words); b.focus(); b.click(); });
    const key = (key: string, el: PageElement = page.document.activeElement, extra = {}) =>
      act(() => { el.dispatchEvent(Object.assign(new PageEvent("keydown", { key }), extra)); });
    const type = (text: string) => act(() => {
      const input = root.querySelector("textarea")!;
      input.value = text;
      input.dispatchEvent(new PageEvent("input"));
    });
    return { props, events, page, root, draw, press, key, button, type, loaded: () => loaded, reset, client, flush,
      data: () => data, posts, reads, lifetime, grant, follows: () => follows };
  }
  try {
    page.window.innerWidth = 280;
    page.window.innerHeight = 640;
    await fixture.draw();
    await run(fixture);
  } finally {
    await act(() => render(null, document.body));
    fixture.client.close();
    page.close();
    expect(page.listening()).toBe(0);
    expect(fixture.loaded()).toBe(0);
    expect(timers.waiting()).toBe(0);
  }
}

test("compact theater keeps one pane, follows the selected beat and opens a speaker in one tap", () =>
  mounted(async ({ page, root, reset, press, loaded, events, posts, data }) => {
    expect(root.textContent).toContain("campfire view");
    expect(root.querySelector('[data-layout="mobile"]')).toBeTruthy();
    expect(root.textContent).toContain("1 decision");
    expect(root.textContent).not.toContain(name);
    expect(root.textContent).not.toContain("�");
    expect(loaded()).toBe(1);
    await press("Tabletop");
    await press("Freeze");
    const body = root.querySelector(".rm-body")!;
    body.scrollTop = 180;
    await reset(read(250));
    expect(root.textContent).toContain("Catch up");
    expect(root.descendants().length).toBeLessThan(100);
    expect(root.textContent).not.toContain("Small note");
    await press("Speaker");
    expect(loaded()).toBe(0);
    expect(root.textContent).toContain("failed call");
    await press("Pause @aster");
    expect(posts.at(-1)?.body).toMatchObject({ press: { generation: "one", sessionIncarnation: "member" } });
    await press("helper");
    await press("Back");
    expect(events.at(-1)).toBe("focus " + data().board.sessions[0].id);
    await press("Back");
    expect(root.textContent).toContain("tabletop view");
    expect(body.scrollTop).toBe(180);
    await press("Window");
    await press("To chat");
    await press("Outline & artifacts");
    await press("Artifact library");
    expect(root.textContent).toContain("library view");
    await press("Singer");
    await press("Context & settings");
    expect(events.at(-1)).toBe("agent " + data().board.sessions[0].id);
    await press("Return live");
    expect(events.at(-1)).toBe("live");
    expect(root.textContent).toContain("tabletop view");
    expect(page.document.activeElement).toBe(body);
  }));

test("merged and filtered views keep row selection, active controls and keyboard back", () =>
  mounted(async ({ data, events, press, root, key, page, posts }) => {
    await press("Operators");
    await press("Pin");
    expect(root.textContent).toContain("Pinned");
    await press("Lane · cast");
    await press("Pause lane:cast");
    expect(posts.at(-1)?.path).toEndWith("/lanes/cast/pause");
    await press("Activity");
    expect(root.textContent).toContain("cast · 4 · 7 · 1");
    await press("All");
    expect(root.textContent).toContain("Merged feed");
    await press("Inspect 1");
    expect(events.at(-1)).toBe("inspect " + data().board.rows[0].id);
    expect(root.textContent).toContain("Small note");
    await key("Escape");
    expect(page.document.activeElement.getAttribute("data-board-row")).toBe(data().board.rows[0].id);
    await press("Operators");
    await press("Run · turn · dawn");
    await press("Pause run dawn");
    expect(posts.at(-1)?.body).toMatchObject({ press: { generation: "one", attempt: "first" } });
    await press("Singer");
    await key("p");
    expect(posts.at(-1)?.path).toEndWith("/sessions/aster/pause");
    await key("a");
    await press("Go on");
    expect(posts.at(-1)?.body).toMatchObject({ question: "ask", call: "say", text: "" });
  }));

test("Quick Steer traps and returns focus, preserves drafts, respects IME and follows the viewport", () =>
  mounted(async ({ page, root, press, button, key, events, data }) => {
    const mobile = root.querySelector(".rpe-mobile")!;
    expect(mobile.style.getPropertyValue("--rm-room")).toBe("640px");
    expect(mobileStyles).toContain("safe-area-inset-bottom");
    expect(mobileStyles).toContain("safe-area-inset-top");
    expect(mobileStyles).toContain("var(--lre-tap-lg)");
    expect(mobileStyles).toContain("@container live-mobile (max-width: 25rem)");
    expect(mobileStyles).toContain("--rpe-composer-inset");
    expect(mobileStyles).toContain("prefers-reduced-motion");
    await press("Singer");
    await press("Quick Steer");
    const input = root.querySelector("textarea")!;
    expect(page.document.activeElement).toBe(input);
    input.value = "Hold the note";
    input.dispatchEvent(new PageEvent("input"));
    const before = events.length;
    await key("s", input);
    await key("Escape", input, { isComposing: true });
    expect(events).toHaveLength(before);
    expect(root.querySelector('[aria-modal="true"]')).toBeTruthy();
    const first = button("Waiting on You (1)");
    first.focus();
    await key("Tab", first, { shiftKey: true });
    expect(page.document.activeElement).toBe(root.querySelector(".rm-sheet")!.querySelectorAll("button:not(:disabled)").at(-1)!);
    await key("Tab");
    expect(page.document.activeElement).toBe(first);
    page.window.innerWidth = 640;
    page.window.innerHeight = 280;
    page.window.hear(new PageEvent("resize"));
    expect(mobile.style.getPropertyValue("--rm-room")).toBe("280px");
    button("Operators").focus();
    button("Operators").dispatchEvent(new PageEvent("focusin"));
    expect(page.document.activeElement).toBe(input);
    await key("Escape");
    expect(page.document.activeElement).toBe(button("Quick Steer"));
    await key("/");
    expect(data().steer.drafts.size).toBe(1);
    expect(root.querySelector("textarea")?.value).toBe("Hold the note");
    await press("Waiting on You (1)");
    expect(root.querySelector(".rm-sheet")).toBeNull();
    expect(button("Answer")).toBeTruthy();
  }));

test("quiet chat separates missing history from current work and keeps incomplete inventory visible", () =>
  mounted(async ({ root, press, button, reset }) => {
    const idle: BoardRead = { ...read(0), activeComplete: true, runs: [], choices: [], watermarks: [],
      gaps: [{ reason: "removed" }], waiting: { rev: "question-set", items: [] } };
    await reset(idle);
    expect(root.textContent).toContain("Start a turn in chat");
    expect(root.querySelector(".rm-head")!.querySelector("summary")?.textContent).toBe("Missing history");
    expect(root.querySelector(".rm-head")!.querySelector("details")?.textContent).toContain("removed");
    expect(button("Quick Steer").disabled).toBe(true);
    expect(button("Outline & artifacts").textContent).toBe("Outline");
    expect(button("Waiting on You").textContent).toBe("Waiting");
    expect(button("Quick Steer").textContent).toBe("Steer");
    await press("Operators");
    expect(root.textContent).not.toContain("Merged feed");
    expect(root.textContent).toContain("No agents to show here.");
    expect(root.textContent).not.toContain("Load earlier activity");
    await reset({ ...idle, more: true, next: "earlier" });
    expect(root.textContent).not.toContain("Merged feed");
    expect(button("Load earlier activity").disabled).toBe(false);
    await reset({ ...idle, activeComplete: false });
    expect(root.textContent).toContain("Incomplete");
    expect(root.textContent).not.toContain("Nothing running");
  }));

test("lost work never retargets a command, stale and refused reads have an explicit recovery path", () =>
  mounted(async ({ props, root, key, press, button, reset, events, reads }) => {
    await press("Singer");
    await press("Quick Steer");
    await reset({ ...read(0), runs: [], choices: [], watermarks: [], waiting: { rev: "question-set", items: [] } });
    expect(root.querySelector("textarea")).toBeNull();
    expect(root.textContent).toContain("Selection unavailable");
    expect(button("Quick Steer").disabled).toBe(true);
    const before = events.length;
    await key("p", root.querySelector(".rm-body")!);
    expect(events).toHaveLength(before);
    props.denied = true;
    await reset();
    expect(root.textContent).toContain("Access refused");
    expect(root.textContent).not.toContain("Session controls");
    expect(root.textContent).not.toContain("First beat");
    expect(root.textContent).not.toContain("Singer");
    const count = reads.length;
    await press("Refresh");
    expect(reads.length).toBe(count);
    props.denied = false;
    await press("Outline & artifacts");
    await press("Artifact library");
    expect(root.textContent).toContain("library view");
  }));

test("filtered feed keeps its selected row on return and blocks steering on eviction", () =>
  mounted(async ({ data, press, reset, root, button, events, key }) => {
    await press("Operators");
    await press("Merged feed");
    await press("Filter by operator");
    await press("cast");
    expect(root.textContent).toContain("cast · 4 · 7 · 1");
    await press("Inspect 1");
    await press("Back");
    expect(events.at(-1)).toBe("focus " + data().board.rows[0].id);
    await press("Quick Steer");
    await reset(read(0));
    expect(root.querySelector("textarea")).toBeNull();
    expect(button("Quick Steer").disabled).toBe(true);
    const before = events.length;
    await key("p", button("Operators"));
    expect(events.length).toBe(before);
    await press("Clear selection");
    expect(events.at(-1)).toBe("focus " + data().board.lanes[0].id);
    expect(button("Quick Steer").disabled).toBe(false);
    await press("All");
    expect(root.textContent).toContain("Merged feed");
  }));

test("keyboard viewport, measured drawer offsets and reflow preserve a scoped deep link", () =>
  mounted(async ({ props, page, draw, root, press, button, data, reset }) => {
    const view = Object.assign(new EventTarget(), { height: 600, offsetTop: 0 });
    Object.assign(page.window, { visualViewport: view });
    props.focusId = data().board.sessions[0].id;
    props.focusPin = mobilePin(data().steer, props.focusId);
    await draw("deep");
    const mobile = root.querySelector(".rpe-mobile")!;
    mobile.getBoundingClientRect = () => ({ top: 48, left: 0, right: page.window.innerWidth,
      bottom: page.window.innerHeight, width: page.window.innerWidth, height: page.window.innerHeight - 48, x: 0, y: 48 });
    for (const width of [280, 390, 440, 680, 1120, 280]) {
      page.window.innerWidth = width;
      page.window.hear(new PageEvent("resize"));
      expect(mobile.style.getPropertyValue("--rm-room")).toBe("552px");
      expect(button("Pause @aster")).toBeTruthy();
    }
    await press("Quick Steer");
    view.height = 256;
    view.offsetTop = 12;
    view.dispatchEvent(new Event("resize"));
    expect(mobile.style.getPropertyValue("--rm-room")).toBe("220px");
    const held = Promise.withResolvers<void>();
    props.hold = held.promise;
    await reset();
    expect(root.querySelector("textarea")).toBeNull();
    expect(root.textContent).not.toContain("Session controls");
    expect(button("Quick Steer").disabled).toBe(true);
    props.focusId = undefined;
    props.focusPin = undefined;
    await draw("new");
    expect(root.textContent).toContain("Reading…");
    held.resolve();
    view.height = 400;
    view.dispatchEvent(new Event("resize"));
    expect(mobile.style.getPropertyValue("--rm-room")).toBe("220px");
  }));

test("a small event budget keeps the operator page and focus through nested navigation", () =>
  mounted(async ({ props, page, root, press, key, draw, data, reads, reset, flush }) => {
    props.rows = 1;
    props.grant = null;
    await draw();
    await reset({ ...read(), more: true, next: "next" });
    props.view = read();
    await press("Operators");
    await press("Load more activity");
    expect(reads.at(-1)).toContain("cursor=next");
    await flush();
    const next = () => act(() => {
      const button = root.querySelector(".rm-body")!.querySelectorAll("button").find(el => el.textContent === "Next");
      button!.click();
    });
    await next();
    await next();
    await press("Pin");
    const person = root.querySelector(".rm-entry")!.querySelector("button")!;
    await act(() => person.click());
    expect(root.textContent).toContain("Controls unavailable");
    await press("Context & settings");
    await key("Escape");
    await key("Escape");
    expect(page.document.activeElement.getAttribute("data-operator")).toBe(data().board.sessions[0].id);
    expect(root.textContent).toContain("3–3 / 4");
    await key("Escape");
    expect(root.textContent).toContain("campfire view");
  }));

test("a replacement generation cannot inherit the operator, keyboard press, sheet, draft or decision", () =>
  mounted(async ({ data, root, press, reset, key, type, button, posts, props, draw }) => {
    await press("Singer");
    const oldPin = props.focusPin;
    await press("Quick Steer");
    await type("Keep the old note");
    await reset(read(1, "two"));
    expect(root.querySelector(".rm-sheet")).toBeNull();
    expect(root.textContent).toContain("Selection unavailable");
    expect(button("Quick Steer").disabled).toBe(true);
    await key("p", button("Operators"));
    expect(posts.length).toBe(0);
    await press("Singer");
    expect(props.focusPin).not.toBe(oldPin);
    await press("Quick Steer");
    expect(root.querySelector("textarea")?.value).toBe("");
    await press("Waiting on You (1)");
    await type("An answer for two");
    await reset(read(1, "three"));
    expect(root.querySelector("textarea")).toBeNull();
    expect(root.textContent).toContain("selection changed");
    await press("Waiting on You");
    expect(root.querySelector("textarea")?.value).toBe("");
    await press("Go on");
    expect(posts.at(-1)?.body).toMatchObject({ press: { generation: "three", rev: "asked" } });
    props.focusId = data().board.sessions[0].id;
    props.focusPin = oldPin;
    await draw();
    expect(root.textContent).toContain("Selection unavailable");
    props.focusPin = mobilePin(data().steer, props.focusId);
    await draw();
    expect(button("Pause @aster").disabled).toBe(false);
  }));

test("one owner retains an unknown operation and draft across layout changes and checks its receipt once on reset", () =>
  mounted(async ({ data, props, press, key, type, root, posts, reads, follows, reset, draw, flush, lifetime }) => {
    const owner = data().steer;
    expect(owner.board).toBe(data().board);
    expect(follows()).toBe(1);
    await press("Singer");
    await press("Quick Steer");
    await type("Keep this draft");
    await key("Escape");
    await key("p");
    await flush();
    const pending = [...owner.entries.values()][0];
    expect(pending.problem).toContain("Uncertain");
    expect(posts).toHaveLength(1);
    props.hidden = true;
    await draw();
    expect(owner.drafts.size).toBe(1);
    props.hidden = false;
    await draw("compact");
    expect(root.textContent).toContain("Check receipt");
    expect(data().steer).toBe(owner);
    expect(follows()).toBe(1);
    props.receipt = { done: true, receipt: { op: pending.pin.op, generation: "one", observed: "revision",
      requested: "pauseSession", state: "effective", target: "aster", affected: ["member"], survivors: [], argsDigest: "digest" } };
    await reset();
    await flush();
    await flush();
    expect(reads.filter(path => path.endsWith("/receipts/" + pending.pin.op))).toHaveLength(1);
    expect(posts).toHaveLength(1);
    expect(owner.entries.size).toBe(0);
    expect(root.textContent).toContain("Effective");
    await press("Quick Steer");
    expect(root.querySelector("textarea")?.value).toBe("Keep this draft");
    await act(() => lifetime.abort());
    expect(root.querySelector("textarea")).toBeNull();
    expect(owner.drafts.size).toBe(0);
    expect(owner.lastResult).toBeUndefined();
    expect(root.textContent).not.toContain("aster");
  }));

test("the real confirmation handles IME, cancellation and one scoped Stop inside the sheet", () =>
  mounted(async ({ root, press, key, posts, page, button }) => {
    await press("Singer");
    await press("Quick Steer");
    const stop = root.querySelector(".rm-sheet")!.querySelectorAll("button").find(b => b.getAttribute("aria-label") === "Stop @aster")!;
    expect(stop.disabled).toBe(false);
    await act(() => { stop.focus(); stop.click(); });
    expect(root.querySelectorAll(".rpe-command-panel")).toHaveLength(1);
    expect(page.document.activeElement.getAttribute("aria-label")).toBe("Confirm Stop");
    await key("y", page.document.activeElement, { isComposing: true });
    expect(posts).toHaveLength(0);
    await key("Escape");
    expect(page.document.activeElement === stop).toBe(true);
    await act(() => stop.click());
    await key("y");
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toEndWith("/sessions/aster/stop");
    expect(posts[0].body).toMatchObject({ press: { generation: "one", attempt: "first", sessionIncarnation: "member" } });
    await key("Escape");
    expect(page.document.activeElement === button("Quick Steer")).toBe(true);
  }));

test("ungranted, ambiguous and partial cuts stay readable without implicit command targets", () =>
  mounted(async ({ props, grant, draw, button, press, key, posts, root, reset, reads, page }) => {
    const outside = page.document.createElement("textarea");
    page.document.documentElement.append(outside);
    outside.focus();
    const count = reads.length;
    props.drawer = true;
    props.grant = null;
    await draw("ungranted");
    expect(page.document.activeElement === outside).toBe(true);
    expect(button("Quick Steer").disabled).toBe(true);
    await press("Singer");
    await key("p");
    expect(root.textContent).toContain("Controls unavailable");
    expect(posts).toHaveLength(0);
    outside.focus();
    props.drawer = false;
    props.grant = grant;
    await draw("web");
    expect(page.document.activeElement === outside).toBe(true);
    expect(reads).toHaveLength(count);
    const multi = read();
    multi.runs.push({ ...multi.runs[0], run: "another", generation: "other" });
    await reset(multi);
    await press("Singer");
    expect(button("Quick Steer").disabled).toBe(true);
    await key("p");
    expect(posts).toHaveLength(0);
    await reset({ ...read(), waiting: { rev: "question-set", items: [] } });
    await press("Waiting on You");
    expect(root.textContent).not.toContain("No open questions");
    expect(root.textContent).not.toContain("Waiting on You · 0");
    expect(button("Quick Steer").disabled).toBe(true);
    expect(root.querySelector(".rm-sheet")).toBeNull();
  }));

test("an agent shortcut uses the enrolled attempt and a changed assignment drops the open detail", () =>
  mounted(async ({ posts, press, key, reset, root, button }) => {
    await press("Singer");
    await key("r");
    expect(posts[0]?.path).toEndWith("/runs/dawn/agents/player/retry");
    expect(posts[0]?.body).toMatchObject({ press: { generation: "one", attempt: "a".repeat(64) } });
    const other = read();
    other.runs[0].path.attempt = "another";
    await reset(other);
    expect(root.textContent).toContain("Selection unavailable");
    expect(button("Quick Steer").disabled).toBe(true);
    await key("p", button("Operators"));
    expect(posts).toHaveLength(1);
  }));

test("a chatless job has its own addressee and separate threshold revision", () =>
  mounted(async ({ props, grant, draw, press, posts, root, type, reads, flush }) => {
    const scope = { user: "watcher", session: "desk" };
    const pressAt = { run: "garden", generation: "step", chat: null, epoch: "winter", attempt: "task", rev: "budget" };
    props.jobs = true;
    props.grant = { ...grant, chat: null };
    props.view = {
      ...read(0), runs: [{ scope, run: "garden", generation: "step", state: "active", source: "live", what: "job",
        path: { ...grant.scope, attempt: "task" }, asking: [], waits: [],
        activity: { waiting: { count: 1, oldest: { kind: "threshold", id: "funds", agent: "worker", at: 5 } } }, liveRev: "revision", holds: [], held: false }],
      choices: [{ kind: "job", job: "garden", press: pressAt }], watermarks: [],
      waiting: { rev: "question-set", items: [{ kind: "threshold", job: "garden", at: 5, text: "More?",
        id: "funds", press: pressAt, questionRev: "amount", spent: 2, threshold: 3 }] },
    };
    await draw("jobs");
    expect(reads.at(-1)).toEndWith("/jobs/board");
    await press("Operators");
    await press("Run · job · garden");
    expect(root.textContent).not.toContain("0 calls");
    await press("Quick Steer");
    await type("Finish this");
    await press("Send");
    await flush();
    expect(posts[0]?.path).toEndWith("/jobs/garden/word");
    expect(posts[0]?.body).toMatchObject({ press: pressAt });
    await press("Waiting on You (1)");
    await press("Continue");
    expect(posts[1]?.path).toEndWith("/jobs/garden/answer");
    expect(posts[1]?.body).toMatchObject({ question: "funds", questionRev: "amount", press: pressAt });
  }));

for (const change of ["incarnation", "attempt"]) {
  test("same run, new " + change + " retires the editor until a fresh selection", () =>
    mounted(async ({ root, press, type, key, button, posts, reset }) => {
      await press("Singer");
      await press("Quick Steer");
      await type("First draft");
      const next = read();
      for (const item of [...next.choices ?? [], ...next.waiting?.items ?? []]) {
        if (change === "incarnation") item.press.sessionIncarnation = "next";
        else if (item.kind === "agent") item.press.attempt = "b".repeat(64);
      }
      await reset(next);
      expect(root.querySelectorAll(".rm-sheet")).toHaveLength(0);
      expect(button("Quick Steer").disabled).toBe(true);
      await key("p", button("Operators"));
      expect(posts).toHaveLength(0);
      await press("Singer");
      await press("Quick Steer");
      expect(root.querySelector("textarea")?.value).toBe("");
    }));
}

test("uncertified and inconsistent decisions never enable Quick Steer or an empty queue", () =>
  mounted(async ({ press, root, button, reset }) => {
    const missing = read();
    missing.runs[0].activity = undefined;
    missing.runs[0].asking = [];
    missing.waiting!.items = [];
    const short = read();
    short.runs[0].activity = { waiting: { count: 0 } };
    const wrong = read();
    wrong.runs[0].activity!.waiting!.oldest!.id = "another";
    for (const view of [missing, short, wrong, { ...read(), more: true }]) {
      await reset(view);
      await press("Waiting on You");
      expect(button("Quick Steer").disabled).toBe(true);
      expect(root.textContent).not.toContain("Waiting on You · 0");
      expect(root.querySelectorAll("textarea")).toHaveLength(0);
    }
  }));
