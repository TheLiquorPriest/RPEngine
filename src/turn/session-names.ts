// Server-side session & agent naming for a chat (`4.01-tasks.md` §4.60 (b)-(c), §5.2, §5.3):
// resolves every standing session, piece of work, and speech target to the played person's name
// (with their Cast sheet id, or `"Your character's understudy"` for the user's own character),
// an ensemble's group name, or its lane's canonical name through `4.62`'s moves helper.

import { groupsOn, type Group } from "../cast/ensemble";
import { castAt } from "../cast/path";
import { CastRecord, charactersOf, chatLine, type Character } from "../cast/record";
import { personOfCharacter, worldAt } from "../cast/secrets";
import { pgTextArray } from "../store/pg-sql";
import { canonicalDefinitionName, laneDisplayName, standingRoleOf, type StandingRole, UNDERSTUDY_NAME } from "../shared/session-name";
import type { Store } from "../store";

/** Human-readable name and sheet link metadata for a session or agent in a chat. */
export interface ResolvedSessionName {
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
  role: StandingRole;
}

/** Preloaded character/POV/group lookup for a single chat so batch naming reads PostgreSQL once. */
export class ChatSessionNamer {
  readonly #byId = new Map<string, Character>();
  readonly #byNameLower = new Map<string, Character>();
  readonly #understudyIds = new Set<string>();
  readonly #groups = new Map<string, Group>();

  /** Constructs a `ChatSessionNamer` loading chat metadata asynchronously from PostgreSQL. */
  static async createOffThread(store: Store, user: string, chat: string): Promise<ChatSessionNamer> {
    const u = store.user(user);
    const [chatRow, chats] = await Promise.all([u.chat(chat), chatLine(u, chat)]);
    const namer = new ChatSessionNamer();
    const chars = await charactersOf(store.db, user, chats);
    if (!chars.length) return namer;
    const [bindings, doc, head] = await Promise.all([
      store.db.all<{ character: string }>(`SELECT DISTINCT "character" FROM cast_binding
        WHERE "user" = $1 AND kind = 'persona' AND "character" = ANY(${pgTextArray("$2")})`,
        [user, JSON.stringify(chars.map(c => c.id))]),
      store.loadWorld(chatRow?.revision ?? null),
      chatRow ? store.projections.scene(user, chat, chars.map(c => c.id))
        .then(scene => scene ?? u.headState(chat).then(folded => folded.state)) : undefined,
    ]);
    const ctx = head ? await worldAt(store, user, null, null, chat, head) : null;
    for (const row of bindings) namer.#understudyIds.add(row.character);
    for (const c of chars) {
      namer.#byId.set(c.id, c);
      namer.#byNameLower.set(c.name.trim().toLowerCase(), c);
      const pov = ctx?.world.pov ?? doc?.pov;
      if (pov && (c.person === pov || c.id === pov || doc && (c.person === doc.pov || c.id === doc.pov))) namer.#understudyIds.add(c.id);
      else if (ctx) {
        const person = personOfCharacter(ctx, c);
        if (person && "id" in person && person.id === pov) namer.#understudyIds.add(c.id);
      }
    }
    if (head) {
      try {
        const castRec = await CastRecord.read(store, user, await castAt(u, chat, null, 1), null, head, chars);
        for (const [key, g] of groupsOn(castRec, chars)) {
          namer.#groups.set(key, g);
          namer.#groups.set(g.name.trim().toLowerCase(), g);
        }
      } catch {
        // Ignore unreadable cast when naming sessions.
      }
    }
    return namer;
  }

  private constructor() {}

  /** Finds a character by id, name, or `character:<id>` key in this chat's line. */
  findPerson(raw: string): Character | null {
    const clean = raw.trim().replace(/^@/, "");
    if (clean === "") return null;
    const id = clean.startsWith("character:") ? clean.slice("character:".length) : clean;
    return this.#byId.get(id) ?? this.#byNameLower.get(id.toLowerCase()) ?? null;
  }

  /** Whether `characterId` is the user's own character (understudy). */
  isUnderstudy(characterId: string): boolean {
    return this.#understudyIds.has(characterId);
  }

  /** Resolves a standing session, piece, or speech reference to its human display name and optional Cast sheet link. */
  resolve(info: { key?: string | null; definition?: string | null; plays?: string | null }): ResolvedSessionName {
    const rawKey = (info.key ?? "").trim().replace(/^@/, "");
    const def = canonicalDefinitionName(info.definition ?? rawKey);
    const role = standingRoleOf({ key: rawKey, definition: def });

    if (rawKey.startsWith("character:") || def === "character") {
      const target = info.plays?.trim() || (rawKey.startsWith("character:") ? rawKey.slice("character:".length) : "");
      if (target !== "") {
        const person = this.findPerson(target);
        if (person !== null) {
          const understudy = this.isUnderstudy(person.id);
          return {
            displayName: understudy ? UNDERSTUDY_NAME : person.name,
            characterId: person.id,
            ...(understudy ? { isUnderstudy: true } : {}),
            role: "person",
          };
        }
        return { displayName: target, characterId: target, role: "person" };
      }
    }

    if (rawKey.startsWith("ensemble:") || def === "ensemble") {
      const groupId = info.plays?.trim() || (rawKey.startsWith("ensemble:") ? rawKey.slice("ensemble:".length) : "");
      if (groupId !== "") {
        const group = this.#groups.get(groupId.trim().toLowerCase()) ?? this.#groups.get(groupId);
        return { displayName: group?.name ?? groupId, role: "person" };
      }
    }

    // If rawKey itself matches a known character (e.g. from a speech target or name), resolve it as that person.
    if (rawKey !== "" && (info.definition === undefined || info.definition === null || info.definition === "")) {
      const person = this.findPerson(rawKey);
      if (person !== null) {
        const understudy = this.isUnderstudy(person.id);
        return {
          displayName: understudy ? UNDERSTUDY_NAME : person.name,
          characterId: person.id,
          ...(understudy ? { isUnderstudy: true } : {}),
          role: "person",
        };
      }
    }

    const name = laneDisplayName(def || rawKey || "session");
    return { displayName: name, role };
  }

  /** Resolves a plain reference string (key like `@gm`, `character:c1`, `author-assistant`, or character name) to its display name. */
  resolveRef(ref: string): ResolvedSessionName {
    const clean = ref.trim().replace(/^@/, "");
    if (clean === "owner" || clean === "player" || clean === "user") {
      return { displayName: "You", role: "head" };
    }
    return this.resolve({ key: clean });
  }
}
