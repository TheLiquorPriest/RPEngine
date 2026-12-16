// §5.3. Page wire for the two Live layouts. RunScope describes the recorded
// work. BoardPath identifies the visible branch, never the caller's grant.
import type { SteerPress } from "./steer";
import type { AgentRef, Effort, HaltCause, RunOutcome, RunScope, RunView, SessionAtWork, TraceEvent, TurnRunKind, Usage, WaitOn } from "./api";

export interface BoardPath {
  space: string;
  branch: string;
  epoch: string;
  reality?: string;
  scene?: string;
  input?: string;
  turn?: string;
  attempt?: string;
  take?: string;
}

export interface BoardRef {
  space: string;
  kind: string;
  id: string;
  rev: string;
  part?: string;
  digest: string;
}

export type BoardMissing = "absent" | "unknown" | "unavailable" | "indexing" | "stale" | "expired"
  | "forbidden" | "removed" | "redacted" | "unreadable" | "overloaded" | "cancelled" | "oversize";

export interface BoardKey {
  run: string;
  scope: RunScope;
  generation: string;
}

export interface BoardStream extends BoardKey {
  agent: string;
  call: number;
  attempt: number;
  textAt?: number;
  thinkingAt?: number;
}

/** Observations for this execution only, at its authenticated board cut. */
export interface BoardActivity {
  lead?: string;
  chosen?: { workflow: string; phase?: string; seq: number };
  lanes?: { lane: string | null; count: number }[];
  progress?: { line: number; text: string; truncated: boolean };
  release?: { message: string; at: number; kind: TurnRunKind };
  waiting?: { count: number; oldest?: { kind: "player" | "approval" | "threshold"; id: string; at: number; agent: string } };
}

export interface BoardRun extends BoardKey {
  activity?: BoardActivity;
  path: BoardPath;
  what: RunView["what"];
  source: "live" | "history" | "legacy";
  state: "preparing" | "active" | "parked" | "ended" | "unknown";
  rev?: string;
  liveRev?: string;
  turn?: string;
  kind?: TurnRunKind;
  started?: number;
  ended?: number;
  usage?: Usage;
  previousRun?: string;
  reply?: BoardRef;
  progress?: BoardRef;
  agents?: AgentRef[];
  sessions?: SessionAtWork[];
  held?: boolean;
  holds?: ("run" | "turn" | "session" | "lane" | "user" | "job" | "settlement")[];
  waiting?: RunView["waiting"];
  waits?: { id: string; since: number; rev: string; ended?: number; agent?: AgentRef;
    reason: WaitOn | { on: "held" } | { on: "carry"; root: string; of: number; done: number; bytes: number }
      | { on: "player"; call: string; question: string } | { on: "join"; join: string; pieces: string[] } }[];
  asking?: { id: string; call: string; rev: string; agent: AgentRef; at: number; size: number; preview?: string; attach?: string[] }[];
}

export interface BoardRow extends BoardKey {
  seq: number;
  at: number;
  kind: TraceEvent["kind"] | "player_answered" | "tried_again" | "runs_on";
  agent?: AgentRef;
  attempt?: number;
  call?: number;
  callId?: string;
  invocation?: string | null;
  result?: BoardRef | null;
  usage?: Usage;
  lifecycle?: { kind: "run_started"; run: RunView["what"] }
    | { kind: "resumed"; run: "turn" | "job" | "talk"; after: HaltCause | "cancelled"; previousRun?: string }
    | { kind: "paused" | "resumed"; call: number }
    | { kind: "agent_ended"; status: "done" | "asked" | "limit" | "stopped" | "failed" }
    | { kind: "run_ended"; status: RunOutcome["status"]; released: boolean };
  gist?: string;
  detail?: BoardRef;
  truncated?: { field: string; size: number; ref: BoardRef }[];
}

export interface BoardWatermark extends BoardKey {
  epoch: string;
  asOf: string;
  oldest: number | null;
  high: number | null;
  through: number | null;
}

export type BoardPress = Omit<SteerPress, "op" | "confirmTurn">;
export interface BoardImpact {
  affected: string[];
  survivors: string[];
  lead: { run: string; turn: string } | null;
}
export interface BoardModel { connection?: string; model?: string; effort?: Effort }
export type BoardChoice = { press: BoardPress; expires?: number } & (
  | { kind: "session"; key: string; idle: boolean; lead?: boolean; held?: boolean; stop?: BoardImpact }
  | { kind: "lane"; lane: string; held?: boolean; stop?: BoardImpact }
  | { kind: "window"; name: string }
  | { kind: "job"; job: string; stop?: BoardImpact }
  | { kind: "talk" | "turn"; stop: BoardImpact }
  | { kind: "stretch"; key: string; stop: BoardImpact }
  | { kind: "lead"; agent: string }
  | { kind: "agent"; agent: string; retry?: "now" | "again"; change?: boolean;
      current?: BoardModel; pending?: BoardModel; applied?: BoardModel; character?: string }
);
export type BoardDecision = { press: BoardPress; id: string; at: number; expires?: number; text: string } & (
  | { kind: "player"; agent: string; call: string; attach?: string[] }
  | { kind: "approval"; agent: string; call: string; tool: string; lane: string; args: string; job?: string }
  | { kind: "threshold"; job: string; questionRev: string; spent: number; threshold: number }
);

export interface BoardRead {
  /** First chat page only. Historical gaps and continuations do not imply missing active work. */
  activeComplete?: boolean;
  /** Opaque reader identity for clearing drafts and merging pages, never a credential. */
  access?: string;
  choices?: BoardChoice[];
  waiting?: { rev: string; items: BoardDecision[] };
  scope: BoardPath;
  epoch: string;
  asOf: string;
  waitingRev: string | null;
  watermarks: BoardWatermark[];
  runs: BoardRun[];
  rows: BoardRow[];
  streamHeads: BoardStream[];
  gaps: (Partial<BoardKey> & { reason: BoardMissing; from?: number; to?: number; size?: number })[];
  more: boolean;
  next?: string;
}

export interface BoardRange {
  run: string;
  generation: string;
  scope: BoardPath;
  epoch: string;
  revision: string;
  field: "event" | "arguments" | "result" | "text" | "thinking";
  agent?: string;
  call?: number;
  attempt?: number;
  seq?: number;
  from: number;
  to: number;
  total?: number;
  text?: string;
  missing: { from: number; to: number }[];
  unavailable?: BoardMissing;
  next?: number;
  cursor?: string;
}
