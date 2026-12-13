// An ensemble (plan 3.2.2 §2.1.6): one standing session, keyed `ensemble:<key>`, that plays the supporting characters whose casting
// names one group. Its agents' `plays` is the group's key and never a character, so a group named as a person is named never acts for
// that person: each of its own tools acts for the one member a call names (`who`), each of its views is one member's, made from what
// that member may know, and the lore reads it as all its members together. Who the members are is read from the castings at the
// reading, as everything of the cast is, so a group follows the path as the session it names does.

import type { AgentRef } from "rp-harness/contract";
import type { ReadContext } from "../engine/registry";
import { ENSEMBLE_DEFINITION, ENSEMBLE_PREFIX, groupKey } from "../shared/cast-group";
import type { Store } from "../store";
import { nearIds, type NearSettings } from "./kit";
import { castAt } from "./path";
import { bindingsOf, CastRecord, type Character, castingInForce, castOn, charactersOf, chatLine, findCharacter, type Member, nameKey } from "./record";
import { personOfCharacter, worldAt } from "./secrets";

export { ENSEMBLE_DEFINITION, ENSEMBLE_PREFIX };

/** Whether an agent plays a group: one of the definition `ensemble`, whatever its `plays` says. */
export function playsGroup(agent: Pick<AgentRef, "definition">): boolean {
  return agent.definition === ENSEMBLE_DEFINITION;
}

/** A group of the cast on a reading: its key (its session's is `ensemble:<key>`), its name as the first of its members' castings writes it, and its members in the cast's order. */
export interface Group {
  key: string;
  name: string;
  members: Member[];
}

/** The groups the castings on a reading name, by key. A name of no letter or digit at all names no group. */
export function groupsOn(record: CastRecord, characters: readonly Character[]): Map<string, Group> {
  const out = new Map<string, Group>();
  for (const member of castOn(record, characters)) {
    if (member.group === null) continue;
    const key = groupKey(member.group);
    if (!/[\p{L}\p{N}]/u.test(key)) continue;
    const group = out.get(key);
    if (group === undefined) out.set(key, { key, name: member.group, members: [member] });
    else group.members.push(member);
  }
  return out;
}

/** The member of a group that words name, by the character's id or its name; null for anyone else. */
export function memberNamed(group: Pick<Group, "members">, who: string): Member | null {
  const said = who.trim();
  if (said === "") return null;
  return group.members.find((m) => m.character.id === said) ?? group.members.find((m) => nameKey(m.character.name) === nameKey(said)) ?? null;
}

/** The cast at a reading of a chat (its turn, or its head; a job's own writes read at once): its record and its characters, along the chat's line. Null for a chat the store does not hold, or a turn it does not hold of that chat. */
export function castHere(store: Store, user: string, chat: string, turn: string | null, job: string | null = null): { record: CastRecord; characters: Character[]; chats: string[] } | null {
  const u = store.user(user);
  if (u.chat(chat) === null || (turn !== null && u.turn(turn)?.chat !== chat)) return null;
  const chats = chatLine(u, chat);
  return { record: CastRecord.read(store, user, castAt(u, chat, turn), job), characters: charactersOf(store.db, user, chats), chats };
}

/** The group `words` name at a reading (its name or its key, `ensemble:` before either or not); null where no casting there names it. */
export function groupAt(store: Store, user: string, chat: string, turn: string | null, words: string, job: string | null = null): Group | null {
  const here = castHere(store, user, chat, turn, job);
  if (here === null) return null;
  return groupsOn(here.record, here.characters).get(groupKey(unprefixed(words))) ?? null;
}

/** Words for a group without the prefix that marks them so. */
function unprefixed(words: string): string {
  const said = words.trim();
  return said.toLowerCase().startsWith(ENSEMBLE_PREFIX) ? said.slice(ENSEMBLE_PREFIX.length).trim() : said;
}

/**
 * Whether `character` is the user's own character in `chat` (bound to a `persona` source, or matching the world's `pov` person).
 * Single source of truth for `NamesPort.played` (`user: true`), `ChatSessionNamer` (`"Your character's understudy"`),
 * `reply:part` (`played_for`), and the Cast page's **Prepare the understudy** press (`4.01-tasks.md` §4.73).
 */
export function isUserCharacter(
  store: Store,
  user: string,
  chat: string,
  character: Pick<Character, "id" | "name" | "person">,
  turn: string | null = null,
  preReadCtx?: ReadContext | null,
): boolean {
  if (bindingsOf(store.db, user, character.id).some((b) => b.kind === "persona")) return true;
  const u = store.user(user);
  const chatRow = u.chat(chat);
  if (chatRow === null) return false;
  if (preReadCtx === undefined && chatRow.revision !== null) {
    const doc = store.env.worlds(chatRow.revision);
    if (doc !== undefined && (character.person === doc.pov || character.id === doc.pov)) return true;
  }
  const atTurn = turn !== null && u.turn(turn) !== null ? turn : null;
  const ctx = preReadCtx !== undefined ? preReadCtx : worldAt(store, user, atTurn, null, chat);
  if (ctx === null) return false;
  if (character.person === ctx.world.pov || character.id === ctx.world.pov) return true;
  const person = personOfCharacter(ctx, character);
  return person !== null && "id" in person && person.id === ctx.world.pov;
}

/**
 * What `plays` names (`NamesPort.played`) at a scope's reading, as the session a definition plays is keyed by: a character by its id, or a
 * group by its key, each with its name. Told the definition: `ensemble` plays a group and nothing else; any other, a character and
 * nothing else. Told none: words written `ensemble:<name or key>` name a group alone; other words a character by its id or name where
 * one answers, else a group by its key or name (plan 3.2.2 part 7, point 25). None where nothing answers.
 */
export function playedAt(store: Store, scope: { user: string; chat?: string; turn?: string }, plays: string, definition?: string): { id: string; name: string; user?: true } | undefined {
  if (scope.chat === undefined || plays.trim() === "") return undefined;
  const { chat } = scope;
  const group = (words: string): { id: string; name: string } | undefined => {
    const found = groupAt(store, scope.user, chat, scope.turn ?? null, words);
    return found === null ? undefined : { id: found.key, name: found.name };
  };
  const resolvedCharacter = (words: string): { id: string; name: string; user?: true; casting: Pick<Member, "as" | "group"> | null; session: SessionOf | null; group?: Group } | undefined => {
    const here = castHere(store, scope.user, chat, scope.turn ?? null);
    const chats = here?.chats ?? chatLine(store.user(scope.user), chat);
    const found = findCharacter(store.db, scope.user, chats, words);
    if (found === null) return undefined;
    const isUser = isUserCharacter(store, scope.user, chat, found, scope.turn ?? null);
    const casting = here === null ? null : castingInForce(here.record, found);
    const session = sessionOf(found, casting);
    const grp =
      session?.definition === ENSEMBLE_DEFINITION && here !== null && casting?.group != null
        ? groupsOn(here.record, here.characters).get(groupKey(casting.group))
        : undefined;
    return { id: found.id, name: found.name, ...(isUser ? { user: true as const } : {}), casting, session, ...(grp !== undefined ? { group: grp } : {}) };
  };
  if (definition === ENSEMBLE_DEFINITION) {
    const byGroup = group(plays);
    if (byGroup !== undefined) return byGroup;
    const byMember = resolvedCharacter(plays);
    return byMember?.session?.definition === ENSEMBLE_DEFINITION && byMember.group !== undefined
      ? { id: byMember.group.key, name: byMember.group.name }
      : undefined;
  }
  if (definition !== undefined) {
    const found = resolvedCharacter(plays);
    if (found === undefined) return undefined;
    // Route cast characters through `castingInForce` / `sessionOf`: extras (`session === null`) and grouped supporting cast
    // (`session.definition === "ensemble"`) must never spawn rogue standalone `character:<id>` sessions.
    if (found.casting !== null && (found.session === null || found.session.definition !== "character")) return undefined;
    return { id: found.id, name: found.name, ...(found.user === true ? { user: true as const } : {}) };
  }
  if (plays.trim().toLowerCase().startsWith(ENSEMBLE_PREFIX)) return group(plays);
  const found = resolvedCharacter(plays);
  if (found !== undefined) {
    if (found.casting !== null) {
      if (found.session === null) return group(plays);
      if (found.session.definition === ENSEMBLE_DEFINITION && found.group !== undefined) {
        return { id: found.group.key, name: found.group.name };
      }
    }
    return { id: found.id, name: found.name, ...(found.user === true ? { user: true as const } : {}) };
  }
  return group(plays);
}

/** The session that plays a character: its own, or its group's. */
export type Player = { character: Character } | { group: Group };

/** The standing session a character's casting puts it in: its key, and the definition that plays it. */
export interface SessionOf {
  key: string;
  definition: "character" | "ensemble";
}

/**
 * The session that plays a character with this casting, the one decision of who plays whom: a supporting character with a group is
 * played by its group's (`ensemble:<key>`, a group whose name holds a letter or a digit); a principal, and a supporting character in no
 * group until it is given one, by its own (`character:<id>`). An extra and one not cast are played by no session: null.
 */
export function sessionOf(character: Pick<Character, "id">, casting: Pick<Member, "as" | "group"> | null): SessionOf | null {
  if (casting?.as !== "principal" && casting?.as !== "supporting") return null;
  const key = casting.as === "supporting" && casting.group !== null ? groupKey(casting.group) : "";
  return /[\p{L}\p{N}]/u.test(key) ? { key: `ensemble:${key}`, definition: "ensemble" } : { key: `character:${character.id}`, definition: "character" };
}

/**
 * The session that plays a character on a reading (`sessionOf`), with the group it plays where it is a group's. `characters` are the
 * chat line's, from which a group's members are read.
 */
export function playerOf(record: CastRecord, characters: readonly Character[], character: Character): Player | null {
  const casting = castingInForce(record, character);
  const session = sessionOf(character, casting);
  if (session === null) return null;
  if (session.definition === "character") return { character };
  const group = casting?.group == null ? undefined : groupsOn(record, characters).get(groupKey(casting.group));
  return group === undefined ? null : { group };
}

/**
 * The names nearest to what was said where `playedAt` found nobody (`NamesPort.near`), nearest first and no more than an answer about a
 * name that is not there lists (`engine.nearMatches`, `engine.nearDistance`; `nearIds` is the helper `cast_query` offers them by, here
 * over the same names): for `ensemble`, the names and the keys of the groups the castings at the scope's reading name; for any other
 * definition, the names of the chat line's characters, as `cast_query` offers them for a `who` it does not know. Nothing for a job of
 * no chat, and nothing where the cast holds none.
 */
export function nearAt(store: Store, scope: { user: string; chat?: string; turn?: string }, definition: string, said: string, near: NearSettings, excludeUser = false): string[] {
  if (scope.chat === undefined || said.trim() === "") return [];
  const { chat } = scope;
  if (definition === ENSEMBLE_DEFINITION) {
    const here = castHere(store, scope.user, chat, scope.turn ?? null);
    const names = here === null ? [] : [...groupsOn(here.record, here.characters).values()].flatMap((g) => [g.name, g.key]);
    return nearIds(unprefixed(said), [...new Set(names)], near);
  }
  const chars = charactersOf(store.db, scope.user, chatLine(store.user(scope.user), chat)).filter(
    (c) => !excludeUser || !isUserCharacter(store, scope.user, chat, c, scope.turn ?? null),
  );
  return nearIds(said, [...new Set(chars.map((c) => c.name))], near);
}

/** A text's words, lower case, each between spaces, so a name is found as whole words. */
const wordsOf = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * The members `said` names, by name or id as whole words, in the cast's order: the longest name first, taking every stretch of the
 * words it fills, so a member whose name is part of another's ("Corran" in "Ash Corran") is named only where it stands alone. Code
 * matches names; it never reads what a text means.
 */
export function membersNamed(members: readonly Member[], said: readonly string[]): Member[] {
  let words = wordsOf(said.join(" "));
  const found = new Set<Member>();
  const keys = members.flatMap((m) => [m.character.name, m.character.id].map((w) => ({ m, key: wordsOf(w) }))).filter((k) => k.key.trim() !== "");
  for (const { m, key } of keys.sort((a, b) => b.key.length - a.key.length)) {
    if (!words.includes(key)) continue;
    found.add(m);
    // Every stretch of it, one at a time: two side by side share the space between them, which each taking gives back.
    while (words.includes(key)) words = words.replace(key, " ");
  }
  return members.filter((m) => found.has(m));
}

/**
 * The members a stretch of a turn plays now (plan 3.2.2 §2.1.6): those on stage (`present`, by the names the stage gives) and those the
 * moment names (`said`: the task it was handed, the message that continues it; `membersNamed`), in the cast's order.
 */
export function membersInPlay(group: Pick<Group, "members">, present: readonly string[], said: readonly string[]): Member[] {
  const here = new Set(present.map(nameKey));
  const named = new Set(membersNamed(group.members, said));
  return group.members.filter((m) => here.has(nameKey(m.character.name)) || named.has(m));
}

/** What marks the place of the members' names when a group's brief is laid out again to find them (`membersOfBrief`). */
const NAMES_MARK = "\u0001names\u0001";

/**
 * The members a group's job is for, read back from its brief as stored: `line` lays out the brief its start was given, with the names
 * in the place of `{{names}}` (null: the line is not at hand). Where the brief is that line, the members named in the stretch of it that
 * is the names, and nowhere else; where it is not (the line's words changed since, or it was written otherwise), those the whole brief
 * names. Each by `membersNamed`. None where it names none.
 */
export function membersOfBrief(group: Pick<Group, "members">, brief: string, line: ((names: string) => string | null) | null): Member[] {
  const shaped = line?.(NAMES_MARK) ?? null;
  const at = shaped === null ? -1 : shaped.indexOf(NAMES_MARK);
  if (shaped !== null && at >= 0) {
    const before = shaped.slice(0, at);
    const after = shaped.slice(at + NAMES_MARK.length);
    if (brief.length >= before.length + after.length && brief.startsWith(before) && brief.endsWith(after)) return membersNamed(group.members, [brief.slice(before.length, brief.length - after.length)]);
  }
  return membersNamed(group.members, [brief]);
}
