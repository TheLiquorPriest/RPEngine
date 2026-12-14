// Assistant work (Build 4.13, visibility): fold the same numbered evidence on a late read and on the live socket. Keep
// helper output apart from the parent's entries, and only a provider's explicit summary, never thinking or stream deltas.

import type { TalkWork, TalkWorker, TraceRecord } from "./api";
import { isRecord } from "./json";

export function emptyWork(run: string | null): TalkWork {
  return { run, seq: 0, ended: false, agents: [], asks: [] };
}

/** Only display the operation and the addresses it waits for, not the rest of its arguments. */
function operation(tool: string, args: unknown): string {
  if (!isRecord(args)) return tool;
  if (tool === "tool_use" && typeof args.name === "string") return operation(args.name, args.args);
  if (tool === "listen") {
    const names = [args.from, args.until].flat().filter((s) => typeof s === "string" && s !== "");
    if (names.length > 0) return `listen: ${names.join(", ")}`;
  }
  if (tool.startsWith("job_") && typeof args.job === "string") return `${tool}: ${args.job}`;
  return tool;
}

/** Apply a record only to its own run. A tool ending or the parent answering does not settle any helper. */
export function advanceWork(work: TalkWork, record: TraceRecord): TalkWork {
  const { run, seq, at, agent, event } = record;
  if (run !== work.run || seq <= work.seq) return work;
  const next = { ...work, seq };
  if (event.kind === "run_ended") return { ...next, ended: true };
  if (event.kind === "resumed") return { ...next, ended: false };
  if (agent === undefined) return next;
  const id = agent.id;
  const index = work.agents.findIndex((a) => a.id === id);
  const before = work.agents[index];
  const item: TalkWorker = before === undefined
    ? { id, name: agent.definition, parent: record.parent ?? null, status: null, model: null, tools: [], summary: null, result: null, failure: null }
    : { ...before };
  switch (event.kind) {
    case "agent_started":
      item.status = null;
      break;
    case "call_started":
      item.model = { name: event.model, since: at };
      break;
    case "call_failed":
      item.model = null;
      item.failure = `Model call failed: ${event.failure}`;
      break;
    case "call_ended":
      item.model = null;
      if (event.thinkingSummary?.trim()) item.summary = event.thinkingSummary;
      if (event.error) item.failure = "Model call failed";
      if (item.parent !== null && event.text && event.toolCalls.length === 0) item.result = event.text;
      break;
    case "tool_started":
      item.tools = [...item.tools, { call: event.callId, name: operation(event.tool, event.args), since: at }];
      break;
    case "tool_ended":
      item.tools = item.tools.filter((t) => t.call !== event.callId);
      if (event.result.error) item.failure = `${event.tool} failed`;
      break;
    case "agent_ended":
      item.status = event.status;
      item.tools = [];
      item.model = null;
      break;
    case "approval_asked":
      next.asks = [...work.asks, { agent: id, callId: event.callId, lane: event.lane, tool: event.tool, since: at, approval: null, answer: null }];
      break;
    case "approval_answered":
      next.asks = work.asks.map((a) => a.agent === id && a.callId === event.callId && a.lane === event.lane && a.answer === null ? { ...a, answer: { go: event.answer.go } } : a);
      break;
    default:
      return next;
  }
  next.agents = work.agents.slice();
  next.agents[index < 0 ? next.agents.length : index] = item;
  return next;
}
