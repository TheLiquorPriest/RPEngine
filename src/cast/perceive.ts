// `perceive` (plan §7.3, §9.6): what reached a character of a moment of a turn, as the omniscient
// side writes it. Who writes perceptions, for whom and when is the perceptions rule's to say; code
// records them. Each carries the fields of §7.3: how much reached them, what reached their senses,
// what they missed, what they now know, its source (first hand, or who told them and how reliably),
// and the moment it belongs to. It is a row of the turn that wrote it and names the turn it is of
// (this one, or an earlier reply on the path), so who has none for a turn can be counted. Each
// statement of what they now know is a row of their knowledge, tied to the perception; a secret
// named by its id is held the way today's build holds it (`secrets.ts`), on the same turn, its fact
// recorded first when the chat holds none yet. Striking a perception strikes the knowledge tied to
// it, and takes back each secret's holding that no other knowledge of theirs still gives; correcting
// one with a new list of what they now know, or of the secrets they hold, strikes in the same way the
// knowledge it gave that the new list no longer gives, and writes only what that knowledge lacks.
//
// The whole call is read first, each perception in whatever shape its arguments were sent. What a
// perception does not read, or a value it cannot read (a reply the path does not have, a secret that
// cannot be held), is left out: the perception is written with the rest, and the answer names what
// was left out. A name the cast does not hold yet is made a character, not yet cast, and the answer
// says so. A perception that cannot be read at all answers the call, and nothing is written. The
// user's setting for the story lane is held by the harness's gate before the call runs.

import type { JsonObject, JsonValue, Scope, SharedWindowView, WindowConversationLine } from "rp-harness/contract";
import { oneOf, type Reply, TEXT, TEXTS, YES_NO } from "../iface/kit";
import { PROVENANCE_PROPERTIES, type Provenance, provenanceData } from "../iface/source";
import { textOf } from "../iface/texts";
import { readKnowledge } from "../packs/minds/core/state";
import { hashJson, hashParts } from "../shared/hash";
import type { LedgerEvent } from "../shared/ledger";
import { type FactId, HOLDING_BELIEFS, HOLDING_HOWS, type HoldingBelief, type HoldingHow } from "../shared/minds";
import { isRecord } from "../shared/json";
import type { ChangeInput } from "../store";
import { sliceOf } from "./fold";
import { groupsOn } from "./ensemble";
import { type CastCall, type CastReading, type CastToolSpec, findCastOverwrites, nearIds, nearOf, readingOrOffThread, reportCastOverwrites, whoView } from "./kit";
import { awayItemId, type CastItem, type CastRow, type CastWrite, type CastWriter, type Character, charactersOf, findCharacter, groupKey, writeCast } from "./record";
import { storyTimeOf } from "./refs";
import { LORE_STAMP, PROVENANCE_READS, readSource, sourceLines, stampOn } from "./source";
import { forgetsOf, type HoldingGiven, holdingChanges, personOfCharacter, secretFact, secretResolver, secretsHeld, secretsHeldAgain, secretsLetGo, SecretWorld, worldAt } from "./secrets";
import { ownCastTarget } from "./self";
import { CAST_LANE, characterNamed, ignoredOf, isUnread, type ItemRead, type Kind, leftOut, makeFresh, needed, readArg, type Reads, refused, type Unread } from "./update";

/** How much of a moment reached a character (§7.3): all of it, part of it, told of it by someone, or nothing. */
export const REACHES = ["whole", "part", "told", "none"] as const;

/** Each perception's arguments, each read as its kind. */
const ARGS: Readonly<Record<string, Kind>> = {
  id: "name",
  who: "name",
  message: "whole",
  moment: "text",
  reach: REACHES,
  content: "text",
  missed: "text",
  knows: "texts",
  secrets: "texts",
  told_by: "name",
  reliability: "text",
  learned: HOLDING_HOWS,
  belief: HOLDING_BELIEFS,
  sure: { min: 0, max: 1 },
  drop: "flag",
  why: "text",
};

const TEXT_OR_TEXTS: JsonObject = { anyOf: [TEXTS, TEXT] };

/** The arguments a perception carries, with their JSON schema so RPH/Pi checks types and fixed choices before the tool runs. */
const PROPERTIES: Record<string, JsonObject> = {
  id: TEXT,
  who: TEXT,
  message: { type: "integer", minimum: 0 },
  moment: TEXT,
  reach: oneOf(REACHES),
  content: TEXT,
  missed: TEXT,
  knows: TEXT_OR_TEXTS,
  secrets: TEXT_OR_TEXTS,
  told_by: TEXT,
  reliability: TEXT,
  learned: oneOf(HOLDING_HOWS),
  belief: oneOf(HOLDING_BELIEFS),
  sure: { type: "number", minimum: 0, maximum: 1 },
  drop: YES_NO,
  why: TEXT,
  ...PROVENANCE_PROPERTIES,
};

/** What an answer's lines call one item of the call. */
const OP = "perception";

/** What a perception reads, what every one needs, and what a new one needs. */
const READS: Reads = { reads: [...Object.keys(ARGS), ...PROVENANCE_READS], needs: ["who"], newNeeds: ["reach"] };

/** A perception read, ready to write. */
interface Planned {
  n: number;
  character: string;
  name: string;
  /** The perception it rewrites, or null for a new one. */
  item: string | null;
  /** What the perception's row says. */
  value: JsonObject;
  /** Each statement of what they now know that no knowledge it gave already says: a new row of their knowledge. */
  knows: string[];
  /** Each secret they now hold, with the events that hold it (none when they hold it so already). */
  secrets: { fact: FactId; events: LedgerEvent[] }[];
  /** Of those secrets, each that no knowledge it gave already holds: a new row of their knowledge. */
  newSecrets: FactId[];
  /** The knowledge it gave that goes (all of it, for a perception it strikes), and each secret's holding taken back. */
  struck: string[];
  forgets: { fact: FactId; events: LedgerEvent[] }[];
  /** For a strike taken back (`drop: false`): the knowledge it struck with it that stands again, and each secret's holding given back (none for a holding they have now). */
  stands: string[];
  holdsAgain: { fact: FactId; events: LedgerEvent[] }[];
  /** Where it comes from, as the call gave it; none for the player's own, whose source is his. */
  prov?: Provenance;
}

/** One perception as read, and what it writes when it can be read. */
interface PerceptionRead extends ItemRead {
  planned?: Planned;
}

/** The turn a perception is of: the `of` it was written with. */
export function perceivedTurn(item: CastItem): string {
  return typeof item.fields.of === "string" ? item.fields.of : item.opened;
}

/**
 * Of the knowledge a perception gave that is struck, what the perception's strike struck with it, written after it by the same write
 * (that write's turn, writer and moment, as `perceive`'s strike and the Cast page write them), and what was struck apart from it.
 */
export function struckWith(perception: CastItem, gave: readonly CastItem[]): { with: CastItem[]; apart: CastItem[] } {
  const strikeRow = (item: CastItem): CastRow | undefined => item.rows.findLast((row) => row.value.drop === true);
  const its = strikeRow(perception);
  const out: { with: CastItem[]; apart: CastItem[] } = { with: [], apart: [] };
  for (const k of gave.filter((g) => g.dropped)) {
    const row = strikeRow(k);
    const same = its !== undefined && row !== undefined && row.s > its.s && row.turn === its.turn && row.by === its.by && row.agent === its.agent && row.when === its.when;
    (same ? out.with : out.apart).push(k);
  }
  return out;
}

/** A perception as answers and views show it: its fields (internal table-cursor metadata excluded), with the reply it is of by its number on the path (null: this turn's, not saved yet) in place of the turn's id. */
export function perceptionView(reading: Pick<CastReading, "record">, item: CastItem): JsonObject {
  const fields: JsonObject = {};
  for (const [k, v] of Object.entries(item.fields)) {
    if (k === "of" || k.startsWith("_")) continue;
    fields[k] = v;
  }
  return { id: item.id, ...fields, message: reading.record.at.replyOf(perceivedTurn(item)), ...(item.dropped ? { dropped: true } : {}) };
}

/** One perception read: what it writes, what of it could not be read, and what it does not read. A name the cast does not hold yet goes to `fresh`, made at the write. */
async function readPerception(call: CastCall, cast: CastReading, world: SecretWorld, fresh: Map<string, string>, n: number, raw: JsonValue, ownOnly: boolean): Promise<PerceptionRead> {
  const given = isRecord(raw) ? (raw as JsonObject) : null;
  if (given === null) return { n, fatal: [{ line: "unreadable_op", fields: { n, op: OP, field: OP, value: JSON.stringify(raw) } }], unread: [], ignored: [] };
  const out: PerceptionRead = { n, op: OP, fatal: [], unread: [], ignored: ignoredOf(given, READS.reads) };
  const value: JsonObject = {};
  for (const [field, kind] of Object.entries(ARGS)) {
    const got = readArg(call.lines, n, OP, field, kind, given[field], nearOf(call));
    if (isUnread(got)) out.unread.push(got);
    else if (got !== undefined) value[field] = got;
  }
  const { id, who, message, knows, secrets, ...fields } = value;
  // `knows: []` is a correction that says the character now knows nothing from it: read as given, since an empty list is no value to read.
  const cleared = Array.isArray(given.knows) && given.knows.length === 0;
  if (typeof who !== "string") return needed(out, ["who"]);
  let character: { id: string; name: string; person: string | null };
  if (ownOnly) {
    const own = ownCastTarget(call, cast, who);
    if (isUnread(own)) {
      out.fatal.push(own);
      return out;
    }
    character = own;
  } else {
    character = characterNamed(call, cast, fresh, who);
  }

  let item: CastItem | null = null;
  if (id !== undefined) {
    const found = cast.record.items.get(id as string);
    if (found === undefined || found.part !== "perception" || found.character !== character.id) {
      const near = nearIds(String(id), cast.record.of(character.id, "perception", true).map((p) => p.id), nearOf(call));
      out.fatal.push({ line: "unknown_id", fields: { n, op: OP, who: character.name, part: OP, id: JSON.stringify(id), near: textOf(near) } });
      return out;
    }
    if (Object.keys(fields).length === 0 && message === undefined && knows === undefined && secrets === undefined && !cleared) {
      out.fatal.push({ line: "needs_one", fields: { n, op: OP, fields: Object.keys(ARGS).filter((f) => f !== "id" && f !== "who") } });
      return out;
    }
    item = found;
  } else if (fields.reach === undefined) return needed(out, ["reach"]);

  // The turn it is of: the reply named, else the one it was first written of, else this call's. A reply the path does not have is left out.
  const at = cast.record.at;
  let of: string | null = item === null ? (call.scope.turn ?? at.turns.at(-1) ?? null) : perceivedTurn(item);
  const named = message === undefined ? undefined : at.turns.find((t) => at.replyOf(t) === message);
  if (named !== undefined) of = named;
  else if (message !== undefined) out.unread.push({ line: "no_message", fields: { n, op: OP, field: "message", message } });

  const said = (secrets as string[] | undefined) ?? [];
  const trouble: Unread[] = [];
  const turnRow = said.length === 0 || of === null ? null : call.deps.store.user(call.scope.user).turn(of);
  // How the secrets were learned, whether they believe them and how sure, as the writer says; what is left out is the default (the setting's sureness).
  const holding: HoldingGiven = { ...(typeof fields.learned === "string" ? { how: fields.learned as HoldingHow } : {}), ...(typeof fields.belief === "string" ? { belief: fields.belief as HoldingBelief } : {}), ...(typeof fields.sure === "number" ? { sure: fields.sure } : {}) };
  const held = said.length > 0 ? await secretsHeld(world, { n, op: OP, field: "secrets" }, character, fields.told_by, turnRow, said, call.settings.secretConfidence, trouble, nearOf(call), holding) : [];
  // A secret that cannot be held is left out; while another is held, the perception still holds secrets.
  out.unread.push(...trouble.map((u) => (held.length > 0 ? { ...u, kept: true } : u)));
  // The knowledge it gave that stands. Struck, the perception takes all of it along; corrected with what they now know or with the
  // secrets they hold (a list none of which could be held is left out, so it replaces nothing), what the new list no longer gives
  // goes. Each secret it gave is let go unless other knowledge of theirs still gives it.
  const gave = item === null ? [] : cast.record.of(character.id, "knowledge").filter((k) => k.fields.from === item.id);
  const holds = new Set(held.map((s) => s.fact));
  // A correction that says they now know nothing (`knows: []`) takes back all it gave, the secrets they hold from it too, unless it names secrets they hold.
  const struck =
    fields.drop === true
      ? item !== null && !item.dropped
        ? gave
        : []
      : gave.filter((k) => (knows !== undefined && typeof k.fields.text === "string" && !(knows as string[]).includes(k.fields.text)) || (holds.size > 0 && typeof k.fields.secret === "string" && !holds.has(k.fields.secret)) || (cleared && !(typeof k.fields.secret === "string" && holds.has(k.fields.secret))));
  const forgets = forgetsOf(world.ctx, n, OP, character, secretsLetGo(cast.record, character.id, struck), out.unread);
  // A strike taken back (`drop: false`) stands the knowledge it struck with it and gives back each secret that knowledge holds; knowledge struck apart from it stays struck, and is said.
  const back = fields.drop === false && item !== null && item.dropped ? struckWith(item, cast.record.of(character.id, "knowledge", true).filter((k) => k.fields.from === item.id)) : null;
  const stands = back?.with ?? [];
  const secretOf = (k: CastItem): string | null => (typeof k.fields.secret === "string" ? k.fields.secret : null);
  const asked = new Set<string>();
  const holdsAgain = stands.flatMap((k) => {
    const fact = secretOf(k);
    if (fact === null || asked.has(fact)) return [];
    asked.add(fact);
    return secretsHeldAgain(world.ctx, { n, op: OP, field: "secrets" }, character, k.fields.told_by, call.deps.store.user(call.scope.user).turn(k.opened), [fact], call.settings.secretConfidence, out.unread, nearOf(call));
  });
  if (back !== null && back.apart.length > 0) {
    const given = new Set([...cast.record.of(character.id, "knowledge"), ...stands].flatMap((k) => secretOf(k) ?? []));
    for (const k of back.apart) {
      const secret = secretOf(k);
      out.unread.push({ line: "still_struck", fields: { n, op: OP, id: k.id, from: item?.id ?? "", ...(typeof k.fields.text === "string" ? { text: k.fields.text } : {}), ...(secret !== null && !given.has(secret) ? { secret } : {}) }, kept: true });
    }
  }
  // What the knowledge it keeps already gives is not written again.
  const kept = gave.filter((k) => !struck.includes(k));
  const keptTexts = new Set(kept.flatMap((k) => (typeof k.fields.text === "string" ? [k.fields.text] : [])));
  const keptSecrets = new Set(kept.flatMap((k) => (typeof k.fields.secret === "string" ? [k.fields.secret] : [])));
  const row: JsonObject = { ...(item === null || named !== undefined ? { of } : {}), ...fields };
  if (knows !== undefined || cleared) row.knows = knows ?? [];
  if (held.length > 0) row.secrets = held.map((s) => s.fact);
  out.planned = {
    n,
    character: character.id,
    name: character.name,
    item: item?.id ?? null,
    value: row,
    knows: ((knows as string[] | undefined) ?? []).filter((text) => !keptTexts.has(text)),
    secrets: held,
    newSecrets: held.flatMap((s) => (keptSecrets.has(s.fact) ? [] : [s.fact])),
    struck: struck.map((k) => k.id),
    forgets,
    stands: stands.map((k) => k.id),
    holdsAgain,
  };
  return out;
}

// ---------------------------------------------------------------- table & landed (`4.72` (a), (b))

/** Non-person session/definition keys that never represent a played person at a table window. */
const NON_PERSON_KEYS = new Set([
  "*",
  "owner",
  "author",
  "director",
  "referee",
  "gm",
  "keeper",
  "clerk",
  "narrator",
  "cowriter",
  "co-writer",
  "editor",
  "assistant",
  "historian",
  "indexer",
  "mapper",
  "reader",
  "gm-assistant",
  "author-assistant",
]);

/** Candidate lore secret ids that may appear inside table lines (`wi:...`, `lore:...`, `book:...`, `e-112#2`, `w-31`). */
const SECRET_TOKEN_RE = /\b(?:wi:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+(?::\d+)?|lore:[A-Za-z0-9_:-]+|book:[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+(?:#\d+)?|[ew]-\d+(?:#\d+)?)\b/g;

/** Per-window watermark stored inside a table perception so incremental calls record only new lines and retakes replace earlier takes. */
interface WindowCursor {
  id?: string;
  count: number;
  lastHash?: string;
}

/** Leaf name of a shared window path (`play/kitchen/whisper` -> `whisper`). */
function windowLeaf(name: string): string {
  const clean = name.trim().replace(/^window:/, "");
  const slash = clean.lastIndexOf("/");
  return slash >= 0 ? clean.slice(slash + 1) : clean;
}

/** Resolves a shared window by exact name or under `play/`, returning undefined when absent. */
async function readPlayWindow(call: CastCall, scope: Scope, rawName: string): Promise<SharedWindowView | undefined> {
  const reader = call.deps.windows;
  if (reader === undefined) return undefined;
  const clean = rawName.trim().replace(/^window:/, "");
  if (clean === "") return undefined;
  const direct = await reader.read(scope, clean);
  if (direct !== undefined) return direct;
  if (!clean.startsWith("play/")) {
    return await reader.read(scope, `play/${clean}`);
  }
  return undefined;
}

/** Loads a shared window and every nested window reachable via `.inside` (knots and asides), preserving BFS order. */
async function loadWindowTree(call: CastCall, scope: Scope, root: SharedWindowView): Promise<SharedWindowView[]> {
  const out: SharedWindowView[] = [root];
  const visited = new Set<string>([root.name]);
  const queue = [...root.inside];
  while (queue.length > 0) {
    const nextName = queue.shift()!;
    if (visited.has(nextName)) continue;
    visited.add(nextName);
    const child = await call.deps.windows?.read(scope, nextName);
    if (child === undefined) throw new Error("Incomplete play window tree");
    out.push(child);
    for (const inner of child.inside) {
      if (!visited.has(inner)) queue.push(inner);
    }
  }
  return out;
}

/** Resolves every played-person cast character who is a member (owner, writer, or reader) of `win`, expanding `@ensemble:` groups. */
function windowPlayedMembers(cast: CastReading, win: SharedWindowView): Audience {
  const db = cast.store.db;
  const user = cast.user.id;
  const allChars = charactersOf(db, user, cast.chats);
  const groups = groupsOn(cast.record, allChars);
  const byId = new Map<string, Character>();
  const groupKeys = new Set<string>();
  const rawMembers = [win.members.owner, ...win.members.writers, ...win.members.readers];
  for (const raw of rawMembers) {
    const clean = raw.trim().replace(/^@/, "");
    if (clean === "" || NON_PERSON_KEYS.has(clean.toLowerCase())) continue;
    if (clean.startsWith("character:")) {
      const target = clean.slice("character:".length);
      const found = findCharacter(db, user, cast.chats, target);
      if (found !== null && !byId.has(found.id)) byId.set(found.id, found);
    } else if (clean.startsWith("ensemble:")) {
      const target = clean.slice("ensemble:".length);
      const group = groups.get(groupKey(target));
      if (group !== undefined) {
        groupKeys.add(`ensemble:${group.key}`);
        for (const m of group.members) {
          if (!byId.has(m.character.id)) byId.set(m.character.id, m.character);
        }
      }
    } else {
      const found = findCharacter(db, user, cast.chats, clean);
      if (found !== null && !byId.has(found.id)) byId.set(found.id, found);
    }
  }
  return { people: [...byId.values()], groupKeys };
}

/** Human-readable speaker label for a conversation line's `from` key. */
function speakerName(cast: CastReading, from: string): string {
  const clean = from.trim().replace(/^@/, "");
  if (clean.startsWith("character:")) {
    const found = findCharacter(cast.store.db, cast.user.id, cast.chats, clean.slice("character:".length));
    return found?.name ?? clean.slice("character:".length);
  }
  if (clean.startsWith("ensemble:")) {
    const allChars = charactersOf(cast.store.db, cast.user.id, cast.chats);
    const group = groupsOn(cast.record, allChars).get(groupKey(clean.slice("ensemble:".length)));
    return group?.name ?? clean.slice("ensemble:".length);
  }
  if (clean === "owner") return "Referee";
  return clean;
}

/** Extracts valid lore secret ids mentioned in `text` (resolving against `secretFact` and optional live lore resolver). */
async function extractSecretsFromText(call: CastCall, text: string): Promise<string[]> {
  const candidates = new Set<string>();
  for (const match of text.matchAll(SECRET_TOKEN_RE)) {
    const token = match[0];
    if (token !== "") candidates.add(token);
  }
  if (candidates.size === 0) return [];
  const resolve = secretResolver(call.deps.secretFact, call.scope.user);
  const found: string[] = [];
  for (const token of candidates) {
    if (secretFact(token) !== null) {
      found.push(token);
      continue;
    }
    const resolved = await resolve(token);
    if (resolved !== null) found.push(token);
  }
  return found;
}

/** Reads stored per-window cursors from an existing table perception row. */
function readCursors(item: CastItem): Record<string, WindowCursor> {
  const raw = item.fields._cursors;
  if (!isRecord(raw)) return {};
  const out: Record<string, WindowCursor> = {};
  for (const [win, val] of Object.entries(raw)) {
    if (!isRecord(val)) continue;
    const count = typeof val.count === "number" ? val.count : 0;
    out[win] = {
      count,
      ...(typeof val.id === "string" ? { id: val.id } : {}),
      ...(typeof val.lastHash === "string" ? { lastHash: val.lastHash } : typeof val.lastText === "string" ? { lastHash: hashParts(val.lastText) } : {}),
    };
  }
  return out;
}

/** Builds a cursor snapshot for the given windows as they currently stand. */
function snapshotCursors(windows: readonly SharedWindowView[], members: ReadonlyMap<string, Audience>): JsonObject {
  const out: JsonObject = {};
  for (const win of windows) {
    const last = win.conversation.at(-1);
    out[win.name] = {
      count: win.conversation.length,
      ...(last?.id !== undefined ? { id: last.id } : {}),
      ...(last !== undefined && last.id === undefined ? { lastHash: hashParts(last.text) } : {}),
      groups: [...members.get(win.name)!.groupKeys],
    };
  }
  return out;
}

/** Detects whether a window's conversation was replaced/reset since `cursor` was recorded. */
function conversationWasReset(win: SharedWindowView, cursor: WindowCursor | undefined): boolean {
  if (cursor === undefined || cursor.count === 0) return false;
  if (win.conversation.length < cursor.count) return true;
  if (cursor.id !== undefined) {
    const idx = win.conversation.findIndex((l) => l.id === cursor.id);
    if (idx < 0) return true;
  } else if (cursor.lastHash !== undefined) {
    const atPrev = win.conversation[cursor.count - 1];
    if (atPrev === undefined || hashParts(atPrev.text) !== cursor.lastHash) return true;
  }
  return false;
}

/** Slices only the conversation lines appended after `cursor` (or all lines if no cursor existed). */
function linesAfterCursor(win: SharedWindowView, cursor: WindowCursor | undefined): WindowConversationLine[] {
  if (cursor === undefined || cursor.count === 0) return [...win.conversation];
  if (cursor.id !== undefined) {
    const idx = win.conversation.findIndex((l) => l.id === cursor.id);
    if (idx >= 0) return win.conversation.slice(idx + 1);
  }
  return win.conversation.slice(cursor.count);
}

// Window ids are local, and older lines have none. Bind a span to its actual take, not
// to a phrase that could recur in the setup, another aside or an independent account.
function lineSource(window: SharedWindowView, line: WindowConversationLine): string {
  return hashParts(window.name, line.id ?? null, line.from, line.at, line.text);
}

interface Audience {
  people: Character[];
  groupKeys: Set<string>;
}

/** A snapshot of a roster is evidence for the lines it heard, not for the next line appended. */
async function playEvidence(cast: CastReading, turn: string | null, job: string | null) {
  const windows = new Map<string, Set<string>>();
  const witnessed = new Map<string, Set<string>>();
  const groups = new Map<string, Set<string>>();
  const replacements = new Map<string, Map<string, CastItem>>();
  const tables: CastItem[] = [];
  const add = (map: Map<string, Set<string>>, key: string, id?: string) => {
    let set = map.get(key);
    if (!set) map.set(key, set = new Set());
    if (id !== undefined) set.add(id);
  };
  const unheard = await cast.store.afar(() => {
    const at = cast.record.at;
    const folded = at.turn === null ? cast.user.headFor(at.chat, job) : job === null ? cast.user.stateAt(at.turn) : cast.user.stateFor(at.turn, job);
    return sliceOf(folded.state.areas).unheard?.[turn ?? ""];
  });
  for (const source of unheard ?? []) add(witnessed, source);
  for (const item of cast.record.items.values()) {
    if (item.part !== "perception" || perceivedTurn(item) !== turn) continue;
    const { _table, _lines, _cursors, _replaces, _addition, _cuts, _setup } = item.fields;
    if (typeof _table === "string") {
      if (!item.dropped || (Array.isArray(_cuts) && _cuts.length)) tables.push(item);
      // A previous take isn't new speech just because the current account no longer contains it.
      for (const row of item.rows) {
        const { _unheard } = row.value;
        if (Array.isArray(_unheard)) for (const key of _unheard) if (typeof key === "string") add(witnessed, key);
        if (Array.isArray(row.value._lines)) for (const line of row.value._lines) {
          if (isRecord(line) && typeof line.source === "string") add(witnessed, line.source);
        }
      }
    }
    if (isRecord(_cursors)) {
      for (const [name, cursor] of Object.entries(_cursors)) {
        add(windows, name, item.character);
        if (isRecord(cursor) && Array.isArray(cursor.groups)) {
          for (const group of cursor.groups) if (typeof group === "string") add(groups, name, group);
        }
      }
    }
    const key = _replaces ?? _addition;
    if (typeof key === "string") {
      let byWitness = replacements.get(key);
      if (!byWitness) replacements.set(key, byWitness = new Map());
      byWitness.set(item.character, item);
      if (typeof _replaces === "string") add(witnessed, key, item.character);
    }
    if (Array.isArray(_lines) && !item.dropped) {
      for (const line of _lines) if (isRecord(line) && typeof line.source === "string") add(witnessed, line.source, item.character);
    }
    if (Array.isArray(_setup)) for (const source of _setup) if (typeof source === "string") add(witnessed, source, item.character);
  }
  let characters: Character[] | undefined;
  function audience(win: SharedWindowView, source?: string): Audience {
    const last = win.conversation.at(-1);
    const key = source ?? (last && lineSource(win, last));
    const ids = key === undefined ? windows.get(win.name) : witnessed.get(key);
    if (!ids) return windowPlayedMembers(cast, win);
    characters ??= charactersOf(cast.store.db, cast.user.id, cast.chats);
    const groupKeys = new Set<string>();
    if (key === undefined) return { people: characters.filter((c) => ids.has(c.id)), groupKeys: groups.get(win.name) ?? groupKeys };
    for (const item of tables) {
      if (!ids.has(item.character) || !isRecord(item.fields._cursors)) continue;
      const cursor = item.fields._cursors[win.name];
      if (!isRecord(cursor) || !Array.isArray(cursor.groups)) continue;
      if (!(Array.isArray(item.fields._lines) && item.fields._lines.some((l) => isRecord(l) && l.source === key)) &&
          !(Array.isArray(item.fields._cuts) && item.fields._cuts.includes(key))) continue;
      for (const group of cursor.groups) if (typeof group === "string") groupKeys.add(group);
    }
    return { people: characters.filter((c) => ids.has(c.id)), groupKeys };
  }
  return { tables, replacements, audience, witnessed, windows };
}

function setupSource(win: SharedWindowView, part: SharedWindowView["parts"][number]): string {
  return hashParts("setup", win.name, part.name, hashJson(part.versions.at(-1)));
}

/** The writer's own state is the path it was played on, not an alternative now showing at the same reply. */
function activeWriter(cast: CastReading, turn: string | null): boolean {
  if (turn === null) return true;
  const row = cast.user.turn(turn);
  if (!row || row.status === "dropped") return false;
  const at = cast.record.at.replyOf(turn);
  if (at === null) return row.status === "open" && (row.parent === null || cast.record.at.replyOf(row.parent) !== null);
  return cast.user.path(cast.record.at.chat)[at]?.node === row.node;
}

/** Fence the cast read, the asynchronously obtained windows, and the later ledger writes. */
function playRevision(call: CastCall) {
  const { user, chat } = call.scope;
  const store = call.deps.store.user(user);
  const initial = store.chat(chat) === null ? null : store.stateKey(chat, null);
  return () => store.stateKey(chat, null) === initial;
}

/** Uncarried lines from a previous turn are neither speech nor proof of an audience. */
function windowAt(win: SharedWindowView, turn: string | null): SharedWindowView | undefined {
  const belongs = (entry: { turn: string }) => entry.turn === "" || entry.turn === turn;
  const current = (part: SharedWindowView["parts"][number]) => {
    const last = part.versions.at(-1);
    return last !== undefined && belongs(last);
  };
  if (win.conversation.every(belongs) && win.parts.every(current)) return win;
  const conversation = win.conversation.filter(belongs);
  const parts = win.parts.filter(current);
  return conversation.length || parts.length ? { ...win, conversation, parts } : undefined;
}

/** A table may corroborate an existing holding without owning it. Only retract its own
 * learning, still unchanged, after the last standing cast account has gone. */
function tableForgets(cast: CastReading, tables: readonly CastItem[], ctx: SecretWorld["ctx"], person: Character, struck: CastItem[], by: string, job: string | null): ChangeInput[] {
  const eligible = secretsLetGo(cast.record, person.id, struck);
  if (!ctx || !eligible.length) return [];
  const holder = personOfCharacter(ctx, person);
  if (!("id" in holder)) return [];
  const holdings = readKnowledge(ctx.state).holdings[holder.id];
  const changes: ChangeInput[] = [];
  const legacy = eligible.filter((fact) => {
    // Record a conditional withdrawal even when this reading has already lost the holding.
    // An earlier writer or an independent learning may not survive a later swipe.
    const tokens = new Set<string>();
    let old = false;
    for (const item of tables) {
      if (item.character !== person.id || !isRecord(item.fields._introduced)) continue;
      const grant = item.fields._introduced[fact];
      if (typeof grant === "string") tokens.add(grant);
      else if (isRecord(grant)) old = true;
    }
    for (const token of tokens) changes.push({
      op: "minds.forget", value: { type: "minds.forget", data: { who: [holder.id], fact } },
      lane: CAST_LANE, by, job, cite: { _rpeWithdraw: token },
    });
    // Earlier builds recorded only a payload proof and a change id, never a grant citation.
    if (!old || tokens.size) return false;
    const current = holdings?.[fact];
    if (!current) return false;
    const { since, ...fields } = current;
    const proof = hashJson({ who: [holder.id], fact, ...fields, ...since });
    return tables.some((p) => {
      if (p.character !== person.id || !isRecord(p.fields._introduced)) return false;
      const grant = p.fields._introduced[fact];
      if (!isRecord(grant) || grant.proof !== proof || typeof grant.change !== "number") return false;
      // Equal payloads (even the same clock) can be independent learnings. Require the
      // actual grant, with no later applied learning of this fact by this holder.
      const row = cast.store.db.query<{ id: number }, [string, number, string, string, string, string]>(
        `SELECT c.id FROM change c WHERE c.user = ?1 AND c.id >= ?2 AND c.applied = 1 AND c.op = 'minds.learn'
         AND (c.turn IN (SELECT value FROM json_each(?3)) OR c.chat IN (SELECT value FROM json_each(?4)))
         AND json_extract(c.value, '$.data.fact') = ?5 AND ?6 IN (SELECT value FROM json_each(c.value, '$.data.who'))
         ORDER BY c.id DESC LIMIT 1`,
      ).get(cast.user.id, grant.change, JSON.stringify(cast.record.at.turns), JSON.stringify(cast.chats), fact, holder.id);
      return row?.id === grant.change;
    });
  });
  for (const f of forgetsOf(ctx, 1, "table", person, legacy, [])) changes.push(...holdingChanges(f.events, CAST_LANE, by, job));
  return changes;
}

/** Records what reached every played person at a table window (plus their own knots and asides) in one call (`4.72` (a)). */
async function perceiveTable(args: JsonObject, call: CastCall, player: boolean): Promise<Reply> {
  const reply = call.reply();
  if (!player && call.right === "no") return reply.data({ refused: "right", right: call.right }).line("nothing_recorded", {}).fail();
  const rawTable = typeof args.table === "string" ? args.table.trim() : "";
  if (rawTable === "") return reply.line("unreadable", { field: "table", value: JSON.stringify(args.table) }).fail();
  const playedToRaw = typeof args.played_to === "string" && args.played_to.trim() !== "" ? args.played_to.trim() : null;

  const current = playRevision(call);
  const cast = await readingOrOffThread(call, reply);
  if (cast === null) return reply;
  const turn = player ? null : (call.scope.turn ?? null);
  if (!current() || !activeWriter(cast, turn)) return reply.data({ refused: "no_reply" }).line("landed_no_reply").fail();
  const targetTurn = turn ?? cast.record.at.turns.at(-1) ?? null;

  const root = await readPlayWindow(call, call.scope, rawTable);
  const rootWin = root && windowAt(root, targetTurn);
  if (rootWin === undefined) {
    const known = (await call.deps.windows?.playWindows?.(call.scope).catch(() => [])) ?? [];
    const near = nearIds(rawTable.replace(/^window:/, ""), known, nearOf(call));
    return reply.line("table_none", { table: rawTable, ...(near.length > 0 ? { near: textOf(near) } : {}) }).fail();
  }

  const tree = (await loadWindowTree(call, call.scope, rootWin)).flatMap((win) => windowAt(win, targetTurn) ?? []);
  const evidence = await playEvidence(cast, targetTurn, call.agent.job ?? null);
  const membersByWindow = new Map<string, Audience>();
  const allPeopleById = new Map<string, Character>();
  const unheard: string[] = [];
  for (const win of tree) {
    const members = windowPlayedMembers(cast, win);
    if (!members.people.length) {
      for (const line of win.conversation) {
        const source = lineSource(win, line);
        if (!evidence.witnessed.has(source)) unheard.push(source);
      }
      for (const part of win.parts) {
        const source = setupSource(win, part);
        if (!evidence.witnessed.has(source)) unheard.push(source);
      }
    }
    membersByWindow.set(win.name, members);
    for (const person of members.people) {
      if (!allPeopleById.has(person.id)) allPeopleById.set(person.id, person);
    }
  }
  const observe = () => {
    if (!unheard.length) return;
    const job = call.agent.job ?? null;
    cast.user.record(cast.user.writeTarget({ chat: call.scope.chat, turn, job }), [
      { op: "cast.observe", value: unheard, lane: CAST_LANE, by: call.agent.definition, job },
    ]);
  };
  if (allPeopleById.size === 0) {
    if (unheard.length && !await call.deps.writes.run(() => {
      if (!current()) return false;
      observe();
      return true;
    }, call.tool)) return reply.line("nothing_recorded", {}).fail();
    return reply.line("table_no_person", { table: rootWin.name }).data({ table: rootWin.name, perceptions: [] });
  }

  // Determine the beat name and take version for this table window.
  const ledgerBeat = turn !== null ? (call.deps.ledger?.tableBeat?.(call.scope.user, turn, rootWin.name) ?? null) : null;
  const sortedParts = [...rootWin.parts].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const retakePart = sortedParts.findLast((p) => /^(?:retake|take[-_\s]?\d+)$/i.test(p.name));
  const primaryPart = sortedParts.find((p) => !/^(?:retake|take[-_\s]?\d+)$/i.test(p.name));
  const beatName = ledgerBeat ?? (primaryPart !== undefined && primaryPart.name.trim() !== "" ? primaryPart.name.trim() : windowLeaf(rootWin.name));
  const partVersion = sortedParts.reduce((sum, p) => sum + (p.versions.at(-1)?.version ?? 1), 0) + (retakePart !== undefined ? 1000 * sortedParts.length : 0);
  const latestPartVersionAt = sortedParts.reduce((max, p) => Math.max(max, p.versions.at(-1)?.at ?? 0), 0);

  const world = new SecretWorld(
    () => worldAt(call.deps.store, call.scope.user, turn, call.agent.job ?? null, call.scope.chat),
    (book, entry) => (call.deps.books === undefined ? Promise.resolve(null) : call.deps.books({ user: call.scope.user, chat: call.scope.chat }, book, entry)),
    secretResolver(call.deps.secretFact, call.scope.user),
  );
  const turnRow = targetTurn === null ? null : call.deps.store.user(call.scope.user).turn(targetTurn);
  const user = call.scope.user;
  const job = call.agent.job ?? null;
  const writer: CastWriter = {
    user,
    turn,
    chat: call.scope.chat,
    by: call.agent.definition,
    agent: player ? null : call.agent.id,
    job,
    at: cast.clock?.now ?? null,
    now: (call.deps.now ?? Date.now)(),
    ...(player ? { source: "player" as const } : {}),
  };

  interface TablePlan {
    character: Character;
    replaceItem: string | null;
    dropExtras: string[];
    value: JsonObject;
    asides: string[];
    secrets: { fact: FactId; events: LedgerEvent[] }[];
    newSecrets: FactId[];
    struckKnowledge: string[];
    forgets: ChangeInput[];
  }

  let anyRetaken = false;
  let anyIncremental = false;
  const plans: TablePlan[] = [];
  const recordedPeople = new Map<string, { character: Character; count: number; asides: Set<string> }>();

  for (const person of allPeopleById.values()) {
    // Only windows in the table tree that THIS person is a member of.
    const myWindows = tree.filter((win) => membersByWindow.get(win.name)!.people.some((m) => m.id === person.id));
    if (myWindows.length === 0) continue;

    // Prior table perceptions recorded for this person on this turn & beat.
    const perceptions = cast.record.of(person.id, "perception").filter((p) => targetTurn === null || perceivedTurn(p) === targetTurn);
    const prior = perceptions.filter((p) => p.fields._beat === beatName || p.fields._table === rootWin.name);
    const latestPrior = prior.at(-1);
    const prevCursors = latestPrior !== undefined ? readCursors(latestPrior) : {};
    const prevVersion = typeof latestPrior?.fields._version === "number" ? latestPrior.fields._version : null;
    const prevTable = typeof latestPrior?.fields._table === "string" ? latestPrior.fields._table : null;

    const explicitRetake = args.retake === true;
    const versionBumped = latestPrior !== undefined && prevVersion !== null && partVersion > prevVersion;
    const tableSwitched = latestPrior !== undefined && prevTable !== null && prevTable !== rootWin.name;
    const resetDetected = latestPrior !== undefined && myWindows.some((w) => conversationWasReset(w, prevCursors[w.name]));
    const isRetake = latestPrior !== undefined && (explicitRetake || versionBumped || tableSwitched || resetDetected);
    const isIncremental = latestPrior !== undefined && !isRetake;

    if (isRetake) anyRetaken = true;
    if (isIncremental) anyIncremental = true;

    const collected: { win: SharedWindowView; isAside: boolean; line: WindowConversationLine; winOrder: number; idx: number }[] = [];
    const asideSet = new Set<string>();
    const setupBlocks: string[] = [];
    const setup: string[] = [];

    for (let wi = 0; wi < myWindows.length; wi++) {
      const win = myWindows[wi]!;
      const isAside = win.name !== rootWin.name;
      const winReset = conversationWasReset(win, prevCursors[win.name]);
      let lines: WindowConversationLine[];
      if (isRetake) {
        if ((versionBumped || explicitRetake) && !winReset && !tableSwitched) {
          const afterPartAt = latestPartVersionAt > 0 ? win.conversation.filter((l) => l.at >= latestPartVersionAt) : [];
          const afterPrev = linesAfterCursor(win, prevCursors[win.name]);
          lines = afterPartAt.length > 0 ? afterPartAt : afterPrev.length > 0 ? afterPrev : [...win.conversation];
        } else {
          lines = [...win.conversation];
        }
      } else if (isIncremental) {
        lines = linesAfterCursor(win, prevCursors[win.name]);
      } else {
        lines = [...win.conversation];
      }

      lines = lines.filter((line) => {
        const heard = evidence.witnessed.get(lineSource(win, line));
        return heard === undefined || (isRetake && heard.has(person.id));
      });
      if (!isIncremental) {
        for (const part of win.parts) {
          const source = setupSource(win, part);
          const heard = evidence.witnessed.get(source);
          if (heard && !(isRetake && heard.has(person.id))) continue;
          const txt = part.versions.at(-1)?.text.trim() ?? "";
          if (txt !== "") {
            setup.push(source);
            setupBlocks.push(isAside ? `[${windowLeaf(win.name)}] ${txt}` : txt);
          }
        }
      }

      if (lines.length > 0 && isAside) asideSet.add(windowLeaf(win.name));
      lines.forEach((line, idx) => collected.push({ win, isAside, line, winOrder: wi, idx }));
    }

    if (isIncremental && collected.length === 0) continue;

    collected.sort((a, b) => a.line.at - b.line.at || a.winOrder - b.winOrder || a.idx - b.idx);
    let content = setupBlocks.join("\n");
    const sources: JsonObject[] = [];
    for (const c of collected) {
      const source = lineSource(c.win, c.line);
      if (evidence.replacements.has(source)) continue;
      const who = speakerName(cast, c.line.from);
      const prefix = c.isAside ? `[${windowLeaf(c.win.name)}] ` : "";
      if (content !== "") content += "\n";
      sources.push({ source, start: content.length });
      content += `${prefix}${who}: ${c.line.text}`;
    }
    content = content.trimEnd();
    if (content === "" && !isRetake) continue;

    // Scan lines that reached THIS person alone for lore-marked secret ids (third parties outside an aside never see them).
    const secretTokens = await extractSecretsFromText(call, content);
    const secretTrouble: Unread[] = [];
    const held =
      secretTokens.length > 0
        ? await secretsHeld(world, { n: 1, op: "table", field: "secrets" }, person, undefined, turnRow, secretTokens, call.settings.secretConfidence, secretTrouble, nearOf(call), {})
        : [];
    const introduced: JsonObject = {};
    if (held.length && world.ctx) {
      const holder = personOfCharacter(world.ctx, person);
      const holdings = "id" in holder ? readKnowledge(world.ctx.state).holdings[holder.id] : undefined;
      for (const s of held) {
        if (holdings?.[s.fact]) s.events = [];
        else if (s.events.length) introduced[s.fact] = crypto.randomUUID();
      }
    }
    const holds = new Set(held.map((s) => s.fact));

    const replaceItem = isRetake ? (prior[0]?.id ?? null) : null;
    const dropExtras = isRetake ? prior.slice(1).map((p) => p.id) : [];
    const oldGave = isRetake ? prior.flatMap((p) => cast.record.of(person.id, "knowledge").filter((k) => k.fields.from === p.id)) : [];
    const keptSecrets = new Set(isRetake ? oldGave.flatMap((k) => (typeof k.fields.secret === "string" && holds.has(k.fields.secret) ? [k.fields.secret] : [])) : []);
    const struckItems = isRetake ? oldGave.filter((k) => !(typeof k.fields.secret === "string" && holds.has(k.fields.secret))) : [];
    const forgets = struckItems.length > 0 ? tableForgets(cast, evidence.tables, world.ctx, person, struckItems, player ? "player" : call.agent.id, job) : [];
    for (const priorItem of isRetake ? prior : []) {
      const proof = priorItem.fields._introduced;
      if (isRecord(proof)) for (const fact of keptSecrets) if (proof[fact] !== undefined) introduced[fact] ??= proof[fact];
    }

    const row: JsonObject = {
      of: targetTurn,
      moment: beatName,
      reach: "whole",
      content,
      table: rootWin.name,
      ...(asideSet.size > 0 ? { asides: [...asideSet] } : {}),
      ...(isRetake || held.length ? { secrets: [...holds], _introduced: introduced } : {}),
      _table: rootWin.name,
      _beat: beatName,
      _version: partVersion,
      _cursors: snapshotCursors(myWindows, membersByWindow),
      _lines: sources,
      _setup: setup,
      ...(isRetake ? { _cuts: [] } : {}),
    };

    plans.push({
      character: person,
      replaceItem,
      dropExtras,
      value: row,
      asides: [...asideSet],
      secrets: held,
      newSecrets: held.flatMap((s) => (keptSecrets.has(s.fact) ? [] : [s.fact])),
      struckKnowledge: struckItems.map((k) => k.id),
      forgets,
    });
    const tally = recordedPeople.get(person.id) ?? { character: person, count: 0, asides: new Set<string>() };
    tally.count += 1;
    for (const a of asideSet) tally.asides.add(a);
    recordedPeople.set(person.id, tally);
  }

  // Optional `played_to` for an off-stage table: mark each person at the table as played to that story time.
  const playedToTargetPeople = recordedPeople.size > 0 ? [...recordedPeople.values()].map((r) => r.character) : [...allPeopleById.values()];
  const playedToMinutes = playedToRaw !== null && world.ctx !== null ? storyTimeOf(world.ctx, playedToRaw) : null;

  const written = await call.deps.writes.run(() => {
    if (!current()) return null;
    const out: { character: string; perception: string; knowledge: string[] }[] = [];
    observe();
    const by = player ? "player" : call.agent.id;
    const changes: ChangeInput[] = holdingChanges(world.facts, CAST_LANE, by, job).map((c) => ({ ...c, ...LORE_STAMP }));
    for (const p of plans) {
      for (const s of p.secrets) {
        const grant = isRecord(p.value._introduced) ? p.value._introduced[s.fact] : undefined;
        for (const change of holdingChanges(s.events, CAST_LANE, by, job)) {
          if (change.op === "minds.learn" && typeof grant === "string") change.cite = { _rpeTableGrant: grant };
          changes.push(change);
        }
      }
      changes.push(...p.forgets);
    }
    if (changes.length > 0) {
      const u = cast.user;
      u.record(u.writeTarget({ chat: call.scope.chat, turn, job }), player ? changes.map((c) => ({ ...c, source: "player" as const })) : changes);
    }
    for (const p of plans) {
      const [row] = writeCast(call.deps.store, writer, [{ character: p.character.id, part: "perception", item: p.replaceItem, value: p.value }]);
      const perception = row?.item ?? "";
      for (const extraId of p.dropExtras) {
        writeCast(call.deps.store, writer, [{ character: p.character.id, part: "perception", item: extraId, value: { drop: true, why: `retaken beat ${beatName}` } }]);
      }
      const knowledgeWrites: CastWrite[] = p.newSecrets.map((fact): CastWrite => ({ character: p.character.id, part: "knowledge", item: null, value: { secret: fact, from: perception } }));
      const kIds = knowledgeWrites.length > 0 ? writeCast(call.deps.store, writer, knowledgeWrites).map((k) => k.item) : [];
      if (p.struckKnowledge.length > 0) {
        writeCast(call.deps.store, writer, p.struckKnowledge.map((k): CastWrite => ({ character: p.character.id, part: "knowledge", item: k, value: { drop: true, why: `retaken beat ${beatName}` } })));
      }
      out.push({ character: p.character.id, perception, knowledge: kIds });
    }
    if (playedToRaw !== null) {
      const awayWrites: CastWrite[] = playedToTargetPeople.map((person): CastWrite => ({
        character: person.id,
        part: "away",
        item: awayItemId(person.id),
        value: { played_to: playedToRaw, ...(playedToMinutes !== null ? { played_to_at: playedToMinutes } : {}) },
      }));
      if (awayWrites.length > 0) writeCast(call.deps.store, writer, awayWrites);
    }
    return out;
  }, call.tool);

  const after = await readingOrOffThread(call, reply);
  if (after === null) return reply;

  if (written === null) return reply.line("nothing_recorded", {}).fail();
  if (anyRetaken) reply.line("table_retaken", { beat: beatName, table: rootWin.name });
  else if (anyIncremental) reply.line("table_since", { table: rootWin.name });

  reply.line("table_recorded", { table: rootWin.name, beats: beatName });
  for (const rec of recordedPeople.values()) {
    const asides = [...rec.asides];
    reply.line("table_recorded_item", {
      who: rec.character.name,
      count: rec.count,
      one: rec.count === 1,
      ...(asides.length > 0 ? { asides: textOf(asides) } : {}),
    });
  }
  if (playedToRaw !== null) {
    reply.line("table_played_to", {
      table: rootWin.name,
      played_to: playedToRaw,
      who: textOf(playedToTargetPeople.map((p) => p.name)),
    });
  }

  const perceptions: JsonObject[] = [];
  const receipt: JsonObject[] = [];
  for (const [i, p] of plans.entries()) {
    const done = written[i];
    const item = done === undefined ? undefined : after.record.items.get(done.perception);
    const who = whoView(p.character);
    const id = done?.perception ?? null;
    perceptions.push({
      who,
      id,
      beat: beatName,
      ...(p.asides.length > 0 ? { asides: p.asides } : {}),
      ...(p.secrets.length > 0 ? { holds: p.secrets.map((s) => s.fact) } : {}),
      now: item === undefined ? null : perceptionView(after, item),
    });
    receipt.push({ who, id, beat: beatName });
  }
  return reply
    .data({
      table: rootWin.name,
      beats: [beatName],
      ...(anyRetaken ? { retaken: true } : {}),
      ...(anyIncremental ? { since: true } : {}),
      ...(playedToRaw !== null ? { played_to: playedToRaw } : {}),
      perceptions,
    })
    .receipt({ perceptions: receipt });
}

interface SpokenLine {
  window: SharedWindowView;
  line: WindowConversationLine;
}

/** At the strongest matching level, every candidate counts. Never break a tie by window order. */
function spokenLines(windows: readonly SharedWindowView[], query: string): SpokenLine[] {
  const norm = (s: string): string => s.trim().replace(/^["'“”]+|["'“”]+$/g, "").replace(/\s+/g, " ").toLowerCase();
  const target = norm(query);
  const matches: SpokenLine[] = [];
  let best = 0;
  for (const window of windows) {
    for (const line of window.conversation) {
      let rank = 0;
      if (line.id !== undefined && `${window.name}#${line.id}` === query) rank = 5;
      else if (line.id === query) rank = 4;
      else if (line.text.trim() === query) rank = 3;
      else if (best < 3 && target !== "") {
        const text = norm(line.text);
        if (text === target) rank = 2;
        else if (text.includes(target) || (text.length >= 8 && target.includes(text))) rank = 1;
      }
      if (rank === 0 || rank < best) continue;
      if (rank > best) matches.length = 0;
      best = rank;
      matches.push({ window, line });
    }
  }
  return matches;
}

/** Remove only spans the Keeper identified, retaining the setup and the offsets of every other line.
 * A later independent content write has no spans of its own; never apply the old offsets to it. */
function remainingTable(item: CastItem, replacements: ReadonlyMap<string, string>, previous: ReadonlyMap<string, Map<string, CastItem>>, writer: string) {
  const row = item.rows.findLast((r) => typeof r.value.content === "string");
  const text = row?.value.content;
  const spans = row?.value._lines;
  if (!row || typeof text !== "string" || !Array.isArray(spans)) return;
  const lines = spans.filter((l): l is { source: string; start: number } => isRecord(l) && typeof l.source === "string" && typeof l.start === "number");
  const cuts = Array.isArray(row.value._cuts) ? row.value._cuts.filter((s): s is string => typeof s === "string") : [];
  const landed: string[] = [];
  const removed: string[] = [];
  let secrets = item.fields.secrets;
  // A prior cut may still supply the fact. Count its current replacement, not the
  // original words, including when this call revises that replacement itself.
  for (const source of cuts) {
    const prior = previous.get(source)?.get(item.character);
    const old = prior?.fields.content;
    if (typeof old !== "string") continue;
    const next = replacements.get(source) ?? old;
    if (next !== old) removed.push(old);
    // A later writer may outlive the earlier correction. Reissue this cut from the actual
    // take, including the loss of knowledge even when that loss is already in force.
    if (replacements.has(source) && prior?.touched !== writer) {
      const take = item.rows.findLast((r) => r.value._table !== undefined)?.value;
      if (take && typeof take.content === "string" && Array.isArray(take._lines)) {
        const index = take._lines.findIndex((line) => isRecord(line) && line.source === source);
        const span = take._lines[index];
        const end = take._lines[index + 1];
        if (isRecord(span) && typeof span.start === "number") {
          removed.push(take.content.slice(span.start, isRecord(end) && typeof end.start === "number" ? end.start - 1 : undefined));
          secrets = take.secrets;
        }
      }
    }
    landed.push(next);
  }
  if (!removed.length && !lines.some((l) => replacements.has(l.source))) return;
  let content = lines.length ? text.slice(0, lines[0]!.start).trimEnd() : text;
  const kept: JsonObject[] = [];
  for (const [i, { source, start }] of lines.entries()) {
    const segment = text.slice(start, i + 1 < lines.length ? lines[i + 1]!.start - 1 : text.length);
    const replacement = replacements.get(source);
    if (replacement !== undefined) {
      cuts.push(source);
      landed.push(replacement);
      removed.push(segment);
      continue;
    }
    if (content !== "") content += "\n";
    kept.push({ source, start: content.length });
    content += segment;
  }
  return { content, kept, landed, removed, cuts, secrets };
}

/** Delivers what landed otherwise than played, strictly binding recipients to the line's or window's members (`4.72` (b)). */
async function perceiveLanded(args: JsonObject, call: CastCall, player: boolean): Promise<Reply> {
  const reply = call.reply();
  if (!player && call.right === "no") return reply.data({ refused: "right", right: call.right }).line("nothing_recorded", {}).fail();
  const rawList = args.landed;
  if (!Array.isArray(rawList)) return reply.line("unreadable", { field: "landed", value: JSON.stringify(rawList) }).fail();

  const current = playRevision(call);
  const cast = await readingOrOffThread(call, reply);
  if (cast === null) return reply;
  const turn = player ? null : (call.scope.turn ?? null);
  if (!current() || !activeWriter(cast, turn)) return reply.data({ refused: "no_reply" }).line("landed_no_reply").fail();
  const explicitTurn = typeof args.turn === "string" && args.turn.trim() !== "" ? args.turn.trim() : null;
  const targetTurn = explicitTurn ?? turn ?? cast.record.at.turns.at(-1) ?? null;
  const path = cast.record.at;
  if (targetTurn === null || !path.order.has(targetTurn) ||
      (path.replyOf(targetTurn) === null && (targetTurn !== turn || cast.user.turn(targetTurn)?.status !== "open"))) {
    return reply.data({ refused: "no_reply" }).line("landed_no_reply").fail();
  }
  const evidence = await playEvidence(cast, targetTurn, call.agent.job ?? null);
  // An owed job has a session of its own, not the session that holds this turn's windows.
  const searchScope: Scope = { ...call.scope, turn: targetTurn };
  if (call.deps.windows?.playSession !== undefined) {
    const session = call.deps.windows.playSession(searchScope);
    if (session === null) return reply.data({ refused: "no_reply" }).line("landed_no_reply").fail();
    searchScope.session = session;
  }

  if (rawList.length === 0) {
    // Empty `landed` confirmation: if `window`/`table`/`who` names people for whom nothing landed otherwise, close their `landed` ledger items without sending any perception.
    const reached = new Set<string>();
    const confirmWin = typeof args.window === "string" && args.window.trim() !== "" ? args.window.trim() : typeof args.table === "string" && args.table.trim() !== "" ? args.table.trim() : null;
    if (confirmWin !== null) {
      const win = await readPlayWindow(call, searchScope, confirmWin);
      if (win !== undefined) {
        const active = windowAt(win, targetTurn);
        if (!active) return reply.data({ refused: "no_reply" }).line("landed_no_reply").fail();
        const { people, groupKeys } = evidence.audience(active);
        for (const p of people) reached.add(`character:${p.id}`);
        for (const g of groupKeys) reached.add(g);
      } else {
        const solo = findCharacter(cast.store.db, cast.user.id, cast.chats, confirmWin.replace(/^@/, "").replace(/^character:/, ""));
        if (solo !== null) reached.add(`character:${solo.id}`);
      }
    }
    const rawWho = typeof args.who === "string" ? [args.who] : Array.isArray(args.who) ? args.who.filter((w): w is string => typeof w === "string") : [];
    for (const w of rawWho) {
      const clean = w.trim().replace(/^@/, "");
      if (clean.startsWith("ensemble:")) reached.add(clean);
      else {
        const c = findCharacter(cast.store.db, cast.user.id, cast.chats, clean.replace(/^character:/, ""));
        if (c !== null) reached.add(`character:${c.id}`);
      }
    }
    const closingTurn = call.scope.turn ?? targetTurn;
    if (!current()) return reply.line("nothing_recorded", {}).fail();
    if (reached.size > 0 && call.deps.ledger?.closeLanded !== undefined) {
      const run = call.run ?? call.callId;
      const close = call.deps.ledger.closeLanded;
      const closed = await call.deps.writes.run((db) => {
        if (!current()) return false;
        close(db, call.scope.user, call.scope.chat, [...reached], targetTurn, {
          piece: `${run}::${call.agent.id}`, run, agent: call.agent.id, turn: closingTurn, at: (call.deps.now ?? Date.now)(),
        });
        return true;
      }, call.tool);
      if (!closed) return reply.line("nothing_recorded", {}).fail();
    }
    return reply.data({ landed: [] }).receipt({ landed: [] });
  }

  // Load all play windows of this turn (plus any explicitly named window in the call) and their inner knots/asides.
  const loadedByName = new Map<string, SharedWindowView>();
  const stale = new Set<string>();
  const addTree = async (root: SharedWindowView | undefined): Promise<void> => {
    if (root === undefined || loadedByName.has(root.name)) return;
    for (const w of await loadWindowTree(call, searchScope, root)) {
      if (loadedByName.has(w.name)) continue;
      const current = windowAt(w, targetTurn);
      if (current) loadedByName.set(w.name, current);
      else stale.add(w.name);
    }
  };
  const knownNames = new Set(await call.deps.windows?.playWindows?.(searchScope));
  const matching = rawList.some((op) => isRecord(op) && typeof op.line === "string");
  if (matching) {
    for (const table of evidence.tables) knownNames.add(table.fields._table as string);
    for (const name of evidence.windows.keys()) if (name.startsWith("play/")) knownNames.add(name);
  }
  for (const name of knownNames) {
    if (loadedByName.has(name) || stale.has(name)) continue;
    const root = await readPlayWindow(call, searchScope, name);
    if (matching && !root) return reply.line("nothing_recorded", {}).fail();
    await addTree(root);
  }
  for (const raw of rawList) {
    if (isRecord(raw) && typeof raw.window === "string" && raw.window.trim() !== "") {
      await addTree(await readPlayWindow(call, searchScope, raw.window));
    }
  }
  const allWindows = [...loadedByName.values()];
  const allLineTexts = allWindows.flatMap((w) => w.conversation.map((l) => l.text));
  const allWindowNames = allWindows.map((w) => w.name);

  interface PlannedLanded {
    n: number;
    recipients: Character[];
    groupKeys: Set<string>;
    text: string;
    windowLabel: string;
    source: string;
    addition?: true;
    lineRef?: string;
  }

  const planned: PlannedLanded[] = [];
  // A repeated addition is identified within this reply, destination and witness. Count
  // identical occurrences in the batch so two deliberate additions remain two accounts.
  const additions = new Map<string, number>();
  const additionKey = (destination: string, text: string) => {
    const key = hashParts("landed-addition", targetTurn, destination, text);
    const ordinal = additions.get(key) ?? 0;
    additions.set(key, ordinal + 1);
    return hashParts(key, ordinal);
  };
  const replacements = new Map<string, string>();
  let fatalCount = 0;
  const skippedOps: JsonObject[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const n = i + 1;
    const raw = rawList[i];
    if (!isRecord(raw)) {
      fatalCount++;
      reply.report("unreadable_op", { n, op: "landed", field: "landed", value: JSON.stringify(raw) });
      skippedOps.push({ n, told: false });
      continue;
    }
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    const lineArg = typeof raw.line === "string" && raw.line.trim() !== "" ? raw.line.trim() : undefined;
    const windowArg = typeof raw.window === "string" && raw.window.trim() !== "" ? raw.window.trim() : undefined;
    if (text === "") {
      fatalCount++;
      reply.report("needs", { n, op: "landed", fields: textOf(["text"]) });
      skippedOps.push({ n, told: false });
      continue;
    }
    if (lineArg === undefined && windowArg === undefined) {
      fatalCount++;
      reply.report("needs_one", { n, op: "landed", fields: textOf(["line", "window"]) });
      skippedOps.push({ n, told: false });
      continue;
    }

    if (lineArg !== undefined) {
      // Changed or dropped line: code takes the window from that line itself — caller cannot override recipients.
      const matches = spokenLines(allWindows, lineArg);
      if (matches.length > 1) {
        fatalCount++;
        reply.report("landed_ambiguous_line", { n, matches: textOf(matches.map(({ window, line }) => line.id === undefined ? window.name : `${window.name}#${line.id}`)) });
        skippedOps.push({ n, told: false, reason: "ambiguous_line" });
        continue;
      }
      const matched = matches[0];
      if (matched === undefined) {
        fatalCount++;
        const near = nearIds(lineArg, allLineTexts, nearOf(call));
        reply.report("landed_no_line", { n, ...(near.length > 0 ? { near: textOf(near) } : {}) });
        skippedOps.push({ n, told: false, reason: "no_line" });
        continue;
      }
      const source = lineSource(matched.window, matched.line);
      const previous = replacements.get(source);
      if (previous !== undefined) {
        if (previous !== text) return reply.line("nothing_recorded", {}).fail();
        continue;
      }
      replacements.set(source, text);
      const { people, groupKeys } = evidence.audience(matched.window, source);
      if (people.length === 0) {
        reply.report("landed_nobody", { n, window: matched.window.name });
        skippedOps.push({ n, told: false, window: matched.window.name, reason: "nobody" });
        continue;
      }
      planned.push({
        n,
        recipients: people,
        groupKeys,
        text,
        windowLabel: matched.window.name,
        source,
        lineRef: matched.line.id,
      });
    } else if (windowArg !== undefined) {
      // Added thing: named by its play window (table, knot, aside) or solo person asked alone.
      const cleanWin = windowArg.replace(/^window:/, "");
      const win = loadedByName.get(cleanWin) ?? loadedByName.get(`play/${cleanWin}`);
      if (win !== undefined) {
        const { people, groupKeys } = evidence.audience(win);
        if (people.length === 0) {
          reply.report("landed_nobody", { n, window: win.name });
          skippedOps.push({ n, told: false, window: win.name, reason: "nobody" });
          continue;
        }
        planned.push({ n, recipients: people, groupKeys, text, windowLabel: win.name, source: additionKey(win.name, text), addition: true });
      } else if (!cleanWin.startsWith("play/") && !stale.has(cleanWin) && !stale.has(`play/${cleanWin}`)) {
        // Solo person asked alone (or ensemble group asked alone).
        const stripped = cleanWin.replace(/^@/, "");
        const groupKeys = new Set<string>();
        let recipients: Character[] = [];
        let label = cleanWin;
        if (stripped.startsWith("ensemble:")) {
          const allChars = charactersOf(cast.store.db, cast.user.id, cast.chats);
          const group = groupsOn(cast.record, allChars).get(groupKey(stripped.slice("ensemble:".length)));
          if (group !== undefined) {
            recipients = group.members.map((m) => m.character);
            groupKeys.add(`ensemble:${group.key}`);
            label = group.name;
          }
        } else {
          const target = stripped.startsWith("character:") ? stripped.slice("character:".length) : stripped;
          const solo = findCharacter(cast.store.db, cast.user.id, cast.chats, target);
          if (solo !== null) {
            recipients = [solo];
            label = solo.name;
          }
        }
        if (recipients.length === 0) {
          fatalCount++;
          const near = nearIds(cleanWin, allWindowNames, nearOf(call));
          reply.report("landed_no_window", { n, window: cleanWin, ...(near.length > 0 ? { near: textOf(near) } : {}) });
          skippedOps.push({ n, told: false, window: cleanWin, reason: "no_window" });
          continue;
        }
        const destination = groupKeys.values().next().value ?? `character:${recipients[0]!.id}`;
        planned.push({ n, recipients, groupKeys, text, windowLabel: label, source: additionKey(destination, text), addition: true });
      } else {
        fatalCount++;
        const near = nearIds(cleanWin, allWindowNames, nearOf(call));
        reply.report("landed_no_window", { n, window: cleanWin, ...(near.length > 0 ? { near: textOf(near) } : {}) });
        skippedOps.push({ n, told: false, window: cleanWin, reason: "no_window" });
        continue;
      }
    }
  }

  if (planned.length === 0) {
    reply.data({ landed: skippedOps });
    return fatalCount > 0 ? reply.fail() : reply;
  }

  const user = call.scope.user;
  const job = call.agent.job ?? null;
  const now = (call.deps.now ?? Date.now)();
  const writer: CastWriter = {
    user,
    turn,
    chat: call.scope.chat,
    by: call.agent.definition,
    agent: player ? null : call.agent.id,
    job,
    at: cast.clock?.now ?? null,
    now,
    ...(player ? { source: "player" as const } : {}),
  };

  const stamp = turn !== null && turn !== targetTurn ? { cite: { _rpeLandedTarget: targetTurn } } : undefined;
  const corrections: CastWrite[] = [];
  const forgets: ChangeInput[] = [];
  const witnesses = new Map<string, Character>();
  // Player changes made outside a turn stand at the head, not in the writer's historical reading.
  const head = turn !== null && path.replyOf(turn) !== null && evidence.replacements.size
    ? await readingOrOffThread({ ...call, scope: { ...call.scope, turn: undefined } }, reply) : cast;
  if (head === null) return reply;
  for (const p of planned) {
    for (const person of p.recipients) {
      const prior = evidence.replacements.get(p.source)?.get(person.id);
      if (prior) {
        const latest = head.record.items.get(prior.id) ?? prior;
        const content = latest.rows.findLast((r) => r.value.content !== undefined);
        // A retry sees its own pending revision, while the live head still holds the preceding delivery.
        const pending = job !== null && prior.touched === turn && latest.touched !== turn;
        if (latest.dropped || content?.value[p.addition ? "_addition" : "_replaces"] !== p.source ||
            (latest.fields.content !== prior.fields.content && !pending)) return reply.line("nothing_recorded", {}).fail();
      }
      if (!p.addition) witnesses.set(person.id, person);
    }
  }
  for (const [character, person] of witnesses) {
    const struck: CastItem[] = [];
    for (const item of evidence.tables) {
      if (item.character !== character) continue;
      const revised = remainingTable(item, replacements, evidence.replacements, turn ?? targetTurn);
      if (revised === undefined) continue;
      const latest = head.record.items.get(item.id);
      if (latest && (latest.fields.content !== item.fields.content || latest.dropped !== item.dropped ||
          latest.rows.findLast((r) => r.value.drop !== undefined || r.value.content !== undefined)?.by === "player")) {
        return reply.line("nothing_recorded", {}).fail();
      }
      const value: JsonObject = { of: targetTurn, content: revised.content, _lines: revised.kept, _cuts: revised.cuts };
      if (revised.content === "") value.drop = true;
      if (Array.isArray(revised.secrets) && revised.secrets.length > 0) {
        const resolve = secretResolver(call.deps.secretFact, user);
        const lost = new Set<FactId>();
        for (const token of revised.removed.join("\n").matchAll(SECRET_TOKEN_RE)) {
          const fact = await resolve(token[0]);
          if (fact !== null && revised.secrets.includes(fact)) lost.add(fact);
        }
        if (lost.size > 0) {
          for (const token of [revised.content, ...revised.landed].join("\n").matchAll(SECRET_TOKEN_RE)) {
            const fact = await resolve(token[0]);
            if (fact !== null) lost.delete(fact);
          }
          const kept = Array.isArray(item.fields.secrets) ? item.fields.secrets : revised.secrets;
          value.secrets = kept.filter((s) => typeof s !== "string" || !lost.has(s));
          for (const k of cast.record.of(character, "knowledge", true)) {
            if (k.dropped && k.rows.at(-1)?.value.of !== targetTurn) continue;
            if (k.fields.from === item.id && typeof k.fields.secret === "string" && lost.has(k.fields.secret)) struck.push(k);
          }
        }
      }
      corrections.push({ character, part: "perception", item: item.id, value });
    }
    if (struck.length > 0) {
      for (const k of struck) corrections.push({ character, part: "knowledge", item: k.id, value: { of: targetTurn, from: k.fields.from!, drop: true } });
      const ctx = worldAt(call.deps.store, user, turn, job, call.scope.chat);
      forgets.push(...tableForgets(cast, evidence.tables, ctx, person, struck, call.agent.id, job));
    }
  }

  // One transaction: an account or closure cannot survive a failed delivery, nor vice versa.
  const written = await call.deps.writes.run((db) => {
    if (!current()) return null;
    if (corrections.length > 0) {
      if (stamp) for (const correction of corrections) correction.stamp = stamp;
      writeCast(call.deps.store, writer, corrections);
    }
    if (forgets.length > 0) {
      const u = cast.user;
      if (stamp) for (const change of forgets) change.cite = { ...stamp.cite, ...(isRecord(change.cite) ? change.cite : {}) };
      u.record(u.writeTarget({ chat: call.scope.chat, turn, job }), forgets);
    }
    const out: { n: number; rows: { character: Character; perception: string }[] }[] = [];
    const reached = new Set<string>();
    const closingTurn = turn ?? targetTurn;
    for (const p of planned) {
      const rows: { character: Character; perception: string }[] = [];
      for (const group of p.groupKeys) reached.add(group);
      for (const person of p.recipients) {
        const who = `character:${person.id}`;
        reached.add(who);
        call.deps.ledger?.recordLanded?.(db, user, targetTurn, {
          source: p.source, writer: closingTurn, who, characterId: person.id, what: p.text, window: p.windowLabel,
          ...(p.lineRef !== undefined ? { line: p.lineRef } : {}),
        });
        const prior = evidence.replacements.get(p.source)?.get(person.id);
        if (prior?.fields.content === p.text && prior.touched === closingTurn) {
          rows.push({ character: person, perception: prior.id });
          continue;
        }
        const value: JsonObject = {
          of: targetTurn,
          moment: "landed otherwise",
          reach: "whole",
          content: p.text,
          landed: true,
          window: p.windowLabel,
          _cursors: { [p.windowLabel]: { groups: [...p.groupKeys] } },
          ...(p.addition ? { _addition: p.source } : { _replaces: p.source }),
          ...(p.lineRef !== undefined ? { replaces_line: p.lineRef } : {}),
        };
        const [row] = writeCast(call.deps.store, writer, [{ character: person.id, part: "perception", item: prior?.id ?? null, value, stamp }]);
        rows.push({ character: person, perception: row?.item ?? "" });
      }
      out.push({ n: p.n, rows });
    }
    if (fatalCount === 0 && reached.size) {
      const run = call.run ?? call.callId;
      call.deps.ledger?.closeLanded?.(db, user, call.scope.chat, [...reached], targetTurn, {
        piece: `${run}::${call.agent.id}`, run, agent: call.agent.id, turn: closingTurn, at: now,
      });
    }
    return { out };
  }, call.tool);

  if (written === null) return reply.line("nothing_recorded", {}).fail();
  const after = await readingOrOffThread(call, reply);
  if (after === null) return reply;

  const landedData: JsonObject[] = [...skippedOps];
  const receipt: JsonObject[] = [];
  for (const [i, p] of planned.entries()) {
    const done = written.out[i]!;
    reply.line("landed_told", {
      n: p.n,
      who: textOf(p.recipients.map((c) => c.name)),
      ...(!p.addition ? { line: true } : {}),
      window: p.windowLabel,
    });
    const delivered = done.rows.map((r) => ({ who: whoView(r.character), id: r.perception }));
    landedData.push({
      n: p.n,
      told: true,
      window: p.windowLabel,
      ...(p.lineRef !== undefined ? { line: p.lineRef } : {}),
      who: p.recipients.map((c) => whoView(c)),
      perceptions: delivered,
    });
    receipt.push({ n: p.n, window: p.windowLabel, perceptions: delivered });
  }
  landedData.sort((a, b) => Number(a.n) - Number(b.n));
  return reply.data({ landed: landedData }).receipt({ landed: receipt });
}

async function perceive(args: JsonObject, call: CastCall): Promise<Reply> {
  if (args.table !== undefined) return perceiveTable(args, call, false);
  if (args.landed !== undefined) return perceiveLanded(args, call, false);
  return perceiveAs(args, call, false);
}

/**
 * `perceive` as the player writes it from a page: the same reading and the same writes, his own change of no turn (`writeTarget`,
 * source `player`), placed after the newest reply, so it lands while a run goes on and in a branch with no turn of its own. A
 * perception with no reply named is of the newest turn of the path. The call is of no turn.
 */
export function perceiveAsPlayer(args: JsonObject, call: CastCall): Promise<Reply> {
  return perceiveAs(args, call, true);
}

async function perceiveAs(args: JsonObject, call: CastCall, player: boolean): Promise<Reply> {
  const reply = call.reply();
  if (!player && call.right === "no") return reply.data({ refused: "right", right: call.right }).line("nothing_recorded", {}).fail();
  const ownOnly = !player && call.right === "own";
  if (ownOnly && call.agent.plays === undefined) return reply.line("plays_none", { tool: call.tool }).fail();
  const list = args.perceptions;
  if (!Array.isArray(list) || list.length === 0) return reply.line("no_perceptions", {}).fail();
  const cast = await readingOrOffThread(call, reply);
  if (cast === null) return reply;
  const turn = player ? null : (call.scope.turn ?? null);

  const world = new SecretWorld(
    () => worldAt(call.deps.store, call.scope.user, turn, call.agent.job ?? null, call.scope.chat),
    (book, entry) => (call.deps.books === undefined ? Promise.resolve(null) : call.deps.books({ user: call.scope.user, chat: call.scope.chat }, book, entry)),
    secretResolver(call.deps.secretFact, call.scope.user),
  );
  const fresh = new Map<string, string>();
  const reads: PerceptionRead[] = [];
  for (const [i, raw] of list.entries()) reads.push(await readPerception(call, cast, world, fresh, i + 1, raw, ownOnly));
  if (reads.some((x) => x.fatal.length > 0)) return refused(reply, reads, () => READS);
  // Where each perception comes from, beside its own told_by and reliability: the write's source; the player's own is the player's.
  if (!player) {
    for (const [i, x] of reads.entries()) {
      if (x.planned === undefined) continue;
      readSource(call, x, list[i] as JsonObject);
      x.planned.prov = x.prov;
    }
  }
  const planned = reads.flatMap((x) => (x.planned === undefined ? [] : [x.planned]));

  const user = call.scope.user;
  const job = call.agent.job ?? null;
  const castOverwrites = findCastOverwrites(
    call.deps.store,
    user,
    call.scope.chat,
    turn,
    planned.flatMap((p) => (p.item === null || p.character.startsWith("new:") ? [] : [{ n: p.n, op: OP, name: p.name, character: p.character, part: "perception" as const, item: p.item, value: p.value }])),
  );
  const writer: CastWriter = { user, turn, chat: call.scope.chat, by: call.agent.definition, agent: player ? null : call.agent.id, job, at: cast.clock?.now ?? null, now: (call.deps.now ?? Date.now)(), ...(player ? { source: "player" as const } : {}) };
  const written = await call.deps.writes.run((db) => {
    // Each character named that the cast did not hold is made first, not yet cast.
    const ids = makeFresh(db, call, fresh, writer.now);
    const out: { character: string; perception: string; knowledge: string[] }[] = [];
    for (const p of planned) {
      const character = ids.get(p.character) ?? p.character;
      const [row] = writeCast(call.deps.store, writer, [{ character, part: "perception", item: p.item, value: p.value, ...stampOn(p.prov) }]);
      const perception = row?.item ?? "";
      const source: JsonObject = { from: perception, ...(typeof p.value.told_by === "string" ? { told_by: p.value.told_by } : {}) };
      const knowledge: CastWrite[] = [
        ...p.knows.map((text): CastWrite => ({ character, part: "knowledge", item: null, value: { text, ...source }, ...stampOn(p.prov) })),
        ...p.newSecrets.map((fact): CastWrite => ({ character, part: "knowledge", item: null, value: { secret: fact, ...source }, ...stampOn(p.prov) })),
      ];
      out.push({ character, perception, knowledge: writeCast(call.deps.store, writer, knowledge).map((k) => k.item) });
      writeCast(call.deps.store, writer, p.struck.map((k): CastWrite => ({ character, part: "knowledge", item: k, value: { drop: true, ...(typeof p.value.why === "string" ? { why: p.value.why } : {}) }, ...stampOn(p.prov) })));
      // A strike taken back stands again the knowledge it struck with it.
      writeCast(call.deps.store, writer, p.stands.map((k): CastWrite => ({ character, part: "knowledge", item: k, value: { drop: false }, ...stampOn(p.prov) })));
    }
    // A secret's fact is recorded before anyone holds it (the lore's own); each perception's holdings, then what its strike lets go (the perception's).
    const by = player ? "player" : call.agent.id;
    const changes = [
      ...holdingChanges(world.facts, CAST_LANE, by, job).map((c) => ({ ...c, ...LORE_STAMP })),
      ...planned.flatMap((p) => holdingChanges([...p.secrets.flatMap((s) => s.events), ...p.forgets.flatMap((f) => f.events), ...p.holdsAgain.flatMap((h) => h.events)], CAST_LANE, by, job).map((c) => ({ ...c, ...(stampOn(p.prov).stamp ?? {}) }))),
    ].map((c) => (player ? { ...c, source: "player" as const } : c));
    if (changes.length > 0) {
      const u = call.deps.store.user(user);
      u.record(u.writeTarget({ chat: call.scope.chat, turn, job }), changes);
    }
    return out;
  }, call.tool);
  for (const name of fresh.values()) reply.line("added", { who: name });

  const after = await readingOrOffThread(call, reply);
  if (after === null) return reply;
  await reportCastOverwrites(call, reply, castOverwrites);
  for (const x of reads) leftOut(reply, x, READS.reads);
  if (!player) sourceLines(reply, reads, call.agent.definition);
  const perceptions: JsonObject[] = [];
  const receipt: JsonObject[] = [];
  for (const [i, p] of planned.entries()) {
    const done = written[i];
    const item = done === undefined ? undefined : after.record.items.get(done.perception);
    const who = whoView({ id: done?.character ?? p.character, name: p.name });
    const id = done?.perception ?? null;
    // What the write made of the perception that the call did not send: the knowledge it added, and the secrets it gave, struck, stood again and let go.
    const made: JsonObject = {
      knowledge: done?.knowledge ?? [],
      ...(p.secrets.length > 0 ? { holds: p.secrets.map((s) => s.fact) } : {}),
      ...(p.struck.length > 0 ? { struck: p.struck } : {}),
      ...(p.stands.length > 0 ? { stands: p.stands } : {}),
      ...(p.forgets.some((f) => f.events.length > 0) ? { lets_go: p.forgets.flatMap((f) => (f.events.length > 0 ? [f.fact] : [])) } : {}),
      ...(p.holdsAgain.some((h) => h.events.length > 0) ? { holds_again: p.holdsAgain.flatMap((h) => (h.events.length > 0 ? [h.fact] : [])) } : {}),
    };
    perceptions.push({ n: p.n, ...(p.prov !== undefined ? provenanceData(p.prov) : {}), who, id, now: item === undefined ? null : perceptionView(after, item), ...made });
    receipt.push({ n: p.n, who, id, ...made });
  }
  return reply.data({ perceptions }).receipt({ perceptions: receipt });
}

const LANDED_PROPERTIES: Record<string, JsonObject> = {
  line: TEXT,
  window: TEXT,
  text: TEXT,
};

export const PERCEIVE: CastToolSpec = {
  name: "perceive",
  family: "cast",
  tier: "write",
  lane: CAST_LANE,
  right: "records.cast",
  properties: {
    table: TEXT,
    played_to: TEXT,
    landed: { type: "array", items: { type: "object", properties: LANDED_PROPERTIES, required: ["text"] } },
    perceptions: { type: "array", minItems: 1, items: { type: "object", properties: PROPERTIES, required: ["who"] } },
  },
  required: [],
  example: {
    perceptions: [
      { who: "Bram", moment: "Wren opens the letter", reach: "part", content: "From behind the bar: Wren breaks a seal and goes pale.", missed: "What the letter says.", knows: ["Wren had a sealed letter."] },
      { who: "Odile", moment: "Wren opens the letter", reach: "told", content: "Bram says Wren read a letter and went white.", told_by: "Bram", reliability: "He saw it himself.", secrets: ["wi:vale-book:e-7:0"] },
    ],
  },
  run: perceive,
};
