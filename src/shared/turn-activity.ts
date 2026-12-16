// The chat's in-flight line (the HUD's and Play's activity line): what is going on in the chat's turn now,
// or what failed last. Folded by the kept Play page from RPE's live trace (`ui/kept/play/activity.ts`).

import type { ChatId } from "./ids";
import type { SteerPress } from "./steer";

export type StopTarget = Readonly<Required<Pick<SteerPress, "turn" | "run" | "generation" | "epoch" | "attempt" | "rev">>
  & Pick<SteerPress, "sessionIncarnation"> & { chat: ChatId }>;

/** The in-flight line: what the engine is doing for the chat now, or what failed last. */
export interface Activity {
  chatId: ChatId;
  turn: string | null;
  state: "running" | "failed";
  /** "Planning…", "Asking 3 minds…"; for a failure, the step that failed. */
  label: string;
  /** Epoch ms the turn's work started (running) or the failure happened. */
  since: number;
  /** The harness run owning this turn. Release alone does not settle it. */
  run?: string;
  released?: boolean;
  message?: string;
  cancellable?: boolean;
  /** Local observation, replaced on every new cut even when the turn id is reused. */
  target?: StopTarget;
  /** The phase of its workflow the turn's lead entered last (build 2's newest `workflow` record it chose with a phase). */
  phase?: string;
  /** Open agents grouped by their assigned lane, in board order. */
  lanes?: { lane: string | null; count: number }[];
  /** What waits on the player in the chat: how many things, and the oldest, in words. */
  waiting?: { count: number; first: string };
  /** How many other runs of the chat go beside the turn's (a job's, a session's stretch of its own). */
  beside?: number;
  /** While a turn runs, one row per agent at work (the live trace); absent when none is. */
  agents?: ActivityAgent[];
  /** A failed line whose turn stopped before it finished and can be gone on with: the line offers Resume. */
  halted?: { turn: string };
}

/**
 * One agent at work in the chat's turn, as the live trace shows it: its id, its label, and the tokens
 * it has sent and written this turn. Nothing else: what it reads and the tools it calls can name what
 * the player hasn't met.
 */
export interface ActivityAgent {
  id: string;
  label: string;
  tokens: { in: number; out: number };
}
