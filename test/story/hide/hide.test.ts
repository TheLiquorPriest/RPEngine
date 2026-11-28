// Old messages hidden in Lumiverse by RPE, as a chat's work (`src/story/hide/index.ts`), over a door that stands in for Lumiverse's path and
// its `bulk-hide` route and RPE's own database: what Lumiverse tells keeps the record true (a message he showed again released, a deleted
// message's row gone, a deleted chat's rows gone, a fork's rows copied), and RPE's own record, never Lumiverse's events, says what it hid.
// Every user, chat and message is invented.

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { Log } from "rp-harness/contract";
import type { LiveHub } from "../../../src/app";
import { Migrations, migrate } from "../../../src/app/migrations";
import { type HideDoor, HistoryHide } from "../../../src/story/hide";
import { HIDE_DEFAULTS, type HideSettings } from "../../../src/story/hide/plan";
import { hiddenRows, keepHidden } from "../../../src/story/hide/record";
import { STORY_MIGRATIONS } from "../../../src/story/schema";

const USER = "user-wren";
const CHAT = "chat-quay";

interface Bed {
  db: Database;
  hide: HistoryHide;
  /** The chat's path as the stand-in Lumiverse holds it. */
  path: { id: string; hidden: boolean }[];
  /** Each call made of the stand-in's `bulk-hide`: its ids and whether it hid them. */
  calls: { ids: string[]; hidden: boolean }[];
  told: unknown[];
  logged: string[];
  settings: HideSettings;
  door: { anchor: string | null; refuseAt: number | null; running: boolean };
}

function bed(count: number, over: Partial<HideSettings> = {}): Bed {
  const db = new Database(":memory:");
  const migrations = new Migrations();
  migrations.add("story", STORY_MIGRATIONS);
  migrate(db, migrations, { user: USER, version: "1.0.0", backups: "unused", now: () => 0 });
  const path = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, hidden: false }));
  const calls: Bed["calls"] = [];
  const told: unknown[] = [];
  const logged: string[] = [];
  const settings: HideSettings = { ...HIDE_DEFAULTS, ...over };
  const state: Bed["door"] = { anchor: null, refuseAt: null, running: false };
  const door: HideDoor = {
    path: async () => path,
    anchor: async () => state.anchor,
    texts: async (_chat, n) => path.slice(0, n).map(() => "x".repeat(400)),
    setHidden: async (_user, _chat, ids, hidden, pace, steps) => {
      let sent = 0;
      let made = 0;
      for (let at = 0; at < ids.length; at += pace.batch) {
        const batch = ids.slice(at, at + pace.batch);
        await steps.before?.(batch);
        if (state.refuseAt === calls.length) {
          await steps.refused?.(batch);
          throw new Error("Lumiverse answered 404: Chat not found.");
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
    writes: { run: async (write) => write(db) },
    now: () => 1_000,
    log,
    live,
    door: () => door,
    settings: async () => ({ hide: settings, charsPerToken: 4 }),
    covered: () => new Set(path.map((m) => m.id)),
    running: () => state.running,
  });
  return { db, hide, path, calls, told, logged, settings, door: state };
}

test("what Lumiverse tells keeps RPE's record true: a message he showed again is released, a deleted one's row goes, a fork copies, a deleted chat's rows go", async () => {
  const { db, hide } = bed(4);
  keepHidden(db, USER, CHAT, ["m0", "m1", "m2"], 10, "turn-1");
  expect([...hide.rpeHidden(USER, CHAT)]).toEqual(["m0", "m1", "m2"]);
  // A hidden mark set again (RPE's own call told back) changes nothing; one taken off by him releases the row.
  await hide.heard(USER, { kind: "message-edited", chat: CHAT, message: "m0", hidden: true });
  await hide.heard(USER, { kind: "message-edited", chat: CHAT, message: "m1", hidden: false });
  expect([...hide.rpeHidden(USER, CHAT)]).toEqual(["m0", "m2"]);
  expect(hiddenRows(db, USER, CHAT).find((r) => r.message === "m1")?.releasedAt).toBe(1_000);
  await hide.heard(USER, { kind: "message-deleted", chat: CHAT, message: "m2" });
  expect(hiddenRows(db, USER, CHAT).map((r) => r.message)).toEqual(["m0", "m1"]);
  await hide.heard(USER, { kind: "chat-forked", from: CHAT, chat: "chat-fork", ids: { m0: "f0", m1: "f1" } });
  expect(hiddenRows(db, USER, "chat-fork").map((r) => [r.message, r.releasedAt])).toEqual([
    ["f0", null],
    ["f1", 1_000],
  ]);
  expect([...hide.rpeHidden(USER, "chat-fork")]).toEqual(["f0"]);
  await hide.heard(USER, { kind: "chat-deleted", chat: CHAT });
  expect(hiddenRows(db, USER, CHAT)).toEqual([]);
  expect(hiddenRows(db, USER, "chat-fork")).toHaveLength(2);
});

test("after a turn, by messages: the shown messages before the latest kept go in batches, recorded as RPE's before Lumiverse is asked; never the anchor or after it", async () => {
  const b = bed(12, { by: "messages", keep: 4, batch: 3 });
  b.door.anchor = "m6";
  await b.hide.afterTurn(USER, CHAT, "turn-9");
  // The cut is m8; the anchor m6 stops it sooner: m0-m5 go, three a call.
  expect(b.calls).toEqual([
    { ids: ["m0", "m1", "m2"], hidden: true },
    { ids: ["m3", "m4", "m5"], hidden: true },
  ]);
  expect(hiddenRows(b.db, USER, CHAT).map((r) => [r.message, r.turn])).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"].map((m) => [m, "turn-9"]));
  expect(b.told).toEqual([{ kind: "history_hide", data: { state: "done", hidden: 6 } }]);
  // The next turn finds nothing more to hide before the anchor.
  await b.hide.afterTurn(USER, CHAT, "turn-10");
  expect(b.calls).toHaveLength(2);
});

test("off, as shipped, nothing is read or asked; by tokens, what fits the tokens kept stays shown", async () => {
  const off = bed(50);
  await off.hide.afterTurn(USER, CHAT, "turn-1");
  expect(off.calls).toEqual([]);
  expect(hiddenRows(off.db, USER, CHAT)).toEqual([]);
  // 400 characters a message at 4 a token: 100 tokens each; 350 kept holds three.
  const tokens = bed(10, { by: "tokens", keepTokens: 350, batch: 100 });
  await tokens.hide.afterTurn(USER, CHAT, "turn-1");
  expect(tokens.calls.flatMap((c) => c.ids)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6"]);
});

test("a message he showed again himself is released at the next turn, whatever Lumiverse told, and never hidden again", async () => {
  const b = bed(10, { by: "messages", keep: 4 });
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  expect([...b.hide.rpeHidden(USER, CHAT)]).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
  // He shows m2 again in Lumiverse, and its event never reaches RPE.
  b.path[2]!.hidden = false;
  await b.hide.afterTurn(USER, CHAT, "turn-2");
  expect(b.calls).toHaveLength(1);
  expect(b.hide.rpeHidden(USER, CHAT).has("m2")).toBe(false);
  expect(hiddenRows(b.db, USER, CHAT).find((r) => r.message === "m2")?.releasedAt).toBe(1_000);
  // Later turns keep it shown, however old it grows.
  b.path.push({ id: "m10", hidden: false }, { id: "m11", hidden: false });
  await b.hide.afterTurn(USER, CHAT, "turn-3");
  expect(b.calls.at(-1)?.ids).toEqual(["m6", "m7"]);
  expect(b.path[2]?.hidden).toBe(false);
});

test("a refused call takes its batch's rows back, is told as the chat's failure, and the next turn tries again", async () => {
  const b = bed(10, { by: "messages", keep: 4, batch: 2 });
  b.door.refuseAt = 1;
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  // The first batch landed; the second was refused, and its rows went with it; the third was never asked.
  expect([...b.hide.rpeHidden(USER, CHAT)]).toEqual(["m0", "m1"]);
  expect(b.told).toEqual([{ kind: "history_hide", data: { state: "failed", words: "RPE could not hide the chat's old messages in Lumiverse: Lumiverse answered 404: Chat not found. The next turn tries again." } }]);
  expect((await b.hide.status(USER, CHAT)).failed).toEqual({ at: 1_000, words: "RPE could not hide the chat's old messages in Lumiverse: Lumiverse answered 404: Chat not found." });
  b.door.refuseAt = null;
  await b.hide.afterTurn(USER, CHAT, "turn-2");
  expect([...b.hide.rpeHidden(USER, CHAT)]).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
  expect((await b.hide.status(USER, CHAT)).failed).toBeNull();
});

test("a hide stops at a batch's edge when a turn of the chat begins, and is no failure: the next turn's end hides the rest", async () => {
  const b = bed(10, { by: "messages", keep: 4, batch: 2 });
  // A turn of the chat begins once Lumiverse has taken the first batch.
  const push = b.calls.push.bind(b.calls);
  b.calls.push = (...calls) => {
    if (b.calls.length === 0) b.door.running = true;
    return push(...calls);
  };
  await b.hide.afterTurn(USER, CHAT, "turn-1");
  expect(b.calls.map((c) => c.ids)).toEqual([["m0", "m1"]]);
  expect([...b.hide.rpeHidden(USER, CHAT)]).toEqual(["m0", "m1"]);
  expect(b.told).toEqual([]);
  expect(b.logged.some((m) => m.includes("as a turn of it began"))).toBe(true);
  expect((await b.hide.status(USER, CHAT)).failed).toBeNull();
  b.door.running = false;
  await b.hide.afterTurn(USER, CHAT, "turn-2");
  expect([...b.hide.rpeHidden(USER, CHAT)]).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
});

test("Unhide all shows again every message RPE holds as hidden, drops their rows, and leaves a message he showed again himself released", async () => {
  const b = bed(10, { by: "messages", keep: 4, batch: 4 });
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
  expect(hiddenRows(b.db, USER, CHAT).map((r) => [r.message, r.releasedAt])).toEqual([["m1", 1_000]]);
  const status = await b.hide.status(USER, CHAT);
  expect(status).toMatchObject({ count: 0, first: null, last: null, released: 1, on: true, by: "messages", keep: 4, running: false, failed: null });
});

test("the status names what RPE holds as hidden by its place on the path, and the setting in force", async () => {
  const b = bed(10, { by: "messages", keep: 4 });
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
