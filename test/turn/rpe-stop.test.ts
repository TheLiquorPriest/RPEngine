// RPE's own stop while a turn is at work (the stop `rpe serve` makes on SIGTERM: `app.close()`): the turn's run is stopped, its record
// says RPE stopped while it went on, in the turn-errors part's words, and the Turn page says it; its wrap-up (its record, its turn's,
// its folder's prune) lands before RPE's writes and database close, so the stop writes no error. Every name is invented.

import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import type { ReplyError } from "rp-harness/contract";
import { gate } from "rp-harness/testing/rig";
import { wholeFilesKvKey } from "../../src/shared/state-view";
import { whyEnded } from "../../src/ui/trace-view";
import { CHAT, CONNECTION, openTurnBed, PRESET, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const INTERRUPTED = "RPE stopped while preparing this request. Check the chat and any unfinished turn before trying again.";

test("a stop while opening the session settles the new attempt before harness close, with no abandoned run", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const { harness } = b.turns;
  const opening = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const order: string[] = [];
  const sessions = harness.sessions;
  harness.sessions = {
    ...sessions,
    open: async (...args) => {
      opening.resolve();
      await proceed.promise;
      const opened = await sessions.open(...args);
      order.push("opened");
      return opened;
    },
  };
  const close = harness.close.bind(harness);
  harness.close = async () => {
    order.push("close");
    await close();
  };
  b.host.send(CHAT, "I climb the stairs.");
  const next = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  await opening.promise;
  try {
    expect(b.turns.runs.going).toBe(0);
    expect(b.turns.lane.pending).toBeGreaterThan(0);
    expect(await b.app.builds.busy()).toBeGreaterThan(0);
    expect(b.app.db.query("SELECT status FROM turn WHERE chat = ?").all(CHAT)).toEqual([{ status: "open" }]);
    const closing = b.app.close();
    // The stop checkpoints the unheld attempt even while the accepted operation is blocked.
    await b.app.writes.settled();
    expect(b.app.db.query("SELECT status FROM turn WHERE chat = ?").all(CHAT)).toEqual([{ status: "dropped" }]);
    proceed.resolve();
    const result = await next;
    await closing;
    expect(result.error).toContain(INTERRUPTED);
    expect(order).toEqual(["opened", "close"]);
    expect(b.requests).toHaveLength(0);
    expect(b.turns.lane.pending).toBe(0);
    const db = new Database(b.app.paths.database, { readonly: true });
    try {
      expect(db.query("SELECT generation, status FROM turn WHERE chat = ?").all(CHAT)).toEqual([{ generation: result.generationId, status: "dropped" }]);
      expect(db.query("SELECT id FROM turn_run WHERE chat = ?").all(CHAT)).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    proceed.resolve();
  }
});

test("a stop while the whole-file question is being saved clears it and interrupts intake before a turn is written", async () => {
  const b = await openTurnBed({ answers: [], legacyAuthor: true });
  beds.push(b);
  await b.app.writes.run((db) => db.run("DELETE FROM kv WHERE user = ? AND key = ?", [USER, wholeFilesKvKey("accepted", CHAT)]));
  const gate = b.turns.wholeFiles;
  const check = gate.check.bind(gate);
  gate.check = async (user, chat, defs, signal, options) => await check(user, chat, defs, signal, {
    ...options,
    onWait: () => {
      options?.onWait?.();
      b.turns.lane.stopping();
    },
  });
  b.host.send(CHAT, "I climb the stairs.");
  const next = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(next.error).toContain(INTERRUPTED);
  expect(gate.waiting(USER, CHAT)).toBeNull();
  expect(b.app.db.query("SELECT id FROM turn WHERE chat = ?").all(CHAT)).toEqual([]);
  expect(b.requests).toHaveLength(0);
  await b.turns.lane.wound();
  expect(await b.app.builds.busy()).toBe(0);
});

test("the next-message question counts as busy until stop releases the wait and clears the question", async () => {
  const b = await openTurnBed({ answers: [], global: "turn:\n  onNextMessage: ask\n" });
  beds.push(b);
  const gate = b.turns.nextMessage;
  const owed = gate.activeOwed.bind(gate);
  gate.activeOwed = async (...args) => ({ ...await owed(...args), active: true, behind: 1, what: ["keeper"] });
  b.host.send(CHAT, "I climb the stairs.");
  const next = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  await b.until("the next-message question", () => gate.pending(USER, CHAT)?.state === "asking");
  expect(await b.app.builds.busy()).toBeGreaterThan(0);
  b.turns.lane.stopping();
  expect((await next).error).toContain(INTERRUPTED);
  await b.turns.lane.wound();
  expect(gate.pending(USER, CHAT)).toBeNull();
  expect(b.app.db.query("SELECT id FROM turn WHERE chat = ?").all(CHAT)).toEqual([]);
  expect(b.requests).toHaveLength(0);
  expect(await b.app.builds.busy()).toBe(0);
});

test("a stop after the hold but before the answer settles the one run as interrupted preparation", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const runs = b.turns.runs;
  const hold = runs.hold.bind(runs);
  runs.hold = (run) => {
    hold(run);
    queueMicrotask(() => b.turns.lane.stopping());
  };
  b.host.send(CHAT, "I climb the stairs.");
  const next = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(next.error).toContain(INTERRUPTED);
  await b.turns.lane.wound();
  expect(runs.going).toBe(0);
  expect(b.requests).toHaveLength(0);
  expect(b.app.db.query("SELECT generation, status FROM turn WHERE chat = ?").all(CHAT)).toEqual([{ generation: next.generationId, status: "dropped" }]);
  expect(b.app.db.query("SELECT generation, status, settled FROM turn_run WHERE chat = ?").all(CHAT)).toEqual([{ generation: next.generationId, status: "stopped", settled: expect.any(Number) }]);
  expect(runs.byGeneration(USER, next.generationId!)?.error).toEqual({ code: "stopped", detail: INTERRUPTED });
});

test("a stop of RPE while a turn is at work ends its run stopped, saying RPE stopped while it went on, and leaves no error in the log", async () => {
  const b = await openTurnBed({ answers: [{ pieces: [{ text: "<intent>One exchange.</intent>" }, { text: "<reply>The lamp turns. " }, { hold: gate() }] }] });
  beds.push(b);
  b.host.send(CHAT, "I climb the stairs.");
  void b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const run = await b.until("the turn to be at work", () => (b.model.requests.length > 0 ? b.turns.runs.ofChat(USER, CHAT)[0] : undefined));
  const { paths } = b.app;

  // A replacement that settles first must not remove its predecessor from the drain.
  const older = Promise.withResolvers<void>();
  const newer = Promise.withResolvers<void>();
  b.turns.runs.hold({ ...run, over: older.promise });
  b.turns.runs.hold({ ...run, over: newer.promise });
  newer.resolve();
  await newer.promise;
  expect(b.turns.runs.going).toBe(2);
  const closing = b.app.close();
  await run.over;
  expect(b.turns.runs.going).toBe(1);
  expect(b.turns.runs.chatsGoing()).toContain(CHAT);
  await b.app.writes.run((db) => db.run("CREATE TABLE last_note (note TEXT)"));
  older.resolve();
  await closing;
  expect(b.turns.runs.going).toBe(0);

  expect(b.logged.filter((l) => (l.level === "error" || l.level === "warn") && /stopping|closed database/i.test(`${l.message} ${JSON.stringify(l.fields ?? {})}`))).toEqual([]);
  const db = new Database(paths.database, { readonly: true });
  try {
    const kept = db.query<{ status: string; error: string | null }, [string]>("SELECT status, error FROM turn_run WHERE id = ?").get(run.id);
    expect(kept?.status).toBe("stopped");
    const error: ReplyError = JSON.parse(kept?.error ?? "null");
    expect(error).toEqual({ code: "stopped", detail: "RPE stopped while this run was going on." });
    // The Turn page says why.
    expect(whyEnded(error, "stopped")).toContain("RPE stopped while this run was going on.");
  } finally {
    db.close();
  }
});
