// What the chat's live trace says is going on (plan §14, PlanChatUI-P1; build 3.2.2.5, 5.2): a turn's run begins, who is at
// work, the newest progress line it gave, whether its model call is held by his pause on Live, and how
// it ended. Folded from the events the page hears as they come, so the HUD and Now show a turn the moment
// it starts, name the agent at work and the newest progress line, say Paused while the run is held, and
// say a failed run failed; and, where a turn ended before a word of its reply went out and the empty reply
// Lumiverse kept for it stays in the chat, what to do with that reply. A page that was not following when
// these were told (opened while a turn runs, or after one ended) folds the same from the chat's newest
// turn as the Live view reads it (`toldOfTurn`): its lean trace, its newest progress line, and the empty reply
// it left standing. A failure of RPE's hide of the chat's old messages in Lumiverse after a turn (`history_hide`, plan 3.2.1 item 11)
// is the line while no run goes on, until a hide ends well or the next run begins. Nothing is read on a timer.
//
// A run-level resume has a run kind. A call-level resume releases only that agent's paused call.
// The lean turn read omits workflow and agent endings. Only active sessions establish open lanes
// on reconnect. The live stream then advances them without fetching model traffic.

import type { Activity } from "../../../shared/turn-activity";
import type { HaltedTurn, JobRow, LiveEvent, LiveRunsReply, TurnReply, TurnRow, TurnState } from "../../../shared/api";
import { endedWords } from "../../trace-view";

/** One thing that waits on the player: its key (an approval's run and call, a job's id), its run where it ends with one, when it began, and its words. */
interface Waiting {
  key: string;
  run?: string;
  at: number;
  words: string;
}

/** What the chat's runs hold beside the turn's line, kept across turns: what waits on the player, and the other runs going. */
interface ChatWork {
  approvals: readonly Waiting[];
  jobs: readonly Waiting[];
  beside: readonly string[];
}

const NO_WORK: ChatWork = { approvals: [], jobs: [], beside: [] };

/**
 * What the page knows of the chat's run: the line shown (null when none runs and none failed), whether the run's call is held, and the
 * turn whose empty reply stays in the chat with what to do with it, which the line keeps saying until the next run begins. While a turn
 * runs, RPH's id for its run and the definition of each of its agents by handle, so the line can say whose thinking or writing streams;
 * its lead's handle, the lane of each of its agents at work (null: unassigned), and the phase its lead entered last. And what the
 * chat's runs hold beside it (`work`), absent while they hold nothing.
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
  work?: ChatWork;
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

/** A turn's read folded as if heard, with the chat's halted list: a run its trace leaves going on that the turn no longer runs (its end was never told) clears before halted turns are folded in so Resume still shows after a restart. */
export function runOfTurn(chat: string, turn: TurnReply, halted: readonly HaltedTurn[] = [], live?: LiveRunsReply): RunLine {
  if (turn.chat !== undefined && turn.chat !== chat) return NO_RUN;
  const base = foldRun(chat, NO_RUN, toldOfTurn(chat, turn));
  let settled = base;
  // A newly admitted run may be visible before its first kept trace record. Require both
  // projections to identify it before restoring the line from those facts alone.
  const latest = turn.runs?.findLast((r) => r.status === "running" && r.timings.ended === null);
  const active = latest && live?.runs.find((r) => r.scope.chat === chat && r.scope.turn === turn.id && r.run === latest.run && r.what === "turn");
  if (turn.status === "running" && active && active.run !== base.run) {
    const label = latest.reply.progress.at(-1) || `${agentWords(undefined)} is at work`;
    settled = { held: active.held, run: active.run, activity: { chatId: chat, turn: turn.id, state: "running", label, since: active.started } };
  }
  if (settled.activity?.state === "running") {
    const match = latest?.run === settled.run ? latest : undefined;
    if (turn.status !== "running" || (turn.runs?.length && !match)) settled = NO_RUN;
    else {
      const atWork = Object.fromEntries((active?.sessions ?? []).map((s) => [s.agent, s.agentLane ?? null]));
      const owns = !!match && turn.chat === chat && !!turn.id?.trim() && settled.activity.turn === turn.id && turn.onPath === true;
      const released = owns && match.kind !== "settle" && match.timings.released != null;
      const cancellable = owns && (!live || !!active);
      settled = { ...settled, atWork, activity: { ...settled.activity, cancellable, released, ...(released && turn.message ? { message: turn.message } : {}) } };
    }
  }
  let work = settled.work ?? NO_WORK;
  // JobRow has no question timestamp. Observe these together in row order, never backdate to job start.
  const observed = Date.now();
  for (const job of turn.jobs ?? []) if (job.scope.chat === chat) work = jobAfter(work, job, observed);
  if (live) {
    const beside = live.runs.filter((r) => r.scope.chat === chat && r.run !== settled.run).map((r) => r.run);
    const approvals = live.waits.flatMap(({ scope, wait, run, agent, since }) =>
      scope.chat === chat && wait.on === "approval" ? [{ key: approvalKey(run, agent.id, wait.id, wait.call), run, at: since, words: agentWords(agent.definition) }] : [],
    );
    work = { ...work, beside: [...new Set(beside)], approvals };
  }
  if (work !== (settled.work ?? NO_WORK)) settled = { ...settled, work };
  settled = decorated(settled);
  if (halted.length === 0) return settled;
  const events: LiveEvent[] = [...halted].reverse().map((h) => ({ chat, seq: 0, kind: "turn_halted", at: h.at, data: { turn: h.turn, message: h.message, cause: h.cause } }));
  return foldRun(chat, settled, events);
}

/**
 * Whether a turn's row in the chat's list says its run line is none: the turn and each of its runs ended with their reply out, or owing
 * none (a Settle now run settled). Such a turn folds to `NO_RUN` whatever its trace holds; any other (one running, stopped, failed or at a
 * limit, which may have left an empty reply) is read whole for its line.
 */
export function quietRow(row: TurnRow): boolean {
  const ended = (status: TurnState): boolean => status === "released" || status === "no-reply";
  return ended(row.status) && row.runs.every((run) => ended(run.status));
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
  const work = line.work ?? NO_WORK;
  const lanes = lanesAtWork(line);
  const waiting = [...work.approvals, ...work.jobs].sort((a, b) => a.at - b.at);
  const beside = work.beside.filter((run) => run !== line.run).length;
  const { phase: _phase, lanes: _lanes, waiting: _waiting, beside: _beside, ...rest } = activity;
  return {
    ...line,
    activity: {
      ...rest,
      run: line.run,
      ...(line.phase === undefined ? {} : { phase: line.phase }),
      ...(lanes.length === 0 ? {} : { lanes }),
      ...(waiting.length === 0 ? {} : { waiting: { count: waiting.length, first: waiting[0]!.words } }),
      ...(beside === 0 ? {} : { beside }),
    },
  };
}

/** `work` with what a run's end takes away: its approvals still asked, and its place beside the turn. */
function endedIn(work: ChatWork, run: string): ChatWork {
  const approvals = work.approvals.filter((a) => a.run !== run);
  const beside = work.beside.filter((r) => r !== run);
  return approvals.length === work.approvals.length && beside.length === work.beside.length ? work : { ...work, approvals, beside };
}

function jobAfter(work: ChatWork, job: Pick<JobRow, "id" | "state" | "agent">, at: number): ChatWork {
  const held = work.jobs.some((j) => j.key === job.id);
  if (job.state === "asking") return held ? work : { ...work, jobs: [...work.jobs, { key: job.id, at, words: `${agentWords(job.agent)}’s job` }] };
  return held ? { ...work, jobs: work.jobs.filter((j) => j.key !== job.id) } : work;
}

// Older records have only the agent's call id. Never discharge a sibling's question.
function approvalKey(run: string, agent: string | undefined, question: string | undefined, call: string): string {
  return JSON.stringify([run, agent, question ?? null, question === undefined ? call : null]);
}

/** The work of the chat's runs after one trace record. */
function workAfter(work: ChatWork, record: Extract<LiveEvent, { kind: "trace" }>["data"]): ChatWork {
  const { event: said, run, at, agent } = record;
  switch (said.kind) {
    case "run_started":
      return said.run !== "turn" && !work.beside.includes(run) ? { ...work, beside: [...work.beside, run] } : work;
    case "resumed":
      // A run going on after it stopped; a paused agent let go (the call-level kind, with no `run`) changes nothing here.
      return "run" in said && said.run !== "turn" && !work.beside.includes(run) ? { ...work, beside: [...work.beside, run] } : work;
    case "run_ended":
      return endedIn(work, run);
    case "approval_asked": {
      const key = approvalKey(run, agent?.id, said.question, said.callId);
      if (work.approvals.some((a) => a.key === key)) return work;
      return { ...work, approvals: [...work.approvals, { key, run, at, words: `${agentWords(agent?.definition)} · ${said.lane}` }] };
    }
    case "approval_answered": {
      const key = approvalKey(run, agent?.id, said.question, said.callId);
      return work.approvals.some((a) => a.key === key) ? { ...work, approvals: work.approvals.filter((a) => a.key !== key) } : work;
    }
    case "job":
      return said.job.scope.chat === record.scope.chat ? jobAfter(work, said.job, at) : work;
    default:
      return work;
  }
}

/** The run line after `events` (a chat's, in order) came. */
export function foldRun(chat: string, before: RunLine, events: readonly LiveEvent[]): RunLine {
  let line = before;
  const workBefore = before.work ?? NO_WORK;
  let work = workBefore;
  for (const event of events) {
    if (event.chat !== chat) continue;
    if (event.kind === "job") {
      if (event.data.job.scope.chat === chat) work = jobAfter(work, event.data.job, event.at);
      continue;
    }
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
      line = { run: line.run, held: false, activity: { chatId: chat, turn, state: "failed", label: `${ended} ${words}`, since: event.at }, empty: { turn, words } };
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
    work = workAfter(work, event.data);
    if (said.kind === "run_started" || (said.kind === "resumed" && "run" in said)) {
      if (said.run !== "turn" || run === line.run || work.beside.includes(run)) continue;
      if (line.run && line.activity?.state === "running" && !work.beside.includes(line.run)) work = { ...work, beside: [...work.beside, line.run] };
      const turn = scope.turn ?? null;
      const label = said.kind === "run_started" ? `${agentWords(said.lead)} is starting the turn` : `${agentWords(agent?.definition)} is going on with the turn`;
      line = { held: false, run, agents: agent ? { [agent.id]: agent.definition } : {}, lead: agent?.id, activity: { chatId: chat, turn, state: "running", cancellable: !!turn?.trim(), label, since: at } };
      continue;
    }
    if (run !== line.run) continue;
    if (agent && line.agents?.[agent.id] !== agent.definition) line = { ...line, agents: { ...line.agents, [agent.id]: agent.definition } };
    if (said.kind === "agent_started" && line.activity?.state === "running") {
      line = { ...line, activity: { ...line.activity, label: `${agentWords(said.definition)} is at work` } };
      if (agent) line = { ...line, atWork: { ...line.atWork, [agent.id]: agent.agentLane ?? null } };
    } else if (said.kind === "agent_ended" && agent && line.atWork) {
      const { [agent.id]: _ended, ...rest } = line.atWork;
      line = { ...line, atWork: rest };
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
  if (line === before && work === workBefore) return before;
  const empty = work.approvals.length === 0 && work.jobs.length === 0 && work.beside.length === 0;
  const { work: _work, ...without } = line;
  return decorated(empty ? (line.work === undefined ? line : without) : line.work === work ? line : { ...line, work });
}
