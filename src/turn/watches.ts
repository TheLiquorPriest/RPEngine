// Helpers for reading current watch snapshots (`watchLive`, `watchTaskGraph`) on demand so pages opening
// late or after an RPE restart see waiting calls, generation retries, helpers at work, and parked state
// straight from RPH's durable seats without duplicating watch lifecycle boilerplate across routes.

import type { ConversationLiveState, ConversationTarget, TaskGraphSnapshot, WatchesApi, WatchSeatTarget } from "rp-harness/contract";
import type { Infer } from "../app";
import { liveWatchSummaryShape, taskGraphNodeShape } from "../app";

export type LiveWatchSummary = Infer<typeof liveWatchSummaryShape>;
export type TaskGraphNodeSummary = Infer<typeof taskGraphNodeShape>;

/** Reads one `ConversationLiveState` snapshot via `WatchesApi.watchLive`, returning `null` if unavailable. */
export async function readLiveDoc(watches: WatchesApi, target: ConversationTarget): Promise<ConversationLiveState | null> {
  let snap: ConversationLiveState | null = null;
  try {
    const sub = await watches.watchLive(target, (live) => {
      snap = live;
    });
    await sub.stop();
  } catch {
    return null;
  }
  return snap;
}

/** Reads one `TaskGraphSnapshot` via `WatchesApi.watchTaskGraph`, returning `null` if unavailable. */
export async function readTaskGraph(watches: WatchesApi, target: WatchSeatTarget): Promise<TaskGraphSnapshot | null> {
  let snap: TaskGraphSnapshot | null = null;
  try {
    const sub = await watches.watchTaskGraph(target, (graph) => {
      snap = graph;
    });
    await sub.stop();
  } catch {
    return null;
  }
  return snap;
}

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
