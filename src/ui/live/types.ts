// PLAN §2B. Pure history for the Turns page and a selected ledger piece.
// Only persisted records enter this fold. Live speech belongs to RPH.
type AgentStatus = EventOf<"agent_ended">["status"];
type TodoItem = EventOf<"todo">["items"][number];
import type { AgentRef, JobView, Release, RunOutcome, RunScope, ToolResult, TraceEvent, TraceRecord, TurnReply, TurnRunKind, Usage } from "../../shared/api";
import { addUsage as mergeUsage } from "../../shared/usage-sum";

export type EventOf<K extends TraceEvent["kind"]> = Extract<TraceEvent, { kind: K }>;

/** Where a step starts in its run (`at`), the records folded into it (`seqs`), and a key that stays the same as the run grows. */
interface StepBase {
  readonly key: string;
  readonly at: number;
  readonly seqs: readonly number[];
}

/** A model call: what was sent, and its whole answer once it came. */
export interface CallStep extends StepBase {
  readonly kind: "call";
  readonly call: number;
  readonly sent: EventOf<"call_started">;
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

/** What went to the chat: the reply and progress. */
export interface ReplySoFar {
  readonly text: string;
  readonly progress: readonly string[];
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

export interface History {
  /** In the order each run was first heard of. */
  readonly runs: readonly RunNode[];
}

export const EMPTY_HISTORY: History = { runs: [] };

const NO_REPLY: ReplySoFar = { text: "", progress: [] };

function emptyRun(run: string, turn: string | null = null): RunNode {
  return { run, turn, kind: null, scope: null, startedBy: null, started: null, startedAt: null, intent: null, agents: new Map(), roots: [], sessions: new Map(), told: [], released: null, releasedAt: null, parts: [], outcome: null, endedAt: null, job: null, reply: NO_REPLY, seq: 0, waiting: [], firstAt: null, lastAt: null };
}

function withRun(model: History, next: RunNode): History {
  const at = model.runs.findIndex((r) => r.run === next.run);
  if (at < 0) return { ...model, runs: [...model.runs, next] };
  const runs = [...model.runs];
  runs[at] = next;
  return { ...model, runs };
}

/** The run of an id: the one a record, a piece of streaming text, a piece of the reply or a read is about. */
export function runOf(model: History, run: string): RunNode | undefined {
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
      return { ...base, steps: [...agent.steps, { kind: "call", key: `s${seq}`, at, seqs: [seq], call: event.call, sent: event, answer: null, answeredAt: null }] };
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

/** Who a record of a run is from, in a run's words: `owner` for the host's word, else the agent's key, else its handle. */
export function byOf(record: TraceRecord): string {
  return record.agent === undefined ? "owner" : (record.agent.key ?? record.agent.id);
}

/** The run with the host's record that follows its last one in: the run's, kept as his, under the session it was said to and the window it changed. */
function foldTold(run: RunNode, record: TraceRecord): RunNode {
  const { event, at } = record;
  const note = noteOf(record);
  const sessions = event.kind === "spoke" && event.window !== true ? touchSession(run.sessions, event.to, at, (node) => ({ ...node, told: [...node.told, note] })) : run.sessions;
  return { ...run, told: [...run.told, note], sessions, seq: record.seq, scope: run.scope ?? record.scope, firstAt: run.firstAt ?? at, lastAt: at };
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
  const startedBy = run.firstAt === null && record.parent !== undefined && record.parent.run !== record.run ? record.parent : run.startedBy;
  const next: RunNode = { ...run, agents, roots, sessions, startedBy, seq: record.seq, scope: run.scope ?? record.scope, firstAt: run.firstAt ?? at, lastAt: at };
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

export function applyRecord(model: History, record: TraceRecord): History {
  if (!record.agent && !runOf(model, record.run)) return model;
  const found = runOf(model, record.run) ?? emptyRun(record.run);
  if (record.seq <= found.seq || found.waiting.some((w) => w.seq === record.seq)) return model;
  // Its turn is known from any record of it, one held past a hole included.
  const run = found.turn === null && record.scope.turn !== undefined ? { ...found, turn: record.scope.turn } : found;
  if (record.seq !== run.seq + 1) {
    const waiting = [...run.waiting, record].sort((a, b) => a.seq - b.seq);
    return withRun(model, { ...run, waiting });
  }
  let next = fold(run, record);
  let waiting = run.waiting;
  while (waiting.length > 0 && waiting[0]?.seq === next.seq + 1) {
    next = fold(next, waiting[0]);
    waiting = waiting.slice(1);
  }
  return withRun(model, { ...next, waiting });
}

function isAgentRecord(record: TraceRecord): record is AgentRecord {
  return record.agent !== undefined;
}
/**
 * The model with a read of one turn in: its records, and what went to the chat, which holds as far as it
 * goes. A read that says a run has ended holds too, for a run whose records do not say so (a turn read
 * without its trace): its outcome is the read's. What a read says beside its records is of each of the
 * turn's runs, by RPH's id for it; a run read before its first record is in goes under RPE's own id for
 * it, and gives way to RPH's once a read names that.
 */
export function applyRead(model: History, detail: TurnReply): History {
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
    next = withRun(next, { ...run, turn: run.turn ?? detail.id, kind: view.kind, reply: { text, progress }, outcome, endedAt, startedAt: run.startedAt ?? view.timings.started });
  }
  return next;
}

/** The runs of a turn, the first first, for the Turn page: each run its records' scope names the turn for; one at least. */
export function runsOf(model: History, turn: string): RunNode[] {
  const runs = model.runs.filter((r) => r.turn === turn);
  return runs.length > 0 ? runs : [emptyRun(turn, turn)];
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
