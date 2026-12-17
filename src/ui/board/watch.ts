// Live §5.3. A selection owns its cut, reads and expansion cache. The client
// multiplexes different selections of the same chat onto one follow.
import { LIVE_JOBS, type LiveEvent, type LiveMissed } from "../../shared/api";
import type { BoardKey, BoardPress, BoardRead, BoardRun } from "../../shared/board";
import { PAGE_DEFAULTS } from "../../shared/page-settings";
import { replyOf, RpeError, type RpeClient } from "../client";
import { applyBoard, applyBoardTrace, EMPTY_LIVE, type LiveModel } from "../live-model";
import type { FailureShown, Watched, WatchLimits } from "../live-watch";
import type { Timers } from "../roads";
import { Streams } from "../streams";
import { Whole } from "../whole";
import { errorWords } from "../words";
import { check, deadline, samePath, sourceId, where } from "./read";

export interface TalkLocation { session: string; run: string; generation: string }
export interface Selection { chat: string | null; turn?: string; target?: BoardKey; talk?: TalkLocation }

export function matchesTalk(talk: TalkLocation, r: BoardRun) {
  return r.what === "talk" && r.scope.chat === undefined && r.scope.turn === undefined
    && r.scope.session === talk.session && r.run === talk.run && r.generation === talk.generation;
}
export interface BoardWatch extends Watched {
  access?: string;
  /** A refused follow cannot refresh in place. */
  refused?: boolean;
  /** The observed cut can be retired before the next scheduled redraw. */
  current(selection: Selection): boolean;
  streams: Streams | null;
  whole: Whole | null;
  stale: boolean;
  next(): void;
  refresh(): void;
}

// The chat route also discovers other active runs and its latest job. A
// logical turn may include a held run whose recorded turn is different.
function selected(page: BoardRead, turn: string): BoardRead {
  const runs = page.runs.filter(run => (run.turn ?? run.scope.turn) === turn);
  const ids = new Set(runs.map(sourceId));
  const keep = (key: BoardKey) => ids.has(sourceId(key));
  const chosen = ({ press }: { press: BoardPress }) => {
    const matches = page.runs.filter(r => r.run === press.run && r.generation === press.generation);
    return matches.length === 1 && matches[0] && keep(matches[0]);
  };
  return {
    ...page, runs, choices: page.choices?.filter(chosen),
    waiting: page.waiting && { ...page.waiting, items: page.waiting.items.filter(chosen) },
    rows: page.rows.filter(keep), watermarks: page.watermarks.filter(keep),
    streamHeads: page.streamHeads.filter(keep),
    gaps: page.gaps.filter(g => !g.run && !g.scope || g.scope?.turn === turn ||
      g.scope && g.run && g.generation && keep({ run: g.run, scope: g.scope, generation: g.generation })),
  };
}

// §5.3. Only active work promises a stream. The first chat page can
// certify quiet even when older records are missing or on another page.
export function idleBoard(page?: BoardRead) {
  return !!page && (page.activeComplete ?? (!page.more && !page.gaps.length))
    && !page.streamHeads.length && page.runs.every(r => r.state === "ended" || r.state === "parked");
}

interface Shared {
  viewers: Set<(value: BoardWatch) => void>;
  current?: BoardWatch;
  stop(): void;
}

const watching = new WeakMap<RpeClient, Map<string, Shared>>();

export function selectionId({ chat, turn, target, talk }: Selection) {
  return JSON.stringify([chat, turn, target && sourceId(target), talk && [talk.session, talk.run, talk.generation]]);
}

export function observe(client: RpeClient, selection: Selection, timers: Timers, change: (value: BoardWatch) => void,
  limits: () => WatchLimits) {
  const id = selectionId(selection);
  let all = watching.get(client);
  if (!all) watching.set(client, all = new Map());
  let scope = all.get(id);
  if (!scope) {
    const group: Shared = { viewers: new Set(), stop() {} };
    all.set(id, group);
    group.stop = start(client, selection, timers, value => {
      group.current = value;
      for (const viewer of group.viewers) viewer(value);
    }, limits);
    scope = group;
  }
  const viewer = (value: BoardWatch) => change(value);
  scope.viewers.add(viewer);
  if (scope.current) change(scope.current);
  return () => {
    if (!scope.viewers.delete(viewer) || scope.viewers.size) return;
    all.delete(id);
    scope.stop();
  };
}

function start(client: RpeClient, { chat, turn, target, talk }: Selection, timers: Timers, change: (value: BoardWatch) => void,
  limits: () => WatchLimits) {
  const bound = () => ({
    rows: limits().boardRows ?? PAGE_DEFAULTS.boardRows, chars: limits().pieceBytes ?? PAGE_DEFAULTS.filePieceBytes,
    parallel: limits().keepRuns, timers, readMs: limits().readMs ?? PAGE_DEFAULTS.startMs,
  });
  const channel = chat ?? LIVE_JOBS;
  const selectedId = selectionId({ chat, turn, target, talk });
  let alive = true;
  let attached = false;
  let access: string | undefined;
  let expiry: unknown = null;
  const encoder = new TextEncoder();
  let quiet = false;
  let refused = false;
  let behind = 0;
  let failures: FailureShown[] = [];
  let model: LiveModel = EMPTY_LIVE;
  let problem: string | null = null;
  let request: AbortController | undefined;
  let again = false;
  let queue: LiveEvent[] = [];
  let queued = 0;
  let draw: unknown = null;
  let silence: unknown = null;
  let streams: Streams | null = null;
  let whole: Whole | null = null;
  let lastDraw = -Infinity;
  let renewed = false;
  const ended = new Map<string, Pick<BoardRun, "path" | "ended">>();

  function publish() {
    draw = null;
    if (!alive) return;
    lastDraw = timers.now();
    const stale = !attached || quiet || !!request || !!problem || again || !!model.board?.controlsStale;
    const view = stale && model.board ? { ...model, board: { ...model.board, choices: undefined, waiting: undefined } } : model;
    change({ model: view, access, refused, streams, whole, behind, failures, problem, loading: !!request,
      current: selection => selectedId === selectionId(selection) && alive && attached && !refused && !quiet
        && !request && !again && !problem && !stale && view.board === model.board,
      stale, next, refresh, letGo: [], detail: null });
  }
  function soon() {
    if (draw !== null || !alive) return;
    const delay = limits().renderMs - (timers.now() - lastDraw);
    if (delay <= 0) publish();
    else draw = timers.setTimeout(publish, delay);
  }
  function heartbeat() {
    quiet = false;
    if (silence !== null) timers.clearTimeout(silence);
    silence = timers.setTimeout(() => {
      silence = null;
      // The transport reports suspension, refusal and reconnection even
      // without events. Silence on an idle subscription is not a lost link.
      if (idleBoard(model.board)) return;
      quiet = true;
      soon();
    }, limits().silenceMs ?? PAGE_DEFAULTS.reconnectMaxMs);
  }
  function expire() {
    if (expiry !== null) timers.clearTimeout(expiry);
    expiry = null;
    const board = model.board;
    if (!board) return;
    const now = timers.now();
    let until = Infinity;
    const fresh = ({ expires }: { expires?: number }) => {
      if (expires === undefined) return true;
      if (!Number.isSafeInteger(expires) || expires <= now) return false;
      until = Math.min(until, expires);
      return true;
    };
    model = { ...model, board: { ...board, choices: board.choices?.filter(fresh),
      waiting: board.waiting && { ...board.waiting, items: board.waiting.items.filter(fresh) } } };
    if (until < Infinity) expiry = timers.setTimeout(() => { expire(); soon(); }, Math.min(until - now, 2147483647));
  }
  function clear() {
    if (expiry !== null) timers.clearTimeout(expiry);
    expiry = null;
    request?.abort();
    request = undefined;
    streams?.clear();
    streams = null;
    whole?.close();
    whole = null;
    model = EMPTY_LIVE;
    again = false;
    queue = [];
    queued = 0;
  }
  function deny(words: string | null, reconnecting = false) {
    if (!reconnecting) access = undefined;
    refused = !reconnecting;
    attached = false;
    clear();
    failures = [];
    ended.clear();
    problem = words;
    if (silence !== null) timers.clearTimeout(silence);
    silence = null;
    if (draw !== null) timers.clearTimeout(draw);
    publish();
  }
  function failed(error: unknown) {
    if (!alive || refused) return;
    if (error instanceof RpeError && (error.status === 401 || error.status === 403)) return deny(error.message);
    if (error instanceof RpeError && (error.status === 409 || error.status === 410) && !renewed) {
      renewed = true;
      refresh();
      return;
    }
    clear();
    problem = errorWords(error);
    soon();
  }
  function refresh() {
    if (!alive || !attached || refused) return;
    clear();
    void read();
    soon();
  }
  function next() {
    if (alive && !refused && !request && model.board?.next) {
      void read(model.board.next);
      soon();
    }
  }
  function catchUp(run?: BoardRun) {
    if (request) {
      streams?.clear();
      again = true;
    } else if (run) {
      // Suspend the affected openings before any outstanding prefix can
      // publish across a missed lifecycle change.
      streams?.suspend(run);
      void read(undefined, run);
      soon();
    } else refresh();
  }

  async function read(cursor?: string, repair?: BoardRun) {
    const current = new AbortController();
    request = current;
    problem = null;
    const signal = current.signal;
    const release = deadline(timers, bound().readMs, current);
    const key = repair ?? target;
    const mark = repair && model.board?.watermarks.find(w => sourceId(w) === sourceId(repair));
    const from = (mark?.through ?? 0) + 1;
    try {
      if (turn !== undefined) check(turn.trim() && chat !== null);
      if (key) check((key.scope.chat ?? null) === chat && key.scope.session && key.run && key.generation && (!turn || (repair?.turn ?? key.scope.turn) === turn));
      if (talk) check(!target && chat === null && turn === undefined && talk.session.trim() && talk.run.trim()
        && talk.generation.trim() && (!repair || matchesTalk(talk, repair)));
      const fetchPage = async (cursor?: string): Promise<BoardRead> => key
        ? replyOf(await client.call("GET /api/v1/runs/:run/board", { run: key.run }, { query: { ...where(key), from, cursor }, singleAttempt: true, signal }))
        : talk ? replyOf(await client.call("GET /api/v1/runs/:run/board", { run: talk.run },
          { query: { session: talk.session, generation: talk.generation, from, cursor }, singleAttempt: true, signal }))
        : chat === null
          ? await client.call("GET /api/v1/jobs/board", {}, { query: { cursor }, singleAttempt: true, signal })
          : replyOf(await client.call("GET /api/v1/chats/:chat/board", { chat }, { query: { turn, cursor }, singleAttempt: true, signal }));
      let page = await fetchPage(cursor);
      signal.throwIfAborted();
      const before = model.board;
      const first = page;
      let updated = model;
      const { rows, parallel, chars } = bound();
      if (access && access !== page.access) {
        ended.clear();
        failures = [];
        queue = [];
        queued = 0;
      }
      for (let n = 1; ; n++) {
        if (!page.access?.trim() || page.gaps.some(g => g.reason === "forbidden")) throw new RpeError(403, "forbidden");
        check(page.runs.every(r => (r.scope.chat ?? null) === chat && (!key || sourceId(r) === sourceId(key))
          && (talk ? matchesTalk(talk, r) : chat !== null || r.what === "job")));
        check(!page.gaps.some(g => g.reason === "expired" || g.reason === "stale"));
        if (repair) {
          check(page.runs.length && page.runs.every(r => samePath(r.path, repair.path))
            && page.asOf === first.asOf && page.waitingRev === first.waitingRev && samePath(page.scope, first.scope));
        }
        if (turn && !repair) {
          check(page.scope.turn === turn);
          page = selected(page, turn);
        }
        const runs = page.runs.map((view): BoardRun => {
          const run = repair?.turn ? { ...view, turn: repair.turn, kind: repair.kind } : view;
          const terminal = ended.get(sourceId(run));
          return terminal && samePath(run.path, terminal.path) ? { ...run, state: "ended", ended: terminal.ended } : run;
        });
        updated = applyBoard(updated, { ...page, runs }, rows, repair ? "repair" : cursor ? "next" : "snapshot",
          chars, target || turn ? undefined : chat ?? undefined);
        // A partial inventory can still contain individually verified
        // controls. Retain them across history pages. A gap on the
        // original read cannot be repaired by appending history.
        if (updated.board && cursor && page.activeComplete === undefined && before?.activeComplete
          && !updated.board.gaps.some(g => g.reason === "oversize")) {
          updated.board.activeComplete = true;
        }
        if (updated.board && (page.activeComplete === false || (cursor || repair) && before?.activeComplete === false)) {
          updated.board.activeComplete = false;
          if (page.activeComplete === false ? page.gaps.length : !before?.waiting) {
            updated.board.choices = undefined;
            updated.board.waiting = undefined;
          }
        }
        if (!repair || !page.more) break;
        if (n >= parallel) {
          const board = updated.board!;
          const gap: BoardRead["gaps"][number] = { scope: repair.scope, run: repair.run, generation: repair.generation, reason: "overloaded" };
          updated = { ...updated, board: { ...board, gaps: [...board.gaps, gap].slice(-rows) } };
          break;
        }
        const token = page.next;
        page = await fetchPage(token);
        signal.throwIfAborted();
        check(token !== page.next && page.watermarks[0]?.asOf === first.watermarks[0]?.asOf);
      }
      access = page.access;
      model = updated;
      if (!cursor && !repair) heartbeat();
      expire();
      rememberEnds();
      if (repair && (before?.waitingRev !== page.waitingRev || model.board?.controlsStale)) again = true;
      if (repair && before?.asOf !== page.asOf) {
        whole?.close();
        whole = null;
      }
      if (again) {
        refresh();
        return;
      }
      streams ??= new Streams(client, bound, soon, failed);
      whole ??= new Whole(client, bound, failed);
      streams.sync(model.board!);
      const held = queue;
      queue = [];
      queued = 0;
      request = undefined;
      // A later record can trigger repair before its predecessor arrives.
      // Fold buffered records by source sequence before their positioned deltas.
      const records = held.filter(e => e.kind === "trace").sort((a, b) => a.data.seq - b.data.seq);
      replay(records, repair);
      replay(held.filter(e => e.kind === "delta"), repair);
      soon();
    } catch (error) {
      if (!signal.aborted || signal.reason instanceof RpeError) failed(error);
    } finally {
      release();
    }
  }

  function rememberEnds() {
    for (const run of model.board?.runs ?? []) if (run.state === "ended") {
      ended.set(sourceId(run), { path: run.path, ended: run.ended });
    }
    while (ended.size > bound().rows) ended.delete(ended.keys().next().value!);
  }

  function hold(event: LiveEvent) {
    if (again) return;
    const { rows, chars } = bound();
    queued += encoder.encode(JSON.stringify(event)).length;
    if (queue.length >= rows || queued > chars) {
      queue = [];
      again = true;
    } else queue.push(event);
  }

  function replay(events: readonly LiveEvent[], repaired?: BoardRun) {
    for (const event of events) {
      if (event.chat !== channel || event.kind !== "trace" && event.kind !== "delta") continue;
      const data = event.data;
      if (target && data.run !== target.run || talk && data.scope?.session !== talk.session) continue;
      if (turn && data.scope?.turn !== turn && !model.board?.runs.some(r => r.run === data.run && r.scope.turn === data.scope?.turn)) continue;
      if (!data.scope || !data.generation || !data.path) continue;
      if ((data.scope.chat ?? null) !== chat) throw new RpeError(409, "stale");
      const key = { scope: data.scope, generation: data.generation, run: data.run };
      const id = sourceId(key);
      const run = model.board?.runs.find(r => sourceId(r) === id);
      if (request) {
        if (run && event.kind === "trace") {
          const { kind } = event.data.event;
          if (kind === "run_ended" || kind === "agent_ended" || kind === "call_started"
            || kind === "call_ended" || kind === "call_failed") streams?.suspend(run);
        }
        hold(event);
        continue;
      }
      if (!run) {
        if (talk) {
          if ((data.run !== talk.run || data.generation !== talk.generation) && model.board?.runs.some(r => r.state === "active")) catchUp();
          continue;
        }
        if (target) {
          if (data.run === target.run && data.generation !== target.generation && model.board?.runs.some(r => r.state === "active")) catchUp();
          continue;
        }
        if (event.kind === "trace") catchUp();
        continue;
      }
      check(samePath(data.path, run.path));
      if (event.kind === "delta") {
        const d = event.data;
        if (run.state !== "active" || d.attempt === undefined || d.fromSeq === undefined || d.toSeq === undefined) continue;
        check([d.call, d.attempt, d.fromSeq, d.toSeq].every(n => Number.isSafeInteger(n) && n >= 0) && d.fromSeq <= d.toSeq);
        streams?.piece({ ...key, agent: d.agent, call: d.call, attempt: d.attempt }, d);
        continue;
      }
      const record = event.data;
      renewed = false;
      const through = model.board?.watermarks.find(w => sourceId(w) === id)?.through;
      if (through != null && record.seq <= through) continue;
      // A trace alone cannot reopen parked work or confirm its Stop.
      if (run.state === "parked" || through == null || record.seq !== through + 1) {
        if (repaired && sourceId(repaired) === id) {
          const board = model.board!;
          const gap: BoardRead["gaps"][number] = { ...key, from: (through ?? 0) + 1, to: record.seq, reason: "unknown" };
          model = { ...model, board: { ...board, gaps: [...board.gaps, gap].slice(-bound().rows) } };
        } else {
          catchUp(run);
          hold(event);
        }
        continue;
      }
      model = applyBoardTrace(model, key, record, bound().rows);
      streams?.sync(model.board!);
      const e = record.event;
      if (e.kind === "run_ended") rememberEnds();
      else if (e.kind === "player_answered" || e.kind === "paused" || e.kind === "resumed" || e.kind === "waiting"
        || e.kind === "approval_asked" || e.kind === "approval_answered" || e.kind === "tried_again" || e.kind === "runs_on"
        || (e.kind === "session" || e.kind === "window_changed" || e.kind === "agent_started" || e.kind === "agent_ended")
          && (model.board?.choices?.length || model.board?.waiting)
        || (e.kind === "call_started" || e.kind === "call_ended" || e.kind === "call_failed")
          && model.board?.choices?.some(c => c.kind === "agent" && c.press.run === run.run && c.press.generation === run.generation)) {
        catchUp(run);
      }
    }
  }

  const off = client.follow(channel, {
    attached() {
      // A proved Direct socket can take over without a disconnection.
      // Its follow boundary needs a fresh cut even on a quiet chat.
      if (!alive) return;
      refused = false;
      renewed = false;
      quiet = false;
      attached = true;
      heartbeat();
      refresh();
    },
    suspended() {
      if (!alive || refused) return;
      deny(null, true);
    },
    reset() {
      if (!alive || refused) return;
      renewed = false;
      attached = true;
      quiet = false;
      heartbeat();
      refresh();
    },
    events(events, missed: LiveMissed | null) {
      if (!alive || refused || !attached) return;
      try {
        let invalid = quiet && !request;
        heartbeat();
        if (missed) behind += missed.to - missed.from + 1;
        for (const e of events) {
          if (e.chat !== channel) continue;
          if (e.kind === "handler_failed" && !target && !talk && !turn) {
            failures = [...failures, { seq: e.seq, at: e.at, ...e.data }].slice(-limits().keepFailures);
          }
          if (!talk && (e.kind === "requests" || e.kind === "state" || e.kind === "job" && (!turn || e.data.job.scope.turn === turn))) invalid = true;
        }
        if (invalid) catchUp();
        else if (missed) {
          const matches = model.board?.runs.filter(r => r.run === missed.run && r.generation === missed.generation);
          catchUp(matches?.length === 1 ? matches[0] : undefined);
        }
        replay(events);
        soon();
      } catch (error) { failed(error); }
    },
    refused(words) { if (alive) deny(words); },
  });
  const release = client.state.subscribe(state => {
    if (state.phase === "signed-out" || state.phase === "failed") deny(state.error);
    else if (state.phase !== "direct" && state.phase !== "relay") deny(null, state.phase === "connecting");
  });
  // Both a new and an already shared follow acknowledge asynchronously.
  // In either case the first page must cover that boundary.
  return () => {
    alive = false;
    clear();
    if (silence !== null) timers.clearTimeout(silence);
    if (draw !== null) timers.clearTimeout(draw);
    release();
    off();
  };
}
