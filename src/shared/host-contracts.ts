// PLAN §§1–3, W5. RPE owns the shapes its route declarations publish.
export type {
  AgentOperation, AgentRef, AgentWay, CallCache, CallFailureKind, CommandReceipt, ConsentGrant, DefinitionRun,
  ExternalEntry, GapCheck, HaltCause, JobLimits, JobRefusal, JobState, LimitHit,
  LocatedSlices, ModelLimits, PartSpend, PlayerAsk, RebuiltMessage, Ref, Release, RequestPart,
  RequestPartKind, ResumePoint, RuleFiring, RuleTest, RunOutcome, RunScope, RunView, RunWait,
  Sampling, Scope, ScopeRef, SentItem, ServerSignInStart, ServerSignInState, SessionAtWork, SliceKind,
  TraceDelta, TraceRecord, TurnKind, TurnMore, Usage, UsageCost, UserSessionScope, WaitOn,
  WaitRecord, WaitView, WorkRef,
} from "./api";

import type * as Api from "./api";
import type { JsonValue, UserScope, AgentRef, RunScope, Scope, Effort } from "rp-harness/contracts";
export type { JsonValue } from "rp-harness/contracts";
export type { PromptEditAsk as PromptMapEdit, CompactionShown as CompactionView,
  CarryMode as Carry, HeldWindowItemShown as HeldWindowItem } from "./api";
export type RunOnChange = { model?: string; connection?: string; effort?: Effort };
export type JobTarget = { job: string; generation: string; rev: string; run: string | null };
export type JobQuestionTarget = { job: string; generation: string; rev: string; run: string; question: string; questionRev: string };
export type JobAnswer = { go: "end" } | { go: "on"; askAt?: number };
export type JobResumeOptions = RunOnChange & { from?: number; more?: Api.JobLimits };
export interface JobStart {
  agent: string; brief: string; memberIds?: string[]; attach?: string[]; plays?: string; for?: string;
  leave?: string[]; limits?: Api.JobLimits; afterRestart?: "interrupted";
}
export type JobPage = { jobs: JobView[]; next?: string };
export type JobQuery = { chat?: string; states?: Api.JobState[]; limit?: number; cursor?: string };
export interface JobRecords {
  get(at: UserScope, id: string): Promise<JobView | undefined>;
  set(at: UserScope, record: JobView): Promise<void>;
  list(at: UserScope, query: JobQuery): Promise<JobPage>;
  prune(at: UserScope, before: number): Promise<number>;
  delete(at: UserScope, id: string): Promise<void>;
}
export interface StorePort {
  jobs: JobRecords;
  get(at: UserScope, key: string): Promise<JsonValue | undefined>;
  set(at: UserScope, key: string, value: JsonValue): Promise<void>;
  update(at: UserScope, key: string, change: (value?: JsonValue) => JsonValue | undefined): Promise<JsonValue | undefined>;
  delete(at: UserScope, key: string): Promise<void>;
  list(at: UserScope, prefix: string, page?: { after?: string; limit: number }): Promise<string[]>;
}
export type LanePermission = "auto" | "confirm" | "never";
export type ApprovalAnswer = { go: true } | { go: false; reason?: string };
export type ApprovalSettled = { answered: ApprovalAnswer } | { takenDown: "stopped" | "ended" };
export type ApprovalDelivery = { answered: true } | { answered: false; why: "settled" | "unknown" | "closed" };
export interface ApprovalAsk {
  id: string; agent: Api.AgentRef; callId: string; tool: string; lane: string; args: JsonValue; at: number;
  target?: Record<"id" | "run" | "generation" | "agent" | "callId" | "argsDigest" | "tool" | "lane" | "rev", string>;
}
export interface ApprovalsPort {
  permission(at: RunScope, lane: string): Promise<LanePermission>;
  asked(at: RunScope, ask: ApprovalAsk): Promise<ApprovalAnswer | undefined>;
  settled(at: RunScope, id: string, how: ApprovalSettled): Promise<void>;
}
export type ResumableTurn = Omit<Api.HaltedTurn, "turn" | "message" | "tried"> & { scope: Scope & { turn: string } };
export type ReplyError = NonNullable<Api.HaltedTurn["error"]>;
export type ResumeOptions = RunOnChange & { shown?: "keep" | "drop"; from?: number; more?: Api.TurnMore };
export type RunStatus = Api.RunOutcome["status"];
export type RunAs = { ways?: readonly Api.AgentWay[]; purpose?: string; playsUser?: true; session?: string; weighty?: true; connection?: string };
export interface AttachMoment {
  task: string; message?: string; purpose?: string; preview?: true; handedBy?: string;
  stretch?: { key: string; first: boolean; since?: string; sinceAt?: number }; reply?: { part: string; beats?: string[] };
}
export interface ReaderSource { name: string; text: string }
export interface FactDef { name: string; counts: string; by?: string[]; fields?: string[] }
export interface FactValue {
  count: number; names?: string[]; by?: Record<string, number>; namesBy?: Record<string, string[]>;
  rowGroups?: Record<string, string[][]>; fields?: Record<string, JsonValue>;
}
export interface FactsPort {
  defs(): FactDef[];
  read(scope: RunScope, names?: string[], agent?: AgentRef): Promise<Record<string, FactValue>>;
}
export interface Span { from: number; to: number }
export interface HistoryRange extends Span { covered?: boolean }
export interface ChatMessage {
  id: string; index: number; role: "user" | "assistant" | "system"; name: string;
  text?: string; hidden?: true; summarized?: true; at?: number; story?: false;
}
export type ChatQuery = { text: string; within?: HistoryRange; limit?: number };
export type ChatHit = Pick<ChatMessage, "id" | "index" | "role" | "name" | "story"> & Pick<SearchHit, "snippet" | "how">;
export interface ChatPort {
  info(at: Scope): Promise<{ length: number; hiddenReadable: boolean; ranges: Record<string, HistoryRange> }>;
  read(at: Scope, range: HistoryRange): Promise<ChatMessage[]>;
  position(at: Scope, id: string): Promise<number | undefined>;
  search(at: Scope, query: ChatQuery): Promise<ChatHit[]>;
}
export interface SearchHit { ref: string; title: string; snippet: string; how: "words" | "meaning" }
export type GapQuery = { topic: string; terms: string[]; limit: number; reader: Api.AgentRef };
export interface Searcher { name: string; search(scope: Scope, query: GapQuery): Promise<SearchHit[]> }
export interface WebQuery { text: string; limit?: number; signal?: AbortSignal; maxBytes?: number }
export interface WebSearchPort {
  enabled(scope: RunScope): Promise<boolean>;
  search(scope: RunScope, query: WebQuery): Promise<SearchHit[]>;
}
export type WebSearchCause = { kind: "status"; status: number } | { kind: "page" | "unreachable" | "moved" }
  | { kind: "late"; seconds: number } | { kind: "other"; words: string };
export type Switchable = { name: string; target: string; kind: "hook" | "rule-command" | "command-tool" | "mcp-server" | "http-tool" | "mcp-sign-in" | "connection" | "code-mode" };
export interface SwitchesPort { state(user: string, thing: Switchable): Promise<"on" | "waiting" | "off"> }
export interface ActivatedLore { id: string; source: string; title: string; how?: "constant" | "keyword" | "vector" | "sticky"; carried?: string }
export interface LoreEntry extends Pick<ActivatedLore, "id" | "source" | "title"> {
  text: string; keys: string[]; gist?: string; revision?: string; secrets?: { id: string; heldBy: string[] }[];
  knowing?: { by: "anyone" } | { by: "characters"; names: string[] } | { by: "gate"; gate: string; open: boolean };
}
export type SinceItem = {
  kind: "edit" | "delete" | "unplayed" | "job" | "awaiting" | "restacked" | "player-edit" | "saved-differs" | "cut-short" | "swiped" | "request" | "migrated";
  text: string; turn?: string; range?: HistoryRange;
};
export type StreamPiece = Pick<Api.TraceDelta, "run" | "agent" | "call" | "at" | "key"> & {
  scope: RunScope; path: Api.ScopeRef; generation: string; attempt: number; fromSeq: number; toSeq: number;
  text?: string; textAt?: number; thinking?: string; thinkingAt?: number;
};

import type { Ref, ScopeRef, WorkRef } from "./api";
import type { PaneCheck, PaneReceipt } from "./panes";
export type Sequence = `${bigint}`;
export interface TrustedScope extends UserScope {
  chat: string | undefined; host: string; principal: string; grant: Ref; generation: string; path: ScopeRef;
}
export type TrustedRunScope = TrustedScope & Api.RunScope;
export type TrustedChatScope = TrustedScope & Scope;
export interface Basis {
  scope: ScopeRef; sources: Ref[]; contracts: Ref[];
  reads: { query: Ref; scope: ScopeRef; visibility: Ref; collection: Ref }[];
}
export type BasisCheck = { status: "current" } | { status: "conflict"; changed: Ref[] } | { status: "unknown" | "forbidden"; cause: string };
export interface SourceMaterial {
  source: Ref; size: number; unit: "bytes" | "utf16" | "tokens"; mode: "required" | "reference"; requiredBy?: Ref; recoveryRef?: Ref;
}
export interface Delivery extends SourceMaterial {
  id: string; recipient: string; conversation: string; request: string; entry?: string; span?: Span & { part: string; digest: string };
  form: "whole" | "range" | "outline" | "pointer" | "missing" | "superseded" | "unknown";
  status: "offered" | "admitted" | "request-visible" | "transport" | "response" | "acknowledged" | "unknown";
  offeredSeq: Sequence; placedSeq?: Sequence; visibleSeq?: Sequence; sentSeq?: Sequence; responseSeq?: Sequence; acknowledgedSeq?: Sequence;
}
export interface EffectIntent {
  op: string; index: number; kind: string; actor: string; origin: WorkRef; basis: Basis; target: string; argsDigest: string; consentRef?: Ref;
}
export interface Receipt extends PaneReceipt {
  attempt: string; changes: Ref[]; prior: Ref[]; resultRefs: Ref[]; cause?: string; seq: Sequence; undoGroup?: string; destinationRef?: Ref;
}
export type Check = PaneCheck & { work: WorkRef; fence?: string };
export interface Fence {
  id: string; op: string; index: number; scope: ScopeRef; action: string; bindingRev: string; basis: Basis; grant: Ref; pinned: Ref[];
}
export type FenceDecision = { state: "committed"; fence: string; receipt: Receipt & { state: "committed" } }
  | { state: "aborted"; fence: string; cause: string } | { state: "unresolved"; fence: string };
export interface ContractFences {
  prepare(at: TrustedScope, intent: EffectIntent, action: string,
    proof: { bindingRev: string; decision?: Extract<FenceDecision,{state:"aborted"}> }):
    Promise<({ prepared: true; fence: Fence } | { prepared: false; denied: string }) & { checks: Check[] }>;
  finish(at: TrustedScope, op: string, index: number, decision: FenceDecision): Promise<FenceDecision>;
  decision(at: TrustedScope, op: string, index: number): Promise<FenceDecision | undefined>;
}
export interface AcceptedPart {
  scope: ScopeRef; run: string; generation: string; work: WorkRef; part: Ref; order: number; decision: Extract<FenceDecision,{state:"committed"}>;
}
export type ReleaseCut = {
  scope: ScopeRef; prepare: string; lead: string; writer?: string; windows: Ref[]; parts: Ref[]; high: Sequence;
  sessions: { key: string; incarnation: string; conversation: number; entry: number; stretch?: string; inbox: string }[];
} & ({ state: "complete"; completion: string } | { state: "prepared" | "unresolved"; completion?: never });
export interface ProducerLeadSession {
  key: string; incarnation: string; conversation: number; turnId: string; firstEntry: number;
  standing?: { key: string; session: string; incarnation: string; conversation: number };
}
export interface EvidenceEdge {
  id: string; from: Ref; to: Ref; relation: "use" | "excerpt" | "support" | "contradiction" | "replacement" | "derivation" | "possible_match";
  producer: WorkRef; audience: string[]; recordedSeq: Sequence; reasonRef?: Ref; strength: "direct" | "independent" | "candidate" | "unknown";
}
export interface WorkEvent {
  id: string; sourceStore: string; generation: string; seq: Sequence; scope: ScopeRef; work: WorkRef; kind: string;
  causeId?: string; at: number; audience: string[]; rev: string; payloadRef?: Ref;
}
export type EventAck = Pick<WorkEvent,"id"|"generation"|"sourceStore"|"seq"> & { status: "recorded" | "duplicate"; deliveryDigest?: string };
export interface ToolAdmission {
  scope: TrustedRunScope; invocation: string; parent?: string; work: WorkRef; basis: Basis; op: string;
  intents: readonly EffectIntent[]; approvals: readonly Ref[]; fences: readonly Fence[];
}
export interface ToolCtx {
  scope: Api.RunScope; agent: Api.AgentRef; signal: AbortSignal; run: string; callId: string; permissions?: Readonly<Record<string, Api.CallPermission>>; wakingWindow?: string;
  onUpdate?(value: ToolResult): void;
  reader?(question: string, sources: ReaderSource[]): Promise<ToolResult>;
  admission?: ToolAdmission; right?: string;
}
export interface ApprovalsApi { answer(user: string, id: string, answer: ApprovalAnswer): Promise<ApprovalDelivery> }
export interface ExternalApi {
  list(scope: Scope): Promise<Api.ExternalEntry[]>;
  signIn(user: string): {
    start(name: string, options?: {redirect?: string}): Promise<Api.ServerSignInStart>;
    finish(flow: string, answer: {url: string} | { code: string; state: string; iss?: string }): Promise<Api.ServerSignInState>;
    cancel(flow: string): Promise<void>;
    out(name: string): Promise<void>;
    state(name: string): Promise<Api.ServerSignInState>;
  };
}
export type PromptPart = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string } | { type: "image"; url: string };
type Preset = { id: string; name?: string; revision?: string };
type Role = ChatMessage["role"] | "tool";
export interface PromptMap {
  format: 1; preset: Preset; slices: { marker: string; kind: Api.SliceKind; line: string; behaviour: "fixed" | "scene" | "turn";
    find: { signature?: string; after?: string; before?: string; block?: string; role?: Role }; edited?: true }[];
}
export interface RawLayout {
  messages: { role: Role; length: number; hash: string; images?: number; thinking?: { length: number; hash: string };
    parts: { start: number; end: number; role: Role; hash: string; kind: "history" | "lore" | "other" | "unknown";
      source?: { id: string; index: number }; summarized?: true; blocks: { block: number; start: number; end: number }[] }[] }[];
  complete: boolean; blocks: { name: string; type: string; role?: Role; text: string; id?: string; kind?: Api.SliceKind }[];
  blocksFrom: "breakdown" | "dry-run" | null; preset: Preset | null;
}
export interface PictureKept {
  by: Api.AgentRef; callId: string; path: string; mimeType: string; bytes: number; width?: number; height?: number;
  connection: string; model: string; prompt: string; reply: boolean; usage?: Api.Usage;
}

export type JobView = Api.JobView & { memberIds?: string[]; work?: Api.WorkRef };
export type SessionView = Omit<Api.SessionShown,"scene"|"displayName"|"characterId"|"isUnderstudy">;
export type StandingView = Omit<Api.StandingShown, "displayName" | "characterId" | "isUnderstudy" | "atWork">;
export type StandingWindowView = Omit<Api.StandingHoldingReply, "displayName" | "characterId" | "isUnderstudy"> & { lastHandAt?: number };
export type StretchView = NonNullable<StandingView["last"]> & { key: string; cause?: string };
export type DeskResult = import("rp-harness/contracts").ToolResult & { content: ToolContent[]; kept?: string; reports?: string[]; marks?: string[]; data?: JsonValue; error?: boolean; receipts?: Receipt[]; sources?: SourceMaterial[] };

export interface JobsApi {
  start(scope: UserScope | RunScope, ask: JobStart): Promise<JobView | Api.JobRefusal>;
  cancel(user: string, id: string): Promise<JobView | Api.JobRefusal | { refused: "missing" } | undefined>;
  list(query: UserScope & JobQuery): Promise<JobPage>;
  get(user: string, id: string): Promise<JobView | undefined>;
  hold(user: string, id: string): Promise<JobView | Api.JobRefusal>;
  letGo(user: string, id: string): Promise<JobView | Api.JobRefusal>;
}
export interface LiveApi { pause(user: string, id: string): Promise<boolean>; letGo(user: string, id: string): Promise<boolean> }

export interface PromptPort {
  layout(at: Scope): Promise<RawLayout>;
  map(at: Scope): Promise<PromptMap | undefined>;
  saveMap(at: Scope, map: PromptMap, by: Api.AgentRef): Promise<void>;
  saveLocated(at: Scope, slices: Api.LocatedSlices): Promise<void>;
}
export type ShownSlice = Api.PromptSliceShown;
export type ListedFact = Omit<Api.FactShown, "value" | "rules">;
export interface LorePort {
  read(at: Scope, ids: readonly string[], reader: Api.AgentRef, signal?: AbortSignal, purpose?: "tool" | "activation"): Promise<LoreEntry[]>;
  search(at: Scope, query: { text: string; sources?: string[]; limit?: number }, reader: Api.AgentRef, signal?: AbortSignal):
    Promise<(Pick<SearchHit,"snippet"|"how"> & Pick<LoreEntry,"id"|"title"|"source">)[]>;
  activated(at: Scope): Promise<ActivatedLore[]>;
}
export interface ContractsPort extends ContractFences {
  registry(at: TrustedScope): Promise<{ rev: string; actions: string[]; roles: string[]; predicates: string[] }>;
}
export type Interruption = "question" | "failure" | "urgent" | "input" | "stale" | "pause" | "stop" | "cancel" | "deadline" | "cycle" | "revoked" | "unavailable";
export interface Join {
  id: string; caller: WorkRef; assignment: string; rev: string; selector: "one" | "named" | "any" | "all"; detail: Ref;
  checkpoint: string; generation: string; watermark: Sequence; state: "waiting" | "ready" | "detached" | "interrupted";
  winningEvent?: string; ready: number; pending: number; interrupt?: Interruption; cycle?: Ref; deadline?: number;
}
export type SubmissionTarget = Record<"piece"|"attempt"|"submission"|"generation",string>;
type ResultTarget = { work: WorkRef & { piece: string }; result: Ref; provisional: boolean };
export interface PieceSummary {
  id: string; assignment: string; slot: number; rev: string; changed: number; freshness: "current" | "stale" | "off-path" | "unknown";
  state: "queued" | "running" | "waiting" | "paused" | "interrupted" | "completed" | "failed" | "cancelled" | "refused";
  lastSeq: Sequence; detail: Ref; current: SubmissionTarget | null; result?: ResultTarget; latestPartial?: ResultTarget;
}
export interface HostTool {
  name: string; family: string; tier: string; description: string; parameters: import("rp-harness/contracts").JsonSchema; dataSchema?: import("rp-harness/contracts").JsonSchema;
  admission?: { actions: string[]; recovery: "receipt" };
  lane?: string; right?: string; rightStates?: readonly string[]; parallel?: boolean; reading?: boolean; replay?: string;
  lanes?(args: JsonValue, ctx: ToolCtx): Promise<readonly CallLane[]> | readonly CallLane[];
  run(args: JsonValue, ctx: ToolCtx): Promise<ToolResult>;
}

export type { CallPermission, DefinitionKeySource, DefinitionPartView, DefinitionSkill, Handed, HookEvent,
  RegisteredTool, RuleView, RunSource, SeatUnkept, ToolCallView, TraceEvent, WorkflowView,
  AgentShown as ListedDefinition, CompactReply as CompactView,
  StackPartRow as StackPart, TreeFileKind as FileKind } from "./api";
export type Clock = Required<import("rp-harness/contracts").Clock>;
export type Layer = Required<Pick<import("rp-harness/contracts").Layer, "folders">> & import("rp-harness/contracts").Layer;
export type ToolContent = import("rp-harness/contracts").HostToolContentBlock;
export type ToolResult = DeskResult;
export type CallLane = { lane: string; args: JsonValue };
export type ToolTier = "read" | "write" | "act";
export type ChatInfo = Awaited<ReturnType<ChatPort["info"]>>;
export type ChatRole = ChatMessage["role"];
export type PromptRole = Role;
export type RawBlock = RawLayout["blocks"][number];
export type RawMessage = RawLayout["messages"][number];
export type RawPart = RawMessage["parts"][number];
export type LoreQuery = Parameters<LorePort["search"]>[1];
export type LoreHit = Awaited<ReturnType<LorePort["search"]>>[number];
export type LoreSecret = NonNullable<LoreEntry["secrets"]>[number];
export type LoreKnowing = NonNullable<LoreEntry["knowing"]>;
export type SwitchState = Awaited<ReturnType<SwitchesPort["state"]>>;
export type StoreInfo = { name: string; line: string };
export type StoreItem = { ref: string; store: string; title: string; text: string };
export type StoresQuery = { text: string; stores?: string[]; limit?: number };
export interface StoresPort {
  list(scope: Scope): Promise<StoreInfo[]>;
  search(scope: Scope, query: StoresQuery): Promise<SearchHit[]>;
  read(scope: Scope, ref: string): Promise<StoreItem | undefined>;
}
export interface PassError { code: string; failure?: Api.CallFailureKind; detail?: string }
export interface PassRequest { connection: string | null; body: import("rp-harness/contracts").JsonObject }
export interface PassSink {
  content(delta: string): void;
  reasoning(delta: string): void;
  finish(result: { content: string; reasoning?: string; model?: string; toolCalls?: { id: string; name: string; args: JsonValue }[]; finishReason: string; usage: Api.Usage }): void;
  error(error: PassError): void;
}
export type Embedded = { status: "none"; words?: string } | { status: "failed"; words: string }
  | { status: "embedded"; connection: string; model: string; vectors: number[][] };
export type FileProblem = Api.TreeFileProblem & { path: string; level?: Api.LayerLevel };
export type DefinitionView = Pick<Api.AgentShown, "name" | "path" | "level" | "off" | "tier" | "lane" | "purposes" | "given">;
export interface Suggestion {
  target: { file: string } | { lore: string } | { newLore: true }; text: string; reason: string; was?: string;
  draft?: { book: string; title: string; keys: string[] };
}
export type EarlierStore = Api.EarlierStoreKept;
export interface DurablePort {
  file(owner: { user: string; chat?: string; session?: string }): Promise<string>;
  earlier(owner: { user: string; chat?: string; session?: string }): Promise<string>;
  earlierSessions(owner: { user: string; chat: string }): Promise<string[]>;
}
type Sourced = { from: Api.RunSource; value: JsonValue };
export interface RunsOnResolved {
  connection: Sourced; model: Sourced; effort: Sourced; cacheRetention?: Sourced; deferred?: Sourced; jobsAtOnce?: Sourced;
  sampling: Record<string, Sourced>; limits: Record<string, Sourced>; skills: Record<string, Sourced>;
}
export interface RunsOnCompared {
  agent: string; run: RunAs; today?: RunsOnResolved; now?: RunsOnResolved;
  differ: { key: string; today: JsonValue; now: JsonValue }[];
}
export type UnreadKey = { path: string; level: Api.LayerLevel; key: string[]; value: JsonValue; line?: number; places?: { profile?: string; key: string; file: string; value: JsonValue }[] };

export type ReleaseForm = Api.Release["form"];
export type PartPreview = Omit<Api.PartPreviewReply, "name" | "kind" | "values">;
export interface GeneralRunView { agent: string; run: RunAs; missing: RunAs; at: number }
export interface DeclaredTools { tools: { name: string; description: string }[]; tokens: number; most: number }
export interface DefinitionsApi { list(scope: Scope, run?: RunAs): Promise<Api.AgentShown[]> }
export type ForgetView = { refused: "working"; sessions: string[]; jobs: string[] }
  | { refused: "none" | "held" | "unwritten" | "unsupported"; kept?: boolean; uncarried?: Api.SeatUnkept }
  | {
  sessions: string[]; jobs: string[]; conversations: number; entries: number; bytes: number; uncarried?: Api.SeatUnkept;
}
export interface WindowConversationLine { id?: string; from: string; text: string; at: number; turn: string }
export interface SharedWindowView {
  name: string; life?: Api.WindowLife; members: { owner: string; writers: string[]; readers: string[] };
  weighty?: true; lock: string | null; inside: string[]; conversation: WindowConversationLine[];
  parts: { name: string; order: number; lock?: string; versions: { version: number; reason?: string; by?: string; at?: number; turn: string; text: string }[] }[];
}
export type DrawFailure =
  | { code: "stopped" }
  | { code: "draws_none"; connection: string; provider: string }
  | { code: "unknown_model"; connection: string; model: string; api?: string; apis: string[] }
  | { code: "takes_no_pictures"; connection: string; model: string }
  | { code: "too_big"; connection: string; value: number; max: number }
  | { code: "failed"; connection: string; model: string; kind: Api.CallFailureKind; tries: number; status?: number; said?: string }
  | { code: "no_picture"; connection: string; model: string; tries: number; said?: string }
  | { code: "connection_gone" | "connection_waits" | "secrets_unread" | "no_key" | "no_signin" | "signin_unrenewed"
      | "signin_store" | "redirected" | "writes_none"; connection: string };
