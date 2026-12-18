// What the story lane's tools are made of, the same kind of thing as the engine's (plan §6.8): a spec
// in code (name, family, tier, lane, the shape of the arguments, a worked call, what it runs) and the
// words in files (the description and each argument's text from `.tools/<name>.md`, every sentence of
// an answer from `.prompts/story-answers.md`). An answer is data from the record plus those lines,
// made with the engine's own answer builder, so both lanes answer in one shape.

import type { PgQueryable } from "../app";
import type { JsonObject } from "rp-harness/contracts";
import { calendarOf, formatClock, placeOffset } from "../engine/calendar";
import { placeOfEntity } from "../engine/scope";
import { writtenTime } from "../engine/time";
import { type AreaCall, type AreaSpec, type AreaWords, type LastUseKeeper, Reply, type Writes } from "../iface/kit";
import type { ReceiptKeeper } from "../iface/receipt";
import type { NearLookPort } from "../iface/near";
import type { ImprovisePort } from "../iface/improvise";
import { nearestOf } from "../iface/reading";
import { type Fields, type GuidanceFiles, Lines, textOf } from "../iface/texts";
import { clockRecorded, JoinedTurnError, type Store, StoreInputError, type StoreState, type TreeView } from "../store";
import { pairMarks, questsOfThread, threadTouched } from "../quests/thread";
import { storyAt } from "./path";
import { nameKey, type Span, type StoryItem, type StoryPart, StoryRecord } from "./record";

/** Every fixed value of the story tools, each a setting with this default. */
export const STORY_DEFAULTS = Object.freeze({
  /** The most items one `story_query` answers with; the answer says how many more match. */
  queryItems: 50,
  /** How many near ids an answer about an id the record does not hold lists. */
  nearMatches: 5,
  /** How far off in spelling an id may be, as a part of its length, and still be listed as a near one. */
  nearDistance: 0.25,
});

export type StorySettings = { -readonly [K in keyof typeof STORY_DEFAULTS]: number };

/**
 * What an answer about an id the record does not hold says besides it: the ids of that part nearest it (those of any part when `part`
 * is null), by the engine's own measure and never an empty list while the record holds any (R-74), or that the record holds none.
 */
export function nearIds(lines: Lines, settings: Pick<StorySettings, "nearMatches" | "nearDistance">, record: StoryRecord, said: string, part: StoryPart | null): Fields {
  const ids = [...record.items.values()].filter((i) => part === null || i.part === part).map((i) => i.id);
  const near = nearestOf(said.trim(), ids, settings).slice(0, settings.nearMatches);
  return { near: textOf(near), nothing: ids.length === 0 ? (lines.line("nothing_stored", { part: part ?? "" }) ?? "") : "" };
}

/** The prompt part every answer's sentences come from. */
export const STORY_ANSWERS = "story-answers";

/**
 * The lore lane's (plan §9.3): whether the lore entry an overlay is a note on is one the lore lane knows in the chat, asked inside
 * the story's queued write, on the same database, before anything of the call is recorded. Null when it is known as named; `as`
 * when it is known and is shown by another id (the overlay is kept under that one); else the entry it does not know and any near it.
 * The overlay itself is a change of the story's area, written with the call's other writes.
 */
export type LoreOverlay = (db: PgQueryable, input: { user: string; chat: string; turn: string | null; entry: string }) => Promise<{ unknown: string; near?: string[] } | { as: string } | null> | { unknown: string; near?: string[] } | { as: string } | null;

/** What the story tools are given by the host (the turn lane). */
export interface StoryDeps {
  /** The store: its database holds the story record; each call reads its scope's user. */
  store: Store;
  /** The application's write queue: every write goes through it. */
  writes: Writes;
  /** The guidance files in force for the chat: the tools' descriptions and the answers' lines. */
  files: GuidanceFiles;
  /** The lore lane's check of an overlay's entry: what the story's `overlay` operation asks before it records. The live turn always gives it. */
  overlay: LoreOverlay;
  /** Settings over `STORY_DEFAULTS`. */
  settings?: Partial<StorySettings>;
  /** Keeps the values each line a call said was filled with, as the answers part's last use in the call's chat (the Prompts preview reads them). Absent: none is kept. */
  lastUse?: LastUseKeeper;
  /** Where the whole of a write's answer is kept when its caller reads a receipt (plan §5.2), and a receipt's size; none: every answer is given whole. */
  receipts?: ReceiptKeeper;
  /** A text's tokens at the chat's characters to a token (RPH's `tokens.charsPerToken`): what an answer counts the size of what it names by (plan 3.2 §7.1). Absent: no size is said. */
  tokens?: (text: string) => number;
  /** Milliseconds since 1970, for a row's time; `Date.now` when absent. */
  now?: () => number;
  /** Four-source look before making (`near: true` and post-make near list across world, caller-visible lore, story, and chat; task 4.66 (a)). */
  nearLook?: NearLookPort;
  /** The chat's improvising boxes and non-blocking improvised item recorder (`4.01-tasks.md` §4.67). */
  improvise?: ImprovisePort;
  /** Records a write that overwrote a value set by a later turn (`TurnLedgerStore.recordOverwrittenLater`, task 4.72 (d)). */
  recordOverwrittenLater?: (user: string, turn: string, entry: { who: string; turn: string; what: string; was?: string }) => Promise<void> | void;
}

/** One call of a story tool. */
export interface StoryCall extends AreaCall {
  deps: StoryDeps;
  settings: StorySettings;
}

/** A story tool as code holds it: everything but its words. */
export type StoryToolSpec = AreaSpec<StoryCall>;

/** The answers' lines in force for the chat; none when the part is switched off, so every answer is given with no words. */
export async function storyLines(files: GuidanceFiles): Promise<Lines> {
  const text = await files.read("prompts", STORY_ANSWERS);
  return text === undefined ? Lines.none() : Lines.parse(text, `.prompts/${STORY_ANSWERS}.md`);
}

/** What the one builder of host tools is given for the story's: its answers' part and lines, its call, and the throws it answers as the facts they are. */
export function storyWords(deps: StoryDeps, lines: Lines): AreaWords<StoryCall> {
  const settings: StorySettings = { ...STORY_DEFAULTS, ...(deps.settings ?? {}) };
  return {
    part: STORY_ANSWERS,
    lines,
    ...(deps.lastUse !== undefined ? { lastUse: deps.lastUse } : {}),
    ...(deps.receipts !== undefined ? { receipts: deps.receipts } : {}),
    failed: (fault) => deps.store.env.failed?.(fault),
    call: (base) => ({ ...base, deps, settings }),
    // A turn joined to another, met unresolved: told as the fact, nothing read or written. Input the store cannot read: told in the story's words.
    told: (error, call) => {
      if (error instanceof JoinedTurnError) return call.reply().line("turn_joined", { turn: error.turn, joined: error.joined }).fail();
      if (error instanceof StoreInputError) return call.reply().line("store_unread", { why: error.message }).line("nothing_recorded", {}).fail();
      return undefined;
    },
  };
}

// ---------------------------------------------------------------- reading

/** The record a call reads: at its turn (a job's own reading, with its own writes on top), or at the chat's head when it has none. A line says what is missing when the scope names a chat or a turn the store does not have. */
export async function recordOr(call: StoryCall, reply: Reply): Promise<StoryRecord | null> {
  const user = call.deps.store.user(call.scope.user);
  if ((await user.chat(call.scope.chat)) === null) {
    reply.line("no_chat", { id: call.scope.chat }).fail();
    return null;
  }
  const turn = call.scope.turn ?? null;
  if (turn !== null && (await user.turn(turn))?.chat !== call.scope.chat) {
    reply.line("no_turn", { id: turn }).fail();
    return null;
  }
  return await StoryRecord.read(call.deps.store, call.scope.user, await storyAt(user, call.scope.chat, turn), call.agent.job ?? null);
}

/** Story time, where the chat keeps a clock: now, a time read as the engine reads one, and a time as answers show it. */
export interface StoryClock {
  /** Minutes since the world's epoch. */
  now: number;
  /** A date and time of day at the scene's place (`YYYY-MM-DD HH:MM`), or words for a span from now; null when it reads as neither. */
  read(said: string): number | null;
  /** A time as answers show it; null while play has not set the clock (the blank world's, until a change moves it): a date nobody set is shown to nobody. */
  text(at: number): string | null;
}

/**
 * The chat's story time at a turn, or at its head, read exactly as the engine's own tools read a time:
 * from the world the state is played on, the blank one for a chat that names none, and a world
 * attached later once the state is upgraded to it. Null for a chat the store does not hold, or a
 * state whose world it cannot find. A time is shown as text once the clock is a recorded value
 * (`clockRecorded`); its minutes count from the first, so what falls due falls due all the same.
 */
export async function storyClock(store: Store, user: string, chat: string, turn: string | null): Promise<StoryClock | null> {
  const u = store.user(user);
  if ((await u.chat(chat)) === null) return null;
  const state = (turn === null ? await u.projectedHead(chat) : await u.stateAt(turn)).state;
  await u.ensureWorlds([state.world.revision]);
  return clockOfState(store.env, state);
}

/** The story time of a folded state, as `storyClock` reads it; null where the world the state is played on cannot be found. */
export function clockOfState(env: Pick<Store["env"], "worlds" | "registry">, folded: StoreState): StoryClock | null {
  const state = folded.world;
  const doc = env.worlds(state.revision);
  if (doc === undefined) return null;
  const world = env.registry.context(doc, state).world;
  const cal = calendarOf(world);
  // A clock can outlive its head. Resolve its place while that head is current.
  const place = placeOfEntity(state, world.pov);
  const offset = (at: number): number => placeOffset(world, at, place);
  const shown = clockRecorded(folded);
  return {
    now: state.clock,
    // A time as it is written, read as the engine's own tools read one: words that name none are kept as words by the caller.
    read: (said) => writtenTime(cal, state.clock, said, offset),
    text: (at) => (shown ? formatClock(cal, at, offset(at)) : null),
  };
}

// ---------------------------------------------------------------- what answers show

/** A write's fields as answers show them: messages by number, a due time in story time (left out while the clock shows no date). */
export function valueView(record: StoryRecord, value: JsonObject, clock: StoryClock | null): JsonObject {
  const out: JsonObject = {};
  for (const [key, v] of Object.entries(value)) {
    if (key === "first") out.from = record.numberOf(v);
    else if (key === "last") out.to = record.numberOf(v);
    else if (key === "message") out.message = record.numberOf(v);
    else if (key === "due" && typeof v === "number" && clock !== null) {
      const due = clock.text(v);
      if (due !== null) out.due = due;
    } else out[key] = v;
  }
  return out;
}

/**
 * An item as it stands, as answers show it: its id, its fields, where it lies in the chat, whether it
 * is closed or dropped, and the message of the turn that last touched it (null: this turn's reply,
 * not saved yet). With `history`, every write of it on the path, oldest first.
 */
export function itemView(record: StoryRecord, item: StoryItem, clock: StoryClock | null, spans: ReadonlyMap<string, Span>, history = false): JsonObject {
  const { first: _first, last: _last, message: _message, ...fields } = item.fields;
  const out: JsonObject = { id: item.id, ...valueView(record, fields, clock) };
  if (item.part === "beat") out.message = record.beatAt(item);
  else if (item.part === "record") out.message = record.at.replyOf(item.opened);
  else if (item.fields.message !== undefined) out.message = record.numberOf(item.fields.message);
  const span = spans.get(item.id);
  if (span !== undefined) {
    out.from = span.from;
    out.to = span.to;
  }
  if (item.closedBy !== null) out.closed = true;
  if (item.dropped) out.dropped = true;
  if (item.part === "thread") {
    // The quests that name a thread, each with its state; a mark where the thread and a quest are not both open or both closed.
    const quests = questsOfThread(record.quests, item.id);
    if (quests.length > 0) {
      out.quests = quests.map((q) => ({ id: q.quest, name: q.name, closed: q.closed }));
      const marked = pairMarks([item], record.quests);
      if (marked.length > 0) out.marked = marked.map((m) => ({ quest: m.quest, closed: m.closed }));
    }
  }
  out.touched = record.at.replyOf(item.part === "thread" ? threadTouched(item, record.quests).turn : item.touched);
  if (history) out.history = item.rows.map((r) => ({ touched: record.at.replyOf(r.turn), by: r.by, wrote: valueView(record, r.value, clock) }));
  return out;
}

/** The spans of both timeline parts, by item id. */
export function allSpans(record: StoryRecord): Map<string, Span> {
  return new Map([...record.spans("chapter"), ...record.spans("scene")]);
}

/** The names an item involves: its `who` (a list or one name) and its `by` (who took on a commitment thread). */
export function namesOf(item: StoryItem): string[] {
  const out: string[] = [];
  const who = item.fields.who;
  if (typeof who === "string") out.push(who);
  else if (Array.isArray(who)) for (const w of who) if (typeof w === "string") out.push(w);
  if (typeof item.fields.by === "string" && item.fields.by.trim() !== "" && !out.includes(item.fields.by)) out.push(item.fields.by);
  return out;
}

/** The tree a call reads: at its turn (a job's own, with its own writes on top), or at the chat's head when it has none. */
export async function treeOf(call: StoryCall): Promise<TreeView> {
  const user = call.deps.store.user(call.scope.user);
  return call.scope.turn === undefined ? await user.view(call.scope.chat) : await user.viewFor(call.scope.turn, call.agent.job ?? null);
}

/**
 * The ref of the place that `words` name in a world's tree: its id, its ref, or its name (spaces and case ignored), when exactly one
 * place goes by it; null when none does or several do; undefined when the tree holds no place at all, so there is nothing to tie words to.
 */
export function placeRefOf(view: TreeView, words: string): string | null | undefined {
  const asked = nameKey(words);
  const places: string[] = [];
  const queue = [...view.childrenOf("world")];
  for (let ref = queue.shift(); ref !== undefined; ref = queue.shift()) {
    if (ref.startsWith("place:")) places.push(ref);
    queue.push(...view.childrenOf(ref));
  }
  if (places.length === 0) return undefined;
  const same = places.filter((ref) => ref === words.trim() || ref === `place:${words.trim()}` || nameKey(view.nameOf(ref) ?? "") === asked);
  return same.length === 1 ? (same[0] ?? null) : null;
}
