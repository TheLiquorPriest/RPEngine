// `cast_query` (plan §7.1, §6.8): a character's record as it stands on the call's path, part by part,
// or with no character named, who is in the cast there and as what. Sources are read live, each
// marked when the base is older than it. It reads only. It picks by the record's own marks, names and
// words, never by what an entry means, and answers in the record's order. Asked `how: gist` (plan 3.2
// §7.1) it gives each entry by what the record itself holds that stands for it, with the size of the
// entry whole: the gists a character's own outline and `self_read` give (`zoom.ts`), of the record as the
// omniscient side reads it. Asked a `question` (§7.4), its answer goes to a reader, which answers the
// question from it (`hostTool`).

import type { JsonObject, JsonValue } from "rp-harness/contract";
import { oneOf, QUESTION, type Reply, TEXT, WHOLE, YES_NO } from "../iface/kit";
import { nearestOf } from "../iface/reading";
import { textOf } from "../iface/texts";
import { askOf, knownOf, minds, secretsShown, whoKnows } from "./knowledge";
import { baseView, type CastCall, type CastReading, CAST_START_DEFAULTS, type CastToolSpec, growthOver, itemView, nearOf, readingOr, sourceView, whoView } from "./kit";
import { perceptionView } from "./perceive";
import { baseHistory, baseOf, bindingsOf, type CastItem, type CastRecord, castingInForce, castingItemId, castOn, type Character, charactersOf, findCharacter, nameKey, type RowPart } from "./record";
import { sourcesNow } from "./sources";
import { jobsAt, playedByIn, recordWaits } from "./waiting";
import { towardOf } from "./refs";
import { type GistOf, gistOf, GISTS, sizeOf } from "./zoom";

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
  who: TEXT,
  part: oneOf(QUERY_PARTS),
  with: TEXT,
  words: TEXT,
  secret: TEXT,
  history: YES_NO,
  skip: WHOLE,
  how: oneOf(HOWS),
  // `this`, or a reply's number on the path (the number `since` and `touched` give): only what that turn wrote.
  turn: { anyOf: [TEXT, WHOLE] },
  ...QUESTION,
};

/** Whether every one of `words` is in what an entry says, case ignored. */
function says(item: CastItem, words: readonly string[]): boolean {
  const text = Object.values(item.fields)
    .flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []))
    .join("\n")
    .toLowerCase();
  return words.every((w) => text.includes(w));
}

/** Who is in the cast on this path, and as what. */
function castList(call: CastCall, reading: CastReading, reply: Reply): Reply {
  const members = castOn(reading.record, charactersOf(call.deps.store.db, call.scope.user, reading.chats));
  if (members.length === 0) return reply.line("no_cast", {});
  return reply.data({ cast: members.map((m) => ({ ...whoView(m.character), casting: m.as, ...(m.pinned ? { pinned: true } : {}), ...(m.line !== null ? { line: m.line } : {}) })) });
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
  const part = args.part;
  if (part !== undefined && !(QUERY_PARTS as readonly JsonValue[]).includes(part)) return unreadable("part", part, QUERY_PARTS);
  for (const field of ["who", "with", "words"]) if (args[field] !== undefined && typeof args[field] !== "string") return unreadable(field, args[field]);
  if (args.history !== undefined && typeof args.history !== "boolean") return unreadable("history", args.history, [true, false]);
  if (args.skip !== undefined && !(typeof args.skip === "number" && Number.isInteger(args.skip) && args.skip >= 0)) return unreadable("skip", args.skip);
  if (args.how !== undefined && !(HOWS as readonly JsonValue[]).includes(args.how)) return unreadable("how", args.how, HOWS);
  // A reply's number is read as it was sent: a number, or its digits.
  const asked = typeof args.turn === "string" && /^\s*\d+\s*$/.test(args.turn) ? Number(args.turn) : args.turn;
  if (asked !== undefined && asked !== "this" && !(typeof asked === "number" && Number.isInteger(asked) && asked >= 0)) return unreadable("turn", args.turn);
  // A note is kept about a character for the Author, the keeper and the owner: an agent that plays a character, or a group of them, is given none of anyone's.
  const playing = call.agent.plays !== undefined;
  if (playing && part === "notes") return reply.line("notes_kept", { tool: call.tool }).fail();

  const reading = readingOr(call, reply);
  if (reading === null) return reply;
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
  const readRows = (character: Character, into: JsonObject, across: string | null): boolean => {
    let held = false;
    for (const name of parts) {
      const rowPart = ROWS[name];
      if (rowPart === undefined) continue;
      // What a character knows, read whole, is the one reading of it (`knownOf`), read apart below in its place among the parts.
      if (rowPart === "knowledge" && wrote === null) {
        if (across === null) into[name] = [];
        continue;
      }
      const matches = (wrote === null ? reading.record.of(character.id, rowPart, history) : (wrote.get(character.id) ?? []).filter((item) => item.part === rowPart)).filter(
        (item) => (rowPart !== "relationship" || towardThem(item)) && says(item, words) && (rowPart !== "knowledge" || ask.fact === null || item.fields.secret === ask.fact),
      );
      if (across !== null && matches.length === 0) continue;
      held ||= matches.length > 0;
      const shown = matches.slice(skip, skip + call.settings.queryItems);
      const view = (item: CastItem): JsonObject => (rowPart === "perception" ? { ...perceptionView(reading, item), ...(history ? { history: itemView(reading, item, true).history ?? [] } : {}) } : itemView(reading, item, history));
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
    reply.data(data);
    if (brief.length > 0) reply.line("gists", { items: brief.length, ...(brief.length === 1 ? { one: true } : {}), ...(brief.some((g) => g.first !== undefined) ? { first: true } : {}), ...(tokens !== undefined ? { shown: tokens(JSON.stringify(brief)), whole: sizeOf(full, tokens) ?? 0 } : {}) });
    for (const m of more) reply.line("more", m);
    return reply;
  };
  // With no one named, the cast; asked of knowledge (or of a secret), who across the cast knows it; asked of a turn, each character that wrote in it, by name.
  if (typeof args.who !== "string" || args.who.trim() === "") {
    if (turn !== null) {
      const characters: JsonObject = {};
      for (const c of charactersOf(db, user, reading.chats)) {
        const mine: JsonObject = { id: c.id };
        const casting = parts.includes("casting") ? castingOf(c) : undefined;
        if (casting !== undefined) mine.casting = itemView(reading, casting, true);
        // A name two characters of the line share keeps both, the second by its id.
        if (readRows(c, mine, c.name) || casting !== undefined) characters[characters[c.name] === undefined ? c.name : `${c.name} (${c.id})`] = mine;
      }
      return answered({ characters });
    }
    if (part !== "knowledge" && typeof args.secret !== "string") return castList(call, reading, reply);
    const knowers = await whoKnows(call, reading, charactersOf(db, user, reading.chats), ask);
    if (knowers.length === 0) return reply.line("no_knowers", {});
    return reply.data({ knowers });
  }
  const character = findCharacter(db, user, reading.chats, args.who);
  if (character === null) {
    const near = nearOf(call);
    return reply.line("no_character", { who: args.who.trim(), near: textOf(nearestOf(args.who, charactersOf(db, user, reading.chats).map((c) => c.name), near).slice(0, near.nearMatches)) }).fail();
  }

  const casting = castingInForce(reading.record, character);
  const castingNow: JsonObject | null = casting === null ? null : { as: casting.as, ...(casting.pinned ? { pinned: true } : {}), ...(casting.line !== null ? { line: casting.line } : {}) };
  const data: JsonObject = { character: { ...whoView(character), casting: castingNow } };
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
      const shown = gists ? Object.fromEntries(Object.entries(versions).map(([name, v]) => [name, Array.isArray(v) ? v.map((one) => gist(GISTS.base, one as JsonObject)) : gist(GISTS.base, v as JsonObject)])) : versions;
      data.base = { ...shown, ...(growth.length > 0 ? { growth: gists ? growth.map((g) => gist(GISTS.growth, g)) : growth } : {}), ...(older.length > 0 ? { older_than: older.map(sourceView) } : {}) };
    }
  }
  if (parts.includes("casting") && (history || turn !== null)) {
    const item = castingOf(character);
    if (item !== undefined) data.casting = itemView(reading, item, true);
  }

  readRows(character, data, null);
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
    const shown = known.slice(skip, skip + call.settings.queryItems);
    data.knowledge = gists ? shown.map((k) => gist(GISTS.knowledge, k)) : shown;
    const rest = known.slice(skip + shown.length);
    const left = rest.length > 0 ? sizeOf(rest, tokens) : undefined;
    if (rest.length > 0) more.push({ count: rest.length, part: "knowledge", skip: skip + shown.length, ...(left !== undefined ? { tokens: left } : {}) });
  }
  return answered(data);
}

export const CAST_QUERY: CastToolSpec = {
  name: "cast_query",
  family: "cast",
  tier: "read",
  properties: QUERY_PROPERTIES,
  required: [],
  example: { who: "Bram", part: "relationships", with: "Wren" },
  run: query,
};
