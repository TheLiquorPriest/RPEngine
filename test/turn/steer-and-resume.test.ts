// In-flight turn steer (`POST /api/v1/chats/:chat/turns/:turn/say`) and Resume-With-Steer
// (`POST /api/v1/chats/:chat/turns/:turn/go-on` with optional `say`):
// 1. Owner controls require the original selection, even at an older route.
// 2. `/turns/:turn/go-on` with `{ say }` queues steer words to `@<lead>` before starting the resumed generation
//    (`wake: false, urgent: halted.parked === true`), and falls back to `live.say` on start when non-standing.
// Every name and word here is invented.

import { afterEach, expect, test } from "bun:test";
import { digest, EvidenceError } from "../../src/turn/evidence/scope";
import { gate } from "rp-harness/testing/rig";
import { steerOps } from "../../src/turn/steer";
import type { LaneCalls, SteerCall, SteerChoice, SteerIntent, SteerSource } from "../../src/turn/steer-binding";
import type { CommandReceipt, Control, JobView, LiveCommand, OwnerCommand, OwnerScope, Ref, RunView, TrustedRunScope, Harness, ResumableTurn, ResumeOptions } from "rp-harness/contract";
import type { GoOnReply } from "../../src/shared/api";
import type { ResumeSeam } from "../../src/turn/resume";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const FAILS = { pieces: [], end: { error: "UPSTREAM-WORDS The relay closed the stream." } };
const NO_RETRIES = "calls:\n  retries: 0\n";

// The mounted routes get real page authentication and the existing turn bed.
// Only the independent projection, authority and public H writer are fixtures.
function controls(b: TurnBed, turn?: string, run = "r1", session = "s1") {
  const observed = { chat: CHAT, epoch: "branch-1", generation: "gen1", rev: "rev1", run, turn, attempt: "attempt1" };
  const grant: Ref = { space: "space", kind: "grant", id: "grant1", digest: "grant", rev: "1" };
  const agent = { id: "author", definition: "author" };
  const scope: TrustedRunScope & OwnerScope = {
    user: USER, chat: CHAT, turn, session, principal: USER, host: "bed", generation: observed.generation, grant,
    path: { space: grant.space, branch: "branch", epoch: observed.epoch, attempt: observed.attempt, turn },
    intent: { ...grant, kind: "command", id: "one" },
  };
  const live: RunView = {
    scope: { user: USER, chat: CHAT, session, turn }, what: "turn", generation: observed.generation,
    run, rev: observed.rev, agents: [agent], started: 1, sessions: [], held: false,
  };
  const choice: SteerChoice = { user: USER, session, observed, live, leads: [], bytes: 65536 };
  const state = { allowed: true, granted: false, pending: false, actor: USER, ambiguous: false, missing: false, refuse: false, incarnation: "inc1" };
  const originals = new Map<string, SteerIntent>();
  const records = new Map<string, CommandReceipt>();
  const effects: OwnerCommand[] = [];
  const calls: SteerCall[] = [];
  const steering: SteerSource = {
    async choice(call) {
      calls.push(call);
      if (choice.observed.sessionIncarnation && choice.observed.sessionIncarnation !== state.incarnation)
        throw new EvidenceError("stale");
      return state.missing ? undefined : state.ambiguous ? "ambiguous" : choice;
    },
    async original(call, op) {
      calls.push(call);
      return originals.get(op);
    },
    async mandate(user, ref, action, press) {
      if (state.granted && user === USER && ref.id === "mandate" && action.kind === "pause" && action.run === run && press.op === "authorized")
        return calls.at(-1);
    },
  };
  const cancellations = new Map<string, import("../../src/turn/authority").CancelAdapter>();
  const authority: LaneCalls & Pick<import("../../src/turn/authority").LaneAuthority, "jobReadLimits"> = {
    steering,
    jobReadLimits: () => ({ rows: 100, bytes: choice.bytes!, preview: 1024, documentBytes: choice.bytes! }),
    async command(auth, target, control, variant, signal, invoke) {
      expect(calls.at(-1)?.auth).toBe(auth);
      expect(calls.at(-1)?.signal).toBe(signal);
      expect(auth.credential?.kind).toBe("page");
      if (!state.allowed) throw new EvidenceError("forbidden");
      if (variant.kind === "tell") expect(target.id).toBe(variant.to);
      if (!originals.has(control.op)) originals.set(control.op, { target, control, variant });
      return invoke({ ...scope, user: state.actor, intent: { ...scope.intent, id: control.op } }, callback => { cancellations.set(control.op, callback); });
    },
  };
  Object.assign(b.turns, { authority });
  const record = (owner: OwnerScope, control: Control, variant: OwnerCommand) => {
    const prior = records.get(control.op);
    if (prior) return prior;
    const receipt: CommandReceipt = {
      op: control.op, generation: owner.generation, argsDigest: digest({ scope: owner, control, variant }),
      requested: variant.kind, observed: control.expectedRev, target: originals.get(control.op)!.target.id, affected: [], survivors: [],
      state: state.refuse ? "refused" : state.pending ? "uncertain" : "effective",
    };
    records.set(control.op, receipt);
    if (receipt.state === "effective") effects.push(variant);
    return receipt;
  };
  b.turns.harness.live.receipt = async (owner, op) => owner.intent.id === op ? records.get(op) : undefined;
  Object.assign(b.turns.harness.live, {
    async command(owner: OwnerScope, control: Control, variant: LiveCommand) {
      if (variant.kind === "stopTurn" && !records.has(control.op)) {
        const pending = cancellations.get(control.op);
        cancellations.delete(control.op);
        expect(pending).toBeDefined();
        expect(await pending!(() => state.allowed)).toBe(true);
      }
      const receipt = record(owner, control, variant);
      const value = variant.kind === "answerJob" || variant.kind === "cancelJob" ? { target: variant.target, state: "done" }
        : variant.kind === "tell" ? variant.to.startsWith("@") ? "at-work" : "window" : variant.kind === "retry" ? "now" : true;
      return { receipt, value: receipt.state === "effective" ? value : null };
    },
  });
  b.turns.harness.approvals.decide = async (owner, control, target, answer) => {
    const receipt = record(owner, control, { kind: "approval", target, answer });
    if (receipt.state !== "effective") return { receipt, delivery: { answered: false, why: "unknown" } };
    await b.turns.approvals.settled(scope, target.id, { answered: answer });
    return { receipt, delivery: { answered: true } };
  };
  return { scope, agent, state, effects, records, choice, live, press: (op: string) => ({ ...choice.observed, op }) };
}

test("turn speech and standing aliases select one observed destination, never a fallback", async () => {
  const b = await openTurnBed({ answers: [replying("The lamp turns.")] });
  beds.push(b);
  b.host.send(CHAT, "I climb the stairs.");
  const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const turn = (await settledTurn(b, gen.generationId!)).id;
  const path = `/api/v1/chats/${CHAT}/turns/${turn}/say`;
  const text = "Keep it brief.";
  expect((await b.page("POST", `/api/v1/chats/${CHAT}/turns/no-such-turn/say`, { text })).status).toBe(404);
  expect((await b.page("POST", path, { text: " " })).body).toEqual({ done: false });
  const idle = await b.page("POST", path, { text });
  expect(idle.status).toBe(200);
  expect(idle.body).toMatchObject({ done: false });
  const { state, choice, effects, press } = controls(b, turn);
  choice.observed.sessionIncarnation = "inc1";
  choice.lead = { key: "author", standing: true };
  const result = await b.page("POST", path, { text });
  expect(result.body).toMatchObject({ done: true, receipt: { requested: "tell" } });
  expect(effects).toEqual([{ kind: "tell", turn, to: "@author", text, urgent: true, wake: true }]);
  state.refuse = true;
  expect((await b.page("POST", path, { text, press: press("no") })).body).toMatchObject({ done: false, receipt: { state: "refused" } });
  expect(effects).toHaveLength(1);
  state.refuse = false;
  state.incarnation = "inc2";
  expect((await b.page("POST", path, { text, press: press("changed") })).status).toBe(409);
  choice.lead.standing = false;
  delete choice.observed.sessionIncarnation;
  expect((await b.page("POST", path, { text, press: press("next") })).body).toMatchObject({ done: true });
  expect(effects.at(-1)).toEqual({ kind: "say", run: "r1", text });
});

test("receipt replay pins actor, original operation and disjoint holds at the mounted routes", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const { press, state, effects, records, choice, scope } = controls(b);
  const path = "/api/v1/runs/r1/";
  const body = { press: press("one") };
  const post = (op: string) => b.page("POST", path + op, body);
  expect((await post("pause")).body).toMatchObject({ done: true, receipt: { op: "one" } });
  expect((await post("pause")).body).toMatchObject({ receipt: records.get("one") });
  expect((await post("resume")).status).toBe(409);
  const read = () => b.page("GET", "/api/v1/live/receipts/one");
  expect((await read()).body).toEqual({ receipt: records.get("one") });
  state.actor = "elsewhere";
  expect((await post("pause")).status).toBe(403);
  expect((await read()).status).toBe(403);
  state.actor = USER;
  state.allowed = false;
  expect((await post("pause")).status).toBe(403);
  expect((await read()).status).toBe(403);
  state.allowed = true;
  state.missing = true;
  expect((await post("pause")).status).toBe(404);
  state.missing = false;
  state.ambiguous = true;
  expect((await post("pause")).status).toBe(409);
  state.ambiguous = false;
  const chat = `/api/v1/chats/${CHAT}/`;
  expect((await b.page("POST", chat + "lanes/story/resume", { press: press("lane") })).status).toBe(200);
  choice.observed.sessionIncarnation = "inc1";
  expect((await b.page("POST", chat + "live/sessions/author/let-go")).status).toBe(200);
  expect(effects.map(e => e.kind)).toEqual(["pause", "letGoLane", "letGoSession"]);
  await expect(steerOps(b.turns).assistant(USER, scope.intent, { kind: "pause", run: "r1" }, body.press)).rejects.toThrow("forbidden");
  expect((await b.page("POST", path + "pause", { ...body, auth: scope })).status).toBe(400);
  delete choice.observed.sessionIncarnation;
  const mandate = { ...scope.intent, id: "mandate" };
  const assistant = steerOps(b.turns);
  state.granted = true;
  await expect(assistant.assistant(USER, mandate, { kind: "letGo", run: "r1" }, press("authorized"))).rejects.toThrow("forbidden");
  expect((await assistant.assistant(USER, mandate, { kind: "pause", run: "r1" }, press("authorized"))).done).toBe(true);
  state.granted = false;
  await expect(assistant.assistant(USER, mandate, { kind: "pause", run: "r1" }, press("authorized"))).rejects.toThrow("forbidden");
});

test("window names decode once and an uncertain operation stays a read on replay", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const { state, choice, press, effects } = controls(b);
  const path = `/api/v1/chats/${CHAT}/say`;
  const to = "#room%2Fone";
  const text = "A line.";
  choice.recipient = { address: to, to: "room/one" };
  const send = (op: string) => b.page("POST", path, { press: press(op), to, text });
  expect((await send("one")).body).toMatchObject({ became: "window", done: true });
  expect(effects).toEqual([{ kind: "tell", text, to: "room/one", session: "s1" }]);
  state.pending = true;
  const uncertain = await send("two");
  expect(uncertain.body).toEqual({ receipt: expect.objectContaining({ state: "uncertain" }) });
  state.pending = false;
  expect((await send("two")).body).toEqual(uncertain.body);
  choice.recipient.to = "elsewhere";
  expect((await send("three")).status).toBe(409);
  expect(effects).toHaveLength(1);
});

test("retry, effort and player answers honor the original attempt, agent and call", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const { press, effects, live, agent, state } = controls(b);
  const path = "/api/v1/runs/r1/agents/author/";
  for (const changed of [{ generation: "gen2" }, { rev: "rev2" }, { attempt: "attempt2" }, { epoch: "fork" }]) {
    expect((await b.page("POST", path + "retry", { press: { ...press("retry"), ...changed } })).status).toBe(409);
  }
  expect((await b.page("POST", path + "retry", { press: press("retry") })).body).toMatchObject({ did: "now" });
  for (const change of [{}, { effort: "invalid" }, { model: " " }]) {
    expect((await b.page("POST", path + "runs-on", { press: press("change"), ...change })).status).toBe(400);
  }
  state.refuse = true;
  expect((await b.page("POST", path + "runs-on", { press: press("unsupported"), effort: "max" })).body)
    .toEqual({ receipt: expect.objectContaining({ state: "refused" }) });
  state.refuse = false;
  expect((await b.page("POST", path + "runs-on", { press: press("change"), effort: "low" })).status).toBe(200);
  const answer = { question: "q", call: "call", text: "", press: press("go") };
  expect((await b.page("POST", path + "answer", answer)).status).toBe(409);
  live.asking = [{ agent, call: "call", text: "Which?", id: "q", run: live.run, rev: "rev1", state: "open", at: 1 }];
  expect((await b.page("POST", path + "answer", { ...answer, call: "other" })).status).toBe(409);
  expect((await b.page("POST", path + "answer", answer)).status).toBe(200);
  expect(effects).toEqual([
    { kind: "retry", run: "r1", agent: "author" },
    { kind: "runOn", run: "r1", agent: "author", on: { effort: "low" } },
    { kind: "answer", run: "r1", agent: "author", question: "q", call: "call", text: "" },
  ]);
});

test("an approval cannot cross question types, origin or revocation", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const { press, choice, effects, scope, agent, state } = controls(b);
  const ask = { id: "q", agent, tool: "write", lane: "story", callId: "call", at: 1, args: {} };
  choice.approval = { id: ask.id, callId: ask.callId, tool: ask.tool, lane: ask.lane, agent: agent.id, argsDigest: digest(ask.args), generation: "gen1", run: "r1", rev: "rev1" };
  await b.turns.approvals.asked(scope, ask);
  const path = `/api/v1/chats/${CHAT}/approvals/q/answer`;
  const answer = { go: false, reason: "Wait.", press: press("decision") };
  expect((await b.page("POST", "/api/v1/jobs/job/questions/q/answer", answer)).status).toBe(409);
  expect((await b.page("POST", "/api/v1/jobs/job/answer", { go: "on", press: press("job") })).status).toBe(409);
  state.allowed = false;
  expect((await b.page("POST", path, answer)).status).toBe(403);
  state.allowed = true;
  expect((await b.page("POST", path, answer)).body).toMatchObject({ answered: true, state: "answered" });
  expect((await b.page("POST", path, { ...answer, press: press("again") })).status).toBe(409);
  expect((await b.page("POST", path, answer)).body).toMatchObject({ answered: true });
  expect(effects).toEqual([{ kind: "approval", target: choice.approval, answer: { go: false, reason: "Wait." } }]);
});

test("the original turn Stop pins the confirmed observation through page dispatch and never retries a replacement", async () => {
  const hold = gate();
  const b = await openTurnBed({ answers: [{ pieces: [{ hold }, { text: "Later." }] }] });
  beds.push(b);
  b.host.send(CHAT, "I climb the stairs.");
  const generating = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  try {
    const active = await b.until("the lead's first request", () => {
      const run = b.turns.runs.ofChat(USER, CHAT)[0];
      return run?.traceRun && b.model.requests.length ? run : undefined;
    });
    const { turn, session } = active;
    const run = active.traceRun!;
    const path = `/api/v1/chats/${CHAT}/turns/${turn}/stop`;
    const observed = { run, generation: "gen1", epoch: "branch-1", attempt: "attempt1", rev: "rev1", confirmTurn: turn };
    const stop = (op: string, change: Record<string, string> = {}) =>
      b.page("POST", path + "?" + new URLSearchParams({ ...observed, op, ...change }));
    const original = b.turns.lane.stopAdapter.bind(b.turns.lane);
    const attempts: string[] = [];
    b.turns.lane.stopAdapter = (user, id, trace) => {
      attempts.push(trace);
      return original(user, id, trace);
    };
    // A press with a different generation cannot stop the owner's current lead.
    expect((await stop("inactive")).status).toBe(409);
    expect(attempts).toEqual([]);
    expect((await b.page("POST", path + "?op=partial")).status).toBe(400);
    const legacy = b.turns.lane.stop;
    const options: unknown[] = [];
    b.turns.lane.stop = (user, selected, option) => {
      options.push([user, selected, option]);
      return legacy.call(b.turns.lane, user, selected, option);
    };
    try {
      expect((await b.page("POST", path + "?only=owed&atNextRequest=true")).body).toEqual({ stopped: false });
      expect(options).toEqual([[USER, turn, { only: "owed", atNextRequest: true }]]);
    } finally {
      b.turns.lane.stop = legacy;
    }
    const { choice, state, effects } = controls(b, turn, run, session);
    choice.adapterGeneration = active.generation!;
    choice.leads = [{ turn, run }];
    expect((await b.page("POST", path)).status).toBe(409);
    expect((await b.page("POST", path + "?atNextRequest=false")).status).toBe(409);
    expect((await stop("mixed", { only: "owed" })).status).toBe(400);
    expect((await stop("next", { atNextRequest: "true" })).status).toBe(400);
    expect((await stop("wrong", { confirmTurn: "another" })).status).toBe(400);
    const { attempt, ...partial } = observed;
    expect((await b.page("POST", path + "?" + new URLSearchParams({ ...partial, op: "partial" }))).status).toBe(400);
    state.missing = true;
    expect((await stop("absent")).status).toBe(404);
    state.missing = false;
    state.allowed = false;
    expect((await stop("revoked")).status).toBe(403);
    state.allowed = true;
    for (const field of ["generation", "epoch", "rev", "run", "attempt"]) {
      expect((await stop("wrong-" + field, { [field]: "replacement" })).status).toBe(409);
    }
    // Same chat, turn and trace id, but the adapter changed after the player confirmed.
    choice.adapterGeneration = "replacement";
    expect((await stop("replaced")).status).toBe(409);
    expect(active.stop.signal.aborted).toBe(false);
    expect(attempts).toHaveLength(0);
    expect(effects).toHaveLength(0);
    choice.adapterGeneration = active.generation!;
    const sent = await stop("actual");
    expect(sent.body).toMatchObject({ stopped: true, receipt: {
      op: "actual", observed: "rev1", generation: "gen1", target: turn, requested: "stopTurn", state: "effective",
    } });
    expect((await generating).stopped).toBe(true);
    expect(effects).toEqual([{ kind: "stopTurn", turn }]);
    expect(attempts).toEqual([run]);
  } finally {
    hold.open();
    await generating;
  }
});

for (const lost of [false, true]) test("a standing lead requires confirmation and cancels once on " + (lost ? "uncertain" : "effective") + " Stop", async () => {
  const hold = gate();
  const b = await openTurnBed({ answers: [{ pieces: [{ hold }, { text: "Later." }] }] });
  beds.push(b);
  b.host.send(CHAT, "I climb the stairs.");
  const generating = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  try {
    const active = await b.until("the lead's first request", () => {
      const run = b.turns.runs.ofChat(USER, CHAT)[0];
      return run?.traceRun && b.model.requests.length ? run : undefined;
    });
    const { turn, session } = active;
    const run = active.traceRun!;
    const { choice, press, effects, state } = controls(b, turn, run, session);
    choice.lead = { key: "author", standing: true };
    choice.adapterGeneration = active.generation!;
    choice.leads = [{ run, turn }];
    choice.observed.sessionIncarnation = "inc1";
    const stop = (confirmTurn?: string) => b.page("POST", `/api/v1/chats/${CHAT}/sessions/author/stop`,
      { press: { ...press("stop"), confirmTurn } });
    expect((await stop()).status).toBe(409);
    expect((await stop("other")).status).toBe(409);
    state.incarnation = "inc2";
    expect((await stop(turn)).status).toBe(409);
    state.incarnation = "inc1";
    choice.leads = [{ run: "replacement", turn }];
    expect((await stop(turn)).status).toBe(409);
    expect(effects).toHaveLength(0);
    expect(active.stop.signal.aborted).toBe(false);
    choice.leads = [{ run, turn }];
    const original = b.turns.lane.stopAdapter.bind(b.turns.lane);
    let attempts = 0;
    b.turns.lane.stopAdapter = (...args) => { attempts++; return original(...args); };
    state.pending = lost;
    const sent = await stop(turn);
    const receipt = { requested: "stopTurn", state: lost ? "uncertain" : "effective" };
    expect(sent.body).toMatchObject(lost ? { receipt } : { done: true, receipt });
    state.pending = false;
    const ended = await generating;
    expect(ended.stopped).toBe(true);
    expect((await b.page("GET", "/api/v1/live/receipts/stop")).body).toMatchObject({ receipt });
    expect((await stop(turn)).body).toEqual(sent.body);
    expect(attempts).toBe(1);
    expect(effects).toEqual(lost ? [] : [{ kind: "stopTurn", turn }]);
    expect(b.host.events.filter(e => e.event === "GENERATION_STOPPED").map(e => e.payload))
      .toEqual([{ generationId: ended.generationId, chatId: CHAT, content: "" }]);
  } finally {
    hold.open();
    await generating;
  }
});

test("a turn-tagged job retains its own stop and cost question and accepts no other target", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const { live, choice, effects, press } = controls(b, "t1");
  live.what = "job";
  const target = { job: "job", generation: "gen1", run: "r1", rev: "rev1" };
  choice.threshold = { ...target, question: "cost", questionRev: "cost1" };
  const job: JobView = {
    id: "job", target, agent: "author", brief: "Check.", scope: live.scope, started: 1, startedBy: "user",
    state: "asking", asks: { at: 1, tokens: 1, target: choice.threshold },
    usage: { calls: 1, input: 1, cacheRead: 0, cacheWrite: 0, output: 0 },
  };
  b.turns.harness.jobs.get = async (user, id) => user === USER && id === job.id ? job : undefined;
  const stop = "/api/v1/runs/r1/stop";
  expect((await b.page("POST", stop, { kind: "turn", press: { ...press("s"), confirmTurn: "t1" } })).status).toBe(409);
  const path = "/api/v1/jobs/job/answer";
  const answer = { go: "on", askAt: 4, press: press("cost"), question: "cost", questionRev: "cost1" };
  expect((await b.page("POST", path, { ...answer, questionRev: "old" })).status).toBe(409);
  expect((await b.page("POST", path, answer)).body).toMatchObject({ done: true, receipt: { requested: "answerJob" }, job: { id: "job" } });
  expect((await b.page("POST", stop, { kind: "job", job: "job", press: press("s") })).status).toBe(200);
  expect(effects).toEqual([
    { kind: "answerJob", target: choice.threshold, answer: { go: "on", askAt: 4 } },
    { kind: "cancelJob", target },
  ]);
});

test("POST /turns/:turn/go-on with say queues steer words to @author before starting the resumed generation (urgent mirrors parked)", async () => {
  const asked: ResumeOptions[] = [];
  const finished = new Set<string>();
  let parkedFlag = false;
  let bedRef: TurnBed | null = null;

  const seam = (harness: () => Harness): ResumeSeam => ({
    resumable: async (scope) => {
      const last = bedRef?.requests.findLast((r) => r.scope.user === scope.user && r.scope.chat === scope.chat && r.scope.session === scope.session);
      if (last === undefined || finished.has(last.scope.turn)) return undefined;
      const resumable: ResumableTurn = {
        scope: last.scope,
        cause: parkedFlag ? "restart" : "failed",
        at: Date.now(),
        calls: 1,
        usage: { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 0 },
        ms: 500,
        shown: "",
        lead: { definition: "author", connection: CONNECTION, model: "rpe" },
        points: [{ call: 1, at: Date.now(), tools: [] }],
        whole: true,
        parked: parkedFlag,
      };
      return resumable;
    },
    answer: async (request, resume, sink, signal) => {
      asked.push(resume);
      const outcome = await harness().answer(request, sink, signal);
      if (outcome.status === "released") finished.add(request.scope.turn);
      return outcome;
    },
    jobResume: async (user, id) => await harness().jobs.resume(user, id),
    jobResumable: async () => ({ points: [], whole: true }),
  });

  const b = await openTurnBed({
    legacyAuthor: true,
    answers: [FAILS, replying("The lantern settles on the sill."), FAILS, replying("The bell rings twice.")],
    global: NO_RETRIES,
    resumes: seam,
  });
  b.host.db?.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
  bedRef = b;
  beds.push(b);

  const events: string[] = [];
  const tellCalls: Array<{ to: string; words: string; options?: Record<string, unknown> }> = [];
  const origTell = b.turns.harness.live.tell.bind(b.turns.harness.live);
  b.turns.harness.live.tell = async (_user, _chat, to, words, options) => {
    events.push(`tell:${to}`);
    tellCalls.push({ to, words, options: options as Record<string, unknown> | undefined });
    return "inbox";
  };

  try {
    // Case 1: halted with parked: false (failed/stopped) -> wake: false, urgent: false
    b.host.send(CHAT, "I open the shutter.");
    await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const halted1 = await b.until("first halted turn", () => b.turns.halted.ofChat(USER, CHAT)[0]);
    await b.until("first run settled", () => b.turns.runs.ofChat(USER, CHAT).length === 0);

    const goOn1 = await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${halted1.turn}/go-on`, {
      say: "  Finish now and keep the rain outside.  ",
    });
    expect(goOn1.status).toBe(200);
    expect("started" in goOn1.body).toBe(true);
    expect(tellCalls).toEqual([
      {
        to: "@author",
        words: "Finish now and keep the rain outside.",
        options: { turn: halted1.turn, wake: false, urgent: false },
      },
    ]);
    const gen1 = "started" in goOn1.body ? goOn1.body.started.generation : "";
    await settledTurn(b, gen1);
    // `say` is not leaked into ResumeOptions passed to RPH's resume seam.
    expect("say" in (asked[0] as Record<string, unknown>)).toBe(false);

    // Case 2: halted with parked: true (restart) -> wake: false, urgent: true
    parkedFlag = true;
    tellCalls.length = 0;
    b.host.send(CHAT, "I listen at the door.");
    await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const halted2 = await b.until("second halted turn", () => b.turns.halted.ofChat(USER, CHAT)[0]);
    await b.until("second run settled", () => b.turns.runs.ofChat(USER, CHAT).length === 0);

    const goOn2 = await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${halted2.turn}/go-on`, {
      say: "Skip the hallway.",
    });
    expect(goOn2.status).toBe(200);
    expect("started" in goOn2.body).toBe(true);
    expect(tellCalls).toEqual([
      {
        to: "@author",
        words: "Skip the hallway.",
        options: { turn: halted2.turn, wake: false, urgent: true },
      },
    ]);
    const gen2 = "started" in goOn2.body ? goOn2.body.started.generation : "";
    await settledTurn(b, gen2);
    expect(events).toEqual(["tell:@author", "tell:@author"]);
  } finally {
    b.turns.harness.live.tell = origTell;
  }
});
