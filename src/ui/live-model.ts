// A chat's runs as the Live and Turn pages show them, pure so that it is tested without a browser. Every
// record of a run's trace is folded into the agent it is about, in order: a model call's start and its
// answer into one step, with the text that streamed between them; a tool call's start, updates and
// result into one; every other record into a step of its own. Nothing an agent did is left out. Each
// agent sits under the agent that started it, beside the tool call that did.
//
// Every run is held under RPH's own id for it, which each of its records, each piece of its streaming
// text and each piece of what it sent to the chat carries; the turn it belongs to is in its records'
// scope. A turn's continue is a run of its own under an id of its own, so records never go to a run by
// a guess on order or time. A chat can have several runs going on at once (a turn and a job beside it).
//
// A run's agents are also held by the standing session each works for (`sessions`): an agent with a key
// is that session's (a standing session's stretch, or a turn's lead), and a helper works for the session
// of the agent that started it. Each session holds its stretches as they began (`stretch_began`) and the
// owner's words said to it in the run.
//
// A record about no agent is the host's word. Inside a run (the owner's words to a session at work or
// into a window, numbered with the run's records) it is the run's, kept as his (`told`). Outside any
// agent's work (his words between turns, a session opened or closed by a call of the sessions API) RPH
// numbers it from 1 under an id of its own that never starts or ends: it is kept beside the runs
// (`outside`), so nothing the trace holds is dropped.
//
// Records come in order from the live hub, and again from a read when the page catches up, so a record
// already folded is passed over and one past a hole waits until the hole is filled. Every change makes
// new objects only along its path (run, session, agent and the agents it works under, step), so a view
// can tell what changed by identity.

import { PAGE_DEFAULTS } from "../shared/page-settings";
import type { BoardChoice, BoardDecision, BoardKey, BoardRead, BoardRow, BoardRun, BoardStream } from "../shared/board";
import { check, samePath, sourceId, streamId } from "./board/read";
import type { AgentStatus, TodoItem } from "rp-harness/contract";
import type { AgentRef, JobView, LiveEvent, Release, ReplyPiece, RunOutcome, RunScope, ToolResult, TraceDelta, TraceEvent, TraceRecord, TurnReply, TurnRunKind, Usage } from "../shared/api";
import { isRecord } from "../shared/json";
import { addUsage as mergeUsage } from "../shared/usage-sum";

export type EventOf<K extends TraceEvent["kind"]> = Extract<TraceEvent, { kind: K }>;

/** Where a step starts in its run (`at`), the records folded into it (`seqs`), and a key that stays the same as the run grows. */
interface StepBase {
  readonly key: string;
  readonly at: number;
  readonly seqs: readonly number[];
}

/** A model call: what was sent, the text that streamed, and its whole answer once it came. */
export interface CallStep extends StepBase {
  readonly kind: "call";
  readonly call: number;
  readonly sent: EventOf<"call_started">;
  readonly streamed: { readonly text: string; readonly thinking: string };
  readonly answer: EventOf<"call_ended"> | null;
  readonly answeredAt: number | null;
}

/** A tool call: its arguments, what it showed while it ran, its result, and the agents it started. */
export interface ToolStep extends StepBase {
  readonly kind: "tool";
  readonly callId: string;
  readonly started: EventOf<"tool_started">;
  readonly updates: readonly ToolResult[];
  readonly ended: EventOf<"tool_ended"> | null;
  readonly endedAt: number | null;
  readonly agents: readonly string[];
}

/** Any other record, as it was traced. */
export interface NoteStep extends StepBase {
  readonly kind: "note";
  readonly record: TraceRecord;
}

export type Step = CallStep | ToolStep | NoteStep;

export interface AgentNode {
  readonly ref: AgentRef;
  /** The agent, run and tool call that started it, when another did. */
  readonly startedBy: { readonly agent: string; readonly run: string; readonly call: string } | null;
  readonly info: EventOf<"agent_started"> | null;
  readonly at: number;
  readonly lastAt: number;
  readonly steps: readonly Step[];
  /** The agents it started, in the order they began. */
  readonly children: readonly string[];
  /** Its `todo` list as it last stood. */
  readonly todo: readonly TodoItem[] | null;
  readonly ended: EventOf<"agent_ended"> | null;
  readonly endedAt: number | null;
  /** The agent of this run that started it, which it is drawn under; null for one no agent of this run started. */
  readonly up: string | null;
  /** The key of the standing session it works for: its own, else that of the agent that started it here; null for one of no session. */
  readonly session: string | null;
  /** The stretch it is the agent of, as it began; null for an agent of no stretch. */
  readonly stretch: EventOf<"stretch_began">["stretch"] | null;
}

/** A stretch of a standing session as it began in a run: its record's event, and the agent that does its work. */
export interface StretchShown {
  readonly stretch: EventOf<"stretch_began">["stretch"];
  readonly agent: string;
  readonly at: number;
}

/**
 * A standing session as it works in one run (or the turn's lead, keyed by its definition's name): what its own agents
 * say of it, its agents not drawn inside another of its own, its stretches, and the owner's words said to it here. It
 * is made new whenever anything of it changes, an agent of it or a helper of theirs included.
 */
export interface SessionNode {
  readonly key: string;
  /** Its definition, what it plays, its lane and its tier, as its own agent's records name them; null until one of its agents is heard of. */
  readonly definition: string | null;
  readonly plays: string | null;
  readonly lane: string | null;
  readonly tier: string | null;
  /** Its agents that no agent of it started here, in the order they began: each stretch's agent, or the lead. */
  readonly roots: readonly string[];
  readonly stretches: readonly StretchShown[];
  /** The owner's words said to it in this run, as the host's records of them. */
  readonly told: readonly NoteStep[];
  /** How many of its agents have not ended. */
  readonly open: number;
  readonly at: number;
  readonly lastAt: number;
}

/** A change of a shared window as a run's record gives it: who made it (`owner` for his words, else the agent's key or handle) and the change. */
export interface WindowChange {
  readonly seq: number;
  readonly at: number;
  readonly by: string;
  readonly event: EventOf<"window_changed">;
}

/** A run of the host's word outside any agent's work: its records, which RPH numbered from 1 under the run's own id. */
export interface ToldRun {
  readonly run: string;
  readonly scope: RunScope;
  readonly at: number;
  readonly notes: readonly NoteStep[];
}

/** What went to the chat: the reply's text, the progress lines, and pieces that came past a hole. */
export interface ReplySoFar {
  readonly text: string;
  readonly progress: readonly string[];
  readonly held: readonly { readonly from: number; readonly text: string }[];
}

export interface RunNode {
  /** RPH's own id for the run, which its records, its streaming text and what it sent to the chat carry; RPE's own id for it, read before its first record is in. */
  readonly run: string;
  /** The turn it is a run of, as its records' scope names it, or the read that named the run; null for a run of no turn (a job the user started), or one heard of by nothing else yet. */
  readonly turn: string | null;
  /** The kind of run a read of its turn named it (a settle run is a continue to the harness); null before a read did. */
  readonly kind: TurnRunKind | null;
  readonly scope: RunScope | null;
  /** The agent, run and tool call of another run that started this one (a job's). */
  readonly startedBy: { readonly agent: string; readonly run: string; readonly call: string } | null;
  readonly started: EventOf<"run_started"> | null;
  readonly startedAt: number | null;
  readonly intent: string | null;
  readonly agents: ReadonlyMap<string, AgentNode>;
  /** Agents no agent of this run started: the lead, first. */
  readonly roots: readonly string[];
  /** The standing sessions its agents work for, by key, in the order each was first heard of. */
  readonly sessions: ReadonlyMap<string, SessionNode>;
  /** The records of the host's word in it (the owner's words to a session or into a window), in order. */
  readonly told: readonly NoteStep[];
  /** The shared windows changed in it, by name, in the order each was first changed, each with its changes in order. */
  readonly windows: ReadonlyMap<string, readonly WindowChange[]>;
  readonly released: Release | null;
  readonly releasedAt: number | null;
  /** Each change to a part of the turn's reply draft, in order, with when it came (a reply written a part at a time). */
  readonly parts: readonly { readonly at: number; readonly event: EventOf<"reply_part"> }[];
  /** How it ended: a turn's run by its `run_ended`, a job's by its job's view that says it ended (`jobOutcome`). */
  readonly outcome: RunOutcome | null;
  readonly endedAt: number | null;
  /** For a job's run: its job as the newest of its records gives it (where it stands, what it spent, its report); null for any other run. */
  readonly job: JobView | null;
  readonly reply: ReplySoFar;
  /** The last record folded: every record up to it is in. */
  readonly seq: number;
  /** Records past a hole, in order, waiting for it to be filled. */
  readonly waiting: readonly TraceRecord[];
  readonly firstAt: number | null;
  readonly lastAt: number | null;
}

/** Additional facts present on the live wire, absent on abbreviated history. */
export interface LiveRow extends BoardRow {
  phase?: string;
  operation?: EventOf<"agent_started">["operation"];
}

interface LiveBoard extends BoardRead {
  controlsStale?: boolean;
  rows: LiveRow[];
}

export interface LiveModel {
  /** Bounded summaries, including positions that had no visible record. */
  readonly board?: LiveBoard;
  /** In the order each run was first heard of. */
  readonly runs: readonly RunNode[];
  /** The runs of the host's word outside any agent's work, in the order each was first heard of. */
  readonly outside: readonly ToldRun[];
  /** Counts the records folded that may change how the chat's standing sessions stand (a stretch began or ended, words said or heard, a hold), so a page reads them again when it moves. */
  readonly touched: number;
}

export const EMPTY_LIVE: LiveModel = { runs: [], outside: [], touched: 0 };

const NO_STREAM = { text: "", thinking: "" } as const;
const NO_REPLY: ReplySoFar = { text: "", progress: [], held: [] };

function emptyRun(run: string, turn: string | null = null): RunNode {
  return { run, turn, kind: null, scope: null, startedBy: null, started: null, startedAt: null, intent: null, agents: new Map(), roots: [], sessions: new Map(), told: [], windows: new Map(), released: null, releasedAt: null, parts: [], outcome: null, endedAt: null, job: null, reply: NO_REPLY, seq: 0, waiting: [], firstAt: null, lastAt: null };
}

function withRun(model: LiveModel, next: RunNode): LiveModel {
  const at = model.runs.findIndex((r) => r.run === next.run);
  if (at < 0) return { ...model, runs: [...model.runs, next] };
  const runs = [...model.runs];
  runs[at] = next;
  return { ...model, runs };
}

/** The run of an id: the one a record, a piece of streaming text, a piece of the reply or a read is about. */
export function runOf(model: LiveModel, run: string): RunNode | undefined {
  return model.runs.find((r) => r.run === run);
}


function lastIndex<T>(list: readonly T[], match: (item: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (match(list[i] as T)) return i;
  return -1;
}

function replaced<T>(list: readonly T[], at: number, item: T): T[] {
  const out = [...list];
  out[at] = item;
  return out;
}

// ---------------------------------------------------------------- reading what the hub carries

/** A trace record as the live hub carries it, or null when it is not one: its envelope is checked, and an event of a kind this page does not know is kept as it is. */
export function readTrace(value: unknown): TraceRecord | null {
  if (!isRecord(value)) return null;
  const { seq, run, at, agent, scope, event, parent } = value;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 || typeof run !== "string" || typeof at !== "number") return null;
  if (agent !== undefined && (!isRecord(agent) || typeof agent.id !== "string" || typeof agent.definition !== "string")) return null;
  if (!isRecord(scope) || (scope.chat !== undefined && typeof scope.chat !== "string") || !isRecord(event) || typeof event.kind !== "string") return null;
  if (parent !== undefined && !(isRecord(parent) && typeof parent.agent === "string" && typeof parent.run === "string" && typeof parent.call === "string")) return null;
  return value as unknown as TraceRecord;
}

function readDelta(value: unknown): TraceDelta | null {
  if (!isRecord(value) || typeof value.run !== "string" || typeof value.agent !== "string" || typeof value.call !== "number") return null;
  if ((value.text !== undefined && typeof value.text !== "string") || (value.thinking !== undefined && typeof value.thinking !== "string")) return null;
  return value as unknown as TraceDelta;
}

function readPiece(value: unknown): ReplyPiece | null {
  if (!isRecord(value) || typeof value.run !== "string") return null;
  if (typeof value.from === "number" && typeof value.text === "string") return { run: value.run, from: value.from, text: value.text };
  if (typeof value.line === "number" && typeof value.progress === "string") return { run: value.run, line: value.line, progress: value.progress };
  return null;
}

// ---------------------------------------------------------------- folding

function noteOf(record: TraceRecord): NoteStep {
  return { kind: "note", key: `s${record.seq}`, at: record.at, seqs: [record.seq], record };
}

/** The agent with `record` folded into its steps. */
function stepInto(agent: AgentNode, record: TraceRecord): AgentNode {
  const { event, at, seq } = record;
  const base: AgentNode = { ...agent, lastAt: at };
  switch (event.kind) {
    case "call_started":
      return { ...base, steps: [...agent.steps, { kind: "call", key: `s${seq}`, at, seqs: [seq], call: event.call, sent: event, streamed: NO_STREAM, answer: null, answeredAt: null }] };
    case "call_ended": {
      const i = lastIndex(agent.steps, (s) => s.kind === "call" && s.call === event.call && s.answer === null);
      const step = agent.steps[i];
      if (step?.kind === "call") return { ...base, steps: replaced(agent.steps, i, { ...step, seqs: [...step.seqs, seq], answer: event, answeredAt: at }) };
      break;
    }
    case "tool_started":
      return { ...base, steps: [...agent.steps, { kind: "tool", key: `s${seq}`, at, seqs: [seq], callId: event.callId, started: event, updates: [], ended: null, endedAt: null, agents: [] }] };
    case "tool_update":
    case "tool_ended": {
      const i = lastIndex(agent.steps, (s) => s.kind === "tool" && s.callId === event.callId && s.ended === null);
      const step = agent.steps[i];
      if (step?.kind !== "tool") break;
      const next: ToolStep = event.kind === "tool_update" ? { ...step, seqs: [...step.seqs, seq], updates: [...step.updates, event.partial] } : { ...step, seqs: [...step.seqs, seq], ended: event, endedAt: at };
      return { ...base, steps: replaced(agent.steps, i, next) };
    }
    case "agent_started":
      return { ...base, info: event, steps: [...agent.steps, noteOf(record)] };
    case "todo":
      return { ...base, todo: event.items, steps: [...agent.steps, noteOf(record)] };
    case "agent_ended":
      return { ...base, ended: event, endedAt: at, steps: [...agent.steps, noteOf(record)] };
  }
  // Every other record, and an answer or result whose start is not here, is a step of its own.
  return { ...base, steps: [...agent.steps, noteOf(record)] };
}

/** The agent `parent` with `child` started by it, beside the tool call that started it when that call is one of its steps. */
function adopt(parent: AgentNode, child: string, call: string | undefined): AgentNode {
  const i = call === undefined ? -1 : lastIndex(parent.steps, (s) => s.kind === "tool" && s.callId === call);
  const step = parent.steps[i];
  const steps = step?.kind === "tool" ? replaced(parent.steps, i, { ...step, agents: [...step.agents, child] }) : parent.steps;
  return { ...parent, children: [...parent.children, child], steps };
}

/** A record of a run's agent: one about an agent. */
type AgentRecord = TraceRecord & { readonly agent: AgentRef };

/** A job's end as a run's outcome: a job sends nothing to the chat, so one that did its work ended with no reply; its own words for how it ended are its job's state (`RunNode.job`). */
function jobOutcome(job: JobView): RunOutcome {
  const status = job.limit !== undefined ? "limit" : job.state === "failed" ? "failed" : job.state === "done" ? "no-reply" : "stopped";
  return { status, released: false, usage: job.usage, ...(job.limit === undefined ? {} : { limit: job.limit }) };
}

function emptySession(key: string, at: number): SessionNode {
  return { key, definition: null, plays: null, lane: null, tier: null, roots: [], stretches: [], told: [], open: 0, at, lastAt: at };
}

/** `agents` with `next` in its place, and each agent it works under made new, so that a view holding any of them sees it changed. */
function place(agents: Map<string, AgentNode>, next: AgentNode): void {
  agents.set(next.ref.id, next);
  for (let up = next.up; up !== null; ) {
    const above = agents.get(up);
    if (above === undefined) break;
    agents.set(up, { ...above });
    up = above.up;
  }
}

/** `sessions` with the session `key` made new by `change`, made where it is not yet (in the order first heard of). */
function touchSession(sessions: ReadonlyMap<string, SessionNode>, key: string, at: number, change: (node: SessionNode) => SessionNode): Map<string, SessionNode> {
  const out = new Map(sessions);
  out.set(key, { ...change(sessions.get(key) ?? emptySession(key, at)), lastAt: at });
  return out;
}

/** A new agent in its session: its definition, lane and tier where it is the session's own, a root of it where no agent of the session started it here, and one more at work. */
function joined(node: SessionNode, agent: AgentNode, parent: AgentNode | undefined): SessionNode {
  const { ref } = agent;
  const own = ref.key === node.key && node.definition === null ? { definition: ref.definition, plays: ref.plays ?? null, lane: ref.agentLane ?? null, tier: ref.tier ?? null } : {};
  const root = parent === undefined || parent.session !== node.key;
  return { ...node, ...own, roots: root ? [...node.roots, ref.id] : node.roots, open: node.open + 1 };
}

/** The windows with a change of one in. */
function windowChanged(windows: ReadonlyMap<string, readonly WindowChange[]>, change: WindowChange): Map<string, readonly WindowChange[]> {
  const out = new Map(windows);
  out.set(change.event.window, [...(windows.get(change.event.window) ?? []), change]);
  return out;
}

/** Who a record of a run is from, in a run's words: `owner` for the host's word, else the agent's key, else its handle. */
export function byOf(record: TraceRecord): string {
  return record.agent === undefined ? "owner" : (record.agent.key ?? record.agent.id);
}

/** The run with the host's record that follows its last one in: the run's, kept as his, under the session it was said to and the window it changed. */
function foldTold(run: RunNode, record: TraceRecord): RunNode {
  const { event, at } = record;
  const note = noteOf(record);
  const sessions = event.kind === "spoke" && event.window !== true ? touchSession(run.sessions, event.to, at, (node) => ({ ...node, told: [...node.told, note] })) : run.sessions;
  const windows = event.kind === "window_changed" ? windowChanged(run.windows, { seq: record.seq, at, by: byOf(record), event }) : run.windows;
  return { ...run, told: [...run.told, note], sessions, windows, seq: record.seq, scope: run.scope ?? record.scope, firstAt: run.firstAt ?? at, lastAt: at };
}

/** The run with the record that follows its last one folded in. */
function fold(run: RunNode, record: TraceRecord): RunNode {
  if (!isAgentRecord(record)) return foldTold(run, record);
  const { event, at } = record;
  const agents = new Map(run.agents);
  let roots = run.roots;
  let sessions = run.sessions;
  const id = record.agent.id;
  let agent = agents.get(id);
  if (agent === undefined) {
    const startedBy = record.parent ?? null;
    // A sub-agent's records name the agent and call that started it; an agent of a job started from another run is a root of its own run.
    const parentId = startedBy !== null ? (startedBy.run === record.run ? startedBy.agent : undefined) : record.agent.parent;
    const parent = parentId === undefined ? undefined : agents.get(parentId);
    const session = record.agent.key ?? parent?.session ?? null;
    const made: AgentNode = { ref: record.agent, startedBy, info: null, at, lastAt: at, steps: [], children: [], todo: null, ended: null, endedAt: null, up: parent?.ref.id ?? null, session, stretch: null };
    agent = made;
    if (parent === undefined) roots = [...roots, id];
    else agents.set(parent.ref.id, adopt(parent, id, startedBy?.call));
    if (session !== null) sessions = touchSession(sessions, session, at, (node) => joined(node, made, parent));
  }
  let stepped = stepInto(agent, record);
  if (event.kind === "stretch_began") stepped = { ...stepped, stretch: event.stretch };
  place(agents, stepped);
  const key = stepped.session;
  if (key !== null) {
    sessions = touchSession(sessions, key, at, (node) =>
      event.kind === "stretch_began" && event.stretch.key === key ? { ...node, stretches: [...node.stretches, { stretch: event.stretch, agent: id, at }] } : event.kind === "agent_ended" ? { ...node, open: node.open - 1 } : node,
    );
  }
  const windows = event.kind === "window_changed" ? windowChanged(run.windows, { seq: record.seq, at, by: byOf(record), event }) : run.windows;
  const startedBy = run.firstAt === null && record.parent !== undefined && record.parent.run !== record.run ? record.parent : run.startedBy;
  const next: RunNode = { ...run, agents, roots, sessions, windows, startedBy, seq: record.seq, scope: run.scope ?? record.scope, firstAt: run.firstAt ?? at, lastAt: at };
  switch (event.kind) {
    case "run_started":
      return { ...next, started: event, startedAt: at };
    case "intent":
      return { ...next, intent: event.text };
    case "released":
      return { ...next, released: event.release, releasedAt: at };
    case "reply_part":
      return { ...next, parts: [...run.parts, { at, event }] };
    case "run_ended":
      return { ...next, outcome: event.outcome, endedAt: at };
    // A job's run never has a `run_ended`: its job's view, on the job's own run, says where it stands and when it ended.
    case "job":
      if (event.job.id !== record.run) return next;
      return event.job.ended === undefined ? { ...next, job: event.job } : { ...next, job: event.job, outcome: jobOutcome(event.job), endedAt: event.job.ended };
    default:
      return next;
  }
}

/** The kinds of record that may change how a standing session stands: what a page reads the chat's standing sessions again on. */
const TOUCHING: Readonly<Partial<Record<TraceEvent["kind"], true>>> = { run_started: true, run_ended: true, stretch_began: true, spoke: true, heard: true, paused: true, resumed: true, session: true };

function touches(record: TraceRecord): boolean {
  const { event } = record;
  if (event.kind === "tool_started") return record.agent?.key !== undefined && (event.tool === "say" || event.tool === "listen" || event.tool === "ask_author");
  if (event.kind === "agent_ended") return record.agent?.key !== undefined;
  return TOUCHING[event.kind] === true;
}

/** The model with a record of the host's word outside any agent's work in, beside the runs; one in already is passed over. */
function applyOutside(model: LiveModel, record: TraceRecord): LiveModel {
  const at = model.outside.findIndex((o) => o.run === record.run);
  const found = model.outside[at];
  if (found?.notes.some((n) => n.record.seq === record.seq) === true) return model;
  const notes = [...(found?.notes ?? []), noteOf(record)].sort((a, b) => a.record.seq - b.record.seq);
  const next: ToldRun = { run: record.run, scope: found?.scope ?? record.scope, at: found?.at ?? record.at, notes };
  return { ...model, outside: found === undefined ? [...model.outside, next] : replaced(model.outside, at, next), touched: model.touched + (touches(record) ? 1 : 0) };
}

/**
 * The model with one trace record in: folded when it follows its run's last, passed over when it is in already, held when it comes
 * past a hole. A record of the host's word that is no agent's run's (RPH numbers such a run from 1, and no agent's record starts one)
 * is kept beside the runs.
 */
export function applyRecord(model: LiveModel, record: TraceRecord): LiveModel {
  if (record.agent === undefined && runOf(model, record.run) === undefined && (record.seq === 1 || model.outside.some((o) => o.run === record.run))) return applyOutside(model, record);
  const found = runOf(model, record.run) ?? emptyRun(record.run);
  if (record.seq <= found.seq || found.waiting.some((w) => w.seq === record.seq)) return model;
  // Its turn is known from any record of it, one held past a hole included.
  const run = found.turn === null && record.scope.turn !== undefined ? { ...found, turn: record.scope.turn } : found;
  const touched = model.touched + (touches(record) ? 1 : 0);
  if (record.seq !== run.seq + 1) {
    const waiting = [...run.waiting, record].sort((a, b) => a.seq - b.seq);
    return { ...withRun(model, { ...run, waiting }), touched };
  }
  let next = fold(run, record);
  let waiting = run.waiting;
  while (waiting.length > 0 && waiting[0]?.seq === next.seq + 1) {
    next = fold(next, waiting[0]);
    waiting = waiting.slice(1);
  }
  return { ...withRun(model, { ...next, waiting }), touched };
}

function isAgentRecord(record: TraceRecord): record is AgentRecord {
  return record.agent !== undefined;
}

/** The model with a piece of a model call's streaming text in; a piece for a call not open here is let go, since the call's answer holds the whole. */
export function applyDelta(model: LiveModel, delta: TraceDelta): LiveModel {
  const run = runOf(model, delta.run);
  const agent = run?.agents.get(delta.agent);
  if (run === undefined || agent === undefined || run.outcome !== null || delta.generation !== undefined) return model;
  const i = lastIndex(agent.steps, (s) => s.kind === "call" && s.call === delta.call && s.answer === null);
  const step = agent.steps[i];
  if (step?.kind !== "call" || (delta.text === undefined && delta.thinking === undefined)) return model;
  const streamed = { text: step.streamed.text + (delta.text ?? ""), thinking: step.streamed.thinking + (delta.thinking ?? "") };
  const agents = new Map(run.agents);
  place(agents, { ...agent, steps: replaced(agent.steps, i, { ...step, streamed }) });
  const sessions = agent.session === null ? run.sessions : touchSession(run.sessions, agent.session, run.lastAt ?? 0, (node) => node);
  return withRun(model, { ...run, agents, sessions });
}

/** `text` with `piece` written over it at `from`; null when `from` is past its end (a hole). */
function writeAt(text: string, from: number, piece: string): string | null {
  if (from > text.length) return null;
  return text.slice(0, from) + piece + text.slice(from + piece.length);
}

/** The reply with every held piece that now meets its text written in. */
function settleReply(text: string, progress: readonly string[], held: readonly { from: number; text: string }[]): ReplySoFar {
  let out = text;
  let waiting = [...held].sort((a, b) => a.from - b.from);
  for (;;) {
    const at = waiting.findIndex((p) => p.from <= out.length);
    if (at < 0) break;
    const piece = waiting[at] as { from: number; text: string };
    out = writeAt(out, piece.from, piece.text) ?? out;
    waiting = waiting.filter((_, i) => i !== at);
  }
  return { text: out, progress, held: waiting };
}

/** The model with a piece of what went to the chat in, at its place, so a piece heard twice changes nothing. */
export function applyReply(model: LiveModel, piece: ReplyPiece): LiveModel {
  const run = runOf(model, piece.run) ?? emptyRun(piece.run);
  const reply = run.reply;
  if ("progress" in piece) {
    if (reply.progress[piece.line] === piece.progress) return model;
    const progress = [...reply.progress];
    progress[piece.line] = piece.progress;
    return withRun(model, { ...run, reply: { ...reply, progress: Array.from(progress, (line) => line ?? "") } });
  }
  return withRun(model, { ...run, reply: settleReply(reply.text, reply.progress, [...reply.held, { from: piece.from, text: piece.text }]) });
}

/** The model with one live event of the chat in; kinds that are not a run's are other pages' business. */
export function applyLive(model: LiveModel, event: LiveEvent): LiveModel {
  if (event.kind === "trace") {
    const record = readTrace(event.data);
    return record === null ? model : applyRecord(model, record);
  }
  if (event.kind === "delta") {
    const delta = readDelta(event.data);
    return delta === null ? model : applyDelta(model, delta);
  }
  if (event.kind === "reply") {
    const piece = readPiece(event.data);
    return piece === null ? model : applyReply(model, piece);
  }
  return model;
}

/**
 * The model with a read of one turn in: its records, and what went to the chat, which holds as far as it
 * goes. A read that says a run has ended holds too, for a run whose records do not say so (a turn read
 * without its trace): its outcome is the read's. What a read says beside its records is of each of the
 * turn's runs, by RPH's id for it; a run read before its first record is in goes under RPE's own id for
 * it, and gives way to RPH's once a read names that.
 */
export function applyRead(model: LiveModel, detail: TurnReply): LiveModel {
  let next = model;
  for (const record of detail.trace) next = applyRecord(next, record);
  const named = new Set(detail.runs.flatMap((view) => (view.run === null ? [] : [view.id])));
  if (next.runs.some((r) => named.has(r.run))) next = { ...next, runs: next.runs.filter((r) => !named.has(r.run)) };
  for (const view of detail.runs) {
    const name = view.run ?? view.id;
    const run = runOf(next, name) ?? emptyRun(name, detail.id);
    const known = run.reply;
    const text = known.text.length > view.reply.text.length ? view.reply.text + known.text.slice(view.reply.text.length) : view.reply.text;
    const progress = Array.from({ length: Math.max(known.progress.length, view.reply.progress.length) }, (_, i) => view.reply.progress[i] ?? known.progress[i] ?? "");
    const status = view.status;
    const outcome: RunOutcome | null = status !== "running" && run.outcome === null && run.waiting.length === 0 ? { status, released: view.timings.released !== null, usage: view.usage, ...(view.error === null ? {} : { error: view.error }) } : run.outcome;
    const endedAt = outcome !== run.outcome ? view.timings.ended : run.endedAt;
    next = withRun(next, { ...run, turn: run.turn ?? detail.id, kind: view.kind, reply: settleReply(text, progress, known.held), outcome, endedAt, startedAt: run.startedAt ?? view.timings.started });
  }
  return next;
}

/** The runs of a turn, the first first, for the Turn page: each run its records' scope names the turn for; one at least. */
export function runsOf(model: LiveModel, turn: string): RunNode[] {
  const runs = model.runs.filter((r) => r.turn === turn);
  return runs.length > 0 ? runs : [emptyRun(turn, turn)];
}

/** Where a read of the run should start to fill a hole, or null when nothing is missing. */
export function holeIn(run: RunNode): number | null {
  return run.waiting.length > 0 || run.reply.held.length > 0 ? run.seq + 1 : null;
}

/** Only an observed run hold proves the run itself was paused. */
export function heldOf(run: BoardRun): boolean | null {
  return run.holds?.includes("run") ?? null;
}

/** Historic call holds have no information about the run's own hold. */
export function pausedIn(run: RunNode): boolean | null {
  return run.outcome === null ? null : false;
}

/** The runs the Live page shows, in the order it shows them: those going on first, as each began, then those that ended, the one that ended last first. */
export function shownRuns(model: LiveModel): RunNode[] {
  const began = (run: RunNode): number => run.startedAt ?? run.firstAt ?? 0;
  const going = model.runs.filter((run) => run.outcome === null).sort((a, b) => began(a) - began(b));
  const ended = model.runs.filter((run) => run.outcome !== null).sort((a, b) => (b.endedAt ?? began(b)) - (a.endedAt ?? began(a)));
  return [...going, ...ended];
}

/** What a run's Stop acts on: a turn's run stops its turn, a job's run cancels its job. */
export type StopTarget = { readonly turn: string } | { readonly job: string };

/** What a run's Stop acts on; null for a run nothing on the page stops (a talk with an agent, or a job or turn not yet named by a record). */
export function stopOf(run: RunNode): StopTarget | null {
  const kind = run.started?.run;
  if (kind === "talk") return null;
  if (kind === "job") {
    const job = run.agents.get(run.roots[0] ?? "")?.ref.job;
    return job === undefined ? null : { job };
  }
  return run.turn === null ? null : { turn: run.turn };
}

// ---------------------------------------------------------------- what the pages say of a run and its agents

/** How an agent stands: at work, how it ended, or unfinished (its run ended and it never said it had). */
export type AgentState = AgentStatus | "working" | "unfinished";

export function agentState(agent: AgentNode, run: RunNode): AgentState {
  if (agent.ended !== null) return agent.ended.status;
  return run.outcome === null ? "working" : "unfinished";
}

const ZERO: Usage = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

export function addUsage(a: Usage, b: Usage): Usage {
  const sum: Usage = {
    calls: a.calls,
    input: a.input,
    cacheRead: a.cacheRead,
    cacheWrite: a.cacheWrite,
    output: a.output,
    ...(a.reasoning !== undefined ? { reasoning: a.reasoning } : {}),
    ...(a.imageOutput !== undefined ? { imageOutput: a.imageOutput } : {}),
    ...(a.cost !== undefined ? { cost: { ...a.cost } } : {}),
    ...(a.estimated !== undefined ? { estimated: { ...a.estimated } } : {}),
  };
  mergeUsage(sum, b);
  return sum;
}

/** What an agent spent: as it said when it ended, else the sum of its calls answered so far. */
export function agentUsage(agent: AgentNode): Usage {
  if (agent.ended !== null) return agent.ended.usage;
  let sum = ZERO;
  for (const step of agent.steps) if (step.kind === "call" && step.answer !== null) sum = addUsage(sum, step.answer.usage);
  return sum;
}

/** A run's counts: its agents, model calls and tool calls, and what it spent (as its end said, else its agents' sums). */
export interface RunTotals {
  agents: number;
  calls: number;
  tools: number;
  rules: number;
  usage: Usage;
}

export function runTotals(run: RunNode): RunTotals {
  let calls = 0;
  let tools = 0;
  let rules = 0;
  let usage = ZERO;
  for (const agent of run.agents.values()) {
    usage = addUsage(usage, agentUsage(agent));
    for (const step of agent.steps) {
      if (step.kind === "call") calls++;
      else if (step.kind === "tool") tools++;
      else if (step.record.event.kind === "rule_fired") rules++;
    }
  }
  return { agents: run.agents.size, calls, tools, rules, usage: run.outcome?.usage ?? usage };
}

// ---------------------------------------------------------------- a run's agents by lane and session

/** One lane of a run's agents: its sessions and the agents of no session whose definition names it, in the order each was first heard of. */
export interface LaneGroup {
  /** The lane its definitions name; null for those that name none. */
  readonly lane: string | null;
  readonly items: readonly ({ readonly session: SessionNode } | { readonly agent: AgentNode })[];
}

/** A run's agents by lane: each session under the lane its own agent names, each agent of no session (and no agent of this run started) under its own; the lane first heard of first. */
export function lanesOf(run: RunNode): LaneGroup[] {
  const items: { at: number; lane: string | null; item: LaneGroup["items"][number] }[] = [];
  for (const session of run.sessions.values()) items.push({ at: session.at, lane: session.lane, item: { session } });
  for (const id of run.roots) {
    const agent = run.agents.get(id);
    if (agent !== undefined && agent.session === null) items.push({ at: agent.at, lane: agent.ref.agentLane ?? null, item: { agent } });
  }
  items.sort((a, b) => a.at - b.at);
  const lanes = new Map<string | null, LaneGroup["items"][number][]>();
  for (const { lane, item } of items) {
    const held = lanes.get(lane);
    if (held === undefined) lanes.set(lane, [item]);
    else held.push(item);
  }
  return [...lanes].map(([lane, of]) => ({ lane, items: of }));
}

/** How a stretch stands in its run: as its agent ended, at work while its run goes on, else unfinished. */
export function stretchState(run: RunNode, shown: StretchShown): AgentState {
  const agent = run.agents.get(shown.agent);
  return agent === undefined ? (run.outcome === null ? "working" : "unfinished") : agentState(agent, run);
}

/** A standing session as the runs a page holds show it: its lane and tier, as its own agents name them, and its stretches in them, oldest first, each with its run. */
export interface SessionSeen {
  readonly lane: string | null;
  readonly tier: string | null;
  readonly stretches: readonly { readonly run: RunNode; readonly shown: StretchShown }[];
}

/** Each standing session the runs hold, by key. */
export function sessionsSeen(runs: readonly RunNode[]): Map<string, SessionSeen> {
  const out = new Map<string, { lane: string | null; tier: string | null; stretches: { run: RunNode; shown: StretchShown }[] }>();
  for (const run of runs) {
    for (const node of run.sessions.values()) {
      const seen = out.get(node.key) ?? { lane: null, tier: null, stretches: [] };
      seen.lane ??= node.lane;
      seen.tier ??= node.tier;
      for (const shown of node.stretches) seen.stretches.push({ run, shown });
      out.set(node.key, seen);
    }
  }
  for (const seen of out.values()) seen.stretches.sort((a, b) => a.shown.at - b.shown.at);
  return out;
}

/** Each shared window the runs and the host's word outside them changed, by name, with its changes oldest first. */
export function windowsSeen(runs: readonly RunNode[], outside: readonly ToldRun[]): Map<string, WindowChange[]> {
  const out = new Map<string, WindowChange[]>();
  const add = (change: WindowChange): void => {
    const held = out.get(change.event.window);
    if (held === undefined) out.set(change.event.window, [change]);
    else held.push(change);
  };
  for (const run of runs) for (const changes of run.windows.values()) changes.forEach(add);
  for (const told of outside) for (const note of told.notes) if (note.record.event.kind === "window_changed") add({ seq: note.record.seq, at: note.record.at, by: byOf(note.record), event: note.record.event });
  for (const changes of out.values()) changes.sort((a, b) => a.at - b.at);
  return out;
}

type Observation = BoardChoice | BoardDecision;
// The fold and menu must agree on competing targets even if a variant
// is stale or invalid and would fail the subsequent eligibility checks.
export function observationSlot(item: Observation | { kind: "run"; press: Observation["press"] }) {
  const target = "id" in item ? item.id : "key" in item ? item.key : item.kind === "agent" ? item.agent
    : item.kind === "window" ? item.name : item.kind === "lane" ? item.lane : null;
  return JSON.stringify([item.press.run, item.press.generation, item.kind, target]);
}

// The recorded turn is part of a press even when the board was opened
// by a different logical turn. A run name alone cannot resolve a session.
function visiblePress(item: Observation, runs: BoardRun[], epoch: string, idleChat?: string) {
  const p = item.press;
  if (!p.rev.trim() || !p.generation.trim() || p.epoch !== epoch) return false;
  if (item.kind === "session" && item.idle) {
    return !!idleChat && p.chat === idleChat && p.run === undefined && p.turn === undefined
      && p.attempt === undefined && !!p.sessionIncarnation?.trim();
  }
  const matches = runs.filter(r => r.run === p.run && r.generation === p.generation);
  const h = matches[0];
  return matches.length === 1 && h && h.source === "live" && h.ended === undefined
    && (h.state === "active" || h.state === "parked" && h.what === "talk" && item.kind === "talk")
    && (h.scope.chat ?? null) === p.chat && h.scope.turn === p.turn && h.path.turn === p.turn && h.path.epoch === p.epoch
    && (item.kind === "agent" ? !!h.path.attempt && !!p.attempt && /^[0-9a-f]{64}$/.test(p.attempt) : p.attempt === h.path.attempt);
}

// A cursor can repeat the entire projection. Keep one exact copy, and
// never choose between conflicting observations by their arrival order.
function controls(board: LiveBoard, base: LiveBoard | undefined, page: BoardRead, repair: boolean,
  limit: number, bytes: number, idleChat?: string) {
  board.choices = undefined;
  board.waiting = undefined;
  if (!board.access?.trim()) return;
  if (base && (base.controlsStale || repair && (base.asOf !== page.asOf
    || !samePath(base.scope, page.scope) || base.waitingRev !== page.waitingRev))) {
    board.controlsStale = true;
    return;
  }
  const seen = new Map<string, string>();
  const choices: BoardChoice[] = [];
  const items: BoardDecision[] = [];
  const encoder = new TextEncoder();
  const replaced = (item: Observation) => repair && page.runs.some(r =>
    r.run === item.press.run && r.generation === item.press.generation);
  for (const cut of base ? [base, page] : [page]) {
    if ((cut.choices?.length ?? 0) + (cut.waiting?.items.length ?? 0) > limit) {
      board.gaps = [...board.gaps, { reason: "oversize" } satisfies BoardRead["gaps"][number]].slice(-limit);
      return;
    }
    const local = new Set<string>();
    for (const item of [...(cut.choices ?? []), ...(cut.waiting?.items ?? [])]) {
      if (cut === base && replaced(item)) continue;
      const key = observationSlot(item);
      const value = JSON.stringify(item);
      if (local.has(key) || seen.has(key) && seen.get(key) !== value) {
        board.controlsStale = true;
        return;
      }
      local.add(key);
      if (seen.has(key) || !visiblePress(item, cut.runs, cut.epoch, idleChat)
        || !visiblePress(item, board.runs, board.epoch, idleChat)) continue;
      bytes -= encoder.encode(value).length + 1;
      if (seen.size >= limit || bytes < 0) {
        board.gaps = [...board.gaps, { reason: "oversize" } satisfies BoardRead["gaps"][number]].slice(-limit);
        return;
      }
      seen.set(key, value);
      if ("id" in item) items.push(item);
      else choices.push(item);
    }
  }
  if (choices.length) board.choices = choices;
  if (board.waitingRev && page.waiting && (!base || base.waiting)) board.waiting = { rev: board.waitingRev, items };
}

// §5.3. Board rows carry summaries, never invented TraceEvents. A source
// position is independent of the last visible row and the transport counter.
export function applyBoard(model: LiveModel, page: BoardRead, limit: number, mode: "snapshot" | "next" | "repair" = "snapshot",
  bytes: number = PAGE_DEFAULTS.filePieceBytes, idleChat?: string): LiveModel {
  const prior = model.board;
  const base = mode === "snapshot" ? undefined : prior;
  check(page.asOf && page.scope.space && page.scope.branch && page.epoch && page.epoch === page.scope.epoch
    && page.more === !!page.next && (!page.waiting || !!page.waiting.rev.trim() && page.waiting.rev === page.waitingRev));
  if (base) {
    check(base.access === page.access && base.scope.space === page.scope.space && base.scope.branch === page.scope.branch && base.epoch === page.epoch);
    if (mode === "next") check(samePath(base.scope, page.scope) && base.asOf === page.asOf
      && base.waitingRev === page.waitingRev && (!page.next || page.next !== base.next));
  }
  const runs = new Map(base?.runs.map(r => [sourceId(r), r]));
  const marks = new Map(base?.watermarks.map(w => [sourceId(w), w]));
  const rows = new Map<string, LiveRow>(base?.rows.map(r => [rowId(r), r]));
  const streams = new Map(base?.streamHeads.map(h => [streamId(h), h]));
  const seen = new Set<string>();
  const user = base?.runs[0]?.scope.user ?? page.runs[0]?.scope.user;
  for (const run of page.runs) {
    const id = sourceId(run);
    check(run.scope.user && run.scope.user === user && run.scope.session && run.run && run.generation
      && run.path.space === page.scope.space && run.path.branch === page.scope.branch && run.path.epoch === page.epoch);
    const old = runs.get(id) ?? prior?.runs.find(r => sourceId(r) === id && samePath(r.path, run.path));
    if (old) check(samePath(run.path, old.path));
    if (mode === "next" && old && old.state !== "ended" && run.state !== "ended") {
      check((old.state === "parked") === (run.state === "parked"));
      if (old.state === "active" && run.state === "active") check(old.liveRev === run.liveRev);
    }
    check(!seen.has(id));
    seen.add(id);
    // A historical append after the terminal cannot undo it.
    runs.set(id, old?.state === "ended" && run.state !== "ended" ? { ...run, state: "ended", ended: old.ended } : run);
  }
  for (const [id, h] of streams) if (seen.has(sourceId(h))) streams.delete(id);
  for (const mark of page.watermarks) {
    const id = sourceId(mark);
    const old = marks.get(id);
    check(seen.has(id) && mark.epoch === page.epoch && mark.asOf
      && (mark.through === null || Number.isSafeInteger(mark.through) && mark.through >= 0));
    if (old && mode === "next") check(mark.asOf === old.asOf);
    if (!old || (mark.through ?? -1) >= (old.through ?? -1)) marks.set(id, mark);
  }
  for (const row of page.rows) {
    const id = sourceId(row);
    check(seen.has(id) && Number.isSafeInteger(row.seq) && row.seq > 0 && row.seq <= (marks.get(id)?.through ?? 0));
    const old = rows.get(rowId(row));
    check(!old || old.kind === row.kind && (!old.detail || !row.detail || old.detail.rev === row.detail.rev));
    rows.set(rowId(row), old ? { ...old, ...row } : row);
    const run = runs.get(id);
    if (run && row.kind === "run_ended") runs.set(id, { ...run, state: "ended", ended: run.ended ?? row.at });
  }
  for (const h of page.streamHeads) {
    check(seen.has(sourceId(h)) && h.agent && h.call > 0 && h.attempt > 0 && [h.call, h.attempt, h.textAt ?? 0, h.thinkingAt ?? 0]
      .every(n => Number.isSafeInteger(n) && n >= 0));
    streams.set(streamId(h), h);
  }
  const live = new Set<string>();
  for (const run of runs.values()) {
    if (run.source !== "live" || run.ended !== undefined
      || !(run.state === "active" || run.state === "parked" && run.what === "talk")) continue;
    const id = JSON.stringify([run.scope.user, run.scope.chat, run.scope.session, run.scope.turn, run.run]);
    // Never guess which of two live generations of the same execution won.
    check(!live.has(id));
    live.add(id);
  }
  const kept = [...runs.values()].slice(-limit);
  const visible = new Set(kept.map(sourceId));
  const gaps = [...(base?.gaps ?? []), ...page.gaps];
  if (runs.size > limit || rows.size > limit || streams.size > limit) gaps.push({ reason: "oversize" });
  const heldRows = [...rows.values()].filter(r => visible.has(sourceId(r))).slice(-limit);
  // Historical rows can retire a head but never reopen one omitted by
  // the authenticated lifecycle index.
  const attempts = new Map<string, number>();
  const callId = (h: BoardStream) => JSON.stringify([sourceId(h), h.agent, h.call]);
  const note = (h: BoardStream) => attempts.set(callId(h), Math.max(h.attempt, attempts.get(callId(h)) ?? 0));
  for (const head of streams.values()) note(head);
  for (const row of heldRows) {
    if (row.kind !== "call_started" && row.kind !== "call_ended" && row.kind !== "call_failed") continue;
    const h = streamOf(row);
    if (!h || !h.agent || !Number.isSafeInteger(h.attempt) || h.attempt < 1 || !Number.isSafeInteger(h.call) || h.call < 1) continue;
    note(h);
  }
  const board: LiveBoard = {
    ...(mode === "repair" && base ? base : page), runs: kept,
    rows: heldRows,
    watermarks: [...marks.values()].filter(w => visible.has(sourceId(w))),
    gaps: gaps.slice(-limit),
    streamHeads: !page.access?.trim() ? [] : [...streams.values()].filter(h => visible.has(sourceId(h)) && runs.get(sourceId(h))?.state === "active"
      && h.attempt === attempts.get(callId(h)) && !heldRows.some(r => closes(r, h))).slice(-limit),
  };
  controls(board, base, page, mode === "repair", limit, bytes, idleChat);
  return { ...model, board };
}

function rowId(row: BoardRow) {
  return JSON.stringify([sourceId(row), row.seq]);
}

export function streamOf(row: BoardRow): BoardStream | undefined {
  if (!row.agent || row.call === undefined || row.attempt === undefined) return;
  const { scope, run, generation, agent, call, attempt } = row;
  return { scope, run, generation, agent: agent.id, call, attempt };
}

export function closes(row: BoardRow, stream: BoardStream): boolean {
  if (sourceId(row) !== sourceId(stream)) return false;
  if (row.kind === "run_ended") return true;
  if (row.agent?.id !== stream.agent) return false;
  return row.kind === "agent_ended" || ((row.kind === "call_failed" || row.kind === "call_ended")
    && row.call === stream.call && (row.attempt === undefined || row.attempt === stream.attempt));
}

/** Apply a consecutive, pinned record without retaining model traffic. */
export function applyBoardTrace(model: LiveModel, key: BoardKey, record: TraceRecord, limit: number): LiveModel {
  const board = model.board;
  const id = sourceId(key);
  const run = board?.runs.find(r => sourceId(r) === id);
  const mark = board?.watermarks.find(w => sourceId(w) === id);
  check(board && run && mark && mark.through !== null && record.seq === mark.through + 1
    && record.generation && sourceId({ ...record, generation: record.generation }) === id && record.path && samePath(record.path, run.path));
  const { event, seq, agent, at, attempt } = record;
  const row: LiveRow = { scope: key.scope, generation: key.generation, run: key.run, seq, at, agent, attempt, kind: event.kind };
  if ("call" in event && typeof event.call === "number") row.call = event.call;
  if (event.kind === "workflow" && event.by === "chosen") row.phase = event.phase;
  if (event.kind === "agent_started") row.operation = event.operation;
  if ("callId" in event) row.callId = event.callId;
  if ("invocation" in event) row.invocation = event.invocation;
  if (event.kind === "tool_ended") row.result = event.resultRef;
  if (event.kind === "call_ended") row.usage = event.usage;
  if (event.kind === "run_ended") row.lifecycle = { kind: event.kind, status: event.outcome.status, released: event.outcome.released };
  if (event.kind === "agent_ended") row.lifecycle = { kind: event.kind, status: event.status };
  if (event.kind === "paused" || event.kind === "resumed" && "call" in event) row.lifecycle = { kind: event.kind, call: event.call };
  const started = event.kind === "run_started" || event.kind === "resumed" && "run" in event;
  if (started) row.lifecycle = event.kind === "run_started" ? { kind: event.kind, run: event.run }
    : { kind: event.kind, run: event.run, after: event.after, previousRun: event.previousRun };
  let view = run;
  if (started && run.state !== "ended" && run.state !== "parked") view = { ...run, state: "active" };
  if (event.kind === "run_ended") view = { ...run, state: "ended", ended: at, usage: event.outcome.usage, liveRev: undefined };
  if (event.kind === "call_ended" && event.usage && run.usage && run.state !== "ended") view = { ...run, usage: addUsage(run.usage, event.usage) };
  const heads = board.streamHeads.filter(h => !closes(row, h));
  const start = board.access && event.kind === "call_started" && view.state === "active" && view.source === "live"
    && view.ended === undefined && attempt && Number.isSafeInteger(attempt) && attempt > 0
    && Number.isSafeInteger(event.call) && event.call > 0 ? streamOf(row) : undefined;
  if (start && !board.rows.some(r => closes(r, start))) {
    const previous = heads.findIndex(h => sourceId(h) === id && h.agent === start.agent && h.call === start.call);
    if (previous === -1) heads.push(start);
    else if (heads[previous]!.attempt < start.attempt) heads[previous] = start;
  }
  const keep = ({ press }: Observation) => view.state !== "ended" || press.run !== key.run || press.generation !== key.generation;
  return { ...model, board: { ...board,
    choices: board.choices?.filter(keep),
    waiting: board.waiting && { ...board.waiting, items: board.waiting.items.filter(keep) },
    runs: board.runs.map(r => r === run ? view : r),
    watermarks: board.watermarks.map(w => w === mark ? { ...w, through: seq } : w),
    rows: [...board.rows, row].slice(-limit), streamHeads: heads.slice(-limit),
  } };
}
