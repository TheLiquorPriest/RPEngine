// Non-destructive one-way SQLite (`rpe.db`) -> PostgreSQL importer (plan 4.1.1.3 W2, D168/D170/D173).
// Opens `rpe.db` strictly `{ readonly: true }` (`?immutable=1` fallback), imports all 11 areas in
// FK-safe order, syncs every BIGSERIAL sequence, canonicalizes duplicate standing character keys,
// auto-titles `talk-<uuid>` sessions, and writes an atomic `rpe_pg_migration_import` marker.

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DataPaths } from "../../app/config";
import { isRecord } from "../../shared/json";
import {
  PG_MIGRATION_TABLE_DDL,
  quotePgIdent,
  syncRpeSequences,
  type PgParam,
  type PgQueryable,
  type PgTx,
} from "../../store/postgres";

export interface SqliteImportOptions {
  /** Absolute path to the legacy `rpe.db` file. */
  sqlitePath: string;
  /** Target PostgreSQL database (canonical schema must already be applied). */
  db: PgQueryable;
  /** Clock for timestamps (default `Date.now`). */
  now?: () => number;
  /** Re-read every table even when the file size or digest matches a receipt. */
  force?: boolean;
}

export interface SqliteImportReport {
  sourcePath: string;
  sourceSha256: string;
  sourceBytes: number;
  skipped: boolean;
  elapsedMs: number;
  totalRows: number;
  counts: Record<string, number>;
  canonicalizedCharacters: number;
  autoTitledSessions: number;
  warnings: string[];
}

export interface PgMigrationImportRecord {
  sourceKind: string;
  sourcePath: string;
  sourceSha256: string;
  sourceBytes: number;
  importedAt: number;
  elapsedMs: number;
  status: string;
  counts: Record<string, number>;
  warnings: string[];
}

const RAW_TITLE_RE = /^(?:talk|chat|session|assistant|thread|standing|actor|room|conv|conversation|run|job|work|item)[-_]?[0-9a-f-]{6,}$/i;
const CHILD_FK_TABLES = new Set(["dependency_choice", "effect_receipt"]);
// In these columns a legacy NUL separates key parts. Dropping it can merge distinct keys.
const COMPOSITE_KEY_COLUMNS = new Set([
  "migration_put.what",
  "turn_ledger_meta.key",
  "turn_read.key",
  "index_doc.id",
  "index_doc.scope",
]);
const BATCH_ROWS = 400;
const BATCH_BYTES = 4 * 1024 * 1024;

function sha256File(path: string): { sha256: string; bytes: number } {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let bytes = 0;
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
      bytes += n;
    }
  } finally {
    closeSync(fd);
  }
  return { sha256: hash.digest("hex"), bytes };
}

/** Opens a legacy SQLite database strictly read-only, falling back to `immutable=1` if `-wal`/`-shm` cannot be created. */
export function openSqliteReadOnly(sqlitePath: string): Database {
  let reader: Database | undefined;
  try {
    reader = new Database(sqlitePath, { readonly: true });
    // Probe read access right away so unreadable WAL states fall back cleanly.
    reader.query("SELECT 1 FROM sqlite_master LIMIT 1").get();
    return reader;
  } catch {
    reader?.close();
    const uri = `file:${encodeURI(resolve(sqlitePath))}?mode=ro&immutable=1`;
    return new Database(uri, { readonly: true });
  }
}

/** Check legacy SQLite sources before either PostgreSQL startup check (D173). */
export function preflightLegacySqlite(paths: Pick<DataPaths, "root" | "database">): void {
  if (existsSync(paths.database)) {
    const db = openSqliteReadOnly(paths.database);
    try {
      const tables = new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
      if (tables.has("switch") && db.query(`SELECT state FROM "switch" WHERE state IS NULL OR state NOT IN ('waiting', 'on', 'off') LIMIT 1`).get()) {
        throw new Error("Invalid switch.state in rpe.db. Expected waiting, on or off.");
      }
      if (tables.has("page_token") && db.query("SELECT kind FROM page_token WHERE kind IS NULL OR kind NOT IN ('page', 'web', 'extension') LIMIT 1").get()) {
        throw new Error("Invalid page_token.kind in rpe.db. Expected page, web or extension.");
      }
      if (tables.has("provider_key") && db.query("SELECT taken FROM provider_key WHERE taken IS NULL OR taken NOT IN (0, 1) LIMIT 1").get()) {
        throw new Error("Invalid provider_key.taken in rpe.db. Expected 0 or 1.");
      }
    } finally {
      db.close();
    }
  }

  const index = join(paths.root, "rph", "index.sqlite");
  if (existsSync(index)) {
    const db = openSqliteReadOnly(index);
    try {
      db.query("SELECT 1 FROM sqlite_master LIMIT 1").get();
    } finally {
      db.close();
    }
  }
}

function orderImportTables(tables: string[]): string[] {
  const parents = tables.filter((t) => !CHILD_FK_TABLES.has(t)).sort();
  const children = tables.filter((t) => CHILD_FK_TABLES.has(t)).sort();
  return [...parents, ...children];
}

function normalizePgValue(value: unknown, pgType: string, table: string, col: string): PgParam {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return value;
  if (typeof value === "boolean") return pgType === "boolean" ? value : value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    if (pgType === "bigint" || pgType === "integer" || pgType === "smallint") {
      return Math.trunc(value);
    }
    return value;
  }
  if (typeof value === "string") {
    if (pgType === "bigint" || pgType === "integer" || pgType === "smallint") {
      const n = Number(value);
      return Number.isFinite(n) ? Math.trunc(n) : 0;
    }
    if (pgType === "double precision" || pgType === "real" || pgType === "numeric") {
      const n = Number(value);
      return Number.isFinite(n) ? n : 0;
    }
  }
  const text = typeof value === "string" ? value : String(value);
  if (!text.includes("\0")) return text;
  return text.replaceAll("\0", COMPOSITE_KEY_COLUMNS.has(`${table}.${col}`) ? "\u001f" : "");
}

async function importTable(
  tx: PgTx,
  table: string,
  columns: readonly string[],
  colTypes: ReadonlyMap<string, string>,
  rows: Iterable<Record<string, unknown>>,
): Promise<number | undefined> {
  const qTable = quotePgIdent(table);
  const qCols = columns.map(quotePgIdent).join(", ");
  // Keep total bind parameters safely below PostgreSQL's 65,535 parameter limit.
  const maxRows = Math.min(BATCH_ROWS, Math.floor(60_000 / columns.length));
  const batch: PgParam[][] = [];
  let batchBytes = 0;
  // An empty source has no count. A nonempty one can insert zero rows on conflicts.
  let inserted: number | undefined;
  async function flush(): Promise<void> {
    let p = 0;
    const tuples = batch.map(row => `(${row.map(() => `$${++p}`).join(", ")})`);
    const res = await tx.run(
      `INSERT INTO ${qTable} (${qCols}) VALUES ${tuples.join(", ")} ON CONFLICT DO NOTHING`,
      batch.flat(),
    );
    inserted = (inserted ?? 0) + res.changes;
    batch.length = 0;
    batchBytes = 0;
  }

  for (const row of rows) {
    const values: PgParam[] = [];
    let rowBytes = columns.length * 4; // Length prefix for each parameter.
    for (const col of columns) {
      const value = normalizePgValue(row[col], colTypes.get(col) ?? "text", table, col);
      values.push(value);
      rowBytes += value instanceof Uint8Array ? value.byteLength
        : typeof value === "string" ? Buffer.byteLength(value, "utf8") : 16;
    }
    if (batch.length && batchBytes + rowBytes > BATCH_BYTES) await flush();
    batch.push(values);
    batchBytes += rowBytes;
    // Send an oversized row on its own before reading the next one.
    if (batch.length >= maxRows || batchBytes >= BATCH_BYTES) await flush();
  }
  if (batch.length) await flush();
  return inserted;
}

function slugifyName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function deriveShortTitle(text: string): string {
  const firstLine = text.replace(/\s+/g, " ").trim();
  if (!firstLine) return "";
  return firstLine.length <= 64 ? firstLine : `${firstLine.slice(0, 61).trimEnd()}…`;
}

function userTitle(entry: unknown): string {
  if (!isRecord(entry)) return "";
  const first = Array.isArray(entry.model) ? entry.model[0] : undefined;
  const message = isRecord(first) ? first : undefined;
  if (entry.kind !== "pi.user" && message?.role !== "user") return "";
  const content = message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.flatMap(block => isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []).join(" ")
    : "";
  return deriveShortTitle(text) || (isRecord(entry.data) && typeof entry.data.text === "string" ? deriveShortTitle(entry.data.text) : "");
}

/**
 * Canonicalizes duplicate standing character sessions in `rph_catalog_sessions` (if RPH tables exist)
 * and replaces raw `talk-<uuid>` titles with human titles from imported user entries.
 */
export async function postProcessImportedSessions(
  tx: PgTx,
  warnings: string[] = [],
): Promise<{ canonicalizedCharacters: number; autoTitledSessions: number; changedSession?: { id: string; updatedAt: number } }> {
  const hasCatalog = await tx.get<{ ok: number }>(
    "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'rph_catalog_sessions'",
  );
  if (!hasCatalog) return { canonicalizedCharacters: 0, autoTitledSessions: 0 };

  let canonicalizedCharacters = 0;
  let autoTitledSessions = 0;
  // The live catalog needs one notification after this transaction commits.
  let changedSession: { id: string; updatedAt: number } | undefined;

  // 1. Canonicalize standing character session keys & display names against `"character"` rows.
  const characters = await tx.all<{ user: string; chat: string; id: string; name: string; name_key: string }>(
    'SELECT "user", chat, id, name, name_key FROM "character"',
  );
  const byChatLookup = new Map<string, { id: string; name: string }>();
  for (const ch of characters) {
    const prefix = `${ch.user}\0${ch.chat}\0`;
    byChatLookup.set(`${prefix}${ch.id.toLowerCase()}`, { id: ch.id, name: ch.name });
    byChatLookup.set(`${prefix}character:${ch.id.toLowerCase()}`, { id: ch.id, name: ch.name });
    byChatLookup.set(`${prefix}character-${ch.id.toLowerCase()}`, { id: ch.id, name: ch.name });
    if (ch.name_key) {
      byChatLookup.set(`${prefix}${ch.name_key.toLowerCase()}`, { id: ch.id, name: ch.name });
      byChatLookup.set(`${prefix}character:${ch.name_key.toLowerCase()}`, { id: ch.id, name: ch.name });
      byChatLookup.set(`${prefix}character-${ch.name_key.toLowerCase()}`, { id: ch.id, name: ch.name });
    }
    const slug = slugifyName(ch.name);
    if (slug) {
      byChatLookup.set(`${prefix}${slug}`, { id: ch.id, name: ch.name });
      byChatLookup.set(`${prefix}character:${slug}`, { id: ch.id, name: ch.name });
      byChatLookup.set(`${prefix}character-${slug}`, { id: ch.id, name: ch.name });
    }
  }

  const hasEntries = await tx.get<{ ok: number }>(
    "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'rph_entries'",
  );
  const sessions = await tx.all<{ id: string; kind: string; title: string | null; scope: unknown; archived: boolean; updated_at: number }>(
    "SELECT id, kind, title, scope, archived, updated_at FROM rph_catalog_sessions ORDER BY updated_at DESC",
  );
  const seenCanonical = new Set<string>();
  for (const row of sessions) {
    let scope = row.scope;
    if (typeof scope === "string") {
      try {
        scope = JSON.parse(scope);
      } catch {
        warnings.push(`Could not parse scope for session ${row.id}.`);
        continue;
      }
    }
    if (!isRecord(scope)) continue;
    const { user, chat } = scope;
    if (row.kind === "standing" && typeof user === "string" && typeof chat === "string" &&
        (!scope.definition || scope.definition === "character")) {
      const rawKey = scope.key ?? scope.entity ?? row.id;
      if (typeof rawKey !== "string") continue;
      const key = rawKey.toLowerCase().replace(/^st-/, "");
      const match = byChatLookup.get(`${user}\0${chat}\0${key}`);
      if (match) {
        const canonicalKey = `character:${match.id}`;
        const dedupKey = `${user}\0${chat}\0${canonicalKey}`;
        const nextScope = { ...scope, key: canonicalKey, entity: match.id, definition: "character" };
        const nextTitle = !row.title || RAW_TITLE_RE.test(row.title) || row.title.toLowerCase().replace(/^st-/, "") === key
          ? match.name : row.title;
        // Only a newer live session can displace an active one.
        const archived = Boolean(row.archived);
        const nextArchived = archived || seenCanonical.has(dedupKey);
        if (!archived) seenCanonical.add(dedupKey);
        if (scope.key !== canonicalKey || scope.entity !== match.id || scope.definition !== "character" ||
            nextTitle !== row.title || nextArchived !== archived) {
          await tx.run(
            "UPDATE rph_catalog_sessions SET scope = ($1::text)::jsonb, title = $2, archived = $3 WHERE id = $4",
            [JSON.stringify(nextScope), nextTitle, nextArchived, row.id],
          );
          changedSession ??= { id: row.id, updatedAt: row.updated_at };
          canonicalizedCharacters++;
        }
        continue;
      }
    }

    // 2. Inspect only the first twelve durable records, preserving any human title.
    const rawTitle = (row.title ?? "").trim();
    if (!hasEntries || (rawTitle && !RAW_TITLE_RE.test(rawTitle))) continue;
    const entries = await tx.all<{ record: string }>(
      "SELECT record FROM rph_entries WHERE session_id = $1 ORDER BY id ASC LIMIT 12",
      [row.id],
    );
    for (const entry of entries) {
      let title: string;
      try {
        title = userTitle(JSON.parse(entry.record));
      } catch {
        warnings.push(`Could not parse entry JSON while auto-titling session ${row.id}.`);
        continue;
      }
      if (!title) continue;
      await tx.run("UPDATE rph_catalog_sessions SET title = $1 WHERE id = $2", [title, row.id]);
      changedSession ??= { id: row.id, updatedAt: row.updated_at };
      autoTitledSessions++;
      break;
    }
  }
  return { canonicalizedCharacters, autoTitledSessions, ...(changedSession && { changedSession }) };
}

/**
 * Performs a non-destructive, idempotent one-way import of a legacy `rpe.db` SQLite file
 * into PostgreSQL. A completed, same-size source needs no reads. An interrupted import
 * resumes only from checkpoints for the exact file digest.
 */
export async function importSqliteRpeToPostgres(options: SqliteImportOptions): Promise<SqliteImportReport> {
  const started = performance.now();
  const sourcePath = resolve(options.sqlitePath);
  const now = options.now ?? Date.now;

  function skipped(sourceBytes: number, receipt?: { source_sha256: string; counts: string; warnings: string }): SqliteImportReport {
    const counts = JSON.parse(receipt?.counts || "{}") as Record<string, number>;
    return {
      sourcePath,
      sourceSha256: receipt?.source_sha256 ?? "",
      sourceBytes,
      skipped: true,
      elapsedMs: Math.round(performance.now() - started),
      totalRows: Object.values(counts).reduce((sum, n) => sum + n, 0),
      counts,
      canonicalizedCharacters: 0,
      autoTitledSessions: 0,
      warnings: JSON.parse(receipt?.warnings || "[]") as string[],
    };
  }

  if (!existsSync(sourcePath)) return skipped(0);
  const fileSize = statSync(sourcePath).size;
  const existing = await options.db.get<{
    source_sha256: string; source_bytes: number; status: string; counts: string; warnings: string;
  }>(
    "SELECT source_sha256, source_bytes, status, counts, warnings FROM rpe_pg_migration_import WHERE source_kind = 'rpe.db' AND source_path = $1",
    [sourcePath],
  );
  if (!options.force && existing?.status === "imported" && Number(existing.source_bytes) === fileSize && existing.source_sha256.length === 64) {
    return skipped(fileSize, existing);
  }
  const { sha256, bytes } = sha256File(sourcePath);
  if (!options.force && existing?.status === "imported" && existing.source_sha256 === sha256) return skipped(bytes, existing);

  // A savepoint would keep both the checkpoints and switch authorization in the caller's transaction.
  if (options.db.inTransaction) throw new Error("SQLite import requires its own PostgreSQL transactions.");
  const lock = { lockKey: "rpe:sqlite:import" };
  const checkpointed = await options.db.tx(async tx => {
    await tx.exec(PG_MIGRATION_TABLE_DDL);
    if (options.force) {
      await tx.run("DELETE FROM rpe_pg_migration_table WHERE source_path = $1", [sourcePath]);
    } else {
      await tx.run("DELETE FROM rpe_pg_migration_table WHERE source_path = $1 AND source_sha256 <> $2", [sourcePath, sha256]);
    }
    // A failed forced import must not leave an older same-size receipt eligible for a warm skip.
    if (existing?.status === "imported") {
      await tx.run("UPDATE rpe_pg_migration_import SET status = 'importing' WHERE source_kind = 'rpe.db' AND source_path = $1", [sourcePath]);
    }
    const saved = await tx.all<{ table_name: string; row_count: number }>(
      "SELECT table_name, row_count FROM rpe_pg_migration_table WHERE source_path = $1 AND source_sha256 = $2",
      [sourcePath, sha256],
    );
    return new Map(saved.map(row => [row.table_name, Number(row.row_count)]));
  }, lock);

  const reader = openSqliteReadOnly(sourcePath);
  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  let totalRows = 0;

  try {
    const pgColRows = await options.db.all<{ table_name: string; column_name: string; data_type: string }>(
      "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'",
    );
    const pgColsByTable = new Map<string, Map<string, string>>();
    for (const r of pgColRows) {
      let map = pgColsByTable.get(r.table_name);
      if (!map) {
        map = new Map();
        pgColsByTable.set(r.table_name, map);
      }
      map.set(r.column_name, r.data_type);
    }

    const sqliteTables = reader.query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    const tablesToImport: string[] = [];
    for (const { name } of sqliteTables.iterate()) {
      if (pgColsByTable.has(name)) tablesToImport.push(name);
    }
    const sqliteCols = reader.query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)");

    for (const table of orderImportTables(tablesToImport)) {
      const saved = checkpointed.get(table);
      if (saved !== undefined) {
        if (saved >= 0) {
          counts[table] = saved;
          totalRows += saved;
        }
        continue;
      }
      const pgColMap = pgColsByTable.get(table)!;
      const sharedCols: string[] = [];
      for (const { name } of sqliteCols.iterate(table)) {
        if (pgColMap.has(name)) sharedCols.push(name);
      }
      if (sharedCols.length === 0) continue;

      const qSqliteTable = `"${table.replace(/"/g, '""')}"`;
      const qSqliteCols = sharedCols.map((c) => `"${c.replace(/"/g, '""')}"`).join(", ");
      let rows: Iterable<Record<string, unknown>>;
      try {
        rows = reader.query<Record<string, unknown>, []>(`SELECT ${qSqliteCols} FROM ${qSqliteTable}`).iterate();
      } catch (error) {
        warnings.push(`Skipped table ${table}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const inserted = await options.db.tx(async tx => {
        if (table === "switch") await tx.get("SELECT set_config('rpe.switch_command', '1', true)");
        const inserted = await importTable(tx, table, sharedCols, pgColMap, rows);
        // Commit the rows and checkpoint together. Empty sources differ from all-conflict batches.
        await tx.run(
          `INSERT INTO rpe_pg_migration_table (source_path, source_sha256, table_name, row_count, imported_at)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (source_path, source_sha256, table_name)
           DO UPDATE SET row_count = EXCLUDED.row_count, imported_at = EXCLUDED.imported_at`,
          [sourcePath, sha256, table, inserted ?? -1, now()],
        );
        return inserted;
      }, lock);
      if (inserted !== undefined) {
        counts[table] = inserted;
        totalRows += inserted;
      }
    }

    const post = await options.db.tx(async (tx) => {
      await syncRpeSequences(tx);
      const sessionCleanup = await postProcessImportedSessions(tx, warnings);
      const elapsedMs = Math.round(performance.now() - started);

      await tx.run(
        `INSERT INTO rpe_pg_migration_import (
           source_kind, source_path, source_sha256, source_bytes,
           imported_at, elapsed_ms, status, counts, warnings
         ) VALUES ($1, $2, $3, $4, $5, $6, 'imported', $7, $8)
         ON CONFLICT (source_kind, source_path) DO UPDATE SET
           source_sha256 = EXCLUDED.source_sha256,
           source_bytes = EXCLUDED.source_bytes,
           imported_at = EXCLUDED.imported_at,
           elapsed_ms = EXCLUDED.elapsed_ms,
           status = EXCLUDED.status,
           counts = EXCLUDED.counts,
           warnings = EXCLUDED.warnings`,
        [
          "rpe.db",
          sourcePath,
          sha256,
          bytes,
          now(),
          elapsedMs,
          JSON.stringify(counts),
          JSON.stringify(warnings),
        ],
      );

      await tx.run("DELETE FROM rpe_pg_migration_table WHERE source_path = $1", [sourcePath]);
      return { ...sessionCleanup, elapsedMs };
    }, lock);

    return {
      sourcePath,
      sourceSha256: sha256,
      sourceBytes: bytes,
      skipped: false,
      elapsedMs: post.elapsedMs,
      totalRows,
      counts,
      canonicalizedCharacters: post.canonicalizedCharacters,
      autoTitledSessions: post.autoTitledSessions,
      warnings,
    };
  } finally {
    reader.close();
  }
}

/** Reads recorded SQLite -> PostgreSQL import records for `GET /api/v1/status/storage`. */
export async function readPgMigrationImports(db: PgQueryable): Promise<PgMigrationImportRecord[]> {
  const rows = await db.all<{
    source_kind: string;
    source_path: string;
    source_sha256: string;
    source_bytes: number;
    imported_at: number;
    elapsed_ms: number;
    status: string;
    counts: string;
    warnings: string;
  }>("SELECT * FROM rpe_pg_migration_import ORDER BY imported_at DESC");
  return rows.map((r) => ({
    sourceKind: r.source_kind,
    sourcePath: r.source_path,
    sourceSha256: r.source_sha256,
    sourceBytes: r.source_bytes,
    importedAt: r.imported_at,
    elapsedMs: r.elapsed_ms,
    status: r.status,
    counts: JSON.parse(r.counts || "{}") as Record<string, number>,
    warnings: JSON.parse(r.warnings || "[]") as string[],
  }));
}
