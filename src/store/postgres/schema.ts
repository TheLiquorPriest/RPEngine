// Orchestrates RPE's canonical PostgreSQL schema across all 11 areas, immutable JSON
// helpers, TSVECTOR + GIN full-text tables, and serial sequence metadata (plan 4.1.1.3 W2).

import type { PgQueryable } from "./client";
import { PG_DDL_CORE } from "./ddl-core";
import { PG_DDL_HARNESS } from "./ddl-harness";
import { PG_DDL_WORLD } from "./ddl-world";

/** PostgreSQL reserved identifiers that must always be double-quoted when used as table/column names. */
export const PG_RESERVED_IDENTIFIERS = new Set([
  "user", "from", "to", "window", "end", "order", "group", "check", "default",
  "limit", "offset", "table", "select", "where", "in", "as", "on", "character",
]);

/** Safely quotes a PostgreSQL identifier when it is reserved or contains non-lowercase characters. */
export function quotePgIdent(ident: string): string {
  const clean = ident.replace(/^"|"$/g, "");
  if (PG_RESERVED_IDENTIFIERS.has(clean.toLowerCase()) || !/^[a-z_][a-z0-9_]*$/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

/** All 26 BIGSERIAL primary-key columns that require `setval(...)` sync after bulk SQLite import. */
export const RPE_SERIAL_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ["change", "id"],
  ["trial", "id"],
  ["character", "n"],
  ["character_doc", "id"],
  ["character_pin", "n"],
  ["character_setting", "n"],
  ["lore_proposal", "id"],
  ["lore_write_log", "id"],
  ["note_version", "id"],
  ["suggestion", "id"],
  ["tree_carry_report", "id"],
  ["tree_default", "seq"],
  ["consent", "seq"],
  ["delivery", "seq"],
  ["dependency", "seq"],
  ["dependency_choice", "seq"],
  ["effect_intent", "id"],
  ["effect_receipt", "seq"],
  ["event_outbox", "seq"],
  ["evidence_edge", "seq"],
  ["evidence_revision", "seq"],
  ["evidence_stale", "seq"],
  ["gap_check", "seq"],
  ["rule_firing", "seq"],
  ["turn_ledger_speech", "seq"],
  ["turn_told", "id"],
];

/** Ordered DDL batches covering every RPE table, index, immutable helper function, and FTS table. */
export const RPE_PG_SCHEMA_BATCHES: readonly (readonly string[])[] = [
  PG_DDL_CORE,
  PG_DDL_WORLD,
  PG_DDL_HARNESS,
];

/**
 * Ensures every RPE table, index, immutable JSON helper, TSVECTOR FTS table, and import ledger
 * exists in PostgreSQL. Fully idempotent (`IF NOT EXISTS` / `CREATE OR REPLACE`).
 */
export async function ensureRpePostgresSchema(db: PgQueryable): Promise<void> {
  await db.tx(async (tx) => {
    for (const batch of RPE_PG_SCHEMA_BATCHES) {
      for (const stmt of batch) {
        await tx.exec(stmt);
      }
    }
  }, { lockKey: "rpe:schema:bootstrap" });
}

/**
 * Synchronizes all 26 BIGSERIAL sequences to `MAX(col)` so subsequent inserts after a bulk
 * SQLite import never collide with imported primary keys.
 */
export async function syncRpeSequences(db: PgQueryable): Promise<void> {
  for (const [table, column] of RPE_SERIAL_COLUMNS) {
    const qTable = quotePgIdent(table);
    const qCol = quotePgIdent(column);
    await db.run(
      `SELECT setval(
        pg_get_serial_sequence($1, $2),
        COALESCE((SELECT MAX(${qCol}) FROM ${qTable}), 1),
        (SELECT MAX(${qCol}) IS NOT NULL FROM ${qTable})
      )`,
      [table, column],
    );
  }
}
