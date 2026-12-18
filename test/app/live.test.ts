// The live hub: a page follows a chat's events over the socket and gets them in order, and only that
// chat's; a page that falls behind gets fewer, newer updates when it reads again, and the publisher
// never waits for it. Only the kinds the declaration holds are published, each with its data. The
// socket tests start the server in-process on a free loopback port.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { StockTraceRecord, TracePort } from "../../src/app/live";
import type { StreamPiece, TraceRecord } from "../../src/shared/host-contracts";
import type { App, LiveBatch, LiveData, LiveEvent, LivePublish, RunningServer } from "../../src/app";
import { LIVE_KINDS, LIVE_PATH, LIVE_PROTOCOL, LIVE_TOKEN_ENDED, LiveHub, problemsOf, TOKEN_PROTOCOL_PREFIX } from "../../src/app";
import { gatherLiveKinds, LIVE_JOBS, LIVE_SOCKET, liveSockets, liveTrace } from "../../src/app/live";
import { liveKind as eventKind, shape as eventShape } from "../../src/app";
const TALK_KIND = eventKind("talk", { data: eventShape.object({ talk: eventShape.text(), say: eventShape.text(), text: eventShape.optional(eventShape.text()), agent: eventShape.optional(eventShape.text()) }), does: "Test stream" });
import { isRecord } from "../../src/shared/json";
import { type Bed, makeBed, makeKey, rawSocket } from "./helpers";

/** A reader that takes what it is given until told it is full. */
function reader(): { batches: LiveBatch[]; full: boolean; take(batch: LiveBatch): boolean } {
  const out = {
    batches: [] as LiveBatch[],
    full: false,
    take(batch: LiveBatch): boolean {
      out.batches.push(batch);
      return !out.full;
    },
  };
  return out;
}

/** A piece of a model call's text as it streams, the `i`th. */
function delta(i: number, text = `The tide comes in over the harbor wall, piece ${i}.`) {
  return { kind: "delta", data: { run: "turn-harbor", agent: "author-1", call: 1, text, at: i } } satisfies LivePublish<"delta">;
}

/** A record of RPH's trace as the turn lane publishes it. */
const RECORD: LiveData<"trace"> = {
  seq: 1,
  run: "turn-harbor",
  scope: { user: "user-owner", chat: "chat-a", session: "session-1", turn: "turn-harbor" },
  at: 0,
  agent: { id: "author-1", definition: "author" },
  event: { kind: "intent", text: "The keeper answers the knock, and the stranger asks for the ferryman." },
};

describe("the live hub", () => {
  const hub = () => new LiveHub({ queueEvents: 5, now: () => 0 });

  test("a reader that keeps up gets every event as it is published, in order, and only its chat's", () => {
    const live = hub();
    const r = reader();
    live.follow("chat-a", r);
    for (let i = 0; i < 20; i++) {
      live.publish("chat-a", delta(i));
      live.publish("chat-b", delta(i));
    }
    expect(r.batches).toHaveLength(20);
    expect(r.batches.flatMap((b) => b.events.map((e) => [e.chat, e.seq, e.data]))).toEqual(Array.from({ length: 20 }, (_, i) => ["chat-a", i + 1, delta(i).data]));
  });

  test("a reader that falls behind is given, when it is ready, only the newest state push", () => {
    const live = hub();
    const r = reader();
    const following = live.follow("chat-a", r);
    r.full = true;
    for (let i = 0; i < 100; i++) live.publish("chat-a", { kind: "state", data: {} });
    live.publish("chat-a", delta(1));
    expect(r.batches).toHaveLength(1);
    r.full = false;
    following.ready();
    expect(r.batches).toHaveLength(2);
    expect(r.batches[1]?.events.map((e) => [e.seq, e.kind, e.key])).toEqual([
      [100, "state", "state"],
      [101, "delta", undefined],
    ]);
  });

  test("past its limit, a slow reader's oldest other events are dropped and named, and the newest kept in order", () => {
    const live = hub();
    const r = reader();
    const following = live.follow("chat-a", r);
    r.full = true;
    for (let i = 0; i < 20; i++) live.publish("chat-a", delta(i));
    following.ready();
    const last = r.batches.at(-1);
    expect(last?.missed).toEqual({ from: 2, to: 15 });
    expect(last?.events.map((e) => e.seq)).toEqual([16, 17, 18, 19, 20]);
  });

  test("publishing to a chat nobody follows, or after a reader stopped, reaches no one and still counts", () => {
    const live = hub();
    const r = reader();
    const following = live.follow("chat-a", r);
    following.stop();
    expect(live.readers("chat-a")).toBe(0);
    expect(live.publish("chat-a", delta(0)).seq).toBe(1);
    expect(r.batches).toEqual([]);
  });

  test("publishing a kind the declaration does not hold throws, and each declared kind reaches a follower with its data", () => {
    const live = hub();
    const r = reader();
    live.follow("chat-a", r);
    // A caller the types would stop: a kind made up where it is published.
    const invented = { kind: "agent.text", data: { text: "a line no page was told of" } } as unknown as LivePublish;
    expect(() => live.publish("chat-a", invented)).toThrow('carries no "agent.text" events');
    expect(live.seq("chat-a")).toBe(0);
    expect(r.batches).toEqual([]);

    const each: LivePublish[] = [
      { kind: "trace", data: RECORD },
      delta(1),
      { kind: "reply", data: { run: "turn-harbor", from: 0, text: "The door opens on a wet night." } },
      { kind: "reply", data: { run: "turn-harbor", line: 0, progress: "Weighing what the stranger wants." } },
      { kind: "released", data: { run: "turn-harbor", at: 1_700 } },
      { kind: "state", data: {} },
      { kind: "handler_failed", data: { op: "pay", error: "The purse named holds no coin.", turn: "turn-harbor", change: 7 } },
    ];
    for (const event of each) live.publish("chat-a", event);
    expect(new Set<string>(each.map((e) => e.kind))).toEqual(new Set(Object.keys(LIVE_KINDS)));
    expect(r.batches.flatMap((b) => b.events.map((e) => ({ kind: e.kind, key: e.key, data: e.data }))) as unknown[]).toEqual(each.map((e) => ({ kind: e.kind, key: e.kind === "state" ? "state" : undefined, data: e.data })));
  });
});

const source = {
    attempt: 1,
  run: "run-a", scope: { user: "guest", chat: "chat-a", session: "session-a" },
  path: { space: "world", branch: "main", epoch: "one" }, generation: "g1",
};

function piece(seq: number, textAt: number, text: string, agent = "lead") {
  return { ...source, agent, call: 1, at: seq, attempt: 1, fromSeq: seq, toSeq: seq, text, textAt } satisfies StreamPiece;
}

describe("paired live delivery", () => {
  const legacy: TracePort = { event() {}, delta() {}, async flush() {} };

  test("one delayed reader joins only adjacent matching slices without slowing another", () => {
    const hub = new LiveHub({ queueEvents: 12, now: () => 0 });
    const slow = reader();
    const fast = reader();
    const following = hub.follow("chat-a", { ...slow, writable: () => !slow.full });
    const open = hub.follow("chat-a", fast);
    slow.full = true;
    const port = liveTrace(hub, legacy, () => true);
    port.stream(piece(1, 0, "A🌊"));
    port.stream(piece(2, 1, "🌊B"));
    port.stream({ ...piece(3, 4, "C"), thinking: "🌑", thinkingAt: 6 });
    port.stream({ ...piece(4, 5, "D"), thinking: "E", thinkingAt: 8 });
    port.stream(piece(5, 0, "x", "other"));
    port.stream(piece(6, 6, "F"));
    port.stream({ ...piece(7, 0, "G"), attempt: 2 });
    port.record({ ...source, seq: 8, at: 8, event: { kind: "tried_again", call: 1, how: "now" } });
    port.stream({ ...piece(9, 1, "H"), attempt: 2 });
    port.stream({ ...piece(10, 2, "I"), generation: "g2", attempt: 2 });
    expect(fast.batches.map((b) => b.events[0]?.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(slow.batches).toHaveLength(0);
    slow.full = false;
    following.ready();
    const batch = slow.batches[0]!;
    expect(batch.missed).toBeUndefined();
    expect(batch.events.map((e) => e.seq)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(batch.events[0]?.data).toEqual({ ...piece(4, 0, "A🌊BCD"), thinking: "🌑E", thinkingAt: 6, fromSeq: 1 });
    following.stop();
    open.stop();
    expect(hub.heldNow()).toEqual({ follows: 0, held: 0 });
  });

  test("completion permits guarded delivery only for admitted events", () => {
    const hub = new LiveHub({ queueEvents: 2, now: () => 0 });
    const accepted = reader();
    const denied = reader();
    let complete = false;
    let revoked = false;
    const a = hub.follow("chat-a", { ...accepted, writable: () => complete });
    const b = hub.follow("chat-a", { ...denied, writable: () => complete });
    const port = liveTrace(hub, legacy, {
      trace: target => !complete && target.kind === "run_started",
      delivery: target => !revoked && target.generation === source.generation,
    });
    const start = { ...source, seq: 1, at: 1, event: { kind: "run_started", run: "talk", lead: "pilot" } } satisfies StockTraceRecord;
    port.record(start);
    complete = true;
    port.record({ ...start, seq: 2 });
    a.ready();
    expect(accepted.batches).toMatchObject([{ events: [{ seq: 1, data: start }] }]);
    revoked = true;
    b.ready();
    expect(denied.batches).toEqual([{ chat: "chat-a", events: [], missed: { from: 1, to: 1 } }]);
    a.stop();
    b.stop();
    expect(hub.heldNow()).toEqual({ follows: 0, held: 0 });
  });

  test("replayed bytes, holes, conflicting bytes and revoked producer grants", () => {
    const hub = new LiveHub({ queueEvents: 8, now: () => 0 });
    const page = reader();
    const following = hub.follow("chat-a", page);
    let generation = "g1";
    const port = liveTrace(hub, legacy, (target) => target.generation === generation && target.path.epoch === "one");
    page.full = true;
    hub.publish("chat-a", { kind: "state", data: {} });
    port.stream(piece(1, 0, "🌊"));
    port.stream(piece(1, 0, "🌊"));
    port.stream(piece(2, 0, "other"));
    port.stream(piece(4, 12, "gap"));
    following.ready();
    expect(page.batches[1]?.events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(page.batches[1]?.missed).toEqual({ from: 2, to: 5, run: "run-a", generation, agent: "lead" });
    port.stream(piece(5, 15, "discard"));
    generation = "g2";
    port.stream(piece(6, 22, "stale"));
    port.stream({ ...piece(7, 0, "new"), generation });
    following.ready();
    expect(page.batches[2]?.missed).toEqual({ from: 6, to: 6 });
    expect(page.batches[2]?.events).toHaveLength(1);
    expect(JSON.stringify(page.batches)).not.toMatch(/discard|stale/);
    expect(() => port.stream({ ...piece(8, -1, "bad"), generation })).toThrow("live.trace");
    following.stop();
  });

  test("run, agent and talk queues share space and retain global transport order", () => {
    const hub = new LiveHub({ queueEvents: 2, now: () => 0, kinds: gatherLiveKinds([{ name: "talks", liveKinds: [TALK_KIND] }]) });
    const page = reader();
    const following = hub.follow("chat-a", page);
    const port = liveTrace(hub, legacy, () => true);
    page.full = true;
    hub.publish("chat-a", { kind: "state", data: {} });
    port.stream(piece(1, 0, "A"));
    port.stream(piece(2, 1, "B"));
    port.stream(piece(3, 0, "quiet", "helper"));
    port.stream(piece(4, 2, "C"));
    port.record({ ...source, seq: 5, at: 5, event: { kind: "player_answered", call: "ask", text: "a" } });
    port.stream(piece(6, 3, "D"));
    const talk = (agent: string, text: string) => TALK_KIND.publish(hub, "chat-a", { talk: "t", say: "thinking", agent, text });
    talk("lead", "one");
    talk("lead", "two");
    talk("helper", "three");
    TALK_KIND.publish(hub, "chat-a", { talk: "t", say: "finish" });
    hub.publish("chat-a", { kind: "reply", data: { run: "r", from: 3, text: "🌊" } });
    hub.publish("chat-a", { kind: "reply", data: { run: "r", from: 5, text: "C" } });
    following.ready();
    const batch = page.batches[1]!;
    expect(batch.missed).toEqual({ from: 2, to: 3, run: "run-a", generation: "g1", agent: "lead" });
    expect(batch.events.map((e) => e.seq)).toEqual([4, 5, 6, 7, 9, 10, 11, 13]);
    expect(batch.events[4]?.data).toMatchObject({ text: "onetwo" });
    expect(batch.events.at(-1)?.data).toEqual({ run: "r", from: 3, text: "🌊C" });
    following.stop();
  });

  test("paired chatless records are whitelisted and historic callbacks still reach the existing sink", async () => {
    const hub = new LiveHub({ queueEvents: 2, now: () => 0 });
    const other = reader();
    const page = reader();
    hub.follow("chat-a", other);
    hub.follow(LIVE_JOBS, page);
    const calls: string[] = [];
    const port = liveTrace(hub, {
      event(r: { run: string }) { calls.push(r.run); }, delta(d: { agent: string }) { calls.push(d.agent); }, async flush() { calls.push("flush"); },
    }, (target) => target.scope.chat === undefined && target.scope.session === "job");
    const base = { ...source, at: 2, scope: { user: "guest", session: "job" } };
    const ref = { space: "world", kind: "result", id: "public", rev: "1", digest: "d" };
    const result = { content: [], details: { private: true }, data: { private: true }, boundary: "private" };
    const record = {
      ...base, seq: 1, sources: [{ ...ref, id: "private" }], membershipRev: "private",
      event: { kind: "tool_ended", invocation: "a", resultRef: ref, callId: "c", tool: "list", result,
        clean: true, endedRun: false, ms: 1, receipts: ["private"] },
    };
    const tool: StockTraceRecord = { ...record, event: { ...record.event, kind: "tool_ended" } };
    port.record(tool);
    port.record({ ...base, seq: 2, event: { kind: "tool_started", invocation: null, callId: "c", tool: "list", args: { private: true } } });
    port.record({ ...base, seq: 3, event: { kind: "runs_on", call: 1, effort: "high" } });
    port.stream({ ...piece(4, 0, "A"), scope: base.scope });
    port.record({ ...base, seq: 5, event: { kind: "window_changed", window: "w", life: "chat", op: "members", members: { removed: ["private"] } } });
    port.stream(piece(5, 1, "private"));
    port.event({ ...base, seq: 6, event: { kind: "paused", call: 1 } });
    port.delta(delta(1).data);
    await port.flush();
    expect(calls).toEqual(["run-a", "author-1", "flush"]);
    expect(other.batches).toEqual([]);
    expect(page.batches).toHaveLength(5);
    expect(JSON.stringify(page.batches)).not.toContain("private");
    expect(page.batches[0]?.events[0]?.data).toMatchObject({ event: { invocation: "a", resultRef: ref, result: { content: [] } } });
    expect(page.batches[1]?.events[0]?.data).toMatchObject({ event: { invocation: null, args: null } });
    for (const batch of page.batches) expect(problemsOf(LIVE_SOCKET.answers, { type: "events", ...batch })).toEqual([]);
    expect(() => hub.publish("chat-b", { kind: "trace", data: RECORD })).toThrow("live.scope");
  });
});

describe("the live socket", () => {
  let bed: Bed;
  let app: App;
  let server: RunningServer;
  let token: string;

  beforeEach(async () => {
    bed = await makeBed();
    app = await bed.open();
    server = await app.start();
    token = await makeKey(app, "web");
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("a page follows a chat's events in order, and only that chat's", async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}${LIVE_PATH}`, [LIVE_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${token}`]);
    const got: LiveEvent[] = [];
    const following = Promise.withResolvers<number>();
    const all = Promise.withResolvers<void>();
    socket.addEventListener("message", (message) => {
      const body = JSON.parse(String(message.data)) as { type: string; seq?: number; events?: LiveEvent[] };
      if (body.type === "following") following.resolve(body.seq ?? -1);
      for (const event of body.events ?? []) got.push(event);
      if (got.length >= 200) all.resolve();
    });
    await new Promise<void>((resolve) => socket.addEventListener("open", () => resolve()));
    expect(socket.protocol).toBe(LIVE_PROTOCOL);
    app.live.publish("chat-a", { kind: "trace", data: RECORD });
    socket.send(JSON.stringify({ op: "follow", chat: "chat-a" }));
    expect(await following.promise).toBe(1);
    for (let i = 0; i < 200; i++) {
      app.live.publish("chat-a", delta(i));
      app.live.publish("chat-b", delta(i));
    }
    await all.promise;
    socket.close();
    expect(got.map((e) => e.chat)).toEqual(Array.from({ length: 200 }, () => "chat-a"));
    expect(got.map((e) => e.seq)).toEqual(Array.from({ length: 200 }, (_, i) => i + 2));
    expect(got.map((e) => e.data)).toEqual(Array.from({ length: 200 }, (_, i) => delta(i).data));
  });

  test("every message the hub sends a page is one its declaration holds", async () => {
    // A page on the socket: following begun, what it sent refused, and an event of every kind.
    const p = await page(server, token);
    const following = p.next("following");
    p.socket.send(JSON.stringify({ op: "follow", chat: "chat-a" }));
    await following;
    const refused = p.next("refused");
    p.socket.send(JSON.stringify({ op: "wave", chat: "chat-a" }));
    await refused;
    const each: LivePublish[] = [
      { kind: "trace", data: RECORD },
      delta(1),
      { kind: "reply", data: { run: "turn-harbor", from: 0, text: "The door opens on a wet night." } },
      { kind: "reply", data: { run: "turn-harbor", line: 0, progress: "Weighing what the stranger wants." } },
      { kind: "released", data: { run: "turn-harbor", at: 1_700 } },
      { kind: "state", data: {} },
      { kind: "handler_failed", data: { op: "pay", error: "The purse named holds no coin.", turn: "turn-harbor", change: 7 } },
    ];
    for (const event of each) app.live.publish("chat-a", event);
    const eventsOf = (messages: readonly Record<string, unknown>[]): unknown[] => messages.flatMap((m) => (m.type === "events" && Array.isArray(m.events) ? m.events : []));
    while (eventsOf(p.messages).length < each.length) await p.next("events");
    p.socket.close();
    // A reader that fell behind, given its catch-up with what was dropped named: the message the socket sends, as the reader takes it.
    const hub = new LiveHub({ queueEvents: 2, now: () => 0 });
    const taken: string[] = [];
    let full = true;
    const slow = hub.follow("chat-a", { take: (_batch, message) => (taken.push(message), !full) });
    for (let i = 0; i < 6; i++) hub.publish("chat-a", delta(i));
    full = false;
    slow.ready();
    const sent = [...p.messages, ...taken.map((message): Record<string, unknown> => JSON.parse(message))];
    expect(sent.map((m) => ({ type: m.type, problems: problemsOf(LIVE_SOCKET.answers, m) }))).toEqual(sent.map((m) => ({ type: m.type, problems: [] })));
    expect(new Set(sent.map((m) => m.type))).toEqual(new Set(["following", "refused", "events"]));
    expect(sent.filter((m) => m.missed !== undefined).map((m) => m.missed)).toEqual([{ from: 2, to: 4 }]);
    expect(new Set(eventsOf(sent).map((e) => (isRecord(e) ? e.kind : null)))).toEqual(new Set(Object.keys(LIVE_KINDS)));
  });

  test("a trace record with RPH's new fields, a tool's permission and a call's start, a request by part and what an agent did to its window, reaches a page whole", async () => {
    // Records as RPH gives them, typed by RPH's own trace types: a call's start in its tool calls, the permission a write ran under, the pictures a request could not carry; and what RPH tells of the use of the models: what an agent's calls are for and what it was handed, a request by part, what a call asked of the cache, and a change to an agent's own window.
    const usage = { calls: 1, input: 40, cacheRead: 0, cacheWrite: 0, output: 12 };
    const records: TraceRecord[] = [
      { ...RECORD, seq: 2, event: { kind: "call_ended", call: 1, model: "model-harbor", text: "", toolCalls: [{ id: "call-1", name: "ledger_write", args: { entry: "Two casks short." }, began: 1_700 }, { id: "call-2", name: "ledger_read", args: {} }], stop: "toolUse", usage, ms: 900 } },
      { ...RECORD, seq: 3, event: { kind: "tool_ended", callId: "call-1", tool: "ledger_write", result: { content: [{ type: "text", text: "Written." }] }, clean: true, endedRun: false, ms: 4, permission: { lane: "ledger", setting: "confirm", answer: { go: false, reason: "Not tonight." } } } },
      { ...RECORD, seq: 4, event: { kind: "tool_ended", callId: "call-2", tool: "web_fetch", result: { content: [{ type: "text", text: "Fetched." }] }, clean: true, endedRun: false, ms: 9, permission: { lane: "external", setting: "auto" } } },
      { ...RECORD, seq: 5, event: { kind: "prompt_notices", notices: [], pictures: [{ message: 3, count: 2 }] } },
      { ...RECORD, seq: 6, event: { kind: "agent_started", definition: "tallyman", connection: "conn-harbor", model: "model-harbor", session: "session-quay", given: ["ledger:week"], operation: "sub", for: "Count the casks.", sent: [{ name: "ledger:week", tokens: 310, from: "caller" }], api: "harbor-messages" } },
      { ...RECORD, seq: 7, event: { kind: "call_started", call: 1, connection: "conn-harbor", model: "model-harbor", messages: 2, tools: 1, toolTokens: 90, openingTokens: 400, parts: [{ part: "opening", chars: 1_600, tokens: 400 }, { part: "given", name: "ledger:week", chars: 1_240, tokens: 310 }, { part: "brief", chars: 64, tokens: 16 }], sinceLast: 2_500 } },
      { ...RECORD, seq: 8, event: { kind: "call_ended", call: 1, model: "model-harbor", text: "Two short.", toolCalls: [], stop: "stop", usage, ms: 700, cache: { asked: "short", marks: [{ at: "system", index: 0, lifetime: "short" }], cold: true, cause: "lapsed" } } },
      { ...RECORD, seq: 9, event: { kind: "window", action: "let_go", items: [{ id: "call:call-2", tokens: 1_200 }], sparedTokens: 1_200, costTokens: 1_500 } },
    ];
    const p = await page(server, token);
    const following = p.next("following");
    p.socket.send(JSON.stringify({ op: "follow", chat: "chat-a" }));
    await following;
    for (const record of records) app.live.publish("chat-a", { kind: "trace", data: record });
    const eventsOf = (): Record<string, unknown>[] => p.messages.flatMap((m) => (m.type === "events" && Array.isArray(m.events) ? (m.events as Record<string, unknown>[]) : []));
    while (eventsOf().length < records.length) await p.next("events");
    p.socket.close();
    expect(eventsOf().map((e) => e.data)).toEqual(records);
    const sent = p.messages.filter((m) => m.type === "events");
    expect(sent.map((m) => problemsOf(LIVE_SOCKET.answers, m))).toEqual(sent.map(() => []));
  });
});

/** A page's live socket: what it was sent, and how it closed. */
async function page(server: RunningServer, token: string): Promise<{ socket: WebSocket; messages: Record<string, unknown>[]; closed: Promise<{ code: number; reason: string }>; next(type: string): Promise<Record<string, unknown>> }> {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}${LIVE_PATH}`, [LIVE_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${token}`]);
  const messages: Record<string, unknown>[] = [];
  let waiting: { type: string; resolve: (m: Record<string, unknown>) => void }[] = [];
  socket.addEventListener("message", (message) => {
    const body = JSON.parse(String(message.data)) as Record<string, unknown>;
    messages.push(body);
    for (const w of waiting) if (w.type === body.type) w.resolve(body);
    waiting = waiting.filter((w) => w.type !== body.type);
  });
  const closed = Promise.withResolvers<{ code: number; reason: string }>();
  socket.addEventListener("close", (e) => closed.resolve({ code: e.code, reason: e.reason }));
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => opened.resolve());
  await opened.promise;
  const next = (type: string): Promise<Record<string, unknown>> => {
    const got = Promise.withResolvers<Record<string, unknown>>();
    waiting.push({ type, resolve: got.resolve });
    return got.promise;
  };
  return { socket, messages, closed: closed.promise, next };
}

describe("the live socket's bounds", () => {
  let bed: Bed;

  beforeEach(async () => {
    bed = await makeBed();
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("at the default settings, a page that falls behind gets its catch-up, the missed notice and the newest event without sending anything", async () => {
    const app = await bed.open();
    const server = await app.start();
    const queued = app.config.live.queueEvents;
    const page = await rawSocket(server, LIVE_PATH, [LIVE_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${await makeKey(app, "web")}`]);
    expect(page.status).toBe(101);
    page.send(JSON.stringify({ op: "follow", chat: "chat-a" }));
    await page.waitFor((messages) => messages.some((m) => m.includes('"type":"following"')));
    page.pause();
    const filler = "x".repeat(8 * 1024);
    // Published as a turn publishes, from outside any of the socket's handlers, until the hub itself says the page is behind,
    // however much this machine's socket buffers took first; then more than the hub holds for it, so the oldest are dropped.
    let seq = 0;
    while (app.live.behind("chat-a") === 0) {
      seq = app.live.publish("chat-a", delta(seq + 1, filler)).seq;
      if (seq > 20_000) throw new Error("The page never fell behind, though it read nothing.");
    }
    const sent = seq;
    for (let i = 0; i < 600; i++) seq = app.live.publish("chat-a", delta(seq + 1, filler)).seq;
    const newest = seq;
    // The publisher never waited for the page: every event was published while it read nothing.
    expect(app.live.behind("chat-a")).toBe(1);
    page.resume();
    // Waited for by the messages themselves, never by a clock, and the page sends nothing.
    await page.waitFor((messages) => messages.some((m) => m.includes(`"seq":${newest},`)));
    const batches = page.messages.map((m) => JSON.parse(m) as { type: string; events?: LiveEvent[]; missed?: { from: number; to: number } }).filter((m) => m.type === "events");
    const seqs = batches.flatMap((m) => (m.events ?? []).map((e) => e.seq));
    // Each event the socket took before the page was behind, then the newest the hub held, and the stretch between named as missed.
    const caughtUp = Array.from({ length: queued }, (_, i) => newest - queued + 1 + i);
    expect(seqs).toEqual([...Array.from({ length: sent }, (_, i) => i + 1), ...caughtUp]);
    expect(batches.filter((m) => m.missed !== undefined).map((m) => m.missed)).toEqual([{ from: sent + 1, to: newest - queued }]);
    // Then every later event, as it comes.
    for (let i = 0; i < 3; i++) seq = app.live.publish("chat-a", delta(seq + 1)).seq;
    await page.waitFor((messages) => messages.some((m) => m.includes(`"seq":${seq},`)));
    expect(app.live.behind("chat-a")).toBe(0);
    page.close();
    const later = page.messages.flatMap((m) => (JSON.parse(m) as { events?: LiveEvent[] }).events ?? []).map((e) => e.seq);
    expect(later.slice(-3)).toEqual([newest + 1, newest + 2, newest + 3]);
  });

  test("a shared socket preserves quiet streams and reports oversized messages under its effective settings", async () => {
    const app = await bed.open({ config: { live: { queueEvents: 3, messageBytes: 1024 } } });
    const server = await app.start();
    const p = await page(server, await makeKey(app, "web"));
    for (const chat of ["chat-a", "chat-b"]) {
      const following = p.next("following");
      p.socket.send(JSON.stringify({ op: "follow", chat }));
      await following;
    }
    const port = liveTrace(app.live, { event() {}, delta() {}, async flush() {} }, (target) => target.path.epoch === "one");
    const missed = p.next("events");
    port.stream(piece(1, 0, "🌊".repeat(1024)));
    expect(await missed).toMatchObject({ chat: "chat-a", events: [], missed: { from: 1, to: 1, run: "run-a", agent: "lead", generation: "g1" } });
    const quiet = p.next("events");
    app.live.publish("chat-b", delta(1));
    expect(await quiet).toMatchObject({ chat: "chat-b", events: [{ seq: 1, data: delta(1).data }] });
    const next = p.next("events");
    port.stream(piece(2, 2048, "B"));
    expect(await next).toMatchObject({ chat: "chat-a", events: [{ seq: 2, data: piece(2, 2048, "B") }] });
    p.socket.close();
    await p.closed;
    expect(app.live.heldNow()).toEqual({ follows: 0, held: 0 });
  });

  test("a revoked address loses its subscription and a later grant cannot revive it", async () => {
    const app = await bed.open();
    const server = await app.start();
    const p = await page(server, await makeKey(app, "web"));
    let granted = true;
    const chat = "~to:slot";
    app.live.addresses((name) => granted && name === "slot");
    const following = p.next("following");
    p.socket.send(JSON.stringify({ op: "follow", chat }));
    await following;
    granted = false;
    const refused = p.next("refused");
    app.live.publish(chat, delta(1));
    await refused;
    granted = true;
    app.live.publish(chat, delta(2));
    expect(app.live.readers(chat)).toBe(0);
    expect(p.messages.map((m) => m.type)).toEqual(["following", "refused"]);
    p.socket.close();
  });

  test("a page follows at most liveSocket.maxFollows chats at once: one more is refused in words that name the setting, and after an unfollow it may follow another", async () => {
    const app = await bed.open({ config: { live: { follows: 2 } } });
    const server = await app.start();
    const p = await page(server, await makeKey(app, "web"));
    for (const chat of ["chat-a", "chat-b"]) {
      const following = p.next("following");
      p.socket.send(JSON.stringify({ op: "follow", chat }));
      expect(await following).toMatchObject({ chat });
    }
    const refused = p.next("refused");
    p.socket.send(JSON.stringify({ op: "follow", chat: "chat-c" }));
    expect(String((await refused).message)).toContain("the setting liveSocket.maxFollows");
    p.socket.send(JSON.stringify({ op: "unfollow", chat: "chat-a" }));
    const following = p.next("following");
    p.socket.send(JSON.stringify({ op: "follow", chat: "chat-c" }));
    expect(await following).toMatchObject({ chat: "chat-c" });
    p.socket.close();
  });

  test("a socket whose page token has run out is closed with a reason the page can show, and is sent nothing more", async () => {
    const app = await bed.open();
    const server = await app.start();
    const { token, expires } = await app.auth.mintPageToken("user-owner", "extension");
    const p = await page(server, token);
    const following = p.next("following");
    p.socket.send(JSON.stringify({ op: "follow", chat: "chat-a" }));
    await following;
    bed.clock.now = expires;
    app.live.publish("chat-a", delta(1));
    const closed = await p.closed;
    expect(closed.code).toBe(LIVE_TOKEN_ENDED);
    expect(closed.reason).toContain("token");
    expect(p.messages.filter((m) => m.type === "events")).toEqual([]);
  });

  test("a socket opened with a web key closes once that key is replaced", async () => {
    const app = await bed.open();
    const server = await app.start();
    const p = await page(server, await makeKey(app, "web"));
    await makeKey(app, "web");
    p.socket.send(JSON.stringify({ op: "follow", chat: "chat-a" }));
    expect((await p.closed).code).toBe(LIVE_TOKEN_ENDED);
    expect(p.messages).toEqual([]);
  });

  test("serializes chord open, message, and close in strict FIFO order and copies reused buffers", async () => {
    const hub = new LiveHub({ queueEvents: 8, now: () => 0 });
    const gates: PromiseWithResolvers<number | null | false>[] = [];
    const seen: string[] = [];
    const closed = Promise.withResolvers<void>();
    const handler = liveSockets(hub, {
      messageBytes: 4096,
      follows: 4,
      chatIdChars: 64,
      sockets: 4,
      idleSeconds: 0,
      now: () => 0,
      holds: () => {
        const g = Promise.withResolvers<number | null | false>();
        gates.push(g);
        return g.promise;
      },
    });
    const ws = {
      data: {
        auth: { kind: "page", user: "u", credential: { hash: "h", kind: "page", expires: null } },
        follows: new Map(),
        counted: false,
        chord: {
          onOpen() { seen.push("open"); },
          onMessage(bytes: Uint8Array) { seen.push(`msg:${new TextDecoder().decode(bytes)}`); },
          onClose() { seen.push("close"); closed.resolve(); },
        },
      },
      send() { return 1; },
      close() {},
      getBufferedAmount() { return 0; },
    } as never;
    const shared = Buffer.alloc(2);
    handler.open!(ws);
    shared.set([0x61, 0x31]);
    handler.message!(ws, shared);
    shared.set([0x62, 0x32]);
    handler.message!(ws, shared);
    shared.set([0x78, 0x78]);
    handler.close!(ws, 1000, "");
    // Resolve gates in reverse order (if any overlapped); FIFO queue must keep strict open -> msg:a1 -> msg:b2 -> close.
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(0);
      if (gates[i]) gates[i]!.resolve(null);
    }
    await closed.promise;
    expect(seen).toEqual(["open", "msg:a1", "msg:b2", "close"]);
  });
});
