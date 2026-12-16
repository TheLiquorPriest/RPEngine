import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "bun:sqlite";
import type { AuthorityLease, StockTraceRecord } from "rp-harness/contract";
import { digest } from "./evidence/scope";

/** Derive from the authenticated lease and validated item, never a reader's input. */
export function traceScope({ store, scope: trusted }: Pick<AuthorityLease, "store" | "scope">,
  { scope, path, generation }: Pick<StockTraceRecord, "scope" | "path" | "generation">): string {
  const key = JSON.stringify([scope.user, scope.chat ?? null, scope.session, scope.turn ?? null]);
  return digest([store, trusted.host, trusted.principal, key, path, generation]);
}

const migrated = new WeakSet<Database>();
export function scopedTraces(db: Database): boolean {
  if (migrated.has(db)) return true;
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trace_projection'").get()) return false;
  migrated.add(db);
  return true;
}

const unfiltered = { column: "", slot: "", where: "", args: [] };

/** A historic write on an upgraded store always targets the empty scope. */
export function traceKey(db: Database, partition?: string) {
  if (partition === undefined && !scopedTraces(db)) return unfiltered;
  return { column: ", trace_scope", slot: ", ?", where: " AND trace_scope = ?", args: [partition ?? ""] };
}

/** Never join two generations by a raw run, including across calls and sent rows. */
export function traceSelection(db: Database, user: string, turns: string, partition?: string) {
  if (partition !== undefined) return traceKey(db, partition);
  if (scopedTraces(db) && db.query(`
    WITH selected AS (SELECT value FROM json_each(?1)), sources AS (
      SELECT run, trace_scope FROM call WHERE user = ?2 AND turn IN selected
      UNION ALL SELECT run, trace_scope FROM agent_sent WHERE user = ?2 AND turn IN selected
      UNION ALL SELECT run, trace_scope FROM turn_ledger_piece WHERE user = ?2 AND turn IN selected
      UNION ALL SELECT run, trace_scope FROM turn_ledger_call WHERE user = ?2 AND turn IN selected
      UNION ALL SELECT run, trace_scope FROM turn_ledger_speech WHERE user = ?2 AND turn IN selected
    )
    SELECT 1 FROM sources GROUP BY run HAVING min(trace_scope) <> max(trace_scope) LIMIT 1`).get(turns, user)) {
    throw new Error("ambiguous");
  }
  return unfiltered;
}

// Associate the existing synchronous consumers' queued writes and nested turn
// transitions with this run only. Observe failures before the best-effort
// loggers handle them. No second writer and no global drain at an H flush.
const current = new AsyncLocalStorage<Projection>();

export class Projection {
  failed = false;
  #pending = 0;
  #idle?: ReturnType<typeof Promise.withResolvers<void>>;

  account(work: () => void): void {
    try {
      current.run(this, work);
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }

  track(work: Promise<unknown>): void {
    this.#pending++;
    const done = () => {
      if (--this.#pending === 0) {
        this.#idle?.resolve();
        this.#idle = undefined;
      }
    };
    void work.then(done, () => {
      this.failed = true;
      done();
    });
  }

  async settled(): Promise<void> {
    while (this.#pending) await (this.#idle ??= Promise.withResolvers<void>()).promise;
  }
}

export function projected<T>(work: Promise<T>): Promise<T> {
  current.getStore()?.track(work);
  return work;
}

export function projectionFailed(): void {
  const projection = current.getStore();
  if (projection) projection.failed = true;
}
