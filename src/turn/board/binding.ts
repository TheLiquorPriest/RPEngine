// §5.3. The authority and the current, revision-pinned host projections are
// supplied at composition. No field from a request is a TrustedRunScope.
import type { Ref, RunHead, RunScope, RunView, ScopeRef, TrustedRunScope, Usage } from "rp-harness/contract";
import type { CallAuth } from "../../app";
import type { BoardActivity, BoardChoice, BoardDecision, BoardMissing, BoardRun, BoardStream } from "../../shared/board";

export interface BoardLimits {
  boardReadRows: number;
  boardReadBytes: number;
  traceShownChars: number;
}

export type ReadTarget = {
  chat: string | null;
  session?: string;
  turn?: string;
  run?: string;
  generation?: string;
  kind: string;
  id: string;
  rev?: string;
  depth: "summary" | "detail";
  field?: string;
  operation: "run-heads" | "trace-page" | "trace-detail" | "stream";
  parts?: Ref | [string, number, number];
};

export interface BoardAuthority {
  read<T>(auth: CallAuth, target: ReadTarget, signal: AbortSignal, call: (scope: TrustedRunScope) => Promise<T>): Promise<T>;
}

export interface BoardSelection {
  chat: string | null;
  turn?: string;
  session?: string;
  run?: string;
  generation?: string;
}

export interface BoardProjection {
  /** Local adapter attempt for a verified running turn. */
  attempt?: string;
  choices?: BoardChoice[];
  decisions?: BoardDecision[];
  activity?: BoardActivity;
  kind?: BoardRun["kind"];
  waits?: BoardRun["waits"];
  omitted?: "oversize" | "unknown";
  what: RunView["what"];
  live?: Pick<RunView, "run" | "scope" | "what" | "generation"> & Partial<RunView>;
  streams?: BoardStream[];
  previousRun?: string;
  started?: number;
  ended?: number;
  usage?: Usage;
  sessions?: RunView["sessions"];
  reply?: Ref;
  progress?: Ref;
  /** Only for an independently identified, pre-index JSONL file. */
  legacy?: { generation: string; revision: string };
}

export interface BoardSnapshot {
  path: ScopeRef;
  /** Identifies the authenticated inventory, including reader and grant revision. */
  asOf: string;
  waitingRev: string | null;
  access?: string;
  startIdle?(rows: number, bytes: number): AbortController | undefined;
  idle?(rows: number, bytes: number): BoardChoice[] | undefined | Promise<BoardChoice[] | undefined>;
  settled?(): boolean;
  /** The local live API can report an execution before its trace has an index. */
  liveOnly?: boolean;
  /** Selected or latest visible turn, never a replacement for an explicit selection. */
  turn?: string;
  /** Independent reader generation for run-heads, never a target generation. */
  callerGeneration(scope: RunScope, run: string): Promise<string>;
  /** Additional writer custody where the host has independently held seats. */
  writerRev?(scope: RunScope): string;
  /** One indexed active target in key order. No-chat inventory includes jobs only. */
  active(after?: string): Promise<
    | { view: Pick<RunView, "run" | "scope" | "what" | "generation">; key: string }
    | { reason: BoardMissing; key?: string }
    | null>;
  /** Exact live or historic projection at this cut, inside the authority callback. */
  project(scope: TrustedRunScope, run: string, generation?: string, head?: RunHead): Promise<BoardProjection | null>;
  current(): boolean;
}

/** Reader identity only. No control, intent, or credential is transferable. */
export interface PageReader {
  user: string;
  chat: string | null;
  access: string;
  scope: BoardSnapshot["path"];
  expires?: number;
  target?: { session: string; run: string; generation: string };
}

export interface BoardBinding {
  reader?(auth: CallAuth, selection: BoardSelection, signal: AbortSignal): Promise<{ value: PageReader; current(): boolean }>;
  limits: BoardLimits;
  authority: BoardAuthority;
  /** Pin the visible inventory. Respect both limits at source for active and project. */
  snapshot(auth: CallAuth, selection: BoardSelection, signal: AbortSignal): Promise<BoardSnapshot>;
}
