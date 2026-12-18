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
    windows: () => ({ read: async () => undefined, list: async () => [] }), live: () => ({ waiting: async () => [], running: () => [] }) });
  const target = { user: USER, chat, session: f.cut.scope.session, turn: "first", input: "correction", epoch: "first", revision: "1" };
  await f.later();
  await writes.run(async (into) => {
    await into.run('INSERT INTO turn_ledger_owed("user",turn,chat,item,lane,created) VALUES($1,$2,$3,$4,$5,$6)',
      [USER, "first", chat, "committed", "keeper", 1]);
  });
  let active = true;
  let fail = false;
  const order: string[] = [];
  let cachedHold: SettlementHold | null = null;
  const recover = async (): Promise<SettlementHold | null> => {
    const row = await db.get<{ value: string }>('SELECT value FROM kv WHERE "user"=$1 AND key=$2', [USER, "settlement"]);
    return row ? JSON.parse(row.value) : null;
  };
  let authorized = true;
  const pause = () => db.get('SELECT value FROM kv WHERE "user"=$1 AND key=$2', [USER, "user"]);
  await writes.run(async (into) => {
    await into.run("INSERT INTO kv VALUES($1,$2,$3)", [USER, "user", "paused"]);
  });
  const saved: string[] = [];
  const port: SettlementPort = {
    current: () => { if (!authorized) throw Error("revoked"); return target; },
    recover: () => cachedHold,
    snapshot: () => ({ active, authorCloseTurns: ["first"], turns: ["first"], what: ["keeper"], behind: 1, owedJobs: [], takeInRuns: [] }),
    async checkpoint(t) {
      order.push("checkpoint");
      const hold: SettlementHold = { ...t, id: "private", reason: "settlement" };
      await writes.run(async (into) => {
        await into.run("INSERT INTO kv VALUES($1,$2,$3)", [USER, hold.reason, JSON.stringify(hold)]);
      });
      cachedHold = hold;
      return hold;
    },
    held: async (into, h) => into.inTransaction && (await recover())?.id === h.id && h.revision === target.revision,
    async freshOwed(into) {
      order.push("owed");
      await into.run('INSERT INTO turn_ledger_owed("user",turn,chat,item,lane,created) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
        [USER, "second", chat, "new", "keeper", 2]);
      return undefined;
    },
    async release(into, h) {
      expect(await into.all('SELECT item FROM turn_ledger_owed WHERE "user"=$1 ORDER BY created', [USER]))
        .toEqual([{ item: "committed" }, { item: "new" }]);
      if (fail) throw Error("abort");
      order.push("release");
      expect((await into.run('DELETE FROM kv WHERE "user"=$1 AND key=$2', [USER, h.reason])).changes).toBe(1);
      cachedHold = null;
      return undefined;
    },
  };
  const forbidden = (): never => { throw Error("unscoped"); };
  const gate = new ContinuityGate({ ledger, log, writes, clock: { now, setTimeout: forbidden, clearTimeout: forbidden },
    saveSetting: async (_, __, value) => { saved.push(value); } }, port);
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
  expect(await db.all("SELECT item FROM turn_ledger_owed")).toEqual([{ item: "committed" }]);
  expect((await recover())?.id).toBe("private");
  fail = false;
  order.length = 0;
  expect((await open("go on"))?.choice).toBe("went_on");
  expect(order).toEqual(["owed", "release"]);
  expect(await recover()).toBeNull();
  expect(await pause()).toEqual({ value: "paused" });
  const cancelled = new AbortController();
  const checkpoint = port.checkpoint;
  port.checkpoint = async (t, s) => {
    const held = await checkpoint(t, s);
    active = false;
    cancelled.abort();
    return held;
  };
  expect(await gate.gate(USER, chat, { mode: "go on", lead: "lead" }, undefined, { progress() {} }, cancelled.signal)).toBeNull();
  expect((await recover())?.id).toBe("private");
  authorized = false;
  await expect(open("go on")).rejects.toThrow("revoked");
  authorized = true;
  target.input = "replacement";
  await expect(open("go on")).rejects.toThrow("stale");
  expect((await recover())?.input).toBe("correction");
  target.input = "correction";
  expect((await open("go on"))?.choice).toBe("went_on");
  expect(await recover()).toBeNull();
  expect(await pause()).toEqual({ value: "paused" });
  active = true;
  const last = open("wait");
  gate.close();
  expect(await last).toBeNull();
});
