// The revisions of past turns he asked for, as RPE keeps them (`turn_revision`, harness step 30). The step only adds a table: every
// row kept before it stays as it was. A revision is kept running from its start, then ends applied, to paste, failed or discarded,
// with its text and its report; a swipe tried again runs again and ends anew. A row is the user's alone. Every name is invented.

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { STORE_MIGRATIONS } from "../../src/store";
import { HARNESS_MIGRATIONS } from "../../src/turn";
import { endRevision, keepRevision, revisionOf, revisionsOf, type RevisionReport } from "../../src/turn/revisions";

test("step 30 adds the table of revisions and touches no row kept before; each revision is kept, ended and read as its user's alone", async () => {
  const place = await mkdtemp(join(tmpdir(), "rpe-revisions-"));
  const db = openDatabase(join(place, "rpe.db"), 2_000);
  const options = (version: string) => ({ user: "user-ada", version, backups: join(place, "backups"), now: () => 0 });
  const before = new Migrations();
  before.add("store", STORE_MIGRATIONS);
  before.add("harness", HARNESS_MIGRATIONS.filter((step) => step.version < 30));
  migrate(db, before, options("before"));
  db.run("INSERT INTO turn_halted (user, turn, chat, run, session, message, cause, at) VALUES ('user-ada', 'turn-lamp', 'chat-gannet', 'run-1', 'session-1', 'm-reply', 'failed', 100)");
  const tables = () => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'turn_revision'").all();
  expect(tables()).toEqual([]);

  const after = new Migrations();
  after.add("store", STORE_MIGRATIONS);
  after.add("harness", HARNESS_MIGRATIONS);
  migrate(db, after, options("after"));
  const writes = new WriteQueue(db, 50);
  try {
    expect(tables()).toHaveLength(1);
    expect(db.query<{ turn: string; cause: string }, []>("SELECT turn, cause FROM turn_halted").all()).toEqual([{ turn: "turn-lamp", cause: "failed" }]);

    const asked = { chat: "chat-gannet", turn: "attempt-1", revises: "turn-lamp", asked: "She keeps the lantern lit." };
    await writes.run((into) => keepRevision(into, "user-ada", { ...asked, id: "rev-1", created: 100 }));
    await writes.run((into) => keepRevision(into, "user-ada", { ...asked, id: "rev-2", turn: "attempt-2", created: 200 }));
    await writes.run((into) => keepRevision(into, "user-bo", { ...asked, id: "rev-3", chat: "chat-harbor", created: 300 }));
    expect(revisionOf(db, "user-ada", "rev-1")).toEqual({ ...asked, id: "rev-1", status: "running", text: null, report: null, created: 100, ended: null });
    expect(revisionOf(db, "user-bo", "rev-1")).toBeNull();
    expect(revisionsOf(db, "user-ada", "chat-gannet").map((r) => r.id)).toEqual(["rev-2", "rev-1"]);
    expect(revisionsOf(db, "user-ada", "chat-harbor")).toEqual([]);

    // Refused its swipe: the text waits to be pasted, with the refusal whole.
    const refused: RevisionReport = { notApplied: [], rebased: null, told: ["character:bram"], swipe: null, error: "Lumiverse answered 403: no swipe here." };
    const pasted = await writes.run((into) => endRevision(into, "user-ada", "rev-1", { status: "paste", text: "The lantern stays lit.", report: refused }, 150));
    expect(pasted).toMatchObject({ status: "paste", text: "The lantern stays lit.", report: refused, ended: 150 });
    // Tried again: running once more, then applied with its swipe; the text it was given stays.
    expect(await writes.run((into) => endRevision(into, "user-ada", "rev-1", { status: "running" }, 160))).toMatchObject({ status: "running", text: "The lantern stays lit.", ended: null });
    const applied: RevisionReport = { ...refused, swipe: { message: "m-reply", index: 1, date: 170, hash: "h-lantern" }, error: null };
    expect(await writes.run((into) => endRevision(into, "user-ada", "rev-1", { status: "applied", report: applied }, 170))).toEqual({ ...asked, id: "rev-1", status: "applied", text: "The lantern stays lit.", report: applied, created: 100, ended: 170 });
    // Another user's revision of that id is not touched; none by an id there is not.
    expect(await writes.run((into) => endRevision(into, "user-bo", "rev-1", { status: "discarded" }, 180))).toBeNull();
    expect(revisionOf(db, "user-ada", "rev-1")?.status).toBe("applied");
    expect(revisionOf(db, "user-bo", "rev-3")?.status).toBe("running");
  } finally {
    await writes.close();
    db.close();
    await rm(place, { recursive: true, force: true });
  }
});
