// §5.1. Page transport for exact live observations and their receipts.
// Older bodyless controls repeat the observation in the query instead.
import type { CommandReceipt } from "../../app/host-contracts";
import { effort, type Exactly, type Holds, type Infer, route, RouteError, shape } from "../../app";
import type { SteerPress, SteerReply } from "../../shared/steer";
import type { Turns } from "../lane";

const id = shape.text({ blank: false });
const opt = shape.optional;
const flag = shape.yesNo();
const pins = { run: opt(id), turn: opt(id), attempt: opt(id), sessionIncarnation: opt(id), confirmTurn: opt(id) };
export const pressShape = shape.named("SteerPress", "The observation and operation selected on the page.", shape.object({
  op: id, generation: id, rev: id, epoch: id, chat: shape.nullable(id), ...pins,
}));
export const receiptShape = shape.named("CommandReceipt", "The recorded outcome of an owner control.", shape.object({
  op: id, requested: shape.oneOf("answerJob", "cancelJob", "stopTalk", "closeTalk", "letGoItems", "handoff",
    "pauseLane", "letGoLane", "stopLane", "pauseSession", "letGoSession", "stopSession",
    "pause", "letGo", "pauseTurn", "letGoTurn", "stopTurn", "pauseJob", "letGoJob",
    "say", "tell", "answer", "retry", "runOn", "approval", "forgetStanding"),
  argsDigest: id, observed: id, generation: id, target: shape.text(), affected: shape.list(id), survivors: shape.list(id),
  state: shape.oneOf("requested", "pending", "effective", "refused", "uncertain"),
  reason: opt(shape.text()), event: opt(id), effectiveAt: opt(shape.number()),
}));
const reply = shape.named("SteerReply", "The receipt and any confirmed result.", shape.object({
  receipt: receiptShape, done: opt(flag), answered: opt(flag), settled: opt(flag), did: opt(shape.nullable(shape.oneOf("now", "again"))),
  became: opt(shape.nullable(shape.oneOf("at-work", "inbox", "woken", "window"))),
}));
type ReceiptMirror = Holds<Exactly<Infer<typeof receiptShape>, CommandReceipt>>;
type PressMirror = Holds<Exactly<Infer<typeof pressShape>, SteerPress>>;
type ReplyMirror = Holds<Exactly<Infer<typeof reply>, SteerReply>>;

export const pressQuery = { op: opt(id), generation: opt(id), rev: opt(id), epoch: opt(id), ...pins };
export const jobPressQuery = { ...pressQuery, chat: opt(id) };
export const { turn: _turn, ...turnPressQuery } = pressQuery;
export function queryPress(query: Partial<Omit<SteerPress, "chat">> & { chat?: string }, chat = query.chat ?? null, turn = query.turn): SteerPress | undefined {
  if (!Object.keys(query).length) return;
  const { op, generation, rev, epoch } = query;
  if (!op || !generation || !rev || !epoch) throw new RouteError(400, "invalid");
  return { ...query, op, generation, rev, epoch, chat, ...(turn !== undefined && { turn }) };
}

export function steerRoutes(turns: Turns) {
  const ops = steerOps(turns);
  const post = { method: "POST", access: "page", group: "live", reply } as const;
  const press = pressShape;
  const body = shape.object({ press });
  const controls = ["pause", "resume", "stop"] as const;
  return [
    route({
      method: "GET", path: "/api/v1/live/receipts/:op", access: "page", group: "live",
      does: "Reads one control receipt without sending the command again.", reply: shape.object({ receipt: receiptShape }),
      handle: call => ops.receipt(call, call.params.op),
    }),
    route({
      ...post, path: "/api/v1/chats/:chat/say", takesChat: false, does: "Sends words to the selected session or window.",
      body: shape.object({ press, to: id, text: id, urgent: opt(flag), wake: opt(flag) }),
      handle: call => {
        const { press, ...words } = call.body;
        return ops.page(call, { kind: "tell", chat: call.params.chat, ...words }, press);
      },
    }),
    ...controls.map(action => route({
      ...post, path: `/api/v1/chats/:chat/sessions/:session/${action}`, body,
      does: "Controls the selected standing session.",
      handle: call => ops.page(call, { kind: action === "pause" ? "pauseSession" : action === "resume" ? "letGoSession" : "stopSession",
        chat: call.params.chat, key: call.params.session }, call.body.press),
    })),
    ...controls.map(action => route({
      ...post, path: `/api/v1/chats/:chat/lanes/:lane/${action}`, takesChat: false, body,
      does: "Controls the selected lane.",
      handle: call => ops.page(call, { kind: action === "pause" ? "pauseLane" : action === "resume" ? "letGoLane" : "stopLane",
        chat: call.params.chat, lane: call.params.lane }, call.body.press),
    })),
    ...(["pause", "resume"] as const).map(action => route({
      ...post, path: `/api/v1/runs/:run/${action}`, body, does: "Changes only the hold on this run.",
      handle: call => ops.page(call, { kind: action === "pause" ? "pause" : "letGo", run: call.params.run }, call.body.press),
    })),
    route({
      ...post, path: "/api/v1/runs/:run/stop", does: "Stops the selected execution through its owner.",
      body: shape.union(
        shape.object({ press, kind: shape.literal("turn") }), shape.object({ press, kind: shape.literal("job"), job: id }),
        shape.object({ press, kind: shape.literal("talk"), session: id }), shape.object({ press, kind: shape.literal("stretch"), key: id }),
      ),
      handle: call => {
        const { run } = call.params;
        const { body } = call;
        switch (body.kind) {
          case "turn": return ops.page(call, { kind: "stopTurn", run }, body.press);
          case "job": return ops.page(call, { kind: "cancelJob", run, job: body.job }, body.press);
          case "talk": return ops.page(call, { kind: "stopTalk", run, session: body.session }, body.press);
          case "stretch": return ops.page(call, { kind: "stopStretch", run, key: body.key }, body.press);
        }
      },
    }),
    route({
      ...post, path: "/api/v1/runs/:run/agents/:agent/retry", body, does: "Retries the selected attempt if still eligible.",
      handle: call => ops.page(call, { kind: "retry", ...call.params }, call.body.press),
    }),
    route({
      ...post, path: "/api/v1/runs/:run/agents/:agent/runs-on", does: "Changes the next requests of this agent in this run.",
      body: shape.object({ press, connection: opt(id), model: opt(id), effort: opt(effort) }),
      handle: call => {
        const { press, ...on } = call.body;
        return ops.page(call, { kind: "runOn", ...call.params, on }, press);
      },
    }),
    route({
      ...post, path: "/api/v1/runs/:run/agents/:agent/answer", does: "Answers one open player question.",
      body: shape.object({ press, question: id, call: id, text: shape.text() }),
      handle: call => {
        const { press, ...answer } = call.body;
        return ops.page(call, { kind: "answer", ...call.params, ...answer }, press);
      },
    }),
  ];
}

import type { CallAuth } from "../../app";
import type { JobView, Ref } from "../../shared/api";
import type { ApprovalAnswer, JobAnswer, RunOnChange } from "../../app/host-contracts";
import { digest, same } from "../evidence/scope";
import { authenticated, livePress, turnAttempt, ownerScope } from "./board-compat";
import { jobPoint } from "../job-record";
export type SteerAction =
  | { kind: "pauseTurn" | "letGoTurn"; chat: string; turn: string }
  | { kind: "sayTurn"; chat: string; turn: string; text: string }
  | { kind: "tell"; chat: string; to: string; text: string; urgent?: boolean; wake?: boolean }
  | { kind: "pauseSession" | "letGoSession" | "stopSession"; chat: string; key: string }
  | { kind: "pauseLane" | "letGoLane" | "stopLane"; chat: string; lane: string }
  | { kind: "pause" | "letGo" | "stopTurn"; run: string }
  | { kind: "stopTalk"; run: string; session: string }
  | { kind: "stopStretch"; run: string; key: string }
  | { kind: "retry"; run: string; agent: string }
  | { kind: "runOn"; run: string; agent: string; on: RunOnChange }
  | { kind: "answer"; run: string; agent: string; question: string; call: string; text: string }
  | { kind: "approval"; id: string; answer: ApprovalAnswer } & ({ chat: string } | { job: string })
  | { kind: "cancelJob" | "holdJob" | "pauseJob" | "letGoJob"; job: string; run?: string }
  | { kind: "sayJob"; job: string; text: string }
  | { kind: "answerJob"; job: string; answer: JobAnswer; question?: string; questionRev?: string };

export interface SteerCall {
  user: string;
  auth: CallAuth;
  signal: AbortSignal;
}

function check(value: unknown, code = "stale"): asserts value {
  if (!value) throw new RouteError(code === "forbidden" ? 403 : code === "unavailable" ? 503 : code === "invalid" ? 400 : 409, code);
}

export type SteerContext = { call: SteerCall; press?: SteerPress } | { mandate: Ref; press: SteerPress };
export function relaySteer(turns: Turns, user: string, action: SteerAction, context?: SteerContext) {
  check(context, "forbidden");
  const service = steerOps(turns);
  if ("mandate" in context) return service.assistant(user, context.mandate, action, context.press);
  check(context.call.user === user, "forbidden");
  return service.page(context.call, action, context.press);
}

export function recorded(turns: Turns, user: string, op: string): SteerReply | undefined {
  const prior = turns.store.db.query<{ value: string }, [string, string]>(
    "SELECT value FROM kv WHERE user=? AND key=?").get(user, "turn.control." + op);
  if (prior) return JSON.parse(prior.value);
}

export function steerOps(turns: Turns) {
  const { app, harness, runs } = turns;
  function current({ user, auth, signal }: Omit<SteerCall, "auth"> & { auth?: CallAuth }) {
    signal.throwIfAborted();
    check(user && app.auth.owner === user && app.config.lumiverse.user === user && (!auth || authenticated(app, auth)), "forbidden");
    check(!app.builds.barred && !app.builds.stopping.aborted);
  }
  async function execute(call: Omit<SteerCall, "auth"> & { auth?: CallAuth }, a: SteerAction, p?: SteerPress): Promise<SteerReply> {
    current(call);
    const { user } = call;
    const op = p?.op ?? crypto.randomUUID(), argsDigest = digest([user, a, p ?? null]);
    const previous = recorded(turns, user, op);
    if (previous) {
      check(previous.receipt.argsDigest === argsDigest, "conflict");
      return previous;
    }
    const job = "job" in a ? jobPoint(turns.store, user, a.job, app.config.live.boardReadBytes) : undefined;
    const run = ("run" in a && a.run) || p?.run || ("turn" in a && runs.running(user, a.turn)?.id);
    const view = harness.live.running(user).find(r => r.run === run);
    const held = view && turnAttempt(runs, view);
    const chat = "chat" in a ? a.chat : view?.scope.chat ?? job?.job.scope.chat;
    if (chat) check(turns.store.user(user).chat(chat)?.deleted === null, "forbidden");
    if (view) check(view.scope.chat === chat && (!("turn" in a) || view.scope.turn === a.turn));
    const scope = job && ownerScope(job.job.scope);
    const observed = view ? livePress(view, call.auth ? held : undefined) : job && scope && {
      chat: chat ?? null, turn: job.job.scope.turn, run: job.job.target?.run, generation: job.job.target?.generation ?? scope.generation,
      epoch: scope.path.epoch, rev: job.job.target?.rev ?? job.stamp, attempt: job.job.target?.generation ?? scope.generation };
    const target = "job" in a ? a.job : "id" in a ? a.id : "turn" in a ? a.turn : "key" in a ? a.key :
      "to" in a ? a.to : "lane" in a ? a.lane : a.run;
    const validate = () => {
      current(call);
      if (job) check(job.current());
      if (view) check(same(view, harness.live.running(user).find(r => r.run === run)));
      if (p) {
        check(observed && p.chat === observed.chat && p.turn === observed.turn && p.run === observed.run
          && p.generation === observed.generation && p.rev === observed.rev && p.epoch === observed.epoch && p.attempt === observed.attempt);
        if (p.sessionIncarnation) check(view?.sessions.some(s => s.stretch === p.sessionIncarnation &&
          (!("key" in a) || s.key === a.key) && (a.kind !== "tell" || s.key === a.to.replace(/^@/, ""))));
      }
      if (a.kind === "stopTurn") check(held && held.turn === p?.confirmTurn && runs.running(user, held.turn) === held);
    };
    const requested = a.kind === "sayJob" || a.kind === "sayTurn" ? "say" : a.kind === "holdJob" ? "pauseJob"
      : a.kind === "stopStretch" ? "stopSession" : a.kind;
    const receipt: CommandReceipt = { requested, target, op, argsDigest, observed: observed?.rev ?? argsDigest,
      generation: observed?.generation ?? op, state: "uncertain", affected: [], survivors: [] };
    const reply: SteerReply = { receipt };
    validate();
    const key = "turn.control." + op;
    if (p) await turns.writes.run(db => {
      validate();
      check(db.run("INSERT OR IGNORE INTO kv(user,key,value) VALUES(?,?,?)", [user, key, JSON.stringify(reply)]).changes, "conflict");
    }, "reserving a control", call.signal);
    validate();
    switch (a.kind) {
      case "stopTurn": reply.done = !!held && await turns.lane.stop(user, held.turn); break;
      case "holdJob": case "pauseJob": case "letGoJob":
        reply.done = !("refused" in await harness.jobs[a.kind === "letGoJob" ? "letGo" : "hold"](user,a.job)); break;
      case "pauseSession": case "letGoSession": case "stopSession":
        reply.done = await harness.live[a.kind](user,a.chat,a.key); break;
      case "stopStretch": reply.done = !!held && await harness.live.stopSession(user,held.chat,a.key); break;
      case "pauseTurn": case "letGoTurn": case "pause": case "letGo":
        reply.done = !!held?.lead && await harness.live[a.kind.startsWith("pause") ? "pauseSession" : "letGoSession"](user,held.chat,held.lead); break;
      case "cancelJob": reply.done = !("refused" in await harness.jobs.cancel(user, a.job)); break;
      case "sayTurn": case "tell": {
        const actor = a.kind === "tell" ? a.to : held?.lead;
        check(actor && a.text.trim(), "invalid");
        reply.done = !!await harness.live.tell(user, a.chat, actor, a.text, a.kind === "tell" ? a : undefined);
        if (reply.done) reply.became = a.kind === "tell" && a.wake === false ? "inbox" : "woken";
        break;
      }
      case "approval": {
        const answer = await turns.approvals.answer(user, a.id, a.answer);
        reply.done = reply.answered = answer.ok;
        reply.settled = !answer.ok && answer.why === "settled";
        break;
      }
      default: reply.done = false;
    }
    receipt.state = reply.done ? "effective" : "refused";
    if (reply.done) { receipt.affected.push(target); receipt.effectiveAt = app.now(); }
    if (p) await turns.writes.run(db => {
      check(db.run("UPDATE kv SET value=? WHERE user=? AND key=?", [JSON.stringify(reply), user, key]).changes);
    }, "recording a control");
    current(call);
    return reply;
  }
  return {
    page: (call: SteerCall, action: SteerAction, press?: SteerPress) => execute(call, action, press),
    tool: (user: string, signal: AbortSignal, action: SteerAction, press?: SteerPress) => execute({ user, signal }, action, press),
    async job(call: SteerCall, action: Extract<SteerAction, { job: string }>, press?: SteerPress) {
      const result = await execute(call, action, press);
      const job: JobView | undefined = result.done ? await harness.jobs.get(call.user, action.job) : undefined;
      return { ...result, job };
    },
    async assistant(user: string, mandate: Ref, action: SteerAction, press: SteerPress): Promise<SteerReply> {
      // A reference on its own carries no owner authority.
      throw new RouteError(403, "forbidden");
    },
    receipt(call: SteerCall, op: string) {
      current(call);
      const result = recorded(turns, call.user, op);
      if (!result) throw new RouteError(404, "missing");
      return { receipt: result.receipt };
    },
  };
}
