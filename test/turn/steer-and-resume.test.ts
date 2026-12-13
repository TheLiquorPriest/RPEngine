// In-flight turn steer (`POST /api/v1/chats/:chat/turns/:turn/say`) and Resume-With-Steer
// (`POST /api/v1/chats/:chat/turns/:turn/go-on` with optional `say`):
// 1. `/turns/:turn/say` routes through `harness.live.tell(..., "@<lead>", text, { turn, wake: true, urgent: true })`
//    first (reaching Pi Durable standing leads even when `traceRun` is null), falling back to legacy `live.say`
//    only for non-standing leads where `live.tell` returns `false`.
// 2. `/turns/:turn/go-on` with `{ say }` queues steer words to `@<lead>` before starting the resumed generation
//    (`wake: false, urgent: halted.parked === true`), and falls back to `live.say` on start when non-standing.
// Every name and word here is invented.

import { afterEach, expect, test } from "bun:test";
import type { Harness, ResumableTurn, ResumeOptions } from "rp-harness/contract";
import type { GoOnReply } from "../../src/shared/api";
import type { ResumeSeam } from "../../src/turn/resume";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const FAILS = { pieces: [], end: { error: "UPSTREAM-WORDS The relay closed the stream." } };
const NO_RETRIES = "calls:\n  retries: 0\n";

test("POST /turns/:turn/say routes through harness.live.tell with wake and urgent, returns false on blank text, and falls back to live.say for non-standing leads", async () => {
  const b = await openTurnBed({ answers: [replying("The lamp turns.")] });
  beds.push(b);

  b.host.send(CHAT, "I climb the stairs.");
  const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const turn = (await settledTurn(b, gen.generationId!)).id;

  const tells: Array<{ user: string; chat: string; to: string; words: string; options?: Record<string, unknown> }> = [];
  const legacySays: Array<{ user: string; run: string; words: string }> = [];
  const origTell = b.turns.harness.live.tell.bind(b.turns.harness.live);
  const origSay = b.turns.harness.live.say.bind(b.turns.harness.live);

  let tellResult: "at-work" | "inbox" | "woken" | "window" | false = "at-work";
  b.turns.harness.live.tell = async (user, chat, to, words, options) => {
    tells.push({ user, chat, to, words, options: options as Record<string, unknown> | undefined });
    return tellResult;
  };
  b.turns.harness.live.say = (user, run, words) => {
    legacySays.push({ user, run, words });
    return true;
  };

  try {
    // Unknown turn still 404s.
    const missing = await b.page("POST", `/api/v1/chats/${CHAT}/turns/no-such-turn/say`, { text: "Keep it brief." });
    expect(missing.status).toBe(404);

    // Blank text returns { done: false } without calling tell or say.
    const blank = await b.page<{ done: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/say`, { text: "   " });
    expect(blank.status).toBe(200);
    expect(blank.body).toEqual({ done: false });
    expect(tells).toHaveLength(0);

    // Even when `traceRun` is null (turn not in-memory running), standing tell still succeeds.
    const steered = await b.page<{ done: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/say`, { text: "Keep the scene in the stairwell." });
    expect(steered.status).toBe(200);
    expect(steered.body).toEqual({ done: true });
    expect(tells).toEqual([
      {
        user: USER,
        chat: CHAT,
        to: "@author",
        words: "Keep the scene in the stairwell.",
        options: { turn, wake: true, urgent: true },
      },
    ]);
    expect(legacySays).toHaveLength(0);

    // Non-standing fallback: when tell returns false and no live traceRun is active, returns { done: false }.
    tellResult = false;
    const noRun = await b.page<{ done: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/say`, { text: "Fallback note." });
    expect(noRun.status).toBe(200);
    expect(noRun.body).toEqual({ done: false });
    expect(legacySays).toHaveLength(0);
  } finally {
    b.turns.harness.live.tell = origTell;
    b.turns.harness.live.say = origSay;
  }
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
