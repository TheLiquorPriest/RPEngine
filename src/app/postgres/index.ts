// Zero-DBA PostgreSQL lifecycle for RPE (plan 4.1.1.3 W2, D168/D170).
// Shares one PostgreSQL cluster & database between RPE and embedded RPH (`rp-harness`),
// resolving `DATABASE_URL` / `RPE_DATABASE_URL` or auto-managing `<dataDir>/pg` on a 0o700
// Unix socket with SHA-256-verified cached portable PG binaries under `~/.local/share/rpe/pg-bin/`.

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

export type { PostgresHandle, PostgresProgress, PostgresStorageStatus };
