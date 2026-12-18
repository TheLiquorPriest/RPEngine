// The routes the Cast page's sheet adds to the cast's (plan §7, 2.1.7): the settings of a character's sheet, read and set, and the
// notes kept on a character, written from the page. The settings stand outside turns, each a row of the chat it was set in, read as a
// pin is (`sheetSettings`), so a swipe changes none of them; a note is a part of the record tied to turns, his own change of no turn
// placed after the newest reply, as every write of the page is. A change of either is told to the Author in the next briefing (a
// setting by an `edit` entry, a note as itself), and the chat's pages are told to read again. The words of every refusal are lines of
// `.prompts/cast-answers.md`, as the chat has them.

import type { JsonObject } from "rp-harness/contracts";
import { route } from "../app";
import { chatLine, findCharacter, type OffscreenMode, setSheetSetting, sheetSettings, type SheetKey, writeCast } from "./record";
import { chatHeld, type CastRoutesDeps, edited, type Edited, entryShown, formWords, inWords, readingAt, Refused } from "./routes";
import { type CastNoteAsk, type CastNoteWritten, noteBody, noteWrittenReply, type SheetSettingsAsk, type SheetSettingsEdited, sheetSettingsBody, sheetSettingsEditedReply, sheetSettingsReply, type SheetSettingsShown } from "./shapes";

export const CHARACTER_SETTINGS_PATH = "/api/v1/chats/:chat/cast/:character/settings";
export const CHARACTER_NOTES_PATH = "/api/v1/chats/:chat/cast/:character/notes";

/** What the sheet's routes do, as functions: each does what its route does, in the cast's own words of refusal. */
export function sheetOps(deps: CastRoutesDeps) {
  return {
    /** The settings of a character's sheet as the chat sees them: its own, and a source chat's from before the branch. */
    settings: (user: string, chat: string, who: string) =>
      inWords(deps, user, chat, async (): Promise<SheetSettingsShown> => {
        const chats = await chatLine(deps.store.user(user), chat);
        const character = await findCharacter(deps.store.db, user, chats, who);
        if (character === null) throw new Refused(404, "no_character", { who });
        return await sheetSettings(deps.store.db, user, chats, character.id);
      }),
    /** Sets settings of a character's sheet in the chat, or takes them back, as the owner's own change outside turns; the Author is told by an `edit` entry. */
    setSettings: (user: string, chat: string, who: string, body: SheetSettingsAsk) =>
      inWords(deps, user, chat, async (): Promise<SheetSettingsEdited> => {
        let id = "";
        const done = await edited(deps, user, chat, who, "setting a character's sheet from the Cast page", async (e): Promise<Edited> => {
          id = e.character.id;
          const now = await sheetSettings(e.db, user, e.r.chats, id);
          const set: Partial<Record<SheetKey, boolean | OffscreenMode | null>> = {};
          // A value given that differs from the one in force; null takes it back to none (line false, offscreen its casting's dial).
          if (body.line !== undefined && (body.line ?? false) !== now.line) set.line = body.line;
          if (body.offscreen !== undefined && body.offscreen !== now.offscreen) set.offscreen = body.offscreen;
          const keys = Object.keys(set) as SheetKey[];
          if (keys.length === 0) return { changed: false };
          for (const key of keys) await setSheetSetting(e.db, user, chat, id, key, set[key] ?? null, e.now);
          await writeCast(deps.store, e.writer, [{ character: id, part: "edit", item: null, value: { what: "settings", ...(set as JsonObject) } }]);
          return { changed: true };
        });
        return { changed: done.changed, ...(await sheetSettings(deps.store.db, user, await chatLine(deps.store.user(user), chat), id)), notes: done.notes };
      }),
    /** Writes a note on a character, changes one, strikes one or takes its strike back, as the owner's own change placed after the newest reply. */
    note: (user: string, chat: string, who: string, body: CastNoteAsk) =>
      inWords(deps, user, chat, async (): Promise<CastNoteWritten> => {
        await chatHeld(deps.store, user, chat);
        let item: string | null = null;
        const done = await edited(deps, user, chat, who, "writing a note from the Cast page", async (e): Promise<Edited> => {
          const character = e.character.id;
          if (body.id === undefined) {
            if (body.text === undefined || body.text.trim() === "") throw new Refused(400, "page_note_needs_text", { who: e.character.name });
            const [row] = await writeCast(deps.store, e.writer, [{ character, part: "note", item: null, value: { text: body.text, ...(body.about !== undefined && body.about !== null ? { about: body.about } : {}) } }]);
            item = row?.item ?? null;
            return { changed: true };
          }
          const found = e.r.record.items.get(body.id);
          if (found === undefined || found.part !== "note" || found.character !== character) throw new Refused(404, "page_no_entry", { who: e.character.name, id: body.id });
          item = found.id;
          const value: JsonObject = {};
          if (body.text !== undefined && body.text !== found.fields.text) value.text = body.text;
          if (body.about !== undefined && body.about !== (found.fields.about ?? null)) value.about = body.about;
          if (body.drop !== undefined && body.drop !== found.dropped) {
            value.drop = body.drop;
            if (body.drop && body.why !== undefined) value.why = body.why;
          }
          if (Object.keys(value).length === 0) return { changed: false };
          await writeCast(deps.store, e.writer, [{ character, part: "note", item: found.id, value }]);
          return { changed: true };
        });
        const r = await readingAt(deps.store, user, chat, null);
        const entry = item === null ? undefined : r.record.items.get(item);
        return { changed: done.changed, id: item, entry: entry === undefined ? null : entryShown(r, entry), character: done.character, notes: done.notes };
      }),
  };
}

export function sheetRoutes(deps: CastRoutesDeps) {
  const ops = sheetOps(deps);
  const refusal = formWords(deps);
  return [
    route({
      method: "GET",
      path: CHARACTER_SETTINGS_PATH,
      access: "page",
      group: "cast",
      does: "The settings of a character's sheet as the chat sees them, kept outside turns: whether its own words may go out as the reply (`line`), and how it is played off-screen (`offscreen`, null: as its casting's dial says).",
      reply: sheetSettingsReply,
      refusal,
      handle: ({ user, params }) => ops.settings(user, params.chat, params.character),
    }),
    route({
      method: "PUT",
      path: CHARACTER_SETTINGS_PATH,
      access: "page",
      group: "cast",
      does: "Sets settings of a character's sheet in the chat, or takes them back with null, as the owner's own change outside turns: a swipe changes none of them, and a chat branched from this one after keeps them. Told to the Author in the next briefing.",
      body: sheetSettingsBody,
      reply: sheetSettingsEditedReply,
      refusal,
      handle: ({ user, params, body }) => ops.setSettings(user, params.chat, params.character, body),
    }),
    route({
      method: "POST",
      path: CHARACTER_NOTES_PATH,
      access: "page",
      group: "cast",
      does: "Writes a note on a character, changes one, strikes one or takes its strike back, as the owner's own change placed after the newest reply. Told to the Author in the next briefing.",
      body: noteBody,
      reply: noteWrittenReply,
      refusal,
      handle: ({ user, params, body }) => ops.note(user, params.chat, params.character, body),
    }),
  ] as const;
}
