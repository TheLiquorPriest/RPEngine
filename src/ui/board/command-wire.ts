// Live §5.1, §5.6. Each variant goes to one route. Receipt reads never
// execute the original dispatch, even after the user changes connections.
import { isRecord } from "../../shared/json";
import type { SteerPress, SteerReply } from "../../shared/steer";
import type { Decision, RunOn, SteerCall } from "./command-types";
import { address, type HoldTarget, type ModelTarget, type Recipient, type StopTarget } from "./command-menu";

export type Intent =
  | { kind: "pause" | "resume"; target: HoldTarget }
  | { kind: "stop"; target: StopTarget }
  | { kind: "tell"; target: Recipient; text: string; urgent: boolean; wake: boolean }
  | { kind: "retry"; target: ModelTarget }
  | { kind: "runOn"; target: ModelTarget; on: RunOn }
  | { kind: "answer"; target: Extract<Decision, { kind: "player" }>; text: string }
  | { kind: "approval"; target: Extract<Decision, { kind: "approval" }>; go: boolean; reason?: string }
  | { kind: "answerJob"; target: Extract<Decision, { kind: "threshold" }>; go: "on" | "end"; askAt?: number };

type Receipt = SteerReply["receipt"];
// Match steerPlan's destination, not the label or URL parameter. Only a
// standing lead's session/stretch Stop changes the requested operation.
export function destination(i: Intent): Pick<Pending, "request" | "target"> | undefined {
  const { run, turn } = i.target.press;
  switch (i.kind) {
    case "tell":
      if (i.target.kind === "window") return { request: "tell", target: i.target.name };
      if (i.target.kind === "session") return { request: "tell", target: "@" + i.target.key };
      return run ? { request: "say", target: run } : undefined;
    case "pause": case "resume": {
      const t = i.target;
      const pause = i.kind === "pause";
      if (t.kind === "lane") return { request: pause ? "pauseLane" : "letGoLane", target: t.lane };
      if (t.kind === "session") return { request: pause ? "pauseSession" : "letGoSession", target: t.key };
      return run ? { request: pause ? "pause" : "letGo", target: run } : undefined;
    }
    case "stop": {
      const t = i.target;
      if (t.kind === "lane") return { request: "stopLane", target: t.lane };
      if (t.kind === "job") return { request: "cancelJob", target: t.job };
      if (t.kind === "talk") return { request: "stopTalk", target: t.session };
      if (t.kind === "turn" || t.stop?.lead) return turn ? { request: "stopTurn", target: turn } : undefined;
      return { request: "stopSession", target: t.key };
    }
    case "retry": case "runOn": return { request: i.kind, target: i.target.agent };
    case "approval": case "answer": return { request: i.kind, target: i.target.id };
    case "answerJob": return { request: "answerJob", target: i.target.job };
  }
}

export function dispatch(call: SteerCall, i: Intent, op: string, signal: AbortSignal) {
  const { chat, run, turn, generation, epoch, rev, attempt, sessionIncarnation } = i.target.press;
  const press: SteerPress = { op, chat, generation, epoch, rev, ...(run && { run }), ...(turn && { turn }),
    ...(attempt && { attempt }), ...(sessionIncarnation && { sessionIncarnation }) };
  const post = <B extends object>(body: B) => ({ singleAttempt: true as const, signal, body: { ...body, press } });
  if (i.kind === "tell") {
    const { target, text, urgent, wake } = i;
    if (target.kind === "job") return call("POST /api/v1/jobs/:job/word", { job: target.job }, post({ text }));
    if (chat && target.kind === "lead" && press.turn) return call("POST /api/v1/chats/:chat/turns/:turn/say", { chat, turn: press.turn }, post({ text }));
    if (chat && target.kind !== "lead") return call("POST /api/v1/chats/:chat/say", { chat }, post({ to: address(target), text, urgent, wake }));
  }
  if (i.kind === "stop" || i.kind === "pause" || i.kind === "resume") {
    const t = i.target;
    if (i.kind === "stop" && i.target.stop?.lead) press.confirmTurn = i.target.stop.lead.turn;
    if (t.kind === "session" && chat) return call(`POST /api/v1/chats/:chat/sessions/:session/${i.kind}`, { chat, session: t.key }, post({}));
    if (t.kind === "lane" && chat) return call(`POST /api/v1/chats/:chat/lanes/:lane/${i.kind}`, { chat, lane: t.lane }, post({}));
    if (run && t.kind === "run" && i.kind !== "stop") return call(`POST /api/v1/runs/:run/${i.kind}`, { run }, post({}));
    if (run && i.kind === "stop") {
      const route = "POST /api/v1/runs/:run/stop";
      if (t.kind === "turn") return call(route, { run }, post({ kind: t.kind }));
      if (t.kind === "job") return call(route, { run }, post({ kind: t.kind, job: t.job }));
      if (t.kind === "talk") return call(route, { run }, post({ kind: t.kind, session: t.session }));
      if (t.kind === "stretch") return call(route, { run }, post({ kind: t.kind, key: t.key }));
    }
  }
  if (run && i.kind === "retry") return call("POST /api/v1/runs/:run/agents/:agent/retry", { run, agent: i.target.agent }, post({}));
  if (run && i.kind === "runOn") return call("POST /api/v1/runs/:run/agents/:agent/runs-on", { run, agent: i.target.agent }, post(i.on));
  if (run && i.kind === "answer") return call("POST /api/v1/runs/:run/agents/:agent/answer", { run, agent: i.target.agent },
    post({ question: i.target.id, call: i.target.call, text: i.text }));
  if (i.kind === "approval") {
    const { id, job } = i.target;
    const options = post({ go: i.go, ...(!i.go && i.reason?.trim() && { reason: i.reason.trim() }) });
    if (job) return call("POST /api/v1/jobs/:job/questions/:question/answer", { job, question: id }, options);
    if (chat) return call("POST /api/v1/chats/:chat/approvals/:approval/answer", { chat, approval: id }, options);
  }
  if (i.kind === "answerJob") {
    const { job, id, questionRev } = i.target;
    return call("POST /api/v1/jobs/:job/answer", { job }, post({ question: id, questionRev, go: i.go,
      ...(i.go === "on" && i.askAt !== undefined && { askAt: i.askAt }) }));
  }
  throw new Error("Unavailable");
}

export interface Pending {
  op: string;
  generation: string;
  rev: string;
  request: Receipt["requested"];
  target: string;
  digest?: string;
  key: string;
  label: string;
}
function names(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(name => typeof name === "string");
}

export function replyFor(p: Pending, raw: unknown): SteerReply | undefined {
  if (!isRecord(raw) || !isRecord(raw.receipt)) return;
  const r = raw.receipt;
  const { state, observed, argsDigest, target, affected, survivors } = r;
  if (r.op !== p.op || r.requested !== p.request || r.generation !== p.generation ||
      typeof argsDigest !== "string" || !argsDigest.trim() || (p.digest && argsDigest !== p.digest) ||
      observed !== p.rev || (target !== p.target && !(state === "refused" && target === "")) ||
      !names(affected) || !names(survivors) || (state !== "effective" && state !== "refused" &&
      state !== "pending" && state !== "requested" && state !== "uncertain")) return;
  const { did, became, done, answered } = raw;
  return {
    receipt: { op: p.op, requested: p.request, generation: p.generation, observed, argsDigest, target, affected, survivors,
      state, reason: typeof r.reason === "string" ? r.reason : undefined, event: typeof r.event === "string" ? r.event : undefined },
    did: did === "now" || did === "again" || did === null ? did : undefined,
    became: became === "at-work" || became === "woken" || became === "window" || became === "inbox" || became === null ? became : undefined,
    done: typeof done === "boolean" ? done : undefined, answered: typeof answered === "boolean" ? answered : undefined,
  };
}
