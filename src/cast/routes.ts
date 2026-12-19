// The Cast page's routes (plan §14, §7): who is in a chat's cast, and one character's whole record,
// each at the chat's newest turn or as it stood at one of its turns; an entry of a character's
// record struck from the page, or its strike taken back; a perception written for a turn that has
// a gap; and the owner's own edits of a character: its casting set or pinned (or the pin taken
// away), its base redrawn, a source bound, said again or taken away, and which of the world's
// people it is. Every route is a page's: it answers only for the user this RPE belongs to. What it
// shows is the record as stored, every entry with the turn that wrote it, who wrote it (an agent's
// definition, the player, or the migration) and whether it is struck, and every write of it on the
// path; beside it the base as it stands with the accepted growth laid over it, each bound source
// read live in Lumiverse and marked current, changed, unseen, gone or unread against the base, a
// principal's whereabouts and intention while it is away, and its game side by reference to the
// world's person it is. Each list is bounded by `cast.queryItems` and read further back with `part`
// and `skip`. This is the player's page, not an agent's view: nothing is cut by what a character
// knows, by its casting or by a budget.
//
// A strike is the player's own change, written by the cast's own writer on the chat's newest turn, the
// turn the next one follows, as the play panels record a tap there, and with what the cast's tools
// do when they strike: a struck perception strikes the knowledge it gave, and struck knowledge takes
// back each secret's holding that no other knowledge of that character still gives, recorded on the
// same turn. Taking a strike back stands the entry again, as the tools' `drop: false` does; a
// perception's stands the knowledge its strike struck with it, and knowledge standing again holds its
// secret again, as `cast_update` holds one. Knowledge struck apart from the perception stays struck, and
// a secret nothing standing gives stays let go: the answer says so. Every write of a page is the
// owner's own change, of no turn and placed after the newest reply, so it lands while a run goes on
// and in a branch with no turn of its own, and, except for private wording, the Author is told of it in the next briefing as his
// own edit; what the record keeps outside turns (a base document, a source, which person it is) is
// noted in the story lane by an `edit` entry. Each write tells the chat's pages to read again. The
// words of every refusal are lines of `.prompts/cast-answers.md`, as the chat has them.

import { createHash } from "node:crypto";
import type { JsonObject } from "rp-harness/contracts";
import { type FormProblem, route, RouteError, shape } from "../app";
import { gameSide } from "./game";
import { IFACE_DEFAULTS, type Writes, Reply } from "../iface/kit";
import { type Fields, type GuidanceFiles, textOf } from "../iface/texts";
import type { LedgerEvent } from "../shared/ledger";
import { calendarOf, formatClock, formatDay, placeOffset } from "../engine/calendar";
import { placeOfEntity } from "../engine/scope";
import { pgTextArray } from "../store/pg-sql";
import { clockRecorded, JoinedTurnError, type Store, type StoreState, type UserStore } from "../store";
import { IMPORTED_KIND } from "./carried";
import { fileName, importedFiles, importedText, isFiled } from "./imported";
import type { OnStage, StageRead } from "./facts";
import { CAST_DEFAULTS, CAST_START_DEFAULTS, type CastCall, type CastClock, castClock, castLines, type CastSettings, type CastStart, datedAt, nearIds, type NearSettings } from "./kit";
import { knownOf } from "./knowledge";
import { memoriesNow, takenIn, type Tier } from "./memory";
import { castAt } from "./path";
import { perceivedTurn, perceiveAsPlayer, struckWith } from "./perceive";
import {
  awayItemId,
  baseHistory,
  type BasePart,
  BASE_PARTS,
  baseOf,
  bindingsOf,
  bindSource,
  type Casting,
  castingInForce,
  castingItemId,
  type CastItem,
  CastRecord,
  type CastRow,
  type CastWriter,
  type Character,
  charactersOf,
  characterTarget,
  chatLine,
  findCharacter,
  nameKey,
  pinCasting,
  type RowPart,
  setPerson,
  sourceKey,
  type SourceKind,
  unbindSource,
  writeBase,
  writeCast,
} from "./record";
import { forgetsOf, holdingChanges, personNamed, secretsHeldAgain, secretsLetGo, worldAt } from "./secrets";
import { isRecord } from "../shared/json";
import { castFields } from "../shared/cast-projection";
import { mindsShown } from "./views";
import {
  type CastCharacter,
  type CastRewordAsk,
  rewordBody,
  rewordReply,
  type CastCounts,
  type CastEdited,
  type CastCarriedKnowledgeShown,
  type CastEntryShown,
  type CastHeld,
  type CastKind,
  type CastList,
  type CastMemberShown,
  type CastPersonAsk,
  type CastPerceptionAsk,
  type CastPerceptionWritten,
  type CastSourceAsk,
  type CastSourceShown,
  type CastStrike,
  type CastStruck,
  type CastWriteShown,
  type CastBaseAsk,
  castEditedReply,
  castReply,
  castStrikeBody,
  castStrikeReply,
  type CastingAsk,
  castingBody,
  characterListName,
  type CharacterList,
  characterReply,
  baseBody,
  personBody,
  type PerceptionRecord,
  perceptionBody,
  perceptionRecordReply,
  perceptionWrittenReply,
  sourceBody,
  type StagePersonShown,
  type StageTurnShown,
} from "./shapes";
import { freshnessOf, type SourceNow, type SourceReader, sourcesNow } from "./sources";
import { perceptionTokens, takeInBatches } from "./take-in";
import { CAST_LANE, type Unread } from "./update";
import { type JobsAt, jobsAt, type JobsOf, playedByIn, recordWaits, turnsSince, waitsUnasked } from "./waiting";
import { playerOf, sessionOf } from "./ensemble";

export const CAST_PATH = "/api/v1/chats/:chat/cast";
export const CHARACTER_PATH = "/api/v1/chats/:chat/cast/:character";
export const CHARACTER_REWORD_PATH = "/api/v1/chats/:chat/cast/:character/reword";
export const CHARACTER_STRIKE_PATH = "/api/v1/chats/:chat/cast/:character/strike";
export const CHARACTER_CASTING_PATH = "/api/v1/chats/:chat/cast/:character/casting";
export const CHARACTER_BASE_PATH = "/api/v1/chats/:chat/cast/:character/base";
export const CHARACTER_SOURCES_PATH = "/api/v1/chats/:chat/cast/:character/sources";
export const CHARACTER_PERSON_PATH = "/api/v1/chats/:chat/cast/:character/person";
export const PERCEPTIONS_PATH = "/api/v1/chats/:chat/perceptions";
export const CHARACTER_PERCEPTIONS_PATH = "/api/v1/chats/:chat/cast/:character/perceptions";

/** Who a change from the page is by, and where it came from: the player, as the store's sources name them and the play panels record their taps. */
export const PLAYER = "player";

type EditOrigin = { surface: "cast" } | { surface: "assistant"; session: string; callId: string };

export interface CastRoutesDeps {
  /** Attach a receipt to the actual change inside the write. No request fields select this operation. */
  onReword?(db: Edit["db"], change: { user: string; chat: string; character: string; item: string; part: "mind" | "memory"; rev: string; change: number; origin: EditOrigin }): void;
  /** RPE's store: its database holds the cast. */
  store: Store;
  /** The application's write queue: every write goes through it. */
  writes: Writes;
  /** The guidance files in force for the chat: the page's words are lines of `.prompts/cast-answers.md`. */
  files(user: string, chat: string): GuidanceFiles;
  /** The cast's settings for the chat, over `CAST_DEFAULTS`: what memories' tiers and fading are worked out by. */
  settings(user: string, chat: string): Promise<Partial<CastSettings>>;
  /** Who was on stage in each of some turns and how that was read: the turn lane's one reading of a stage (R-56). */
  onStage: OnStage;
  /** A character's sources as Lumiverse holds them now: marks each source on the page, and refuses to bind one Lumiverse does not hold. */
  sources: SourceReader;
  /** Tells everyone following the chat that its record changed, after each write of a page, so that the pages read it again. */
  changed(chat: string): void;
  /** Milliseconds since 1970, for the time of a strike's rows; `Date.now` when absent. */
  now?: () => number;
  /** A text's tokens as the chat counts them, for how large what waits for a character's agent is; without it the pages show no size. */
  tokens?(user: string, chat: string): Promise<(text: string) => number>;
  /** The sizes of a character's start as the chat sets them: what a mind is judged grown by (`cast.mindTokens`); the shipped sizes where absent. */
  start?(user: string, chat: string): Promise<Partial<CastStart>>;
  /** The chat's jobs, as the cast's facts read them (`JobsOf`): what a job of a character's own agent has in hand is not shown as waiting. */
  jobs: JobsOf;
  /** How an answer about a name that is not there offers the nearest (`engine.nearMatches`, `engine.nearDistance`), as the chat sets it; the shipped values where absent. */
  near?(user: string, chat: string): Promise<NearSettings>;
}

/** Why a page's request is not done: its status, and the line of the cast's answers that says so. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    readonly line: string,
    readonly fields: Fields = {},
  ) {
    super(line);
  }
}

/** Runs a page's request; a refusal is answered in the cast's words as the chat has them, none when the user deleted the line. */
export async function inWords<T>(deps: CastRoutesDeps, user: string, chat: string, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const lines = await castLines(deps.files(user, chat));
    throw new RouteError(error.status, lines.line(error.line, error.fields) ?? "");
  }
}

/** The form's refusal of a page's query or body, in the cast's words as the chat has them: a field it could not read by `unreadable`, one it does not take by `page_not_taken`. */
export function formWords(deps: CastRoutesDeps) {
  return async (problem: FormProblem, { user, params }: { user: string; params: { readonly chat: string } }): Promise<string> => {
    const fields: Fields = { field: problem.field, ...(problem.value !== undefined ? { value: JSON.stringify(problem.value) } : {}), ...(problem.choices.length > 0 ? { choices: textOf(problem.choices) } : {}) };
    return (await castLines(deps.files(user, params.chat))).line(problem.kind === "not_taken" ? "page_not_taken" : "unreadable", fields) ?? "";
  };
}

/** What a page reads: the chats whose characters the chat knows, the rows on the path read, story time there, and which turns a migration's import wrote. */
export interface Reading {
  store: Store;
  user: string;
  s: UserStore;
  chats: string[];
  state?: StoreState;
  record: CastRecord;
  characters: Character[];
  clock: CastClock | null;
  imported(turn: string): boolean;
}

/** The desk uses the projected clock and POV location from this same reading. */
function deskClock(store: Store, state: StoreState): CastClock | null {
  const doc = store.env.worlds(state.world.revision);
  if (!doc) return null;
  const world = store.env.registry.context(doc, state.world).world;
  const calendar = calendarOf(world);
  const place = placeOfEntity(state.world, world.pov);
  const time = (format: typeof formatClock) => (at: number) =>
    clockRecorded(state) ? format(calendar, at, placeOffset(world, at, place)) : null;
  return { now: state.world.clock, text: time(formatClock), day: time(formatDay) };
}

/** The cast at `turn` of the chat (null: its newest); a chat the user's store does not hold reads as an untouched one. */
export async function readingAt(store: Store, user: string, chat: string, turn: string | null, state?: StoreState, path?: ReturnType<typeof castAt> extends Promise<infer T> ? T : never): Promise<Reading> {
  const s = store.user(user);
  if (turn === null && !state) state = (await s.projectedHead(chat)).state;
  const [resolvedPath, chats] = await Promise.all([path ?? castAt(s, chat, turn), chatLine(s, chat)]);
  const [rows, characters] = await Promise.all([
    store.db.all<{ id: string }>(`SELECT id FROM turn WHERE "user" = $1 AND imported = 1 AND id = ANY(${pgTextArray("$2")})`,
      [user, JSON.stringify([...resolvedPath.turns])]),
    charactersOf(store.db, user, chats),
  ]);
  const known = new Set(rows.map(row => row.id));
  return {
    store, user, s, chats, characters,
    ...(state && { state }),
    record: await CastRecord.read(store, user, resolvedPath, null, state, characters),
    clock: state ? deskClock(store, state) : await castClock(store, user, chat, turn),
    imported(t) {
      return known.has(t);
    },
  };
}

/** The user's store, holding the chat the path names: for a change of it, whose route took the chat on first. */
export async function chatHeld(store: Store, user: string, chat: string): Promise<UserStore> {
  const s = store.user(user);
  if ((await s.chat(chat)) === null) throw new Refused(404, "no_chat", { id: chat });
  return s;
}

/**
 * The turn the query names, one of the chat's (none named: the chat's newest); a chat the user's store does not hold has none. A turn
 * that was joined to another (a continue's held turn) is answered as a fact naming the turn it joined, for the server to answer in its one place.
 */
async function asked(store: Store, user: string, chat: string, turn: string | undefined): Promise<string | null> {
  const s = store.user(user);
  if (turn === undefined) return null;
  const row = await s.turn(turn);
  if (row?.chat !== chat) throw new Refused(404, "no_turn", { id: turn });
  if (row.joined !== null) throw new JoinedTurnError(turn, row.joined);
  return turn;
}

/** A strike as read from the page: the entry, whether it is struck or its strike taken back, and why, where the player said. */
interface StrikeAsked {
  id: string;
  struck: boolean;
  why: string | null;
}

/** Knowledge a perception's strike taken back leaves struck, struck apart from it: its id and words, the perception, and the secret it gave that nothing standing gives. */
interface LeftStruck {
  id: string;
  from: string;
  text?: string;
  secret?: string;
}

/**
 * What a strike recorded: the entry written to, whether anything was, the knowledge struck (or stood again) with it, the secrets let go
 * (or held again), the knowledge left struck, and what could not be done.
 */
interface StrikeDone {
  item: string;
  changed: boolean;
  also: string[];
  letGo: string[];
  held: string[];
  left: LeftStruck[];
  unread: Unread[];
}

/** Cast page and Assistant edits share this selection; pass the resolved id across any subsequent await. */
export async function editTarget(r: Reading, who: string): Promise<Character> {
  const found = characterTarget(await charactersOf(r.store.db, r.user, r.chats), who);
  if (found === "ambiguous_character") throw new Refused(409, found, { who });
  if (found === null || found === "no_character") throw new Refused(404, "no_character", { who });
  return found;
}

/** A strike as the page sends it, in the form the cast takes it in: the entry without the space around it, and why only where there is some. */
function strikeOf(body: CastStrike): StrikeAsked {
  return { id: body.id.trim(), struck: body.struck, why: typeof body.why === "string" && body.why.trim() !== "" ? body.why.trim() : null };
}

/**
 * Writes a strike, or takes one back, as the player's own change (the store's own changes: of no turn, placed after the newest reply),
 * inside one queued write that reads the record it changes. It lands while a turn of the chat runs, and in a branch with no turn of its
 * own, as every edit of his does; the next briefing tells the Author of it.
 */
function struck(deps: CastRoutesDeps, user: string, chat: string, said: string, ask: StrikeAsked, confidence: number, near: NearSettings): Promise<StrikeDone> {
  return deps.writes.run(async (db) => {
    const r = await readingAt(deps.store, user, chat, null);
    const character = await editTarget(r, said);
    const item = r.record.items.get(ask.id);
    // A casting is set, never struck: striking it would change nothing that is read.
    if (item === undefined || item.character !== character.id || item.part === "casting") throw new Refused(404, "page_no_entry", { who: character.name, id: ask.id });
    if (item.dropped === ask.struck) return { item: item.id, changed: false, also: [], letGo: [], held: [], left: [], unread: [] };
    // His own change, of no turn: placed after the newest reply, so it lands whatever runs, and in a branch with no turn of its own.
    const writer: CastWriter = { user, turn: null, chat, by: PLAYER, agent: null, job: null, at: r.clock?.now ?? null, now: (deps.now ?? Date.now)(), source: PLAYER };
    const value: JsonObject = ask.struck ? { drop: true, ...(ask.why !== null ? { why: ask.why } : {}) } : { drop: false };
    // As `perceive` strikes a perception: the knowledge it gave goes with it. Taken back, what went with it stands again with it,
    // and knowledge struck apart from it stays struck.
    const gave = item.part === "perception" ? r.record.of(character.id, "knowledge", true).filter((k) => k.fields.from === item.id) : [];
    const back = ask.struck ? null : struckWith(item, gave);
    const also = back === null ? gave.filter((k) => !k.dropped) : back.with;
    await writeCast(
      deps.store,
      writer,
      [item, ...also].map((i) => ({ character: character.id, part: i.part, item: i.id, value })),
    );
    const unread: Unread[] = [];
    const knowledge = item.part === "knowledge" ? [item] : also;
    const ctx = knowledge.length > 0 ? await worldAt(deps.store, user, null, null, chat) : null;
    const record = async (events: readonly LedgerEvent[]): Promise<void> => {
      if (events.length > 0) await r.s.record(await r.s.writeTarget({ chat }), holdingChanges(events, CAST_LANE, PLAYER, null).map((c) => ({ ...c, source: PLAYER })));
    };
    if (back === null) {
      // As `cast_update` and `perceive` strike knowledge: each secret it gave is let go, unless other knowledge of theirs still gives it.
      const forgets = forgetsOf(ctx, 1, item.part, character, secretsLetGo(r.record, character.id, knowledge), unread);
      await record(forgets.flatMap((f) => f.events));
      return { item: item.id, changed: true, also: also.map((k) => k.id), letGo: forgets.flatMap((f) => (f.events.length > 0 ? [f.fact] : [])), held: [], left: [], unread };
    }
    // As `cast_update` holds knowledge of a secret: each secret the knowledge standing again gives is held again, once.
    const secretOf = (k: CastItem): string | null => (typeof k.fields.secret === "string" ? k.fields.secret : null);
    const asked = new Set<string>();
    const holds: { fact: string; events: LedgerEvent[] }[] = [];
    for (const k of knowledge) {
      const fact = secretOf(k);
      if (fact === null || asked.has(fact)) continue;
      asked.add(fact);
      holds.push(...secretsHeldAgain(ctx, { n: 1, op: item.part, field: "secret" }, character, k.fields.told_by, await r.s.turn(k.opened), [fact], confidence, unread, near));
    }
    await record(holds.flatMap((h) => h.events));
    // What stays struck is said, with the secret it gave where no knowledge standing now gives that.
    const given = new Set([...r.record.of(character.id, "knowledge"), ...knowledge].flatMap((k) => secretOf(k) ?? []));
    const left = back.apart.map((k): LeftStruck => {
      const secret = secretOf(k);
      return { id: k.id, from: item.id, ...(typeof k.fields.text === "string" ? { text: k.fields.text } : {}), ...(secret !== null && !given.has(secret) ? { secret } : {}) };
    });
    return { item: item.id, changed: true, also: also.map((k) => k.id), letGo: [], held: holds.flatMap((h) => (h.events.length > 0 ? [h.fact] : [])), left, unread };
  }, "striking an entry of the cast from a page");
}

/** Each kind of entry by the part it is kept as; a mind entry of the carried files' kind is a file. */
function kindOf(item: CastItem): CastKind | null {
  switch (item.part) {
    case "casting":
    case "away":
    case "edit":
    case "dream":
    case "note":
      return null;
    case "mind":
      return item.fields.kind === IMPORTED_KIND ? "files" : "mind";
    case "memory":
      return "memories";
    case "relationship":
      return "relationships";
    case "perception":
      return "perceptions";
    default:
      return item.part;
  }
}

function emptyCounts(): CastCounts {
  const held = (): CastHeld => ({ held: 0, struck: 0 });
  return { growth: held(), mind: held(), memories: held(), relationships: held(), knowledge: held(), history: held(), perceptions: held(), files: { ...held(), filed: 0 } };
}

/** What sizes what waits: the chat's count of tokens, the size of a batch (`cast.takeInTokens`) and of a mind handed whole (`cast.mindTokens`); null where no count is given. */
type Sized = { tokens(text: string): number; most: number; mindTokens: number | null } | null;

/** What sizes what waits in a chat, read once for a request. */
async function sizedBy(deps: CastRoutesDeps, user: string, chat: string): Promise<Sized> {
  if (deps.tokens === undefined) return null;
  const [tokens, settings, start] = await Promise.all([deps.tokens(user, chat), deps.settings(user, chat), deps.start?.(user, chat)]);
  return { tokens, most: settings.takeInTokens ?? CAST_DEFAULTS.takeInTokens, mindTokens: start?.mindTokens === undefined ? CAST_START_DEFAULTS.mindTokens : start.mindTokens };
}

/**
 * What the chat's jobs, read once for the request, say of each character at the reading (`jobsAt`): what a job going on was given is in
 * its hands, as the cast's facts read it, and is not counted as waiting for another; and when its record was last put in order.
 */
async function jobsAtReading(deps: CastRoutesDeps, r: Reading): Promise<JobsAt> {
  const { turn, chat } = r.record.at;
  const began = turn === null ? Number.POSITIVE_INFINITY : ((await r.s.turn(turn))?.created ?? Number.POSITIVE_INFINITY);
  return jobsAt(await deps.jobs({ user: r.user, chat }, 0), r.record.at, began, await playedByIn(r.store.db, r.user, r.chats));
}

/** Each character on the reading as the cast lists it, in the order given, with what waits for its own agent (`waiting.ts`; what a job of it has in hand, by `inHand`, left out) and, by `size`, how large that is and how many batches its agent would take it in as. */
async function membersOf(r: Reading, characters: readonly Character[], size: Sized, jobs: JobsAt): Promise<CastMemberShown[]> {
  const counts = new Map<string, CastCounts>();
  const from = new Map<string, { carried: boolean; played: boolean }>();
  for (const item of r.record.items.values()) {
    const seen = from.get(item.character) ?? { carried: false, played: false };
    for (const row of item.rows) {
      if (r.imported(row.turn)) seen.carried = true;
      else seen.played = true;
    }
    from.set(item.character, seen);
    const kind = kindOf(item);
    if (kind === null) continue;
    const mine = counts.get(item.character) ?? emptyCounts();
    counts.set(item.character, mine);
    if (item.dropped) mine[kind].struck++;
    else mine[kind].held++;
    if (kind === "files" && !item.dropped && isFiled(item)) mine.files.filed++;
  }
  const { at } = r.record;
  const played = await r.s.playedOf(at.turns);
  const all = r.characters;
  const waiting = new Map(recordWaits(r.record, characters, played, jobs, size === null ? null : { tokens: size.tokens, mindTokens: size.mindTokens, clock: r.clock }).map((w) => [w.character.id, w]));
  return characters.map((c) => {
    const casting = castingInForce(r.record, c);
    const w = waiting.get(c.id);
    const oldest = w?.untaken[0];
    const dreamt = w?.dreamt ?? null;
    const player = playerOf(r.record, all, c);
    const session = player !== null;
    const batches = size === null || w === undefined ? null : takeInBatches(w.untaken.map((u) => ({ item: u.item, tokens: perceptionTokens(r, u.item, size.tokens) })), size.most);
    return {
      id: c.id,
      name: c.name,
      chat: c.chat,
      person: c.person,
      ...(casting === null && r.record.items.get(castingItemId(c.id))?.fields.parked === true ? { obsoleteParked: true } : {}),
      casting: casting === null ? null : { as: casting.as, pinned: casting.pinned, line: casting.line, ...(casting.group !== null ? { group: casting.group } : {}), ...(casting.parked ? { parked: true } : {}) },
      from: from.get(c.id) ?? { carried: false, played: false },
      counts: counts.get(c.id) ?? emptyCounts(),
      waits: {
        perceptions: w?.untaken.length ?? 0,
        ...(batches === null ? {} : { tokens: batches.reduce((n, batch) => n + batch.tokens, 0), batches: batches.length }),
        since: oldest === undefined || !at.order.has(oldest.turn) ? null : at.replyOf(oldest.turn),
        turns: oldest === undefined ? 0 : turnsSince(at, played, oldest.index),
        dreamt: dreamt === null ? null : { message: at.order.has(dreamt.turn) ? at.replyOf(dreamt.turn) : null, date: datedAt(r.clock, dreamt.at).date ?? null },
        files: w?.files ?? [],
        mind: w?.mind ?? { count: 0, whole: true, grown: false },
        played: session,
        own: player !== null && "character" in player,
        inOrder: session && w !== undefined && waitsUnasked(w),
      },
    };
  });
}

function writeShown(r: Reading, row: CastRow): CastWriteShown {
  return { turn: row.turn === "" ? null : row.turn, message: r.record.at.replyOf(row.turn), imported: r.imported(row.turn), by: row.by, wrote: castFields(row.part, row.value) };
}

function wordingRev(r: Reading, item: CastItem): string | undefined {
  if (r.record.at.turn !== null || item.dropped || typeof item.fields.text !== "string") return;
  if (item.part !== "memory" && (item.part !== "mind" || item.fields.kind === IMPORTED_KIND)) return;
  // The item's own sequence detects a later return to the same words. A sibling write has no bearing on it.
  const history = item.rows.map(({ s, change, ...row }) => row);
  return createHash("sha256").update(JSON.stringify([r.user, r.record.at.chat, item.character, item.part, item.id, item.fields, history])).digest("hex");
}

export function entryShown(r: Reading, item: CastItem): CastEntryShown {
  const rev = wordingRev(r, item);
  return {
    ...(rev === undefined ? {} : { rev }),
    id: item.id,
    part: item.part as CastEntryShown["part"],
    fields: castFields(item.part, item.fields),
    date: item.at !== null && r.clock !== null ? r.clock.text(item.at) : null,
    turn: item.opened === "" ? null : item.opened,
    message: r.record.at.replyOf(item.opened),
    imported: r.imported(item.opened),
    by: item.rows[0]?.by ?? null,
    struck: item.dropped,
    writes: item.rows.map((row) => writeShown(r, row)),
  };
}

/** What a page asks of the lists: the one it reads further back (none: every list), how many of its newest to pass over, and how many a list gives. */
interface ListAsk {
  part: CharacterList | null;
  skip: number;
  size: number;
}

/** The newest `size` of a list after passing over its newest `skip`, each shown as `show` has it, with what was left out on either side. */
function bounded<T, S>(all: readonly T[], size: number, skip: number, show: (item: T) => S): { items: S[]; total: number; before: number; after: number } {
  const end = Math.max(0, all.length - skip);
  const start = Math.max(0, end - size);
  return { items: all.slice(start, end).map(show), total: all.length, before: start, after: all.length - end };
}

/** Each source bound to a character as Lumiverse holds it now, against the base; one Lumiverse cannot be asked about is unread. */
async function sourcesShown(deps: CastRoutesDeps, r: Reading, character: Character): Promise<CastSourceShown[]> {
  const { db } = r.store;
  const scope = { user: r.user, chat: r.record.at.chat };
  const bindings = await bindingsOf(db, r.user, character.id);
  const asked = new Map<string, SourceNow | null | "unread">();
  await Promise.all(
    bindings.map(async (b) => {
      try {
        asked.set(sourceKey(b.kind, b.ref), await deps.sources(scope, { kind: b.kind, ref: b.ref }));
      } catch {
        asked.set(sourceKey(b.kind, b.ref), "unread");
      }
    }),
  );
  const states = await sourcesNow(
    async (_scope, src) => {
      const found = asked.get(sourceKey(src.kind, src.ref));
      return found === undefined || found === "unread" ? null : found;
    },
    scope,
    bindings,
    (await baseOf(db, r.user, character.id, scope.chat)).values(),
  );
  return states.map((s): CastSourceShown => ({ kind: s.kind, ref: s.ref, defines: s.defines, created: s.created, title: s.title, state: asked.get(sourceKey(s.kind, s.ref)) === "unread" ? "unread" : freshnessOf(s) }));
}

/** Everything on one character's record at the reading. */
async function characterShown(deps: CastRoutesDeps, r: Reading, character: Character, settings: CastSettings, ask: ListAsk): Promise<Omit<CastCharacter, "chat" | "turn">> {
  const { db } = r.store;
  const chat = r.record.at.chat;
  const all = (part: RowPart): CastItem[] => r.record.of(character.id, part, true);
  const list = <S>(name: CharacterList, items: readonly CastItem[], show: (item: CastItem) => S) => bounded(items, ask.size, ask.part === null || ask.part === name ? ask.skip : 0, show);
  const standing = new Map(memoriesNow(r.record, character.id, r.clock?.now ?? null, settings).map((m) => [m.item.id, m]));
  const versions = await baseHistory(db, r.user, character.id, chat);
  const newest = new Map(versions.map((v) => [v.part, v.version]));
  const game = await gameSide(r.store, r.user, chat, r.record.at.turn, character, r.state);
  const [member] = await membersOf(r, [character], await sizedBy(deps, r.user, chat), await jobsAtReading(deps, r));
  const base = [...(await baseOf(db, r.user, character.id, chat)).values()].sort((a, b) => BASE_PARTS.indexOf(a.part) - BASE_PARTS.indexOf(b.part));
  const away = r.record.items.get(awayItemId(character.id));
  // The older minds pack's notes of a character are one of its carried files, shown with the names and dates the world gives them at the reading's point.
  const carried = all("mind").filter((i) => i.fields.kind === IMPORTED_KIND);
  const ctx = carried.some((i) => isRecord(i.fields.minds)) ? await worldAt(r.store, r.user, r.record.at.turn, null, chat, r.state) : null;
  const carriedKnowledge = await carriedShown(r, character);
  const fileTexts = new Map<string, string | null>();
  for (const i of carried) fileTexts.set(i.id, await importedText(r.store.db, r.user, i));
  return {
    listed: ask.size,
    character: member as CastMemberShown,
    sources: await sourcesShown(deps, r, character),
    base: versions.map((v) => ({ part: v.part, version: v.version, text: v.text, standing: newest.get(v.part) === v.version, turn: v.turn, by: v.by, created: v.created })),
    // The base as it stands, with the growth the Author accepted laid over it, as every view of the base gives it.
    now: {
      parts: base.map((v) => ({ part: v.part, version: v.version, text: v.text })),
      growth: r.record
        .of(character.id, "growth")
        .filter((g) => g.fields.proposed !== true)
        .map((g) => ({ id: g.id, text: typeof g.fields.text === "string" ? g.fields.text : "", cause: typeof g.fields.cause === "string" ? g.fields.cause : null, date: g.at !== null && r.clock !== null ? r.clock.text(g.at) : null })),
    },
    castings: (r.record.items.get(castingItemId(character.id))?.rows ?? []).map((row) => writeShown(r, row)),
    away: away === undefined || away.dropped ? null : entryShown(r, away),
    game,
    growth: list("growth", all("growth"), (i) => entryShown(r, i)),
    mind: list(
      "mind",
      all("mind").filter((i) => i.fields.kind !== IMPORTED_KIND),
      (i) => entryShown(r, i),
    ),
    memories: list("memories", all("memory"), (i) => {
      const now = standing.get(i.id);
      return { ...entryShown(r, i), tier: now?.tier ?? null, strength: now?.strength ?? null, faint: now?.faint ?? false };
    }),
    relationships: list("relationships", all("relationship"), (i) => entryShown(r, i)),
    // Its entries as the record keeps them, then, after the page of them that ends the list (`after` 0), what an earlier build holds that
    // it knows and filing its notes carries into entries (`knownOf`).
    knowledge: knowledgeShown(list("knowledge", all("knowledge"), (i) => entryShown(r, i)), () => carriedKnowledge),
    history: list("history", all("history"), (i) => entryShown(r, i)),
    perceptions: list("perceptions", all("perception"), (i) => {
      const of = perceivedTurn(i);
      return { ...entryShown(r, i), of: { turn: of, message: r.record.at.replyOf(of) } };
    }),
    notes: list("notes", all("note"), (i) => entryShown(r, i)),
    files: list(
      "files",
      carried,
      (i) => ({ ...entryShown(r, i), ...(isRecord(i.fields.minds) ? { fields: { ...i.fields, minds: mindsShown(i.fields.minds as JsonObject, ctx, r.clock) } } : {}), file: fileName(i), text: fileTexts.get(i.id) ?? null, filed: isFiled(i) }),
    ),
  };
}

/** A page of a character's knowledge entries, with the carried statements after them on the page that ends the list, and on no other. */
function knowledgeShown<P extends { after: number }>(page: P, carried: () => CastCarriedKnowledgeShown[]): P & { carried: CastCarriedKnowledgeShown[] } {
  return { ...page, carried: page.after === 0 ? carried() : [] };
}

/** What an earlier build holds that a character knows and that has no entry yet, as the one reading of knowledge gives it (`knownOf`): each statement's fields and the story time it was learned. */
async function carriedShown(r: Reading, character: Character): Promise<CastCarriedKnowledgeShown[]> {
  const ctx = await worldAt(r.store, r.user, r.record.at.turn, null, r.record.at.chat);
  return knownOf(r, ctx, character, { words: [], fact: null }, { struck: false, secrets: false }).flatMap((known) => {
    if (known.carried !== true) return [];
    const { carried: _carried, date, ...fields } = known;
    return [{ carried: true, fields, date: typeof date === "string" ? date : null }];
  });
}

/** What the owner's edit of a character works on: the database inside the queued write, the record as it stood, the character, and who writes. */
export interface Edit {
  db: Parameters<Parameters<Writes["run"]>[0]>[0];
  r: Reading;
  character: Character;
  writer: CastWriter;
  now: number;
}

/** What an edit did: whether anything changed, and what it could not do or left as it was, in the cast's lines. */
export interface Edited {
  changed: boolean;
  notes?: Unread[];
}

/**
 * The owner's own edit of a character, found in the chat's cast and made inside one queued write that reads the record it changes: his own
 * change of no turn, placed after the newest reply, so it lands while a run goes on and in a branch with no turn of its own, and the next
 * briefing tells the Author of it. The pages are told to read again when anything changed. The answer is the character as the cast lists it then.
 */
export async function edited(deps: CastRoutesDeps, user: string, chat: string, said: string, tool: string, make: (edit: Edit) => Promise<Edited> | Edited): Promise<CastEdited> {
  await chatHeld(deps.store, user, chat);
  const done = await deps.writes.run(async (db) => {
    const r = await readingAt(deps.store, user, chat, null);
    const character = await editTarget(r, said);
    const now = (deps.now ?? Date.now)();
    const writer: CastWriter = { user, turn: null, chat, by: PLAYER, agent: null, job: null, at: r.clock?.now ?? null, now, source: PLAYER };
    return { id: character.id, ...(await make({ db, r, character, writer, now })) };
  }, tool);
  if (done.changed) deps.changed(chat);
  const r = await readingAt(deps.store, user, chat, null);
  const character = (await charactersOf(deps.store.db, user, r.chats)).find((c) => c.id === done.id) as Character;
  const lines = await castLines(deps.files(user, chat));
  return { changed: done.changed, character: (await membersOf(r, [character], await sizedBy(deps, user, chat), await jobsAtReading(deps, r)))[0] as CastMemberShown, notes: (done.notes ?? []).flatMap((u) => lines.line(u.line, u.fields) ?? []) };
}

/** The revision of each source bound to a character as Lumiverse holds it now, for the base the owner redraws to say what it was drawn against; one Lumiverse cannot be asked about, or holds none, is left out. */
async function seenNow(deps: CastRoutesDeps, user: string, chat: string, character: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const b of await bindingsOf(deps.store.db, user, character)) {
    try {
      const now = await deps.sources({ user, chat }, { kind: b.kind, ref: b.ref });
      if (now !== null) out[sourceKey(b.kind, b.ref)] = now.revision;
    } catch {
      // Lumiverse cannot be asked now: the base is not marked as drawn against it.
    }
  }
  return out;
}

/**
 * What the Cast page does, as functions, for the parts of RPE that read and edit the cast as the page does (the Assistant's tools): each
 * does what its route did, in the cast's own words of refusal, and the routes call them.
 */
export function castOps(deps: CastRoutesDeps) {
  return {
    /** Every character a chat knows, with what each holds on the path read: at the chat's newest turn, or as it stood at one of its turns. */
    list: (user: string, chat: string, turn: string | undefined) =>
      inWords(deps, user, chat, async (): Promise<CastList> => {
        const at = await asked(deps.store, user, chat, turn);
        if (at === null) await deps.store.projections.ensureReady(user, chat);
        const r = await readingAt(deps.store, user, chat, at,
          at === null ? await deps.store.projections.state(user, chat) : undefined);
        const [size, jobs] = await Promise.all([sizedBy(deps, user, chat), jobsAtReading(deps, r)]);
        return { chat, turn: at, characters: await membersOf(r, r.characters, size, jobs) };
      }),
    /** Everything on one character's record, by kind; each list bounded by cast.queryItems, read further back with `part` and `skip`. */
    character: (user: string, chat: string, who: string, ask: { turn?: string | undefined; part?: CharacterList | undefined; skip?: number | undefined }) =>
      inWords(deps, user, chat, async (): Promise<CastCharacter> => {
        const turn = await asked(deps.store, user, chat, ask.turn);
        const settings: CastSettings = { ...CAST_DEFAULTS, ...(await deps.settings(user, chat)) };
        const s = deps.store.user(user);
        if (turn === null) await s.projections.ensureReady(chat);
        const character = await findCharacter(deps.store.db, user, await chatLine(s, chat), who);
        if (character === null) throw new Refused(404, "no_character", { who });
        const one = await readingAt(deps.store, user, chat, turn, turn === null ? await s.projections.state(chat, character.id) : undefined);
        const r = one.state && castingInForce(one.record, character)?.group != null
          ? await readingAt(deps.store, user, chat, turn, await s.projections.state(chat))
          : one;
        return { chat, turn, ...(await characterShown(deps, r, character, settings, { part: ask.part ?? null, skip: ask.skip ?? 0, size: settings.queryItems })) };
      }),
    reword: (user: string, chat: string, who: string, body: CastRewordAsk, origin: EditOrigin = { surface: "cast" }) =>
      inWords(deps, user, chat, async () => {
        await chatHeld(deps.store, user, chat);
        const changed = await deps.writes.run(async (db) => {
          const r = await readingAt(deps.store, user, chat, null);
          const character = await editTarget(r, who);
          const item = r.record.items.get(body.id);
          const fields = { who: character.name, id: body.id };
          if (character.id !== who || !item || item.character !== who || (item.part !== "mind" && item.part !== "memory")) throw new Refused(404, "page_no_entry", fields);
          const rev = wordingRev(r, item);
          if (rev === undefined) throw new Refused(404, "page_no_entry", fields);
          if (!body.text.trim() || !body.rev.trim()) throw new Refused(400, "page_reword_invalid", fields);
          if (rev !== body.rev) throw new Refused(409, "page_stale_entry", fields);
          if (item.fields.text === body.text) return false;
          const writer: CastWriter = { user, turn: null, chat, by: PLAYER, agent: null, job: null, at: r.clock?.now ?? null, now: (deps.now ?? Date.now)(), source: PLAYER };
          // Keep the private correction out of the owner-edit briefing.
          const [row] = await writeCast(deps.store, writer, [{ character: who, part: item.part, item: item.id, value: { text: body.text }, stamp: { cite: { tell: false } } }]);
          if (row?.change !== undefined) await deps.onReword?.(db, { user, chat, character: who, item: item.id, part: item.part, rev, change: row.change, origin });
          return true;
        }, "cast.reword", undefined, `cast:reword:${user}:${chat}:${who}`);
        if (changed) deps.changed(chat);
        return { changed };
      }),
    /** Strikes an entry of a character's record, or takes its strike back, as the player's own change on the chat's newest turn. */
    strike: (user: string, chat: string, who: string, body: CastStrike) =>
      inWords(deps, user, chat, async (): Promise<CastStruck> => {
        await chatHeld(deps.store, user, chat);
        const ask = strikeOf(body);
        // How sure a secret held again is, as `cast_update` holds one, and how many near matches a secret the chat lacks is said with.
        const { secretConfidence } = { ...CAST_DEFAULTS, ...(await deps.settings(user, chat)) };
        const done = await struck(deps, user, chat, who, ask, secretConfidence, (await deps.near?.(user, chat)) ?? IFACE_DEFAULTS);
        if (done.changed) deps.changed(chat);
        const r = await readingAt(deps.store, user, chat, null);
        const lines = await castLines(deps.files(user, chat));
        return {
          changed: done.changed,
          entry: entryShown(r, r.record.items.get(done.item) as CastItem),
          alsoStruck: ask.struck ? done.also : [],
          letGo: done.letGo,
          alsoStood: ask.struck ? [] : done.also,
          heldAgain: done.held,
          notes: [...done.left.flatMap((l) => lines.line("still_struck", { ...l }) ?? []), ...done.unread.flatMap((u) => lines.line(u.line, u.fields) ?? [])],
        };
      }),
    /** The perception record of a turn, or of the stretch of turns ending at it: who was on stage, how the stage was read, and for each the perceptions of that turn they have. */
    perceptions: (user: string, chat: string, ask: { turn?: string | undefined; count?: number | undefined }) =>
      inWords(deps, user, chat, async (): Promise<PerceptionRecord> => {
        const turn = await asked(deps.store, user, chat, ask.turn);
        // The perceptions are read at the chat's head, his own later ones among them: a gap he filled is closed.
        const s = deps.store.user(user);
        await s.projections.ensureReady(chat);
        const path = await castAt(s, chat, turn, ask.count ?? 1);
        const stretch = path.turns.slice(-(ask.count ?? 1));
        const played = await s.playedOf(stretch);
        const stage = stretch.length === 0 ? new Map<string, StageRead>() : await deps.onStage({ user, chat }, stretch);
        const chats = await chatLine(s, chat);
        const ids = new Set<string>();
        for (const data of stage.values()) for (const name of data.participants ?? data.who ?? []) {
          const person = await findCharacter(deps.store.db, user, chats, name);
          if (person) ids.add(person.id);
        }
        const r = await readingAt(deps.store, user, chat, null, (await s.projectedHead(chat, [...ids])).state, turn === null ? path : undefined);
        const perceived = new Map<string, string[]>();
        for (const item of r.record.items.values()) if (item.part === "perception" && !item.dropped) perceived.set(`${perceivedTurn(item)}\n${item.character}`, [...(perceived.get(`${perceivedTurn(item)}\n${item.character}`) ?? []), item.id]);
        const taken = new Map<string, Set<string>>();
        const takenBy = (character: string): Set<string> => {
          let set = taken.get(character);
          if (set === undefined) taken.set(character, (set = takenIn(r.record, character)));
          return set;
        };
        const turns: StageTurnShown[] = [];
        for (const t of stretch) {
          const read = stage.get(t);
          const carried = !played.has(t);
          const seen = new Set<string>();
          const people: StagePersonShown[] = [];
          for (const name of read?.participants ?? read?.who ?? []) {
            const character = await findCharacter(deps.store.db, user, r.chats, name);
            const key = character?.id ?? `name:${nameKey(name)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            people.push({
              name: character?.name ?? name,
              character: character?.id ?? null,
              casting: character === null ? null : (castingInForce(r.record, character)?.as ?? null),
              perceptions: character === null ? [] : (perceived.get(`${t}\n${character.id}`) ?? []),
              untaken: character === null ? [] : (perceived.get(`${t}\n${character.id}`) ?? []).filter((id) => !takenBy(character.id).has(id)),
              files: character === null || !carried ? [] : importedFiles(r.record, character.id).map((f) => ({ name: fileName(f), filed: isFiled(f) })),
            });
          }
          turns.push({ turn: t, message: r.record.at.replyOf(t), carried, read: read?.how ?? "none", people });
        }
        return { chat, turns };
      }),
    /** Writes a perception for a character, corrects one or strikes one, as the player's own change placed after the newest reply. */
    perceive: (user: string, chat: string, who: string, body: CastPerceptionAsk) =>
      inWords(deps, user, chat, async (): Promise<CastPerceptionWritten> => {
        await chatHeld(deps.store, user, chat);
        // The turn it is of: one the store has, not joined to another, and on the chat's path.
        const of = body.turn === undefined ? null : await asked(deps.store, user, chat, body.turn);
        const before = await readingAt(deps.store, user, chat, null);
        const character = await editTarget(before, who);
        const message = of === null ? undefined : before.record.at.replyOf(of);
        if (of !== null && message === null) throw new Refused(404, "no_turn", { id: of });
        const { turn: _turn, ...said } = body;
        const lines = await castLines(deps.files(user, chat));
        const settings: CastSettings = { ...CAST_DEFAULTS, ...(await deps.settings(user, chat)) };
        const call: CastCall = {
          scope: { user, chat, session: "" },
          agent: { id: PLAYER, definition: PLAYER },
          callId: crypto.randomUUID(),
          signal: new AbortController().signal,
          tool: "writing a perception from the Cast page",
          deps: { store: deps.store, writes: deps.writes, files: deps.files(user, chat), sources: async () => null, ...(deps.now !== undefined ? { now: deps.now } : {}) },
          settings,
          lines,
          reply: () => new Reply(lines),
        };
        const answer = await perceiveAsPlayer({ perceptions: [{ ...said, who: character.id, ...(message !== undefined && message !== null ? { message } : {}) }] }, call);
        const words = answer.parts.flatMap((p, i) => (answer.kinds[i] === "line" && p.type === "text" ? [p.text] : []));
        if (answer.failed) throw new RouteError(422, [...words, ...answer.reports].join(" "));
        const data = answer.parts.flatMap((p, i) => (answer.kinds[i] === "data" && p.type === "text" ? [JSON.parse(p.text) as { perceptions?: { id: string | null; knowledge?: string[]; struck?: string[]; lets_go?: string[] }[] }] : []))[0];
        const done = data?.perceptions?.[0];
        if (done?.id != null) deps.changed(chat);
        const now = await readingAt(deps.store, user, chat, null);
        const item = done?.id == null ? undefined : now.record.items.get(done.id);
        return {
          id: done?.id ?? null,
          entry: item === undefined ? null : { ...entryShown(now, item), of: { turn: perceivedTurn(item), message: now.record.at.replyOf(perceivedTurn(item)) } },
          knowledge: done?.knowledge ?? [],
          struck: done?.struck ?? [],
          letGo: done?.lets_go ?? [],
          notes: [...words, ...answer.reports],
        };
      }),
    /** Sets how large a part a character plays, as the owner's own change: pinned, it stands over the Author's castings; or takes the pin away. With it, or alone, the group whose ensemble plays it and whether it is parked. */
    casting: (user: string, chat: string, who: string, body: CastingAsk) =>
      inWords(deps, user, chat, () =>
        edited(deps, user, chat, who, "setting a casting from the Cast page", async (e): Promise<Edited> => {
          const id = e.character.id;
          const was = castingInForce(e.r.record, e.character);
          const pin = (casting: Casting | null): Promise<void> => pinCasting(e.db, user, id, casting, { chat, now: e.now });
          // The group and the parked mark he gives that differ from what stands; a blank group, as null, takes it out of its group.
          const group = body.group === undefined ? undefined : body.group === null || body.group.trim() === "" ? null : body.group.trim();
          const prior = e.r.record.items.get(castingItemId(id))?.fields;
          const oldGroup = typeof prior?.group === "string" ? prior.group.trim() || null : null;
          const parked = prior?.parked === true;
          const as = body.as ?? e.r.record.castingOf(id)?.as ?? null;
          const effective = as === null ? null : { as, group: group === undefined ? oldGroup : group };
          if ((body.parked ?? parked) && sessionOf(e.character, effective)?.definition !== "character") throw new Refused(400, "page_cannot_park", { who: e.character.name });
          const side: JsonObject = {};
          if (group !== undefined && group !== oldGroup) side.group = group;
          if (body.parked !== undefined && body.parked !== parked) side.parked = body.parked;
          const sided = Object.keys(side).length > 0;
          if (body.as === null) {
            if (body.pin) throw new Refused(400, "page_pin_needs_casting", { who: e.character.name });
            const unpin = e.character.pinned !== null;
            // Taking away a pin there is none of, with nothing else changed, changes nothing.
            if (!unpin && !sided) return { changed: false };
            if (unpin) await pin(null);
            await writeCast(deps.store, e.writer, [{ character: id, part: "casting", item: castingItemId(id), value: { ...(unpin ? { pinned: false } : {}), ...side } }]);
            return { changed: true };
          }
          if (was !== null && was.as === body.as && was.pinned === body.pin && (body.line === undefined || was.line === body.line) && !sided) return { changed: false };
          // A pin is his alone: set without one, any he made stands no more.
          if (body.pin) await pin(body.as);
          else if (e.character.pinned !== null) await pin(null);
          await writeCast(deps.store, e.writer, [{ character: id, part: "casting", item: castingItemId(id), value: { as: body.as, pinned: body.pin, ...(body.line !== undefined ? { line: body.line } : {}), ...side } }]);
          return { changed: true };
        }),
      ),
    /** Redraws documents of a character's base as the owner's own change: each document given that differs from the one in force is written as the next version of its part. */
    base: (user: string, chat: string, who: string, body: CastBaseAsk) =>
      inWords(deps, user, chat, async () => {
        await chatHeld(deps.store, user, chat);
        const found = await editTarget(await readingAt(deps.store, user, chat, null), who);
        const seen = await seenNow(deps, user, chat, found.id);
        return edited(deps, user, chat, found.id, "redrawing a base from the Cast page", async (e): Promise<Edited> => {
          const standing = await baseOf(e.db, user, e.character.id, chat);
          const given = BASE_PARTS.filter((p) => body[p] !== undefined);
          if (given.length === 0) return { changed: false, notes: [{ line: "page_nothing_to_edit", fields: { who: e.character.name } }] };
          const texts: Partial<Record<BasePart, string>> = {};
          for (const p of given) if (standing.get(p)?.text !== body[p]) texts[p] = body[p] as string;
          if (Object.keys(texts).length === 0) return { changed: false };
          const written = await writeBase(e.db, { user, chat, turn: null, by: PLAYER, agent: null, now: e.now }, e.character.id, texts, seen);
          await writeCast(deps.store, e.writer, [{ character: e.character.id, part: "edit", item: null, value: { what: "base", versions: Object.fromEntries(written.map((v) => [v.part, v.version])) } }]);
          return { changed: true };
        });
      }),
    /** Binds a source to a character (a card, a persona, a lore entry or a memory entity Lumiverse holds), says again which side of it a bound source defines, or takes the binding away. */
    sources: (user: string, chat: string, who: string, body: CastSourceAsk) =>
      inWords(deps, user, chat, async () => {
        await chatHeld(deps.store, user, chat);
        const ref = body.ref.trim();
        // A source to bind is one Lumiverse holds now.
        if (body.drop !== true) {
          const now = await deps.sources({ user, chat }, { kind: body.kind, ref }).catch((error: unknown) => {
            throw new RouteError(502, error instanceof Error ? error.message : String(error));
          });
          if (now === null) throw new Refused(404, "no_source", { n: 1, op: "bind", kind: body.kind, id: ref });
        }
        return edited(deps, user, chat, who, "binding a source from the Cast page", async (e): Promise<Edited> => {
          const bound = (await bindingsOf(e.db, user, e.character.id)).find((b) => b.kind === body.kind && b.ref === ref);
          if (body.drop === true) {
            if (bound === undefined) return { changed: false };
            await unbindSource(e.db, user, e.character.id, body.kind, ref);
            await writeCast(deps.store, e.writer, [{ character: e.character.id, part: "edit", item: null, value: { what: "source", kind: body.kind, ref, removed: true } }]);
            return { changed: true };
          }
          // Said again without a side, a bound source keeps the one it defines.
          const defines = body.defines === undefined ? (bound?.defines ?? null) : body.defines;
          if (bound !== undefined && bound.defines === defines) return { changed: false };
          await bindSource(e.db, user, e.character.id, { kind: body.kind, ref, defines }, e.now);
          await writeCast(deps.store, e.writer, [{ character: e.character.id, part: "edit", item: null, value: { what: "source", kind: body.kind, ref, defines } }]);
          return { changed: true };
        });
      }),
    /** Says which of the world's people a character is, by the person's id or name (null takes the reference away), as the owner's own change; one the world lacks is refused with as many of the nearest names as the chat's settings list. */
    person: (user: string, chat: string, who: string, body: CastPersonAsk) =>
      inWords(deps, user, chat, async () => {
        const near = (await deps.near?.(user, chat)) ?? IFACE_DEFAULTS;
        return edited(deps, user, chat, who, "naming a character's person from the Cast page", async (e): Promise<Edited> => {
          let person: string | null = null;
          if (body.person !== null) {
            const ctx = await worldAt(deps.store, user, null, null, chat);
            const found = ctx === null ? null : personNamed(ctx, body.person);
            if (found !== null && "many" in found) throw new Refused(409, "many_named", { n: 1, op: "cast", who: body.person, count: found.many.length, ids: found.many });
            if (found === null || "none" in found) {
              const names = ctx === null ? [] : Object.values(ctx.state.entities).map((en) => en.name);
              throw new Refused(404, "no_person", { n: 1, op: "cast", field: "person", said: body.person, near: textOf(nearIds(body.person, names, near)) });
            }
            person = found.id;
          }
          if (e.character.person === person) return { changed: false };
          await setPerson(e.db, user, e.character.id, person);
          await writeCast(deps.store, e.writer, [{ character: e.character.id, part: "edit", item: null, value: { what: "person", person } }]);
          return { changed: true };
        });
      }),
  };
}

/** What the Cast page does (`castOps`). */
export type CastOps = ReturnType<typeof castOps>;

export function castRoutes(deps: CastRoutesDeps) {
  const ops = castOps(deps);
  const turnQuery = shape.optional(shape.turnId(), "A turn's id: the cast as it stood at that turn; left out, at the chat's newest.");
  const refusal = formWords(deps);
  return [
    route({
      method: "GET",
      path: CAST_PATH,
      access: "page",
      group: "cast",
      does: "Every character a chat knows, with what each holds on the path read: at the chat's newest turn, or as it stood at one of its turns.",
      query: { turn: turnQuery },
      reply: castReply,
      joined: true,
      refusal,
      handle: ({ user, params, query }) => ops.list(user, params.chat, query.turn),
    }),
    route({
      method: "GET",
      path: CHARACTER_PATH,
      access: "page",
      group: "cast",
      does: "Everything on one character's record, by kind: at the chat's newest turn, or as it stood at one of its turns. The base as it stands with the accepted growth laid over it, each bound source read live and marked against the base, a principal's whereabouts and intention while it is away, and its game side; each list bounded by cast.queryItems, read further back with `part` and `skip`.",
      query: {
        turn: turnQuery,
        part: shape.optional(characterListName, "Read this list further back: with no part named, every list."),
        skip: shape.optional(shape.whole({ least: 0 }), "How many of a list's newest entries to pass over; 0 when left out."),
      },
      reply: characterReply,
      joined: true,
      refusal,
      handle: ({ user, params, query }) => ops.character(user, params.chat, params.character, query),
    }),
    route({
      method: "POST",
      path: CHARACTER_STRIKE_PATH,
      access: "page",
      group: "cast",
      does: "Strikes an entry of a character's record, or takes its strike back, as the player's own change on the chat's newest turn; says what it did, in the cast's words.",
      body: castStrikeBody,
      reply: castStrikeReply,
      refusal,
      handle: ({ user, params, body }) => ops.strike(user, params.chat, params.character, body),
    }),
    route({
      method: "GET",
      path: PERCEPTIONS_PATH,
      access: "page",
      group: "cast",
      does: "The perception record of a turn, or of the stretch of turns ending at it: who was on stage, how the stage was read (the open scene, where the owner's character stands, or not recorded), and for each the perceptions of that turn they have, or none; a turn a migration carried says so, owes none, and gives each one's old mind files carried with them.",
      query: { turn: turnQuery, count: shape.optional(shape.whole({ least: 1 }), "How many turns of the path, ending at the turn read; left out, that turn alone.") },
      reply: perceptionRecordReply,
      joined: true,
      refusal,
      handle: ({ user, params, query }) => ops.perceptions(user, params.chat, query),
    }),
    route({
      method: "POST",
      path: CHARACTER_PERCEPTIONS_PATH,
      access: "page",
      group: "cast",
      does: "Writes a perception for a character, corrects one or strikes one, as the player's own change placed after the newest reply: it lands while a run goes on and in a branch with no turn of its own, and the Author is told of it at the next turn. `knows` as an empty list says the character now knows nothing from it.",
      body: perceptionBody,
      reply: perceptionWrittenReply,
      joined: true,
      refusal,
      handle: ({ user, params, body }) => ops.perceive(user, params.chat, params.character, body),
    }),
    route({
      method: "POST",
      path: CHARACTER_CASTING_PATH,
      access: "page",
      group: "cast",
      does: "Sets how large a part a character plays, as the owner's own change: pinned, it stands over the Author's castings; not pinned, it is his casting alone and the Author may change it; or takes the pin away. Told to the Author in the next briefing.",
      body: castingBody,
      reply: castEditedReply,
      refusal,
      handle: ({ user, params, body }) => ops.casting(user, params.chat, params.character, body),
    }),
    route({
      method: "POST",
      path: CHARACTER_BASE_PATH,
      access: "page",
      group: "cast",
      does: "Redraws documents of a character's base as the owner's own change: each document given that differs from the one in force is written as the next version of its part, drawn against the sources as they stand in Lumiverse now. Told to the Author in the next briefing.",
      body: baseBody,
      reply: castEditedReply,
      refusal,
      handle: ({ user, params, body }) => ops.base(user, params.chat, params.character, body),
    }),
    route({
      method: "POST",
      path: CHARACTER_SOURCES_PATH,
      access: "page",
      group: "cast",
      does: "Binds a source to a character (a card, a persona, a lore entry or a memory entity Lumiverse holds), says again which side of it a bound source defines, or takes the binding away, as the owner's own change. Told to the Author in the next briefing.",
      body: sourceBody,
      reply: castEditedReply,
      refusal,
      handle: ({ user, params, body }) => ops.sources(user, params.chat, params.character, body),
    }),
    route({
      method: "POST",
      path: CHARACTER_PERSON_PATH,
      access: "page",
      group: "cast",
      does: "Says which of the world's people a character is, by the person's id or name (null takes the reference away), as the owner's own change; the character's game side and its holdings are found by it. Told to the Author in the next briefing.",
      body: personBody,
      reply: castEditedReply,
      refusal,
      handle: ({ user, params, body }) => ops.person(user, params.chat, params.character, body),
    }),
    route({
      method: "POST",
      path: CHARACTER_REWORD_PATH,
      access: "page",
      group: "cast",
      does: "Revises only the words of one current mind entry or memory at the revision the owner read.",
      body: rewordBody,
      reply: rewordReply,
      refusal,
      handle: ({ user, params, body }) => ops.reword(user, params.chat, params.character, body),
    }),
  ] as const;
}
