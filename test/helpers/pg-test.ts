// Fast isolated PostgreSQL test harness (plan 4.1.1.3 W2).
// Boots one local zero-DBA PostgreSQL 17.x cluster per test process with a pre-migrated
// template database (`rpe_test_tpl`), cloning an isolated database per test in ~15 ms.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ensurePostgresConnection, type PostgresHandle, type PostgresStorageStatus } from "rp-harness";
import { ensureRpePostgresSchema, openRpePgPool, PgDb } from "../../src/store/postgres";

function findPgCtl(): string | null {
  const envDir = process.env.RPE_PG_BIN || process.env.RPH_PG_BIN;
  if (envDir) {
    const candidate = join(envDir, "pg_ctl");
    if (existsSync(candidate)) return candidate;
  }
  const cacheRoot = join(homedir(), ".local", "share", "rpe", "pg-bin");
  if (existsSync(cacheRoot)) {
    const arch = `${process.arch === "arm64" ? "aarch64" : process.arch}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
    const candidate = join(cacheRoot, `17.12.0-${arch}`, "bin", "pg_ctl");
    if (existsSync(candidate)) return candidate;
  }
  return "pg_ctl";
}

function stopClusterSync(rootDir: string): void {
  const dataDir = join(rootDir, "pg", "data");
  const pidFile = join(dataDir, "postmaster.pid");
  if (existsSync(pidFile)) {
    const pgCtl = findPgCtl();
    if (pgCtl) {
      spawnSync(pgCtl, ["stop", "-D", dataDir, "-m", "immediate", "-w", "-t", "5"], { stdio: "ignore" });
    }
    if (existsSync(pidFile)) {
      try {
        const pid = Number.parseInt(readFileSync(pidFile, "utf8").split(/\r?\n/, 1)[0] ?? "", 10);
        if (Number.isInteger(pid) && pid > 1) process.kill(pid, "SIGTERM");
      } catch {
        // Ignore already-stopped postmaster.
      }
    }
  }
  try {
    rmSync(rootDir, { recursive: true, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

interface SharedCluster {
  readonly rootDir: string;
  readonly admin: PostgresHandle;
  readonly templateDb: string;
}

let sharedPromise: Promise<SharedCluster> | null = null;
let nextSeq = 0;

function withDatabase(connectionUrl: string, database: string): string {
  const url = new URL(connectionUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function getSharedCluster(): Promise<SharedCluster> {
  if (!sharedPromise) {
    sharedPromise = (async () => {
      const rootDir = mkdtempSync(join(tmpdir(), "rpe-pg-suite-"));
      const databaseUrl = process.env.RPE_TEST_DATABASE_URL;
      const admin = await ensurePostgresConnection({
        dataDir: rootDir,
        ...(databaseUrl ? { databaseUrl } : {}),
        databaseName: "postgres",
        maxConnections: 6,
      });
      const templateDb = `rpe_tpl_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
      await admin.sql.unsafe(`CREATE DATABASE "${templateDb}"`);
      const tplUrl = withDatabase(admin.connectionUrl, templateDb);
      const tplPool = openRpePgPool(tplUrl, { max: 2 });
      const tplDb = new PgDb(tplPool, true);
      try {
        await ensureRpePostgresSchema(tplDb);
      } finally {
        await tplDb.close();
      }

      let cleaned = false;
      const cleanupSync = () => {
        if (cleaned) return;
        cleaned = true;
        if (!databaseUrl) stopClusterSync(rootDir);
        else {
          try {
            rmSync(rootDir, { recursive: true, force: true });
          } catch {
            // Ignore cleanup failure.
          }
        }
      };
      const cleanupAsync = () => {
        if (cleaned) return;
        void admin.close().catch(() => {}).finally(() => {
          cleanupSync();
        });
      };
      process.once("exit", cleanupSync);
      process.once("beforeExit", cleanupAsync);
      process.once("SIGINT", () => { cleanupSync(); process.exit(130); });
      process.once("SIGTERM", () => { cleanupSync(); process.exit(143); });

      return { rootDir, admin, templateDb };
    })();
  }
  return await sharedPromise;
}

/**
 * Stops the per-process test PostgreSQL cluster (if owned by this process) and removes its
 * temp directory. Called from `test/preload.ts` `afterAll` so every test file leaves zero
 * running `postgres` processes and zero leftovers in `TMPDIR`.
 */
export async function closeTestPgCluster(): Promise<void> {
  if (!sharedPromise) return;
  const current = sharedPromise;
  sharedPromise = null;
  try {
    const cluster = await current;
    await cluster.admin.sql.unsafe(`DROP DATABASE IF EXISTS "${cluster.templateDb}" WITH (FORCE)`).catch(() => {});
    await cluster.admin.close().catch(() => {});
    if (!process.env.RPE_TEST_DATABASE_URL) stopClusterSync(cluster.rootDir);
    else rmSync(cluster.rootDir, { recursive: true, force: true });
  } catch {
    // Ignore already-failed cluster startup.
  }
}

export interface TestPgDatabase {
  readonly db: PgDb;
  readonly database: string;
  readonly connectionUrl: string;
  readonly handle: PostgresHandle;
  close(): Promise<void>;
}

/**
 * Clones a fresh isolated PostgreSQL database containing all 134 RPE tables + 298 indexes
 * from the shared process template database (~15 ms). Call `close()` in `afterEach`/`finally`.
 */
export async function openTestPgDb(options: { maxConnections?: number } = {}): Promise<TestPgDatabase> {
  const cluster = await getSharedCluster();
  const database = `rpe_t_${process.pid}_${++nextSeq}`;
  await cluster.admin.sql.unsafe(`CREATE DATABASE "${database}" TEMPLATE "${cluster.templateDb}"`);
  const connectionUrl = withDatabase(cluster.admin.connectionUrl, database);
  const pool = openRpePgPool(connectionUrl, { max: options.maxConnections ?? 6 });
  const db = new PgDb(pool, true);
  let closed = false;

  const baseStatus = cluster.admin.status();
  const handle: PostgresHandle = {
    mode: cluster.admin.mode,
    connectionUrl,
    database,
    sql: pool,
    pgVersion: cluster.admin.pgVersion,
    socketDir: cluster.admin.socketDir,
    port: cluster.admin.port,
    status(): PostgresStorageStatus {
      return { ...baseStatus, database, status: closed ? "closed" : "healthy" };
    },
    async close(): Promise<void> {
      await close();
    },
  };

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    await db.close().catch(() => {});
    await cluster.admin.sql.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`).catch(() => {});
  }

  return { db, database, connectionUrl, handle, close };
}
