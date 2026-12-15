// §5.1. Private inputs shared with lane authority and the board. A selection
// is the bounded, independently observed destination, never a credential.
import type { ApprovalAnswer, ApprovalTarget, Control, JobAnswer, JobQuestionTarget, JobTarget, OwnerCommand,
  Ref, RunOnChange, RunView } from "rp-harness/contract";
import type { CallAuth } from "../app";
import type { SteerPress } from "../shared/steer";

export type SteerAction =
  | { kind: "pauseTurn" | "letGoTurn"; chat: string; turn: string }
  | { kind: "sayTurn"; chat: string; turn: string; text: string }
  | { kind: "tell"; chat: string; to: string; text: string; urgent?: boolean; wake?: boolean }
  | { kind: "pauseSession" | "letGoSession" | "stopSession"; chat: string; key: string }
  | { kind: "pauseLane" | "letGoLane" | "stopLane"; chat: string; lane: string }
  | { kind: "pause" | "letGo" | "stopTurn"; run: string }
  | { kind: "stopTalk"; run: string; session: string }
  | { kind: "stopStretch"; run: string; key: string }
  | { kind: "retry"; run: string; agent: string }
  | { kind: "runOn"; run: string; agent: string; on: RunOnChange }
  | { kind: "answer"; run: string; agent: string; question: string; call: string; text: string }
  | { kind: "approval"; id: string; answer: ApprovalAnswer } & ({ chat: string } | { job: string })
  | { kind: "cancelJob" | "holdJob" | "pauseJob" | "letGoJob"; job: string; run?: string }
  | { kind: "sayJob"; job: string; text: string }
  | { kind: "answerJob"; job: string; answer: JobAnswer; question?: string; questionRev?: string };

export type Destination = {
  chat: string | null; session?: string; turn?: string; run?: string;
  generation: string; kind: string; id: string; rev: string;
};
export type LaneCalls = Pick<import("./authority").LaneAuthority, "steering" | "command">;

export interface SteerCall {
  user: string;
  auth: CallAuth;
  signal: AbortSignal;
}

export interface SteerChoice {
  user: string;
  witness?: string;
  session: string;
  observed: Omit<SteerPress, "op" | "confirmTurn">;
  /** The single live view at the selected cut for run and agent commands. */
  live?: RunView;
  /** The original adapter generation, independent of the authority generation. */
  adapterGeneration?: string;
  /** Exact active turn leads affected by a session or lane Stop. */
  leads?: { run: string; turn: string }[];
  /** Canonical playing key or window and the originally selected alias. */
  recipient?: { address: string; to: string };
  /** For the old turn speech route, resolved at that turn's admission. */
  lead?: { key: string; standing: boolean };
  approval?: ApprovalTarget;
  job?: JobTarget;
  jobStamp?: string;
  bytes?: number;
  threshold?: JobQuestionTarget;
}

export interface SteerIntent {
  target: Destination;
  control: Control;
  variant: OwnerCommand;
  witness?: string;
}

export interface SteerSource {
  /** Seek by authenticated user, visible target and generation. For a duplicate
   * return the original observation. For unstamped aliases require an independent
   * observation on that page. Never choose among multiple or incomplete matches. */
  choice(call: SteerCall, action: SteerAction, op: string, press?: SteerPress, mandate?: Ref): Promise<SteerChoice | "ambiguous" | undefined>;
  /** Resolve the original owner intent under the caller's current grant. */
  original(call: SteerCall, op: string): Promise<SteerIntent | undefined>;
  /** Verify a separate recorded mandate for this exact tool invocation and
   * action. Recheck the mandate at both owner authorization phases. */
  mandate(user: string, ref: Ref, action: SteerAction, press: SteerPress): Promise<SteerCall | undefined>;
}
