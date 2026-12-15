// §5.1, §5.3 and §5.7. Bounded Assistant route additions until the route
// table is generated with the paired server. All authority stays on the server.
import type { TalkEntryShown, TalkRead, TalkShown, TalkWork, TalkAsk, TalkWorker, TalkStopped } from "../../../shared/api";
import type { BoardRead, BoardRun } from "../../../shared/board";
import type { SteerPress, SteerReply } from "../../../shared/steer";
import type { RpeClient } from "../../client";

export type StopTarget = Pick<SteerPress, "generation" | "rev" | "epoch"> & { run: string };
export type Head = TalkShown & {
  generation?: string; epoch?: string; rev?: string; indexState?: string; stoppable?: StopTarget;
};
export type Field = "text" | "arguments" | "answer";
export type Saved = TalkEntryShown & {
  revision?: string; state?: string; placement?: string; partial?: boolean;
  sizes?: Partial<Record<Field, number>>;
  work?: { run: string; generation: string; invocation: string };
};
export type Page = Omit<TalkRead, "talk" | "entries"> & {
  talk: Head; entries: Saved[]; pageGeneration?: string; asOf?: string; next?: string;
  gaps?: { from: string; to: string; reason: string }[]; unavailable?: string;
};
export type Ask = TalkAsk & { rev?: string };
export type Worker = TalkWorker & { parentInvocation?: string };
export type Work = Omit<TalkWork, "asks" | "agents"> & {
  generation?: string; high?: number; reason?: string; gaps?: { from: number; to: number; reason: string }[];
  asks: Ask[]; agents: Worker[];
};
export type Question = NonNullable<BoardRun["asking"]>[number];
export type Receipt = SteerReply["receipt"];
type Span = { field: string; from: number; to: number; revision: string; generation: string; epoch: string };
export type Part = Span & {
  total?: number; text?: string; missing: { from: number; to: number }[];
  unavailable?: string; next?: number; cursor?: string;
};
type Route<P, Q, R, B = undefined, J = false> = {
  params: P; query: Q; reply: R; body: B; joined: J; paged: false; long: false;
};
type None = Record<string, never>;
declare module "../../../shared/api" {
  interface ApiRoutes {
    "GET /api/v1/talks/:talk/entries/:entry/range": Route<{ talk: string; entry: string },
      { field: Field; from: number; to: number; revision: string; generation: string; epoch: string; after?: string }, Part>;
    "GET /api/v1/live/receipts/:op": Route<{ op: string }, None, { receipt: Receipt }>;
    "GET /api/v1/runs/:run/board": Route<{ run: string },
      { chat?: string; session: string; generation: string; from?: number }, BoardRead, undefined, true>;
    "POST /api/v1/runs/:run/agents/:agent/answer": Route<{ run: string; agent: string }, None, SteerReply,
      { press: SteerPress; question: string; call: string; text: string }>;
  }
}

// The old generated transport declares an empty query on this bodyless POST.
// Keep the whole typed request intact while passing its common options to call.
export function postStop(client: Pick<RpeClient, "call">, talk: string, query: StopTarget & { op: string },
  signal: AbortSignal): Promise<TalkStopped & { op?: string; state?: string }> {
  const options = { signal, singleAttempt: true, query };
  const transport: Pick<typeof options, "signal" | "singleAttempt"> = options;
  return client.call("POST /api/v1/talks/:talk/stop", { talk }, transport);
}
