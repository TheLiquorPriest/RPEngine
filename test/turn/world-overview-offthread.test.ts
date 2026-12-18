// Retired SQLite off-thread worker fold tests (plan 4.1.1.3 W2):
// Exception-replay bailouts (`FoldAway` / `awayAgain` / `Store.afar` / WAL query-only snapshots)
// were retired by the native async PostgreSQL cutover (`src/store/away.ts`). Native async
// folding and `StoreOptions.offloadFold` are covered in `test/store/away.test.ts`.

import { describe, expect, test } from "bun:test";
import { openTestPgDb } from "../helpers/pg-test";

describe("world-overview off-thread retirement", () => {
  test("PostgreSQL test database runs without SQLite WAL query_only handles", async () => {
    const { db, close } = await openTestPgDb();
    try {
      const row = await db.get<{ ok: number }>("SELECT 1 AS ok");
      expect(row?.ok).toBe(1);
    } finally {
      await close();
    }
  });
});
