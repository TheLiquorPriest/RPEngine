// What RPE writes to Lumiverse, and nothing else (STANDALONE-PLAN §4.2, the write table l.260-273): a lore entry written, made or removed with a
// revision check (an approved proposal, Build's own actions); the projection book, made for one chat, attached to that chat alone by the one key
// `chat_world_book_ids` of its metadata with every other key as it was, rewritten, detached and removed; a line of his appended to a chat as his
// message, text only; and a generation started. Beyond the plan's table, and only where he switched `lumiverse.reply.removeEmpty` on (off as
// shipped, `mount.ts` asks it): the empty reply a turn of RPE's left when it failed or was stopped before a word of its reply went out, taken
// away as Lumiverse takes its own away (plan §10.10). And only where he set `history.hide.by` (off as shipped; `hide.ts`, plan 3.2.1
// item 11): old messages of a chat hidden in Lumiverse by its `bulk-hide` route, in paced batches, never the chat's history anchor or
// anything after it, and those RPE hid shown again on his word. And a revision of a past turn he asked for (plan 3.2.2 build 4 §2.1.10):
// its reply added as a new swipe of the reply it revises, which Lumiverse shows; never an edit of a message or of a swipe that stands.
// Each is Lumiverse's own HTTP route asked as the signed-in user, so Lumiverse's own checks and its events (`MESSAGE_SENT`,
// `MESSAGE_DELETED`, `MESSAGE_EDITED`, `MESSAGE_SWIPED`, the generation's) go with it. Nothing is written into a message's or a chat's
// metadata but that one key, and of a message's `extra` its `hidden` mark alone.
//
// The shapes the lore matches (`LoreBookWrites`, `ProjectionBooks`, `src/lore/`) are matched here: the adapter does not import lore.

import { isRecord, type JsonObject } from "../../shared/json";
import { ENGINE_BOOK_MARK } from "./books";
import { chatBooksNow, removeBook, setChatBooks, type BookRemoved } from "./book-removal";
import type { LumiverseReads } from "./reads";
import { entryFrom, messageFrom, type LvEntry, type LvMessage } from "./rows";
import { LumiverseError, type LumiverseSession } from "./session";

/**
 * The fields of an entry RPE writes: its text, its title (Lumiverse's `comment`) and its keys; and, where given, whether it is
 * off and its `extensions` (Lumiverse's `UpdateWorldBookEntryInput`: `extensions` replaces the entry's, and Lumiverse puts its
 * own managed keys back).
 */
export interface EntryFields {
  content: string;
  comment: string;
  keys: string[];
  disabled?: boolean;
  extensions?: JsonObject;
}

/** An entry write: what was written, or why not (the entry as it now stands; null where it is gone). */
export type EntryWritten = { written: LvEntry } | { refused: LvEntry | null };

export interface WriteDeps {
  session: LumiverseSession;
  reads: LumiverseReads;
  /** The user RPE belongs to: the only one it writes for. */
  user: string;
}

/** How a generation RPE starts is asked for: Lumiverse's own types. */
export type StartType = "normal" | "regenerate" | "continue";

export interface Writes {
  /** The entry's fields set, refused where the entry is no longer at `revision`. */
  update(user: string, entry: string, fields: EntryFields, revision: number): Promise<EntryWritten>;
  /** An entry added to one of the user's books. */
  create(user: string, book: string, fields: EntryFields): Promise<LvEntry>;
  /** An entry removed, refused where it is no longer at `revision`. */
  remove(user: string, entry: string, revision: number): Promise<{ removed: true } | { refused: LvEntry | null }>;
  /** A book made for the chat and attached to that chat alone; its id. */
  createProjection(user: string, chat: string, name: string): Promise<string>;
  /** The projection book's entries set to exactly these, in this order. */
  replaceProjection(user: string, book: string, entries: readonly EntryFields[]): Promise<void>;
  /** The projection book detached from every chat that has it, and deleted. */
  removeProjection(user: string, book: string): Promise<void>;
  /** A book of his removed and taken out of every chat that has it, through Lumiverse's own routes as him, with nothing else of any chat changed; what it changed. */
  removeBook(user: string, book: string): Promise<BookRemoved>;
  /** A line of his appended to the chat as his message, text only; the message as Lumiverse stored it. */
  appendMessage(user: string, chat: string, text: string): Promise<LvMessage>;
  /** A generation started in the chat; Lumiverse's id of it. Its reply comes on the connection the chat uses, tagged as any other. */
  startGeneration(user: string, chat: string, how: { type?: StartType; message?: string | null; speaker?: string | null; connection?: string | null }): Promise<string>;
  /**
   * The reply a turn's generation staged in the chat, taken away where it still holds no text: the whole message (`swipe` null, a message
   * of one swipe), or that swipe of a message that has others. Lumiverse takes it away itself when a generation fails or is stopped before
   * its first word, but keeps it once thinking went out (`services/generate.service.ts:3608-3615`; a swipe's, `:3590-3606`, and its page's
   * `ws/useWebSocket.ts:258-266`), and RPE's progress lines are thinking. Asked only where `lumiverse.reply.removeEmpty` is on
   * (`Lumiverse.removeEmptyReply`). False where nothing was taken away (it holds text now, it is his, or it is gone).
   */
  dropEmptyReply(user: string, chat: string, message: string, swipe: number | null): Promise<boolean>;
  /**
   * A revision's reply (plan 3.2.2 build 4 §2.1.10) added to a reply of the chat as a new swipe, which Lumiverse shows: its own route,
   * `POST /api/v1/chats/:chat/messages/:id/swipe {content}` (`routes/chats.routes.ts:1141-1171`, `addSwipe`, `services/chats.service.ts:3303`),
   * which runs its content processors on the text, dates the swipe now and selects it; the message's other swipes stand as they were.
   * The message as Lumiverse stored it, its shown swipe the new one. Throws, with Lumiverse's answer whole, where the message is not a
   * reply of this chat or Lumiverse refuses it.
   */
  addSwipe(user: string, chat: string, message: string, text: string): Promise<LvMessage>;
}

const enc = encodeURIComponent;

interface Answer {
  status: number;
  body: unknown;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function said(body: unknown): string {
  return isRecord(body) && typeof body.error === "string" ? `: ${body.error}` : "";
}

export function createWrites(deps: WriteDeps): Writes {
  const { session } = deps;

  async function send(method: string, path: string, body?: unknown): Promise<Answer> {
    const res = await session.request(method, path, body);
    return { status: res.status, body: parse(await res.text()) };
  }

  const refuse = (method: string, path: string, a: Answer): LumiverseError => new LumiverseError("protocol", `Lumiverse answered ${a.status} to ${method} ${path}${said(a.body)}.`, a.status);

  /** Lumiverse's answer, which must be one of `ok`. */
  async function expect(method: string, path: string, body: unknown, ok: readonly number[]): Promise<Answer> {
    const a = await send(method, path, body);
    if (!ok.includes(a.status)) throw refuse(method, path, a);
    return a;
  }

  const own = (user: string): void => {
    if (user !== deps.user) throw new Error("RPE writes to Lumiverse for the user it belongs to alone.");
  };

  /** Every entry of a book as Lumiverse holds it now, read through the session: a write is checked against this, never against what was held. */
  async function entriesNow(book: string): Promise<LvEntry[]> {
    const out: LvEntry[] = [];
    for (let offset = 0; ; offset += 1000) {
      const a = await send("GET", `/api/v1/world-books/${enc(book)}/entries?limit=1000&offset=${offset}`);
      if (a.status === 404) return out;
      if (a.status !== 200 || !isRecord(a.body) || !Array.isArray(a.body.data) || typeof a.body.total !== "number") throw refuse("GET", `/api/v1/world-books/${book}/entries`, a);
      out.push(...a.body.data.filter(isRecord).map((r) => entryFrom(r)));
      if (a.body.data.length === 0 || offset + 1000 >= a.body.total) return out;
    }
  }

  /** The entry's fields as the routes take them (`key` is Lumiverse's name for the keys). */
  const fieldsOf = (f: EntryFields): Record<string, unknown> => ({
    content: f.content,
    comment: f.comment,
    key: f.keys,
    ...(f.disabled === undefined ? {} : { disabled: f.disabled }),
    ...(f.extensions === undefined ? {} : { extensions: f.extensions }),
  });

  async function bookOf(entry: string): Promise<string | null> {
    return (await deps.reads.entry(entry))?.book ?? null;
  }

  /** The chat's one key set, by Lumiverse's atomic merge (`PATCH /chats/:id/metadata`): every other key of the metadata is left as it is. */
  const attach = (chat: string, ids: readonly string[]): Promise<void> => setChatBooks(session, chat, ids);

  return {
    async update(user, entry, fields, revision) {
      own(user);
      const book = await bookOf(entry);
      if (book === null) return { refused: null };
      const path = `/api/v1/world-books/${enc(book)}/entries/${enc(entry)}`;
      const a = await send("PUT", path, { ...fieldsOf(fields), expected_revision: revision });
      if (a.status === 200 && isRecord(a.body)) return { written: entryFrom(a.body) };
      if (a.status === 404) return { refused: null };
      // The entry changed since the revision: Lumiverse says how it stands (`conflicts[0].current`, null where it is gone).
      if (a.status === 409 && isRecord(a.body) && Array.isArray(a.body.conflicts)) {
        const current = a.body.conflicts.find(isRecord)?.current;
        return { refused: isRecord(current) ? entryFrom(current) : null };
      }
      throw refuse("PUT", path, a);
    },
    async create(user, book, fields) {
      own(user);
      const a = await expect("POST", `/api/v1/world-books/${enc(book)}/entries`, fieldsOf(fields), [201]);
      if (!isRecord(a.body)) throw new LumiverseError("protocol", "Lumiverse answered an entry's creation with something RPE does not read.");
      return entryFrom(a.body);
    },
    async remove(user, entry, revision) {
      own(user);
      const book = await bookOf(entry);
      if (book === null) return { refused: null };
      const now = (await entriesNow(book)).find((e) => e.id === entry) ?? null;
      if (now === null) return { refused: null };
      if (now.revision !== revision) return { refused: now };
      const path = `/api/v1/world-books/${enc(book)}/entries/${enc(entry)}`;
      const a = await send("DELETE", path);
      if (a.status === 404) return { refused: null };
      if (a.status !== 200) throw refuse("DELETE", path, a);
      return { removed: true };
    },
    async createProjection(user, chat, name) {
      own(user);
      const made = await expect("POST", "/api/v1/world-books", { name, description: "", metadata: { [ENGINE_BOOK_MARK]: true } }, [201]);
      const id = isRecord(made.body) && typeof made.body.id === "string" ? made.body.id : null;
      if (id === null) throw new LumiverseError("protocol", "Lumiverse answered a book's creation with no id.");
      const had = await chatBooksNow(session, chat);
      if (had === null) throw new LumiverseError("protocol", `The chat ${chat} is not one of yours: the book made for it was not attached.`, 404);
      await attach(chat, [...had.filter((b) => b !== id), id]);
      return id;
    },
    async replaceProjection(user, book, entries) {
      own(user);
      const had = await entriesNow(book);
      for (const [i, fields] of entries.entries()) {
        const held = had[i];
        // `order_value` keeps the order the entries were given in.
        if (held === undefined) await expect("POST", `/api/v1/world-books/${enc(book)}/entries`, { ...fieldsOf(fields), order_value: i }, [201]);
        else if (held.content !== fields.content || held.comment !== fields.comment || held.keys.join("\u0000") !== fields.keys.join("\u0000") || held.order !== i) await expect("PUT", `/api/v1/world-books/${enc(book)}/entries/${enc(held.id)}`, { ...fieldsOf(fields), order_value: i }, [200]);
      }
      for (const extra of had.slice(entries.length)) await expect("DELETE", `/api/v1/world-books/${enc(book)}/entries/${enc(extra.id)}`, undefined, [200, 404]);
    },
    async removeProjection(user, book) {
      own(user);
      await removeBook(deps, book);
    },
    async removeBook(user, book) {
      own(user);
      return await removeBook(deps, book);
    },
    async appendMessage(user, chat, text) {
      own(user);
      const persona = await deps.reads.defaultPersona();
      const a = await expect("POST", `/api/v1/chats/${enc(chat)}/messages`, { name: persona?.name ?? "You", content: text, is_user: true }, [201]);
      if (!isRecord(a.body)) throw new LumiverseError("protocol", "Lumiverse answered a message's creation with something RPE does not read.");
      return messageFrom(a.body);
    },
    async startGeneration(user, chat, how) {
      own(user);
      const body = { chat_id: chat, generation_type: how.type ?? "normal", ...(how.message ? { message_id: how.message } : {}), ...(how.speaker ? { target_character_id: how.speaker } : {}), ...(how.connection ? { connection_id: how.connection } : {}) };
      const a = await expect("POST", "/api/v1/generate", body, [200]);
      const id = isRecord(a.body) && typeof a.body.generationId === "string" ? a.body.generationId : null;
      if (id === null) throw new LumiverseError("protocol", "Lumiverse answered a generation's start with no id.");
      return id;
    },
    async dropEmptyReply(user, chat, message, swipe) {
      own(user);
      const now = (await deps.reads.messagesById(chat, [message]))[0];
      if (now === undefined || now.role === "user") return false;
      if (swipe === null ? now.saves.length !== 1 || now.saves[0]?.text !== "" : now.saves.length < 2 || now.saves[swipe]?.text !== "") return false;
      const path = `/api/v1/chats/${enc(chat)}/messages/${enc(message)}${swipe === null ? "" : `/swipe/${swipe}`}`;
      return (await expect("DELETE", path, undefined, [200, 404])).status === 200;
    },
    async addSwipe(user, chat, message, text) {
      own(user);
      // Lumiverse finds the message by its id alone, whatever chat the path names: it is read in this chat first, and must be a reply.
      const now = (await deps.reads.messagesById(chat, [message]))[0];
      if (now === undefined || now.role === "user") throw new LumiverseError("protocol", `The chat ${chat} holds no reply ${message} to add a swipe to.`, 404);
      const a = await expect("POST", `/api/v1/chats/${enc(chat)}/messages/${enc(message)}/swipe`, { content: text }, [200]);
      if (!isRecord(a.body)) throw new LumiverseError("protocol", "Lumiverse answered a swipe's addition with something RPE does not read.");
      return messageFrom(a.body);
    },
  };
}
