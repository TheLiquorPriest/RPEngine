// One reader over both sources of a chat's lore (plan §9.1, §9.4): the user's Lumiverse books, read
// live and read-only, and the world's own lore, in the chat's world where its path stands. Every
// entry goes by an id that says its source (`ids.ts`), with its title and keys; a world entry also
// says who may know it.
//
// Who may know a world entry is today's own rule, called as it is (`engine/lore.ts` `loreReadable`):
// an entry known only to those who would know it is read by a character once that character knows
// every person and place it links; a secret is read by its holders, gate or no gate, and by no other
// character, ever; an entry an agent wrote that still awaits the user's review is the GM's alone. As
// shipped the lead and the GM read every entry, a world entry marked with who may know it now. The
// character a reader plays is the world's person the cast would find as a secret's holder: the one
// the agent's `plays` names by id or name, else the one named as the cast's character it names is.
// Whoever reads, a book entry is read only from the books the chat reads, as its search reads them.
//
// The search is today's too (`loreSearch`), over both sources at once as today's lore tools search
// (`backend/agents/tools/lore.ts:350-366`): the world's lookup table, aliases, keys, titles and topics,
// then the words of each entry. Where the host keeps the lore search index (`LoreBooks.found`), the books'
// entries it ranks are only those the index finds for the query's words (by their names and by their texts)
// and those the world's lookup table leads the query to: no other entry of a book is read. A book entry is read by a character as today's live lore reads it (`secrets/character.ts`): the entry as
// lore found by its own fields, each secret mark of it its own secret, held by those it names and those the story made holders; a mark a
// character does not hold is left out of what it reads, and an entry it may not know is not there for it.

import { isDeepStrictEqual } from "node:util";
import { checkBytes, type ReadLimits, ReadRefused } from "../app/workers/reads";
import type { LinesPart } from "../app/guidance";
import type { ActivatedLore, LoreEntry, LoreHit, LoreKnowing, LoreQuery, LoreSecret } from "../shared/host-contracts";
import { blankWorld } from "../engine/authoring";
import { leavesOutSecrets } from "../engine/feed";
import { loreReadable, loreSearch, SEARCH_LIMITS, type SearchLimits, STEM_FROM, tableLeads, wordsOf } from "../engine/lore";
import { kindIs } from "../engine/scope";
import { loreGateReader } from "../engine/visibility";
import { initialState } from "../engine/world-state";
import { hashJson } from "../shared/hash";
import type { EntityId } from "../shared/ids";
import { hasOwn } from "../shared/json";
import { bookLoreFieldsOf, engineWroteEntry, loreBooksOf, loreIsSecret, loreSourceOf, secretCopyOf, withoutOldSecrecy } from "../shared/lore";
import { hasSecretMarks, publicText, renderSecretMarks, unreadableMarks, wholeEntrySecret } from "../shared/secret-marks";
import type { NarratorView } from "../shared/narrator-view";
import type { LoreEntryDef, StepPurpose, WorldDoc } from "../shared/world";
import type { LoreScope, LoreSettingsFor } from "./chat-settings";
import { bookEntryId, type EntryNumbers, worldEntryId } from "./ids";
import { foldName, type KeyMatching, LUMIVERSE_KEY_MATCHING } from "./keys";
import type { LoreMap, LoreMapLine } from "./map";
import { KeysSaid, type ScannedMessage, type ScannedTexts } from "./said";
import { AS_CHARACTER, CharacterReads, type HeldSecret, worldWithBooks } from "./secrets/character";
import { HoldersAt, peopleOf } from "./secrets/holders";
import { bookRead, type SecretWords, secretWords } from "./secrets/shown";
import type { ActivatedEntry, LoreBook, LoreBookEntry, LoreBookListing, LoreBooks, LoreGeneration, LoreIndexWord, LoreTurns, LoreWorlds, WorldAt } from "./sources";

/** The lore's settings: the numbers; the stop words and his choice of books are read for the chat (`LoreChatSettings`). */
export interface LoreSettings {
  /** Hits a search gives when the query sets no limit of its own. */
  searchLimit: number;
  /** Characters of an entry's text a hit's snippet keeps on each side of the first word the search matched. */
  snippetChars: number;
  /** Words of its text that title a book entry with no title of its own (today's, `backend/book-lore.ts:26`). */
  titleWords: number;
  /** The shortest term or word a search matches (`engine/lore.ts`). */
  minTerm: number;
  /** The most a word repeated in an entry counts in a search's ranking. */
  wordCap: number;
  /** Entries the lore search index gives a search for each word it asks of a book's names and of its texts, before the search ranks them (`lore.search.candidates`). */
  searchCandidates: number;
  /** Tokens the secrets a character holds may take in what it is given as its own (`lore.held.tokens`). */
  heldBudget: number;
  /** Entries past which the catalogue's deterministic step (title, text, keys, size, activation, revision) runs on a worker thread (`lore.workerCatalogueAt`). */
  workerCatalogueAt: number;
}

export const LORE_DEFAULTS: Readonly<LoreSettings> = Object.freeze({ searchLimit: 20, snippetChars: 80, titleWords: 8, minTerm: SEARCH_LIMITS.minTerm, wordCap: SEARCH_LIMITS.wordCap, searchCandidates: 64, heldBudget: 1600, workerCatalogueAt: 200 });

/** What one call reads of the lore's settings for its chat. */
interface Chosen {
  lore: Readonly<LoreSettings>;
  limits: Readonly<SearchLimits>;
  /** His books: the ids the lore reads of the books the chat reads; null for `auto`, all of them. */
  books: readonly string[] | null;
}

/** Shared for one query only. Each member gets a separate visibility pass. */
export interface SearchRead {
  signal: AbortSignal;
  most: number;
  remaining: number;
  perCall: number;
  books?: LoreBook[];
  rows: Map<string, LoreBookEntry[]>;
  gathered?: Gathered[];
  near?: readonly string[] | null;
  originals: Map<string, LoreBookEntry | null>;
}

function charge(read: SearchRead, value: unknown): void {
  read.signal.throwIfAborted();
  read.remaining -= checkBytes(value, { readBytes: read.remaining });
}

export interface LoreOptions {
  books: LoreBooks;
  worlds: LoreWorlds;
  turns: LoreTurns;
  numbers: EntryNumbers;
  settings?: Partial<LoreSettings>;
  /** What a chat's levels set of the lore's settings, read at each call; absent, only `settings` and every book. */
  settingsFor?: LoreSettingsFor;
  /** The lines of `.prompts/lore-answers.md` in force for a chat, which word a secret in an entry the lead reads; absent, no secret's text is shown. */
  lines?: (at: LoreScope) => Promise<LinesPart | undefined>;
  /** Runs the catalogue's deterministic step somewhere else (a worker thread) when a library is long; absent, it runs where it is asked. */
  away?: (input: CatalogueInput) => Promise<LoreCatalogEntry[]>;
  /** The search by meaning, once the turn lane has one; absent, every hit is by words. */
  meaning?: LoreMeaning;
  /** Only for a disposable worker instance servicing one set of ids, on one snapshot. */
  readBatch?: LoreSources;
}

/**
 * The search by meaning as the lore asks it (plan §9.4, §10.5): the turn lane's index of one vector per entry by id and revision, searched on
 * the user's embedding connection (RPH's one setting `embedding.connection`).
 */
export interface LoreMeaning {
  /** The entries of the chat's lore nearest `text` in meaning, nearest first, by the ids the lore gives them (`e-12`, `w-3`), at most `limit`; null while no embedding connection is set, with nothing sent anywhere. */
  find(at: LoreAt, text: string, limit: number, catalogue?: () => Promise<MeaningDoc[]>): Promise<readonly string[] | null>;
}

/** Whose lore, which chat, and where on its path: at a turn, with what it has staged, else at the head. */
export interface LoreAt {
  user: string;
  chat: string;
  turn?: string;
}

/** What a lore map is built from: the turn, whose tag says what activated, and the messages Lumiverse scans for lore. */
export interface LoreMapAsk extends LoreAt {
  turn: string;
  /** The messages Lumiverse scans for keys, in the path's order, each by id with its marks. */
  messages: readonly ScannedMessage[];
  /** Their texts as Lumiverse scans them: read only for the messages whose keys are not kept at their marks. */
  texts: ScannedTexts;
  /** How the user's Lumiverse matches keys; its defaults when absent. */
  matching?: KeyMatching;
  /** How the asker counts a text's tokens. With it, each entry the map shows says the size of its text as the lead reads it in full (plan 3.2 §7.1); absent, no line says a size. */
  tokens?: (text: string) => number;
}

/** How an entry activated, in the words of the contract; anything else Lumiverse says is left unsaid. */
export const HOWS = ["constant", "keyword", "vector", "sticky"] as const;

/** A world entry an earlier build copied from a book entry: today's lore reads the book entry instead, as its book has it now (`backend/book-lore.ts:296-338`). */
function isCopy(entry: LoreEntryDef): boolean {
  return loreSourceOf(entry.source).kind === "book";
}

/** A world entry's keys: the texts among them. */
function keysOf(entry: LoreEntryDef): string[] {
  return Array.isArray(entry.keys) ? entry.keys.filter((k): k is string => typeof k === "string") : [];
}

/** A world entry's title as today's views give it: its own, else its key. */
function worldTitle(entry: LoreEntryDef, key: string): string {
  return typeof entry.title === "string" && entry.title.trim() !== "" ? entry.title.trim() : key;
}

/** A world entry's revision, as `lore_read`, the catalog and the index give it: what a proposal for it is drafted against, and a write to it checked against. */
export function worldRevision(entry: LoreEntryDef, key: string): string {
  return hashJson([worldTitle(entry, key), keysOf(entry), typeof entry.content === "string" ? entry.content : ""]);
}

/** A book entry's title: its own, else the first words of what anyone may read of its text (or `text`, what the reader may read of it), as today's (`backend/book-lore.ts:28-39`). */
function bookTitle(row: LoreBookEntry, words: number, text = publicText(row.content)): string {
  const comment = row.comment.replace(/\s+/g, " ").trim();
  if (comment !== "") return comment;
  const all = text.replace(/\s+/g, " ").trim().split(" ").filter((w) => w !== "");
  return all.length > words ? `${all.slice(0, words).join(" ")}…` : all.join(" ");
}

/**
 * A book entry as today's search reads it (`backend/book-lore.ts:134-147`, less what holds it back,
 * which is the secrets'): its title, its keys, its secondary keys and today's aliases as other names,
 * today's links, and what anyone may read of its text.
 */
function searchDef(key: string, row: LoreBookEntry, title: string, text: string): LoreEntryDef {
  const fields = bookLoreFieldsOf(row.extensions);
  const aliases = [...new Set([...(fields?.aliases ?? []), ...row.secondaryKeys].map((a) => a.trim()).filter((a) => a !== ""))];
  return { id: key, title, content: text, keys: row.keys.filter((k) => k.trim() !== ""), links: fields?.links ?? [], ...(aliases.length > 0 ? { aliases } : {}) };
}

/**
 * The person of the world `said` names, as the cast finds a secret's holder (`cast/secrets.ts`
 * `personNamed`): the one person with that id, else the one person of that name, names compared as the
 * lore folds them. Null for no one, or for several so named.
 */
function personNamedIn(at: WorldAt, said: string): EntityId | null {
  const people = Object.entries(at.state.entities).filter(([, e]) => kindIs(at.registry, at.world, e.kind, "person"));
  if (people.some(([id]) => id === said.trim())) return said.trim();
  const named = people.filter(([, e]) => foldName(e.name) === foldName(said));
  return named.length === 1 ? (named[0]?.[0] ?? null) : null;
}

/**
 * Who may know an entry, as the lead sees it marked: nothing for an entry anyone may know. A secret with a gate is marked with its gate
 * and whether it holds now; any other entry held to some (a secret with no gate, one awaiting review, one not public) with the people of
 * the world who may know it now, each asked by today's rule as a character. `readers` are those people by name, whichever the mark: an
 * entry that is a secret is held by them.
 */
function knowingOf(at: WorldAt, entry: LoreEntryDef, open: (entry: LoreEntryDef) => boolean, people: readonly EntityId[]): { knowing?: LoreKnowing; readers: string[] } {
  const source = loreSourceOf(entry.source);
  const visibility: unknown = entry.visibility;
  if (!loreIsSecret(entry) && !(source.kind === "ai" && source.status === "pending") && (visibility === undefined || visibility === "public")) return { readers: [] };
  const readers = people.filter((who) => loreReadable(at.registry, at.world, at.state, entry, AS_CHARACTER, false, open, who)).map((who) => at.state.entities[who]?.name ?? who);
  const gate = typeof entry.gate === "string" ? entry.gate.trim() : "";
  return { knowing: loreIsSecret(entry) && gate !== "" ? { by: "gate", gate, open: open(entry) } : { by: "characters", names: readers }, readers };
}

/** Who may know a book entry as the lead sees it marked, by the fields it carries: the same rule as a world entry's, an entry whose marks hold its secrecy asking only for its visibility. */
function bookKnowing(at: WorldAt, open: (entry: LoreEntryDef) => boolean, people: readonly EntityId[], row: LoreBookEntry): { knowing?: LoreKnowing; readers: string[] } {
  const marked = hasSecretMarks(row.content) || unreadableMarks(row.content).length > 0;
  const own = bookLoreFieldsOf(row.extensions);
  const fields = marked ? withoutOldSecrecy(own) : own;
  if (fields === null) return { readers: [] };
  const def: LoreEntryDef = {
    id: `${row.book}/${row.id}`,
    title: "",
    content: "",
    keys: [],
    links: fields.links ?? [],
    ...(fields.secret === undefined ? {} : { secret: fields.secret }),
    ...(fields.gate === undefined ? {} : { gate: fields.gate }),
    ...(fields.holders === undefined ? {} : { holders: fields.holders }),
    ...(fields.visibility === undefined ? {} : { visibility: fields.visibility }),
  };
  return knowingOf(at, def, open, people);
}

function worldEntry(at: WorldAt, n: number, key: string, entry: LoreEntryDef, held?: { knowing?: LoreKnowing; readers: string[] }): LoreEntry {
  const title = worldTitle(entry, key);
  const keys = Array.isArray(entry.keys) ? entry.keys.filter((k): k is string => typeof k === "string") : [];
  const content = typeof entry.content === "string" ? entry.content : "";
  const id = worldEntryId(n);
  return {
    id,
    source: at.world.name,
    title,
    keys,
    text: publicText(content),
    revision: worldRevision(entry, key),
    ...(held?.knowing ? { knowing: held.knowing } : {}),
    ...(held !== undefined && loreIsSecret(entry) ? { secrets: [{ id, heldBy: held.readers }] } : {}),
  };
}

/** A book entry as `lore_read` gives it: its revision is Lumiverse's own, the one the catalog, the batch, the index and the map give. `read` is its text with its secrets worded as such, and the secrets. */
function bookEntry(n: number, row: LoreBookEntry, book: LoreBook, title: string, read: { text: string; secrets: LoreSecret[] }, knowing?: LoreKnowing): LoreEntry {
  const keys = row.keys.filter((k) => k.trim() !== "");
  return { id: bookEntryId(n), source: book.name, title, keys, text: read.text, revision: String(row.revision), ...(knowing ? { knowing } : {}), ...(read.secrets.length > 0 ? { secrets: read.secrets } : {}) };
}

/** The words around the first of `words` in `text`, each side cut at a word; the start of the text where none of them is in it. */
function snippetOf(text: string, words: readonly string[], room: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  // `wordsOf` gives letters and digits only, so the words go into the pattern as they are.
  const found = words.length > 0 ? new RegExp(words.join("|"), "iu").exec(flat) : null;
  const at = found?.index ?? 0;
  const end = found ? at + found[0].length : 0;
  let from = Math.max(0, at - room);
  let to = Math.min(flat.length, end + (found ? room : 2 * room));
  if (from > 0) {
    const space = flat.indexOf(" ", from);
    if (space >= 0 && space < at) from = space + 1;
  }
  if (to < flat.length) {
    const space = flat.lastIndexOf(" ", to);
    if (space > end) to = space;
  }
  return `${from > 0 ? "…" : ""}${flat.slice(from, to)}${to < flat.length ? "…" : ""}`;
}

/** What a search found, before its book entries are numbered. */
type Found = { kind: "world"; key: string; source: string; title: string; text: string } | { kind: "book"; entry: string; source: string; title: string; text: string };

/** An entry of the chat's lore as today's lore reads it, with what any reader may read of its text. */
type Gathered = { kind: "world"; key: string; entry: LoreEntryDef; source: string; title: string; text: string } | { kind: "book"; book: LoreBook; row: LoreBookEntry; title: string; text: string };

/** An entry of the chat's lore as it is held, before its title and the text any reader may read of it are worked out. */
type Raw = { kind: "world"; key: string; entry: LoreEntryDef; source: string } | { kind: "book"; book: LoreBook; row: LoreBookEntry };

/** Whether two gatherings hold the same entries in the same order: each world entry the same of its document, each book entry the same row of the same book. */
function sameRaw(a: readonly Raw[], b: readonly Raw[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      if (x.kind === "world") return y?.kind === "world" && y.key === x.key && y.entry === x.entry && y.source === x.source;
      return y?.kind === "book" && y.row === x.row && y.book.id === x.book.id && y.book.name === x.book.name;
    })
  );
}

/**
 * How an entry comes into play by itself: a book entry by Lumiverse's ways (always, by its keys, by
 * meaning); a world entry by its keys, in the lore map. None for one that never does (switched off,
 * or a world entry with no keys).
 */
export type LoreActivation = "constant" | "keyword" | "vector";

/** An entry of a chat's lore as the database holds it now (plan §9.1): read at once, never by a run. */
export interface LoreCatalogEntry {
  /** RPE's id: `e-` or `w-` and its number. */
  id: string;
  /** For a world entry, its world's id, which its key is unique in; '' for a book entry, whose number is the user's for good. */
  world: string;
  /** Its book's name, or its world's. */
  source: string;
  /** Its book's id in Lumiverse; null for a world entry. */
  book: string | null;
  /** A world entry's key in its world, which the world's own pins name it by; null for a book entry. */
  key: string | null;
  /** Lumiverse's id of a book entry, which a pin of its book names it by; null for a world entry. */
  lumiverse: string | null;
  title: string;
  keys: string[];
  /** Characters in its text as Lumiverse holds it. */
  size: number;
  activation: LoreActivation[];
  /** Lumiverse's revision of a book entry; for a world entry, a hash of its title, keys and text. */
  revision: string;
  /** What any reader may read of its text. */
  text: string;
}

function bookActivation(row: LoreBookEntry): LoreActivation[] {
  if (row.disabled) return [];
  if (row.constant) return ["constant"];
  return [...(row.keys.some((k) => k.trim() !== "") ? (["keyword"] as const) : []), ...(row.vectorized ? (["vector"] as const) : [])];
}

/** The words of a text as a search reads them: lowercase letters and digits, each run of anything else a break. */
function plainWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w !== "");
}

/** What the catalogue is made from: each entry of the chat's lore with its number, as it is held. Plain data, so a thread may be handed it. */
export interface CatalogueInput {
  /** The chat's world's id; '' for none. */
  world: string;
  /** Words of its text that title a book entry with no title of its own. */
  titleWords: number;
  entries: CatalogueRow[];
}

/** One entry of `CatalogueInput`: a world entry by its key, or a book entry by its row, with its number. */
export type CatalogueRow = { kind: "world"; n: number; key: string; entry: LoreEntryDef; source: string } | { kind: "book"; n: number; book: { id: string; name: string }; row: LoreBookEntry };

/**
 * The catalogue's deterministic part (plan §9.1): each entry's id, book, title, keys, size, how it activates, revision and the text
 * any reader may read of it, worked out from the rows alone. It reads nothing and writes nothing, so it runs as well on a thread.
 */
export function catalogueOf(input: CatalogueInput): LoreCatalogEntry[] {
  return input.entries.map((e): LoreCatalogEntry => {
    if (e.kind === "world") {
      const content = typeof e.entry.content === "string" ? e.entry.content : "";
      const keys = keysOf(e.entry);
      // The revision `lore_read` gives the same entry (`worldEntry`).
      return { id: worldEntryId(e.n), world: input.world, source: e.source, book: null, key: e.key, lumiverse: null, title: worldTitle(e.entry, e.key), keys, size: content.length, activation: keys.some((k) => k !== "") ? ["keyword"] : [], revision: worldRevision(e.entry, e.key), text: publicText(content) };
    }
    const text = publicText(e.row.content);
    return { id: bookEntryId(e.n), world: "", source: e.book.name, book: e.book.id, key: null, lumiverse: e.row.id, title: bookTitle(e.row, input.titleWords, text), keys: e.row.keys.filter((k) => k.trim() !== ""), size: e.row.content.length, activation: bookActivation(e.row), revision: String(e.row.revision), text };
  });
}

type Address = { world: string | null; key: string };
export type Ranked = Address & Pick<LoreHit, "source" | "title" | "snippet">;
type MeaningDoc = Pick<LoreCatalogEntry, "id" | "revision" | "title" | "text">;
export type DocumentRow = Address & Omit<MeaningDoc, "id">;

export interface LoreSources {
  settings: Readonly<LoreSettings>;
  search: Readonly<SearchLimits>;
  plan?: { generation: LoreGeneration | null; only: readonly string[] | null; named: string[] | null; restricted: boolean };
  lines?: Omit<LinesPart, "line">;
  books: LoreBook[];
  rows: LoreBookEntry[];
  originals: LoreBookEntry[];
}

export class Lore {
  private readonly books: LoreBooks;
  private readonly readBatch: { books: Map<string, LoreBook>; rows: Map<string, LoreBookEntry>; doc?: Promise<WorldDoc> } | undefined;
  private readonly searchLimits: Readonly<SearchLimits> | undefined;
  private readonly worlds: LoreWorlds;
  private readonly turns: LoreTurns;
  private readonly numbers: EntryNumbers;
  private readonly settings: Readonly<LoreSettings>;
  private readonly settingsFor: LoreSettingsFor | undefined;
  private readonly lines: LoreOptions["lines"];
  private readonly away: LoreOptions["away"];
  private readonly meaning: LoreOptions["meaning"];
  private blank: WorldAt | null = null;
  /** The world's keys found in each chat's scanned messages, message by message. */
  readonly #said = new KeysSaid();
  /**
   * By user and chat: the chat's last catalogue, with what it was made from: its world, the words that title an entry, and every entry
   * as it was gathered (a world entry of the world's document, a book entry the same row the host gave). The host gives the same row
   * while its book stands as it was read, so the same rows say truly that the catalogue would be made the same again.
   */
  readonly #catalogues = new Map<string, { world: string; titleWords: number; from: readonly Raw[]; catalogue: readonly LoreCatalogEntry[] }>();

  constructor(options: LoreOptions) {
    this.books = options.books;
    this.searchLimits = options.readBatch?.search;
    if (options.readBatch) this.readBatch = {
      books: new Map(options.readBatch.books.map((book) => [book.id, book])),
      rows: new Map(options.readBatch.rows.map((row) => [row.id, row])),
    };
    this.worlds = options.worlds;
    this.turns = options.turns;
    this.numbers = options.numbers;
    this.settings = Object.freeze({ ...LORE_DEFAULTS, ...options.settings });
    this.settingsFor = options.settingsFor;
    this.lines = options.lines;
    this.away = options.away;
    this.meaning = options.meaning;
  }

  /**
   * What the lore reads for this chat: its levels' settings over the global ones the lore was made with, as they stand now (a change
   * applies at the chat's next call, no restart). Without a reader of levels, the settings it was made with, and every book.
   */
  private async settingsOf(at: LoreAt): Promise<Chosen> {
    const chat = await this.settingsFor?.(at);
    return { lore: { ...this.settings, ...chat?.lore }, limits: chat?.search ?? this.searchLimits ?? { minTerm: this.settings.minTerm, wordCap: this.settings.wordCap, stopWords: SEARCH_LIMITS.stopWords }, books: chat?.books ?? null };
  }

  /** Capture the host-only inputs once for all members. Restricted readings need the whole
   * allowed set to detect secret twins. Never project a partial set when it is too large. */
  async readSources(at: LoreAt, ids: readonly string[] | null, restricted: boolean, limits: ReadLimits, signal: AbortSignal, mounted: boolean): Promise<LoreSources> {
    const chosen = await this.settingsOf(at);
    signal.throwIfAborted();
    const part = await this.lines?.(at);
    const inputs: LoreSources = { settings: chosen.lore, search: chosen.limits, books: [], rows: [], originals: [] };
    if (part) {
      const { line: _, ...lines } = part;
      inputs.lines = lines;
    }
    checkBytes(inputs, limits);
    const named = new Set<string>();
    for (const [i, id] of (ids ?? []).entries()) {
      if (i > 0 && i % limits.readSources === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      signal.throwIfAborted();
      const ref = await this.numbers.refOf(at.user, id);
      signal.throwIfAborted();
      if (ref?.kind !== "book") continue;
      const entry = await this.numbers.entry(at.user, ref.n);
      if (entry !== null) named.add(entry);
    }
    if ((ids !== null && !named.size) || chosen.books?.length === 0) return inputs;
    const include = restricted || ids === null ? null : [...named];
    if (mounted) {
      const generation = at.turn === undefined ? null : await this.turns.generation?.(at.user, at.chat, at.turn) ?? null;
      inputs.plan = { generation, only: chosen.books, named: include, restricted };
      return inputs;
    }
    return this.loadBooks(at, inputs, chosen.books, include, restricted, limits, signal);
  }

  /** The turn's saved speaker and persona and the user's book selection may change independently of a fold. */
  async validateSources(at: LoreAt, sources: LoreSources, signal: AbortSignal): Promise<void> {
    const { plan } = sources;
    if (!plan) return;
    const chosen = await this.settingsOf(at);
    signal.throwIfAborted();
    const generation = at.turn === undefined ? null : await this.turns.generation?.(at.user, at.chat, at.turn) ?? null;
    signal.throwIfAborted();
    if (!isDeepStrictEqual(chosen.books, plan.only) || !isDeepStrictEqual(generation, plan.generation)) throw new ReadRefused("stale");
  }

  async loadBooks(at: LoreAt, inputs: LoreSources, only: readonly string[] | null, include: readonly string[] | null,
    restricted: boolean, limits: ReadLimits, signal: AbortSignal, host = this.books): Promise<LoreSources> {
    const named = include && new Set(include);
    signal.throwIfAborted();
    const world = await this.worldAtOffThread(at);
    signal.throwIfAborted();
    inputs.books = await this.booksOf(at, world, only, { most: limits.readSources, signal, ...(inputs.plan && { generation: inputs.plan.generation }) }, host);
    let left = limits.readBytes - checkBytes(inputs, limits);
    const originals = new Map<string, string>();
    const add = (row: LoreBookEntry, target: LoreBookEntry[]) => {
      left -= checkBytes(row, { readBytes: left });
      target.push(row);
    };
    // A lookup by entry id alone can make the HTTP adapter walk every book the user owns.
    // Walk only the allowed books and keep only requested rows for an unrestricted reader.
    const held = new Set<string>();
    for (const book of inputs.books) {
      signal.throwIfAborted();
      const rows = await host.entries(at.user, book.id);
      signal.throwIfAborted();
      for (const [i, row] of rows.entries()) {
        if (i > 0 && i % limits.readSources === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          signal.throwIfAborted();
        }
        if (named && !named.has(row.id)) continue;
        if (row.book !== book.id || held.has(row.id)) throw new ReadRefused("stale");
        held.add(row.id);
        add(row, inputs.rows);
        const copy = restricted && secretCopyOf(row.extensions);
        if (copy && !hasSecretMarks(row.content)) {
          const split = copy.entry.indexOf("/");
          const id = copy.entry.slice(split + 1);
          const source = copy.entry.slice(0, split);
          if (split <= 0 || !id) continue;
          if (originals.has(id) && originals.get(id) !== source) throw new ReadRefused("stale");
          originals.set(id, source);
        }
      }
      if (named && named.size === held.size) break;
    }
    for (const id of held) originals.delete(id);
    if (originals.size > limits.readSources) throw new ReadRefused("oversized");
    for (const [id, book] of originals) {
      signal.throwIfAborted();
      const row = await host.entry(at.user, id, book);
      signal.throwIfAborted();
      if (row === null) continue;
      if (row.id !== id || row.book !== book) throw new ReadRefused("stale");
      add(row, inputs.originals);
    }
    return inputs;
  }

  /** Entries in full, in the order asked, as the lead and the GM read them: every entry, a world entry marked with who may know it. An id that names nothing is left out. */
  read(at: LoreAt, ids: readonly string[]): Promise<LoreEntry[]> {
    return this.entries(at, ids);
  }

  /**
   * The entries asked for that the character a reader plays may know, in the order asked: a world entry or a book entry, each as today's
   * rule lets that character read it (a book entry's marks only where it holds them). `plays` is who the reader plays as it was
   * started (`personPlayed`); one that names no one in the chat's world reads nothing.
   */
  readAs(at: LoreAt, plays: string, ids: readonly string[]): Promise<LoreEntry[]> {
    return this.entries(at, ids, plays);
  }

  /** Every entry of the chat's books and its world that the query finds, best first, as the lead and the GM search. */
  search(at: LoreAt, query: LoreQuery, read?: SearchRead): Promise<LoreHit[]> {
    return this.find(at, query, undefined, undefined, read);
  }

  /** The entries of the chat's world and books that the query finds and the character a reader plays (`readAs`) may know, best first. */
  searchAs(at: LoreAt, plays: string, query: LoreQuery, read?: SearchRead): Promise<LoreHit[]> {
    return this.find(at, query, plays, undefined, read);
  }

  /**
   * Reads entries under the chat's narrator secret rules (`secrets.narrator.knowledge`,
   * `secrets.narrator.secrets`, patch 4.01 task 4.59 (f)) for any writer of the telling — the
   * narrator, or the Author or a played character/ensemble when writing the reply.
   */
  readAsNarrator(at: LoreAt, ids: readonly string[], view: NarratorView, plays?: string): Promise<LoreEntry[]> {
    if (!leavesOutSecrets(view)) return plays === undefined ? this.read(at, ids) : this.readAs(at, plays, ids);
    return this.entries(at, ids, plays, view);
  }

  /**
   * Searches lore under the chat's narrator secret rules (`4.59 (f)`), filtering hidden entries and
   * secrets BEFORE ranking and semantic search so nothing hidden leaks through hits or snippets.
   */
  searchAsNarrator(at: LoreAt, query: LoreQuery, view: NarratorView, plays?: string, read?: SearchRead): Promise<LoreHit[]> {
    return this.find(at, query, plays, leavesOutSecrets(view) ? view : undefined, read);
  }

  /**
   * The world's person a reader plays, by `plays` as the agent was started, found as the cast finds a
   * secret's holder: the person of the chat's world it names by id or by name; else the one named as
   * the cast's character it names is (`LoreWorlds.castName`). Null when it names no one there, or several.
   * `world` is the chat's world at `at`, where the caller has read it already.
   */
  async personPlayed(at: LoreAt, plays: string, preReadWorld?: WorldAt | null): Promise<{ id: EntityId; name: string } | null> {
    const world = preReadWorld !== undefined ? preReadWorld : await this.worlds.at(at.user, at.chat, at.turn);
    return world === null ? null : await this.personIn(at, world, plays);
  }

  /** Async off-thread version of `personPlayed` so cold world folds never run on RPE's main thread. */
  async personPlayedOffThread(at: LoreAt, plays: string): Promise<{ id: EntityId; name: string } | null> {
    const world = await this.worldAtOffThread(at);
    return world === null ? null : await this.personIn(at, world, plays);
  }

  /** The name of the cast's character `said` names (its id or its name), in the chat or one it was branched from; null for none. Its person in the world, where it is one, is `personPlayed`. */
  async castName(at: LoreAt, said: string): Promise<string | null> {
    return (await this.worlds.castName?.(at.user, at.chat, said)) ?? null;
  }

  private async personIn(at: LoreAt, world: WorldAt, plays: string): Promise<{ id: EntityId; name: string } | null> {
    let id = personNamedIn(world, plays);
    if (id === null) {
      const name = (await this.worlds.castName?.(at.user, at.chat, plays)) ?? null;
      if (name !== null) id = personNamedIn(world, name);
    }
    return id === null ? null : { id, name: world.state.entities[id]?.name ?? id };
  }

  /** The entries Lumiverse activated for the prompt of `at.turn`, in its order; none for no turn, or a turn with no tag. */
  async activated(at: LoreAt): Promise<ActivatedLore[]> {
    if (at.turn === undefined) return [];
    const entries = await this.turns.activated(at.user, at.chat, at.turn);
    return entries === null ? [] : this.named(at.user, entries, (await this.settingsOf(at)).lore.titleWords);
  }

  /**
   * The lore map's first form for a turn (`map.ts`): what activated for its prompt, and the world's
   * entries whose keys come up in `ask.messages`, matched as Lumiverse matches keys. The index's
   * `LoreIndex.loreMap` builds the map in full on it.
   */
  async loreMap(ask: LoreMapAsk): Promise<LoreMap> {
    const activated = (await this.turns.activated(ask.user, ask.chat, ask.turn)) ?? [];
    const inPrompt = (await this.named(ask.user, activated, (await this.settingsOf(ask)).lore.titleWords)).map(({ id, title, source, how }): LoreMapLine => ({ id, title, source, ...(how !== undefined ? { how } : {}) }));
    const at = await this.worldAtOffThread(ask);
    if (at === null) return { inPrompt, world: [] };
    // Every world key, looked for in each message once: what was found in a message is kept at its marks, and only the messages new
    // since, and the keys gained, are looked through again.
    const candidates = Object.entries(at.world.lore).filter(([key, entry]) => hasOwn(at.world.lore, key) && !isCopy(entry));
    const said = await this.#said.found(`${ask.user}\u0000${ask.chat}`, ask.messages, ask.texts, ask.matching ?? LUMIVERSE_KEY_MATCHING, candidates.flatMap(([, entry]) => keysOf(entry)));
    const matched = candidates.filter(([, entry]) => keysOf(entry).some((k) => said.has(k)));
    const numbers = await this.numbers.ofWorld(ask.user, at.world.id, matched.map(([key]) => key));
    const world = matched.flatMap(([key, entry]): LoreMapLine[] => {
      const n = numbers.get(key);
      return n === undefined ? [] : [{ id: worldEntryId(n), title: worldTitle(entry, key) }];
    });
    return { inPrompt, world };
  }

  /** The chat's world where `at` stands, with the Author's horizon there; null for a chat with no world. */
  worldAt(at: LoreAt): Promise<WorldAt | null> {
    return this.worlds.at(at.user, at.chat, at.turn);
  }

  /** Off-thread world read for async lore operations so folds never stall the main thread. */
  async worldAtOffThread(at: LoreAt): Promise<WorldAt | null> {
    return this.worlds.atOffThread !== undefined ? await this.worlds.atOffThread(at.user, at.chat, at.turn) : await this.worlds.at(at.user, at.chat, at.turn);
  }

  /** Every book of the user's, as his choice of books (`lore.books`) lists them; none where the host lists none. */
  async bookList(at: LoreAt): Promise<LoreBookListing[]> {
    return (await this.books.list?.(at.user, at.chat)) ?? [];
  }

  /**
   * The text of one of the user's book entries as any reader may read it: by its id in Lumiverse, or RPE's (`e-12`). Null for no
   * such entry, or one with no text. Used for his own lore index entry, whose text heads `LORE-INDEX.md`.
   */
  async bookText(at: LoreAt, id: string): Promise<string | null> {
    const ref = await this.numbers.refOf(at.user, id);
    const lumiverse = ref === null ? id : ref.kind === "book" ? await this.numbers.entry(at.user, ref.n) : null;
    const row = lumiverse === null ? null : await this.books.entry(at.user, lumiverse);
    const text = row === null ? "" : publicText(row.content).trim();
    return text === "" ? null : text;
  }

  /**
   * Filters a book entry's text for a writer of the telling when `leavesOutSecrets(view)` is true:
   * - `knowledge === "pov"`: only what `world.pov` (and `asBookReads` when a played character writes) may read;
   * - `knowledge === "scene"` with `secrets === "omit"`: public text stands, while whole-entry secrets,
   *   inline secret marks, and legacy secret entries kept from `world.pov` are omitted (intersected with `asBookReads`).
   * Fails closed when the chat has no world: strips all secret marks and omits whole-entry/legacy secrets.
   */
  private narratorBookText(row: LoreBookEntry, view: NarratorView, povBookReads: CharacterReads | null, asBookReads: CharacterReads | null): string | null {
    const whole = wholeEntrySecret(row.content);
    const hasMarks = hasSecretMarks(row.content) || unreadableMarks(row.content).length > 0;
    const own = bookLoreFieldsOf(row.extensions);
    const legacySecret = !hasMarks && ((own !== null && loreIsSecret(own)) || secretCopyOf(row.extensions) !== null);
    if (povBookReads === null) {
      if (whole !== null || legacySecret) return null;
      const pub = publicText(row.content).trim();
      return pub === "" ? null : pub;
    }
    if (whole !== null) {
      if (povBookReads.bookText(row) === null) return null;
      if (asBookReads !== null && asBookReads.bookText(row) === null) return null;
      return whole.text;
    }
    if (view.knowledge === "pov") {
      if (asBookReads === null) return povBookReads.bookText(row);
      if (!hasMarks) return povBookReads.bookText(row) !== null ? asBookReads.bookText(row) : null;
      const kept = new Map<number, string>();
      renderSecretMarks(row.content, (mark, n) => {
        if (povBookReads.readableMark(row, n) && asBookReads.readableMark(row, n)) kept.set(n, mark.text);
        return "";
      });
      if (povBookReads.readableOwn(row) && asBookReads.readableOwn(row)) {
        const rendered = renderSecretMarks(row.content, (_m, n) => kept.get(n) ?? "");
        return rendered.trim() === "" ? null : rendered;
      }
      return kept.size === 0 ? null : [...kept.values()].join("\n\n");
    }
    // `knowledge === "scene"` and `secrets === "omit"`: public text stands; secrets kept from `world.pov` are omitted.
    if (hasMarks) {
      const kept = new Map<number, string>();
      renderSecretMarks(row.content, (mark, n) => {
        if (povBookReads.readableMark(row, n) && (asBookReads === null || asBookReads.readableMark(row, n))) kept.set(n, mark.text);
        return "";
      });
      const ownAllowed = asBookReads === null || asBookReads.readableOwn(row);
      if (ownAllowed) {
        const rendered = renderSecretMarks(row.content, (_m, n) => kept.get(n) ?? "");
        return rendered.trim() === "" ? null : rendered;
      }
      return kept.size === 0 ? null : [...kept.values()].join("\n\n");
    }
    if (legacySecret) {
      if (povBookReads.bookText(row) === null) return null;
      return asBookReads === null ? povBookReads.bookText(row) : asBookReads.bookText(row);
    }
    return asBookReads === null ? publicText(row.content) : asBookReads.bookText(row);
  }

  /** Whether a world lore entry is readable by a telling writer under `view` (with `leavesOutSecrets(view)` true). */
  private narratorWorldReadable(key: string, entry: LoreEntryDef, view: NarratorView, povReads: CharacterReads | null, asReads: CharacterReads | null): boolean {
    if (asReads !== null && !asReads.readable(key, entry)) return false;
    if (view.knowledge === "pov") return povReads !== null && povReads.readable(key, entry);
    if (loreIsSecret(entry)) return povReads !== null && povReads.readable(key, entry);
    return true;
  }

  private async entries(at: LoreAt, ids: readonly string[], plays?: string, narrator?: NarratorView, budget?: SearchRead): Promise<LoreEntry[]> {
    const s = await this.settingsOf(at);
    budget?.signal.throwIfAborted();
    const refs = await Promise.all(ids.map((id) => this.numbers.refOf(at.user, id)));
    // The book entries a reader names are the ones bound to a character or attached for it: read as it may know them, switched off or not.
    const namedEntries = await Promise.all(refs.map((ref) => (ref?.kind === "book" ? this.numbers.entry(at.user, ref.n) : Promise.resolve(null))));
    const named = new Set(namedEntries.filter((id): id is string => id !== null));
    const omitSecrets = narrator !== undefined && leavesOutSecrets(narrator);
    const world = plays !== undefined || omitSecrets || refs.some((ref) => ref !== null) ? await this.worldAtOffThread(at) : null;
    const as = plays === undefined || world === null ? undefined : (await this.personIn(at, world, plays))?.id;
    if (plays !== undefined && as === undefined) return [];
    const pov = world?.world.pov ?? null;
    const open = world === null ? null : loreGateReader(world.registry, world.world, world.state);
    // A book entry is read only from a book the chat reads, as its search reads them: the chat's books are read once a call, each with
    // its entries (as the host holds them while the book stands), and an entry is found among them by its id.
    let read: Promise<{ books: Map<string, LoreBook>; rows: Map<string, LoreBookEntry> }> | null = null;
    let people: EntityId[] | null = null;
    // What a character reads: the world's own entries as it may know them, and its books' as lore.
    let holders: HoldersAt | null | undefined;
    let reads: CharacterReads | undefined;
    let povReads: CharacterReads | null | undefined;
    let bookReads: Promise<CharacterReads> | undefined;
    let povBookReads: Promise<CharacterReads> | undefined;
    // What the lead reads of a book entry's secrets: how a secret is worded in a text.
    let words: SecretWords | undefined;
    const out: LoreEntry[] = [];
    for (const ref of refs) {
      if (ref?.kind === "world") {
        const numbered = await this.numbers.worldEntry(at.user, ref.n);
        // A world entry is read from the chat's own world only, as a book entry is read only from a book the chat reads.
        const key = world !== null && numbered?.world === world.world.id ? numbered.key : null;
        const entry = world !== null && key !== null && hasOwn(world.world.lore, key) ? world.world.lore[key] : undefined;
        if (world === null || open === null || key === null || entry === undefined || isCopy(entry)) continue;
        if (omitSecrets && narrator !== undefined) {
          holders ??= new HoldersAt(world);
          if (povReads === undefined) povReads = pov === null ? null : new CharacterReads(world, world.world, pov, holders);
          if (as !== undefined && reads === undefined) reads = new CharacterReads(world, world.world, as, holders);
          if (this.narratorWorldReadable(key, entry, narrator, povReads, reads ?? null)) out.push(worldEntry(world, ref.n, key, entry));
        } else if (as === undefined) {
          people ??= peopleOf(world);
          out.push(worldEntry(world, ref.n, key, entry, knowingOf(world, entry, open, people)));
        } else {
          holders ??= new HoldersAt(world);
          reads ??= new CharacterReads(world, world.world, as, holders);
          if (reads.readable(key, entry)) out.push(worldEntry(world, ref.n, key, entry));
        }
      } else if (ref?.kind === "book") {
        const id = await this.numbers.entry(at.user, ref.n);
        read ??= this.readBatch ? Promise.resolve(this.readBatch) : this.booksOf(at, world, s.books, budget).then(async (list) => {
          const rows = await this.rowsOf(at, list, budget);
          return { books: new Map(list.map((b) => [b.id, b])), rows: new Map(rows.flat().map((r) => [r.id, r])) };
        });
        const chat = await read;
        const row = id === null ? undefined : chat.rows.get(id);
        const book = row === undefined ? undefined : chat.books.get(row.book);
        if (row === undefined || book === undefined) continue;
        if (omitSecrets && narrator !== undefined) {
          let resolvedPovBooks: CharacterReads | null = null;
          let resolvedAsBooks: CharacterReads | null = null;
          if (world !== null) {
            holders ??= new HoldersAt(world);
            if (pov !== null) {
              povBookReads ??= this.bookReads(at, world, s, pov, holders, undefined, named, budget);
              resolvedPovBooks = await povBookReads;
            }
            if (as !== undefined) {
              bookReads ??= this.bookReads(at, world, s, as, holders, undefined, named, budget);
              resolvedAsBooks = await bookReads;
            }
          }
          const text = this.narratorBookText(row, narrator, resolvedPovBooks, resolvedAsBooks);
          if (text !== null) out.push(bookEntry(ref.n, row, book, bookTitle(row, s.lore.titleWords, text), { text, secrets: [] }));
          continue;
        }
        if (as !== undefined) {
          if (world === null) continue;
          holders ??= new HoldersAt(world);
          bookReads ??= this.bookReads(at, world, s, as, holders, undefined, named, budget);
          const text = (await bookReads).bookText(row);
          if (text !== null) out.push(bookEntry(ref.n, row, book, bookTitle(row, s.lore.titleWords, text), { text, secrets: [] }));
          continue;
        }
        words ??= secretWords(await this.lines?.({ user: at.user, chat: at.chat }));
        if (holders === undefined) holders = world === null ? null : new HoldersAt(world);
        people ??= world === null ? [] : peopleOf(world);
        const knowing = world === null || open === null ? undefined : bookKnowing(world, open, people, row).knowing;
        out.push(bookEntry(ref.n, row, book, bookTitle(row, s.lore.titleWords), bookRead(row, bookEntryId(ref.n), holders, words), knowing));
      }
    }
    return out;
  }

  private async find(at: LoreAt, query: LoreQuery, plays?: string, narrator?: NarratorView, read?: SearchRead): Promise<LoreHit[]> {
    const result = await this.rank(at, query, plays, narrator, read);
    if (result === null) return [];
    const { ranked, limit, s } = result;
    const ids = await this.number(at, ranked, read?.signal);
    const words = ranked.map(({ source, title, snippet }, i): LoreHit => ({ id: ids[i]!, source, title, snippet, how: "words" }));
    return [...words, ...(await this.byMeaning(at, query, plays, s, limit, words, narrator, read))];
  }

  /** Ranking needs no writer. Allocate durable numbers only for visible results back on the host. */
  async rank(at: LoreAt, query: LoreQuery, plays?: string, narrator?: NarratorView, read?: SearchRead) {
    const s = await this.settingsOf(at);
    read?.signal.throwIfAborted();
    const limit = Math.min(read?.perCall ?? Infinity, Math.max(0, Math.floor(query.limit ?? s.lore.searchLimit)));
    const world = await this.worldAtOffThread(at);
    const as = plays === undefined || world === null ? undefined : (await this.personIn(at, world, plays))?.id;
    if (limit === 0 || (plays !== undefined && as === undefined)) return null;
    const omitSecrets = narrator !== undefined && leavesOutSecrets(narrator);
    const pov = world?.world.pov ?? null;
    const asked = (source: string): boolean => query.sources === undefined || query.sources.includes(source);
    const lore: Record<string, LoreEntryDef> = {};
    const found = new Map<string, Found>();
    // A character reads the world's entries as it may know them, with the secrets the story made it a holder of, and its books' as lore.
    const holders = (as === undefined && !omitSecrets) || world === null ? null : new HoldersAt(world);
    const reads = as === undefined || world === null || holders === null ? null : new CharacterReads(world, world.world, as, holders);
    const povReads = !omitSecrets || pov === null || world === null || holders === null ? null : new CharacterReads(world, world.world, pov, holders);
    read?.signal.throwIfAborted();
    const gathered = read?.gathered ?? await this.gather(at, world, asked, s, query.text, read);
    if (read) read.gathered = gathered;
    // Where the index found the books' entries, a character reads them as lore among those alone.
    const rows = this.books.found === undefined ? undefined : gathered.flatMap((g) => (g.kind === "book" ? [g.row] : []));
    const bookReads = as === undefined || world === null || holders === null ? null : await this.bookReads(at, world, s, as, holders, rows, undefined, read);
    const povBookReads = !omitSecrets || pov === null || world === null || holders === null ? null : await this.bookReads(at, world, s, pov, holders, rows, undefined, read);
    read?.signal.throwIfAborted();
    for (const g of gathered) {
      if (g.kind === "world") {
        if (omitSecrets && narrator !== undefined) {
          if (!this.narratorWorldReadable(g.key, g.entry, narrator, povReads, reads)) continue;
          const entry = povReads !== null && narrator.knowledge === "pov" ? povReads.view(g.key, g.entry) : reads !== null ? reads.view(g.key, g.entry) : g.entry;
          const cleaned: LoreEntryDef = { ...entry, content: g.text, secret: false };
          lore[g.key] = cleaned;
          found.set(g.key, { kind: "world", key: g.key, source: g.source, title: g.title, text: g.text });
          continue;
        }
        const entry = reads === null ? g.entry : reads.view(g.key, g.entry);
        lore[g.key] = g.text === g.entry.content ? entry : { ...entry, content: g.text };
        found.set(g.key, { kind: "world", key: g.key, source: g.source, title: g.title, text: g.text });
      } else {
        // What the reader may read of it: all that anyone may, or, for a character / telling writer, as it reads it.
        const text =
          omitSecrets && narrator !== undefined
            ? this.narratorBookText(g.row, narrator, povBookReads, bookReads)
            : bookReads === null
              ? g.text
              : bookReads.bookText(g.row);
        if (text === null || ((omitSecrets || bookReads !== null) && !text.trim() && hasSecretMarks(g.row.content))) continue;
        const title = omitSecrets || bookReads !== null ? bookTitle(g.row, s.lore.titleWords, text) : g.title;
        // Today's id of a book entry read as lore (`backend/book-lore.ts:42`): the world's lookup table may lead a term to one by it.
        const key = `book:${g.book.id}/${g.row.id}`;
        lore[key] = searchDef(key, g.row, title, text);
        found.set(key, { kind: "book", entry: g.row.id, source: g.book.name, title, text });
      }
    }
    const base = world ?? this.noWorld();
    // No snippet is cut by the search itself: none costs a token, as today's lore tools ask (`backend/agents/tools/lore.ts:361-362`).
    const searchPurpose = as === undefined || omitSecrets ? ("gm" as const) : AS_CHARACTER;
    const { hits } = loreSearch({ reg: base.registry, world: { ...base.world, lore }, state: base.state, tokens: () => 0 }, { query: query.text, purpose: searchPurpose, ...(searchPurpose === AS_CHARACTER && as !== undefined ? { as } : {}), tokenBudget: 0, limit, limits: s.limits });
    read?.signal.throwIfAborted();
    const hit = hits.flatMap((h) => found.get(h.id) ?? []);
    const words = wordsOf(query.text, s.limits);
    const ranked = hit.map((f): Ranked => ({
      world: f.kind === "book" ? null : base.world.id, key: f.kind === "book" ? f.entry : f.key,
      source: f.source, title: f.title, snippet: snippetOf(f.text, words, s.lore.snippetChars) || f.title,
    }));
    return { ranked, limit, s };
  }

  async number(at: LoreAt, rows: readonly Address[], signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted();
    const books = await this.numbers.of(at.user, rows.flatMap((r) => r.world === null ? [r.key] : []));
    signal?.throwIfAborted();
    const world = rows.find((r) => r.world !== null)?.world;
    const keys = world == null ? null : await this.numbers.ofWorld(at.user, world, rows.flatMap((r) => r.world === world ? [r.key] : []));
    signal?.throwIfAborted();
    return rows.map((r) => {
      const n = r.world === null ? books.get(r.key) : r.world === world ? keys?.get(r.key) : undefined;
      if (n === undefined) throw new ReadRefused("stale");
      return r.world === null ? bookEntryId(n) : worldEntryId(n);
    });
  }

  async documents(at: LoreAt, budget: SearchRead): Promise<DocumentRow[]> {
    const world = await this.worldAtOffThread(at);
    const rows = await this.gather(at, world, () => true, await this.settingsOf(at), undefined, budget);
    return rows.map((row) => ({
      world: row.kind === "book" ? null : world!.world.id, key: row.kind === "book" ? row.row.id : row.key,
      revision: row.kind === "book" ? String(row.row.revision) : worldRevision(row.entry, row.key), title: row.title, text: row.text,
    }));
  }

  async nearest(at: LoreAt, text: string, limit: number, docs: () => Promise<DocumentRow[]>, signal: AbortSignal) {
    return this.meaning?.find(at, text, limit, async () => {
      signal.throwIfAborted();
      const rows = await docs();
      const ids = await this.number(at, rows, signal);
      return rows.map(({ title, text, revision }, i) => ({ id: ids[i]!, title, text, revision }));
    }) ?? null;
  }

  async semanticHits(at: LoreAt, query: LoreQuery, ids: readonly string[], plays?: string, narrator?: NarratorView): Promise<LoreHit[]> {
    const visible = await this.entries(at, ids, plays, narrator);
    return visible.filter((e) => !query.sources || query.sources.includes(e.source))
      .map((e) => ({ id: e.id, source: e.source, title: e.title, snippet: snippetOf(e.text, [], this.settings.snippetChars) || e.title, how: "meaning" }));
  }

  /**
   * The entries a search by meaning finds beyond those the words found, each marked `meaning`, within the search's limit (plan §9.4, §10.5): asked
   * of `LoreOptions.meaning`, which answers nothing while no embedding connection is set, so with none every hit is by words and nothing calls out.
   * What a character or telling writer may not know is left out as in a read: each entry is read under the same rules.
   */
  private async byMeaning(at: LoreAt, query: LoreQuery, plays: string | undefined, s: Chosen, limit: number, words: readonly LoreHit[], narrator?: NarratorView, budget?: SearchRead): Promise<LoreHit[]> {
    const room = limit - words.length;
    if (this.meaning === undefined || room <= 0) return [];
    budget?.signal.throwIfAborted();
    const near = budget?.near !== undefined ? budget.near : await this.meaning.find(at, query.text, limit);
    if (budget) {
      budget.signal.throwIfAborted();
      if (near && near.length > limit) throw new ReadRefused("oversized");
      budget.near = near;
    }
    if (near === null) return [];
    const taken = new Set(words.map((h) => h.id));
    const read = await this.entries(at, near.filter((id) => !taken.has(id)), plays, narrator, budget);
    return read
      .filter((e) => query.sources === undefined || query.sources.includes(e.source))
      .slice(0, room)
      .map((e): LoreHit => ({ id: e.id, source: e.source, title: e.title, snippet: snippetOf(e.text, [], s.lore.snippetChars) || e.title, how: "meaning" }));
  }

  /**
   * Every entry of the chat's lore as the database holds it now (plan §9.1), as search reads it: the
   * world's own entries, then those of the books the chat reads. A book entry is numbered the first
   * time it is seen. While the chat's world, its books and every entry of them are as at the last
   * catalogue, that catalogue is given again: a number once given is never given again.
   */
  async catalog(at: LoreAt): Promise<LoreCatalogEntry[]> {
    const world = await this.worldAtOffThread(at);
    const s = await this.settingsOf(at);
    const gathered = await this.gatherRaw(at, world, () => true, s);
    const chat = `${at.user}\u0000${at.chat}`;
    const kept = this.#catalogues.get(chat);
    const worldId = world?.world.id ?? "";
    if (kept !== undefined && kept.world === worldId && kept.titleWords === s.lore.titleWords && sameRaw(kept.from, gathered)) return [...kept.catalogue];
    const numbers = await this.numbers.of(at.user, gathered.flatMap((g) => (g.kind === "book" ? [g.row.id] : [])));
    const worldNumbers = world === null ? new Map<string, number>() : await this.numbers.ofWorld(at.user, world.world.id, gathered.flatMap((g) => (g.kind === "world" ? [g.key] : [])));
    const entries = gathered.flatMap((g): CatalogueRow[] => {
      const n = g.kind === "world" ? worldNumbers.get(g.key) : numbers.get(g.row.id);
      if (n === undefined) return [];
      return [g.kind === "world" ? { kind: "world", n, key: g.key, entry: g.entry, source: g.source } : { kind: "book", n, book: { id: g.book.id, name: g.book.name }, row: g.row }];
    });
    const input: CatalogueInput = { world: worldId, titleWords: s.lore.titleWords, entries };
    let catalogue: LoreCatalogEntry[];
    if (this.away === undefined || entries.length <= s.lore.workerCatalogueAt) catalogue = catalogueOf(input);
    else {
      try {
        catalogue = await this.away(input);
      } catch {
        // A thread that failed has told the log; the catalogue is made here, as it always was.
        catalogue = catalogueOf(input);
      }
    }
    this.#catalogues.set(chat, { world: worldId, titleWords: s.lore.titleWords, from: gathered, catalogue });
    return [...catalogue];
  }

  /**
   * The catalogue of the books a world reads, for no chat (Build's lore index, plan §9.1): the books its document lists and those an
   * earlier build copied its entries from, each entry as `catalog` gives it, the engine's own left out. Read with the global settings.
   */
  async worldCatalog(user: string, world: WorldDoc): Promise<LoreCatalogEntry[]> {
    const copied = Object.values(world.lore).flatMap((entry) => {
      const source = loreSourceOf(entry.source);
      return source.kind === "book" ? [source.bookId] : [];
    });
    const books = (await Promise.all([...new Set([...loreBooksOf(world), ...copied])].map((id) => this.books.book(user, id)))).filter((book): book is LoreBook => book !== null);
    const rows = await Promise.all(books.map((book) => this.books.entries(user, book.id)));
    const raw = books.flatMap((book, i) => (rows[i] ?? []).filter((row) => !engineWroteEntry(row.extensions)).map((row) => ({ book, row })));
    const numbers = await this.numbers.of(user, raw.map((r) => r.row.id));
    const entries = raw.flatMap(({ book, row }): CatalogueRow[] => {
      const n = numbers.get(row.id);
      return n === undefined ? [] : [{ kind: "book", n, book: { id: book.id, name: book.name }, row }];
    });
    return catalogueOf({ world: "", titleWords: this.settings.titleWords, entries });
  }

  /**
   * The entries of the chat's lore of the sources `asked` names, as today's lore reads them: the
   * world's own, then its books', each in its source's order. Every entry of a book the
   * chat reads is one, a disabled one and an empty one included (a disabled entry is indexed and can be
   * bound; an empty one shows its title and keys) and a copy of another entry as much as any: each is
   * its own entry. Not the entries the engine itself wrote (an earlier build's own book of blank,
   * disabled entries, `shared/lore.ts` `engineWroteEntry`). For a search (`query`) through the lore
   * search index, a book's entries are those `indexed` finds.
   */
  private async gather(at: LoreAt, world: WorldAt | null, asked: (source: string) => boolean, s: Chosen, query?: string, budget?: SearchRead): Promise<Gathered[]> {
    return (await this.gatherRaw(at, world, asked, s, query, budget)).map((r): Gathered => {
      if (r.kind === "world") return { ...r, title: worldTitle(r.entry, r.key), text: publicText(typeof r.entry.content === "string" ? r.entry.content : "") };
      const text = publicText(r.row.content);
      return { ...r, title: bookTitle(r.row, s.lore.titleWords, text), text };
    });
  }

  /** The entries `gather` finds, as they are held: the rows alone, with nothing worked out of them. */
  private async gatherRaw(at: LoreAt, world: WorldAt | null, asked: (source: string) => boolean, s: Chosen, query?: string, budget?: SearchRead): Promise<Raw[]> {
    const out: Raw[] = [];
    if (world !== null && asked(world.world.name)) {
      for (const key in world.world.lore) {
        if (!hasOwn(world.world.lore, key)) continue;
        const entry = world.world.lore[key]!;
        if (isCopy(entry)) continue;
        if (budget) charge(budget, [key, entry]);
        out.push({ kind: "world", key, entry, source: world.world.name });
      }
    }
    const read = (await this.booksOf(at, world, s.books, budget)).filter((book) => asked(book.name));
    budget?.signal.throwIfAborted();
    const rows = query === undefined || this.books.found === undefined ? await this.rowsOf(at, read, budget) : await this.indexed(at, world, read, query, s, budget);
    for (const [i, book] of read.entries()) {
      for (const row of rows[i] ?? []) {
        if (engineWroteEntry(row.extensions)) continue;
        out.push({ kind: "book", book, row });
      }
    }
    return out;
  }

  /**
   * The entries of `read` a search of `text` ranks, by book (plan §4.2 "No copy"): those the lore search index finds for the query's words, each word
   * asked whole or, where it may stand for itself with an `s`, as the start of a word, then those the world's lookup table leads the query to by a
   * term or a topic it says, read by id. No other entry of the books is read.
   */
  private async indexed(at: LoreAt, world: WorldAt | null, read: readonly LoreBook[], text: string, s: Chosen, budget?: SearchRead): Promise<LoreBookEntry[][]> {
    const books = new Set(read.map((b) => b.id));
    const words = [...new Set(wordsOf(text, s.limits))].map((w): LoreIndexWord => ({ text: w, prefix: w.length >= STEM_FROM }));
    const found = words.length === 0 || books.size === 0 || this.books.found === undefined ? [] : await this.books.found(at.user, [...books], words, s.lore.searchCandidates);
    if (budget) {
      charge(budget, found);
      if (found.some((row) => !books.has(row.book))) throw new ReadRefused("stale");
    }
    // An entry named only by words the ranking leaves out (a stop word, one shorter than the shortest) is found by its name said whole, as the search matches a name: the index is asked of the names alone for the query's own words of that kind, and one of which none of its names is made of them alone is let go.
    const left = (w: string): boolean => w.length < s.limits.minTerm || s.limits.stopWords.includes(w);
    const bare = [...new Set(plainWords(text).filter(left))].map((w): LoreIndexWord => ({ text: w, prefix: false, names: true }));
    const named = (row: LoreBookEntry): boolean =>
      [row.comment, ...row.keys, ...row.secondaryKeys, ...(bookLoreFieldsOf(row.extensions)?.aliases ?? [])].some((name) => {
        const said = plainWords(name);
        return said.length > 0 && said.join(" ").length >= s.limits.minTerm && said.every(left);
      });
    const candidates = bare.length === 0 || books.size === 0 || this.books.found === undefined ? [] : await this.books.found(at.user, [...books], bare, s.lore.searchCandidates);
    if (budget) {
      charge(budget, candidates);
      if (candidates.some((row) => !books.has(row.book))) throw new ReadRefused("stale");
    }
    const barely = candidates.filter(named);
    const have = new Set([...found, ...barely].map((r) => r.id));
    // The table names a book entry `book:<book>/<entry>`, or one of its marks with `#n` after it.
    const led = new Map<string, string>();
    for (const id of world === null ? [] : tableLeads(world.world, text, s.limits)) {
      const m = /^book:([^/]+)\/([^#]+)/.exec(id);
      if (m?.[1] !== undefined && m[2] !== undefined && books.has(m[1]) && !have.has(m[2])) led.set(m[2], m[1]);
    }
    if (budget && led.size > budget.most) throw new ReadRefused("oversized");
    const more: LoreBookEntry[] = [];
    for (const [entry, book] of led) {
      budget?.signal.throwIfAborted();
      const row = await this.books.entry(at.user, entry);
      if (budget) charge(budget, row);
      if (row !== null && row.book === book && row.id === entry) more.push(row);
    }
    const rows = [...found, ...barely.filter((r) => !found.some((f) => f.id === r.id)), ...more];
    return read.map((b) => rows.filter((r) => r.book === b.id));
  }

  private async rowsOf(at: LoreAt, books: readonly LoreBook[], read?: SearchRead): Promise<LoreBookEntry[][]> {
    if (!read) return Promise.all(books.map((book) => this.books.entries(at.user, book.id)));
    const out: LoreBookEntry[][] = [];
    for (const book of books) {
      read.signal.throwIfAborted();
      let rows = read.rows.get(book.id);
      if (!rows) {
        rows = await this.books.entries(at.user, book.id);
        charge(read, rows);
        if (rows.some((row) => row.book !== book.id)) throw new ReadRefused("stale");
        read.rows.set(book.id, rows);
      }
      out.push(rows);
    }
    return out;
  }

  /**
   * The books whose entries are the chat's lore, each once, in today's order (`backend/book-lore.ts:195-207`),
   * asked with the turn's speaker and persona where the turn has a tag (a group chat's speaker's books, a temporary chat reading no persona's):
   * those its world lists, those attached to the chat, then those an earlier build copied world entries
   * from, whose entries are read as their books have them now. A book the user has not is left out.
   */
  private async booksOf(at: LoreAt, world: WorldAt | null, only: readonly string[] | null, read?: { most: number; signal: AbortSignal; books?: LoreBook[]; generation?: LoreGeneration | null }, host = this.books): Promise<LoreBook[]> {
    read?.signal.throwIfAborted();
    if (read?.books) return read.books;
    const ids = new Set<string>();
    const include = (id: string) => {
      if (only !== null && !only.includes(id)) return;
      ids.add(id);
      if (read && ids.size > read.most) throw new ReadRefused("oversized");
    };
    if (world) for (const id of loreBooksOf(world.world)) include(id);
    // The books of the turn's own generation: the speaker's in a group chat and the generation's persona, as Lumiverse decides them for it.
    const generation = read?.generation !== undefined ? read.generation : at.turn === undefined ? null : await this.turns.generation?.(at.user, at.chat, at.turn) ?? null;
    // His choice of books (`lore.books`): `auto` reads every book the chat reads, a list only those of them it names (today's `loreBookIds`).
    read?.signal.throwIfAborted();
    const attached = await host.attached(at.user, at.chat, generation ?? undefined);
    read?.signal.throwIfAborted();
    for (const id of attached) include(id);
    if (world) for (const key in world.world.lore) {
      if (!hasOwn(world.world.lore, key)) continue;
      const source = loreSourceOf(world.world.lore[key]!.source);
      if (source.kind === "book") include(source.bookId);
    }
    if (read) {
      const selected: LoreBook[] = [];
      for (const id of ids) {
        read.signal.throwIfAborted();
        const book = await host.book(at.user, id);
        read.signal.throwIfAborted();
        if (book === null) continue;
        if (book.id !== id) throw new ReadRefused("stale");
        selected.push(book);
      }
      read.books = selected;
      return selected;
    }
    const books = await Promise.all(Array.from(ids, (id) => host.book(at.user, id)));
    return books.filter((book): book is LoreBook => book !== null);
  }

  /**
   * What the character `who` of the chat's world reads of its books: the books the chat reads as lore beside the world's own, each entry and each
   * mark held back as its fields and text say, and who holds what at the point `world` stands at (`CharacterReads`). `only` reads those rows
   * alone (a search's, through the index) in place of every entry of the books.
   */
  private async bookReads(at: LoreAt, world: WorldAt, s: Chosen, who: EntityId, holders: HoldersAt, only?: readonly LoreBookEntry[], named?: ReadonlySet<string>, read?: SearchRead): Promise<CharacterReads> {
    if (this.readBatch) {
      // Only the immutable document is common. Each reader still gets its own visibility check.
      this.readBatch.doc ??= worldWithBooks(world.world, [...this.readBatch.rows.values()], (id) => this.books.entry(at.user, id), named);
      return new CharacterReads(world, await this.readBatch.doc, who, holders);
    }
    const rows = only ?? (await this.rowsOf(at, await this.booksOf(at, world, s.books, read), read)).flat();
    if (!read) return new CharacterReads(world, await worldWithBooks(world.world, rows, (id) => this.books.entry(at.user, id), named), who, holders);
    // copiedOriginals treats failed lookups as absent. Resolve and budget them here
    // so an overloaded search cannot be mistaken for a successful empty search.
    const have = new Set(rows.map((row) => row.id));
    for (const row of rows) {
      const copy = secretCopyOf(row.extensions);
      if (!copy || hasSecretMarks(row.content)) continue;
      const id = copy.entry.slice(copy.entry.indexOf("/") + 1);
      if (!id || have.has(id) || read.originals.has(id)) continue;
      if (read.originals.size >= read.most) throw new ReadRefused("oversized");
      read.signal.throwIfAborted();
      const original = await this.books.entry(at.user, id);
      charge(read, original);
      if (original && original.id !== id) throw new ReadRefused("stale");
      read.originals.set(id, original);
    }
    const doc = await worldWithBooks(world.world, rows, async (id) => read.originals.get(id) ?? null, named);
    read.signal.throwIfAborted();
    return new CharacterReads(world, doc, who, holders);
  }

  /**
   * The secrets the character a reader plays holds (plan §9.6), with how it came by each and the tokens they may take together
   * (`lore.held.tokens`): those the world or a mark names it a holder of, and those the story made it one of, as they hold at the point
   * `at` stands at. Null when it plays no one in the chat's world.
   */
  async held(at: LoreAt, plays: string): Promise<{ secrets: HeldSecret[]; budget: number } | null> {
    const world = await this.worldAtOffThread(at);
    const person = world === null ? null : await this.personIn(at, world, plays);
    if (world === null || person === null) return null;
    const s = await this.settingsOf(at);
    return { secrets: (await this.bookReads(at, world, s, person.id, new HoldersAt(world))).held(), budget: s.lore.heldBudget };
  }

  /**
   * Activated entries by RPE's ids, titled as reading them titles them, with their books' names (none where the book cannot be read), how
   * each activated, and its text as the prompt carried it where the tag holds it (`carried`: RPH finds the entry in the lead's window by it).
   */
  private async named(user: string, entries: readonly ActivatedEntry[], titleWords: number): Promise<ActivatedLore[]> {
    const numbers = await this.numbers.of(user, entries.map((e) => e.id));
    const bookIds = [...new Set(entries.flatMap((e) => (e.book === null ? [] : [e.book])))];
    const books = await Promise.all(bookIds.map((id) => this.books.book(user, id)));
    const names = new Map(books.flatMap((book) => (book === null ? [] : [[book.id, book.name] as const])));
    const out = await Promise.all(
      entries.map(async (e): Promise<ActivatedLore | null> => {
        const n = numbers.get(e.id);
        if (n === undefined) return null;
        let title = e.title.replace(/\s+/g, " ").trim();
        if (title === "") {
          const row = await this.books.entry(user, e.id);
          if (row !== null) title = bookTitle(row, titleWords);
        }
        const how = HOWS.find((h) => h === e.how);
        return { id: bookEntryId(n), source: e.book === null ? "" : (names.get(e.book) ?? ""), title, ...(how === undefined ? {} : { how }), ...(typeof e.text === "string" ? { carried: e.text } : {}) };
      }),
    );
    return out.filter((a): a is ActivatedLore => a !== null);
  }

  /**
   * A world with no lore of its own, for a chat that has none: its books are searched as any chat's.
   * It is the engine's minimal world; a search as the lead reads nothing of it but its empty lore and
   * lookup table.
   */
  private noWorld(): WorldAt {
    if (this.blank === null) {
      const world = blankWorld("", "");
      this.blank = { registry: this.worlds.registry, world, state: initialState(world, "", this.worlds.registry) };
    }
    return this.blank;
  }
}
