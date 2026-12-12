// What the Assistant page knows of its threads, apart from how it draws them (DESIGN-agents item 3, "Page Assistant"): a thread's
// entries as RPE read them, what its agent writes as it comes (its thinking and words, a progress line, an error), told on the live
// socket and laid after the entries until the entries are read again with it in them; the approval asks its run put to the user, as
// the run's trace tells them; and what a tool call's answer says it changed, its receipt, which Undo takes change by change.

import type { LiveEvent, TalkEntryShown, TalkShown, TraceRecord } from "../../../shared/api";
import { num } from "../../words";

/** The agent's work as it comes in, after the entries read: whose it is, its thinking and words so far, its newest progress line and a failure. */
export interface Tail {
  agent: string | null;
  thinking: string;
  content: string;
  progress: string | null;
  error: string | null;
}

export const NO_TAIL: Tail = { agent: null, thinking: "", content: "", progress: null, error: null };

/** How much of the tail a read asked for now will hold once it lands: what came before the ask is in the entries then. */
export interface TailMark {
  thinking: number;
  content: number;
}

export function markOf(tail: Tail): TailMark {
  return { thinking: tail.thinking.length, content: tail.content.length };
}

/** The tail once a read asked at `mark` has landed: what came after the ask, which the read may not hold yet. */
export function afterRead(tail: Tail, mark: TailMark): Tail {
  const thinking = tail.thinking.slice(mark.thinking);
  const content = tail.content.slice(mark.content);
  return thinking === "" && content === "" ? { ...NO_TAIL, error: tail.error } : { ...tail, thinking, content, progress: null };
}

/** A live event's piece of a thread's agent's work, for the thread `talk`; null for any other event, or another thread's. */
export function talkPiece(event: LiveEvent, talk: string): { say: "progress" | "thinking" | "content" | "finish" | "error"; text?: string; agent?: string; error?: unknown } | null {
  if (event.kind !== "talk" || event.data.talk !== talk) return null;
  return event.data;
}

/** The tail with a piece of the agent's work laid on it. */
export function applyPiece(tail: Tail, piece: { say: string; text?: string; agent?: string; error?: unknown }): Tail {
  switch (piece.say) {
    case "progress":
      return { ...tail, progress: piece.text ?? null };
    case "thinking":
      return { ...tail, agent: piece.agent ?? tail.agent, thinking: tail.thinking + (piece.text ?? "") };
    case "content":
      return { ...tail, content: tail.content + (piece.text ?? ""), progress: null };
    case "error":
      return { ...tail, error: errorText(piece.error), progress: null };
    default:
      return { ...tail, progress: null };
  }
}

/** A failure as the sink was told it, in words: its message where it has one. */
export function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") return error.message;
  return "The agent's answer failed.";
}

/** A trace record of a thread's run (its session is the thread's id); null for any other event. */
export function talkRecord(event: LiveEvent): TraceRecord | null {
  if (event.kind !== "trace") return null;
  const record = event.data;
  return typeof record.scope.session === "string" && record.scope.session.startsWith("talk-") ? record : null;
}

/** A run of a thread began, ended or picked up again after a restart: the thread's list and the thread itself are read again. */
export function turnsRun(record: TraceRecord): boolean {
  const kind = record.event.kind;
  return kind === "run_started" || kind === "run_ended" || kind === "resumed";
}

/** A tool of a thread's run began or ended, or a question waits for or got his word: the entries are read again. */
export function movesEntries(record: TraceRecord): boolean {
  const kind = record.event.kind;
  return kind === "tool_started" || kind === "tool_ended" || kind === "approval_asked" || kind === "approval_answered";
}

/** A question the run put to the user before a tool's write: the call it waits on, the tool and its lane, the approval's id once found, and his word once given. */
export interface Ask {
  callId: string;
  tool: string;
  lane: string;
  approval: string | null;
  answer: { go: boolean } | null;
}

/** The asks with a trace record laid on them: an ask added, or answered. */
export function applyAsk(asks: readonly Ask[], record: TraceRecord): readonly Ask[] {
  const event = record.event;
  if (event.kind === "approval_asked") return asks.some((a) => a.callId === event.callId) ? asks : [...asks, { callId: event.callId, tool: event.tool, lane: event.lane, approval: null, answer: null }];
  if (event.kind === "approval_answered") return asks.map((a) => (a.callId === event.callId ? { ...a, answer: { go: event.answer.go } } : a));
  return asks;
}

/**
 * The approval of each waiting ask, from the chat's waiting questions of work tied to no turn (a thread's run is tied to none): the
 * first not yet taken with the ask's tool and lane. A question that cannot be told apart from another of the same tool and lane is
 * taken in the order asked.
 */
export function matchAsks(asks: readonly Ask[], waiting: readonly { id: string; tool: string; lane: string }[]): readonly Ask[] {
  const taken = new Set(asks.flatMap((a) => (a.approval === null ? [] : [a.approval])));
  return asks.map((a) => {
    if (a.approval !== null || a.answer !== null) return a;
    const found = waiting.find((w) => !taken.has(w.id) && w.tool === a.tool && w.lane === a.lane);
    if (found === undefined) return a;
    taken.add(found.id);
    return { ...a, approval: found.id };
  });
}

/** What a tool call changed, as its answer ends with it: what (refs, paths, keys) and the ids of the store's changes Undo takes. */
export interface Receipt {
  changed: string[];
  changes: number[];
}

/**
 * What a tool call's row is titled: the tool that was called, through `tool_use` the one it names (`name`), with the tool it went
 * through; and for `tool_search`, the words it looked for. A call whose arguments name none is titled by its own tool.
 */
export function toolTitle(tool: string, args: unknown): { name: string; through: string | null; searched: string | null } {
  const given = typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  if (tool === "tool_use" && typeof given.name === "string" && given.name !== "") return { name: given.name, through: tool, searched: null };
  if (tool === "tool_search" && typeof given.words === "string" && given.words !== "") return { name: tool, through: null, searched: given.words };
  return { name: tool, through: null, searched: null };
}

/** A tool's answer as its words and its receipt (the data the answer ends with), where it has one. */
export function answerParts(answer: string): { words: string; receipt: Receipt | null } {
  const at = answer.lastIndexOf('{"receipt":');
  if (at < 0) return { words: answer, receipt: null };
  try {
    const parsed: unknown = JSON.parse(answer.slice(at));
    if (typeof parsed !== "object" || parsed === null || !("receipt" in parsed)) return { words: answer, receipt: null };
    const r = parsed.receipt;
    if (typeof r !== "object" || r === null) return { words: answer, receipt: null };
    const changed = "changed" in r && Array.isArray(r.changed) ? r.changed.map(String) : [];
    const changes = "changes" in r && Array.isArray(r.changes) ? r.changes.filter((n): n is number => typeof n === "number") : [];
    return { words: answer.slice(0, at).trimEnd(), receipt: { changed, changes } };
  } catch {
    return { words: answer, receipt: null };
  }
}

/** How a message he gave while the agent worked joined its work, in words; null for one that began a run of its own. */
export function joinedWords(entry: Extract<TalkEntryShown, { kind: "user" }>): string | null {
  if (entry.steer === true) return "Given while it worked: it took this into the work it was doing.";
  if (entry.followUp === true) return "Given while it worked: it took this up once that work was done.";
  return null;
}

/** What the page says under a message no run took (stopped before its run took it, or the run failed or was cut off first). */
export const UNANSWERED_WORDS = "Not answered: your next message takes it up.";

/** What the page says under a user message dropped because its size exceeded the window's remaining room. */
export function tooLargeWords(tooLarge: { size: number; room: number }): string {
  return `Too large (${num(tooLarge.size)} tokens for ${num(tooLarge.room)} left in the window).`;
}

/** Whether a thread is at work now: a run of it goes on. */
export function atWork(talk: TalkShown): boolean {
  return talk.run !== null;
}

/** The threads of a list with one thread as it now stands put in its place (a new one first). */
export function withTalk(items: readonly TalkShown[], talk: TalkShown): TalkShown[] {
  return items.some((t) => t.id === talk.id) ? items.map((t) => (t.id === talk.id ? talk : t)) : [talk, ...items];
}

/** A row of the thread as drawn: one entry, or a run of the agent's quiet work folded into one row. */
export type ThreadRow = { entry: TalkEntryShown } | { work: TalkEntryShown[]; summary: string };

/** Whether an entry is quiet work: a tool call that answered, changed nothing and did not fail, or the agent's thinking with no words. */
function quiet(entry: TalkEntryShown): boolean {
  if (entry.kind === "user") return false;
  if (entry.kind === "agent") return entry.text === "" && entry.error !== true;
  return entry.answer !== "" && entry.error !== true && entry.changes.length === 0 && (answerParts(entry.answer).receipt?.changes.length ?? 0) === 0;
}

/**
 * The thread's rows: each run of two or more quiet entries with a tool call among them becomes one row, its summary naming the tools
 * called (a tool called more than once with how many times), in the order first called. What changed something, failed, is still
 * running, his words and the agent's own words stay rows of their own.
 */
export function threadRows(entries: readonly TalkEntryShown[]): ThreadRow[] {
  const rows: ThreadRow[] = [];
  let run: TalkEntryShown[] = [];
  const end = (): void => {
    const tools = run.filter((e): e is Extract<TalkEntryShown, { kind: "tool" }> => e.kind === "tool");
    if (run.length >= 2 && tools.length > 0) {
      const times = new Map<string, number>();
      for (const tool of tools) {
        const name = toolTitle(tool.tool, tool.arguments).name;
        times.set(name, (times.get(name) ?? 0) + 1);
      }
      const named = [...times].map(([name, n]) => (n === 1 ? name : `${name} ×${n}`)).join(", ");
      rows.push({ work: run, summary: `${tools.length === 1 ? "1 tool call" : `${tools.length} tool calls`}: ${named}` });
    } else for (const entry of run) rows.push({ entry });
    run = [];
  };
  for (const entry of entries) {
    if (quiet(entry)) run.push(entry);
    else {
      end();
      rows.push({ entry });
    }
  }
  end();
  return rows;
}

/** One Undo of a tool call: the change it presses, every change it takes back with it, what they did in words (`own`: their own words, not their kinds), and whether they are taken back already. */
export interface ChangeRow {
  change: number;
  ids: number[];
  words: string;
  own: boolean;
  undone: boolean;
}

/**
 * The Undo rows of a tool call: one for each edit or unit its changes were made in (one Undo takes it whole), first made first. A row says
 * what its changes did in their own words where it has them, the changes no line words left unsaid beside one that is. A row with no words
 * to say names the kinds of its changes and the tool that made them.
 */
export function changeRows(entry: Extract<TalkEntryShown, { kind: "tool" }>, ids: readonly number[]): ChangeRow[] {
  const known = new Map(entry.worded.map((w) => [w.change, w]));
  const tool = toolTitle(entry.tool, entry.arguments).name;
  const placed = new Set<number>();
  const rows: ChangeRow[] = [];
  for (const id of ids) {
    if (placed.has(id)) continue;
    const members = (known.get(id)?.with ?? [id]).filter((m) => m === id || (ids.includes(m) && !placed.has(m)));
    for (const m of members) placed.add(m);
    const said = [...new Set(members.flatMap((m) => {
      const w = known.get(m);
      return w !== undefined && w.words !== null ? [w.words] : [];
    }))];
    const kinds = [...new Set(members.map((m) => known.get(m)?.op || "a change"))];
    rows.push({ change: id, ids: members, words: said.length > 0 ? said.join("; ") : `${kinds.join(", ")}, by its call of ${tool}`, own: said.length > 0, undone: members.some((m) => entry.undone.includes(m)) });
  }
  return rows;
}
