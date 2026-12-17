// The protected port admits paired records once, synchronously, at the original
// operation. H owns durable recovery. Only historic callers use watchTrace,
// runRecords or turnRecords and the non-durable trace.jsonl fallback.

import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRef, JsonValue, Log, RunScope, StockTraceRecord, StreamPiece, TraceDelta, TracePort, TraceRecord, WatchesApi, WatchSubscription } from "rp-harness/contract";
import type { TraceIntake } from "../app/live";
import { activeIndex, boardLifecycle, type TraceOwner } from "./board/active";
import { digest } from "./evidence/scope";
import { Projection, scopedTraces, traceScope } from "./trace-projection";
import { type App, LIVE_JOBS, type LiveHub } from "../app";
import { isRecord } from "../shared/json";
import { type CharacterCalls, type TreeFiles, TURN_TRACE } from "../tree";
import type { RunTimes } from "./spans";
import type { TurnLedgerStore } from "./ledger";
import type { CallRows } from "./usage";

/** A record of an agent's traffic, whose payload live/durable storage holds. */
const isTraffic = (record: TraceRecord): record is TraceRecord & { agent: AgentRef } =>
  record.agent !== undefined && (record.event.kind === "call_ended" || record.event.kind === "tool_started" || record.event.kind === "tool_ended");

/**
 * The rows of a JSON-lines file that `takes` takes, none where there is no file. A line torn by a crash, or written over, costs that line:
 * the rest is read, and the log says how many were passed over, and of which file (`name`, below the folder).
 */
async function readLines(folder: string, name: string, takes: (row: Record<string, unknown>) => boolean, log: Log): Promise<Record<string, unknown>[]> {
  const file = Bun.file(join(folder, name));
  if (!(await file.exists())) return [];
  const rows: Record<string, unknown>[] = [];
  let unreadable = 0;
  for (const line of (await file.text()).split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row: unknown = JSON.parse(line);
      if (isRecord(row) && takes(row)) rows.push(row);
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  if (unreadable > 0) log.warn("Lines of a turn's trace could not be read and were left out of the turn's trace.", { file: name, lines: unreadable });
  return rows;
}

/** A record with its traffic stripped to empty placeholders (`kept` / earlier-build `trace.jsonl` without transcripts). */
function withoutTraffic(record: TraceRecord): TraceRecord {
  if (!isTraffic(record)) return record;
  const { event } = record;
  switch (event.kind) {
    case "call_ended": {
      const { thinking: _thinking, thinkingSummary: _summary, ...rest }: typeof event & { thinkingSummary?: string } = event;
      return {
        ...record,
        event: {
          ...rest,
          text: "",
          toolCalls: event.toolCalls.map((call) => ({ ...call, args: null as JsonValue })),
        },
      };
    }
    case "tool_started":
      return { ...record, event: { ...event, args: null as JsonValue } };
    case "tool_ended": {
      const { content: _content, reports: _reports, error: _error, ...result } = event.result;
      return { ...record, event: { ...event, result: { ...result, content: [] } } };
    }
    default:
      return record;
  }
}

/**
 * Normalizes an earlier build's `trace.jsonl` record (whose `withoutTraffic` omitted `text`, `args`, `content`)
 * so its shape matches `TraceRecord` without reading RPH's transcript files.
 */
function normalizeLegacyTraffic(record: TraceRecord): TraceRecord {
  if (!isTraffic(record)) return record;
  const { event } = record;
  switch (event.kind) {
    case "call_ended":
      return {
        ...record,
        event: {
          ...event,
          text: typeof event.text === "string" ? event.text : "",
          ...(typeof event.thinking === "string" ? { thinking: event.thinking } : {}),
          toolCalls: event.toolCalls.map((call) => ({ ...call, args: (call.args !== undefined ? call.args : null) as JsonValue })),
        },
      };
    case "tool_started":
      return { ...record, event: { ...event, args: (event.args !== undefined ? event.args : null) as JsonValue } };
    case "tool_ended":
      return {
        ...record,
        event: {
          ...event,
          result: {
            ...event.result,
            content: Array.isArray(event.result.content) ? event.result.content : [],
          },
        },
      };
    default:
      return record;
  }
}

export interface TraceDeps {
  live: LiveHub;
  files: TreeFiles;
  /** The tool calls of the agents that play a character, given every record as it comes, before the call runs: each such agent reads its own calls' kept answers (`CharacterCalls`). Absent: none is followed. */
  characters?: Pick<CharacterCalls, "heard">;
  /** The turn's runs, given every record and piece as it comes: they take RPH's own id for each of theirs, and the times of its lead's writing (`spans.ts`). */
  runs: Pick<RunTimes, "record" | "delta"> & Partial<Pick<RunTimes, "forgetTrace">>;
  /** The rows of the model calls, given every record as it comes: each call's row is queued as its end passes, and the trace never waits for it (`usage.ts`). */
  calls: Pick<CallRows, "record"> & Partial<Pick<CallRows, "forgetTrace">>;
  /** The turn ledger, given every record as it comes (`ledger.ts`). Absent in unit tests of the trace alone. */
  ledger?: Pick<TurnLedgerStore, "record"> & Partial<Pick<TurnLedgerStore, "forgetTrace">>;
  /** Whether runs are backed by durable seats (`true` by default). When `false`, writes `trace.jsonl` so pre-restart runs stay readable. */
  durable?: boolean;
  log: Log;
}

/** Only the durable turn port opts into paired ingestion. */
export interface TraceReceiver extends TracePort {
  bindTrace?(options: { queueEvents: number; follows: number }, app: Pick<App, "db" | "writes">): {
    (owner: TraceOwner, item: StockTraceRecord | StreamPiece): ReturnType<TraceIntake>;
    flush(owner: TraceOwner): Promise<void>;
  };
}

export interface TurnTrace extends TraceReceiver {
  readonly [boardLifecycle]?: Pick<ReturnType<typeof activeIndex>, "snapshot">;
  /** Attaches the harness's `WatchesApi` so live trace/delta events flow through `watchTrace` and reads query durable seat storage. */
  attachWatches(watches: WatchesApi, owner?: string | null, findRuns?: (scope: RunScope) => Promise<string[]>): void;
  /** Stops all active `watchTrace` subscriptions. */
  close(): Promise<void>;
  /** Every record kept for a scope's turn so far (for a scope of no turn, its session's: a job's, or the named `run`), in order. */
  records(scope: RunScope, run?: string): Promise<TraceRecord[]>;
  /** The same records without agent traffic payloads, for usage/window accounting. */
  kept(scope: RunScope, run?: string): Promise<TraceRecord[]>;
  /** §5.3. Resolve only the selected legacy folder after its captured append. */
  legacyFolder(scope: RunScope, signal: AbortSignal): Promise<string | null>;
  /** What the trace holds now: the turn folders it writes to, the runs it follows, and its writes not yet landed. */
  held(): { folders: number; runs: number; writes: number };
}

/** A turn folder that records are being written to: its place on disk, its chain of appends, the runs whose records go there, and the appends not settled. */
interface Open {
  folder: Promise<string | null>;
  tail: Promise<unknown>;
  runs: Set<string>;
  writes: number;
}

/**
 * What RPH's `run_started` says of a run that goes on with a stopped one: a Resume pressed by hand, why the run had stopped (`after`)
 * and the call it goes on from where one was named. Read as optional: a harness before it gives none.
 */
export interface RunResumes {
  after: string;
  from?: number;
}

/** The `resumes` a `run_started` record carries; none where it carries none. */
function resumesOf(event: TraceRecord["event"]): RunResumes | undefined {
  if (event.kind !== "run_started" || !("resumes" in event)) return undefined;
  const said = event.resumes;
  if (!isRecord(said) || typeof said.after !== "string") return undefined;
  return { after: said.after, ...(typeof said.from === "number" ? { from: said.from } : {}) };
}

type Resumed = Extract<TraceRecord["event"], { kind: "resumed"; run: unknown }>;

/** Why a run had stopped, as the log says it after "after it had". */
const AFTER_WORDS: Readonly<Record<string, string>> = { restart: "been cut off by a restart", stopped: "been stopped", failed: "failed", limit: "reached one of its limits", cancelled: "been cancelled" };

/**
 * RPE's log line for a run that went on: a Resume pressed by hand as such, with why the run had stopped and the call it went back to,
 * and a run RPH took up again by itself after a restart as a restart. A turn only ever goes on by a press; a job's `run_started` says
 * no `resumes`, so a job whose `resumed` says `after: "restart"` is the one RPH took up after a restart.
 */
export function resumedLogWords(event: Resumed, resumes: RunResumes | undefined): string {
  const after = resumes?.after ?? event.after;
  if (resumes === undefined && event.run !== "turn" && after === "restart") return `A ${event.run} goes on after a restart, from where its record kept it; nothing it had already done is done again.`;
  const from = resumes?.from ?? event.back?.call;
  return `A ${event.run} was gone on with by hand (Resume), after it had ${AFTER_WORDS[after] ?? `stopped (${after})`}${from !== undefined ? `, from its call ${from}` : ""}.`;
}

interface OpenStream {
  call: number;
  agent: string;
  attempt: number;
  seq: number;
  text: number;
  thinking: number;
}

interface TraceCursor {
  user: string;
  partition: string;
  run: string;
  projection: Projection;
  through: number;
  high: number;
  last?: string;
  owner: WeakRef<TraceOwner>;
  phase: "new" | "active" | "ended";
  calls: Map<string, OpenStream>;
  pieces: Set<string>;
}

/** A piece's source sequence may repeat throughout a request. Only its
 * independent UTF-16 offsets prove progress. Keep a digest, never the words. */
function advance(cursor: TraceCursor, piece: StreamPiece, limit: number): ReturnType<TraceIntake> {
  const call = cursor.calls.get(JSON.stringify([piece.agent, piece.call]));
  if (!call || call.attempt !== piece.attempt) return "reset";
  const hash = digest([piece.agent, piece.call, piece.attempt, piece.fromSeq, piece.toSeq, piece.textAt ?? null, piece.text ?? null,
    piece.thinkingAt ?? null, piece.thinking ?? null]);
  if (cursor.pieces.has(hash)) return "duplicate";
  if (piece.textAt !== undefined && piece.textAt !== call.text ||
      piece.thinkingAt !== undefined && piece.thinkingAt !== call.thinking ||
      piece.fromSeq < call.seq || piece.fromSeq > call.seq + 1) return "reset";
  call.seq = piece.toSeq;
  if (cursor.pieces.size >= limit) {
    const oldest = cursor.pieces.values().next().value;
    if (oldest !== undefined) cursor.pieces.delete(oldest);
  }
  cursor.pieces.add(hash);
  call.text += piece.text?.length ?? 0;
  call.thinking += piece.thinking?.length ?? 0;
  return "accept";
}

/** Only these events establish a run. A resumed call never reopens one.
 * The authenticated page reader recovers missing detail from H. */
function observe(cursor: TraceCursor, item: StockTraceRecord, limit: number): ReturnType<TraceIntake> {
  const { seq, event, agent } = item;
  if (seq < cursor.high) return "duplicate";
  const hash = digest(item);
  if (seq === cursor.high) return cursor.last === hash ? "duplicate" : "reset";
  const gap = seq !== cursor.high + 1;
  cursor.high = seq;
  cursor.last = hash;
  if (event.kind === "run_started" || (event.kind === "resumed" && "run" in event)) {
    cursor.phase = "active";
    cursor.calls.clear();
    cursor.pieces.clear();
  }
  // A host session transition can also be a whole one-record run.
  if (cursor.phase === "new" && event.kind === "session" && !agent) {
    cursor.phase = "ended";
    return gap ? "gap" : "accept";
  }
  if (cursor.phase === "ended") return gap ? "gap" : "accept";
  if (cursor.phase !== "active") return "reset";
  if (gap) cursor.calls.clear();
  if (event.kind === "run_ended" || (event.kind === "job" && event.job.id === item.run && event.job.ended !== undefined)) {
    cursor.phase = "ended";
    cursor.calls.clear();
    cursor.pieces.clear();
  } else if (agent) {
    if (event.kind === "agent_ended") {
      for (const [id, call] of cursor.calls) if (call.agent === agent.id) cursor.calls.delete(id);
    } else if (event.kind === "call_started" || event.kind === "call_failed" || event.kind === "call_ended") {
      const id = JSON.stringify([agent.id, event.call]);
      const previous = cursor.calls.get(id);
      if (event.kind === "call_started") {
        if (!item.attempt || !Number.isSafeInteger(item.attempt) || item.attempt < 1 || (previous && item.attempt <= previous.attempt)) return "reset";
        if (!previous && cursor.calls.size >= limit) return "gap";
        cursor.calls.set(id, { call: event.call, agent: agent.id, attempt: item.attempt, seq, text: 0, thinking: 0 });
      } else {
        if (previous && item.attempt !== previous.attempt) return "reset";
        cursor.calls.delete(id);
      }
    }
  }
  return gap ? "gap" : "accept";
}

export function turnTrace(deps: TraceDeps): TurnTrace {
  /**
   * Each folder records are being written to, by its scope: kept while a run's records go there or an append to it is not settled, then
   * let go, so nothing is held for a turn whose run has ended. Only used when `durable === false` or no `WatchesApi` is attached.
   */
  const open = new Map<string, Open>();
  const going = new Map<string, { to: string; key: string }>();
  /** What each run going on that resumes a stopped one said of it in its `run_started`, by RPH's id for it, until its `resumed` is told. */
  const resuming = new Map<string, RunResumes>();
  const pending = new Set<Promise<unknown>>();

  let activeWatches: WatchesApi | null = null;
  let resolveRuns: ((scope: RunScope) => Promise<string[]>) | null = null;
  let closed = false;
  let paired = false;
  let board: ReturnType<typeof activeIndex> | undefined;
  const cursors = new Map<string, TraceCursor>();
  const userWatches = new Map<string, { sub: WatchSubscription | null; seenSeq: Map<string, number>; active: boolean }>();
  const attaching = new Set<Promise<unknown>>();
  const startedWhileAttaching = new Set<string>();

  const keyOf = (scope: RunScope): string => JSON.stringify([scope.user, scope.chat ?? null, scope.session, scope.turn ?? null]);
  const lookup = (scope: RunScope): Promise<string | null> => (scope.turn === undefined ? deps.files.sessionDisk(scope) : deps.files.turnDisk(scope));
  const release = (key: string): void => {
    const at = open.get(key);
    if (at !== undefined && at.runs.size === 0 && at.writes === 0) open.delete(key);
  };

  /**
   * Follows which runs are going on, and where: a turn's run ends with its `run_ended`, a job's with the view that says it ended. A
   * record about no agent is no run's (the host's word: a session's change, a session-close hook), never started or ended: nothing
   * is held for it.
   */
  const follow = (record: TraceRecord, to: string, key: string, at?: Open): void => {
    if (record.agent === undefined) return;
    const { event } = record;
    const ended = event.kind === "run_ended" ? record.run : event.kind === "job" && event.job.ended !== undefined ? event.job.id : null;
    if (ended === null) {
      going.set(record.run, { to, key });
      at?.runs.add(record.run);
      return;
    }
    const was = going.get(ended);
    going.delete(ended);
    at?.runs.delete(ended);
    if (was !== undefined && was.key !== key) {
      open.get(was.key)?.runs.delete(ended);
      release(was.key);
    }
  };

  const keep = (record: TraceRecord, key: string, at: Open): void => {
    at.writes++;
    const next = at.tail.then(async () => {
      const folder = await at.folder;
      if (folder === null) return;
      await mkdir(folder, { recursive: true });
      await appendFile(join(folder, TURN_TRACE), `${JSON.stringify(withoutTraffic(record))}\n`, "utf8");
    });
    at.tail = next.catch(() => undefined);
    const done = next
      .catch((error: unknown) => deps.log.error("A trace record could not be kept in the turn's folder.", { run: record.run, error: error instanceof Error ? error.message : String(error) }))
      .finally(() => {
        at.writes--;
        release(key);
      });
    pending.add(done);
    void done.finally(() => pending.delete(done));
  };

  const publishRecord = (record: TraceRecord, seenSeq: Map<string, number>): void => {
    const floor = seenSeq.get(record.run) ?? 0;
    if (record.seq <= floor) return;
    seenSeq.set(record.run, record.seq);
    deps.live.publish(record.scope.chat ?? LIVE_JOBS, { kind: "trace", data: record });
  };

  const subscribeUser = (user: string, after?: Readonly<Record<string, number>>): void => {
    const watches = activeWatches;
    if (watches === null || closed) return;
    let entry = userWatches.get(user);
    if (entry === undefined) {
      entry = { sub: null, seenSeq: new Map(), active: true };
      userWatches.set(user, entry);
    } else if (!entry.active) {
      return;
    }
    if (after !== undefined) {
      for (const [run, seq] of Object.entries(after)) {
        entry.seenSeq.set(run, Math.max(entry.seenSeq.get(run) ?? 0, seq));
      }
    }

    let attached = false;
    const replayed: TraceRecord[] = [];
    const current = entry;

    const task = watches
      .watchTrace(
        { user, ...(after !== undefined ? { after } : {}) },
        (item) => {
          if (closed || !current.active) return;
          if (item.type === "cut") {
            current.sub = null;
            deps.log.warn("RPE's watch on RPH live trace was cut off after falling behind; re-attaching from last seen sequences.", { user, behind: item.behind });
            subscribeUser(user, Object.fromEntries(current.seenSeq));
            return;
          }
          if (item.type === "delta") {
            // Positioned work uses the authorized Stock sink. Legacy replay
            // has neither a generation-aware cursor nor a delivery grant.
            if ("generation" in item.delta || "path" in item.delta) return;
            deps.live.publish(item.scope.chat ?? LIVE_JOBS, { kind: "delta", data: item.delta });
            return;
          }
          if ("generation" in item.record || "path" in item.record) return;
          if (!attached) {
            replayed.push(item.record);
            return;
          }
          publishRecord(item.record, current.seenSeq);
        },
      )
      .then((sub) => {
        if (closed || !current.active) {
          void sub.stop();
          return;
        }
        current.sub = sub;
        attached = true;
        // Skip historical already-ended runs during initial replay unless their run started while attaching lazily.
        const endedRuns = new Set<string>();
        for (const r of replayed) {
          if (r.event.kind === "run_ended" || (r.event.kind === "job" && r.event.job.ended !== undefined)) {
            endedRuns.add(r.run);
          }
        }
        for (const r of replayed) {
          if (after === undefined && endedRuns.has(r.run) && !startedWhileAttaching.has(r.run)) {
            current.seenSeq.set(r.run, Math.max(current.seenSeq.get(r.run) ?? 0, r.seq));
            continue;
          }
          publishRecord(r, current.seenSeq);
        }
        startedWhileAttaching.clear();
      })
      .catch((error: unknown) => {
        if (!closed && current.active) {
          deps.log.warn("Could not subscribe to RPH trace watch.", { user, error: error instanceof Error ? error.message : String(error) });
        }
      });
    attaching.add(task);
    void task.finally(() => attaching.delete(task));
  };

  /** The records kept for a scope so far as its folder's `trace.jsonl` holds them, once every append has landed; null where the scope has no folder yet. */
  const keptIn = async (scope: RunScope): Promise<TraceRecord[] | null> => {
    const here = open.get(keyOf(scope));
    await here?.tail;
    const folder = await (here?.folder ?? lookup(scope));
    if (folder === null) return null;
    return (await readLines(folder, TURN_TRACE, (row) => typeof row.seq === "number" && isRecord(row.event), deps.log)) as unknown as TraceRecord[];
  };

  const readTrace = async (scope: RunScope, traffic: boolean, run?: string): Promise<TraceRecord[]> => {
    if (run !== undefined && !run) return [];
    // Protected storage needs an authenticated target, generation and
    // bounded tracePage/streamRange. This legacy signature has none.
    if (paired) throw new Error("forbidden");
    const watches = activeWatches;
    let fromWatches: TraceRecord[] = [];
    let selected: Set<string> | undefined;
    if (watches !== null) {
      if (run !== undefined) {
        fromWatches = await watches.runRecords(
          scope.user,
          { ...(scope.chat !== undefined ? { chat: scope.chat } : {}), ...(scope.session !== undefined ? { session: scope.session } : {}), run },
          { traffic },
        );
      } else if (scope.turn !== undefined && scope.chat !== undefined) {
        fromWatches = await watches.turnRecords(
          { user: scope.user, chat: scope.chat, ...(scope.session !== undefined ? { session: scope.session } : {}), turn: scope.turn },
          { traffic },
        );
      } else {
        const discovered = resolveRuns === null ? [] : await resolveRuns(scope).catch(() => []);
        // An empty or failed lookup cannot authorize replay of the seat.
        selected = new Set(discovered.filter(Boolean));
        if (!selected.size) return [];
        for (const id of selected) {
          const records = await watches.runRecords(scope.user, { chat: scope.chat, session: scope.session, run: id }, { traffic });
          for (const record of records) if (record.run === id) fromWatches.push(record);
        }
        fromWatches.sort((a, b) => a.at - b.at || a.seq - b.seq);
      }
    }

    const matches = (r: TraceRecord) => (run === undefined || r.run === run) && (!selected || selected.has(r.run))
      && r.scope?.user === scope.user && r.scope.chat === scope.chat && r.scope.session === scope.session && r.scope.turn === scope.turn;
    fromWatches = fromWatches.filter(matches);
    // A durable hit owns this entire run, so no disk record could survive the merge.
    if (run !== undefined && fromWatches.length) return fromWatches;
    const coveredRuns = new Set(fromWatches.map((r) => r.run));
    const disk = await keptIn(scope);
    const fromDisk =
      disk === null
        ? []
        : disk
            .filter((r) => matches(r) && !coveredRuns.has(r.run))
            .map((r) => (traffic ? normalizeLegacyTraffic(r) : withoutTraffic(r)));

    if (fromDisk.length === 0) return fromWatches;
    if (fromWatches.length === 0) return fromDisk;
    return [...fromWatches, ...fromDisk].sort((a, b) => a.at - b.at || a.seq - b.seq);
  };

  function account(record: TraceRecord, identity: string, partition?: string) {
    deps.runs.record(record, identity);
    deps.calls.record(record, identity, partition);
    deps.ledger?.record(record, partition);
    deps.characters?.heard(record);
    const { scope, event } = record;
    // A run that went on, by a Resume pressed by hand or taken up by RPH after a restart: told once in RPE's log, as which, with whose it is.
    const resumes = resumesOf(event);
    if (resumes !== undefined) resuming.set(identity, resumes);
    if (event.kind === "resumed" && "run" in event) {
      deps.log.info(resumedLogWords(event, resuming.get(identity)), { [event.run]: record.run, chat: scope.chat ?? null, turn: scope.turn ?? null, agent: record.agent?.definition ?? null, agents: event.agents });
      resuming.delete(identity);
    }
    if (event.kind === "run_ended") resuming.delete(identity);
  }

  function forget(identity: string) {
    cursors.delete(identity);
    resuming.delete(identity);
    deps.runs.forgetTrace?.(identity);
    deps.calls.forgetTrace?.(identity);
    deps.ledger?.forgetTrace?.(identity);
  }

  return {
    get [boardLifecycle]() { return board && { snapshot: board.snapshot }; },
    bindTrace({ queueEvents, follows }, { db, writes }) {
      if (closed || paired || activeWatches || deps.durable === false) throw new Error("live.trace");
      if (!scopedTraces(db)) throw new Error("trace_projection");
      paired = true;
      board = activeIndex(queueEvents + follows);
      const watermark = db.query<{ through: number }, string[]>(
        "SELECT through FROM trace_projection WHERE user = ? AND trace_scope = ? AND run = ?");
      // H flushes the producing seat before this operation's flush callback.
      // Interrupted runs replay against idempotent rows, never a speculative cursor.
      // An operation admits one pinned run. Do not scan or await other runs.
      const terminal = new WeakMap<TraceOwner, { id: string; high: number }>();
      async function flush(owner: TraceOwner) {
        const pending = terminal.get(owner);
        if (!pending) return;
        const { id, high } = pending;
        const cursor = cursors.get(id);
        if (!cursor || cursor.through >= high) return;
        const { projection, user, partition, run } = cursor;
        await projection.settled();
        if (projection.failed) return;
        const committed = await writes.run(into => {
          if (closed || !owner.current() || cursors.get(id) !== cursor || cursor.phase !== "ended" ||
              cursor.owner.deref() !== owner || projection.failed || cursor.through >= high) return;
          into.run(`INSERT INTO trace_projection (user, trace_scope, run, through) VALUES (?, ?, ?, ?)
            ON CONFLICT (user, trace_scope, run) DO UPDATE SET through = MAX(through, excluded.through)`,
            [user, partition, run, high]);
          return true;
        }, "trace_projection");
        if (committed) cursor.through = Math.max(cursor.through, high);
      }
      function ingest(owner: TraceOwner, item: StockTraceRecord | StreamPiece): ReturnType<TraceIntake> {
        if (closed) return "duplicate";
        const report = (result: ReturnType<TraceIntake>) => {
          board?.observe(owner, item, result, cursor?.calls);
          return result;
        };
        const { scope, run } = item;
        const partition = traceScope(owner.facts, item);
        const id = JSON.stringify([partition, run]);
        let cursor = cursors.get(id);
        if (!cursor) {
          const through = watermark.get(scope.user, partition, run)?.through ?? 0;
          if (!("event" in item)) return item.toSeq <= through ? "duplicate" : report("reset");
          if (item.seq <= through) return "duplicate";
          // Protect active producers from unrelated traffic. Keep only a
          // bounded history of high watermarks, never a lease or transcript.
          if (cursors.size >= queueEvents + follows) {
            for (const [key, entry] of cursors) {
              if (!entry.owner.deref()?.current()) {
                forget(key);
                break;
              }
            }
            if (cursors.size >= queueEvents + follows) return report("reset");
          }
          cursor = { user: scope.user, partition, run, projection: new Projection(), through, high: through,
            owner: new WeakRef(owner), phase: through ? "ended" : "new", calls: new Map(), pieces: new Set() };
        }
        if (("event" in item ? item.seq : item.toSeq) <= cursor.through) return "duplicate";
        cursors.delete(id);
        cursors.set(id, cursor);
        if (!("event" in item)) {
          const result = advance(cursor, item, queueEvents);
          if (result === "reset") cursor.projection.failed = true;
          if (result === "accept") deps.runs.delta(item, id);
          return report(result);
        }
        const ended = cursor.phase === "ended";
        const result = observe(cursor, item, queueEvents);
        if (result === "duplicate") return report(result);
        if (result !== "accept") cursor.projection.failed = true;
        if (result === "reset") return report(result);
        if (cursor.owner.deref() !== owner) cursor.owner = new WeakRef(owner);
        // Retain late durable events for readers without restarting activity.
        if (ended && cursor.phase === "ended") return result;
        if (cursor.phase === "ended") terminal.set(owner, { id, high: cursor.high });
        const { event } = item;
        // A redacted firing advances the board without supplying rule details to accounting.
        if (event.kind === "rule_fired" && event.firing === null) return report(result);
        // Effective controls carry no new usage or activity for the historic consumers.
        if (event.kind !== "player_answered" && event.kind !== "tried_again" && event.kind !== "runs_on") {
          const { agent, at, parent, seq } = item;
          cursor.projection.account(() => account({ agent, at, parent, run, scope, seq, event }, id, partition));
        }
        return report(result);
      }
      return Object.assign(ingest, { flush });
    },
    attachWatches(watches, owner, findRuns) {
      if (paired) return;
      activeWatches = watches;
      resolveRuns = findRuns ?? null;
      if (typeof owner === "string" && owner.length > 0 && !userWatches.has(owner)) {
        subscribeUser(owner);
      }
    },
    async close() {
      closed = true;
      board?.close();
      board = undefined;
      for (const id of cursors.keys()) forget(id);
      resuming.clear();
      for (const entry of userWatches.values()) {
        entry.active = false;
        const sub = entry.sub;
        entry.sub = null;
        if (sub !== null) await sub.stop().catch(() => undefined);
      }
      userWatches.clear();
    },
    event(record) {
      if (closed || paired || "generation" in record || "path" in record) return;
      account(record, record.run);
      const { scope } = record;

      if (activeWatches !== null && !closed && !userWatches.has(scope.user)) {
        startedWhileAttaching.add(record.run);
        subscribeUser(scope.user);
      } else if (attaching.size > 0) {
        startedWhileAttaching.add(record.run);
      }

      const to = scope.chat ?? LIVE_JOBS;
      const key = keyOf(scope);
      const writeToDisk = activeWatches === null || deps.durable === false;
      let at: Open | undefined;
      if (writeToDisk) {
        at = open.get(key);
        if (at === undefined) {
          at = { folder: lookup(scope), tail: Promise.resolve(), runs: new Set(), writes: 0 };
          open.set(key, at);
        }
      }
      follow(record, to, key, at);
      if (activeWatches === null) {
        deps.live.publish(to, { kind: "trace", data: record });
      }
      if (writeToDisk && at !== undefined) {
        keep(record, key, at);
      }
    },
    delta(delta: TraceDelta) {
      if (closed || paired || "generation" in delta || "path" in delta) return;
      deps.runs.delta(delta);
      if (activeWatches === null) {
        const to = going.get(delta.run)?.to;
        if (to !== undefined) deps.live.publish(to, { kind: "delta", data: delta });
      }
    },
    async flush() {
      while (pending.size > 0 || attaching.size > 0) await Promise.allSettled([...pending, ...attaching]);
      if (activeWatches !== null && userWatches.size > 0) {
        // Yield one turn so any microtask-queued `LiveHub` deliveries from `watchTrace` reach `deps.live`.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    },
    async legacyFolder(scope, signal) {
      signal.throwIfAborted();
      const here = open.get(keyOf(scope));
      const cancelled = Promise.withResolvers<never>();
      const stop = () => cancelled.reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      try {
        const [, folder] = await Promise.race([Promise.all([here?.tail, here?.folder ?? lookup(scope)]), cancelled.promise]);
        signal.throwIfAborted();
        return folder;
      } finally {
        signal.removeEventListener("abort", stop);
      }
    },
    held() {
      let runs = going.size;
      for (const cursor of cursors.values()) if (cursor.phase === "active") runs++;
      return { folders: open.size, runs, writes: pending.size };
    },
    async records(scope, run) {
      return await readTrace(scope, true, run);
    },
    async kept(scope, run) {
      return await readTrace(scope, false, run);
    },
  };
}
