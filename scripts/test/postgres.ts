// CORE §2.2 and PM §3. Reuse an explicit test cluster or lend one
// private PostgreSQL 17 cluster to this run, including its retries.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export async function withTestDatabase<T>(start: boolean, run: (env: Record<string, string>) => Promise<T>) {
  const configured = process.env.RPE_TEST_DATABASE_URL;
  if (configured) return run({ RPE_TEST_DATABASE_URL: configured });
  if (!start) return run({});
  const { ensurePostgresConnection } = await import("rp-harness");
  const target = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
  const cached = join(homedir(), ".local/share/rpe/pg-bin", "17.12.0-" + target, "bin");
  const pgBinDir = process.env.RPE_PG_BIN || process.env.RPH_PG_BIN ||
    (existsSync(join(cached, "postgres")) ? cached : undefined);
  const dataDir = mkdtempSync(join(tmpdir(), "rpe-test-pg-"));
  try {
    const pg = await ensurePostgresConnection({
      databaseUrl: "", databaseName: "postgres", dataDir, pgBinDir, pgCacheDir: join(dataDir, "pg-bin"), maxConnections: 250,
    });
    try {
      if (!pg.pgVersion?.startsWith("17.")) throw new Error("Expected PostgreSQL 17, got " + pg.pgVersion);
      return await run({ RPE_TEST_DATABASE_URL: pg.connectionUrl });
    } finally {
      await pg.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}
