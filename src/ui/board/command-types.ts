// Live §5.1, §5.6. A bounded page of visible choices, never an owner credential.
import type { BoardChoice, BoardDecision, BoardImpact, BoardModel, BoardPath, BoardPress } from "../../shared/board";
import type { SteerPress } from "../../shared/steer";
import type { BoardWatch, Selection, TalkLocation } from "./watch";

export type Observation = BoardPress;
export type RunOn = BoardModel;
export type Impact = BoardImpact;
export type Decision = BoardDecision;
type Stop = Extract<BoardChoice, { kind: "turn" | "talk" }>;
export type Choice = Exclude<BoardChoice, Stop> | (Stop & ({ kind: "turn" } | { kind: "talk"; session: string }));

export interface Focus {
  run: string;
  generation: string;
  agent?: string;
  key?: string;
  lane?: string;
  window?: string;
}

/** One authenticated page lifetime. A road reconnect is not a new grant. */
export interface CommandGrant {
  user: string;
  chat: string | null;
  access: string;
  scope: BoardPath;
  signal: AbortSignal;
  talk?: TalkLocation;
  expires?: number;
}

export interface CommandSource {
  watch: Pick<BoardWatch, "model" | "access" | "current" | "stale" | "loading" | "problem" | "refresh">;
  selection: Selection;
  grant: CommandGrant | null;
  attachment?(item: Extract<Decision, { kind: "player" }>, ref: string): void;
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
