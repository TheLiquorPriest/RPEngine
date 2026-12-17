// Watching a chat for its pages. For the Live page: it reads the chat's latest turn at once and again
// once following begins; what came live while a read was out and what the read gave become one turn;
// what the hub dropped is read again; and the page is redrawn at most once each `renderMs` while events
// stream. For the Turn page: one turn, kept up to date live, read again when a run of it begins or ends.

import type { BoardKey, BoardRead, BoardRow, BoardStream } from "../../src/shared/board";
import { PAGE_DEFAULTS } from "../../src/shared/page-settings";
import type { JobView, TraceEvent } from "../../src/shared/api";
import { boardOf } from "../../src/ui/board/model";
import type { BoardWatch } from "../../src/ui/board/watch";
import { applyBoard, applyBoardTrace } from "../../src/ui/live-model";
import { watchRun } from "../../src/ui/live-watch";
import { readRecord, watchJob } from "../../src/ui/job-watch";
import { AUTHOR, GM, USER, SESSION, TOTAL } from "./recorded";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { issueJob, jobPress, jobControls, observedJob } from "../../src/ui/pages/jobs/actions";
import { readJobs, type JobsShown } from "../../src/ui/pages/jobs/inventory";
import { JobOpen } from "../../src/ui/pages/jobs/open";
import { isRecord } from "../../src/shared/json";
import { openPage, PageEvent } from "./kept/dom";
import { AppContext, type UiApp } from "../../src/ui/app";
import { useBoard } from "../../src/ui/board/data";
import type { BoardItem, BoardProps } from "../../src/ui/board/model";
import { useWhole } from "../../src/ui/whole";
import { Streams, useStreamed } from "../../src/ui/streams";
import { describe, expect, test } from "bun:test";
import { createStore } from "../../src/ui/store";
import type { LiveEvent, MissingPermissionShown, TraceRecord, TurnReply, TurnsReply } from "../../src/shared/api";
import type { ClientState, LiveListener, RouteKey, RpeClient } from "../../src/ui/client";
import { applyLive, EMPTY_LIVE, type RunNode } from "../../src/ui/live-model";
import { watchChat, watchTurn, type Watched } from "../../src/ui/live-watch";
import type { Timers } from "../../src/ui/roads";
import { CHAT, CONTINUED, CONTINUED_REPLY, continuedTurn, RECORDED, RECORDS, REPLY, RUN, RUN_FIRST, RUN_SECOND, T0, turnAt, turnListAt, turnOf, underRun } from "./recorded";

/** What a watch is held to in these tests: redrawn at most each `renderMs`, the Live page keeping four runs. */
const held = (renderMs: number) => () => ({ renderMs, keepRuns: 4, keepFailures: 20 });

/** A clock the test moves by hand. */
function manualTimers(): Timers & { advance(ms: number): void } {
  let now = 0;
  let ids = 0;
  const due = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout(run, ms) {
      due.set(++ids, { at: now + ms, run });
      return ids;
    },
    clearTimeout(handle) {
      due.delete(handle as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.run();
      }
    },
  };
}

interface Asked {
  body?: unknown;
  key: RouteKey;
  signal?: AbortSignal;
  params: Record<string, string>;
  query: Record<string, unknown>;
  answer(value: unknown): void;
}

/** A client whose calls wait until the test answers them, and whose follower the test speaks to. */
function heldClient(holdInventory = false): RpeClient & { asked: Asked[]; listener(): LiveListener; call_(n: number): Promise<Asked> } {
  const asked: Asked[] = [];
  const waiting: { n: number; resolve: (a: Asked) => void }[] = [];
  let listener: LiveListener | null = null;
  return {
    state: createStore<ClientState>({ phase: "relay", why: "the test" }),
    missing: createStore<readonly MissingPermissionShown[] | null>(null),
    preparing: createStore(new Map()),
    call(key, params, options) {
      // The jobs the Live page reads beside the turns are none here: answered at once, so the calls the test counts are the chat's.
      if (!holdInventory && key === "GET /api/v1/jobs") return Promise.resolve({ items: [], next: null } as never);
      const { promise, resolve } = Promise.withResolvers<never>();
      asked.push({ key, body: options?.body, signal: options?.signal, params: params as Record<string, string>, query: (options?.query ?? {}) as Record<string, unknown>, answer: (value) => resolve(value as never) });
      for (const w of waiting.filter((x) => x.n < asked.length)) w.resolve(asked[w.n] as Asked);
      return promise;
    },
    raw: () => new Promise<never>(() => undefined),
    rawBytes: () => new Promise<never>(() => undefined),
    follow(_chat, l) {
      listener = l;
      return () => {
        if (listener === l) listener = null;
      };
    },
    onReset: () => () => undefined,
    connect: () => undefined,
    reconnect: () => undefined,
    close: () => undefined,
    asked,
    listener() {
      if (listener === null) throw new Error("nobody follows");
      return listener;
    },
    /** The nth call made (from 0), once it is made. */
    call_(n) {
      if (asked[n] !== undefined) return Promise.resolve(asked[n] as Asked);
      const { promise, resolve } = Promise.withResolvers<Asked>();
      waiting.push({ n, resolve });
      return promise;
    },
  };
}

/** Lets every answer given so far reach the watcher. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function shape(run: RunNode | undefined): unknown {
  if (run === undefined) return null;
  return { seq: run.seq, waiting: run.waiting.length, reply: run.reply.text, agents: [...run.agents.values()].map((a) => ({ id: a.ref.id, steps: a.steps.map((s) => s.seqs) })) };
}

const wholeAt = (count: number): unknown => shape(RECORDED.slice(0, count).reduce(applyLive, EMPTY_LIVE).runs[0]);
const recordsIn = (count: number): number => RECORDED.slice(0, count).filter((e) => e.kind === "trace").length;

describe("watching a chat", () => {
  test("joining mid-turn: the latest turn is read at once, what came live meanwhile joins it, and following adds only what is new", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: Watched[] = [];
    const stop = watchChat(client, CHAT, timers, (w) => seen.push(w), held(50), { traceMode: "all" });
    const list = await client.call_(0);
    expect(list.key).toBe("GET /api/v1/chats/:chat/turns");
    expect(list.query).toEqual({ limit: 1 });
    list.answer(turnListAt(40) satisfies TurnsReply);
    const detail = await client.call_(1);
    expect(detail.key).toBe("GET /api/v1/chats/:chat/turns/:turn");
    expect(detail.params).toEqual({ chat: CHAT, turn: RUN });
    expect(detail.query).toEqual({ from: 1 });
    // Following begins, and events after the 40th come while the read is out.
    client.listener().reset();
    client.listener().events(RECORDED.slice(40, 55), null);
    detail.answer(turnAt(40) satisfies TurnReply);
    await flush();
    expect(shape(seen.at(-1)?.model.runs[0])).toEqual(wholeAt(55));
    expect(seen.at(-1)?.loading).toBe(false);
    // The read following asked for: the list again, then only the records after those the page has.
    (await client.call_(2)).answer(turnListAt(55));
    const after = await client.call_(3);
    expect(after.query).toEqual({ run: RUN_FIRST, from: recordsIn(55) + 1 });
    after.answer(turnAt(55, recordsIn(55) + 1));
    await flush();
    client.listener().events(RECORDED.slice(55), null);
    timers.advance(50);
    expect(shape(seen.at(-1)?.model.runs[0])).toEqual(wholeAt(RECORDED.length));
    expect(seen.at(-1)?.model.runs[0]?.seq).toBe(RECORDS.length);
    expect(client.asked.length).toBe(4);
    stop();
  });

  test("events the hub dropped for a page that fell behind are read again", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: Watched[] = [];
    const stop = watchChat(client, CHAT, timers, (w) => seen.push(w), held(50), { traceMode: "all" });
    (await client.call_(0)).answer({ turns: [], more: false } satisfies TurnsReply);
    await flush();
    client.listener().events(RECORDED.slice(0, 30), null);
    // The hub dropped the 31st to 40th of the chat's events, and says so with the next batch.
    client.listener().events(RECORDED.slice(40, 50), { from: 31, to: 40 });
    const asked = await Promise.all([client.call_(1), client.call_(2)]);
    const turnRead = asked.find((a) => a.key === "GET /api/v1/chats/:chat/turns/:turn");
    expect(turnRead?.query).toEqual({ run: RUN_FIRST, from: recordsIn(30) + 1 });
    turnRead?.answer(turnAt(50, recordsIn(30) + 1));
    for (const a of asked) if (a.key === "GET /api/v1/chats/:chat/turns") a.answer(turnListAt(50));
    await flush();
    timers.advance(50);
    const run = seen.at(-1)?.model.runs[0];
    expect(run?.waiting).toEqual([]);
    expect(run?.seq).toBe(recordsIn(50));
    expect(shape(run)).toEqual(wholeAt(50));
    stop();
  });

  test("while events stream it redraws at most once each renderMs", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: Watched[] = [];
    const stop = watchChat(client, CHAT, timers, (w) => seen.push(w), held(100), { traceMode: "all" });
    (await client.call_(0)).answer({ turns: [], more: false } satisfies TurnsReply);
    await flush();
    const before = seen.length;
    for (const event of RECORDED.slice(0, 20)) client.listener().events([event], null);
    expect(seen.length).toBe(before);
    timers.advance(99);
    expect(seen.length).toBe(before);
    timers.advance(1);
    expect(seen.length).toBe(before + 1);
    expect(seen.at(-1)?.model.runs[0]?.seq).toBe(recordsIn(20));
    stop();
  });
});

describe("watching one turn, for its page", () => {
  test("it is read whole at once, its live events keep it up to date, other turns' are let be, and it is read again when its run ends", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: Watched[] = [];
    const stop = watchTurn(client, CHAT, RUN, timers, (w) => seen.push(w), held(50), { traceMode: "all" });
    const first = await client.call_(0);
    expect(first.key).toBe("GET /api/v1/chats/:chat/turns/:turn");
    expect(first.query).toEqual({ from: 1 });
    first.answer(turnAt(30) satisfies TurnReply);
    await flush();
    expect(seen.at(-1)?.detail?.status).toBe("running");
    // Following begins: the turn is read on from what the page has.
    client.listener().reset();
    const caught = await client.call_(1);
    expect(caught.query).toEqual({ run: RUN_FIRST, from: recordsIn(30) + 1 });
    caught.answer(turnAt(30, recordsIn(30) + 1));
    await flush();
    // Its events, and one of another turn of the chat.
    const other = RECORDS[0] as TraceRecord;
    const elsewhere: LiveEvent = { ...(RECORDED[0] as LiveEvent), seq: 9_999, kind: "trace", data: { ...other, run: "turn-99", scope: { user: other.scope.user, session: other.scope.session, chat: typeof other.scope.chat === "string" ? other.scope.chat : "", turn: "turn-99" } } };
    client.listener().events([...RECORDED.slice(30, 60), elsewhere], null);
    timers.advance(50);
    expect(seen.at(-1)?.model.runs.map((r) => r.run)).toEqual([RUN_FIRST]);
    expect(seen.at(-1)?.model.runs[0]?.seq).toBe(recordsIn(60));
    // Its run ends live: the turn is read again, for how it ended.
    client.listener().events(RECORDED.slice(60), null);
    const after = await client.call_(2);
    expect(after.query).toEqual({ run: RUN_FIRST, from: RECORDS.length + 1 });
    after.answer(turnAt(RECORDED.length, RECORDS.length + 1));
    await flush();
    expect(seen.at(-1)?.detail?.status).toBe("released");
    expect(seen.at(-1)?.model.runs[0]?.outcome?.status).toBe("released");
    expect(client.asked.length).toBe(3);
    stop();
  });

  test("a continue that begins while its page is open shows as a run of its own, and the turn is read again", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: Watched[] = [];
    const stop = watchTurn(client, CHAT, RUN, timers, (w) => seen.push(w), held(50), { traceMode: "all" });
    (await client.call_(0)).answer(turnAt());
    await flush();
    client.listener().events(CONTINUED.slice(0, 3), null);
    const again = await client.call_(1);
    expect(again.query).toEqual({ run: RUN_SECOND, from: 4 });
    again.answer({ ...continuedTurn(), status: "running", trace: [] });
    timers.advance(50);
    await flush();
    expect(seen.at(-1)?.model.runs.map((r) => [r.run, r.seq])).toEqual([
      [RUN_FIRST, RECORDS.length],
      [RUN_SECOND, 3],
    ]);
    expect(seen.at(-1)?.detail?.kind).toBe("continue");
    stop();
  });

  test("each run of the turn, under RPH's own id for it, is heard by the turn in its records' scope; what a run sent to the chat goes on that run, and a hole in a run is read by that run", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: Watched[] = [];
    const first = underRun(RECORDED, "run-31a");
    const again = underRun(CONTINUED, "run-31b");
    const stop = watchTurn(client, CHAT, RUN, timers, (w) => seen.push(w), held(50), { traceMode: "all" });
    const opened = await client.call_(0);
    expect([opened.params, opened.query]).toEqual([{ chat: CHAT, turn: RUN }, { from: 1 }]);
    opened.answer(turnOf(first.slice(0, 30), { run: RUN, chat: CHAT, received: T0 }));
    await flush();
    // The first run's events go on, beside a record of another turn's run.
    const other = RECORDS[0] as TraceRecord;
    const elsewhere: LiveEvent = { ...(RECORDED[0] as LiveEvent), seq: 9_999, kind: "trace", data: { ...other, run: "run-99", scope: { user: other.scope.user, session: other.scope.session, chat: typeof other.scope.chat === "string" ? other.scope.chat : "", turn: "turn-99" } } };
    client.listener().events([...first.slice(30), elsewhere], null);
    timers.advance(50);
    expect(seen.at(-1)?.model.runs.map((r) => [r.run, r.turn, r.seq])).toEqual([["run-31a", RUN, RECORDS.length]]);
    // Its end reads the turn again, on from that run's last record.
    const ended = await client.call_(1);
    expect([ended.params, ended.query]).toEqual([{ chat: CHAT, turn: RUN }, { run: "run-31a", from: RECORDS.length + 1 }]);
    ended.answer({ ...turnOf(first, { run: RUN, chat: CHAT, received: T0 }), trace: [] });
    await flush();

    // A continue: a run of its own, heard by its turn; what it sent to the chat goes on it.
    client.listener().events(again.slice(0, 4), null);
    const begun = await client.call_(2);
    expect(begun.query).toEqual({ run: "run-31b", from: 4 });
    begun.answer({ ...turnOf(again.slice(0, 4), { run: RUN, chat: CHAT, received: T0 }), trace: [] });
    await flush();
    timers.advance(50);
    expect(seen.at(-1)?.model.runs.map((r) => [r.run, r.turn, r.seq, r.reply.text])).toEqual([
      ["run-31a", RUN, RECORDS.length, REPLY],
      ["run-31b", RUN, 3, CONTINUED_REPLY],
    ]);
    // A record of it past a hole: the hole is read by that run.
    client.listener().events(again.slice(5, 6), null);
    const hole = await client.call_(3);
    expect(hole.query).toEqual({ run: "run-31b", from: 4 });
    hole.answer(turnOf(again.slice(0, 6), { run: RUN, chat: CHAT, received: T0, from: 4 }));
    await flush();
    expect(seen.at(-1)?.model.runs.map((r) => [r.run, r.seq, r.waiting.length])).toEqual([
      ["run-31a", RECORDS.length, 0],
      ["run-31b", 5, 0],
    ]);
    stop();
  });
});

const key: BoardKey = { run: RUN_FIRST, generation: "g1", scope: { user: USER, session: SESSION, chat: CHAT, turn: RUN } };
const path = { space: "one", branch: "main", turn: RUN, epoch: "epoch", attempt: "request" };
const agent = { ...AUTHOR, key: "author", agentLane: "lead", tier: "head" };
const head: BoardStream = { ...key, agent: agent.id, call: 1, attempt: 2 };
const first: BoardRow = { ...key, seq: 1, at: T0, agent, call: 1, attempt: 2, kind: "call_started" };
function page(through = 1): BoardRead {
  return {
    access: "reader", scope: path, epoch: path.epoch, asOf: "inventory", waitingRev: "wait", more: false, gaps: [],
    runs: [{ ...key, path, what: "turn", source: "live", state: "active", liveRev: "live", agents: [agent, GM], holds: ["lane"],
      waits: [{ id: "before", rev: "2", since: T0, ended: T0, reason: { on: "held" } },
        { id: "now", rev: "3", since: T0, reason: { on: "player", question: "q", call: "c" }, agent }],
      asking: [{ id: "q", rev: "ask", call: "c", agent, at: T0, size: 5 }] }],
    watermarks: [{ ...key, through, high: through, oldest: 1, asOf: "cut", epoch: path.epoch }],
    rows: [{ ...first }], streamHeads: [{ ...head }],
  };
}
function trace(seq: number, event: TraceEvent = { kind: "intent_began" }): LiveEvent & { kind: "trace" } {
  return { chat: CHAT, kind: "trace", at: T0 + seq, seq, data: { ...key, seq, at: T0 + seq, path, agent, attempt: 2, event } };
}
function delta(textAt: number, text: string, attempt = 2): LiveEvent {
  return { chat: CHAT, kind: "delta", at: T0, seq: 9,
    data: { ...head, path, attempt, fromSeq: 2, toSeq: 3, text, textAt, at: T0 } };
}
const part = { ...head, scope: path, epoch: path.epoch, revision: "r", field: "text", missing: [] };

describe("the bounded board", () => {
  test("a relay upgrade without suspension reads one fresh cut and retires the old one", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchChat(client, CHAT, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    client.asked[0]!.answer(page(4));
    await flush();
    timers.advance(10);
    const first = seen.at(-1)!;
    expect(first.current({ chat: CHAT })).toBeTrue();
    client.listener().attached?.();
    expect(first.current({ chat: CHAT })).toBeFalse();
    expect(client.asked).toHaveLength(2);
    client.asked[1]!.answer(page(8));
    await flush();
    timers.advance(10);
    expect(seen.at(-1)?.model.board?.watermarks[0]?.through).toBe(8);
    stop();
  });

  test("one follow, a buffered record over a scanned cut, active waits and a single redraw clock", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchChat(client, CHAT, timers, value => seen.push(value), held(50));
    client.listener().attached?.();
    const other = watchChat(client, CHAT, timers, () => {}, held(50));
    expect(client.asked.map(a => a.key)).toEqual(["GET /api/v1/chats/:chat/board"]);
    client.listener().events([trace(4), trace(5), trace(5)], null);
    client.asked[0]!.answer(page(4));
    await flush();
    timers.advance(50);
    const view = seen.at(-1)!;
    const board = boardOf(view.model, false);
    expect(board.rows.map(r => r.seq)).toEqual([1, 5]);
    expect(view.model.board?.watermarks[0]?.through).toBe(5);
    expect(board.heads[0]?.waits?.map(w => w.id)).toEqual(["now"]);
    expect(board.commands.map(c => c.press.rev)).toEqual(["live", "ask"]);
    expect(boardOf(view.model, true).commands).toEqual([]);
    expect(board.sessions[1]?.parentId).toBe(board.sessions[0]?.id);
    const count = seen.length;
    for (let n = 0; n < 200; n++) client.listener().events([delta(n, "t")], null);
    timers.advance(49);
    expect(seen.length).toBe(count);
    timers.advance(1);
    expect(seen.length).toBe(count + 1);
    expect(view.streams?.get(head)?.text).toHaveLength(200);
    other();
    client.listener().reset();
    const pending = client.asked.at(-1)!;
    stop();
    expect(pending.signal?.aborted).toBe(true);
    expect(() => client.listener()).toThrow();
    pending.answer(page());
    await flush();
    timers.advance(50000);
    expect(seen.length).toBe(count + 1);
  });

  test("late opening, Unicode overlap, independent thinking, bounded holes and final detail in place", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchRun(client, key, timers, w => seen.push(w), held(20));
    client.listener().attached?.();
    const snapshot = page();
    snapshot.streamHeads = [{ ...head, textAt: 3, thinkingAt: 1 }];
    client.asked[0]!.answer(snapshot);
    await flush();
    const request = client.asked[1]!;
    expect(request.key).toBe("GET /api/v1/runs/:run/stream");
    expect(request.query).toMatchObject({ from: 0, to: 3, generation: "g1", attempt: 2, field: "text" });
    client.listener().events([delta(3, "bc"), delta(4, "cd"), delta(3, "bc"), delta(0, "different", 3)], null);
    request.answer({ ...part, from: 0, to: 1, next: 1, cursor: "more", text: "a" });
    await flush();
    expect(client.asked[2]?.query).toMatchObject({ from: 1, to: 3, cursor: "more" });
    client.asked[2]!.answer({ ...part, from: 1, to: 3, text: "🌊" });
    await flush();
    expect(client.asked[3]?.query.field).toBe("thinking");
    client.asked[3]!.answer({ ...part, field: "thinking", from: 0, to: 1, text: "x" });
    await flush();
    timers.advance(20);
    const streams = seen.at(-1)?.streams;
    expect(streams?.get(head)).toMatchObject({ text: "a🌊bcd", thinking: "x", missing: false });
    const id = boardOf(seen.at(-1)!.model).rows[0]?.id;
    client.listener().events([delta(8, "z"), delta(7, "yz")], null);
    expect(client.asked[4]?.query).toMatchObject({ from: 6, to: 8 });
    client.asked[4]!.answer({ ...part, from: 6, to: 8, text: "xy" });
    await flush();
    expect(streams?.get(head)?.text).toBe("a🌊bcdxyz");
    client.listener().events([trace(2, { kind: "call_ended", call: 1, text: "full", model: "one", usage: TOTAL,
      stop: "stop", ms: 5, toolCalls: [] }), delta(0, "late")], null);
    timers.advance(20);
    expect(streams?.get(head)).toBeNull();
    const view = seen.at(-1)!;
    const row = boardOf(view.model).rows[0]!;
    expect(row.id).toBe(id);
    expect(row.seq).toBe(2);
    const read = view.whole!.read(row, "text", new AbortController().signal);
    expect(client.asked[5]?.query.seqs).toBe("2");
    const detail = { space: path.space, kind: "trace", id: "two", rev: "r", digest: "r" };
    const final = { ...first, kind: row.kind, seq: 2, detail, truncated: [{ field: "text", size: 4, ref: detail }] };
    client.asked[5]!.answer({ ...page(2), rows: [final] });
    await flush();
    expect(client.asked[6]?.query).toMatchObject({ rev: "r", seq: 2, field: "text", from: 0, to: 4 });
    client.asked[6]!.answer({ ...part, seq: 2, text: "full", from: 0, to: 4 });
    expect(await read).toEqual({ text: "full" });
    expect(await view.whole!.read({ ...row, ...final }, "text", new AbortController().signal)).toEqual({ text: "full" });
    expect(client.asked).toHaveLength(7);
    client.listener().refused("forbidden");
    expect(seen.at(-1)?.model.board).toBeUndefined();
    await expect(view.whole!.read(row, "text", new AbortController().signal)).rejects.toThrow("forbidden");
    stop();
  });

  test("recover a run from the scanned cursor, coalesce lost frames and reset a wrong scope", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchTurn(client, CHAT, RUN, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    expect(client.asked[0]?.query.turn).toBe(RUN);
    client.asked[0]!.answer(page(5));
    await flush();
    client.listener().events([trace(8), trace(9)], null);
    expect(client.asked[1]?.query).toMatchObject({ from: 6, generation: key.generation });
    client.asked[1]!.answer({ ...page(7), rows: [] });
    await flush();
    timers.advance(10);
    expect(seen.at(-1)?.model.board?.watermarks[0]?.through).toBe(9);
    client.listener().events([], { from: 31, to: 36 });
    client.listener().events([], { from: 37, to: 38 });
    expect(client.asked.length).toBe(3);
    client.asked[2]!.answer(page(9));
    await flush();
    expect(client.asked.length).toBe(4);
    client.asked[3]!.answer(page(9));
    await flush();
    const bad = trace(10);
    bad.data.path = { ...path, branch: "other" };
    client.listener().events([bad], null);
    expect(client.asked[4]?.key).toBe("GET /api/v1/chats/:chat/board");
    client.asked[4]!.answer(page(10));
    await flush();
    timers.advance(10);
    expect(seen.at(-1)?.behind).toBe(8);
    expect(seen.at(-1)?.model.board?.rows.map(r => r.seq)).toEqual([1]);
    stop();
  });

  test("an empty turn selection never falls through to the whole chat", () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchTurn(client, CHAT, "", timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    expect(client.asked).toEqual([]);
    expect(seen.at(-1)?.model).toEqual(EMPTY_LIVE);
    stop();
  });

  test("a selected turn excludes other turns and chat-wide jobs even when the run id collides", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchTurn(client, CHAT, RUN, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    const mixed = page();
    for (const turn of ["unrelated", undefined]) {
      const foreign = { ...key, scope: { ...key.scope, chat: CHAT, turn } };
      mixed.runs.push({ ...mixed.runs[0]!, ...foreign, what: turn ? "turn" : "job", path: { ...path, turn } });
      mixed.rows.push({ ...first, ...foreign });
      mixed.streamHeads.push({ ...head, ...foreign });
      mixed.watermarks.push({ ...mixed.watermarks[0]!, ...foreign });
      mixed.gaps.push({ ...foreign, reason: "unknown" });
      const update = trace(2);
      update.data.scope = foreign.scope;
      client.listener().events([update], null);
    }
    client.asked[0]!.answer(mixed);
    await flush();
    timers.advance(10);
    expect(seen.at(-1)!.model.board).toEqual(page());
    expect(client.asked.length).toBe(1);
    stop();
  });

  test("a repair reorders pending predecessors and leaves a real hole visible", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchRun(client, key, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    client.asked[0]!.answer(page());
    await flush();
    client.listener().events([trace(3), trace(2), trace(3), trace(5)], null);
    client.asked[1]!.answer({ ...page(), rows: [] });
    await flush();
    timers.advance(10);
    const view = seen.at(-1)!.model.board!;
    expect(view.rows.map(r => r.seq)).toEqual([1, 2, 3]);
    expect(view.gaps).toEqual([{ ...key, from: 4, to: 5, reason: "unknown" }]);
    expect(view.watermarks[0]?.through).toBe(3);
    stop();
  });

  test("terminal generations cannot be revived, and call resumes do not release other holds", () => {
    const cut = page();
    cut.runs[0]!.holds = ["run", "lane"];
    let m = applyBoard(EMPTY_LIVE, cut, 4);
    m = applyBoardTrace(m, key, trace(2, { kind: "paused", call: 1 }).data, 4);
    m = applyBoardTrace(m, key, trace(3, { kind: "resumed", call: 2, ms: 1 }).data, 4);
    expect(boardOf(m).heads[0]?.callHolds.length).toBe(1);
    expect(boardOf(m, false).commands[0]?.kind).toBe("run");
    m = applyBoardTrace(m, key, trace(4, { kind: "run_ended", outcome: { status: "released", released: true, usage: TOTAL } }).data, 4);
    for (let n = 5; n < 105; n++) m = applyBoardTrace(m, key, trace(n, { kind: "resumed", run: "turn", after: "restart", agents: [] }).data, 4);
    expect(m.board?.rows).toHaveLength(4);
    expect(m.board?.streamHeads).toEqual([]);
    expect(boardOf(m, false).commands).toEqual([]);
    expect(boardOf(m).heads[0]?.active).toBe(false);
    const replacement = page();
    for (const list of [replacement.runs, replacement.watermarks, replacement.rows, replacement.streamHeads]) list[0]!.generation = "g2";
    expect(boardOf(applyBoard(m, replacement, 4)).heads[0]?.active).toBe(true);
  });
});

describe("board recovery boundaries", () => {
  test("a partial inventory keeps the reader current without granting controls on a later page", async () => {
    const timers = manualTimers();
    const client = heldClient();
    const seen: BoardWatch[] = [];
    const stop = watchChat(client, CHAT, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    const press = { chat: CHAT, generation: key.generation, epoch: path.epoch, rev: "one", sessionIncarnation: "one" };
    const cut = page();
    cut.choices = [{ kind: "session", key: "boxes", idle: true, press }];
    client.asked[0]!.answer({ ...cut, more: true, next: "history", activeComplete: false, gaps: [{ reason: "unknown" }] });
    await flush();
    timers.advance(10);
    const first = seen.at(-1)!;
    expect(first.current({ chat: CHAT })).toBeTrue();
    expect(first.model.board?.choices).toBeUndefined();
    first.next();
    client.asked[1]!.answer(cut);
    await flush();
    timers.advance(10);
    const next = seen.at(-1)!;
    expect(next.current({ chat: CHAT })).toBeTrue();
    expect(next.model.board?.activeComplete).toBeFalse();
    expect(next.model.board?.waiting).toBeUndefined();
    expect(next.model.board?.choices).toBeUndefined();
    stop();
  });

  test("expiry, a replaced page reader and a late continuation never reuse the previous controls", async () => {
    const timers = manualTimers();
    const client = heldClient();
    const seen: BoardWatch[] = [];
    const stop = watchChat(client, CHAT, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    const press = { chat: CHAT, generation: key.generation, epoch: path.epoch, rev: "one", sessionIncarnation: "one" };
    const cut = page();
    cut.choices = [{ kind: "session", key: "boxes", idle: true, expires: 25, press }];
    cut.more = true;
    cut.next = "next";
    client.asked[0]!.answer(cut);
    await flush();
    client.listener().reset();
    client.asked[1]!.answer(cut);
    await flush();
    timers.advance(10);
    const first = seen.at(-1)!;
    expect(first.model.board?.choices).toEqual(cut.choices);
    timers.advance(15);
    expect(seen.at(-1)?.model.board?.choices).toEqual([]);
    first.next();
    timers.advance(10);
    expect(seen.at(-1)?.stale).toBeTrue();
    const pending = client.asked[2]!;
    client.listener().reset();
    expect(pending.signal?.aborted).toBeTrue();
    client.listener().events([delta(0, "old")], null);
    client.asked[3]!.answer({ ...page(), access: "other" });
    pending.answer({ ...page(), choices: [{ kind: "session", key: "old", idle: true, press }] });
    await flush();
    timers.advance(10);
    const last = seen.at(-1)!;
    expect(last.access).toBe("other");
    expect(last.model.board?.choices).toBeUndefined();
    expect(first.streams?.get(head)).toBeNull();
    expect(last.streams?.get(head)?.text).toBe("");
    client.listener().events([delta(0, "new")], null);
    expect(last.streams?.get(head)?.text).toBe("new");
    client.listener().refused("forbidden");
    expect(last.streams?.get(head)).toBeNull();
    expect(seen.at(-1)?.access).toBeUndefined();
    stop();
  });

  test("an opening is bound to its complete path and reader even with the same call key", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const streams = new Streams(client, () => ({ timers, readMs: 1000, chars: 4, rows: 2 }), () => {}, e => { throw e; });
    const a = page();
    a.streamHeads = [{ ...head, thinkingAt: 1 }];
    streams.sync(a);
    const old = client.asked[0]!;
    streams.piece(head, { ...head, path, at: T0, textAt: 0, text: "wave" });
    expect(streams.get(head)?.text).toBe("wave");
    const b = page();
    const replacement = { ...path, take: "second" };
    b.runs[0]!.path = replacement;
    b.streamHeads = [{ ...head, textAt: 2 }];
    streams.sync(b);
    expect(old.signal?.aborted).toBeTrue();
    expect(streams.get(head)).toMatchObject({ text: "", thinking: "", missing: true });
    streams.piece(head, { ...head, path, at: T0, textAt: 0, text: "old" });
    old.answer({ ...part, field: "thinking", from: 0, to: 1, text: "x" });
    await flush();
    expect(client.asked).toHaveLength(2);
    expect(streams.get(head)).toMatchObject({ text: "", thinking: "", missing: true });
    const pending = client.asked[1]!;
    streams.sync({ ...b, access: "replacement" });
    expect(pending.signal?.aborted).toBeTrue();
    pending.answer({ ...part, scope: replacement, from: 0, to: 2, text: "xy" });
    await flush();
    expect(streams.get(head)?.text).toBe("");
    client.asked[2]!.answer({ ...part, scope: replacement, from: 0, to: 2, text: "🌊" });
    await flush();
    expect(streams.get(head)).toMatchObject({ text: "🌊", missing: false });
    streams.piece(head, { ...head, path: replacement, at: T0, textAt: 2, text: "1" });
    expect(streams.get(head)).toMatchObject({ text: "1", missing: true });
    streams.sync({ ...b, access: undefined });
    expect(streams.get(head)).toBeNull();
    streams.sync(b);
    client.asked[3]!.answer({ ...part, scope: replacement, from: 0, to: 0, unavailable: "unknown" });
    await flush();
    streams.sync(b);
    expect(streams.get(head)?.missing).toBeTrue();
    expect(client.asked).toHaveLength(4);
    streams.sync(structuredClone(b));
    client.asked[4]!.answer({ ...part, scope: replacement, from: 0, to: 2, text: "ok" });
    await flush();
    expect(streams.get(head)).toMatchObject({ text: "ok", missing: false });
    streams.clear();
    expect(applyBoard(EMPTY_LIVE, { ...b, streamHeads: [] }, 5).board?.streamHeads).toEqual([]);
  });

  test("pages share only exact observations and discard ambiguous, oversized or retired controls", () => {
    const press = { run: key.run, generation: key.generation, chat: CHAT, turn: RUN, rev: "ask", epoch: path.epoch, attempt: path.attempt };
    const cut = page();
    cut.choices = [{ kind: "window", name: "ship", press }];
    cut.waiting = { rev: "wait", items: [{ kind: "player", agent: agent.id, call: "c", id: "q", press, at: T0, text: "water" }] };
    for (const variant of [press, { ...press, attempt: "other" }]) {
      const duplicate = applyBoard(EMPTY_LIVE, { ...cut, choices: [...cut.choices,
        { kind: "window", name: "ship", press: variant }] }, 4);
      expect(duplicate.board?.controlsStale).toBeTrue();
      expect(duplicate.board?.choices).toBeUndefined();
    }
    const parked = applyBoard(EMPTY_LIVE, { ...cut, runs: [{ ...cut.runs[0], state: "parked", what: "talk" }] }, 4);
    const replay = applyBoardTrace(parked, key, trace(2, { kind: "run_started", run: "talk", lead: "voice" }).data, 4);
    expect(replay.board?.runs[0]?.state).toBe("parked");
    expect(replay.board?.streamHeads).toEqual([]);
    const before = applyBoard(EMPTY_LIVE, { ...cut, more: true, next: "second" }, 4);
    const next = page();
    next.choices = [...cut.choices, { kind: "lane", lane: "deck", press }];
    next.waiting = cut.waiting;
    const after = applyBoard(before, next, 4, "next");
    expect(after.board?.choices).toEqual(next.choices);
    expect(after.board?.waiting?.items).toEqual(cut.waiting.items);
    const changed = { ...press, rev: "other" };
    const conflict = applyBoard(before, { ...next, choices: [{ kind: "window", name: "ship", press: changed }] }, 4, "next");
    expect(conflict.board?.controlsStale).toBeTrue();
    expect(conflict.board?.choices).toBeUndefined();
    expect(conflict.board?.waiting).toBeUndefined();
    for (const patch of [{ access: "new" }, { waitingRev: "other" }, { waiting: { rev: "other", items: [] } }]) {
      expect(() => applyBoard(before, { ...next, ...patch }, 4, "next")).toThrow("stale");
    }
    for (const tooMuch of [applyBoard(before, next, 2, "next"), applyBoard(before, next, 4, "next", 50)]) {
      expect(tooMuch.board?.gaps).toContainEqual({ reason: "oversize" });
      expect(tooMuch.board?.choices).toBeUndefined();
      expect(tooMuch.board?.waiting).toBeUndefined();
    }
    const other = page();
    for (const list of [other.runs, other.watermarks, other.rows, other.streamHeads]) list[0]!.generation = "g2";
    expect(() => applyBoard(before, other, 4, "next")).toThrow("stale");
    const repaired = applyBoard(after, { ...page(), waiting: { rev: "wait", items: [] } }, 4, "repair");
    expect(repaired.board?.choices).toBeUndefined();
    expect(repaired.board?.waiting?.items).toEqual([]);
    const ended = applyBoardTrace(after, key, trace(2, { kind: "run_ended",
      outcome: { status: "released", released: true, usage: TOTAL } }).data, 4);
    expect(ended.board?.choices).toEqual([]);
    expect(ended.board?.waiting?.items).toEqual([]);
    const late = applyBoard(ended, cut, 4, "next");
    expect(late.board?.choices).toBeUndefined();
    expect(late.board?.waiting?.items).toEqual([]);
    expect(late.board?.streamHeads).toEqual([]);
  });

  test("switches generation only on a fresh cut, aborts old ranges and expires a pinned continuation", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchChat(client, CHAT, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    client.asked[0]!.answer({ ...page(), streamHeads: [{ ...head, textAt: 3 }] });
    await flush();
    const changed = trace(2);
    changed.data.generation = "g2";
    client.listener().events([changed], null);
    expect(client.asked[1]?.signal?.aborted).toBe(true);
    expect(client.asked[2]?.key).toBe("GET /api/v1/chats/:chat/board");
    const fresh = page();
    for (const list of [fresh.runs, fresh.watermarks, fresh.rows, fresh.streamHeads]) list[0]!.generation = "g2";
    client.asked[2]!.answer({ ...fresh, more: true, next: "older" });
    client.asked[1]!.answer({ ...part, from: 0, to: 3, text: "old" });
    await flush();
    timers.advance(10);
    expect(seen.at(-1)?.streams?.get(head)).toBeNull();
    expect(seen.at(-1)?.model.board?.runs[0]?.generation).toBe("g2");
    seen.at(-1)!.next();
    expect(client.asked[3]?.query.cursor).toBe("older");
    client.asked[3]!.answer({ ...fresh, gaps: [{ reason: "expired" }] });
    await flush();
    expect(client.asked[4]?.query.cursor).toBeUndefined();
    client.asked[4]!.answer(fresh);
    await flush();
    timers.advance(10);
    expect(seen.at(-1)?.problem).toBeNull();
    stop();
  });

  test("invalid Unicode or conflicting overlaps reset rather than overwrite", async () => {
    for (const bad of [delta(1, "z"), delta(0, "\ud83d")]) {
      const client = heldClient();
      const timers = manualTimers();
      const seen: BoardWatch[] = [];
      const stop = watchChat(client, CHAT, timers, w => seen.push(w), held(10));
      client.listener().attached?.();
      client.asked[0]!.answer(page());
      await flush();
      timers.advance(10);
      const initial = seen.at(-1);
      client.listener().events([delta(0, "ab"), bad], null);
      expect(client.asked[1]?.key).toBe("GET /api/v1/chats/:chat/board");
      expect(initial?.streams?.get(head)).toBeNull();
      client.asked[1]!.answer(page());
      await flush();
      timers.advance(10);
      expect(seen.at(-1)?.streams?.get(head)?.text).toBe("");
      stop();
    }
  });

  test("quiet attached history stays current without polling and suspension still retires it", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchChat(client, CHAT, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    const idle: BoardRead = { ...page(), activeComplete: true, runs: [], streamHeads: [], rows: [], watermarks: [],
      gaps: [{ reason: "removed" }], more: true, next: "older" };
    client.asked[0]!.answer(idle);
    await flush();
    timers.advance(10);
    timers.advance(60_000);
    expect(seen.at(-1)?.stale).toBe(false);
    expect(client.asked).toHaveLength(1);
    seen.at(-1)!.next();
    client.asked[1]!.answer({ ...idle, activeComplete: undefined, more: false, next: undefined });
    await flush();
    timers.advance(10);
    timers.advance(60_000);
    expect(seen.at(-1)?.model.board?.activeComplete).toBe(true);
    expect(seen.at(-1)?.stale).toBe(false);
    client.listener().suspended?.("disconnected");
    expect(seen.at(-1)?.stale).toBe(true);
    client.listener().reset();
    client.asked[2]!.answer({ ...idle, activeComplete: false });
    await flush();
    timers.advance(10);
    timers.advance(60_000);
    expect(seen.at(-1)?.stale).toBe(true);
    expect(client.asked).toHaveLength(3);
    stop();
  });

  test("silence disables controls, then refusal clears a pending expansion and stops recovery", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchChat(client, CHAT, timers, w => seen.push(w), () => ({ ...held(10)(), silenceMs: 50 }));
    client.listener().attached?.();
    client.asked[0]!.answer(page());
    await flush();
    client.listener().reset();
    client.asked[1]!.answer(page());
    await flush();
    timers.advance(10);
    expect(seen.at(-1)?.stale).toBe(false);
    timers.advance(50);
    const view = seen.at(-1)!;
    expect(view.stale).toBe(true);
    const row = boardOf(view.model).rows[0]!;
    const pending = view.whole!.read(row, "event", new AbortController().signal);
    client.listener().refused("forbidden");
    expect(client.asked[2]?.signal?.aborted).toBe(true);
    client.asked[2]!.answer(page());
    await expect(pending).rejects.toThrow();
    client.listener().events([trace(3)], { from: 1, to: 2 });
    expect(client.asked).toHaveLength(3);
    expect(seen.at(-1)?.model).toEqual(EMPTY_LIVE);
    stop();
  });

  test("only the selected terminal record can report failure across nearby calls and a same-generation retry", async () => {
    const client = heldClient();
    const seen: (string | null)[] = [];
    const stop = watchJob(client, { id: RUN_FIRST, chat: CHAT }, w => seen.push(w.error));
    const target = { job: RUN_FIRST, rev: "end", run: RUN_FIRST, generation: key.generation };
    const job = { id: RUN_FIRST, scope: key.scope, target, state: "failed", started: T0, ended: T0 + 5, usage: TOTAL };
    const call = (seq: number, error: string) => trace(seq, { kind: "call_ended", call: 1, model: "one",
      usage: TOTAL, text: "", stop: "error", ms: 1, toolCalls: [], error });
    client.asked[0].answer({ job, lastCallError: "invalid" });
    await flush();
    expect(seen.at(-1)).toBe("invalid");
    const wrong = call(4, "other");
    wrong.data.scope = { ...key.scope, session: "other" };
    const older = call(2, "key");
    older.data.attempt = 1;
    client.listener().events([wrong, older, call(3, "unverified")], null);
    expect(seen.at(-1)).toBeNull();
    client.asked[1].answer({ job, lastCallError: null });
    await flush();
    expect(seen.at(-1)).toBeNull();

    client.listener().events([older], null);
    client.listener().events([trace(5, { kind: "run_started", run: "job", lead: "helper" })], null);
    client.asked[2].answer({ job, lastCallError: "credit" });
    await flush();
    expect(seen).not.toContain("credit");
    const retry = { ...job, target: { ...target, rev: "retry" } };
    client.asked[3].answer({ job: retry, lastCallError: null });
    await flush();
    expect(seen.at(-1)).toBeNull();
    client.listener().events([older], null);
    client.asked[4].answer({ job: retry });
    await flush();
    expect(seen.filter(Boolean)).toEqual(["invalid"]);
    client.listener().events([call(5, "timeout")], null);
    client.listener().refused("forbidden");
    expect(client.asked[5].signal?.aborted).toBeTrue();
    client.asked[5].answer({ job: retry, lastCallError: "timeout" });
    await flush();
    expect(seen.at(-1)).toBeNull();
    expect(client.asked.every(a => a.key.endsWith("/record"))).toBeTrue();
    stop();
  });

  test("the same job, scope and timestamps cannot transfer a failure across generations or loss", async () => {
    const client = heldClient();
    const seen: (string | null)[] = [];
    const stop = watchJob(client, { id: RUN_FIRST, chat: CHAT }, w => seen.push(w.error));
    const job = { id: RUN_FIRST, scope: key.scope, state: "failed", started: T0, ended: T0 + 10, report: "notes", usage: TOTAL };
    const target = { job: RUN_FIRST, run: RUN_FIRST, rev: "r", generation: key.generation };
    const fail = trace(4, { kind: "call_ended", call: 1, model: "one", usage: TOTAL, text: "", stop: "error",
      ms: 1, toolCalls: [], error: "interrupted" });
    client.listener().events([fail], null);
    client.asked[0].answer({ job });
    await flush();
    expect(seen.at(-1)).toBeNull();
    client.asked[1].answer({ job: { ...job, target } });
    await flush();
    expect(seen.at(-1)).toBeNull();
    client.listener().events([fail], null);
    client.asked[2].answer({ job: { ...job, target }, lastCallError: "key" });
    await flush();
    expect(seen.at(-1)).toBe("key");
    client.listener().events([], { from: 5, to: 7 });
    expect(seen.at(-1)).toBeNull();
    client.asked[3].answer({ job: { ...job, target: { ...target, generation: "another" } } });
    await flush();
    expect(client.asked[3].query).toMatchObject({ generation: key.generation, session: SESSION, chat: CHAT, turn: RUN });
    client.listener().events([fail], null);
    expect(client.asked).toHaveLength(4);
    await flush();
    expect(seen.at(-1)).toBeNull();
    stop();
  });

  test("chatless job metadata skips trace and a pending request cannot outlive the last listener", async () => {
    const client = heldClient();
    const spent: number[] = [];
    const stop = watchJob(client, { id: RUN_FIRST, chat: null }, w => { if (w.spent) spent.push(w.spent.calls); });
    expect(client.asked[0]?.key).toBe("GET /api/v1/jobs/:job/record");
    client.asked[0]!.answer({ job: { id: RUN_FIRST, scope: { user: USER, session: SESSION }, state: "running", usage: TOTAL } });
    await flush();
    expect(spent).toEqual([TOTAL.calls]);
    client.listener().reset();
    stop();
    expect(client.asked[1]?.signal?.aborted).toBe(true);
  });
});

describe("scanned gaps and recovery budgets", () => {
  test("one pinned seek advances past an empty filtered page, exposing the missing span separately", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchRun(client, key, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    client.asked[0]!.answer(page(3));
    await flush();
    client.listener().events([trace(8)], null);
    client.asked[1]!.answer({ ...page(5), rows: [], more: true, next: "continuation",
      gaps: [{ ...key, from: 4, to: 5, reason: "removed" }] });
    await flush();
    expect(client.asked[2]?.query).toMatchObject({ from: 4, generation: "g1", cursor: "continuation" });
    client.asked[2]!.answer({ ...page(7), rows: [] });
    await flush();
    timers.advance(10);
    const board = boardOf(seen.at(-1)!.model, false);
    expect(board.heads[0]).toMatchObject({ scanned: 8, covered: 3 });
    expect(board.commands).toEqual([]);
    expect(board.gaps[0]?.reason).toBe("removed");
    stop();
  });

  test("an unavailable catalog range leaves the hole until a positioned piece covers it", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchRun(client, key, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    client.asked[0]!.answer(page());
    await flush();
    client.listener().events([delta(1, "1")], null);
    client.asked[1]!.answer({ ...part, scope: { ...path, attempt: undefined }, from: 0, to: 0, unavailable: "unknown" });
    await flush();
    timers.advance(10);
    const streams = seen.at(-1)?.streams;
    expect(streams?.get(head)).toMatchObject({ missing: true, text: "" });
    client.listener().events([delta(0, "A")], null);
    expect(streams?.get(head)).toMatchObject({ missing: false, text: "A1" });
    expect(client.asked.length).toBe(2);
    client.listener().events([delta(3, "3"), delta(2, "2")], null);
    client.asked[2]!.answer({ ...part, from: 2, to: 2, unavailable: "unknown" });
    await flush();
    expect(streams?.get(head)).toMatchObject({ missing: false, text: "A123" });
    stop();
  });

  test("a stale range retries one clean snapshot and stops on the second refusal", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchRun(client, key, timers, w => seen.push(w), held(10));
    client.listener().attached?.();
    for (const offset of [0, 2]) {
      client.asked[offset]!.answer({ ...page(), streamHeads: [{ ...head, textAt: 4 }] });
      await flush();
      client.asked[offset + 1]!.answer({ ...part, from: 0, to: 0, unavailable: "stale" });
      await flush();
    }
    timers.advance(10);
    expect(client.asked).toHaveLength(4);
    expect(seen.at(-1)?.problem).toBe("stale");
    stop();
  });

  test("a deadline aborts the read, including a late answer", async () => {
    const client = heldClient();
    const timers = manualTimers();
    const seen: BoardWatch[] = [];
    const stop = watchRun(client, key, timers, w => seen.push(w), () => ({ ...held(10)(), readMs: 50 }));
    client.listener().attached?.();
    timers.advance(50);
    expect(client.asked[0]?.signal?.aborted).toBe(true);
    client.asked[0]!.answer(page());
    await flush();
    expect(seen.at(-1)?.model.board).toBeUndefined();
    stop();
  });
});

test("two mounted views share one watch, closed rows read nothing and navigation tears down an expansion", async () => {
  const dom = openPage();
  const root = document.createElement("div");
  const client = heldClient();
  const timers = manualTimers();
  const app: UiApp = {
    client, timers, shell: "web", route: createStore({ page: "live" }),
    go() {}, keptHost() { throw new Error(); }, kept() { throw new Error(); },
  };
  function Item({ value, item, open }: { value: BoardProps; item: BoardItem; open: boolean }) {
    const live = useStreamed(value.streams, item.stream);
    const whole = useWhole(value.whole, item, open);
    return h("span", {}, whole.text ?? live?.text ?? item.kind);
  }
  function View({ chat, open }: { chat: string; open: boolean }) {
    const value = useBoard({ chat });
    const item = value.board.rows[0];
    return item ? h(Item, { value, item, open }) : null;
  }
  const mount = (chat: string, open: boolean) => act(() => render(h(AppContext.Provider, { value: app },
    h(View, { chat, open }), h(View, { chat, open: false })), root));
  try {
    await mount(CHAT, false);
    client.listener().attached?.();
    expect(client.asked.length).toBe(1);
    await act(async () => {
      client.asked[0]!.answer(page());
      await flush();
      client.listener().events([delta(0, "wind")], null);
      timers.advance(100);
    });
    expect(root.textContent).toBe("windwind");
    expect(client.asked.length).toBe(1);
    await mount(CHAT, true);
    expect(client.asked[1]?.key).toBe("GET /api/v1/runs/:run/whole");
    await mount("chat-next", true);
    client.listener().attached?.();
    expect(client.asked[1]?.signal?.aborted).toBe(true);
    expect(root.textContent).toBe("");
    expect(client.asked[2]?.params.chat).toBe("chat-next");
  } finally {
    await act(() => render(null, root));
    dom.close();
  }
  expect(client.asked.at(-1)?.signal?.aborted).toBe(true);
  expect(() => client.listener()).toThrow();
});

test("complete fields are cached by immutable revision within a bounded selection", async () => {
  const client = heldClient();
  const timers = manualTimers();
  const seen: BoardWatch[] = [];
  const stop = watchRun(client, key, timers, w => seen.push(w), () => ({ ...held(10)(), pieceBytes: 4 }));
  client.listener().attached?.();
  client.asked[0]!.answer(page());
  await flush();
  timers.advance(10);
  const view = seen.at(-1)!;
  const base = boardOf(view.model).rows[0]!;
  const signal = new AbortController().signal;
  function read(rev: string) {
    const detail = { space: path.space, kind: "trace", id: "row", rev, digest: rev };
    return view.whole!.read({ ...base, detail, truncated: [{ field: "event", size: 4, ref: detail }] }, "event", signal);
  }
  for (const rev of ["a", "b", "a"]) {
    const request = read(rev);
    const last = client.asked.at(-1)!;
    expect(last.query.rev).toBe(rev);
    last.answer({ ...part, revision: rev, seq: 1, field: "event", from: 0, to: 4, text: "wind" });
    expect((await request).text).toBe("wind");
    expect((await read(rev)).text).toBe("wind");
  }
  expect(client.asked).toHaveLength(4);
  stop();
});

test("the open job shows the terminal code and removes it when the next record has no proof", async () => {
  const dom = openPage();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const client = heldClient();
  const app: UiApp = { client, timers: manualTimers(), shell: "web", route: createStore({ page: "jobs" }),
    go() {}, keptHost() { throw Error(); }, kept() { throw Error(); } };
  const job = { id: key.run, scope: key.scope, started: T0, ended: T0 + 5, state: "failed", agent: "helper",
    target: { job: key.run, run: key.run, rev: "job-rev", generation: key.generation },
    brief: "waves", startedBy: "user", usage: TOTAL, report: "timeout" };
  const show = async (stamp: number, lastCallError: string | null) => {
    await act(() => render(h(AppContext.Provider, { value: app }, h(JobOpen, {
      chat: CHAT, id: job.id, stamp, onAgent() {}, onTurn() {}, onChanged() {},
    })), root));
    const record = client.asked.findLast(a => a.key.endsWith("/record"));
    if (!record) throw Error("missing record");
    await act(async () => { record.answer({ job, observation: null, lastCallError }); await flush(); });
  };
  try {
    await show(0, "invalid");
    expect(root.querySelector("[data-problem]")?.textContent).toBe("invalid");
    await show(1, null);
    expect(root.querySelector("[data-job-open]")).toBeTruthy();
    expect(root.querySelector("[data-problem]")).toBeNull();
    expect(client.asked.filter(a => a.key.endsWith("/record"))).toHaveLength(2);
    expect(client.asked.some(a => a.key === "GET /api/v1/jobs/:job")).toBeFalse();
  } finally {
    await act(() => render(null, root));
    dom.close();
  }
});

test("the open job pins work and a word to the observed execution, leaving a newer draft alone", async () => {
  const dom = openPage();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const client = heldClient();
  const timers = manualTimers();
  const app: UiApp = { client, timers, shell: "web", route: createStore({ page: "jobs" }),
    go() {}, keptHost() { throw Error(); }, kept() { throw Error(); } };
  const changes: string[] = [];
  const job = { id: key.run, scope: key.scope, started: T0, state: "running", agent: "helper",
    target: { job: key.run, run: key.run, rev: "job-rev", generation: key.generation },
    brief: "waves", startedBy: "user", usage: TOTAL };
  try {
    await act(() => render(h(AppContext.Provider, { value: app }, h(JobOpen, {
      chat: "elsewhere", id: job.id, stamp: 0, onAgent() {}, onTurn() {}, onChanged: next => changes.push(next.id),
    })), root));
    expect(client.asked[0].key).toBe("GET /api/v1/jobs/:job/record");
    const record = { job, observation: { job: job.id, scope: job.scope, press: { run: job.id, chat: CHAT, turn: RUN,
      epoch: path.epoch, generation: key.generation, rev: job.target.rev, attempt: path.attempt } } };
    await act(async () => { client.asked[0].answer(record); await flush(); });
    const cut = page();
    cut.runs[0].what = "job";
    client.listener().attached?.();
    const read = client.asked.find(a => a.key === "GET /api/v1/runs/:run/board");
    expect(read?.query).toMatchObject({ chat: CHAT, turn: RUN, generation: key.generation, session: SESSION });
    expect(client.asked.some(a => a.key === "GET /api/v1/jobs/:job")).toBeFalse();
    await act(async () => {
      read?.answer(cut);
      await flush();
      timers.advance(200);
    });
    const line = dom.document.querySelector("textarea");
    const say = dom.document.querySelectorAll("button").find(e => e.textContent === "Say it");
    if (!line || !say) throw Error("missing word");
    await act(() => { line.value = "tide"; line.dispatchEvent(new PageEvent("input")); });
    await act(() => say.click());
    const write = client.asked.find(a => a.key === "POST /api/v1/jobs/:job/word");
    const body = write?.body;
    if (!write || !isRecord(body) || !isRecord(body.press)) throw Error("missing press");
    expect(body).toMatchObject({ text: "tide", press: { generation: key.generation, epoch: path.epoch,
      rev: "live", attempt: path.attempt, run: job.id, chat: CHAT, turn: RUN } });
    await act(() => { line.value = "harbour"; line.dispatchEvent(new PageEvent("input")); });
    const receipt = { op: body.press.op, observed: "live", target: job.id, generation: key.generation,
      argsDigest: "pinned", requested: "say", state: "effective", affected: [], survivors: [] };
    await act(async () => { write.answer({ receipt, done: true, job }); await flush(); });
    expect(changes).toEqual([job.id]);
    expect(line.value).toBe("harbour");
    const refresh = client.asked.findLast(a => a.key.endsWith("/record"));
    expect(refresh?.query).toMatchObject({ generation: key.generation, session: SESSION, chat: CHAT, turn: RUN });
    await act(async () => { refresh?.answer(record); await flush(); });
    await act(() => say.click());
    const second = client.asked.findLast(a => a.key === "POST /api/v1/jobs/:job/word");
    if (!second || !isRecord(second.body) || !isRecord(second.body.press)) throw Error("missing second press");
    const op = second.body.press.op;
    await act(async () => { second.answer({ receipt: { ...receipt, op }, done: true }); await flush(); });
    expect(root.querySelector("[data-said]")).toBeNull();
    expect(changes).toEqual([job.id]);
    expect(line.value).toBe("harbour");
    await act(() => say.click());
    expect(client.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(2);
    const check = client.asked.at(-1);
    expect(check).toMatchObject({ key: "GET /api/v1/live/receipts/:op", params: { op } });
    await act(async () => { check?.answer({ receipt: { ...receipt, op } }); await flush(); });
    expect(line.value).toBe("harbour");
    expect(root.querySelector("[data-said]")).toBeNull();
    expect(root.querySelector("[data-receipt]")).toBeTruthy();
    expect(changes).toEqual([job.id]);
  } finally {
    await act(() => render(null, root));
    dom.close();
  }
  expect(client.asked.filter(a => a.key.endsWith("/record")).at(-1)?.signal?.aborted).toBeTrue();
});

test("inventory keeps one filtered page and aborts a coalesced refresh when dismissed", async () => {
  const client = heldClient(true);
  const views: JobsShown[] = [];
  const reader = readJobs(client, CHAT, next => views.push(next), { limit: 1, state: "running" });
  const row = { id: key.run, scope: key.scope, state: "running" };
  expect(client.asked[0].query).toMatchObject({ limit: 1, state: "running", chat: CHAT });
  client.asked[0].answer({ items: [row], next: "more" });
  await flush();
  views.at(-1)?.next?.();
  expect(client.asked[1].query.cursor).toBe("more");
  reader.refresh();
  reader.refresh();
  expect(client.asked).toHaveLength(2);
  client.asked[1].answer({ items: [{ ...row, id: "second" }], next: null });
  await flush();
  expect(views.at(-1)?.jobs?.map(job => job.id)).toEqual(["second"]);
  expect(client.asked).toHaveLength(3);
  reader.stop();
  expect(client.asked[2].signal?.aborted).toBeTrue();
  const count = views.length;
  client.asked[2].answer({ items: [row], next: null });
  await flush();
  expect(views).toHaveLength(count);
});

test("a chatless job repeats the exact threshold question and never falls back after cancellation", async () => {
  const client = heldClient();
  const target = { job: key.run, run: key.run, generation: key.generation, rev: "asking" };
  const job = { id: key.run, agent: "helper", scope: { user: USER, session: SESSION }, started: T0,
    brief: "waves", usage: TOTAL, target, asks: { at: 1, tokens: 3, target: { ...target, question: "q1", questionRev: "a" } } };
  const pending = jobPress({ ...job, state: "asking", startedBy: "user" }, "on",
    { chat: null, attempt: path.attempt, epoch: path.epoch, rev: target.rev, run: key.run, generation: key.generation });
  if (!pending) throw Error("missing");
  const stop = new AbortController();
  const sent = issueJob(client, pending, "", stop.signal, undefined, 7);
  expect(client.asked[0]).toMatchObject({ key: "POST /api/v1/jobs/:job/answer", params: { job: key.run },
    body: { go: "on", askAt: 7, question: "q1", questionRev: "a", press: pending.press } });
  client.asked[0].answer({ done: false });
  await sent;
  stop.abort();
  await expect(issueJob(client, pending, "", stop.signal)).rejects.toThrow();
  expect(client.asked).toHaveLength(1);
});

test("the job record pins each guarded switch, and retirement blocks a new press", async () => {
  const switches: ["cancel" | "pause" | "hold" | "release", JobView["state"]][] = [
    ["cancel", "asking"], ["pause", "running"], ["hold", "queued"], ["release", "held"],
  ];
  for (const [action, state] of switches) {
    const client = heldClient();
    const scope = { user: USER, session: SESSION };
    const run = state === "queued" || state === "held" ? undefined : key.run;
    const pin = { chat: null, attempt: "first", epoch: "e", rev: "r", generation: "g", run };
    const job = { id: key.run, agent: "helper", scope, state, started: T0, brief: "waves", usage: TOTAL,
      target: { job: key.run, run: run ?? null, generation: "g", rev: "r" } };
    const value = { ...job, startedBy: "user" };
    const observation = { job: key.run, scope, press: pin };
    let active = true;
    const read = readRecord(client, job.id, new AbortController().signal);
    client.asked[0].answer({ job: value, observation, lastCallError: null });
    const { job: shown, observation: verified } = await read;
    const controls = jobControls(client, shown, verified, () => active);
    const pending = jobPress(shown, action, observedJob(shown, controls));
    if (!pending) throw Error("press");
    const signal = new AbortController().signal;
    const sent = issueJob(client, pending, "", signal, controls);
    expect(client.asked[1]).toMatchObject({ key: "POST /api/v1/jobs/:job/" + action, params: { job: key.run },
      query: { ...pin, chat: undefined, op: pending.press.op } });
    client.asked[1].answer({});
    await sent;
    active = false;
    expect(observedJob(shown, controls)).toBeUndefined();
    await expect(issueJob(client, pending, "", signal, controls)).rejects.toThrow("stale");
    expect(client.asked).toHaveLength(2);
  }
});

test("the selected Jobs page keeps a pending press through reconnect and rejects replacement", async () => {
  const dom = openPage();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const client = heldClient();
  const app: UiApp = { client, timers: manualTimers(), shell: "web", route: createStore({ page: "jobs" }),
    go() {}, keptHost() { throw Error(); }, kept() { throw Error(); } };
  const job = { id: key.run, scope: { user: USER, session: SESSION }, started: T0, state: "queued", agent: "helper",
    target: { job: key.run, run: null, rev: "placed", generation: "first" },
    brief: "waves", startedBy: "user", usage: TOTAL };
  const press = { chat: null, attempt: "one", epoch: "e", rev: "placed", generation: "first" };
  const record = { job, observation: { job: job.id, scope: job.scope, press } };
  const changes: string[] = [];
  const load = (value: unknown) => act(async () => {
    client.asked.findLast(a => a.key.endsWith("/record"))?.answer(value);
    await flush();
  });
  try {
    await act(() => render(h(AppContext.Provider, { value: app }, h(JobOpen, { chat: null, id: job.id, stamp: 0,
      onAgent() {}, onTurn() {}, onChanged: next => changes.push(next.id) })), root));
    await load(record);
    const hold = dom.document.querySelectorAll("button").find(b => b.textContent === "Hold");
    if (!hold) throw Error("hold");
    await act(() => hold.click());
    const sent = client.asked.find(a => a.key.endsWith("/hold"));
    expect(sent?.query).toMatchObject({ generation: press.generation, epoch: press.epoch, rev: press.rev, attempt: press.attempt });
    await act(() => client.listener().reset());
    expect(sent?.signal?.aborted).toBeTrue();
    await load(record);
    const op = sent?.query.op;
    if (typeof op !== "string" || !op) throw Error("operation");
    const lookup = client.asked.find(a => a.key.endsWith("/receipts/:op"));
    expect(lookup?.params.op).toBe(op);
    const receipt = { op, generation: "first", observed: "placed", requested: "pauseJob", target: job.id, argsDigest: "one" };
    await act(async () => {
      sent?.answer({ job, done: true, receipt: { ...receipt, state: "effective" } });
      lookup?.answer({ receipt: { ...receipt, state: "pending" } });
      await flush();
    });
    expect(changes).toEqual([]);
    expect(root.querySelector("[data-problem]")?.textContent).toContain("pending");
    await act(() => client.listener().reset());
    await load({ ...record, job: { ...job, target: { ...job.target, generation: "later" } } });
    expect(root.querySelector("[data-job-open]")).toBeNull();
    expect(client.asked.filter(a => a.key.startsWith("POST"))).toHaveLength(1);
    expect(client.asked.filter(a => a.key.endsWith("/receipts/:op"))).toHaveLength(1);
  } finally {
    await act(() => render(null, root));
    dom.close();
  }
});

test("only a matching active job record may supply controls and only the failed execution supplies its error", async () => {
  const client = heldClient();
  const target = { job: key.run, run: key.run, generation: key.generation, rev: "on" };
  const job = { id: key.run, scope: key.scope, started: T0, state: "running", target, usage: TOTAL };
  const press = { run: key.run, generation: key.generation, rev: "on", chat: CHAT, turn: RUN, epoch: path.epoch, attempt: path.attempt };
  const observation = { job: job.id, scope: key.scope, press };
  const take = async (reply: unknown) => {
    const read = readRecord(client, key.run, new AbortController().signal, key.scope, key.generation);
    client.asked.at(-1)?.answer(reply);
    return read;
  };
  for (const invalid of [null, { ...observation, job: "elsewhere" }, { ...observation, scope: { ...job.scope, user: "other" } },
    ...[{ run: "other" }, { generation: "prior" }, { rev: "old" }, { chat: null }, { attempt: "" }, { epoch: "" }]
      .map(change => ({ ...observation, press: { ...press, ...change } }))]) {
    const view = await take({ job, observation: invalid, lastCallError: "other" });
    expect(view.observation).toBeUndefined();
    expect(view.error).toBeNull();
  }
  const selected = await take({ job, observation });
  const issuer = new AbortController();
  const owner = jobControls(client, selected.job, selected.observation, () => true);
  const controls = jobControls(client, selected.job, selected.observation, () => true, { ...owner, signal: issuer.signal });
  expect(observedJob(selected.job, controls)).toEqual(press);
  expect(controls.approval?.(selected.job, { id: "q", agent: "helper", tool: "t", lane: "l",
    args: {}, asked: T0, state: "waiting", answer: null })).toBeUndefined();
  issuer.abort();
  expect(observedJob(selected.job, controls)).toBeUndefined();
  const prefix = "a".repeat(PAGE_DEFAULTS.filePieceBytes - 1);
  const terminal = { ...job, state: "failed", ended: T0 + 1, report: "key" };
  for (const lastCallError of [prefix + "🌊", "arbitrary text", null, ""]) {
    expect((await take({ job: terminal, observation, lastCallError })).error).toBeNull();
  }
  expect((await take({ job: { ...job, state: "failed" }, lastCallError: "key" })).error).toBeNull();
  const failed = await take({ job: terminal, observation, lastCallError: "key" });
  expect(failed.error).toBe("key");
  expect(failed.observation).toBeUndefined();
  expect(client.asked.every(a => a.key.endsWith("/record"))).toBeTrue();
});
