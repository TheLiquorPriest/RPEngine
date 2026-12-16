// Live §5.1, §5.6. A bounded page of visible choices, never an owner credential.
import type { Effort } from "../../shared/api";
import type { BoardRead, BoardRun } from "../../shared/board";
import type { BoardHead } from "./model";
import type { SteerPress } from "../../shared/steer";

export type Observation = Omit<SteerPress, "op" | "confirmTurn">;
export interface Focus {
  run: string;
  generation: string;
  agent?: string;
  key?: string;
  lane?: string;
  window?: string;
}
export interface RunOn {
  connection?: string;
  model?: string;
  effort?: Effort;
}

// Stop needs complete, current membership, including proof of no affected lead.
export interface Impact {
  affected: readonly string[];
  survivors: readonly string[];
  lead: { run: string; turn: string } | null;
}
type Hold = { held?: boolean; stop?: Impact };
export type Choice = { press: Observation; expires?: number } & (
  | { kind: "session"; key: string; idle: boolean; lead?: boolean } & Hold
  | { kind: "window"; name: string }
  | { kind: "lane"; lane: string } & Hold
  | { kind: "agent"; agent: string; retry?: "now" | "again"; change?: boolean;
      current?: RunOn; pending?: RunOn; applied?: RunOn; character?: string }
  | { kind: "job"; job: string; stop?: Impact }
  | { kind: "talk"; session: string; stop: Impact }
  | { kind: "turn"; stop: Impact }
  | { kind: "stretch"; key: string; stop: Impact }
  | { kind: "lead"; agent: string }
);

export type Decision = {
  press: Observation;
  id: string;
  at: number;
  expires?: number;
  text: string;
} & (
  | { kind: "player"; agent: string; call: string; attach?: readonly string[] }
  | { kind: "approval"; agent: string; call: string; tool: string; lane: string; args: string; job?: string }
  | { kind: "threshold"; job: string; questionRev: string; spent: number; threshold: number }
);

export interface CommandSource {
  chat: string | null;
  /** Stable only for one authenticated reader, grant, space, branch and epoch. */
  access: string;
  heads: readonly (BoardRun & Partial<Pick<BoardHead, "active" | "commands">>)[];
  gaps?: BoardRead["gaps"];
  stale: boolean;
  waitingRev: BoardRead["waitingRev"];
  choices?: readonly Choice[];
  waiting?: { rev: string; items: readonly Decision[] };
  attachment?(item: Extract<Decision, { kind: "player" }>, ref: string): void;
  refresh(): void;
}

type Post<K extends string, P, B = object> = [key: `POST /api/v1/${K}`, params: P,
  options: { body: B & { press: SteerPress }; singleAttempt: true; signal: AbortSignal }];
type Act = "pause" | "resume" | "stop";
type Agent = { run: string; agent: string };
type Approval = { go: boolean; reason?: string };
type Request =
  | Post<`runs/:run/${Exclude<Act, "stop">}`, { run: string }>
  | Post<"runs/:run/stop", { run: string }, { kind: "turn" } | { kind: "job"; job: string }
    | { kind: "talk"; session: string } | { kind: "stretch"; key: string }>
  | Post<`chats/:chat/sessions/:session/${Act}`, { chat: string; session: string }>
  | Post<`chats/:chat/lanes/:lane/${Act}`, { chat: string; lane: string }>
  | Post<"chats/:chat/say", { chat: string }, { to: string; text: string; urgent?: boolean; wake?: boolean }>
  | Post<"chats/:chat/turns/:turn/say", { chat: string; turn: string }, { text: string }>
  | Post<"jobs/:job/word", { job: string }, { text: string }>
  | Post<"runs/:run/agents/:agent/retry", Agent>
  | Post<"runs/:run/agents/:agent/runs-on", Agent, RunOn>
  | Post<"runs/:run/agents/:agent/answer", Agent, { question: string; call: string; text: string }>
  | Post<"chats/:chat/approvals/:approval/answer", { chat: string; approval: string }, Approval>
  | Post<"jobs/:job/questions/:question/answer", { job: string; question: string }, Approval>
  | Post<"jobs/:job/answer", { job: string }, { question: string; questionRev: string } & ({ go: "on"; askAt?: number } | { go: "end" })>
  | ["GET /api/v1/live/receipts/:op", { op: string }, { signal: AbortSignal; singleAttempt: true }];

// Verify the response before crediting any result, even on a typed road.
export type SteerCall = (...request: Request) => Promise<unknown>;
