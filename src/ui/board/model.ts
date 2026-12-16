// Live §5.4. One projection and one set of observed destinations for both layouts.
import type { ComponentChildren } from "preact";
import type { AgentOperation, AgentRef, SessionAtWork } from "../../shared/api";
import type { BoardRead, BoardRow, BoardRun, BoardStream } from "../../shared/board";
import type { SteerPress } from "../../shared/steer";
import type { FailureShown } from "../live-watch";
import type { Streams } from "../streams";
import type { Whole } from "../whole";
import { heldOf, type LiveModel, streamOf } from "../live-model";
import { sourceId, streamId } from "./read";

export type BoardCommand = {
  press: Omit<SteerPress, "op" | "confirmTurn">;
} & ({ kind: "run"; action: "pause" | "resume" }
  | { kind: "answer"; agent: string; question: string; call: string });

export interface BoardHead extends BoardRun {
  id: string;
  active: boolean;
  phase?: string;
  callHolds: BoardRow[];
  calls: number;
  tools: number;
  scanned: number | null;
  covered: number | null;
  commands: BoardCommand[];
}

export interface BoardItem extends BoardRow {
  id: string;
  head: BoardHead;
  sessionId?: string;
  stream?: BoardStream;
}

export interface BoardSession {
  id: string;
  key?: string;
  lane?: string;
  tier?: string;
  parentId?: string;
  agents: AgentRef[];
  work: SessionAtWork[];
  operation?: AgentOperation;
  streams: BoardStream[];
  heads: BoardHead[];
  rows: BoardItem[];
}

export interface BoardLane {
  id: string;
  name?: string;
  sessions: BoardSession[];
}

export interface Board {
  heads: BoardHead[];
  lanes: BoardLane[];
  sessions: BoardSession[];
  rows: BoardItem[];
  commands: BoardCommand[];
  gaps: BoardRead["gaps"];
  waitingRev: string | null;
}

export type BoardTarget = BoardSession | BoardLane | BoardHead;
export interface BoardProps {
  board: Board;
  loading: boolean;
  stale: boolean;
  problem: string | null;
  behind: number;
  failures: readonly FailureShown[];
  streams: Streams | null;
  whole: Whole | null;
  more: boolean;
  next(): void;
  refresh(): void;
  panes?(layout: "wide" | "split" | "mobile"): ComponentChildren;
  line?(target: BoardTarget | null): ComponentChildren;
  sessionControls?(target: BoardSession): ComponentChildren;
  laneControls?(target: BoardLane): ComponentChildren;
  runControls?(target: BoardHead): ComponentChildren;
  waiting?(board: Board): ComponentChildren;
  commands?(commands: readonly BoardCommand[]): ComponentChildren;
}

function commandsFor(run: BoardRun, waiting: boolean): BoardCommand[] {
  const { generation, liveRev, scope, path } = run;
  if (run.source !== "live" || run.state !== "active" || run.ended !== undefined || !generation || !liveRev
    || !path.epoch || path.turn !== scope.turn || !scope.session || !run.run) return [];
  const press = { chat: scope.chat ?? null, run: run.run, turn: scope.turn, generation, epoch: path.epoch,
    attempt: path.attempt, rev: liveRev };
  const commands: BoardCommand[] = [];
  const held = heldOf(run);
  if (held !== null) commands.push({ kind: "run", action: held ? "resume" : "pause", press });
  if (waiting) for (const q of run.asking ?? []) {
    if (q.id && q.agent.id && q.call && q.rev && run.asking?.filter(other => other.id === q.id).length === 1) {
      commands.push({ kind: "answer", agent: q.agent.id, question: q.id, call: q.call, press: { ...press, rev: q.rev } });
    }
  }
  return commands;
}

const lanes = ["lead", "gm", "story", "record", "reply", "cast", "world"];
const tiers = ["head", "staff", "cast"];
function rank(order: string[], value?: string) {
  const at = order.indexOf(value ?? "");
  return at >= 0 ? at : order.length + (value ? 0 : 1);
}

/** Display order never participates in recovery or command selection. */
export function boardOf(model: LiveModel, stale = true): Board {
  const page = model.board;
  const heads = new Map<string, BoardHead>();
  const sessions = new Map<string, BoardSession>();
  const handles = new Map<string, BoardSession>();
  const parents = new Map<BoardSession, string>();
  const items = new Map<string, BoardItem>();
  const holds = new Map<string, BoardRow>();
  const leads = new Map<string, string>();
  const open = new Map(page?.streamHeads.map(s => [streamId(s), s]));
  const handle = (head: BoardHead, agent: string) => JSON.stringify([head.id, agent]);
  const session = (head: BoardHead, agent: string, key?: string, lane?: string, tier?: string) => {
    const h = handle(head, agent);
    let s = handles.get(h);
    if (!s) {
      const { path, scope } = head;
      const id = key ? JSON.stringify([scope.user, scope.chat, scope.session, path.space, path.branch, path.epoch, key]) : h;
      s = sessions.get(id) ?? { id, key, lane, tier, agents: [], work: [], heads: [], rows: [], streams: [] };
      handles.set(h, s);
      sessions.set(id, s);
      if (!s.heads.includes(head)) s.heads.push(head);
    }
    s.lane ||= lane || undefined;
    s.tier ||= tier || undefined;
    return s;
  };
  const register = (head: BoardHead, a: AgentRef) => {
    const s = session(head, a.id, a.key, a.agentLane, a.tier);
    if (!s.agents.some(other => other.id === a.id)) s.agents.push(a);
    if (a.parent && !s.key) parents.set(s, handle(head, a.parent));
    return s;
  };
  for (const run of page?.runs ?? []) {
    const id = sourceId(run);
    const active = run.state === "active" && run.source === "live" && run.ended === undefined;
    const commands = stale || page?.gaps.length ? [] : commandsFor(run, !!page?.waitingRev);
    const scanned = page?.watermarks.find(mark => sourceId(mark) === id)?.through ?? null;
    let covered = scanned;
    for (const gap of page?.gaps ?? []) {
      if ((gap.run && gap.run !== run.run) || (gap.generation && gap.generation !== run.generation)) continue;
      if (gap.from === undefined || covered === null) covered = null;
      else covered = Math.min(covered, gap.from - 1);
    }
    const head: BoardHead = { ...run, id, active, scanned, covered, calls: 0, tools: 0, callHolds: [], commands,
      waits: run.waits?.filter(w => w.ended === undefined) };
    heads.set(id, head);
    for (const w of run.sessions ?? []) session(head, w.agent, w.key, w.agentLane, w.tier).work.push(w);
    for (const a of run.agents ?? []) register(head, a);
    for (const w of head.waits ?? []) if (w.agent) register(head, w.agent);
    for (const ask of head.asking ?? []) register(head, ask.agent);
  }
  const ordered = [...(page?.rows ?? [])].sort((a, b) => a.seq - b.seq);
  for (const r of ordered) {
    const head = heads.get(sourceId(r));
    if (!head) continue;
    const s = r.agent && register(head, r.agent);
    const stream = streamOf(r);
    const call = stream && (r.kind === "call_started" || r.kind === "call_ended" || r.kind === "call_failed");
    const id = call ? streamId(stream) : JSON.stringify([head.id, r.seq]);
    if (call ? !items.has(id) : r.kind === "call_started") head.calls++;
    if (r.kind === "tool_started") head.tools++;
    if (r.operation && s) s.operation = r.operation;
    if (s && !s.lane && r.operation === "lead") s.lane = "lead";
    if (r.agent && (r.kind === "run_started" || r.operation === "lead")) leads.set(head.id, r.agent.id);
    if (r.agent && r.phase && leads.get(head.id) === r.agent.id) head.phase = r.phase;
    if (stream && r.kind === "paused") holds.set(streamId(stream), r);
    if (stream && (r.kind === "resumed" && r.lifecycle && "call" in r.lifecycle || r.kind === "call_ended" || r.kind === "call_failed")) holds.delete(streamId(stream));
    items.set(id, { ...r, id, head, sessionId: s?.id, stream: call && r.kind === "call_started" ? open.get(id) : undefined });
  }
  for (const stream of open.values()) {
    const head = heads.get(sourceId(stream));
    if (head?.active) session(head, stream.agent).streams.push(stream);
  }
  for (const hold of holds.values()) {
    const head = heads.get(sourceId(hold));
    if (head?.active) head.callHolds.push(hold);
  }
  for (const [s, p] of parents) {
    const parent = handles.get(p);
    if (parent && parent !== s) {
      s.parentId = parent.id;
      s.lane ??= parent.lane;
    }
  }
  const rows = [...items.values()].sort((a, b) => a.at - b.at || a.run.localeCompare(b.run) || a.seq - b.seq);
  for (const item of rows) if (item.sessionId) sessions.get(item.sessionId)?.rows.push(item);
  const groups = new Map<string, BoardLane>();
  for (const s of sessions.values()) {
    const id = JSON.stringify([s.lane]);
    const group = groups.get(id) ?? { id, name: s.lane, sessions: [] };
    group.sessions.push(s);
    groups.set(id, group);
  }
  const bands = [...groups.values()].sort((a, b) => rank(lanes, a.name) - rank(lanes, b.name) || (a.name ?? "").localeCompare(b.name ?? ""));
  for (const band of bands) band.sessions.sort((a, b) => rank(tiers, a.tier) - rank(tiers, b.tier));
  const all = [...heads.values()].sort((a, b) => Number(b.active) - Number(a.active));
  return { heads: all, lanes: bands, sessions: bands.flatMap(b => b.sessions), rows,
    commands: all.flatMap(h => h.commands), gaps: page?.gaps ?? [], waitingRev: page?.waitingRev ?? null };
}
