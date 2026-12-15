// The read-only reader of Lumiverse's database file, on a stand-in file made with Lumiverse's own
// tables: it reads one user's rows and no other's, refuses a file whose tables it does not know (and
// the reads go over HTTP instead), and finds the books a chat reads as Lumiverse finds them.
// Every user, chat and book is invented.

import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { openBookSnapshot } from "../../src/adapter/lumiverse/book-snapshot";
import { readLimits } from "../../src/app/workers/reads";
import { attachedBooks, loreBooks } from "../../src/adapter/lumiverse/books";
import { createDbReader, type DbReader } from "../../src/adapter/lumiverse/db";
import { preferDatabase, SourceOff } from "../../src/adapter/lumiverse/reads";
import { textHash } from "../../src/adapter/lumiverse/wire";
import { StandInDb, type Rows } from "../standin/db";

const json = (value: unknown): string => JSON.stringify(value);

function rows(): Rows {
  const user = (id: string) => ({ id, name: id, email: `${id}@example.invalid`, username: id });
  return {
    user: [user("user-a"), user("user-b")],
    characters: [
      { id: "char-a", name: "Mara", user_id: "user-a", extensions: json({ world_book_ids: ["book-char"] }) },
      { id: "char-c", name: "Odo", user_id: "user-a", extensions: json({ world_book_id: "book-c" }) },
      { id: "char-b", name: "Vell", user_id: "user-b", extensions: json({ world_book_ids: ["book-b"] }) },
    ],
    world_books: ["book-char", "book-c", "book-persona", "book-chat", "book-global"].map((id) => ({ id, name: id, user_id: "user-a" })).concat([{ id: "book-b", name: "book-b", user_id: "user-b" }]),
    chats: [
      { id: "chat-a", character_id: "char-a", user_id: "user-a", metadata: json({ chat_world_book_ids: ["book-chat", "book-char"] }) },
      { id: "chat-g", character_id: "char-a", user_id: "user-a", metadata: json({ group: true, group_lorebook_mode: "all_unmuted", character_ids: ["char-a", "char-c"], muted_character_ids: ["char-a"] }) },
      { id: "chat-b", character_id: "char-b", user_id: "user-b", metadata: "{}" },
    ],
    messages: [
      { id: "ma1", chat_id: "chat-a", index_in_chat: 0, is_user: 1, name: "Me", content: "Hello.", swipes: json(["Hello."]) },
      { id: "ma2", chat_id: "chat-a", index_in_chat: 1, is_user: 0, name: "Mara", content: "Hi.", swipes: json(["Hi."]) },
      { id: "ma3", chat_id: "chat-a", index_in_chat: 2, is_user: 0, name: "Mara", content: "The second reply.", swipe_id: 1, swipes: json(["First.", "Second."]), swipe_dates: json([1700000000, 1700000060]) },
      { id: "ma4", chat_id: "chat-a", index_in_chat: 3, is_user: 0, name: "Mara", content: "Broken.", swipes: "not a list", swipe_dates: "not a list" },
      { id: "mb1", chat_id: "chat-b", index_in_chat: 0, is_user: 1, name: "Them", content: "Not yours.", swipes: json(["Not yours."]) },
    ],
    world_book_entries: [
      { id: "e-a", world_book_id: "book-chat", uid: "1", key: json(["harbor"]), content: "The harbor is old.", comment: "Harbor" },
      { id: "e-b", world_book_id: "book-b", uid: "1", key: json(["vault"]), content: "Not yours either.", comment: "Vault" },
    ],
    personas: [
      { id: "p-a", name: "Me", user_id: "user-a", is_default: 1, attached_world_book_id: "book-persona" },
      { id: "p-b", name: "Them", user_id: "user-b", is_default: 1, attached_world_book_id: "book-b" },
    ],
    presets: [],
    settings: [
      { key: "globalWorldBooks", value: json(["book-global", "book-char"]), user_id: "user-a" },
      { key: "globalWorldBooks", value: json(["book-b"]), user_id: "user-b" },
    ],
    message_breakdowns: [],
  };
}

let open = new DisposableStack();
afterEach(() => {
  open.dispose();
  open = new DisposableStack();
});

function readerFor(user: string): { db: StandInDb; reader: DbReader; logs: string[] } {
  const db = new StandInDb();
  open.defer(() => db.close());
  db.write(rows());
  const logs: string[] = [];
  const reader = createDbReader({ path: db.path, user, sleep: async () => undefined, log: (m) => logs.push(m) });
  open.defer(() => reader.close());
  return { db, reader, logs };
}

test("a book snapshot follows generation attachments, refuses excess and cannot cross users", async () => {
  const { db, reader } = readerFor("user-a");
  expect(reader.bookFile!("user-b")).toBeNull();
  const source = reader.bookFile!("user-a")!;
  const snapshot = openBookSnapshot(source.file, readLimits(), ["e-a", "e-b"]);
  open.defer(snapshot.close);
  const { books } = snapshot;
  const at = { speaker: "char-c", persona: "p-a" };
  expect(await books.attached("user-a", "chat-a", at)).toEqual(await attachedBooks(reader, "chat-a", at));
  expect(await books.attached("user-a", "chat-g")).toEqual(await attachedBooks(reader, "chat-g"));
  expect(await books.attached("user-a", "chat-b")).toEqual([]);
  expect(await books.attached("user-b", "chat-b")).toEqual([]);
  expect(await books.entries("user-a", "book-b")).toEqual([]);
  expect(await books.entry("user-a", "e-b", "book-b")).toBeNull();
  expect(await books.entries("user-a", "book-chat")).toMatchObject([{ id: "e-a", revision: 1, book: "book-chat" }]);
  expect(source.current()).toBe(true);
  db.run("UPDATE world_book_entries SET revision = 2 WHERE id = 'e-a'");
  expect(source.current()).toBe(false);
  expect((await books.entry("user-a", "e-a", "book-chat"))?.revision).toBe(1);
  const limited = openBookSnapshot(source.file, { ...readLimits(), readSources: 1 }, null);
  open.defer(limited.close);
  expect(await limited.books.attached("user-a", "chat-a").catch((error: unknown) => error)).toMatchObject({ reason: "oversized" });
});

test("the bounded file projection retains every mapped field and orders entries across pages", async () => {
  const { reader, db } = readerFor("user-a");
  db.run(`UPDATE world_book_entries SET order_value=4, keysecondary='["lake"]', role='assistant',
    depth=7, position=3, sticky=6, selective=1, vectorized=1, revision=9, updated_at=144 WHERE id='e-a'`);
  db.run("INSERT INTO world_book_entries(id, world_book_id, uid, order_value) VALUES ('z', 'book-chat', '8', 2), ('y', 'book-chat', '9', 2)");
  const source = reader.bookFile!("user-a")!;
  const snapshot = openBookSnapshot(source.file, { ...readLimits(), readSources: 1 }, null);
  open.defer(snapshot.close);
  const results = await snapshot.books.entries("user-a", "book-chat");
  expect(results.map((e) => [e.id, e.order])).toEqual([["z", 2], ["y", 2], ["e-a", 4]]);
  expect(results).toEqual(await reader.entries("book-chat"));
  expect(await snapshot.books.entry("user-a", "e-a", "book-chat")).toEqual(await reader.entry("e-a"));
  expect(await snapshot.books.entry("user-a", "e-a", "book-c")).toBeNull();
  db.run("UPDATE world_book_entries SET order_value=zeroblob(4096) WHERE id='e-a'");
  const small = openBookSnapshot(source.file, { ...readLimits(), readBytes: 2048 }, null);
  open.defer(small.close);
  expect(await small.books.entries("user-a", "book-chat").catch((error: unknown) => error)).toMatchObject({ reason: "oversized" });
  expect(await small.books.entry("user-a", "e-a", "book-chat").catch((error: unknown) => error)).toMatchObject({ reason: "oversized" });
});

test("a schema failure closes the stand-in writer and removes its database and sidecars", () => {
  const close = spyOn(Database.prototype, "close");
  try {
    expect(() => new StandInDb("CREATE TABLE sample(id); CREATE TABLE sample(id);")).toThrow(/already exists/);
    expect(close).toHaveBeenCalledTimes(1);
    const writer = close.mock.contexts[0] as Database;
    expect(() => writer.run("SELECT 1")).toThrow(/closed/);
    expect(existsSync(dirname(writer.filename))).toBe(false);
  } finally {
    close.mockRestore();
  }
});

test("reads its user's rows and never another user's, even by their ids", async () => {
  const { reader } = readerFor("user-a");
  expect((await reader.chat("chat-a"))?.id).toBe("chat-a");
  expect((await reader.messagesById("chat-a", ["ma1", "ma2"])).map((m) => m.id)).toEqual(["ma1", "ma2"]);
  expect(await reader.chat("chat-b")).toBeNull();
  expect(await reader.path("chat-b")).toBeNull();
  expect(await reader.messagesById("chat-b", ["mb1"])).toEqual([]);
  expect(await reader.book("book-b")).toBeNull();
  expect(await reader.entries("book-b")).toEqual([]);
  expect(await reader.entry("e-b")).toBeNull();
  expect(await reader.persona("p-b")).toBeNull();
  expect((await reader.defaultPersona())?.id).toBe("p-a");
  expect((await reader.setting("globalWorldBooks"))?.value).toEqual(["book-global", "book-char"]);
});

test("refuses a file whose tables it does not know, says why, and the reads go over HTTP instead", async () => {
  const { db, reader } = readerFor("user-a");
  expect((await reader.chat("chat-a"))?.id).toBe("chat-a");
  // Lumiverse changed: a column RPE reads is gone.
  db.run("ALTER TABLE messages DROP COLUMN revision");
  await expect(reader.messagesById("chat-a", ["ma1"])).rejects.toThrow(SourceOff);
  expect(reader.state().off).toContain("revision");
  const fallback = readerFor("user-a").reader;
  const reads = preferDatabase(reader, fallback);
  expect((await reads.messagesById("chat-a", ["ma1"])).map((m) => m.id)).toEqual(["ma1"]);
});

test("gives each message's showing swipe as the importer tied it: its saved text's hash and its stored date, alike from a step and a whole message", async () => {
  const { reader } = readerFor("user-a");
  const expected = [
    // No dates stored: none.
    { hash: textHash("Hi."), date: null },
    // The saved swipe's text is hashed, not `content`; its date is the stored number as it is.
    { hash: textHash("Second."), date: 1700000060 },
    // Lists Lumiverse's mapper cannot read: `content`, and no date.
    { hash: textHash("Broken."), date: null },
  ];
  expect((await reader.messagesById("chat-a", ["ma2", "ma3", "ma4"])).map((m) => m.shown)).toEqual(expected);
  expect(((await reader.path("chat-a")) ?? []).slice(1).map((s) => s.shown)).toEqual(expected);
});

test("gives every swipe of a message as saved, in order, with its stored date: a generation writes into its own swipe, not always the one shown", async () => {
  const { reader } = readerFor("user-a");
  expect((await reader.messagesById("chat-a", ["ma2", "ma3", "ma4"])).map((m) => m.saves)).toEqual([
    [{ text: "Hi.", date: null }],
    [
      { text: "First.", date: 1700000000 },
      { text: "Second.", date: 1700000060 },
    ],
    // A list Lumiverse's mapper cannot read: the one `content`, with no date.
    [{ text: "Broken.", date: null }],
  ]);
});

test("finds the books a chat reads in Lumiverse's order, each once; a group chat's unmuted members'", async () => {
  const { reader } = readerFor("user-a");
  expect(await attachedBooks(reader, "chat-a")).toEqual(["book-char", "book-persona", "book-chat", "book-global"]);
  expect(await attachedBooks(reader, "chat-g")).toEqual(["book-c", "book-persona", "book-global", "book-char"]);
  // A persona asked for by the generation wins over the default; one of another user's is not read.
  expect(await attachedBooks(reader, "chat-a", { persona: "p-b" })).toEqual(["book-char", "book-persona", "book-chat", "book-global"]);
  const books = loreBooks(reader, "user-a");
  expect(await books.attached("user-b", "chat-a")).toEqual([]);
  expect((await books.entry("user-a", "e-a"))?.content).toBe("The harbor is old.");
  expect(await books.entry("user-a", "e-b")).toBeNull();
});

test("breakdown reads the newest message breakdown via backward messages scan, respects user ownership, and memoizes per data_version", async () => {
  const { db, reader } = readerFor("user-a");
  // Add Lumiverse's composite index matching production (`idx_messages_chat_index`).
  db.run("CREATE INDEX idx_messages_chat_index ON messages(chat_id, index_in_chat)");
  // Older breakdown on ma2, newer breakdown on ma3, no breakdown on ma4, plus another user's breakdown on mb1.
  db.insert("message_breakdowns", { message_id: "ma2", chat_id: "chat-a", user_id: "user-a", data: json({ prompt: "older", tokens: 120 }) });
  db.insert("message_breakdowns", { message_id: "ma3", chat_id: "chat-a", user_id: "user-a", data: json({ prompt: "newest", tokens: 340 }) });
  db.insert("message_breakdowns", { message_id: "mb1", chat_id: "chat-b", user_id: "user-b", data: json({ prompt: "other-user", tokens: 99 }) });

  const first = await reader.breakdown("chat-a");
  expect(first).toEqual({ prompt: "newest", tokens: 340 });
  // Memoized at same data_version: returns exact same object reference without re-querying.
  const cached = await reader.breakdown("chat-a");
  expect(cached).toBe(first);
  // Another user's chat returns null.
  expect(await reader.breakdown("chat-b")).toBeNull();

  // Updating the database bumps PRAGMA data_version and invalidates the memoized breakdown.
  db.insert("message_breakdowns", { message_id: "ma4", chat_id: "chat-a", user_id: "user-a", data: json({ prompt: "latest-after-write", tokens: 500 }) });
  const updated = await reader.breakdown("chat-a");
  expect(updated).toEqual({ prompt: "latest-after-write", tokens: 500 });

  // Invalid JSON breakdown falls back to null.
  db.run("UPDATE message_breakdowns SET data = 'not-json' WHERE message_id = 'ma4'");
  expect(await reader.breakdown("chat-a")).toBeNull();
});
