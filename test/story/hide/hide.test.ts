// Old messages hidden in Lumiverse by RPE, as a chat's work (`src/story/hide/index.ts`), over a door that stands in for Lumiverse's path and
// its `bulk-hide` route and RPE's own database: what Lumiverse tells keeps the record true (a message he showed again released, a deleted
// message's row gone, a deleted chat's rows gone, a fork's rows copied), and RPE's own record, never Lumiverse's events, says what it hid.
// Every user, chat and message is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { Log } from "rp-harness/contracts";
import type { LiveHub, PgDb } from "../../../src/app";
import { type HideDoor, HistoryHide } from "../../../src/story/hide";
import { HIDE_DEFAULTS, type HideSettings } from "../../../src/story/hide/plan";
import { hiddenRows, keepHidden, landHidden } from "../../../src/story/hide/record";
import { openTestPgDb, type TestPgDatabase } from "../../helpers/pg-test";

const USER = "user-wren";
const CHAT = "chat-quay";
const dbs: TestPgDatabase[] = [];
afterEach(async () => {
  for (const d of dbs.splice(0)) await d.close();
});

interface Bed {
  db: PgDb;
  hide: HistoryHide;
  /** The chat's path as the stand-in Lumiverse holds it. */
  path: { id: string; hidden: boolean; user?: boolean }[];
  /** Each call made of the stand-in's `bulk-hide`: its ids and whether it hid them. */
  calls: { ids: string[]; hidden: boolean }[];
  told: unknown[];
  logged: string[];
  settings: HideSettings;
  door: {
    anchor: string | null;
    refuseAt: number | null;
    /** The call whose answer is lost: Lumiverse did what it was asked ("applied") or nothing ("unapplied"), and RPE hears no answer. */
    lost: { at: number; applied: boolean } | null;
    running: boolean;
    paused: boolean;
    /** Done before each call is made, after RPE's `before` step: what he does in Lumiverse meanwhile. */
    during?: (call: number) => Promise<void> | void;
  };
}

async function bed(count: number, over: Partial<HideSettings> = {}): Promise<Bed> {
  const testDb = await openTestPgDb();
  dbs.push(testDb);
  const { db } = testDb;
  const path: Bed["path"] = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, hidden: false }));
  const calls: Bed["calls"] = [];
  const told: unknown[] = [];
  const logged: string[] = [];
  const settings: HideSettings = { ...HIDE_DEFAULTS, ...over };
  const state: Bed["door"] = { anchor: null, refuseAt: null, lost: null, running: false, paused: false };
  let tried = 0;
  const door: HideDoor = {
    path: async () => path.map((m) => ({ ...m })),
    anchor: async () => state.anchor,
    texts: async (_chat, n) => path.slice(0, n).map(() => "x".repeat(400)),
    setHidden: async (_user, _chat, ids, hidden, pace, steps) => {
      let sent = 0;
      let made = 0;
      for (let at = 0; at < ids.length; at += pace.batch) {
        const batch = (await steps.before?.(ids.slice(at, at + pace.batch))) ?? ids.slice(at, at + pace.batch);
        if (batch.length === 0) continue;
        const call = tried++;
        await state.during?.(call);
        if (state.refuseAt === call) {
          await steps.refused?.(batch);
          throw new Error("Lumiverse answered 404: Chat not found.");
        }
        if (state.lost?.at === call) {
          if (state.lost.applied) for (const m of path) if (batch.includes(m.id)) m.hidden = hidden;
          throw new Error("Lumiverse at http://lumiverse.invalid cannot be reached: the connection was reset.");
        }
        calls.push({ ids: [...batch], hidden });
        made++;
        for (const m of path) if (batch.includes(m.id)) m.hidden = hidden;
        sent += batch.length;
        await steps.landed?.(batch);
      }
      return { calls: made, sent, updated: sent };
    },
  };
  const log: Log = { debug: () => undefined, info: (m) => void logged.push(m), warn: (m) => void logged.push(m), error: (m) => void logged.push(m) };
  const live = { publishKind: (_to: string, kind: string, data: unknown) => void told.push({ kind, data }) } as unknown as LiveHub;
  const hide = new HistoryHide({
    db,
    writes: { run: async (write) => db.tx(async (tx) => write(tx)) },
    now: () => 1_000,
    log,
    live,
    door: () => door,
    settings: async () => ({ hide: settings, charsPerToken: 4 }),
    covered: () => new Set(path.map((m) => m.id)),
    running: () => state.running,
    paused: () => state.paused,
  });
  return { db, hide, path, calls, told, logged, settings, door: state };
}

test("what Lumiverse tells keeps RPE's record true: a message he showed again is released, a deleted one's row goes, a fork copies, a deleted chat's rows go", async () => {
  const { db, hide } = await bed(4);
  await keepHidden(db, USER, CHAT, ["m0", "m1", "m2"], 10, "turn-1");
  await landHidden(db, USER, CHAT, ["m0", "m1", "m2"], 10);
  expect([...(await hide.rpeHidden(USER, CHAT))]).toEqual(["m0", "m1", "m2"]);
  // A hidden mark set again (RPE's own call told back) changes nothing; one taken off by him releases the row.
  await hide.heard(USER, { kind: "message-edited", chat: CHAT, message: "m0", hidden: true });
  await hide.heard(USER, { kind: "message-edited", chat: CHAT, message: "m1", hidden: false });
  expect([...(await hide.rpeHidden(USER, CHAT))]).toEqual(["m0", "m2"]);
  expect((await hiddenRows(db, USER, CHAT)).find((r) => r.message === "m1")?.releasedAt).toBe(1_000);
  await hide.heard(USER, { kind: "message-deleted", chat: CHAT, message: "m2" });
  expect((await hiddenRows(db, USER, CHAT)).map((r) => r.message)).toEqual(["m0", "m1"]);
  await hide.heard(USER, { kind: "chat-forked", from: CHAT, chat: "chat-fork", ids: { m0: "f0", m1: "f1" } });
  expect((await hiddenRows(db, USER, "chat-fork")).map((r) => [r.message, r.releasedAt])).toEqual([
    ["f0", null],
    ["f1", 1_000],
  ]);
  expect([...(await hide.rpeHidden(USER, "chat-fork"))]).toEqual(["f0"]);
  await hide.heard(USER, { kind: "chat-deleted", chat: CHAT });
  expect(await hiddenRows(db, USER, CHAT)).toEqual([]);
  expect(await hiddenRows(db, USER, "chat-fork")).toHaveLength(2);
});

test("after a turn, by messages: the shown messages before the latest kept go in batches, recorded as RPE's before Lumiverse is asked; never the anchor or after it", async () => {
  const b = await bed(12, { by: "messages", keep: 4, batch: 3 });
  b.door.anchor = "m6";
  await b.hide.afterTurn(USER, CHAT, "turn-9");
  // The cut is m8; the anchor m6 stops it sooner: m0-m5 go, three a call.
  expect(b.calls).toEqual([
    { ids: ["m0", "m1", "m2"], hidden: true },
    { ids: ["m3", "m4", "m5"], hidden: true },
  ]);
  expect((await hiddenRows(b.db, USER, CHAT)).map((r) => [r.message, r.turn])).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"].map((m) => [m, "turn-9"]));
  expect(b.told).toEqual([{ kind: "history_hide", data: { state: "done", hidden: 6 } }]);
  // The next turn finds nothing more to hide before the anchor.
  await b.hide.afterTurn(USER, CHAT, "turn-10");
  expect(b.calls).toHaveLength(2);
});

test("off, as shipped, nothing is read or asked; by tokens, what fits the tokens kept stays shown", async () => {
  const off = await bed(50);
  await off.hide.afterTurn(USER, CHAT, "turn-1");
  expect(off.calls).toEqual([]);
  expect(await hiddenRows(off.db, USER, CHAT)).toEqual([]);
  // 400 characters a message at 4 a token: 100 tokens each; 350 kept holds three.
  const tokens = await bed(10, { by: "tokens", keepTokens: 350, batch: 100 });
  await tokens.hide.afterTurn(USER, CHAT, "turn-1");
  expect(tokens.calls.flatMap((c) => c.ids)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6"]);
});

test("a message he showed again himself is released at the next turn, whatever Lumiverse told, and never hidden again", async () => {
  const b = await bed(10, { by: "messages", keep: 4 });
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  expect([...(await b.hide.rpeHidden(USER, CHAT))]).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
  // He shows m2 again in Lumiverse, and its event never reaches RPE.
  b.path[2]!.hidden = false;
  await b.hide.afterTurn(USER, CHAT, "turn-2");
  expect(b.calls).toHaveLength(1);
  expect((await b.hide.rpeHidden(USER, CHAT)).has("m2")).toBe(false);
  expect((await hiddenRows(b.db, USER, CHAT)).find((r) => r.message === "m2")?.releasedAt).toBe(1_000);
  // Later turns keep it shown, however old it grows.
  b.path.push({ id: "m10", hidden: false }, { id: "m11", hidden: false });
  await b.hide.afterTurn(USER, CHAT, "turn-3");
  expect(b.calls.at(-1)?.ids).toEqual(["m6", "m7"]);
  expect(b.path[2]?.hidden).toBe(false);
});

test("a refused call takes its batch's rows back, is told as the chat's failure, and the next turn tries again", async () => {
  const b = await bed(10, { by: "messages", keep: 4, batch: 2 });
  b.door.refuseAt = 1;
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  // The first batch landed; the second was refused, and its rows went with it; the third was never asked.
  expect([...(await b.hide.rpeHidden(USER, CHAT))]).toEqual(["m0", "m1"]);
  expect(b.told).toEqual([{ kind: "history_hide", data: { state: "failed", words: "RPE could not hide the chat's old messages in Lumiverse: Lumiverse answered 404: Chat not found. The next turn tries again." } }]);
  expect((await b.hide.status(USER, CHAT)).failed).toEqual({ at: 1_000, words: "RPE could not hide the chat's old messages in Lumiverse: Lumiverse answered 404: Chat not found." });
  b.door.refuseAt = null;
  await b.hide.afterTurn(USER, CHAT, "turn-2");
  expect([...(await b.hide.rpeHidden(USER, CHAT))]).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
  expect((await b.hide.status(USER, CHAT)).failed).toBeNull();
});

test("a hide stops at a batch's edge when a turn of the chat begins, and is no failure: the next turn's end hides the rest", async () => {
  const b = await bed(10, { by: "messages", keep: 4, batch: 2 });
  // A turn of the chat begins once Lumiverse has taken the first batch.
  const push = b.calls.push.bind(b.calls);
  b.calls.push = (...calls) => {
    if (b.calls.length === 0) b.door.running = true;
    return push(...calls);
  };
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  expect(b.calls.map((c) => c.ids)).toEqual([["m0", "m1"]]);
  expect([...(await b.hide.rpeHidden(USER, CHAT))]).toEqual(["m0", "m1"]);
  expect(b.told).toEqual([]);
  expect(b.logged.some((m) => m.includes("as a turn of it began"))).toBe(true);
  expect((await b.hide.status(USER, CHAT)).failed).toBeNull();
  b.door.running = false;
  await b.hide.afterTurn(USER, CHAT, "turn-2");
  expect([...(await b.hide.rpeHidden(USER, CHAT))]).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
});

test("Unhide all shows again every message RPE holds as hidden, drops their rows, and leaves a message he showed again himself released", async () => {
  const b = await bed(10, { by: "messages", keep: 4, batch: 4 });
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  b.path[1]!.hidden = false;
  // One he hid himself: not RPE's, and left hidden.
  b.path[8]!.hidden = true;
  const done = await b.hide.unhideAll(USER, CHAT);
  expect(done).toEqual({ shown: 5, calls: 2 });
  expect(b.calls.slice(-2)).toEqual([
    { ids: ["m0", "m2", "m3", "m4"], hidden: false },
    { ids: ["m5"], hidden: false },
  ]);
  expect(b.path.filter((m) => m.hidden).map((m) => m.id)).toEqual(["m8"]);
  expect((await hiddenRows(b.db, USER, CHAT)).map((r) => [r.message, r.releasedAt])).toEqual([["m1", 1_000]]);
  const status = await b.hide.status(USER, CHAT);
  expect(status).toMatchObject({ count: 0, first: null, last: null, released: 1, on: true, by: "messages", keep: 4, running: false, failed: null });
});

test("the status names what RPE holds as hidden by its place on the path, and the setting in force", async () => {
  const b = await bed(10, { by: "messages", keep: 4 });
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  expect(await b.hide.status(USER, CHAT)).toEqual({
    count: 6,
    first: { id: "m0", index: 0 },
    last: { id: "m5", index: 5 },
    released: 0,
    on: true,
    by: "messages",
    keep: 4,
    keepTokens: HIDE_DEFAULTS.keepTokens,
    coveredOnly: true,
    running: false,
    failed: null,
  });
});

describe("what the review found", () => {
  test("a call whose answer is lost and that hid nothing is planned again at the next turn, never read as his unhide", async () => {
    const b = await bed(10, { by: "messages", keep: 4, batch: 3 });
    b.door.lost = { at: 0, applied: false };
    await b.hide.afterTurn(USER, CHAT, "turn-1");
    expect(b.path.filter((m) => m.hidden)).toEqual([]);
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 0, released: 0 });
    b.door.lost = null;
    await b.hide.afterTurn(USER, CHAT, "turn-2");
    expect(b.path.filter((m) => m.hidden).map((m) => m.id)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 6, released: 0 });
    expect((await hiddenRows(b.db, USER, CHAT)).every((r) => r.landedAt !== null && r.releasedAt === null)).toBe(true);
  });

  test("a call whose answer is lost but that hid them is RPE's at the next turn: landed, and counted", async () => {
    const b = await bed(10, { by: "messages", keep: 4, batch: 3 });
    b.door.lost = { at: 1, applied: true };
    await b.hide.afterTurn(USER, CHAT, "turn-1");
    // The first batch landed; the second hid m3-m5 with no answer: neither counted nor released yet.
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 3, released: 0 });
    b.door.lost = null;
    await b.hide.afterTurn(USER, CHAT, "turn-2");
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 6, released: 0 });
    expect(b.calls).toHaveLength(1);
  });

  test("rows RPE wrote before it stopped, with no call made, are planned again, never released", async () => {
    const b = await bed(10, { by: "messages", keep: 4 });
    await keepHidden(b.db, USER, CHAT, ["m0", "m1", "m2"], 10, "turn-1");
    await b.hide.afterTurn(USER, CHAT, "turn-2");
    expect(b.path.filter((m) => m.hidden).map((m) => m.id)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 6, released: 0 });
  });

  test("an Unhide all batch whose answer is lost is never read as his unhide: with the setting on, the next turn hides them again", async () => {
    const b = await bed(10, { by: "messages", keep: 4, batch: 6 });
    await b.hide.afterTurn(USER, CHAT, "turn-1");
    b.door.lost = { at: 1, applied: true };
    await expect(b.hide.unhideAll(USER, CHAT)).rejects.toThrow("cannot be reached");
    expect(b.path.filter((m) => m.hidden)).toEqual([]);
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 0, released: 0 });
    // His word arrives late, as Lumiverse's event: it releases nothing whose unhide was RPE's own.
    await b.hide.heard(USER, { kind: "message-edited", chat: CHAT, message: "m0", hidden: false });
    expect((await hiddenRows(b.db, USER, CHAT)).some((r) => r.releasedAt !== null)).toBe(false);
    b.door.lost = null;
    await b.hide.afterTurn(USER, CHAT, "turn-2");
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 6, released: 0 });
  });

  test("an edit heard while a call is out releases nothing that Lumiverse then hides", async () => {
    const b = await bed(10, { by: "messages", keep: 4, batch: 3 });
    let heard: Promise<void> | null = null;
    b.door.during = (call) => {
      // Lumiverse tells of m3 as shown (his edit of it, before RPE's second call lands).
      if (call === 1) heard = b.hide.heard(USER, { kind: "message-edited", chat: CHAT, message: "m3", hidden: false });
    };
    await b.hide.afterTurn(USER, CHAT, "turn-1");
    await heard;
    expect(b.path.find((m) => m.id === "m3")?.hidden).toBe(true);
    expect((await b.hide.rpeHidden(USER, CHAT)).has("m3")).toBe(true);
    expect(await b.hide.status(USER, CHAT)).toMatchObject({ count: 6, released: 0 });
  });

  test("an anchor he sets while the batches go on keeps itself and everything after it shown", async () => {
    const b = await bed(10, { by: "messages", keep: 4, batch: 3 });
    b.door.during = (call) => {
      if (call === 0) b.door.anchor = "m4";
    };
    await b.hide.afterTurn(USER, CHAT, "turn-1");
    expect(b.calls.map((c) => c.ids)).toEqual([["m0", "m1", "m2"], ["m3"]]);
    expect(b.path.filter((m) => m.hidden).map((m) => m.id)).toEqual(["m0", "m1", "m2", "m3"]);
    expect((await hiddenRows(b.db, USER, CHAT)).map((r) => r.message)).toEqual(["m0", "m1", "m2", "m3"]);
  });

  test("while the chat waits on an edit of his to be told, nothing is hidden; once it is told, the next turn's end hides", async () => {
    const b = await bed(10, { by: "messages", keep: 4 });
    b.door.paused = true;
    await b.hide.afterTurn(USER, CHAT, "turn-1");
    expect(b.calls).toEqual([]);
    expect(b.logged.some((m) => m.includes("while an edit of his waits"))).toBe(true);
    b.door.paused = false;
    await b.hide.afterTurn(USER, CHAT, "turn-2");
    expect(b.calls).toHaveLength(1);
  });
});
