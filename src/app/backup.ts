// `rpe backup` (plan §4.5): one archive of the database and the file tree, made while RPE runs. SQLite
// copies the database itself, whole and consistent with the log's committed pages, and the copy and
// every file of the tree go into one plain tar (archive.ts), each streamed from the disk a piece at a
// time, which `tar -xf` restores on any machine. A database in the tree (RPH's store of each root
// session, its log `-wal` beside it) is copied by SQLite the same way, in its own name, and its log and
// shared-memory file are left out: the copy holds what they held. A store the running app holds open
// (RPH's seat holds it alone) cannot be read by anyone else: it is left out, with its session and why,
// and the backup goes on; what it does not hold is said first wherever a backup is made or asked about.
// The archive is readable by its owner alone and is never written over.

import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { TarWriter, walk } from "./archive";
import type { DataPaths } from "./config";
import { DATABASE_FILE, FILES_FOLDER, settingsLimits } from "./config";
import { OWNER_ONLY_FILE, ownerOnlyFolder } from "./disk";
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

/** The session a store of the tree is RPH's database of: the folder `sessions/<session>/` it sits in. */
export function sessionOfStore(path: string): string | undefined {
  const parts = path.split("/");
  return parts.length >= 3 && parts.at(-3) === "sessions" ? parts.at(-2) : undefined;
}

/** The archive's name for a time: `rpe-backup-20261113T120000Z.tar`. */
export function backupName(at: number): string {
  return `rpe-backup-${new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}.tar`;
}

/** Makes the archive at `out`, or in the backups folder under a name from the time. */
export async function makeBackup(paths: DataPaths, now: number, out?: string): Promise<BackupMade> {
  if (!existsSync(paths.database)) throw new Error(`There is no database at ${paths.database}: RPE has not run on this data folder yet.`);
  await ownerOnlyFolder(paths.backups);
  const path = out ?? join(paths.backups, backupName(now));
  // Made first, empty and private: the archive is never another's to read, and never written over one.
  const made = await open(path, "wx", OWNER_ONLY_FILE);
  await made.close();
  const copy = join(paths.backups, `.copy-${randomBytes(6).toString("hex")}.db`);
  let tar: TarWriter | null = null;
  try {
    if (!vacuumInto(paths.database, copy)) throw new Error(`RPE's database at ${paths.database} is held alone by another process, so it cannot be read: nothing was backed up.`);
    tar = TarWriter.open(path, (await settingsLimits(paths)).database.pieceBytes);
    await tar.addFile(DATABASE_FILE, copy);
    await rm(copy, { force: true });
    let files = 0;
    const skipped: BackupSkip[] = [];
    const found = await walk(paths.files);
    const present = new Set(found.map((f) => f.path));
    for (const one of found) {
      const name = `${FILES_FOLDER}/${one.path}`;
      if (one.link) {
        skipped.push({ path: name, cause: "link" });
        continue;
      }
      const log = one.path.match(/^(.*)-(?:wal|shm)$/);
      if (log !== null && present.has(log[1] as string)) continue;
      if (await isDatabase(join(paths.files, one.path))) {
        if (!vacuumInto(join(paths.files, one.path), copy)) {
          await rm(copy, { force: true });
          const session = sessionOfStore(one.path);
          skipped.push({ path: name, cause: "held", ...(session !== undefined ? { session } : {}) });
          continue;
        }
        await tar.addFile(name, copy);
        await rm(copy, { force: true });
      } else await tar.addFile(name, join(paths.files, one.path));
      files++;
    }
    const closed = await tar.close();
    return { path, bytes: closed.bytes, sha256: closed.sha256, files, skipped };
  } catch (error) {
    // Given up whole: the writer is closed and what it wrote removed, or the empty file made above is.
    if (tar === null) await rm(path, { force: true });
    else await tar.discard();
    throw error;
  } finally {
    await rm(copy, { force: true });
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
