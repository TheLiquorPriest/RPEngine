import { expect, test } from "bun:test";
import { TreeChats } from "../../src/tree/chats";
import { treeFiles } from "../../src/tree/files";
import { ContinuityGate, type SettlementPort } from "../../src/turn/dependencies/settlement";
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
  const holds = new Set(["user"]);
  const saved: string[] = [];
  const port: SettlementPort = {
    current: () => target,
    snapshot: () => ({ active, authorCloseTurns: ["first"], turns: ["first"], what: ["keeper"], behind: 1, owedJobs: [], takeInRuns: [] }),
    async checkpoint(t) {
      order.push("checkpoint");
      holds.add("settlement");
      return { ...t, id: "private", reason: "settlement" };
    },
    held: (into, h) => into.inTransaction && holds.has(h.reason) && h.revision === target.revision,
    freshOwed(into) {
      order.push("owed");
      into.run("INSERT INTO turn_ledger_owed(user,turn,chat,item,lane,created) VALUES(?,?,?,?,?,?)",
        [USER, "second", chat, "new", "keeper", 2]);
      return undefined;
    },
    release(into, h) {
      expect(into.query("SELECT item FROM turn_ledger_owed WHERE user=? ORDER BY created").all(USER))
        .toEqual([{ item: "committed" }, { item: "new" }]);
      if (fail) throw Error("abort");
      order.push("release");
      holds.delete(h.reason);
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
  expect(holds.has("settlement")).toBeTrue();
  fail = false;
  order.length = 0;
  expect((await open("go on"))?.choice).toBe("went_on");
  expect(order).toEqual(["checkpoint", "owed", "release"]);
  expect([...holds]).toEqual(["user"]);
  const last = open("wait");
  gate.close();
  expect(await last).toBeNull();
});
