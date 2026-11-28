// Build's lore as functions (plan §9, §14; PlanChatUI-B3): his books and their entries, one entry whole, an entry's own LRE fields written on his
// press, the pins read now, the lore index of a world's books, and Save to lore. The Lore routes (`routes.ts`) and the Assistant's `lore_owner`
// tools both call these, so the one work and the one refusal (a `RouteError` in the lore's words) are never made twice. Each write is the
// user's own, with the revision he read the entry at.

import { RouteError } from "../../app";
import type { BookFieldsEdit } from "../../shared/lore";
import { WorldError } from "../../worlds/worlds";
import type { IndexEntries } from "./index-entry";
import { SecrecyError } from "./secrecy";
import { type BuildLore, LoreError } from "./service";

const STATUS = { bad_request: 400, not_found: 404, conflict: 409, unavailable: 503 } as const;

/** Work on his lore, its refusals answered as a route answers them. */
export async function guarded<A>(work: () => Promise<A>): Promise<A> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LoreError || error instanceof SecrecyError) throw new RouteError(STATUS[error.code], error.message);
    // A world the page names that is not there (the lore index reads its draft) is refused in RPE's words, not failed as the server.
    if (error instanceof WorldError) throw new RouteError(STATUS[error.code === "not_found" || error.code === "conflict" ? error.code : "bad_request"], error.message);
    throw error;
  }
}

export function loreOwner(lore: BuildLore, index: IndexEntries) {
  return {
    /** His World Info books a pin may name an entry of, the engine's own left out: those `chat` has first, then by name. */
    books: (user: string, chat: string | null) => guarded(() => lore.books(user, chat)),

    /** One of his books' entries, in the book's order, each with its LRE fields, its secret marks and the revision a write must name. */
    entries: (user: string, book: string) => guarded(() => lore.entries(user, book)),

    /** One entry whole: its text, title and keys beside its view. */
    entry: (user: string, book: string, entry: string) => guarded(() => lore.entryRead(user, book, entry)),

    /** One entry's own LRE fields (its visibility, links and aliases; null takes them off), checked against the revision read; the book's entries as read after. */
    fields: (user: string, ask: { book: string; entry: string; fields: BookFieldsEdit | null; revision: number }) => guarded(() => lore.fields(user, ask.book, ask.entry, ask.fields, ask.revision)),

    /** Every pin of a world's draft (with `world`) or of the revision a chat plays (with `chat`), read now. */
    pins: (user: string, at: { world?: string; chat?: string }) =>
      guarded(async () => {
        if (at.world === undefined && at.chat === undefined) throw new LoreError("bad_request", "name the world or the chat");
        return await lore.pins(user, at.world !== undefined ? { world: at.world } : { chat: at.chat ?? "" });
      }),

    /** The lore index of the books a world reads, as its draft names them. */
    index: (user: string, world: string) => guarded(() => index.view(user, world)),

    /** The chat's latest reply, or an excerpt of its messages, saved as a draft lore entry of the world the chat plays: that world and the entry's id there. */
    save: (user: string, chat: string, text?: string) =>
      guarded(async () => {
        const saved = await lore.save(user, chat, text);
        return { world: saved.worldId, id: saved.id };
      }),
  };
}

/** Build's lore as functions, for a route or a tool to call. */
export type LoreOwner = ReturnType<typeof loreOwner>;
