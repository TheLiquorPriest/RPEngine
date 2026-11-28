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
      for (let at = 0; at < ids.length; at += pace.batch) {
        const batch = ids.slice(at, at + pace.batch);
        await steps.before?.(batch);
        if (state.refuseAt === calls.length) {
          await steps.refused?.(batch);
          throw new Error("Lumiverse answered 404: Chat not found.");
        }
        calls.push({ ids: [...batch], hidden });
        for (const m of path) if (batch.includes(m.id)) m.hidden = hidden;
        sent += batch.length;
        await steps.landed?.(batch);
      }
      return { calls: calls.length, sent, updated: sent };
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
