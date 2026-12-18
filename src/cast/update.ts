// `cast_update` (plan §7.1, §7.2, §6.8): the omniscient side's writes to the cast as named
// operations, applied in order, one call writing many: casting (with its group and whether it is
// parked), the sources bound, the base, growth, history, relationships, where a principal is while
// away, knowledge, notes kept on a character, and the mark that a migrated character's old mind files
// have been filed (§15.2). The schema holds nothing back, so every call reaches this
// code, which reads each operation itself, in whatever shape an argument was sent when what was meant
// can be read. An argument an operation does not read, or whose value cannot be read (a number off
// its scale), is left out: the operation is written with the rest, and the answer names what was left
// out, once, with what that operation reads. An operation that cannot be read at all (none of the
// list, a source Lumiverse does not hold, an item the path does not hold) answers the whole call, and
// nothing is written. The user's setting for the story lane is held by the harness's gate before the
// call ever runs (the spec's tier and lane), so the tool asks nothing itself. What goes ahead is
// written in one queued write, and the answer says what each operation wrote and how its part of the
// record now stands; its receipt (plan §5.2) is each operation's number, its op, the character and the
// id it wrote under, with what the record made of it that the call did not send (the secrets held and
// let go, a bound source's title, the sources a base is older than). Only an explicit casting can
// introduce a new name, known throughout the call so it can bind, draw and cast in any order.
// Knowledge that names a secret the lore marks makes the character its holder on
// the call's turn, the way a perception that names it does (`secrets.ts`); a secret that cannot be
// held is left out, and said.

import type { PgQueryable } from "../app";
import type { CallLane } from "../shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { readList } from "rp-harness/helpers";
import type { ReadContext } from "../engine/registry";
import { NUMBER, oneOf, type Reply, TEXT, TEXTS, YES_NO } from "../iface/kit";
import { classifyCastOp, improviseBoxFlags, summarizeNear } from "../iface/improvise";
import { clipLine, isCastMakingOp, isCastNearLook, localNearSearch, namesNear, NEAR_CAST_OPS, type NearAsk, type NearResult, nearTokens, renderNear } from "../iface/near";
import { type Fields, type Lines, textOf } from "../iface/texts";
import { isRecord } from "../shared/json";
import { sessionDisplayName } from "../shared/session-name";
import type { LedgerEvent } from "../shared/ledger";
import { type FactId, HOLDING_BELIEFS, HOLDING_HOWS, type HoldingBelief, type HoldingHow } from "../shared/minds";
import type { Lane } from "../store";
import { nearestOf } from "../iface/reading";
import { PROVENANCE_PROPERTIES, type Provenance, provenanceData } from "../iface/source";
import { type Beat, beatsAt, resolveBeats } from "./beats";
import { groupsOn } from "./ensemble";
import { baseView, type CastCall, type CastReading, type CastToolSpec, findCastOverwrites, growthOver, itemView, nearIds, nearOf, type NearSettings, readingOrOffThread, reportCastOverwrites, sourceView, whoView } from "./kit";
import { LORE_STAMP, PROVENANCE_READS, readSource, shownReads, sourceLines, stampOn } from "./source";
import {
  addCharacter,
  BASE_PARTS,
  type BasePart,
  baseOf,
  bindingsOf,
  bindSource,
  CASTINGS,
  charactersOf,
  characterTarget,
  groupKey,
  castingInForce,
  castingItemId,
  awayItemId,
  type CastWrite,
  type CastWriter,
  type CastItem,
  type Character,
  findCharacter,
  nameKey,
  RELATIONSHIP_DIMENSIONS,
  relationshipItemId,
  setPerson,
  type RowPart,
  SOURCE_KINDS,
  type SourceKind,
  sourceKey,
  unbindSource,
  writeBase,
  writeCast,
} from "./record";
import { MINDS_FILE } from "./carried";
import { carriedLines, type MindsCarry, mindsCarry, recordCarried } from "./carry";
import { fileName, fileNamed, importedFiles, isFiled } from "./imported";
import { type Named, namesIn, storyTimeOf, towardOf } from "./refs";
import { forgetsOf, type HoldingGiven, holdingChanges, personNamed, secretResolver, secretsHeld, secretsLetGo, SecretWorld, worldAt } from "./secrets";
import { ownCastTarget, rejectPerceiveRight } from "./self";
import { type SourceNow, type SourceReader, sourcesNow } from "./sources";

/** The lane every operation of the tool writes to: the cast is the story's side of a turn. */
export const CAST_LANE: Lane = "story";

/** Every operation, in the order the tool's file lists them. */
export const UPDATE_OPERATIONS = ["cast", "bind", "base", "growth", "history", "relationship", "away", "knowledge", "note", "filed"] as const;
type Op = (typeof UPDATE_OPERATIONS)[number];

/** How an argument is read: words; a name or an id; a list of them; true or false; a whole number from 0; a number in a range; a relationship's dimension (on the scale the setting `cast.dimensionScale` gives); one of a list. */
export type Kind = "text" | "name" | "texts" | "flag" | "whole" | "dimension" | Readonly<{ min: number; max: number }> | readonly string[];

const DROP = { drop: "flag", why: "text" } as const;
const DIMENSIONS = Object.fromEntries(RELATIONSHIP_DIMENSIONS.map((d) => [d, "dimension"])) as Record<(typeof RELATIONSHIP_DIMENSIONS)[number], "dimension">;

/** The arguments each operation takes besides `op` and `who`, each read as its kind. */
const ARGS: Readonly<Record<Op, Readonly<Record<string, Kind>>>> = {
  cast: { as: CASTINGS, line: "text", person: "name", group: "text", parked: "flag", why: "text" },
  bind: { card: "name", persona: "name", entry: "name", memory: "name", defines: "text", drop: "flag" },
  base: { seed: "text", soul: "text", inner_voice: "text", background: "text", appearance: "text", lines: "text" },
  growth: { id: "name", text: "text", cause: "text", accept: "flag", ...DROP },
  history: { id: "name", text: "text", beats: "texts", ...DROP },
  relationship: { with: "name", text: "text", ...DIMENSIONS, ...DROP },
  away: { whereabouts: "text", place: "name", names: "texts", intention: "text", until: "text", played_to: "text", ...DROP },
  knowledge: { id: "name", text: "text", secret: "name", told_by: "name", learned: HOLDING_HOWS, belief: HOLDING_BELIEFS, sure: { min: 0, max: 1 }, about: "texts", how: "text", ...DROP },
  note: { id: "name", text: "text", about: "text", ...DROP },
  filed: { files: "texts", drop: "flag" },
};

const TEXT_OR_TEXTS: JsonObject = { anyOf: [TEXTS, TEXT] };

/**
 * The arguments an operation may carry, each with its JSON schema so RPH/Pi checks types and fixed
 * choices before the tool runs; unknown keys stay open so an operation reports what it did not read.
 */
export const UPDATE_PROPERTIES: Record<string, JsonObject> = {
  op: oneOf(UPDATE_OPERATIONS),
  who: TEXT,
  id: TEXT,
  as: oneOf(CASTINGS),
  line: TEXT,
  person: TEXT,
  group: { anyOf: [TEXT, { type: "null" }] },
  parked: YES_NO,
  card: TEXT,
  persona: TEXT,
  entry: TEXT,
  memory: TEXT,
  defines: TEXT,
  seed: TEXT,
  soul: TEXT,
  inner_voice: TEXT,
  background: TEXT,
  appearance: TEXT,
  lines: TEXT,
  text: TEXT,
  cause: TEXT,
  beats: TEXT_OR_TEXTS,
  with: TEXT,
  ...Object.fromEntries(RELATIONSHIP_DIMENSIONS.map((d) => [d, NUMBER])),
  whereabouts: TEXT,
  place: TEXT,
  names: TEXT_OR_TEXTS,
  intention: TEXT,
  until: TEXT,
  played_to: TEXT,
  how: TEXT,
  secret: TEXT,
  told_by: TEXT,
  learned: oneOf(HOLDING_HOWS),
  belief: oneOf(HOLDING_BELIEFS),
  sure: { type: "number", minimum: 0, maximum: 1 },
  about: TEXT_OR_TEXTS,
  files: TEXT_OR_TEXTS,
  accept: YES_NO,
  drop: YES_NO,
  why: TEXT,
  near: YES_NO,
  ...PROVENANCE_PROPERTIES,
};

/** Something a call says that cannot be read: the answers' line that says so, and its fields; `kept` when it is one item left out of a list whose other items were kept, or a value kept as sent (`applied`) though it is past what it should be. */
export interface Unread {
  line: string;
  fields: Fields;
  kept?: boolean;
  applied?: JsonValue;
}

export function isUnread(v: unknown): v is Unread {
  return typeof v === "object" && v !== null && "line" in v;
}

/**
 * One item of a call (an operation, a perception, a memory) as it was read: what makes it unreadable
 * (the whole call is answered with it, and nothing is written), values it could not read (left out
 * of what it writes, and named in the answer), and the arguments it was sent that it does not read.
 */
export interface ItemRead {
  n: number;
  /** What kind of item it is, as the answers name it; none when that could not be read. */
  op?: string;
  fatal: Unread[];
  unread: Unread[];
  ignored: string[];
  /** Where it comes from, how exact and how sure, when it is written as a change of its own: read by `readSource`. */
  prov?: Provenance;
}

/** What a kind of item reads; what every one of it needs; and what a new one needs. */
export interface Reads {
  reads: readonly string[];
  needs: readonly string[];
  newNeeds: readonly string[];
}

/** The arguments an item was sent that it does not read. */
export function ignoredOf(given: JsonObject, reads: readonly string[]): string[] {
  return Object.keys(given).filter((k) => !reads.includes(k) && given[k] !== undefined && given[k] !== null);
}

/** The answer to a call one of whose items cannot be read at all: every item's trouble, each with what that kind of item reads, and that nothing was written. */
export function refused(reply: Reply, items: readonly ItemRead[], readsOf: (op: string) => Reads): Reply {
  for (const it of items) {
    for (const u of [...it.fatal, ...it.unread]) reply.line(u.line, u.fields);
    if (it.op === undefined || it.fatal.length + it.unread.length + it.ignored.length === 0) continue;
    const { reads, needs, newNeeds } = readsOf(it.op);
    reply.line("op_takes", { op: it.op, reads: textOf(shownReads(reads)), needs: textOf(needs), new_needs: textOf(newNeeds), ignored: textOf(it.ignored) });
  }
  return reply.line("nothing_recorded", {}).fail();
}

/** What an item that was written was written without, reported once, with what that kind of item reads. */
export function leftOut(reply: Reply, it: ItemRead, reads: readonly string[]): void {
  for (const u of it.unread) reply.report(u.line, u.fields);
  const left = [...new Set([...it.ignored, ...it.unread.flatMap((u) => (u.kept === true ? [] : [String(u.fields.field)]))])];
  if (it.op !== undefined && left.length > 0) reply.report("not_read", { n: it.n, op: it.op, left: textOf(left), reads: textOf(shownReads(reads)) });
}

/** Values an item needs: one sent but unreadable makes the item unreadable, said as what could not be read; those not sent are said to be needed, in one line. */
export function needed(it: ItemRead, fields: readonly string[]): ItemRead {
  const missing: string[] = [];
  for (const field of fields) {
    const at = it.unread.findIndex((u) => u.fields.field === field);
    if (at >= 0) it.fatal.push(...it.unread.splice(at, 1));
    else missing.push(field);
  }
  if (missing.length > 0) it.fatal.push({ line: "needs", fields: { n: it.n, op: it.op, fields: missing } });
  return it;
}

/** Only an explicit introduction can claim a free name. A group is a session, not a character. */
export function characterNamed(cast: CastReading, characters: readonly Character[], fresh: Map<string, string>, said: string, introduce: boolean): Pick<Character, "id" | "name" | "person"> | Unread {
  const found = characterTarget(characters, said);
  if (typeof found === "string") return { line: found, fields: { who: said } };
  if (found !== null) return found;
  if (!introduce || groupsOn(cast.record, characters).has(groupKey(said))) return { line: "no_character", fields: { who: said } };
  const key = nameKey(said);
  const name = fresh.get(key) ?? said.trim();
  fresh.set(key, name);
  return { id: `new:${key}`, name, person: null };
}

/** Makes, inside the call's write, each character it named that the cast did not hold: their ids, by the stand-in ids its items used. */
export async function makeFresh(db: PgQueryable, call: CastCall, fresh: ReadonlyMap<string, string>, now: number): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const [key, name] of fresh) ids.set(`new:${key}`, (await addCharacter(db, call.scope.user, call.scope.chat, name, now)).id);
  return ids;
}

/** An operation read: `character` is the character's id, or `new:<name key>` for one this call makes. */
interface Planned {
  n: number;
  op: Op;
  character: string;
  name: string;
  /** What it writes: the fields of a row, the base's parts, a binding's `defines`. */
  value: JsonObject;
  /** A row's part, and the item it writes: an id the path holds, or null for a new one (keyed parts are named at the write). */
  part?: RowPart;
  item?: string | null;
  /** For `filed`: the carried mind files it marks filed, by their items' ids. */
  files?: string[];
  /** For `filed` of the `minds` notes: what marking them carries (`carry.ts`). */
  carry?: MindsCarry;
  /** A binding's source, and what Lumiverse holds of it now. */
  source?: { kind: SourceKind; ref: string; now: SourceNow | null };
  /** For a base: each bound source's revision as it was read for this call. */
  seen?: Record<string, string>;
  /** For knowledge of a secret: the holding it makes, with the events that make it (none when they hold it so already). */
  holds?: { fact: FactId; events: LedgerEvent[] };
  /** For knowledge it strikes, or gives another secret: the holding of the secret it gave taken back, with the events that do. */
  forgets?: { fact: FactId; events: LedgerEvent[] }[];
  /** For a casting: the world's person the character is, by its entity's id, to keep on the character. */
  person?: string;
  /** For a relationship: who it is toward, by reference (a character's id, the world's person, or the name). */
  toward?: string;
  /** Where it comes from, as the call gave it; none for an operation that writes no change (a binding, a base). */
  prov?: Provenance;
}

/** One operation as read, and what it writes when it can be read. */
interface OpRead extends ItemRead {
  planned?: Planned;
}

/**
 * One argument of the `n`th item of a call (`op` names what kind of item) read as its kind, in any
 * shape that says it; undefined when it is not given. `lines` give the words for what a value takes;
 * a word outside a fixed list is answered with the list ranked by `near`, the chat's near-match settings.
 */
export function readArg(lines: Lines, n: number, op: string, field: string, kind: Kind, said: JsonValue | undefined, near: NearSettings, scale = 100): JsonValue | Unread | undefined {
  if (said === undefined || said === null) return undefined;
  const unreadable = (choices: readonly JsonValue[] = [], wants?: string): Unread => ({
    line: "unreadable_op",
    fields: { n, op, field, value: JSON.stringify(said), choices: textOf(choices), ...(wants !== undefined ? { wants: lines.line(`wants_${wants}`) ?? "" } : {}) },
  });
  const number = typeof said === "number" ? said : typeof said === "string" && said.trim() !== "" && Number.isFinite(Number(said)) ? Number(said) : null;
  if (Array.isArray(kind)) {
    if (typeof said === "string" && kind.includes(said.trim())) return said.trim();
    // A word outside a fixed list is answered with the list, nearest first, and with where whatever was meant by it is recorded (D-169).
    const records = typeof said === "string" ? RECORDED_IN[`${op}.${field}`] : undefined;
    if (typeof said !== "string" || records === undefined) return unreadable(kind);
    return { line: "outside_list", fields: { n, op, field, value: JSON.stringify(said), choices: textOf(nearestOf(said, kind, near)), records } };
  }
  if (kind === "dimension") {
    // A dimension past its scale is applied as it was sent, and said to be past it; only what is no number at all is left out.
    if (number === null) return { line: "out_of_range", fields: { n, op, field, value: JSON.stringify(said), min: -scale, max: scale } };
    return number >= -scale && number <= scale ? number : { line: "past_scale", fields: { n, op, field, value: JSON.stringify(said), min: -scale, max: scale }, kept: true, applied: number };
  }
  if (typeof kind === "object") {
    const range = kind as Readonly<{ min: number; max: number }>;
    return number !== null && number >= range.min && number <= range.max ? number : { line: "out_of_range", fields: { n, op, field, value: JSON.stringify(said), min: range.min, max: range.max } };
  }
  switch (kind) {
    case "text": {
      // Words sent in another shape (a list, an object, a number) are kept as they were sent.
      const text = typeof said === "string" ? said.trim() : JSON.stringify(said);
      return text === "" || text === "[]" || text === "{}" ? undefined : text;
    }
    case "name": {
      if (typeof said !== "string" && typeof said !== "number") return unreadable([], "name");
      const name = String(said).trim();
      return name === "" ? undefined : name;
    }
    case "texts": {
      const parsed = readList(said);
      const list =
        parsed !== undefined
          ? parsed
          : typeof said === "string" && /[\r\n]/.test(said)
            ? said
                .split(/\r?\n/)
                .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
                .filter((line) => line !== "")
            : [said];
      if (!list.every((x) => typeof x === "string" || typeof x === "number")) return unreadable([], "texts");
      const texts = list.map((x) => String(x).trim()).filter((x) => x !== "");
      return texts.length === 0 ? undefined : texts;
    }
    case "flag":
      return typeof said === "boolean" ? said : said === "true" || said === "false" ? said === "true" : unreadable([true, false]);
    case "whole":
      return number !== null && Number.isInteger(number) && number >= 0 ? number : unreadable([], "whole");
  }
}

/**
 * Where whatever a writer meant by a word outside a fixed list is recorded, by the item and its field: the words of the same write
 * (a casting's `line`, a mind entry's `text`, a perception's `content`) or the knowledge a statement of it is (`how`).
 */
const RECORDED_IN: Readonly<Record<string, string>> = {
  "cast.as": "line",
  "mind.kind": "text",
  "perception.reach": "content",
  "perception.learned": "reliability",
  "perception.belief": "reliability",
  "knowledge.learned": "how",
  "knowledge.belief": "how",
};

/**
 * A number sent under a name that is none of a relationship's dimensions is a dimension outside the list: answered with the list,
 * ranked by `near` (the chat's near-match settings), and with where what was meant is written (the relationship's own `text`), kept
 * apart from what the item does not read.
 */
export function outsideDimensions(it: ItemRead, given: JsonObject, near: NearSettings): void {
  for (const key of [...it.ignored]) {
    const said = given[key];
    const number = typeof said === "number" ? said : typeof said === "string" && said.trim() !== "" && Number.isFinite(Number(said)) ? Number(said) : null;
    if (number === null) continue;
    it.unread.push({ line: "outside_list", fields: { n: it.n, op: it.op ?? "relationship", field: "dimension", value: JSON.stringify(key), choices: textOf(nearestOf(key, RELATIONSHIP_DIMENSIONS, near)), records: "text" }, kept: true });
    it.ignored = it.ignored.filter((k) => k !== key);
  }
}

/** The ids of the sources of one kind bound to any character of the chat: where a source Lumiverse does not hold is looked for among the near ones. */
async function boundAnywhere(call: CastCall, cast: CastReading, kind: SourceKind): Promise<string[]> {
  const { db } = call.deps.store;
  const user = call.scope.user;
  const refs: string[] = [];
  for (const c of await charactersOf(db, user, cast.chats)) {
    for (const b of await bindingsOf(db, user, c.id)) if (b.kind === kind) refs.push(b.ref);
  }
  return [...new Set(refs)];
}

/** What a kind of operation reads besides `op`, what every one of it needs, and what a new item of it needs. */
function readsOf(op: string): Reads {
  const name = op as Op;
  return {
    // The source, precision and standing belong to the operations written as changes: a binding and a base are written beside them.
    reads: ["who", ...(NEAR_CAST_OPS.has(name) ? ["near"] : []), ...Object.keys(ARGS[name]), ...(name === "bind" || name === "base" ? [] : PROVENANCE_READS)],
    needs: name === "relationship" ? ["who", "with"] : name === "filed" ? ["who", "files"] : ["who"],
    // Knowledge is words, a secret, or both: a new one needs one of them, which `readOp` says when it has neither. A casting needs `as` where none is in force.
    newNeeds: name === "growth" || name === "history" || name === "note" ? ["text"] : name === "cast" ? ["as"] : [],
  };
}

/** What a call works with while it reads its operations. */
interface Reading {
  call: CastCall;
  cast: CastReading;
  characters: Character[];
  introductions: ReadonlySet<string>;
  /** Names introduced by an explicit casting in this call, made only after the entire call passes. */
  fresh: Map<string, string>;
  /** Each character's bindings as they stand after the operations read so far, by source key, with what Lumiverse holds now. */
  bound: Map<string, Map<string, { kind: SourceKind; ref: string; now: SourceNow | null }>>;
  /** Reads a source live once per call. */
  read: (kind: SourceKind, ref: string) => Promise<SourceNow | null>;
  /** Where knowledge holds the secrets it names: the state at the call's own point, a turn's or a job's. */
  world: SecretWorld;
  /** The world as the call's turn plays it, read once, for the people and places the words name; null where the chat plays none. */
  ctx: () => ReadContext | null;
  /** What a word names in the world (the engine's one reading of names), at the call's own point. */
  names: (said: string) => Promise<Named>;
  /** The story's beats at the call's own point, read once; null where the store holds no story record to check a link against. */
  beats: () => Beat[] | null;
}

/** The bindings of a character as the call has them so far, read live on first use. */
async function boundOf(r: Reading, character: string): Promise<Map<string, { kind: SourceKind; ref: string; now: SourceNow | null }>> {
  let bound = r.bound.get(character);
  if (bound === undefined) {
    bound = new Map();
    if (!character.startsWith("new:")) {
      for (const b of await bindingsOf(r.call.deps.store.db, r.call.scope.user, character)) bound.set(sourceKey(b.kind, b.ref), { kind: b.kind, ref: b.ref, now: await r.read(b.kind, b.ref) });
    }
    r.bound.set(character, bound);
  }
  return bound;
}

/** One operation read: what it writes, what of it could not be read, and what it does not read. */
async function readOp(r: Reading, n: number, raw: JsonValue): Promise<OpRead> {
  const given = isRecord(raw) ? (raw as JsonObject) : null;
  const op = typeof given?.op === "string" ? given.op.trim() : undefined;
  if (given === null || op === undefined || !(UPDATE_OPERATIONS as readonly string[]).includes(op)) {
    return { n, fatal: [{ line: "unknown_op", fields: { n, value: JSON.stringify(given?.op ?? null), choices: textOf(UPDATE_OPERATIONS) } }], unread: [], ignored: [] };
  }
  const name = op as Op;
  const out: OpRead = { n, op, fatal: [], unread: [], ignored: ignoredOf(given, ["op", ...readsOf(op).reads]) };
  const unreadable = (u: Unread): OpRead => {
    out.fatal.push(u);
    return out;
  };

  const who = readArg(r.call.lines, n, op, "who", "name", given.who, nearOf(r.call));
  let character: { id: string; name: string; person: string | null } | null = null;
  if (isUnread(who)) out.fatal.push(who);
  else if (who === undefined) out.fatal.push({ line: "needs", fields: { n, op, fields: ["who"] } });
  else {
    const said = who as string;
    const target = r.call.right === "own"
      ? await ownCastTarget(r.call, r.cast, said, r.characters)
      : characterNamed(r.cast, r.characters, r.fresh, said, r.introductions.has(nameKey(said)));
    if (isUnread(target)) out.fatal.push(target);
    else character = target;
  }

  const value: JsonObject = {};
  for (const [field, kind] of Object.entries(ARGS[name])) {
    const got = readArg(r.call.lines, n, op, field, kind, given[field], nearOf(r.call), r.call.settings.dimensionScale);
    if (isUnread(got)) {
      out.unread.push(got);
      if (got.applied !== undefined) value[field] = got.applied;
    } else if (got !== undefined) value[field] = got;
  }
  if (out.fatal.length > 0 || character === null) return out;
  const planned: Planned = { n, op: name, character: character.id, name: character.name, value };
  out.planned = planned;

  switch (name) {
    case "cast": {
      if (value.as === undefined) {
        // A group or a parked mark alone, for someone cast already: the casting in force stands as it is.
        if ((given.as !== undefined && given.as !== null) || (value.group === undefined && value.parked === undefined && given.group !== null)) return needed(out, ["as"]);
        const held = r.characters.find((c) => c.id === character.id);
        if (held === undefined || castingInForce(r.cast.record, held) === null) return unreadable({ line: "cast_needs_as", fields: { n, op, who: character.name } });
      }
      planned.part = "casting";
      // A group sent as null takes the character out of its group.
      if (given.group === null) value.group = null;
      // The world's person it is, kept on the character: the one named (an id or a name the world holds), else the one its name finds where it has none yet.
      const ctx = r.ctx();
      const held = character.person;
      if (typeof value.person === "string") {
        const found = ctx === null ? null : personNamed(ctx, value.person);
        if (found !== null && "id" in found) planned.person = found.id;
        else {
          const names = ctx === null ? [] : Object.values(ctx.state.entities).map((e) => e.name);
          const near = nearOf(r.call);
          out.unread.push({ line: "no_person", fields: { n, op, field: "person", said: value.person, near: textOf(nearestOf(value.person, names, near).slice(0, near.nearMatches)) } });
        }
      } else if (held === null && ctx !== null) {
        const found = personNamed(ctx, character.name);
        if ("id" in found) planned.person = found.id;
      }
      delete value.person;
      return out;
    }
    case "bind": {
      const named = SOURCE_KINDS.filter((k) => value[k] !== undefined);
      const [kind] = named;
      if (kind === undefined || named.length > 1) return unreadable({ line: "one_source", fields: { n, op, choices: textOf(SOURCE_KINDS) } });
      const ref = value[kind] as string;
      const bound = await boundOf(r, character.id);
      const key = sourceKey(kind, ref);
      if (value.drop === true) {
        // A binding that is not there is already so: said, and nothing is written.
        if (!bound.has(key)) {
          out.unread.push({ line: "already_so", fields: { n, op, who: character.name, kind, id: ref }, kept: true });
          planned.value = {};
          return out;
        }
        bound.delete(key);
        planned.source = { kind, ref, now: null };
      } else {
        const now = await r.read(kind, ref);
        if (now === null) return unreadable({ line: "no_source", fields: { n, op, kind, id: ref, near: textOf(nearIds(ref, await boundAnywhere(r.call, r.cast, kind), nearOf(r.call))) } });
        bound.set(key, { kind, ref, now });
        planned.source = { kind, ref, now };
      }
      planned.value = { ...(value.defines !== undefined ? { defines: value.defines } : {}), ...(value.drop === true ? { drop: true } : {}) };
      return out;
    }
    case "base": {
      if (Object.keys(value).length === 0) return unreadable({ line: "needs_one", fields: { n, op, fields: BASE_PARTS } });
      const seen: Record<string, string> = {};
      for (const [key, b] of await boundOf(r, character.id)) if (b.now !== null) seen[key] = b.now.revision;
      planned.seen = seen;
      return out;
    }
    case "relationship": {
      outsideDimensions(out, given, nearOf(r.call));
      if (typeof value.with !== "string") return needed(out, ["with"]);
      if (Object.keys(value).length === 1) return unreadable({ line: "needs_one", fields: { n, op, fields: ["text", ...RELATIONSHIP_DIMENSIONS, "drop"] } });
      // Toward a person by reference: a rename follows, and the id or a nickname joins the same relationship.
      const toward = await towardOf(r.call.deps.store.db, r.call.scope.user, r.cast.chats, r.ctx(), value.with);
      planned.toward = toward.ref;
      value.with = toward.name;
      value.toward = toward.ref;
      planned.part = "relationship";
      return out;
    }
    case "away": {
      // A principal out of view keeps living: where it is and what it means to do, in the Author's words, with the refs of the places and
      // people they name and the story time the intention is meant for. A word the world holds nothing for is left unreferenced and says so.
      const ctx = r.ctx();
      if (value.place !== undefined) {
        const named = await r.names(value.place as string);
        if ("ref" in named) value.place_ref = named.ref;
        else out.unread.push({ line: "no_ref", fields: { n, op, field: "place", said: value.place as string, near: textOf(named.near) } });
      }
      if (Array.isArray(value.names)) {
        const refs: string[] = [];
        for (const said of value.names as string[]) {
          const named = await r.names(said);
          if ("ref" in named) refs.push(named.ref);
          else out.unread.push({ line: "no_ref", fields: { n, op, field: "names", said, near: textOf(named.near) }, kept: true });
        }
        if (refs.length > 0) value.name_refs = refs;
      }
      if (typeof value.until === "string" && ctx !== null) {
        const minutes = storyTimeOf(ctx, value.until);
        if (minutes !== null) value.until_at = minutes;
      }
      // The story time its life off-screen has been played to, read as `until` is.
      if (typeof value.played_to === "string" && ctx !== null) {
        const minutes = storyTimeOf(ctx, value.played_to);
        if (minutes !== null) value.played_to_at = minutes;
      }
      if (!Object.keys(value).some((k) => k !== "drop" && k !== "why")) return unreadable({ line: "needs_one", fields: { n, op, fields: ["whereabouts", "intention", "place", "names", "until", "played_to", "drop"] } });
      // Whose it is, for what time brings due (the store lists an arrival from the slice alone): the world's person the character is (the one its name finds where none is kept yet), and the name it is cast under, as they stand now.
      const found = ctx === null || character.person !== null ? null : personNamed(ctx, character.name);
      const person = character.person ?? (found !== null && "id" in found ? found.id : null);
      if (person !== null) value.person_ref = `entity:${person}`;
      value.character_name = character.name;
      planned.part = "away";
      return out;
    }
    case "growth":
    case "history":
    case "knowledge":
    case "note": {
      planned.part = name;
      const { id, accept, ...fields } = value;
      if (given.id !== undefined && id === undefined) return needed(out, ["id"]);
      // Accepting a growth a character's reflection proposed: it is growth from now on.
      planned.value = accept === undefined ? fields : { ...fields, proposed: accept !== true };
      // What a statement of knowledge is about, by ref: a person, place or thing the engine's reading of names finds; one it does not is kept as said and answered with the nearest.
      if (name === "knowledge" && Array.isArray(planned.value.about)) {
        const refs: string[] = [];
        for (const said of planned.value.about as string[]) {
          const named = await r.names(said);
          if ("ref" in named) refs.push(named.ref);
          else out.unread.push({ line: "no_ref", fields: { n, op, field: "about", said, near: textOf(named.near) }, kept: true });
        }
        if (refs.length > 0) planned.value.about_refs = refs;
      }
      let item: CastItem | null = null;
      if (id !== undefined) {
        const found = r.cast.record.items.get(id as string);
        if (found === undefined || found.part !== name || found.character !== character.id) {
          const near = nearIds(String(id), r.cast.record.of(character.id, name, true).map((i) => i.id), nearOf(r.call));
          return unreadable({ line: "unknown_id", fields: { n, op, who: character.name, part: name, id: JSON.stringify(id), near: textOf(near) } });
        }
        item = found;
      }
      // A history entry is linked to beats that exist in the story record: each id is checked and resolved, one that is none is said with the nearest beats and not kept as a link.
      if (name === "history" && Array.isArray(planned.value.beats)) {
        const beats = r.beats();
        if (beats !== null) {
          const { linked, unknown } = resolveBeats(beats, planned.value.beats as string[]);
          for (const said of unknown) out.unread.push({ line: "unknown_beat", fields: { n, op, field: "beats", id: said, near: textOf(nearIds(said, beats.map((b) => b.id), nearOf(r.call))) }, kept: true });
          if (linked.length > 0) planned.value.beats = linked;
          else delete planned.value.beats;
        }
      }
      // Knowledge of a secret the lore marks: they hold it from now on, as a perception that names it makes them hold it. One
      // that cannot be held is left out, and said; so is one sent with a strike, which holds nothing.
      const secret = name === "knowledge" ? planned.value.secret : undefined;
      if (typeof secret === "string" && planned.value.drop === true) {
        delete planned.value.secret;
        out.ignored.push("secret");
      } else if (typeof secret === "string") {
        const turn = r.call.scope.turn;
        const learned = turn === undefined ? null : await r.call.deps.store.user(r.call.scope.user).turn(turn);
        // How it was learned, whether they believe it and how sure, as the writer says; who told them, if one did.
        const v = planned.value;
        const given: HoldingGiven = { ...(typeof v.learned === "string" ? { how: v.learned as HoldingHow } : {}), ...(typeof v.belief === "string" ? { belief: v.belief as HoldingBelief } : {}), ...(typeof v.sure === "number" ? { sure: v.sure } : {}) };
        const [held] = await secretsHeld(r.world, { n, op, field: "secret" }, character, v.told_by, learned, [secret], r.call.settings.secretConfidence, out.unread, nearOf(r.call), given);
        if (held === undefined) delete planned.value.secret;
        else {
          planned.value.secret = held.fact;
          planned.holds = held;
        }
      }
      if (item === null) {
        if (planned.value.text !== undefined || planned.value.secret !== undefined) {
          planned.item = null;
          return out;
        }
        if (name !== "knowledge") return needed(out, ["text"]);
        // What they know is words, a secret, or both: one sent that cannot be read or held makes the operation unreadable.
        const said = out.unread.filter((u) => u.fields.field === "text" || u.fields.field === "secret");
        if (said.length === 0) return unreadable({ line: "needs_one", fields: { n, op, fields: ["text", "secret"] } });
        out.unread = out.unread.filter((u) => !said.includes(u));
        out.fatal.push(...said);
        return out;
      }
      if (Object.keys(planned.value).length === 0) return unreadable({ line: "needs_one", fields: { n, op, fields: Object.keys(ARGS[name]).filter((f) => f !== "id") } });
      planned.item = item.id;
      // Knowledge of a secret struck, or given another secret: the one it gave is let go, unless other knowledge of theirs still gives it.
      const replaced = planned.value.drop === true || (typeof planned.value.secret === "string" && planned.value.secret !== item.fields.secret);
      if (name === "knowledge" && replaced && !item.dropped) {
        const facts = secretsLetGo(r.cast.record, character.id, [item]);
        if (facts.length > 0) planned.forgets = forgetsOf(r.world.ctx, n, op, character, facts, out.unread);
      }
      return out;
    }
    case "filed": {
      if (value.files === undefined) return needed(out, ["files"]);
      // Each file named that the character carried on this path; one that is none of theirs is left out, and said with the names of theirs.
      const theirs = importedFiles(r.cast.record, character.id);
      const named: CastItem[] = [];
      const unknown: string[] = [];
      for (const said of value.files as string[]) {
        const found = fileNamed(theirs, said);
        if (found === undefined) unknown.push(said);
        else if (!named.includes(found)) named.push(found);
      }
      const files = textOf(theirs.map(fileName));
      const said = unknown.map((file): Unread => ({ line: "no_file", fields: { n, op, field: "files", who: character.name, file, files }, ...(named.length > 0 ? { kept: true } : {}) }));
      (named.length === 0 ? out.fatal : out.unread).push(...said);
      planned.files = named.map((f) => f.id);
      planned.value = { files: named.map(fileName), ...(value.drop === true ? { drop: true } : {}) };
      // Marking the older minds pack's notes filed carries the rest of that pack with it; marking them unfiled takes nothing back.
      if (value.drop !== true && named.some((f) => fileName(f) === MINDS_FILE)) planned.carry = mindsCarry(r.ctx(), r.cast.record, character);
      return out;
    }
  }
}

/** A reader that asks Lumiverse once per source for the whole call. */
function onceEach(read: SourceReader, scope: { user: string; chat: string }): (kind: SourceKind, ref: string) => Promise<SourceNow | null> {
  const asked = new Map<string, Promise<SourceNow | null>>();
  return (kind, ref) => {
    const key = sourceKey(kind, ref);
    let got = asked.get(key);
    if (got === undefined) {
      got = read(scope, { kind, ref });
      asked.set(key, got);
    }
    return got;
  };
}

async function castPreState(call: CastCall): Promise<import("../store").StoreState | null> {
  const u = call.deps.store.user(call.scope.user);
  if ((await u.chat(call.scope.chat)) === null) return null;
  const turn = call.scope.turn ?? null;
  const job = call.agent.job ?? null;
  return (turn === null ? await u.headFor(call.scope.chat, job) : await u.stateFor(turn, job)).state;
}

function castNearAsk(call: CastCall, op: string, given: JsonObject, state: import("../store").StoreState | null): NearAsk {
  const str = (key: string): string | undefined => (typeof given[key] === "string" && given[key].trim() !== "" ? given[key].trim() : undefined);
  const who = str("who") ?? op;
  const words = [str("line"), str("seed"), str("soul"), str("background"), str("appearance"), str("text"), str("how")].filter((s): s is string => s !== undefined).join(" ");
  const people: string[] = [who];
  if (str("told_by") !== undefined) people.push(str("told_by")!);
  const about: JsonValue | undefined = given.about;
  if (Array.isArray(about)) {
    for (const a of about) if (typeof a === "string" && a.trim() !== "") people.push(a.trim());
  } else if (typeof about === "string" && about.trim() !== "") {
    people.push(about.trim());
  }
  return {
    scope: call.scope,
    agent: call.agent,
    name: who,
    kind: op,
    ...(words !== "" ? { words } : {}),
    people,
    ...(state !== null ? { state } : {}),
    readTool: "cast_query",
  };
}

async function runCastNear(call: CastCall, op: string, given: JsonObject, state: import("../store").StoreState | null, preChars: readonly Character[], cast: CastReading): Promise<NearResult> {
  const ask = castNearAsk(call, op, given, state);
  if (call.deps.nearLook !== undefined) return await call.deps.nearLook(ask);
  const nearDist = nearOf(call).nearDistance;
  const res = localNearSearch(state, call.deps.store.envOf(call.scope.user), ask, { nearDistance: nearDist });
  const seen = new Set(res.stands.map((s) => `${s.in}:${s.id}`));
  for (const c of preChars) {
    if (namesNear(ask.name, c.name, nearDist) && !seen.has(`cast:${c.id}`)) {
      seen.add(`cast:${c.id}`);
      res.stands.push({ id: c.id, name: c.name, what: "cast", in: "cast", open: `cast_query ${JSON.stringify({ who: c.name })}` });
    }
    if (namesNear(ask.name, c.name, nearDist) && (op === "history" || op === "knowledge")) {
      const toks = nearTokens([ask.name, ask.words ?? ""].join(" "));
      for (const item of cast.record.of(c.id, op)) {
        const text = typeof item.fields.text === "string" ? item.fields.text : "";
        if (text === "") continue;
        const itToks = nearTokens(text);
        if ((toks.length === 0 || toks.some((t) => itToks.includes(t))) && !seen.has(`cast:${item.id}`)) {
          seen.add(`cast:${item.id}`);
          res.stands.push({ id: item.id, name: clipLine(text, 70), what: `cast ${op}`, where: c.name, in: "cast", open: `cast_query ${JSON.stringify({ who: c.name, part: op })}` });
        }
      }
    }
  }
  return res;
}

async function castLanes(args: JsonObject): Promise<readonly CallLane[]> {
  const list = args.operations;
  if (!Array.isArray(list) || list.length === 0) return [];
  const writing = list.filter((raw) => !(isRecord(raw) && typeof raw.op === "string" && isCastNearLook(raw.op.trim(), raw as JsonObject)));
  if (writing.length === 0) return [];
  return [{ lane: CAST_LANE, args: { operations: writing } }];
}

async function update(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const denied = rejectPerceiveRight(call, reply);
  if (denied !== null) return denied;
  if (call.right === "own" && call.agent.plays === undefined) return reply.line("plays_none", { tool: call.tool }).fail();
  const list = args.operations;
  if (!Array.isArray(list) || list.length === 0) return reply.line("no_operations", {}).fail();
  const cast = await readingOrOffThread(call, reply);
  if (cast === null) return reply;
  const { store, writes } = call.deps;
  const scope = { user: call.scope.user, chat: call.scope.chat };
  const preState = await castPreState(call);
  const preChars = await charactersOf(store.db, scope.user, cast.chats);

  const nearOnlyIdx = new Set<number>();
  const introductions = new Set<string>();
  for (const [i, raw] of list.entries()) {
    if (!isRecord(raw) || typeof raw.op !== "string") continue;
    const op = raw.op.trim();
    if (isCastNearLook(op, raw as JsonObject)) nearOnlyIdx.add(i);
    else if (op === "cast" && typeof raw.who === "string" && typeof raw.as === "string" && (CASTINGS as readonly string[]).includes(raw.as.trim())) {
      introductions.add(nameKey(raw.who));
    }
  }
  if (nearOnlyIdx.size === list.length) {
    const operations: JsonObject[] = [];
    for (const [i, raw] of list.entries()) {
      const given = raw as JsonObject;
      const op = String(given.op).trim();
      const res = await runCastNear(call, op, given, preState, preChars, cast);
      const near = renderNear(reply, call.lines, res, { n: i + 1, op, nearOnly: true });
      operations.push({ n: i + 1, op, near });
    }
    return reply.data({ operations });
  }

  const perm = call.permissions?.[CAST_LANE];
  if (perm !== undefined && (perm.setting === "never" || (perm.setting === "confirm" && perm.answer !== undefined && !perm.answer.go))) {
    return reply.line("nothing_recorded", {}).fail();
  }

  const read = onceEach(call.deps.sources, scope);

  const fresh = new Map<string, string>();
  const at = call.scope.turn;
  const preCtx = await worldAt(store, scope.user, at ?? null, call.agent.job ?? null, scope.chat);
  const preBeats = await beatsAt(store, scope.user, cast.record.at, call.agent.job ?? null);
  const world = new SecretWorld(() => preCtx, (book, entry) => (call.deps.books === undefined ? Promise.resolve(null) : call.deps.books(scope, book, entry)), secretResolver(call.deps.secretFact, scope.user));
  const reading: Reading = { call, cast, characters: preChars, introductions, fresh, bound: new Map(), read, world, ctx: () => preCtx, names: namesIn(call), beats: () => preBeats };
  const ops: OpRead[] = [];
  for (const [i, raw] of list.entries()) {
    if (nearOnlyIdx.has(i)) ops.push({ n: i + 1, op: String((raw as JsonObject).op).trim(), fatal: [], unread: [], ignored: [] });
    else ops.push(await readOp(reading, i + 1, raw));
  }
  if (ops.some((o) => o.fatal.length > 0)) return refused(reply, ops, readsOf);
  // Where each operation that is written as a change comes from: a binding and a base are written beside the changes, and carry none.
  for (const [i, o] of ops.entries()) {
    if (o.planned === undefined || o.planned.op === "bind" || o.planned.op === "base") continue;
    readSource(call, o, list[i] as JsonObject);
    o.planned.prov = o.prov;
  }
  const planned = ops.flatMap((o) => (o.planned === undefined ? [] : [o.planned]));

  const now = (call.deps.now ?? Date.now)();
  const user = call.scope.user;
  const turn = call.scope.turn ?? null;
  const by = call.agent.definition;
  const job = call.agent.job ?? null;
  // Detect writes overwriting a value last set by a later turn on the active chat path (`4.01-means.md` §5.6, task 4.72 (d)).
  const castOverwrites = await findCastOverwrites(
    store,
    user,
    scope.chat,
    turn,
    planned.flatMap((p) => {
      if (p.part === undefined || p.character.startsWith("new:")) return [];
      const item = p.part === "casting" ? castingItemId(p.character) : p.part === "relationship" ? relationshipItemId(p.character, p.toward ?? (p.value.with as string)) : p.part === "away" ? awayItemId(p.character) : (p.item ?? null);
      return [{ n: p.n, op: p.op, name: p.name, character: p.character, part: p.part, item, value: p.value }];
    }),
  );
  // A call with no turn (a job of his own) is recorded as changes of no turn, kept where the store keeps a job's: the writer names the chat.
  const writer: CastWriter = { user, turn, chat: scope.chat, by, agent: call.agent.id, job, at: cast.clock?.now ?? null, now };
  const written = await writes.run(async (db) => {
    // Each character this call names that the cast does not hold is made first, so every operation can name it.
    const ids = await makeFresh(db, call, fresh, now);
    // A secret's fact is recorded before anyone holds it.
    const u = store.user(user);
    const target = await u.writeTarget({ chat: scope.chat, turn, job });
    if (world.facts.length > 0) await u.record(target, holdingChanges(world.facts, CAST_LANE, call.agent.id, job).map((c) => ({ ...c, ...LORE_STAMP })));
    const items = new Map<number, string>();
    const changes = new Map<number, number>();
    // What filing a character's notes carries is written once a call, whatever names them twice.
    const carried = new Set<string>();
    for (const p of planned) {
      const id = ids.get(p.character) ?? p.character;
      if (p.op === "bind" && p.source !== undefined) {
        if (p.value.drop === true) await unbindSource(db, user, id, p.source.kind, p.source.ref);
        else await bindSource(db, user, id, { kind: p.source.kind, ref: p.source.ref, defines: typeof p.value.defines === "string" ? p.value.defines : null }, now);
      } else if (p.op === "base") {
        await writeBase(db, { user, chat: scope.chat, turn, by, agent: call.agent.id, now }, id, p.value as Partial<Record<BasePart, string>>, p.seen ?? {});
      } else if (p.op === "filed" && p.files !== undefined) {
        const carry = p.carry !== undefined && !carried.has(id) ? p.carry : undefined;
        if (carry !== undefined) carried.add(id);
        await writeCast(store, writer, [...p.files.map((item): CastWrite => ({ character: id, part: "mind", item, value: { filed: p.value.drop !== true }, ...stampOn(p.prov) })), ...(carry?.writes ?? [])]);
        if (carry !== undefined) await recordCarried(store, writer, carry.events);
      } else if (p.part !== undefined) {
        const item = p.part === "casting" ? castingItemId(id) : p.part === "relationship" ? relationshipItemId(id, p.toward ?? (p.value.with as string)) : p.part === "away" ? awayItemId(id) : (p.item ?? null);
        const [row] = await writeCast(store, writer, [{ character: id, part: p.part, item, value: p.value, ...stampOn(p.prov) }]);
        if (row !== undefined) {
          items.set(p.n, row.item);
          if (row.change !== undefined) changes.set(p.n, row.change);
        }
        // The world's person a character is: kept on the character, outside the turn, as a binding of a source is.
        if (p.person !== undefined) await setPerson(db, user, id, p.person);
        const events = [...(p.holds?.events ?? []), ...(p.forgets?.flatMap((f) => f.events) ?? [])];
        if (events.length > 0) await u.record(target, holdingChanges(events, CAST_LANE, call.agent.id, job).map((c) => ({ ...c, ...(stampOn(p.prov).stamp ?? {}) })));
      }
    }
    return { ids, items, changes };
  }, call.tool);

  // How each part now stands, read again as the turn sees it.
  const after = await readingOrOffThread(call, reply);
  if (after === null) return reply;
  await reportCastOverwrites(call, reply, castOverwrites);
  const operations: JsonObject[] = [];
  const receipt: JsonObject[] = [];
  const said = new Set<string>();
  for (const [idx, o] of ops.entries()) {
    if (nearOnlyIdx.has(idx)) {
      const given = list[idx] as JsonObject;
      const op = o.op as string;
      const res = await runCastNear(call, op, given, preState, preChars, cast);
      const near = renderNear(reply, call.lines, res, { n: o.n, op, nearOnly: true });
      operations.push({ n: o.n, op, near });
      continue;
    }
    leftOut(reply, o, readsOf(o.op as Op).reads);
    const p = o.planned;
    const rawGiven = isRecord(list[idx]) ? (list[idx] as JsonObject) : null;
    const impKind = p === undefined ? null : classifyCastOp(p.op, rawGiven ?? {}, { isNewCharacter: p.character.startsWith("new:") });
    sourceLines(reply, [o], call.agent.definition, { boxes: call.deps.improvise?.boxes, kindOf: () => impKind });
    if (p === undefined) continue;
    const id = written.ids.get(p.character) ?? p.character;
    const who = whoView({ id, name: p.name });
    const done: JsonObject = { n: p.n, op: p.op, who, wrote: p.op === "bind" && p.source !== undefined ? { [p.source.kind]: p.source.ref, ...p.value } : p.value, ...(p.prov !== undefined ? provenanceData(p.prov) : {}) };
    const short: JsonObject = { n: p.n, op: p.op, who };
    if (p.op === "cast") {
      const character = (await findCharacter(store.db, user, after.chats, id)) as Character;
      const casting = castingInForce(after.record, character);
      done.now = casting === null ? null : { as: casting.as, ...(casting.pinned ? { pinned: true } : {}), ...(casting.line !== null ? { line: casting.line } : {}), ...(casting.group !== null ? { group: casting.group } : {}), ...(casting.parked ? { parked: true } : {}) };
      if (casting?.pinned === true && p.value.as !== undefined && casting.as !== p.value.as) reply.report("pinned", { n: p.n, who: p.name, as: casting.as });
    } else if (p.op === "bind" || p.op === "base") {
      const currentBase = await baseOf(store.db, user, id, scope.chat);
      const states = await sourcesNow((_s, src) => read(src.kind, src.ref), scope, await bindingsOf(store.db, user, id), currentBase.values());
      if (p.op === "bind") {
        done.now = states.map(sourceView);
        const bound = states.find((s) => s.kind === p.source?.kind && s.ref === p.source.ref);
        if (bound !== undefined) Object.assign(short, bound.title !== null ? { title: bound.title } : { gone: true }, bound.newer ? { newer_than_base: true } : {});
      } else {
        const older = states.filter((s) => s.newer);
        const growth = growthOver(after, id);
        done.now = { ...baseView(currentBase, null), ...(growth.length > 0 ? { growth } : {}), ...(older.length > 0 ? { older_than: older.map(sourceView) } : {}) };
        if (older.length > 0) short.older_than = older.map(sourceView);
      }
    } else if (p.op === "filed") {
      done.now = { files: importedFiles(after.record, id).map((f) => ({ file: fileName(f), filed: isFiled(f) })) };
      if (p.carry !== undefined && !said.has(id)) {
        said.add(id);
        carriedLines(reply, p.name, p.carry);
      }
    } else {
      const itemId = written.items.get(p.n);
      const item = itemId === undefined ? undefined : after.record.items.get(itemId);
      done.id = itemId ?? null;
      done.now = item === undefined ? null : await itemView(after, item);
      short.id = itemId ?? null;
      if (p.holds !== undefined) done.holds = short.holds = [p.holds.fact];
      const gone = p.forgets?.flatMap((f) => (f.events.length > 0 ? [f.fact] : [])) ?? [];
      if (gone.length > 0) done.lets_go = short.lets_go = gone;
    }
    let nearRes: NearResult | undefined;
    if (rawGiven !== null && isCastMakingOp(p.op, rawGiven)) {
      const rawRes = await runCastNear(call, p.op, rawGiven, preState, preChars, cast);
      // Exclude the target character itself from `stands` when updating or adding a record to an already-existing cast member.
      nearRes = p.character.startsWith("new:")
        ? rawRes
        : { ...rawRes, stands: rawRes.stands.filter((s) => !(s.in === "cast" && s.id === id)) };
      const rendered = renderNear(reply, call.lines, nearRes, { n: p.n, op: p.op, nearOnly: false });
      if (nearRes.stands.length > 0 || nearRes.bears.length > 0 || nearRes.loreUnindexed === true) done.near = rendered;
    }
    if (p.prov?.source?.from === "improvised" && call.deps.improvise !== undefined) {
      const changeId = written.changes.get(p.n);
      const itemId = written.items.get(p.n);
      if (changeId !== undefined && itemId !== undefined && p.part !== undefined) {
        const flags = improviseBoxFlags(call.deps.improvise.boxes, impKind);
        const byKey = call.agent.plays !== undefined ? `character:${call.agent.plays}` : call.agent.definition;
        const what =
          typeof p.value.text === "string" && p.value.text.trim() !== ""
            ? p.value.text.trim()
            : typeof p.value.line === "string" && p.value.line.trim() !== ""
              ? `${p.name}: ${p.value.line.trim()}`
              : p.name;
        await call.deps.improvise.record({
          user,
          chat: scope.chat,
          turn: turn ?? "",
          id: changeId,
          changeIds: [changeId],
          op: p.op,
          lane: CAST_LANE,
          kind: impKind,
          box: flags.box,
          what,
          who: sessionDisplayName({ key: byKey, definition: call.agent.definition, plays: call.agent.plays ?? null }),
          byKey,
          near: summarizeNear(nearRes),
          target: { kind: "cast", character: id, part: p.part, item: itemId },
        });
      }
    }
    operations.push(done);
    receipt.push(short);
  }
  return reply.data({ operations }).receipt({ operations: receipt });
}

export const CAST_UPDATE: CastToolSpec = {
  name: "cast_update",
  family: "cast",
  tier: "write",
  lane: CAST_LANE,
  lanes: castLanes,
  right: "records.cast",
  properties: { operations: { type: "array", minItems: 1, items: { type: "object", properties: UPDATE_PROPERTIES, required: ["op", "who"] } } },
  required: ["operations"],
  example: {
    operations: [
      { op: "cast", who: "Bram", as: "supporting", line: "The innkeeper of the Gilded Hart." },
      { op: "bind", who: "Bram", entry: "e-112", defines: "background" },
      { op: "base", who: "Bram", seed: "An innkeeper who keeps his head down.", background: "Born in the inn's cellar." },
      { op: "relationship", who: "Bram", with: "Wren", text: "She pays on time.", trust: 40 },
      { op: "knowledge", who: "Bram", text: "The reeve's seal has a chipped corner.", how: "He saw it on the letter." },
    ],
  },
  run: update,
};
