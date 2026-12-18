// Zero-DBA PostgreSQL lifecycle for RPE (plan 4.1.1.3 W2, D168/D170).
// Shares one PostgreSQL cluster & database between RPE and embedded RPH (`rp-harness`),
// resolving `DATABASE_URL` / `RPE_DATABASE_URL` or auto-managing `<dataDir>/pg` on a 0o700
// Unix socket with SHA-256-verified cached portable PG binaries under `~/.local/share/rpe/pg-bin/`.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ensurePostgresConnection,
  type PostgresHandle,
  type PostgresProgress,
  type PostgresStorageStatus,
} from "rp-harness";
import { ensureRpePostgresSchema, openRpePgPool, PgDb } from "../../store/postgres";

export interface OpenRpePostgresOptions {
  /** RPE's data folder (`paths.root`); local cluster lives under `<dataDir>/pg`. */
  dataDir: string;
  /** External PostgreSQL URL (overrides `RPE_DATABASE_URL` / `DATABASE_URL`). */
  databaseUrl?: string;
  /** Explicit PostgreSQL bin directory (overrides `RPE_PG_BIN` / `RPH_PG_BIN`). */
  pgBinDir?: string;
  /** Portable PostgreSQL binary cache directory (default `~/.local/share/rpe/pg-bin/`). */
  pgCacheDir?: string;
  /** Database name on the local cluster (default `"rpe"`). */
  databaseName?: string;
  /** Max pooled connections for RPE's own OID-20-aware pool (default `16`). */
  maxConnections?: number;
  /** Reuse an already-open `PostgresHandle` (for tests or shared cluster runs). */
  pg?: PostgresHandle;
  /** Progress callback during first-boot portable binary download or cluster init. */
  onProgress?: (progress: PostgresProgress) => void;
}

export interface RpePostgresRuntime {
  /** Shared RPH-compatible `PostgresHandle` passed straight into `createRphDaemon({ pg })`. */
  readonly handle: PostgresHandle;
  /** RPE's own OID-20-aware `PgDb` pool on the exact same cluster/database. */
  readonly db: PgDb;
  /** Whether this runtime owns `handle` and should close the cluster on shutdown. */
  readonly ownsHandle: boolean;
  /** Current storage health snapshot for `GET /api/v1/status/storage`. */
  status(): PostgresStorageStatus;
  /** Acquires a session-level PostgreSQL advisory lock (non-blocking). */
  tryAdvisoryLock(key: string): Promise<boolean>;
  /** Releases a previously acquired session-level PostgreSQL advisory lock. */
  releaseAdvisoryLock(key: string): Promise<void>;
  /** Closes RPE's pool and (when owned) gracefully stops the local PostgreSQL cluster. */
  close(): Promise<void>;
}

/**
 * Opens (or connects to) RPE's PostgreSQL backend, applies the canonical 11-area schema,
 * and returns a runtime handle shared cleanly with embedded RPH.
 */
export async function openRpePostgres(options: OpenRpePostgresOptions): Promise<RpePostgresRuntime> {
  const ownsHandle = !options.pg;
  const databaseUrl = options.databaseUrl ?? process.env.RPE_DATABASE_URL ?? process.env.DATABASE_URL;
  const pgBinDir = options.pgBinDir ?? process.env.RPE_PG_BIN ?? process.env.RPH_PG_BIN;
  const handle = options.pg ?? await ensurePostgresConnection({
    dataDir: options.dataDir,
    ...(databaseUrl ? { databaseUrl } : {}),
    ...(pgBinDir ? { pgBinDir } : {}),
    ...(options.pgCacheDir ? { pgCacheDir: options.pgCacheDir } : {}),
    databaseName: options.databaseName ?? "rpe",
    onProgress: options.onProgress,
  });

  const pool = openRpePgPool(handle.connectionUrl, { max: options.maxConnections ?? 16 });
  const db = new PgDb(pool, true);
  let closed = false;

  try {
    await ensureRpePostgresSchema(db);
  } catch (error) {
    await db.close().catch(() => {});
    if (ownsHandle) await handle.close().catch(() => {});
    throw error;
  }

  return {
    handle,
    db,
    ownsHandle,
    status(): PostgresStorageStatus {
      return handle.status();
    },
    async tryAdvisoryLock(key: string): Promise<boolean> {
      const row = await db.get<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [key]);
      return row?.locked === true;
    },
    async releaseAdvisoryLock(key: string): Promise<void> {
      await db.get("SELECT pg_advisory_unlock(hashtext($1))", [key]);
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await db.close();
      } finally {
        if (ownsHandle) await handle.close();
      }
    },
  };
}

function liveClusterUrl(pgData: string, databaseName: string): string | null {
  const pidFile = join(pgData, "postmaster.pid");
  if (!existsSync(pidFile)) return null;
  let lines: string[];
  try {
    lines = readFileSync(pidFile, "utf8").split(/\r?\n/);
  } catch {
    return null;
  }
  const pid = Number(lines[0]?.trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
  } catch {
    return null;
  }
  const port = Number(lines[3]?.trim()) || 5432;
  const socketDir = lines[4]?.trim() || "";
  if (socketDir && socketDir.startsWith("/")) {
    return `postgresql://rph@localhost:${port}/${encodeURIComponent(databaseName)}?host=${encodeURIComponent(socketDir)}`;
  }
  const listen = lines[5]?.trim() || "127.0.0.1";
  const host = listen === "*" ? "127.0.0.1" : listen;
  return `postgresql://rph@${host}:${port}/${encodeURIComponent(databaseName)}`;
}

/**
 * Opens a read-only handle to an already-initialized RPE PostgreSQL database without creating a new
 * cluster, running DDL, or stopping an already-running cluster. Returns `null` when no external URL
 * is configured and `<dataDir>/pg/data/PG_VERSION` does not exist yet.
 */
export async function openExistingRpePostgres(options: {
  dataDir: string;
  databaseUrl?: string;
  pgBinDir?: string;
  pgCacheDir?: string;
  databaseName?: string;
  env?: Record<string, string | undefined>;
}): Promise<{ db: PgDb; close(): Promise<void> } | null> {
  const databaseName = options.databaseName ?? "rpe";
  const databaseUrl = options.databaseUrl ?? options.env?.RPE_DATABASE_URL ?? options.env?.DATABASE_URL ?? process.env.RPE_DATABASE_URL ?? process.env.DATABASE_URL;
  if (databaseUrl) {
    const pool = openRpePgPool(databaseUrl, { max: 2, idleTimeout: 5 });
    const db = new PgDb(pool, true);
    return { db, close: () => db.close() };
  }
  const pgData = join(resolve(options.dataDir), "pg", "data");
  if (!existsSync(join(pgData, "PG_VERSION"))) return null;
  const liveUrl = liveClusterUrl(pgData, databaseName);
  if (liveUrl) {
    const pool = openRpePgPool(liveUrl, { max: 2, idleTimeout: 5, connectTimeout: 5 });
    const db = new PgDb(pool, true);
    try {
      await db.get("SELECT 1");
      return { db, close: () => db.close() };
    } catch {
      await db.close().catch(() => {});
    }
  }
  const pgBinDir = options.pgBinDir ?? options.env?.RPE_PG_BIN ?? options.env?.RPH_PG_BIN ?? process.env.RPE_PG_BIN ?? process.env.RPH_PG_BIN;
  const handle = await ensurePostgresConnection({
    dataDir: options.dataDir,
    ...(pgBinDir ? { pgBinDir } : {}),
    ...(options.pgCacheDir ? { pgCacheDir: options.pgCacheDir } : {}),
    databaseName,
  });
  const pool = openRpePgPool(handle.connectionUrl, { max: 2, idleTimeout: 5 });
  const db = new PgDb(pool, true);
  let closed = false;
  return {
    db,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await db.close();
      } finally {
        await handle.close();
      }
    },
  };
}

export type { PostgresHandle, PostgresProgress, PostgresStorageStatus };
