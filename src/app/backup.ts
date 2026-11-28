// `rpe backup` (plan §4.5): one archive of the database and the file tree, made while RPE runs. SQLite
// copies the database itself, whole and consistent with the log's committed pages, and the copy and
// every file of the tree go into one plain tar (archive.ts), each streamed from the disk a piece at a
// time, which `tar -xf` restores on any machine. A database in the tree (RPH's of each root session,
// which may be open and written while the archive is made, its log `-wal` beside it, or opened while
// it is read) is copied by SQLite the same way, in its own name, and its log and shared-memory file
// are left out: the copy holds what they held. The archive is readable by its owner alone and is never
// written over.

import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { TarWriter, walk } from "./archive";
import type { DataPaths } from "./config";
import { DATABASE_FILE, FILES_FOLDER, settingsLimits } from "./config";
import { OWNER_ONLY_FILE, ownerOnlyFolder } from "./disk";

export interface BackupMade {
  path: string;
  bytes: number;
  sha256: string;
  /** Files of the tree in it. */
  files: number;
  /** Links in the tree, which are left out: a backup holds what is in the folder, not what a link points to. */
  skipped: string[];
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
    vacuumInto(paths.database, copy);
    tar = TarWriter.open(path, (await settingsLimits(paths)).database.pieceBytes);
    await tar.addFile(DATABASE_FILE, copy);
    await rm(copy, { force: true });
    let files = 0;
    const skipped: string[] = [];
    const found = await walk(paths.files);
    const present = new Set(found.map((f) => f.path));
    for (const one of found) {
      const name = `${FILES_FOLDER}/${one.path}`;
      if (one.link) {
        skipped.push(name);
        continue;
      }
      const log = one.path.match(/^(.*)-(?:wal|shm)$/);
      if (log !== null && present.has(log[1] as string)) continue;
      if (await isDatabase(join(paths.files, one.path))) {
        vacuumInto(join(paths.files, one.path), copy);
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
async function isDatabase(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const head = Buffer.alloc(SQLITE_HEADER.length);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    return bytesRead === head.length && head.equals(SQLITE_HEADER);
  } finally {
    await file.close();
  }
}

/** A whole, consistent copy of the SQLite database at `from`, written at `to`, read while others may be writing it. */
function vacuumInto(from: string, to: string): void {
  const db = new Database(from, { readonly: true });
  try {
    db.run("VACUUM INTO ?", [to]);
  } finally {
    db.close();
  }
}
