// CORE §2.2 and RPH §7.2. One private PG 17 template per process, never a user's DATABASE_URL.
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresPool, ensurePostgresConnection } from "rp-harness";
import { ensureRpeV5Schema } from "../../src/kernel/ddl";

async function privateAdmin() {
  const target = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
  const cached = join(homedir(), ".local", "share", "rpe", "pg-bin", `17.12.0-${target}`, "bin");
  const pgBinDir = process.env.RPE_PG_BIN || process.env.RPH_PG_BIN ||
    (await Bun.file(join(cached, "postgres")).exists() ? cached : undefined);
  const root = await mkdtemp(join(tmpdir(), "v5-pg-"));
  try {
    const admin = await ensurePostgresConnection({
      dataDir: root, databaseUrl: "", databaseName: "postgres", pgBinDir, pgCacheDir: join(root, "pg-bin"),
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
  const sql = createPostgresPool(connectionUrl, { max: 2 });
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
  const { sql } = admin;
  const template = external ? `rpe_v5_tpl_${process.pid}_${crypto.randomUUID().replaceAll("-", "")}` : "rpe_v5_template";
  const prefix = external ? `v5_test_${process.pid}_` : "v5_test_";
  function urlFor(name: string) {
    const url = new URL(admin.connectionUrl);
    url.pathname = "/" + name;
    return url.href;
  }
  let created = false;
  async function close() {
    try {
      if (external && created) await sql`DROP DATABASE ${sql.identifier(template)} WITH (FORCE)`;
    } finally { await admin.close(); }
  }
  try {
    await sql`CREATE DATABASE ${sql.identifier(template)}`;
    created = true;
    const pool = createPostgresPool(urlFor(template), { max: 1 });
    try { await ensureRpeV5Schema(pool); }
    finally { await pool.end(); }
    return { admin, template, prefix, urlFor, clients: new Set<() => Promise<void>>(), close };
  } catch (error) {
    await close();
    throw error;
  }
}

let shared: ReturnType<typeof start> | undefined;
let seq = 0;

export async function openV5TestDb(options: { maxConnections?: number } = {}) {
  const { admin, template, prefix, urlFor, clients } = await (shared ??= start());
  const database = `${prefix}${++seq}`;
  const connectionUrl = urlFor(database);
  const { sql: control } = admin;
  // Register cleanup before awaiting the clone, and only drop a database we created.
  const created = control`CREATE DATABASE ${control.identifier(database)} TEMPLATE ${control.identifier(template)}`;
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
    pool = createPostgresPool(connectionUrl, { max: options.maxConnections ?? 6 });
    return { sql: pool, database, connectionUrl, pgVersion: admin.pgVersion, close, [Symbol.asyncDispose]: close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function closeV5TestPgCluster() {
  if (!shared) return;
  const current = shared;
  shared = undefined;
  const { clients, close } = await current;
  try {
    const results = await Promise.allSettled([...clients].map(dispose => dispose()));
    const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, "Failed to close test databases");
  } finally {
    await close();
  }
}
