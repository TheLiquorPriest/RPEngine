// What a user does on the GM page, as functions (plan §14): the GM reads (`gmReads`: the GM view of the chat, a person's day, whose
// routines the chat changed), and his own edit, its Undo, a time control and a change to what the chat plays by. The GM routes and the
// Assistant's `gm_desk` tools both call these, so the one read and the one write are never done twice. Reads are everything as it
// stands, secrets included: the page keeps them behind its spoiler gate, and a tool behind the thread's.

import { type JsonValue, isRecord } from "../shared/json";
import type { Store } from "../store";
import { type GmReadDeps, gmReads } from "./gm-read";
import type { OwnChange, OwnService } from "./own";
import { type PlayService, unitOf } from "./service";

/** The changes an Undo of one edit takes: one of each unit the edit recorded, the last first (the store undoes a change with the rest of its unit). Empty for an edit that is not there. */
function unitsOf(store: Store, user: string, chat: string, edit: string): number[] {
  const units = new Map<string, number>();
  for (const c of store.user(user).ownerChanges(chat)) if (isRecord(c.cite) && c.cite.tap === edit && !units.has(unitOf(c))) units.set(unitOf(c), c.id);
  return [...units.values()].reverse();
}

/** What an edit of his came to, with the changes its Undo takes. */
export interface Desked {
  applied: boolean;
  undo: string | null;
  words: string;
  reports: string[];
  /** One change of each unit the edit recorded, for the store's undo; empty where nothing was recorded. */
  units: number[];
}

export function gmDesk(deps: GmReadDeps, play: PlayService, own: OwnService) {
  const { store } = deps;
  const desked = (user: string, chat: string, done: { applied: boolean; undo: string | null; words: string; reports?: string[] }): Desked => ({
    applied: done.applied,
    undo: done.undo,
    words: done.words,
    reports: done.reports ?? [],
    units: done.undo === null ? [] : unitsOf(store, user, chat, done.undo),
  });
  return {
    ...gmReads(deps),

    /** The GM page's operations in order, all or none, as one edit of his with its Undo: a refusal is answered in words with nothing changed. */
    async edit(user: string, chat: string, ops: JsonValue[], tell?: boolean): Promise<Desked> {
      return desked(user, chat, await play.tap(user, chat, { kind: "ops", ops, ...(tell === undefined ? {} : { tell }) }));
    },

    /** The Undo of an edit of his by its own id, at once. */
    async undo(user: string, chat: string, edit: string) {
      return await play.undoEdit(user, chat, edit);
    },

    /** One of the clock's time controls at its scope and value, as an edit of his. */
    async time(user: string, chat: string, ask: { control: string; scope: JsonValue; to: JsonValue }): Promise<Desked> {
      return desked(user, chat, await play.time(user, chat, ask));
    },

    /** What the chat plays by on its own now. */
    values(user: string, chat: string) {
      return own.values(user, chat);
    },

    /** One change to what the chat plays by on its own, from now on, as an edit of his. */
    async marker(user: string, chat: string, change: OwnChange): Promise<Desked> {
      return desked(user, chat, await own.change(user, chat, change));
    },
  };
}

/** The GM page's work as functions, for a route or a tool to call. */
export type GmDesk = ReturnType<typeof gmDesk>;
