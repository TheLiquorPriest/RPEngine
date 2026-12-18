// What RPE's database takes, chat by chat (plan §5.5, §14 Storage; Appendix B): for each table that carries
// the chat, found by its columns here and nowhere else, the bytes the table (and its indexes) take, shared
// among the chats by the size of each chat's rows. A table names its chat by a `chat` column, by the `turn`
// it belongs to, or by the `node` of a path (a snapshot); one that names none is the installation's own.
// The shares and the rest (the installation's own tables and what no chat owns) add up to the database's
// size. The same finding of a chat's rows is what the database's prunes work from (`rows` below).

import { type PgQueryable, quotePgIdent } from "../app";

/** How a table says which chat a row belongs to, as a SQL expression and the joins it needs; null for a table that does not say. */
interface Owner {
  chat: string;
  joins: string;
}

/** The tables of the database, by name, with the names of their columns. */
async function tablesOf(db: PgQueryable): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const rows = await db.all<{ table_name: string; column_name: string }>(
    `SELECT c.table_name, c.column_name
     FROM information_schema.columns c
     JOIN information_schema.tables t
       ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
     ORDER BY c.table_name, c.ordinal_position`,
  );
  for (const r of rows) {
    let cols = out.get(r.table_name);
    if (cols === undefined) out.set(r.table_name, (cols = []));
    cols.push(r.column_name);
  }
  return out;
}

/** How each table that carries the chat says which one, found from its columns. */
export async function ownersOf(db: PgQueryable): Promise<Map<string, Owner>> {
  return ownersFromTables(await tablesOf(db));
}

function ownersFromTables(tables: Map<string, string[]>): Map<string, Owner> {
  const has = (name: string, column: string): boolean => tables.get(name)?.includes(column) === true;
  const turnJoin = (on: string): string => `LEFT JOIN "turn" tt ON tt."user" = t."user" AND tt."id" = ${on}`;
  const out = new Map<string, Owner>();
  for (const [name, columns] of tables) {
    if (!columns.includes("user")) continue;
    // A table of both names its chat itself where a row has no turn (his own changes), and through its turn where it has one.
    if (columns.includes("chat") && columns.includes("turn") && has("turn", "chat")) out.set(name, { chat: 'COALESCE(t."chat", tt."chat")', joins: turnJoin('t."turn"') });
    else if (columns.includes("chat")) out.set(name, { chat: `t."chat"`, joins: "" });
    else if (columns.includes("turn") && has("turn", "chat")) out.set(name, { chat: 'tt."chat"', joins: turnJoin('t."turn"') });
    // Only these two store tables reference path nodes. evidence_stale.node is a digest.
    else if ((name === "snapshot" || name === "turn_read") && columns.includes("node") && has("path_node", "key") && has("turn", "chat")) out.set(name, { chat: 'tt."chat"', joins: `LEFT JOIN "path_node" pn ON pn."user" = t."user" AND pn."key" = t."node" ${turnJoin('pn."turn"')}` });
    else if (name === "chat" && columns.includes("id")) out.set(name, { chat: `t."id"`, joins: "" });
  }
  return out;
}

/** The bytes a table and its indexes take in PostgreSQL. */
async function tableBytesOf(db: PgQueryable, name: string): Promise<number> {
  const row = await db.get<{ bytes: number }>(
    `SELECT pg_total_relation_size(c.oid)::bigint AS bytes
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind = 'r'`,
    [name],
  );
  return row?.bytes ?? 0;
}

export interface RowShares {
  /** What each chat's rows take of the database, by chat. */
  chats: Map<string, number>;
  /** What no chat owns: the installation's own tables, and the rows that name no chat. */
  rest: number;
}

/**
 * What each chat's rows take of the database `size` bytes, in every table that carries the chat: a table's bytes (its pages, its indexes'
 * with them) shared by the length of each chat's rows in it. What is left of `size` is `rest`.
 */
export async function rowShares(db: PgQueryable, user: string, size: number): Promise<RowShares> {
  const chats = new Map<string, number>();
  const tables = await tablesOf(db);
  for (const [name, owner] of ownersFromTables(tables)) {
    const columns = tables.get(name) ?? [];
    const qTable = quotePgIdent(name);
    const length = columns.map((c) => `COALESCE(octet_length(t.${quotePgIdent(c)}::text), 0) + 1`).join(" + ");
    const rows = await db.all<{ chat: string | null; n: number }>(
      `SELECT ${owner.chat} AS chat, COALESCE(SUM(${length}), 0)::bigint AS n FROM ${qTable} t ${owner.joins} WHERE t."user" = $1 GROUP BY 1`,
      [user],
    );
    const total = rows.reduce((sum, r) => sum + r.n, 0);
    if (total === 0) continue;
    const held = await tableBytesOf(db, name);
    const bytes = held > 0 ? held : total;
    for (const r of rows) if (r.chat !== null) chats.set(r.chat, (chats.get(r.chat) ?? 0) + Math.round((bytes * r.n) / total));
  }
  const shared = [...chats.values()].reduce((sum, n) => sum + n, 0);
  // A table's pages cannot add up to more than the database: shares that do are cut back in proportion.
  if (size > 0 && shared > size) for (const [chat, n] of chats) chats.set(chat, Math.floor((n * size) / shared));
  return { chats, rest: Math.max(0, size - [...chats.values()].reduce((sum, n) => sum + n, 0)) };
}

/** The tables a chat's rows are never removed from: where the tree keeps that a chat was placed and deleted, which the removal of its files needs. */
const KEPT_TABLES: ReadonlySet<string> = new Set(["tree_chat"]);

/** What a chat has in one table: its rows, and the bytes they take as the rows' own lengths add up. */
export interface ChatTableRows {
  table: string;
  rows: number;
  bytes: number;
}

/** How early a table's rows go: the rows that name their chat through a path's node first, then those through a turn, then those that name the chat themselves. */
const order = (owner: Owner): number => (owner.joins.includes('"path_node"') ? 0 : owner.joins === "" ? 2 : 1);

/** What a chat has in each table that carries the chat (only those named, when `only` is given), the tables with no row of it left out. */
export async function chatRows(db: PgQueryable, user: string, chat: string, only?: readonly string[]): Promise<ChatTableRows[]> {
  const out: ChatTableRows[] = [];
  const tables = await tablesOf(db);
  for (const [name, owner] of ownersFromTables(tables)) {
    if (KEPT_TABLES.has(name) || (only !== undefined && !only.includes(name))) continue;
    const columns = tables.get(name) ?? [];
    const qTable = quotePgIdent(name);
    const length = columns.map((c) => `COALESCE(octet_length(t.${quotePgIdent(c)}::text), 0) + 1`).join(" + ");
    const row = await db.get<{ n: number; bytes: number | null }>(
      `SELECT count(*)::bigint AS n, SUM(${length})::bigint AS bytes FROM ${qTable} t ${owner.joins} WHERE t."user" = $1 AND ${owner.chat} = $2`,
      [user, chat],
    );
    if (row !== null && row.n > 0) out.push({ table: name, rows: row.n, bytes: row.bytes ?? 0 });
  }
  return out;
}

/**
 * Removes the chat's rows from every table that carries the chat (or only those named), in the order its rows can still be found by:
 * through a path's node, then through a turn, then by the chat itself. The one transaction is the caller's. How many rows went.
 */
export async function removeChatRows(db: PgQueryable, user: string, chat: string, only?: readonly string[]): Promise<number> {
  const tables = [...(await ownersOf(db))]
    .filter(([name]) => !KEPT_TABLES.has(name) && (only === undefined || only.includes(name)))
    .sort((a, b) => order(a[1]) - order(b[1]));
  let removed = 0;
  for (const [name, owner] of tables) {
    const qTable = quotePgIdent(name);
    const res = await db.run(
      `DELETE FROM ${qTable} WHERE ctid IN (SELECT t.ctid FROM ${qTable} t ${owner.joins} WHERE t."user" = $1 AND ${owner.chat} = $2)`,
      [user, chat],
    );
    removed += res.changes;
  }
  return removed;
}
