// What changed, for each head of the company (plan 3.2.2 build 4, §1 point 1, task 4.6): the views a head's standing session is
// handed at each stretch, of what is new to it since the stretch its work goes on from, as a character's session is handed what it
// perceived since (`cast/views.ts`, `perceived-since`). Four names, each read along the chat's path at the scope's turn:
//
// - `world:since`: the engine lane's changes, turn by turn and thing by thing, with what fell due in the time each turn's clock passed;
// - `story:since`: the story record's writes (beats, threads, arcs, scenes opened or closed);
// - `turn:since`: each turn's reply as saved and its result as `turn:result` lays it, with the reports of the chat's jobs that ended;
// - `chat:since`: the chat's messages, as saved.
//
// From the stretch the session goes on from (`moment.stretch.since`): what that turn recorded after the stretch began
// (`moment.stretch.sinceAt`), and every turn after it. A stretch's own is told by whether the moment is a stretch, never by the agent's
// key, which a one-off helper started under a session carries too: a session's first stretch, and a run that is no stretch, are given
// what changed from the open scene's first turn (with no scene open, the scope's turn alone). The newest turns are given whole within
// `briefing.sessionSinceTokens`, and each older one as a line with the call that reads it: nothing is cut unsaid.
//
// Each view only reads, and its text holds nothing that moves by itself (no clock time, no count of calls), so a view of nothing new
// reads the same at the next stretch and costs its session nothing. Each is laid out by its part in `.prompts/`; code decides what
// is new and lays its fields out, and writes no word around them. These are the omniscient side's: an agent that plays a character
// is given none of them.

import type { JsonObject, JsonValue, Log } from "rp-harness/contracts";
import type { AgentRef, AttachMoment, ChatMessage, ChatPort, Scope } from "../app/host-contracts";
import type { PromptPart, TemplatePart } from "../app/guidance";
import { isSinceView, SINCE_VIEWS } from "../cast/since";
import { newestWithin } from "../cast/zoom";
import { turnDue, type Say } from "../play/due";
import { playAnswers } from "../play/service";
import type { JobView } from "../shared/host-contracts";
import { letGo, PERSON_BY, STRETCH_MS, type ChangeRow, type Lane, type Store, type UserStore } from "../store";
import { aboutOf } from "../store/fold";
import { type StoryAt, storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import { RPE_GUIDANCE } from "../tree";
import { PARTS } from "../turn";
import { changeSaid } from "../turn/card-words";
import { jobsEndedBetween } from "../turn/jobs";

/** How large a view's whole part may be, and how the chat counts tokens, as the chat's levels set them. */
export interface SinceSizes {
  tokens(text: string): number;
  /** Tokens of the newest turns given whole (`briefing.sessionSinceTokens`); null: every turn whole. */
  most: number | null;
  /** The most things a turn's time brought due that are listed (`engine.maxDueItems`). */
  dueItems: number;
}

/** What the views read, from the areas that hold it. */
export interface SinceDeps {
  store: Store;
  /** The prompt parts in force at a scope. */
  parts(scope: Scope): { part(name: string): Promise<PromptPart | undefined> };
  sizes(scope: Scope): Promise<SinceSizes>;
  /** A turn's reply as saved, with when it went out (milliseconds); null before it has gone out, or for a turn RPE did not play. */
  reply(user: string, turn: string): Promise<{ text: string; at: number | null } | null> | { text: string; at: number | null } | null;
  /** The chat as the agents' `chat_read` reads it, hidden messages as the chat's setting lets them be read; null where RPE has no Lumiverse to read. */
  chat(): Pick<ChatPort, "read"> | null;
  log: Log;
}

/** One turn of the stretch read: its id, and the time after which what it recorded is new (null: all of it is). */
interface Span {
  turn: string;
  after: number | null;
}

/** What is new, along the chat's path at the scope's turn: the turns, oldest first, and from where they were counted. */
interface Window {
  at: StoryAt;
  turns: Span[];
  /** Counted from the stretch the session goes on from; otherwise from the open scene's first turn (`scene`), or the scope's turn alone (`now`). */
  from: "since" | "scene" | "now";
}

/**
 * The turns a view reads: from the stretch the session goes on from where the moment is a stretch that is not the session's first and
 * the line still holds its turn (a swipe or a delete leaves the rest), that turn's own counted from when the stretch began; else from the
 * first turn of the scene open at the scope's turn; with none open, the scope's turn alone.
 */
async function windowOf(store: Store, scope: Scope, moment: AttachMoment | undefined): Promise<Window> {
  const u = store.user(scope.user);
  const at = await storyAt(u, scope.chat, scope.turn ?? null);
  const { turns, order } = at;
  const span = (from: number, after: number | null = null): Span[] => turns.slice(from).map((turn, i) => ({ turn, after: i === 0 ? after : null }));
  const stretch = moment?.stretch;
  const since = stretch === undefined || stretch.first ? undefined : stretch.since;
  const base = since === undefined ? undefined : order.get(since);
  if (base !== undefined) return { at, turns: span(base, stretch?.sinceAt ?? null), from: "since" };
  if (turns.length === 0) return { at, turns: [], from: "now" };
  const scene = (await StoryRecord.read(store, scope.user, at)).current("scene");
  const opened = scene === null || scene.closedBy !== null ? undefined : order.get(scene.opened);
  return opened !== undefined ? { at, turns: span(opened), from: "scene" } : { at, turns: span(turns.length - 1), from: "now" };
}

/** A turn as each view's fields name it: its id, and the number of its reply on the chat's path (`open` while it has none). */
function turnFields(at: StoryAt, turn: string): JsonObject {
  const reply = at.replyOf(turn);
  return reply === null ? { turn, open: true } : { turn, message: reply };
}

/** One turn of a view: its fields given whole, and its line where it is not. */
interface Entry {
  whole: JsonObject;
  line: JsonObject;
}

/**
 * The view laid out: the newest turns whole, oldest first, as far as `most` holds (every one where it is null), and a line for each
 * turn before them, under fields that say from where what is new was counted; with no turn that holds anything, its part for nothing.
 * Holding one more turn whole never takes less room, so how many fit is found by halving (`newestWithin`); none may fit, and then every
 * turn is a line.
 */
function laid(r: Reading, entries: readonly Entry[]): string {
  const head = { [r.w.from]: true };
  if (entries.length === 0) return r.layout.render({ ...head, none: true }).text.trim();
  const fieldsAt = (k: number): JsonObject => {
    const older = entries.slice(0, entries.length - k).map((e) => e.line);
    const whole = entries.slice(entries.length - k).map((e) => e.whole);
    return { ...head, ...(older.length > 0 ? { older, ...(whole.length > 0 ? { earlier: true } : {}) } : {}), ...(whole.length > 0 ? { turns: whole } : {}) };
  };
  const held = newestWithin(entries.length, r.sizes.most, (k) => r.sizes.tokens(r.layout.render(fieldsAt(k)).text.trim()));
  return r.layout.render(fieldsAt(held)).text.trim();
}

/** Who made a change, where it was not the turn's own agents: a job, or the player himself. */
function madeBy(c: ChangeRow): JsonObject {
  if (c.by === PERSON_BY) return { player: true };
  return c.job !== null ? { job: c.job } : {};
}

/**
 * The changes of one lane that are new at each turn of the window, in the order they took effect: those placed before it (a job's that
 * ended, his own, which take effect as the turn begins), then the turn's own; at the window's first turn, only its own recorded after
 * the stretch began, since what was placed before it the stretch had in front of it.
 */
async function changesAlong(u: UserStore, w: Window, lane: Lane): Promise<Map<string, ChangeRow[]>> {
  const ids = w.turns.map((s) => s.turn);
  const [placed, own] = await Promise.all([u.placedAlong(ids), u.ownChanges(ids)]);
  return new Map(
    w.turns.map((s, i) => {
      const before = i === 0 ? [] : (placed.get(s.turn) ?? []);
      const mine = (own.get(s.turn) ?? []).filter((c) => s.after === null || c.created > s.after);
      return [s.turn, [...before, ...mine].filter((c) => c.lane === lane)];
    }),
  );
}

/** Every scope's view read of a chat: the store, the window and the sizes, once for each call. */
interface Reading {
  deps: SinceDeps;
  scope: Scope;
  w: Window;
  sizes: SinceSizes;
  layout: TemplatePart;
}

/** Bounded retries when concurrent writes move the chat's state while `world:since` yields or reads per-turn due listings. */
const WORLD_SINCE_RETRIES = 4;

/**
 * `world:since`: each turn's engine changes by the things they are about, by the names the world gives them at the scope's turn, each
 * said as the turn's card says it (its operation and value where no words are kept for it), one that did not take effect marked; and
 * what fell due in the time the turn's clock passed (`turnDue`, as the World page lists it), with the turn's changes that answer it. A
 * line for an older turn names the things it changed, which `world_query` reads as they stand.
 */
async function worldSince(deps: SinceDeps, scope: Scope, sizes: SinceSizes, layout: TemplatePart, moment: AttachMoment | undefined): Promise<{ w: Window; text: string }> {
  const answers = await playAnswers(RPE_GUIDANCE);
  const say: Say = (line, fields = {}) => answers.lines.get(line)?.render(answers.header, fields) ?? "";
  const { store } = deps;
  const u = store.user(scope.user);
  for (let attempt = 0; attempt < WORLD_SINCE_RETRIES; attempt++) {
    const key = await u.stateKey(scope.chat, scope.turn ?? null);
    const w = await windowOf(store, scope, moment);
    const along = await changesAlong(u, w, "engine");
    const folded = scope.turn === undefined ? await u.projectedHead(scope.chat) : await u.stateAt(scope.turn);
    const world = folded.state.world;
    const doc = store.env.worlds(world.revision);
    const view = u.viewIn(folded.state);
    const scopeRead = { key, w, along, world, doc, view };
    const entries: Entry[] = [];
    let stale = false;
    let stretchedAt = performance.now();
    for (const s of scopeRead.w.turns) {
      if (performance.now() - stretchedAt >= STRETCH_MS) {
        await letGo();
        stretchedAt = performance.now();
        if ((await u.stateKey(scope.chat, scope.turn ?? null)) !== scopeRead.key) {
          stale = true;
          break;
        }
      }
      const changes = scopeRead.along.get(s.turn) ?? [];
      // What fell due is the turn's whole span; at the window's first turn, only where what it recorded since the stretch moved the clock.
      const clocked = s.after === null || changes.some((c) => c.applied && c.op === "clock");
      const due = clocked ? await turnDue(store, scope.user, s.turn, sizes.dueItems, say) : null;
      if (clocked && (await u.stateKey(scope.chat, scope.turn ?? null)) !== scopeRead.key) {
        stale = true;
        break;
      }
      if (changes.length === 0 && (due === null || due.span === null)) continue;
      const things = new Map<string, JsonObject[]>();
      for (const c of changes) {
        const name = aboutOf(store.env, c.op, c.value).map((ref) => scopeRead.view.nameOf(ref) ?? ref).join(", ");
        const words = changeSaid(answers, store.env.registry, scopeRead.doc, scopeRead.world, c);
        const list = things.get(name) ?? [];
        list.push({ ...(words !== undefined ? { words } : { op: c.op, value: JSON.stringify(c.value) }), ...(c.applied ? {} : { refused: true }), ...madeBy(c) });
        things.set(name, list);
      }
      const head = turnFields(scopeRead.w.at, s.turn);
      const listed = [...things].map(([name, list]) => ({ ...(name !== "" ? { name } : {}), changes: list }));
      const fell = due === null || due.span === null ? {} : { span: due.span, ...(due.items.length > 0 ? { due: due.items.map((d) => ({ label: d.label, words: d.words, when: d.when, ...(d.changes.length > 0 ? { answered: d.changes.join("; ") } : {}) })) } : {}), ...(due.more !== 0 ? { due_more: due.more === null ? true : due.more } : {}) };
      const names = [...things.keys()].filter((name) => name !== "");
      entries.push({
        whole: { ...head, ...(listed.length > 0 ? { things: listed } : {}), ...fell },
        line: { ...head, count: changes.length, one: changes.length === 1, ...(names.length > 0 ? { names: names.join("; ") } : {}), ...(due !== null && due.span !== null ? { clock: true } : {}) },
      });
    }
    if (stale) continue;
    return { w: scopeRead.w, text: laid({ deps, scope, w: scopeRead.w, sizes, layout }, entries) };
  }
  throw new Error("The chat's state changed repeatedly while reading world:since.");
}

/** The fields of a story write: its part and item, whether it opened the item, closed or dropped it, and what else it set. */
function storyWrite(c: ChangeRow, opened: ReadonlySet<string>): JsonObject {
  const v = typeof c.value === "object" && c.value !== null && !Array.isArray(c.value) ? (c.value as JsonObject) : {};
  const mark = { ...(c.applied ? {} : { refused: true }), ...madeBy(c) };
  if (typeof v.entry === "string") return { overlay: true, entry: v.entry, ...(typeof v.note === "string" ? { note: v.note } : {}), ...(c.op.endsWith("unoverlay") ? { lifted: true } : {}), ...mark };
  const item = typeof v.item === "string" ? v.item : "";
  const set = typeof v.value === "object" && v.value !== null && !Array.isArray(v.value) ? { ...(v.value as JsonObject) } : {};
  const { close, drop, ...rest } = set;
  return {
    ...(typeof v.part === "string" ? { part: v.part } : {}),
    item,
    ...(opened.has(item) ? { new: true } : {}),
    ...(close === true ? { closed: true } : {}),
    ...(drop === true ? { dropped: true } : {}),
    ...(Object.keys(rest).length > 0 ? { value: JSON.stringify(rest) } : {}),
    ...(c.op.endsWith("restore") ? { restored: true } : {}),
    ...mark,
  };
}

/**
 * `story:since`: each turn's writes of the story record, in order: each item's part and id, whether the write opened it, closed it or
 * dropped it, and the fields it set; an overlay on a lore entry with its note. A line for an older turn counts its writes by part and
 * names the messages `story_query` reads them by.
 */
async function storySince(r: Reading): Promise<string> {
  const u = r.deps.store.user(r.scope.user);
  const along = await changesAlong(u, r.w, "story");
  const record = await StoryRecord.read(r.deps.store, r.scope.user, r.w.at);
  const entries: Entry[] = [];
  for (const s of r.w.turns) {
    const changes = along.get(s.turn) ?? [];
    if (changes.length === 0) continue;
    // An item opened by a write here: one the record holds as first written by this turn, and not by a write of it the stretch had seen.
    const opened = await openedIn(u, record, s);
    const writes = changes.map((c) => storyWrite(c, opened));
    const parts = [...new Set(writes.flatMap((w) => (typeof w.part === "string" ? [w.part] : [])))];
    const head = turnFields(r.w.at, s.turn);
    const from = r.w.at.startOf(s.turn);
    const reply = r.w.at.replyOf(s.turn);
    entries.push({
      whole: { ...head, writes },
      line: { ...head, count: writes.length, one: writes.length === 1, ...(parts.length > 0 ? { parts: parts.join(", ") } : {}), ...(from !== null && reply !== null ? { reads: true, from, to: reply } : {}) },
    });
  }
  return laid(r, entries);
}

/**
 * The story items a turn of the window opened since: those the record holds as first written by that turn, but, where the turn is
 * counted from when a stretch began, none it had written before then, which the stretch had in front of it.
 */
async function openedIn(u: UserStore, record: StoryRecord, s: Span): Promise<Set<string>> {
  const after = s.after;
  const seen = new Set<JsonValue | undefined>();
  if (after !== null) for (const c of await u.changes(s.turn)) if (c.lane === "story" && c.created <= after && typeof c.value === "object" && c.value !== null && !Array.isArray(c.value)) seen.add(c.value.item);
  return new Set([...record.items.values()].flatMap((item) => (item.opened === s.turn && !seen.has(item.id) ? [item.id] : [])));
}

/**
 * `turn:since`: each turn's reply as saved (at the window's first turn, only where it went out after the stretch began) and its result
 * as `turn:result` lays it (the beats it opened, then its changes in each lane, each in order, one not applied marked so), of what it
 * recorded since; and each job of the chat that ended in the turn's time, with its report. A line for an older turn names its reply's
 * message, which `chat_read` reads, and each job's id, which `job_read` reads.
 */
async function turnSince(r: Reading, result: PromptPart | undefined): Promise<string> {
  const { store } = r.deps;
  const u = store.user(r.scope.user);
  const record = await StoryRecord.read(store, r.scope.user, r.w.at);
  const turns = r.w.turns;
  const entries: Entry[] = [];
  for (const [i, s] of turns.entries()) {
    const row = await u.turn(s.turn);
    if (row === null) continue;
    const next = turns[i + 1] === undefined ? null : await u.turn(turns[i + 1]?.turn ?? "");
    const saved = await r.deps.reply(r.scope.user, s.turn);
    const reply = saved !== null && (s.after === null || saved.at === null || saved.at > s.after) ? saved.text : null;
    const own = (await u.changes(s.turn)).filter((c) => s.after === null || c.created > s.after);
    const opened = await openedIn(u, record, s);
    const beats = record.of("beat").flatMap((beat) => (opened.has(beat.id) && typeof beat.fields.text === "string" ? [{ text: beat.fields.text }] : []));
    const lane = (of: Lane) => own.filter((c) => c.lane === of).map((c) => ({ op: c.op, value: JSON.stringify(c.value), ...(c.applied ? {} : { refused: true }) }));
    const [engine, story] = [lane("engine"), lane("story")];
    const laidResult = result?.format === "template" && beats.length + engine.length + story.length > 0 ? result.render({ beats, engine, story }).text.trim() : "";
    const fromMs = Math.max(row.created, s.after ?? Number.MIN_SAFE_INTEGER);
    const toMs = next?.created ?? Number.MAX_SAFE_INTEGER;
    const endedRows = await store.db.all<{ value: string; ended: number }>(
      'SELECT value, ended FROM job WHERE "user" = $1 AND chat = $2 AND value IS NOT NULL AND ended >= $3 AND ended < $4 ORDER BY ended, id',
      [r.scope.user, r.scope.chat, fromMs, toMs],
    );
    const jobs = endedRows.map((er) => {
      const view = JSON.parse(er.value) as JobView;
      return { job: view.id, agent: view.agent, state: view.state, ...(view.plays !== undefined && view.plays !== "" ? { plays: view.plays } : {}), ...(view.report !== undefined && view.report.trim() !== "" ? { report: view.report.trim() } : {}) };
    });
    if (reply === null && laidResult === "" && jobs.length === 0) continue;
    const head = turnFields(r.w.at, s.turn);
    entries.push({
      whole: { ...head, ...(reply !== null ? { reply } : {}), ...(laidResult !== "" ? { result: laidResult } : {}), ...(jobs.length > 0 ? { jobs } : {}) },
      line: { ...head, ...(reply !== null ? { replied: true } : {}), changes: engine.length + story.length, ...(jobs.length > 0 ? { jobs: jobs.map((j) => j.job).join(", ") } : {}) },
    });
  }
  return laid(r, entries);
}

/** A message as `chat:since` lays it: its number, who wrote it, and its text as saved, a hidden one marked and one whose text is not read so. */
function messageFields(m: ChatMessage): JsonObject {
  return { n: m.index, name: m.name, ...(m.role === "user" ? { player: true } : {}), ...(m.text !== undefined ? { text: m.text } : { unread: true }), ...(m.hidden ? { hidden: true } : {}), ...(m.summarized ? { summarized: true } : {}) };
}

/**
 * `chat:since`: each turn's messages as saved, the player's and the reply's (at the window's first turn, only its reply, where it went
 * out after the stretch began), each with its number. A line for an older turn names the messages `chat_read` reads.
 */
async function chatSince(r: Reading, port: Pick<ChatPort, "read">): Promise<string> {
  const { at } = r.w;
  const ranges: { s: Span; from: number; to: number }[] = [];
  for (let i = 0; i < r.w.turns.length; i++) {
    const s = r.w.turns[i]!;
    const reply = at.replyOf(s.turn);
    if (i === 0 && r.w.from === "since") {
      // The stretch had the player's message before it; what is new of its own turn is the reply, where it went out after it began.
      const saved = await r.deps.reply(r.scope.user, s.turn);
      const after = reply !== null && (s.after === null || saved === null || saved.at === null || saved.at > s.after);
      if (after) ranges.push({ s, from: reply, to: reply });
      continue;
    }
    const from = at.startOf(s.turn);
    const to = reply ?? at.messages.length - 1;
    if (from !== null && to >= from) ranges.push({ s, from, to });
  }
  const first = ranges[0];
  const last = ranges.at(-1);
  const messages = first === undefined || last === undefined ? [] : await port.read(r.scope, { from: first.from, to: last.to + 1 });
  const entries: Entry[] = ranges.flatMap(({ s, from, to }) => {
    const these = messages.filter((m) => m.index >= from && m.index <= to);
    if (these.length === 0) return [];
    const head = turnFields(at, s.turn);
    return [{ whole: { ...head, messages: these.map(messageFields) }, line: { ...head, from, to, count: these.length, one: these.length === 1 } }];
  });
  return laid(r, entries);
}

/**
 * The text of a view of what changed that `ref` names, at the scope: null for a name that is none of these, for a run of no chat, for an
 * agent that plays a character (these are the omniscient side's), and where its part is off.
 */
export async function sinceView(deps: SinceDeps, scope: Scope, agent: AgentRef, ref: string, moment?: AttachMoment): Promise<string | null> {
  if (!isSinceView(ref) || agent.plays !== undefined) return null;
  const layout = await deps.parts(scope).part(SINCE_VIEWS[ref]);
  if (layout?.format !== "template") return null;
  const port = ref === "chat:since" ? deps.chat() : null;
  if (ref === "chat:since" && port === null) return null;
  const sizes = await deps.sizes(scope);
  let w: Window;
  let text: string | null;
  if (ref === "world:since") {
    ({ w, text } = await worldSince(deps, scope, sizes, layout, moment));
  } else if (ref === "story:since") {
    w = await windowOf(deps.store, scope, moment);
    text = await storySince({ deps, scope, w, sizes, layout });
  } else if (ref === "turn:since") {
    const result = await deps.parts(scope).part(PARTS.turnResult);
    w = await windowOf(deps.store, scope, moment);
    text = await turnSince({ deps, scope, w, sizes, layout }, result);
  } else {
    w = await windowOf(deps.store, scope, moment);
    text = port === null ? null : await chatSince({ deps, scope, w, sizes, layout }, port);
  }
  deps.log.debug?.("A head was given what changed since it last worked.", { view: ref, agent: agent.id, key: agent.key ?? null, from: w.from, turns: w.turns.length });
  return text;
}
