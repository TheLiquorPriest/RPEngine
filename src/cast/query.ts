// `cast_query` (plan §7.1, §6.8): a character's record as it stands on the call's path, part by part,
// or with no character named, who is in the cast there and as what. Sources are read live, each
// marked when the base is older than it. It reads only. It picks by the record's own marks, names and
// words, never by what an entry means, and answers in the record's order. Asked `how: gist` (plan 3.2
// §7.1) it gives each entry by what the record itself holds that stands for it, with the size of the
// entry whole: the gists a character's own outline and `self_read` give (`zoom.ts`), of the record as the
// omniscient side reads it. Asked a `question` (§7.4), its answer goes to a reader, which answers the
// question from it (`hostTool`).

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { oneOf, QUESTION, type Reply, TEXT, TEXTS, YES_NO } from "../iface/kit";
import { nearestOf } from "../iface/reading";
import { textOf } from "../iface/texts";
import { isRecord } from "../shared/json";
import { castFields } from "../shared/cast-projection";
import { IMPORTED_KIND } from "./carried";
import { askOf, knownOf, minds, secretsShown, whoKnows } from "./knowledge";
import { baseView, type CastCall, type CastReading, CAST_START_DEFAULTS, type CastToolSpec, growthOver, itemView, nearOf, readingOrOffThread, sourceView, whoView } from "./kit";
import { perceptionView } from "./perceive";
import { baseHistory, baseOf, bindingsOf, type CastItem, type CastRecord, castingInForce, castingItemId, castOn, type Character, charactersOf, findCharacter, nameKey, type RowPart } from "./record";
import { listOf } from "./self";
import { sourcesNow } from "./sources";
import { jobsAt, playedByIn, recordWaits } from "./waiting";
import { towardOf } from "./refs";
import { firstLine, type GistOf, gistOf, GISTS, sizeOf } from "./zoom";

/** The parts a query can ask for, as the record's table names them. */
export const QUERY_PARTS = ["sources", "base", "casting", "growth", "mind", "relationships", "knowledge", "history", "perceptions", "away", "notes"] as const;
type QueryPart = (typeof QUERY_PARTS)[number];

/** The parts kept as rows, by the name a query gives them. */
const ROWS: Readonly<Partial<Record<QueryPart, RowPart>>> = { growth: "growth", mind: "mind", relationships: "relationship", knowledge: "knowledge", history: "history", perceptions: "perception", away: "away", notes: "note" };

/** What stands for an entry of each of those parts, asked by gist (`GISTS`). */
const ROW_GISTS: Readonly<Partial<Record<RowPart, GistOf>>> = { growth: GISTS.growth, mind: GISTS.mind, relationship: GISTS.relationship, knowledge: GISTS.knowledge, history: GISTS.history, perception: GISTS.perception, away: GISTS.away };

/** How an answer gives each entry (plan 3.2 §7.1): whole, as when nothing is said, or by its gist. A part of the record is asked for by the tool's own arguments. */
const HOWS = ["gist", "whole"] as const;

const QUERY_PROPERTIES: Record<string, JsonObject> = {
  who: { anyOf: [TEXT, TEXTS] },
  known_about: TEXT,
  part: oneOf(QUERY_PARTS),
  with: TEXT,
  words: TEXT,
  secret: TEXT,
  history: YES_NO,
  skip: { type: "integer", minimum: 0 },
  how: oneOf(HOWS),
  // `this`, or a reply's number on the path (the number `since` and `touched` give): only what that turn wrote.
  turn: { anyOf: [{ const: "this" }, { type: "integer", minimum: 0 }] },
  ...QUESTION,
};

/** Stop words skipped when tokenizing a `known_about` matter phrase so phrasing differences still match. */
const MATTER_STOPS = new Set(["a", "an", "the", "of", "and", "in", "on", "at", "to", "by", "for", "or", "with", "from", "about", "is", "are", "was", "were", "it", "its", "that", "this"]);

/** Significant lowercase search tokens extracted from a `known_about` matter phrase. */
function matterTokens(matter: string): string[] {
  const all = matter
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "");
  const filtered = all.filter((w) => !MATTER_STOPS.has(w));
  return [...new Set(filtered.length > 0 ? filtered : all)];
}

/** How many `tokens` appear in `haystack`; returns 0 if below the relevance threshold. */
function matterScore(haystack: string, tokens: readonly string[]): number {
  if (tokens.length === 0) return 0;
  const lower = haystack.toLowerCase().replace(/['’]s\b/g, "");
  let matched = 0;
  for (const t of tokens) if (lower.includes(t)) matched++;
  const needed = tokens.length <= 2 ? tokens.length : Math.max(2, Math.ceil(tokens.length / 2));
  return matched >= needed ? matched : 0;
}

/** Flattens string and string-array fields of an object into one searchable text. */
function flatText(fields: JsonObject): string {
  return Object.values(fields)
    .flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []))
    .join("\n");
}

/** One concise line found by `cast_query` `known_about` for a character. */
interface KnownAboutHit {
  kind: "memory" | "knowledge" | "perception";
  id?: string;
  line: string;
  from: string;
  score: number;
  order: number;
}

/** Searches a character's memories, knowledge statements, and perceptions for `matter`. */
async function knownAboutPerson(
  call: CastCall,
  reading: CastReading,
  character: Character,
  tokens: readonly string[],
): Promise<KnownAboutHit[]> {
  const hits: KnownAboutHit[] = [];
  let seq = 0;

  // 1. Memories
  for (const item of reading.record.of(character.id, "memory")) {
    const score = matterScore(flatText(item.fields), tokens);
    if (score === 0) continue;
    const gist = typeof item.fields.gist === "string" && item.fields.gist.trim() !== "" ? item.fields.gist.trim() : undefined;
    const text = typeof item.fields.text === "string" ? item.fields.text.trim() : "";
    const line = gist ?? firstLine(text) ?? text;
    if (line === "") continue;
    hits.push({ kind: "memory", id: item.id, line, from: `memory ${item.id}`, score, order: seq++ });
  }

  // 2. Knowledge (rows, carried statements, and held secrets)
  const ctx = minds(call);
  const known = await secretsShown(call, ctx, knownOf(reading, ctx, character, { words: [], fact: null }, { struck: false, secrets: true }));
  for (const entry of known) {
    const score = matterScore(flatText(entry), tokens);
    if (score === 0) continue;
    const text = typeof entry.text === "string" ? entry.text.trim() : "";
    const line = firstLine(text) ?? text;
    if (line === "") continue;
    const id = typeof entry.id === "string" && entry.id !== "" ? entry.id : undefined;
    const secret = typeof entry.secret === "string" && entry.secret !== "" ? entry.secret : undefined;
    const from = id !== undefined ? `knowledge ${id}` : secret !== undefined ? `secret ${secret}` : entry.carried === true ? "knowledge, carried" : "knowledge";
    hits.push({ kind: "knowledge", ...(id !== undefined ? { id } : {}), line, from, score, order: seq++ });
  }

  // 3. Perceptions (what reached them)
  for (const item of reading.record.of(character.id, "perception")) {
    if (item.fields.reach === "none") continue;
    const searchable = [
      typeof item.fields.moment === "string" ? item.fields.moment : "",
      typeof item.fields.content === "string" ? item.fields.content : "",
      ...(Array.isArray(item.fields.knows) ? item.fields.knows.filter((x): x is string => typeof x === "string") : []),
      typeof item.fields.told_by === "string" ? item.fields.told_by : "",
    ].join("\n");
    const score = matterScore(searchable, tokens);
    if (score === 0) continue;
    const knows = Array.isArray(item.fields.knows) ? item.fields.knows.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
    const matchingKnows = knows.filter((k) => matterScore(k, tokens) > 0);
    const content = typeof item.fields.content === "string" ? item.fields.content.trim() : "";
    const line = matchingKnows.length > 0 ? matchingKnows.join("; ") : (firstLine(content) ?? knows[0] ?? content);
    if (line === "") continue;
    hits.push({ kind: "perception", id: item.id, line, from: `perception ${item.id}`, score, order: seq++ });
  }

  return hits.sort((a, b) => b.score - a.score || a.order - b.order);
}

/** Bounds applied only to multi-character all-parts (`part` omitted, `how !== "gist"`) queries so reader payloads stay compact. */
const MULTI_PERCEPTION_CAP = 5;
const MULTI_HISTORY_CAP = 5;
const MULTI_KNOWLEDGE_CAP = 10;
const MULTI_LIST_CAP = 15;
const MULTI_TEXT_CHARS = 240;
const MULTI_BASE_CHARS = 800;
const MULTI_BOUNDED_HINT = "Multi-character cast_query bounded large carried files, base texts, or older/verbose records. Call cast_query for a single person or with an explicit part to read all verbatim texts.";

/** Truncates a long string to `max` characters, returning null when it already fits. */
function capText(text: string, max: number): { text: string; chars: number } | null {
  if (text.length <= max) return null;
  return { text: `${text.slice(0, max).trimEnd()}…`, chars: text.length };
}

/** Bounds a single serialized row view for multi-character all-parts queries, returning whether anything was shortened. */
function boundMultiRow(rowPart: RowPart, view: JsonObject): { view: JsonObject; bounded: boolean } {
  let out: JsonObject = view;
  let bounded = false;
  if (rowPart === "mind" && view.kind === IMPORTED_KIND) {
    if (isRecord(view.minds)) {
      const m = view.minds;
      const summary: JsonObject = {};
      if (typeof m.summary === "string" && m.summary.trim() !== "") {
        const capped = capText(m.summary, MULTI_TEXT_CHARS);
        summary.summary = capped === null ? m.summary : capped.text;
      }
      for (const k of ["notes", "commitments", "witness"] as const) {
        if (Array.isArray(m[k]) && m[k].length > 0) summary[`${k}Count`] = m[k].length;
      }
      if (isRecord(m.mind)) summary.hasMind = true;
      summary.truncated = true;
      out = { ...out, minds: summary, truncated: true };
      bounded = true;
    }
    if (typeof out.text === "string") {
      const capped = capText(out.text, MULTI_TEXT_CHARS);
      if (capped !== null) {
        out = { ...out, text: capped.text, textChars: capped.chars, truncated: true };
        bounded = true;
      }
    }
    return { view: out, bounded };
  }
  if (rowPart === "perception") {
    if (typeof out.content === "string") {
      const capped = capText(out.content, MULTI_TEXT_CHARS);
      if (capped !== null) {
        out = { ...out, content: capped.text, contentChars: capped.chars, truncated: true };
        bounded = true;
      }
    }
    if (typeof out.missed === "string") {
      const capped = capText(out.missed, MULTI_TEXT_CHARS);
      if (capped !== null) {
        out = { ...out, missed: capped.text, missedChars: capped.chars, truncated: true };
        bounded = true;
      }
    }
    return { view: out, bounded };
  }
  if (typeof out.text === "string") {
    const capped = capText(out.text, MULTI_TEXT_CHARS);
    if (capped !== null) {
      out = { ...out, text: capped.text, textChars: capped.chars, truncated: true };
      bounded = true;
    }
  }
  return { view: out, bounded };
}

/** Bounds a base section value (single version or version history) for multi-character all-parts queries. */
function boundBaseValue(value: JsonValue): { value: JsonValue; bounded: boolean } {
  if (Array.isArray(value)) {
    let any = false;
    const mapped = value.map((one) => {
      const r = boundBaseValue(one);
      any ||= r.bounded;
      return r.value;
    });
    return { value: mapped, bounded: any };
  }
  if (isRecord(value) && typeof value.text === "string") {
    const capped = capText(value.text, MULTI_BASE_CHARS);
    if (capped !== null) return { value: { ...value, text: capped.text, textChars: capped.chars, truncated: true }, bounded: true };
  }
  return { value, bounded: false };
}

/** Per-part item cap for multi-character all-parts queries. */
function multiPartCap(rowPart: RowPart): number {
  if (rowPart === "perception") return MULTI_PERCEPTION_CAP;
  if (rowPart === "history") return MULTI_HISTORY_CAP;
  return MULTI_LIST_CAP;
}

/** Whether every one of `words` is in what an entry says, case ignored. */
function says(item: CastItem, words: readonly string[]): boolean {
  const text = Object.values(castFields(item.part, item.fields))
    .flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []))
    .join("\n")
    .toLowerCase();
  return words.every((w) => text.includes(w));
}

/** Who is in the cast on this path, and as what. */
function castList(call: CastCall, reading: CastReading, reply: Reply): Reply {
  const members = castOn(reading.record, charactersOf(call.deps.store.db, call.scope.user, reading.chats));
  if (members.length === 0) return reply.line("no_cast", {});
  return reply.data({ cast: members.map((m) => ({ ...whoView(m.character), casting: m.as, ...(m.pinned ? { pinned: true } : {}), ...(m.line !== null ? { line: m.line } : {}) })) }, { pretty: true });
}

/** The items a turn wrote, by character, each character's in the order they were first written (struck ones only when asked): an item is the turn's where any one of its writes is. */
function writtenIn(record: CastRecord, turn: string, struck: boolean): Map<string, CastItem[]> {
  const out = new Map<string, CastItem[]>();
  for (const item of record.items.values()) {
    if ((item.dropped && !struck) || !item.rows.some((r) => r.turn === turn)) continue;
    const held = out.get(item.character);
    if (held === undefined) out.set(item.character, [item]);
    else held.push(item);
  }
  return out;
}

async function query(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  // The choices go in as one list in words: a list of values would say the sentence once for each.
  const unreadable = (field: string, value: JsonValue | undefined, choices: readonly JsonValue[] = []): Reply => reply.line("unreadable", { field, value: JSON.stringify(value), choices: textOf(choices) }).fail();
  const part = typeof args.part === "string" ? (args.part as QueryPart) : undefined;
  // A reply's number is read as it was sent: a number, or its digits.
  const asked = typeof args.turn === "string" && /^\s*\d+\s*$/.test(args.turn) ? Number(args.turn) : args.turn;
  // A note is kept about a character for the Author, the keeper and the owner: an agent that plays a character, or a group of them, is given none of anyone's.
  const playing = call.agent.plays !== undefined;
  const knownAbout = typeof args.known_about === "string" && args.known_about.trim() !== "" ? args.known_about.trim() : undefined;
  // Code-enforced refusal for played-person sessions (`4.01-means.md` §3.8, task 4.71 (f)): never leak another person's record.
  if (knownAbout !== undefined && playing) return reply.line("known_about_person", { tool: call.tool }).fail();
  if (playing && part === "notes") return reply.line("notes_kept", { tool: call.tool }).fail();

  const reading = await readingOrOffThread(call, reply);
  if (reading === null) return reply;

  // `known_about`: what each named person has said and learned of one matter across memories, knowledge, and perceptions.
  if (knownAbout !== undefined) {
    const { db } = call.deps.store;
    const user = call.scope.user;
    const allChars = charactersOf(db, user, reading.chats);
    const rawWho = listOf(args.who).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
    let targets: Character[];
    if (rawWho.length === 0) {
      targets = castOn(reading.record, allChars).map((m) => m.character);
      if (targets.length === 0) return reply.line("no_cast", {});
    } else {
      targets = [];
      const seen = new Set<string>();
      const near = nearOf(call);
      for (const said of rawWho) {
        const found = findCharacter(db, user, reading.chats, said);
        if (found === null) {
          return reply.line("no_character", { who: said, near: textOf(nearestOf(said, allChars.map((c) => c.name), near).slice(0, near.nearMatches)) }).fail();
        }
        if (!seen.has(found.id)) {
          seen.add(found.id);
          targets.push(found);
        }
      }
    }
    const tokens = matterTokens(knownAbout);
    reply.line("known_about_head", { matter: knownAbout });
    const peopleData: JsonObject[] = [];
    for (const character of targets) {
      const hits = (await knownAboutPerson(call, reading, character, tokens)).slice(0, call.settings.queryItems);
      if (hits.length === 0) {
        reply.line("known_about_none", { who: character.name });
      } else {
        for (const h of hits) reply.line("known_about_item", { who: character.name, line: h.line, from: h.from });
      }
      peopleData.push({
        who: character.name,
        id: character.id,
        items: hits.map((h): JsonObject => ({ kind: h.kind, ...(h.id !== undefined ? { id: h.id } : {}), line: h.line, from: h.from })),
      });
    }
    return reply.data({ matter: knownAbout, people: peopleData }, { pretty: true });
  }
  let multiWho: string[] | null = null;
  if (Array.isArray(args.who)) {
    if (args.who.some((x) => typeof x !== "string")) return unreadable("who", args.who);
    const cleaned = (args.who as string[]).map((x) => x.trim()).filter((x) => x !== "");
    if (cleaned.length > 0) multiWho = cleaned;
  }
  const history = args.history === true;
  const words = typeof args.words === "string" ? args.words.toLowerCase().split(/\s+/).filter((w) => w !== "") : [];
  // A question of knowledge may name a secret by the id the lore shows it by: it is asked of the fact that id is.
  const ask = await askOf(call, words, typeof args.secret === "string" ? args.secret : undefined);
  if ("none" in ask) return unreadable("secret", ask.none);
  const { db } = call.deps.store;
  const user = call.scope.user;
  // Asked of one turn: the turn at hand, or the turn of the reply with that number on this path.
  let turn: string | null = null;
  if (asked === "this") {
    turn = call.scope.turn ?? null;
    if (turn === null) return reply.line("no_turn_here", { tool: call.tool }).fail();
  } else if (typeof asked === "number") {
    const message = asked;
    const { at } = reading.record;
    turn = at.turns.find((t) => at.replyOf(t) === message) ?? null;
    if (turn === null) return reply.line("no_reply", { message }).fail();
  }
  // What a turn wrote is tied to turns: the sources and the base stand outside them, so they are no part of it.
  const parts = (part === undefined ? QUERY_PARTS : [part as QueryPart]).filter((p) => !(playing && p === "notes") && !(turn !== null && (p === "sources" || p === "base")));
  const wrote = turn === null ? null : writtenIn(reading.record, turn, history);
  // Asked by gist: each entry by what the record holds that stands for it, and the same entries whole, for the line that says how much this shows of how much.
  const gists = args.how === "gist";
  const { tokens } = call.deps;
  const brief: JsonObject[] = [];
  const full: JsonObject[] = [];
  const gist = (spec: GistOf, whole: JsonObject): JsonObject => {
    const given = gistOf(spec, whole, tokens);
    brief.push(given);
    full.push(whole);
    return given;
  };
  // A relationship is toward whoever it is by reference (a character, the world's person, or the name when it is neither), so a rename or a nickname finds it as the name written does.
  const toward = typeof args.with === "string" && args.with.trim() !== "" ? towardOf(db, user, reading.chats, minds(call), args.with) : null;
  const towardThem = (item: CastItem): boolean => toward === null || item.fields.toward === toward.ref || nameKey(String(item.fields.with ?? "")) === nameKey(toward.name);
  const skip = typeof args.skip === "number" ? args.skip : 0;
  const more: { count: number; part: string; who?: string; skip: number; tokens?: number }[] = [];
  /**
   * One character's parts that are kept as rows, into `into`: those of the turn only, where one is asked of. `across` is the character's name where
   * the answer is for the whole cast: a part with nothing in it is then left out, and the lines that say what is left out name the character. Says
   * whether the character holds anything of what was asked.
   */
  const readRows = (character: Character, into: JsonObject, across: string | null, omitEmpty = across !== null, multiAll = false, omitted?: Record<string, number>, onBound?: () => void): boolean => {
    let held = false;
    for (const name of parts) {
      const rowPart = ROWS[name];
      if (rowPart === undefined) continue;
      // What a character knows, read whole, is the one reading of it (`knownOf`), read apart below in its place among the parts.
      if (rowPart === "knowledge" && wrote === null) {
        if (!omitEmpty) into[name] = [];
        continue;
      }
      const matches = (wrote === null ? reading.record.of(character.id, rowPart, history) : (wrote.get(character.id) ?? []).filter((item) => item.part === rowPart)).filter(
        (item) => (rowPart !== "relationship" || towardThem(item)) && says(item, words) && (rowPart !== "knowledge" || ask.fact === null || item.fields.secret === ask.fact),
      );
      if (omitEmpty && matches.length === 0) continue;
      held ||= matches.length > 0;
      const view = (item: CastItem): JsonObject => (rowPart === "perception" ? { ...perceptionView(reading, item), ...(history ? { history: itemView(reading, item, true).history ?? [] } : {}) } : itemView(reading, item, history));
      if (multiAll) {
        const cap = Math.min(call.settings.queryItems, multiPartCap(rowPart));
        let shownItems: CastItem[];
        let omittedCount = 0;
        if (rowPart === "mind" && skip === 0 && matches.length > cap) {
          // Prioritize live mind entries over carried imported files when capping.
          const live = matches.filter((m) => m.fields.kind !== IMPORTED_KIND);
          const carried = matches.filter((m) => m.fields.kind === IMPORTED_KIND);
          const keptLive = live.length > cap ? live.slice(-cap) : live;
          const roomForCarried = Math.max(0, cap - keptLive.length);
          const keptCarried = carried.slice(0, roomForCarried);
          const keptSet = new Set([...keptLive, ...keptCarried]);
          shownItems = matches.filter((m) => keptSet.has(m));
          omittedCount = matches.length - shownItems.length;
        } else if (skip === 0 && matches.length > cap) {
          // Keep the most recent entries in chronological order when capping multi-character all-parts queries.
          shownItems = matches.slice(-cap);
          omittedCount = matches.length - shownItems.length;
        } else {
          shownItems = matches.slice(skip, skip + cap);
          omittedCount = Math.max(0, matches.length - (skip + shownItems.length));
        }
        into[name] = shownItems.map((item) => {
          const b = boundMultiRow(rowPart, view(item));
          if (b.bounded) onBound?.();
          return b.view;
        });
        if (omittedCount > 0) {
          if (omitted !== undefined) omitted[name] = omittedCount;
          onBound?.();
        }
        continue;
      }
      const shown = matches.slice(skip, skip + call.settings.queryItems);
      const spec = gists ? ROW_GISTS[rowPart] : undefined;
      into[name] = shown.map((item) => (spec === undefined ? view(item) : gist(spec, view(item))));
      // What is left out is counted, and sized where a counter is given: an answer that is not the whole says how much more there is.
      const rest = matches.slice(skip + shown.length);
      const left = rest.length > 0 ? sizeOf(rest.map(view), tokens) : undefined;
      if (rest.length > 0) more.push({ count: rest.length, part: name, ...(across !== null ? { who: across } : {}), skip: skip + shown.length, ...(left !== undefined ? { tokens: left } : {}) });
    }
    return held;
  };
  /** The character's casting as the turn wrote it, where the turn did; the casting is kept as one item whose writes are rows. */
  const castingOf = (character: Character): CastItem | undefined => (wrote === null ? reading.record.items.get(castingItemId(character.id)) : wrote.get(character.id)?.find((item) => item.part === "casting"));
  /** The answer's data, then what the gists show of how much, then what is left out. */
  const answered = (data: JsonObject): Reply => {
    reply.data(data, { pretty: true });
    if (brief.length > 0) reply.line("gists", { items: brief.length, ...(brief.length === 1 ? { one: true } : {}), ...(brief.some((g) => g.first !== undefined) ? { first: true } : {}), ...(tokens !== undefined ? { shown: tokens(JSON.stringify(brief)), whole: sizeOf(full, tokens) ?? 0 } : {}) });
    for (const m of more) reply.line("more", m);
    return reply;
  };
  /** Builds the full requested parts view for one resolved character. */
  const queryOne = async (character: Character, across: string | null, multiAll = false, onBound?: () => void): Promise<JsonObject> => {
    const casting = castingInForce(reading.record, character);
    const castingNow: JsonObject | null = casting === null ? null : { as: casting.as, ...(casting.pinned ? { pinned: true } : {}), ...(casting.line !== null ? { line: casting.line } : {}) };
    const data: JsonObject = { character: { ...whoView(character), casting: castingNow } };
    const omitted: Record<string, number> = {};
    if (casting === null) reply.line("not_cast", { who: character.name });

    if (parts.includes("sources") || parts.includes("base")) {
      const base = baseOf(db, user, character.id, call.scope.chat);
      const states = await sourcesNow(call.deps.sources, { user, chat: call.scope.chat }, bindingsOf(db, user, character.id), base.values());
      if (parts.includes("sources")) data.sources = states.map(sourceView);
      if (parts.includes("base")) {
        const older = states.filter((s) => s.newer);
        // Growth is laid over the base wherever the base is shown.
        const growth = growthOver(reading, character.id);
        const versions = baseView(base, history ? baseHistory(db, user, character.id, call.scope.chat) : null);
        let shown: JsonObject;
        if (gists) {
          shown = Object.fromEntries(Object.entries(versions).map(([name, v]) => [name, Array.isArray(v) ? v.map((one) => gist(GISTS.base, one as JsonObject)) : gist(GISTS.base, v as JsonObject)]));
        } else if (multiAll) {
          shown = Object.fromEntries(
            Object.entries(versions).map(([name, v]) => {
              const b = boundBaseValue(v);
              if (b.bounded) onBound?.();
              return [name, b.value];
            }),
          );
        } else {
          shown = versions;
        }
        const shownGrowth = gists
          ? growth.map((g) => gist(GISTS.growth, g))
          : multiAll
            ? growth.map((g) => {
                const b = boundMultiRow("growth", g);
                if (b.bounded) onBound?.();
                return b.view;
              })
            : growth;
        data.base = { ...shown, ...(shownGrowth.length > 0 ? { growth: shownGrowth } : {}), ...(older.length > 0 ? { older_than: older.map(sourceView) } : {}) };
      }
    }
    if (parts.includes("casting") && (history || turn !== null)) {
      const item = castingOf(character);
      if (item !== undefined) data.casting = itemView(reading, item, true);
    }

    readRows(character, data, across, false, multiAll, omitted, onBound);
    // Asked of the whole record: what waits on it (`recordWaits`), as the Cast page counts it: the perceptions not taken in, the carried
    // files not filed by name, and what is on its mind with its size and whether all of it is shown to its own agent whole.
    if (part === undefined && turn === null) {
      const { tokens: count, start } = call.deps;
      const size = count === undefined ? null : { tokens: count, mindTokens: start?.mindTokens === undefined ? CAST_START_DEFAULTS.mindTokens : start.mindTokens, clock: reading.clock };
      // What a job going on has in hand, and when its record was last put in order, from the chat's jobs as the Cast page reads them.
      const { at } = reading.record;
      const began = at.turn === null ? Number.POSITIVE_INFINITY : (reading.user.turn(at.turn)?.created ?? Number.POSITIVE_INFINITY);
      const jobs = call.deps.jobs === undefined ? [] : await call.deps.jobs({ user, chat: call.scope.chat }, 0);
      const [w] = recordWaits(reading.record, [character], reading.user.playedOf(at.turns), jobsAt(jobs, at, began, playedByIn(db, user, reading.chats)), size);
      if (w !== undefined) data.waits = { perceptions: w.untaken.length, files: w.files, mind: w.mind };
    }
    // What it knows, as every reader of it reads it: its rows, what filing its carried notes will carry, and the lore secrets it holds.
    if (parts.includes("knowledge") && wrote === null) {
      const ctx = minds(call);
      const known = await secretsShown(call, ctx, knownOf(reading, ctx, character, ask, { struck: history, secrets: true, row: (item) => itemView(reading, item, history) }));
      if (multiAll) {
        const cap = Math.min(call.settings.queryItems, MULTI_KNOWLEDGE_CAP);
        const isSecret = (k: JsonObject): boolean => k.held === true || typeof k.secret === "string";
        let kept: JsonObject[];
        let omittedCount = 0;
        if (skip === 0 && known.length > cap) {
          const secrets = known.filter(isSecret);
          const plain = known.filter((k) => !isSecret(k));
          const keptPlain = plain.length > cap ? plain.slice(-cap) : plain;
          const keptSet = new Set([...secrets, ...keptPlain]);
          kept = known.filter((k) => keptSet.has(k));
          omittedCount = known.length - kept.length;
        } else {
          kept = known.slice(skip, skip + cap);
          omittedCount = Math.max(0, known.length - (skip + kept.length));
        }
        data.knowledge = kept.map((k) => {
          const b = boundMultiRow("knowledge", k);
          if (b.bounded) onBound?.();
          return b.view;
        });
        if (omittedCount > 0) {
          omitted.knowledge = omittedCount;
          onBound?.();
        }
      } else {
        const shown = known.slice(skip, skip + call.settings.queryItems);
        data.knowledge = gists ? shown.map((k) => gist(GISTS.knowledge, k)) : shown;
        const rest = known.slice(skip + shown.length);
        const left = rest.length > 0 ? sizeOf(rest, tokens) : undefined;
        if (rest.length > 0) more.push({ count: rest.length, part: "knowledge", ...(across !== null ? { who: across } : {}), skip: skip + shown.length, ...(left !== undefined ? { tokens: left } : {}) });
      }
    }
    if (Object.keys(omitted).length > 0) data.omitted = omitted;
    return data;
  };
  // Multiple characters requested via `who: string[]`: resolve each in order and return their requested parts under `characters`.
  if (multiWho !== null) {
    const allChars = charactersOf(db, user, reading.chats);
    const targets: Character[] = [];
    const seen = new Set<string>();
    const near = nearOf(call);
    for (const said of multiWho) {
      const found = findCharacter(db, user, reading.chats, said);
      if (found === null) {
        return reply.line("no_character", { who: said, near: textOf(nearestOf(said, allChars.map((c) => c.name), near).slice(0, near.nearMatches)) }).fail();
      }
      if (!seen.has(found.id)) {
        seen.add(found.id);
        targets.push(found);
      }
    }
    const multiAll = targets.length > 1 && part === undefined && !gists;
    let anyBounded = false;
    const characters: JsonObject = {};
    for (const c of targets) {
      const key = characters[c.name] === undefined ? c.name : `${c.name} (${c.id})`;
      characters[key] = await queryOne(c, c.name, multiAll, () => {
        anyBounded = true;
      });
    }
    return answered({ characters, ...(anyBounded ? { boundedHint: MULTI_BOUNDED_HINT } : {}) });
  }
  // With no one named, the cast; asked of knowledge (or of a secret), who across the cast knows it; asked of a turn, each character that wrote in it, by name.
  if (typeof args.who !== "string" || args.who.trim() === "") {
    if (turn !== null) {
      const characters: JsonObject = {};
      for (const c of charactersOf(db, user, reading.chats)) {
        const mine: JsonObject = { id: c.id };
        const casting = parts.includes("casting") ? castingOf(c) : undefined;
        if (casting !== undefined) mine.casting = itemView(reading, casting, true);
        // A name two characters of the line share keeps both, the second by its id.
        if (readRows(c, mine, c.name, true) || casting !== undefined) characters[characters[c.name] === undefined ? c.name : `${c.name} (${c.id})`] = mine;
      }
      return answered({ characters });
    }
    if (part !== "knowledge" && typeof args.secret !== "string") return castList(call, reading, reply);
    const knowers = await whoKnows(call, reading, charactersOf(db, user, reading.chats), ask);
    if (knowers.length === 0) return reply.line("no_knowers", {});
    return reply.data({ knowers }, { pretty: true });
  }
  const character = findCharacter(db, user, reading.chats, args.who);
  if (character === null) {
    const near = nearOf(call);
    return reply.line("no_character", { who: args.who.trim(), near: textOf(nearestOf(args.who, charactersOf(db, user, reading.chats).map((c) => c.name), near).slice(0, near.nearMatches)) }).fail();
  }
  return answered(await queryOne(character, null));
}

export const CAST_QUERY: CastToolSpec = {
  name: "cast_query",
  family: "cast",
  tier: "read",
  replay: "safe",
  properties: QUERY_PROPERTIES,
  required: [],
  example: { who: "Bram", part: "relationships", with: "Wren" },
  run: query,
};
