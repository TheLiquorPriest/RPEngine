// §10. Preserve old runs when opening a database created before intake timings were recorded.

import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { STORE_MIGRATIONS } from "../../src/store";
import { HARNESS_MIGRATIONS, PROMPT_MIGRATIONS, Runs } from "../../src/turn";
import { CHAT, USER } from "./bed";

describe("the run's timings", () => {

  test("a database made before the run's timings were kept opens with them empty", async () => {
    const place = await mkdtemp(join(tmpdir(), "rpe-timings-"));
    try {
      const db = openDatabase(join(place, "rpe.db"), 2_000);
      const before = new Migrations();
      before.add("store", STORE_MIGRATIONS);
      before.add("prompt", PROMPT_MIGRATIONS);
      before.add("harness", HARNESS_MIGRATIONS.filter((step) => step.version < 8));
      migrate(db, before, { user: USER, version: "before", backups: join(place, "backups"), now: () => 0 });
      db.run("INSERT INTO turn_run (user, id, turn, chat, session, generation, kind, status, received, started, ended, settled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [USER, "run-old", "turn-old", CHAT, "session-old", "gen-old", "new", "released", 1_000, 1_010, 2_000, 2_000]);
      const now = new Migrations();
      now.add("store", STORE_MIGRATIONS);
      now.add("prompt", PROMPT_MIGRATIONS);
      now.add("harness", HARNESS_MIGRATIONS);
      migrate(db, now, { user: USER, version: "after", backups: join(place, "backups"), now: () => 0 });

      const columns = db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('turn_run')").all().map((c) => c.name);
      expect(columns).toEqual(expect.arrayContaining(["intake", "wait", "folder"]));
      const writes = new WriteQueue(db, 50);
      const run = new Runs(db, writes).record(USER, "turn-old")!;
      expect(run).toMatchObject({ id: "run-old", received: 1_000, started: 1_010, ended: 2_000, intake: null, wait: null, folder: null });
      await writes.close();
      db.close();
    } finally {
      await rm(place, { recursive: true, force: true });
    }
  });
});
