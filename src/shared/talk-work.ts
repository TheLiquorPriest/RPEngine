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
  if ((tool.startsWith("job_") || tool === "owner_job_read") && typeof args.job === "string") return `${tool}: ${args.job}`;
  return tool;
}

// The durable summary omits bodies and arguments. These are the only
// properties the display fold consumes from a model or tool event.
type Event = TraceRecord["event"];
type Of<K extends Event["kind"]> = Extract<Event, { kind: K }>;
export type WorkEvent = Event | Pick<Of<"call_started">, "kind" | "model"> |
  Pick<Of<"call_failed">, "kind" | "failure"> |
  { kind: "call_ended"; stop: string; error?: boolean; thinkingSummary?: never; text?: never; hasTools: boolean; cutShort?: true } |
  (Pick<Of<"tool_started">, "kind" | "tool" | "callId" | "invocation"> & { display: string }) |
  (Pick<Of<"tool_ended">, "kind" | "tool" | "callId" | "invocation" | "resultRef"> & { result: { error: boolean } }) |
  (Pick<Of<"approval_answered">, "kind" | "tool" | "callId" | "lane" | "question"> & { answer: { go: boolean } }) |
  { kind: "resumed"; run: "talk"; after: "restart" | "failed" | "stopped" | "limit" | "cancelled"; previousRun?: string } |
  { kind: "resumed"; call: number };

/** Apply a record only to its own run. A tool ending or the parent answering does not settle any helper. */
export function advanceWork(work: TalkWork, record: TraceRecord | (Pick<TraceRecord, "run" | "seq" | "at" | "agent" | "parent"> & {
  event: WorkEvent | { kind: "agent_started" } | Pick<Extract<TraceRecord["event"], { kind: "agent_ended" }>, "kind" | "status">;
})): TalkWork {
  const { run, seq, at, agent, event } = record;
  if (run !== work.run || seq <= work.seq) return work;
  const next = { ...work, seq };
  if (event.kind === "run_ended") return { ...next, ended: true };
  if (event.kind === "resumed") return { ...next, ended: false };
  if (agent === undefined) return next;
  const id = agent.id;
  // A kept runner can be called again by agent_message. A parked runner, in contrast, keeps its original parent.
  const parent = record.parent;
  const index = work.agents.findLastIndex((a) => a.id === id && a.parent?.run === parent?.run && a.parent?.agent === parent?.agent && a.parent?.call === parent?.call);
  const before = work.agents[index];
  const item: TalkWorker = before === undefined
    ? { id, stint: `${run}:${seq}`, name: agent.definition, parent: parent ?? null, status: null, model: null, tools: [], summary: null, partial: null, result: null, failure: null }
    : { ...before };
  switch (event.kind) {
    case "agent_started":
      // A restart can have recorded an interruption as a failure. Reopen only the runner that actually returned.
      item.status = null;
      item.model = null;
      item.failure = null;
      break;
    case "call_started":
      item.model = { name: event.model, since: at };
      item.status = null;
      item.summary = null;
      item.result = null;
      break;
    case "call_failed":
      item.model = null;
      if (event.failure !== "restarted") item.failure = `Model call failed: ${event.failure}`;
      break;
    case "call_ended":
      item.model = null;
      if (event.thinkingSummary?.trim()) item.summary = event.thinkingSummary;
      if (event.error !== undefined || event.stop === "error") item.failure = "Model call failed";
      if (item.parent !== null && event.text && event.toolCalls.length === 0) {
        if (event.stop === "stop" && !event.cutShort && event.error === undefined) item.result = event.text;
        else item.partial = event.text;
      }
      break;
    case "tool_started":
      if (!item.tools.some((t) => t.call === event.callId)) item.tools = [...item.tools, { run, call: event.callId, name: "display" in event ? event.display : operation(event.tool, event.args), since: at }];
      break;
    case "tool_ended":
      item.tools = item.tools.filter((t) => t.call !== event.callId);
      if (event.result.error) item.failure = `${event.tool} failed`;
      break;
    case "agent_ended":
      item.status = event.status;
      if (event.status !== "done" && item.result !== null) {
        item.partial = item.result;
        item.result = null;
      }
      // An interrupted chief may still owe a task on restart. Only tool_ended settles that wait;
      // while the runner is terminal the page does not display it as waiting.
      item.model = null;
      break;
    case "approval_asked": {
      if (event.question !== undefined && work.asks.some((a) => a.question === event.question)) return next;
      next.asks = [...work.asks, { question: event.question ?? null, agent: id, callId: event.callId, lane: event.lane, tool: event.tool, since: at, approval: null, answer: null }];
      break;
    }
    case "approval_answered":
      if (event.question !== undefined) next.asks = work.asks.map((a) => a.question === event.question && a.answer === null ? { ...a, approval: null, answer: { go: event.answer.go } } : a);
      break;
    default:
      return next;
  }
  next.agents = work.agents.slice();
  next.agents[index < 0 ? next.agents.length : index] = item;
  return next;
}
