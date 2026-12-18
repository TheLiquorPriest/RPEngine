// Server-side session & agent naming for a chat (`4.01-tasks.md` §4.60 (b)-(c), §5.2, §5.3):
// resolves every standing session, piece of work, and speech target to the played person's name
// (with their Cast sheet id, or `"Your character's understudy"` for the user's own character),
// an ensemble's group name, or its lane's canonical name through `4.62`'s moves helper.

import { groupAt, isUserCharacter } from "../cast/ensemble";
import { bindingsOf, charactersOf, chatLine, findCharacter, type Character } from "../cast/record";
import { worldAt } from "../cast/secrets";
import type { ReadContext } from "../engine/registry";
import { canonicalDefinitionName, laneDisplayName, standingRoleOf, type StandingRole, UNDERSTUDY_NAME } from "../shared/session-name";
import type { Store } from "../store";

/** Human-readable name and sheet link metadata for a session or agent in a chat. */
export interface ResolvedSessionName {
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
  role: StandingRole;
}

/** Preloaded character/POV lookup for a single chat so batch naming reads SQLite once. */
export class ChatSessionNamer {
  readonly #byId = new Map<string, Character>();
  readonly #byNameLower = new Map<string, Character>();
  readonly #understudyIds = new Set<string>();
  readonly #chats: string[];

  /** Constructs a `ChatSessionNamer` loading chat metadata asynchronously from PostgreSQL. */
  static async createOffThread(store: Store, user: string, chat: string): Promise<ChatSessionNamer> {
    const u = store.user(user);
    const chatRow = await u.chat(chat);
    const namer = new ChatSessionNamer(store, user, chat, chatRow);
    return namer;
  }

  constructor(
    private readonly store: Store,
    private readonly user: string,
    private readonly chat: string,
    chatRow?: Awaited<ReturnType<ReturnType<Store["user"]>["chat"]>>,
  ) {
    const u = store.user(user);
    this.#chats = chatLine(u, chat);
    const chars = charactersOf(store.db, user, this.#chats);
    const doc = chatRow !== undefined && chatRow !== null && chatRow.revision !== null ? store.env.worlds(chatRow.revision) : undefined;
    let ctx: ReadContext | null | undefined;
    for (const c of chars) {
      this.#byId.set(c.id, c);
      this.#byNameLower.set(c.name.trim().toLowerCase(), c);
      if (bindingsOf(store.db, user, c.id).some((b) => b.kind === "persona")) {
        this.#understudyIds.add(c.id);
        continue;
      }
      if (chatRow === undefined || chatRow === null) continue;
      if (doc !== undefined && (c.person === doc.pov || c.id === doc.pov)) {
        this.#understudyIds.add(c.id);
        continue;
      }
      if (ctx === undefined) ctx = worldAt(store, user, null, null, chat);
      if (isUserCharacter(store, user, chat, c, null, ctx)) this.#understudyIds.add(c.id);
    }
  }

  /** Finds a character by id, name, or `character:<id>` key in this chat's line. */
  findPerson(raw: string): Character | null {
    const clean = raw.trim().replace(/^@/, "");
    if (clean === "") return null;
    const id = clean.startsWith("character:") ? clean.slice("character:".length) : clean;
    const direct = this.#byId.get(id) ?? this.#byNameLower.get(id.toLowerCase());
    if (direct !== undefined) return direct;
    return findCharacter(this.store.db, this.user, this.#chats, id);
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
        const group = groupAt(this.store, this.user, this.chat, null, groupId);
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
