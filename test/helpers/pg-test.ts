// Fast isolated PostgreSQL test harness (plan 4.1.1.3 W2).
// Boots one local zero-DBA PostgreSQL 17.x cluster per test process with a pre-migrated
// template database (`rpe_test_tpl`), cloning an isolated database per test in ~15 ms.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensurePostgresConnection, type PostgresHandle, type PostgresStorageStatus } from "rp-harness";
import { ensureRpePostgresSchema, openRpePgPool, PgDb } from "../../src/store/postgres";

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
      const stopPidSync = () => {
        if (cleaned) return;
        cleaned = true;
        try {
          const pidFile = join(rootDir, "pg", "data", "postmaster.pid");
          const pid = Number(readFileSync(pidFile, "utf8").split("\n")[0]?.trim());
          if (Number.isInteger(pid) && pid > 0) {
            try { process.kill(pid, "SIGTERM"); } catch {}
          }
        } catch {}
        try {
          rmSync(rootDir, { recursive: true, force: true });
        } catch {}
      };
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        void admin.close().catch(() => {}).finally(() => {
          rmSync(rootDir, { recursive: true, force: true });
        });
      };
      process.once("exit", stopPidSync);
      process.once("beforeExit", cleanup);
      process.once("SIGINT", () => { stopPidSync(); process.exit(130); });
      process.once("SIGTERM", () => { stopPidSync(); process.exit(143); });

      return { rootDir, admin, templateDb };
    })();
  }
  return await sharedPromise;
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
