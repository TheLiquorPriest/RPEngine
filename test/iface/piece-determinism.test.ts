// Verified footing for Task 4.65 (`4.01-tasks.md` l.380): time passed in pieces equals time passed
// whole in the default mode (matching world state, dates, and draws) across account opening,
// standing flows with random range draws, late invoices, attended timesheets, year close,
// pending card settlements, and mind payment plans. Every name here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { calendarOf, clockOfLocal } from "../../src/engine/calendar";
import { standingRun } from "../../src/engine/standing";
import { initialState } from "../../src/engine/world-state";
import { Working } from "../../src/engine/working";
import { FINANCE_EVENTS } from "../../src/shared/finance";
import { MINDS_EVENTS } from "../../src/shared/minds";
import type { WorldDoc } from "../../src/shared/world";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { openStore } from "../../src/store/store";
import { engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { openTestPgDb } from "../helpers/pg-test";
import { CHAT, PORTS, registry, USER, world as baseWorld } from "./rig";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const SRC = { from: "prose", message: "m-1" };

/** Builds a rich world starting 2026-12-30T20:00 with economy events across the year boundary. */
function yearBoundaryWorld(): WorldDoc {
  const w = baseWorld();
  w.start = { at: "2026-12-30T20:00", place: "market_square" };
  w.realism.levels.money = 4;
  w.packs.economy = {
    version: 1,
    config: { taxes: { penaltyTaxes: true } },
  };
  w.packs.castlife = { version: 1, config: {} };
  w.realism.levels.castlife = 3;
  // Employer & company (C corp so year close runs on 2027-01-01 00:00)
  w.entities.harbor_co = {
    id: "harbor_co",
    kind: "business",
    name: "Harbor Works",
    tier: "background",
    fields: {
      place: "market_square",
      structure: "c_corp",
      owners: [{ party: "bram", role: "owner", share: 100 }],
      daily_sales: 50000,
      sales_spread_pct: 30,
      late_fee_pct: 5,
    },
    relations: [],
  };
  w.entities.acct_co = {
    id: "acct_co",
    kind: "account",
    name: "Harbor Operating",
    tier: "background",
    fields: {
      owners: [{ party: "harbor_co", role: "owner" }],
      product: "checking",
      institution: "Port Bank",
      opening: 500000,
    },
    relations: [],
  };
  w.entities.acct_bram = {
    id: "acct_bram",
    kind: "account",
    name: "Bram Checking",
    tier: "background",
    fields: {
      owners: [{ party: "bram", role: "owner" }],
      product: "checking",
      institution: "Port Bank",
      opening: 50000,
    },
    relations: [],
  };
  w.entities.acct_wren = {
    id: "acct_wren",
    kind: "account",
    name: "Wren Savings",
    tier: "background",
    fields: {
      owners: [{ party: "wren", role: "owner" }],
      product: "savings",
      institution: "Port Bank",
      apy_pct: 4.5,
      opening: 200000,
    },
    relations: [],
  };
  w.entities.acct_card = {
    id: "acct_card",
    kind: "account",
    name: "Wren Card",
    tier: "background",
    fields: {
      owners: [{ party: "wren", role: "owner" }],
      product: "credit_card",
      institution: "Port Bank",
      limit: 100000,
      apr_pct: 20,
      statement_day: 1,
      due_days: 25,
      opening: -10000,
    },
    relations: [],
  };
  // Standing flow with a random range draw (daily at 09:00)
  w.entities.tip_jar = {
    id: "tip_jar",
    kind: "flow",
    name: "Daily tip share",
    tier: "background",
    fields: {
      from: "acct_co",
      to: "acct_wren",
      amount_min: 1000,
      amount_max: 5000,
      every: "day",
      at: "09:00",
      flow_kind: "income",
      category: "tips",
    },
    relations: [],
  };
  w.entities.acct_tam = {
    id: "acct_tam",
    kind: "account",
    name: "Tam Checking",
    tier: "background",
    fields: {
      owners: [{ party: "tam", role: "owner" }],
      product: "checking",
      institution: "Port Bank",
      opening: 0,
    },
    relations: [],
  };
  // Unpaid invoice due 2026-12-31 billed to `tam` (whose bank account has $0, so it stays unpaid and goes late at 2027-01-01 00:00)
  w.entities.inv_late = {
    id: "inv_late",
    kind: "invoice",
    name: "Late hull patch",
    tier: "background",
    fields: {
      business: "harbor_co",
      customer: "tam",
      cents: 15000,
      memo: "Late hull patch",
      issued: "2026-12-01",
      due: "2026-12-31",
      state: "open",
      paid: 0,
      late_fee: 0,
      fees: 0,
    },
    relations: [],
  };
  // Paid-on-due invoice due 2026-12-31 billed to `wren` (pays on 2026-12-31)
  w.entities.inv_1 = {
    id: "inv_1",
    kind: "invoice",
    name: "Dock repair",
    tier: "background",
    fields: {
      business: "harbor_co",
      customer: "wren",
      cents: 12000,
      memo: "Dock repair",
      issued: "2026-12-01",
      due: "2026-12-31",
      state: "open",
      paid: 0,
      late_fee: 0,
      fees: 0,
    },
    relations: [],
  };
  // Attended-hours job for POV (`wren`) with two shifts inside the span
  w.entities.job_wren = {
    id: "job_wren",
    kind: "job",
    name: "Dock clerk",
    tier: "background",
    fields: {
      worker: "wren",
      employer: "harbor_co",
      basis: "hourly",
      rate: 2500,
      hours: "attended",
      pay_every: "weekly",
      status: "active",
    },
    relations: [],
  };
  w.schedules = {
    wren_shift_activity: {
      id: "wren_shift_activity",
      owner: "wren",
      target: "activity",
      recurrence: { every: "day" },
      slots: [
        { start: "08:00", end: "10:00", value: "work_shift" },
        { start: "10:30", end: "11:30", value: "work_shift" },
      ],
    },
    wren_shift_place: {
      id: "wren_shift_place",
      owner: "wren",
      target: "place",
      recurrence: { every: "day" },
      slots: [
        { start: "08:00", end: "10:00", value: "market_square" },
        { start: "10:30", end: "11:30", value: "market_square" },
      ],
    },
  };
  w.entities.wren = {
    ...w.entities.wren!,
    fields: { ...w.entities.wren!.fields, place: "market_square" },
  };
  return w;
}

/** Seeds a pending card settlement and a mind payment plan on `w` before running the span. */
function seedPendingAndPlan(w: Working, cal: ReturnType<typeof calendarOf>): void {
  const settleAt = clockOfLocal(cal, "2027-01-01T00:20");
  const planAt = clockOfLocal(cal, "2026-12-31T10:15");
  expect(
    w.apply({
      type: FINANCE_EVENTS.txn,
      data: {
        memo: "Pending harbor charge",
        kind: "purchase",
        category: "supplies",
        status: "pending",
        settles: settleAt,
        at: w.state.clock,
        lines: [{ account: "acct_card", amount: -1500 }],
      },
    }),
  ).toBeNull();
  expect(
    w.apply({
      type: MINDS_EVENTS.mind,
      data: {
        entity: "bram",
        at: w.state.clock,
        level: "background",
        place: "common_room",
        moment: "turn",
        reason: "pay",
        monologue: "",
        depiction: "",
        intent: "",
        reactions: [],
        plans: [
          {
            id: "plan_gift",
            kind: "pay",
            what: "Planned payment",
            with: ["wren"],
            where: null,
            when: { from: planAt, to: planAt + 60 },
            priority: 3,
            cents: 750,
            status: "open",
            made: w.state.clock,
            source: "mind",
            closed: null,
            reason: null,
          },
        ],
        mood: null,
        interrupt: null,
        withheld: false,
      },
    }),
  ).toBeNull();
}

describe("Verified footing: passing time in pieces equals passing time whole", () => {
  test("standingRun over a year boundary produces identical state, dates, and draws whether whole or cut mid-slot", () => {
    const reg = registry();
    const doc = yearBoundaryWorld();
    const cal = calendarOf(doc);
    const tMid1 = clockOfLocal(cal, "2026-12-31T10:10"); // cuts between two shifts inside one slot!
    const tMid2 = clockOfLocal(cal, "2027-01-01T00:05"); // cuts right after midnight year close & late invoice, before 00:20 settle & 00:30 interest!
    const tEnd = clockOfLocal(cal, "2027-01-01T15:00");

    const whole = new Working(reg, doc, initialState(doc, "rev-1", reg));
    seedPendingAndPlan(whole, cal);
    standingRun(reg, whole, tEnd, { runSeed: "trial-seed-465", cause: "advance" });

    const pieces = new Working(reg, doc, initialState(doc, "rev-1", reg));
    seedPendingAndPlan(pieces, cal);
    standingRun(reg, pieces, tMid1, { runSeed: "trial-seed-465", cause: "advance" });
    standingRun(reg, pieces, tMid2, { runSeed: "trial-seed-465", cause: "advance" });
    standingRun(reg, pieces, tEnd, { runSeed: "trial-seed-465", cause: "advance" });

    expect(pieces.state.clock).toBe(whole.state.clock);
    expect(pieces.state.accounts).toEqual(whole.state.accounts);
    expect(pieces.state.entities).toEqual(whole.state.entities);
    expect(pieces.state.packs.economy).toEqual(whole.state.packs.economy);
    expect(pieces.state.packs.minds).toEqual(whole.state.packs.minds);
    // Sanity check: events actually occurred across all subsystems!
    expect(pieces.state.entities.inv_late?.fields.state).toBe("late");
    expect(pieces.state.entities.inv_1?.fields.state).toBe("paid");
    expect(pieces.state.accounts.acct_wren).toBeGreaterThan(200000);
    const economy = pieces.state.packs.economy as Record<string, unknown>;
    expect(economy.year_close).toBeDefined();
    expect(economy.payroll).toBeDefined();
  });

  test("two pass_time calls on a turn match one whole pass_time call (state, dates, and draws)", async () => {
    const doc = yearBoundaryWorld();
    const makeRig = async () => {
      const revision = hashJson(doc);
      const pg = await openTestPgDb();
      const { db } = pg;
      const store = openStore({ db, registry: registry(), worlds: (r) => (r === revision ? doc : undefined), areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA] });
      const writes = new WriteQueue(db, 10);
      closers.push(async () => {
        await writes.close();
        store.close();
        await pg.close();
      });
      const s = store.user(USER);
      await writes.run(() => s.createChat({ id: CHAT, world: doc.id, revision }));
      const turn = await writes.run(() => s.beginTurn({ id: "turn-piece-det", chat: CHAT, kind: "new" }));
      const tools = new Map((await engineTools({ store: s, env: store.env, writes, files: shippedTexts(), search: stateScan, ...PORTS })).map((t) => [t.name, t]));
      const call = async (op: Record<string, import("rp-harness/contracts").JsonValue>, callId: string) => {
        const tool = tools.get("world_apply")!;
        return tool.run(
          { operations: [op] },
          { scope: { user: USER, chat: CHAT, session: "s-1", turn: turn.id }, agent: { id: "gm-1", definition: "gm" }, run: "run-1", callId, signal: new AbortController().signal, right: "yes", onUpdate: () => undefined },
        );
      };
      return { s, turn, call };
    };
    const wholeRig = await makeRig();
    const splitRig = await makeRig();

    const rWhole = await wholeRig.call({ op: "pass_time", until: "2027-01-01 15:00", source: SRC }, "call-whole");
    expect(rWhole.error).toBeUndefined();

    const rPart1 = await splitRig.call({ op: "pass_time", until: "2026-12-31 10:10", source: SRC }, "call-p1");
    expect(rPart1.error).toBeUndefined();
    const rPart2 = await splitRig.call({ op: "pass_time", until: "2027-01-01 00:05", source: SRC }, "call-p2");
    expect(rPart2.error).toBeUndefined();
    const rPart3 = await splitRig.call({ op: "pass_time", until: "2027-01-01 15:00", source: SRC }, "call-p3");
    expect(rPart3.error).toBeUndefined();

    const sWhole = (await wholeRig.s.stateAt(wholeRig.turn.id)).state.world;
    const sSplit = (await splitRig.s.stateAt(splitRig.turn.id)).state.world;
    expect(sSplit.clock).toBe(sWhole.clock);
    expect(sSplit.accounts).toEqual(sWhole.accounts);
    expect(sSplit.entities).toEqual(sWhole.entities);
    expect(sSplit.packs.economy).toEqual(sWhole.packs.economy);
    expect(sSplit.packs.minds).toEqual(sWhole.packs.minds);
  });
});
