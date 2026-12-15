// The HUD's run line from what RPE tells the page (src/ui/kept/play/source.ts, activity.ts): a turn that
// starts while the page is open, from the live trace; one already running when the page opens, and one that
// ended while it was closed, from the chat's newest turn as the Live view reads it.

import { describe, expect, test } from "bun:test";
import type { HaltedTurn, LiveEvent, TurnReply } from "../../../../src/shared/api";
import { chatState } from "../../../../src/ui/kept/play/source";
import { whyEnded } from "../../../../src/ui/trace-view";
import { elapsedText, runningWords } from "../../../../src/frontend/play/activity";
import { calls } from "../../../../src/ui/kept/calls/play";
import { recordedRpe, trace } from "./bed";
import { CHAT, recordedView } from "./recorded";

async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

const VIEW = await recordedView();
const TURNS = "GET /api/v1/chats/:chat/turns";
const TURN = "GET /api/v1/chats/:chat/turns/:turn";
const HALTED = "GET /api/v1/chats/:chat/halted";

/** A record of the newest turn's run, as RPH's trace gives it. */
function record(seq: number, at: number, event: Record<string, unknown>): Record<string, unknown> {
  return { run: "run-1", seq, at, scope: { user: "user-quill", chat: CHAT, session: "session-1", turn: "turn-1" }, event };
}

/** The newest turn as the turn route reads it: what the run line is folded from. */
function turnRead(status: string, trace: Record<string, unknown>[], progress: string[] = [], emptyReply: string | null = null): TurnReply {
  return { id: "turn-1", status, trace, reply: { text: "", progress }, emptyReply } as unknown as TurnReply;
}

function opened(newest: TurnReply | null, halted: readonly HaltedTurn[] = []) {
  const rpe = recordedRpe(CHAT, VIEW);
  rpe.answer = (key) => {
    if (key === TURNS) return { turns: newest === null ? [] : [{ id: newest.id, status: newest.status, runs: [] }], more: false };
    if (key === HALTED) return { halted };
    if (key === TURN && newest !== null) return newest;
    throw new Error(`No route ${key}.`);
  };
  return { rpe, state: chatState(rpe.client, CHAT) };
}

describe("the HUD's run line", () => {
  test("a turn already running when the page opens shows who is at work and its newest progress line, timed from its start", async () => {
    const { rpe, state } = opened(turnRead("running", [record(1, 1000, { kind: "run_started", run: "turn", lead: "author" }), record(2, 1100, { kind: "agent_started", definition: "scene-writer" })], ["Weighing the bell"]));
    await settle();
    expect(state.get().activity).toMatchObject({ state: "running", turn: "turn-1", label: "Weighing the bell", since: 1000 });
    expect(rpe.asked.find((c) => c.key === TURN)?.query).toEqual({ trace: "line" });
    state.stop();
  });

  test("a turn that failed while the page was closed says so with its reason, and what to do with the empty reply it left", async () => {
    const failed = turnRead("failed", [record(1, 1000, { kind: "run_started", run: "turn", lead: "author" }), record(2, 2000, { kind: "run_ended", outcome: { status: "failed", error: { code: "provider", detail: "The model could not be reached." } } })], [], "msg-empty");
    const { state } = opened(failed);
    await settle();
    const activity = state.get().activity;
    expect(activity).toMatchObject({ state: "failed", turn: "turn-1" });
    expect(activity?.label).toStartWith("The model's provider failed. The model could not be reached.");
    expect(activity?.label).toContain("Its empty reply stays in your chat");
    state.stop();
  });

  test("a turn kept to go on with offers Resume whenever the page reads the chat again, from the chat's halted list", async () => {
    // The turn was stopped; whichever page opened it last, a page that reads the chat afresh finds it on the halted list.
    const stopped = turnRead("stopped", [record(1, 1000, { kind: "run_started", run: "turn", lead: "author" }), record(2, 2000, { kind: "run_ended", outcome: { status: "stopped" } })]);
    const halted = { turn: "turn-1", message: "msg-9", cause: "stopped", at: 2100 } as HaltedTurn;
    const { state } = opened(stopped, [halted]);
    await settle();
    expect(state.get().activity).toMatchObject({ state: "failed", turn: "turn-1", label: "The turn was stopped before it finished. Its work is kept.", halted: { turn: "turn-1" } });
    state.stop();
    // Not on the list: no Resume.
    const gone = opened(stopped);
    await settle();
    expect(gone.state.get().activity).toBeNull();
    gone.state.stop();
  });

  test("a run the trace leaves going on that its turn no longer runs shows nothing; a turn that starts while the page is open shows at once", async () => {
    const { rpe, state } = opened(turnRead("stopped", [record(1, 1000, { kind: "run_started", run: "turn", lead: "author" })]));
    await settle();
    expect(state.get().activity).toBeNull();
    rpe.publish([{ kind: "trace", data: record(1, 5000, { kind: "run_started", run: "turn", lead: "author" }) } as unknown as Pick<LiveEvent, "kind" | "data">]);
    await settle();
    expect(state.get().activity).toMatchObject({ state: "running", label: "The Author is starting the turn", since: 5000 });
    state.stop();
  });

  test("while a model call of the turn streams, the line says whose it is and that it thinks or writes, until a progress line comes", async () => {
    const { rpe, state } = opened(null);
    await settle();
    const lead = { id: "lead-7", definition: "author" };
    const gm = { id: "gm-2", definition: "gm" };
    const said = (events: { kind: string; data: unknown }[]) => rpe.publish(events as unknown as Pick<LiveEvent, "kind" | "data">[]);
    said([{ kind: "trace", data: { ...record(1, 5000, { kind: "run_started", run: "turn", lead: "author" }), agent: lead } }]);
    said([{ kind: "delta", data: { run: "run-1", agent: "lead-7", call: 1, thinking: "The lamp first.", at: 5100 } }]);
    await settle();
    expect(state.get().activity?.label).toBe("The Author is thinking");
    said([
      { kind: "trace", data: { ...record(2, 5200, { kind: "agent_started", definition: "gm" }), agent: gm } },
      { kind: "delta", data: { run: "run-1", agent: "gm-2", call: 1, thinking: "A roll.", at: 5300 } },
    ]);
    await settle();
    expect(state.get().activity?.label).toBe("The GM is thinking");
    // Another run's call, a job's, says nothing of this turn's.
    said([{ kind: "delta", data: { run: "run-9", agent: "keeper-1", call: 1, text: "Kept.", at: 5400 } }]);
    await settle();
    expect(state.get().activity?.label).toBe("The GM is thinking");
    said([{ kind: "delta", data: { run: "run-1", agent: "lead-7", call: 2, text: "<reply>The", at: 5500 } }]);
    await settle();
    expect(state.get().activity?.label).toBe("The Author is writing");
    state.stop();
  });

  test("only the lead chooses the phase, open lanes count by handle and waiting takes priority across runs", async () => {
    const { state, rpe } = opened(null);
    await settle();
    const gm = { id: "g", definition: "gm", agentLane: "gm" };
    const other = { ...gm, id: "other" };
    const start = { definition: "gm", session: "s", connection: "c", model: "m", given: [] };
    const usage = { calls: 1, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 };
    const ask = { lane: "gm", tool: "write", callId: "w" };
    rpe.publish([
      trace(CHAT, 1, { kind: "run_started", run: "turn", lead: "author" }),
      trace(CHAT, 2, { kind: "agent_started", ...start }, gm),
      trace(CHAT, 3, { kind: "agent_started", ...start }, other),
      trace(CHAT, 4, { kind: "workflow", workflow: "one", by: "chosen", phase: "draft" }),
      trace(CHAT, 5, { kind: "workflow", workflow: "two", by: "chosen", phase: "fill" }),
      trace(CHAT, 6, { kind: "workflow", workflow: "group", by: "situation", phase: "ignored" }),
      trace(CHAT, 7, { kind: "workflow", workflow: "one", by: "chosen", phase: "other" }, gm),
      trace(CHAT, 8, { kind: "run_started", run: "stretch", lead: "gm" }, gm, "beside"),
      trace(CHAT, 9, { kind: "paused", call: 1 }, gm),
      trace(CHAT, 10, { kind: "paused", call: 1 }, other),
      trace(CHAT, 11, { kind: "resumed", call: 1, ms: 3 }, gm),
    ]);
    expect(runningWords(state.get().activity!)).toEqual({ text: "Fill · GM ×2 · +1 beside", warn: false });
    expect(elapsedText(-1400)).toBe("0 s");
    rpe.publish([
      trace(CHAT, 13, { kind: "approval_asked", ...ask, question: "q" }, gm),
      trace(CHAT, 12, { kind: "approval_asked", ...ask, lane: "cast", question: "j" }, other, "beside"),
      trace(CHAT, 14, { kind: "approval_asked", ...ask, question: "q" }, gm),
      trace(CHAT, 15, { kind: "approval_answered", ...ask, question: "old", answer: { go: true } }, gm),
      trace(CHAT, 16, { kind: "agent_ended", status: "done", usage }, gm),
    ]);
    expect(state.get().activity?.waiting).toEqual({ count: 2, first: "The GM · cast" });
    expect(runningWords(state.get().activity!).warn).toBe(true);
    rpe.publish([
      trace(CHAT, 17, { kind: "run_ended", outcome: { status: "stopped", released: false, usage } }, other, "beside"),
      trace(CHAT, 18, { kind: "approval_answered", ...ask, question: "q", answer: { go: true } }, gm),
      { kind: "reply", data: { run: "run-1", line: 1, progress: "Quay" } },
      { kind: "reply", data: { run: "other", line: 1, progress: "Wrong" } },
      { kind: "released", data: { run: "other", at: 19 } },
      trace("another", 20, { kind: "run_started", run: "turn", lead: "gm" }, gm, "other"),
    ]);
    expect(state.get().activity?.released).toBeFalsy();
    expect(state.get().activity?.label).toBe("Quay");
    expect(runningWords(state.get().activity!).text).toBe("Fill · GM");
    rpe.publish([{ kind: "released", data: { run: "run-1", at: 22 } }]);
    expect(state.get().activity?.released).toBe(true);
    rpe.publish([trace(CHAT, 23, { kind: "run_ended", outcome: { status: "released", released: true, usage } })]);
    expect(state.get().activity).toBeNull();
    state.stop();
  });

  test("recovery reads current sessions and approvals again even when the turn status is unchanged, then drops a late result", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const scope = { user: "quill", chat: CHAT, session: "s", turn: "turn-1" };
    const turn = turnRead("running", [record(1, 20, { kind: "run_started", lead: "author", run: "turn" })]);
    const late = Promise.withResolvers<unknown>();
    let round = 0;
    rpe.answer = (key) => {
      if (key === TURNS) return { turns: [{ id: turn.id, status: turn.status }] };
      if (key === HALTED) return { halted: [] };
      if (key === TURN) return { ...turn, chat: CHAT, onPath: true, message: "reply", runs: [{ run: "run-1", status: "running", timings: { ended: null, released: 35 }, reply: turn.reply }] };
      if (++round === 3) return late.promise;
      const sessions = round === 1 ? [{ agent: "crew", agentLane: "cast" }] : [];
      const waits = round === 1 ? [{ scope, agent: { id: "crew", definition: "gm" }, run: "run-1", wait: { on: "approval", id: "a", call: "c" }, since: 12 }] : [];
      return { runs: [{ scope, run: "run-1", what: "turn", sessions }], waits };
    };
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity).toMatchObject({ released: true, message: "reply", waiting: { count: 1 }, lanes: [{ lane: "cast", count: 1 }] });
    rpe.publish([], { from: 3, to: 7 });
    expect(state.get().activity?.cancellable).toBe(false);
    await settle();
    expect(state.get().activity?.waiting).toBeUndefined();
    expect(state.get().activity?.lanes).toBeUndefined();
    rpe.reset();
    await settle();
    state.stop();
    const last = state.get();
    late.resolve({ runs: [], waits: [] });
    await settle();
    expect(state.get()).toBe(last);
    expect(rpe.followers()).toBe(0);
  });

  test("a live run can precede its kept start, and an older recovery cannot change a later target", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    const scope = { user: "quill", chat: CHAT, turn: "turn-1", session: "s" };
    const lag = Promise.withResolvers<unknown>();
    const run = { run: "run-1", reply: { progress: ["Bell"] }, timings: { ended: null, released: null }, status: "running" };
    const turn = { ...turnRead("running", []), chat: CHAT, onPath: true, runs: [run], jobs: [{ id: "job", agent: "gm", scope, state: "asking" }] };
    let count = 0;
    rpe.answer = (key) => {
      if (key === TURNS) return { turns: [{ id: turn.id, status: "running" }] };
      if (key === HALTED) return { halted: [] };
      if (key === TURN) return ++count === 2 ? lag.promise : turn;
      return { runs: [{ run: run.run, scope, started: 10, what: "turn", sessions: [], held: false }], waits: [] };
    };
    const state = chatState(rpe.client, CHAT);
    await settle();
    expect(state.get().activity).toMatchObject({ label: "Bell", turn: "turn-1", since: 10, cancellable: true, waiting: { count: 1 } });
    rpe.reset();
    await settle();
    rpe.reset();
    rpe.publish([
      trace(CHAT, 1, { kind: "resumed", run: "turn", agents: [], after: "restart" }, undefined, "resumed", "turn-2"),
      { kind: "reply", data: { run: "resumed", line: 0, progress: "Tide" } },
      { kind: "job", data: { job: { id: "job", agent: "gm", scope, state: "done", brief: "", started: 5, startedBy: "user", usage: { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } } },
    ]);
    await settle();
    lag.resolve(turn);
    await settle();
    expect(state.get().activity).toMatchObject({ label: "Tide", turn: "turn-2", beside: 1, cancellable: true });
    expect(state.get().activity?.waiting).toBeUndefined();
    state.stop();
  });

  test("Stop refuses missing identity, another chat and a joined receipt without following it", async () => {
    const rpe = recordedRpe(CHAT, VIEW);
    rpe.answer = () => ({ joined: { turn: "old", joined: "new" } });
    const stop = (chatId: string, turn: string) => calls.serve({ type: "lre.cancel", chatId, turn }, { client: rpe.client, chat: () => CHAT, world: () => null, reality: () => null, looking: () => false });
    await expect(stop("elsewhere", "old")).rejects.toThrow();
    await expect(stop(CHAT, "")).rejects.toThrow();
    await expect(stop(CHAT, "old")).rejects.toThrow("joined");
    expect(rpe.asked).toEqual([{ key: "POST /api/v1/chats/:chat/turns/:turn/stop", chat: CHAT, turn: "old", singleAttempt: true, body: undefined }]);
  });

  test("every way a turn ends is said in the Turn page's words: the limit it reached and how far, the tries a provider was given, what was left", async () => {
    const { rpe, state } = opened(null);
    await settle();
    let seq = 0;
    const ended = async (outcome: Record<string, unknown>, after: { kind: string; data: unknown; at?: number }[] = []): Promise<string | null> => {
      rpe.publish([
        { kind: "trace", data: record(++seq, 1000 * seq, { kind: "run_started", run: "turn", lead: "author" }) },
        { kind: "trace", data: record(++seq, 1000 * seq, { kind: "run_ended", outcome: { released: false, usage: {}, ...outcome } }) },
        ...after,
      ] as unknown as Pick<LiveEvent, "kind" | "data">[]);
      await settle();
      return state.get().activity?.label ?? null;
    };
    const calls = { limit: "calls", per: "turn", max: 6, value: 6 };
    expect(await ended({ status: "released", released: true })).toBeNull();
    expect(await ended({ status: "stopped" })).toBeNull();
    expect(await ended({ status: "failed", error: { code: "failed", detail: "The session file could not be written." } })).toBe("The harness failed. The session file could not be written.");
    const limit = await ended({ status: "limit", limit: calls, error: { code: "limit", limit: calls } });
    expect(limit).toBe("Reached the limit on model calls in a turn: 6 of 6.");
    // The Turn page says the same of the same turn.
    expect(whyEnded({ code: "limit", limit: calls } as never, "limit")).toBe(limit);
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
    const empty = await ended({ status: "limit", limit: calls, error: { code: "limit", limit: calls } }, [{ kind: "empty_reply", data: { turn: "turn-1", off: true }, at: 99_000 }]);
    expect(empty).toStartWith("Reached the limit on model calls in a turn: 6 of 6. Its empty reply stays in your chat");
    state.stop();
  });
});
