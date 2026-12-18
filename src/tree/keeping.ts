// What a chat keeps that lives longer than a turn and is no one file (release 1.2.2's design, section 6; RPH's files.md, "Sessions" and
// "Shared windows"), as the Storage page lists it chat by chat: its standing sessions and its shared windows. A standing session is a root
// session of its own (`sessions/st-<key>/`), its database holding its work, its stretches, its inbox and the window each stretch left; it
// lives as long as its chat. A shared window is a folder RPH writes as itself, holding `record.jsonl`, `versions.jsonl`, `said.jsonl` and,
// for a turn's, `parts/`: a turn's in its turn's folder (it goes with the turn), a scene's in its session's folder, and the chat's own in
// the chat's `windows/`. A window's name is a path: `gm/table` is a folder inside `gm`. Nothing here changes anything: it reads the disk,
// and what RPH says of each standing session.

import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { EarlierStore, SeatUnkept, SessionView, StandingView } from "../shared/host-contracts";
import { isSessionDatabase, SESSION_DATABASE } from "./session-database";
import { isStandingSession, SESSIONS_FOLDER, TURNS_FOLDER, WINDOWS_FOLDER } from "./layout";

/** The file every window's folder holds: its making, members, locks and the order of its parts (RPH's `RECORD`). */
export const WINDOW_RECORD = "record.jsonl";

/** One file below a folder, links not followed. */
interface DiskFile {
  disk: string;
  bytes: number;
  at: number;
}

/** Each file below a folder on disk, links not followed, skipping the folders `skip` names. */
async function filesBelow(disk: string, skip: ReadonlySet<string> = new Set()): Promise<DiskFile[]> {
  const entries = await readdir(disk, { withFileTypes: true }).catch(() => null);
  if (entries === null) return [];
  const out: DiskFile[] = [];
  for (const e of entries) {
    const at = join(disk, e.name);
    if (e.isDirectory() && !e.isSymbolicLink()) {
      if (!skip.has(at)) out.push(...(await filesBelow(at, skip)));
      continue;
    }
    const info = await lstat(at).catch(() => null);
    if (info !== null) out.push({ disk: at, bytes: info.size, at: info.mtimeMs });
  }
  return out;
}

/** A shared window as its folder holds it. */
export interface WindowFolder {
  /** Its name: its folder's path below its base, `/` between names (`gm/table`). */
  name: string;
  /** Its folder on disk. */
  disk: string;
  /** Its own files, the windows inside it left out: how many, how big, when one was last written (null: none). */
  files: number;
  bytes: number;
  written: number | null;
  /** The entries of its folder that are its own (not a window inside it), on disk: what goes when it goes. */
  own: string[];
  /** The windows inside it, by their names. */
  inside: string[];
}

/** Every window kept under a base folder (a chat's `windows/`, a session's or a turn's `windows/`): each folder that holds a window's record, whatever its depth. */
export async function windowsUnder(base: string): Promise<WindowFolder[]> {
  const found: { name: string; disk: string }[] = [];
  const look = async (disk: string, name: string): Promise<void> => {
    const entries = await readdir(disk, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;
    if (name !== "" && entries.some((e) => e.isFile() && e.name === WINDOW_RECORD)) found.push({ name, disk });
    for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink()) await look(join(disk, e.name), name === "" ? e.name : `${name}/${e.name}`);
  };
  await look(base, "");
  const out: WindowFolder[] = [];
  for (const w of found) {
    const children = found.filter((o) => o.name.startsWith(`${w.name}/`));
    const direct = children.filter((o) => !children.some((p) => p !== o && o.name.startsWith(`${p.name}/`)));
    const skip = new Set(direct.map((o) => o.disk));
    const files = await filesBelow(w.disk, skip);
    const entries = await readdir(w.disk).catch(() => [] as string[]);
    // A folder that leads to a window inside (`gm/table` in `gm/sub/table`) is not its own; one that holds no window is (its `parts/`).
    const own = entries.map((e) => join(w.disk, e)).filter((d) => !children.some((c) => c.disk === d || c.disk.startsWith(`${d}/`)));
    out.push({ name: w.name, disk: w.disk, files: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), written: files.length === 0 ? null : Math.max(...files.map((f) => f.at)), own, inside: children.map((c) => c.name) });
  }
  return out;
}

/** A standing session as the Storage page lists it: its folder, its size, and what RPH says of it (null where RPH lists no session of that folder). */
export interface StandingKept {
  /** Its session's id, its folder's name. */
  session: string;
  /** Its folder, as a path of the chat's view. */
  path: string;
  /** All its folder holds: its database, the folders of the turns its stretches ran in, the windows of its scenes. */
  files: number;
  bytes: number;
  /** Its database, with the log and shared memory SQLite keeps beside it. */
  database: number;
  /** What RPH says of it; null where it lists none for this folder. */
  key: string | null;
  definition: string | null;
  plays: string | null;
  state: StandingView["state"] | null;
  stretches: number | null;
  /** Its newest stretch on the chat's line that has ended: when, how, and under which turn. */
  last: { turn: string; status: string; began: number; ended: number | null } | null;
  /** Words no stretch took yet that stand on the chat's line: those that wake it and those that wait (payloads). */
  waiting: { words: number; payloads: number } | null;
}

/** A scene's or the chat's own shared window as the Storage page lists it. */
export interface WindowKept {
  name: string;
  life: "scene" | "chat";
  /** Its folder, as a path of the chat's view, ending in "/": what the Storage page's press names. */
  path: string;
  /** For a scene's: the session whose folder keeps it, and whether that session is closed (null where RPH lists none of that id). */
  session: string | null;
  closed: boolean | null;
  files: number;
  bytes: number;
  written: number | null;
  inside: string[];
}

/** A chat's own database (`rph.sqlite`) with its write-ahead log and shared-memory sizes. */
export interface ChatDatabaseKept {
  path: string;
  bytes: number;
  wal: number;
  shm: number;
}

/** What became of an earlier per-session database (`sessions/<session>/rph.sqlite`), as RPH's `SessionsApi.earlier` reports it. */
export type EarlierStoreStateKept =
  | { carried: number; inPart?: SeatUnkept; namedChat?: string }
  | { uncarried: SeatUnkept }
  | { forgotten: number }
  | { duplicate: { of: string; written: number } };

/** An earlier build's per-session database kept under `sessions/<id>/rph.sqlite`. */
export interface EarlierStoreKept {
  session: string;
  sessions: string[];
  keys: string[];
  path: string;
  bytes: number;
  state: EarlierStoreStateKept;
}

/** What a chat keeps of its database, earlier per-session databases, standing sessions, and shared windows; its turns' windows by their count and size alone, since each goes with its turn. */
export interface ChatKeeping {
  database: ChatDatabaseKept | null;
  earlierStores: EarlierStoreKept[];
  standing: StandingKept[];
  windows: WindowKept[];
  turnWindows: { count: number; bytes: number };
}

/** The folders of shared windows a chat's folder holds now, as paths of the chat's view ending in "/": each session's `windows/` and each turn's, found by a look through its sessions (`windowsFolderOf`). */
export async function windowFolders(chatDisk: string): Promise<string[]> {
  const out: string[] = [];
  const has = async (disk: string): Promise<boolean> => (await lstat(disk).catch(() => null))?.isDirectory() === true;
  const sessions = join(chatDisk, SESSIONS_FOLDER);
  for (const id of await folderNames(sessions)) {
    if (await has(join(sessions, id, WINDOWS_FOLDER))) out.push(`${SESSIONS_FOLDER}/${id}/${WINDOWS_FOLDER}/`);
    for (const turn of await folderNames(join(sessions, id, TURNS_FOLDER))) if (await has(join(sessions, id, TURNS_FOLDER, turn, WINDOWS_FOLDER))) out.push(`${SESSIONS_FOLDER}/${id}/${TURNS_FOLDER}/${turn}/${WINDOWS_FOLDER}/`);
  }
  return out;
}

export interface KeepingReads {
  sessions(user: string, chat: string): Promise<SessionView[]>;
  standing(user: string, chat: string): Promise<StandingView[]>;
  earlier?(user: string, chat: string): Promise<EarlierStore[]>;
}

async function folderNames(disk: string): Promise<string[]> {
  return (await readdir(disk, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !d.isSymbolicLink()).map((d) => d.name);
}

/** The scene's and the chat's own windows a chat's folder keeps: the chat's under `windows/`, each session's under its `windows/`. */
export async function chatWindows(chatDisk: string): Promise<(WindowFolder & { life: "scene" | "chat"; session: string | null; path: string })[]> {
  const out: (WindowFolder & { life: "scene" | "chat"; session: string | null; path: string })[] = [];
  for (const w of await windowsUnder(join(chatDisk, WINDOWS_FOLDER))) out.push({ ...w, life: "chat", session: null, path: `${WINDOWS_FOLDER}/${w.name}/` });
  for (const id of await folderNames(join(chatDisk, SESSIONS_FOLDER))) {
    for (const w of await windowsUnder(join(chatDisk, SESSIONS_FOLDER, id, WINDOWS_FOLDER))) out.push({ ...w, life: "scene", session: id, path: `${SESSIONS_FOLDER}/${id}/${WINDOWS_FOLDER}/${w.name}/` });
  }
  return out;
}

/** The chat's database, earlier per-session stores, standing sessions and windows, as its folder holds them and RPH says of them. */
export async function chatKeeping(reads: KeepingReads, chatDisk: string, user: string, chat: string): Promise<ChatKeeping> {
  const [listed, views, earlier] = await Promise.all([reads.sessions(user, chat), reads.standing(user, chat), reads.earlier?.(user, chat) ?? Promise.resolve([])]);
  const size = async (file: string): Promise<number> => await stat(file).then((s) => s.size, () => 0);
  const dbMain = await stat(join(chatDisk, SESSION_DATABASE)).catch(() => null);
  let database: ChatDatabaseKept | null = null;
  if (dbMain?.isFile() === true) {
    const [wal, shm] = await Promise.all([size(join(chatDisk, `${SESSION_DATABASE}-wal`)), size(join(chatDisk, `${SESSION_DATABASE}-shm`))]);
    database = { path: SESSION_DATABASE, bytes: dbMain.size + wal + shm, wal, shm };
  }
  const earlierStores: EarlierStoreKept[] = earlier.map((e) => ({
    session: e.session,
    sessions: [...e.sessions],
    keys: [...e.keys],
    path: e.path,
    bytes: e.bytes,
    state: e.state,
  }));
  const sessionsDisk = join(chatDisk, SESSIONS_FOLDER);
  const onDisk = await folderNames(sessionsDisk);
  const standingIds = new Set([...views.map((v) => v.session), ...onDisk.filter((id) => isStandingSession(id))]);
  const standing: StandingKept[] = [];
  for (const id of [...standingIds].sort()) {
    const files = await filesBelow(join(sessionsDisk, id));
    const database = (await filesBelow(join(sessionsDisk, id), new Set([join(sessionsDisk, id, TURNS_FOLDER), join(sessionsDisk, id, WINDOWS_FOLDER)]))).filter((f) => isSessionDatabase(f.disk.slice(f.disk.lastIndexOf("/") + 1)));
    const view = views.find((v) => v.session === id);
    standing.push({
      session: id,
      path: `${SESSIONS_FOLDER}/${id}/`,
      files: files.length,
      bytes: files.reduce((n, f) => n + f.bytes, 0),
      database: database.reduce((n, f) => n + f.bytes, 0),
      key: view?.key ?? null,
      definition: view?.definition ?? null,
      plays: view?.plays ?? null,
      state: view?.state ?? null,
      stretches: view?.stretches ?? null,
      last: view?.last === undefined ? null : { turn: view.last.turn, status: view.last.status, began: view.last.began, ended: view.last.ended ?? null },
      waiting: view?.waiting ?? null,
    });
  }
  const windows: WindowKept[] = (await chatWindows(chatDisk)).map((w) => {
    const session = w.session === null ? undefined : listed.find((s) => s.id === w.session);
    return { name: w.name, life: w.life, path: w.path, session: w.session, closed: session === undefined ? null : session.state === "closed", files: w.files, bytes: w.bytes, written: w.written, inside: w.inside };
  });
  const turnWindows = { count: 0, bytes: 0 };
  for (const id of onDisk) {
    for (const turn of await folderNames(join(sessionsDisk, id, TURNS_FOLDER))) {
      for (const w of await windowsUnder(join(sessionsDisk, id, TURNS_FOLDER, turn, WINDOWS_FOLDER))) {
        turnWindows.count += 1;
        turnWindows.bytes += w.bytes;
      }
    }
  }
  return { database, earlierStores, standing, windows, turnWindows };
}
