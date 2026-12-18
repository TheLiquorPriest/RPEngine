// `rpe backup` (plan §4.5, 4.1.1.3 W2): one owner-only tar archive of RPE's PostgreSQL database
// (consistent `REPEATABLE READ READ ONLY` snapshot exported as JSONL or `pg_dump`) and the file tree.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync } from "node:fs";
import { chmod, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { resolvePostgresBinaries } from "rp-harness";
import type { PgDb } from "../store/postgres";
import { quotePgIdent } from "../store/postgres";
import { TarWriter, walk } from "./archive";
import type { Auth } from "./auth";
import type { DataPaths } from "./config";
import { FILES_FOLDER, loadConfig, settingsLimits } from "./config";
import { OWNER_ONLY_FILE, ownerOnlyFolder } from "./disk";
import { openRpePostgres } from "./postgres";
import { type BackupAdmission, verifyInventory } from "./retained-backup";
import { retainedBackup } from "./retained";
import type { BackupSkip } from "../shared/backup-words";

const execFileAsync = promisify(execFile);

export interface BackupMade {
  path: string;
  bytes: number;
  sha256: string;
  /** Files of the tree in it. */
  files: number;
  /** What it left out, each with its cause. */
  skipped: BackupSkip[];
}

export interface StoreCopier {
  admit?(): Promise<BackupAdmission>;
  retained?(): Promise<boolean> | boolean;
  owns(path: string): Promise<boolean> | boolean;
  copy(path: string, to: string): Promise<boolean>;
}

export function sessionOfStore(path: string): string | undefined {
  const parts = path.split("/");
  return parts.length >= 3 && parts.at(-3) === "sessions" ? parts.at(-2) : undefined;
}

export function backupName(at: number): string {
  return `rpe-backup-${new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}.tar`;
}

/** Whether a file starts with SQLite's header (for recognizing untouched legacy SQLite files). */
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
export async function isDatabase(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const head = Buffer.alloc(SQLITE_HEADER.length);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    return bytesRead === head.length && head.equals(SQLITE_HEADER);
  } finally {
    await file.close();
  }
}

/** Legacy SQLite stores are no longer held by RPE on PostgreSQL. */
export function heldStore(_path: string): boolean {
  return false;
}

/** Writes a consistent `pg_dump` (or logical JSON snapshot fallback) of PostgreSQL to `outFile`. */
async function dumpPostgresSnapshot(connectionUrl: string, db: PgDb, outFile: string): Promise<"rpe.pg.sql" | "rpe.pg.json"> {
  try {
    const bins = await resolvePostgresBinaries();
    const pgDump = join(bins.binDir, process.platform === "win32" ? "pg_dump.exe" : "pg_dump");
    if (existsSync(pgDump)) {
      const url = new URL(connectionUrl);
      const host = url.searchParams.get("host") || url.hostname || "127.0.0.1";
      const port = url.port || "5432";
      const database = url.pathname.replace(/^\//, "") || "rpe";
      const user = decodeURIComponent(url.username || "rph");
      const password = decodeURIComponent(url.password || "");
      await execFileAsync(pgDump, ["-h", host, "-p", port, "-U", user, "-d", database, "-f", outFile], {
        env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) },
        maxBuffer: 16 * 1024 * 1024,
      });
      return "rpe.pg.sql";
    }
  } catch {
    // Fall back to a consistent REPEATABLE READ READ ONLY logical JSON snapshot.
  }
  const snapshot: Record<string, unknown[]> = {};
  await db.tx(async (tx) => {
    const tables = await tx.all<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
    );
    for (const { table_name } of tables) {
      snapshot[table_name] = await tx.all(`SELECT * FROM ${quotePgIdent(table_name)}`);
    }
  }, { readOnly: true, repeatableRead: true });
  await writeFile(outFile, JSON.stringify({ format: "rpe-pg-snapshot-v1", tables: snapshot }));
  return "rpe.pg.json";
}

export async function observeBackup(
  paths: DataPaths,
  auth?: Auth,
  stores?: StoreCopier,
  existingDb?: PgDb,
) {
  const owner = auth ? auth.owner : (await loadConfig(paths, process.env)).lumiverse.user;
  const ownedPg = existingDb ? null : await openRpePostgres({ dataDir: paths.root });
  const db = existingDb ?? ownedPg!.db;
  let gate: BackupAdmission | undefined;
  try {
    const retained = await retainedBackup(db, owner);
    if (stores?.retained && (await stores.retained()) !== retained) throw new Error("unavailable");
    if (retained) {
      try { gate = await stores?.admit?.(); }
      catch { throw new Error("unavailable"); }
      if (!gate) throw new Error("unavailable");
    }
    const inventory = retained ? await verifyInventory(db, owner, paths.files, gate) : undefined;
    return {
      retained,
      inventory,
      check(skipped: readonly BackupSkip[], seen?: Set<string>) {
        if (retained && skipped.length) throw new Error("unavailable");
        inventory?.check(seen);
      },
      async close() {
        try { await ownedPg?.close(); } finally { gate?.release(); }
      },
    };
  } catch (error) {
    try { await ownedPg?.close(); } finally { gate?.release(); }
    throw error;
  }
}

/** Makes a backup archive at `out`, or in `paths.backups`, containing a consistent PostgreSQL dump + file tree. */
export async function makeBackup(
  paths: DataPaths,
  now: number,
  out?: string,
  stores?: StoreCopier,
  auth?: Auth,
  activePg?: { connectionUrl: string; db: PgDb },
): Promise<BackupMade> {
  const pgDir = join(paths.root, "pg", "data");
  const hasExternal = Boolean(process.env.RPE_DATABASE_URL || process.env.DATABASE_URL);
  if (!activePg && !existsSync(pgDir) && !hasExternal) {
    throw new Error(`There is no database at ${paths.root}: RPE has not run on this data folder yet.`);
  }
  await ownerOnlyFolder(paths.backups);
  const path = out ?? join(paths.backups, backupName(now));
  let staging: string | undefined;
  const dumpFile = join(paths.backups, `.pg-dump-${randomBytes(6).toString("hex")}`);
  let tar: TarWriter | null = null;
  let observer: Awaited<ReturnType<typeof observeBackup>> | undefined;
  let ownedPg: Awaited<ReturnType<typeof openRpePostgres>> | null = null;
  try {
    const pgConn = activePg ?? (ownedPg = await openRpePostgres({ dataDir: paths.root }), { connectionUrl: ownedPg.handle.connectionUrl, db: ownedPg.db });
    observer = await observeBackup(paths, auth, stores, pgConn.db);
    if (observer.retained) staging = await mkdtemp(join(dirname(path), ".rpe-backup-"));
    const partial = staging ? join(staging, "partial") : path;
    const pieceBytes = (await settingsLimits(paths)).database.pieceBytes;
    const made = await open(partial, "wx", OWNER_ONLY_FILE);
    await made.close();
    tar = TarWriter.open(partial, pieceBytes);
    const dumpName = await dumpPostgresSnapshot(pgConn.connectionUrl, pgConn.db, dumpFile);
    observer.check([]);
    await chmod(dumpFile, OWNER_ONLY_FILE);
    await tar.addFile(dumpName, dumpFile);
    await rm(dumpFile, { force: true });

    let files = 0;
    const seen = new Set<string>();
    const skipped: BackupSkip[] = [];
    const found = await walk(paths.files);
    for (const one of found) {
      if (resolve(paths.files, one.path) === resolve(partial)) throw new Error("unavailable");
      const name = `${FILES_FOLDER}/${one.path}`;
      if (one.link) {
        skipped.push({ path: name, cause: "link" });
        continue;
      }
      await tar.addFile(name, join(paths.files, one.path));
      files++;
    }
    const closed = await tar.close();
    await observer.inventory?.verify();
    observer.check(skipped, seen);
    if (staging) linkSync(partial, path);
    return { path, bytes: closed.bytes, sha256: closed.sha256, files, skipped };
  } catch (error) {
    await tar?.discard();
    throw error;
  } finally {
    await observer?.close();
    await ownedPg?.close();
    if (staging) await rm(staging, { recursive: true, force: true });
    await rm(dumpFile, { force: true });
  }
}
