// What the Assistant page knows of its threads, apart from how it draws them (DESIGN-agents item 3, "Page Assistant"): a thread's
// entries as RPE read them, what its agent writes as it comes (its words, a progress line, an error), told on the live socket and
// laid after the entries until they are read again; and a tool call's reported effects, separate from the store's Undo rows.

import type { LiveEvent, TraceRecord } from "../../../shared/api";
import type { Saved as TalkEntryShown, Head as TalkShown, Worker, Work } from "./wire";
import { num } from "../../words";

/** The agent's words so far, its newest progress line and a failure. Thinking pieces are not summaries. */
export interface Tail {
  content: string;
  /** Joined in progress or lost live events. A visible fragment is not the whole answer. */
  incomplete?: boolean;
  progress: string | null;
  error: string | null;
}

export const LIVE_CHARS = 65536;

export const NO_TAIL: Tail = { content: "", progress: null, error: null };

/** A live event's piece of a thread's agent's work, for the thread `talk`; null for any other event, or another thread's. */
export function talkPiece(event: LiveEvent, talk: string): { say: "progress" | "thinking" | "content" | "finish" | "error"; text?: string; agent?: string; error?: unknown; generation?: string; epoch?: string; run?: string } | null {
  if (event.kind !== "talk" || event.data.talk !== talk) return null;
  return event.data;
}

/** The tail with a piece of the agent's work laid on it. */
export function applyPiece(tail: Tail, piece: { say: string; text?: string; agent?: string; error?: unknown }): Tail {
  switch (piece.say) {
    case "progress":
      return { ...tail, progress: piece.text?.slice(0, LIVE_CHARS) ?? null };
    case "thinking":
      return tail;
    case "content": {
      const text = tail.content + (piece.text ?? "");
      return text.length <= LIVE_CHARS ? { ...tail, content: text, progress: null }
        : { ...tail, content: text.slice(-LIVE_CHARS), incomplete: true, progress: null };
    }
    case "error":
      return { ...tail, error: errorText(piece.error).slice(0, LIVE_CHARS), progress: null };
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

/** Receipt text is for reading only. Store ids come exclusively from the projection. */
export interface Receipt {
  changed: string[];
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

// Older reads can include every change again in the tool's receipt. Keep
// the human answer without parsing or retaining an oversized receipt.
export function readableAnswer(answer: string): string {
  if (answer.length <= 65536) return answer;
  const at = answer.indexOf('{"receipt":');
  return at >= 0 && answer.length - at > 65536 ? answer.slice(0, at).trimEnd() + " (Receipt too large to display.)" : answer;
}

/** A tool's answer as its words and its receipt (the data the answer ends with), where it has one. */
export function answerParts(answer: string): { words: string; receipt: Receipt | null } {
  answer = readableAnswer(answer);
  const at = answer.lastIndexOf('{"receipt":');
  if (at < 0) return { words: answer, receipt: null };
  try {
    const parsed: unknown = JSON.parse(answer.slice(at));
    if (typeof parsed !== "object" || parsed === null || !("receipt" in parsed)) return { words: answer, receipt: null };
    const r = parsed.receipt;
    if (typeof r !== "object" || r === null) return { words: answer, receipt: null };
    const changed = "changed" in r && Array.isArray(r.changed) ? r.changed.filter((v): v is string => typeof v === "string") : [];
    return { words: answer.slice(0, at).trimEnd(), receipt: { changed } };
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
export function withTalk<T extends { id: string }>(items: readonly T[], talk: TalkShown): (T | TalkShown)[] {
  return items.some((t) => t.id === talk.id) ? items.map((t) => (t.id === talk.id ? talk : t)) : [talk, ...items];
}

/** A row of the thread as drawn: one entry, or a run of the agent's quiet work folded into one row. */
export type ThreadRow = { entry: TalkEntryShown } | { work: TalkEntryShown[]; summary: string };

/** Whether an entry is quiet work: a tool call that answered, changed nothing and did not fail. */
function quiet(entry: TalkEntryShown): boolean {
  if (entry.kind !== "tool") return false;
  return entry.answer !== "" && entry.error !== true && entry.changes.length === 0 && !entry.changeState && entry.changeNext === undefined && !answerParts(entry.answer).receipt?.changed.length;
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
    if (entry.kind === "agent" && !entry.text && !entry.error && !entry.partial && !entry.state) continue;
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
  size: number;
}

export type Tool = Extract<TalkEntryShown, { kind: "tool" }>;

export const CHANGE_ROWS = 100;
const positive = (id: number) => Number.isSafeInteger(id) && id > 0;

// Keep one bounded projection. Reject a broken page as a whole rather than
// truncating a unit or inventing a cursor. The route normally budgets it first.
export function projected(entry: Tool): Tool {
  const { changes, worded, undone, changeNext } = entry;
  const reject = (changeState: "malformed" | "oversize"): Tool =>
    ({ ...entry, changeState, changes: [], worded: [], undone: [], changeNext: undefined });
  if (!Array.isArray(changes) || !Array.isArray(worded) || !Array.isArray(undone)) return reject("malformed");
  if (changes.length > CHANGE_ROWS) return reject("oversize");
  const ids = new Set(changes);
  if (changes.length !== ids.size || !changes.every(positive) || worded.length !== ids.size ||
      undone.length > ids.size || !undone.every((id) => ids.has(id)) || new Set(undone).size !== undone.length ||
      (changeNext !== undefined && !positive(changeNext))) return reject("malformed");
  const known = new Map(worded.map((w) => [w?.change, w]));
  const reversed = new Set(undone);
  const seen = new Set<number>();
  let room = 256 * 1024;
  for (const id of changes) {
    if (seen.has(id)) continue;
    const first = known.get(id);
    if (!Array.isArray(first?.with) || first.with.length > ids.size || first.unitSize === undefined ||
        !positive(first.unitSize) || first.unitSize < first.with.length) return reject("malformed");
    const group = new Set(first.with);
    if (!group.has(id)) return reject("malformed");
    for (const member of group) {
      const w = known.get(member);
      if (!ids.has(member) || seen.has(member) || !w || w.unitSize !== first.unitSize ||
          !Array.isArray(w.with) || w.with[0] !== member || w.with.length !== group.size ||
          new Set(w.with).size !== group.size || !w.with.every((m) => group.has(m)) ||
          reversed.has(member) !== reversed.has(id) || typeof w.op !== "string" ||
          !(w.words === null || typeof w.words === "string")) return reject("malformed");
      room -= w.op.length + (w.words?.length ?? 0) + w.with.length;
      if (room < 0) return reject("oversize");
      seen.add(member);
    }
  }
  return entry;
}

/**
 * The Undo rows of a tool call: one for each edit or unit its changes were made in (one Undo takes it whole), first made first. A row says
 * what its changes did in their own words where it has them, the changes no line words left unsaid beside one that is. A row with no words
 * to say names the kinds of its changes and the tool that made them.
 */
export function changeRows(entry: Tool): ChangeRow[] {
  const page = projected(entry);
  const known = new Map(page.worded.map((w) => [w.change, w]));
  const tool = toolTitle(entry.tool, entry.arguments).name;
  const placed = new Set<number>();
  const rows: ChangeRow[] = [];
  for (const id of page.changes) {
    if (placed.has(id)) continue;
    const item = known.get(id)!;
    const members = item.with.map((m) => known.get(m)!);
    for (const m of members) placed.add(m.change);
    const said = [...new Set(members.flatMap((m) => m.words === null ? [] : [m.words]))];
    const kinds = [...new Set(members.map((m) => m.op))];
    rows.push({ change: id, ids: item.with, size: item.unitSize!, words: said.length > 0 ? said.join("; ") : `${kinds.join(", ")}, by its call of ${tool}`, own: said.length > 0, undone: page.undone.includes(id) });
  }
  return rows;
}

// A kept agent may have several stints. Indent only beneath a unique parent
// in this run or the originating stint retained across a restart.
// Broken or cyclic links remain readable at the root.
export function taskTree(work: Work) {
  const byId = new Map<string, Worker | null>();
  const below = new Map<Worker, Worker[]>();
  const roots: Worker[] = [];
  for (const a of work.agents) byId.set(a.id, byId.has(a.id) ? null : a);
  for (const a of work.agents) {
    const edge = a.parent;
    const parent = edge && byId.get(edge.agent);
    if (!parent || parent === a || (edge.run !== work.run && parent.stint.slice(0, parent.stint.lastIndexOf(":")) !== edge.run))
      roots.push(a);
    else {
      const list = below.get(parent) ?? [];
      list.push(a);
      below.set(parent, list);
    }
  }
  const seen = new Set<Worker>();
  const result: { agent: Worker; depth: number }[] = [];
  for (const root of [...roots, ...work.agents]) {
    const stack = [{ agent: root, depth: 0 }];
    while (stack.length) {
      const row = stack.pop()!;
      if (seen.has(row.agent)) continue;
      seen.add(row.agent);
      result.push(row);
      for (const agent of (below.get(row.agent) ?? []).reverse()) stack.push({ agent, depth: row.depth + 1 });
    }
  }
  return result;
}
