// §5.1. The original issuer, never a press or the trace, supplies visible
// destinations. Missing observations do not grant the corresponding action.
import type { ApprovalTarget, JobQuestionTarget, JobTarget, LiveSelection, PlayerAsk,
  RunOnChange, RunView, TrustedRunScope, WaitRecord } from "rp-harness/contract";
import type { SteerCall } from "../steer-binding";

type Revision = { rev: string; expires?: number };
type Inbox = Revision & { key: string; incarnation: string; held?: boolean };
type Controls = Revision & { held?: boolean; stop?: boolean };
type Decision = { text: string; at: number; expires?: number };

export interface RunObservation {
  scope: TrustedRunScope;
  store: string;
  writer: string;
  run: string;
  state: "active" | "parked";
  /** All visible actors. Only complete membership proves survivors or absence of a lead. */
  members: readonly LiveSelection[];
  complete: boolean;
  runHold?: { rev: string; holds: NonNullable<RunView["holds"]> };
  sessions?: readonly (Inbox & Controls & { work: RunView["sessions"][number] })[];
  lanes?: readonly (Controls & { lane: string })[];
  windows?: readonly (Revision & { name: string })[];
  turn?: Revision & { adapterGeneration: string; lead: { key: string; standing: boolean } };
  talk?: Revision;
  /** Resolve the revision through the enrolled thread's own Stock head. */
  signedTalk?: true;
  job?: { target: JobTarget; stamp: string; approvalOnly?: true; stop?: boolean; expires?: number };
  /** Only independently eligible actions. An exhausted standing stretch needs its own checkpoint. */
  agents?: readonly (Revision & { agent: string; attempt: string; retry?: "now" | "again"; change?: boolean;
    current?: RunOnChange; pending?: RunOnChange; applied?: RunOnChange })[];
  waiting?: {
    rev: string;
    /** A complete, independently approved wait projection at this revision. */
    records?: readonly WaitRecord[];
    /** The issuer authorizes the full question and every attachment reference together. */
    player?: readonly (PlayerAsk & { expires?: number })[];
    approvals?: readonly (Decision & { target: ApprovalTarget; summary: string; job?: string })[];
    threshold?: Decision & { target: JobQuestionTarget; spent: number; threshold: number };
  };
}

export interface BoardCut {
  rev: string;
  waitingRev?: string;
  jobs?: number;
  idle?: readonly Inbox[];
  /** Invalidated synchronously by any change to visibility, membership, revision or waiting state. */
  current(): boolean;
  read(scope: TrustedRunScope, run: string, signal: AbortSignal): Promise<RunObservation | undefined>;
}

// The issuer bounds both catalog and exact lookups at source, including
// descendants, attachments and text. No open resources survive either call.
export type BoardLookup = (catalog: TrustedRunScope, budget: {
  rows: number; bytes: number; access: string; signal: AbortSignal;
}) => BoardCut | undefined;

export interface BoardObserver {
  board?(call: SteerCall, ...args: Parameters<BoardLookup>): BoardCut | undefined;
}
