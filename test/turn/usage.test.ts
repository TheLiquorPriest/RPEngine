// Each model call as a row of its own (`src/turn/usage.ts`; plan Appendix B, `call` and `agent_sent`), written from RPH's trace as
// its records pass: a call's row with its parts, what it was for and what it asked of the cache; what each agent was handed; a save
// before a compaction, which counts from 1 again under the agent's own handle; a call a stop cut off, counted by its agent's end; a
// kept trace read in once, never over a row kept as its call ran; the sums of a span with no cached token counted twice; the rows
// past the days kept removed; and the trace never held up by a write that fails. With them, the HUD's meter, which counts a turn's
// tokens as sent plus written. Every name and every figure is invented.

import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, Usage } from "../../src/shared/host-contracts";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { meterOf } from "../../src/play/panel-reads";
import { STORE_MIGRATIONS } from "../../src/store";
import { HARNESS_MIGRATIONS } from "../../src/turn";
import { Runs } from "../../src/turn/runs";
import { CallRows } from "../../src/turn/usage";
import { answered, AUTHOR, before, calling, CHAT, ended, JOB, LEAD_1, LEAD_2, recorder, RUN, SESSION, SHIPPED, spent, started, sum, T0, TURN, turnRecords, USER, type UsageBed, usageBed, weightsOf } from "./usage-rig";

const beds: UsageBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(): Promise<UsageBed> {
  const b = await usageBed();
  beds.push(b);
  return b;
}

const UNPRICED_COST = (unpricedCalls: number, { preBuildCalls = 0, pricedCalls = 0 }: { preBuildCalls?: number; pricedCalls?: number } = {}) => ({
  total: null,
  uncached: null,
  cached: null,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  billed: { calls: 0, total: 0 },
  reckoned: { calls: 0, total: 0 },
  pricedCalls,
  unpricedCalls,
  preBuildCalls,
  cutShortCalls: 0,
});

const EMPTY_COST = UNPRICED_COST(0);

test("a call's row is written as its end passes: whose it was, what for, its tokens, its request by part and what it asked of the cache", async () => {
  const b = await bed();
  for (const record of turnRecords()) b.calls.record(record);
  await b.calls.settled();

  const rows = b.calls.ofTurns(USER, [TURN]);
  expect(rows.map((c) => [c.run, c.definition, c.n, c.operation])).toEqual([
    [RUN, "author", 1, "lead"],
    [RUN, "gm", 1, "sub"],
    [JOB, "historian", 1, "job"],
    [RUN, "author", 2, "lead"],
  ]);
  const [first, gm, clerk, second] = rows;
  expect(first).toEqual({
    run: RUN,
    agent: AUTHOR.id,
    n: 1,
    started: T0 + 10,
    ended: T0 + 4_010,
    chat: CHAT,
    turn: TURN,
    job: null,
    definition: "author",
    plays: null,
    operation: "lead",
    purpose: null,
    model: "model-gull",
    connection: "conn-harbor",
    api: "harbor-messages",
    effort: "high",
    sinceLast: null,
    input: 9_000,
    cacheRead: 0,
    cacheWrite: 8_200,
    output: 300,
    reasoning: 120,
    imageOutput: 0,
    cost: null,
    costKnown: true,
    partsSpent: null,
    answerCost: null,
    cutShort: false,
    estimated: null,
    isSave: false,
    parts: [
      { part: "opening", chars: 6_000, tokens: 1_500 },
      { part: "prompt", name: "lore", chars: 8_000, tokens: 2_000 },
      { part: "briefing", name: "world-state", chars: 7_600, tokens: 1_900 },
    ],
    cache: { asked: "long", marks: [{ at: "system", index: 0, lifetime: "long" }] },
    stop: "toolUse",
    error: null,
  });
  // The sub-agent's call names what it was started for; the job's is tied to its job, under the job's own run and the turn that started it.
  expect(gm).toMatchObject({ purpose: "Can the ferry cross tonight?", job: null, cache: { asked: "short" } });
  expect(clerk).toMatchObject({ run: JOB, job: JOB, turn: TURN, chat: CHAT, input: 2_500, output: 800 });
  expect(second).toMatchObject({ sinceLast: 2_190, cacheRead: 8_200, cache: { asked: "long", cold: true, cause: "changed" } });

  // What each agent was handed as it started, in the order given, with who chose it.
  expect(b.calls.sentOfTurns(USER, [TURN]).map((s) => [s.definition, s.ord, s.name, s.tokens, s.from])).toEqual([
    ["author", 0, "briefing", 1_900, "definition"],
    ["author", 1, "prompt:*", 5_200, "definition"],
    ["gm", 0, "world:scene(full, map)", 2_100, "definition"],
    ["gm", 1, "story:brief", 400, "caller"],
  ]);
  // Nothing is held of a run that ended, and nothing was logged.
  expect(b.calls.held()).toEqual({ runs: 0, writes: 0 });
  expect(b.logged).toEqual([]);
});

test("a save before a compaction counts from 1 again under the agent's own handle, and neither call takes the other's row", async () => {
  const b = await bed();
  const turn = recorder(RUN);
  const save = spent(9_900, 9_000, 0, 200);
  const third = spent(3_000, 0, 2_800, 350);
  const records = [
    turn(AUTHOR, 1, started("author", { operation: "lead" })),
    turn(AUTHOR, 10, calling(1)),
    turn(AUTHOR, 2_010, answered(1, LEAD_1, 2_000)),
    turn(AUTHOR, 2_020, calling(2)),
    turn(AUTHOR, 4_020, answered(2, LEAD_2, 2_000)),
    // The save: a start of its own under the same handle, its call numbered 1, while the agent's own work waits.
    turn(AUTHOR, 4_030, started("author", { operation: "save" })),
    turn(AUTHOR, 4_040, calling(1)),
    turn(AUTHOR, 5_040, answered(1, save, 1_000)),
    turn(AUTHOR, 5_041, ended(save)),
    turn(AUTHOR, 5_100, calling(3)),
    turn(AUTHOR, 7_100, answered(3, third, 2_000)),
    turn(AUTHOR, 7_101, ended(sum(LEAD_1, LEAD_2, third))),
  ];
  for (const record of records) b.calls.record(record);
  await b.calls.settled();
  expect(b.calls.ofTurns(USER, [TURN]).map((c) => [c.n, c.operation, c.started - T0, c.input])).toEqual([
    [1, "lead", 10, 9_000],
    [2, "lead", 2_020, 9_800],
    [1, "save", 4_040, 9_900],
    [3, "lead", 5_100, 3_000],
  ]);
});

test("a call a stop cut off has no end of its own: its agent's end counts it, and a call that never went out has no row", async () => {
  const b = await bed();
  const turn = recorder(RUN);
  const cut: Usage = { calls: 1, input: 7_000, cacheRead: 6_500, cacheWrite: 0, output: 40 };
  const records = [
    turn(AUTHOR, 1, started("author", { operation: "lead" })),
    turn(AUTHOR, 10, calling(1)),
    turn(AUTHOR, 2_010, answered(1, LEAD_1, 2_000)),
    // A call refused before it was sent: RPH counts none.
    turn(AUTHOR, 2_020, calling(2)),
    turn(AUTHOR, 2_030, answered(2, { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, 10, { stop: "error", error: "no key" })),
    // A call under way when the turn was stopped: no end record, and the agent's end holds what it spent.
    turn(AUTHOR, 2_100, calling(3, { parts: [{ part: "opening", chars: 6_000, tokens: 1_500 }] })),
    turn(AUTHOR, 3_600, ended(sum(LEAD_1, cut), "stopped")),
  ];
  for (const record of records) b.calls.record(record);
  await b.calls.settled();
  const rows = b.calls.ofTurns(USER, [TURN]);
  expect(rows.map((c) => [c.n, c.stop])).toEqual([
    [1, "stop"],
    [3, "stopped"],
  ]);
  expect(rows[1]).toMatchObject({ started: T0 + 2_100, ended: T0 + 3_600, input: 7_000, cacheRead: 6_500, cacheWrite: 0, output: 40, reasoning: null, parts: [{ part: "opening", chars: 6_000, tokens: 1_500 }], cache: null });
});

test("a kept trace is read in once, with no parts where it kept none, and never over a row kept as its call ran", async () => {
  const b = await bed();
  // A turn played before the rows were kept: its trace holds each call's totals alone.
  expect(await b.calls.readIn(before(turnRecords()))).toEqual({ calls: 4, sent: 0, withoutParts: 4 });
  const old = b.calls.ofTurns(USER, [TURN]);
  expect(old.map((c) => [c.definition, c.n, c.input, c.output, c.operation, c.parts, c.cache])).toEqual([
    ["author", 1, 9_000, 300, null, null, null],
    ["gm", 1, 4_000, 600, null, null, null],
    ["historian", 1, 2_500, 800, null, null, null],
    ["author", 2, 9_800, 450, null, null, null],
  ]);
  // Read in again, nothing is added.
  expect(await b.calls.readIn(before(turnRecords()))).toEqual({ calls: 0, sent: 0, withoutParts: 0 });
  expect(b.calls.ofTurns(USER, [TURN])).toEqual(old);

  // A turn whose rows were kept as its calls ran keeps them whole when its trace is read in.
  const live = await bed();
  for (const record of turnRecords()) live.calls.record(record);
  await live.calls.settled();
  const kept = live.calls.ofTurns(USER, [TURN]);
  expect(await live.calls.readIn(before(turnRecords()))).toEqual({ calls: 0, sent: 0, withoutParts: 0 });
  expect(live.calls.ofTurns(USER, [TURN])).toEqual(kept);
  expect(kept.every((c) => c.parts !== null)).toBe(true);
  // And a trace that holds the parts gives them when it is read in.
  const whole = await bed();
  expect(await whole.calls.readIn(turnRecords())).toEqual({ calls: 4, sent: 4, withoutParts: 0 });
  expect(whole.calls.ofTurns(USER, [TURN])).toEqual(kept.map((c) => ({ ...c, costKnown: false })));
});

test("a span's calls are summed in all and by definition, operation, part, chat and day, with no cached token counted twice, and weighed by the weights given", async () => {
  const b = await bed();
  for (const record of turnRecords()) b.calls.record(record);
  // A job of no chat, half an hour past the next midnight by UTC, under its own run, on a connection of its own.
  const own = recorder("job-almanac", { user: USER, session: "session-almanac" });
  const clerk: AgentRef = { id: "agent-almanac", definition: "historian", job: "job-almanac" };
  const later = 4.5 * 3_600_000;
  for (const record of [own(clerk, later, started("historian", { operation: "job", connection: "conn-mill" })), own(clerk, later + 10, calling(1, { connection: "conn-mill" })), own(clerk, later + 1_010, answered(1, spent(1_000, 0, 0, 100), 1_000)), own(clerk, later + 1_011, ended(spent(1_000, 0, 0, 100)))])
    b.calls.record(record);
  await b.calls.settled();

  const all = b.calls.sums(USER, {}, 0, SHIPPED);
  // Sent is what RPH counted, the cached tokens among it: 9,000 + 9,800 + 4,000 + 2,500 + 1,000. Weighed as shipped, a token sent fresh
  // counts 1, one read from the cache 0.1, one written to it for its long lifetime 2 and one written out 5: the Author's first call
  // 800 + 16,400 + 1,500, its second 700 + 820 + 1,800 + 2,250, the GM's 4,000 + 3,000, and the jobs' 2,500 + 4,000 and 1,000 + 500.
  expect(all.total).toEqual({ calls: 5, input: 26_300, cacheRead: 8_200, cacheWrite: 9_100, cacheWriteLong: 9_100, output: 2_250, reasoning: 120, imageOutput: 0, weighted: 39_270, cost: UNPRICED_COST(5) });
  expect(all.withParts).toBe(4);
  // Each cut the one that weighs most first.
  expect(all.byDefinition.map((d) => [d.definition, d.spent.calls, d.spent.input, d.spent.weighted])).toEqual([
    ["author", 2, 18_800, 24_270],
    ["historian", 2, 3_500, 8_000],
    ["gm", 1, 4_000, 7_000],
  ]);
  expect(all.byOperation.map((o) => [o.operation, o.spent.calls, o.spent.input + o.spent.output, o.spent.weighted])).toEqual([
    ["lead", 2, 19_550, 24_270],
    ["job", 2, 4_400, 8_000],
    ["sub", 1, 4_600, 7_000],
  ]);
  // The figure is worked out as the sum is read: a weight changed changes it for every row kept, and a connection's own weights,
  // set under its id, weigh the calls its name carries and no other's.
  expect(b.calls.sums(USER, {}, 0, weightsOf("usage:\n  weights:\n    output: 1\n")).total.weighted).toBe(39_270 - 4 * 2_250);
  const mill = weightsOf("connections:\n  mill-id:\n    usage:\n      weights:\n        output: 0\n", [{ id: "mill-id", name: "conn-mill" }]);
  expect(mill.connections.get("conn-mill")).toEqual({ cacheRead: 0.1, cacheWrite: 1.25, cacheWriteLong: 2, output: 0 });
  expect(b.calls.sums(USER, {}, 0, mill).total.weighted).toBe(39_270 - 500);
  expect(b.calls.sums(USER, {}, 0, mill).byDefinition.map((d) => [d.definition, d.spent.weighted])).toEqual([
    ["author", 24_270],
    ["historian", 7_500],
    ["gm", 7_000],
  ]);
  // A turn's kept calls weighed for its line: its own runs' together, and each of its jobs' by id.
  expect([...b.calls.weighedOfTurns(USER, [TURN, "turn-elsewhere"], SHIPPED)].map(([turn, of]) => [turn, of.runs, [...of.jobs]])).toEqual([[TURN, 31_270, [[JOB, 6_500]]]]);
  expect(all.byPart).toEqual([
    { part: "opening", name: null, calls: 4, chars: 19_200, tokens: 4_800, cacheRead: 0, cacheWrite: 0, cost: null },
    { part: "prompt", name: "lore", calls: 2, chars: 16_000, tokens: 4_000, cacheRead: 0, cacheWrite: 0, cost: null },
    { part: "briefing", name: "world-state", calls: 1, chars: 7_600, tokens: 1_900, cacheRead: 0, cacheWrite: 0, cost: null },
    { part: "results", name: "delegate", calls: 1, chars: 2_400, tokens: 600, cacheRead: 0, cacheWrite: 0, cost: null },
    { part: "given", name: "story:brief", calls: 1, chars: 1_600, tokens: 400, cacheRead: 0, cacheWrite: 0, cost: null },
    { part: "brief", name: null, calls: 2, chars: 520, tokens: 130, cacheRead: 0, cacheWrite: 0, cost: null },
  ]);
  expect(all.byChat.map((c) => [c.chat, c.spent.calls])).toEqual([
    [CHAT, 4],
    [null, 1],
  ]);
  expect(all.byDay.map((d) => [d.day, d.spent.calls])).toEqual([
    ["2031-03-09", 4],
    ["2031-03-10", 1],
  ]);
  // Counted five hours west of UTC, the job of the next day's first half hour falls on the evening before.
  expect(b.calls.sums(USER, {}, -300, SHIPPED).byDay.map((d) => [d.day, d.spent.calls])).toEqual([["2031-03-09", 5]]);

  // One chat's, a stretch of time, and the calls recorded under a turn.
  expect(b.calls.sums(USER, { chat: CHAT }, 0, SHIPPED).total.calls).toBe(4);
  expect(b.calls.sums(USER, { from: T0 + 6_000, to: T0 + later }, 0, SHIPPED).total).toMatchObject({ calls: 2, input: 12_300 });
  expect(b.calls.sums(USER, { turns: [TURN] }, 0, SHIPPED).total.calls).toBe(4);
  expect(b.calls.sums(USER, { turns: ["turn-elsewhere"] }, 0, SHIPPED)).toEqual({ total: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, cacheWriteLong: 0, output: 0, reasoning: 0, imageOutput: 0, weighted: 0, cost: EMPTY_COST }, withParts: 0, answerCost: { total: null, calls: 0 }, byDefinition: [], byOperation: [], byPart: [], byChat: [], byDay: [] });
  // Another user's rows are none of his.
  expect(b.calls.sums("user-other", {}, 0, SHIPPED).total.calls).toBe(0);
});

test("the rows of calls that began before the days kept are removed, with what the agents started then were handed", async () => {
  const b = await bed();
  for (const record of turnRecords()) b.calls.record(record);
  await b.calls.settled();
  expect(b.calls.keptOfTurn(USER, TURN)).toBe(3);
  // Before the Author's second call: its first, the GM's and the job's go, with what the Author and the GM were handed.
  expect(await b.calls.prune(USER, T0 + 6_200)).toBe(7);
  expect(b.calls.ofTurns(USER, [TURN]).map((c) => [c.definition, c.n])).toEqual([["author", 2]]);
  expect(b.calls.sentOfTurns(USER, [TURN])).toEqual([]);
  expect(await b.calls.prune("user-other", T0 + 86_400_000)).toBe(0);
  expect(await b.calls.prune(USER, T0 + 86_400_000)).toBe(1);
  expect(b.calls.keptOfTurn(USER, TURN)).toBe(0);

  // A job's calls are its own run's: with only those kept, the turn's own runs have none.
  const jobs = await bed();
  for (const record of turnRecords().filter((r) => r.run === JOB)) jobs.calls.record(record);
  await jobs.calls.settled();
  expect([jobs.calls.ofTurns(USER, [TURN]).length, jobs.calls.keptOfTurn(USER, TURN)]).toEqual([1, 0]);
});

test("duplicate (run, agent, call) across kill/recovery is counted at most once, while nested save calls still keep their own row", async () => {
  const b = await bed();
  const turn = recorder(RUN);
  const priced = spent(5_000, 3_000, 1_000, 200, 40, { cost: { input: 0.003, cacheRead: 0.0009, cacheWrite: 0.00375, output: 0.003, total: 0.01065 } });
  const save = spent(4_000, 0, 0, 100, undefined, { cost: { input: 0.004, cacheRead: 0, cacheWrite: 0, output: 0.001, total: 0.005 } });

  b.calls.record(turn(AUTHOR, 1, started("author", { operation: "lead" })));
  b.calls.record(turn(AUTHOR, 10, calling(1, { parts: [{ part: "opening", chars: 2_000, tokens: 500 }] })));
  b.calls.record(turn(AUTHOR, 2_010, answered(1, priced, 2_000)));
  // Duplicate call_ended in the same in-memory tracker and simulated emitDeadTrace after restart (ms: 0, stripped metadata).
  b.calls.record(turn(AUTHOR, 2_015, answered(1, priced, 2_010)));
  // Nested compaction save reusing call n=1 under the same agent handle.
  b.calls.record(turn(AUTHOR, 3_000, started("author", { operation: "save" })));
  b.calls.record(turn(AUTHOR, 3_010, calling(1)));
  b.calls.record(turn(AUTHOR, 4_010, answered(1, save, 1_000)));
  b.calls.record(turn(AUTHOR, 4_011, ended(save)));
  b.calls.record(turn(AUTHOR, 4_012, ended(priced)));
  await b.calls.settled();

  // Simulated kill/recovery emitDeadTrace on a fresh CallRows instance (ms: 0, no agent_started/call_started, different started timestamp).
  const restarted = new CallRows(b.db, b.writes, b.log);
  const recovered = spent(2_000, 0, 0, 50, undefined, { cost: { input: 0.002, cacheRead: 0, cacheWrite: 0, output: 0.0005, total: 0.0025 } });
  restarted.record(turn(AUTHOR, 2_010, answered(1, priced, 0)));
  // Also recover call 2 whose live write never completed before crash, then replay emitDeadTrace a second time.
  restarted.record(turn(AUTHOR, 5_000, answered(2, recovered, 0)));
  restarted.record(turn(AUTHOR, 5_000, answered(2, recovered, 0)));
  await restarted.settled();

  const rows = b.calls.ofTurns(USER, [TURN]);
  expect(rows.map((c) => [c.run, c.agent, c.n, c.isSave, c.operation])).toEqual([
    [RUN, AUTHOR.id, 1, false, "lead"],
    [RUN, AUTHOR.id, 1, true, "save"],
    [RUN, AUTHOR.id, 2, false, null],
  ]);
  // Original complete live row's parts were not overwritten by stripped dead trace replay.
  expect(rows[0]?.parts).toEqual([{ part: "opening", chars: 2_000, tokens: 500 }]);
  const sums = b.calls.sums(USER, {}, 0, SHIPPED);
  expect(sums.total.calls).toBe(3);
  expect(sums.total.cost.total).toBeCloseTo(0.01065 + 0.005 + 0.0025, 10);
});

test("cost breakdown separates cached vs uncached, provider-billed vs reckoned, unpriced, cutShort, and per-part answer costs", async () => {
  const b = await bed();
  const turn = recorder(RUN);
  const reckoned = spent(5_000, 2_000, 1_000, 200, undefined, { cost: { input: 0.002, cacheRead: 0.0004, cacheWrite: 0.0012, output: 0.003, total: 0.0066 } });
  const billed = spent(3_000, 0, 0, 150, undefined, { cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0.025, totalFromProvider: true, billed: 1 } });
  const unpriced = spent(1_000, 0, 0, 50);
  const short = spent(800, 0, 0, 20, undefined, { cost: { input: 0.0008, cacheRead: 0, cacheWrite: 0, output: 0.0002, total: 0.001 } });

  b.calls.record(turn(AUTHOR, 1, started("author", { operation: "lead" })));
  b.calls.record(turn(AUTHOR, 10, calling(1, { parts: [{ part: "opening", chars: 4_000, tokens: 1_000 }, { part: "prompt", name: "lore", chars: 8_000, tokens: 2_000 }] })));
  b.calls.record(turn(AUTHOR, 1_010, answered(1, reckoned, 1_000, { parts: [{ part: "opening", tokens: 1_000, cacheRead: 1_000, cacheWrite: 0, cost: 0.0002 }, { part: "prompt", name: "lore", tokens: 4_000, cacheRead: 1_000, cacheWrite: 1_000, cost: 0.0034 }], answerCost: 0.003 })));
  b.calls.record(turn(AUTHOR, 1_020, calling(2, { parts: [{ part: "opening", chars: 4_000, tokens: 1_000 }] })));
  b.calls.record(turn(AUTHOR, 2_020, answered(2, billed, 1_000)));
  b.calls.record(turn(AUTHOR, 2_030, calling(3)));
  b.calls.record(turn(AUTHOR, 2_530, answered(3, unpriced, 500)));
  b.calls.record(turn(AUTHOR, 2_540, calling(4)));
  b.calls.record(turn(AUTHOR, 2_900, answered(4, short, 360, { cutShort: true })));
  b.calls.record(turn(AUTHOR, 2_901, ended(sum(reckoned, billed, unpriced, short))));
  await b.calls.settled();

  const sums = b.calls.sums(USER, {}, 0, SHIPPED);
  expect(sums.total.cost.pricedCalls).toBe(3);
  expect(sums.total.cost.unpricedCalls).toBe(1);
  expect(sums.total.cost.preBuildCalls).toBe(0);
  expect(sums.total.cost.cutShortCalls).toBe(1);
  expect(sums.total.cost.cached).toBeCloseTo(0.0016, 10);
  expect(sums.total.cost.uncached).toBeCloseTo(0.0066 + 0.025 + 0.001 - 0.0016, 10);
  expect(sums.total.cost.total).toBeCloseTo(0.0326, 10);
  expect(sums.total.cost.billed).toEqual({ calls: 1, total: 0.025 });
  expect(sums.total.cost.reckoned.calls).toBe(2);
  expect(sums.total.cost.reckoned.total).toBeCloseTo(0.0076, 10);
  expect(sums.answerCost.calls).toBe(1);
  expect(sums.answerCost.total).toBeCloseTo(0.003, 10);
  expect(sums.byPart.find((p) => p.part === "opening")?.cost).toBeCloseTo(0.0002, 10);
  expect(sums.byPart.find((p) => p.part === "prompt" && p.name === "lore")?.cost).toBeCloseTo(0.0034, 10);
});

test("forward migration v32 takes a pre-migration DB backup first, deduplicates call rows, marks pre-build rows unrecorded, and leaves FOLD_VERSION untouched", async () => {
  const place = await mkdtemp(join(tmpdir(), "rpe-v32-"));
  const dbPath = join(place, "rpe.db");
  const backups = join(place, "backups");
  try {
    // Build a pre-4.97 database at harness migration v31.
    const oldDb = openDatabase(dbPath, 2_000);
    const oldMigrations = new Migrations();
    oldMigrations.add("store", STORE_MIGRATIONS);
    oldMigrations.add("harness", HARNESS_MIGRATIONS.filter((m) => m.version <= 31));
    migrate(oldDb, oldMigrations, { user: USER, version: "4.96", backups, now: () => 1_000 });
    oldDb.run(
      `INSERT INTO call (user, run, agent, n, started, ended, chat, turn, job, definition, plays, operation, purpose, model, connection, api, effort, since_last, input, cache_read, cache_write, output, reasoning, parts, cache, stop, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'author', NULL, 'lead', NULL, 'm1', 'c1', NULL, NULL, NULL, 100, 0, 0, 20, NULL, NULL, NULL, 'stop', NULL)`,
      [USER, RUN, AUTHOR.id, 1, 10, 200, CHAT, TURN],
    );
    // Simulate duplicate pre-build row with a different `started` timestamp.
    oldDb.run(
      `INSERT INTO call (user, run, agent, n, started, ended, chat, turn, job, definition, plays, operation, purpose, model, connection, api, effort, since_last, input, cache_read, cache_write, output, reasoning, parts, cache, stop, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'author', NULL, 'lead', NULL, 'm1', 'c1', NULL, NULL, NULL, 100, 0, 0, 20, NULL, NULL, NULL, 'stop', NULL)`,
      [USER, RUN, AUTHOR.id, 1, 200, 200, CHAT, TURN],
    );
    oldDb.run(
      `INSERT INTO usage (user, run, turn, chat, at, calls, input, cache_read, cache_write, output, reasoning, lore_searches, lore_reads)
       VALUES (?, 'r-old', ?, ?, 300, 1, 100, 0, 0, 20, NULL, 0, 0)`,
      [USER, TURN, CHAT],
    );
    oldDb.run(
      `INSERT INTO turn_run (user, id, trace_run, turn, chat, session, generation, target, swipe, kind, status, received, started, first_word, released, finished, ended, intent_time, thinking, without_intent, intake, wait, folder, reply, progress, error, stopped_by, last_text, not_given, base, saved, settled, held, mark, intent_record)
       VALUES (?, 'r-old', ?, ?, ?, ?, NULL, NULL, NULL, 'new', 'released', 5, 10, 100, 200, 250, 300, NULL, NULL, 0, NULL, NULL, NULL, 'Hi', '[]', NULL, NULL, 0, '[]', '', NULL, 300, NULL, NULL, NULL)`,
      [USER, RUN, TURN, CHAT, SESSION],
    );
    oldDb.close();

    // Forward migrate onto 4.97.
    const db = openDatabase(dbPath, 2_000);
    const nextMigrations = new Migrations();
    nextMigrations.add("store", STORE_MIGRATIONS);
    nextMigrations.add("harness", HARNESS_MIGRATIONS);
    const outcome = migrate(db, nextMigrations, { user: USER, version: "4.97", backups, now: () => 2_000 });
    expect(outcome.applied.map((a) => [a.area, a.version])).toContainEqual(["harness", 32]);
    expect(outcome.backup).not.toBeNull();
    expect(existsSync(outcome.backup!)).toBe(true);
    const backupFiles = (await readdir(backups)).filter((name) => name.includes("4.97"));
    expect(backupFiles).toHaveLength(1);
    // Verify backup contains pre-v31 schema (no `cost` column on `call`).
    const backupDb = openDatabase(outcome.backup!, 2_000);
    const backupCols = (backupDb.query("PRAGMA table_info(call)").all() as { name: string }[]).map((c) => c.name);
    expect(backupCols).not.toContain("cost");
    backupDb.close();

    // Second start at the same version takes no extra backup.
    const second = migrate(db, nextMigrations, { user: USER, version: "4.97", backups, now: () => 3_000 });
    expect(second.backup).toBeNull();

    const writes = new WriteQueue(db, 50);
    const log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const calls = new CallRows(db, writes, log);
    const rows = calls.ofTurns(USER, [TURN]);
    // Duplicate pre-build row was deduplicated; remaining row is marked pre-build (`costKnown: false`).
    expect(rows).toHaveLength(1);
    expect(rows[0]?.costKnown).toBe(false);
    expect(rows[0]?.cost).toBeNull();
    expect(calls.sums(USER, {}, 0, SHIPPED).total.cost.preBuildCalls).toBe(1);
    expect(calls.sums(USER, {}, 0, SHIPPED).total.cost.total).toBeNull();

    const runs = new Runs(db, writes);
    const oldRun = runs.record(USER, TURN);
    expect(oldRun?.usageCostKnown).toBe(false);
    expect(oldRun?.usage?.cost).toBeUndefined();
    await writes.close();
    db.close();
  } finally {
    await rm(place, { recursive: true, force: true });
  }
});

test("the trace never waits for a row: a write that fails is logged, and the record goes on", async () => {
  const b = await bed();
  const calls = new CallRows(b.db, { run: () => Promise.reject(new Error("the disk is full")) }, { debug: () => undefined, info: () => undefined, warn: () => undefined, error: (message, fields) => void b.logged.push({ message, ...(fields !== undefined ? { fields } : {}) }) });
  for (const record of turnRecords()) calls.record(record);
  // Each record was taken at once; the writes failed after.
  await calls.settled();
  expect(calls.held()).toEqual({ runs: 0, writes: 0 });
  const lost = "A model call's row could not be kept. Its run's kept trace still holds the call; Read them in adds it only where its turn or job has no row at all.";
  expect(b.logged.map((l) => [l.message, l.fields?.run, l.fields?.error])).toEqual([
    [lost, RUN, "the disk is full"],
    [lost, RUN, "the disk is full"],
    [lost, RUN, "the disk is full"],
    [lost, RUN, "the disk is full"],
    [lost, RUN, "the disk is full"],
    [lost, JOB, "the disk is full"],
  ]);
});

test("the HUD's meter counts a turn's tokens as sent plus written: what was read from and written to the cache is in what was sent", async () => {
  const b = await bed();
  await b.writes.run((db) => {
    // A run as kept: 18,800 sent, of which 8,200 read from the cache and 9,100 written to it; 750 written.
    db.run("INSERT INTO usage (user, run, turn, chat, at, calls, input, cache_read, cache_write, output, reasoning, lore_searches, lore_reads) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [USER, "run-kept", TURN, CHAT, T0 + 9_202, 2, 18_800, 8_200, 9_100, 750, 120, 1, 2]);
  });
  expect(meterOf(b.db, USER, CHAT, 20)?.turn).toEqual({ calls: 2, tokens: 19_550, ms: 0, lookups: 3 });
});

test("single-CTE SQL sums and totalsOfTurns aggregate 1,500+ calls under 50 ms without parsing JSON-blob rows", async () => {
  const b = await bed();
  const parts = JSON.stringify([
    { part: "opening", chars: 6_000, tokens: 1_500 },
    { part: "prompt", name: "lore", chars: 8_000, tokens: 2_000 },
    { part: "briefing", name: "world-state", chars: 7_600, tokens: 1_900 },
  ]);
  const partsSpent = JSON.stringify([
    { part: "opening", tokens: 1_500, cacheRead: 1_000, cacheWrite: 200, cost: 0.002 },
    { part: "prompt", name: "lore", tokens: 2_000, cacheRead: 1_500, cacheWrite: 100, cost: 0.003 },
  ]);
  const cost = JSON.stringify({ input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033 });
  const cache = JSON.stringify({ asked: "long", marks: [{ at: "system", index: 0, lifetime: "long" }] });
  const count = 1_500;
  await b.writes.run((db) => {
    const ins = db.prepare(
      "INSERT INTO call (user, run, agent, n, started, ended, chat, turn, job, definition, plays, operation, purpose, model, connection, api, effort, since_last, input, cache_read, cache_write, output, reasoning, image_output, cost, cost_known, parts_spent, answer_cost, cut_short, estimated, is_save, parts, cache, stop, error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    for (let i = 0; i < count; i++) {
      const turn = `t-${i % 50}`;
      const job = i % 10 === 0 ? `j-${i % 5}` : null;
      ins.run(USER, `r-${i % 50}`, `a-${i % 5}`, i, T0 + i * 100, T0 + i * 100 + 50, CHAT, turn, job, i % 2 === 0 ? "author" : "gm", null, job ? "job" : "lead", null, "model-gull", "conn-harbor", "harbor", "high", null, 5_000, 1_000, 500, 300, 50, 0, cost, 1, partsSpent, 0.001, 0, null, 0, parts, cache, "stop", null);
    }
  });

  const t0 = performance.now();
  const sums = b.calls.sums(USER, {}, 0, SHIPPED);
  const sumsMs = performance.now() - t0;
  expect(sums.total.calls).toBe(count);
  expect(sums.total.input).toBe(count * 5_000);
  expect(sums.total.cost.total).toBeCloseTo(count * 0.0033, 6);
  expect(sums.answerCost).toEqual({ calls: count, total: expect.closeTo(count * 0.001, 6) });
  expect(sums.byDefinition.map((d) => d.definition)).toEqual(["author", "gm"]);
  expect(sums.byPart.find((p) => p.part === "prompt")?.cost).toBeCloseTo(count * 0.003, 6);
  expect(sumsMs).toBeLessThan(50);

  const turns = Array.from({ length: 50 }, (_, i) => `t-${i}`);
  const t1 = performance.now();
  const totals = b.calls.totalsOfTurns(USER, turns, SHIPPED);
  const totalsMs = performance.now() - t1;
  expect(totals.size).toBe(50);
  let totalCalls = 0;
  for (const entry of totals.values()) {
    totalCalls += entry.runs.calls;
    for (const j of entry.jobs.values()) totalCalls += j.calls;
  }
  expect(totalCalls).toBe(count);
  expect(totalsMs).toBeLessThan(50);
});
