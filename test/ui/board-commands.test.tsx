// Live §5.6. Exercise both layouts in the kept page with invented work,
// manual clocks and an in-memory road. No socket, account or model is used.
import { expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { BoardDecision, BoardRead, BoardRun } from "../../src/shared/board";
import { isRecord } from "../../src/shared/json";
import type { SteerReply } from "../../src/shared/steer";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { createClient, RpeError } from "../../src/ui/client";
import type { LiveUpdate } from "../../src/ui/roads";
import { createStore } from "../../src/ui/store";
import { createUiSettings } from "../../src/ui/ui-settings";
import { boardOf } from "../../src/ui/board/model";
import { applyBoard, EMPTY_LIVE } from "../../src/ui/live-model";
import { CommandLine, QuickSteer } from "../../src/ui/board/line";
import { Controls, CommandStatus } from "../../src/ui/board/controls";
import { Waiting } from "../../src/ui/board/waiting";
import { useSteering, type CommandSource, type Steering, type SteerCall } from "../../src/ui/board/steer";
import { handTimers } from "./kept/bed";
import { openPage, PageElement, PageEvent } from "./kept/dom";

const focus = { run: "r1", generation: "g1", key: "alder", agent: "speaker", lane: "stage" };
const press = { chat: "room", run: focus.run, generation: focus.generation, epoch: "e", rev: "v", turn: "turn", attempt: "first" };
const standing = { ...press, sessionIncarnation: "inc" };
const agentPress = { ...standing, attempt: "a".repeat(64) };
const agent = { id: focus.agent, key: focus.key, agentLane: focus.lane, definition: "author" };
const head: BoardRun = {
  run: focus.run, generation: focus.generation, scope: { user: "reader", session: "root", chat: "room", turn: "turn" },
  path: { branch: "main", space: "room", epoch: "e", turn: "turn", attempt: "first" },
  sessions: [{ key: "alder", agent: "speaker", state: "working", agentLane: "stage", stretch: "active", since: 1 }],
  liveRev: "v", agents: [agent], held: false, holds: [], source: "live", state: "active", what: "turn",
  asking: [{ id: "ask", call: "call", rev: "q", agent, at: 10, size: 4, preview: "Now?", attach: ["part"] }],
};
const stop = { lead: { run: "r1", turn: "turn" }, affected: ["alder", "helper"], survivors: ["worker"] };
const scope = { space: "room", branch: "main", epoch: "e" };
const grant = { user: "reader", chat: "room", access: "grant", signal: new AbortController().signal, scope };
const player: Extract<BoardDecision, { kind: "player" }> = { kind: "player", id: "ask", agent: "speaker", call: "call", at: 10, text: "Now?",
  attach: ["part"], press: { ...standing, rev: "q" } };
type Fixture = BoardRead & Pick<CommandSource, "grant" | "attachment"> & { chat: string | null; stale: boolean; refresh(): void };
const source: Fixture = {
  runs: [head], scope, chat: "room", access: "grant", grant, epoch: "e", asOf: "cut",
  rows: [], watermarks: [], gaps: [], more: false, streamHeads: [],
  waitingRev: "w", waiting: { rev: "w", items: [player] }, stale: false, refresh() {},
  choices: [
    { kind: "session", key: "alder", idle: false, lead: true, held: false, press: standing, stop },
    { kind: "lane", lane: "stage", press: standing, held: true, stop },
    { kind: "turn", press: standing, stop },
    { kind: "window", name: "room/two", press },
    { kind: "agent", agent: "speaker", press: agentPress, retry: "now", change: true,
      current: { connection: "port", model: "small" }, pending: { model: "large" }, applied: { effort: "high" } },
  ],
};
type Request = Parameters<SteerCall>;
function receipt(op: string, requested: SteerReply["receipt"]["requested"], state: SteerReply["receipt"]["state"], target: string, rev = "v"): SteerReply {
  return { receipt: { op, requested, state, generation: "g1", observed: rev,
    affected: ["speaker"], survivors: [], argsDigest: "digest", target } };
}
async function mount(compact = false, initial = source, answer?: SteerCall,
  road?: (method: string, path: string, body?: string) => unknown) {
  const page = openPage();
  const timers = handTimers();
  const calls: Request[] = [];
  const reads: string[] = [];
  let update: ((event: LiveUpdate) => void) | undefined;
  const client = createClient({
    canSwitch: false, timers, settings: createUiSettings(null), missing: createStore(null), close() {},
    connect: async () => ({
      state: { phase: "relay", why: "fixture" }, credential: { token: () => "", renew: async () => false },
      road: {
        kind: "relay", close() {}, onLive(listener) { update = listener; return () => { update = undefined; }; }, follow: async () => {}, unfollow: async () => {},
        async request(method, path, body) {
          reads.push(path);
          if (road) return { status: 200, text: JSON.stringify(road(method, path, body)) };
          const data = path.endsWith("/connections") ? { connections: [{ id: "port", name: "Port", model: "small" }] }
            : { connection: "port", models: [{ id: "small", name: "Small", efforts: ["high"], maxReply: 410, maxReplySource: "override" }] };
          return { status: 200, text: JSON.stringify(data) };
        },
      },
    }),
  });
  let exits = 0;
  const onExit = () => { exits++; };
  const app: UiApp = { shell: "web", timers, client, route: createStore<Route>({ page: "live" }), go() {},
    keptHost() { throw Error(); }, kept() { throw Error(); } };
  let steer!: Steering;
  const call: SteerCall = (...request) => {
    calls.push(request);
    if (answer) return answer(...request);
    return Promise.reject(new Error("Connection lost"));
  };
  let attached = true;
  function Live({ view }: { view: Fixture }) {
    const watch = { model: { ...EMPTY_LIVE, board: view }, access: view.access, current: () => attached,
      stale: view.stale, refresh: view.refresh, loading: false, problem: null };
    steer = useSteering({ watch, selection: { chat: view.chat }, grant: view.grant, attachment: view.attachment }, road ? undefined : call);
    const props = { steer, focus: view.chat === null ? { run: focus.run, generation: focus.generation } : focus, onExit };
    return <>
      {compact ? <QuickSteer {...props} onWaiting={() => steer.shortcut("a", focus)} /> : <>
        <CommandLine {...props} />
        <Controls {...props} kind="session" />
      </>}
      <Waiting steer={steer} compact={compact} onExit={onExit} />
      <CommandStatus steer={steer} />
    </>;
  }
  const root = document.createElement("div");
  if (!(root instanceof PageElement)) throw Error("Missing page");
  page.document.body.append(root);
  const draw = (view: Fixture) => act(() => {
    attached = true;
    render(<AppContext.Provider value={app}><Live view={view} /></AppContext.Provider>, root);
  });
  await draw(initial);
  function element(selector: string) {
    const el = root.querySelector(selector);
    if (!(el instanceof PageElement)) throw new Error("Missing " + selector);
    return el;
  }
  function button(label: string) {
    for (const el of Array.from(root.querySelectorAll("button"))) {
      if (el instanceof PageElement && (el.getAttribute("aria-label") === label || el.textContent === label)) return el;
    }
    throw Error("Missing button " + label);
  }
  const type = (value: string, selector = "textarea") => act(() => {
    const el = element(selector);
    el.value = value;
    el.dispatchEvent(new PageEvent("input"));
  });
  const key = (key: string, props = {}) => act(async () => {
    element("textarea").dispatchEvent(Object.assign(new PageEvent("keydown", { key }), props));
  });
  return { calls, reads, draw, page, timers, button, element, type, key, root,
    reset: () => act(() => { attached = false; update?.({ type: "reset" }); }), exits: () => exits, get steer() { return steer; },
    async close() {
      await act(() => { render(null, root); });
      client.close();
      page.close();
      expect(timers.waiting()).toBe(0);
    } };
}

test("desktop shortcuts, a direct phone press and slash commands bind the same session and reject double presses", async () => {
  for (const mode of ["keys", "direct", "line"]) {
    const ui = await mount(mode === "direct");
    try {
      if (mode === "line") {
        await ui.type("/pause @alder");
        await ui.key("Enter", { isComposing: true });
        await ui.key("Enter", { shiftKey: true });
        expect(ui.calls).toHaveLength(0);
        await ui.key("Enter");
      } else await act(() => {
        if (mode === "direct") ui.button("Pause @alder").click();
        else ui.steer.shortcut("p", focus);
        ui.steer.shortcut("p", focus);
      });
      expect(ui.calls).toHaveLength(1);
      expect(ui.calls[0]).toMatchObject(["POST /api/v1/chats/:chat/sessions/:session/pause", { chat: "room", session: "alder" },
        { singleAttempt: true, body: { press: { ...press, sessionIncarnation: "inc" } } }]);
    } finally { await ui.close(); }
  }
});

test("lead confirmation names the whole turn, survives no replacement and returns focus", async () => {
  const ui = await mount();
  try {
    const stopButton = ui.button("Stop @alder");
    stopButton.focus();
    await act(() => stopButton.click());
    expect(ui.root.textContent).toContain("entire turn turn");
    expect(ui.root.textContent).toContain("worker");
    await act(() => ui.button("Cancel").click());
    expect(ui.page.document.activeElement).toBe(stopButton);
    await act(() => { ui.steer.shortcut("s", focus); });
    const old = ui.button("Confirm Stop (y)");
    await ui.draw({ ...source, runs: [{ ...head, generation: "replacement" }] });
    await act(() => old.click());
    expect(ui.calls).toHaveLength(0);
    await ui.draw(source);
    await act(() => { ui.steer.shortcut("S", focus); });
    await act(() => { ui.element('[role="dialog"]').dispatchEvent(new PageEvent("keydown", { key: "y" })); });
    expect(ui.calls[0]).toMatchObject(["POST /api/v1/chats/:chat/lanes/:lane/stop", { chat: "room", lane: "stage" },
      { body: { press: { ...press, confirmTurn: "turn" } } }]);
  } finally { await ui.close(); }
});

test("pending to effective checks one scoped receipt, an uncertain response never retries a mutation", async () => {
  const ui = await mount(false, source, async (...req) => {
    if (req[0] === "GET /api/v1/live/receipts/:op") return receipt(req[1].op, "runOn", "effective", "speaker");
    return receipt(req[2].body.press.op, "runOn", "pending", "speaker");
  });
  try {
    await ui.type("/model @alder port large high");
    await ui.key("Enter");
    expect(ui.calls[0][2]).toMatchObject({ body: { connection: "port", model: "large", effort: "high", press: agentPress } });
    expect(ui.steer.entries.size).toBe(1);
    await ui.draw({ ...source, stale: true });
    await ui.draw(source);
    await act(async () => {});
    expect(ui.calls).toHaveLength(2);
    expect(ui.calls[1][0]).toBe("GET /api/v1/live/receipts/:op");
    if (!ui.steer.lastResult) throw Error();
    expect(ui.calls[1][1]).toEqual({ op: ui.steer.lastResult.pin.op });
    expect(ui.steer.lastResult?.result.receipt.state).toBe("effective");
    expect(ui.element("textarea").value).toBe("");
    await ui.type("/retry @alder");
    await ui.key("Enter");
    expect(ui.root.textContent).toContain("Uncertain");
    expect(ui.calls).toHaveLength(3);
  } finally { await ui.close(); }
});

test("an empty Go on answers only the observed player call and numbered text cannot change addressee", async () => {
  const opened: string[] = [];
  const ui = await mount(false, { ...source, attachment: (_, ref) => opened.push(ref) });
  try {
    await act(() => ui.button("part").click());
    expect(opened).toEqual(["part"]);
    await ui.type("/answer 1 Later");
    await ui.draw({ ...source, runs: [{ ...head, asking: head.asking?.map(q => ({ ...q, id: "other" })) }] });
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(0);
    await ui.draw(source);
    await act(() => ui.button("Go on").click());
    expect(ui.calls[0][2]).toMatchObject({ body: { question: "ask", call: "call", text: "", press: { ...press, rev: "q" } } });
  } finally { await ui.close(); }
});

test("address completion, manual timing, encoded windows and safe recall", async () => {
  const ui = await mount(false, source, async (...req) => {
    if ("body" in req[2]) return { ...receipt(req[2].body.press.op, "tell", "effective", "room/two"), became: "window" };
  });
  try {
    await ui.type("#room");
    Object.assign(ui.element("textarea"), { selectionStart: 5 });
    await ui.key("Tab");
    expect(ui.element("textarea").value).toBe("#room%2Ftwo ");
    await ui.type("#room%2Ftwo Hello");
    await ui.key("Enter");
    expect(ui.calls[0][2]).toMatchObject({ body: { press, text: "Hello", to: "#room%2Ftwo", urgent: true, wake: false } });
    await ui.key("ArrowUp");
    expect(ui.element("textarea").value).toBe("#room%2Ftwo Hello");
    await ui.type("@player Nope");
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(1);
  } finally { await ui.close(); }
});

test("the model editor uses actual connection limits and cancels on close", async () => {
  const ui = await mount(true);
  try {
    expect(ui.reads).toHaveLength(0);
    await act(async () => { ui.steer.shortcut("m", focus); });
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
    expect(ui.reads).toHaveLength(2);
    expect(ui.root.textContent).toContain("410 tokens · override");
    expect(ui.root.textContent).toContain("Supported by model");
    await ui.type("custom", 'input[aria-label="Model"]');
    await act(() => ui.button("Apply from next request").click());
    expect(ui.calls[0][2]).toMatchObject({ body: { press: agentPress, model: "custom" } });
  } finally { await ui.close(); }
});

test("access loss, timeout, no reissue on reconnect and navigation abort", async () => {
  const ui = await mount(false, source, async (...req) => {
    if (req[0] === "GET /api/v1/live/receipts/:op") throw new RpeError(403, "forbidden");
    return new Promise(() => {});
  });
  try {
    await act(() => { ui.steer.shortcut("p", focus); ui.timers.advance(ui.steer.timeout); });
    expect(ui.calls[0][2].signal.aborted).toBe(true);
    expect(ui.root.textContent).toContain("Timed out");
    await act(async () => { ui.steer.reconnect(); });
    expect(ui.steer.stale).toBe(true);
    expect(ui.calls).toHaveLength(2);
  } finally { await ui.close(); }
});

test("chatless job words, spending and helper permissions have disjoint targets", async () => {
  const job = { chat: null, run: "r1", generation: "g1", epoch: "e", rev: "job-rev", attempt: "first" };
  const view: Fixture = {
    ...source, chat: null, grant: { ...grant, chat: null }, runs: [{ ...head, scope: { user: "reader", session: "job-space" },
      path: { ...head.path, turn: undefined }, what: "job", agents: [{ id: "helper", definition: "scribe" }], asking: [] }],
    choices: [{ kind: "job", job: "r1", press: job, stop: { affected: ["r1"], survivors: [], lead: null } }],
    waiting: { rev: "w", items: [
      { kind: "threshold", press: job, at: 1, id: "budget", job: "r1", questionRev: "again",
        spent: 12, threshold: 10, text: "Continue?" },
      { kind: "approval", press: { ...job, rev: "a" }, at: 2, id: "permission", job: "r1",
        tool: "read", args: "piece", lane: "stage", call: "call", agent: "helper", text: "Allow?" },
    ] },
  };
  const ui = await mount(false, view, async (...req) => {
    if (req[0] === "POST /api/v1/jobs/:job/answer") return receipt(req[2].body.press.op, "answerJob", "effective", "r1", "job-rev");
  });
  try {
    await ui.type("/go");
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(0);
    await ui.type("18", "input");
    await act(async () => { ui.button("Continue").click(); });
    expect(ui.calls[0]).toMatchObject(["POST /api/v1/jobs/:job/answer", { job: "r1" },
      { body: { go: "on", question: "budget", questionRev: "again", askAt: 18, press: job } }]);
    expect(ui.calls[0][2]).not.toHaveProperty("body.press.turn");
    await ui.type("Later", "section textarea");
    await act(() => ui.button("Refuse").click());
    expect(ui.calls[1]).toMatchObject(["POST /api/v1/jobs/:job/questions/:question/answer", { job: "r1", question: "permission" },
      { body: { go: false, reason: "Later" } }]);
    await ui.type("Ready");
    await ui.key("Enter");
    expect(ui.calls[2]).toMatchObject(["POST /api/v1/jobs/:job/word", { job: "r1" }, { body: { text: "Ready", press: job } }]);
  } finally { await ui.close(); }
});

test("explicit run, expired and absent controls, keyboard effort and unmount", async () => {
  const ui = await mount(false, { ...source, choices: source.choices?.map(t => t.kind === "session" ? { ...t, expires: 5 } : t) },
    () => new Promise(() => {}));
  try {
    ui.timers.advance(6);
    await act(() => { ui.steer.shortcut("p", focus); });
    await ui.type("/pause @missing");
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(0);
    await ui.type("/pause");
    await ui.key("Enter");
    expect(ui.calls[0]).toMatchObject(["POST /api/v1/runs/:run/pause", { run: "r1" }, { body: { press } }]);
    await ui.type("/effort @alder high");
    await ui.key("Enter");
    expect(ui.calls[1][2]).toMatchObject({ body: { press: agentPress, effort: "high" } });
  } finally { await ui.close(); }
  expect(ui.calls.every(c => c[2].signal.aborted)).toBe(true);
});

test("explicit idle delivery requires a matching incarnation and wake never moves to another target", async () => {
  const idle = { chat: "room", generation: "g1", epoch: "e", rev: "v", sessionIncarnation: "idle" };
  const ui = await mount(true, { ...source, choices: [...source.choices ?? [],
    { kind: "session", key: "birch", press: idle, idle: true }] });
  try {
    await ui.type("@birch Next");
    await act(() => {
      const timing = ui.element('[aria-label="Timing"]');
      timing.value = "after";
      timing.dispatchEvent(new PageEvent("change"));
      const wake = ui.element("input");
      wake.checked = true;
      wake.dispatchEvent(new PageEvent("change"));
    });
    await ui.key("Enter");
    expect(ui.calls[0][2]).toMatchObject({ body: { to: "@birch", urgent: false, wake: true, press: idle } });
    expect(ui.calls[0][2]).not.toHaveProperty("body.press.run");
    expect(ui.calls[0][2]).not.toHaveProperty("body.press.turn");
    expect(ui.calls[0][2]).not.toHaveProperty("body.press.attempt");
    await ui.type("@alder Next");
    await ui.key("Enter");
    expect(ui.calls[1][2]).toMatchObject({ body: { to: "@alder", urgent: false, wake: false } });
  } finally { await ui.close(); }
});

test("a numbered decision stays frozen before typing words and while its receipt is missing", async () => {
  const ui = await mount(false, source, async (...req) => {
    if (req[0] === "GET /api/v1/live/receipts/:op") return receipt(req[1].op, "answer", "effective", "ask", "q");
    return receipt(req[2].body.press.op, "answer", "pending", "ask", "q");
  });
  try {
    await ui.type("/answer 1");
    const replacement = { ...source, waiting: { rev: "w", items: [{ ...player, call: "new" }] }, runs: [{ ...head, asking: head.asking?.map(q => ({ ...q, call: "new" })) }] };
    await ui.draw(replacement);
    await ui.type("/answer 1 Later");
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(0);
    await ui.draw(source);
    await act(async () => { ui.button("Go on").click(); });
    await ui.draw(replacement);
    expect(ui.root.textContent).toContain("Checking receipt");
    await act(async () => { ui.button("Check receipt").click(); });
    expect(ui.root.textContent).toContain("new");
    expect(ui.calls).toHaveLength(2);
  } finally { await ui.close(); }
});

test("an effective approval cannot be answered twice before refresh", async () => {
  const ui = await mount(true, { ...source, waiting: { rev: "w", items: [
    { kind: "approval", id: "grant", agent: "speaker", call: "a", tool: "read", lane: "stage", args: "part", at: 1, text: "Allow?", press: standing },
  ] } }, async (...req) => {
    if ("body" in req[2]) return { ...receipt(req[2].body.press.op, "approval", "effective", "grant"), answered: true };
  });
  try {
    const allow = ui.button("Allow");
    await act(async () => { allow.click(); });
    await act(() => allow.click());
    expect(ui.calls).toHaveLength(1);
    expect(ui.calls[0]).toMatchObject(["POST /api/v1/chats/:chat/approvals/:approval/answer", { chat: "room", approval: "grant" },
      { body: { go: true, press } }]);
    expect(ui.exits()).toBe(1);
  } finally { await ui.close(); }
});

test("a job tied to a turn still cancels only the job, and a missing lead impact cannot stop a turn", async () => {
  const ui = await mount(false, { ...source, runs: [{ ...head, what: "job" }], choices: [
    { kind: "job", job: "r1", press, stop: { affected: ["r1"], survivors: [], lead: null } },
    { kind: "session", idle: false, key: "alder", lead: true, press: { ...press, sessionIncarnation: "one" },
      stop: { ...stop, lead: null } },
  ] });
  try {
    await act(() => { ui.steer.shortcut("s", focus); });
    expect(ui.steer.panel).toBeUndefined();
    await ui.type("/stop");
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(0);
    await act(() => ui.button("Confirm Stop (y)").click());
    expect(ui.calls[0]).toMatchObject(["POST /api/v1/runs/:run/stop", { run: "r1" },
      { body: { press, kind: "job", job: "r1" } }]);
    expect(ui.calls[0][2]).not.toHaveProperty("body.press.confirmTurn");
  } finally { await ui.close(); }
});

test("talk and stretch Stop repeat their own observed session instead of using a turn control", async () => {
  for (const what of ["talk", "stretch"] as const) {
    const target = { ...press, turn: undefined, ...(what === "stretch" && { sessionIncarnation: "stretch-one" }) };
    const view: Fixture = { ...source,
      runs: [{ ...head, what, scope: { ...head.scope, turn: undefined }, path: { ...head.path, turn: undefined },
        sessions: [{ key: "alder", stretch: "one", agent: "speaker", state: "working", since: 1 }], asking: [] }],
      choices: [what === "talk" ? { kind: what, press: { ...target, rev: "talk-rev" }, stop: { affected: ["root"], survivors: [], lead: null } }
        : { kind: what, key: "alder", press: target, stop: { ...stop, lead: null } }],
    };
    const ui = await mount(false, view);
    try {
      await ui.type("/stop");
      await ui.key("Enter");
      await act(() => ui.button("Confirm Stop (y)").click());
      expect(ui.calls[0]).toMatchObject(["POST /api/v1/runs/:run/stop", { run: "r1" },
        { body: { kind: what, ...(what === "talk" ? { session: "root" } : { key: "alder" }) } }]);
      expect(ui.calls[0][2]).not.toHaveProperty("body.press.confirmTurn");
    } finally { await ui.close(); }
  }
});

test("agent-only completion, lane resume and missing active proof", async () => {
  const ui = await mount(false, { ...source, choices: source.choices?.filter(t => t.kind !== "session") });
  try {
    await ui.type("/retry @al");
    Object.assign(ui.element("textarea"), { selectionStart: 10 });
    await ui.key("Tab");
    await ui.key("Enter");
    expect(ui.calls[0]).toMatchObject(["POST /api/v1/runs/:run/agents/:agent/retry", { run: "r1", agent: "speaker" },
      { body: { press: agentPress } }]);
    await act(() => { ui.steer.shortcut("P", focus); });
    expect(ui.calls[1][0]).toBe("POST /api/v1/chats/:chat/lanes/:lane/resume");
    const inactive: BoardRun = { ...head, source: "history" };
    await ui.draw({ ...source, runs: [inactive] });
    await ui.type("/pause");
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(2);
    expect(ui.steer.menu.decisions).toHaveLength(0);
  } finally { await ui.close(); }
});

test("unrelated, incomplete and refused receipts cannot settle a message on send or lookup", async () => {
  let op = "";
  let reads = 0;
  let refreshed = 0;
  const ui = await mount(false, { ...source, refresh() { refreshed++; } }, async (...req) => {
    if (req[0] === "POST /api/v1/chats/:chat/say") {
      op = req[2].body.press.op;
      return receipt(op, "tell", "effective", "alder");
    }
    if (req[0] !== "GET /api/v1/live/receipts/:op") throw Error();
    const expected = receipt(op, "tell", "effective", "@alder");
    return [
      {}, { receipt: null },
      receipt(op, "tell", "effective", ""), receipt(op, "tell", "effective", "@alder", "new"),
      receipt(op, "tell", "refused", "@other"), receipt(op, "tell", "refused", "", "other"),
      receipt(op, "tell", "refused", "@alder", "other"),
      { receipt: { ...expected.receipt, generation: "next" } },
      receipt(op, "tell", "refused", ""),
    ][reads++];
  });
  try {
    await ui.type("Words");
    await ui.key("Enter");
    for (let n = 0; n < 9; n++) {
      expect(ui.steer.entries.size).toBe(1);
      expect(ui.steer.lastResult).toBeUndefined();
      expect(ui.element("textarea").value).toBe("Words");
      expect(refreshed).toBe(0);
      expect(ui.root.textContent).toContain("Uncertain");
      await act(async () => { ui.button("Check receipt").click(); });
    }
    expect(ui.steer.lastResult?.result.receipt.state).toBe("refused");
    expect(ui.element("textarea").value).toBe("Words");
    expect(ui.steer.entries.size).toBe(0);
    expect(refreshed).toBe(1);
    expect(ui.calls.slice(1).every(c => c[0] === "GET /api/v1/live/receipts/:op" && c[1].op === op)).toBe(true);
  } finally { await ui.close(); }
});

test("swapped operations cannot credit either pending draft after reconnect", async () => {
  const pending: SteerReply[] = [];
  const ui = await mount(false, source, async (...req) => {
    if (req[0] === "POST /api/v1/chats/:chat/say") {
      const value = receipt(req[2].body.press.op, "tell", "pending", req[2].body.to === "@alder" ? "@alder" : "room/two");
      pending.push(value);
      return value;
    }
    if (req[0] !== "GET /api/v1/live/receipts/:op") throw Error();
    const other = pending.find(p => p.receipt.op !== req[1].op);
    return { receipt: { ...other?.receipt, state: "effective" } };
  });
  try {
    await ui.type("First");
    await ui.key("Enter");
    await ui.type("#room%2Ftwo Second");
    await ui.key("Enter");
    expect(pending).toHaveLength(2);
    await ui.draw({ ...source, stale: true });
    await ui.draw(source);
    await act(async () => {});
    expect(ui.steer.entries.size).toBe(2);
    expect(ui.steer.lastResult).toBeUndefined();
    expect(ui.element("textarea").value).toBe("#room%2Ftwo Second");
    expect(ui.calls.map(c => c[0].split(" ")[0])).toEqual(["POST", "POST", "GET", "GET"]);
  } finally { await ui.close(); }
});

test("the real page client keeps the original target, revision, digest and operation across reconnect", async () => {
  const methods: string[] = [];
  let op = "";
  const ui = await mount(false, source, undefined, (method, path, body) => {
    methods.push(method);
    if (method === "POST") {
      const sent: unknown = JSON.parse(body ?? "{}");
      if (!isRecord(sent) || !isRecord(sent.press) || typeof sent.press.op !== "string") throw Error();
      op = sent.press.op;
      return receipt(op, "tell", "pending", "room/two");
    }
    const correct = receipt(op, "tell", "effective", "room/two");
    if (methods.length === 2) return receipt(op, "tell", "effective", "#room%2Ftwo");
    if (methods.length === 3) return receipt(op, "tell", "effective", "room/two", "replaced");
    if (methods.length === 4) return { receipt: { ...correct.receipt, argsDigest: "replaced" } };
    return correct;
  });
  const flush = () => act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
  try {
    await ui.type("#room%2Ftwo Message");
    await ui.key("Enter");
    await flush();
    expect(op).toBeTruthy();
    expect(ui.reads).toEqual(["/api/v1/chats/room/say"]);
    await ui.draw({ ...source, stale: true });
    await ui.draw({ ...source, choices: source.choices?.map(t => ({ ...t, press: { ...t.press, rev: "replaced" } })) });
    await flush();
    for (let n = 2; n <= 4; n++) {
      expect(ui.steer.entries.size).toBe(1);
      expect(ui.steer.lastResult).toBeUndefined();
      expect(ui.element("textarea").value).toBe("#room%2Ftwo Message");
      expect(ui.reads[n - 1]).toBe("/api/v1/live/receipts/" + op);
      await act(() => ui.button("Check receipt").click());
      await flush();
    }
    expect(ui.element("textarea").value).toBe("");
    expect(ui.steer.lastResult?.result.receipt.target).toBe("room/two");
    expect(methods).toEqual(["POST", "GET", "GET", "GET", "GET"]);
  } finally { await ui.close(); }
});

test("boardOf suppresses parked work, missing question cuts and stale or gapped commands", async () => {
  const page = { scope: head.path, epoch: "e", asOf: "one", waitingRev: "w", watermarks: [], runs: [head],
    rows: [], streamHeads: [], gaps: [], more: false };
  const active = boardOf({ ...EMPTY_LIVE, board: page }, false);
  const parked: BoardRun = { ...head, state: "parked" };
  const held = boardOf({ ...EMPTY_LIVE, board: { ...page, runs: [parked] } }, false);
  const ui = await mount(false, { ...source, runs: active.heads });
  try {
    expect(active.heads[0].active).toBe(true);
    expect(ui.steer.menu.decisions).toHaveLength(1);
    expect(ui.steer.menu.run(focus)?.press).toMatchObject(press);
    expect(held.heads[0].active).toBe(false);
    for (const heads of [held.heads, [parked], boardOf({ ...EMPTY_LIVE, board: page }, true).heads]) {
      await ui.draw({ ...source, runs: heads, stale: heads[0].state === "active" });
      await ui.type("/pause");
      await ui.key("Enter");
      expect(ui.steer.menu.decisions).toHaveLength(0);
      expect(ui.calls).toHaveLength(0);
    }
    await ui.draw({ ...source, waitingRev: null });
    expect(ui.steer.menu.decisions).toHaveLength(0);
    await ui.draw({ ...source, gaps: [{ reason: "stale" }] });
    expect(ui.steer.shortcut("s", focus)).toBe(false);
    expect(ui.calls).toHaveLength(0);
  } finally { await ui.close(); }
});

test("a press rechecks eligibility, replacement and ambiguous observations before the next paint", async () => {
  const view = structuredClone({ runs: [head], choices: source.choices });
  const ui = await mount(false, { ...source, ...view });
  try {
    const choice = view.choices?.find(t => t.kind === "agent");
    if (!choice) throw Error();
    delete choice.retry;
    await act(() => { ui.steer.shortcut("r", focus); });
    const key = view.choices?.find(t => t.kind === "session");
    if (!key) throw Error();
    await ui.type("Hello");
    key.press.rev = "different";
    await ui.key("Enter");
    expect(ui.element("textarea").value).toBe("Hello");
    await ui.draw({ ...source, choices: [...source.choices ?? [], key] });
    await act(() => { ui.steer.shortcut("p", focus); });
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(0);
    await ui.draw({ ...source, runs: [head, { ...head, scope: { ...head.scope, session: "other" } }] });
    expect(ui.steer.menu.run(focus)).toBeUndefined();
    expect(ui.steer.menu.decisions).toHaveLength(0);
  } finally { await ui.close(); }
});

test("standing lead Stop credits the confirmed turn only, and lane Stop still credits the lane", async () => {
  for (const key of ["s", "S"]) {
    const request = key === "s" ? "stopTurn" : "stopLane";
    const target = key === "s" ? "turn" : "stage";
    const ui = await mount(false, source, async (...req) => {
      if (req[0] === "GET /api/v1/live/receipts/:op") return receipt(req[1].op, request, "effective", target);
      return receipt(req[2].body.press.op, request, "effective", key === "s" ? "alder" : "turn");
    });
    try {
      await act(() => { ui.steer.shortcut(key, focus); });
      await act(async () => { ui.button("Confirm Stop (y)").click(); });
      expect(ui.steer.lastResult).toBeUndefined();
      expect(ui.steer.entries.size).toBe(1);
      await act(async () => { ui.button("Check receipt").click(); });
      expect(ui.steer.lastResult?.result.receipt.target).toBe(target);
    } finally { await ui.close(); }
  }
});

test("retry needs the enrolled attempt and never borrows the writer path", async () => {
  const ui = await mount();
  try {
    await ui.draw({ ...source, choices: source.choices?.map(t => t.kind === "agent" ? { ...t, press } : t) });
    expect(ui.steer.shortcut("r", focus)).toBe(false);
    await ui.type("/model @alder port");
    await ui.key("Enter");
    expect(ui.calls).toHaveLength(0);
    await ui.draw(source);
    await act(() => { ui.steer.shortcut("r", focus); });
    expect(ui.calls[0][2]).toMatchObject({ body: { press: agentPress } });
  } finally { await ui.close(); }
});

test("a helper approval refuses a job receipt and waits for its own original question", async () => {
  const approval = { ...press, rev: "approval-rev" };
  const ui = await mount(false, { ...source, runs: [{ ...head, what: "job", agents: [{ id: "helper", definition: "scribe" }] }],
    choices: [{ kind: "job", job: "r1", press }], waiting: { rev: "w", items: [
    { kind: "approval", id: "permission", agent: "helper", job: "r1", call: "a", tool: "read", lane: "stage",
      args: "part", at: 1, text: "Allow?", press: approval },
  ] } }, async (...req) => {
    if (req[0] === "GET /api/v1/live/receipts/:op") return receipt(req[1].op, "approval", "effective", "permission", "approval-rev");
    return receipt(req[2].body.press.op, "approval", "effective", "job", "approval-rev");
  });
  try {
    await ui.type("Later", "section textarea");
    await act(async () => { ui.button("Refuse").click(); });
    expect(ui.exits()).toBe(0);
    expect(ui.element("section textarea").value).toBe("Later");
    expect(ui.steer.lastResult).toBeUndefined();
    await act(async () => { ui.button("Check receipt").click(); });
    expect(ui.exits()).toBe(1);
    expect(ui.steer.drafts.size).toBe(0);
    expect(ui.calls).toHaveLength(2);
  } finally { await ui.close(); }
});

const talkHead: BoardRun = {
  ...head, what: "talk", scope: { ...head.scope, turn: undefined }, path: { ...head.path, turn: undefined },
  asking: [], sessions: [], agents: [{ id: "voice", definition: "reader" }],
};
const talkPress = { ...press, turn: undefined, rev: "thread-rev" };
const impact = { affected: ["root"], survivors: [], lead: null };
const parked: Fixture = {
  ...source, runs: [{ ...talkHead, state: "parked", agents: undefined, holds: undefined, held: undefined, liveRev: undefined }],
  choices: [{ kind: "talk", press: talkPress, stop: impact }], waiting: { rev: "w", items: [] },
};

test("an authenticated active or parked Talk stops only its original thread through the page client", async () => {
  for (const active of [false, true]) {
    const view = active ? { ...parked, runs: [talkHead] } : parked;
    const posts: unknown[] = [];
    let op = "";
    const ui = await mount(false, view, undefined, (method, _, body) => {
      if (method === "POST") {
        const data: unknown = JSON.parse(body ?? "{}");
        posts.push(data);
        if (!isRecord(data) || !isRecord(data.press) || typeof data.press.op !== "string") throw Error();
        op = data.press.op;
        return receipt(op, "stopTalk", "pending", "root", talkPress.rev);
      }
      return receipt(op, "stopTalk", "effective", "root", talkPress.rev);
    });
    try {
      expect(ui.steer.board.heads[0].active).toBe(active);
      expect(!!ui.steer.menu.run(focus)).toBe(active);
      await ui.type("/stop");
      await ui.key("Enter");
      expect(posts).toHaveLength(0);
      expect(ui.root.textContent).toContain("root");
      await act(async () => {
        ui.button("Confirm Stop (y)").click();
        await new Promise<void>(resolve => setImmediate(resolve));
      });
      expect(ui.steer.entries.size).toBe(1);
      expect(posts).toEqual([{ kind: "talk", session: "root", press: {
        op, run: "r1", chat: "room", epoch: "e", generation: "g1", rev: "thread-rev", attempt: "first",
      } }]);
      await ui.reset();
      expect(ui.steer.stale).toBe(true);
      expect(ui.steer.entries.size).toBe(1);
      expect(ui.reads).toHaveLength(1);
      await ui.draw({ ...view, asOf: "fresh", choices: [] });
      await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
      expect(ui.reads).toEqual(["/api/v1/runs/r1/stop", "/api/v1/live/receipts/" + op]);
      expect(ui.steer.lastResult?.result.receipt.target).toBe("root");
      expect(ui.steer.board.heads[0].active).toBe(active);
    } finally { await ui.close(); }
  }
});

test("parked work cannot take an active selector, wrong thread, expired or incomplete Stop", async () => {
  const ui = await mount(false, parked);
  try {
    const first = applyBoard(EMPTY_LIVE, { ...parked, more: true, next: "cursor" }, 5);
    const paged = applyBoard(first, parked, 5, "next");
    expect(paged.board?.choices).toEqual(parked.choices);
    await ui.draw({ ...parked, ...paged.board });
    expect(ui.steer.menu.stop(focus)).toMatchObject({ kind: "talk", session: "root" });
    expect(ui.steer.board.heads[0].active).toBeFalse();
    expect(() => applyBoard(first, { ...parked, runs: [talkHead] }, 5, "next")).toThrow("stale");
    const newer = { ...talkHead, generation: "next" };
    expect(() => applyBoard(first, { ...parked, runs: [newer] }, 5, "next")).toThrow("stale");
    const other = { ...parked.runs[0], scope: { ...talkHead.scope, session: "other" } };
    const lost: Fixture[] = [
      { ...parked, choices: undefined }, { ...parked, runs: [other] }, { ...parked, runs: [...parked.runs, other] },
      { ...parked, runs: [{ ...parked.runs[0], source: "history" }] },
      { ...parked, choices: [...parked.choices ?? [], ...parked.choices ?? []] },
      { ...parked, choices: [{ kind: "talk", press: talkPress, stop: impact, expires: 0 }] },
      { ...parked, choices: [{ kind: "talk", press: { ...talkPress, attempt: "later" }, stop: impact }] },
      { ...parked, choices: [{ kind: "talk", press: { ...talkPress, rev: "" }, stop: impact }] },
      { ...parked, choices: [{ kind: "talk", press: talkPress, stop: { ...impact, survivors: ["other"] } }] },
      { ...parked, choices: [{ kind: "talk", press: talkPress, stop: { ...impact, affected: ["other", "root"] } }] },
      { ...parked, choices: [{ kind: "talk", press: talkPress, stop }] },
    ];
    for (const view of lost) {
      await ui.draw(view);
      expect(ui.steer.menu.stop(focus)).toBeUndefined();
    }
    await ui.draw({ ...parked, runs: [{ ...talkHead, state: "parked" }], choices: [...parked.choices ?? [],
      { kind: "window", name: "other", press: talkPress }, { kind: "lane", lane: "stage", held: true, press: talkPress }] });
    expect(ui.steer.menu.choices.map(t => t.kind)).toEqual(["talk"]);
    expect(ui.steer.menu.run(focus)).toBeUndefined();
    expect(ui.steer.menu.decisions).toHaveLength(0);
    expect(ui.calls).toHaveLength(0);
  } finally { await ui.close(); }
});

test("one cut binds reader, access, assignment, branch, epoch and waiting revision", async () => {
  const ui = await mount();
  try {
    const bad: Fixture[] = [
      { ...source, grant: null }, { ...source, access: undefined }, { ...source, access: "other" },
      { ...source, grant: { ...grant, user: "other" } }, { ...source, grant: { ...grant, chat: "other" } },
      { ...source, scope: { ...scope, scene: "elsewhere" } }, { ...source, epoch: "previous" },
      { ...source, asOf: "" }, { ...source, waiting: undefined }, { ...source, waitingRev: "later" },
      { ...source, runs: [{ ...head, path: { ...head.path, branch: "side" } }] },
      { ...source, runs: [{ ...head, path: { ...head.path, attempt: undefined } }] },
      { ...source, runs: [{ ...head, scope: { ...head.scope, user: "other" } }] },
      { ...source, stale: true }, { ...source, gaps: [{ reason: "unknown" }] },
    ];
    for (const view of bad) {
      await ui.draw(view);
      expect(ui.steer.menu.choices).toHaveLength(0);
      expect(ui.steer.menu.decisions).toHaveLength(0);
      expect(ui.steer.menu.run(focus)).toBeUndefined();
      await act(() => { ui.steer.shortcut("p", focus); });
    }
    await ui.draw({ ...source, choices: undefined, waiting: { rev: "w", items: [] } });
    expect(ui.steer.menu.run(focus)).toBeUndefined();
    expect(ui.steer.menu.decisions).toHaveLength(0);
    expect(ui.calls).toHaveLength(0);
  } finally { await ui.close(); }
});

test("only the approved waiting text, call, incarnation and attachment set can be answered", async () => {
  const opened: string[] = [];
  const from = { ...source, attachment: (_: unknown, ref: string) => opened.push(ref) };
  const ui = await mount(false, from);
  try {
    const partial = { ...head, asking: head.asking?.map(q => ({ ...q, preview: "No" })) };
    for (const items of [[], [player, { ...player, call: "other" }], [{ ...player, attach: undefined }],
      [{ ...player, attach: ["foreign"] }], [{ ...player, text: "Ask?" }], [{ ...player, call: "other" }],
      [{ ...player, press: { ...player.press, rev: "other" } }], [{ ...player, press: { ...player.press, sessionIncarnation: "old" } }],
      [{ ...player, press: { ...player.press, attempt: agentPress.attempt } }], [{ ...player, expires: 0 }]]) {
      await ui.draw({ ...from, runs: [partial], waiting: { rev: "w", items } });
      expect(ui.steer.menu.decisions).toHaveLength(0);
    }
    await ui.draw({ ...from, runs: [{ ...head, asking: head.asking?.map(q => ({ ...q, attach: undefined })) }] });
    expect(ui.steer.menu.decisions).toHaveLength(0);
    await ui.draw({ ...from, runs: [partial] });
    expect(ui.root.textContent).toContain("Now?");
    await act(() => ui.button("part").click());
    expect(opened).toEqual(["part"]);
    await ui.type("Later", "section textarea");
    await act(() => ui.button("Answer").click());
    expect(ui.calls[0][2]).toMatchObject({ body: { press: player.press, call: "call", question: "ask", text: "Later" } });
  } finally { await ui.close(); }
});

test("real grant loss cancels requests and clears drafts and operations even with a reused reader name", async () => {
  for (const change of ["abort", "expiry", "replace"]) {
    const life = new AbortController();
    const view = { ...source, grant: { ...grant, signal: life.signal, expires: 12 } };
    const ui = await mount(false, view, () => new Promise(() => {}));
    try {
      await ui.type("Stay");
      await ui.key("Enter");
      const prior = ui.steer;
      expect(prior.entries.size).toBe(1);
      expect(prior.drafts.size).toBe(1);
      if (change === "replace") await ui.draw(source);
      else await act(() => { if (change === "abort") life.abort(); else ui.timers.advance(12); });
      expect(prior.stale).toBe(true);
      expect(prior.entries.size).toBe(0);
      expect(prior.drafts.size).toBe(0);
      expect(ui.calls[0][2].signal.aborted).toBe(true);
      expect(ui.element("textarea").value).toBe("");
      expect(ui.calls).toHaveLength(1);
    } finally { await ui.close(); }
  }
});

test("a lead Stop requires the endorsed turn revision, incarnation and complete affected and surviving sets", async () => {
  const ui = await mount();
  const choices = source.choices ?? [];
  try {
    for (const change of [
      { press: { ...standing, rev: "different" }, stop },
      { press: { ...standing, sessionIncarnation: "different" }, stop },
      { press: standing, stop: { ...stop, survivors: [] } },
      { press: standing, stop: { ...stop, affected: ["alder", "worker"] } },
      { press: standing, stop: { ...stop, lead: null } },
    ]) {
      await ui.draw({ ...source, choices: choices.map(t => t.kind === "session" ? { ...t, ...change } : t) });
      await act(() => { ui.steer.shortcut("s", focus); });
      expect(ui.steer.panel).toBeUndefined();
      expect(ui.calls).toHaveLength(0);
    }
    await ui.draw(source);
    await act(() => { ui.steer.shortcut("s", focus); });
    expect(ui.root.textContent).toContain("alder, helper");
    expect(ui.root.textContent).toContain("worker");
    expect(ui.calls).toHaveLength(0);
    await act(() => ui.button("Confirm Stop (y)").click());
    expect(ui.calls[0][2]).toMatchObject({ singleAttempt: true, body: { press: { ...standing, confirmTurn: "turn" } } });
  } finally { await ui.close(); }
});

test("the stream call and numeric attempt never substitute for the assignment or enrolled member attempt", async () => {
  const stream = { scope: head.scope, run: head.run, generation: head.generation, agent: "speaker", call: 3, attempt: 2 };
  const ui = await mount();
  try {
    for (const wrong of [
      { ...agentPress, attempt: String(stream.call) }, { ...agentPress, attempt: String(stream.attempt) },
      { ...agentPress, attempt: undefined }, { ...agentPress, sessionIncarnation: undefined },
      { ...agentPress, sessionIncarnation: "replaced" },
    ]) {
      await ui.draw({ ...source, streamHeads: [stream], choices: source.choices?.map(t =>
        t.kind === "agent" ? { ...t, press: wrong } : t) });
      expect(ui.steer.shortcut("r", focus)).toBe(false);
    }
    await ui.draw({ ...source, streamHeads: [stream] });
    await act(() => { ui.steer.shortcut("r", focus); });
    expect(ui.calls).toHaveLength(1);
    expect(ui.calls[0][2]).toMatchObject({ body: { press: agentPress } });
  } finally { await ui.close(); }
});
