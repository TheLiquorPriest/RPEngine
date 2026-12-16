// §5.1. Page transport for exact live observations and their receipts.
// Older bodyless controls repeat the observation in the query instead.
import type { CommandReceipt } from "rp-harness/contract";
import { effort, type Exactly, type Holds, type Infer, route, RouteError, shape } from "../app";
import type { SteerPress, SteerReply } from "../shared/steer";
import type { Turns } from "./lane";
import { steerOps } from "./steer";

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
