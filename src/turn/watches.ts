// PLAN §3. The daemon owns both task state and the live Pi record.
import type { SessionSnapshot } from "rp-harness/client";
type Seat = { user: string; chat?: string; session?: string; run?: string };
type Snapshot = (target: Seat) => Promise<SessionSnapshot | undefined>;
type TaskGraphSnapshot = SessionSnapshot["taskGraph"];
type ConversationLiveState = {
  generation?: { attempt: number; retry?: { at: number; error: string } };
  tools?: LiveWatchSummary["tools"]; nestedTools?: LiveWatchSummary["tools"];
  runFailure?: LiveWatchSummary["failure"];
};
export async function readLiveDoc(snapshot: Snapshot, target: Seat) {
  return (await snapshot(target))?.view.docs["pi.live"] as ConversationLiveState ?? null;
}
export async function readTaskGraph(snapshot: Snapshot, target: Seat) {
  return (await snapshot(target))?.taskGraph ?? null;
}
import type { Infer } from "../app";
import { liveWatchSummaryShape, taskGraphNodeShape } from "../app";

export type LiveWatchSummary = Infer<typeof liveWatchSummaryShape>;
export type TaskGraphNodeSummary = Infer<typeof taskGraphNodeShape>;
/** Condenses `ConversationLiveState` into a route-safe summary for Live, Turn, and Jobs pages. */
export function summarizeLiveDoc(run: string, doc: ConversationLiveState | null): LiveWatchSummary | null {
  if (doc === null) return null;
  const retry =
    doc.generation?.retry === undefined
      ? undefined
      : { attempt: doc.generation.attempt, at: doc.generation.retry.at, error: doc.generation.retry.error };
  const tools = [...(doc.tools ?? []), ...(doc.nestedTools ?? [])]
    .filter((tool) => tool.status !== "done")
    .map((tool) => ({ callId: tool.callId, name: tool.name, status: tool.status }));
  const failure =
    doc.runFailure === undefined
      ? undefined
      : { taskId: doc.runFailure.taskId, reason: doc.runFailure.reason, ...(doc.runFailure.detail !== undefined ? { detail: doc.runFailure.detail } : {}) };
  if (retry === undefined && tools.length === 0 && failure === undefined) return null;
  return { run, ...(retry !== undefined ? { retry } : {}), tools, ...(failure !== undefined ? { failure } : {}) };
}

/** Condenses `TaskGraphSnapshot` into an ordered list of active/parked/blocked task summaries. */
export function summarizeTaskGraph(graph: TaskGraphSnapshot | null): TaskGraphNodeSummary[] {
  if (graph === null) return [];
  return Object.values(graph.tasks)
    .sort((a, b) => a.id - b.id)
    .map((node) => ({
      id: node.id,
      kind: node.kind,
      status: node.state.status,
      ...("phase" in node.state ? { phase: node.state.phase } : {}),
      ...(node.owner !== undefined ? { owner: node.owner } : {}),
      ...(node.blocked !== undefined ? { blocked: node.blocked } : {}),
    }));
}
