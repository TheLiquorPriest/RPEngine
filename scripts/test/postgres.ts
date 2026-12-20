// CORE §2.2, RPH §7.2 and PM §3. Prepare a single quiescent template before
// starting the test processes. Never use the application's DATABASE_URL.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createPostgresPool, resolvePostgresBinaries } from "rp-harness";
import { ensureRpeV5Schema } from "../../src/kernel/ddl";

const execute = promisify(execFile);
export const TEMPLATE = "rpe_v5_template";

export function testDatabaseUrl(connectionUrl: string, database: string) {
  const url = new URL(connectionUrl);
  url.pathname = "/" + database;
  return url.href;
}

export function testPgBin() {
  const target = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
  const cached = join(homedir(), ".local/share/rpe/pg-bin", "17.12.0-" + target, "bin");
  return process.env.RPE_PG_BIN || process.env.RPH_PG_BIN ||
    (existsSync(join(cached, "postgres")) ? cached : undefined);
}

export async function createTestTemplate(sql: ReturnType<typeof createPostgresPool>, connectionUrl: string) {
  await sql`CREATE DATABASE ${sql.identifier(TEMPLATE)} TEMPLATE template0`;
  try {
    const pool = createPostgresPool(testDatabaseUrl(connectionUrl, TEMPLATE), { max: 1 });
    try {
      // The schema transaction includes RPH's pgvector probe and optional install.
      await ensureRpeV5Schema(pool);
    } finally { await pool.end(); }
    await sql`ALTER DATABASE ${sql.identifier(TEMPLATE)} ALLOW_CONNECTIONS false`;
  } catch (error) {
    await sql`DROP DATABASE ${sql.identifier(TEMPLATE)}`;
    throw error;
  }
}

async function withTemplate<T>(connectionUrl: string, run: (env: Record<string, string>) => Promise<T>) {
  const sql = createPostgresPool(connectionUrl, { max: 1 });
  let created = false;
  try {
    const [version] = await sql`SHOW server_version`;
    if (!version.server_version.startsWith("17.")) throw new Error("Expected PostgreSQL 17, got " + version.server_version);
    const [limits] = await sql`SHOW max_connections`;
    if (!(Number(limits.max_connections) >= 250)) throw new Error("Test PostgreSQL needs max_connections >= 250");
    const [existing] = await sql`SELECT datallowconn, numbackends FROM pg_database JOIN pg_stat_database
      ON datid = oid WHERE pg_database.datname = ${TEMPLATE}`;
    if (existing && (existing.datallowconn || existing.numbackends !== 0)) {
      throw new Error(TEMPLATE + " must have connections disabled and no active sessions");
    }
    if (!existing) {
      await createTestTemplate(sql, connectionUrl);
      created = true;
    }
    console.log(`PostgreSQL ${version.server_version}, max_connections=${limits.max_connections}, template=${TEMPLATE}`);
    return await run({ RPE_TEST_DATABASE_URL: connectionUrl });
  } finally {
    try {
      if (created) await sql`DROP DATABASE ${sql.identifier(TEMPLATE)}`;
    } finally { await sql.end(); }
  }
}

async function loopbackPort() {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  await new Promise<void>(resolve => listener.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("Cannot reserve a PostgreSQL port");
  return address.port;
}

export async function withTestDatabase<T>(start: boolean, run: (env: Record<string, string>) => Promise<T>) {
  if (!start) return run({});
  const configured = process.env.RPE_TEST_DATABASE_URL?.trim();
  if (configured) return withTemplate(configured, run);

  // RPH's local launcher fixes the server at 100. Its maxConnections option
  // only sizes the client pool. Use its resolved PG 17 tools for this suite.
  const root = mkdtempSync(join(tmpdir(), "rpe-test-pg-"));
  const data = join(root, "data");
  try {
    const bins = await resolvePostgresBinaries({ pgBinDir: testPgBin(), cacheDir: join(root, "pg-bin") });
    if (bins.major !== 17) throw new Error("Expected PostgreSQL 17, got " + bins.version);
    const socket = process.platform !== "win32" && Buffer.byteLength(join(root, ".s.PGSQL.5432")) <= 96;
    const port = socket ? 5432 : await loopbackPort();
    const url = socket ? "postgres://rph@localhost/postgres?host=" + encodeURIComponent(root)
      : `postgres://rph@127.0.0.1:${port}/postgres`;
    await execute(bins.initdb, ["-D", data, "--encoding=UTF8", "--locale=C", "--auth=trust", "--username=rph",
      "-c", "max_connections=250", "-c", "shared_buffers=32MB", "-c", "port=" + port,
      "-c", "listen_addresses=" + (socket ? "" : "127.0.0.1"), "-c", "unix_socket_directories=" + (socket ? root : "")]);
    try {
      await execute(bins.pgCtl, ["-D", data, "-w", "-l", join(root, "postgres.log"), "start"]);
      return await withTemplate(url, run);
    } finally {
      if (existsSync(join(data, "postmaster.pid"))) await execute(bins.pgCtl, ["-D", data, "-w", "-m", "fast", "stop"]);
    }
  } finally {
    if (!existsSync(join(data, "postmaster.pid"))) rmSync(root, { recursive: true, force: true });
  }
}
