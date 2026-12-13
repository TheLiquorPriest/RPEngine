// The Assistant's `runs` family: what is going on now, and the user's hand on it, as the Live page and a turn's card offer it
// (`src/turn/live-routes.ts`, `src/turn/routes.ts`, `src/turn/review.ts`): the runs at work with the questions waiting for the user's
// word, a turn's run stopped, held before its next call and let go, a word said to the lead of a turn's run, the user's yes or no to a
// write a lane set to Confirm is waiting on, and a turn that stopped before it finished read and gone on with, as the line under its
// reply offers it. The tools call the routes' own functions (`liveOps`, `turnOps.stop`, `turnOps.halted`, `turnOps.goOn`, `reviewOps`),
// so each does what the page's control does, as the user's own act. A job's run is stopped with owner_job_cancel.

import type { Effort, JsonObject, JsonValue } from "rp-harness/contract";
import type { Reply } from "../../iface/kit";
import { oneOf, TEXT, WHOLE, YES_NO } from "../../iface/kit";
import { JoinedTurnError } from "../../store";
import { liveOps } from "../../turn/live-routes";
import { reviewOps } from "../../turn/review";
import { shouldHideFigures, stripFigures } from "../figures";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";

/** The efforts a lead can be set to think at. */
const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** More of a turn's own limits, each a whole number: model calls, tokens sent, tokens written, rounds of tool calls, seconds. */
const MORE: JsonObject = { type: "object", properties: { calls: WHOLE, tokensIn: WHOLE, tokensOut: WHOLE, toolRounds: WHOLE, seconds: WHOLE } };

/** The more of a turn's limits an argument gives; none where it gives none. */
function moreOf(value: JsonValue | undefined): Record<string, number> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  for (const key of ["calls", "tokensIn", "tokensOut", "toolRounds", "seconds"]) {
    const n = value[key];
    if (typeof n === "number" && Number.isInteger(n) && n > 0) out[key] = n;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/**
 * Runs a tool's work on the routes' own functions. They refuse in words (a `RouteError`: a turn the chat does not have), and a turn that
 * was joined to another is answered as the fact it is, with the turn it joined; those are said to the model as the answer. Any other throw
 * is a fault, which the kit answers and logs.
 */
async function acting(call: AssistantCall, work: () => Promise<Reply>): Promise<Reply> {
  try {
    return await refusing(call, work);
  } catch (error) {
    if (error instanceof JoinedTurnError) return call.reply().line("turn_joined", { turn: error.turn, joined: error.joined }).data({ turn: error.turn, joined: error.joined }).fail();
    throw error;
  }
}

export const family: AssistantFamily = {
  name: "runs",
  tools: [
    {
      name: "runs_list",
      family: "turn-reads",
      tier: "read",
      replay: "safe",
      right: "sessions.read",
      properties: { chat: TEXT },
      required: [],
      example: {},
      async run(args, call) {
        const turns = call.deps.turns();
        const user = call.scope.user;
        const chat = text(args.chat);
        const runs = liveOps(turns).running(user, chat === "" ? undefined : chat);
        const questions = reviewOps(turns)
          .waiting(user)
          .filter((q) => chat === "" || q.chat === chat);
        const reply = call.reply();
        if (runs.length === 0 && questions.length === 0) return reply.line("runs_none");
        const held = runs.filter((r) => r.held).length;
        const hide = await shouldHideFigures(call);
        const runsData = hide ? stripFigures(plain(runs)) : plain(runs);
        const questionsData = hide ? stripFigures(plain(questions)) : plain(questions);
        return reply.line("runs_listed", { n: runs.length, one: runs.length === 1, held, anyHeld: held > 0, waiting: questions.length, oneQuestion: questions.length === 1 }).data({ runs: runsData, questions: questionsData });
      },
    },
    {
      name: "run_stop",
      asks: true,
      tier: "write",
      at: "chat",
      properties: { turn: TEXT },
      required: ["turn"],
      example: { turn: "a-turn-id" },
      async run(args, call) {
        const chat = chatOf(call);
        return await acting(call, async () => {
          const turn = text(args.turn);
          const done = await call.deps.services.turnReads?.().turns.stop(call.scope.user, chat, turn);
          if (done === undefined) return call.reply().line("not_given").fail();
          if (!done.stopped) return call.reply().line("run_not_going", { turn }).data({ chat, turn, stopped: false }).fail();
          // The turn's run is told to stop; what it had recorded stays, and a turn stopped before its reply's first word is dropped.
          return receipt(call.reply().line("run_stopped", { turn }).data({ chat, turn, stopped: true }), { changed: [`turn:${turn}`], changes: [] });
        });
      },
    },
    {
      name: "run_pause",
      tier: "write",
      at: "chat",
      properties: { turn: TEXT, resume: YES_NO },
      required: ["turn"],
      example: { turn: "a-turn-id" },
      async run(args, call) {
        const chat = chatOf(call);
        return await acting(call, async () => {
          const turn = text(args.turn);
          const resume = args.resume === true;
          const live = liveOps(call.deps.turns());
          const done = resume ? await live.resume(call.scope.user, chat, turn) : await live.pause(call.scope.user, chat, turn);
          if (!done.done) return call.reply().line(resume ? "run_not_held" : "run_not_going", { turn }).data({ chat, turn, done: false }).fail();
          return receipt(call.reply().line(resume ? "run_resumed" : "run_paused", { turn }).data({ chat, turn, done: true }), { changed: [`turn:${turn}`], changes: [] });
        });
      },
    },
    {
      name: "run_say",
      tier: "write",
      at: "chat",
      properties: { turn: TEXT, text: TEXT },
      required: ["turn", "text"],
      example: { turn: "a-turn-id", text: "Keep the scene in the lamp room." },
      async run(args, call) {
        const chat = chatOf(call);
        return await acting(call, async () => {
          const turn = text(args.turn);
          const said = typeof args.text === "string" ? args.text : "";
          const done = await liveOps(call.deps.turns()).say(call.scope.user, chat, turn, said);
          if (!done.done) return call.reply().line("run_not_say", { turn }).data({ chat, turn, done: false }).fail();
          return receipt(call.reply().line("run_said", { turn }).data({ chat, turn, done: true }), { changed: [`turn:${turn}`], changes: [] });
        });
      },
    },
    {
      name: "approval_answer",
      tier: "write",
      properties: { approval: TEXT, go: YES_NO, reason: TEXT },
      required: ["approval", "go"],
      example: { approval: "an-approval-id", go: true },
      async run(args, call) {
        return await refusing(call, async () => {
          const approval = text(args.approval);
          const go = args.go === true;
          const reason = text(args.reason);
          const done = await reviewOps(call.deps.turns()).answer(call.scope.user, approval, { go, ...(go || reason === "" ? {} : { reason }) });
          const reply = call.reply();
          if (!done.answered) return reply.line(done.state === "settled" ? "approval_settled" : "approval_unknown", { approval }).data({ approval, answered: false, state: done.state }).fail();
          // The answer is kept as the user gave it and reaches the agent that waits; the page has no Undo of it.
          return receipt(reply.line(go ? "approval_yes" : "approval_no", { approval }).data({ approval, answered: true, go }), { changed: [`approval:${approval}`], changes: [] });
        });
      },
    },
    {
      name: "chat_settle",
      tier: "write",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const chat = chatOf(call);
        return await acting(call, async () => {
          const turns = call.deps.services.turnReads?.().turns;
          if (turns === undefined) return call.reply().line("not_given").fail();
          // Settle now: a run on the chat's newest turn that writes nothing into the chat; a refusal is told in the turn-errors part's words.
          const settling = await turns.settle(call.scope.user, chat);
          return receipt(call.reply().line("settle_begun", { turn: settling.turn, run: settling.run }).data({ chat, turn: settling.turn, run: settling.run }), { changed: [`turn:${settling.turn}`], changes: [] });
        });
      },
    },
    {
      name: "turn_halted",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT },
      required: [],
      example: {},
      async run(args, call) {
        const chat = chatOf(call);
        return await acting(call, async () => {
          const turns = call.deps.services.turnReads?.().turns;
          if (turns === undefined) return call.reply().line("not_given").fail();
          const turn = text(args.turn);
          const { halted } = await turns.halted(call.scope.user, chat, turn === "" ? undefined : turn);
          if (halted.length === 0) return call.reply().line("turn_halted_none", turn === "" ? {} : { turn }).data({ chat, halted: [] });
          return call.reply().line("turn_halted_listed", { n: halted.length, one: halted.length === 1 }).data({ chat, halted: plain(halted) });
        });
      },
    },
    {
      name: "turn_go_on",
      tier: "write",
      at: "chat",
      properties: { turn: TEXT, connection: TEXT, model: TEXT, effort: oneOf(EFFORTS), from: WHOLE, more: MORE },
      required: ["turn"],
      example: { turn: "a-turn-id", connection: "Spare" },
      async run(args, call) {
        const chat = chatOf(call);
        return await acting(call, async () => {
          const turns = call.deps.services.turnReads?.().turns;
          if (turns === undefined) return call.reply().line("not_given").fail();
          const turn = text(args.turn);
          const connection = text(args.connection);
          const model = text(args.model);
          const effort = text(args.effort);
          const from = typeof args.from === "number" && Number.isInteger(args.from) ? args.from : undefined;
          const more = moreOf(args.more);
          const answer = await turns.goOn(call.scope.user, chat, turn, {
            ...(connection === "" ? {} : { connection }),
            ...(model === "" ? {} : { model }),
            ...(effort === "" ? {} : { effort: effort as Effort }),
            ...(from === undefined ? {} : { from }),
            ...(more === undefined ? {} : { more }),
          });
          if (!("started" in answer)) return call.reply().line("turn_go_on_refused", { turn, is: { [answer.refused.replace("-", "_")]: true }, ...("call" in answer ? { call: answer.call } : {}), ...("words" in answer ? { words: answer.words } : {}) }).data({ chat, turn, answer: plain(answer) }).fail();
          return receipt(call.reply().line("turn_go_on_started", { turn, ...(connection === "" ? {} : { connection }), ...(from === undefined ? {} : { from }), keep: answer.started.shown === "keep" }).data({ chat, turn, started: plain(answer.started) }), { changed: [`turn:${turn}`], changes: [] });
        });
      },
    },
  ],
};
