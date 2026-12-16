// §5.revisions. Only these locators cross into the independent store resolver.
// None carries a credential, a grant, a proposed action or a caller's proof.
import type { Database } from "bun:sqlite";
import type {
  Check, TurnRequest, ProducerTurn, ProducerLeadSession, ContractRegistration, ReplyReleaseCandidate, ReplyRequest, ReplyPermit, WindowDirectoryEntry, AuthorityUse, ContractPermission,
  AgentRef, ApprovalTarget, ArtifactRevision, AssignmentChild, AssignmentLocator, AssignmentMember, AuthorityLease, AuthorityLimits, AuthorityPort, ContractsPort, Control, DeliveryPacket, EvidencePort, EffectIntent, Fence, Receipt, ToolCtx, ToolResult, HostUserScope, InventoryState, OwnerCommand, OwnerScope, Ref,
  LiveAuthority, LiveObservation, LiveSelection, RunOnChange, RunView, JsonValue, ReplySink, RunScope, StockTraceRecord, ToolAdmission, TrustedRunScope, TrustedScope, WorkPort, WorkRef,
} from "rp-harness/contract";
import type { jobOwner, ReserveJob } from "./job-owner";
import type { ApprovalRow } from "../approvals";
import type { BoardLookup, BoardObserver } from "../board/observations";
import type { Run } from "../runs";
import type { SteerAction, SteerCall, SteerSource } from "../steer-binding";
import type { SteerPress } from "../../shared/steer";
import type { CallAuth } from "../../app/routes";
import type { EvidenceService } from "../evidence";
import type { EffectService } from "../effects";
import type { Approval, Request } from "../evidence/journal";
import type { EvidenceHost, ReadWitness } from "../evidence/scope";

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
  generationTask?: number;
};
export type Recovery = { store: string; op: string; index: number };
// A page can request one specific read with its send. It never supplies a
// plan, work assignment, template, grant or invocation.
export type CorrectionSelection = { id: string; rev: string; continuation?: { run: string; cursor: string } };
export type TalkRead = { kind: "guide"; tool: string }
  | { kind: "correction"; chat: string; selection: CorrectionSelection };
export type TalkReceipt = { session: string; chat: string | null; run: string; op: string; invocation: string; checkpoint: string };
export type TalkOrigin = Catalog & {
  catalog?: Catalog;
  writer: string;
  live(placing?: string | { op: string; prior?: string }): boolean;
  seal(value: unknown): string;
  verifyClosedCorrection(writer: string, run: string, original: string, binding: string, seal: string): boolean;
};
export type Lookup =
  | { kind: "history"; user: string; session: string }
  | { kind: "page"; user: string; target: ReadTarget | Press; op?: string; witness?: string }
  | { kind: "post"; user: string; session: string; run: string; message: string; read?: TalkRead }
  | { kind: "turn"; user: string; scope: TurnRequest["scope"] }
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
  grantDigest?: string;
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
type ObservedWriter = Awaited<ReturnType<typeof import("rp-harness").observeWriter>>["writer"];
export interface Writer {
  work?: ObservedWriter["work"];
  reporter?: ObservedWriter["reporter"];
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
export type CorrectionGrant = { source: Ref; version: string; selected?: true; firstInvocation: string; firstWriter?: string; rows: number; bytes: number };
export type ReadApproval = { policy: Ref; requiredRight?: string; right?: string; correction?: CorrectionGrant };
export type DeskGrant = {
  operation: { name: string; args: JsonValue };
  checkpoint: string; chat: string; stamp: string; reality: string; policy: Ref; approval: Approval;
  previous?: { request: Request; receipt: Receipt };
};
export type ApprovalPlan = {
  call: ProducerCall; plan: ProducerPlan;
  task?: { call: string; settlement?: { approval: string; duplicate: boolean } };
  read?: ReadApproval;
  desk?: DeskGrant;
};
// The original issuer holds these records until the parent is released.
// A rejoining runner also needs the writer's original dispatch receipt.
export type ChildProof = {
  parent: Enrollment; approval: ApprovalPlan; launch: AssignmentChild; enrollment: Enrollment; replay?: ToolAdmission;
};
export type SavedLaunch = { issuer: HostUserScope; member: AssignmentMember; task: number };
// One independent record per admitted task. A successor refers to the
// previous task. A later submission keeps its own, separate grant.
export type ChildPlacement = {
  admission: AssignmentProof; proofs: Ref[]; previous?: AssignmentLocator;
  // The previous generation's exact dispatched read, only within a submission.
  continued?: ApprovalPlan;
};
export type Sponsorship = { pin: ChildProof; saved: SavedLaunch; placements: ChildPlacement[] };
export interface ChildHold extends Pick<EvidenceHost, "visible" | "external"> {
  current(db: Database): ChildProof | undefined;
  saved?(db: Database): void;
  // The saved generation and a later grant are independent writer records.
  launch?(db: Database): SavedLaunch | undefined;
  placement?(db: Database, locator: AssignmentLocator): ChildPlacement | undefined;
  approved?(db: Database, locator: AssignmentLocator, call: ProducerCall): ApprovalPlan | undefined;
}
export type ChildCapture = (launch: AssignmentChild, physical: () => boolean, capture?: () => void, phase?: (placements: readonly ChildPlacement[], right?: string) => void) => string | void;
export type CallProof = NonNullable<Parameters<ProducerPort["authorize"]>[2]>;
export type DeskProof = { approved: ApprovalPlan; proof: CallProof; custody: string; record: Admission["use"] };
export type DeskRunner = (ctx: ToolCtx, name: string, args: JsonValue,
  run: (execution: import("../desk-effects").DeskExecution) => Promise<ToolResult>) => Promise<ToolResult>;
export type Unit = Binding & { beats?: BeatProof | null; args?: JsonValue; desk?: DeskProof };
export type DeskSlot = { unit: Unit; fence?: Fence; used: boolean };
// The application retains the original assignment and its policy. Neither
// the requested window nor a Harness-supplied invocation establishes access.
export interface LeadTicket {
  current(): boolean;
  enroll(session: ProducerLeadSession, signal: AbortSignal): Promise<Producer | undefined>;
  release(): void;
}
export type LeadLaunch = (run: Run, request: TurnRequest, sink: Omit<ReplySink, "accepted" | "content">,
  emit: (text: string, current: () => boolean) => "enqueued" | "buffered" | undefined) => ReturnType<import("rp-harness/contract").Harness["answer"]>;
export interface FirstLead {
  prepare?(scope: Omit<TurnRequest["scope"], "turn">): Promise<void>;
  check(): void;
  workflow(name: string): void;
  launch: LeadLaunch;
  open?(turn: string, scene: string, create: () => { id: string },
    reserve: <T>(publish: () => Promise<T>) => Promise<T>): Promise<{ id: string }>;
  capture?(run: Run, request: TurnRequest): void;
  close?(): void;
}
export interface InstalledPlay {
  status(scope: TurnRequest["scope"]): ReturnType<typeof import("./lead-receipt").placementStatus>;
  idle(): boolean;
  hold(auth: CallAuth, chat: string, signal: AbortSignal,
    take: () => Promise<{ request: import("../requests").RequestRecord }>): Promise<{ request: import("../requests").RequestRecord }>;
  changed(change?: import("../../adapter/lumiverse/events").ChatChange): void;
  begin(tagged: import("../../adapter/lumiverse/provider").TaggedTurn, stop: AbortSignal): FirstLead;
}
export interface LeadIssuer {
  start?(scope: import("rp-harness/contract").Scope, reader: AgentRef, moment: import("rp-harness/contract").AttachMoment):
    Promise<import("./lead-briefing").StartField | undefined>;
  play?: InstalledPlay;
  registry?(): Admission["registry"];
  first?(user: string, chat: string, generation: string): FirstLead;
  launch?: LeadLaunch;
  connect?(seal: (value: unknown) => string, address: (s: TurnRequest["scope"]) => Catalog | undefined): void;
  fresh?: true;
  registration(): ContractRegistration;
  original(scope: RunScope): Producer | undefined;
}
export interface LeadAccess {
  registration: ContractRegistration;
  membership: Ref;
  policy: Ref;
  member: LiveSelection;
  role?: { name: string; proof: Ref };
  draft: WindowDirectoryEntry;
  // One final, independently approved automatic reply. The writer retains
  // the cut, exact content hash and corresponding release unit separately.
  output?: {
    form: "message" | "tags"; op: string; sources: Ref[];
    choose?: true;
    window?: string;
    // The workflow file can prove absence only after ContractsApi.resolve.
    binding: { op: string; workflow: Ref; comparison: Ref; empty: Ref };
  };
  make: { request: ReplyRequest; permit: ReplyPermit };
  reads: Extract<AuthorityUse, { kind: "summary" | "detail" }>[];
  permissions: { call: ProducerCall; phases: ContractPermission[] }[];
}
type Origin = Parameters<EvidenceHost["provenance"]>[2];
export interface Destinations {
  // Only the authenticated writer sees this private comparison. An owner
  // supporting restart retains it with the intent and returns it from unit().
  provenance(db: Database, scope: TrustedScope, origin: Origin & { deskUnit?: Unit }): ReturnType<EvidenceHost["provenance"]>;
  outline?: import("./lead-outline").LeadOutline;
  // Independently inspected public head of the original enrolled draft.
  inspectDraft?(): Promise<void>;
  placeLead?(current: () => boolean, ...part: Parameters<NonNullable<ReplySink["accepted"]>>):
    ReturnType<NonNullable<ReplySink["accepted"]>>;
  draftRevision?(db: Database): string | undefined;
  releaseUnit?(db: Database, request: ReplyRequest, bindingRev: string, candidate: ReplyReleaseCandidate, check?: Check): Unit | undefined;
  admitLead?(input: ProducerTurn, signal: AbortSignal): Promise<LeadTicket | undefined>;
  briefing?: import("./lead-briefing").LeadBriefing;
  liveActor?: ActorProof;
  // The writer resolves the effective invocation against the original approval.
  // The request is a selector only. Re-read the result before dispatch.
  child?(db: Database, invocation: string, slot: number, ids: Pick<AssignmentChild, "parent" | "task" | "conversation">): ChildHold | undefined;
  dispatchTalk?(call: ProducerCall, live: () => boolean): Promise<boolean>;
  finishTalk?(live: (readOp?: string) => boolean): Promise<void>;
  prepareTask?(call: ProducerCall, checkpoint: string, dispatch: boolean, live: () => boolean,
    proof: NonNullable<Parameters<ProducerPort["authorize"]>[2]>): Promise<boolean>;
  prepareRead?(call: ProducerCall, checkpoint: string, dispatch: boolean, live: () => boolean): Promise<boolean>;
  approved?(db: Database, call: ProducerCall): ApprovalPlan | undefined;
  unit?(db: Database, op: string, index: number): Unit | undefined;
  delivery?(db: Database): boolean;
}
export interface RunnerHold extends Destinations, Pick<EvidenceHost, "visible" | "external"> {
  issue?(checkpoint: string, authorization: string): Promise<void>;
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
  receiptOnly?: boolean;
  live?: LiveRecord;
  producer?: Producer;
  assignment?: AssignmentProof;
  // Independently held take-up and the original producer, even on replay.
  deliveryProof?: {
    packet?: DeliveryPacket;
    placements?: ChildPlacement[];
  } & ({ child: ChildProof; launch?: SavedLaunch; admission: AssignmentProof | null; lead?: never }
    | { admission: null; lead: { conversation: number; task: number; input: number }; child?: never; launch?: never });
  leadAccess?: LeadAccess;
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
  current(db: Database, placing?: string, witness?: ReadWitness): Admission | undefined;
  leadRefs?(db: Database, scope: TrustedScope, recipient: string, selection: Admission["beats"]): readonly Ref[] | undefined;
  head?(): LiveObservation | undefined;
  destination(db: Database, intent: EffectIntent): Ref | undefined;
  release(): void;
}

type Background = Extract<Lookup, { kind: "producer" | "recover" }> | (Extract<Lookup, { kind: "turn" }> & { address: Catalog; writer: string });
export type CloseSelection = { session: string; chat: string | null; generation: string; rev: string; epoch: string; attempt?: string };
export type Original = {
  target: Press; control: Control; variant: OwnerCommand; live?: LiveRecord;
  lookup?: string;
  close?: { scope: TrustedRunScope; store: string; writer: string; opened: number; catalog?: Catalog & { writer: string } };
};
export type CloseIntent = (call: SteerCall, op: string, close?: CloseSelection) => Promise<Original | undefined>;
// Writer-owned, supplied only at the existing bindAuthority installation.
export interface LiveRecord {
  scope: TrustedRunScope;
  writer: string;
  store: string;
  action: SteerAction;
  head: LiveObservation;
  confirmTurn?: string;
  adapterGeneration?: string;
  mandate?: Ref;
  // These projections are required only for the corresponding actions.
  view?: RunView;
  recipient?: { address: string; to: string };
  lead?: { key: string; standing: boolean };
  jobStamp?: string;
  custody?: Pick<AuthorityLease, "actor" | "checkpoint" | "basis"> & { origin: WorkRef };
}
export interface PressHold extends Partial<Pick<EvidenceHost, "visible" | "external">> {
  current(): Original | undefined;
  prior?: { writer: string; witness: string };
  // Independently observed current selection. A retained receipt needs
  // only current(), including its original immutable selection.
  head?(): LiveObservation | undefined;
  release(): void;
}
export interface ActorProof {
  approval?(target: ApprovalTarget, at?: number): boolean;
  member(): LiveSelection | undefined;
  observe(read: () => Promise<string | undefined>, custody: NonNullable<LiveRecord["custody"]>): () => void;
  // Exact persisted approval, still visible and usable by this enrollment.
  retained(op: string): { original: Original; on?: Required<RunOnChange> } | undefined;
}
export type TalkActor = { member: LiveSelection; custody: NonNullable<LiveRecord["custody"]> };
export interface JobObserver {
  board: BoardLookup;
  lane(scope: TrustedScope, id: string): string | undefined;
}
export type ObserveTalk = (scope: TrustedRunScope, run: string) => TalkActor | undefined;
export interface ThreadWriter {
  active: ObserveTalk;
  jobPress?(op: string): boolean;
  current(session: string): NonNullable<Original["close"]> | undefined;
  seal(value: unknown): string;
}
export interface FirstTalk {
  page(): boolean;
  members(placed?: string): boolean;
}
export interface ThreadOwner {
  owns?(user: string, op: string): boolean;
  issued?(auth: SteerCall["auth"]): boolean;
  connect(writer: ThreadWriter): void;
  open(auth: CallAuth, chat: string | null, signal: AbortSignal, first?: FirstTalk): Promise<{ session: string; store: string; attempt: string }>;
  withdraw(call: SteerCall, op: string): Promise<boolean>;
}
export interface LiveInputs {
  board?: BoardLookup;
  /** Return the count of attached members at this catalog, independently of trace intake. */
  observeTalk?(read: ObserveTalk, stop: AbortSignal, jobs?: JobObserver): (scope: TrustedRunScope) => number;
  actor?(request: RunnerRequest, lead?: ProducerLeadSession): ActorProof | undefined;
  activation: LiveAuthority["activation"];
  mandate?(user: string, ref: Ref, action: SteerAction, press: SteerPress): Promise<SteerCall | undefined>;
}
export type PressRequest = SteerCall & { close?: CloseSelection; selection?: { action: SteerAction; press?: SteerPress; mandate?: Ref } };

export interface AuthorityMount {
  history?(writer: string, store: string): string | undefined;
  taskProvenance?: import("../retention-install").RetentionControl["provenance"];
  installTasks?(mount: AuthorityMount, cursorKey: Uint8Array,
    page: (auth: CallAuth, scope: TrustedRunScope, store: string, signal: AbortSignal) =>
      Pick<TalkOrigin, "scope" | "live" | "writer"> | undefined): import("../work/assistant").TaskIssuer;
  reserveJob?: ReserveJob;
  jobRegistration?: import("../retention-job").JobRegistration;
  leadIssuer?: LeadIssuer;
  limits(): AuthorityLimits;
  registry(): Admission["registry"];
  // The authenticated inventory issuer owns the principal and grant even
  // while admission is barred. A different identity requires a new mount.
  inventory(user: string): { scope: HostUserScope; barred: boolean; state: InventoryState };
  store(owner: SeatOwner): string | undefined;
  catalog(user: string, chat: string | undefined): string | undefined;
  seat(owner: SeatOwner): Writer | undefined;
  pending(user: string, scan: number, signal: AbortSignal): AsyncIterable<readonly Recovery[]>;
  recover(scope: TrustedRunScope, key: Recovery, settle: (id: number) => Promise<void>): Promise<"settled" | "unresolved">;
  hold(locator: Background, signal: AbortSignal): Promise<Held | undefined>;
  work(current: () => { facts: Admission; evidence: EvidenceService; effects: EffectService; child: ChildCapture; dispatched?(id: string): { approval: ApprovalPlan; receipt: string } | undefined; sponsorship?: Sponsorship; current(): boolean } | undefined,
    connect: (publish: EvidencePort["publish"], current: (evidence: EvidenceService) => boolean) => void): WorkPort;
  // The destination retains the independently observed press and revision.
  threads?: ThreadOwner;
  original?(call: PressRequest, op: string): Promise<PressHold | "ambiguous" | undefined>;
  live?: LiveInputs;
  submit?(origin: TalkOrigin, request: RunnerRequest, read: TalkRead | undefined,
    enroll: () => Promise<RunnerHold | undefined>): Promise<RunnerHold | undefined>;
  receipt?(origin: TalkOrigin, key: TalkReceipt, action: "verify" | "withdraw", signal: AbortSignal): Promise<boolean>;
  enroll?(request: RunnerRequest, signal: AbortSignal): Promise<RunnerHold | undefined>;
  lead?(scope: TrustedRunScope, definition: string): AgentRef | undefined;
  open(): void;
  close(): Promise<void>;
}

export interface AuthoritySource extends Pick<AuthorityMount, "leadIssuer" | "seat" | "work" | "open" | "close" | "limits" | "registry"> {
  firstCatalog?(auth: CallAuth): boolean;
  emptyTalks?(scope: TrustedRunScope): (() => boolean) | undefined;
  history?(signal: AbortSignal, batch: (session: string) => Promise<boolean>): Promise<void>;
  tasks?: import("../work/assistant").TaskIssuer;
  jobs?: ReturnType<typeof jobOwner>;
  observeTalk?(read: ObserveTalk, stop: AbortSignal, count: (scope: TrustedRunScope) => number, jobs: JobObserver): void;
  activeTalks?(scope: TrustedRunScope): number | undefined;
  openThread?: ThreadOwner["open"];
  withdrawThread?: ThreadOwner["withdraw"];
  readonly cursorKey: Uint8Array;
  receipt?(auth: CallAuth, key: TalkReceipt, action: "verify" | "withdraw", signal: AbortSignal): Promise<boolean>;
  steering?: SteerSource & BoardObserver;
  closeIntent?: CloseIntent;
  activation?: LiveAuthority["activation"];
  // Resolve through the same open writer inventory as seat(), including the
  // original root on recovery. No store allocation or guessed thread for reads.
  store(owner: SeatOwner): string | undefined;
  writer(owner: SeatOwner, store?: string): string | undefined;
  catalog(user: string, chat: string | undefined): Catalog | undefined;
  hold(locator: Lookup, signal: AbortSignal, auth?: CallAuth, definition?: (scope: RunScope) => Promise<string>):
    Promise<(Held & { readonly turnWriter?: string; readonly retainedWriter?: (owner: SeatOwner, store: string) => boolean }) | undefined>;
  // Enumerate every authenticated root and journal family under the startup
  // barrier. Empty batches are progress. A partial walk must throw.
  pending(user: string, scan: number, signal: AbortSignal): AsyncIterable<readonly Recovery[]>;
  recover: AuthorityMount["recover"];
  // state covers the validity of the ledger, including its active writers.
  // The lane separately checks the barrier and outstanding work for idle.
  inventory(user: string): { scope: HostUserScope; barred: boolean; state: InventoryState };
}

export type CancelAdapter = (current: () => boolean) => Promise<boolean>;

export interface LaneCalls {
  read<T>(auth: CallAuth, target: ReadTarget, signal: AbortSignal, call: (scope: TrustedRunScope) => Promise<T>,
    expectedHead?: { limit: number; bytes: number; high: number; rev: string }): Promise<T>;
  command<T>(auth: CallAuth, target: Press, control: Control, variant: OwnerCommand, signal: AbortSignal,
    call: (scope: TrustedRunScope & OwnerScope, bindStop: (cancel: CancelAdapter) => void) => Promise<T>, witness?: string): Promise<T>;
}

export interface LaneAuthority extends LaneCalls {
  firstCatalog?(auth: CallAuth, signal: AbortSignal): boolean;
  emptyTalks?: AuthoritySource["emptyTalks"];
  startJob?: ReturnType<typeof jobOwner>["start"];
  resumeJob?: ReturnType<ReturnType<typeof jobOwner>["port"]>["resume"];
  jobApproval(call: SteerCall, job: string): Promise<{
    selection: { id: string; call: string; press: Omit<SteerPress, "op" | "confirmTurn"> & { run: string; attempt: string } };
    current(page: ApprovalRow[]): boolean;
  } | undefined>;
  jobReadLimits(): Pick<AuthorityLimits, "rows" | "bytes" | "preview" | "documentBytes">;
  openThread?: ThreadOwner["open"];
  withdrawThread?: ThreadOwner["withdraw"];
  steering?: SteerSource;
  closeIntent?: CloseIntent;
  prepareHistory?(): Promise<void>;
  activate(): Promise<void>;
  current(): HostUserScope | undefined;
  post(auth: CallAuth, session: string, message: string, sink: ReplySink, signal: AbortSignal,
    stored?: () => void, read?: TalkRead): Promise<void>;
  receipt?(auth: CallAuth, key: TalkReceipt, action: "verify" | "withdraw", signal: AbortSignal): Promise<boolean>;
  produce<T>(producer: Producer, signal: AbortSignal, call: (scope: TrustedRunScope,
    services: { evidence: EvidenceService; effects: EffectService }) => Promise<T>): Promise<T>;
  desk?: DeskRunner;
  correction?(admission: ToolAdmission): (CorrectionGrant & { call: ProducerCall; checkpoint: string }) | undefined;
  trace(target: TraceTarget): boolean;
  beatCount(scope: TrustedScope, work: WorkRef): { value: number; proof: Ref } | undefined;
}
