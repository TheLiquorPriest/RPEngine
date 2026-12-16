// §5.revisions. Only these locators cross into the independent store resolver.
// None carries a credential, a grant, a proposed action or a caller's proof.
import type { Database } from "bun:sqlite";
import type {
  AgentRef, ArtifactRevision, AssignmentChild, AssignmentLocator, AssignmentMember, AuthorityLease, AuthorityLimits, AuthorityPort, ContractsPort, Control, DeliveryPacket, EvidencePort, EffectIntent, HostUserScope, InventoryState, OwnerCommand, OwnerScope, Ref,
  JsonValue, ReplySink, RunScope, StockTraceRecord, ToolAdmission, TrustedRunScope, TrustedScope, WorkPort, WorkRef,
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
export type Producer = {
  store: string; checkpoint: string; submission: string; attempt: string; run: string;
  // A take-up and its reporter can overlap on the very same checkpoint.
  phase?: "admit" | "deliver" | "settle";
};
export type Recovery = { store: string; op: string; index: number };
export type Lookup =
  | { kind: "page"; user: string; target: ReadTarget | Press; op?: string }
  | { kind: "post"; user: string; session: string; run: string; message: string }
  | { kind: "producer"; user: string; producer: Producer }
  | { kind: "recover"; user: string; key: Recovery };

export type TraceTarget = Pick<StockTraceRecord, "scope" | "path" | "generation" | "run" | "attempt"> & { agent?: string; kind?: StockTraceRecord["event"]["kind"] };
export type BeatPlan = { work: WorkRef; bindingRev: string; use: string; artifact: Ref; parts: Ref[] };
export type BeatProof = {
  chosen: BeatPlan;
  revision: Pick<ArtifactRevision, "scope" | "artifact" | "rev" | "contentDigest" | "origin" | "parts">;
  window: { artifact: Ref; head: Ref; parts: Ref[] } | null;
  role?: Ref;
};
export type Catalog = { scope: TrustedRunScope; root: string; store: string };
export type SeatOwner = { user: string; chat: string | undefined; session: string };
export type TaskKey = { task: number; conversation: number; kind: "generation" | "reporter" | "listen" };
// The writer retains this packet separately from the locator supplied by
// Harness. A slot attempt and the admitting path attempt have different lives.
export type AssignmentProof = {
  issuer: HostUserScope;
  writer: string;
  original: WorkRef;
  work: WorkRef;
  reporter: TaskKey;
  member?: AssignmentMember;
  sponsor?: Producer;
  steering?: Ref;
  locator: AssignmentLocator;
  placement: null | {
    executor: string;
    submission: string;
    conversation: number;
    generation: string;
    input?: number;
    generationTask?: number;
  };
};
export interface Writer {
  current(): (SeatOwner & { generation: string; store: string; writer: string; attempt?: string }) | undefined;
  check(key: TaskKey): "unknown" | "held" | "owned";
  until?(key: TaskKey): Promise<void> | undefined;
  interrupted(run: string): boolean;
}
export type Binding = { request: Request; approval: Approval; policy: Ref; empty?: Ref };
export type ProducerPort = NonNullable<AuthorityPort["producer"]>;
export type ProducerCall = Parameters<ProducerPort["authorize"]>[0];
export type ProducerPlan = NonNullable<Awaited<ReturnType<ProducerPort["authorize"]>>>;
export type RunnerRequest = Catalog & { writer: string; run: string; agent: AgentRef; inputDigest: string };
export type Enrollment = {
  authorization?: string;
  request: RunnerRequest; origin: WorkRef; submission: string; checkpoint: string; basis: AuthorityLease["basis"];
  record: NonNullable<ReturnType<ProducerPort["record"]>>;
};
export type CorrectionGrant = { source: Ref; version: string; firstInvocation: string };
export type ReadApproval = { policy: Ref; requiredRight?: string; right?: string; correction?: CorrectionGrant };
export type ApprovalPlan = {
  call: ProducerCall; plan: ProducerPlan;
  task?: { call: string };
  read?: ReadApproval;
};
// The original issuer holds these records until the parent is released.
// A rejoining runner also needs the writer's original dispatch receipt.
export type ChildProof = {
  parent: Enrollment; approval: ApprovalPlan; launch: AssignmentChild; enrollment: Enrollment; replay?: ToolAdmission;
};
export type SavedLaunch = { issuer: HostUserScope; member: AssignmentMember; task: number };
export type ChildPlacement = { admission: AssignmentProof; proofs: Ref[] };
export interface ChildHold extends Pick<EvidenceHost, "visible" | "external"> {
  current(db: Database): ChildProof | undefined;
  saved?(db: Database): void;
  // The saved generation and a later grant are independent writer records.
  launch?(db: Database): SavedLaunch | undefined;
  placement?(db: Database, checkpoint: string): ChildPlacement | undefined;
}
export type ChildCapture = (launch: AssignmentChild, physical: () => boolean, capture?: () => void, phase?: () => void) => void;
export type Unit = Binding & { beats?: BeatProof | null; args?: JsonValue };
export interface Destinations extends Pick<EvidenceHost, "provenance"> {
  // The writer resolves the effective invocation against the original approval.
  // The request is a selector only. Re-read the result before dispatch.
  child?(db: Database, invocation: string, slot: number, ids: Pick<AssignmentChild, "parent" | "task" | "conversation">): ChildHold | undefined;
  prepareRead?(call: ProducerCall, checkpoint: string, dispatch: boolean, live: () => boolean): Promise<boolean>;
  approved?(db: Database, call: ProducerCall): ApprovalPlan | undefined;
  unit?(db: Database, op: string, index: number): Unit | undefined;
  delivery?(db: Database): boolean;
}
export interface RunnerHold extends Destinations, Pick<EvidenceHost, "visible" | "external"> {
  current(db: Database): Enrollment | undefined;
  destination?(db: Database, intent: EffectIntent): Ref | undefined;
  release(): void;
}
export type Admission = Pick<AuthorityLease, "scope" | "root" | "store" | "actor" | "agent" |
  "run" | "origin" | "checkpoint" | "basis" | "limits" | "use"> & {
  recipient: string;
  registry: Awaited<ReturnType<ContractsPort["registry"]>>;
  incarnation?: string;
  catalog?: Catalog;
  commandDigest?: string;
  producer?: Producer;
  assignment?: AssignmentProof;
  // Independently held take-up and the original producer, even on replay.
  deliveryProof?: {
    packet?: DeliveryPacket;
  } & ({ child: ChildProof; launch?: SavedLaunch; admission: AssignmentProof | null; lead?: never }
    | { admission: null; lead: { conversation: number; task: number; input: number }; child?: never; launch?: never });
  enrollment?: Enrollment;
  traceAttempt?: number;
  field?: string;
  threadRun?: boolean;
  eventDigest?: string;
  binding?: Unit;
  // null records independently verified absence of a beat predicate.
  beats?: BeatProof | null;
};

// Held by the authenticated destination until release, including across awaits.
// Read the original immutable operation and current grant/path/dependencies under
// the writer. A recovery hold can attest only the original journal identity.
export interface Held extends Destinations, Pick<EvidenceHost, "visible" | "external" | "attest" | "observed" | "intake"> {
  current(db: Database): Admission | undefined;
  destination(db: Database, intent: EffectIntent): Ref | undefined;
  release(): void;
}

type Background = Extract<Lookup, { kind: "producer" | "recover" }>;
export type Original = { target: Press; control: Control; variant: OwnerCommand };
export interface AuthorityMount {
  limits(): AuthorityLimits;
  registry(): Admission["registry"];
  // The authenticated inventory issuer owns the principal and grant even
  // while admission is barred. A different identity requires a new mount.
  inventory(user: string): { scope: HostUserScope; barred: boolean; state: InventoryState };
  store(owner: SeatOwner): string | undefined;
  catalog(user: string, chat: string | undefined): string | undefined;
  seat(owner: SeatOwner): Writer | undefined;
  pending(user: string, scan: number, signal: AbortSignal): AsyncIterable<readonly Recovery[]>;
  recover(scope: TrustedRunScope, key: Recovery): Promise<"settled" | "unresolved">;
  hold(locator: Background, signal: AbortSignal): Promise<Held | undefined>;
  work(current: () => { facts: Admission; evidence: EvidenceService; effects: EffectService; child: ChildCapture; current(): boolean } | undefined,
    connect: (publish: EvidencePort["publish"], current: (evidence: EvidenceService) => boolean) => void): WorkPort;
  // The destination retains the independently observed press and revision.
  original?(call: { user: string; auth: CallAuth; signal: AbortSignal }, op: string): Promise<{
    current(): Original | undefined; release(): void;
  } | undefined>;
  enroll?(request: RunnerRequest, signal: AbortSignal): Promise<RunnerHold | undefined>;
  lead?(scope: TrustedRunScope, definition: string): AgentRef | undefined;
  open(): void;
  close(): Promise<void>;
}

export interface AuthoritySource extends Pick<AuthorityMount, "seat" | "work" | "open" | "close" | "limits" | "registry"> {
  readonly cursorKey: Uint8Array;
  // Resolve through the same open writer inventory as seat(), including the
  // original root on recovery. No store allocation or guessed thread for reads.
  store(owner: SeatOwner): string | undefined;
  writer(owner: SeatOwner): string | undefined;
  catalog(user: string, chat: string | undefined): Catalog | undefined;
  hold(locator: Lookup, signal: AbortSignal, auth?: CallAuth, definition?: (scope: RunScope) => Promise<string>): Promise<Held | undefined>;
  // Enumerate every authenticated root and journal family under the startup
  // barrier. Empty batches are progress. A partial walk must throw.
  pending(user: string, scan: number, signal: AbortSignal): AsyncIterable<readonly Recovery[]>;
  recover(scope: TrustedRunScope, key: Recovery): Promise<"settled" | "unresolved">;
  // state covers the validity of the ledger, including its active writers.
  // The lane separately checks the barrier and outstanding work for idle.
  inventory(user: string): { scope: HostUserScope; barred: boolean; state: InventoryState };
}

export interface LaneCalls {
  read<T>(auth: CallAuth, target: ReadTarget, signal: AbortSignal, call: (scope: TrustedRunScope) => Promise<T>): Promise<T>;
  command<T>(auth: CallAuth, target: Press, control: Control, variant: OwnerCommand, signal: AbortSignal,
    call: (scope: TrustedRunScope & OwnerScope) => Promise<T>): Promise<T>;
}

export interface LaneAuthority extends LaneCalls {
  activate(): Promise<void>;
  current(): HostUserScope | undefined;
  post(auth: CallAuth, session: string, message: string, sink: ReplySink, signal: AbortSignal,
    stored?: () => void): Promise<void>;
  produce<T>(producer: Producer, signal: AbortSignal, call: (scope: TrustedRunScope,
    services: { evidence: EvidenceService; effects: EffectService }) => Promise<T>): Promise<T>;
  correction?(admission: ToolAdmission): (CorrectionGrant & { call: ProducerCall; checkpoint: string }) | undefined;
  trace(target: TraceTarget): boolean;
  beatCount(scope: TrustedScope, work: WorkRef): { value: number; proof: Ref } | undefined;
}
