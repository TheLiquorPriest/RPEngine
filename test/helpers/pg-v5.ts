// CORE §2.2 and RPH §7.2. Clone the runner's PG 17 template, or own one for a direct bun test.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresPool, ensurePostgresConnection } from "rp-harness";
import { createTestTemplate, TEMPLATE, testDatabaseUrl, testPgBin } from "../../scripts/test/postgres";

async function privateAdmin() {
  const root = await mkdtemp(join(tmpdir(), "v5-pg-"));
  try {
    const admin = await ensurePostgresConnection({
      dataDir: root, databaseUrl: "", databaseName: "postgres", maxConnections: 1, pgBinDir: testPgBin(), pgCacheDir: join(root, "pg-bin"),
    });
    if (!admin.pgVersion?.startsWith("17.12")) {
      await admin.close();
      throw new Error(`Expected PostgreSQL 17.12, got ${admin.pgVersion}`);
    }
    return {
      sql: admin.sql, pgVersion: admin.pgVersion, connectionUrl: admin.connectionUrl,
      async close() {
        try { await admin.close(); }
        finally { await rm(root, { recursive: true, force: true }); }
      },
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

async function sharedAdmin(connectionUrl: string) {
  const sql = createPostgresPool(connectionUrl, { max: 1 });
  const close = () => sql.end({ timeout: 1 });
  try {
    const [row] = await sql<{ version: string }[]>`SELECT current_setting('server_version') AS version`;
    if (!row?.version.startsWith("17.")) throw new Error(`Expected PostgreSQL 17, got ${row?.version}`);
    return { sql, pgVersion: row.version, connectionUrl, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function start() {
  const external = process.env.RPE_TEST_DATABASE_URL?.trim();
  const admin = external ? await sharedAdmin(external) : await privateAdmin();
  try {
    if (!external) await createTestTemplate(admin.sql, admin.connectionUrl);
    return { admin, clients: new Set<() => Promise<void>>() };
  } catch (error) {
    await admin.close();
    throw error;
  }
}

let shared: ReturnType<typeof start> | undefined;
let seq = 0;

async function cloneDatabase() {
  const { admin, clients } = await (shared ??= start());
  const database = `v5_test_${process.pid}_${++seq}`;
  const connectionUrl = testDatabaseUrl(admin.connectionUrl, database);
  const { sql: control } = admin;
  // Register cleanup before awaiting the clone, and only drop a database we created.
  const created = control`CREATE DATABASE ${control.identifier(database)} TEMPLATE ${control.identifier(TEMPLATE)}`;
  let pool: ReturnType<typeof createPostgresPool> | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    try {
      await created;
      try { await pool?.end({ timeout: 1 }); }
      finally { await control`DROP DATABASE ${control.identifier(database)} WITH (FORCE)`; }
    } finally {
      clients.delete(close);
    }
  })();
  clients.add(close);
  try {
    await created;
    return {
      database, connectionUrl, pgVersion: admin.pgVersion, close, [Symbol.asyncDispose]: close,
      connect(max: number) {
        return pool ??= createPostgresPool(connectionUrl, { max });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function openV5TestDb(options: { maxConnections?: number } = {}) {
  const { connect, ...db } = await cloneDatabase();
  try {
    return { ...db, sql: connect(options.maxConnections ?? 6) };
  } catch (error) {
    await db.close();
    throw error;
  }
}

// The server owns its connections. The preload's afterAll drops the clone,
// keeping its URL valid across server restarts within the fixture.
export async function createTestServerDatabaseUrl(): Promise<string> {
  if (!process.env.RPE_TEST_DATABASE_URL?.trim()) return "";
  return (await cloneDatabase()).connectionUrl;
}

export async function closeV5TestPgCluster() {
  if (!shared) return;
  const current = shared;
  shared = undefined;
  const { clients, admin } = await current;
  try {
    const results = await Promise.allSettled([...clients].map(dispose => dispose()));
    const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, "Failed to close test databases");
  } finally {
    await admin.close();
  }
}
