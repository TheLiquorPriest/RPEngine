// `rpe backup` (plan §4.5): one archive of the database and the file tree, made while RPE runs. SQLite
// copies the database itself, whole and consistent with the log's committed pages, and the copy and
// every file of the tree go into one plain tar (archive.ts), each streamed from the disk a piece at a
// time, which `tar -xf` restores on any machine. A database in the tree (RPH's store of each root
// session, its log `-wal` beside it) goes in as a consistent copy in its own name, its log and
// shared-memory file left out: the copy holds what they held. Inside the running app each session's
// store is copied by RPH (`stores`), through the connection that holds it open where one does, between
// two of its transactions; any other database, or every one where RPE is stopped, is copied by SQLite
// here. A store some other process holds alone cannot be read from here: it is left out, with its
// session and why, only for a store without retained evidence. What it does not hold is said first wherever a backup is
// made or asked about. The archive is readable by its owner alone and is never written over.

import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync } from "node:fs";
import { chmod, mkdtemp, open, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { TarWriter, walk } from "./archive";
import type { Auth } from "./auth";
import type { DataPaths } from "./config";
import { DATABASE_FILE, FILES_FOLDER, loadConfig, settingsLimits } from "./config";
import { OWNER_ONLY_FILE, ownerOnlyFolder } from "./disk";
import { type BackupAdmission, verifyInventory } from "./retained-backup";
import { retainedBackup } from "./retained";
import type { BackupSkip } from "../shared/backup-words";

export interface BackupMade {
  path: string;
  bytes: number;
  sha256: string;
  /** Files of the tree in it. */
  files: number;
  /** What it left out, each with its cause. */
  skipped: BackupSkip[];
}

/** How the running app copies its sessions' stores: through RPH, which copies one it holds open through the connection that holds it. */
export interface StoreCopier {
  /** Hold the shared admission gate over the verified account inventory until publication. */
  admit?(): Promise<BackupAdmission>;
  /** Detect replacement by a different database before the observer opened. */
  retained?(): boolean;
  /** Whether the database at `path` (below the tree's folder) is the store of a root session RPH may hold. */
  owns(path: string): boolean;
  /** A consistent copy of that store, written at `to` (which must not exist yet): true; false where RPH holds no store there. */
  copy(path: string, to: string): Promise<boolean>;
}

/** The session a store of the tree is RPH's database of: the folder `sessions/<session>/` it sits in. */
export function sessionOfStore(path: string): string | undefined {
  const parts = path.split("/");
  return parts.length >= 3 && parts.at(-3) === "sessions" ? parts.at(-2) : undefined;
}

/** The archive's name for a time: `rpe-backup-20261113T120000Z.tar`. */
export function backupName(at: number): string {
  return `rpe-backup-${new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}.tar`;
}

/** Copies a schema-2 backup without opening it in SQLite, copies harness-owned stores through RPH (`stores.copy`), and vacuums remaining SQLite files safely. */
const SCHEMA_2_BACKUP = "rph.schema-2.sqlite";

/** A read-only observer on one connection across the separate SQLite copies.
 * A commit during that interval invalidates a retained cut, including when the
 * first intent was written after we started. No transaction spans a file read. */
export async function observeBackup(paths: DataPaths, auth?: Auth, stores?: StoreCopier) {
  const owner = auth ? auth.owner : (await loadConfig(paths, process.env)).lumiverse.user;
  const db = new Database(paths.database, { readonly: true });
  let gate: BackupAdmission | undefined;
  try {
    const version = () => db.query<{ data_version: number }, []>("PRAGMA data_version").get()?.data_version;
    const start = version();
    const retained = retainedBackup(db, owner);
    if (stores?.retained && stores.retained() !== retained) throw new Error("unavailable");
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
        if ((start === undefined || start !== version()) && (retained || retainedBackup(db, owner))) throw new Error("unresolved");
      },
      close() { try { db.close(); } finally { gate?.release(); } },
    };
  } catch (error) {
    try { db.close(); } finally { gate?.release(); }
    throw error;
  }
}

/** Makes the archive at `out`, or in the backups folder under a name from the time; inside the running app, its sessions' stores copied through `stores`. */
export async function makeBackup(paths: DataPaths, now: number, out?: string, stores?: StoreCopier, auth?: Auth): Promise<BackupMade> {
  if (!existsSync(paths.database)) throw new Error(`There is no database at ${paths.database}: RPE has not run on this data folder yet.`);
  await ownerOnlyFolder(paths.backups);
  const path = out ?? join(paths.backups, backupName(now));
  let staging: string | undefined;
  const copy = join(paths.backups, `.copy-${randomBytes(6).toString("hex")}.db`);
  let tar: TarWriter | null = null;
  let observer: Awaited<ReturnType<typeof observeBackup>> | undefined;
  try {
    observer = await observeBackup(paths, auth, stores);
    // A crash or refusal must never leave a partial journal at a restorable name.
    // Keep the old exclusive-create path on volumes without retained records.
    if (observer.retained) staging = await mkdtemp(join(dirname(path), ".rpe-backup-"));
    const partial = staging ? join(staging, "partial") : path;
    const pieceBytes = (await settingsLimits(paths)).database.pieceBytes;
    const made = await open(partial, "wx", OWNER_ONLY_FILE);
    await made.close();
    tar = TarWriter.open(partial, pieceBytes);
    if (!vacuumInto(paths.database, copy)) throw new Error(`RPE's database at ${paths.database} is held alone by another process, so it cannot be read: nothing was backed up.`);
    observer.check([]);
    await chmod(copy, OWNER_ONLY_FILE);
    await tar.addFile(DATABASE_FILE, copy);
    await rm(copy, { force: true });
    let files = 0;
    const seen = new Set<string>();
    const skipped: BackupSkip[] = [];
    const found = await walk(paths.files);
    const present = new Set(found.map((f) => f.path));
    for (const one of found) {
      if (resolve(paths.files, one.path) === resolve(partial)) throw new Error("unavailable");
      const name = `${FILES_FOLDER}/${one.path}`;
      if (one.link) {
        skipped.push({ path: name, cause: "link" });
        continue;
      }
      const log = one.path.match(/^(.*)-(?:wal|shm)$/);
      if (log?.[1] && present.has(log[1])) continue;
      if (observer.retained && log?.[1] && basename(log[1]) === "rph.sqlite") throw new Error("unavailable");
      if (basename(one.path) === SCHEMA_2_BACKUP) {
        await tar.addFile(name, join(paths.files, one.path));
      } else if (await isDatabase(join(paths.files, one.path))) {
        const disk = join(paths.files, one.path);
        const owned = stores?.owns(one.path);
        if (observer.retained && basename(one.path) === "rph.sqlite") {
          if (!owned || !observer.inventory?.has(one.path)) throw new Error("unavailable");
          observer.check(skipped);
        }
        const copied = stores && owned ? await stores.copy(one.path, copy) : vacuumInto(disk, copy);
        if (!copied) {
          await rm(copy, { force: true });
          const session = sessionOfStore(one.path);
          skipped.push({ path: name, cause: "held", ...(session !== undefined ? { session } : {}) });
          continue;
        }
        if (observer.retained && !(await isDatabase(copy))) throw new Error("unavailable");
        if (basename(one.path) === "rph.sqlite") seen.add(one.path);
        await chmod(copy, OWNER_ONLY_FILE);
        await tar.addFile(name, copy);
        await rm(copy, { force: true });
        await rm(`${copy}.telemetry`, { force: true });
      } else {
        if (observer.retained && /^rph\.sqlite(?:-wal|-shm)?$/.test(basename(one.path))) throw new Error("unavailable");
        await tar.addFile(name, join(paths.files, one.path));
      }
      files++;
    }
    const closed = await tar.close();
    await observer.inventory?.verify();
    // No yield between the final admission/commit check and publication.
    observer.check(skipped, seen);
    if (staging) linkSync(partial, path);
    return { path, bytes: closed.bytes, sha256: closed.sha256, files, skipped };
  } catch (error) {
    await tar?.discard();
    throw error;
  } finally {
    observer?.close();
    if (staging) await rm(staging, { recursive: true, force: true });
    await rm(copy, { force: true });
    await rm(`${copy}.telemetry`, { force: true });
  }
}

/** What every SQLite database file begins with. */
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");

/** Whether the file at `path` is a SQLite database, by its first bytes. */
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

/** Whether SQLite refused for a lock another connection holds alone. */
function isHeld(error: unknown): boolean {
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  return code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED") || (error instanceof Error && /database is locked|SQLITE_BUSY/i.test(error.message));
}

/**
 * A whole, consistent copy of the SQLite database at `from`, written at `to`, read while others may be writing it: true. False where a
 * connection holds it alone (RPH's seat over a session's store), so nothing else can read it; any other failure is thrown.
 */
function vacuumInto(from: string, to: string): boolean {
  let db: Database | undefined;
  try {
    db = new Database(from, { readonly: true });
    db.run("VACUUM INTO ?", [to]);
    return true;
  } catch (error) {
    if (isHeld(error)) return false;
    throw error;
  } finally {
    db?.close();
  }
}

/** Whether the store at `path` is held alone by a connection now, so a backup made now would leave it out. */
export function heldStore(path: string): boolean {
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    db.query("SELECT count(*) FROM sqlite_master").get();
    return false;
  } catch (error) {
    if (isHeld(error)) return true;
    throw error;
  } finally {
    db?.close();
  }
}
