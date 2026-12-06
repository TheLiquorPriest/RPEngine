// The Live page by session and lane, on an invented recorded turn: the Author (the turn's lead) wakes a character's standing session
// with a say, the character's stretch hears it, starts a helper and writes a part of the turn's reply window; the owner says something
// to the character while it works, and between turns into a campfire window. Every record is somewhere on the page, in plain words,
// each agent under its session and each session under its lane; and a streamed piece redraws only what it touched, however many
// sessions and stretches the run holds.

import { describe, expect, test } from "bun:test";
import { h, options, render } from "preact";
import type { AgentRef, TraceEvent, TraceRecord } from "../../src/shared/api";
import { applyDelta, applyRecord, EMPTY_LIVE, lanesOf, type LiveModel, type RunNode, runOf, sessionsSeen, windowsSeen } from "../../src/ui/live-model";
import { LiveView } from "../../src/ui/pages/live";
import { LastStretch } from "../../src/ui/pages/live/sessions";
import { AgentTree } from "../../src/ui/trace-view";
import { openPage, type PageElement } from "./kept/dom";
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
