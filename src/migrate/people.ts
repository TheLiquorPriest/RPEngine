// The cast's character a person of today's build is (STANDALONE-PLAN §7.1, §15.2). Today's build names
// a person by its entity's id; the cast keeps characters by name, per chat, a branch knowing those of
// the chat it was made from (`chatLine`), and finds the world's person a character is by that name
// (`src/cast/secrets.ts`). So one person is one character, found again by every run through the
// migration's table of who became whom (`migration_person`) before any name, and named as the world
// names the person at the head of the chat the character is in: a run after a rename renames it. Where
// the world gives that name to another person too, or another character of the chat's line holds it,
// the character is named by the entity's id, which the cast matches to the world's person as it
// matches a name.

import type { PgQueryable } from "../app";
import { personNamed } from "../cast";
import type { ReadContext } from "../engine/registry";
import type { Store, TurnRow, UserStore } from "../store";
import { addCharacterPg, chatLinePg, findCharacterPg, renameCharacterPg, setPersonPg, worldAtPg } from "./content-pg";
import { isPerson, keepPerson, personOf } from "./tables";

export interface Person {
  /** The cast's character. */
  id: string;
  name: string;
}

export class People {
  /** Each person met in this run, by chat and entity. */
  private readonly met = new Map<string, Person>();
  /** The world at each chat's head, read once. */
  private readonly heads = new Map<string, ReadContext | null>();

  constructor(
    private readonly db: PgQueryable,
    private readonly store: Store,
    private readonly s: UserStore,
    private readonly now: number,
  ) {}

  /** The world as a chat's head plays it; null where its world is not known. A state the store cannot fold is RPE's own fault, which stops the run. */
  private async head(chat: string): Promise<ReadContext | null> {
    if (!this.heads.has(chat)) {
      const state = (await this.s.headState(chat)).state.world;
      const doc = this.store.env.worlds(state.revision);
      this.heads.set(chat, doc === undefined ? null : this.store.env.registry.context(doc, state));
    }
    return this.heads.get(chat) ?? null;
  }

  /** The name a world gives a person; null where it gives none, or gives it to another person as well. */
  private static nameIn(ctx: ReadContext | null, entity: string): string | null {
    const name = ctx?.state.entities[entity]?.name;
    if (ctx === null || typeof name !== "string" || name.trim() === "") return null;
    const found = personNamed(ctx, name);
    return "many" in found || ("id" in found && found.id !== entity) ? null : name.trim();
  }

  /** The name the world gives a person in `chat`: at the chat's head, else at the turn it is met at; null where it gives none, or gives it to another person as well. */
  private async said(chat: string, turn: TurnRow, entity: string): Promise<string | null> {
    return People.nameIn(await this.head(chat), entity) ?? People.nameIn(await worldAtPg(this.store, this.s.id, turn.id), entity);
  }

  /** The character `entity` is in the chat of `turn`, made in that chat the first time any run meets it on the chat's line. Inside the caller's write. */
  async of(turn: TurnRow, entity: string): Promise<Person> {
    const key = `${turn.chat}\u0000${entity}`;
    const known = this.met.get(key);
    if (known !== undefined) return known;
    const line = await chatLinePg(this.s, turn.chat);
    let person: Person | null = null;
    // The character a run made of this person on the chat's line, nearest first: named as the world names the person now.
    for (const chat of line) {
      const id = await personOf(this.db, this.s.id, chat, entity);
      const found = id === null ? null : await findCharacterPg(this.db, this.s.id, line, id);
      if (found === null || found.id !== id) continue;
      const said = await this.said(chat, turn, entity);
      const holder = said === null ? null : await findCharacterPg(this.db, this.s.id, line, said);
      // A character of a chat played on RPE is RPE's now, and keeps its name.
      const name = (await this.s.isPlayed(chat)) ? found.name : said !== null && (holder === null || holder.id === id) ? said : entity;
      if (name !== found.name) await renameCharacterPg(this.db, this.s.id, id, name);
      if (found.person !== entity) await setPersonPg(this.db, this.s.id, id, entity);
      person = { id, name };
      break;
    }
    if (person === null) {
      const said = await this.said(turn.chat, turn, entity);
      const holder = said === null ? null : await findCharacterPg(this.db, this.s.id, line, said);
      // A character of that name no run made of a person (one a run of an earlier build made, or the player's): the same person, as the cast ties a character to the world's person by name.
      const adopt = holder !== null && holder.id !== said && !(await isPerson(this.db, this.s.id, holder.id));
      const made = adopt ? holder : await addCharacterPg(this.db, this.s.id, turn.chat, said !== null && holder === null ? said : entity, this.now, entity);
      // The reference to the world's person a run kept for the character: the game side and every holding find the person by it, whatever the names.
      if (made.person !== entity) await setPersonPg(this.db, this.s.id, made.id, entity);
      await keepPerson(this.db, this.s.id, made.chat, entity, made.id);
      person = { id: made.id, name: made.name };
    }
    this.met.set(key, person);
    return person;
  }
}
