import { Database } from "bun:sqlite";
import type { Scope } from "rp-harness/contract";
import { checkBytes, type ReadBrief, readMark, ReadRefused, type ReadResult } from "../app/workers/reads";
import { createRegistry } from "../engine/registry-impl";
import { ALL_PACKS } from "../packs/index";
import type { StoreArea } from "../store/areas";
import { openStore, type Store } from "../store/store";
import { storedWorlds } from "../store/worlds";

/** Each projection gets one WAL snapshot. No live host call, write or store cache can outlive it. */
export async function snapshot<T>(areas: readonly StoreArea[], brief: ReadBrief, scope: Scope, project: (store: Store) => Promise<T>): Promise<ReadResult<T>> {
  try {
    const db = new Database(brief.path, { readonly: true });
    try {
      db.run("PRAGMA query_only = ON");
      db.run("BEGIN");
      const store = openStore({
        ...brief.settings, db, registry: createRegistry(ALL_PACKS), worlds: storedWorlds(db), areas, onWorker: true,
        handlerFailed: () => { throw new ReadRefused("unavailable"); },
      });
      if (readMark(store, scope) !== brief.mark) throw new ReadRefused("stale");
      const value = await project(store);
      checkBytes(value, brief.limits);
      return { ok: true, value };
    } finally {
      try {
        if (db.inTransaction) db.run("ROLLBACK");
      } finally {
        db.close();
      }
    }
  } catch (error) {
    return { ok: false, reason: error instanceof ReadRefused ? error.reason : "unavailable" };
  }
}
