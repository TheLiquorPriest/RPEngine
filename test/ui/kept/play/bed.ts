// What the Play page's tests share: RPE as the page reaches it, answering its three routes from recorded
// answers (recorded.ts) and telling the chat's followers what its live hub would, every body going and
// coming back as JSON, as over a road. Each call is kept, so a test can say what the page asked.

import type { BoardRead, BoardRun } from "../../../../src/shared/board";
import type { AgentRef, LiveEvent, TraceEvent } from "../../../../src/shared/api";
import type { SteerPress, SteerReply } from "../../../../src/shared/steer";
import type { FrontendToBackend } from "../../../../src/shared/protocol";
import type { StateView } from "../../../../src/shared/state-view";
import { type LiveListener, type RpeClient, RpeError } from "../../../../src/ui/client";

/** A call the page made: its route as the route map keys it, the chat it named, its query, and the body it sent. */
export interface Asked {
  key: string;
  chat: string;
  query?: unknown;
  turn?: string;
  singleAttempt?: boolean;
  body: unknown;
}

export interface RecordedRpe {
  client: Pick<RpeClient, "call" | "follow">;
  asked: Asked[];
  /** What the state route answers now: RPE's state of the chat, or the failure of the road the client says. */
  state: StateView | RpeError;
  /** What the action routes answer a message, by the route it came to. */
  answer: (route: string, message: FrontendToBackend, query?: Partial<SteerPress>) => unknown;
  /** The chat's live events, as the hub tells whoever follows it; `missed` as for a page that fell behind. */
  publish(events: readonly Pick<LiveEvent, "kind" | "data">[], missed?: { from: number; to: number }): void;
  /** Tells the followers that following began again, as the client does after a lost road. */
  reset(): void;
  refused(words: string): void;
  /** Who follows the chat now. */
  followers(): number;
  /** The state route's reads so far. */
  reads(): number;
}

const STATE_ROUTE = "GET /api/v1/chats/:chat/state";

export function recordedRpe(chat: string, first: StateView): RecordedRpe {
  const listeners = new Set<LiveListener>();
  let seq = 0;
  const rpe: RecordedRpe = {
    client: {
      call: (async (key: string, params: { chat: string; turn?: string }, options?: { query?: unknown; body?: unknown; singleAttempt?: boolean }) => {
        const body = options?.body === undefined ? undefined : JSON.parse(JSON.stringify(options.body));
        const query = options?.query === undefined ? undefined : JSON.parse(JSON.stringify(options.query));
        const target = params.chat ?? query?.chat;
        rpe.asked.push({ key, chat: target, ...(key.endsWith("/stop") ? { turn: params.turn, singleAttempt: options?.singleAttempt } : {}), ...(query === undefined ? {} : { query }), body });
        if (target !== chat) throw new RpeError(404, `RPE has played no chat ${params.chat}.`);
        if (key === STATE_ROUTE) {
          if (rpe.state instanceof RpeError) throw rpe.state;
          return JSON.parse(JSON.stringify(rpe.state));
        }
        return JSON.parse(JSON.stringify(await rpe.answer(key, body, query)));
      }) as RpeClient["call"],
      follow(followed, listener) {
        if (followed !== chat) throw new Error(`The page followed ${followed}, not ${chat}`);
        listeners.add(listener);
        // As the client does once following has begun: read afresh.
        queueMicrotask(() => {
          if (listeners.has(listener)) listener.reset();
        });
        return () => listeners.delete(listener);
      },
    },
    asked: [],
    state: first,
    answer: (route) => {
      if (route === BOARD) return board(chat);
      throw new RpeError(404, `No route ${route}.`);
    },
    publish(events, missed) {
      const numbered = events.map((event) => ({ chat, seq: (seq += 1), at: seq, ...event }) as LiveEvent);
      for (const listener of [...listeners]) listener.events(numbered, missed ?? null);
    },
    reset() {
      for (const listener of [...listeners]) listener.reset();
    },
    refused(words) {
      for (const listener of listeners) listener.refused(words);
    },
    followers: () => listeners.size,
    reads: () => rpe.asked.filter((call) => call.key === STATE_ROUTE).length,
  };
  return rpe;
}

/** A caller's own scope and handle, including independent runs in the same chat. */
export function trace(chat: string, seq: number, event: TraceEvent, agent: AgentRef = { id: "lead", definition: "author" }, run = "run-1", turn = "turn-1", generation = "gen"): LiveEvent {
  return { kind: "trace", chat, seq, at: seq, data: { run, generation, seq, at: seq, scope: { user: "quill", session: "session", chat, turn }, agent, event } };
}

/** The trace record of a run of the chat beginning or ending, as the turn lane publishes it: only what the page reads of it, so not a whole record. */
export function runTrace(kind: "run_started" | "run_ended"): Pick<LiveEvent, "kind" | "data"> {
  // A run's end carries how it ended (`outcome`), which the line reads to tell a failure from any other end.
  const event = kind === "run_ended" ? { kind, outcome: { status: "released", released: true, usage: { calls: 1, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } } } : { kind };
  return { kind: "trace", data: { run: "run-1", seq: 1, event } } as unknown as Pick<LiveEvent, "kind" | "data">;
}

export const BOARD = "GET /api/v1/chats/:chat/board";

/** A complete page at one inventory cut. A trace watermark is independent of the inventory revision. */
export function board(chat: string, turn?: string, run = "run-1", generation = "gen", through = 1): BoardRead {
  const path = { space: "shelf", branch: "main", epoch: "path", turn, attempt: "attempt" };
  const key = { scope: { chat, user: "quill", session: "session", turn }, run, generation };
  const agent = { id: "lead", definition: "author" };
  const head: BoardRun = { ...key, path, turn, what: "turn", source: "live", liveRev: "active", state: "active", started: 1, agents: [agent], held: false, sessions: [], waits: [], asking: [] };
  return {
    access: "reader", scope: { ...path }, epoch: path.epoch, asOf: "inventory", waitingRev: "wait", gaps: [], more: false, streamHeads: [],
    runs: turn ? [head] : [],
    watermarks: turn ? [{ ...key, epoch: path.epoch, asOf: "scan", oldest: through ? 1 : null, high: through || null, through: through || null }] : [],
    rows: turn && through ? [{ ...key, agent, at: 1, seq: 1, kind: "run_started", lifecycle: { kind: "run_started", run: "turn" } }] : [],
  };
}

export function stopReply(query: Partial<SteerPress> = {}, state: SteerReply["receipt"]["state"] = "effective") {
  const { op, rev, generation, confirmTurn } = query;
  if (!op || !rev || !generation || !confirmTurn) throw new Error("missing observation");
  return { stopped: state === "effective", receipt: {
    op, generation, observed: rev, target: confirmTurn, argsDigest: "digest", requested: "stopTurn", state, affected: [], survivors: [],
  } satisfies SteerReply["receipt"] };
}
