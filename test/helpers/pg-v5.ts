// CORE §2.2 and RPH §7.2. One private PG 17 template per process, never a user's DATABASE_URL.
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresPool, ensurePostgresConnection } from "rp-harness";
import { ensureRpeV5Schema } from "../../src/kernel/ddl";

async function start() {
  const target = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
  const cached = join(homedir(), ".local", "share", "rpe", "pg-bin", `17.12.0-${target}`, "bin");
  const pgBinDir = process.env.RPE_PG_BIN || process.env.RPH_PG_BIN ||
    (await Bun.file(join(cached, "postgres")).exists() ? cached : undefined);
  const root = await mkdtemp(join(tmpdir(), "v5-pg-"));
  try {
    const admin = await ensurePostgresConnection({
      dataDir: root, databaseUrl: "", databaseName: "postgres", pgBinDir, pgCacheDir: join(root, "pg-bin"),
    });
    try {
      if (!admin.pgVersion?.startsWith("17.12")) throw new Error(`Expected PostgreSQL 17.12, got ${admin.pgVersion}`);
      await admin.sql`CREATE DATABASE rpe_v5_template`;
      function urlFor(name: string) {
        const url = new URL(admin.connectionUrl);
        url.pathname = "/" + name;
        return url.href;
      }
      const template = createPostgresPool(urlFor("rpe_v5_template"), { max: 1 });
      try {
        await ensureRpeV5Schema(template);
      } finally {
        await template.end();
      }
      return { admin, root, urlFor, clients: new Set<() => Promise<void>>() };
    } catch (error) {
      await admin.close();
      throw error;
    }
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

let shared: ReturnType<typeof start> | undefined;
let seq = 0;

export async function openV5TestDb(options: { maxConnections?: number } = {}) {
  const { admin, urlFor, clients } = await (shared ??= start());
  const database = `v5_test_${++seq}`;
  await admin.sql.unsafe(`CREATE DATABASE "${database}" TEMPLATE rpe_v5_template`);
  const connectionUrl = urlFor(database);
  const sql = createPostgresPool(connectionUrl, { max: options.maxConnections ?? 6 });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    try {
      await sql.end({ timeout: 1 });
      await admin.sql.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
    } finally {
      clients.delete(close);
    }
  })();
  clients.add(close);
  return { sql, database, connectionUrl, pgVersion: admin.pgVersion, close, [Symbol.asyncDispose]: close };
}

export async function closeV5TestPgCluster() {
  if (!shared) return;
  const current = shared;
  shared = undefined;
  const { clients, admin, root } = await current;
  try {
    await Promise.all([...clients].map(close => close()));
  } finally {
    await admin.close();
    await rm(root, { recursive: true, force: true });
  }
}
