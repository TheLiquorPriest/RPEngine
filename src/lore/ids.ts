// Lore ids (plan §9.1, R-148), on PostgreSQL: short stable numbers (`e-1`, `w-1`) per user.

import type { PgQueryable, PgTx } from "../app";

export type LoreRef = { kind: "book"; n: number } | { kind: "world"; n: number };

const NUMBER = "([1-9][0-9]{0,14})";
const BOOK_ID = new RegExp(`^e-${NUMBER}$`);
const WORLD_ID = new RegExp(`^w-${NUMBER}$`);

export function bookEntryId(n: number): string {
  return `e-${n}`;
}

export function worldEntryId(n: number): string {
  return `w-${n}`;
}

export function loreRefOf(id: string): LoreRef | null {
  const book = BOOK_ID.exec(id);
  if (book) return { kind: "book", n: Number(book[1]) };
  const world = WORLD_ID.exec(id);
  if (world) return { kind: "world", n: Number(world[1]) };
  return null;
}

export interface CarriedLoreId {
  id: string;
  book: string;
  entry: string;
}

export async function putCarriedLoreIds(db: PgQueryable, user: string, ids: readonly CarriedLoreId[]): Promise<number> {
  let fresh = 0;
  for (const one of ids) {
    const res = await db.run(
      'INSERT INTO lore_old_id ("user", id, book, entry) VALUES ($1, $2, $3, $4) ON CONFLICT ("user", id) DO NOTHING',
      [user, one.id, one.book, one.entry],
    );
    fresh += res.changes;
  }
  return fresh;
}

export async function oldRefIn(db: PgQueryable, user: string, id: string): Promise<{ book: string; entry: string } | null> {
  return await db.get<{ book: string; entry: string }>(
    'SELECT book, entry FROM lore_old_id WHERE "user" = $1 AND id = $2',
    [user, id],
  );
}

const ASK_AT_ONCE = 500;

export async function bookNumbersIn(db: PgQueryable, user: string, entries: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < entries.length; i += ASK_AT_ONCE) {
    const part = entries.slice(i, i + ASK_AT_ONCE);
    const marks = part.map((_, idx) => `$${idx + 2}`).join(", ");
    const rows = await db.all<{ entry: string; n: number }>(
      `SELECT entry, n FROM lore_entry_number WHERE "user" = $1 AND entry IN (${marks})`,
      [user, ...part],
    );
    for (const row of rows) out.set(row.entry, row.n);
  }
  return out;
}

export async function giveBookNumbers(db: PgQueryable, user: string, entries: readonly string[]): Promise<Map<string, number>> {
  const wanted = [...new Set(entries)];
  const known = await bookNumbersIn(db, user, wanted);
  const fresh = wanted.filter((entry) => !known.has(entry));
  if (fresh.length > 0) {
    await db.get("SELECT pg_advisory_xact_lock(hashtext($1))", [`lore:booknum:${user}`]);
    let last = (await db.get<{ n: number | null }>('SELECT max(n) AS n FROM lore_entry_number WHERE "user" = $1', [user]))?.n ?? 0;
    for (const entry of fresh) {
      const res = await db.run(
        'INSERT INTO lore_entry_number ("user", n, entry) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [user, last + 1, entry],
      );
      if (res.changes > 0) last++;
    }
  }
  return await bookNumbersIn(db, user, wanted);
}

export async function loreRefIn(db: PgQueryable, user: string, id: string): Promise<LoreRef | null> {
  const shown = loreRefOf(id);
  if (shown !== null) return shown;
  const old = await oldRefIn(db, user, id);
  const n = old === null ? undefined : (await giveBookNumbers(db, user, [old.entry])).get(old.entry);
  return n === undefined ? null : { kind: "book", n };
}

export interface LoreWrites {
  run<T>(write: (tx: PgTx) => Promise<T> | T, label?: string): Promise<T>;
}

export async function worldNumbersIn(db: PgQueryable, user: string, world: string, keys: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < keys.length; i += ASK_AT_ONCE) {
    const part = keys.slice(i, i + ASK_AT_ONCE);
    const marks = part.map((_, idx) => `$${idx + 3}`).join(", ");
    const rows = await db.all<{ key: string; n: number }>(
      `SELECT key, n FROM lore_world_number WHERE "user" = $1 AND world = $2 AND key IN (${marks})`,
      [user, world, ...part],
    );
    for (const row of rows) out.set(row.key, row.n);
  }
  return out;
}

export async function giveWorldNumbers(db: PgQueryable, user: string, world: string, keys: readonly string[]): Promise<Map<string, number>> {
  const wanted = [...new Set(keys)];
  const known = await worldNumbersIn(db, user, world, wanted);
  const fresh = wanted.filter((key) => !known.has(key));
  if (fresh.length > 0) {
    await db.get("SELECT pg_advisory_xact_lock(hashtext($1))", [`lore:worldnum:${user}`]);
    let last = (await db.get<{ n: number | null }>('SELECT max(n) AS n FROM lore_world_number WHERE "user" = $1', [user]))?.n ?? 0;
    for (const key of fresh) {
      const res = await db.run(
        'INSERT INTO lore_world_number ("user", n, world, key) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [user, last + 1, world, key],
      );
      if (res.changes > 0) last++;
    }
  }
  return await worldNumbersIn(db, user, world, wanted);
}

export class EntryNumbers {
  constructor(
    private readonly db: PgQueryable,
    private readonly writes: LoreWrites,
  ) {}

  async of(user: string, entries: readonly string[]): Promise<Map<string, number>> {
    const wanted = [...new Set(entries)];
    const known = await bookNumbersIn(this.db, user, wanted);
    if (wanted.every((entry) => known.has(entry))) return known;
    await this.writes.run((tx) => giveBookNumbers(tx, user, wanted), "numbering lore entries");
    return await bookNumbersIn(this.db, user, wanted);
  }

  oldRef(user: string, id: string): Promise<{ book: string; entry: string } | null> {
    return oldRefIn(this.db, user, id);
  }

  async refOf(user: string, id: string): Promise<LoreRef | null> {
    const shown = loreRefOf(id);
    if (shown !== null) return shown;
    const old = await this.oldRef(user, id);
    const n = old === null ? undefined : (await this.of(user, [old.entry])).get(old.entry);
    return n === undefined ? null : { kind: "book", n };
  }

  async entry(user: string, n: number): Promise<string | null> {
    const row = await this.db.get<{ entry: string }>('SELECT entry FROM lore_entry_number WHERE "user" = $1 AND n = $2', [user, n]);
    return row?.entry ?? null;
  }

  async ofWorld(user: string, world: string, keys: readonly string[]): Promise<Map<string, number>> {
    const wanted = [...new Set(keys)];
    const known = await worldNumbersIn(this.db, user, world, wanted);
    if (wanted.every((key) => known.has(key))) return known;
    await this.writes.run((tx) => giveWorldNumbers(tx, user, world, wanted), "numbering world lore entries");
    return await worldNumbersIn(this.db, user, world, wanted);
  }

  async worldEntry(user: string, n: number): Promise<{ world: string; key: string } | null> {
    return await this.db.get<{ world: string; key: string }>(
      'SELECT world, key FROM lore_world_number WHERE "user" = $1 AND n = $2',
      [user, n],
    );
  }

  async worldNumberOf(user: string, key: string, world?: string): Promise<number | null> {
    const rows = world === undefined
      ? await this.db.all<{ n: number }>('SELECT n FROM lore_world_number WHERE "user" = $1 AND key = $2', [user, key])
      : await this.db.all<{ n: number }>('SELECT n FROM lore_world_number WHERE "user" = $1 AND key = $2 AND world = $3', [user, key, world]);
    return rows.length === 1 ? (rows[0]?.n ?? null) : null;
  }
}
