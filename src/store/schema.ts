// The store's tables on PostgreSQL (plan 4.1.1.3 W2, Appendix B). Every table carries `"user"`.
//
// Schema creation is orchestrated by `ensureRpePostgresSchema(db)` (`src/store/postgres/schema.ts`).
// `STORE_MIGRATIONS` retains the store's numbered version metadata for migration runners, and
// `missingStoreTables` / `migrateStore` verify and bootstrap the store tables on a PostgreSQL handle.

import type { PgQueryable } from "./postgres/client";
import { ensureRpePostgresSchema } from "./postgres/schema";

/** One step of the store's schema metadata for migration runners. */
export type Migration = { version: number; name?: string } & ({ sql: string } | { up: (db: PgQueryable, user: string) => Promise<void> });

const noop = async (): Promise<void> => {};

/** Numbered migration metadata for the store area; PostgreSQL DDL is installed by `ensureRpePostgresSchema`. */
export const STORE_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "chats, turns, path nodes, changes, snapshots, fold marks", up: async (db) => ensureRpePostgresSchema(db) },
  { version: 2, name: "world revisions and job end timestamps", up: noop },
  { version: 3, name: "heard message marks and edits", up: noop },
  { version: 4, name: "joined continuation turn reference", up: noop },
  { version: 5, name: "heard message event counter", up: noop },
  { version: 6, name: "content-addressed snapshot parts", up: noop },
  { version: 7, name: "per-chat fold marks", up: noop },
  { version: 8, name: "change run handle", up: noop },
  { version: 9, name: "owner changes and comparison timestamp", up: noop },
  { version: 10, name: "tool-reported change diagnostics", up: noop },
  { version: 11, name: "restored owner change placement", up: noop },
  { version: 12, name: "story horizon operation migration", up: noop },
  { version: 13, name: "worlds kept once, byte for byte", up: noop },
  { version: 14, name: "chat seed metadata, turn text, and reply reasons", up: noop },
  { version: 15, name: "comparison report carried to next turn", up: noop },
  { version: 16, name: "a job's whole record in one table", up: noop },
  { version: 17, name: "what a page reads of a turn, stored with it", up: noop },
  { version: 18, name: "each change with its reality", up: noop },
  { version: 19, name: "named trials stored beside what a turn staged", up: noop },
  { version: 20, name: "indexed change units and reversals", up: noop },
  { version: 21, name: "ambiguous change membership", up: noop },
  { version: 22, name: "invalid reversal references", up: noop },
  { version: 23, name: "indexed world projections at the chat head", up: noop },
  { version: 24, name: "ordered browse, place and timeline pages", up: noop },
];

/** The tables the store reads and writes, all created by `ensureRpePostgresSchema`. */
export const STORE_TABLES: readonly string[] = [
  "chat",
  "message_link",
  "session",
  "turn",
  "path_node",
  "change",
  "snapshot",
  "fold_mark",
  "world_part",
  "job",
  "snapshot_part",
  "reply_reason",
  "turn_read",
  "trial",
  "store_proj_mark",
  "store_proj_entity",
  "store_proj_relation",
  "store_proj_cast",
  "store_proj_story",
  "store_proj_due",
  "store_proj_turn",
  "store_search_word",
];

/**
 * Tables that keep something worked out from the state at a path node, by their `"user"` and `node` columns (a turn's notes, a reply's
 * line): the store deletes a node's rows in the write that changes the node's fold or removes the node, as it deletes the node's
 * snapshots, so a row that is there was worked out from the node's state as it stands.
 */
export const KEPT_BY_NODE: readonly string[] = ["turn_read"];

/** The store's tables `db` does not hold in PostgreSQL's `public` schema. */
export async function missingStoreTables(db: PgQueryable): Promise<string[]> {
  const rows = await db.all<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  );
  const held = new Set(rows.map((r) => r.table_name));
  return STORE_TABLES.filter((t) => !held.has(t));
}

/**
 * Ensures the store's canonical PostgreSQL schema exists (idempotent) and returns the latest
 * migration version number.
 */
export async function migrateStore(db: PgQueryable, migrations: readonly Migration[] = STORE_MIGRATIONS): Promise<number> {
  await ensureRpePostgresSchema(db);
  return migrations.reduce((max, m) => Math.max(max, m.version), 0);
}
