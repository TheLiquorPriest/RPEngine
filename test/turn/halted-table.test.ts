// The turns that stopped before they finished and can be gone on with, as RPE keeps them (`turn_halted`, harness step 29), and the
// Lumiverse connection a turn's run was asked on (`turn_run.lv_connection`), which a resume asks on again. The step only adds: a run
// kept before it reads as it was, with no connection. A row is the user's alone; the Assistant's job that tried a turn first stays with
// it when the turn is kept again. Every name is invented.

import { expect, test } from "bun:test";
import { WriteQueue } from "../../src/app/database";
import { HaltedTurns } from "../../src/turn/resume";
import { openTestPgDb } from "../helpers/pg-test";

test("turn_run holds lv_connection and turn_halted keeps each user's stopped turns alone", async () => {
  const { db, close } = await openTestPgDb();
  const writes = new WriteQueue(db, 50);
  try {
    const columns = (await db.all<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'turn_run'")).map((c) => c.column_name);
    expect(columns).toContain("lv_connection");

    const halted = new HaltedTurns(db, writes);
    const row = { user: "user-ada", turn: "turn-lamp", chat: "chat-gannet", run: "run-1", session: "session-1", message: "m-reply", cause: "failed" as const, at: 100 };
    await writes.run((into) => halted.put(into, row));
    await writes.run((into) => halted.put(into, { ...row, user: "user-bo", turn: "turn-nets", chat: "chat-harbor", message: "m-nets" }));
    expect(await halted.of("user-ada", "turn-lamp")).toEqual({ ...row, tried: null });
    expect(await halted.of("user-bo", "turn-lamp")).toBeNull();
    expect((await halted.byMessage("user-ada", "chat-gannet", "m-reply"))?.turn).toBe("turn-lamp");

    // Tried first, then kept again after a resume that stopped too: the job stays, so it is not tried twice.
    await halted.tried("user-ada", "turn-lamp", "job-mend");
    await writes.run((into) => halted.put(into, { ...row, run: "run-2", cause: "limit", at: 200 }));
    expect(await halted.of("user-ada", "turn-lamp")).toEqual({ ...row, run: "run-2", cause: "limit", at: 200, tried: "job-mend" });

    await writes.run((into) => halted.drop(into, "user-ada", "turn-lamp"));
    expect(await halted.ofChat("user-ada", "chat-gannet")).toEqual([]);
    expect((await halted.ofChat("user-bo", "chat-harbor")).map((r) => r.turn)).toEqual(["turn-nets"]);
  } finally {
    await writes.close();
    await close();
  }
});
