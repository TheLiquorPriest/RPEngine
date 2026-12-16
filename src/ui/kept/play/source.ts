// The HUD and reply marker share the chat's state follower. Startup and gap recovery
// read one board page. A change during the read sets one invalidation bit. No live
// records, approval contents, job payloads or model traffic are queued for replay.

import type { Activity } from "../../../shared/turn-activity";
import type { SyncState } from "../../../frontend/protocol-client";
import type { LiveEvent } from "../../../shared/api";
import type { StateView } from "../../../shared/state-view";
import { createStore, type Readable } from "../../store";
import { replyOf, type RpeClient, RpeError } from "../../client";
import { errorWords } from "../../words";
import { boardLine, foldRun, NO_RUN, samePath, sameRun, type Position, type RunLine, type RunSnapshot } from "./activity";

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

// The kept transport is local. An observation can be consumed once, by the
// client which made it, only until the next reset, replacement or end.
type Target = NonNullable<Activity["target"]>;
const targets = new WeakMap<Target, { client: object; chat: string; turn: string; take(): void }>();

export function takeStop(client: object, chat: string, turn: string, target: Target): boolean {
  const owner = targets.get(target);
  if (!owner || owner.client !== client || owner.chat !== chat || owner.turn !== turn) return false;
  owner.take();
  return true;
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
  let dirty = false;
  let position: Position | undefined;
  let refused: string | null = null;
  let problem: string | null = null;
  let stateProblem: string | null = null;
  let ready = false;
  let version = 0;
  let lastEvent = 0;
  let release: number | undefined;
  let marker: AbortController | undefined;
  let target: Target | undefined;

  const publish = (): void => {
    if (!alive) return;
    const activity = ready && !pending && refused === null && (reality === null || reality === base?.realities?.scene) ? run.activity : null;
    const current = activity?.state === "running" && activity.cancellable && activity.turn ? activity.target : undefined;
    if (target !== current) {
      if (target) targets.delete(target);
      target = current;
      if (target && activity?.turn) {
        targets.set(target, {
          client, chat, turn: activity.turn,
          take() {
            if (run.activity) run = { ...run, activity: { ...run.activity, cancellable: false } };
            publish();
          },
        });
      }
    }
    state.update(held => ({ ...held, activity, view: shown(base), failed: refused ?? stateProblem ?? problem }));
  };

  const discard = (): void => {
    marker?.abort();
    marker = undefined;
    release = undefined;
    run = NO_RUN;
    publish();
  };

  // A matching release identifies the live run. The list can confirm only a
  // unique running non-settlement row, on path, at that very release instant.
  const tie = (): void => {
    const activity = run.activity;
    if (!ready || marker || release === undefined || !activity?.released || !activity.target || !activity.turn || activity.message) return;
    const { signal } = (marker = new AbortController());
    void client.call("GET /api/v1/chats/:chat/turns", { chat }, { query: { limit: 1 }, signal }).then(replyOf).then(result => {
      if (signal.aborted || !run.activity || run.activity.target !== activity.target) return;
      marker = undefined;
      const row = result.turns[0];
      if (!row || !row.onPath || row.id !== activity.turn || row.status !== "running" || !row.message?.trim()) return;
      const active = row.runs.filter(r => r.status === "running");
      const current = active[0];
      if (active.length !== 1 || !current || current.kind === "settle" || current.timings.ended !== null ||
          current.timings.released !== release || row.timings.released !== release) return;
      run = { ...run, activity: { ...run.activity, message: row.message } };
      publish();
    }).catch(error => {
      if (signal.aborted) return;
      problem = errorWords(error);
      discard();
    });
  };

  const read = (): void => {
    if (!alive || refused !== null) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    const mine = version;
    if (base) state.update(held => ({ ...held, status: "resyncing" }));
    const done = (view: StateView | null, error?: unknown): void => {
      reading = false;
      if (!alive) return;
      if (mine === version && refused === null) {
        if (view && view.chatId !== chat) {
          view = null;
          base = null;
          error = "stale";
        }
        ready = !!view;
        if (view) {
          base = view;
          stateProblem = null;
          if (run.activity?.message || marker) {
            marker?.abort();
            marker = undefined;
            if (run.activity) run = { ...run, activity: { ...run.activity, message: undefined } };
          }
          publish();
          tie();
        } else {
          pending?.abort();
          pending = null;
          if (error instanceof RpeError && (error.status === 401 || error.status === 403)) base = null;
          stateProblem = errorWords(error);
          discard();
        }
        state.update(held => ({ ...held, status: base ? "live" : "closed" }));
      }
      if (again) {
        again = false;
        read();
      }
    };
    stateRead(client, chat, reality).then(view => done(view), error => done(null, error));
  };

  const snapshot = async (signal: AbortSignal): Promise<RunSnapshot> => {
    const page = replyOf(await client.call("GET /api/v1/chats/:chat/board", { chat }, { signal }));
    signal.throwIfAborted();
    const result = boardLine(chat, page);
    const turn = result.halted;
    if (!turn) return result;
    const { halted } = replyOf(await client.call("GET /api/v1/chats/:chat/turns/:turn/halted", { chat, turn }, { signal }));
    const h = halted.find(item => item.turn === turn);
    if (h) result.line = foldRun(chat, result.line, [{ chat, seq: 0, at: h.at, kind: "turn_halted", data: { turn, message: h.message, cause: h.cause } }]);
    return result;
  };

  const catchUp = (): void => {
    if (!alive || refused !== null) return;
    if (pending) {
      dirty = true;
      return;
    }
    dirty = false;
    problem = null;
    const { signal } = (pending = new AbortController());
    discard();
    void snapshot(signal).then(result => {
      if (signal.aborted || dirty) return;
      const next = result.position;
      if (position && next && sameRun(position, next) &&
          (position.ended && !next.ended || next.through < position.through)) throw new Error("stale");
      if (next) position = next;
      else if (position) position.ended = true;
      run = result.line;
    }).catch(error => {
      if (signal.aborted) return;
      dirty = false;
      problem = errorWords(error);
    }).finally(() => {
      if (signal.aborted) return;
      pending = null;
      if (dirty) catchUp();
      else publish();
    });
  };

  const unfollow = client.follow(chat, {
    events(events, missed) {
      if (!alive || refused !== null) return;
      heard?.(events);
      let refresh = missed !== null;
      let reload = refresh;
      let released = false;
      const before = run;
      for (const event of events) {
        if (event.chat !== chat) continue;
        if (!Number.isSafeInteger(event.seq) || event.seq < lastEvent) {
          refresh = true;
          continue;
        }
        if (event.seq === lastEvent) continue;
        lastEvent = event.seq;
        if (event.kind === STATE_CHANGED || event.kind === REQUESTS_CHANGED) {
          reload = true;
          if (event.kind === STATE_CHANGED && (!run.activity || problem)) refresh = true;
          continue;
        }
        if (event.kind === "delta") {
          const d = event.data;
          if (refresh || pending || !position || position.ended || d.run !== position.run || !d.scope ||
              !d.generation || !sameRun(position, { run: d.run, scope: d.scope, generation: d.generation }) ||
              (d.path && !samePath(position.path, d.path))) continue;
        } else if (event.kind === "trace") {
          const r = event.data;
          if (r.scope?.chat !== chat) continue;
          const kind = r.event.kind;
          if (!position || r.run !== position.run) {
            if (pending || kind === "run_started" || kind === "resumed" && "run" in r.event ||
                kind === "run_ended" && run.beside?.includes(r.run) ||
                kind === "approval_asked" || kind === "approval_answered" || kind === "player_answered") refresh = true;
            continue;
          }
          if (!r.generation || !sameRun(position, { run: r.run, generation: r.generation, scope: r.scope }) ||
              (r.path && !samePath(position.path, r.path)) || !Number.isSafeInteger(r.seq)) {
            refresh = true;
            continue;
          }
          if (position.ended || r.seq <= position.through) continue;
          if (r.seq !== position.through + 1 || pending || !ready || kind === "run_started" || kind === "resumed" ||
              kind === "paused" || kind === "approval_asked" || kind === "approval_answered" ||
              kind === "job" || kind === "player_answered") refresh = true;
          position.through = r.seq;
          if (kind === "run_ended") {
            position.ended = true;
            marker?.abort();
            marker = undefined;
            release = undefined;
          }
        } else if (event.kind === "released") {
          if (pending) refresh = true;
          if (!position || position.ended || position.run !== event.data.run || event.data.at < (run.activity?.since ?? Infinity)) continue;
          if (release !== undefined && release !== event.data.at) refresh = true;
          else if (release === undefined && Number.isFinite(event.data.at)) {
            release = event.data.at;
            released = true;
          }
        } else if (event.kind === "job") {
          refresh = true;
        } else if (event.kind === "turn_halted" || event.kind === "empty_reply") {
          // These notifications carry a turn, but no generation. Recover a cut if the run still appears live.
          if (pending) refresh = true;
          else if (position && position.scope.turn !== event.data.turn) continue;
          else if (run.activity?.state === "running" && !("gone" in event.data)) refresh = true;
        } else if (event.kind === "history_hide") {
          if (pending) refresh = true;
        } else continue;
        if (!refresh && !pending && ready && !problem) run = foldRun(chat, run, [event]);
      }
      if (refresh) catchUp();
      else if (run !== before || released) {
        publish();
        if (released) tie();
      }
      if (reload) read();
    },
    reset() {
      if (!alive) return;
      version++;
      lastEvent = 0;
      ready = false;
      refused = null;
      pending?.abort();
      pending = null;
      catchUp();
      read();
    },
    refused(words) {
      if (!alive) return;
      version++;
      ready = false;
      refused = words;
      base = null;
      pending?.abort();
      pending = null;
      discard();
    },
  });

  return {
    get: () => state.get(),
    subscribe: (listener) => state.subscribe(listener),
    read() {
      if (problem || stateProblem) catchUp();
      read();
    },
    stop() {
      if (!alive) return;
      alive = false;
      if (target) targets.delete(target);
      pending?.abort();
      marker?.abort();
      unfollow();
    },
  };
}
