// A disposable worker's read of the generation's books. Use the live reader's checked
// file identity, one read-only transaction and the same row mappers as the door.
import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { checkBytes, ReadRefused, type BookFile, type ReadLimits } from "../../app/workers/reads";
import { attachedBooks, type BooksAt } from "./books";
import { schemaDifference } from "./db";
import { characterFrom, chatFrom, entryFrom, personaFrom, settingFrom } from "./rows";

export function openBookSnapshot(file: BookFile, limits: ReadLimits, named: readonly string[] | null) {
  const { user, path } = file;
  const verify = () => {
    const stat = statSync(path);
    if (file.dev !== stat.dev || file.ino !== stat.ino) throw new ReadRefused("stale");
  };
  verify();
  const ids = named === null ? null : JSON.stringify(named);
  const db = new Database(path, { readonly: true });
  const close = () => {
    try {
      if (db.inTransaction) db.run("ROLLBACK");
    } finally {
      db.close();
    }
  };
  try {
    verify();
    db.run("BEGIN");
    if (schemaDifference(db) !== null) throw new ReadRefused("unavailable");
  } catch (error) {
    close();
    throw error;
  }
  let left = limits.readBytes;
  const charge = (value: unknown, raw: number) => {
    left -= Math.max(raw, checkBytes(value, { readBytes: left }));
    if (left < 0) throw new ReadRefused("oversized");
  };
  // Count the selected columns in SQLite before fetching even one large text value.
  // All columns and predicates below are constants. Bind every identity, including the owner.
  const cost = (fields: string) => fields.split(", ").map((field) => `coalesce(octet_length(${field}),0)`).join("+");
  function one<T>(fields: string, from: string, args: string[], map: (row: Record<string, unknown>) => T): T | null {
    const bytes = db.query<{ bytes: number }, string[]>(`SELECT ${cost(fields)} AS bytes FROM ${from}`).get(...args);
    if (!bytes) return null;
    if (bytes.bytes > left) throw new ReadRefused("oversized");
    const row = db.query<Record<string, unknown>, string[]>(`SELECT ${fields} FROM ${from}`).get(...args);
    if (!row) throw new ReadRefused("stale");
    const result = map(row);
    charge(result, bytes.bytes);
    return result;
  }
  const persona = "id, attached_world_book_id";
  const reads = {
    chat: async (id: string) => one("id, character_id, metadata", "chats WHERE id = ? AND user_id = ?", [id, user], chatFrom),
    character: async (id: string) => one("id, extensions", "characters WHERE id = ? AND user_id = ?", [id, user], characterFrom),
    persona: async (id: string) => one(persona, "personas WHERE id = ? AND user_id = ?", [id, user], personaFrom),
    defaultPersona: async () => one(persona, "personas WHERE is_default = 1 AND user_id = ? LIMIT 1", [user], personaFrom),
    setting: async (key: string) => one("key, value", "settings WHERE key = ? AND user_id = ?", [key, user], settingFrom),
  };
  const fields = "e.id, e.world_book_id, e.key, e.keysecondary, e.content, e.comment, e.constant, e.disabled, e.vectorized, e.extensions, e.revision";
  const from = "world_book_entries e JOIN world_books w ON w.id = e.world_book_id WHERE w.user_id = ?";
  return {
    close,
    books: {
      attached: async (asker: string, chat: string, at?: BooksAt) => asker === user ? attachedBooks(reads, chat, at, limits.readSources) : [],
      book: async (asker: string, id: string) => asker !== user ? null : one("id, name", "world_books WHERE id = ? AND user_id = ?", [id, user],
        (row) => ({ id, name: typeof row.name === "string" ? row.name : "" })),
      entry: async (asker: string, id: string, book?: string) => asker !== user || !book ? null :
        one(fields, from + " AND e.id = ? AND e.world_book_id = ?", [user, id, book], entryFrom),
      async entries(asker: string, book: string) {
        if (asker !== user) return [];
        const where = from + " AND e.world_book_id = ?" + (ids === null ? "" : " AND e.id IN (SELECT value FROM json_each(?))");
        const args = ids === null ? [user, book] : [user, book, ids];
        // Page over rowids, then order the bounded projection as the door does. Never
        // sort the entire book or ask SQLite to send a page of unchecked payloads.
        type Size = { rid: number; bytes: number };
        const get = db.query<Record<string, unknown> & { rid: number }, [string, string, string]>(
          `SELECT e.rowid AS rid, e.order_value, ${fields} FROM ${from}
           AND e.world_book_id = ? AND e.rowid IN (SELECT value FROM json_each(?)) ORDER BY e.rowid`);
        const rows = [];
        let after: number | undefined;
        for (;;) {
          const page: Size[] = [];
          const cursor = db.query<Size, (string | number)[]>(
            `SELECT e.rowid AS rid, ${cost(fields)} AS bytes FROM ${where}
             ${after === undefined ? "" : "AND e.rowid > ?"} ORDER BY e.rowid LIMIT ?`
          );
          let raw = 0;
          for (const { rid, bytes } of cursor.iterate(...args, ...(after === undefined ? [] : [after]), limits.readSources)) {
            if (!Number.isSafeInteger(rid)) throw new ReadRefused("unavailable");
            raw += bytes;
            if (raw > left) throw new ReadRefused("oversized");
            page.push({ rid, bytes });
          }
          if (!page.length) break;
          let i = 0;
          for (const row of get.iterate(user, book, JSON.stringify(page.map(({ rid }) => rid)))) {
            const size = page[i++];
            if (!size || size.rid !== row.rid) throw new ReadRefused("stale");
            const entry = entryFrom(row);
            charge(entry, size.bytes);
            rows.push(entry);
          }
          if (i !== page.length) throw new ReadRefused("stale");
          if (i < limits.readSources) break;
          after = page[i - 1]!.rid;
        }
        return rows.sort((a, b) => a.order - b.order);
      },
    },
  };
}
