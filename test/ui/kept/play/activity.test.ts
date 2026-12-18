// The board authorizes the HUD's current line. A historic turn is useful only for its outcome.
import { describe, expect, test } from "bun:test";
import type { LimitHit, LiveEvent, RunOutcome, TurnReply } from "../../../../src/shared/api";
import { chatState } from "../../../../src/ui/kept/play/source";
import { whyEnded } from "../../../../src/ui/live/turn-words";
import { elapsedText, runningWords } from "../../../../src/frontend/play/activity";
import { CALLS } from "../../../../src/ui/kept/calls";
import { foldRun, NO_RUN, runOfTurn } from "../../../../src/ui/kept/play/activity";
import { BOARD, board, recordedRpe, stopReply, trace } from "./bed";
import { CHAT, recordedView } from "./recorded";

async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

const VIEW = await recordedView();
const calls = CALLS.find(file => file.name === "play")!;
/** A record of the newest turn's run, as RPH's trace gives it. */
function record(seq: number, at: number, event: Record<string, unknown>): Record<string, unknown> {
  return { run: "run-1", seq, at, scope: { user: "user-quill", chat: CHAT, session: "session-1", turn: "turn-1" }, event };
}

/** The newest turn as the turn route reads it: what the run line is folded from. */
function turnRead(status: string, trace: Record<string, unknown>[], progress: string[] = [], emptyReply: string | null = null): TurnReply {
  return { id: "turn-1", status, trace, reply: { text: "", progress }, emptyReply } as unknown as TurnReply;
}

const start = { kind: "run_started", run: "turn", lead: "author" } satisfies import("../../../../src/shared/api").TraceEvent;
const usage = { calls: 1, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 };
const end = { kind: "run_ended", outcome: { status: "released", released: true, usage } } satisfies import("../../../../src/shared/api").TraceEvent;
const agent = { id: "g", definition: "gm", agentLane: "gm" };
const helper = { kind: "agent_started", definition: "gm", session: "s", connection: "c", model: "m", given: [] } satisfies import("../../../../src/shared/api").TraceEvent;
const active = () => board(CHAT, "turn-1");

describe("the HUD's run line", () => {
  test("one page describes quiet and active chats over historical gaps without walking history", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const old = { ...active().runs[0]!, run: "past", source: "history" as const, state: "ended" as const,
      turn: "old", scope: { ...active().runs[0]!.scope, turn: "old" } };
    for (const current of [false, true]) {
      const cut = current ? active() : board(CHAT);
      const page = { ...cut, more: true, next: "older" };
      for (const reply of [
        { ...page, activeComplete: true, gaps: [{ reason: "unknown" }] },
        { ...page, activeComplete: true },
        { ...page, gaps: [{ reason: "absent", run: "past", scope: old.scope }] },
        { ...page, gaps: [{ reason: "unknown", run: old.run, scope: old.scope, generation: old.generation }] },
        { ...page, runs: [...page.runs, old] },
      ]) {
        rpe.answer = () => reply;
        const before = rpe.asked.length;
        const state = chatState(rpe.client, CHAT);
        await settle();
        expect(state.get().failed).toBeNull();
        if (current) expect(state.get().activity?.target?.run).toBe("run-1");
        else expect(state.get().activity).toBeNull();
        expect(rpe.asked.slice(before).filter(c => c.key === BOARD)).toHaveLength(1);
        state.stop();
      }
    }
  });

  test("no Stop with uncertain discovery, missing access or conflicting identity", async () => {
    const cut = active();
    const head = cut.runs[0]!;
    for (const change of [
      { activeComplete: false }, { gaps: [{ reason: "unknown" }] }, { access: undefined },
      { activeComplete: true, gaps: [{ reason: "unknown", run: head.run }] },
      { activeComplete: true, gaps: [{ reason: "forbidden" }] },
      { gaps: [{ reason: "oversize", scope: head.scope, run: "unseen", generation: "x" }] },
      { activeComplete: true, gaps: [{ reason: "unknown", scope: { ...head.scope, chat: "elsewhere" } }] },
      { watermarks: [{ ...cut.watermarks[0]!, scope: { ...head.scope, user: "elsewhere" } }] },
      { runs: [head, { ...head, run: "duplicate", scope: { ...head.scope, user: "elsewhere" } }] },
    ]) {
      const rpe = recordedRpe(CHAT, VIEW);
      rpe.answer = () => ({ ...cut, ...change });
      const state = chatState(rpe.client, CHAT);
      await settle();
      expect(state.get().activity?.target).toBeUndefined();
      expect(state.get().failed).not.toBeNull();
      state.stop();
    }
  });

  test("a contiguous trace received during discovery folds once above the scan", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const read = Promise.withResolvers<unknown>();
    rpe.answer = () => read.promise;
    const state = chatState(rpe.client, CHAT);
    await settle();
    rpe.publish([trace(CHAT, 1, start), trace(CHAT, 2, helper, agent)]);
    read.resolve(active());
    await settle();
    expect(state.get().activity?.lanes).toEqual([{ lane: "gm", count: 1 }]);
    expect(rpe.asked.filter(c => c.key === BOARD)).toHaveLength(1);
    state.stop();
  });

  test("a historical read keeps the failure and empty reply but never authorizes an old start", () => {
    const failed = turnRead("failed", [record(1, 1000, start), record(2, 2000, { kind: "run_ended", outcome: { status: "failed", error: { code: "provider", detail: "The model could not be reached." } } })], [], "msg-empty");
    const activity = runOfTurn(CHAT, failed).activity;
    expect(activity).toMatchObject({ state: "failed", turn: "turn-1" });
    expect(activity?.label).toStartWith("The model's provider failed. The model could not be reached.");
    expect(activity?.label).toContain("Its empty reply stays in your chat");
    expect(runOfTurn(CHAT, turnRead("running", [record(1, 1000, start)])).activity).toBeNull();
  });

  test("a kept failure uses the exact halted read and never revives its queued start", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const page = active();
    const head = page.runs[0]!;
    head.source = "history";
    head.state = "ended";
    head.ended = 2;
    page.rows.push({ ...page.rows[0]!, at: 2, seq: 2, kind: "run_ended", lifecycle: { kind: "run_ended", status: "failed", released: false } });
    const pending = Promise.withResolvers<unknown>();
    rpe.answer = key => key === BOARD ? pending.promise : { halted: [{ turn: "turn-1", message: "m", cause: "failed", at: 3 }] };
    const state = chatState(rpe.client, CHAT);
    await settle();
    rpe.publish([trace(CHAT, 1, start)]);
    pending.resolve(page);
    await settle();
    expect(state.get().activity).toMatchObject({ state: "failed", turn: "turn-1", halted: { turn: "turn-1" } });
    expect(rpe.asked.some(c => c.key.endsWith("/:turn/halted"))).toBe(true);
    page.rows[1]!.lifecycle = { kind: "run_ended", status: "released", released: true };
    rpe.reset();
    await settle();
    rpe.publish([trace(CHAT, 1, start)]);
    expect(state.get().activity).toBeNull();
    state.stop();
  });

  test("a halt during a run invalidates Stop and a late empty reply keeps the same turn's Resume", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const page = active();
    const halt = { turn: "turn-1", message: "empty", cause: "stopped" } satisfies Extract<LiveEvent, { kind: "turn_halted" }>["data"];
    rpe.answer = key => key === BOARD ? page : { halted: [{ ...halt, at: 3 }] };
    const state = chatState(rpe.client, CHAT);
    await settle();
    const current = state.get().activity!.target!;
    rpe.publish([{ kind: "turn_halted", data: { ...halt, turn: "other" } }]);
    expect(state.get().activity?.target).toBe(current);
    const head = page.runs[0]!;
    head.source = "history";
    head.state = "ended";
    page.rows.push({ ...page.rows[0]!, at: 2, seq: 2, kind: "run_ended", lifecycle: { kind: "run_ended", status: "stopped", released: false } });
    rpe.publish([{ kind: "turn_halted", data: halt }]);
    expect(state.get().activity?.target).toBeUndefined();
    await settle();
    rpe.publish([{ kind: "empty_reply", data: { turn: halt.turn, message: halt.message, off: true } }]);
    expect(state.get().activity).toMatchObject({ state: "failed", halted: { turn: halt.turn } });
    expect(state.get().activity?.label).toContain("Its empty reply stays in your chat");
    rpe.publish([{ kind: "turn_halted", data: { turn: halt.turn, gone: true } }]);
    expect(state.get().activity).toBeNull();
    state.stop();
  });

  test("the scanned watermark skips replay while the live generation supplies lanes, phase, streams and end", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const page = board(CHAT, "turn-1", "run-1", "gen", 5);
    const head = page.runs[0]!;
    const beside = { ...head, what: "job", run: "beside" } satisfies typeof head;
    page.runs.push(beside);
    rpe.answer = () => page;
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity).toMatchObject({ state: "running", since: 1, cancellable: true, beside: 1 });
    const scope = head.scope;
    const delta = { run: "run-1", scope, generation: "gen", agent: "lead", call: 1, at: 10 };
    rpe.publish([{ kind: "delta", data: { ...delta, thinking: "a" } }]);
    expect(state.get().activity?.label).toBe("The Author is thinking");
    rpe.publish([{ kind: "delta", data: { ...delta, text: "b" } }]);
    expect(state.get().activity?.label).toBe("The Author is writing");
    rpe.publish([
      trace(CHAT, 4, end),
      trace(CHAT, 6, helper, agent),
      trace(CHAT, 7, helper, { ...agent, id: "other" }),
      trace(CHAT, 8, { kind: "workflow", workflow: "one", by: "chosen", phase: "draft" }),
      trace(CHAT, 9, { kind: "workflow", workflow: "two", by: "chosen", phase: "fill" }),
      trace(CHAT, 10, { kind: "workflow", workflow: "group", by: "situation", phase: "ignored" }),
      trace(CHAT, 11, { kind: "workflow", workflow: "one", by: "chosen", phase: "other" }, agent),
    ]);
    expect(runningWords(state.get().activity!)).toEqual({ text: "Fill · GM ×2 · +1 beside", warn: false });
    expect(elapsedText(-1400)).toBe("0 s");
    rpe.publish([trace(CHAT, 12, { kind: "agent_ended", status: "done", usage }, agent)]);
    expect(runningWords(state.get().activity!).text).toBe("Fill · GM · +1 beside");
    rpe.publish([trace(CHAT, 13, end)]);
    expect(state.get().activity).toBeNull();
    rpe.publish([trace(CHAT, 14, start)]);
    expect(state.get().activity).toBeNull();
    state.stop();
  });

  test("only authorized live waits count, with the earliest unresolved question first and no payloads kept", async () => {
    const page = active();
    const head = page.runs[0]!;
    head.sessions = [{ key: "crew", agent: "deck", agentLane: "cast", state: "waiting", since: 1, stretch: "s" }];
    head.waits = [
      { id: "w", agent, since: 12, rev: "1", reason: { on: "approval", id: "a", call: "c" } },
      { id: "old", agent, since: 1, ended: 3, rev: "2", reason: { on: "approval", id: "b", call: "c" } },
    ];
    const other = { id: "helper", definition: "narrator" };
    page.runs.push({ ...head, what: "job", run: "job",
      waits: [{ id: "w", agent: other, since: 9, rev: "1", reason: { on: "player", question: "q", call: "c" } }],
      asking: [{ id: "q", call: "c", agent: other, at: 10, rev: "1", size: 8, preview: "withheld", attach: ["omitted"] }],
    });
    const rpe = recordedRpe(CHAT, VIEW);
    rpe.answer = () => page;
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity).toMatchObject({ waiting: { count: 2, first: "The narrator" }, lanes: [{ lane: "cast", count: 1 }], beside: 1 });
    expect(runningWords(state.get().activity!).warn).toBe(true);
    expect(JSON.stringify(state.get().activity)).not.toContain("withheld");
    page.runs.pop();
    head.waits = [];
    head.sessions = [];
    rpe.publish([], { from: 2, to: 8 });
    expect(state.get().activity).toBeNull();
    await settle();
    expect(state.get().activity?.waiting).toBeUndefined();
    expect(state.get().activity?.lanes).toBeUndefined();
    state.stop();
  });

  test("a blocked read coalesces oversized starts, jobs and approvals into one clean cut", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const late = Promise.withResolvers<unknown>();
    let reads = 0;
    rpe.answer = () => ++reads === 1 ? late.promise : board(CHAT, "turn-2", "next");
    const state = chatState(rpe.client, CHAT);
    await settle();
    const given = ["f".repeat(512 * 1024)];
    for (let n = 0; n < 1024; n++) {
      rpe.publish([
        trace(CHAT, n * 3 + 1, start),
        trace(CHAT, n * 3 + 2, { ...helper, given }, agent),
        trace(CHAT, n * 3 + 3, { kind: "approval_asked", lane: "cast", tool: "edit", callId: String(n), question: String(n) }, agent),
        { kind: "job", data: { job: { id: "job", agent: "gm", scope: active().runs[0]!.scope, state: "asking", brief: given[0]!, started: 5, startedBy: "user", usage } } },
      ]);
    }
    expect(reads).toBe(1);
    expect(state.get().activity).toBeNull();
    late.resolve(active());
    await settle();
    expect(reads).toBe(2);
    expect(state.get().activity).toMatchObject({ turn: "turn-2", run: "next", cancellable: true });
    expect(state.get().activity?.waiting).toBeUndefined();
    state.stop();
  });

  test("trace holes, stale scans and changed generations must recover before accepting a target", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    let page = active();
    rpe.answer = () => page;
    const state = chatState(rpe.client, CHAT);
    await settle();
    rpe.publish([trace(CHAT, 3, helper, agent), trace(CHAT, 2, start)]);
    expect(state.get().activity).toBeNull();
    await settle();
    expect(state.get().activity).toBeNull();
    page = board(CHAT, "turn-1", "run-1", "new", 4);
    rpe.publish([trace(CHAT, 4, start, undefined, "run-1", "turn-1", "new")]);
    await settle();
    expect(state.get().activity?.target?.generation).toBe("new");
    page.runs.push({ ...page.runs[0]!, generation: "other" });
    rpe.reset();
    await settle();
    expect(state.get().activity).toBeNull();
    page = active();
    page.gaps = [{ reason: "expired" }];
    rpe.reset();
    await settle();
    expect(state.get()).toMatchObject({ activity: null, failed: "expired" });
    state.stop();
  });

  test("an admitted run before its first record needs both a verified board and the same chat state", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const page = board(CHAT, "turn-1", "run-1", "gen", 0);
    rpe.answer = () => page;
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity).toMatchObject({ state: "running", turn: "turn-1", cancellable: true });
    rpe.state = { ...VIEW, chatId: "elsewhere" };
    rpe.reset();
    await settle();
    expect(state.get()).toMatchObject({ view: null, activity: null, failed: "stale" });
    state.stop();
  });

  test("a failed or superseded read and a refused follower clear all work and ignore late answers", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const late = Promise.withResolvers<unknown>();
    const page = active();
    page.runs[0]!.asking = [{ id: "q", call: "c", agent, at: 10, rev: "1", size: 4 }];
    rpe.answer = () => page;
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity?.waiting?.count).toBe(1);
    rpe.answer = () => { throw new Error("forbidden"); };
    rpe.reset();
    await settle();
    expect(state.get()).toMatchObject({ activity: null, failed: "forbidden" });
    rpe.answer = () => late.promise;
    rpe.reset();
    await settle();
    rpe.answer = () => board(CHAT, "turn-2", "next");
    rpe.reset();
    await settle();
    expect(state.get().activity?.turn).toBe("turn-2");
    rpe.refused("revoked");
    expect(state.get()).toMatchObject({ activity: null, failed: "revoked" });
    late.resolve(page);
    await settle();
    expect(state.get()).toMatchObject({ activity: null, failed: "revoked" });
    state.stop();
    expect(rpe.followers()).toBe(0);
  });

  test("missing waits, partial or wrong-epoch pages and an optional tie refusal invalidate the previous observation", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    let page = active();
    rpe.answer = key => {
      if (key === BOARD) return page;
      throw new Error("forbidden");
    };
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity?.cancellable).toBe(true);
    delete page.runs[0]!.asking;
    rpe.reset();
    await settle();
    expect(state.get().activity).toBeNull();
    page = active();
    page.more = true;
    page.next = "cursor";
    rpe.reset();
    await settle();
    expect(state.get().activity).toBeNull();
    page = active();
    page.watermarks[0]!.epoch = "other";
    rpe.reset();
    await settle();
    expect(state.get().activity).toBeNull();
    page = active();
    page.runs[0]!.asking = [{ id: "q", call: "c", agent, at: 10, rev: "1", size: 4 }];
    rpe.reset();
    await settle();
    expect(state.get().activity?.waiting?.count).toBe(1);
    rpe.publish([{ kind: "released", data: { run: "run-1", at: 14 } }]);
    await settle();
    expect(state.get()).toMatchObject({ failed: "forbidden", activity: null });
    state.stop();
  });

  test("a late release lookup cannot mark a replacement or validate a settlement", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const late = Promise.withResolvers<unknown>();
    let page = active();
    const reply = { message: "m", id: "turn-1", onPath: true, status: "running", timings: { released: 7 }, runs: [{ kind: "new", status: "running", timings: { released: 7, ended: null } }] };
    rpe.answer = key => key === BOARD ? page : late.promise;
    const state = chatState(rpe.client, CHAT);
    await settle();
    rpe.publish([{ kind: "released", data: { run: "run-1", at: 7 } }]);
    page = board(CHAT, "turn-1", "run-1", "again");
    rpe.reset();
    await settle();
    late.resolve({ turns: [reply] });
    await settle();
    expect(state.get().activity?.message).toBeUndefined();
    reply.runs[0]!.kind = "settle";
    rpe.publish([{ kind: "released", data: { run: "run-1", at: 7 } }]);
    await settle();
    expect(state.get().activity?.message).toBeUndefined();
    rpe.refused("revoked");
    expect(state.get().activity).toBeNull();
    state.stop();
  });

  test("Stop refuses missing, forged, consumed, stale and joined targets without redirection or retry", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const post = "POST /api/v1/chats/:chat/turns/:turn/stop";
    rpe.answer = key => key === post ? { joined: { turn: "turn-1", joined: "new" } } : active();
    const state = chatState(rpe.client, CHAT);
    await settle();
    const old = state.get().activity!.target!;
    const stop = (chatId: string, turn: string, target = old, confirmTurn = turn) => calls.serve({ type: "lre.cancel", chatId, turn, target, confirmTurn }, { client: rpe.client, chat: () => CHAT, world: () => null, reality: () => null, looking: () => false });
    await expect(stop("elsewhere", "turn-1")).rejects.toThrow();
    await expect(stop(CHAT, "")).rejects.toThrow();
    await expect(stop(CHAT, "changed")).rejects.toThrow();
    expect(Object.isFrozen(old)).toBe(true);
    await expect(stop(CHAT, "turn-1", old, "other")).rejects.toThrow();
    await expect(stop(CHAT, "turn-1", { ...old })).rejects.toThrow();
    rpe.reset();
    await settle();
    await expect(stop(CHAT, "turn-1")).rejects.toThrow();
    const current = state.get().activity!.target!;
    await expect(stop(CHAT, "turn-1", current)).rejects.toThrow("joined");
    await expect(stop(CHAT, "turn-1", current)).rejects.toThrow();
    expect(rpe.asked.filter(c => c.key === post)).toEqual([{ key: post, chat: CHAT, turn: "turn-1", singleAttempt: true, body: undefined,
      query: { run: "run-1", generation: "gen", confirmTurn: "turn-1", epoch: "path", attempt: "attempt", rev: "active", op: expect.any(String) } }]);
    state.stop();
  });

  test("a standing lead repeats the confirmed turn revision and incarnation, never a parallel stretch", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const page = active();
    page.runs[0]!.what = "stretch";
    page.rows[0]!.lifecycle = { kind: "run_started", run: "stretch" };
    const lead = { run: "run-1", turn: "turn-1" };
    const press = { ...lead, chat: CHAT, generation: "gen", epoch: "path", attempt: "attempt", rev: "turn-stop", sessionIncarnation: "one" };
    rpe.answer = (key, _, query) => key === BOARD ? page : stopReply(query);
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity).toBeNull();
    page.choices = [{ kind: "turn", press, stop: { lead, affected: ["lead"], survivors: [] } }];
    rpe.reset();
    await settle();
    const target = state.get().activity!.target!;
    expect(target).toMatchObject(press);
    await calls.serve({ type: "lre.cancel", chatId: CHAT, turn: lead.turn, target, confirmTurn: lead.turn },
      { client: rpe.client, chat: () => CHAT, world: () => null, reality: () => null, looking: () => false });
    expect(rpe.asked.at(-1)?.query).toMatchObject({ rev: "turn-stop", sessionIncarnation: "one" });
    press.attempt = "earlier";
    rpe.reset();
    await settle();
    expect(state.get().activity?.target).toBeUndefined();
    state.stop();
  });

  test("Stop needs the selected visible turn, path attempt and live revision, even for a unique head", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    let page = active();
    delete page.scope.turn;
    rpe.answer = () => page;
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity?.cancellable).toBe(false);
    for (const change of [
      () => { delete page.runs[0]!.path.attempt; },
      () => { page.scope.attempt = "other"; },
      () => { page.scope.turn = "other"; },
      () => { delete page.runs[0]!.liveRev; },
      () => { delete page.runs[0]!.path.turn; },
      () => { page = board(CHAT); },
    ]) {
      page = active();
      change();
      rpe.reset();
      await settle();
      expect(state.get().activity?.target).toBeUndefined();
    }
    state.stop();
  });

  test("only a matching receipt can answer one press, even on a refusal or a lost result", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const state = chatState(rpe.client, CHAT);
    const kinds: ("legacy" | "op" | "generation" | "target" | "observed" | "pending" | "uncertain" | "refused")[] =
      ["legacy", "op", "generation", "target", "observed", "pending", "uncertain", "refused"];
    for (const kind of kinds) {
      rpe.answer = (key, _, query) => {
        if (key === BOARD) return active();
        if (kind === "legacy") return { stopped: true };
        if (kind === "pending" || kind === "uncertain" || kind === "refused") return stopReply(query, kind);
        const reply = stopReply(query);
        reply.receipt[kind] = "other";
        return reply;
      };
      rpe.reset();
      await settle();
      const target = state.get().activity!.target!;
      const stop = () => calls.serve({ type: "lre.cancel", chatId: CHAT, turn: target.turn, target, confirmTurn: target.turn },
        { client: rpe.client, chat: () => CHAT, world: () => null, reality: () => null, looking: () => false });
      if (kind === "pending" || kind === "uncertain" || kind === "refused")
        expect(await stop()).toMatchObject({ cancelled: false, receipt: { state: kind } });
      else await expect(stop()).rejects.toThrow();
      await expect(stop()).rejects.toThrow();
    }
    expect(rpe.asked.filter(c => c.key.endsWith("/stop"))).toHaveLength(kinds.length);
    state.stop();
  });

  test("every way a turn ends is said in the Turn page's words: the limit it reached and how far, the tries a provider was given, what was left", async () => {
    let seq = 0;
    const ended = async (outcome: Omit<RunOutcome, "usage" | "released"> & { released?: boolean }, after: LiveEvent[] = []): Promise<string | null> => {
      const line = foldRun(CHAT, NO_RUN, [
        trace(CHAT, ++seq, start),
        trace(CHAT, ++seq, { kind: "run_ended", outcome: { released: false, usage, ...outcome } }),
        ...after,
      ]);
      return line.activity?.label ?? null;
    };
    const calls: LimitHit = { limit: "calls", per: "turn", max: 6, value: 6 };
    expect(await ended({ status: "released", released: true })).toBeNull();
    expect(await ended({ status: "stopped" })).toBeNull();
    expect(await ended({ status: "failed", error: { code: "failed", detail: "The session file could not be written." } })).toBe("The harness failed. The session file could not be written.");
    const limit = await ended({ status: "limit", limit: calls, error: { code: "limit", limit: calls } });
    expect(limit).toBe("Reached the limit on model calls in a turn: 6 of 6.");
    // The Turn page says the same of the same turn.
    expect(whyEnded({ code: "limit", limit: calls }, "limit")).toBe(limit);
    // A limit reached after the reply went out is the outcome's alone, its error saying nothing.
    expect(await ended({ status: "limit", released: true, limit: { limit: "tokensOut", per: "turn", max: 300, value: 300 } })).toBe(
      "Reply released, then its run stopped at a limit. Reached the limit on tokens written in a turn: 300 of 300.",
    );
    expect(await ended({ status: "limit", limit: { limit: "tokensOut", per: "turn", max: 300, value: 279, floor: 256 } })).toBe(
      'Stopped at the limit on tokens written in a turn: 21 of 300 left, less than the 256 tokens your setting "Least room for an answer" keeps for an answer, so the next call was not made.',
    );
    expect(await ended({ status: "failed", error: { code: "provider", detail: "529: Overloaded", broke: { failure: "overloaded", tries: 3 } } })).toBe(
      "The model's provider failed after 3 tries; the last time, the provider was busy or asked to slow down. 529: Overloaded",
    );
    const empty = await ended({ status: "limit", limit: calls, error: { code: "limit", limit: calls } }, [{ chat: CHAT, seq: 99, kind: "empty_reply", data: { turn: "turn-1", message: "m", off: true }, at: 99_000 }]);
    expect(empty).toStartWith("Reached the limit on model calls in a turn: 6 of 6. Its empty reply stays in your chat");
  });
});
