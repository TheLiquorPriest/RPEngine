// What a user does on the GM page, as functions (plan §14): the GM reads (`gmReads`: the GM view of the chat, a person's day, whose
// routines the chat changed), and his own edit, its Undo, a time control and a change to what the chat plays by. The GM routes and the
// Assistant's `gm_desk` tools both call these, so the one read and the one write are never done twice. Reads are everything as it
// stands, secrets included.

import type { JsonValue } from "../shared/json";
import type { DeskWrite } from "../turn/desk-effects";
import { type GmReadDeps, gmReads } from "./gm-read";
import type { OwnChange, OwnService } from "./own";
import type { PlayService } from "./service";

/** What an edit of his came to, with the changes its Undo takes. */
export interface Desked {
  applied: boolean;
  undo: string | null;
  words: string;
  reports: string[];
  /** The committed members of the edit, empty where nothing was recorded. */
  units: number[];
}

export function gmDesk(deps: GmReadDeps, play: PlayService, own: OwnService) {
  const desked = (desk: DeskWrite, done: { applied: boolean; undo: string | null; words: string; reports?: string[] }): Desked => ({
    applied: done.applied,
    undo: done.undo,
    words: done.words,
    reports: done.reports ?? [],
    units: desk.ids,
  });
  return {
    ...gmReads(deps),

    /** The GM page's operations in order, all or none, as one edit of his with its Undo: a refusal is answered in words with nothing changed. */
    async edit(desk: DeskWrite, user: string, chat: string, ops: JsonValue[], tell?: boolean, routineOnly = false): Promise<Desked> {
      return desked(desk, await play.tap(user, chat, { kind: "ops", ops, routineOnly, ...(tell === undefined ? {} : { tell }) }, null, desk));
    },

    /** The Undo of an edit of his by its own id, at once. */
    async undo(desk: DeskWrite, user: string, chat: string, edit: string) {
      return await play.undoEdit(user, chat, edit, desk);
    },

    /** One of the clock's time controls at its scope and value, as an edit of his. */
    async time(desk: DeskWrite, user: string, chat: string, ask: { control: string; scope: JsonValue; to: JsonValue }): Promise<Desked> {
      return desked(desk, await play.time(user, chat, ask, null, desk));
    },

    /** What the chat plays by on its own now. */
    values(user: string, chat: string) {
      return own.values(user, chat);
    },

    /** One change to what the chat plays by on its own, from now on, as an edit of his. */
    async marker(desk: DeskWrite, user: string, chat: string, change: OwnChange): Promise<Desked> {
      return desked(desk, await play.deskMarker(desk, user, chat, change));
    },
  };
}

/** The GM page's work as functions, for a route or a tool to call. */
export type GmDesk = ReturnType<typeof gmDesk>;
