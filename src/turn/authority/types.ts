// §5.revisions. Only these locators cross into the independent store resolver.
// None carries a credential, a grant, a proposed action or a caller's proof.
import type { Database } from "bun:sqlite";
import type {
  AuthorityLease, ContractsPort, Control, HostUserScope, InventoryState, OwnerCommand, OwnerScope, Ref,
  StockTraceRecord, TracePort, TrustedRunScope, TrustedScope, WorkPort, WorkRef,
} from "rp-harness/contract";
import type { CallAuth } from "../../app/routes";
import type { EvidenceService } from "../evidence";
import type { EffectService } from "../effects";
import type { Approval, Request } from "../evidence/journal";
import type { EvidenceHost } from "../evidence/scope";

export type Destination = {
  chat: string | null; session?: string; turn?: string; run?: string; generation?: string;
  kind: string; id: string; rev?: string;
};
export type ReadTarget = Destination & {
  depth: "summary" | "detail"; field?: string; operation: string; entry?: string; parts?: Ref | [string, number, number];
};
export type Press = Destination & { generation: string; rev: string };
export type Producer = { store: string; checkpoint: string; submission: string; attempt: string; run: string };
export type Recovery = { store: string; op: string; index: number };
export type Lookup =
  | { kind: "page"; user: string; target: ReadTarget | Press; op?: string }
  | { kind: "producer"; user: string; producer: Producer }
  | { kind: "recover"; user: string; key: Recovery };

export type TraceTarget = Pick<StockTraceRecord, "scope" | "path" | "generation" | "run" | "attempt"> & { agent?: string };
export type BeatPlan = { work: WorkRef; bindingRev: string; use: string; artifact: Ref; parts: Ref[] };
export type BeatProof = { chosen: BeatPlan; window: BeatPlan | null; role?: Ref };
export type Catalog = { scope: TrustedRunScope; root: string; store: string };
export type SeatOwner = { user: string; chat: string | undefined; session: string };
export type TaskKey = { task: number; conversation: number; kind: "generation" | "reporter" | "listen" };
export interface Writer {
  current(): (SeatOwner & { generation: string; store: string; writer: string }) | undefined;
  check(key: TaskKey): "unknown" | "held" | "owned";
  until?(key: TaskKey): Promise<void> | undefined;
  interrupted(run: string): boolean;
}
export type Binding = { request: Request; approval: Approval; policy: Ref; empty?: Ref };
export type Admission = Pick<AuthorityLease, "scope" | "root" | "store" | "actor" | "agent" |
  "run" | "origin" | "checkpoint" | "basis" | "limits" | "use"> & {
  recipient: string;
  registry: Awaited<ReturnType<ContractsPort["registry"]>>;
  incarnation?: string;
  catalog?: Catalog;
  commandDigest?: string;
  producer?: Producer;
  traceAttempt?: number;
  eventDigest?: string;
  binding?: Binding;
  // null records independently verified absence of a beat predicate.
  beats?: BeatProof | null;
};

// Held by the authenticated destination until release, including across awaits.
// Read the original immutable operation and current grant/path/dependencies under
// the writer. A recovery hold can attest only the original journal identity.
export interface Held extends Pick<EvidenceHost, "visible" | "external" | "attest" | "observed" | "intake"> {
  current(db: Database): Admission | undefined;
  destination(db: Database): Ref | undefined;
  release(): void;
}

export interface AuthoritySource {
  readonly cursorKey: Uint8Array;
  // Resolve through the same open writer inventory as seat(), including the
  // original root on recovery. No store allocation or guessed thread for reads.
  store(owner: SeatOwner): string | undefined;
  catalog(user: string, chat: string | undefined): Catalog | undefined;
  hold(locator: Lookup, signal: AbortSignal): Promise<Held | undefined>;
  // Enumerate every authenticated root and journal family under the startup
  // barrier. Empty batches are progress. A partial walk must throw.
  pending(user: string, scan: number, signal: AbortSignal): AsyncIterable<readonly Recovery[]>;
  recover(scope: TrustedRunScope, key: Recovery): Promise<"settled" | "unresolved">;
  // state covers the validity of the ledger, including its active writers.
  // The lane separately checks the barrier and outstanding work for idle.
  inventory(user: string): { scope: HostUserScope; barred: boolean; state: InventoryState };
  seat?(owner: SeatOwner): Writer | undefined;
  work?(acquire: () => Promise<AuthorityLease | undefined>): WorkPort;
  trace?(legacy: TracePort, authorize: (target: TraceTarget) => boolean): Required<TracePort>;
}

export interface LaneCalls {
  read<T>(auth: CallAuth, target: ReadTarget, signal: AbortSignal, call: (scope: TrustedRunScope) => Promise<T>): Promise<T>;
  command<T>(auth: CallAuth, target: Press, control: Control, variant: OwnerCommand, signal: AbortSignal,
    call: (scope: TrustedRunScope & OwnerScope) => Promise<T>): Promise<T>;
}

export interface LaneAuthority extends LaneCalls {
  activate(source?: AuthoritySource): Promise<void>;
  produce<T>(producer: Producer, signal: AbortSignal, call: (scope: TrustedRunScope,
    services: { evidence: EvidenceService; effects: EffectService }) => Promise<T>): Promise<T>;
  trace(target: TraceTarget): boolean;
  beatCount(scope: TrustedScope, work: WorkRef): { value: number; proof: Ref } | undefined;
}
