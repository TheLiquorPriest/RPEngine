// Which folders a chat's levels are (plan §5): chosen once, the first time RPE meets the chat, from its
// character's name and its own, and kept in RPE's database, so a rename in Lumiverse moves nothing.
// And the tree's tables (the application's migration area `files`): those folders; every version of a
// note an agent wrote in a turn (`note_version`, Appendix B), with what the file held before and after;
// which of those versions stand in each chat's notes folder; the turn each chat's notes were last put at
// (plan §5.1, `notes.ts`); the shipped defaults an update changed; and agents' suggestions.

import type { PgDb, PgTx } from "../app";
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
  run<T>(write: (tx: PgTx) => Promise<T> | T, label?: string): Promise<T>;
}

/** Version metadata for the `files` area; all 15 tables are created by `ensureRpePostgresSchema`. */
export const TREE_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "chat folders and agents' writes" },
  { version: 2, name: "whose level a chat's character folder is" },
  { version: 3, name: "notes that follow the turn" },
  { version: 4, name: "shipped defaults an update changed" },
  { version: 5, name: "agents' suggestions" },
  { version: 6, name: "shipped defaults an update changed carry the user" },
  { version: 7, name: "Appendix B's names: note_version and suggestion" },
  { version: 8, name: "every change an update made to a default, and when you wrote your own files" },
  { version: 9, name: "chats Lumiverse deleted, and when you last pruned" },
  { version: 10, name: "what each chat's folder takes, kept" },
  { version: 11, name: "what each chat's lasting workspace takes, kept" },
  { version: 12, name: "the tidy's last run by itself" },
  FILE_VERSIONS_MIGRATION,
  { version: 14, name: "the updates you settled for your own files" },
  DEFAULT_ADDED_MIGRATION,
  { version: 16, name: "what each chat's standing sessions and shared windows take, kept" },
  { version: 17, name: "per-agent carry record, comparison report, and binary turn write versions" },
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
    const known = await chats.folders(user, chat);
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
    private readonly db: PgDb,
    private readonly writes: TreeWrites,
    private readonly files: string,
  ) {}

  async retainsTurnFiles(user: string, chat: string, session?: string): Promise<boolean> {
    if (await retainedSources(this.db, user, chat, "files")) return true;
    return session !== undefined && (await retainedSources(this.db, user, chat, "session", session));
  }

  duringCleanup<T>(user: string, remove: () => Promise<T>): Promise<T> {
    return duringCleanup(this.db, user, remove);
  }

  /** The chat's folders; null for a chat not placed yet. */
  async folders(user: string, chat: string): Promise<ChatFolders | null> {
    const row = await this.db.get<{ character: string; folder: string }>(
      'SELECT "character", folder FROM tree_chat WHERE "user" = $1 AND chat = $2',
      [user, chat],
    );
    return row === null ? null : { character: row.character, chat: row.folder };
  }

  /** The chat's levels' limits on its suggestions (`suggestions.maxOpen`, `suggestions.decidedKept`), as its config files set them; the defaults for a chat not placed. */
  async suggestionLimits(user: string, chat: string): Promise<{ openMost: number; decidedKept: number }> {
    const at = await this.folders(user, chat);
    const s = await treeSettingsOf({ files: this.files, character: at?.character ?? null, chat: at?.chat ?? null });
    return { openMost: s.suggestionsOpenMost, decidedKept: s.suggestionsDecidedKept };
  }

  /** When RPE's record of each of the chat's turns says it began, by the id's first letters a turn folder's name holds (`id8`); none where the store keeps no turns here. */
  async turnsBegun(user: string, chat: string): Promise<Map<string, number>> {
    const stored = await this.db.get<{ ok: number }>(
      "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'turn'",
    );
    if (stored === null) return new Map();
    const rows = await this.db.all<{ id: string; created: number }>(
      'SELECT id, created FROM turn WHERE "user" = $1 AND chat = $2',
      [user, chat],
    );
    return new Map(rows.map((t) => [id8(t.id), t.created]));
  }

  /** Every chat placed for the user, each with when RPE heard that Lumiverse deleted it (null while it has not). */
  async placed(user: string): Promise<{ chat: string; character: string; folder: string; deleted: number | null }[]> {
    return await this.db.all<{ chat: string; character: string; folder: string; deleted: number | null }>(
      'SELECT chat, "character", folder, deleted FROM tree_chat WHERE "user" = $1 ORDER BY chat',
      [user],
    );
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
    const folders = await this.folders(user, chat);
    if (folders === null) return;
    await this.writes.run(async (db) => {
      await db.run('UPDATE tree_chat SET deleted = $1 WHERE "user" = $2 AND chat = $3 AND deleted IS NULL', [at, user, chat]);
      // What the folder took is not what it took: the Storage page measures it again.
      await db.run('DELETE FROM tree_size WHERE "user" = $1 AND chat = $2', [user, chat]);
    }, "marking a deleted chat");
    const sessions = join(this.files, CHATS_FOLDER, folders.character, folders.chat, SESSIONS_FOLDER);
    await this.duringCleanup(user, async () => {
      for (const name of await readdir(sessions).catch(() => [] as string[])) {
        if (going.has(name) || isStandingSession(name) || (await this.retainsTurnFiles(user, chat, name))) continue;
        const folder = join(sessions, name);
        const inside = await readdir(folder).catch(() => null);
        if (inside === null || !inside.includes(WINDOWS_FOLDER)) await rm(folder, { recursive: true, force: true });
        else for (const entry of inside) if (entry !== WINDOWS_FOLDER) await rm(join(folder, entry), { recursive: true, force: true });
      }
      await rmdir(sessions).catch(() => undefined);
    });
  }

  /** What each chat's folder takes, by area, as kept (`tree_size`), with when each was last checked against the disk. A chat measured never has no entry. */
  async sizesKept(user: string): Promise<Map<string, { areas: Record<StorageArea, number>; checked: number }>> {
    const rows = await this.db.all<{ chat: string; checked: number } & Record<StorageArea, number>>(
      'SELECT chat, notes, workspace, turns, sessions, standing, windows, files, checked FROM tree_size WHERE "user" = $1',
      [user],
    );
    return new Map(
      rows.map((r) => [r.chat, { areas: { notes: r.notes, workspace: r.workspace, turns: r.turns, sessions: r.sessions, standing: r.standing, windows: r.windows, files: r.files }, checked: r.checked }]),
    );
  }

  /** Keeps what a chat's folder takes by area, as just measured on the disk. */
  async keepSizes(user: string, chat: string, areas: Record<StorageArea, number>, checked: number): Promise<void> {
    await this.writes.run(async (db) => {
      await db.run(
        `INSERT INTO tree_size ("user", chat, notes, workspace, turns, sessions, standing, windows, files, checked)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT ("user", chat) DO UPDATE SET
           notes = EXCLUDED.notes,
           workspace = EXCLUDED.workspace,
           turns = EXCLUDED.turns,
           sessions = EXCLUDED.sessions,
           standing = EXCLUDED.standing,
           windows = EXCLUDED.windows,
           files = EXCLUDED.files,
           checked = EXCLUDED.checked`,
        [user, chat, areas.notes, areas.workspace, areas.turns, areas.sessions, areas.standing, areas.windows, areas.files, checked],
      );
    }, "keeping what a chat's folder takes");
  }

  /** A file of the chat grew by `delta` bytes (shrank, when negative): the kept size of its area follows, for a chat whose sizes are kept. */
  async grew(user: string, chat: string, area: StorageArea, delta: number): Promise<void> {
    if (delta === 0) return;
    await this.writes.run(async (db) => {
      await db.run(`UPDATE tree_size SET ${area} = GREATEST(0, ${area} + $1) WHERE "user" = $2 AND chat = $3`, [delta, user, chat]);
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
    const known = await this.folders(user, chat);
    if (known !== null) return await this.laid(known);
    const level = names.character ?? { id: chat, name: names.chat.name };
    const owner = names.character === null ? `chat:${chat}` : `character:${names.character.id}`;
    const chosen = await this.writes.run(async (db) => {
      const again = await db.get<{ character: string; folder: string }>(
        'SELECT "character", folder FROM tree_chat WHERE "user" = $1 AND chat = $2',
        [user, chat],
      );
      if (again !== null) return { character: again.character, chat: again.folder };
      const kept = await db.get<{ character: string }>(
        'SELECT "character" FROM tree_chat WHERE "user" = $1 AND owner = $2 LIMIT 1',
        [user, owner],
      );
      let character = kept?.character;
      if (character === undefined) {
        const shortChar = folderFor(level.name, level.id);
        const longChar = `${shortChar}-${wholeId(level.id)}`;
        const takenChars = new Set(
          (await db.all<{ character: string }>(
            'SELECT DISTINCT "character" FROM tree_chat WHERE "user" = $1 AND owner IS NOT NULL AND owner <> $2',
            [user, owner],
          )).map((r) => r.character),
        );
        character = firstFree(shortChar, longChar, (folder) => takenChars.has(folder));
      }
      const takenFolders = new Set(
        (await db.all<{ folder: string }>(
          'SELECT folder FROM tree_chat WHERE "user" = $1 AND "character" = $2',
          [user, character],
        )).map((r) => r.folder),
      );
      const short = folderFor(names.chat.name, chat);
      const folder = firstFree(short, `${short}-${wholeId(chat)}`, (f) => takenFolders.has(f));
      await db.run(
        'INSERT INTO tree_chat ("user", chat, "character", folder, owner) VALUES ($1, $2, $3, $4, $5)',
        [user, chat, character, folder, owner],
      );
      return { character, chat: folder };
    }, "placing a chat's folders");
    await layLevels(this.files, chosen);
    return chosen;
  }
}
