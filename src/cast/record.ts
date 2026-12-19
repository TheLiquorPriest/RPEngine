// A character's record (plan §7.1), part by part.
//
// Outside turns: the character (its name, and the casting the player pinned), its sources as
// bindings (which card, persona, lore entry or Lumiverse memory entity defines which side of them;
// the text stays in Lumiverse and is read live by whoever asks), its base as versioned documents
// (Seed, Soul, Inner Voice, Background, Appearance, Lines), each version keeping the revision of every
// source it was drawn against, so that a source changed since shows, and the settings of its sheet
// (whether its own words may go out as the reply, how it is played off-screen), each read as a pin
// is. A swipe changes none of these. The text of a migrated character's old mind files is attached to
// it the same way, each version as it was, on the turn that held it.
//
// Tied to turns, as changes of the store like everything else in the story (`fold.ts`): casting (with
// its group and whether it is parked), growth, mind, memories, relationships, knowledge, perceptions,
// history and notes. Every write is a change
// of the item it touches, holding only what that write said; an item as it stands is its writes at
// the reading's point, merged in the order they take effect, and its history is those writes. A
// job's are recorded with the turn that started it and take effect where the store places a job's
// changes (plan §10.9). Code merges and keeps; it never judges what a write says, and keeps
// everything for every casting.

import type { PgQueryable } from "../app";
import type { JsonObject } from "rp-harness/contracts";
import type { Stamp } from "../iface/source";
import type { ChangeInput, Source, Store, UserStore } from "../store";
import { carriedItemId, IMPORTED_KIND, MINDS_FILE, type MindsCarried, mindsCarried } from "./carried";
import { CAST_WRITE, type CastSlice, fieldsOf, type RowPart, ROW_PARTS, type RowState, sliceOf, type WriteValue } from "./fold";
import type { CastAt } from "./path";

export { ROW_PARTS, type RowPart };
/** Which names are one group: one rule with the Cast page's (`src/shared/cast-group.ts`). */
export { groupKey } from "../shared/cast-group";

/** How large a part a character plays (§7.2). What each has is the casting skill's to say. */
export const CASTINGS = ["principal", "supporting", "extra"] as const;
export type Casting = (typeof CASTINGS)[number];

/** What a source binding points at: the Lumiverse character card, a persona, a lore entry (by its id in the lore map), the character's entity in Lumiverse's memory. */
export const SOURCE_KINDS = ["card", "persona", "entry", "memory"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** The base's documents, as the casting skill names them: who they are (seed, soul), how they think, where they come from, how they look, and lines of their own. */
export const BASE_PARTS = ["seed", "soul", "inner_voice", "background", "appearance", "lines"] as const;
export type BasePart = (typeof BASE_PARTS)[number];

/** How a character is played off-screen (2.1.8): its own session plays it (played), the gm lane settles it in a few lines (told), the engine's step alone (engine), or not at all (off). */
export const OFFSCREEN_MODES = ["played", "told", "engine", "off"] as const;
export type OffscreenMode = (typeof OFFSCREEN_MODES)[number];

/** The settings a character's sheet keeps outside turns: `line`, whether its own words may go out as the reply; `offscreen`, how it is played off-screen over its casting's dial. */
export const SHEET_KEYS = ["line", "offscreen"] as const;
export type SheetKey = (typeof SHEET_KEYS)[number];

/** What a mind row holds, by kind, as the plan names them (§7.1): attention, feeling, beliefs, wants, plans, what they hide. */
export const MIND_KINDS = ["attention", "feeling", "belief", "want", "plan", "hiding"] as const;

/** The few dimensions a relationship may carry (§7.1). */
export const RELATIONSHIP_DIMENSIONS = ["trust", "warmth", "respect", "fear"] as const;

/** What an item's id starts with, for the parts that hold many items per character. */
const PREFIX: Readonly<Record<"growth" | "mind" | "knowledge" | "history" | "perception" | "memory" | "edit" | "note", string>> = { growth: "g", mind: "m", knowledge: "k", history: "h", perception: "p", memory: "mem", edit: "ed", note: "n" };

/** A name as the cast compares names: trimmed, spaces folded, case ignored (the story record's rule). */
export function nameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

// ---------------------------------------------------------------- characters

export interface Character {
  id: string;
  /** The chat it was first cast in. A branch of that chat knows it too. */
  chat: string;
  name: string;
  /** The casting the player pinned; it stands over the Author's. */
  pinned: Casting | null;
  /** The world's person it is, by the entity's id: set at casting, by the migration, or by the owner; the game side and the holdings find the person by it. Null where none is known. */
  person: string | null;
  created: number;
}

interface CharacterDb {
  id: string;
  chat: string;
  name: string;
  pinned: string | null;
  person: string | null;
  created: number;
}

/**
 * The chats whose rows the reading `?2` sees, each with the moment up to which it sees them (`cut`): its own chat to the end, a chat it
 * was branched from up to the moment the branch below it was made (a branch shares what came before it, plan §6.3 and §10.10; what is
 * written after, in either chat, is that chat's own). `?1` is the user. Used inside `WITH RECURSIVE`.
 */
const SEEN = `line(id, src, cut, depth) AS (
  SELECT $2::text, (SELECT source_chat FROM chat WHERE "user" = $1 AND id = $2), ${Number.MAX_SAFE_INTEGER}::bigint, 0
  UNION ALL
  SELECT c.id, c.source_chat, LEAST(l.cut, (SELECT created FROM chat WHERE "user" = $1 AND id = l.id)), l.depth + 1
  FROM line l JOIN chat c ON c."user" = $1 AND c.id = l.src
  WHERE l.depth < 64
)`;

/** The chats whose characters `chat` knows: itself, then each chat it was branched from, nearest first. */
export async function chatLine(user: UserStore, chat: string): Promise<string[]> {
  const out: string[] = [];
  let at: string | null = chat;
  while (at !== null && !out.includes(at)) {
    out.push(at);
    at = (await user.chat(at))?.sourceChat ?? null;
  }
  return out;
}

/**
 * Every character the chats know, in the order they were made, with the casting the player pinned as the first of `chats` (the chat
 * read) sees it: its own pin, or a source chat's up to the moment it was branched.
 */
export async function charactersOf(db: PgQueryable, user: string, chats: readonly string[]): Promise<Character[]> {
  const rows = await db.all<CharacterDb>(
    `WITH RECURSIVE ${SEEN}
SELECT c.id, c.chat, c.name, c.person, c.created,
  (SELECT p.casting FROM character_pin p WHERE p."user" = c."user" AND p."character" = c.id AND EXISTS (SELECT 1 FROM line l WHERE l.id = p.chat AND p.created <= l.cut) ORDER BY p.n DESC LIMIT 1) AS pinned
FROM "character" c WHERE c."user" = $1 AND c.chat IN (SELECT jsonb_array_elements_text(($3::text)::jsonb)) ORDER BY c.n`,
    [user, chats[0] ?? "", JSON.stringify(chats)],
  );
  return rows.map((r) => ({ id: r.id, chat: r.chat, name: r.name, pinned: r.pinned as Casting | null, person: r.person, created: r.created }));
}

/** The character `said` names, by id or by name, the nearest chat's first; null when none. */
export async function findCharacter(db: PgQueryable, user: string, chats: readonly string[], said: string): Promise<Character | null> {
  const key = nameKey(said);
  const all = await charactersOf(db, user, chats);
  const byId = all.find((c) => c.id === said.trim());
  if (byId !== undefined) return byId;
  const named = all.filter((c) => nameKey(c.name) === key);
  named.sort((a, b) => chats.indexOf(a.chat) - chats.indexOf(b.chat));
  return named[0] ?? null;
}

/** Unlike a lookup for display, a write must not choose between namesakes on the chat line.
 * Only null is a free name: a missing id or a session address is never a new character. */
export function characterTarget(characters: readonly Character[], said: string): Character | "ambiguous_character" | "no_character" | null {
  const who = said.trim();
  const byId = characters.find((c) => c.id === who);
  if (byId !== undefined) return byId;
  if (who === "" || /^(?:c-\d+$|@?(?:character|ensemble):)/i.test(who)) return "no_character";
  const key = nameKey(who);
  let found: Character | null = null;
  for (const character of characters) {
    if (nameKey(character.name) !== key) continue;
    if (found !== null) return "ambiguous_character";
    found = character;
  }
  return found;
}

// Identity edits do not change the fold. Keep the indexed name and binding
// current on the character's own chat and its branches in the same write.
async function changedMember(db: PgQueryable, user: string, id: string): Promise<void> {
  const exists = await db.get<{ ok: string | null }>("SELECT to_regclass('store_proj_mark') AS ok");
  if (!exists?.ok) return;
  const rows = await db.all<{ chat: string; node: string; reality: string; name: string; person: string | null; place: string | null; standing: string | null }>(
    `WITH RECURSIVE line(chat) AS (
      SELECT chat FROM "character" WHERE "user" = $1 AND id = $2
      UNION SELECT c.id FROM chat c JOIN line l ON c.source_chat = l.chat WHERE c."user" = $1)
    SELECT m.chat, m.node, m.reality, c.name, c.person, e.place, (e.doc_json::jsonb)->'fields'->>'standing' AS standing
    FROM "character" c JOIN store_proj_mark m ON m."user" = c."user" AND m.chat IN (SELECT chat FROM line)
    LEFT JOIN store_proj_entity e ON e."user" = m."user" AND e.chat = m.chat AND e.node = m.node AND e.reality = m.reality AND e.id = 'entity:' || c.person
    WHERE c."user" = $1 AND c.id = $2`,
    [user, id],
  );
  for (const r of rows) {
    const scope = [user, r.chat, r.node, r.reality];
    const standing = typeof r.standing === "string" ? r.standing : null;
    const changed = await db.run(
      'UPDATE store_proj_cast SET name = $1, person_id = $2, standing = $3, location = $4 WHERE "user" = $5 AND chat = $6 AND node = $7 AND reality = $8 AND character_id = $9',
      [r.name, r.person, standing, r.place, ...scope, id],
    );
    if (changed.changes) continue;
    await db.run(
      'INSERT INTO store_proj_cast ("user", chat, node, reality, character_id, name, person_id, standing, location, doc_json) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [...scope, id, r.name, r.person, standing, r.place, "{}"],
    );
    await db.run(
      'UPDATE store_proj_mark SET cast_count = cast_count + 1 WHERE "user" = $1 AND chat = $2 AND node = $3 AND reality = $4',
      scope,
    );
  }
}

/** A new character of `chat`, inside the caller's write. Its id is given from its row. `person` is the world's person it is, where that is known. */
export async function addCharacter(db: PgQueryable, user: string, chat: string, name: string, now: number, person: string | null = null): Promise<Character> {
  const inserted = await db.get<{ n: number }>(
    'INSERT INTO "character" ("user", id, chat, name, name_key, created, person) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING n',
    [user, `new:${crypto.randomUUID()}`, chat, name.trim(), nameKey(name), now, person],
  );
  const n = Number(inserted!.n);
  const id = `c-${n}`;
  await db.run('UPDATE "character" SET id = $1 WHERE n = $2', [id, n]);
  await changedMember(db, user, id);
  return { id, chat, name: name.trim(), pinned: null, person, created: now };
}

/** The world's person a character is, by its entity's id (null takes the reference away), inside the caller's write. */
export async function setPerson(db: PgQueryable, user: string, character: string, person: string | null): Promise<void> {
  await db.run('UPDATE "character" SET person = $1 WHERE "user" = $2 AND id = $3', [person, user, character]);
  await changedMember(db, user, character);
}

/**
 * The player pins a casting (null takes the pin away), inside the caller's write. It stands over whatever the Author casts, in the
 * chat he pinned it in, and in a chat branched from that one after, but not in the chat it was branched from, whose pin stays as it was.
 * `where` is that chat and the moment; none (the migration's pins, as each chat showed them) is the character's own chat, from the start.
 */
export async function pinCasting(db: PgQueryable, user: string, character: string, casting: Casting | null, where: { chat: string; now: number } | null = null): Promise<void> {
  const chat = where?.chat ?? (await db.get<{ chat: string }>('SELECT chat FROM "character" WHERE "user" = $1 AND id = $2', [user, character]))?.chat;
  if (chat === undefined) return;
  // Taking away a pin there is none of is nothing to record.
  if (casting === null && !(await db.get('SELECT 1 FROM character_pin WHERE "user" = $1 AND "character" = $2 LIMIT 1', [user, character]))) return;
  await db.run('INSERT INTO character_pin ("user", "character", chat, casting, created) VALUES ($1, $2, $3, $4, $5)', [user, character, chat, casting, where?.now ?? 0]);
}

/** A character given another name, inside the caller's write: the migration names a person as the world now names it. The caller keeps the name free in the character's chat. */
export async function renameCharacter(db: PgQueryable, user: string, character: string, name: string): Promise<void> {
  await db.run('UPDATE "character" SET name = $1, name_key = $2 WHERE "user" = $3 AND id = $4', [name.trim(), nameKey(name), user, character]);
  await changedMember(db, user, character);
}

// ---------------------------------------------------------------- the sheet's settings

/** The settings of a character's sheet as a reading sees them: `line` false and `offscreen` null (its casting's dial) where none is set. */
export interface SheetSettings {
  line: boolean;
  offscreen: OffscreenMode | null;
}

/**
 * The settings of a character's sheet as the first of `chats` (the chat read) sees them, read as a pin is: its own rows, and a source
 * chat's from before it was branched; of each key the newest row stands, and a row with no value takes it back. A value of another
 * shape than its key takes reads as none set.
 */
export async function sheetSettings(db: PgQueryable, user: string, chats: readonly string[], character: string): Promise<SheetSettings> {
  const valueOf = async (key: SheetKey): Promise<unknown> => {
    const row = await db.get<{ value: string | null }>(
      `WITH RECURSIVE ${SEEN}
SELECT s.value FROM character_setting s WHERE s."user" = $1 AND s."character" = $3 AND s.key = $4 AND EXISTS (SELECT 1 FROM line l WHERE l.id = s.chat AND s.created <= l.cut) ORDER BY s.n DESC LIMIT 1`,
      [user, chats[0] ?? "", character, key],
    );
    const raw = row?.value ?? null;
    return raw === null ? null : (JSON.parse(raw) as unknown);
  };
  const offscreen = await valueOf("offscreen");
  return { line: (await valueOf("line")) === true, offscreen: typeof offscreen === "string" && (OFFSCREEN_MODES as readonly string[]).includes(offscreen) ? (offscreen as OffscreenMode) : null };
}

/**
 * A setting of a character's sheet set in `chat` at `now` (null takes it back), inside the caller's write: outside turns, so a swipe
 * changes none of it; a chat branched from `chat` after keeps it, the chat it was branched from does not see it. Taking back a key never
 * set for the character is nothing to record.
 */
export async function setSheetSetting(db: PgQueryable, user: string, chat: string, character: string, key: SheetKey, value: boolean | OffscreenMode | null, now: number): Promise<void> {
  if (value === null && !(await db.get('SELECT 1 FROM character_setting WHERE "user" = $1 AND "character" = $2 AND key = $3 LIMIT 1', [user, character, key]))) return;
  await db.run('INSERT INTO character_setting ("user", "character", chat, key, value, created) VALUES ($1, $2, $3, $4, $5, $6)', [user, character, chat, key, value === null ? null : JSON.stringify(value), now]);
}

// ---------------------------------------------------------------- sources

export interface Binding {
  kind: SourceKind;
  /** Its id where it is kept: Lumiverse's for a card, a persona or a memory entity; the lore map's for an entry. */
  ref: string;
  /** Which side of the character it defines, in the binder's words (background, appearance, voice). */
  defines: string | null;
  created: number;
}

/** A source's key in a base version's `seen`. */
export const sourceKey = (kind: SourceKind, ref: string): string => `${kind}:${ref}`;

/**
 * A cast character as a record the lore's binding store links entries to (`src/lore/bindings.ts`): the lore keeps the bindings of lore
 * entries, so the one store is read by the lore map, a character's known lore and the cast alike. A card, a persona or a memory
 * entity is no lore, and the cast keeps those bindings itself.
 */
const recordOf = (character: string): string => `cast:${character}`;

export async function bindingsOf(db: PgQueryable, user: string, character: string): Promise<Binding[]> {
  const own = (
    await db.all<{ kind: string; ref: string; defines: string | null; created: number }>(
      'SELECT kind, ref, defines, created FROM cast_binding WHERE "user" = $1 AND "character" = $2 ORDER BY created, kind, ref',
      [user, character],
    )
  ).map((r): Binding => ({ kind: r.kind as SourceKind, ref: r.ref, defines: r.defines, created: r.created }));
  const entries = (
    await db.all<{ entry: string; aspect: string; created: number }>(
      'SELECT entry, aspect, created FROM lore_binding WHERE "user" = $1 AND record = $2 AND by = \'casting\' ORDER BY created, entry',
      [user, recordOf(character)],
    )
  ).map((r): Binding => ({ kind: "entry", ref: r.entry, defines: r.aspect === "" ? null : r.aspect, created: r.created }));
  return [...own, ...entries].sort((a, b) => a.created - b.created);
}

/** Binds a source, or says again which side it defines, inside the caller's write. A lore entry is bound in the lore's store. */
export async function bindSource(db: PgQueryable, user: string, character: string, b: Omit<Binding, "created">, now: number): Promise<void> {
  if (b.kind === "entry") {
    await db.run(
      'INSERT INTO lore_binding ("user", entry, record, linked, aspect, by, revision, created) VALUES ($1, $2, $3, 1, $4, \'casting\', NULL, $5) ON CONFLICT ("user", entry, record, by) DO UPDATE SET aspect = EXCLUDED.aspect',
      [user, b.ref, recordOf(character), b.defines ?? "", now],
    );
    return;
  }
  await db.run(
    'INSERT INTO cast_binding ("user", "character", kind, ref, defines, created) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("user", "character", kind, ref) DO UPDATE SET defines = EXCLUDED.defines',
    [user, character, b.kind, b.ref, b.defines, now],
  );
}

/** Takes a binding away, inside the caller's write; whether there was one. */
export async function unbindSource(db: PgQueryable, user: string, character: string, kind: SourceKind, ref: string): Promise<boolean> {
  if (kind === "entry") return (await db.run('DELETE FROM lore_binding WHERE "user" = $1 AND entry = $2 AND record = $3 AND by = \'casting\'', [user, ref, recordOf(character)])).changes > 0;
  return (await db.run('DELETE FROM cast_binding WHERE "user" = $1 AND "character" = $2 AND kind = $3 AND ref = $4', [user, character, kind, ref])).changes > 0;
}

// ---------------------------------------------------------------- the base

export interface BaseVersion {
  part: BasePart;
  version: number;
  text: string;
  /** Each bound source's revision when this version was written, by `sourceKey`. */
  seen: Record<string, string>;
  /** The turn it was written in; null when written outside one (the player's edit). */
  turn: string | null;
  by: string | null;
  agent: string | null;
  created: number;
}

interface DocDb {
  id: number;
  part: string;
  version: number;
  text: string;
  seen: string;
  turn: string | null;
  by: string | null;
  agent: string | null;
  created: number;
}

/**
 * Every version of a character's base that the reading in `chat` sees, oldest first: those written in that chat, and those a chat it
 * was branched from had written when the branch was made. A version written there since, or here since, is that chat's own.
 */
export async function baseHistory(db: PgQueryable, user: string, character: string, chat: string): Promise<BaseVersion[]> {
  const rows = await db.all<DocDb>(
    `WITH RECURSIVE ${SEEN}
SELECT d.id, d.part, d.version, d.text, d.seen, d.turn, d.by, d.agent, d.created FROM character_doc d
WHERE d."user" = $1 AND d."character" = $3 AND d.kind = 'base' AND (d.chat IS NULL OR EXISTS (SELECT 1 FROM line l WHERE l.id = d.chat AND d.created <= l.cut)) ORDER BY d.id`,
    [user, chat, character],
  );
  return rows.map((r) => ({ part: r.part as BasePart, version: r.version, text: r.text, seen: JSON.parse(r.seen) as Record<string, string>, turn: r.turn, by: r.by, agent: r.agent, created: r.created }));
}

/** A character's base as the reading in `chat` sees it: the newest version of each part written. */
export async function baseOf(db: PgQueryable, user: string, character: string, chat: string): Promise<Map<BasePart, BaseVersion>> {
  const out = new Map<BasePart, BaseVersion>();
  for (const v of await baseHistory(db, user, character, chat)) out.set(v.part, v);
  return out;
}

/** For each source the base has been drawn against, the revision it was last drawn against: the one the newest version that saw it recorded. */
export function drawnAgainst(base: Iterable<BaseVersion>): Map<string, string> {
  const newestFirst = [...base].sort((a, b) => b.created - a.created || b.version - a.version);
  const out = new Map<string, string>();
  for (const v of newestFirst) for (const [key, revision] of Object.entries(v.seen)) if (!out.has(key)) out.set(key, revision);
  return out;
}

/** Who writes, on which turn (null: outside one), and when (milliseconds). */
export interface BaseWriter {
  user: string;
  turn: string | null;
  by: string | null;
  agent: string | null;
  now: number;
}

/** Adds a version of each part given in `chat`, inside the caller's write; `seen` is the sources' revisions as read just before. Version numbers run on across every chat the character is known in. */
export async function writeBase(db: PgQueryable, writer: BaseWriter & { chat: string }, character: string, texts: Partial<Record<BasePart, string>>, seen: Record<string, string>): Promise<BaseVersion[]> {
  const out: BaseVersion[] = [];
  for (const part of BASE_PARTS) {
    const text = texts[part];
    if (text === undefined) continue;
    const prev = await db.get<{ n: number | null }>('SELECT max(version) AS n FROM character_doc WHERE "user" = $1 AND "character" = $2 AND part = $3 AND kind = \'base\'', [writer.user, character, part]);
    const version = (prev?.n ?? 0) + 1;
    await db.run(
      'INSERT INTO character_doc ("user", "character", kind, part, version, text, seen, turn, by, agent, created, chat) VALUES ($1, $2, \'base\', $3, $4, $5, $6, $7, $8, $9, $10, $11)',
      [writer.user, character, part, version, text, JSON.stringify(seen), writer.turn, writer.by, writer.agent, writer.now, writer.chat],
    );
    out.push({ part, version, text, seen, turn: writer.turn, by: writer.by, agent: writer.agent, created: writer.now });
  }
  return out;
}

// ---------------------------------------------------------------- the carried files

/** A carried mind file's item id, as the migration names it: its character and its file. */
export const importedItemId = (character: string, file: string): string => `imported:${character}:${file}`;

/**
 * Attaches a version of a migrated character's mind file as it was, every word, on the turn that held it (`character_doc`, kind
 * `file`, the file's name its part), inside the caller's write; the version is its number among that file's. Which version a reading
 * sees is the item's write that names it, a change of the turn, so a swipe shows the version its turn held.
 */
export async function attachFile(db: PgQueryable, writer: BaseWriter, character: string, file: string, text: string): Promise<number> {
  const prev = await db.get<{ n: number | null }>('SELECT max(version) AS n FROM character_doc WHERE "user" = $1 AND "character" = $2 AND part = $3 AND kind = \'file\'', [writer.user, character, file]);
  const version = (prev?.n ?? 0) + 1;
  await db.run(
    'INSERT INTO character_doc ("user", "character", kind, part, version, text, seen, turn, by, agent, created) VALUES ($1, $2, \'file\', $3, $4, $5, \'{}\', $6, $7, $8, $9)',
    [writer.user, character, file, version, text, writer.turn, writer.by, writer.agent, writer.now],
  );
  return version;
}

/** The text of one version of a carried file; null when no such version is attached. */
export async function fileText(db: PgQueryable, user: string, character: string, file: string, version: number): Promise<string | null> {
  const row = await db.get<{ text: string }>('SELECT text FROM character_doc WHERE "user" = $1 AND "character" = $2 AND part = $3 AND kind = \'file\' AND version = $4', [user, character, file, version]);
  return row?.text ?? null;
}

// ---------------------------------------------------------------- writes tied to turns

/** One write of an item as a reading shows it: its fields and where it came from. */
export interface CastRow {
  /** Its place among every write of the reading, in the order they took effect. */
  s: number;
  turn: string;
  character: string;
  part: RowPart;
  item: string;
  /** What this write said: the fields it set, `drop` among them. */
  value: JsonObject;
  /** Story time when it was written, in minutes since the world's epoch; null in a chat that keeps no clock. */
  at: number | null;
  /** The agent's definition that wrote it, or the player. */
  by: string | null;
  agent: string | null;
  /** The moment its writer made the call, in milliseconds. */
  when: number | null;
  /** The stored change id recorded by `writeCast` (when freshly written). */
  change?: number;
}

/** An item as it stands at a reading's point. */
export interface CastItem {
  part: RowPart;
  id: string;
  character: string;
  /** Every field its writes set, the latest of each. */
  fields: JsonObject;
  /** The turn that first wrote it, and the one that wrote it last. */
  opened: string;
  touched: string;
  /** Story time of its first write: its date. */
  at: number | null;
  dropped: boolean;
  /** Its writes, in the order they took effect. */
  rows: CastRow[];
}

/** The id of the one casting item a character has. */
export const castingItemId = (character: string): string => `casting:${character}`;

/** The id of the one item that keeps where a character is away and what it means to do there. */
export const awayItemId = (character: string): string => `away:${character}`;

/** The id of the one item that keeps each dream a character had: a row per dream, at the story time of the dream. */
export const dreamItemId = (character: string): string => `dream:${character}`;

/** The id of the one relationship item a character has toward a person: by the reference `towardOf` gives (a character's id, a world entity, or a name key). */
export const relationshipItemId = (character: string, toward: string): string => `rel:${character}:${nameKey(toward)}`;

/** The id a new item of `part` is given from the number of the change that writes it. */
export function newItemId(part: keyof typeof PREFIX, change: number): string {
  return `${PREFIX[part]}-${change}`;
}

/** An item of the slice as a reading shows it. */
function itemOf(character: string, id: string, part: RowPart, rows: readonly RowState[]): CastItem {
  const shown = rows.map((r): CastRow => ({ s: r.s, turn: r.turn, character, part, item: id, value: r.value, at: r.at, by: r.by, agent: r.agent, when: r.when }));
  const { fields, dropped } = fieldsOf(rows);
  // The turn that wrote it last is the one at the latest place; of writes at one place, the later.
  let last = rows[0] as RowState;
  for (const r of rows) if (r.n >= last.n) last = r;
  // A memory is of the moment of the latest write that speaks of its `when`: one that said when it happened, or one that took that off
  // because it names the perceptions it comes from, and is of theirs; with none, of its first write's.
  let told: RowState | undefined;
  if (part === "memory") for (const r of rows) if ((Object.hasOwn(r.value, "when") || (r.unset ?? []).includes("when")) && (told === undefined || r.n >= told.n)) told = r;
  return { part, id, character, fields, opened: (rows[0] as RowState).turn, touched: last.turn, at: (told ?? (rows[0] as RowState)).at, dropped, rows: shown };
}

/**
 * What the older minds pack holds of each of the chat line's characters at a reading's point (`carried.ts`, `mindsCarried`): its notes,
 * by the world's person the character is, else by the entity that goes by its name; and, where the person is certain, the holdings
 * filing its notes carries and the plans it closes. Only what a filing at this point in fact writes: no holding and no plan where the
 * chat plays no world the store can read (`readable`), since a filing then writes neither (`mindsCarry`), and no plan of a person the
 * world no longer holds, since the pack's event that would close it is refused.
 */
function mindsOf(characters: readonly Character[], world: { packs: Readonly<Record<string, unknown>>; entities: Readonly<Record<string, { name: string }>> }, readable: boolean): Map<string, MindsCarried> {
  const slice = world.packs.minds;
  const out = new Map<string, MindsCarried>();
  if (slice === undefined) return out;
  for (const c of characters) {
    const held = mindsCarried(slice, c.person, (id) => nameKey(world.entities[id]?.name ?? "") === nameKey(c.name));
    if (held === null) continue;
    const writes = readable && held.entity !== null;
    const plans = writes && Object.hasOwn(world.entities, held.entity as string) ? held.plans : [];
    if (held.notes === null && !(writes && held.facts.length > 0) && plans.length === 0) continue;
    out.set(c.id, writes ? { ...held, plans } : { ...held, entity: null, facts: [], plans: [] });
  }
  return out;
}

/** What filing a character's `minds` notes would carry at a reading: the pack's person it is (null: none certain), its holdings not yet carried into a row, by fact, and its plans the pack holds open, by id. */
export interface MindsPending {
  entity: string | null;
  facts: string[];
  plans: string[];
}

/** The writes of the cast as one reading sees them. */
export class CastRecord {
  readonly #slice: CastSlice;
  readonly #minds: ReadonlyMap<string, MindsCarried>;
  #items: Map<string, CastItem> | undefined;

  constructor(
    readonly at: CastAt,
    slice: CastSlice,
    minds: ReadonlyMap<string, MindsCarried> = new Map(),
  ) {
    this.#slice = slice;
    this.#minds = minds;
  }

  /**
   * The record at `at`, from the store's held state: at the chat's head, or at a turn with its own writes (and, for `job`, what that
   * job wrote so far, at once; another job's take effect where the store places them, §10.9). Never reads or parses a stored change.
   */
  static async read(store: Store, user: string, at: CastAt, job: string | null = null, projected?: Pick<import("../store").StoreState, "world" | "areas">, characters?: readonly Character[]): Promise<CastRecord> {
    const u = store.user(user);
    const folded = projected ? { state: projected } : at.turn === null ? await u.headFor(at.chat, job) : job === null ? await u.stateAt(at.turn) : await u.stateFor(at.turn, job);
    const world = folded.state.world;
    const all = characters ?? (world.packs.minds ? await charactersOf(store.db, user, await chatLine(u, at.chat)) : []);
    return new CastRecord(at, sliceOf(folded.state.areas), mindsOf(all, world, await store.loadWorld(world.revision) !== undefined));
  }

  /**
   * What filing a character's `minds` notes would carry at this reading (`MindsPending`): a holding counts as carried once a row of it
   * exists, struck or not, whatever the mark on the notes says, so nothing is carried twice and nothing is read in two homes.
   */
  pending(character: string): MindsPending {
    const held = this.#minds.get(character);
    if (held === undefined) return { entity: null, facts: [], plans: [] };
    const { items } = this;
    return { entity: held.entity, facts: held.facts.filter((fact) => !items.has(carriedItemId(character, fact))), plans: held.plans };
  }

  /** The items the slice holds, those of the minds notes aside, in the order they were first written. */
  #rows(): Map<string, CastItem> {
    const all: CastItem[] = [];
    for (const [character, items] of Object.entries(this.#slice.items)) for (const [id, state] of Object.entries(items)) if (state.rows.length > 0) all.push(itemOf(character, id, state.part, state.rows));
    all.sort((a, b) => (a.rows[0] as CastRow).s - (b.rows[0] as CastRow).s);
    return new Map(all.map((i) => [i.id, i]));
  }

  /**
   * Every item, in the order it was first written: those of one character together, the characters in the order they were first
   * written. A carried character's minds notes are one more of its carried files (`carried.ts`): an item with no writes of its own until
   * it is marked filed, whose fields hold the notes as the state keeps them at this point, with how many holdings marking it filed
   * carries (`knows`) and how many open plans it closes (`plans`). It stands while the pack holds any of these for the character, and
   * reads as not filed, whatever its mark, while filing it would carry a holding or close a plan (`pending`): an earlier build may have
   * marked it filed, or knowledge been tracked only since. That is this reading's; no mark is rewritten.
   */
  get items(): ReadonlyMap<string, CastItem> {
    if (this.#items === undefined) {
      const items = this.#rows();
      for (const [character, held] of this.#minds) {
        const facts = held.facts.filter((fact) => !items.has(carriedItemId(character, fact)));
        const counted = (count: number): JsonObject | undefined => (count === 0 ? undefined : { count, one: count === 1 });
        const knows = counted(facts.length);
        const plans = counted(held.plans.length);
        if (held.notes === null && knows === undefined && plans === undefined) continue;
        const minds: JsonObject = { ...(held.notes ?? {}), ...(knows !== undefined ? { knows } : {}), ...(plans !== undefined ? { plans } : {}) };
        const id = importedItemId(character, MINDS_FILE);
        const marked = items.get(id);
        const waits = knows !== undefined || plans !== undefined;
        items.set(id, marked === undefined ? { part: "mind", id, character, fields: { kind: IMPORTED_KIND, file: MINDS_FILE, filed: false, minds }, opened: "", touched: "", at: null, dropped: false, rows: [] } : { ...marked, fields: { kind: IMPORTED_KIND, file: MINDS_FILE, ...marked.fields, ...(waits ? { filed: false } : {}), minds } });
      }
      this.#items = items;
    }
    return this.#items;
  }

  /** A character's items of a part, in the order they were first written; those dropped only when asked. */
  of(character: string, part: RowPart, dropped = false): CastItem[] {
    return [...this.items.values()].filter((i) => i.character === character && i.part === part && (dropped || !i.dropped));
  }

  /** The casting the turns on this path gave a character, with its line; null when none did. */
  castingOf(character: string): { as: Casting; line: string | null } | null {
    const item = this.items.get(castingItemId(character));
    const as = item?.fields.as;
    if (item === undefined || typeof as !== "string" || !(CASTINGS as readonly string[]).includes(as)) return null;
    return { as: as as Casting, line: typeof item.fields.line === "string" ? item.fields.line : null };
  }
}

/** A casting in force: how large a part, whether the player pinned it, its line, the group whose ensemble plays it (null: none) and whether it is parked (a principal resting, its session woken by nothing). */
export interface CastingInForce {
  as: Casting;
  pinned: boolean;
  line: string | null;
  group: string | null;
  parked: boolean;
}

/** The casting in force for a character on a reading: the player's pin, else the Author's on the path; null when it is in neither. Its group and parked mark are the casting item's on the path, under a pin too. */
export function castingInForce(record: CastRecord, character: Character): CastingInForce | null {
  const cast = record.castingOf(character.id);
  const fields = record.items.get(castingItemId(character.id))?.fields;
  const group = typeof fields?.group === "string" && fields.group.trim() !== "" ? fields.group.trim() : null;
  const parked = fields?.parked === true;
  if (character.pinned !== null) return { as: character.pinned, pinned: true, line: cast?.line ?? null, group, parked };
  return cast === null ? null : { ...cast, pinned: false, group, parked };
}

/** A member of the cast on a reading: a character with a casting in force there. */
export interface Member extends CastingInForce {
  character: Character;
}

/** The cast on a reading: each of `characters` that has a casting in force there, in the order given. */
export function castOn(record: CastRecord, characters: readonly Character[]): Member[] {
  return characters.flatMap((character) => {
    const casting = castingInForce(record, character);
    return casting === null ? [] : [{ character, ...casting }];
  });
}

/** One write a call asks for: of an item already there (`item`), or of a new one (`item` null). */
export interface CastWrite {
  character: string;
  part: RowPart;
  item: string | null;
  value: JsonObject;
  /** The story time the write is of, where it is none of the writer's moment: a memory is of the moment it comes from. */
  at?: number | null;
  /** What the write says of where it came from (its source, precision, standing and citation), over the writer's own: a stamp that gives `source: null` leaves it unsourced. */
  stamp?: Stamp;
  /** The fields the write takes off the item: a memory's `when`, once it names the perceptions it comes from. */
  unset?: string[];
}

/** Who writes, on which turn, at what story time, and when. */
export interface CastWriter {
  user: string;
  /** The turn the writes belong to; null: the player's own, of no turn (a job he started, his own edit), which names `chat`. */
  turn: string | null;
  chat?: string;
  by: string | null;
  agent: string | null;
  job: string | null;
  /** Story time at the turn, minutes since the world's epoch; null in a chat that keeps no clock. */
  at: number | null;
  now: number;
  /** Where what it writes came from, as the store keeps it; none given, the player's own writes are the player's. */
  source?: Source;
}

/** The number the next change the store records will have: the writes of one queued call are recorded one after another, so a new item's id is made from the number of the change that writes it. */
async function nextChange(store: Store): Promise<number> {
  const row = await store.db.get<{ next: number }>("SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END AS next FROM change_id_seq");
  return row?.next ?? 1;
}

/**
 * Records `writes` where the store puts a write (R-73: the writer's turn, or his own changes), in order, inside the caller's
 * queued write: each a change of the story lane, a new item's id made here. A turn joined to another is refused first by the
 * store, with the typed error naming the turn it joined.
 */
export async function writeCast(store: Store, writer: CastWriter, writes: readonly CastWrite[]): Promise<CastRow[]> {
  const first = await nextChange(store);
  const made = writes.map((w, i) => {
    if (w.item === null && !(w.part in PREFIX)) throw new Error(`a ${w.part} item is named by its key, never made new`);
    return { ...w, item: w.item ?? newItemId(w.part as keyof typeof PREFIX, first + i) };
  });
  const inputs = made.map((w): ChangeInput => {
    const value: WriteValue = { character: w.character, part: w.part, item: w.item, value: w.value, ...(w.unset !== undefined && w.unset.length > 0 ? { unset: w.unset } : {}), at: w.at === undefined ? writer.at : w.at, agent: writer.agent, when: writer.now };
    const source = writer.source ?? (writer.by === "player" ? "player" : undefined);
    return { lane: "story", op: CAST_WRITE, value: value as unknown as JsonObject, by: writer.by, handle: writer.agent, job: writer.job, ...(source !== undefined ? { source } : {}), ...(w.stamp ?? {}) };
  });
  const u = store.user(writer.user);
  const recorded = await u.record(await u.writeTarget({ chat: writer.chat ?? "", turn: writer.turn, job: writer.job }), inputs);
  return made.map((w, i) => ({ s: 0, turn: writer.turn ?? "", character: w.character, part: w.part, item: w.item, value: w.value, at: w.at === undefined ? writer.at : w.at, by: writer.by, agent: writer.agent, when: writer.now, ...(recorded.changes[i] !== undefined ? { change: recorded.changes[i]!.id } : {}) }));
}
