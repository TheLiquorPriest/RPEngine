// An ensemble (plan 3.2.2 §2.1.6): one standing session, keyed `ensemble:<key>`, that plays the supporting characters whose casting
// names one group. Its agents' `plays` is the group's key and never a character, so a group named as a person is named never acts for
// that person: each of its own tools acts for the one member a call names (`who`), each of its views is one member's, made from what
// that member may know, and the lore reads it as all its members together. Who the members are is read from the castings at the
// reading, as everything of the cast is, so a group follows the path as the session it names does.

import { createHash } from "node:crypto";
import type { AgentRef } from "../shared/host-contracts";
import type { Scope } from "rp-harness/contracts";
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

/** A job may use only its admitted members still playing in this group. */
export type JobMembers = (scope: Scope, id: string, group: Group) => Promise<Member[]>;

/** The groups the castings on a reading name, by key. A name of no letter or digit at all names no group. */
export function groupsOn(record: CastRecord, characters: readonly Character[]): Map<string, Group> {
  const out = new Map<string, Group>();
  for (const member of castOn(record, characters)) {
    if (member.as !== "supporting" || member.group === null) continue;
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
export async function castHere(store: Store, user: string, chat: string, turn: string | null, job: string | null = null): Promise<{ record: CastRecord; characters: Character[]; chats: string[] } | null> {
  const u = store.user(user);
  if ((await u.chat(chat)) === null || (turn !== null && (await u.turn(turn))?.chat !== chat)) return null;
  const chats = await chatLine(u, chat);
  return { record: await CastRecord.read(store, user, await castAt(u, chat, turn), job), characters: await charactersOf(store.db, user, chats), chats };
}

/** The group `words` name at a reading (its name or its key, `ensemble:` before either or not); null where no casting there names it. */
export async function groupAt(store: Store, user: string, chat: string, turn: string | null, words: string, job: string | null = null): Promise<Group | null> {
  const here = await castHere(store, user, chat, turn, job);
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
export async function isUserCharacter(
  store: Store,
  user: string,
  chat: string,
  character: Pick<Character, "id" | "name" | "person">,
  turn: string | null = null,
  preReadCtx?: ReadContext | null,
): Promise<boolean> {
  if ((await bindingsOf(store.db, user, character.id)).some((b) => b.kind === "persona")) return true;
  const u = store.user(user);
  const chatRow = await u.chat(chat);
  if (chatRow === null) return false;
  if (preReadCtx === undefined && chatRow.revision !== null) {
    const doc = await store.loadWorld(chatRow.revision);
    if (doc !== undefined && (character.person === doc.pov || character.id === doc.pov)) return true;
  }
  const atTurn = turn !== null && (await u.turn(turn)) !== null ? turn : null;
  const ctx = preReadCtx !== undefined ? preReadCtx : await worldAt(store, user, atTurn, null, chat);
  if (ctx === null) return false;
  if (character.person === ctx.world.pov || character.id === ctx.world.pov) return true;
  const person = personOfCharacter(ctx, character);
  return person !== null && "id" in person && person.id === ctx.world.pov;
}

interface Played {
  id: string;
  name: string;
  user?: true;
  playedBy?: SessionOf;
  membershipRev?: string;
}

/** A bare character address follows its current player. An explicit definition never switches roles. */
export async function playedAt(store: Store, scope: { user: string; chat?: string; turn?: string }, plays: string, definition?: string): Promise<Played | undefined> {
  const { user, chat, turn } = scope;
  const said = plays.trim().replace(/^@(?=(character|ensemble):)/i, "");
  if (chat === undefined || !said) return undefined;
  const here = await castHere(store, user, chat, turn ?? null);
  if (here === null) return undefined;
  const { record, characters, chats } = here;
  const groups = groupsOn(record, characters);
  const resolved = async (id: string, name: string, members: Character[], playedBy?: SessionOf): Promise<Played> => {
    const membership: { id: string; own: boolean }[] = [];
    for (const c of members) membership.push({ id: c.id, own: await isUserCharacter(store, user, chat, c, turn ?? null) });
    const protectedPlayer = membership.some((m) => m.own);
    return {
      id, name,
      ...(protectedPlayer ? { user: true } : {}),
      ...(playedBy === undefined ? {} : {
        playedBy,
        membershipRev: createHash("sha256").update(JSON.stringify([user, chat, turn ?? null, playedBy.key, membership])).digest("hex"),
      }),
    };
  };
  const group = (found: Group) => resolved(found.key, found.name, found.members.map((m) => m.character), { definition: "ensemble", key: `ensemble:${found.key}` });
  const explicitGroup = said.toLowerCase().startsWith(ENSEMBLE_PREFIX);
  const personal = /^character:/i.test(said);
  if (personal && definition !== undefined && definition !== "character") return undefined;
  if (explicitGroup || definition === ENSEMBLE_DEFINITION) {
    if (definition !== undefined && definition !== ENSEMBLE_DEFINITION) return undefined;
    const named = groups.get(groupKey(unprefixed(said)));
    if (named !== undefined) return await group(named);
    if (explicitGroup || personal) return undefined;
  }
  const character = await findCharacter(store.db, user, chats, personal ? said.slice("character:".length) : said);
  if (character === null) {
    const named = definition === undefined && !personal ? groups.get(groupKey(said)) : undefined;
    return named === undefined ? undefined : await group(named);
  }
  const casting = castingInForce(record, character);
  const session = sessionOf(character, casting);
  if (session?.definition === "ensemble") {
    if (definition !== undefined && definition !== ENSEMBLE_DEFINITION) return undefined;
    const found = groups.get(session.key.slice(ENSEMBLE_PREFIX.length));
    return found === undefined ? undefined : await group(found);
  }
  if (definition === ENSEMBLE_DEFINITION || (session === null && casting !== null)) return undefined;
  if (session === null && (personal || definition === "character")) {
    // A bound persona can have an understudy before its first casting. The lane checks the owner's setting.
    return (await isUserCharacter(store, user, chat, character, turn ?? null)) ? { id: character.id, name: character.name, user: true } : undefined;
  }
  // A custom definition may look up a character without acquiring the character definition's authority.
  const player = definition === undefined || definition === "character" ? session : null;
  return await resolved(character.id, character.name, [character], player ?? undefined);
}

/** A personal address from an earlier casting cannot read for the new player. */
export async function obsoletePersonal(store: Store, scope: Scope, agent: { plays?: string; definition?: string; job?: string }): Promise<boolean> {
  if (agent.definition !== "character" || agent.plays === undefined) return false;
  const { user, chat } = scope;
  const character = await findCharacter(store.db, user, await chatLine(store.user(user), chat), agent.plays);
  if (!character) return true;
  const personal = async (turn: string | null) => {
    const here = await castHere(store, user, chat, turn);
    if (!here) return false;
    const casting = castingInForce(here.record, character);
    return casting === null ? await isUserCharacter(store, user, chat, character, turn) : sessionOf(character, casting)?.definition === "character";
  };
  return !(await personal(scope.turn ?? null)) || (agent.job !== undefined && scope.turn !== undefined && !(await personal(null)));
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
export async function nearAt(store: Store, scope: { user: string; chat?: string; turn?: string }, definition: string, said: string, near: NearSettings, excludeUser = false): Promise<string[]> {
  if (scope.chat === undefined || said.trim() === "") return [];
  const { chat } = scope;
  if (definition === ENSEMBLE_DEFINITION) {
    const here = await castHere(store, scope.user, chat, scope.turn ?? null);
    const names = here === null ? [] : [...groupsOn(here.record, here.characters).values()].flatMap((g) => [g.name, g.key]);
    return nearIds(unprefixed(said), [...new Set(names)], near);
  }
  const all = await charactersOf(store.db, scope.user, await chatLine(store.user(scope.user), chat));
  const chars: Character[] = [];
  for (const c of all) {
    if (!excludeUser || !(await isUserCharacter(store, scope.user, chat, c, scope.turn ?? null))) chars.push(c);
  }
  return nearIds(said, [...new Set(chars.map((c) => c.name))], near);
}

/** A text's words, lower case, each between spaces, so a name is found as whole words. */
const wordsOf = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * The members `said` names, by name or id as whole words, in the cast's order: the longest name first, taking every stretch of the
 * words it fills, so a member whose name is part of another's ("Corran" in "Ash Corran") is named only where it stands alone. Code
 * matches names; it never reads what a text means.
 */
export function membersNamed<T extends Pick<Member, "character">>(members: readonly T[], said: readonly string[]): T[] {
  let words = wordsOf(said.join(" "));
  const found = new Set<T>();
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
export function membersOfBrief<T extends Pick<Member, "character">>(group: { members: readonly T[] }, brief: string, line: ((names: string) => string | null) | null): T[] {
  const shaped = line?.(NAMES_MARK) ?? null;
  const at = shaped === null ? -1 : shaped.indexOf(NAMES_MARK);
  if (shaped !== null && at >= 0) {
    const before = shaped.slice(0, at);
    const after = shaped.slice(at + NAMES_MARK.length);
    if (brief.length >= before.length + after.length && brief.startsWith(before) && brief.endsWith(after)) return membersNamed(group.members, [brief.slice(before.length, brief.length - after.length)]);
  }
  return membersNamed(group.members, [brief]);
}
