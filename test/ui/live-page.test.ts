// The ledger component retained for old consumers. The registered route is mounted in board-desktop.test.tsx.
// 1. Live turn lifecycle, Stop, and opening the Turn page on a run with an id of its own.
// 2. `useThrottledRead` single-flight + 750 ms trailing throttle + unmount cleanup.
// 3. Mobile-safe ledger-first ChatLivePage on a 250-piece turn: never requests full turn trace (`trace=all`),
//    opens only one `client.follow` subscription, renders Phase badges (`Writing reply`,
//    `Settling post-reply work`, `Settled — ready for next message`), top Pause/Stop/Stop-owed/Steer
//    controls, aggregated `Owed` settling progress (29 character take-ins collapsed), active pieces at top
//    with 247 completed pieces collapsed (0 DOM nodes), lazy `Turn files` fetch only on open, and
//    on-demand bounded `GET .../pieces/:piece/trace?tail=60` loading & unmounting on close.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { LedgerOwedItem, LedgerPiece, PieceTraceReply, TraceRecord, TurnLedgerReply, TurnReply } from "../../src/shared/api";
import { PAGE_DEFAULTS } from "../../src/shared/page-settings";
import { type Route, AppContext, type UiApp } from "../../src/ui/app";
import type { LiveListener, RpeClient } from "../../src/ui/client";
import { ChatLivePage, LIVE_PIECE_TRACE_TAIL } from "../../src/ui/pages/live/ledger-live";
import { LIVE_REFETCH_THROTTLE_MS, useThrottledRead } from "../../src/ui/pages/live/throttled-read";
import type { Timers } from "../../src/ui/roads";
import { settle } from "./asking";
import { openPage, PageEvent, type PageElement } from "./kept/dom";
import { CHAT, RECORDED, RUN, underRun } from "./recorded";

function makeLedger(overrides: Partial<TurnLedgerReply> = {}): TurnLedgerReply {
  return {
    turn: "turn-250",
    chat: CHAT,
    state: "replied",
    active: true,
    releasedAt: 5_000,
    said: [],
    message: {
      text: "What happens at the dock?",
      id: "m-250",
      kind: "new",
      whole: false,
      speaker: null,
      target: null,
      swipe: null,
      workflow: null,
      feedback: null,
      received: 1_000,
    },
    outline: { window: "outline", present: false, locked: false, beats: [] },
    pieces: [],
    usage: { calls: 42, input: 18_000, cacheRead: 12_000, cacheWrite: 500, output: 3_200, cost: { input: 0.05, output: 0.07, cacheRead: 0.02, cacheWrite: 0, total: 0.14 } },
    parts: [
      { part: "opening", order: 1, by: { id: "narr-1", definition: "narrator" }, beats: ["b1"], releasedAt: 5_000, length: 640, writerWords: null, playedForUser: null },
    ],
    hours: [],
    spots: [],
    owed: [],
    promises: [],
    trials: [],
    improvised: [],
    wholeFiles: [],
    engineOff: false,
    landedOtherwise: [],
    saidToPeople: [],
    objections: [],
    overwrittenLater: [],
    faults: [],
    names: {
      author: { displayName: "Author" },
      keeper: { displayName: "Keeper" },
      clerk: { displayName: "Clerk" },
      director: { displayName: "Director" },
      narrator: { displayName: "Narrator" },
    },
    ...overrides,
  };
}

function makePiece(index: number, overrides: Partial<LedgerPiece> = {}): LedgerPiece {
  return {
    id: `run-1:agent-${index}`,
    run: "run-1",
    agent: `agent-${index}`,
    definition: "character",
    key: `character:c-${index}`,
    plays: `c-${index}`,
    operation: "stretch",
    purpose: "take-in",
    job: null,
    owed: true,
    wokenBy: "author",
    window: null,
    state: "done",
    waitingOn: [],
    waitedOnBy: [],
    usage: { calls: 1, input: 500, cacheRead: 0, cacheWrite: 0, output: 120 },
    cutShort: 0,
    started: 2_000 + index * 10,
    ended: 2_500 + index * 10,
    ms: 500,
    error: null,
    ...overrides,
  };
}

function makeTurnNoneReply(turn: string, status: TurnReply["status"] = "running"): TurnReply {
  return {
    id: turn,
    chat: CHAT,
    status,
    kind: "new",
    timings: { started: 1_000, firstWord: 2_000, released: 5_000, ended: status === "running" ? null : 9_000 },
    usage: { calls: 42, input: 18_000, cacheRead: 12_000, cacheWrite: 500, output: 3_200, cost: { input: 0.05, output: 0.07, cacheRead: 0.02, cacheWrite: 0, total: 0.14 } },
    reply: { text: "Lanterns sway over the dark harbour pier.", progress: [] },
    runs: [{ id: "run-1", run: "run-1", kind: "new", status, error: null, timings: { started: 1_000, firstWord: 2_000, released: 5_000, ended: status === "running" ? null : 9_000 }, usage: { calls: 42, input: 18_000, cacheRead: 12_000, cacheWrite: 500, output: 3_200, cost: { total: 0.14 } }, reply: { text: "Lanterns sway over the dark harbour pier.", progress: [] }, trace: [], requests: [] }],
    trace: [],
    error: null,
    intent: null,
    emptyReply: null,
    lore: null,
    prompt: null,
    asked: [],
    record: null,
    found: [],
    todos: [],
    changes: [],
    unsettled: [],
    told: { gapChecks: [], consents: [], rules: [] },
    carried: null,
    card: `/api/v1/chats/${CHAT}/turns/${turn}/card`,
    quests: [],
    threads: [],
    pictures: { kept: [], lost: [] },
    wholeFiles: [],
    promises: [],
    jobs: [],
    weighed: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    pieces: 0,
  } as unknown as TurnReply;
}

describe("the Live page on a run with an id of its own", () => {
  test("Stop is sent for the run's turn, and its page is opened by the turn", async () => {
    const page = openPage();
    try {
      const asked: { key: string; params: Readonly<Record<string, string>> }[] = [];
      let listener: LiveListener | null = null;
      const client = {
        call: ((key: string, params: Readonly<Record<string, string>>) => {
          asked.push({ key, params });
          if (key === "GET /api/v1/chats/:chat/turns") return Promise.resolve({ turns: [], more: false });
          if (key === "POST /api/v1/chats/:chat/turns/:turn/stop") return Promise.resolve({ stopped: true });
          return Promise.reject(new Error(`not asked here: ${key}`));
        }) as RpeClient["call"],
        follow: ((_chat: string, l: LiveListener) => {
          listener = l;
          return () => undefined;
        }) as RpeClient["follow"],
      };
      let now = 0;
      const due: (() => void)[] = [];
      const timers: Timers = {
        now: () => now,
        setTimeout: (run: () => void) => due.push(run),
        clearTimeout: () => undefined,
      };
      const gone: Route[] = [];
      const app = { client, timers, go: (route: Route) => gone.push(route) } as unknown as UiApp;
      const events = underRun(RECORDED, "run-31a");
      const hear = async (from: number, to?: number): Promise<void> => {
        await act(() => {
          listener?.events(events.slice(from, to), null);
          now += PAGE_DEFAULTS.redrawMs;
          for (const run of due.splice(0)) run();
        });
      };
      const button = (root: PageElement, words: string): PageElement => root.querySelectorAll("button").find((b) => b.textContent.trim() === words) as PageElement;

      const root = page.document.createElement("div") as PageElement;
      await act(() => {
        render(h(AppContext.Provider, { value: app }, h(ChatLivePage, { chat: CHAT })), root as unknown as HTMLElement);
      });
      await act(() => settle());
      // Midway through the run, Stop.
      await hear(0, 54);
      expect(root.textContent).toContain("Writing reply");
      await act(() => button(root, "Stop").click());
      expect(asked.filter((a) => a.key.startsWith("POST"))).toEqual([{ key: "POST /api/v1/chats/:chat/turns/:turn/stop", params: { chat: CHAT, turn: RUN } }]);
      // Once it has ended, its page.
      await hear(54);
      await act(() => button(root, "Turn page").click());
      expect(gone).toEqual([{ page: "turns", chat: CHAT, at: [RUN] }]);
      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });

  test("useThrottledRead loads immediately on mount, coalesces bursts of touched updates with single-flight + 750 ms trailing throttle, and cleans up on unmount", async () => {
    const page = openPage();
    try {
      let now = 1_000;
      let nextId = 0;
      const pendingTimers = new Map<number, { at: number; run: () => void }>();
      const timers: Timers = {
        now: () => now,
        setTimeout: (run, ms) => {
          const id = ++nextId;
          pendingTimers.set(id, { at: now + ms, run });
          return id;
        },
        clearTimeout: (handle) => {
          pendingTimers.delete(handle as number);
        },
      };
      const advance = async (ms: number): Promise<void> => {
        now += ms;
        const ready = [...pendingTimers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at);
        for (const [id, t] of ready) {
          pendingTimers.delete(id);
          await act(() => t.run());
        }
        await act(() => settle());
      };

      const flights: { resolve: (v: string) => void }[] = [];
      let calls = 0;
      const ask = () => {
        calls += 1;
        const { promise, resolve } = Promise.withResolvers<string>();
        flights.push({ resolve });
        return promise;
      };

      function Probe(props: { chat: string; touched: number }) {
        const read = useThrottledRead(ask, [props.chat], [props.touched], timers);
        return h("span", {}, read.value ?? "loading");
      }

      const root = page.document.createElement("div") as PageElement;
      // 1. Initial mount loads immediately (no 750 ms wait).
      await act(() => render(h(Probe, { chat: "c-1", touched: 0 }), root as unknown as HTMLElement));
      expect(calls).toBe(1);
      expect(flights.length).toBe(1);

      // 2. Burst of 10 touched bumps while the first request is in flight: single-flight prevents concurrent requests.
      for (let t = 1; t <= 10; t += 1) {
        await act(() => render(h(Probe, { chat: "c-1", touched: t }), root as unknown as HTMLElement));
      }
      expect(calls).toBe(1);

      // First request completes at t=1100 (+100 ms): schedules ONE trailing timer for remaining 650 ms.
      now += 100;
      await act(() => flights[0]!.resolve("v1"));
      await act(() => settle());
      expect(root.textContent).toBe("v1");
      expect(calls).toBe(1);
      expect(pendingTimers.size).toBe(1);

      // Another burst of 10 touched bumps during the throttle window: still coalesced into that single trailing timer.
      for (let t = 11; t <= 20; t += 1) {
        await act(() => render(h(Probe, { chat: "c-1", touched: t }), root as unknown as HTMLElement));
      }
      expect(calls).toBe(1);
      expect(pendingTimers.size).toBe(1);

      // Before 750 ms total elapsed: still not fired.
      await advance(LIVE_REFETCH_THROTTLE_MS - 150);
      expect(calls).toBe(1);

      // Reaching 750 ms fires the single trailing refetch.
      await advance(100);
      expect(calls).toBe(2);
      await act(() => flights[1]!.resolve("v2"));
      await act(() => settle());
      expect(root.textContent).toBe("v2");

      // 3. Schedule another trailing refetch, then unmount before it fires -> timer is cleaned up!
      await act(() => render(h(Probe, { chat: "c-1", touched: 21 }), root as unknown as HTMLElement));
      expect(pendingTimers.size).toBe(1);
      await act(() => render(null, root as unknown as HTMLElement));
      expect(pendingTimers.size).toBe(0);
    } finally {
      page.close();
    }
  });
});

describe("mobile-safe ledger-first ChatLivePage on a 250-piece settling turn", () => {
  test("never fetches full turn trace, collapses 247 completed pieces and 29 take-ins, loads Turn files and bounded piece traces lazily, and wires top controls", async () => {
    const page = openPage();
    try {
      const calls: { key: string; params: Record<string, string>; query?: Record<string, unknown>; body?: unknown }[] = [];
      let followCount = 0;
      let listener: LiveListener | null = null;

      // Build 250 pieces: 2 active, 1 failed, 247 completed.
      const activeKeeper = makePiece(1, { id: "run-1:keeper-1", agent: "keeper-1", definition: "keeper", key: "keeper", plays: null, purpose: "owed", state: "working", ended: null });
      const activeClerk = makePiece(2, { id: "run-1:clerk-1", agent: "clerk-1", definition: "clerk", key: "clerk", plays: null, purpose: "owed", state: "waiting", waitingOn: ["keeper"], ended: null });
      const failedChar = makePiece(3, { id: "run-1:char-fail", agent: "char-fail", definition: "character", key: "character:c-fail", plays: "c-fail", state: "failed", error: "503 upstream overloaded" });
      const completed = Array.from({ length: 247 }, (_, i) => makePiece(i + 4));

      // Build 32 owed items: @keeper (begun), @clerk (open), @director (closed), + 29 character take-ins (14 closed, 2 begun, 13 open).
      const owed: LedgerOwedItem[] = [
        { item: "story update", lane: "keeper", person: null, status: "begun", closedBy: null },
        { item: "world records", lane: "clerk", person: null, status: "open", closedBy: null },
        { item: "pacing", lane: "director", person: null, status: "closed", closedBy: { piece: "run-1:dir-1", run: "run-1", agent: "dir-1", turn: "turn-250", at: 4_000 } },
        ...Array.from({ length: 29 }, (_, i): LedgerOwedItem => ({
          item: `take-in-${i + 1}`,
          lane: `character:c-${i + 1}`,
          person: `c-${i + 1}`,
          status: i < 14 ? "closed" : i < 16 ? "begun" : "open",
          closedBy: i < 14 ? { piece: `run-1:agent-${i + 4}`, run: "run-1", agent: `agent-${i + 4}`, turn: "turn-250", at: 4_100 } : null,
        })),
      ];

      let currentLedger = makeLedger({
        state: "replied",
        active: true,
        pieces: [activeKeeper, activeClerk, failedChar, ...completed],
        owed,
      });
      let currentTurn = makeTurnNoneReply("turn-250", "running");
      let currentLive = { running: true, paused: false };

      const sampleRecords: TraceRecord[] = [
        { seq: 1, run: "run-1", at: 2_010, scope: { user: "u1", chat: CHAT, session: "s1", turn: "turn-250" }, agent: { id: "keeper-1", definition: "keeper", key: "keeper" }, event: { kind: "agent_started", definition: "keeper", connection: "c", model: "m", session: "s1", given: [] } },
        { seq: 2, run: "run-1", at: 2_050, scope: { user: "u1", chat: CHAT, session: "s1", turn: "turn-250" }, agent: { id: "keeper-1", definition: "keeper", key: "keeper" }, event: { kind: "call_started", call: 1, connection: "c", model: "m", messages: 3, tools: 4 } },
      ];

      const client = {
        call: ((key: string, params: Record<string, string>, opts?: { query?: Record<string, unknown>; body?: unknown }) => {
          calls.push({ key, params, query: opts?.query, body: opts?.body });
          if (key === "GET /api/v1/chats/:chat/turns") return Promise.resolve({ turns: [{ id: "turn-250" }], more: false });
          if (key === "GET /api/v1/chats/:chat/turns/:turn") return Promise.resolve(currentTurn);
          if (key === "GET /api/v1/chats/:chat/turns/:turn/ledger") return Promise.resolve(currentLedger);
          if (key === "GET /api/v1/chats/:chat/turns/:turn/live") return Promise.resolve(currentLive);
          if (key === "GET /api/v1/live/runs") return Promise.resolve({ runs: [], waits: [], live: [], tasks: [] });
          if (key === "GET /api/v1/chats/:chat/live/sessions") {
            return Promise.resolve({
              sessions: [
                { key: "keeper", definition: "keeper", state: "working", stretches: 2, waiting: { words: 0, payloads: 0 }, atWork: { run: "run-1", agent: "keeper-1", stretch: "st-1" } },
                ...Array.from({ length: 12 }, (_, i) => ({
                  key: `character:idle-${i}`,
                  definition: "character",
                  plays: `Idle ${i}`,
                  state: "idle",
                  stretches: 1,
                  waiting: { words: 0, payloads: 0 },
                })),
              ],
            });
          }
          if (key === "GET /api/v1/jobs") return Promise.resolve({ items: [], next: null });
          if (key === "GET /api/v1/chats/:chat/turns/:turn/files") return Promise.resolve({ files: [{ name: "briefing.md", bytes: 420, folder: false }] });
          if (key === "GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace") {
            const tail = typeof opts?.query?.tail === "number" ? opts.query.tail : undefined;
            const reply: PieceTraceReply =
              tail !== undefined
                ? { piece: params.piece!, run: "run-1", agent: "keeper-1", trace: sampleRecords, total: 120, truncated: true }
                : { piece: params.piece!, run: "run-1", agent: "keeper-1", trace: sampleRecords };
            return Promise.resolve(reply);
          }
          if (key === "POST /api/v1/chats/:chat/turns/:turn/pause") {
            currentLive = { running: true, paused: true };
            return Promise.resolve({ done: true });
          }
          if (key === "POST /api/v1/chats/:chat/turns/:turn/stop") return Promise.resolve({ stopped: true });
          if (key === "POST /api/v1/chats/:chat/turns/:turn/say") return Promise.resolve({ done: true });
          return Promise.reject(new Error(`unexpected route: ${key}`));
        }) as RpeClient["call"],
        follow: ((_chat: string, l: LiveListener) => {
          followCount += 1;
          listener = l;
          return () => undefined;
        }) as RpeClient["follow"],
      };

      let clock = 8_000;
      const timers: Timers = { now: () => clock, setTimeout: () => 0, clearTimeout: () => undefined };
      const app = { client, timers, go: () => undefined } as unknown as UiApp;

      const root = page.document.createElement("div") as PageElement;
      await act(() => {
        render(h(AppContext.Provider, { value: app }, h(ChatLivePage, { chat: CHAT })), root as unknown as HTMLElement);
      });
      await act(() => settle());

      // 1. Only ONE client.follow subscription, ZERO full-trace turn fetches, ZERO Turn files fetches on mount!
      expect(followCount).toBe(1);
      const turnCalls = calls.filter((c) => c.key === "GET /api/v1/chats/:chat/turns/:turn");
      expect(turnCalls.length).toBeGreaterThan(0);
      expect(turnCalls.every((c) => c.query?.trace === "none")).toBe(true);
      expect(calls.filter((c) => c.key === "GET /api/v1/chats/:chat/turns/:turn/files")).toHaveLength(0);
      expect(calls.filter((c) => c.key === "GET /api/v1/jobs/:job")).toHaveLength(0);

      // 2. Phase badge, aggregated Owed card, top controls, and collapsed completed/idle sections.
      expect(root.textContent).toContain("Settling post-reply work (15 of 32 done)");
      expect(root.textContent).toContain("Post-reply settling: 15 of 32 complete");
      expect(root.textContent).toContain("@keeper");
      expect(root.textContent).toContain("@clerk");
      expect(root.textContent).toContain("@director");
      expect(root.textContent).toContain("Character take-in: 14 of 29 done");
      // Individual 29 character take-in rows are NOT mounted in the DOM while collapsed.
      expect(root.querySelector("[data-live-owed-takeins] .lre-disclosure-body")).toBeNull();

      // Active pieces (2) + failed piece (1) mounted at top; 247 completed pieces collapsed with 0 DOM nodes!
      expect(root.querySelectorAll("[data-live-active-pieces] [data-piece]").length).toBe(2);
      expect(root.querySelectorAll("[data-live-failed-pieces] [data-piece]").length).toBe(1);
      expect(root.querySelectorAll("[data-live-completed-pieces] [data-piece]").length).toBe(0);
      expect(root.textContent).toContain("Completed pieces (247)");

      // Standing sessions: 1 active mounted, 12 idle collapsed with 0 DOM nodes!
      expect(root.querySelectorAll("[data-standing]").length).toBe(1);
      expect(root.textContent).toContain("1 at work, 12 idle");
      expect(root.textContent).toContain("Idle sessions (12)");

      // 3. Top controls: Pause, Stop what is owed, and Steer the Author.
      const btn = (label: string) => root.querySelectorAll("button").find((b) => b.textContent.trim() === label) as PageElement;
      await act(() => btn("Pause").click());
      await act(() => settle());
      expect(calls.some((c) => c.key === "POST /api/v1/chats/:chat/turns/:turn/pause")).toBe(true);

      await act(() => btn("Stop what is owed").click());
      await act(() => settle());
      expect(calls.some((c) => c.key === "POST /api/v1/chats/:chat/turns/:turn/stop" && c.query?.only === "owed")).toBe(true);

      const steerBox = root.querySelector("[data-live-steer] textarea") as PageElement;
      steerBox.value = "Focus on the lantern clue.";
      await act(() => {
        steerBox.dispatchEvent(new PageEvent("input"));
      });
      await act(() => btn("Steer").click());
      await act(() => settle());
      expect(calls.some((c) => c.key === "POST /api/v1/chats/:chat/turns/:turn/say" && (c.body as { text?: string })?.text === "Focus on the lantern clue.")).toBe(true);

      // 4. Lazy Turn files: opens Disclosure -> triggers GET .../files ONLY now.
      const filesSummary = root.querySelector("[data-live-turn-files] summary") as PageElement;
      await act(() => filesSummary.click());
      await act(() => settle());
      expect(calls.filter((c) => c.key === "GET /api/v1/chats/:chat/turns/:turn/files")).toHaveLength(1);
      expect(root.textContent).toContain("briefing.md");

      // 5. On-demand bounded piece trace (`?tail=60`) -> Load full trace -> close unmounts DOM completely!
      const keeperRowBtn = root.querySelector('[data-piece="run-1:keeper-1"] button') as PageElement;
      await act(() => keeperRowBtn.click());
      await act(() => settle());
      const traceCalls1 = calls.filter((c) => c.key === "GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace");
      expect(traceCalls1).toHaveLength(1);
      expect(traceCalls1[0]?.query).toEqual({ tail: LIVE_PIECE_TRACE_TAIL });
      expect(root.querySelector('[data-piece-trace="run-1:keeper-1"]')).not.toBeNull();
      expect(root.textContent).toContain("Showing last 2 of 120 records");

      // Click "Load full trace" -> fetches without tail.
      await act(() => btn("Load full trace").click());
      await act(() => settle());
      const traceCalls2 = calls.filter((c) => c.key === "GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace");
      expect(traceCalls2).toHaveLength(2);
      expect(traceCalls2[1]?.query).toBeUndefined();

      // Close piece row -> trace DOM completely unmounts!
      await act(() => keeperRowBtn.click());
      await act(() => settle());
      expect(root.querySelector('[data-piece-trace="run-1:keeper-1"]')).toBeNull();

      // 6. Settled transition renders "Settled — ready for next message".
      clock += LIVE_REFETCH_THROTTLE_MS + 100;
      currentLedger = makeLedger({
        state: "settled",
        active: false,
        pieces: completed.slice(0, 3),
        owed: owed.map((o) => ({ ...o, status: "closed" })),
      });
      currentTurn = makeTurnNoneReply("turn-250", "released");
      currentLive = { running: false, paused: false };
      await act(() => {
        listener?.reset();
      });
      await act(() => settle());
      expect(root.textContent).toContain("Settled — ready for next message");

      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });

  test("gates stale turn-1 snapshot immediately when turn-2 run_started and reply delta arrive while turn-2 HTTP snapshot is still in flight", async () => {
    const page = openPage();
    try {
      let listener: LiveListener | null = null;
      const turn1ReplyText = `TURN1_SETTLED_MARKER ${"A".repeat(490)}`;
      const turn1Ledger = makeLedger({
        turn: "turn-1",
        state: "settled",
        active: false,
        usage: { calls: 9, input: 4_000, cacheRead: 2_000, cacheWrite: 0, output: 900, cost: { input: 0.01, output: 0.02, cacheRead: 0.01, cacheWrite: 0, total: 0.04 } },
        pieces: [makePiece(1, { id: "run-1:author-1", agent: "author-1", definition: "author", key: "author", plays: null, state: "done" })],
        owed: [],
      });
      const turn1Reply = makeTurnNoneReply("turn-1", "released");
      turn1Reply.reply.text = turn1ReplyText;
      turn1Reply.runs[0]!.reply.text = turn1ReplyText;

      const turn2Gate = Promise.withResolvers<TurnReply>();
      const client = {
        call: ((key: string, params: Record<string, string>) => {
          if (key === "GET /api/v1/chats/:chat/turns") return Promise.resolve({ turns: [{ id: "turn-1" }], more: false });
          if (key === "GET /api/v1/chats/:chat/turns/:turn") {
            if (params.turn === "turn-1") return Promise.resolve(turn1Reply);
            return turn2Gate.promise;
          }
          if (key === "GET /api/v1/chats/:chat/turns/:turn/ledger") {
            if (params.turn === "turn-1") return Promise.resolve(turn1Ledger);
            return new Promise(() => undefined);
          }
          if (key === "GET /api/v1/live/runs") return Promise.resolve({ runs: [], waits: [], live: [], tasks: [] });
          if (key === "GET /api/v1/chats/:chat/live/sessions") return Promise.resolve({ sessions: [] });
          if (key === "GET /api/v1/jobs") return Promise.resolve({ items: [], next: null });
          return Promise.reject(new Error(`unexpected route: ${key}`));
        }) as RpeClient["call"],
        follow: ((_chat: string, l: LiveListener) => {
          listener = l;
          return () => undefined;
        }) as RpeClient["follow"],
      };

      const timers: Timers = { now: () => 10_000, setTimeout: () => 0, clearTimeout: () => undefined };
      const app = { client, timers, go: () => undefined } as unknown as UiApp;

      const root = page.document.createElement("div") as PageElement;
      await act(() => {
        render(h(AppContext.Provider, { value: app }, h(ChatLivePage, { chat: CHAT })), root as unknown as HTMLElement);
      });
      await act(() => settle());

      // Turn 1 is settled: Reply text is collapsed inside a closed Disclosure (`replyExpandedByDefault === false`).
      expect(root.textContent).toContain("Settled — ready for next message");
      expect(root.querySelector('[data-live-status-card]')?.getAttribute("data-turn")).toBe("turn-1");
      expect(root.querySelector("[data-live-reply-text]")).toBeNull();
      expect(root.textContent).toContain(`Reply text (${turn1ReplyText.length} chars)`);

      // Turn 2 starts and streams a short reply chunk while Turn 2's HTTP snapshot is still in flight.
      await act(() => {
        listener?.events(
          [
            {
              chat: CHAT,
              seq: 101,
              at: 11_000,
              kind: "trace",
              data: {
                seq: 1,
                run: "run-2",
                at: 11_000,
                scope: { user: "u1", chat: CHAT, session: "s1", turn: "turn-2" },
                event: { kind: "run_started", run: "turn", turn: "new", lead: "author" },
              },
            },
            {
              chat: CHAT,
              seq: 102,
              at: 11_050,
              kind: "reply",
              data: { run: "run-2", from: 0, text: "Rain taps the harbour glass." },
            },
          ],
          null,
        );
      });
      await act(() => settle());

      // Immediately shows turn-2's streaming reply expanded (`<pre data-live-reply-text>`), phase "Writing reply",
      // and zero turn-1 text or metrics bleed!
      expect(root.querySelector('[data-live-status-card]')?.getAttribute("data-turn")).toBe("turn-2");
      expect(root.textContent).toContain("Writing reply");
      const replyEl = root.querySelector("[data-live-reply-text]");
      expect(replyEl).not.toBeNull();
      expect(replyEl?.textContent).toBe("Rain taps the harbour glass.");
      expect(root.textContent).not.toContain("TURN1_SETTLED_MARKER");
      expect(root.textContent).toContain("0 calls");

      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });
});
