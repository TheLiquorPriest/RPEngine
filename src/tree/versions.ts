// Earlier versions of the user's own files (plan §5.2, §14 Files): each save of a file of his through the Files routes keeps the text the
// file held before it, in a table of the files area (`file_version`), and the file's last text is kept when he deletes it. Each file keeps
// the newest versions the setting `files.versionsKept` allows (`~`: every one). A file is named by its place below the tree's folder, as
// `tree_written` names it, so its versions stay with it wherever a chat's view names it. A deleted file's versions are kept unless he
// says in the delete that they go too, and are listed by that name (`gone`). Notes an agent wrote have their own versions
// (`notes.ts`), and the shipped files their updates (`defaults.ts`); these are only the user's own files, as he wrote them.

import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { Migration } from "../app/migrations";
import type { TreeWrites } from "./chats";

/**
 * The files area's table of earlier versions: one row for each text a file held before a save, by its time (`at`, made one past the
 * newest where two fall in the same millisecond, so a time names one version of a file), with the text's SHA-256 and size as a read of the
 * file gives them. Numbered 13 so that it follows the steps of the branches merged before it (11 and 12).
 */
export const FILE_VERSIONS_MIGRATION: Migration = {
  version: 13,
  name: "earlier versions of your own files",
  sql: `
CREATE TABLE file_version (
  user TEXT NOT NULL,
  file TEXT NOT NULL,
  at INTEGER NOT NULL,
  hash TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (user, file, at)
);
`,
};

/** What a file held, as a version keeps it: the text, its SHA-256 as a read of the file gives it, and its size in bytes. */
export interface HeldText {
  text: string;
  hash: string;
  bytes: number;
}

/** A file's bytes as a version keeps them: the text, and the hash and size of the bytes themselves. */
export function heldOf(data: Uint8Array): HeldText {
  return { text: Buffer.from(data).toString("utf8"), hash: createHash("sha256").update(data).digest("hex"), bytes: data.byteLength };
}

/** One earlier version of a file, as the list gives it: when it was the file's text (the time the save that replaced it was made), its size and its hash. */
export interface FileVersionRow {
  at: number;
  bytes: number;
  hash: string;
}

/** A file that has versions kept, by its place below the tree's folder, with how many and when the newest was kept. */
export interface VersionedFile {
  file: string;
  versions: number;
  last: number;
}

export interface FileVersionsDeps {
  db: Database;
  /** How RPE's database takes a write: the application's write queue. */
  writes: TreeWrites;
  now(): number;
}

export class FileVersions {
  readonly #d: FileVersionsDeps;

  constructor(deps: FileVersionsDeps) {
    this.#d = deps;
  }

  /**
   * Keeps `held`, what the file `file` held before a save (or a delete), as its newest version, then lets go of the oldest past `kept`
   * (null: none is let go; 0: none is kept at all, and the versions it had go). A text the file's newest version already is, is kept once.
   */
  async keep(user: string, file: string, held: HeldText, kept: number | null): Promise<void> {
    await this.#d.writes.run((db) => {
      if (kept !== 0) {
        const newest = db.query<{ at: number; hash: string }, [string, string]>("SELECT at, hash FROM file_version WHERE user = ? AND file = ? ORDER BY at DESC LIMIT 1").get(user, file);
        if (newest?.hash !== held.hash) db.run("INSERT INTO file_version (user, file, at, hash, bytes, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", [user, file, Math.max(this.#d.now(), (newest?.at ?? 0) + 1), held.hash, held.bytes, held.text]);
      }
      if (kept !== null) db.run("DELETE FROM file_version WHERE user = ?1 AND file = ?2 AND at NOT IN (SELECT at FROM file_version WHERE user = ?1 AND file = ?2 ORDER BY at DESC LIMIT ?3)", [user, file, kept]);
    }, "keeping an earlier version of a file");
  }

  /** A file's versions, the newest first. */
  list(user: string, file: string): FileVersionRow[] {
    return this.#d.db.query<FileVersionRow, [string, string]>("SELECT at, bytes, hash FROM file_version WHERE user = ? AND file = ? ORDER BY at DESC").all(user, file);
  }

  /** One version of a file by its time, with its text; null when the file has none at that time. */
  read(user: string, file: string, at: number): (FileVersionRow & { text: string }) | null {
    return this.#d.db.query<FileVersionRow & { text: string }, [string, string, number]>("SELECT at, bytes, hash, text FROM file_version WHERE user = ? AND file = ? AND at = ?").get(user, file, at);
  }

  /** Every file that has versions kept, by name. */
  files(user: string): VersionedFile[] {
    return this.#d.db.query<VersionedFile, [string]>("SELECT file, count(*) AS versions, max(at) AS last FROM file_version WHERE user = ? GROUP BY file ORDER BY file").all(user);
  }

  /** Lets go of a file's versions, or, for a folder (`under`), of every version of every file in it. */
  async drop(user: string, file: string, under: boolean): Promise<void> {
    await this.#d.writes.run((db) => {
      if (under) db.run("DELETE FROM file_version WHERE user = ?1 AND substr(file, 1, length(?2) + 1) = ?2 || '/'", [user, file]);
      else db.run("DELETE FROM file_version WHERE user = ?1 AND file = ?2", [user, file]);
    }, "letting go of a file's earlier versions");
  }
}
