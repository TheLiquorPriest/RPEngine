// The Assistant uses the same owner controls as Live. A command names the
// user's selected work and, for a question, its exact agent, call and revision.
import { RouteError } from "../../app";
import type { SteerPress } from "../../shared/steer";
import { livePress, ownerScope } from "../../turn/auth-scope";
import { steerOps } from "../../turn/rooms/controls";
import type { SteerAction } from "../../turn/rooms/controls";
import type { Effort, JsonObject, JsonValue } from "rp-harness/contracts";
type RunView = Parameters<typeof livePress>[0];
import type { Reply } from "../../iface/kit";
import { oneOf, TEXT, WHOLE, YES_NO } from "../../iface/kit";
import { JoinedTurnError } from "../../store";
import { liveOps } from "../../turn/live-routes";
import { reviewOps } from "../../turn/review";
import { shouldHideFigures, stripFigures } from "../figures";
import { type AssistantCall, type AssistantFamily, isTalk, receipt } from "../kit";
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

const TARGETS = { turn: TEXT, run: TEXT, session: TEXT, lane: TEXT };
const targets = ["turn", "run", "session", "lane"] as const;

async function privateCall(call: AssistantCall) {
  return !call.company && (isTalk(call.scope) || !!(await call.deps.turns().receipts.scopeOf(call.scope.user,call.scope.session))) && !call.scope.turn && call.scope.user === call.deps.app.auth.owner
    && call.agent.definition === "assistant" && !call.signal.aborted;
}

function direct(call: AssistantCall, action: SteerAction, press?: SteerPress) {
  const service = steerOps(call.deps.turns());
  if (!press) return service.tool(call.scope.user, call.signal, action);
  const mandate = { ...ownerScope(call.scope).grant, part:call.scope.session };
  return service.assistant(call.scope.user, mandate, action, press, call.signal);
}

function observe(call: AssistantCall, view: RunView): SteerPress {
  return { op: call.callId, ...livePress(view) };
}

function runsIn(call: AssistantCall) {
  return liveOps(call.deps.turns()).running(call.scope.user, chatOf(call)).filter(r => r.scope.user === call.scope.user);
}

function leads(call: AssistantCall, view: RunView, turn = view.scope.turn) {
  if (!turn || turn !== view.scope.turn || view.what === "job" || view.what === "talk") return false;
  const active = call.deps.turns().runs.running(call.scope.user, turn);
  return active?.chat === call.chat && active.traceRun === view.run;
}

function stopRun(view: RunView): SteerAction | undefined {
  const { run, scope, what, sessions } = view;
  switch (what) {
    case "turn": return { kind: "stopTurn", run };
    case "job": return { kind: "cancelJob", job: run, run };
    case "talk": return { kind: "stopTalk", run, session: scope.session };
    case "stretch": return sessions.length === 1 ? { kind: "stopStretch", run, key: sessions[0].key } : undefined;
  }
}

async function control(args: JsonObject, call: AssistantCall, stop: boolean) {
  const named = targets.filter(k => args[k] !== undefined);
  if (!(await privateCall(call))) return call.reply().line("run_private").fail();
  if (named.length !== 1 || !text(args[named[0]])) return call.reply().line("run_target").fail();
  const [key] = named;
  const id = text(args[key]);
  const chat = chatOf(call);
  const { user } = call.scope;
  const turns = call.deps.turns();
  const resume = !stop && args.resume === true;
  let action: SteerAction | undefined;
  let press: SteerPress | undefined;
  if (key === "turn" || key === "run") {
    if (key === "turn") {
      const row = await turns.store.user(user).turn(id);
      if (!row || row.chat !== chat) throw new RouteError(404, `Chat ${chat} has no turn ${id}.`);
      if (row.joined) throw new JoinedTurnError(id, row.joined);
    }
    const matches = runsIn(call).filter(r => key === "run" ? r.run === id : leads(call, r, id));
    if (matches.length !== 1) return key === "turn" ? call.reply().line("run_not_going", { turn: id })
      .data({ chat, turn: id, ...(stop ? { stopped: false } : { done: false }) }).fail() : call.reply().line("run_missing").fail();
    const [view] = matches;
    press = observe(call, view);
    action = stop ? (leads(call, view) ? { kind: "stopTurn", run: view.run } : stopRun(view)) : key === "turn" ? { kind: resume ? "letGoTurn" : "pauseTurn", chat, turn: id }
      : { kind: resume ? "letGo" : "pause", run: id };
    if (action?.kind === "stopTurn") press.confirmTurn = view.scope.turn;
    if (action?.kind === "stopStretch") press.sessionIncarnation = view.sessions[0].stretch;
  } else if (key === "session") {
    action = { kind: stop ? "stopSession" : resume ? "letGoSession" : "pauseSession", chat, key: id };
  } else {
    action = { kind: stop ? "stopLane" : resume ? "letGoLane" : "pauseLane", chat, lane: id };
  }
  if (!action) return call.reply().line("run_missing").fail();
  const result = await direct(call,action,press);
  const done = result.done === true;
  const reply = call.reply();
  if (key === "turn") {
    reply.line(done ? stop ? "run_stopped" : resume ? "run_resumed" : "run_paused" : resume ? "run_not_held" : "run_not_going",
      { turn: id }).data({ chat, turn: id, ...(stop ? { stopped: done } : { done }) }).data(plain(result));
  } else {
    reply.line(done ? "run_control" : "run_missing", { id, stop, resume, pause: !stop && !resume })
      .data(plain({ chat, [key]: id, ...result }));
  }
  return done ? receipt(reply, { changed: [`${key}:${id}`], changes: [] }) : reply.fail();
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
        const questions = (await reviewOps(turns).waiting(user)).filter((q) => chat === "" || q.chat === chat);
        const sessions = runs.flatMap(r => r.sessions.map(s => ({ ...s, chat: r.scope.chat, run: r.run })));
        const asks = runs.flatMap(r => (r.asking ?? []).filter(q => q.run === r.run && q.state === "open")
          .map(q => ({ ...q, kind: r.waits?.some(w => w.reason.on === "approval" && w.reason.id === q.id) ? "approval" : "player", chat: r.scope.chat, agent: q.agent.id })));
        const items = [...asks, ...questions.map(q => ({ ...q, kind: "approval" }))];
        const reply = call.reply();
        if (runs.length === 0 && !items.length) return reply.line("runs_none").data({ runs: [], sessions: [], asks: [], questions: [], items: [] });
        const held = runs.filter(r => r.held).length;
        const data = plain({ runs, sessions, asks, questions, items });
        return reply.line("runs_listed", { n: runs.length, one: runs.length === 1, held, anyHeld: held > 0,
          waiting: items.length, oneQuestion: items.length === 1 }).data(await shouldHideFigures(call) ? stripFigures(data) : data);
      },
    },
    {
      name: "run_stop", asks: true, tier: "write", at: "chat",
      properties: TARGETS, required: [], example: { turn: "a-turn-id" },
      run: (args, call) => acting(call, () => control(args, call, true)),
    },
    {
      name: "run_pause", asks: true, tier: "write", at: "chat",
      properties: { ...TARGETS, resume: YES_NO }, required: [], example: { turn: "a-turn-id" },
      run: (args, call) => acting(call, () => control(args, call, false)),
    },
    {
      name: "run_say", asks: true, tier: "write", at: "chat",
      properties: { ...TARGETS, to: TEXT, text: TEXT, urgent: YES_NO, wake: YES_NO },
      required: ["text"], example: { to: "@gm", text: "Keep the scene in the lamp room." },
      async run(args, call) {
        return acting(call, async () => {
          if (!(await privateCall(call))) return call.reply().line("run_private").fail();
          const chat = chatOf(call);
          const named = targets.filter(k => args[k] !== undefined);
          const words = typeof args.text === "string" ? args.text : "";
          if (!words.trim() || named.length > 1 || named.some(k => !text(args[k]))) return call.reply().line("run_target").fail();
          const key = named[0];
          const id = text(args[key]);
          let to = text(args.to);
          let press: SteerPress | undefined;
          let turn: string | undefined;
          if (key === "session") {
            if (to && to !== "@" + id) return call.reply().line("run_target").fail();
            to = "@" + id;
          } else if (key) {
            const matches = runsIn(call).filter(v => key === "turn" ? leads(call, v, id)
              : key === "run" ? v.run === id : v.agents.some(a => a.agentLane === id));
            if (matches.length !== 1) return call.reply().line("run_missing").fail();
            const [view] = matches;
            if (key === "lane") {
              const recipients = view.agents.filter(a => a.agentLane === id && (!to || to === "@" + (a.key ?? a.definition)));
              if (recipients.length !== 1) return call.reply().line("run_target").fail();
              to = "@" + (recipients[0].key ?? recipients[0].definition);
            }
            if (!to && !leads(call, view) && view.what === "stretch" && view.sessions.length === 1) to = "@" + view.sessions[0].key;
            if (leads(call, view)) turn = view.scope.turn;
            press = observe(call, view);
            if (to.startsWith("@")) press.sessionIncarnation = view.sessions.find(s => s.key === to.slice(1))?.stretch;
          }
          const action: SteerAction | undefined = to ? { kind: "tell", chat, to, text: words,
            urgent: args.urgent === true, wake: args.wake === true } : turn ? { kind: "sayTurn", chat, turn, text: words } : undefined;
          if (!action) return call.reply().line("run_target").fail();
          const result = await direct(call,action,press);
          const reply = call.reply().line(!result.done ? "run_missing" : to ? "run_sent" : "run_said", { turn, to })
            .data(plain({ chat, turn, to, ...result }));
          return result.done ? receipt(reply, { changed: [turn ? "turn:" + turn : "recipient:" + to], changes: [] }) : reply.fail();
        });
      },
    },
    {
      name: "ask_answer", asks: true, tier: "write", at: "chat",
      properties: { run: TEXT, agent: TEXT, call: TEXT, text: TEXT }, required: ["run", "agent", "call", "text"],
      example: { run: "a-run-id", agent: "author-1", call: "a-call-id", text: "Keep the door open." },
      async run(args, call) {
        return acting(call, async () => {
          if (!(await privateCall(call))) return call.reply().line("run_private").fail();
          const run = text(args.run), agent = text(args.agent), id = text(args.call);
          const views = runsIn(call).filter(r => r.run === run);
          const asks = views.length === 1 ? views[0].asking?.filter(q => q.run === run && q.agent.id === agent && q.call === id && q.state === "open") : [];
          if (asks?.length !== 1 || typeof args.text !== "string") return call.reply().line("ask_missing").fail();
          const [ask] = asks;
          const result = await direct(call,
            { kind: "answer", run, agent, call: id, question: ask.id, text: args.text }, observe(call, views[0]));
          const reply = call.reply().line(result.done ? "ask_sent" : "ask_missing", { agent })
            .data(plain({ run, agent, call: id, answered: result.done, ...result }));
          return result.done ? receipt(reply, { changed: ["ask:" + ask.id], changes: [] }) : reply.fail();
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
          if (!(await privateCall(call))) return call.reply().line("run_private").fail();
          const turns = call.deps.turns();
          const target = await turns.store.db.get<{ chat: string; job: string | null; state: string }>(
            'SELECT chat, job, state FROM approval WHERE "user" = $1 AND id = $2',
            [call.scope.user, approval],
          );
          const gates = runsIn(call).flatMap(view => (view.waits ?? []).flatMap(w =>
            "agent" in w && w.reason.on === "approval" && w.reason.id === approval && !w.ended ?
              [{view,agent:w.agent.id,task:w.reason.call}] : []));
          const gate = gates.length === 1 ? gates[0] : undefined;
          const done = !target && gate ? await direct(call,{ kind:"answer",run:gate.view.run,agent:gate.agent,call:gate.task,
            question:approval,text:reason,approved:go },observe(call,gate.view)) :
            target?.state === "waiting" ? await steerOps(turns).tool(call.scope.user, call.signal, {
            kind: "approval", id: approval, ...(target.job ? { job: target.job } : { chat: target.chat }),
            answer: { go, ...(go || !reason ? {} : { reason }) },
          }) : { answered: false, settled: !!target };
          const reply = call.reply();
          if (!done.answered) return reply.line(done.settled ? "approval_settled" : "approval_unknown", { approval }).data({ approval, answered: false, state: done.settled ? "settled" : "unknown" }).fail();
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
