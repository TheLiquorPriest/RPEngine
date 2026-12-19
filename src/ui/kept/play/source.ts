// The HUD and reply marker share the chat's state follower. Startup and gap recovery
// read one activity page. Only the live stream supplies trace sequence numbers.

import { PAGE_DEFAULTS } from "../../../shared/page-settings";
import type { Activity } from "../../../shared/turn-activity";
import type { SyncState } from "../../../frontend/protocol-client";
import type { LiveEvent } from "../../../shared/api";
import type { StateView } from "../../../shared/state-view";
import { createStore, type Readable } from "../../store";
import { replyOf, type RpeClient } from "../../client";
import { errorWords } from "../../words";
import { activityLine, foldRun, NO_RUN, samePath, sameRun, type Position, type RunLine, type RunSnapshot } from "./activity";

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

// One state read per client, chat and reality. Release the underlying
// request only when its last surface goes away.
type StateRead = { now: Promise<StateView>; cancel: AbortController; readers: number };
const FLIGHTS = new WeakMap<object, Map<string, StateRead>>();

function stateRead(client: Pick<RpeClient, "call"> & Partial<Pick<RpeClient, "state">>, chat: string, reality: string | null, signal: AbortSignal) {
  const scope = client.state ?? client;
  let flights = FLIGHTS.get(scope);
  if (!flights) FLIGHTS.set(scope, flights = new Map());
  const key = JSON.stringify([chat, reality]);
  let flight = flights.get(key);
  const forget = () => { if (flights.get(key) === flight) flights.delete(key); };
  if (!flight) {
    const cancel = new AbortController();
    const now = client.call("GET /api/v1/chats/:chat/state", { chat },
      { signal: cancel.signal, query: reality === null ? undefined : { reality } }).then(replyOf);
    flights.set(key, flight = { now, cancel, readers: 0 });
    now.then(forget, forget);
  }
  flight.readers++;
  const stop = () => {
    if (--flight.readers === 0) {
      forget();
      flight.cancel.abort();
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  return flight.now.finally(() => {
    signal.removeEventListener("abort", stop);
    if (!signal.aborted) flight.readers--;
  });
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
export function chatState(client: Pick<RpeClient, "call" | "follow" | "pageSettings">, chat: string, heard?: (events: readonly LiveEvent[]) => void, reality: string | null = null): ChatState {
  // Before anything is read: no view, and a read on its way.
  const state = createStore<SyncState>({ chatId: chat, rev: null, view: null, status: "syncing", resyncs: 0, activity: null, canStop: null, failed: null });
  let alive = true;
  let attached = false;
  let reading: AbortController | undefined;
  let buffered: LiveEvent[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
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
  let stateChanges = 0;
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
    if (!alive || !attached || refused !== null) return;
    if (reading) {
      again = true;
      return;
    }
    const { signal } = (reading = new AbortController());
    const mine = version;
    const changes = stateChanges;
    if (base) state.update(held => ({ ...held, status: "resyncing" }));
    const done = (view: StateView | null, error?: unknown): void => {
      if (!alive || signal.aborted) return;
      reading = undefined;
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
          if (error instanceof Error && "status" in error && (error.status === 401 || error.status === 403)) suspend(error.message);
          stateProblem = errorWords(error);
          discard();
        }
        state.update(held => ({ ...held, stateChanges: changes, status: base ? "live" : "closed" }));
      }
      if (again) {
        again = false;
        read();
      }
    };
    stateRead(client, chat, reality, signal).then(view => done(view), error => done(null, error));
  };

  const snapshot = async (signal: AbortSignal): Promise<RunSnapshot> => {
    const page = replyOf(await client.call("GET /api/v1/chats/:chat/activity", { chat }, { signal, singleAttempt: true }));
    signal.throwIfAborted();
    const result = activityLine(chat, page);
    const turn = result.halted;
    if (!turn || dirty) return result;
    const { halted } = replyOf(await client.call("GET /api/v1/chats/:chat/turns/:turn/halted", { chat, turn }, { signal }));
    const h = halted.find(item => item.turn === turn);
    if (h) result.line = foldRun(chat, result.line, [{ chat, seq: 0, at: h.at, kind: "turn_halted", data: { turn, message: h.message, cause: h.cause } }]);
    return result;
  };

  const catchUp = (): void => {
    if (!alive || !attached || refused !== null) return;
    if (pending) {
      dirty = true;
      return;
    }
    dirty = false;
    buffered = [];
    bytes = 0;
    problem = null;
    const { signal } = (pending = new AbortController());
    discard();
    void snapshot(signal).then(result => {
      if (signal.aborted || dirty) return;
      const next = result.position;
      if (position && next && sameRun(position, next)) {
        if (position.ended || position.epoch !== next.epoch) throw new Error("stale");
        next.through = position.through;
      }
      if (next) position = next;
      else if (position) position.ended = true;
      run = result.line;
    }).catch(error => {
      if (signal.aborted) return;
      if (error instanceof Error && "status" in error && (error.status === 403 || error.status === 401)) {
        suspend(error.message);
        return;
      }
      problem = errorWords(error);
    }).finally(() => {
      if (signal.aborted) return;
      pending = null;
      const held = buffered;
      buffered = [];
      if (dirty) catchUp();
      else {
        if (!problem && held.length) receive(held, null, true);
        publish();
        tie();
      }
    });
  };

  function receive(events: readonly LiveEvent[], missed: { from: number; to: number } | null, replay = false) {
    if (!alive || !attached || refused !== null) return;
    if (!replay) heard?.(events);
    let refresh = missed !== null;
    let reload = refresh;
    let released = false;
    const before = run;
    for (const event of events) {
      if (event.chat !== chat) continue;
      if (!replay && (!Number.isSafeInteger(event.seq) || event.seq < lastEvent)) {
        refresh = true;
        continue;
      }
      if (!replay && event.seq === lastEvent) continue;
      if (!replay) lastEvent = event.seq;
      if (event.kind === STATE_CHANGED || event.kind === REQUESTS_CHANGED) {
        reload = true;
        refresh = true;
        continue;
      }
      if (pending) {
        if (refresh || dirty) continue;
        if (event.kind === "job") refresh = true;
        else if (event.kind === "trace" || event.kind === "delta" || event.kind === "released" ||
            event.kind === "history_hide" || event.kind === "turn_halted" || event.kind === "empty_reply") {
          const limits = client.pageSettings?.get() ?? PAGE_DEFAULTS;
          bytes += encoder.encode(JSON.stringify(event)).length;
          if (buffered.length >= limits.boardRows || bytes > limits.filePieceBytes) refresh = true;
          else buffered.push(event);
        }
        continue;
      }
      if (event.kind === "delta") {
        const d = event.data;
        if (refresh || !position || position.ended || d.run !== position.run || !d.scope ||
            !d.generation || !sameRun(position, { run: d.run, scope: d.scope, generation: d.generation }) ||
            (d.path && !samePath(position, d.path))) continue;
      } else if (event.kind === "trace") {
        const r = event.data;
        if (r.scope?.chat !== chat) continue;
        const kind = r.event.kind;
        if (!position || r.run !== position.run) {
          if (kind === "run_started" || kind === "resumed" && "run" in r.event ||
              kind === "run_ended" && run.beside?.includes(r.run) ||
              kind === "approval_asked" || kind === "approval_answered" || kind === "player_answered") refresh = true;
          continue;
        }
        if (!r.generation || !sameRun(position, { run: r.run, generation: r.generation, scope: r.scope }) ||
            (r.path && !samePath(position, r.path)) || !Number.isSafeInteger(r.seq)) {
          refresh = true;
          continue;
        }
        if (position.ended || position.through !== undefined && r.seq <= position.through) continue;
        if (position.through !== undefined && r.seq !== position.through + 1 || kind === "resumed" ||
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
        if (position && position.scope.turn !== event.data.turn) continue;
        else if (run.activity?.state === "running" && !("gone" in event.data)) refresh = true;
      } else if (event.kind !== "history_hide") continue;
      if (!refresh && !problem) run = foldRun(chat, run, [event]);
    }
    if (refresh) catchUp();
    else if (run !== before || released) {
      publish();
      if (released) tie();
    }
    if (reload) {
      stateChanges++;
      read();
    }
  }

  function suspend(words?: string) {
    if (!alive) return;
    version++;
    attached = ready = again = false;
    refused = words ?? null;
    if (words !== undefined) {
      base = null;
      position = undefined;
    }
    reading?.abort();
    reading = undefined;
    pending?.abort();
    pending = null;
    buffered = [];
    discard();
  }

  const unfollow = client.follow(chat, {
    retain: true,
    attached() { if (!attached) reset(); },
    events: receive,
    suspended(reason) {
      if (reason === "disconnected") base = null;
      suspend();
    },
    refused: suspend,
    reset,
  });

  function reset() {
    if (!alive) return;
    if (base) stateChanges++;
    attached = true;
    reading?.abort();
    reading = undefined;
    again = false;
    version++;
    lastEvent = 0;
    ready = false;
    refused = null;
    pending?.abort();
    pending = null;
    catchUp();
    // Let the other observers leave the old state read before joining
    // the replacement after a reset on the same client.
    const mine = version;
    queueMicrotask(() => { if (mine === version && !reading) read(); });
  }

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
      reading?.abort();
      buffered = [];
      if (target) targets.delete(target);
      pending?.abort();
      marker?.abort();
      unfollow();
    },
  };
}
