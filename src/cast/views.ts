// The views of a character's record a definition's `given` list can name (plan §5.4, §7.1), as the
// shipped character definition names them inside `cast:self(...)`: the base with growth laid over it
// and the sources it was drawn from, growth alone, what is on the mind, how the character feels
// about those on stage, the perceptions it has not yet taken into memory, in full, the old mind
// files a migrated character carried, whole, until they are filed (§15.2), its game side as the world
// state holds it (`game.ts`), and its history as the Author recorded it. The same views of everyone
// on stage are what the Author is given of them (`castPresentViews`). Each is the record's own words,
// laid out by its prompt part in `.prompts/`; what goes in is decided by the record's marks and by who
// is on stage, which the caller says. Code ranks nothing and writes no word around the record's.
//
// Given to the agent that plays the character, the views are its own start (plan 3.2 §6.4): the newest of what it perceived whole
// within its size and a line for what waits, its old mind files whole within theirs and the rest listed, its game side with what is
// large closed, each laid out from what the character may know (`zoom.ts`), and an outline of the rest of its record. For anyone
// else, and in the turn's folder, every view is whole. A standing session (plan 3.2 §6.2) is given what is new to it at each stretch:
// what its character perceived since the stretch it goes on from (`perceived-since`), and who is with it, as the world lets it see
// them (`present`).
//
// A character's `role` (plan 3.2.2 §2.1.5, §2.1.6) is how it stands in the company: its casting and group, the session that plays it,
// whether it is parked, how its sheet says it is played off-screen, and whether it may answer as the reply (`cast.line` on and its
// sheet trusting it). Nothing in it is a secret of the story. `cast:stage(<views>)` gives those views of everyone on stage, for the gm,
// the keeper and a referee; an agent that plays a character is given nothing by it (`castStageViews`).

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ReadContext } from "../engine/registry";
import { isRecord } from "../shared/json";
import type { Store } from "../store";
import { beatsAt } from "./beats";
import { CAST_VIEW_DEFAULTS, type CastClock, castClock, type CastSettings, type CastStart, type CastViewSettings, datedAt } from "./kit";
import { memoryView } from "./memories";
import { castAt } from "./path";
import { sessionOf } from "./ensemble";
import { baseHistory, baseOf, bindingsOf, type Casting, CASTINGS, type CastingInForce, type Character, castingInForce, CastRecord, chatLine, findCharacter, groupKey, MIND_KINDS, nameKey, RELATIONSHIP_DIMENSIONS, sheetSettings } from "./record";
import { towardName } from "./refs";
import { worldAt } from "./secrets";
import { memoriesNow, type MemoryNow, strongestFirst, type Tier, touches, untakenPerceptions } from "./memory";
import { perceivedTurn, perceptionView } from "./perceive";
import type { MemorySearch } from "./search";
import { type SourceReader, sourcesNow } from "./sources";
import { activeIntentions, carriedToward, type CarriedTowardPerson, filesListed, filesWaiting, firstLine, foldedSide, leafOf, mindSized, newestWithin, type OwnMind, outlineFields, type OwnFile, type OwnPerception, ownHistory, ownKnowledge, ownPressure, type OwnReading, ownRelationship, perceivedSince, presentSeen, shows, sideFields, untakenSized } from "./zoom";

/** What a view's layout is asked: to lay its fields out as text. The guidance's template part is one. */
export interface Layout {
  render(fields: Readonly<Record<string, JsonValue | undefined>>): { text: string };
}

/** Each view a `given` list can name, and the prompt part that lays it out. */
export const CAST_VIEWS = {
  base: "cast-base",
  growth: "cast-growth",
  mind: "cast-mind",
  // Everything on the mind whole, with no rest, whoever is given it: for a start that goes through all of it (the purpose in-order).
  "mind:all": "cast-mind",
  "what-comes-to-mind": "cast-comes-to-mind",
  "relationships:present": "cast-relationships",
  "unprocessed-perceptions": "cast-perceptions",
  imported: "cast-imported",
  "game-side": "cast-game-side",
  history: "cast-history",
  // The two the briefing lists for those on stage (plan 3.2 §6.7): the whole views stay for whoever asks for them by name.
  "history-outline": "cast-history-outline",
  "imported-outline": "cast-imported-outline",
  // The rest of a character's record, for its own agent (plan 3.2 §6.4): what its start does not hold whole, each line with its size and the call that opens it.
  outline: "cast-outline",
  // A standing session's, at each stretch (plan 3.2 §6.2): what reached the character since the stretch it goes on from, and who is with it.
  "perceived-since": "cast-perceived-since",
  present: "cast-present",
  // How a character stands in the company (plan 3.2.2 §2.1.5): the briefing's of those on stage, and `cast:stage(role)`'s.
  role: "cast-role",
  // What a character carries toward those present when a scene opens (`4.01-means.md` §3.5, task 4.71 (d)).
  carried: "cast-carried",
  stakes: "cast-stakes",
} as const;
export type CastViewName = keyof typeof CAST_VIEWS;

export interface CastViewInput {
  store: Store;
  user: string;
  chat: string;
  /** The turn read at; null at the chat's head. */
  turn: string | null;
  /** The job the agent given the views works in, if it works in one: what that job wrote is read at once. Another job's takes effect as the store places it (`CastRecord.read`). */
  job?: string | null;
  /** The character the views are of, by name or id. */
  character: string;
  /** Who is on stage, by name, for relationships, memories, carried intentions and stakes. The caller supplies the stage. */
  present: readonly string[];
  /** What else is present, in words, for `what-comes-to-mind`: the place, the things at hand, the topic. What that is, is the caller's to say. */
  cues?: readonly string[];
  /** Reads a bound source live in Lumiverse, for the sources shown with the base. */
  sources: SourceReader;
  /** Finds the memories a cue touches through the index file, for `what-comes-to-mind`; without it, every memory is read. */
  search?: MemorySearch;
  /** The prompt parts in force that lay the views out, by view. A view whose part is not given (switched off) is given no text. */
  layouts: Partial<Record<CastViewName, Layout>>;
  /** Settings over `CAST_VIEW_DEFAULTS`: memory's, what comes to mind's budget, an outline's size, and whether a trusted character may answer as the reply. */
  settings?: Partial<CastViewSettings>;
  /** A text's tokens, by the harness's own count (the turn's): what every budget here is counted by, and every size a line says. */
  tokens: (text: string) => number;
  /**
   * Whom the agent given the views plays, with the sizes of its start (`CastStart`, and `foldTokens`, the world state's size for what
   * one thing holds; null: nothing is closed). Where that is the character the views are of, they are its own start: sized, and laid out
   * from what the character may know; with every size null, nothing is held back. Absent, or for any other character: every view whole,
   * as the turn's folder, the briefing and the omniscient side read them.
   */
  own?: CastStart & { plays: string; foldTokens: number | null };
  /**
   * The scene each of these turns lies in (null: none), by its id, as the host reads it from the story record, which the cast may not
   * read: what the outline lays perceptions out by under their day. A scene's title is the record's words, never the character's, so
   * none is given. Absent: by day alone.
   */
  scenes?: (turns: readonly string[]) => ReadonlyMap<string, string | null> | Promise<ReadonlyMap<string, string | null>>;
  /**
   * For `perceived-since`: the turn of the stretch the session goes on from, and when that stretch began, in milliseconds (RPH's
   * `AttachMoment.stretch`). Absent or null: a session's first stretch, given every perception not yet taken in.
   */
  since?: string | null;
  sinceAt?: number | null;
  /** Where the agent is given `perceived-since` or `take-in` of the same character beside these views (a standing session's): the outline lists none of what the character perceived and has not taken in, which that view gives. */
  perceivedApart?: boolean;
}

export interface CastView {
  name: CastViewName;
  /** The view as laid out; empty when the record holds nothing for it. */
  text: string;
  /** For the base view: the version of each part it shows and the base's newest, so a view kept from it says which base it was drawn from. */
  version?: BaseVersions;
}

/** The versions of a base: each part's, and the newest (how many versions its parts have had written). */
export interface BaseVersions {
  parts: Record<string, number>;
  newest: number;
}

/**
 * The standing session a character's sheet speaks of (plan 3.2.2 §2.1.6): the one that plays it (`sessionOf`, the one decision of who
 * plays whom); for one no session plays, the session of its own it would have, which the sheet's session panel reads and sets.
 */
export function sessionKeyOf(character: Pick<Character, "id">, casting: Pick<CastingInForce, "as" | "group"> | null): { key: string; definition: string } {
  return sessionOf(character, casting) ?? { key: `character:${character.id}`, definition: "character" };
}

/** A list the layout shows under one heading: the heading's block is the object, its lines the items. */
type Listed = { items: JsonObject[] };

/** Fields of a layout. */
type ViewFields = Record<string, JsonValue | undefined>;

/** A single recorded fragment, at most 80 Unicode characters including the ellipsis. */
function compact(value: string): string {
  const text = value.trim().replace(/\s+/gu, " ");
  const clipped = /^(.{79})../u.exec(text);
  return clipped ? clipped[1]!.trimEnd() + "…" : text;
}

interface SceneReading {
  ctx: ReadContext | null;
  intentions: ReturnType<typeof activeIntentions>;
  carried: CarriedTowardPerson[];
}

/** Scene entry (4.1.1.3 W7). Two current intentions in mind order, visible game-side values and
 * one tie apiece for the first two people carrying a stake, in stage order. No heading on its own. */
function stakesFields(character: Character, { ctx, intentions, carried }: SceneReading): ViewFields | null {
  const stakes = intentions.slice(0, 2).map(({ fields }) => compact(String(fields.text))).join(" · ");
  const pressure = ownPressure(ctx, character).map(compact).join(" · ");
  const friction = carried.slice(0, 2).map((person) => {
    const tie = person.regard ?? person.wants[0]?.text ?? person.plans[0]?.text;
    return tie ? compact(`${person.who}: ${tie}`) : "";
  }).filter(Boolean).join(" · ");
  if (!stakes && !pressure && !friction) return null;
  return { name: character.name, stakes: stakes || undefined, pressure: pressure || undefined, friction: friction || undefined };
}

/**
 * Items the layout shows under one heading, or nothing for none. A list an item holds is put in as
 * an object's own value (`.`), so that a block on it shows once and `{{name}}` puts it in joined, as
 * the template syntax has it.
 */
function listed(items: JsonObject[]): Listed | undefined {
  if (items.length === 0) return undefined;
  return { items: items.map((item) => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, Array.isArray(value) ? { ".": value } : value]))) };
}

/** A sample of the line for the perceptions that wait, and of the list of the old mind files not shown: what a layout is asked whether it shows (`shows`), since one that does not is given the view whole. */
const WAITING_SAMPLE: JsonObject = { count: 1, one: true, tokens: 1, from: "a", to: "b" };
const LISTED_SAMPLE: JsonObject = { count: 1, one: true, tokens: 1, files: { items: [{ file: "a", tokens: 1 }] }, minds: { tokens: 1 } };
/** A sample of the lines for what a stretch is not given whole of what is new: what `perceived-since`'s layout is asked whether it shows. */
const REST_SAMPLE: JsonObject = { count: 1, one: true, tokens: 1, items: [{ id: "a", tokens: 1 }] };

/**
 * The older minds pack's notes of a character (`carried.ts`) as the layout shows them: each note, commitment, witnessed thing and
 * the latest mind with its date in story time where the clock shows one, the counts of what filing them carries and closes, and the people and places they name by what the world calls
 * them now (the id where it holds none). Every word is the pack's own; none is added.
 */
export function mindsShown(notes: JsonObject, ctx: ReadContext | null, clock: CastClock | null): JsonObject {
  const named = (id: unknown): string | undefined => (typeof id === "string" ? (ctx !== null && Object.hasOwn(ctx.state.entities, id) ? ctx.state.entities[id]?.name : undefined) ?? id : undefined);
  const placed = (id: unknown): string | undefined => (typeof id === "string" ? (ctx !== null && Object.hasOwn(ctx.world.places, id) ? ctx.world.places[id]?.name : undefined) ?? id : undefined);
  const dated = (at: unknown): { date: string } | Record<string, never> => (typeof at === "number" ? datedAt(clock, at) : {});
  const rows = (part: JsonValue | undefined): JsonObject[] => (Array.isArray(part) ? part.filter((x): x is JsonObject => isRecord(x)) : []);
  const out: JsonObject = {};
  if (typeof notes.summary === "string") out.summary = notes.summary;
  const kept = rows(notes.notes).map((n) => ({ text: n.text ?? "", salience: n.salience ?? null, ...dated(n.at) }));
  if (kept.length > 0) out.notes = kept;
  const owed = rows(notes.commitments).map((c) => ({ text: c.text ?? "", kind: c.kind ?? "", status: c.status ?? "", with: (Array.isArray(c.with) ? c.with : []).flatMap((w) => named(w) ?? []).join(", "), ...(typeof c.due === "number" ? { due: datedAt(clock, c.due).date ?? null } : {}), ...dated(c.made) }));
  if (owed.length > 0) out.commitments = owed;
  const seen = rows(notes.witness).map((w) => ({ what: w.what ?? "", how: w.how ?? "", ...(named(w.by) !== undefined ? { by: named(w.by) as string } : {}), ...(placed(w.place) !== undefined ? { place: placed(w.place) as string } : {}), ...dated(w.at) }));
  if (seen.length > 0) out.witness = seen;
  if (isRecord(notes.mind)) {
    const m = notes.mind;
    out.mind = { level: m.level ?? "", monologue: m.monologue ?? "", depiction: m.depiction ?? "", intent: m.intent ?? "", reactions: Array.isArray(m.reactions) ? m.reactions : [], ...(typeof m.mood === "string" ? { mood: m.mood } : {}), ...(placed(m.place) !== undefined ? { place: placed(m.place) as string } : {}), ...dated(m.at) };
  }
  // How many statements of what they know marking the notes filed carries, and how many of their plans it closes (`CastRecord.items`).
  for (const part of ["knows", "plans"] as const) if (isRecord(notes[part])) out[part] = notes[part];
  return out;
}

/**
 * What comes to a character's mind in a scene (§7.4): what is at the top of their mind, in full, whatever
 * the budget; then the short-term memories that touch who and what is present, newest first; then the
 * long-term ones that touch them, strongest first, a faint one by its gist. After the top, as many, in
 * that order, as the layout holds within the budget, and how many more touch them. Matching is by tags
 * and words; the order is the tiers' and strength's arithmetic. The text grows with each memory, so the
 * most that fit is found by halving.
 */
function comesToMind(record: CastRecord, character: Character, clock: CastClock | null, head: ViewFields, cues: readonly string[], found: ReadonlySet<string> | null, s: CastSettings, tokens: (text: string) => number, layout: Layout): string {
  const memories = memoriesNow(record, character.id, clock?.now ?? null, s);
  // What the index found narrows what is read; the one rule of matching still settles which of those touch the cues.
  const touching = (tier: Tier): MemoryNow[] => memories.filter((m) => m.tier === tier && (found === null || found.has(m.item.id)) && touches(m.item, cues));
  const top = memories.filter((m) => m.tier === "top");
  const order = [...top, ...touching("short").reverse(), ...touching("long").sort(strongestFirst)];
  if (order.length === 0) return "";
  const line = (m: MemoryNow): JsonObject => ({
    id: m.item.id,
    ...(m.faint ? { gist: m.item.fields.gist ?? null, faint: true } : { text: m.item.fields.text ?? null }),
    ...(typeof m.item.fields.tone === "string" ? { tone: m.item.fields.tone } : {}),
    ...datedAt(clock, m.item.at),
  });
  const render = (k: number): string => {
    const shown = order.slice(0, k);
    const of = (tier: Tier): Listed | undefined => listed(shown.filter((m) => m.tier === tier).map(line));
    const left = order.length - k;
    return layout.render({ ...head, top: of("top"), short: of("short"), long: of("long"), ...(left > 0 ? { left: { count: left } } : {}) }).text.trimEnd();
  };
  // Top of mind stands whole outside the cut; the rest is cut to what the budget holds after it.
  let lo = top.length;
  let hi = order.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (tokens(render(mid)) <= s.comesToMindTokens) lo = mid;
    else hi = mid - 1;
  }
  return render(lo);
}

/**
 * The cast's views among `names`, in the order named, each laid out by its part; a name that is not
 * one of the cast's is left to whoever answers for it. Growth is laid over the base whenever the base
 * is shown (§7.1), so `growth` beside `base` adds nothing.
 */
export async function castViews(names: readonly string[], input: CastViewInput): Promise<CastView[]> {
  const asked = names.filter((n): n is CastViewName => Object.hasOwn(CAST_VIEWS, n));
  if (asked.length === 0) return [];
  const { db } = input.store;
  const user = input.store.user(input.user);
  const chats = await chatLine(user, input.chat);
  const character = await findCharacter(db, input.user, chats, input.character);
  if (character === null) return asked.filter((name) => name !== "stakes").map((name) => ({ name, text: "" }));
  const record = await CastRecord.read(input.store, input.user, await castAt(user, input.chat, input.turn), input.job ?? null);
  const clock = await castClock(input.store, input.user, input.chat, input.turn);
  const settings: CastViewSettings = { ...CAST_VIEW_DEFAULTS, ...(input.settings ?? {}) };
  const casting = castingInForce(record, character);
  const head: ViewFields = { name: character.name, ...(casting !== null ? { casting: casting.as } : {}), ...(casting?.line != null ? { line: casting.line } : {}) };
  // Each change with its date in story time, where the chat keeps a clock; one a reflection proposed counts once the Author accepts it.
  const growth = listed(
    record
      .of(character.id, "growth")
      .filter((g) => g.fields.proposed !== true)
      .map((g) => ({ ...g.fields, ...datedAt(clock, g.at) })),
  );
  // The agent given the views plays this character: they are its own start (plan 3.2 §6.4).
  const own = input.own !== undefined && (await findCharacter(db, input.user, chats, input.own.plays))?.id === character.id ? input.own : null;
  const reading: OwnReading = { store: input.store, user: input.user, chat: input.chat, chats, turn: input.turn, job: input.job ?? null, record, clock };
  /** What the character perceived and has not taken in, as its layout takes it: those held whole, oldest first, and a line for those that wait. */
  const perceivedFields = (whole: readonly OwnPerception[], waiting: readonly OwnPerception[]): ViewFields => ({
    ...head,
    ...(whole.length > 0 ? { perceptions: listed(whole.map((p) => p.view)) } : {}),
    // `earlier` where newer ones are held whole beside them: with none held, those that wait are all there is.
    ...(waiting.length > 0 ? { waiting: { count: waiting.length, one: waiting.length === 1, tokens: waiting.reduce((sum, p) => sum + p.tokens, 0), from: waiting[0]?.item.id ?? "", to: waiting.at(-1)?.item.id ?? "", ...(whole.length > 0 ? { earlier: true } : {}) } } : {}),
  });
  /**
   * What this reading holds whole of what the character perceived and has not taken in, and what waits. Its own agent's start holds
   * the newest within its size; anyone else's reading, a start with no size set, or a layout with no line for what waits, all of it.
   * Where the view is not asked for here, or no part lays it out, nothing is held whole and all of it waits: the outline's to list.
   */
  let cut: { whole: OwnPerception[]; waiting: OwnPerception[] } | undefined;
  const perceived = (): { whole: OwnPerception[]; waiting: OwnPerception[] } => {
    if (cut !== undefined) return cut;
    const all = untakenSized(reading, character.id, input.tokens);
    const layout = asked.includes("unprocessed-perceptions") ? input.layouts["unprocessed-perceptions"] : undefined;
    if (layout === undefined) return (cut = { whole: [], waiting: all });
    const most = own === null || !shows(layout, head, "waiting", WAITING_SAMPLE) ? null : own.newlyPerceivedTokens;
    const held = newestWithin(all.length, most, (k) => input.tokens(layout.render(perceivedFields(all.slice(all.length - k), all.slice(0, all.length - k))).text.trimEnd()));
    return (cut = { whole: all.slice(all.length - held), waiting: all.slice(0, all.length - held) });
  };

  let scene: SceneReading | undefined;
  const out: CastView[] = [];
  for (const name of asked) {
    let fields: ViewFields | null = null;
    let version: BaseVersions | undefined;
    if (name === "base") {
      const base = await baseOf(db, input.user, character.id, input.chat);
      const baseVersion = (await baseHistory(db, input.user, character.id, input.chat)).length;
      const states = await sourcesNow(input.sources, { user: input.user, chat: input.chat }, await bindingsOf(db, input.user, character.id), base.values());
      // Why a source is newer than the base: it is gone, it changed since it was drawn from, or it was bound after.
      const sources = listed(
        states.map((s) => ({
          kind: s.kind,
          id: s.ref,
          ...(s.defines !== null ? { defines: s.defines } : {}),
          ...(s.title === null ? { gone: true } : { title: s.title, ...(!s.newer ? {} : s.drawn === null ? { unseen: true } : { changed: true }) }),
        })),
      );
      const parts = Object.fromEntries([...base].map(([part, v]) => [part, v.text]));
      if (casting !== null || base.size > 0 || growth !== undefined || sources !== undefined) {
        // Each part's version, for the cast beside the view: a view kept from it says which base it was drawn from.
        const partVersions = Object.fromEntries([...base].map(([part, v]) => [part, v.version]));
        fields = { ...head, ...parts, ...Object.fromEntries(Object.entries(partVersions).map(([part, v]) => [`${part}_version`, v])), version: baseVersion, growth, sources, ...(states.some((s) => s.newer) ? { older: true } : {}) };
        version = { parts: partVersions, newest: baseVersion };
      }
    } else if (name === "growth") {
      if (!asked.includes("base") && growth !== undefined) fields = { ...head, growth };
    } else if (name === "mind" || name === "mind:all") {
      // What is on the mind now, of the kinds the layout shows, each with its id, the newest touched first within its kind, and the count
      // and size of all of it; a carried mind file is the `imported` view's, never an empty heading here. For its own agent, the newest
      // whole as far as its size holds, and each thing past that (the first that does not fit, and all older) a line under `rest`, with
      // its id, kind, size and first line. For anyone else, with no size set, by a layout with no line for the rest, or asked whole
      // (`mind:all`), all of it whole.
      const layout = input.layouts[name];
      const all = mindSized(reading, character.id, input.tokens);
      if (layout !== undefined && all.length > 0) {
        const tally = (list: readonly OwnMind[]): JsonObject => ({ count: list.length, one: list.length === 1, tokens: list.reduce((sum, m) => sum + m.tokens, 0) });
        const whole = { ...head, ...tally(all) };
        const line = (m: OwnMind): JsonObject => ({
          id: m.item.id,
          text: m.item.fields.text ?? "",
          ...(m.item.fields.about !== undefined ? { about: m.item.fields.about } : {}),
          ...(typeof m.item.fields.because === "string" && m.item.fields.because.trim() !== "" ? { because: m.item.fields.because.trim() } : {}),
        });
        const wholeOf = (k: number): ViewFields => ({ ...whole, ...Object.fromEntries(MIND_KINDS.map((kind) => [kind, listed(all.slice(0, k).filter((m) => m.item.fields.kind === kind).map(line))])) });
        const most = name === "mind" && own !== null && shows(layout, head, "rest", REST_SAMPLE) ? own.mindTokens : null;
        const held = newestWithin(all.length, most, (k) => input.tokens(layout.render(wholeOf(k)).text.trimEnd()));
        const rest = all.slice(held);
        const restLine = (m: OwnMind): JsonObject => ({ id: m.item.id, kind: m.item.fields.kind ?? "", tokens: m.tokens, first: firstLine(typeof m.item.fields.text === "string" ? m.item.fields.text : "") ?? "" });
        fields = { ...wholeOf(held), ...(rest.length > 0 ? { rest: { ...tally(rest), items: rest.map(restLine) } } : {}) };
      }
    } else if (name === "what-comes-to-mind") {
      const layout = input.layouts[name];
      const people = input.present.filter((p) => nameKey(p) !== nameKey(character.name));
      const cued = [...people, ...(input.cues ?? [])];
      const found = layout === undefined || input.search === undefined ? null : await input.search.candidates(input.user, record, character.id, cued);
      out.push({ name, text: layout === undefined ? "" : comesToMind(record, character, clock, head, cued, found, settings, input.tokens, layout) });
      continue;
    } else if (name === "unprocessed-perceptions") {
      if (own === null) {
        // In full, oldest first, each with its date in story time where the clock shows one.
        const perceptions = listed(untakenPerceptions(record, character.id).map((p) => ({ ...perceptionView({ record }, p), ...datedAt(clock, p.at) })));
        if (perceptions !== undefined) fields = { ...head, perceptions };
      } else {
        // For its own agent, from what the character may know alone: the newest whole, oldest first, within its size, and a line for those that wait.
        const { whole, waiting } = perceived();
        if (whole.length + waiting.length > 0) fields = perceivedFields(whole, waiting);
      }
    } else if (name === "perceived-since") {
      // What reached the character since the stretch its session goes on from (plan 3.2 §6.2), as the character may know it, oldest
      // first. For its own agent, the newest whole within its size, and a line each for the rest with the call that opens it, the newest
      // first as far as an outline's size holds, those not listed counted with the call that reads them. For anyone else, with no size
      // set, or by a layout with no line for the rest, all of it whole.
      const layout = input.layouts[name];
      const since = input.since ?? null;
      const fresh = perceivedSince(reading, character.id, input.tokens, since, input.sinceAt ?? null);
      if (layout !== undefined && fresh.length > 0) {
        // `since` where it was counted from a stretch the line holds; without it, this is a first stretch's: all that is not taken in.
        const top: ViewFields = { ...head, ...(since !== null && record.at.order.has(since) ? { since: true } : {}) };
        const wholeOf = (k: number): ViewFields => ({ ...top, ...(k > 0 ? { perceptions: listed(fresh.slice(fresh.length - k).map((p) => p.view)) } : {}) });
        const most = own === null || !shows(layout, top, "rest", REST_SAMPLE) ? null : own.newlyPerceivedTokens;
        const held = newestWithin(fresh.length, most, (k) => input.tokens(layout.render(wholeOf(k)).text.trimEnd()));
        const rest = fresh.slice(0, fresh.length - held);
        const tally = (list: readonly OwnPerception[]): JsonObject => ({ count: list.length, one: list.length === 1, tokens: list.reduce((sum, p) => sum + p.tokens, 0) });
        const restOf = (k: number): JsonObject => {
          const older = rest.slice(0, rest.length - k);
          return {
            ...tally(rest),
            ...(held > 0 ? { earlier: true } : {}),
            ...(k > 0 ? { items: rest.slice(rest.length - k).map(leafOf) } : {}),
            ...(older.length > 0 ? { older: { ...tally(older), from: older[0]?.item.id ?? "", to: older.at(-1)?.item.id ?? "" } } : {}),
          };
        };
        // Listing one more never takes less room, so how many lines fit is found by halving.
        let lo = 0;
        let hi = rest.length;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (input.tokens(layout.render({ rest: restOf(mid) }).text.trimEnd()) <= settings.outlineTokens) lo = mid;
          else hi = mid - 1;
        }
        fields = { ...wholeOf(held), ...(rest.length > 0 ? { rest: restOf(lo) } : {}) };
      }
    } else if (name === "present") {
      // Who is with the character now, as the stage has them, each with what the character can see of them (`zoom.ts`).
      const people = await presentSeen(reading, character, input.present);
      if (people.length > 0) fields = { ...head, present: listed(people) };
    } else if (name === "carried" || name === "stakes") {
      if (name === "stakes" && (input.layouts.stakes === undefined || (input.own !== undefined && own === null))) continue;
      if (scene === undefined) {
        const ctx = await worldAt(input.store, input.user, input.turn, reading.job, input.chat);
        const intentions = activeIntentions(record, character.id);
        scene = { ctx, intentions, carried: await carriedToward(reading, character, input.present, { ctx, intentions }) };
      }
      const { carried } = scene;
      if (name === "stakes") {
        fields = stakesFields(character, scene);
        if (fields === null) continue;
      } else if (carried.length > 0) {
        fields = {
          ...head,
          people: carried.map((p): JsonObject => ({
            name: character.name,
            who: p.who,
            ...(p.regard !== undefined ? { regard: p.regard } : {}),
            ...(p.wants.length > 0 ? { wants: p.wants.map((w): JsonObject => ({ id: w.id, text: w.text, ...(w.because !== undefined ? { because: w.because } : {}) })) } : {}),
            ...(p.plans.length > 0 ? { plans: p.plans.map((pl): JsonObject => ({ id: pl.id, text: pl.text, ...(pl.because !== undefined ? { because: pl.because } : {}) })) } : {}),
          })),
        };
      }
    } else if (name === "role") {
      // How the character stands in the company, where it is cast: its group, the session that plays it (an extra has none: the gm lane
      // voices it), whether it is parked, how its sheet says it is played off-screen (none: as its casting's dial), and whether it may
      // answer as the reply, which holds only for a character with a session, where `cast.line` is on and its sheet trusts it.
      if (casting !== null) {
        const sheet = await sheetSettings(db, input.user, chats, character.id);
        // The session that plays it (`sessionOf`): its own, or its group's.
        const session = sessionOf(character, casting);
        fields = {
          ...head,
          ...(casting.group !== null ? { group: casting.group } : {}),
          ...(casting.as === "extra"
            ? { voiced: true }
            : { ...(session !== null ? { session: session.key, ...(session.definition === "ensemble" ? { ensemble: true } : {}) } : {}), ...(casting.parked ? { parked: true } : {}), ...(session !== null && settings.line && sheet.line ? { answers: true } : {}) }),
          ...(sheet.offscreen !== null ? { offscreen: sheet.offscreen } : {}),
        };
      }
    } else if (name === "imported") {
      // Whole, word for word, each under its name, until it is marked filed. The older minds pack's notes of the character are one
      // more such file: laid out under their own heading, with the names and dates the world gives them now. For its own agent they
      // are whole as far as its size holds, in the order they were carried, and the others are listed by name and size (plan 3.2
      // §6.4); for anyone else, with no size set, or by a layout with no line for what is listed, every one is whole.
      const waiting = await filesWaiting(reading, character.id, input.tokens);
      const layout = input.layouts[name];
      const mindsCtx = waiting.some((f) => f.text === null) ? await worldAt(input.store, input.user, input.turn, input.job ?? null, input.chat) : null;
      const laid = (whole: readonly OwnFile[]): ViewFields => {
        const files = listed(whole.flatMap((f) => (f.text === null ? [] : [{ file: f.file, text: f.text }])));
        const notes = whole.find((f) => f.text === null);
        const rest = waiting.filter((f) => !whole.includes(f));
        return {
          ...head,
          ...(files !== undefined ? { files } : {}),
          ...(notes !== undefined ? { minds: mindsShown(notes.item.fields.minds as JsonObject, mindsCtx, clock) } : {}),
          ...(rest.length > 0 ? { listed: { count: rest.length, one: rest.length === 1, tokens: rest.reduce((sum, f) => sum + f.tokens, 0), ...filesListed(rest) } } : {}),
        };
      };
      let whole: readonly OwnFile[] = waiting;
      if (own !== null && own.importedTokens !== null && layout !== undefined && shows(layout, head, "listed", LISTED_SAMPLE)) {
        const most = own.importedTokens;
        whole = waiting.reduce<OwnFile[]>((held, file) => (input.tokens(layout.render(laid([...held, file])).text.trimEnd()) <= most ? [...held, file] : held), []);
      }
      if (waiting.length > 0) fields = laid(whole);
    } else if (name === "imported-outline") {
      // The same files, listed: each by its name and its size, and the older minds pack's notes as one more. Their text is the `imported` view's.
      const waiting = await filesWaiting(reading, character.id, input.tokens);
      if (waiting.length > 0) fields = { ...head, ...filesListed(waiting) };
    } else if (name === "relationships:present") {
      const here = new Set(input.present.map(nameKey));
      here.delete(nameKey(character.name));
      // Toward a person by reference: called by the name they have now, whatever the relationship was first written under.
      const ctx = await worldAt(input.store, input.user, input.turn, input.job ?? null, input.chat);
      // A dimension is given as words, so that a 0 shows as one.
      const shown: JsonObject[] = [];
      for (const r of record.of(character.id, "relationship")) {
        const toward = await towardName(db, input.user, chats, ctx, r);
        if (toward !== null && here.has(nameKey(toward))) {
          shown.push({ ...r.fields, with: toward, ...Object.fromEntries(RELATIONSHIP_DIMENSIONS.flatMap((d) => (typeof r.fields[d] === "number" ? [[d, String(r.fields[d])]] : []))) });
        }
      }
      const relationships = listed(shown);
      if (relationships !== undefined) fields = { ...head, relationships };
    } else if (name === "history" || name === "history-outline") {
      // The Author's record of their story, oldest first, each with its date in story time where the clock shows one, and each beat it is linked to with the words for when the story record has for it.
      const rows = record.of(character.id, "history");
      const history = listed(rows.map((h) => ({ ...h.fields, ...datedAt(clock, h.at) })));
      if (history !== undefined) {
        const beats = new Map(((await beatsAt(input.store, input.user, record.at, input.job ?? null)) ?? []).map((b) => [b.id, b.time]));
        for (const [i, item] of history.items.entries()) {
          const ids = rows[i]?.fields.beats;
          const linked = (Array.isArray(ids) ? ids : []).flatMap((id): JsonObject[] => (typeof id === "string" ? [{ id, ...(typeof beats.get(id) === "string" ? { when: beats.get(id) as string } : {}) }] : []));
          if (linked.length > 0) item.linked = linked;
        }
        const layout = input.layouts[name];
        if (name === "history") fields = { ...head, history };
        else if (layout !== undefined) {
          // The outline: the newest entries whole, oldest first, as many as its size holds; the earlier ones counted, with their size and
          // whose they are, for the call that reads them. Showing more never takes less room, so how many fit is found by halving.
          const all = history.items;
          const sizeOf = (item: JsonObject): number => input.tokens(typeof item.text === "string" ? item.text : JSON.stringify(item));
          const shown = (k: number): ViewFields => {
            const earlier = all.slice(0, all.length - k);
            return {
              ...head,
              // The items are laid out already (`listed`, with their beats): the newest `k` of them, as they are.
              ...(k > 0 ? { history: { items: all.slice(all.length - k) } } : {}),
              ...(earlier.length > 0 ? { earlier: { count: earlier.length, one: earlier.length === 1, tokens: earlier.reduce((n, item) => n + sizeOf(item), 0), who: character.name } } : {}),
            };
          };
          let lo = 0;
          let hi = all.length;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (input.tokens(layout.render(shown(mid)).text) <= settings.outlineTokens) lo = mid;
            else hi = mid - 1;
          }
          fields = shown(lo);
        }
      }
    } else if (name === "game-side") {
      // The world's person they are, as the world state holds them, and, for a principal out of view, where it is and what it means
      // to do, as the Author recorded them. For its own agent, what is large of it is closed (plan 3.2 §6.4).
      const side = await sideFields(reading, character);
      const layout = input.layouts[name];
      if (side !== null) fields = { ...head, ...(own !== null && own.foldTokens !== null && layout !== undefined ? foldedSide(side, layout, own.foldTokens, input.tokens) : side) };
    } else if (name === "outline") {
      // The rest of the record (plan 3.2 §6.4): what this reading does not hold whole, each part counted and sized, the perceptions that wait by day and scene.
      const layout = input.layouts[name];
      if (layout !== undefined) {
        const here = new Set(input.present.map(nameKey));
        here.delete(nameKey(character.name));
        const ctx = await worldAt(input.store, input.user, input.turn, input.job ?? null, input.chat);
        const size = (value: JsonValue): number => input.tokens(JSON.stringify(value));
        const absent: { who: string; tokens: number }[] = [];
        for (const r of record.of(character.id, "relationship")) {
          const held = await ownRelationship(reading, ctx, r);
          const who = String(held.with);
          if (who !== "" && !here.has(nameKey(who))) absent.push({ who, tokens: size(held) });
        }
        const { whole, waiting } = input.perceivedApart === true ? { whole: [], waiting: [] } : perceived();
        fields = outlineFields({
          head,
          earlier: waiting,
          held: whole,
          clock,
          sceneOf: (await input.scenes?.([...new Set(waiting.map((p) => perceivedTurn(p.item)))])) ?? new Map(),
          memories: memoriesNow(record, character.id, clock?.now ?? null, settings).map((m) => ({ tier: m.tier, tokens: size(memoryView(m, clock)) })),
          absent,
          knowledge: (await ownKnowledge(reading, character)).map(size),
          history: (await ownHistory(reading, character.id)).map(size),
          // Its old mind files are the `imported` view's to show or list, where that is given beside the outline.
          files: asked.includes("imported") && input.layouts.imported !== undefined ? [] : await filesWaiting(reading, character.id, input.tokens),
          layout,
          most: settings.outlineTokens,
          tokens: input.tokens,
        });
      }
    }
    const layout = input.layouts[name];
    out.push({ name, text: fields === null || layout === undefined ? "" : layout.render(fields).text.trimEnd(), ...(version !== undefined ? { version } : {}) });
  }
  return out;
}

/** A view of those on stage, as given: its name as the guidance named it, and each character's view laid out, one after another. */
export interface CastPresentView {
  name: string;
  text: string;
}

/** A name of `castPresentViews` read: the view, and the casting it is narrowed to (null: everyone on stage); null when it names no view of the cast's. */
function presentView(name: string): { view: CastViewName; casting: Casting | null } | null {
  if (Object.hasOwn(CAST_VIEWS, name)) return { view: name as CastViewName, casting: null };
  const at = name.lastIndexOf(":");
  const view = name.slice(0, at);
  const casting = name.slice(at + 1);
  return at > 0 && Object.hasOwn(CAST_VIEWS, view) && (CASTINGS as readonly string[]).includes(casting) ? { view: view as CastViewName, casting: casting as Casting } : null;
}

/**
 * The cast's views of the characters on stage (plan §7.1, §15.2), for whoever is given them; as the
 * plan has it, the Author: `history` for each one on stage the cast holds, `history:principal` for
 * those cast so, and any other view of `CAST_VIEWS` alike (`imported:supporting`: the old mind files
 * of a supporting character, who has no agent of their own to be given them). Each character's view
 * is laid out by its part, one after another, in the order the stage names them. Which views, of
 * which castings, is the guidance's to name; a name that is none of these is left to others.
 */
export async function castPresentViews(names: readonly string[], input: Omit<CastViewInput, "character">): Promise<CastPresentView[]> {
  const asked = names.flatMap((name) => {
    const read = presentView(name);
    return read === null ? [] : [{ name, ...read }];
  });
  if (asked.length === 0) return [];
  const { db } = input.store;
  const user = input.store.user(input.user);
  const chats = await chatLine(user, input.chat);
  const record = await CastRecord.read(input.store, input.user, await castAt(user, input.chat, input.turn), input.job ?? null);
  // Each character on stage the cast holds, once, in the stage's order, with the casting in force.
  const onStage = new Map<string, Casting | null>();
  for (const said of input.present) {
    const character = await findCharacter(db, input.user, chats, said);
    if (character !== null && !onStage.has(character.id)) onStage.set(character.id, castingInForce(record, character)?.as ?? null);
  }
  const out: CastPresentView[] = [];
  for (const { name, view, casting } of asked) {
    const texts: string[] = [];
    for (const [id, as] of onStage) {
      if (casting !== null && as !== casting) continue;
      const [one] = await castViews([view], { ...input, character: id });
      if (one !== undefined && one.text !== "") texts.push(one.text);
    }
    out.push({ name, text: texts.join("\n\n") });
  }
  return out;
}
