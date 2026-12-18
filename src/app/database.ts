// RPE's database (plan §4.1, §4.5): one SQLite file in write-ahead-log mode, on bun:sqlite, and the
// single queue every write goes through. SQLite takes one writer at a time; agents and pages run at
// once, so their writes are queued in this process and each runs alone, in a short transaction of
// its own, in the order it was asked for. Reads never wait for the queue: they read the connection
// directly, and the log lets them see the last committed state while a write is under way.
//
// Outside a queued write the connection takes no writes at all (SQLite's `query_only`), so a write
// made around the queue fails where it is made rather than colliding with one made through it.

import { AsyncLocalStorage } from "node:async_hooks";
import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { barred, FoldAway, FoldAwayFailed, unasked, writeQueued } from "../store/away";
import { OWNER_ONLY_FILE } from "./disk";

/** Opens the database file, making it when there is none, for one writer and many readers. */
export function openDatabase(file: string, busyMs: number): Database {
  const db = new Database(file, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run(`PRAGMA busy_timeout = ${Math.floor(busyMs)}`);
  // With the log, NORMAL loses at most the last commits to a power cut, never the file's integrity.
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");
  if (file !== ":memory:") chmodSync(file, OWNER_ONLY_FILE);
  return db;
}

/** A write that returned a promise: it must finish inside its transaction, so it was undone. */
export class WriteWaited extends Error {
  override name = "WriteWaited";
}

/** The queue stopped taking writes because RPE is stopping. */
export class WritesClosed extends Error {
  override name = "WritesClosed";
}

/**
 * Whether an error is RPE's database's own once it is closed: bun:sqlite gives what a closed database throws no kind of its own, so the
 * closed handle, and `statement`, made on it before it closed, are each asked once, and an error is the closed database's where it is
 * thrown as theirs were, of the same kind with the same words.
 */
export function closedErrorsOf(db: Database, statement: { get(): unknown }): (error: unknown) => boolean {
  const thrown: Error[] = [];
  for (const ask of [() => db.query("SELECT 1"), () => statement.get()]) {
    try {
      ask();
    } catch (error) {
      if (error instanceof Error) thrown.push(error);
    }
  }
  return (error) => error instanceof Error && thrown.some((one) => error.constructor === one.constructor && error.message === one.message);
}

/** How many times a write is run again after a fold too long for RPE's thread was made on a worker thread for it. */
const WRITE_TRIES = 3;

/** A refused write has already rolled back. Only the caller may decide to submit it afresh. */
export class WriteRefused extends Error {
  override name = "WriteRefused";
  readonly retryable = true;
  constructor(readonly reason: "unavailable" | "worker_failed" | "repeated_refusal" | "stale") {
    super(reason);
  }
}

interface Job {
  write: (db: Database) => unknown;
  label: string;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  /** How many times it was run again after a fold of it was made on a worker thread. */
  tries: number;
  version?: string;
  signal?: AbortSignal;
  release?: () => void;
}

/**
 * The one way to write to the database. `run` queues a write: it runs after every write queued
 * before it, alone, inside its own transaction, and resolves with what it returned once committed.
 * A write must not wait for anything: one that returns a promise is rolled back and refused. A write
 * that throws is rolled back and rejects; the writes around it are not touched. Writes run back to
 * back for at most `sliceMs` before other work is let in. A write runs with the store's bar on
 * (`barred`): one refused a fold too long for RPE's thread (`FoldAway`) is rolled back whole, the
 * queue waits, every write after it waiting too, while a worker thread folds it, and then runs it
 * again under the same lock and database version. Only a successful precomputation permits that
 * retry. A callback must keep all its effects inside the transaction until the last fold succeeds.
 */
export class WriteQueue {
  // Capture a tool's writes when they are submitted, before unrelated requests
  // can join the queue. A failed or retried transaction rolls its links back too.
  private readonly tracking = new AsyncLocalStorage<(db: Database, ids: number[]) => void>();

  trackChanges<T>(record: (db: Database, ids: number[]) => void, work: () => Promise<T>): Promise<T> {
    return this.tracking.run(record, work);
  }

  private jobs: (Job | undefined)[] = [];
  private head = 0;
  private draining = false;
  private closed = false;
  private idle: PromiseWithResolvers<void> | null = null;
  /** Whether the queue waits for a worker thread's fold that the write at its head needs (`hold`). */
  private holding: Job | null = null;
  private shutdown: { deadline: number; busyMs: number } | undefined;

  /** A synchronous SQLite lock wait blocks even the deadline timer. Limit each remaining write
   * to the smaller of its configured wait and the time left for the whole stop. */
  stopping(deadline: number, busyMs: number): void {
    this.shutdown = { deadline, busyMs };
  }

  constructor(
    private readonly db: Database,
    private readonly sliceMs: number,
  ) {
    db.run("PRAGMA query_only = ON");
  }

  /** Writes waiting to run. */
  get waiting(): number {
    return this.jobs.length - this.head;
  }

  run<T>(write: (db: Database) => T, label = "a write", signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new WritesClosed(`RPE is stopping, so ${label} was not made.`));
    if (signal?.aborted) return Promise.reject(signal.reason);
    // The work that queues it is not made again after a worker's fold (`awayAgain`): it would queue it twice.
    writeQueued();
    const done = Promise.withResolvers<T>();
    const record = this.tracking.getStore();
    const tracked = (db: Database) => {
      const before = db.query<{ id: number }, []>("SELECT coalesce(max(id),0) AS id FROM change").get()!.id;
      const value = write(db);
      const ids = db.query<{ id: number }, [number]>("SELECT id FROM change WHERE id>? ORDER BY id").all(before);
      if (ids.length) record!(db, ids.map(row => row.id));
      return value;
    };
    const job: Job = { write: record ? tracked : write, label, resolve: done.resolve as (value: unknown) => void, reject: done.reject, tries: 0 };
    if (signal) {
      const abort = () => {
        if (this.holding === job) this.resume(job, { error: signal.reason });
        else done.reject(signal.reason);
      };
      job.signal = signal;
      signal.addEventListener("abort", abort, { once: true });
      job.release = () => signal.removeEventListener("abort", abort);
    }
    this.jobs.push(job);
    if (!this.draining) {
      this.draining = true;
      // The queue's turns are its own, outside whatever work queued the first write (`unasked`).
      this.tracking.exit(() => queueMicrotask(() => unasked(() => this.drain())));
    }
    return done.promise;
  }

  /** Resolves once every write queued so far has run. */
  settled(): Promise<void> {
    if (!this.draining) return Promise.resolve();
    this.idle ??= Promise.withResolvers<void>();
    return this.idle.promise;
  }

  /** Takes no more writes, and resolves once those queued have run. */
  close(): Promise<void> {
    this.closed = true;
    return this.settled();
  }

  /** Called only between transactions. A held fold already rolled back, so its eventual callback
   * must find an empty queue instead of retrying an abandoned write after the service returns. */
  expire(): void {
    this.closed = true;
    this.holding = null;
    for (const job of this.jobs.splice(this.head)) {
      job?.release?.();
      if (job !== undefined) job.reject(new Error(`RPE reached its shutdown deadline before ${job.label} could finish.`));
    }
    this.drain();
  }

  private drain(): void {
    const started = performance.now();
    while (this.head < this.jobs.length) {
      const job = this.jobs[this.head];
      this.jobs[this.head] = undefined;
      this.head++;
      if (job !== undefined) {
        try {
          if (!job.signal?.aborted) this.one(job);
        } catch (error) {
          job.reject(error);
        }
        if (this.holding !== job) job.release?.();
      }
      // The write at the head waits for work off the thread (`hold`), and the queue drains again once it is done.
      if (this.holding) return;
      if (this.head < this.jobs.length && performance.now() - started >= this.sliceMs) {
        setImmediate(() => this.drain());
        return;
      }
    }
    this.jobs = [];
    this.head = 0;
    this.draining = false;
    const idle = this.idle;
    this.idle = null;
    idle?.resolve();
  }

  private one(job: Job): void {
    if (job.version !== undefined && (this.closed || this.shutdown)) throw new WritesClosed();
    let result: unknown;
    if (this.shutdown !== undefined) {
      const left = Math.floor(this.shutdown.deadline - performance.now());
      if (left <= 0) {
        job.reject(new Error(`RPE reached its shutdown deadline before ${job.label} could finish.`));
        return;
      }
      this.db.run(`PRAGMA busy_timeout = ${Math.min(left, this.shutdown.busyMs)}`);
    }
    this.db.run("PRAGMA query_only = OFF");
    try {
      this.db.run("BEGIN IMMEDIATE");
      try {
        if (job.version !== undefined && this.version() !== job.version) throw new WriteRefused("stale");
        const tail = this.jobs.length;
        try {
          result = barred(() => job.write(this.db));
        } catch (error) {
          if (error instanceof FoldAway) {
            // Synchronous nested submissions belong to this aborted attempt. Cancel just
            // that suffix, leaving previously admitted writers in order. Never replay it.
            if (tail !== this.jobs.length) {
              const refused = new WriteRefused("stale");
              for (const nested of this.jobs.splice(tail)) {
                nested?.release?.();
                nested?.reject(refused);
              }
              throw refused;
            }
            job.version = this.version();
          }
          throw error;
        }
        job.signal?.throwIfAborted();
        if (typeof (result as PromiseLike<unknown> | null)?.then === "function") {
          // What it does after its first wait would land outside the transaction, where nothing may write.
          Promise.resolve(result).catch(() => undefined);
          throw new WriteWaited(`${job.label} waited for something inside its transaction, so it was undone: a write must finish without waiting.`);
        }
        if (this.shutdown !== undefined && performance.now() >= this.shutdown.deadline) throw new Error(`RPE reached its shutdown deadline before ${job.label} could finish.`);
        this.db.run("COMMIT");
      } catch (error) {
        if (this.db.inTransaction) this.db.run("ROLLBACK");
        throw error;
      }
    } catch (error) {
      if (!(error instanceof FoldAway)) throw error;
      job.signal?.throwIfAborted();
      if (this.closed || this.shutdown) throw new WritesClosed();
      if (job.tries >= WRITE_TRIES) throw new WriteRefused("repeated_refusal");
      this.hold(job, error);
      return;
    } finally {
      this.db.run("PRAGMA query_only = ON");
    }
    job.resolve(result);
  }

  /** data_version sees other connections. total_changes also sees this connection's rolled-back
   * work, so capture it at refusal, before releasing the lock, never before the original attempt. */
  private version(): string {
    const row = this.db.query<{ version: string }, []>("SELECT data_version || '/' || total_changes() AS version FROM pragma_data_version").get();
    if (!row) throw new WriteRefused("unavailable");
    return row.version;
  }

  private hold(job: Job, fold: FoldAway): void {
    this.jobs[--this.head] = job;
    this.holding = job;
    job.tries++;
    queueMicrotask(async () => {
      if (this.holding !== job) return;
      if (this.closed || this.shutdown) return this.resume(job, { error: new WritesClosed() });
      try {
        const work = fold.away();
        if (work === null) return this.resume(job, { error: new WriteRefused("unavailable") });
        await work;
        this.resume(job);
      } catch (error) {
        this.resume(job, { error: new WriteRefused(error instanceof FoldAwayFailed ? error.reason : "worker_failed") });
      }
    });
  }

  private resume(job: Job, failed?: { error: unknown }): void {
    if (this.holding !== job) return;
    this.holding = null;
    if (failed || this.closed || this.shutdown) {
      this.jobs[this.head++] = undefined;
      job.release?.();
      job.reject(failed ? failed.error : new WritesClosed());
    }
    this.tracking.exit(() => queueMicrotask(() => unasked(() => this.drain())));
  }
}
