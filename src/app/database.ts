// RPE's PostgreSQL write coordinator (plan §4.1, §4.5, 4.1.1.3 W2, D168/D170).
// Replaces the single-writer SQLite queue (`WriteWaited` / `FoldAway` retired) with native async
// PostgreSQL transactions (`PgDb.tx`) with optional per-(user, chat) advisory lock serialization
// and AsyncLocalStorage change tracking for tool-attributed writes.

import { AsyncLocalStorage } from "node:async_hooks";
import { isPgClosedError, type PgDb, type PgTx } from "../store/postgres";

/** The write coordinator stopped taking writes because RPE is stopping. */
export class WritesClosed extends Error {
  override name = "WritesClosed";
}

/** A refused write rolled back cleanly; only the caller may decide to submit it afresh. */
export class WriteRefused extends Error {
  override name = "WriteRefused";
  readonly retryable = true;
  constructor(readonly reason: "unavailable" | "worker_failed" | "repeated_refusal" | "stale") {
    super(reason);
  }
}

/** Predicate identifying errors thrown because RPE's PostgreSQL pool/cluster closed. */
export function closedErrorsOf(_db?: PgDb): (error: unknown) => boolean {
  return (error) => isPgClosedError(error);
}

/**
 * Coordinates transactional writes on RPE's PostgreSQL pool.
 * Each `run(...)` executes inside its own PostgreSQL transaction (`db.tx`), optionally serialized
 * per `lockKey` via `pg_advisory_xact_lock(hashtext(lockKey))`, while independent keys run concurrently
 * under MVCC. Supports `trackChanges` via `AsyncLocalStorage` so tool invocations record the exact
 * `change.id` rows committed inside their transactions, and graceful shutdown draining via `close()`.
 */
export class WriteQueue {
  private readonly tracking = new AsyncLocalStorage<(tx: PgTx, ids: number[]) => Promise<void> | void>();
  private inFlight = 0;
  private closed = false;
  private expired = false;
  private readonly expireController = new AbortController();
  private idle: PromiseWithResolvers<void> | null = null;
  private shutdownDeadline: number | undefined;

  constructor(
    private readonly db: PgDb,
    readonly sliceMs = 20,
  ) {}

  trackChanges<T>(record: (tx: PgTx, ids: number[]) => Promise<void> | void, work: () => Promise<T>): Promise<T> {
    return this.tracking.run(record, work);
  }

  stopping(deadline: number, _busyMs?: number): void {
    this.shutdownDeadline = deadline;
  }

  /** Writes currently executing or waiting on a PostgreSQL transaction. */
  get waiting(): number {
    return this.inFlight;
  }

  async run<T>(
    write: (tx: PgTx) => Promise<T> | T,
    label = "a write",
    signal?: AbortSignal,
    lockKey?: string,
  ): Promise<T> {
    if (this.closed || this.expired) {
      throw new WritesClosed(`RPE is stopping, so ${label} was not made.`);
    }
    if (signal?.aborted) throw signal.reason;
    if (this.shutdownDeadline !== undefined && performance.now() >= this.shutdownDeadline) {
      throw new Error(`RPE reached its shutdown deadline before ${label} could finish.`);
    }

    const record = this.tracking.getStore();
    this.inFlight++;
    const txPromise = this.db.tx(async (tx) => {
      signal?.throwIfAborted();
      if (this.expired) throw new Error(`RPE reached its shutdown deadline before ${label} could finish.`);
      let before = 0;
      if (record) {
        const row = await tx.get<{ id: number }>("SELECT COALESCE(MAX(id), 0) AS id FROM change");
        before = row?.id ?? 0;
      }
      const value = await write(tx);
      signal?.throwIfAborted();
      if (this.expired || (this.shutdownDeadline !== undefined && performance.now() >= this.shutdownDeadline)) {
        throw new Error(`RPE reached its shutdown deadline before ${label} could finish.`);
      }
      if (record) {
        const rows = await tx.all<{ id: number }>("SELECT id FROM change WHERE id > $1 ORDER BY id", [before]);
        if (rows.length > 0) {
          await record(tx, rows.map((r) => r.id));
        }
      }
      return value;
    }, lockKey ? { lockKey } : undefined);
    const settled = txPromise.finally(() => {
      this.inFlight--;
      if (this.inFlight === 0 && this.idle !== null) {
        const done = this.idle;
        this.idle = null;
        done.resolve();
      }
    });
    const onExpire = new Promise<never>((_resolve, reject) => {
      const fail = () => reject(new Error(`RPE reached its shutdown deadline before ${label} could finish.`));
      if (this.expireController.signal.aborted) {
        fail();
        return;
      }
      this.expireController.signal.addEventListener("abort", fail, { once: true });
      void settled.then(
        () => this.expireController.signal.removeEventListener("abort", fail),
        () => this.expireController.signal.removeEventListener("abort", fail),
      );
    });
    // Prevent unhandled rejection on `txPromise` if `onExpire` won the race.
    void settled.catch(() => {});
    return await Promise.race([settled, onExpire]);
  }

  /** Resolves once every in-flight write has finished. */
  settled(): Promise<void> {
    if (this.inFlight === 0) return Promise.resolve();
    this.idle ??= Promise.withResolvers<void>();
    return this.idle.promise;
  }

  /** Stops accepting new writes and resolves once in-flight writes finish. */
  close(): Promise<void> {
    this.closed = true;
    return this.settled();
  }

  /** Marks shutdown deadline expired so no further writes begin and in-flight callers fail promptly. */
  expire(): void {
    this.closed = true;
    this.expired = true;
    if (!this.expireController.signal.aborted) {
      this.expireController.abort();
    }
    if (this.inFlight === 0 && this.idle !== null) {
      const done = this.idle;
      this.idle = null;
      done.resolve();
    }
  }
}
