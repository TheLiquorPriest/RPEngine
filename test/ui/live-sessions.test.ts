// The Live page by session and lane, on an invented recorded turn: the Author (the turn's lead) wakes a character's standing session
// with a say, the character's stretch hears it, starts a helper and writes a part of the turn's reply window; the owner says something
// to the character while it works, and between turns into a campfire window. Every record is somewhere on the page, in plain words,
// each agent under its session and each session under its lane; and a streamed piece redraws only what it touched, however many
// sessions and stretches the run holds.

import { describe, expect, test } from "bun:test";
import { h, options, render } from "preact";
import { act } from "preact/test-utils";
import type { PaneDefinition, PaneRevision } from "../../src/shared/panes";
import { Library, type LibraryCall, type LibraryProps } from "../../src/ui/board/panes/library";
import { libraryStyles } from "../../src/ui/board/panes/library-styles";
import { pathOf, RpeError } from "../../src/ui/client";
import type { AgentRef, TraceEvent, TraceRecord } from "../../src/shared/api";
import { applyDelta, applyRecord, EMPTY_LIVE, lanesOf, type LiveModel, type RunNode, runOf, sessionsSeen, windowsSeen } from "../../src/ui/live-model";
import { LiveView } from "../../src/ui/pages/live";
import { LastStretch } from "../../src/ui/pages/live/sessions";
import { AgentTree } from "../../src/ui/trace-view";
import { askingClient, settle } from "./asking";
import { openPage, type PageElement, PageEvent } from "./kept/dom";
import { expand, textOf } from "./vnodes";

const RUN = "run-7";
const TURN = "t-40";
const scope = { user: "u1", chat: "c1", session: "sess-scene", turn: TURN };
const AUTHOR: AgentRef = { id: "a1", definition: "author", key: "author", tier: "top" };
const CHARACTER = (n: number): AgentRef => ({ id: `character-c-${n}`, definition: "character", key: `character:c-${n}`, plays: `c-${n}`, agentLane: "cast", tier: "cast" });
const HELPER: AgentRef = { id: "scout-1", definition: "scout", parent: "character-c-1" };
const usage = { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 20 };

/** The records of a turn in order, numbered from 1 under one run: `of` the agent each is about (none: the host's word). */
function recorded(events: readonly { of?: AgentRef; event: TraceEvent; parent?: string }[], run = RUN, at = 1_000): TraceRecord[] {
  return events.map(({ of, event, parent }, i) => ({ seq: i + 1, run, at: at + i * 10, scope, ...(of === undefined ? {} : { agent: of }), ...(parent === undefined ? {} : { parent: { agent: "character-c-1", run, call: parent } }), event }));
}

/** A model call of an agent, asked and answered. */
const call = (of: AgentRef, n: number, text: string): { of: AgentRef; event: TraceEvent }[] => [
  { of, event: { kind: "call_started", call: n, connection: "Deepseek", model: "deepseek-v4-flash", messages: 4, tools: 6 } },
  { of, event: { kind: "call_ended", call: n, model: "deepseek-v4-flash", text, toolCalls: [], stop: "stop", usage, ms: 900 } },
];

/** A character's stretch: it begins, hears, and makes `calls` calls. */
const stretch = (n: number, calls: number, base?: string): { of: AgentRef; event: TraceEvent }[] => {
  const of = CHARACTER(n);
  return [
    { of, event: { kind: "agent_started", definition: "character", connection: "Deepseek", model: "deepseek-v4-flash", session: `sess-c-${n}`, given: [] } },
    { of, event: { kind: "stretch_began", stretch: { id: `st-${n}`, key: of.key as string, turn: TURN, cause: { run: RUN, turn: TURN }, ...(base === undefined ? {} : { base }), took: { words: 1, payloads: 0 } } } },
    { of, event: { kind: "heard", item: `i-${n}`, from: "author", text: "**The lamp** goes out.", wake: true, urgent: false, taken: "start" } },
    ...Array.from({ length: calls }, (_, i) => call(of, i + 1, `*She waits* (${i + 1}).`)).flat(),
  ];
};

const C1 = CHARACTER(1);
const TURN_RECORDS = recorded([
  { of: AUTHOR, event: { kind: "run_started", run: "turn", turn: "new", lead: "author" } },
  { of: AUTHOR, event: { kind: "agent_started", definition: "author", connection: "Deepseek", model: "deepseek-v4-flash", session: "sess-scene", given: [] } },
  ...call(AUTHOR, 1, "I wake her."),
  { of: AUTHOR, event: { kind: "tool_started", callId: "say-1", tool: "say", args: { to: "@character:c-1" } } },
  { of: AUTHOR, event: { kind: "spoke", to: "character:c-1", text: "The lamp goes out.", wait: false, wake: true, urgent: false, callId: "say-1" } },
  { of: AUTHOR, event: { kind: "window_changed", window: "reply", life: "turn", op: "members", members: { added: [{ who: "@character:c-1", as: "writer" }] } } },
  ...stretch(1, 1, "st-0"),
  { event: { kind: "spoke", to: "character:c-1", text: "Keep it short.", wait: false, wake: true, urgent: true, from: "owner" } },
  { of: C1, event: { kind: "heard", item: "i-owner", from: "owner", text: "Keep it short.", wake: true, urgent: true, taken: "request" } },
  { of: C1, event: { kind: "tool_started", callId: "task-1", tool: "task", args: { brief: "look outside" } } },
  { of: HELPER, event: { kind: "agent_started", definition: "scout", connection: "Deepseek", model: "deepseek-v4-flash", session: "sess-scout", given: [] }, parent: "task-1" },
  { of: HELPER, event: { kind: "agent_ended", status: "done", usage }, parent: "task-1" },
  { of: C1, event: { kind: "window_changed", window: "reply", life: "turn", op: "wrote", part: "scene", version: 2, length: 120 } },
  { of: AUTHOR, event: { kind: "window_changed", window: "reply", life: "turn", op: "amended", part: "scene", version: 3, reason: "the lamp was already out" } },
  { of: C1, event: { kind: "agent_ended", status: "done", usage } },
]);
/** The owner's words into a window between turns: a run of the host's word of its own, numbered from 1. */
const BETWEEN = recorded(
  [
    { event: { kind: "spoke", to: "campfire", window: true, text: "Tell me what you saw.", wait: false, wake: false, urgent: false, from: "owner" } },
    { event: { kind: "window_changed", window: "campfire", life: "chat", op: "said", length: 21, by: "owner" } },
  ],
  "host-9",
  5_000,
);

const fold = (records: readonly TraceRecord[], from: LiveModel = EMPTY_LIVE): LiveModel => records.reduce(applyRecord, from);

describe("a turn's agents by session and lane", () => {
  const model = fold([...TURN_RECORDS, ...BETWEEN]);
  const run = runOf(model, RUN) as RunNode;

  test("nothing the trace holds is dropped: the owner's words in the run go on to the records after them, and his words between turns stand beside the runs", () => {
    expect(run.seq).toBe(TURN_RECORDS.length);
    expect(run.waiting).toEqual([]);
    expect(run.told.map((note) => note.record.seq)).toEqual([TURN_RECORDS.findIndex((r) => r.agent === undefined) + 1]);
    expect(model.runs.map((r) => r.run)).toEqual([RUN]);
    expect(model.outside.map((o) => [o.run, o.notes.map((n) => n.record.event.kind)])).toEqual([["host-9", ["spoke", "window_changed"]]]);
    expect(fold(BETWEEN, model)).toBe(model);
  });

  test("each agent works for its session, a helper for the session of the agent that started it, and the lane its own agent names holds it", () => {
    expect([...run.sessions.keys()]).toEqual(["author", "character:c-1"]);
    const character = run.sessions.get("character:c-1");
    expect(character?.lane).toBe("cast");
    expect(character?.tier).toBe("cast");
    expect(character?.roots).toEqual(["character-c-1"]);
    expect(run.agents.get("scout-1")?.session).toBe("character:c-1");
    expect(character?.stretches.map((s) => [s.stretch.id, s.stretch.base])).toEqual([["st-1", "st-0"]]);
    expect(character?.told.map((note) => note.record.event.kind)).toEqual(["spoke"]);
    expect(lanesOf(run).map((lane) => [lane.lane, lane.items.map((item) => ("session" in item ? item.session.key : item.agent.ref.id))])).toEqual([
      [null, ["author"]],
      ["cast", ["character:c-1"]],
    ]);
    expect(sessionsSeen(model.runs).get("character:c-1")?.stretches.map((s) => s.shown.stretch.id)).toEqual(["st-1"]);
    expect([...windowsSeen(model.runs, model.outside).keys()]).toEqual(["reply", "campfire"]);
  });

  test("drawn: the lanes, the session with its stretch and its helper, and who said, heard and changed what, in plain words", () => {
    const page = openPage();
    try {
      const root = page.document.createElement("div") as PageElement;
      render(h(AgentTree, { run, now: 2_000 }), root as unknown as HTMLElement);
      const text = root.textContent ?? "";
      expect(text).toContain("Lane: cast");
      // The agents of no lane (the Author's own among them) stand under the words given for them.
      expect(text).toContain("The Author and its staff");
      expect(text).not.toContain("No lane");
      expect(text).toContain("the run's lead");
      expect(text).toContain("Stretch st-1, for turn t-40, under turn t-40 (going on from stretch st-0); it took 1 message that woke it and 0 payloads");
      expect(text).toContain("author said to character:c-1, waking it, and went on without waiting");
      expect(text).toContain("You said to character:c-1, waking it, urgent: before it at its next request, and went on without waiting");
      expect(text).toContain("character:c-1 heard words from author, as its stretch began");
      expect(text).toContain("character:c-1 heard your words, at its next request (urgent)");
      expect(text).toContain("author changed the members of the turn's window reply; joined: @character:c-1 as writer");
      expect(text).toContain("character:c-1 wrote in the turn's window reply, part “scene”, version 2, 120 characters");
      expect(text).toContain("author amended the turn's window reply, part “scene”, version 3; the reason given: “the lamp was already out”");
      expect(root.querySelector('[data-session="character:c-1"]')?.querySelector('[data-agent="scout-1"]')).not.toBeNull();
    } finally {
      page.close();
    }
  });

  test("the page shows the owner's words between turns, outside any agent's work, and the window they were said into", () => {
    const tree = expand(h(LiveView, { chat: "c1", runs: model.runs, letGo: [], behind: 0, loading: false, problem: null, now: 6_000, stops: [], onStop: () => undefined, onOpenTurn: () => undefined, outside: model.outside }));
    const text = textOf(tree);
    expect(text).toContain("Outside any agent's work");
    expect(text).toContain("You said into the window campfire, for its members to take, waking none, and went on without waiting");
    expect(text).toContain("You spoke into the chat's window campfire, 21 characters");
  });
});

describe("a redraw of a run of several sessions", () => {
  /** A turn whose lead woke `sessions` characters, each a stretch of `calls` calls, the first's last call still streaming. */
  function turnOf(sessions: number, calls: number): RunNode {
    const records = recorded([
      { of: AUTHOR, event: { kind: "run_started", run: "turn", turn: "new", lead: "author" } },
      ...call(AUTHOR, 1, "I wake them all."),
      ...Array.from({ length: sessions }, (_, n) => stretch(sessions - n, calls)).flat(),
      { of: C1, event: { kind: "call_started", call: calls + 1, connection: "Deepseek", model: "deepseek-v4-flash", messages: 4, tools: 6 } },
    ]);
    return runOf(fold(records), RUN) as RunNode;
  }

  /** The page elements a redraw of the tree diffs after one streamed piece of the first character's call, and the Markdown it reads again. */
  function redraw(sessions: number): { elements: number; markdown: number } {
    const before = turnOf(sessions, 6);
    const after = runOf(applyDelta({ ...EMPTY_LIVE, runs: [before] }, { run: RUN, agent: "character-c-1", call: 7, text: "She lifts", at: 2_000 }), RUN) as RunNode;
    const page = openPage();
    const diffed = options.diffed;
    let elements = 0;
    let markdown = 0;
    options.diffed = (vnode) => {
      if (typeof vnode.type === "string") elements++;
      const { class: drawn } = vnode.props as { class?: unknown };
      if (vnode.type === "div" && typeof drawn === "string" && drawn.startsWith("lre-md")) markdown++;
      diffed?.(vnode);
    };
    try {
      const root = page.document.createElement("div") as unknown as HTMLElement;
      render(h(AgentTree, { run: before, now: 2_000 }), root);
      elements = 0;
      markdown = 0;
      render(h(AgentTree, { run: after, now: 2_000 }), root);
      expect(root.textContent).toContain("She lifts");
      return { elements, markdown };
    } finally {
      options.diffed = diffed;
      page.close();
    }
  }

  test("costs the session it streams in, not the other sessions, stretches and steps already drawn, and reads no Markdown again", () => {
    const few = redraw(2);
    const many = redraw(9);
    expect(few.markdown).toBe(0);
    expect(many.markdown).toBe(0);
    expect(many.elements).toBe(few.elements);
  });
});

describe("a standing session's last stretch", () => {
  const last = { stretch: "st-3", turn: TURN, status: "done" as const, began: 1_000, ended: 2_000, usage, words: "She waits." };

  test("that failed says so where its status is shown and gives its cause whole, as the harness recorded it; one that did not fail shows no cause", () => {
    const cause = "the model call failed after 3 tries: 503 Service Unavailable (upstream overloaded)";
    const failed = textOf(expand(h(LastStretch, { last: { ...last, status: "failed", error: cause } })));
    expect(failed).toContain(`Its last stretch that ended: st-3, under turn ${TURN}: failed.`);
    expect(failed).toContain(`That stretch failed. Its cause, as it was recorded:${cause}`);
    const done = textOf(expand(h(LastStretch, { last })));
    expect(done).toContain(`Its last stretch that ended: st-3, under turn ${TURN}: done.`);
    expect(done).not.toContain("Its cause");
  });
});

describe("the shared work inspector", () => {
  const path = { space: "studio", branch: "a", epoch: "e" };
  const location = { ...path, session: scope.session, generation: "g" };
  const position = { scope: path, generation: "g" };
  const page = { ...position, asOf: "cut", oldest: null, high: null, through: null, more: false, gaps: [], items: [] };
  const source = { space: path.space, kind: "workflow", id: "survey", rev: "w1", digest: "f" };
  const ref = { ...source, kind: "definition", id: "tides", rev: "d1" };
  const head: PaneRevision = { artifact: "coast", rev: "r2", parent: "r1", definition: ref, author: "maker",
    at: 1, aclRev: "a1", parts: [], contentDigest: "hash", origin: null, state: "draft" };

  function mount(changes: Partial<LibraryProps>) {
    const dom = openPage();
    const root = document.createElement("div");
    document.body.append(root);
    const host = dom.document.body;
    const { client, asked } = askingClient();
    const sent: { signal?: AbortSignal; singleAttempt?: boolean }[] = [];
    const call: LibraryCall = (key, params, opts) => {
      sent.push({ signal: opts?.signal, singleAttempt: opts?.singleAttempt });
      return client.call(key, params, opts);
    };
    const props: LibraryProps = { call, location, layout: "wide", access: "reader", stale: false, ...changes };
    const draw = (next: Partial<LibraryProps>) => act(() => render(h(Library, { ...props, ...next }), root));
    const button = (title: string) => host.querySelectorAll("button").find(b => b.textContent === title);
    const click = (title: string) => act(() => {
      const b = button(title);
      if (!b) throw new Error("Button unavailable: " + title);
      b.click();
    });
    const type = (tag: string, value: string) => act(() => {
      const el = host.querySelector(tag)!;
      el.value = value;
      el.dispatchEvent(new PageEvent("input"));
    });
    const last = () => asked[asked.length - 1];
    const answer = (value: unknown) => act(async () => { last().answer(value); await settle(); });
    function close() {
      render(null, root);
      const remaining = dom.listening();
      dom.close();
      expect(remaining).toBe(0);
      expect(sent.every(s => s.signal?.aborted)).toBe(true);
    }
    return { dom, host, asked, sent, draw, click, button, type, last, answer, close };
  }

  test("sticky nested window, split to compact, Escape restores focus, pinned UTF-16 continuation and loss", async () => {
    const name = "chart/north #2";
    const at = { ...location, chat: scope.chat, turn: TURN };
    const cut = { ...page, scope: { ...path, turn: TURN }, name, revision: "cut", life: "chat" };
    const m = mount({ pane: "window", location: at, windows: ["root", name] });
    try {
      await m.draw({});
      const old = m.last();
      await m.click(name);
      expect(m.sent[0].signal?.aborted).toBe(true);
      expect(pathOf("/api/v1/chats/:chat/windows/:window", m.last().params)).toEndWith("/chart%2Fnorth%20%232");
      await m.draw({ layout: "split", windows: ["arrival", name] });
      expect(m.asked).toHaveLength(2);
      old.answer({ ...cut, name: "root" });
      await m.answer({ scope: cut.scope, generation: "g", name, revision: "cut", life: "chat" });
      expect(m.last().query).toMatchObject({ section: "parts", revision: "cut", turn: TURN });
      await m.click("Pin revision");
      await m.draw({ layout: "mobile", invalidation: 2 });
      expect(m.host.querySelector("dialog")?.getAttribute("data-layout")).toBe("mobile");
      await m.click("Full screen");
      const control = m.button("Restore panel")!;
      expect(m.dom.document.activeElement).toBe(control);
      await act(() => void control.dispatchEvent(new PageEvent("keydown", { key: "Escape" })));
      expect(m.dom.document.activeElement).toBe(m.button("Full screen")!);
      expect(libraryStyles).toContain("var(--lre-tap-lg)");
      expect(libraryStyles).toContain("overflow-wrap:anywhere");
      const detail = { ...ref, kind: "window-part", id: "detail", part: "key", rev: "version" };
      await m.answer({ ...cut, items: [{ section: "parts", name: "key", order: 1, version: 8, detail }] });
      await m.click("1 · key · v8");
      expect(m.last().query).toMatchObject({ id: detail.id, rev: "version", revision: "cut", from: 0 });
      await m.answer({ ...cut, revision: "version", field: "text", from: 0, to: 2, total: 6, text: "🌊", next: 2, cursor: "c", missing: [] });
      await m.click("Continue reading");
      expect(m.last().query).toMatchObject({ from: 2, cursor: "c" });
      await m.answer({ ...cut, revision: "version", field: "text", from: 2, to: 6, total: 6, missing: [{ from: 2, to: 6 }] });
      expect(m.host.textContent).toContain("Missing spans");
      await m.click("Members");
      await act(async () => { m.last().fail(new RpeError(403, "refused")); await settle(); });
      expect(m.host.textContent).toContain("Access refused");
      expect(m.host.textContent).not.toContain(name);
      await m.draw({ access: null });
      expect(m.host.querySelector("dialog")).toBeNull();
    } finally { m.close(); }
  });

  test("a frozen window opens only its original cut, a private or missing page clears the selection", async () => {
    const name = "older/record";
    const m = mount({ pane: "window", frozen: true, location: { ...location, chat: scope.chat }, selection: { name, revision: "cut" } });
    try {
      await m.draw({});
      expect(m.last().query).toMatchObject({ revision: "cut", section: "parts" });
      await m.click("History");
      await m.answer({ ...page, name, revision: "cut", items: [
        { section: "history", part: "sheet", version: 2, by: "clerk", at: 10, turn: TURN, reasonRef: source,
          detail: { ...ref, kind: "window-part", id: "archive", part: "sheet" } },
      ] });
      expect(m.host.textContent).toContain("clerk");
      await m.draw({ invalidation: "new" });
      expect(m.asked).toHaveLength(2);
      expect(m.button("Current revision")).toBeUndefined();
      await m.click("sheet · v2 · clerk");
      await act(async () => { m.last().fail(new RpeError(404, "unavailable")); await settle(); });
      expect(m.host.textContent).not.toContain("clerk");
      expect(m.host.textContent).not.toContain(name);
      await m.click("Read again");
      await m.answer({ ...page, name, revision: "different" });
      expect(m.host.textContent).toContain("selection changed");
      expect(m.asked.every(a => a.key.startsWith("GET"))).toBe(true);
    } finally { m.close(); }
  });

  test("standalone declaration in a space, literal nested fields, one write and receipt recovery", async () => {
    let op = "";
    const schema: PaneDefinition = { storage: "document", version: 4,
      fields: { station: { type: "record", label: "<em>Bay</em>", fields: { inlet: "text", dry: "boolean?" } } } };
    const m = mount({ sources: [source], permits: [{ kind: "create", definition: ref }], onReceipt: id => { op = id; } });
    try {
      await m.draw({});
      expect(m.last().query).not.toHaveProperty("chat");
      await m.click("Definitions");
      await m.click("survey · w1");
      await m.answer({ status: "resolved", digest: "d", uses: [], source, definitions: [{ ref, origin: source, definition: schema }] });
      expect(m.host.querySelector("em")).toBeNull();
      await m.click("Create artifact");
      await m.type("input", "coast");
      await m.type("textarea", "pier");
      await m.click("Create coast");
      expect(m.sent.at(-1)?.singleAttempt).toBe(true);
      expect(op).toHaveLength(32);
      expect(m.last().body).toEqual({ kind: "create", op, definition: ref, expectedRev: null,
        parts: [{ key: "station", value: { inlet: "pier" }, sources: [] }] });
      await act(async () => { m.last().fail(new RpeError(0, "gone")); await settle(); });
      expect(m.host.textContent).toContain("Outcome unknown");
      await m.draw({ invalidation: 1 });
      await m.click("Check receipt");
      expect(m.last().params).toEqual({ op });
      await m.answer({ op, index: 0, state: "committed" });
      expect(m.host.textContent).toContain("committed");
      expect(m.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(1);
      await m.draw({ stale: true });
      expect(m.button("Create artifact")).toBeUndefined();
    } finally { m.close(); }
  });

  test("history and comparison retain exact revisions, follow only declared part links, no implicit writer", async () => {
    const m = mount({});
    const schema: PaneDefinition = { storage: "window", version: 2, display: "timeline",
      parts: [{ key: "sample", repeat: "sNN", type: "record", fields: { depends: "part[]" } }] };
    const parts = ["s01", "s02"].map(part => ({ ...ref, kind: "part", part, id: head.artifact }));
    try {
      await m.draw({});
      await m.answer({ ...page, items: [{ ...head, parts }] });
      await m.click("coast · r2");
      await m.answer(schema);
      expect(m.button("Revise artifact")).toBeUndefined();
      await m.click("2 · s02");
      const text = JSON.stringify({ depends: ["s01"] });
      await m.answer({ ...position, revision: "r2", field: "s02", from: 0, to: text.length, total: text.length, text, missing: [] });
      await m.click("Go to s01");
      expect(m.last().query).toMatchObject({ part: "s01" });
      await m.click("History");
      await m.answer({ ...page, asOf: "r2", items: [{ ...head, rev: "r1", state: "unverified" }] });
      await m.click("Compare with r1");
      expect(m.last().query).toMatchObject({ compare: "r1" });
      await m.answer({ ...page, asOf: "r2", items: [{ key: "s01", from: parts[0], to: parts[0] }] });
      await m.click("s01");
      expect(m.asked.slice(-2).map(a => a.params.rev)).toEqual(["r2", "r1"]);
      await m.click("Open r1");
      expect(m.last().params.rev).toBe("r1");
      expect(m.host.textContent).toContain("unverified");
      const late = m.last();
      await m.draw({ access: "different" });
      await act(async () => { late.answer({ ...schema, label: "former" }); await settle(); });
      expect(m.host.textContent).not.toContain("former");
      expect(m.host.textContent).not.toContain("coast");
    } finally { m.close(); }
  });

  test("amendment uses the visible lock and reason, exact ACL and revision, then reports a conflict", async () => {
    const lock = { ...ref, kind: "attestation", id: head.artifact, rev: "sealed" };
    const reason = { ...ref, kind: "decision", id: "survey", rev: "why" };
    let op = "";
    const m = mount({ permits: [{ kind: "amend", artifact: "coast", rev: "r2", aclRev: "a1", reasons: [reason] }],
      onReceipt: id => { op = id; } });
    try {
      await m.draw({});
      await m.answer({ ...page, items: [head] });
      await m.click("coast · r2");
      await m.answer({ storage: "document", version: 1, fields: { inlet: "text" } });
      expect(m.button("Revise artifact")).toBeUndefined();
      await m.click("Locks & decisions");
      expect(m.last().query).toMatchObject({ digest: head.contentDigest });
      const artifact = { ...ref, kind: "artifact", id: head.artifact, rev: "r2", digest: head.contentDigest };
      await m.answer({ ...page, asOf: "r2", items: [
        { kind: "lock", by: "observer", role: "watch", at: 1, ref: lock, artifact, definition: ref },
      ] });
      await m.click("Amend artifact");
      await m.type("textarea", "lagoon");
      expect(m.button("Amend coast")?.disabled).toBe(true);
      await m.click("survey · why");
      await m.click("Amend coast");
      expect(m.last().body).toMatchObject({ kind: "amend", definition: ref, expectedRev: "r2", aclRev: "a1", lock, reasonRef: reason });
      await m.answer({ ok: false, status: "conflict", checks: [], receipt: { op, index: 0, state: "conflict" } });
      expect(m.host.textContent).toContain("conflict");
      await m.click("Refresh library");
      await m.answer({ ...page, items: [{ ...head, rev: "r3" }] });
      expect(m.button("coast · r3")).toBeDefined();
      expect(m.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(1);
    } finally { m.close(); }
  });

  test("empty filtered pages continue, superseded reads close, a stale writer can only check the receipt", async () => {
    let pending = "";
    const m = mount({ permits: [{ kind: "revise", artifact: "coast", rev: "r2", aclRev: "a1" }], onReceipt: op => { pending = op; } });
    try {
      await m.draw({});
      await m.answer({ ...page, more: true, next: "two", gaps: [{ from: "a", to: "b", reason: "redacted" }] });
      expect(m.host.textContent).toContain("redacted");
      await m.click("Next page");
      expect(m.last().query).toMatchObject({ cursor: "two" });
      await m.answer({ ...page, items: [head] });
      await m.click("coast · r2");
      await m.answer({ storage: "document", version: 1, fields: { inlet: "text" } });
      await m.click("Revise artifact");
      await m.type("textarea", "quay");
      await m.click("Revise coast");
      expect(m.last().body).toMatchObject({ op: pending, kind: "revise", expectedRev: "r2", aclRev: "a1" });
      await m.draw({ stale: true });
      expect(m.sent.at(-1)?.signal?.aborted).toBe(true);
      await m.answer({ ok: true, receipt: { op: pending, index: 0, state: "committed" }, revision: { ...head, rev: "r3", parent: "r2" } });
      await m.draw({});
      expect(m.host.textContent).not.toContain("r3");
      await m.click("Check receipt");
      expect(m.last().params).toEqual({ op: pending });
      await m.answer({ op: "unrelated", index: 0, state: "committed" });
      expect(m.host.textContent).not.toContain("committed");
      expect(m.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(1);
    } finally { m.close(); }
  });

  test("repair is attributed to the recorded owner and fixers for the selected attempt", async () => {
    const work = { assignment: "test", attempt: "one" };
    const m = mount({ location: { ...location, attempt: work.attempt }, work });
    try {
      await m.draw({});
      await m.click("Bindings");
      await m.answer({ ...page, scope: { ...path, attempt: work.attempt }, bindingRev: "cut", items: [
        { id: "use", state: "pending", work, rev: "cut", workflow: source, contractDigest: "contract",
          use: { id: "survey", definition: "tides", scope: "space", role: "reader", require: "locked", fresh: "current", before: ["review"] } },
      ] });
      await m.click("Check review");
      expect(m.last().query).toMatchObject({ action: "review", attempt: "one", bindingRev: "cut" });
      await m.answer({ action: "review", status: "missing", bindingRev: "cut", owner: "harbor", fixers: ["pilot"],
        checkedAt: 1, source, expected: [ref], missing: [{ field: "level", code: "absent", remedy: "repair" }] });
      expect(m.host.textContent).toContain("Owner · harbor");
      expect(m.host.textContent).toContain("Can repair · pilot");
      expect(m.host.textContent).toContain("Actual · Unavailable");
    } finally { m.close(); }
  });

  test("one released part despite replay, separate draft and corrected observation, bounded text and rows", async () => {
    const records = recorded([
      { event: { kind: "run_started", run: "turn", lead: "author" } },
      { event: { kind: "reply_part", by: AUTHOR, op: "written", part: "a", order: 1, length: 6, callId: "c" } },
      { event: { kind: "part_released", by: AUTHOR, part: "a", order: 1, text: "actual", final: true } },
      { event: { kind: "released", release: { form: "narrator-live", length: 6, by: AUTHOR } } },
    ]).map(r => ({ ...r, agent: AUTHOR, generation: "g", path: { ...path, turn: TURN } }));
    const run = runOf(fold(records), RUN);
    const m = mount({ run, records: [...records, ...records], location: { ...location, chat: scope.chat, turn: TURN },
      pane: "reply", saved: [{ kind: "corrected", ref, at: 10, text: "x".repeat(150000) + "tail" }],
      windows: Array.from({ length: 900 }, (_, i) => "window-" + i) });
    try {
      await m.draw({});
      expect(m.host.textContent?.match(/Released part/g)).toHaveLength(1);
      expect(m.host.textContent).toContain("Draft history");
      expect(m.host.textContent).toContain("narrator-live");
      expect(m.host.textContent).toContain("Corrected");
      await m.click("Released part 1 · a");
      expect(m.host.textContent).toContain("actual");
      await m.click("Read d1");
      expect(m.host.textContent).not.toContain("tail");
      await m.click("Continue reading");
      await m.click("Continue reading");
      expect(m.host.textContent).toContain("tail");
      await m.click("Window");
      expect(m.host.querySelectorAll("button").length).toBeLessThan(40);
      await m.click("Next");
      expect(m.button("window-30")).toBeDefined();
      await m.draw({ frozen: true, selection: { name: "old" } });
      expect(m.host.textContent).toContain("original window revision");
    } finally { m.close(); }
  });
});
