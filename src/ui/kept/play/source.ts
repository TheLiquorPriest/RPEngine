// The chat's state, from RPE (plan §14, "What happens to today's UI"). Today's panels and HUD render
// the `StateView` today's state sync put in `App.sync`; here it is read from RPE's state route for one
// chat and put in the same place. It is read again whenever the chat's live view says the state may
// have changed: RPE says so (its `state` kind, which it publishes after a change made from a panel,
// when a run of the chat ends, and when a turn joins the chat; its `requests` kind, when what waits for
// his next message changed, which the view's `staged` shows), events were lost on the way, or
// following the chat began (again); and when today's page asks for the chat's view afresh, as it does
// once it attached a world. Nothing is read on a timer, and at most one read is out at a time: what
// asks meanwhile is answered by one read after it. A read that fails, or live updates RPE stops, is
// said in the client's own words until a read succeeds, and the last state read stays shown. The run
// line (who is at work, the progress line, a failure, an empty reply left standing) is folded from the
// live trace as it is heard, and, for what was told before the page followed, from the chat's newest
// turn, once following begins and again when events were lost: from its row in the list where that says
// the line is none (each of its runs ended with its reply out, or owed none), else from the turn read whole.

import type { SyncState } from "../../../frontend/protocol-client";
import type { LiveEvent } from "../../../shared/api";
import type { StateView } from "../../../shared/state-view";
import { createStore, type Readable } from "../../store";
import { replyOf, type RpeClient } from "../../client";
import { errorWords } from "../../words";
import { foldRun, NO_RUN, quietRow, type RunLine, runOfTurn } from "./activity";

/** The live kind RPE publishes on a chat once its state changed (`src/play/live.ts`), with no data of its own. */
export const STATE_CHANGED = "state";

/** The live kind RPE publishes on a chat when what waits there for his next message changed (`src/turn/requests.ts`): the view's `staged` with it. */
export const REQUESTS_CHANGED = "requests";

export interface ChatState extends Readable<SyncState> {
  /** Reads the chat's state again. */
  read(): void;
  /** Stops following the chat; a read still out changes nothing once it is back. */
  stop(): void;
}

/** Each client's reads of a chat's state: the one out now, and the one asked for after it. */
const FLIGHTS = new WeakMap<object, Map<string, { now: Promise<StateView>; after: Promise<StateView> | null }>>();

/**
 * The chat's state, read once at a time however many of the page's parts ask (the chat's own surfaces and a page of the drawer each
 * hold one): one asked while a read is out is answered by one read after it, which every part that asked meanwhile shares, since the
 * read out may have begun before the change that made them ask. A read of another reality (the GM page's pick) is a read of its own.
 */
function stateRead(client: Pick<RpeClient, "call">, chat: string, reality: string | null): Promise<StateView> {
  let flights = FLIGHTS.get(client);
  if (flights === undefined) FLIGHTS.set(client, (flights = new Map()));
  const out = flights;
  const key = reality === null ? chat : `${chat}\u0000${reality}`;
  const begin = (): Promise<StateView> => {
    const flight = { now: (reality === null ? client.call("GET /api/v1/chats/:chat/state", { chat }) : client.call("GET /api/v1/chats/:chat/state", { chat }, { query: { reality } })).then(replyOf), after: null as Promise<StateView> | null };
    out.set(key, flight);
    const over = (): void => {
      if (out.get(key) === flight && flight.after === null) out.delete(key);
    };
    flight.now.then(over, over);
    return flight.now;
  };
  const flight = out.get(key);
  if (flight === undefined) return begin();
  return (flight.after ??= flight.now.then(begin, begin));
}

/** The chat's state as the page shows it: the scene's reality's, or, with `reality`, that one's (the GM page's pick), which the page only looks at. */
export function chatState(client: Pick<RpeClient, "call" | "follow">, chat: string, heard?: (events: readonly LiveEvent[]) => void, reality: string | null = null): ChatState {
  // Before anything is read: no view, and a read on its way.
  const state = createStore<SyncState>({ chatId: chat, rev: null, view: null, status: "syncing", resyncs: 0, activity: null, canStop: null, failed: null });
  let alive = true;
  let reading = false;
  let again = false;
  /** The chat's run as the trace told it, and the state as RPE last gave it: the view shows Paused while the run's call is held by his pause. */
  let run: RunLine = NO_RUN;
  let base: StateView | null = null;
  const shown = (view: StateView | null): StateView | null => (view !== null && run.held && view.status === "in_flight" ? { ...view, status: "paused" } : view);

  let pending: AbortController | null = null;
  let buffered: LiveEvent[] = [];
  let refused: string | null = null;
  const visible = () => {
    const activity = run.activity;
    const stale = pending !== null || refused !== null || (reality !== null && reality !== base?.realities?.scene);
    return stale && activity?.state === "running" ? { ...activity, cancellable: false, message: undefined } : activity;
  };
  const publish = (): void => state.update((held) => ({ ...held, activity: visible(), view: shown(base) }));

  const read = (): void => {
    if (!alive) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    if (state.get().view !== null) state.update((held) => ({ ...held, status: "resyncing" }));
    stateRead(client, chat, reality).then(
      (view) => {
        reading = false;
        if (!alive) return;
        base = view;
        state.set({ ...state.get(), activity: visible(), view: shown(base), status: "live", failed: refused });
        if (again) {
          again = false;
          read();
        }
      },
      (error: unknown) => {
        reading = false;
        if (!alive) return;
        // The last state read stays shown; with none, there is nothing to show but why.
        state.update((held) => ({ ...held, status: held.view === null ? "closed" : "live", failed: refused ?? errorWords(error) }));
        if (again) {
          again = false;
          read();
        }
      },
    );
  };
  /**
   * The run line as the chat's newest turn tells it (`runOfTurn`), for a page that was not following when it was told: read once following
   * has begun, and again when events were lost on the way, with what was heard while the read was out folded on after it, since it is newer.
   */
  const catchUp = (): void => {
    if (!alive) return;
    pending?.abort();
    if (run.activity?.state === "running") run = { ...run, activity: { ...run.activity, cancellable: false, message: undefined } };
    pending = new AbortController();
    const { signal } = pending;
    buffered = [];
    publish();
    const ended = new Set<string>();
    void (async (): Promise<RunLine> => {
      const [newest, halted] = await Promise.all([
        client.call("GET /api/v1/chats/:chat/turns", { chat }, { query: { limit: 1 }, signal }).then((r) => replyOf(r).turns[0]),
        client.call("GET /api/v1/chats/:chat/halted", { chat }, { signal }).then((r) => replyOf(r).halted),
      ]);
      if (signal.aborted || newest === undefined || (quietRow(newest) && halted.length === 0)) return NO_RUN;
      const [turn, live] = await Promise.all([
        client.call("GET /api/v1/chats/:chat/turns/:turn", { chat, turn: newest.id }, { query: { trace: "line" }, signal }).then(replyOf),
        newest.status === "running" ? client.call("GET /api/v1/live/runs", {}, { query: { chat }, signal }).then(replyOf, () => undefined) : undefined,
      ]);
      if (turn.id !== newest.id) return NO_RUN;
      for (const row of turn.runs ?? []) if (row.run && row.status !== "running") ended.add(row.run);
      return runOfTurn(chat, turn, halted, live);
    })().then(
      (snapshot) => {
        if (signal.aborted) return;
        pending = null;
        // A queued start cannot resurrect a run the newer read already saw end.
        run = foldRun(chat, snapshot, buffered.filter((event) => event.kind !== "trace" || !ended.has(event.data.run)));
        buffered = [];
        publish();
      },
      () => {
        if (signal.aborted) return;
        pending = null;
        buffered = [];
        // The stream still supplies new starts. A pre-gap target stays disabled until verified.
        publish();
      },
    );
  };

  const unfollow = client.follow(chat, {
    events(events, missed) {
      if (!alive || refused !== null) return;
      if (missed !== null) catchUp();
      heard?.(events);
      if (pending) {
        // No reply body, prompt, tool payload or reasoning text belongs in the recovery queue.
        for (const event of events) {
          if (event.kind === "delta") {
            const { agent, run, call, at, thinking, text } = event.data;
            const last = buffered.at(-1);
            if (last?.kind === "delta" && last.data.run === run) buffered.pop();
            buffered.push({ ...event, data: { agent, run, call, at, thinking: thinking ? "1" : "", text: text ? "1" : "" } });
          } else if (event.kind === "trace") {
            if (["run_started", "agent_started", "agent_ended", "workflow", "approval_asked", "approval_answered", "job", "paused", "resumed", "run_ended"].includes(event.data.event.kind)) buffered.push(event);
          } else if (event.kind === "reply" ? "progress" in event.data : ["job", "released", "history_hide", "turn_halted", "empty_reply"].includes(event.kind)) buffered.push(event);
        }
      }
      const next = foldRun(chat, run, events);
      if (next !== run) {
        run = next;
        publish();
      }
      if (missed !== null || events.some((event) => event.kind === STATE_CHANGED || event.kind === REQUESTS_CHANGED)) read();
    },
    // Following began (the client says so once it has, or at once where it follows already): the first read, and each after events were lost.
    reset() {
      if (!alive) return;
      refused = null;
      read();
      catchUp();
    },
    refused(words) {
      if (!alive) return;
      refused = words;
      pending?.abort();
      pending = null;
      buffered = [];
      publish();
      state.update((held) => ({ ...held, failed: words }));
    },
  });

  return {
    get: () => state.get(),
    subscribe: (listener) => state.subscribe(listener),
    read,
    stop() {
      if (!alive) return;
      alive = false;
      pending?.abort();
      buffered = [];
      unfollow();
    },
  };
}
