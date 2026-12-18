// What the Storage page lists of each kind RPE keeps (plan §5.5, §14, item 10): its count, its size, the oldest
// of it, and how long it is kept, with the key of the setting that decides it where one does, and when the user
// last pruned. The kinds are the notes, the lasting workspace, the versions of notes, the suggestions, the turn
// folders kept whole and those pruned, the sessions' databases, the session files of earlier builds, the
// sessions' other files, the sessions of jobs of no chat, the empty folders a tidy would remove, the user's own
// files, what the migration carried, the shipped level, the database, the migration's backups, the copies of
// the database made before migrations, and the archives `rpe backup` made. It measures; it decides nothing.

import type { PgDb } from "../app";
import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { LayerLevel } from "rp-harness/contracts";
import { listBackups } from "../app/backups-route";
import type { TreeChats } from "./chats";
import { walk } from "./files";
import { CHATS_FOLDER, IMPORTED_FOLDER, isStandingSession, JOBS_FOLDER, SESSIONS_FOLDER, SHIPPED_FOLDER, TURNS_FOLDER, WINDOWS_FOLDER, WORKSPACE_FOLDER } from "./layout";
import { WINDOW_RECORD } from "./keeping";
import { emptyFolders, folderNames, KEPT_IN_OLD_TURNS } from "./retention";
import { isSchema2Copy, isSessionDatabase, SESSION_DATABASE } from "./session-database";
import { keepSettingsOf, RETENTION_SETTING_DEFS, TIDY_SETTING_DEFS, treeSettingsOf, versionsKeptOf } from "./settings";
import { type ChatLocation, kindOf } from "./view";
import type { PruneWhat } from "./prune";
import { lastTidy, type TidyRun } from "./tidy";

/** How long a kind is kept: for good; until the chat is deleted or he prunes it; as long as its chat, with no prune of its own (it goes only with what is left of a deleted chat); or by a setting, which names its key and gives what it is now at his own level (null: none, all kept; a switch, on or off). */
export type KeptFor = { by: "never" } | { by: "chat" } | { by: "chat-only" } | { by: "setting"; setting: string; value: number | boolean | null };

/** The kinds RPE keeps, each by its id and the name the Storage page calls it: the one place a kind's name is written. */
export const KIND_NAMES = {
  notes: "Agents' notes",
  workspace: "The lasting workspace",
  "note-versions": "Versions of notes",
  suggestions: "Suggestions",
  "turn-folders": "Turn folders kept whole",
  "turn-folders-pruned": "Turn folders pruned to what stays",
  "session-stores": "Chats' databases",
  "session-stores-earlier": "Session databases of earlier builds",
  "session-store-copies": "Copies of session databases taken before an update",
  "session-files-earlier": "Session files of earlier builds",
  sessions: "Sessions' other files",
  "standing-sessions": "Standing sessions",
  windows: "Shared windows of scenes and chats",
  "job-sessions": "Sessions of jobs of no chat",
  "empty-folders": "Empty folders",
  yours: "Your own files",
  imported: "What the migration carried",
  shipped: "The shipped level",
  database: "The database",
  "migration-backups": "The migration's backups",
  "database-copies": "Copies of the database taken before a migration",
  archives: "Archives rpe backup made",
} as const;
type KindId = keyof typeof KIND_NAMES;

/** What the page says beside a kind whose keeping needs a word more than its setting. */
const KIND_NOTES: Partial<Record<KindId, string>> = {
  "session-stores": "Each chat keeps its sessions, standing sessions and jobs in one database (rph.sqlite): pruning closed sessions forgets them through RPH and rewrites the file; you can also compact a chat's database directly.",
  "session-stores-earlier": "Per-session databases (sessions/<id>/rph.sqlite) left from earlier builds after carrying to the chat's database. Uncarried stores are never deleted; carried ones go only on your press.",
  "session-store-copies": "Left beside a session's database as rph.schema-2.sqlite before Pi changed its schema; read as a backup and never written again.",
  "session-files-earlier": "Read as they are and never written again; each goes with its session's folder.",
  "standing-sessions": "A standing session lives as long as its chat: its record, the words waiting for it and the windows it kept live in the chat's database. No setting and no prune of sessions takes it, and it cannot be removed alone yet; it goes only when you prune what is left of a deleted chat.",
  windows: "A scene's window stays when its session's files are pruned; a turn's goes with its turn and is counted there. Each is removed only by your press on that one window, under its chat, or with what is left of a deleted chat.",
  imported: "Kept for good: a file here is in force only where you switch it on.",
};

/** The prune by its setting a kind's press asks for, of every chat (Storage page); a kind with none has no press. */
const KIND_PRUNES: Partial<Record<KindId, PruneWhat>> = {
  workspace: "workspace",
  "note-versions": "versions",
  suggestions: "suggestions",
  "turn-folders": "turns",
  "session-stores": "closed-sessions",
  "session-stores-earlier": "earlier-stores",
  "session-files-earlier": "closed-sessions",
  sessions: "closed-sessions",
  "job-sessions": "job-sessions",
  "empty-folders": "empty-folders",
};

export interface StorageKind {
  kind: string;
  /** What the page calls it. */
  name: string;
  /** How many: files, rows, folders or backups, by what the kind is. */
  count: number;
  bytes: number;
  /** When the oldest of it was made, epoch milliseconds; null where there is none. */
  oldest: number | null;
  kept: KeptFor;
  /** A word more on how it is kept, where its setting does not say it all. */
  note?: string;
  /** What its press prunes by its setting (`storage-prune`'s `what`, of every chat); none for a kind no setting prunes. */
  prune?: PruneWhat;
}

export interface StorageKinds {
  kinds: StorageKind[];
  /** When the user last pruned anything the page offers; null when never. */
  lastPrune: number | null;
  /** The tidy's last run by itself and what it took; null where it never ran. */
  lastTidy: TidyRun | null;
}

export interface KindsDeps {
  files: string;
  chats: TreeChats;
  db: PgDb;
  /** The data folder's backups. */
  backups: string;
  /** How many copies of the database taken before migrations are kept (`database.copiesKept`). */
  copiesKept: number;
}

interface Tally {
  count: number;
  bytes: number;
  oldest: number | null;
}

const empty = (): Tally => ({ count: 0, bytes: 0, oldest: null });

function add(t: Tally, bytes: number, at: number | null, count = 1): void {
  t.count += count;
  t.bytes += bytes;
  if (at !== null && (t.oldest === null || at < t.oldest)) t.oldest = at;
}

/** The kinds of the files of one level's tree below `rest`, measured. */
interface Totals {
  notes: Tally;
  workspace: Tally;
  stores: Tally;
  earlierStores: Tally;
  storeCopies: Tally;
  earlier: Tally;
  sessions: Tally;
  /** Standing sessions, counted by their databases; their turns' folders and their scenes' windows apart. */
  standing: Tally;
  /** Scenes' and chats' own windows, counted by their records. */
  windows: Tally;
  yours: Tally;
  imported: Tally;
  shipped: Tally;
  /** Each turn folder: its bytes, whether it holds more than an old one keeps, and when its oldest file was made. */
  turns: Map<string, { bytes: number; whole: boolean; oldest: number }>;
}

async function tally(loc: ChatLocation, level: LayerLevel, totals: Totals, key: string): Promise<void> {
  const base = level === "global" ? loc.files : join(loc.files, ...(level === "shipped" ? [SHIPPED_FOLDER] : [CHATS_FOLDER, loc.character ?? "", ...(level === "chat" ? [loc.chat ?? ""] : [])]));
  for await (const e of walk(loc, level, [], base, Number.POSITIVE_INFINITY)) {
    if (e.folder) continue;
    const info = await stat(e.disk).catch(() => null);
    if (info === null) continue;
    if (level === "shipped") {
      add(totals.shipped, info.size, info.mtimeMs);
    } else if (level === "chat" && e.rest[0] === WORKSPACE_FOLDER) {
      add(totals.workspace, info.size, info.mtimeMs);
    } else if (level === "chat" && e.rest[0] === WINDOWS_FOLDER) {
      add(totals.windows, info.size, info.mtimeMs, e.rest.at(-1) === WINDOW_RECORD ? 1 : 0);
    } else if (kindOf(level, e.rest) === "notes") {
      add(totals.notes, info.size, info.mtimeMs);
    } else if (level === "chat" && e.rest.length === 1 && e.rest[0] !== undefined && isSessionDatabase(e.rest[0])) {
      add(totals.stores, info.size, info.mtimeMs, e.rest[0] === SESSION_DATABASE ? 1 : 0);
    } else if (level === "chat" && e.rest.length === 1 && e.rest[0] !== undefined && isSchema2Copy(e.rest[0])) {
      add(totals.storeCopies, info.size, info.mtimeMs);
    } else if (level === "chat" && e.rest[0] === SESSIONS_FOLDER) {
      const name = e.rest[2];
      if (name === TURNS_FOLDER && e.rest[3] !== undefined) {
        const turn = `${key}/${e.rest[1]}/${e.rest[3]}`;
        const held = totals.turns.get(turn) ?? { bytes: 0, whole: false, oldest: info.mtimeMs };
        held.bytes += info.size;
        held.oldest = Math.min(held.oldest, info.mtimeMs);
        if (e.rest[4] !== undefined && !KEPT_IN_OLD_TURNS.includes(e.rest[4])) held.whole = true;
        totals.turns.set(turn, held);
      } else if (name === WINDOWS_FOLDER) add(totals.windows, info.size, info.mtimeMs, e.rest.at(-1) === WINDOW_RECORD ? 1 : 0);
      else if (e.rest.length === 3 && name !== undefined && isSchema2Copy(name)) add(totals.storeCopies, info.size, info.mtimeMs);
      else if (e.rest.length === 3 && name !== undefined && isSessionDatabase(name)) add(totals.earlierStores, info.size, info.mtimeMs, name === SESSION_DATABASE ? 1 : 0);
      else if (isStandingSession(e.rest[1])) add(totals.standing, info.size, info.mtimeMs);
      else if (e.rest.length === 3 && name?.endsWith(".jsonl") === true) add(totals.earlier, info.size, info.mtimeMs);
      else add(totals.sessions, info.size, info.mtimeMs);
    } else if (level === "global" && e.rest[0] === IMPORTED_FOLDER) add(totals.imported, info.size, info.mtimeMs);
    else if (kindOf(level, e.rest) === "yours") add(totals.yours, info.size, info.mtimeMs);
  }
}

/** Every file below a folder on disk, links not followed: how many, how big, and the oldest's time. */
async function filesBelow(disk: string, into: Tally): Promise<void> {
  let names: string[];
  try {
    names = await readdir(disk);
  } catch {
    return;
  }
  for (const name of names) {
    const at = join(disk, name);
    const info = await lstat(at).catch(() => null);
    if (info === null) continue;
    if (info.isDirectory()) await filesBelow(at, into);
    else add(into, info.size, info.mtimeMs);
  }
}

/** The sessions of jobs of no chat (`files/jobs/sessions/<id>/`): one each, with all its folder holds; a standing session's folder there is no job's, and counted with the standing sessions (`standing`). */
export async function jobSessions(files: string, standing?: Tally): Promise<Tally> {
  const out = empty();
  const sessions = join(files, JOBS_FOLDER, SESSIONS_FOLDER);
  for (const id of await folderNames(sessions)) {
    const one = empty();
    await filesBelow(join(sessions, id), one);
    if (isStandingSession(id)) {
      if (standing !== undefined) add(standing, one.bytes, one.oldest);
    } else add(out, one.bytes, one.oldest);
  }
  return out;
}

/** The empty folders RPE drew and a tidy would remove: inside each chat's sessions' folders and those of jobs of no chat, never the `sessions/` the layout makes. */
export async function emptySessionFolders(files: string, chats: TreeChats, user: string): Promise<string[]> {
  const placed = await chats.placed(user);
  const roots = [join(files, JOBS_FOLDER, SESSIONS_FOLDER), ...placed.map((c) => join(files, CHATS_FOLDER, c.character, c.folder, SESSIONS_FOLDER))];
  return (await Promise.all(roots.map((root) => emptyFolders(root)))).flat();
}

/** The kinds, as the tree and the database hold them for `user`. */
export async function storageKinds(deps: KindsDeps, user: string): Promise<StorageKinds> {
  const totals: Totals = { notes: empty(), workspace: empty(), stores: empty(), earlierStores: empty(), storeCopies: empty(), earlier: empty(), sessions: empty(), standing: empty(), windows: empty(), yours: empty(), imported: empty(), shipped: empty(), turns: new Map() };
  const none: ChatLocation = { files: deps.files, character: null, chat: null };
  await tally(none, "global", totals, "");
  await tally(none, "shipped", totals, "");
  const characters = new Set<string>();
  for (const c of await deps.chats.placed(user)) {
    const loc: ChatLocation = { files: deps.files, character: c.character, chat: c.folder };
    if (!characters.has(c.character)) {
      characters.add(c.character);
      await tally(loc, "character", totals, c.character);
    }
    await tally(loc, "chat", totals, `${c.character}/${c.folder}`);
  }
  const whole = empty();
  const pruned = empty();
  for (const t of totals.turns.values()) add(t.whole ? whole : pruned, t.bytes, t.oldest);
  const bare = empty();
  for (const folder of await emptySessionFolders(deps.files, deps.chats, user)) add(bare, 0, (await stat(folder).catch(() => null))?.mtimeMs ?? null);
  const jobs = await jobSessions(deps.files, totals.standing);

  const global = await treeSettingsOf(none);
  const keep = await keepSettingsOf(none);
  const versionsKept = await versionsKeptOf(none);
  const versions = await deps.db.get<{ n: number; bytes: number; oldest: number | null }>(
    'SELECT count(*)::bigint AS n, COALESCE(SUM(COALESCE(length(before), 0) + COALESCE(length(after), 0) + COALESCE(length(text), 0)), 0)::bigint AS bytes, min(at)::bigint AS oldest FROM note_version WHERE "user" = $1',
    [user],
  );
  const suggestions = await deps.db.get<{ n: number; bytes: number; oldest: number | null }>(
    'SELECT count(*)::bigint AS n, COALESCE(SUM(length(text) + length(reason)), 0)::bigint AS bytes, min(at)::bigint AS oldest FROM suggestion WHERE "user" = $1',
    [user],
  );
  const database = (await deps.db.get<{ bytes: number }>("SELECT pg_database_size(current_database())::bigint AS bytes"))?.bytes ?? 0;
  const backups = await listBackups(deps.backups);
  const ofBackups = (kind: "migration" | "copy" | "archive"): Tally => {
    const t = empty();
    for (const b of backups.filter((x) => x.kind === kind)) add(t, b.bytes, b.at);
    return t;
  };
  const lastPrune = (await deps.db.get<{ at: number }>('SELECT at FROM tree_prune WHERE "user" = $1', [user]))?.at ?? null;
  const of = (kind: KindId, t: Tally, kept: KeptFor): StorageKind => {
    const note = KIND_NOTES[kind];
    const prune = KIND_PRUNES[kind];
    return { kind, name: KIND_NAMES[kind], ...t, kept, ...(note !== undefined ? { note } : {}), ...(prune !== undefined ? { prune } : {}) };
  };
  const closedSessions: KeptFor = { by: "setting", setting: RETENTION_SETTING_DEFS.closedSessions.key, value: keep.closedSessions };
  return {
    kinds: [
      of("notes", totals.notes, { by: "never" }),
      of("workspace", totals.workspace, { by: "setting", setting: RETENTION_SETTING_DEFS.workspaceDays.key, value: keep.workspaceDays }),
      of("note-versions", { count: versions?.n ?? 0, bytes: versions?.bytes ?? 0, oldest: versions?.oldest ?? null }, { by: "setting", setting: "notes.versionsKept", value: versionsKept }),
      of("suggestions", { count: suggestions?.n ?? 0, bytes: suggestions?.bytes ?? 0, oldest: suggestions?.oldest ?? null }, { by: "setting", setting: "suggestions.decidedKept", value: global.suggestionsDecidedKept }),
      of("turn-folders", whole, { by: "setting", setting: "retention.turnFolders", value: global.turnFolders }),
      of("turn-folders-pruned", pruned, { by: "chat" }),
      of("session-stores", totals.stores, closedSessions),
      of("session-stores-earlier", totals.earlierStores, { by: "chat" }),
      of("session-store-copies", totals.storeCopies, { by: "chat" }),
      of("session-files-earlier", totals.earlier, closedSessions),
      of("sessions", totals.sessions, closedSessions),
      of("standing-sessions", totals.standing, { by: "chat-only" }),
      of("windows", totals.windows, { by: "chat" }),
      of("job-sessions", jobs, { by: "setting", setting: RETENTION_SETTING_DEFS.jobSessionsDays.key, value: keep.jobSessionsDays }),
      of("empty-folders", bare, { by: "setting", setting: TIDY_SETTING_DEFS.emptyFolders.key, value: keep.tidy.emptyFolders }),
      of("yours", totals.yours, { by: "never" }),
      of("imported", totals.imported, { by: "never" }),
      of("shipped", totals.shipped, { by: "never" }),
      of("database", { count: 1, bytes: database, oldest: null }, { by: "never" }),
      of("migration-backups", ofBackups("migration"), { by: "never" }),
      of("database-copies", ofBackups("copy"), { by: "setting", setting: "database.copiesKept", value: deps.copiesKept }),
      of("archives", ofBackups("archive"), { by: "never" }),
    ],
    lastPrune,
    lastTidy: await lastTidy(deps.db, user),
  };
}
