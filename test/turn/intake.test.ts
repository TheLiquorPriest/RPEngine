// §10. Preserve old runs when opening a database created before intake timings were recorded.

import { describe, expect, test } from "bun:test";
import { WriteQueue } from "../../src/app/database";
import { Runs } from "../../src/turn/runs";
import { openTestPgDb } from "../helpers/pg-test";

describe("the run's timings", () => {
  test("turn_run includes intake, wait and folder columns and reads rows with them empty", async () => {
    const { db, close } = await openTestPgDb();
    const writes = new WriteQueue(db, 50);
    try {
      await db.run(
        'INSERT INTO turn_run ("user", id, turn, chat, session, generation, kind, status, received, started, ended, settled) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)',
        ["user-test", "run-old", "turn-old", "chat-test", "session-old", "gen-old", "new", "released", 1_000, 1_010, 2_000, 2_000],
      );
      const columns = (await db.all<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'turn_run'")).map((c) => c.column_name);
      expect(columns).toEqual(expect.arrayContaining(["intake", "wait", "folder"]));
      const run = await new Runs(db, writes).record("user-test", "turn-old");
      expect(run).toMatchObject({ id: "run-old", received: 1_000, started: 1_010, ended: 2_000, intake: null, wait: null, folder: null });
    } finally {
      await writes.close();
      await close();
    }
  });
});
