// Live §5.4. Mount the compact layout with the shared board and the existing
// simulated page. All work and people here are invented. Slots record the
// exact destinations crossing the boundary into the other views.
import { expect, test } from "bun:test";
import { render } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { act } from "preact/test-utils";
import type { BoardRead } from "../../src/shared/board";
import { applyBoard, EMPTY_LIVE } from "../../src/ui/live-model";
import { boardOf } from "../../src/ui/board/model";
import { Mobile, MobileStatus, type MobileProps, useMobileNavigation } from "../../src/ui/board/mobile/home";
import { mobileStyles } from "../../src/ui/board/mobile/styles";
import { openPage, PageEvent, type PageElement } from "./kept/dom";

const name = "Aster" + "🌙".repeat(400);
function read(size = 1): BoardRead {
  const path = { space: "room", branch: "oak", epoch: "winter", turn: "morning" };
  const key = { run: "dawn", generation: "one", scope: { user: "watcher", chat: "orchard", session: "brook", turn: path.turn } };
  const agent = { id: "player", definition: "singer", key: name, agentLane: "cast" };
  return {
    scope: path, epoch: path.epoch, asOf: "cut", waitingRev: "question-set",
    runs: [{ ...key, path, source: "live", state: "active", what: "turn", holds: [], liveRev: "revision",
      agents: [agent, { id: "echo", definition: "helper", parent: agent.id }],
      sessions: [{ agent: agent.id, key: name, agentLane: "cast", since: 1, stretch: "first", state: "working" }],
      asking: [{ agent, id: "ask", call: "say", at: 2, rev: "asked", size: 12 }] }],
    watermarks: [{ ...key, epoch: path.epoch, asOf: "cut", oldest: 1, high: size, through: size }],
    rows: Array.from({ length: size }, (_, i) => ({ ...key, seq: i + 1, at: i + 1, agent, kind: "call_failed", gist: "Small note" })),
    streamHeads: [], gaps: [], more: false,
  };
}

async function mounted(run: (fixture: ReturnType<typeof start>) => Promise<void>) {
  const page = openPage();
  const fixture = start();
  function start() {
    const root = page.document.body;
    const events: string[] = [];
    const draft = new Map<string, string>();
    let loaded = 0;
    function Pane() {
      const { pane, open } = useMobileNavigation();
      const [frozen, freeze] = useState(false);
      useLayoutEffect(() => { loaded++; return () => { loaded--; }; }, []);
      return <section><span>{pane} view</span>
        <button onClick={() => freeze(!frozen)}>{frozen ? "Catch up" : "Freeze"}</button>
        <button onClick={() => open(props.board.sessions[0].id)}>Speaker</button>
      </section>;
    }
    function Quick({ id }: { id: string }) {
      const nav = useMobileNavigation();
      return <><textarea value={draft.get(id) ?? ""} onInput={e => draft.set(id, e.currentTarget.value)}/>
        <button onClick={nav.waiting}>Open decisions</button></>;
    }
    const props: MobileProps = {
      board: boardOf(applyBoard(EMPTY_LIVE, read(), 300), false),
      stale: false, loading: false, more: true, streams: null, whole: null, failures: [], behind: 0,
      problem: null, rows: 4, lines: 7, refresh: () => events.push("refresh"), next: () => events.push("next"),
      focus: id => events.push("focus " + id), show: (p, t) => events.push(p + " " + (t?.id ?? "")),
      inspect: i => events.push("inspect " + i.id),
      shortcut: (k, t) => { events.push(k + " " + t?.id); return true; },
      column: c => <section>
        <span>{c.title} · {c.limit} · {c.lines} · {c.rows.length}</span>
        {c.rows.slice(0, c.limit).map(r => <button data-board-row={r.id} key={r.id}
          onClick={() => { c.pick(r.id); c.inspect(r); }}>Inspect {r.seq}</button>)}
      </section>,
      line: target => <Quick id={target?.id ?? ""}/>,
      waiting: board => <button onClick={() => events.push("answer " + board.heads[0]?.asking?.[0].call)}>Answer</button>,
      runControls: t => <button onClick={() => events.push(t.commands[0]?.press.generation)}>Hold</button>,
      sessionControls: t => <button onClick={() => events.push(t.id)}>Session controls</button>,
      laneControls: t => <button onClick={() => events.push(t.id)}>Lane controls</button>,
      commands: c => c.length ? <span>Receipt status</span> : null,
      panes: layout => <div data-layout={layout}><Pane/></div>,
    };
    const draw = (key = "grant") => act(() => render(
      <MobileStatus.Provider value={{ beat: "First beat", speakers: [{ name: "Singer", sessionId: props.board.sessions[0]?.id }],
        returnLive: () => events.push("live") }}>
        <Mobile key={key} {...props}/>
      </MobileStatus.Provider>, document.body));
    const button = (words: string) => {
      const found = root.querySelectorAll("button").find(b => b.textContent.trim() === words);
      if (!found) throw new Error(words + " missing from " + root.textContent);
      return found;
    };
    const press = (words: string) => act(() => { const b = button(words); b.focus(); b.click(); });
    const key = (key: string, el: PageElement = page.document.activeElement, extra = {}) =>
      act(() => { el.dispatchEvent(Object.assign(new PageEvent("keydown", { key }), extra)); });
    return { props, events, page, root, draw, press, key, button, loaded: () => loaded };
  }
  try {
    page.window.innerWidth = 280;
    page.window.innerHeight = 640;
    await fixture.draw();
    await run(fixture);
  } finally {
    await act(() => render(null, document.body));
    page.close();
    expect(page.listening()).toBe(0);
    expect(fixture.loaded()).toBe(0);
  }
}

test("compact theater keeps one pane, follows the selected beat and opens a speaker in one tap", () =>
  mounted(async ({ page, root, draw, press, loaded, events, props }) => {
    expect(root.textContent).toContain("campfire view");
    expect(root.querySelector('[data-layout="mobile"]')).toBeTruthy();
    expect(root.textContent).toContain("1 player question");
    expect(root.textContent).not.toContain(name);
    expect(root.textContent).not.toContain("�");
    expect(loaded()).toBe(1);
    await press("Tabletop");
    await press("Freeze");
    const body = root.querySelector(".rm-body")!;
    body.scrollTop = 180;
    props.board = boardOf(applyBoard(EMPTY_LIVE, read(250), 300), false);
    await draw();
    expect(root.textContent).toContain("Catch up");
    expect(root.descendants().length).toBeLessThan(100);
    expect(root.textContent).not.toContain("Small note");
    await press("Speaker");
    expect(loaded()).toBe(0);
    expect(root.textContent).toContain("failed call");
    await press("Session controls");
    expect(events.at(-1)).toBe(props.board.sessions[0].id);
    await press("helper");
    await press("Back");
    expect(events.at(-1)).toBe("focus " + props.board.sessions[0].id);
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
    expect(events.at(-1)).toBe("agent " + props.board.sessions[0].id);
    await press("Return live");
    expect(events.at(-1)).toBe("live");
    expect(root.textContent).toContain("tabletop view");
    expect(page.document.activeElement).toBe(body);
  }));

test("merged and filtered views keep row selection, active controls and keyboard back", () =>
  mounted(async ({ props, events, press, root, key, page }) => {
    await press("Operators");
    await press("Pin");
    expect(root.textContent).toContain("Pinned");
    await press("Lane · cast");
    await press("Lane controls");
    expect(events.at(-1)).toBe(props.board.lanes[0].id);
    await press("Activity");
    expect(root.textContent).toContain("cast · 4 · 7 · 1");
    await press("All");
    expect(root.textContent).toContain("Merged feed");
    await press("Inspect 1");
    expect(events.at(-1)).toBe("inspect " + props.board.rows[0].id);
    expect(root.textContent).toContain("Small note");
    await key("Escape");
    expect(page.document.activeElement.getAttribute("data-board-row")).toBe(props.board.rows[0].id);
    await press("Operators");
    await press("Run · turn · dawn");
    await press("Hold");
    expect(events.at(-1)).toBe("one");
    await key("p");
    expect(events.at(-1)).toBe("p " + props.board.heads[0].id);
    await key("a");
    await press("Answer");
    expect(events.at(-1)).toBe("answer say");
  }));

test("Quick Steer traps and returns focus, preserves drafts, respects IME and follows the viewport", () =>
  mounted(async ({ page, root, press, button, key, events, props }) => {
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
    await key("Tab", input, { shiftKey: true });
    expect(page.document.activeElement).toBe(button("Close Quick Steer"));
    await key("Tab");
    expect(page.document.activeElement).toBe(input);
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
    expect(events.at(-1)).toBe("/ " + props.board.sessions[0].id);
    expect(root.querySelector("textarea")?.value).toBe("Hold the note");
    await press("Open decisions");
    expect(root.querySelector("textarea")).toBeNull();
    expect(button("Answer")).toBeTruthy();
  }));

test("lost work never retargets a command, stale and refused reads have an explicit recovery path", () =>
  mounted(async ({ props, root, key, press, button, draw, events }) => {
    await press("Singer");
    await press("Quick Steer");
    props.board = boardOf(EMPTY_LIVE);
    await draw();
    expect(root.querySelector("textarea")).toBeNull();
    expect(root.textContent).toContain("Selection unavailable");
    expect(button("Quick Steer").disabled).toBe(true);
    const before = events.length;
    await key("p", root.querySelector(".rm-body")!);
    expect(events).toHaveLength(before);
    props.stale = true;
    props.problem = "Access refused";
    await draw("other");
    expect(root.textContent).toContain("Access refused");
    expect(root.textContent).not.toContain("Session controls");
    expect(root.textContent).not.toContain("First beat");
    expect(root.textContent).not.toContain("Singer");
    await press("Refresh");
    expect(events.at(-1)).toBe("refresh");
    props.stale = false;
    props.problem = null;
    await draw("other");
    await press("Outline & artifacts");
    await press("Artifact library");
    expect(root.textContent).toContain("library view");
  }));

test("filtered feed keeps its selected row on return and blocks steering on eviction", () =>
  mounted(async ({ props, press, draw, root, button, events, key }) => {
    await press("Operators");
    await press("Merged feed");
    await press("Filter by operator");
    await press("cast");
    expect(root.textContent).toContain("cast · 4 · 7 · 1");
    await press("Inspect 1");
    await press("Back");
    expect(events.at(-1)).toBe("focus " + props.board.rows[0].id);
    await press("Quick Steer");
    props.board = boardOf(applyBoard(EMPTY_LIVE, read(0), 300), false);
    await draw();
    expect(root.querySelector("textarea")).toBeNull();
    expect(button("Quick Steer").disabled).toBe(true);
    const before = events.length;
    await key("p", button("Operators"));
    expect(events.length).toBe(before);
    await press("Clear selection");
    expect(events.at(-1)).toBe("focus " + props.board.lanes[0].id);
    expect(button("Quick Steer").disabled).toBe(false);
    await press("All");
    expect(root.textContent).toContain("Merged feed");
  }));

test("keyboard viewport, measured drawer offsets and reflow preserve a scoped deep link", () =>
  mounted(async ({ props, page, draw, root, press, button }) => {
    const view = Object.assign(new EventTarget(), { height: 600, offsetTop: 0 });
    Object.assign(page.window, { visualViewport: view });
    props.focusId = props.board.sessions[0].id;
    await draw("deep");
    const mobile = root.querySelector(".rpe-mobile")!;
    mobile.getBoundingClientRect = () => ({ top: 48, left: 0, right: page.window.innerWidth,
      bottom: page.window.innerHeight, width: page.window.innerWidth, height: page.window.innerHeight - 48, x: 0, y: 48 });
    for (const width of [280, 390, 680, 1120, 280]) {
      page.window.innerWidth = width;
      page.window.hear(new PageEvent("resize"));
      expect(mobile.style.getPropertyValue("--rm-room")).toBe("552px");
      expect(button("Session controls")).toBeTruthy();
    }
    await press("Quick Steer");
    view.height = 256;
    view.offsetTop = 12;
    view.dispatchEvent(new Event("resize"));
    expect(mobile.style.getPropertyValue("--rm-room")).toBe("220px");
    props.stale = true;
    await draw("deep");
    expect(root.querySelector("textarea")).toBeNull();
    expect(root.textContent).not.toContain("Session controls");
    expect(button("Quick Steer").disabled).toBe(true);
    props.focusId = undefined;
    props.board = boardOf(EMPTY_LIVE);
    props.loading = true;
    await draw("new");
    expect(root.textContent).toContain("Reading…");
    view.height = 400;
    view.dispatchEvent(new Event("resize"));
    expect(mobile.style.getPropertyValue("--rm-room")).toBe("220px");
  }));

test("a small event budget keeps the operator page and focus through nested navigation", () =>
  mounted(async ({ props, page, root, press, key, draw, events }) => {
    props.rows = 1;
    props.line = undefined;
    props.sessionControls = undefined;
    await draw();
    await press("Operators");
    await press("Load more work");
    expect(events.at(-1)).toBe("next");
    await press("Next");
    await press("Next");
    await press("Pin");
    const person = root.querySelector(".rm-entry")!.querySelector("button")!;
    await act(() => person.click());
    expect(root.textContent).toContain("Controls unavailable");
    await press("Context & settings");
    await key("Escape");
    await key("Escape");
    expect(page.document.activeElement.getAttribute("data-operator")).toBe(props.board.sessions[0].id);
    expect(root.textContent).toContain("3–3 / 4");
    await key("Escape");
    expect(root.textContent).toContain("campfire view");
  }));
