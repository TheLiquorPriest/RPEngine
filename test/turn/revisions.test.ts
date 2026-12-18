// The revisions of past turns he asked for, as RPE keeps them (`turn_revision`, harness step 30). The step only adds a table: every
// row kept before it stays as it was. A revision is kept running from its start, then ends applied, to paste, failed or discarded,
// with its text and its report; a swipe tried again runs again and ends anew. A row is the user's alone. Every name is invented.

import { expect, test } from "bun:test";
import { WriteQueue } from "../../src/app/database";
import { endRevision, keepRevision, revisionOf, revisionsOf, type RevisionReport } from "../../src/turn/revisions";
import { openTestPgDb } from "../helpers/pg-test";

test("each revision is kept, ended and read as its user's alone", async () => {
  const { db, close } = await openTestPgDb();
  const writes = new WriteQueue(db, 50);
  try {
    const asked = { chat: "chat-gannet", turn: "attempt-1", revises: "turn-lamp", asked: "She keeps the lantern lit." };
    await writes.run((into) => keepRevision(into, "user-ada", { ...asked, id: "rev-1", created: 100 }));
    await writes.run((into) => keepRevision(into, "user-ada", { ...asked, id: "rev-2", turn: "attempt-2", created: 200 }));
    await writes.run((into) => keepRevision(into, "user-bo", { ...asked, id: "rev-3", chat: "chat-harbor", created: 300 }));
    expect(await revisionOf(db, "user-ada", "rev-1")).toEqual({ ...asked, id: "rev-1", status: "running", text: null, report: null, created: 100, ended: null });
    expect(await revisionOf(db, "user-bo", "rev-1")).toBeNull();
    expect((await revisionsOf(db, "user-ada", "chat-gannet")).map((r) => r.id)).toEqual(["rev-2", "rev-1"]);
    expect(await revisionsOf(db, "user-ada", "chat-harbor")).toEqual([]);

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
    expect((await revisionOf(db, "user-ada", "rev-1"))?.status).toBe("applied");
    expect((await revisionOf(db, "user-bo", "rev-3"))?.status).toBe("running");
  } finally {
    await writes.close();
    await close();
  }
});
