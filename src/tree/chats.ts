// Which folders a chat's levels are (plan §5): chosen once, the first time RPE meets the chat, from its
// character's name and its own, and kept in RPE's database, so a rename in Lumiverse moves nothing.
// And the tree's tables (the application's migration area `files`): those folders; every version of a
// note an agent wrote in a turn (`note_version`, Appendix B), with what the file held before and after;
// which of those versions stand in each chat's notes folder; the turn each chat's notes were last put at
// (plan §5.1, `notes.ts`); the shipped defaults an update changed; and agents' suggestions.

import type { Database } from "bun:sqlite";
import { duringCleanup, retainedSources } from "../app/retained";
import { mkdir, readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { RouteError } from "../app";
import type { AreaTables } from "../app/app";
import type { Migration } from "../app/migrations";
import { CHARACTER_FOLDERS, CHAT_FOLDERS, CHATS_FOLDER, folderFor, id8, isStandingSession, NOTE_FOLDERS, NOTES_FOLDER, SESSIONS_FOLDER, type StorageArea, WINDOWS_FOLDER, WORKSPACE_FOLDER, WORKSPACE_FOLDERS } from "./layout";
import { treeSettingsOf } from "./settings";
import { DEFAULT_ADDED_MIGRATION } from "./defaults";
import { FILE_VERSIONS_MIGRATION } from "./versions";

/** How RPE's database takes a write: the application's write queue. */
export interface TreeWrites {
  run<T>(write: (db: Database) => T, label?: string): Promise<T>;
}

export const TREE_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "chat folders and agents' writes",
    sql: `
CREATE TABLE tree_chat (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  character TEXT NOT NULL,
  folder TEXT NOT NULL,
  PRIMARY KEY (user, chat),
  UNIQUE (user, character, folder)
);
CREATE TABLE tree_write (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT NOT NULL,
  agent TEXT NOT NULL,
  path TEXT NOT NULL,
  before TEXT,
  after TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX tree_write_turn ON tree_write (user, turn);
`,
  },
  {
    version: 2,
    name: "whose level a chat's character folder is",
    // Null for a chat placed before: it neither keeps a folder for its owner nor keeps another owner out.
    sql: `
ALTER TABLE tree_chat ADD COLUMN owner TEXT;
CREATE INDEX tree_chat_owner ON tree_chat (user, owner);
`,
  },
  {
    version: 3,
    name: "notes that follow the turn",
    // A write's text after it (`text`, null for a delete and for a write recorded before this), and whether the lead dropped it. Which
    // writes stand in each chat's notes folder (`tree_applied`): every note write recorded so far stood there when it was made. The
    // turn each chat's notes were last put at (`tree_notes`): a chat with none has not been put at a turn yet, so a branch is started.
    sql: `
ALTER TABLE tree_write ADD COLUMN text TEXT;
ALTER TABLE tree_write ADD COLUMN dropped INTEGER NOT NULL DEFAULT 0;
CREATE INDEX tree_write_path ON tree_write (user, path);
CREATE TABLE tree_applied (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  write_id INTEGER NOT NULL,
  PRIMARY KEY (user, chat, write_id)
);
INSERT INTO tree_applied (user, chat, write_id) SELECT user, chat, id FROM tree_write WHERE path LIKE 'persistent-workspace/%';
CREATE TABLE tree_notes (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  PRIMARY KEY (user, chat)
);
`,
  },
  {
    version: 4,
    name: "shipped defaults an update changed",
    // By the file's path below the shipped level: its text before the update that last changed it, and when that update was laid out.
    sql: `
CREATE TABLE tree_default (
  path TEXT PRIMARY KEY,
  before TEXT NOT NULL,
  at INTEGER NOT NULL
);
`,
  },
  {
    version: 5,
    name: "agents' suggestions",
    sql: `
CREATE TABLE tree_suggestion (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  agent TEXT NOT NULL,
  path TEXT NOT NULL,
  text TEXT NOT NULL,
  reason TEXT NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL,
  decided INTEGER
);
CREATE INDEX tree_suggestion_chat ON tree_suggestion (user, chat, state);
`,
  },
  {
    version: 6,
    name: "shipped defaults an update changed carry the user",
    // The rows already there are the install's user's, given him in this same step (R-179).
    up: (db, user) => {
      db.run(`
CREATE TABLE tree_default_user (
  user TEXT NOT NULL,
  path TEXT NOT NULL,
  before TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, path)
);`);
      db.run("INSERT INTO tree_default_user (user, path, before, at) SELECT ?, path, before, at FROM tree_default", [user]);
      db.run("DROP TABLE tree_default; ALTER TABLE tree_default_user RENAME TO tree_default;");
    },
  },
  {
    version: 7,
    name: "Appendix B's names: note_version and suggestion",
    sql: `
ALTER TABLE tree_write RENAME TO note_version;
DROP INDEX tree_write_turn;
DROP INDEX tree_write_path;
CREATE INDEX note_version_turn ON note_version (user, turn);
CREATE INDEX note_version_path ON note_version (user, path);
ALTER TABLE tree_suggestion RENAME TO suggestion;
DROP INDEX tree_suggestion_chat;
CREATE INDEX suggestion_chat ON suggestion (user, chat, state);
`,
  },
  {
    version: 8,
    name: "every change an update made to a default, and when you wrote your own files",
    // `tree_default` becomes one row for each file an update changed or took away (`removed`), numbered in the order updates came (`seq`),
    // where it kept only the last change of each file. `tree_written`: when the user wrote one of their files through RPE (by its place below
    // the tree's folder), and the last `seq` there had been then, which is what says which updates came after.
    sql: `
CREATE TABLE tree_default_updates (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  path TEXT NOT NULL,
  before TEXT NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
INSERT INTO tree_default_updates (user, path, before, removed, at) SELECT user, path, before, 0, at FROM tree_default ORDER BY at;
DROP TABLE tree_default;
ALTER TABLE tree_default_updates RENAME TO tree_default;
CREATE INDEX tree_default_path ON tree_default (user, path);
CREATE TABLE tree_written (
  user TEXT NOT NULL,
  file TEXT NOT NULL,
  seen INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, file)
);
`,
  },
  {
    version: 9,
    name: "chats Lumiverse deleted, and when you last pruned",
    // `tree_chat.deleted`: when RPE heard Lumiverse delete the chat. `tree_prune`: when the user last pruned anything the Storage page offers.
    sql: `
ALTER TABLE tree_chat ADD COLUMN deleted INTEGER;
CREATE TABLE tree_prune (
  user TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
`,
  },
  {
    version: 10,
    name: "what each chat's folder takes, kept",
    // By area, as `storage.ts` measures them: kept as the tree writes and prunes, and checked against the disk (`checked`) in the background.
    sql: `
CREATE TABLE tree_size (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  notes INTEGER NOT NULL,
  turns INTEGER NOT NULL,
  sessions INTEGER NOT NULL,
  files INTEGER NOT NULL,
  checked INTEGER NOT NULL,
  PRIMARY KEY (user, chat)
);
`,
  },
  {
    version: 11,
    name: "what each chat's lasting workspace takes, kept",
    // The workspace (item 10) apart from the rest of the chat's files: a chat measured before it counts its workspace with its files until it is measured again.
    sql: `
ALTER TABLE tree_size ADD COLUMN workspace INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 12,
    name: "the tidy's last run by itself",
    // When the tidy last ran by itself (`tidy.ts`), and what it took by kind, as JSON, for the Storage page.
    sql: `
CREATE TABLE tree_tidy (
  user TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  files INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  took TEXT NOT NULL
);
`,
  },
  FILE_VERSIONS_MIGRATION,
  {
    version: 14,
    name: "the updates you settled for your own files",
    // `tree_settled`: for a file of the user's (by its place below the tree's folder, as `tree_written` names it), the last `seq` of
    // `tree_default` there had been when he settled what updates changed of the shipped file under it (took it into his file, or chose
    // to keep his as it is), and when: the file waits again only when a later update changes that shipped file (D58).
    sql: `
CREATE TABLE tree_settled (
  user TEXT NOT NULL,
  file TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, file)
);
`,
  },
  DEFAULT_ADDED_MIGRATION,
  {
    version: 16,
    name: "what each chat's standing sessions and shared windows take, kept",
    // Apart from its sessions' files and the rest of its files: every chat is measured again (`checked` 0), so none counts them with the rest.
    sql: `
ALTER TABLE tree_size ADD COLUMN standing INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tree_size ADD COLUMN windows INTEGER NOT NULL DEFAULT 0;
UPDATE tree_size SET checked = 0;
`,
  },
  {
    version: 17,
    name: "per-agent carry record, comparison report, and binary turn write versions",
    // `note_version`: `before_b64` / `text_b64` mark non-UTF8 binary file writes recorded against a turn (4.50).
    // `tree_carried`: per-agent config keys carried into agent/profile folders, keyed by level and scope folder (`""` global, `<character>`, `<character>/<chat>`).
    // `tree_carry_run`: scopes on which the install carry has already run, so post-carry edits to config files are flagged rather than overwritten.
    // `tree_carry_report`: differences found by the harness comparison (`DefinitionsApi.compareAll`) at install, surfaced on the Agents page and the first message after update.
    sql: `
ALTER TABLE note_version ADD COLUMN before_b64 INTEGER NOT NULL DEFAULT 0;
ALTER TABLE note_version ADD COLUMN text_b64 INTEGER NOT NULL DEFAULT 0;
CREATE TABLE tree_carried (
  user TEXT NOT NULL,
  level TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  key_json TEXT NOT NULL,
  value_json TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, level, scope_key, key_json)
);
CREATE INDEX tree_carried_scope ON tree_carried (user, level, scope_key);
CREATE TABLE tree_carry_run (
  user TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, scope_key)
);
CREATE TABLE tree_carry_report (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  chat TEXT,
  at INTEGER NOT NULL,
  compared INTEGER NOT NULL,
  agent TEXT NOT NULL,
  scenario TEXT NOT NULL,
  key TEXT NOT NULL,
  before_json TEXT NOT NULL,
  now_json TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX tree_carry_report_user ON tree_carry_report (user, chat, seen);
`,
  },
];

/** The tree's tables, under its one name among the migration areas: the application and the command line open them by this. */
export const TREE_TABLES = { area: "files", migrations: TREE_MIGRATIONS } as const satisfies AreaTables;

/** Lays every folder plan §5 draws at a chat's two levels: the character's guidance folders, and the chat's own, its sessions', its notes' four and its workspace's two. No file. */
async function layLevels(files: string, at: ChatFolders): Promise<void> {
  const character = join(files, CHATS_FOLDER, at.character);
  const chat = join(character, at.chat);
  const folders = [...Object.values(CHARACTER_FOLDERS).map((f) => join(character, f)), ...Object.values(CHAT_FOLDERS).map((f) => join(chat, f)), join(chat, SESSIONS_FOLDER), ...NOTE_FOLDERS.map((f) => join(chat, NOTES_FOLDER, f)), ...WORKSPACE_FOLDERS.map((f) => join(chat, WORKSPACE_FOLDER, f))];
  await Promise.all(folders.map((folder) => mkdir(folder, { recursive: true })));
}

/** An id as a folder name keeps it whole: its letters and digits, lower case. */
function wholeId(id: string): string {
  return id.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

/** The first of `short`, `long`, `long-2`, `long-3` … that `taken` does not hold. */
function firstFree(short: string, long: string, taken: (folder: string) => boolean): string {
  if (!taken(short)) return short;
  if (!taken(long)) return long;
  let n = 2;
  while (taken(`${long}-${n}`)) n++;
  return `${long}-${n}`;
}

/** What a chat's folders are named for: its character (or group), and the chat itself. */
export interface ChatNames {
  /** The character or group whose level the chat sits in, by its id and name; null for a chat with none (Lumiverse's temporary chat). */
  character: { id: string; name: string } | null;
  chat: { name: string };
}

/** A chat's two folder names, under the tree's `chats/`. */
export interface ChatFolders {
  character: string;
  chat: string;
}

/** Lumiverse's own names for a chat and its character, as the adapter reads them: null for one Lumiverse does not have. */
export interface ChatNamesRead {
  chat(chat: string): Promise<{ name: string; character: string | null } | null>;
  character(id: string): Promise<{ id: string; name: string } | null>;
}

/**
 * The one way a chat RPE knows by Lumiverse's id gets its folders (plan §5): placed by Lumiverse's own names for it and its character,
 * by whatever needs them first (its first turn, a job started in it, a file or a setting written at its level or its character's, the
 * Files page's read of it), laid with every folder its levels hold and no file. A chat placed already keeps the folders it was placed
 * in, and every folder its levels hold now is laid there again where it is missing: one an earlier layout did not draw (the lasting
 * workspace) or one that went. Each is made where it is not, by its path alone, so nothing of the chat's is walked, moved or written,
 * and Lumiverse is not asked. A chat Lumiverse does not have gets none, and neither does any while RPE cannot reach Lumiverse to read
 * its names: both are refused in words.
 */
export function chatPlacer(chats: TreeChats, reads: () => ChatNamesRead | null): (user: string, chat: string) => Promise<ChatFolders> {
  return async (user, chat) => {
    const known = chats.folders(user, chat);
    if (known !== null) return await chats.laid(known);
    const at = reads();
    if (at === null) throw new RouteError(503, "RPE is not connected to Lumiverse, so it cannot make that chat's folder yet: try again once it is.");
    const lv = await at.chat(chat);
    if (lv === null) throw new RouteError(404, "Lumiverse has no such chat of yours, so RPE makes no folder for it.");
    const character = lv.character === null ? null : await at.character(lv.character);
    return await chats.place(user, chat, { character: character === null ? null : { id: character.id, name: character.name }, chat: { name: lv.name } });
  };
}

export class TreeChats {
  constructor(
    private readonly db: Database,
    private readonly writes: TreeWrites,
    private readonly files: string,
  ) {}

  retainsTurnFiles(user: string, chat: string, session?: string): boolean {
    return retainedSources(this.db, user, chat, "files")
      || (session !== undefined && retainedSources(this.db, user, chat, "session", session));
  }

  duringCleanup<T>(user: string, remove: () => Promise<T>): Promise<T> {
    return duringCleanup(this.db, user, remove);
  }

  /** The chat's folders; null for a chat not placed yet. */
  folders(user: string, chat: string): ChatFolders | null {
    const row = this.db.query<{ character: string; folder: string }, [string, string]>("SELECT character, folder FROM tree_chat WHERE user = ? AND chat = ?").get(user, chat);
    return row === null ? null : { character: row.character, chat: row.folder };
  }

  /** The chat's levels' limits on its suggestions (`suggestions.maxOpen`, `suggestions.decidedKept`), as its config files set them; the defaults for a chat not placed. */
  async suggestionLimits(user: string, chat: string): Promise<{ openMost: number; decidedKept: number }> {
    const at = this.folders(user, chat);
    const s = await treeSettingsOf({ files: this.files, character: at?.character ?? null, chat: at?.chat ?? null });
    return { openMost: s.suggestionsOpenMost, decidedKept: s.suggestionsDecidedKept };
  }

  /** When RPE's record of each of the chat's turns says it began, by the id's first letters a turn folder's name holds (`id8`); none where the store keeps no turns here. */
  turnsBegun(user: string, chat: string): Map<string, number> {
    const stored = this.db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'turn'").get()?.n === 1;
    if (!stored) return new Map();
    return new Map(this.db.query<{ id: string; created: number }, [string, string]>("SELECT id, created FROM turn WHERE user = ? AND chat = ?").all(user, chat).map((t) => [id8(t.id), t.created]));
  }

  /** Every chat placed for the user, each with when RPE heard that Lumiverse deleted it (null while it has not). */
  placed(user: string): { chat: string; character: string; folder: string; deleted: number | null }[] {
    return this.db.query<{ chat: string; character: string; folder: string; deleted: number | null }, [string]>("SELECT chat, character, folder, deleted FROM tree_chat WHERE user = ? ORDER BY chat").all(user);
  }

  /**
   * Lumiverse deleted the chat (RPE heard it, or found it gone at its reconcile): its sessions' files go, and it is marked deleted from
   * `at`. Its other files stay, listed on the Storage page as a deleted chat's, to be pruned when the user asks; so do its standing
   * sessions (each folder whole: its record, its inbox, its kept windows) and its scenes' shared windows (`sessions/<id>/windows/`),
   * which go with the rest of the chat at his press alone. The sessions in `going` (of a turn or a job of the chat still under way)
   * stay too, whole, so what they go on writing lands after their first lines and not in a file begun again without them; they are
   * the deleted chat's files like the rest. A chat RPE never placed has nothing here, and a chat already marked keeps its first mark.
   */
  async deleted(user: string, chat: string, at: number, going: ReadonlySet<string> = new Set()): Promise<void> {
    const folders = this.folders(user, chat);
    if (folders === null) return;
    await this.writes.run((db) => {
      db.run("UPDATE tree_chat SET deleted = ? WHERE user = ? AND chat = ? AND deleted IS NULL", [at, user, chat]);
      // What the folder took is not what it took: the Storage page measures it again.
      db.run("DELETE FROM tree_size WHERE user = ? AND chat = ?", [user, chat]);
    }, "marking a deleted chat");
    const sessions = join(this.files, CHATS_FOLDER, folders.character, folders.chat, SESSIONS_FOLDER);
    await this.duringCleanup(user, async () => {
      for (const name of await readdir(sessions).catch(() => [] as string[])) {
        if (going.has(name) || isStandingSession(name) || this.retainsTurnFiles(user, chat, name)) continue;
        const folder = join(sessions, name);
        const inside = await readdir(folder).catch(() => null);
        if (inside === null || !inside.includes(WINDOWS_FOLDER)) await rm(folder, { recursive: true, force: true });
        else for (const entry of inside) if (entry !== WINDOWS_FOLDER) await rm(join(folder, entry), { recursive: true, force: true });
      }
      await rmdir(sessions).catch(() => undefined);
    });
  }

  /** What each chat's folder takes, by area, as kept (`tree_size`), with when each was last checked against the disk. A chat measured never has no entry. */
  sizesKept(user: string): Map<string, { areas: Record<StorageArea, number>; checked: number }> {
    return new Map(
      this.db
        .query<{ chat: string; checked: number } & Record<StorageArea, number>, [string]>("SELECT chat, notes, workspace, turns, sessions, standing, windows, files, checked FROM tree_size WHERE user = ?")
        .all(user)
        .map((r) => [r.chat, { areas: { notes: r.notes, workspace: r.workspace, turns: r.turns, sessions: r.sessions, standing: r.standing, windows: r.windows, files: r.files }, checked: r.checked }]),
    );
  }

  /** Keeps what a chat's folder takes by area, as just measured on the disk. */
  async keepSizes(user: string, chat: string, areas: Record<StorageArea, number>, checked: number): Promise<void> {
    await this.writes.run((db) => {
      db.run("INSERT OR REPLACE INTO tree_size (user, chat, notes, workspace, turns, sessions, standing, windows, files, checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [user, chat, areas.notes, areas.workspace, areas.turns, areas.sessions, areas.standing, areas.windows, areas.files, checked]);
    }, "keeping what a chat's folder takes");
  }

  /** A file of the chat grew by `delta` bytes (shrank, when negative): the kept size of its area follows, for a chat whose sizes are kept. */
  async grew(user: string, chat: string, area: StorageArea, delta: number): Promise<void> {
    if (delta === 0) return;
    await this.writes.run((db) => {
      db.run(`UPDATE tree_size SET ${area} = MAX(0, ${area} + ?) WHERE user = ? AND chat = ?`, [delta, user, chat]);
    }, "keeping what a chat's folder takes");
  }

  /** A placed chat's folders, with every folder its levels hold laid where it is missing (`chatPlacer`). */
  async laid(at: ChatFolders): Promise<ChatFolders> {
    await layLevels(this.files, at);
    return at;
  }

  /**
   * The chat's folders, chosen the first time it is placed, and laid with every folder its levels hold (again at each placing,
   * should one have gone). A character's level is chosen once and kept, so its chats sit together after a rename; a chat with no
   * character sits in a level of its own, named for the chat. Two characters, or two chats of a character, whose names and ids'
   * first letters agree are told apart by the whole id.
   */
  async place(user: string, chat: string, names: ChatNames): Promise<ChatFolders> {
    const known = this.folders(user, chat);
    if (known !== null) return await this.laid(known);
    const level = names.character ?? { id: chat, name: names.chat.name };
    const owner = names.character === null ? `chat:${chat}` : `character:${names.character.id}`;
    const chosen = await this.writes.run((db) => {
      const again = db.query<{ character: string; folder: string }, [string, string]>("SELECT character, folder FROM tree_chat WHERE user = ? AND chat = ?").get(user, chat);
      if (again !== null) return { character: again.character, chat: again.folder };
      const kept = db.query<{ character: string }, [string, string]>("SELECT character FROM tree_chat WHERE user = ? AND owner = ? LIMIT 1").get(user, owner);
      const othersLevel = (folder: string): boolean => db.query<{ n: number }, [string, string, string]>("SELECT count(*) AS n FROM tree_chat WHERE user = ? AND character = ? AND owner IS NOT NULL AND owner <> ?").get(user, folder, owner)?.n !== 0;
      const character = kept?.character ?? firstFree(folderFor(level.name, level.id), `${folderFor(level.name, level.id)}-${wholeId(level.id)}`, othersLevel);
      const taken = (folder: string): boolean => db.query<{ n: number }, [string, string, string]>("SELECT count(*) AS n FROM tree_chat WHERE user = ? AND character = ? AND folder = ?").get(user, character, folder)?.n !== 0;
      const short = folderFor(names.chat.name, chat);
      const folder = firstFree(short, `${short}-${wholeId(chat)}`, taken);
      db.run("INSERT INTO tree_chat (user, chat, character, folder, owner) VALUES (?, ?, ?, ?, ?)", [user, chat, character, folder, owner]);
      return { character, chat: folder };
    }, "placing a chat's folders");
    await layLevels(this.files, chosen);
    return chosen;
  }
}
