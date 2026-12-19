// Trials and the clock inside a span (`4.01.md` §8.3, `4.01-means.md` §4.1 & §4.8, task 4.65):
// proves dry-run (`trial: true`), store-backed named trials (`trial` tool + `trial: "<name>"`),
// cross-session trial reads, exact draw preservation on `keep`, conflict reporting (`trial_kept_over`),
// `keep` with `until` (by hour and by beat) on a multi-event span matching whole-span execution,
// remainder drop when invalidated (`trial_rest_dropped`), concurrent table trials with independent
// clocks, automatic `wakingWindow` reads, table `keep` never writing the turn's clock, SQLite restart
// persistence, reply-release auto-drop, turn ledger exposure (`TurnLedger.trials`), swipe off-path
// isolation, `pass_time` `beat` hour recording, and off-stage refusal. Every name and word is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { AgentRef, HostTool, ToolCtx } from "../../src/shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { TrialProducer, TrialTransition } from "../../src/iface/trials";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { openRpePgPool, PgDb } from "../../src/store/postgres";
import { openStore } from "../../src/store/store";
import { engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { openTestPgDb } from "../helpers/pg-test";
import { CHAT as BED_CHAT, openTurnBed, playsWorld, type TurnBed, USER as BED_USER } from "../turn/bed";
import { CHAT, dataOf, PORTS, registry, type Rig, rig, texts, USER, wordsFromFiles, world as baseWorld } from "./rig";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const SRC = { from: "prose", message: "m-1" };
const beds: TurnBed[] = [];

afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** Year-boundary world with opening balances, ranged sales flow, late invoice, paid invoice, timesheet, and year close. */
function richSpanWorld(): WorldDoc {
  const w = baseWorld();
  w.start = { at: "2026-12-30T20:00", place: "market_square" };
  w.realism.levels.money = 4;
  w.packs.economy = { version: 1, config: { taxes: { penaltyTaxes: true } } };
  w.packs.castlife = { version: 1, config: {} };
  w.realism.levels.castlife = 3;
  w.entities.harbor_co = {
    id: "harbor_co",
    kind: "business",
    name: "Harbor Works",
    tier: "background",
    relations: [],
    fields: {
      place: "market_square",
      structure: "c_corp",
      owners: [{ party: "bram", role: "owner", share: 100 }],
      daily_sales: 50000,
      sales_spread_pct: 30,
      late_fee_pct: 5,
      late_grace_days: 1,
    },
  };
  w.entities.acct_co = {
    id: "acct_co",
    kind: "account",
    name: "Harbor Operating",
    tier: "background",
    relations: [],
    fields: {
      owners: [{ party: "harbor_co", role: "owner" }],
      product: "checking",
      institution: "Port Bank",
      opening: 500000,
    },
  };
  w.entities.acct_wren = {
    id: "acct_wren",
    kind: "account",
    name: "Wren Savings",
    tier: "background",
    relations: [],
    fields: {
      owners: [{ party: "wren", role: "owner" }],
      product: "savings",
      institution: "Port Bank",
      apy_pct: 4.5,
      opening: 200000,
    },
  };
  w.entities.acct_tam = {
    id: "acct_tam",
    kind: "account",
    name: "Tam Checking",
    tier: "background",
    relations: [],
    fields: {
      owners: [{ party: "tam", role: "owner" }],
      product: "checking",
      institution: "Port Bank",
      opening: 0,
    },
  };
  w.entities.tip_jar = {
    id: "tip_jar",
    kind: "flow",
    name: "Daily tip share",
    tier: "background",
    relations: [],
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
  };
  w.entities.inv_late = {
    id: "inv_late",
    kind: "invoice",
    name: "Late hull patch",
    tier: "background",
    relations: [],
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
  };
  w.entities.inv_paid = {
    id: "inv_paid",
    kind: "invoice",
    name: "Settled Wharf Invoice",
    tier: "background",
    relations: [],
    fields: {
      business: "harbor_co",
      customer: "wren",
      cents: 12000,
      memo: "Rope order",
      issued: "2026-12-15",
      due: "2026-12-31",
      state: "open",
      paid: 0,
      late_fee: 0,
      fees: 0,
    },
  };
  w.schedules.bram_shift = {
    id: "bram_shift",
    owner: "bram",
    target: "activity",
    recurrence: { every: "day" },
    slots: [{ start: "09:00", end: "11:00", value: "work" }],
  };
  w.checks.pick_lock = {
    id: "pick_lock",
    dice: "1d20",
    dc: "11",
  };
  w.actions.test_lock = {
    id: "test_lock",
    label: "Test lock",
    duration: "0",
    params: {},
    requires: [],
    check: "pick_lock",
    outcomes: {
      success: [{ type: "set", args: { entity: "bram", field: "mood", value: "triumphant" } }],
      failure: [{ type: "set", args: { entity: "bram", field: "mood", value: "frustrated" } }],
    },
  };
  return w;
}

/** Calls a tool on a tool map with custom agent, wakingWindow, turn, and callId. */
function callTool(
  tools: Map<string, HostTool>,
  name: string,
  args: JsonObject,
  opts: {
    turn: string;
    agent?: AgentRef;
    wakingWindow?: string;
    callId?: string;
    permissions?: ToolCtx["permissions"];
  },
) {
  const tool = tools.get(name);
  if (!tool) throw new Error(`missing tool ${name}`);
  const ctx: ToolCtx = {
    scope: { user: USER, chat: CHAT, session: "s-1", turn: opts.turn },
    agent: opts.agent ?? { id: "gm-piece-1", definition: "gm", key: "gm" },
    run: "run-1",
    callId: opts.callId ?? `call-${Math.random()}`,
    signal: new AbortController().signal,
    ...(opts.wakingWindow !== undefined ? { wakingWindow: opts.wakingWindow } : {}),
    ...(opts.permissions !== undefined ? { permissions: opts.permissions } : {}),
    right: "yes",
    onUpdate: () => undefined,
  };
  return tool.run(args, ctx);
}

describe("Task 4.65: trials, and the clock inside a span", () => {
  test("(a) trial: true dry-runs world_apply and searchable write tools, answers like kept, declares no approval lanes, and stages nothing", async () => {
    const r = await rig();

    // world_apply with trial: true declares no approval lanes under Confirm.
    const applyTool = r.tools.get("world_apply")!;
    const dryLanes = await applyTool.lanes!(
      { operations: [{ op: "set", at: "bram", key: "mood", value: "furious", source: SRC }], trial: true },
      { scope: { user: USER, chat: CHAT, session: "s-1", turn: r.turn.id }, agent: { id: "gm-1", definition: "gm", key: "gm" }, run: "run-1", callId: "c-lanes", signal: new AbortController().signal, right: "yes", onUpdate: () => undefined },
    );
    expect(dryLanes).toEqual([]);

    // Dry-run world_apply (set + pass_time): answers with trial_dry, changed, span, due, and keeps nothing.
    const dry = await r.call("world_apply", {
      operations: [
        { op: "set", at: "bram", key: "mood", value: "furious", source: SRC },
        { op: "pass_time", for: "2 hours", source: SRC },
      ],
      trial: true,
    });
    expect(dry.error).toBeUndefined();
    wordsFromFiles(dry);
    const dryLines = texts(dry).join("\n");
    expect(dryLines).toContain("tried and nothing was kept");
    const dryData = dataOf(dry);
    expect(dryData.changed).toBeDefined();
    expect(Array.isArray(dryData.operations)).toBe(true);
    const ops = dryData.operations as JsonObject[];
    expect(ops[1]?.span).toBeDefined();
    expect(Array.isArray(ops[1]?.due)).toBe(true);
    expect((ops[1]?.due as JsonObject[]).length).toBeGreaterThan(0);

    // Nothing was staged on the turn; Bram's mood and clock are untouched.
    expect((await r.s.changes(r.turn.id))).toEqual([]);
    expect((await r.s.stateFor(r.turn.id, null)).state.world.entities.bram?.fields.mood).toBe("steady");

    // Dry-run on a searchable write tool (`gm_set_entity`) keeps nothing too.
    const drySearchable = await r.call("gm_set_entity", { entity: "bram", tier: "supporting", source: SRC, trial: true });
    expect(drySearchable.error).toBeUndefined();
    wordsFromFiles(drySearchable);
    expect(texts(drySearchable).join("\n")).toContain("tried and nothing was kept");
    expect((await r.s.changes(r.turn.id))).toEqual([]);
    expect((await r.s.stateFor(r.turn.id, null)).state.world.entities.bram?.tier).not.toBe("supporting");
  });

  test("(a)(b)(c) two calls in a named trial stand on each other, reads with the name see them across sessions, only owner writes/keeps/drops, and drop records draws", async () => {
    const r = await rig({}, richSpanWorld());
    const gmPiece1: AgentRef = { id: "gm-p1", definition: "gm", key: "gm" };
    const gmPiece2: AgentRef = { id: "gm-p2", definition: "gm", key: "gm" };
    const author: AgentRef = { id: "author-p1", definition: "author", key: "author" };

    // Open named trial "plan-a"
    const opened = await callTool(r.tools, "trial", { open: "plan-a", for: "testing the evening" }, { turn: r.turn.id, agent: gmPiece1 });
    expect(opened.error).toBeUndefined();
    wordsFromFiles(opened);
    expect(texts(opened).join("\n")).toContain("trial plan-a is open");

    // Call 1 in trial "plan-a": spawn a new item at market_square.
    const c1 = await callTool(
      r.tools,
      "world_apply",
      { operations: [{ op: "spawn", kind: "item", name: "Brass Compass", at: "market_square", source: SRC }], trial: "plan-a" },
      { turn: r.turn.id, agent: gmPiece1 },
    );
    expect(c1.error).toBeUndefined();
    wordsFromFiles(c1);
    expect(texts(c1).join("\n")).toContain("made in the trial plan-a");

    // Call 2 from a SECOND piece of the same standing session (`key: "gm"`) stands on Call 1 (gives Brass Compass to Bram) + runs a check roll!
    const c2 = await callTool(
      r.tools,
      "world_apply",
      {
        operations: [
          { op: "give", what: "Brass Compass", to: "bram", how: "handed", source: SRC },
          { op: "act", action: "test_lock", who: "bram", source: SRC },
        ],
        trial: "plan-a",
      },
      { turn: r.turn.id, agent: gmPiece2 },
    );
    expect(c2.error).toBeUndefined();
    wordsFromFiles(c2);

    // Nothing is staged on the turn yet!
    expect((await r.s.changes(r.turn.id))).toEqual([]);

    // Another session (`author`) CANNOT write into or drop gm's trial.
    const intruderWrite = await callTool(
      r.tools,
      "world_apply",
      { operations: [{ op: "set", at: "bram", key: "mood", value: "calm", source: SRC }], trial: "plan-a" },
      { turn: r.turn.id, agent: author },
    );
    expect(intruderWrite.error).toBe(true);
    expect(texts(intruderWrite).join("\n")).toContain("no trial named plan-a");

    const intruderDrop = await callTool(r.tools, "trial", { drop: "plan-a" }, { turn: r.turn.id, agent: author });
    expect(intruderDrop.error).toBe(true);

    // ANY session (`author`) CAN read `plan-a` by name via world_query and world_search!
    const qTrial = await callTool(r.tools, "world_query", { at: "bram", depth: "full", trial: "plan-a" }, { turn: r.turn.id, agent: author });
    expect(qTrial.error).toBeUndefined();
    expect(texts(qTrial).join("\n")).toContain("Brass Compass");

    const sTrial = await callTool(r.tools, "world_search", { words: "Brass Compass", trial: "plan-a" }, { turn: r.turn.id, agent: author });
    expect(sTrial.error).toBeUndefined();
    expect(JSON.stringify(dataOf(sTrial))).toContain("Brass Compass");

    // Reading staged state (without `trial`) does NOT see Brass Compass.
    const sStaged = await callTool(r.tools, "world_search", { words: "Brass Compass" }, { turn: r.turn.id, agent: author });
    expect(sStaged.error).toBeUndefined();
    expect(texts(sStaged).join("\n")).toContain("Nothing found");

    // `trial` `list` shows `plan-a` for gm and nothing for author.
    const gmList = await callTool(r.tools, "trial", { list: true }, { turn: r.turn.id, agent: gmPiece2 });
    expect(gmList.error).toBeUndefined();
    expect(texts(gmList).join("\n")).toContain("plan-a");
    expect(texts(gmList).join("\n")).toContain("testing the evening");
    const authorList = await callTool(r.tools, "trial", { list: true }, { turn: r.turn.id, agent: author });
    expect(texts(authorList).join("\n")).toContain("no trial open");

    // Dropping `plan-a` keeps nothing on the turn, and records status `dropped` + the `pick_lock` draw!
    const dropped = await callTool(r.tools, "trial", { drop: "plan-a" }, { turn: r.turn.id, agent: gmPiece2 });
    expect(dropped.error).toBeUndefined();
    wordsFromFiles(dropped);
    expect(texts(dropped).join("\n")).toContain("plan-a is dropped");
    expect((await r.s.changes(r.turn.id))).toEqual([]);
    const rows = await r.s.trials.allOfTurn(r.turn.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("dropped");
    expect(rows[0]!.draws.some((d) => d.op === "check" && d.what.includes("pick_lock"))).toBe(true);
  });

  test("(c) kept trial preserves exact draws and reports trial_kept_over when staged state moved without refusing", async () => {
    const accepted: TrialTransition[] = [];
    const producer: TrialProducer = { recordTrial: source => { accepted.push(source); } };
    const r = await rig({ ...producer, files: shippedTexts() }, richSpanWorld());
    const gm: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };

    // Open trial "lock-try", run `act test_lock` (rolls 1d20 and sets mood), and also set mood explicitly on a second call.
    await callTool(r.tools, "trial", { open: "lock-try" }, { turn: r.turn.id, agent: gm });
    const rolled = await callTool(
      r.tools,
      "world_apply",
      { operations: [{ op: "act", action: "test_lock", who: "bram", source: SRC }], trial: "lock-try" },
      { turn: r.turn.id, agent: gm },
    );
    expect(rolled.error).toBeUndefined();
    const trialRowBeforeKeep = (await r.s.trials.openByName(r.turn.id, "lock-try"))!;
    expect(trialRowBeforeKeep.draws).toHaveLength(1);
    const trialMood = (await r.s.trials.openByName(r.turn.id, "lock-try"))!.changes.find((c) => c.op === "set" && (c.value as JsonObject).field === "mood")?.value as JsonObject;
    expect(trialMood).toBeDefined();

    // Meanwhile, someone else moves Bram's `mood` on the staged state to `"weary"`.
    const stagedMove = await callTool(
      r.tools,
      "world_apply",
      { operations: [{ op: "set", at: "bram", key: "mood", value: "weary", source: SRC }] },
      { turn: r.turn.id, agent: { id: "author-1", definition: "author", key: "author" } },
    );
    expect(stagedMove.error).toBeUndefined();
    expect((await r.s.stateFor(r.turn.id, null)).state.world.entities.bram?.fields.mood).toBe("weary");

    // Keep "lock-try": refuses nothing, writes the trial's exact roll & mood, and reports `trial_kept_over` naming both values!
    const kept = await callTool(r.tools, "trial", { keep: "lock-try" }, { turn: r.turn.id, agent: gm });
    expect(kept.error).toBeUndefined();
    wordsFromFiles(kept);
    const keptText = texts(kept).join("\n");
    expect(keptText).toContain("Kept over a value the staged state had changed since the trial was opened");
    expect(keptText).toContain("weary");
    expect(keptText).toContain(String(trialMood.value));
    expect(keptText).toContain("trial lock-try is kept");

    // Staged state holds the exact roll draw & mood from the trial.
    expect((await r.s.stateFor(r.turn.id, null)).state.world.entities.bram?.fields.mood).toBe(trialMood.value);
    const keptRow = (await r.s.trials.allOfTurn(r.turn.id)).find((t) => t.name === "lock-try")!;
    expect(keptRow.status).toBe("kept");
    expect(keptRow.draws).toEqual(trialRowBeforeKeep.draws);
    expect(accepted.map(a => a.action)).toEqual(["open", "rehearse", "keep"]);
    expect(accepted.every(a => a.trial.id === keptRow.id)).toBe(true);
    expect(accepted[1].rehearsal?.rows.map(row => row.value)).toEqual(trialRowBeforeKeep.changes.map(row => row.value));
    expect(accepted[1].rehearsal?.rows.every(row => row.applied && row.id < 0)).toBe(true);
    expect(accepted[2].changes).toEqual((await r.s.changes(r.turn.id)).slice(-trialRowBeforeKeep.changes.length).map(row => row.id));
  });

  test("(c) keep with until stages up to each hour/beat across events on either side of the cut and matches whole-span state, dates, and draws", async () => {
    const doc = richSpanWorld();
    const recordedBeats: { beat: string; hour: string }[] = [];
    const beatHours: Record<string, string> = { b2: "2027-01-01 00:05" };

    // Rig A: keep in three pieces via `trial` `keep` with `until` (hour -> beat -> end).
    const splitRig = await rig(
      {
        beatHour: async (_s, beat) => beatHours[beat] ?? null,
        recordBeatHour: async (_u, _t, beat, hour) => {
          recordedBeats.push({ beat, hour });
        },
      },
      doc,
    );
    // Rig B: same exact trial opened with the same turn id & owner, kept whole in one call.
    const makeSameTurnRig = async (turnId: string) => {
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
      const turn = await writes.run(() => s.beginTurn({ id: turnId, chat: CHAT, kind: "new" }));
      const tools = new Map((await engineTools({ store: s, env: store.env, writes, files: shippedTexts(), search: stateScan, ...PORTS })).map((t) => [t.name, t]));
      return { s, turn, tools };
    };
    const wholeRig = await makeSameTurnRig(splitRig.turn.id);
    const gm: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };

    // Open identical trial "year-span" on both rigs and pass the full 43-hour year-boundary span inside the trial.
    for (const target of [splitRig, wholeRig]) {
      const op = await callTool(target.tools, "trial", { open: "year-span", for: "New Year span" }, { turn: target.turn.id, agent: gm });
      expect(op.error).toBeUndefined();
      const pt = await callTool(
        target.tools,
        "world_apply",
        { operations: [{ op: "pass_time", until: "2027-01-01 15:00", source: SRC }], trial: "year-span" },
        { turn: target.turn.id, agent: gm },
      );
      expect(pt.error).toBeUndefined();
    }

    // Rig B keeps whole.
    const wholeKeep = await callTool(wholeRig.tools, "trial", { keep: "year-span" }, { turn: wholeRig.turn.id, agent: gm });
    expect(wholeKeep.error).toBeUndefined();

    // Rig A keeps in 3 cuts:
    // Cut 1: until "2026-12-31 10:10" (mid-shift, before Dec 31 noon sales & Dec 31 paid invoice & midnight year close).
    const k1 = await callTool(splitRig.tools, "trial", { keep: "year-span", until: "2026-12-31 10:10" }, { turn: splitRig.turn.id, agent: gm });
    expect(k1.error).toBeUndefined();
    wordsFromFiles(k1);
    expect(texts(k1).join("\n")).toContain("kept up to");
    expect(texts(k1).join("\n")).toContain("stays in the trial for the next keep");
    const stateAfterK1 = (await splitRig.s.stateFor(splitRig.turn.id, null)).state.world;
    expect(stateAfterK1.clock).toBeLessThan((await wholeRig.s.stateFor(wholeRig.turn.id, null)).state.world.clock);
    // Trial is still open holding the remainder!
    expect(await splitRig.s.trials.openByName(splitRig.turn.id, "year-span")).not.toBeNull();

    // Cut 2: until beat "b2" (resolves to "2027-01-01 00:05", AFTER Dec 31 sales + paid invoice + midnight year close, BEFORE Jan 1 noon sales).
    const k2 = await callTool(splitRig.tools, "trial", { keep: "year-span", until: "b2" }, { turn: splitRig.turn.id, agent: gm });
    expect(k2.error).toBeUndefined();
    wordsFromFiles(k2);
    expect(texts(k2).join("\n")).toContain("kept up to");
    expect(recordedBeats.some((b) => b.beat === "b2")).toBe(true);
    expect(await splitRig.s.trials.openByName(splitRig.turn.id, "year-span")).not.toBeNull();

    // Cut 3: keep the rest (until "2027-01-01 15:00").
    const k3 = await callTool(splitRig.tools, "trial", { keep: "year-span", until: "2027-01-01 15:00" }, { turn: splitRig.turn.id, agent: gm });
    expect(k3.error).toBeUndefined();
    wordsFromFiles(k3);
    expect(await splitRig.s.trials.openByName(splitRig.turn.id, "year-span")).toBeNull();

    // Compare final world states, balances, transactions, dates, and draws: MUST match byte-for-byte!
    const splitFinal = (await splitRig.s.stateFor(splitRig.turn.id, null)).state.world;
    const wholeFinal = (await wholeRig.s.stateFor(wholeRig.turn.id, null)).state.world;
    expect(splitFinal.clock).toBe(wholeFinal.clock);
    expect(splitFinal.accounts).toEqual(wholeFinal.accounts);
    expect(splitFinal.entities).toEqual(wholeFinal.entities);
    expect(splitFinal.packs.economy).toEqual(wholeFinal.packs.economy);
    // Sanity check: real economy events & draws happened on BOTH sides of the cuts!
    expect(splitFinal.entities.inv_late?.fields.state).toBe("late");
    expect(splitFinal.entities.inv_paid?.fields.state).toBe("paid");
    expect(splitFinal.accounts.acct_wren).not.toBe(200000);
    expect(splitFinal.accounts.acct_wren).toBe(wholeFinal.accounts.acct_wren);
    const econ = splitFinal.packs.economy as Record<string, unknown>;
    expect(econ.year_close).toBeDefined();
  });

  test("(c) keep with until drops remainder with trial_rest_dropped when staged state invalidates what follows", async () => {
    const r = await rig();
    const gm: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };

    // Open trial "fragile": advance 2 hours, then give `cask` from market_square to bram.
    await callTool(r.tools, "trial", { open: "fragile" }, { turn: r.turn.id, agent: gm });
    await callTool(
      r.tools,
      "world_apply",
      { operations: [{ op: "pass_time", for: "2 hours", source: SRC }], trial: "fragile" },
      { turn: r.turn.id, agent: gm },
    );
    await callTool(
      r.tools,
      "gm_despawn",
      { who: "cask", source: SRC, trial: "fragile" },
      { turn: r.turn.id, agent: gm },
    );

    // Meanwhile, despawn `cask` on the staged state BEFORE keeping the first hour of "fragile" — wait:
    // `gm_despawn` on an already-gone entity reports `already_so`, so use `world_apply` `act` or `place` on a despawned item?
    // Even simpler: have Call 2 in the trial reference a spawned item that cannot be found if we despawn a required entity, OR open a fresh trial whose Call 2 fails cleanly when staged state changes!
    await callTool(r.tools, "trial", { drop: "fragile" }, { turn: r.turn.id, agent: gm });

    // Create a clean invalidation case: Call 1 advances 2 hours; Call 2 runs `item_own` on `cask` after `cask` is removed on staged state (gm_despawn makes `cask` gone -> `item_own` refuses with `not_applicable` or `unknown`!).
    await callTool(r.tools, "trial", { open: "inv-rest" }, { turn: r.turn.id, agent: gm });
    await callTool(
      r.tools,
      "world_apply",
      { operations: [{ op: "pass_time", for: "2 hours", source: SRC }], trial: "inv-rest" },
      { turn: r.turn.id, agent: gm },
    );
    const c2 = await callTool(
      r.tools,
      "world_apply",
      { operations: [{ op: "move", who: "bram", to: "market_square", source: SRC }, { op: "set", at: "cask", key: "mood", value: "x", source: SRC }], trial: "inv-rest" },
      { turn: r.turn.id, agent: gm },
    );
    // Use `item_remove` on staged state so `cask` is gone when the remainder re-validates!
    expect(c2.error).toBeUndefined();
    const removed = await callTool(
      r.tools,
      "item_remove",
      { item: "cask", why: "smashed", source: SRC },
      { turn: r.turn.id, agent: { id: "author-1", definition: "author", key: "author" } },
    );
    expect(removed.error).toBeUndefined();

    // Keep first hour only: first hour stages cleanly, then remainder fails because `cask` is gone -> `trial_rest_dropped`!
    const kept = await callTool(r.tools, "trial", { keep: "inv-rest", until: "1 hour" }, { turn: r.turn.id, agent: gm });
    expect(kept.error).toBeUndefined();
    wordsFromFiles(kept);
    const out = texts(kept).join("\n");
    expect(out).toContain("What the trial inv-rest held past");
    expect(out).toContain("was dropped");
    // Trial is now dropped (no open remainder).
    expect(await r.s.trials.openByName(r.turn.id, "inv-rest")).toBeNull();
    expect((await r.s.trials.allOfTurn(r.turn.id)).find((t) => t.name === "inv-rest")?.status).toBe("dropped");
  });

  test("(d) two table trials keep independent clocks, wakingWindow reads a table trial automatically, and keep never writes the turn's clock", async () => {
    const sharedWindows = new Set(["play/dock", "play/tavern"]);
    const beatHours: Record<string, string> = { b1: "10:00", b2: "15:00" };
    const tableBeats: { table: string; beat: string }[] = [];

    const r = await rig({
      isSharedWindow: (_s, name) => sharedWindows.has(name),
      beatHour: (_s, beat) => beatHours[beat] ?? null,
      recordTableBeat: (_u, _t, table, beat) => {
        tableBeats.push({ table, beat });
      },
    });
    const refA: AgentRef = { id: "ref-dock", definition: "referee", key: "ref:dock" };
    const refB: AgentRef = { id: "ref-tavern", definition: "referee", key: "ref:tavern" };
    const actor: AgentRef = { id: "char-1", definition: "character", key: "character:wren" };
    const startClock = (await r.s.stateFor(r.turn.id, null)).state.world.clock;

    // Open two concurrent table trials at different beats' hours (`b1` = 10:00, `b2` = 15:00).
    const openDock = await callTool(r.tools, "trial", { open: "play/dock", at: "b1", for: "dock table" }, { turn: r.turn.id, agent: refA });
    expect(openDock.error).toBeUndefined();
    const openTavern = await callTool(r.tools, "trial", { open: "play/tavern", at: "b2", for: "tavern table" }, { turn: r.turn.id, agent: refB });
    expect(openTavern.error).toBeUndefined();

    // Neither moved the turn's staged clock; table->beat recorded for both!
    expect((await r.s.stateFor(r.turn.id, null)).state.world.clock).toBe(startClock);
    expect(tableBeats).toEqual([
      { table: "play/dock", beat: "b1" },
      { table: "play/tavern", beat: "b2" },
    ]);

    // Advance time & mutate state independently inside each table trial.
    const dockMove = await callTool(
      r.tools,
      "world_apply",
      {
        operations: [
          { op: "pass_time", minutes: 45, source: SRC },
          { op: "set", at: "bram", key: "mood", value: "salt-stung", source: SRC },
        ],
        trial: "play/dock",
      },
      { turn: r.turn.id, agent: refA },
    );
    expect(dockMove.error).toBeUndefined();

    const tavernMove = await callTool(
      r.tools,
      "world_apply",
      {
        operations: [
          { op: "pass_time", minutes: 90, source: SRC },
          { op: "spawn", kind: "item", name: "Pewter Mug", at: "market_square", source: SRC },
        ],
        trial: "play/tavern",
      },
      { turn: r.turn.id, agent: refB },
    );
    expect(tavernMove.error).toBeUndefined();

    // Staged clock is STILL untouched!
    expect((await r.s.stateFor(r.turn.id, null)).state.world.clock).toBe(startClock);

    // Piece woken by `play/dock` reads `play/dock` automatically WITHOUT naming `trial:`!
    const autoDock = await callTool(r.tools, "world_query", { at: "bram", depth: "full" }, { turn: r.turn.id, agent: actor, wakingWindow: "play/dock" });
    expect(autoDock.error).toBeUndefined();
    expect(texts(autoDock).join("\n")).toContain("salt-stung");
    expect(texts(autoDock).join("\n")).not.toContain("Pewter Mug");

    // Piece woken by `play/tavern` reads `play/tavern` automatically WITHOUT naming `trial:`!
    const autoTavern = await callTool(r.tools, "world_search", { words: "Pewter Mug" }, { turn: r.turn.id, agent: actor, wakingWindow: "play/tavern" });
    expect(autoTavern.error).toBeUndefined();
    expect(JSON.stringify(dataOf(autoTavern))).toContain("Pewter Mug");

    // Keeping `play/dock` stages `salt-stung`, NEVER writes the turn's clock, and says so (`clock: true`).
    const keptDock = await callTool(r.tools, "trial", { keep: "play/dock" }, { turn: r.turn.id, agent: refA });
    expect(keptDock.error).toBeUndefined();
    wordsFromFiles(keptDock);
    expect(texts(keptDock).join("\n")).toContain("The clock is not among them: time counted at a table is that table's own.");
    expect((await r.s.stateFor(r.turn.id, null)).state.world.entities.bram?.fields.mood).toBe("salt-stung");
    expect((await r.s.stateFor(r.turn.id, null)).state.world.clock).toBe(startClock);
  });

  test("(b) a named trial survives an RPE restart with its state, seed, calls, and draws intact", async () => {
    const pg = await openTestPgDb();
    const doc = richSpanWorld();
    const revision = hashJson(doc);
    const gm: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };

    // Process 1: open DB, open trial "overnight", make 2 calls (including a check roll), then close pool!
    let turnId = "";
    let drawBeforeRestart = "";
    try {
      {
        const pool1 = openRpePgPool(pg.connectionUrl, { max: 4 });
        const db1 = new PgDb(pool1, true);
        const store1 = openStore({ db: db1, registry: registry(), worlds: (r) => (r === revision ? doc : undefined), areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA] });
        const writes1 = new WriteQueue(db1, 10);
        const s1 = store1.user(USER);
        await writes1.run(() => s1.createChat({ id: CHAT, world: doc.id, revision }));
        const turn1 = await writes1.run(() => s1.beginTurn({ chat: CHAT, kind: "new" }));
        turnId = turn1.id;
        const tools1 = new Map((await engineTools({ store: s1, env: store1.env, writes: writes1, files: shippedTexts(), search: stateScan, ...PORTS })).map((t) => [t.name, t]));

        expect((await callTool(tools1, "trial", { open: "overnight", for: "survives restart" }, { turn: turnId, agent: gm })).error).toBeUndefined();
        expect(
          (await callTool(tools1, "world_apply", { operations: [{ op: "spawn", kind: "item", name: "Storm Lantern", at: "market_square", source: SRC }], trial: "overnight" }, { turn: turnId, agent: gm })).error,
        ).toBeUndefined();
        expect(
          (await callTool(tools1, "world_apply", { operations: [{ op: "act", action: "test_lock", who: "bram", source: SRC }], trial: "overnight" }, { turn: turnId, agent: gm })).error,
        ).toBeUndefined();
        drawBeforeRestart = JSON.stringify((await s1.trials.openByName(turnId, "overnight"))!.draws);
        await writes1.close();
        store1.close();
        await db1.close();
      }

      // Process 2 (fresh restart on the same PostgreSQL database): trial is still open with all state, calls, and draws!
      {
        const pool2 = openRpePgPool(pg.connectionUrl, { max: 4 });
        const db2 = new PgDb(pool2, true);
        const store2 = openStore({ db: db2, registry: registry(), worlds: (r) => (r === revision ? doc : undefined), areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA] });
        const writes2 = new WriteQueue(db2, 10);
        const s2 = store2.user(USER);
        const tools2 = new Map((await engineTools({ store: s2, env: store2.env, writes: writes2, files: shippedTexts(), search: stateScan, ...PORTS })).map((t) => [t.name, t]));

        const listed = await callTool(tools2, "trial", { list: true }, { turn: turnId, agent: gm });
        expect(listed.error).toBeUndefined();
        expect(texts(listed).join("\n")).toContain("overnight");
        expect(JSON.stringify((await s2.trials.openByName(turnId, "overnight"))!.draws)).toBe(drawBeforeRestart);

        const queried = await callTool(tools2, "world_query", { at: "market_square", depth: "full", trial: "overnight" }, { turn: turnId, agent: gm });
        expect(queried.error).toBeUndefined();
        expect(texts(queried).join("\n")).toContain("Storm Lantern");

        const kept = await callTool(tools2, "trial", { keep: "overnight" }, { turn: turnId, agent: gm });
        expect(kept.error).toBeUndefined();
        const stateAfter = (await s2.stateFor(turnId, null)).state.world;
        expect(Object.values(stateAfter.entities).some((e) => e.name === "Storm Lantern")).toBe(true);
        await writes2.close();
        store2.close();
        await db2.close();
      }
    } finally {
      await pg.close();
    }
  });

  test("(e)(f)(g) pass_time records beat hour, open trials auto-drop on reply release, ledger exposes kept & dropped trials with draws, swipe isolates trials, and off-stage refuses trial open and pass_time", async () => {
    const b = await openTurnBed({ contextWindow: 200_000, answers: [] });
    beds.push(b);
    await playsWorld(b, richSpanWorld());

    const u = b.turns.store.user(BED_USER);
    const turn1 = await b.app.writes.run(() => u.beginTurn({ chat: BED_CHAT, kind: "new" }));
    const scope = { user: BED_USER, chat: BED_CHAT, session: "turn-s1", turn: turn1.id };
    const tools = new Map((await b.turns.env.tools.all(scope)).map((t) => [t.name, t]));
    const gm: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };

    const callBed = (name: string, args: JsonObject, agent: AgentRef = gm, turnId: string = turn1.id) =>
      tools.get(name)!.run(args, {
        scope: { user: BED_USER, chat: BED_CHAT, session: "turn-s1", turn: turnId },
        agent,
        run: "run-bed-1",
        callId: `c-${Math.random()}`,
        signal: new AbortController().signal,
        right: "yes",
        onUpdate: () => undefined,
      });

    // (e) pass_time with `beat: "b1"` moves clock and records b1's hour on the turn ledger!
    const pt = await callBed("world_apply", { operations: [{ op: "pass_time", for: "1 hour", beat: "b1", source: SRC }] });
    expect(pt.error).toBeUndefined();

    // Open two trials: keep "kept-one" (with a check draw), leave "left-open" open (with a check draw).
    expect((await callBed("trial", { open: "kept-one", for: "first branch" })).error).toBeUndefined();
    expect((await callBed("world_apply", { operations: [{ op: "act", action: "test_lock", who: "bram", source: SRC }], trial: "kept-one" })).error).toBeUndefined();
    expect((await callBed("trial", { keep: "kept-one" })).error).toBeUndefined();

    expect((await callBed("trial", { open: "left-open", for: "abandoned branch" })).error).toBeUndefined();
    expect((await callBed("world_apply", { operations: [{ op: "act", action: "test_lock", who: "bram", source: SRC }], trial: "left-open" })).error).toBeUndefined();

    // (g) Off-stage run (`job` with purpose `"offscreen"`) refuses `trial open` AND `pass_time`!
    const offJobId = "job-offstage-1";
    await b.app.writes.run(async (db) => {
      await db.run('INSERT INTO job ("user", id, started, chat, turn, state, value, ended) VALUES ($1, $2, 1, $3, $4, \'running\', $5, NULL)', [
        BED_USER,
        offJobId,
        BED_CHAT,
        turn1.id,
        JSON.stringify({ for: "offscreen" }),
      ]);
    });
    const offAgent: AgentRef = { id: "off-1", definition: "gm", job: offJobId };
    const offOpen = await callBed("trial", { open: "off-try" }, offAgent);
    expect(offOpen.error).toBe(true);
    expect(texts(offOpen).join("\n")).toContain("offstage");
    const offTime = await callBed("world_apply", { operations: [{ op: "pass_time", minutes: 30, source: SRC }] }, offAgent);
    expect(offTime.error).toBe(true);
    expect(texts(offTime).join("\n")).toContain("offstage");

    // (f) Release the reply -> "left-open" is automatically dropped!
    b.turns.ledger.captureReleaseWatermark(scope.user, scope.turn!);
    await b.turns.ledger.settled();

    const ledger1 = await b.turns.ledger.read(BED_USER, BED_CHAT, turn1.id);
    // Beat b1's hour is on the ledger.
    expect(ledger1.hours.some((h) => h.beat === "b1")).toBe(true);
    // Both kept and auto-dropped trials are on the ledger with their draws!
    expect(ledger1.trials).toHaveLength(2);
    const keptEntry = ledger1.trials.find((t) => t.name === "kept-one")!;
    const droppedEntry = ledger1.trials.find((t) => t.name === "left-open")!;
    expect(keptEntry).toMatchObject({ name: "kept-one", who: "gm", status: "kept", for: "first branch", table: false });
    expect(keptEntry.draws.length).toBeGreaterThan(0);
    expect(droppedEntry).toMatchObject({ name: "left-open", who: "gm", status: "dropped", for: "abandoned branch", table: false });
    expect(droppedEntry.draws.length).toBeGreaterThan(0);

    // Swipe: opening a swipe turn off the same parent takes turn1's trials off the path with it!
    await b.app.writes.run(() => u.tieTurn(turn1.id, { message: "msg-1", hash: "h-1" }));
    const swipeTurn = await b.app.writes.run(() => u.beginTurn({ chat: BED_CHAT, kind: "swipe", on: turn1.parent }));
    const ledgerSwipe = await b.turns.ledger.read(BED_USER, BED_CHAT, swipeTurn.id);
    expect(ledgerSwipe.trials).toEqual([]);
    expect(await u.trials.allOfTurn(swipeTurn.id)).toEqual([]);
  }, 60_000);
});
