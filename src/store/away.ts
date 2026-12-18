// A long or cold fold, handed to a worker thread (plan §4.1 l.199: "so one turn never stalls another"). Wherever the application gives the store
// a thread (`StoreAway`: RPE's own store), a fold over more changes than `store.workerFoldAt` (and any cold fold inside `Store.afar`) is refused
// on RPE's thread inside work that can be made again exactly once a thread has folded it (`barred`, `Store.afar`, `Store.offThread`,
// `inStretches`, the preparing pass's stretch, a queued write rolled back whole, a page's GET until it commits a write via `awayAgain`).
// There the store throws `FoldAway` naming the fold before it changes anything, a thread opens the database to read, folds as the store does
// with the same packs and areas, and gives back the states it held and the snapshots it found worth storing, which the store takes as its own
// (`Store.awayFor`); what threw is then made again and finds the state held. Transient worker failures recover off-thread up to a bounded retry
// count; persistent failure or repeated refusal surfaces `FoldAwayFailed` cleanly rather than running a costly fold on RPE's thread. The store
// knows nothing of threads: the application gives it a `StoreAway` that runs a job somewhere.

import { AsyncLocalStorage } from "node:async_hooks";
import type { SnapshotRows } from "./snapshot";
import type { ChangeLimits } from "./change-units";
import type { Outcome } from "./fold";
import type { ChangeInput, Folded, Report } from "./types";

/** What a thread needs to fold as the store that sent it does: the database file, and every number the fold reads. */
export interface StoreBrief {
  /** The database file, which the thread opens to read. */
  path: string;
  /** The fingerprint the store was given, before its walks joined it; undefined: the packs' own. */
  fingerprint: string | undefined;
  snapshotEvery: number;
  statesPerChat: number;
  snapshotsHeld: number;
  kindChain: number | undefined;
  holderDepth: number | undefined;
  visitDepth: number | undefined;
}

export type ChangeRead = { kind: "words"; ids: readonly number[]; bytes?: number } | { kind: "undo"; chat: string; members: readonly number[]; limits: ChangeLimits };

export interface PreparedUndo {
  chat: string;
  stamp: string;
  inputs: ChangeInput[];
  outcomes: Outcome[];
  left: Report[];
}

export type ChangeResult = { kind: "words"; lines: [number, string][]; oversized: number[] } | { kind: "undo"; plan: PreparedUndo };

/**
 * A fold to run on a worker thread:
 * - `node`: the state at one stored path node
 * - `revision`: the initial state of one stored world revision
 * - `startOf`: a turn's starting state (including placed job/owner changes), at `atNode` when rebased
 * - `head`: a chat's head state with trailing owner (and optional pending job) changes
 * - `end`/`nodes`: the state at the end of an unstored path (a question's, a swipe flipped, or inside an uncommitted write)
 */
export type FoldJob =
  | { user: string; changes: ChangeRead }
  | { user: string; node: string }
  | { user: string; revision: string }
  | { user: string; startOf: string; atNode?: string }
  | { user: string; head: string; node: string | null; jobs: boolean; project?: true }
  | { user: string; end: string; turn: string; nodes: readonly (readonly [key: string, prev: string | null, turn: string, depth: number])[] };

/** Canonical key naming one `FoldJob` for coalescing and per-job refusal budgets. */
export function foldJobKey(job: FoldJob): string {
  if ("changes" in job) return JSON.stringify(job);
  if ("node" in job && !("head" in job)) return `node:${job.node}`;
  if ("revision" in job) return `rev:${job.revision}`;
  if ("startOf" in job) return job.atNode === undefined ? `start:${job.startOf}` : `start-node:${job.atNode}`;
  if ("head" in job && job.project) return `project:${job.head}:${job.node ?? "~"}`;
  if ("head" in job) return `head:${job.head}:${job.node ?? "~"}:${job.jobs ? 1 : 0}`;
  return `path:${job.end}`;
}

/** A state a thread held, to be held by the store: its key, its path node (when node-marked), the chat and mark it was folded under, and the newest change folded in. */
export interface AwayFold {
  key: string;
  node?: string | null;
  chat: string | null;
  mark: string | null;
  folded: Folded;
  upto: number;
}

/** A snapshot a thread found worth storing: node, upto, rows, and the chat and mark it was folded under. */
export type AwayHeld = [node: string, upto: number, rows: SnapshotRows, chat: string, mark: string];

/** A handler's failure, as it crosses between threads: its words only. */
export interface AwayFailure {
  op: string;
  message: string;
  user: string;
  chat?: string;
  turn: string;
  change: number | null;
}

/** A deterministic store input or joined-turn refusal, typed so it crosses worker serialization with its class and fields intact. */
export type AwayStoreError =
  | { kind: "input"; message: string }
  | { kind: "joined"; turn: string; joined: string };

/** What a thread answers for one job. */
export interface FoldDone {
  rows?: ReturnType<typeof import("./projections/maintain").prepare>;
  projection?: ChangeResult;
  folds: AwayFold[];
  held: AwayHeld[];
  failures: AwayFailure[];
  /** What the fold said for people (a walk cut short), to be said again where the store's log is. */
  logs: { message: string; data: Record<string, unknown> }[];
  /** Deterministic store refusal (`StoreInputError` / `JoinedTurnError`), reconstructed on the caller's thread. */
  refused?: AwayStoreError;
}

/** Where a long fold runs: the database file it reads, and a way to run a job there. */
export interface StoreAway {
  path: string;
  run(brief: StoreBrief, job: FoldJob): Promise<FoldDone>;
}

/** What can run a refused fold on a thread: the store that refused it (`Store.awayFor`). */
export interface FoldsAway {
  awayFor(error: unknown): Promise<void> | null;
}

/**
 * Thrown where a fold is longer than the store runs on RPE's thread, before the fold changes anything, so what threw may be made again
 * once the thread has folded it (`away`: the store that refused it runs it there). Its words, for the log of one nothing could wait for,
 * say how long it was and the calls that asked for it, innermost first.
 */
export class FoldAway extends Error {
  constructor(
    readonly job: FoldJob,
    /** The changes it would run over; null for a fold `afar` hands over for having no state held on its path. */
    readonly changes: number | null,
    private readonly by: FoldsAway,
  ) {
    super(changes === null ? "A fold with no state held on its path was asked for where it runs on a worker thread." : `A fold over ${changes} changes was asked for on RPE's thread, which runs none that long; it runs on a worker thread for whoever waits for it.`);
    this.name = "FoldAway";
    if (changes === null) return;
    this.message += ` Asked for by ${askersOf(this.stack)}.`;
  }

  /** The fold run on a thread by the store that refused it, its states held there once it is done. */
  away(): Promise<void> | null {
    return this.by.awayFor(this);
  }
}

/** Why an off-thread fold could not be served without falling back to RPE's main thread. */
export type FoldAwayFailureReason = "worker_failed" | "repeated_refusal" | "unavailable";

/**
 * Thrown when a guarded read (`Store.afar`, `Store.offThread`, `awayAgain`, `inStretches`, `Preparer`) could not be served off-thread
 * after bounded recovery (persistent worker failure, repeated refusal / stale writes / cache capacity exceeded, or no worker available).
 * Distinct from `FoldAway` so outer `awayAgain` guards propagate it cleanly instead of replaying or falling back to RPE's main thread.
 */
export class FoldAwayFailed extends Error {
  constructor(
    readonly reason: FoldAwayFailureReason,
    readonly job: FoldJob,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "FoldAwayFailed";
  }
}

/** The calls a stack names, innermost first, by name: what asked for a fold, which a bundled build keeps where it keeps no file of its own for each. */
export function askersOf(stack: string | undefined): string {
  return (stack ?? "")
    .split("\n")
    .flatMap((line) => /^\s*at (?:async )?([\w$.#<>]+) \(/.exec(line)?.[1] ?? [])
    .slice(0, 10)
    .join(" ← ");
}

/** How many times one asker may be refused the same fold key before it surfaces `FoldAwayFailed` (`AwayAsked`). */
const AWAY_REPEATS = 3;

/**
 * One asker's refused folds (`awayAgain`, `inStretches`, `Preparer`): distinct nodes along a long walk keep offloading without hitting a
 * flat total ceiling, while an oscillating or unservable node (`A -> B -> A -> B` or continuous concurrent invalidation) stops after
 * `AWAY_REPEATS` attempts per key.
 */
export class AwayAsked {
  private readonly seen = new Map<string, number>();

  /** Whether to have `job` run on a thread and ask again. */
  again(job: FoldJob): boolean {
    const key = foldJobKey(job);
    const tries = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, tries);
    return tries <= AWAY_REPEATS;
  }
}

/** Work that may be made again (`awayAgain`), followed through every wait of it: whether the bar is on, and the work it runs inside. */
interface Asking {
  bar: boolean;
  up: Asking | undefined;
}

const asking = new AsyncLocalStorage<Asking>();

/** Synchronous work running with the bar on (`barred`), however deep. */
let barredNow = 0;

/** Whether a fold over the bar is refused here: inside barred work, synchronous or awaited, that has queued no write yet. */
export function barOn(): boolean {
  return barredNow > 0 || asking.getStore()?.bar === true;
}

/** Runs synchronous `read`, which may be made again exactly, with the bar on. */
export function barred<T>(read: () => T): T {
  barredNow++;
  try {
    return read();
  } finally {
    barredNow--;
  }
}

/** Runs `work` with the bar off, as every fold ran before the bar: where it cannot be made again, or making it again did not serve. */
export function inPlace<T>(work: () => T): T {
  const was = barredNow;
  barredNow = 0;
  try {
    return asking.run({ bar: false, up: asking.getStore() }, work);
  } finally {
    barredNow = was;
  }
}

/**
 * The work running now queued a write: the bar is off for it and the work around it, which made again would write it twice. Off from
 * the queueing, not the commit, so a write queued before a refusal and committed after it is never made again.
 */
export function writeQueued(): void {
  for (let at = asking.getStore(); at !== undefined; at = at.up) at.bar = false;
}

/**
 * Runs `work` outside the work it was started from: what RPE does in the background on its own account (the write queue's turns, a
 * write storing what reads held), which neither turns that work's bar off by its writes nor is refused under it.
 */
export function unasked<T>(work: () => T): T {
  return asking.exit(work);
}

/**
 * Runs `work` (a page's GET) with the bar on until it queues a write or returns: a fold it is refused runs on a thread (with bounded
 * transient-failure recovery inside `Store.awayFor`), and the work is made again, for as long as each refusal stays within per-key
 * budgets (`AwayAsked`). Persistent worker failure or repeated refusal surfaces `FoldAwayFailed` cleanly without falling back to a costly
 * main-thread fold.
 */
export async function awayAgain<T>(work: () => Promise<T>): Promise<T> {
  const asked = new AwayAsked();
  for (;;) {
    const at: Asking = { bar: true, up: asking.getStore() };
    try {
      return await asking.run(at, work);
    } catch (error) {
      if (!(error instanceof FoldAway)) throw error;
      if (!asked.again(error.job)) {
        throw new FoldAwayFailed("repeated_refusal", error.job, `An off-thread fold for ${foldJobKey(error.job)} was refused repeatedly without serving the request.`, { cause: error });
      }
      const away = error.away();
      if (away === null) {
        throw new FoldAwayFailed("unavailable", error.job, `No worker thread was available to fold ${foldJobKey(error.job)}.`, { cause: error });
      }
      await away;
    } finally {
      // What it started and did not wait for goes on with the bar off: a refusal there would reach no one to make it again.
      at.bar = false;
    }
  }
}
