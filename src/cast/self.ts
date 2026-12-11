// What a character's own tools share (plan §7.1, §7.4): each acts for the character the calling agent
// plays (`AgentRef.plays`), on the call's turn, so a swipe takes back what it wrote; and each reads its
// call in whatever shape its arguments were sent, the way `cast_update` does (`update.ts`): what an
// item does not read, or a value it cannot read, is left out and said once; an item that cannot be
// read at all answers the whole call, and nothing is written. An ensemble's agent plays a group, never a
// character (`ensemble.ts`): each call of its acts for the one member it names (`who`).

import type { JsonObject, JsonValue } from "rp-harness/contract";
import type { Reply } from "../iface/kit";
import { textOf } from "../iface/texts";
import { groupKey } from "../shared/cast-group";
import { groupsOn, memberNamed, playsGroup } from "./ensemble";
import { type CastCall, type CastReading, nearIds, nearOf, type NearSettings, readingOr } from "./kit";
import { type CastWriter, type Character, charactersOf, findCharacter, MIND_KINDS } from "./record";
import { isUnread, type ItemRead, type Kind, readArg, type Unread } from "./update";

/** What one call of a character's own tool works with: the reading, the character, story time, the writer of its rows, and how its answers offer near matches. */
export interface Self {
  reading: CastReading;
  character: Character;
  now: number | null;
  writer: CastWriter;
  near: NearSettings;
}

/** Refuses a cast-record write tool (other than `perceive`) when `records.cast` resolves to `"perceive"` or `"no"`. */
export function rejectPerceiveRight(call: CastCall, reply: Reply): Reply | null {
  if (call.right !== "perceive" && call.right !== "no") return null;
  return reply.data({ refused: "right", right: call.right }).line("nothing_recorded", {}).fail();
}

/**
 * Resolves `asked` strictly against the caller's own played character (or ensemble group members)
 * when `records.cast` resolves to `"own"`; never creates a fresh character or reaches another.
 */
export function ownCastTarget(call: CastCall, cast: CastReading, asked: string): { id: string; name: string; person: string | null } | Unread {
  const plays = call.agent.plays;
  if (plays === undefined) return { line: "plays_none", fields: { tool: call.tool } };
  const { db } = call.deps.store;
  if (playsGroup(call.agent)) {
    const members = groupsOn(cast.record, charactersOf(db, call.scope.user, cast.chats)).get(groupKey(plays))?.members ?? [];
    const found = memberNamed({ members }, asked)?.character ?? null;
    if (found === null) {
      return { line: "who_member", fields: { tool: call.tool, ...(asked !== "" ? { asked } : {}), ...(members.length > 0 ? { members: textOf(members.map((m) => m.character.name)) } : {}) } };
    }
    return { id: found.id, name: found.name, person: found.person };
  }
  const own = findCharacter(db, call.scope.user, cast.chats, plays);
  if (own === null) return { line: "no_character", fields: { who: plays } };
  const target = findCharacter(db, call.scope.user, cast.chats, asked);
  if (target === null || target.id !== own.id) {
    return { line: "own_other", fields: { tool: call.tool, who: own.name, asked } };
  }
  return { id: own.id, name: own.name, person: own.person };
}

/**
 * The character a call acts for, at the call's turn or, in a job of no turn, as that job's own changes; a line says why not when there is
 * none, and nothing is done. An agent that plays a character acts for it, and `who`, where a call names it, must name that character. An
 * ensemble's agent acts for the member of its group `who` names, by id or name, among the characters whose casting names that group at
 * the call's reading: without `who`, or naming anyone else, it is answered with the members' names.
 */
export function selfOr(call: CastCall, reply: Reply, who?: JsonValue): Self | null {
  const reading = readingOr(call, reply);
  if (reading === null) return null;
  const plays = call.agent.plays;
  if (plays === undefined) {
    reply.line("plays_none", { tool: call.tool }).fail();
    return null;
  }
  const asked = typeof who === "string" ? who.trim() : "";
  const { db } = call.deps.store;
  let character: Character | null;
  if (playsGroup(call.agent)) {
    const members = groupsOn(reading.record, charactersOf(db, call.scope.user, reading.chats)).get(groupKey(plays))?.members ?? [];
    character = memberNamed({ members }, asked)?.character ?? null;
    if (character === null) {
      reply.line("who_member", { tool: call.tool, ...(asked !== "" ? { asked } : {}), ...(members.length > 0 ? { members: textOf(members.map((m) => m.character.name)) } : {}) }).fail();
      return null;
    }
  } else {
    character = findCharacter(db, call.scope.user, reading.chats, plays);
    if (character === null) {
      reply.line("no_character", { who: plays }).fail();
      return null;
    }
    if (asked !== "" && findCharacter(db, call.scope.user, reading.chats, asked)?.id !== character.id) {
      reply.line("own_other", { tool: call.tool, who: character.name, asked }).fail();
      return null;
    }
  }
  const now = reading.clock?.now ?? null;
  return { reading, character, now, writer: { user: call.scope.user, turn: call.scope.turn ?? null, chat: call.scope.chat, by: call.agent.definition, agent: call.agent.id, job: call.agent.job ?? null, at: now, now: (call.deps.now ?? Date.now)() }, near: nearOf(call) };
}

/**
 * The keys at the top of a call that its tool does not read there, said in one report (`top_not_read`) with what it reads: `reads`, the
 * keys a character's agent sends, and `who` beside them for an ensemble's. A character's `who` is read too (it names the character
 * itself, `selfOr`), so it is never said; it is named among the reads for an ensemble alone. The call is done as it would be without them.
 */
export function topLeft(call: CastCall, reply: Reply, args: JsonObject, reads: readonly string[]): void {
  const shown = playsGroup(call.agent) ? ["who", ...reads] : [...reads];
  const left = Object.keys(args).filter((k) => k !== "who" && !reads.includes(k) && args[k] !== undefined && args[k] !== null);
  if (left.length > 0) reply.report("top_not_read", { tool: call.tool, left: textOf(left), reads: textOf(shown) });
}

/** Arguments that hold nothing back: the file says what each is, and this code reads each in whatever shape it comes. */
export function unchecked(names: readonly string[]): Record<string, JsonObject> {
  return Object.fromEntries(names.map((name) => [name, {}]));
}

/** A list argument as a call sent it; one item sent on its own is read as a list of one. */
export function listOf(said: JsonValue | undefined): JsonValue[] {
  return said === undefined || said === null ? [] : Array.isArray(said) ? said : [said];
}

/** Reads `kinds` of an item into `value`; what cannot be read goes to the item's `unread`. */
export function readFields(call: CastCall, it: ItemRead, given: JsonObject, kinds: Readonly<Record<string, Kind>>, value: JsonObject): void {
  for (const [field, kind] of Object.entries(kinds)) {
    const got = readArg(call.lines, it.n, it.op ?? "", field, kind, given[field], nearOf(call), call.settings.dimensionScale);
    if (isUnread(got)) {
      it.unread.push(got);
      if (got.applied !== undefined) value[field] = got.applied;
    } else if (got !== undefined) value[field] = got;
  }
}

/** The parts whose items a character's own tools name by id as where something comes from. */
export type OwnPart = "memory" | "perception";

/** The ids of `part` (or of either of several) a list names that are none of the character's on this path. */
export function strangers(self: Self, part: OwnPart | readonly OwnPart[], ids: unknown): string[] {
  const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  const parts: readonly string[] = typeof part === "string" ? [part] : part;
  return list.filter((id) => {
    const item = self.reading.record.items.get(id);
    return item === undefined || !parts.includes(item.part) || item.character !== self.character.id;
  });
}

/** The ids of the character's own items of `part` (or of either of several), dropped ones too, nearest first to what was said: what an answer about an id that is none of theirs offers. A carried file is no entry of the mind. */
export function nearOwn(self: Self, part: OwnPart | readonly OwnPart[] | "mind", said: string): string {
  const parts: readonly string[] = typeof part === "string" ? [part] : part;
  const ids = [...self.reading.record.items.values()].filter((i) => i.character === self.character.id && parts.includes(i.part) && (i.part !== "mind" || (MIND_KINDS as readonly unknown[]).includes(i.fields.kind))).map((i) => i.id);
  return textOf(nearIds(said, ids, self.near));
}

/**
 * The ids of `part` an item's `field` names that are the character's: those that are not are left
 * out, each said; none left of a list it needs, they make the item unreadable.
 */
export function ownIds(self: Self, it: ItemRead, part: OwnPart | readonly OwnPart[], field: string, ids: JsonValue | undefined, need: boolean): string[] {
  const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  const unknown = strangers(self, part, list);
  const kept = list.filter((id) => !unknown.includes(id));
  const said: Unread[] = unknown.map((id) => ({ line: "unknown_id", fields: { n: it.n, op: it.op, field, who: self.character.name, part: typeof part === "string" ? part : part.join(" or "), id: JSON.stringify(id), near: nearOwn(self, part, id) }, ...(kept.length > 0 ? { kept: true } : {}) }));
  (need && kept.length === 0 ? it.fatal : it.unread).push(...said);
  return kept;
}

/** An item a list holds that is no object: it cannot be read at all. */
export function notAnItem(n: number, op: string, field: string, raw: JsonValue): ItemRead {
  return { n, fatal: [{ line: "unreadable_op", fields: { n, op, field, value: JSON.stringify(raw) } }], unread: [], ignored: [] };
}
