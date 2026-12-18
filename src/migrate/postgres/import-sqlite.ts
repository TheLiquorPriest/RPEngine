// Non-destructive one-way SQLite (`rpe.db`) -> PostgreSQL importer (plan 4.1.1.3 W2, D168/D170).
// Opens `rpe.db` strictly `{ readonly: true }` (`?immutable=1` fallback), imports all 11 areas in
// FK-safe order, syncs every BIGSERIAL sequence, canonicalizes duplicate standing character keys,
// auto-titles `talk-<uuid>` sessions, and writes an atomic `rpe_pg_migration_import` marker.

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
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
  /** Force re-check even when the marker matches the file SHA-256 (default `false`). */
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
const BATCH_ROWS = 400;

function sha256File(path: string): { sha256: string; bytes: number } {
  const bytes = statSync(path).size;
  const hash = createHash("sha256");
  hash.update(readFileSync(path));
  return { sha256: hash.digest("hex"), bytes };
}

/** Opens a legacy SQLite database strictly read-only, falling back to `immutable=1` if `-wal`/`-shm` cannot be created. */
export function openSqliteReadOnly(sqlitePath: string): Database {
  try {
    const reader = new Database(sqlitePath, { readonly: true });
    // Probe read access right away so unreadable WAL states fall back cleanly.
    reader.query("SELECT 1 FROM sqlite_master LIMIT 1").get();
    return reader;
  } catch {
    const uri = `file:${encodeURI(resolve(sqlitePath))}?mode=ro&immutable=1`;
    return new Database(uri, { readonly: true });
  }
}

function orderImportTables(tables: string[]): string[] {
  const parents = tables.filter((t) => !CHILD_FK_TABLES.has(t)).sort();
  const children = tables.filter((t) => CHILD_FK_TABLES.has(t)).sort();
  return [...parents, ...children];
}

function normalizePgValue(value: unknown, pgType: string): PgParam {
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
    return value;
  }
  return String(value);
}

async function importTableBatch(
  tx: PgTx,
  table: string,
  columns: readonly string[],
  colTypes: ReadonlyMap<string, string>,
  rows: readonly Record<string, unknown>[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const qTable = quotePgIdent(table);
  const qCols = columns.map(quotePgIdent).join(", ");
  // Keep total bind parameters safely below PostgreSQL's 65,535 parameter limit.
  const maxRows = Math.max(1, Math.min(BATCH_ROWS, Math.floor(60_000 / Math.max(1, columns.length))));
  let inserted = 0;
  for (let offset = 0; offset < rows.length; offset += maxRows) {
    const slice = rows.slice(offset, offset + maxRows);
    const values: PgParam[] = [];
    const tuples: string[] = [];
    let p = 1;
    for (const row of slice) {
      const placeholders: string[] = [];
      for (const col of columns) {
        placeholders.push(`$${p++}`);
        values.push(normalizePgValue(row[col], colTypes.get(col) ?? "text"));
      }
      tuples.push(`(${placeholders.join(", ")})`);
    }
    const res = await tx.run(
      `INSERT INTO ${qTable} (${qCols}) VALUES ${tuples.join(", ")} ON CONFLICT DO NOTHING`,
      values,
    );
    inserted += res.changes;
  }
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

/**
 * Canonicalizes duplicate standing character sessions in `rph_catalog_sessions` (if RPH tables exist)
 * and replaces raw `talk-<uuid>` titles with human titles from imported `talk` or `rph_entries` rows.
 */
async function postProcessImportedSessions(
  tx: PgTx,
  warnings: string[],
): Promise<{ canonicalizedCharacters: number; autoTitledSessions: number }> {
  const hasCatalog = await tx.get<{ ok: number }>(
    "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'rph_catalog_sessions'",
  );
  if (!hasCatalog) return { canonicalizedCharacters: 0, autoTitledSessions: 0 };

  let canonicalizedCharacters = 0;
  let autoTitledSessions = 0;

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

  const sessions = await tx.all<{ id: string; kind: string; title: string | null; scope_json: string; archived: number; updated_at: number }>(
    "SELECT id, kind, title, scope_json, archived, updated_at FROM rph_catalog_sessions ORDER BY updated_at DESC",
  );
  const seenCanonical = new Set<string>();
  for (const row of sessions) {
    let scope: Record<string, string> = {};
    try {
      const parsed = JSON.parse(row.scope_json);
      if (parsed && typeof parsed === "object") scope = parsed as Record<string, string>;
    } catch {
      continue;
    }
    const user = scope.user;
    const chat = scope.chat;
    if (row.kind === "standing" && user && chat) {
      const rawKey = scope.key ?? scope.entity ?? row.id;
      const match = byChatLookup.get(`${user}\0${chat}\0${rawKey.toLowerCase()}`);
      if (match) {
        const canonicalKey = `character:${match.id}`;
        const dedupKey = `${user}\0${chat}\0${canonicalKey}`;
        const nextScope = { ...scope, key: canonicalKey, entity: match.id, definition: scope.definition ?? "character" };
        const needsScopeUpdate = scope.key !== canonicalKey || scope.entity !== match.id;
        const needsTitleUpdate = !row.title || RAW_TITLE_RE.test(row.title) || row.title.toLowerCase() === rawKey.toLowerCase();
        const nextTitle = needsTitleUpdate ? match.name : row.title;
        const shouldArchiveDup = seenCanonical.has(dedupKey) && row.archived === 0;
        seenCanonical.add(dedupKey);
        if (needsScopeUpdate || nextTitle !== row.title || shouldArchiveDup) {
          await tx.run(
            "UPDATE rph_catalog_sessions SET scope_json = $1, title = $2, archived = $3 WHERE id = $4",
            [JSON.stringify(nextScope), nextTitle ?? match.name, shouldArchiveDup ? 1 : row.archived, row.id],
          );
          canonicalizedCharacters++;
        }
      }
    }

    // 2. Auto-title raw `talk-<uuid>` / untitled sessions from the first user message in `rph_entries`.
    const rawTitle = (row.title ?? "").trim();
    if (!rawTitle || RAW_TITLE_RE.test(rawTitle) || (RAW_TITLE_RE.test(row.id) && rawTitle === row.id)) {
      let humanTitle = "";
      const hasEntries = await tx.get<{ ok: number }>(
        "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'rph_entries'",
      );
      if (hasEntries) {
        const firstEntries = await tx.all<{ data_json: string }>(
          "SELECT data_json FROM rph_entries WHERE session_id = $1 AND kind = 'pi.message' ORDER BY id ASC LIMIT 8",
          [row.id],
        ).catch(() => []);
        for (const entry of firstEntries) {
          try {
            const parsed = JSON.parse(entry.data_json) as { role?: string; content?: unknown };
            if (parsed.role && parsed.role !== "user") continue;
            if (typeof parsed.content === "string") {
              humanTitle = deriveShortTitle(parsed.content);
            } else if (Array.isArray(parsed.content)) {
              const textBlock = parsed.content.find((b) => b && typeof b === "object" && (b as { type?: string }).type === "text") as { text?: string } | undefined;
              if (textBlock?.text) humanTitle = deriveShortTitle(textBlock.text);
            }
            if (humanTitle) break;
          } catch {
            warnings.push(`Could not parse entry JSON while auto-titling session ${row.id}.`);
          }
        }
      }
      if (humanTitle) {
        await tx.run("UPDATE rph_catalog_sessions SET title = $1 WHERE id = $2", [humanTitle, row.id]);
        autoTitledSessions++;
      }
    }
  }

  return { canonicalizedCharacters, autoTitledSessions };
}

/**
 * Performs a non-destructive, idempotent one-way import of a legacy `rpe.db` SQLite file
 * into PostgreSQL. Restarts skip re-import in `< 1 ms` once the file SHA-256 is recorded.
 */
export async function importSqliteRpeToPostgres(options: SqliteImportOptions): Promise<SqliteImportReport> {
  const started = performance.now();
  const sourcePath = resolve(options.sqlitePath);
  const now = options.now ?? Date.now;

  if (!existsSync(sourcePath)) {
    return {
      sourcePath,
      sourceSha256: "",
      sourceBytes: 0,
      skipped: true,
      elapsedMs: Math.round(performance.now() - started),
      totalRows: 0,
      counts: {},
      canonicalizedCharacters: 0,
      autoTitledSessions: 0,
      warnings: [],
    };
  }

  const { sha256, bytes } = sha256File(sourcePath);

  if (!options.force) {
    const existing = await options.db.get<{
      source_sha256: string;
      status: string;
      counts: string;
      warnings: string;
    }>(
      "SELECT source_sha256, status, counts, warnings FROM rpe_pg_migration_import WHERE source_kind = 'rpe.db' AND source_path = $1",
      [sourcePath],
    );
    if (existing && existing.status === "imported" && existing.source_sha256 === sha256) {
      const counts = JSON.parse(existing.counts || "{}") as Record<string, number>;
      const totalRows = Object.values(counts).reduce((sum, n) => sum + n, 0);
      return {
        sourcePath,
        sourceSha256: sha256,
        sourceBytes: bytes,
        skipped: true,
        elapsedMs: Math.round(performance.now() - started),
        totalRows,
        counts,
        canonicalizedCharacters: 0,
        autoTitledSessions: 0,
        warnings: JSON.parse(existing.warnings || "[]") as string[],
      };
    }
  }

  const reader = openSqliteReadOnly(sourcePath);
  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  let totalRows = 0;

  try {
    const sqliteTables = reader
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((r) => r.name);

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

    const tablesToImport = orderImportTables(sqliteTables.filter((t) => pgColsByTable.has(t)));

    const post = await options.db.tx(async (tx) => {
      for (const table of tablesToImport) {
        const pgColMap = pgColsByTable.get(table)!;
        const sqliteCols = reader
          .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)")
          .all(table)
          .map((c) => c.name);
        const sharedCols = sqliteCols.filter((c) => pgColMap.has(c));
        if (sharedCols.length === 0) continue;

        const qSqliteTable = `"${table.replace(/"/g, '""')}"`;
        const qSqliteCols = sharedCols.map((c) => `"${c.replace(/"/g, '""')}"`).join(", ");
        let rows: Record<string, unknown>[];
        try {
          rows = reader.query<Record<string, unknown>, []>(`SELECT ${qSqliteCols} FROM ${qSqliteTable}`).all();
        } catch (error) {
          warnings.push(`Skipped table ${table}: ${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        if (rows.length === 0) continue;

        const inserted = await importTableBatch(tx, table, sharedCols, pgColMap, rows);
        counts[table] = inserted;
        totalRows += inserted;
      }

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

      return { ...sessionCleanup, elapsedMs };
    }, { lockKey: "rpe:sqlite:import" });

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
