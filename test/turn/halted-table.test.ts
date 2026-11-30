// The turns that stopped before they finished and can be gone on with, as RPE keeps them (`turn_halted`, harness step 29), and the
// Lumiverse connection a turn's run was asked on (`turn_run.lv_connection`), which a resume asks on again. The step only adds: a run
// kept before it reads as it was, with no connection. A row is the user's alone; the Assistant's job that tried a turn first stays with
// it when the turn is kept again. Every name is invented.

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { STORE_MIGRATIONS } from "../../src/store";
import { HARNESS_MIGRATIONS } from "../../src/turn";
import { HaltedTurns } from "../../src/turn/resume";

test("step 29 adds the connection to the runs kept before it and the table of stopped turns, which keeps each user's alone", async () => {
  const place = await mkdtemp(join(tmpdir(), "rpe-halted-"));
  const db = openDatabase(join(place, "rpe.db"), 2_000);
  const options = (version: string) => ({ user: "user-ada", version, backups: join(place, "backups"), now: () => 0 });
  const before = new Migrations();
  before.add("store", STORE_MIGRATIONS);
  before.add("harness", HARNESS_MIGRATIONS.filter((step) => step.version < 29));
  migrate(db, before, options("before"));
  const columns = () => db.query<{ name: string }, []>("PRAGMA table_info(turn_run)").all().map((c) => c.name);
  expect(columns()).not.toContain("lv_connection");
  const runsBefore = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM turn_run").get()!.n;

  const after = new Migrations();
  after.add("store", STORE_MIGRATIONS);
  after.add("harness", HARNESS_MIGRATIONS);
  migrate(db, after, options("after"));
  const writes = new WriteQueue(db, 50);
  try {
    expect(columns()).toContain("lv_connection");
    expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM turn_run").get()!.n).toBe(runsBefore);

    const halted = new HaltedTurns(db, writes);
    const row = { user: "user-ada", turn: "turn-lamp", chat: "chat-gannet", run: "run-1", session: "session-1", message: "m-reply", cause: "failed" as const, at: 100 };
    await writes.run((into) => halted.put(into, row));
    await writes.run((into) => halted.put(into, { ...row, user: "user-bo", turn: "turn-nets", chat: "chat-harbor", message: "m-nets" }));
    expect(halted.of("user-ada", "turn-lamp")).toEqual({ ...row, tried: null });
    expect(halted.of("user-bo", "turn-lamp")).toBeNull();
    expect(halted.byMessage("user-ada", "chat-gannet", "m-reply")?.turn).toBe("turn-lamp");

    // Tried first, then kept again after a resume that stopped too: the job stays, so it is not tried twice.
    await halted.tried("user-ada", "turn-lamp", "job-mend");
    await writes.run((into) => halted.put(into, { ...row, run: "run-2", cause: "limit", at: 200 }));
    expect(halted.of("user-ada", "turn-lamp")).toEqual({ ...row, run: "run-2", cause: "limit", at: 200, tried: "job-mend" });

    await writes.run((into) => halted.drop(into, "user-ada", "turn-lamp"));
    expect(halted.ofChat("user-ada", "chat-gannet")).toEqual([]);
    expect(halted.ofChat("user-bo", "chat-harbor").map((r) => r.turn)).toEqual(["turn-nets"]);
  } finally {
    await writes.close();
    db.close();
    await rm(place, { recursive: true, force: true });
  }
});
