import type { Scope } from "rp-harness/contracts";
import { pack, type ReadBrief, readMark, ReadRefused, type ReadResult } from "../app/workers/reads";
import { createRegistry } from "../engine/registry-impl";
import { ALL_PACKS } from "../packs/index";
import type { StoreArea } from "../store/areas";
import { openRpePgPool, PgDb } from "../store/postgres";
import { openStore, type Store } from "../store/store";
import { storedWorlds } from "../store/worlds";

function postgresUrlOf(brief: ReadBrief): string | null {
  const candidate = (brief as ReadBrief & { connectionUrl?: string }).connectionUrl ?? brief.path;
  if (typeof candidate === "string" && /^postgres(ql)?:\/\//i.test(candidate)) return candidate;
  const envUrl = process.env.RPE_DATABASE_URL ?? process.env.DATABASE_URL;
  return envUrl && /^postgres(ql)?:\/\//i.test(envUrl) ? envUrl : null;
}

/** Each projection gets one PostgreSQL REPEATABLE READ READ ONLY snapshot. No live host call, write or store cache can outlive it. */
export async function snapshot<T>(areas: readonly StoreArea[], brief: ReadBrief, scope: Scope, project: (store: Store) => Promise<T>): Promise<ReadResult<T>> {
  try {
    const url = postgresUrlOf(brief);
    if (!url) throw new ReadRefused("unavailable");
    const db = new PgDb(openRpePgPool(url, { max: 1 }), true);
    try {
      return await db.tx(async (tx) => {
        const store = openStore({
          ...brief.settings, db: tx, registry: createRegistry(ALL_PACKS), worlds: storedWorlds(tx), areas,
          handlerFailed: () => { throw new ReadRefused("unavailable"); },
        });
        if ((await readMark(store, scope, brief)) !== brief.mark) throw new ReadRefused("stale");
        const value = await project(store);
        return { ok: true as const, packet: pack(brief, value) };
      }, { readOnly: true, repeatableRead: true });
    } finally {
      await db.close().catch(() => {});
    }
  } catch (error) {
    return { ok: false, reason: error instanceof ReadRefused ? error.reason : "unavailable" };
  }
}
