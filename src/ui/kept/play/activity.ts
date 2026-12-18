// 4.1.1 §3. Native ChatActivity establishes active work and historical runs cleanly
// without legacy BoardRead watermarks or crashing on empty-session historical rows.

import type { BoardKey, BoardPath } from "../../../shared/board";
import type { Activity } from "../../../shared/turn-activity";
import type { ChatActivity, HaltedTurn, LiveEvent, TurnReply } from "../../../shared/api";
import { endedWords } from "../../live/turn-words";

/** Keep only the oldest wait's summary and count on the line. */
interface Waiting {
  at: number;
  words: string;
}

/**
 * What the page knows of the chat's run: the line shown (null when none runs and none failed), whether the run's call is held, and the
 * turn whose empty reply stays in the chat with what to do with it, which the line keeps saying until the next run begins. While a turn
 * runs, RPH's id for its run and the definition of each of its agents by handle, so the line can say whose thinking or writing streams;
 * its lead's handle, the lane of each of its agents at work (null: unassigned), and the phase its lead entered last. Also the
 * other live runs whose end invalidates the beside count.
 */
export interface RunLine {
  activity: Activity | null;
  held: boolean;
  empty?: { turn: string; words: string };
  run?: string;
  agents?: Readonly<Record<string, string>>;
  lead?: string;
  atWork?: Readonly<Record<string, string | null>>;
  paused?: readonly string[];
  phase?: string;
  beside?: readonly string[];
  /** The line is a failure of RPE's hide of the chat's old messages: a hide that ends well clears it. */
  hide?: true;
}

export const NO_RUN: RunLine = { activity: null, held: false };

/**
 * What a turn's read tells, as the events a follower would have heard: each record of its trace, its newest progress line, the empty
 * reply it left standing in the chat, and each turn of the chat kept to go on with (`halted`, the chat's halted list, newest first), so
 * the line offers Resume whenever a turn is kept, whichever page read it last. Whether the setting that takes empty replies away is on is
 * not known here: the reply stands, so it did not take it, and the line says what to do with it either way.
 */
export function toldOfTurn(chat: string, turn: TurnReply, halted: readonly HaltedTurn[] = []): LiveEvent[] {
  const events: LiveEvent[] = turn.trace.map((record) => ({ chat, seq: 0, kind: "trace", at: record.at, data: record }));
  const last = turn.trace.at(-1);
  const reply = turn.runs?.find((each) => each.run === last?.run)?.reply ?? turn.reply;
  const progress = reply.progress.at(-1);
  if (last && progress) events.push({ chat, seq: 0, kind: "reply", at: last.at, data: { run: last.run, line: reply.progress.length - 1, progress } });
  if (turn.emptyReply !== null) events.push({ chat, seq: 0, kind: "empty_reply", at: last?.at ?? 0, data: { turn: turn.id, message: turn.emptyReply, off: true } });
  for (const h of [...halted].reverse()) events.push({ chat, seq: 0, kind: "turn_halted", at: h.at, data: { turn: h.turn, message: h.message, cause: h.cause } });
  return events;
}

/** Standalone history can describe an outcome or a kept reply, never present authority. */
export function runOfTurn(chat: string, turn: TurnReply, halted: readonly HaltedTurn[] = []): RunLine {
  if (turn.chat !== undefined && turn.chat !== chat) return NO_RUN;
  const base = foldRun(chat, NO_RUN, toldOfTurn(chat, turn));
  const settled = base.activity?.state === "running" ? NO_RUN : base;
  const events: LiveEvent[] = [...halted].reverse().map((h) => ({ chat, seq: 0, kind: "turn_halted", at: h.at, data: { turn: h.turn, message: h.message, cause: h.cause } }));
  return foldRun(chat, settled, events);
}

/** The line of a turn that ended before a word of its reply went out, where no failure of its run was told yet. */
const ENDED_EMPTY = "The turn ended before a word of its reply went out.";

/** A stopped turn's line where no failure of its run was told yet: why it stopped, its work kept. */
const HALTED_WORDS: Readonly<Record<"failed" | "stopped" | "limit" | "restart", string>> = {
  failed: "The turn stopped before it finished: a call failed. Its work is kept.",
  stopped: "The turn was stopped before it finished. Its work is kept.",
  limit: "The turn stopped at one of your limits. Its work is kept.",
  restart: "RPE restarted while the turn ran. Its work is kept.",
};

/** RPE's agents in a line's words, by their definition; another by its definition's name. */
const AGENT_WORDS: Readonly<Record<string, string>> = { author: "The Author", gm: "The GM", narrator: "The narrator", character: "A character" };
const agentWords = (definition: string | undefined): string => (definition === undefined ? "An agent" : Object.hasOwn(AGENT_WORDS, definition) ? AGENT_WORDS[definition]! : `The ${definition}`);

/** The board's order of the lanes; a lane of the player's own comes after them, by name. */
const LANE_ORDER = ["gm", "story", "record", "reply", "cast", "world"];
const laneRank = (lane: string | null): number => {
  if (lane === null) return LANE_ORDER.length + 1;
  const at = LANE_ORDER.indexOf(lane);
  return at === -1 ? LANE_ORDER.length : at;
};

function lanesAtWork(line: RunLine) {
  const counts = new Map<string | null, number>();
  for (const [handle, lane] of Object.entries(line.atWork ?? {})) {
    if (handle !== line.lead || lane !== null) counts.set(lane, (counts.get(lane) ?? 0) + 1);
  }
  return [...counts].map(([lane, count]) => ({ lane, count })).sort((a, b) => laneRank(a.lane) - laneRank(b.lane) || (a.lane ?? "").localeCompare(b.lane ?? ""));
}

/** The running line as its run's state says it: its phase, lanes, what waits on the player, the runs beside it, and whether its Stop can stop it. */
function decorated(line: RunLine): RunLine {
  const activity = line.activity;
  if (activity?.state !== "running") return line;
  const lanes = lanesAtWork(line);
  const { phase: _phase, lanes: _lanes, ...rest } = activity;
  return {
    ...line,
    activity: {
      ...rest,
      run: line.run,
      ...(line.phase === undefined ? {} : { phase: line.phase }),
      ...(lanes.length === 0 ? {} : { lanes }),
    },
  };
}

/** The run line after `events` (a chat's, in order) came. */
export function foldRun(chat: string, before: RunLine, events: readonly LiveEvent[]): RunLine {
  let line = before;
  for (const event of events) {
    if (event.chat !== chat) continue;
    if (event.kind === "released") {
      if (line.activity?.state === "running" && line.run === event.data.run && !line.activity.released) line = { ...line, activity: { ...line.activity, released: true } };
      continue;
    }
    if (event.kind === "delta") {
      // A model call of the turn's run streams: the line says whose, and whether it thinks or writes, until a progress line comes.
      const delta = event.data;
      if (line.activity?.state !== "running" || delta.run !== line.run) continue;
      const doing = delta.thinking !== undefined && delta.thinking !== "" ? "thinking" : delta.text !== undefined && delta.text !== "" ? "writing" : null;
      const label = doing === null ? null : `${agentWords(line.agents?.[delta.agent])} is ${doing}`;
      if (label !== null && label !== line.activity.label) line = { ...line, activity: { ...line.activity, label } };
      continue;
    }
    if (event.kind === "reply") {
      const piece = event.data;
      if ("progress" in piece && piece.run === line.run && line.activity?.state === "running") line = { ...line, activity: { ...line.activity, label: piece.progress } };
      continue;
    }
    if (event.kind === "history_hide") {
      const told = event.data;
      if (told.state === "failed" && line.activity?.state !== "running") line = { held: false, hide: true, activity: { chatId: chat, turn: null, state: "failed", label: told.words ?? "RPE could not hide the chat's old messages in Lumiverse.", since: event.at } };
      else if (told.state === "done" && line.hide === true) line = NO_RUN;
      continue;
    }
    if (event.kind === "empty_reply") {
      const { turn, off } = event.data;
      if (line.activity?.turn && line.activity.turn !== turn) continue;
      // Told as it happened, `off` says the setting was off; read late it is not known, and the reply stands all the same: the offer holds either way.
      const words = off
        ? "Its empty reply stays in your chat: swipe it or delete it in Lumiverse. RPE takes such replies away itself only where “Take away an empty reply a failed or stopped turn left” is on in Settings, and only once Lumiverse says their generation ended."
        : "Its empty reply stays in your chat, as RPE could not take it away: swipe it or delete it in Lumiverse.";
      const ended = line.activity?.state === "failed" && line.activity.turn === turn ? line.activity.label : ENDED_EMPTY;
      const halted = line.activity?.halted;
      line = { run: line.run, held: false, activity: { chatId: chat, turn, state: "failed", label: `${ended} ${words}`, since: event.at, ...(halted && { halted }) }, empty: { turn, words } };
      continue;
    }
    if (event.kind === "turn_halted") {
      // A turn that stopped before it finished, its work kept: its failed line offers Resume while it stands; gone on with or let go, it does not.
      const told = event.data;
      if ("gone" in told) {
        if (line.activity?.halted?.turn === told.turn) line = line.activity.state === "failed" ? NO_RUN : { ...line, activity: { ...line.activity, halted: undefined } };
      } else if (line.activity?.state !== "running") {
        const label = line.activity?.state === "failed" && line.activity.turn === told.turn ? line.activity.label : HALTED_WORDS[told.cause];
        line = { held: false, activity: { chatId: chat, turn: told.turn, state: "failed", label, since: event.at, halted: { turn: told.turn } } };
      }
      continue;
    }
    if (event.kind !== "trace") continue;
    const { event: said, scope, at, agent, run } = event.data;
    if (scope?.chat !== chat || !run) continue;
    if (line.run === run && line.activity?.turn && scope.turn !== line.activity.turn) continue;
    if (said.kind === "run_started" || (said.kind === "resumed" && "run" in said)) {
      if (said.run !== "turn" || run === line.run) continue;
      const turn = scope.turn ?? null;
      const label = said.kind === "run_started" ? `${agentWords(said.lead)} is starting the turn` : `${agentWords(agent?.definition)} is going on with the turn`;
      line = { held: false, run, agents: agent ? { [agent.id]: agent.definition } : {}, lead: agent?.id, activity: { chatId: chat, turn, state: "running", cancellable: false, label, since: at } };
      continue;
    }
    if (run !== line.run) continue;
    if (said.kind === "agent_started" && agent && line.agents?.[agent.id] !== agent.definition) line = { ...line, agents: { ...line.agents, [agent.id]: agent.definition } };
    if (said.kind === "agent_started" && line.activity?.state === "running") {
      line = { ...line, activity: { ...line.activity, label: `${agentWords(said.definition)} is at work` } };
      if (agent) line = { ...line, atWork: { ...line.atWork, [agent.id]: agent.agentLane ?? null } };
    } else if (said.kind === "agent_ended" && agent && line.atWork) {
      const { [agent.id]: _ended, ...rest } = line.atWork;
      const { [agent.id]: _definition, ...agents } = line.agents ?? {};
      line = { ...line, atWork: rest, agents };
    } else if (said.kind === "workflow" && said.by === "chosen" && agent && agent.id === line.lead) {
      line = { ...line, phase: said.phase };
    } else if (said.kind === "paused" || (said.kind === "resumed" && "call" in said)) {
      const key = JSON.stringify([agent?.id, said.call]);
      const paused = new Set(line.paused);
      if (said.kind === "paused") paused.add(key);
      else paused.delete(key);
      line = { ...line, paused: [...paused], held: paused.size > 0 };
    } else if (said.kind === "run_ended") {
      // A run that failed stays as the line until the next run begins; any other end clears it, but for the empty reply its turn left.
      const outcome = said.outcome;
      const failed = outcome.status === "failed" || outcome.status === "limit";
      const empty = line.empty !== undefined && line.empty.turn === scope.turn ? line.empty : undefined;
      // It is said in the Turn page's words (`endedWords`): the limit it reached and how far it went, the provider's tries and what broke the last.
      if (empty !== undefined) line = { held: false, activity: { chatId: chat, turn: empty.turn, state: "failed", label: `${failed ? endedWords(undefined, outcome) : ENDED_EMPTY} ${empty.words}`, since: at }, empty };
      else line = failed ? { held: false, activity: { chatId: chat, turn: scope.turn ?? null, state: "failed", label: endedWords(undefined, outcome), since: at } } : NO_RUN;
    }
  }
  return line === before ? before : decorated(line);
}

export interface Position extends BoardKey {
  path: BoardPath;
  through: number;
  ended: boolean;
}

export function sameRun(a: BoardKey, b: BoardKey): boolean {
  return a.run === b.run && a.generation === b.generation && a.scope.user === b.scope.user &&
    a.scope.chat === b.scope.chat && a.scope.session === b.scope.session && a.scope.turn === b.scope.turn;
}

export function samePath(a: BoardPath, b: BoardPath): boolean {
  return a.space === b.space && a.branch === b.branch && a.epoch === b.epoch &&
    a.reality === b.reality && a.scene === b.scene && a.input === b.input &&
    a.turn === b.turn && a.attempt === b.attempt && a.take === b.take;
}

export interface RunSnapshot {
  line: RunLine;
  position?: Position;
  halted?: string;
}

/** Consume one ChatActivity response cleanly for both live sessions and historical empty-session turn_run rows. */
export function activityLine(chat: string, page: ChatActivity): RunSnapshot {
  const live = page.active ?? [];
  const turns = live.filter(r => r.what === "turn" || (r.what === "stretch" && r.stop?.kind === "turn"));
  if (!turns.length) {
    const last = page.runs?.[0];
    if (!last || !last.turn) return { line: NO_RUN };
    const path: BoardPath = { space: chat, branch: chat, epoch: page.asOf };
    const position: Position = {
      run: last.run,
      generation: last.run,
      scope: { user: "", chat, session: last.session ?? "", turn: last.turn },
      path,
      through: 0,
      ended: last.state === "ended",
    };
    return { line: NO_RUN, position, halted: last.state === "unknown" ? last.turn : undefined };
  }
  const head = turns[0]!;
  const turn = head.turn ?? head.scope.turn ?? "";
  const press = head.press;
  const path: BoardPath = {
    space: chat,
    branch: chat,
    epoch: press.epoch,
    ...(turn ? { turn } : {}),
    ...(press.attempt ? { attempt: press.attempt } : {}),
  };
  const position: Position = {
    run: head.run,
    generation: press.generation,
    scope: head.scope,
    path,
    through: 0,
    ended: false,
  };
  const waiting = new Map<string, Waiting>();
  for (const run of live) {
    for (const wait of run.waits ?? []) {
      if (wait.ended !== undefined) continue;
      if (wait.reason.on === "approval" || wait.reason.on === "player") {
        const who = "agent" in wait && wait.agent ? agentWords(wait.agent.definition) : "An agent";
        const key = `${run.run}:${wait.id}`;
        if (!waiting.has(key)) waiting.set(key, { at: wait.since, words: who });
      }
    }
    for (const ask of run.asking ?? []) {
      const key = `${run.run}:ask:${ask.id}`;
      if (!waiting.has(key)) waiting.set(key, { at: ask.at, words: agentWords(ask.agent.definition) });
    }
    for (const ap of run.pendingApprovals ?? []) {
      const key = `${run.run}:ap:${ap.key}`;
      if (!waiting.has(key)) waiting.set(key, { at: run.started, words: "An agent" });
    }
    for (const pq of run.pendingQuestions ?? []) {
      const key = `${run.run}:pq:${pq.key}`;
      if (!waiting.has(key)) waiting.set(key, { at: run.started, words: "An agent" });
    }
  }
  const agents = Object.fromEntries((head.agents ?? []).map(a => [a.id, a.definition]));
  const atWork = Object.fromEntries((head.sessions ?? []).map(s => [s.agent, s.agentLane ?? null]));
  const lead = head.sessions?.[0]?.agent ?? head.agents?.[0]?.id;
  const target = head.stop?.kind === "turn" && turn && press.attempt
    ? Object.freeze({
        chat,
        turn,
        run: head.run,
        generation: press.generation,
        epoch: press.epoch,
        attempt: press.attempt,
        rev: press.rev,
      })
    : undefined;
  const label = `${agentWords(lead ? agents[lead] : undefined)} is at work`;
  const activity: Activity = {
    chatId: chat,
    turn: turn || null,
    state: "running",
    since: head.started,
    run: head.run,
    target,
    label,
    released: false,
    cancellable: !!target,
  };
  const beside = live.filter(r => r !== head).map(r => r.run);
  if (beside.length) activity.beside = beside.length;
  const first = [...waiting.values()].sort((a, b) => a.at - b.at)[0];
  if (first) activity.waiting = { count: waiting.size, first: first.words };
  return { position, line: decorated({ activity, run: head.run, lead, agents, atWork, held: !!head.held, beside }) };
}
