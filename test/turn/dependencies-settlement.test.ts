import { expect, test } from "bun:test";
import { TreeChats } from "../../src/tree/chats";
import { treeFiles } from "../../src/tree/files";
import { ContinuityGate, type SettlementHold, type SettlementPort } from "../../src/turn/dependencies/settlement";
import { TurnLedgerStore } from "../../src/turn/ledger";
import { Runs } from "../../src/turn/runs";
import { USER } from "../store/fixtures";
import { fixture, signal } from "./dependencies-fixture";

test("next input can wait or go on without releasing another pause or stopping unrelated standing work", async () => {
  const f = await fixture();
  const { db, writes, store, dir, chat } = f;
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const now = () => 13;
  const files = treeFiles({ files: dir, user: USER, chats: new TreeChats(db, writes, dir), writes, now, turnFolder: async () => null });
  const ledger = new TurnLedgerStore({ db, writes, store, runs: new Runs(db, writes), files, now, log,
    windows: () => ({ read: async () => undefined }), live: () => ({ waiting: async () => [], running: () => [] }) });
  const target = { user: USER, chat, session: f.cut.scope.session, turn: "first", input: "correction", epoch: "first", revision: "1" };
  await f.later();
  await writes.run(into => {
    into.run("INSERT INTO turn_ledger_owed(user,turn,chat,item,lane,created) VALUES(?,?,?,?,?,?)",
      [USER, "first", chat, "committed", "keeper", 1]);
  });
  let active = true;
  let fail = false;
  const order: string[] = [];
  const recover = (): SettlementHold | null => {
    const row = db.query<{ value: string }, string[]>("SELECT value FROM kv WHERE user=? AND key=?").get(USER, "settlement");
    return row ? JSON.parse(row.value) : null;
  };
  let authorized = true;
  const pause = () => db.query("SELECT value FROM kv WHERE user=? AND key=?").get(USER, "user");
  await writes.run(into => into.run("INSERT INTO kv VALUES(?,?,?)", [USER, "user", "paused"]));
  const saved: string[] = [];
  const port: SettlementPort = {
    current: () => { if (!authorized) throw Error("revoked"); return target; },
    recover,
    snapshot: () => ({ active, authorCloseTurns: ["first"], turns: ["first"], what: ["keeper"], behind: 1, owedJobs: [], takeInRuns: [] }),
    async checkpoint(t) {
      order.push("checkpoint");
      const hold: SettlementHold = { ...t, id: "private", reason: "settlement" };
      await writes.run(into => into.run("INSERT INTO kv VALUES(?,?,?)", [USER, hold.reason, JSON.stringify(hold)]));
      return hold;
    },
    held: (into, h) => into.inTransaction && recover()?.id === h.id && h.revision === target.revision,
    freshOwed(into) {
      order.push("owed");
      into.run("INSERT OR IGNORE INTO turn_ledger_owed(user,turn,chat,item,lane,created) VALUES(?,?,?,?,?,?)",
        [USER, "second", chat, "new", "keeper", 2]);
      return undefined;
    },
    release(into, h) {
      expect(into.query("SELECT item FROM turn_ledger_owed WHERE user=? ORDER BY created").all(USER))
        .toEqual([{ item: "committed" }, { item: "new" }]);
      if (fail) throw Error("abort");
      order.push("release");
      expect(into.run("DELETE FROM kv WHERE user=? AND key=?", [USER, h.reason]).changes).toBe(1);
      return undefined;
    },
  };
  const forbidden = (): never => { throw Error("unscoped"); };
  const gate = new ContinuityGate({ ledger, store, log, writes, clock: { now, setTimeout: forbidden, clearTimeout: forbidden },
    live: forbidden, jobs: forbidden, saveSetting: async (_, __, value) => { saved.push(value); } }, port);
  const open = (mode: "ask" | "wait" | "go on") => gate.gate(USER, chat, { mode, lead: "lead" }, undefined, { progress() {} }, signal);
  const asking = open("ask");
  expect(gate.pending(USER, chat)?.state).toBe("asking");
  expect((await gate.answer(USER, chat, "wait", true)).answered).toBeTrue();
  expect(gate.pending(USER, chat)?.state).toBe("waiting");
  expect(saved).toEqual(["wait"]);
  active = false;
  gate.notify(USER, chat);
  expect((await asking)?.choice).toBe("waited");
  expect((await open("ask"))?.choice).toBe("none");
  active = true;
  const old = open("wait");
  const newer = open("ask");
  expect(await old).toBeNull();
  fail = true;
  await gate.answer(USER, chat, "go on");
  await expect(newer).rejects.toThrow("abort");
  expect(db.query("SELECT item FROM turn_ledger_owed").all()).toEqual([{ item: "committed" }]);
  expect(recover()?.id).toBe("private");
  fail = false;
  order.length = 0;
  expect((await open("go on"))?.choice).toBe("went_on");
  expect(order).toEqual(["owed", "release"]);
  expect(recover()).toBeNull();
  expect(pause()).toEqual({ value: "paused" });
  const cancelled = new AbortController();
  const checkpoint = port.checkpoint;
  port.checkpoint = async (t, s) => {
    const held = await checkpoint(t, s);
    active = false;
    cancelled.abort();
    return held;
  };
  expect(await gate.gate(USER, chat, { mode: "go on", lead: "lead" }, undefined, { progress() {} }, cancelled.signal)).toBeNull();
  expect(recover()?.id).toBe("private");
  authorized = false;
  await expect(open("go on")).rejects.toThrow("revoked");
  authorized = true;
  target.input = "replacement";
  await expect(open("go on")).rejects.toThrow("stale");
  expect(recover()?.input).toBe("correction");
  target.input = "correction";
  expect((await open("go on"))?.choice).toBe("went_on");
  expect(recover()).toBeNull();
  expect(pause()).toEqual({ value: "paused" });
  active = true;
  const last = open("wait");
  gate.close();
  expect(await last).toBeNull();
});
