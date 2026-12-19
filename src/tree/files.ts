// RPE's file port (plan §5, §5.1; `FilesPort` in `rp-harness/contract`): reads and finds over a chat's
// view of the tree, and writes held to where each writer may write. Every note an agent writes in a
// turn is recorded against that turn as a version of the note (`note_version`), with what the file
// held before and after, so a swipe, a delete or a branch can put the notes back (`notes.ts`). A scope
// that names only the user sees the shipped and global levels alone, and writes nowhere. A find that
// stopped before it had looked everywhere says why: its limit, a file too large, a line cut, its time.

import { createHash } from "node:crypto";
import { dirname, join, relative, sep } from "node:path";
import type { AgentRef } from "../shared/host-contracts";
import type { ByteSpan, CarriedKey, FileBytesRead, FileChange, FileHit, FileOp, FileQuery, FileRead, FilesPort, FileWatcher, FindStopped, Found, LayerLevel, Moved, OwnerWrite, Places, Range, Refused, RunScope, Scope, Unapplied, UserScope, WatchTarget, Writer, Written } from "rp-harness/contracts";
import { type ExecutionEnv, FileError, type FileInfo, hostDisk, type HostDisk, machineEnv, movesOf as readMoved, sameFile } from "rp-harness/helpers";
import { type GrepLines, grepLines, TaskTimedOut, type Workers } from "../app";
import { type LevelText, readConfig } from "../app/config-read";
import { OWNER_ONLY_FILE } from "../app/disk";
import type { TreeChats, TreeWrites } from "./chats";
import { AGENTS_WORKSPACE, areaOf, CHARACTER_CONFIG, CHARACTER_DEFINITION, CHAT_CONFIG, CHATS_FOLDER, GLOBAL_CONFIG, id8, JOBS_FOLDER, MOUNTS, NO_CHAT, SESSIONS_FOLDER, SHIPPED_FOLDER, TURNS_FOLDER, WINDOWS_FOLDER, windowsFolderOf, WORKSPACE_FOLDER } from "./layout";
import { MOVES_FOLDER, movedNamesOf } from "./moves";
import { ENSEMBLE_DEFINITION, ENSEMBLE_PREFIX, groupKey } from "../shared/cast-group";
import { TREE_DEFAULTS, TREE_SETTING_DEFS, TREE_SETTINGS, type TreeSettings } from "./settings";
import { defaultDisk, scan } from "./ranged";
import { linesOf, RunningFiles } from "./running";
import { type CharacterCalls, type ChatLocation, entriesOf, fileKey, isOsDropping, kindOf, type Located, locate, lookAgain, type Lookup, ownerRefusalFor, placesOf, refusalFor, safeId, topRule, treeLayers, viewPath, writableFor } from "./view";

/** Where RPH keeps in an agent's own folder what its lines point at (wholes of clipped answers): not recorded against a turn (`FilesPort.write`). */
const OWN_CACHE = "cache/";

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Encodes raw bytes for `note_version`: UTF-8 text when valid UTF-8 (`b64: 0`), else base64 (`b64: 1`). */
function encodeBytes(bytes: Uint8Array | null): { text: string | null; b64: 0 | 1 } {
  if (bytes === null) return { text: null, b64: 0 };
  try {
    return { text: STRICT_UTF8.decode(bytes), b64: 0 };
  } catch {
    return { text: Buffer.from(bytes).toString("base64"), b64: 1 };
  }
}

/** The levels every chat shares, which a scope that names only the user sees. */
const SHARED: readonly LayerLevel[] = ["shipped", "global"];

/** Whether a scope names a chat: one that names only the user, or a job of no chat, has no chat in view. */
function namesChat(scope: RunScope | UserScope): scope is Scope {
  return "chat" in scope && typeof scope.chat === "string";
}

/** The run a scope is: a chat's, a job's of no chat (its user and session), or none for a scope that names only the user. */
function runOf(scope: RunScope | UserScope): RunScope | undefined {
  if (namesChat(scope)) return scope;
  return "session" in scope && typeof scope.session === "string" ? { user: scope.user, session: scope.session } : undefined;
}

export interface TreeFilesDeps {
  /** The tree's folder: the global level. */
  files: string;
  /** The one user this RPE serves; a scope of anyone else's is refused. */
  user: string;
  chats: Pick<TreeChats, "folders" | "grew">;
  /** Places a chat not placed yet (`chatPlacer`), so a write at its levels has their folders; absent where RPE cannot (a test's own tree), and a write there is refused as outside. */
  place?(user: string, chat: string): Promise<unknown>;
  /** The folder name of the scope's turn (`turnFolderName`); null for a turn RPE does not know. */
  turnFolder(scope: Scope): Promise<string | null>;
  /**
   * Relative chat-view folders (ending in "/", e.g. `sessions/<sess>/turns/<turnFolder>/`) or bare off-path turn folder
   * names (`turn-<n>-<id8>`, resolved via `TreeFiles`'s cached session/turn index) of discarded off-path turns that agents'
   * file tools must not reach (`Places.unreached`), excluding `scope.turn` itself. Absent: none.
   */
  unreachedTurns?(scope: Scope): Promise<readonly string[]> | readonly string[];
  /**
   * The id of the cast character an agent that plays `plays` plays at the scope's chat and turn, as the cast finds it by name; null where
   * the cast holds none of the name. Its own folder of the workspace is named by it (item 10). Absent: no agent has a character's folder
   * (a test's own tree), and every agent is given the places of one that plays nobody.
   */
  castCharacter?(scope: Scope, plays: string): Promise<string | null>;
  /**
   * The key of the ensemble group an agent that plays `plays` belongs to at the scope's chat and turn; null where the cast holds no such
   * group. When absent, ensemble definitions and ensemble-spawned helpers derive the group key directly from `plays`.
   */
  castGroup?(scope: Scope, plays: string): Promise<string | null>;
  /** The tool calls of the agents that play a character, as the trace hears them: each reads its own calls' kept answers. Absent: none does. */
  characterCalls?: CharacterCalls;
  writes: TreeWrites;
  now(): number;
  /** The pool the pattern of a grep runs on, so that one that never returns holds up no one: its thread is ended when the grep's time is out. Without one a grep runs where it is called and stops between lines. */
  workers?: Workers;
  /** How many files' running hash, size and lines are kept in hand (`files.hashStatesKept`); its default when absent. */
  hashStatesKept?: number;
  /** The per-agent config keys carried for `loc`'s levels (`FilesPort.carried`); absent: none carried. */
  carried?(user: string, loc: ChatLocation): Promise<CarriedKey[]> | CarriedKey[];
  /** Where the port does its work on the disk: Pi's environment (`HostDisk`). Absent: `hostDisk(env ?? machineEnv({ cwd: files }), { flushFolders })`. */
  disk?: HostDisk;
  /** Pi's environment when `disk` is absent (`machineEnv({ cwd: files })` by default). */
  env?: ExecutionEnv;
  /** Flush a folder after a file is replaced in it (when `disk` is absent); `false` by default. */
  flushFolders?: boolean;
  /** Maximum total bytes retained across cached file reads; defaults to `READ_CACHE_MAX_BYTES` (32 MB). */
  readCacheMaxBytes?: number;
  /** Single files larger than this byte size are not cached in `readCache`; defaults to `READ_CACHE_MAX_ENTRY_BYTES` (4 MB). */
  readCacheMaxEntryBytes?: number;
}

/** RPE's file port, and where a chat's turn folder is on disk for the parts of RPE that write it. */
export interface TreeFiles extends FilesPort {
  readBytes: NonNullable<FilesPort["readBytes"]>;
  moved: NonNullable<FilesPort["moved"]>;
  /** Where the port does its work on the disk: Pi's environment (`disk.env`) and what is done there through it. */
  readonly disk: HostDisk;
  /** Lists, globs, or greps files in the view, optionally respecting an abort signal for traversal bounds. */
  find(scope: Scope | UserScope, query: FileQuery, signal?: AbortSignal): Promise<Found | Refused>;
  /** Watches files of the view through Pi's environment. */
  watch(scope: Scope | UserScope, targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher | Refused>;
  /** The folder of the scope's turn on disk; null when the chat is not placed or the scope names no turn RPE knows. */
  turnDisk(scope: Scope): Promise<string | null>;
  /** The scope's session folder on disk (a job of no chat's under `jobs/`, at the user's level); null when the chat is not placed. */
  sessionDisk(scope: RunScope): Promise<string | null>;
  /**
   * RPE's own change of a file it writes as the harness (a turn's `turn.json`): `change` is given what the file holds now (null: none)
   * and gives what it is to hold, read and written in the file's one turn of its queue, so two changes never lose each other.
   */
  update(scope: Scope, path: string, change: (old: string | null) => string): Promise<Written | Refused>;
}

/** A text's SHA-256, lower-case hex: how a write records what a file held. */
export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The part of a text a range covers, as whole lines with their breaks, and the lines it covers. A final line break ends the last line and does not start another. */
export function cut(text: string, range: Range | undefined): { text: string; start: number; end: number; lines: number } {
  const starts: number[] = text.length === 0 ? [] : [0];
  for (let i = text.indexOf("\n"); i !== -1 && i + 1 < text.length; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const lines = starts.length;
  const start = range?.start ?? 1;
  if (!Number.isInteger(start) || start < 1) throw new RangeError(`A range starts at line 1 or later, not ${start}.`);
  if (range?.end !== undefined && !Number.isInteger(range.end)) throw new RangeError(`A range ends at a whole line, not ${range.end}.`);
  const end = Math.min(range?.end ?? lines, lines);
  if (end < start) return { text: "", start, end: start - 1, lines };
  const from = starts[start - 1] ?? text.length;
  const to = end < lines ? (starts[end] ?? text.length) : text.length;
  return { text: text.slice(from, to), start, end, lines };
}

/** The order of the view's paths: a folder sorts as its name with "/" after it. */
function byPath(a: { name: string; folder: boolean }, b: { name: string; folder: boolean }): number {
  const ka = a.folder && !a.name.endsWith("/") ? `${a.name}/` : a.name;
  const kb = b.folder && !b.name.endsWith("/") ? `${b.name}/` : b.name;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

export interface Walked {
  rest: string[];
  folder: boolean;
  disk: string;
  bytes?: number;
}

/** Optional traversal bounds for `walk` and `filesAt` (deadline, entry cap, and abort signal). */
export interface WalkBounds {
  stopAt?: number;
  maxEntries?: number;
  signal?: AbortSignal;
  visited?: number;
  stopped?: boolean;
}

/** Upper bound on entries visited by a single `file_find({ by: "glob" })` walk before stopping with partial results. */
export const GLOB_MAX_ENTRIES = 10_000;

function walkStopped(bounds: WalkBounds | undefined): boolean {
  if (bounds === undefined) return false;
  if (bounds.stopped === true) return true;
  if (bounds.signal?.aborted === true) {
    bounds.stopped = true;
    return true;
  }
  if (bounds.stopAt !== undefined && performance.now() >= bounds.stopAt) {
    bounds.stopped = true;
    return true;
  }
  if (bounds.maxEntries !== undefined && (bounds.visited ?? 0) >= bounds.maxEntries) {
    bounds.stopped = true;
    return true;
  }
  return false;
}

/** Everything below a folder, `depth` folders deep, in the order of their paths: no links, nothing but files and folders, and at a mounted level's top only what is in the view. */
export async function* walk(loc: ChatLocation, level: LayerLevel, rest: readonly string[], disk: string, depth: number, d: HostDisk = defaultDisk(), bounds?: WalkBounds): AsyncGenerator<Walked> {
  if (walkStopped(bounds)) return;
  const entries = (await entriesOf(loc, level, rest, disk, d)).sort(byPath);
  for (const e of entries) {
    if (walkStopped(bounds)) return;
    if (bounds !== undefined) bounds.visited = (bounds.visited ?? 0) + 1;
    const below = [...rest, e.name];
    const at = join(disk, e.name);
    yield { rest: below, folder: e.folder, disk: at, bytes: e.bytes };
    if (e.folder && depth > 1) yield* walk(loc, level, below, at, depth - 1, d, bounds);
    if (bounds?.stopped === true) return;
  }
}

async function* filesAt(loc: ChatLocation, at: Located & { disk: string }, d: HostDisk, bounds?: WalkBounds): AsyncGenerator<Walked> {
  if (walkStopped(bounds)) return;
  if (at.is === "file") {
    if (bounds !== undefined) bounds.visited = (bounds.visited ?? 0) + 1;
    yield { rest: at.rest, folder: false, disk: at.disk, ...(at.size !== undefined ? { bytes: at.size } : {}) };
    return;
  }
  for await (const e of walk(loc, at.level, at.rest, at.disk, Number.POSITIVE_INFINITY, d, bounds)) if (!e.folder) yield e;
}

/** A file's path below the folder a find looked under; a file found itself is its own name. */
function below(at: Located, rest: readonly string[]): string {
  return at.is === "file" ? (rest.at(-1) ?? "") : rest.slice(at.rest.length).join("/");
}

function fileHit(level: LayerLevel, rest: string[], bytes: number): FileHit {
  return { path: viewPath(level, rest), type: "file", level, kind: kindOf(level, rest), bytes };
}

/**
 * A file's bytes, read only where they are of the file the look at its path found: the file opened is compared with
 * it by its identity on the disk, so that a link swapped in after the look (at the file, or at a folder of its path)
 * is not read through. `other` where it is not that file.
 */
async function bytesOf(d: HostDisk, at: Located & { disk: string }): Promise<Uint8Array | "other" | undefined> {
  const read = await d.opened(at.disk);
  if (read === undefined || read === "other") return read;
  return at.info === undefined || sameFile(at.info, read.info) ? read.data : "other";
}

function textOf(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

function occurrences(text: string, old: string): number {
  let n = 0;
  for (let i = text.indexOf(old); i !== -1; i = text.indexOf(old, i + old.length)) n++;
  return n;
}

/** Applies a change to a file the writer may write, and gives the result with the file's bytes before and after it (null: none) when `keepOld` is true. */
async function apply(d: HostDisk, at: Located & { disk: string }, op: FileOp, running: RunningFiles, keepOld: boolean): Promise<{ result: Written | Unapplied; oldBytes: Uint8Array | null; afterBytes: Uint8Array | null }> {
  if (at.is === "folder") return { result: { status: "unapplied", path: at.path, reason: "folder" }, oldBytes: null, afterBytes: null };
  // An append to a file whose texts nobody records costs the append alone: its hashes come from what is known of the file.
  if (op.op === "append" && !keepOld) {
    const info = at.is === "file" ? (at.info ?? (await d.info(at.disk))) : undefined;
    const was = info === undefined ? null : (running.valid(at.disk, info) ?? (await running.seed(at.disk)));
    await d.append(at.disk, op.text);
    const now = await running.appended(at.disk, was, op.text);
    return { result: { status: "written", path: at.path, kind: at.kind, op: "append", bytes: now.bytes, hash: now.after, before: now.before }, oldBytes: null, afterBytes: null };
  }
  const oldBytes = at.is === "file" ? ((await d.bytes(at.disk)) ?? null) : null;
  const beforeHash = oldBytes === null ? null : sha256(oldBytes);
  const old = oldBytes === null ? null : textOf(oldBytes);
  const unapplied = (result: Unapplied) => ({ result, oldBytes, afterBytes: oldBytes });
  if (op.op === "bytes") {
    await d.replace(at.disk, op.data, OWNER_ONLY_FILE);
    const result: Written = {
      status: "written",
      path: at.path,
      kind: at.kind,
      op: "bytes",
      bytes: op.data.byteLength,
      hash: sha256(op.data),
      before: beforeHash,
    };
    return { result, oldBytes, afterBytes: op.data };
  }
  let after: string | null;
  switch (op.op) {
    case "write":
      after = op.text;
      break;
    case "append":
      after = (old ?? "") + op.text;
      break;
    case "edit": {
      if (old === null) return unapplied({ status: "unapplied", path: at.path, reason: "missing" });
      const matches = op.old === "" ? 0 : occurrences(old, op.old);
      if (matches === 0) return unapplied({ status: "unapplied", path: at.path, reason: "no-match" });
      if (matches > 1 && op.all !== true) return unapplied({ status: "unapplied", path: at.path, reason: "several", matches });
      after = op.all === true ? old.split(op.old).join(op.new) : old.replace(op.old, () => op.new);
      break;
    }
    case "delete":
      if (old === null) return unapplied({ status: "unapplied", path: at.path, reason: "missing" });
      after = null;
      break;
  }
  if (after === null) await d.remove(at.disk);
  else if (op.op === "append" && old !== null) await d.append(at.disk, op.text);
  else await d.replace(at.disk, after, OWNER_ONLY_FILE);
  const afterBytes = after === null ? null : Buffer.from(after, "utf8");
  const result: Written = {
    status: "written",
    path: at.path,
    kind: at.kind,
    op: op.op,
    bytes: afterBytes === null ? 0 : afterBytes.byteLength,
    hash: afterBytes === null ? null : sha256(afterBytes),
    before: beforeHash,
  };
  return { result, oldBytes, afterBytes };
}

/** Shared window folders and per-turn folders a chat's folder keeps now, listed in one pass through `HostDisk`. */
async function sessionFoldersOnDisk(d: HostDisk, chatDisk: string): Promise<{ windows: Set<string>; turns: Map<string, Set<string>> }> {
  const windows = new Set<string>();
  const turns = new Map<string, Set<string>>();
  const folderNames = async (dir: string): Promise<string[]> => ((await d.list(dir)) ?? []).filter((e) => e.kind === "directory").map((e) => e.name);
  const isDir = async (dir: string): Promise<boolean> => (await d.info(dir))?.kind === "directory";
  const sessions = join(chatDisk, SESSIONS_FOLDER);
  for (const id of await folderNames(sessions)) {
    if (await isDir(join(sessions, id, WINDOWS_FOLDER))) windows.add(`${SESSIONS_FOLDER}/${id}/${WINDOWS_FOLDER}/`);
    for (const turn of await folderNames(join(sessions, id, TURNS_FOLDER))) {
      let set = turns.get(turn);
      if (set === undefined) turns.set(turn, (set = new Set()));
      set.add(`${SESSIONS_FOLDER}/${id}/${TURNS_FOLDER}/${turn}/`);
      if (await isDir(join(sessions, id, TURNS_FOLDER, turn, WINDOWS_FOLDER))) windows.add(`${SESSIONS_FOLDER}/${id}/${TURNS_FOLDER}/${turn}/${WINDOWS_FOLDER}/`);
    }
  }
  return { windows, turns };
}

/** The moved-names table and added tools/families from `@shipped/moves/*.yml`, read through `HostDisk`. */
async function readMovedTable(d: HostDisk, files: string): Promise<Moved> {
  const folder = join(files, SHIPPED_FOLDER, MOVES_FOLDER);
  const entries = await d.list(folder);
  if (entries === undefined) return {};
  const names = entries
    .filter((e) => e.kind === "file" && e.name.endsWith(".yml"))
    .map((e) => e.name)
    .sort();
  const lists = await Promise.all(
    names.map(async (name) => ({
      list: `${MOVES_FOLDER}/${name}`,
      text: (await d.text(join(folder, name))) ?? "",
    })),
  );
  return movedNamesOf(lists);
}

/** The tree's limits for a location, read through `HostDisk`. */
async function readTreeSettings(d: HostDisk, loc: ChatLocation): Promise<TreeSettings> {
  const texts: LevelText[] = [];
  for (const layer of treeLayers()) {
    if (layer.config === undefined) continue;
    const view = viewPath(layer.level, [layer.config]);
    const lookup = await locate(loc, view, d);
    if (lookup.ok && lookup.at.disk === null) continue;
    const text = lookup.ok && lookup.at.is === "file" && lookup.at.disk !== null ? ((await d.text(lookup.at.disk)) ?? null) : null;
    texts.push({ level: layer.level, file: view, text });
  }
  return readConfig(texts, null, TREE_SETTINGS).numbers(TREE_SETTING_DEFS);
}

/** Normalizes a group name, key, or `ensemble:<name>` into its group key; null when it holds no letter or digit. */
function ensembleKeyOf(raw: string): string | null {
  const trimmed = raw.trim();
  const stripped = trimmed.toLowerCase().startsWith(ENSEMBLE_PREFIX) ? trimmed.slice(ENSEMBLE_PREFIX.length).trim() : trimmed;
  const key = groupKey(stripped);
  return /[\p{L}\p{N}]/u.test(key) ? key : null;
}

/** Whether `agent` was spawned by or stands as an ensemble session (by session key or parent handle). */
function isEnsembleParent(agent: AgentRef): boolean {
  if (agent.key?.startsWith(ENSEMBLE_PREFIX) === true) return true;
  if (agent.parent === undefined) return false;
  return agent.parent === ENSEMBLE_DEFINITION || agent.parent.startsWith(ENSEMBLE_PREFIX) || agent.parent.startsWith(`${ENSEMBLE_DEFINITION}-`);
}

/** A compact stat fingerprint used to validate cached file/folder reads against on-disk mtime/inode/size changes. */
function statStamp(info: FileInfo | undefined): string | null {
  if (info === undefined) return null;
  return `${info.kind}:${info.dev ?? ""}:${info.ino ?? ""}:${info.size}:${info.mtimeMs}`;
}

/** Maximum entries and total bytes retained in the per-port file-read and list caches so long-running servers stay bounded. */
const MAX_READ_CACHE = 2_048;
export const READ_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const READ_CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_LIST_CACHE = 512;

type CachedRead =
  | { kind: "read"; disk: string; info: FileInfo; result: Extract<FileRead, { status: "read" }> }
  | { kind: "missing"; missingAt: string | null; result: Extract<FileRead, { status: "missing" }> };

interface CachedList {
  /** Layer level of this listing, so watcher-covered `@shipped/` listings skip per-call stat syscalls. */
  level: LayerLevel;
  /** Directories (or the nearest missing path) whose existence/mtime govern this listing. */
  dirs: { disk: string; stamp: string | null }[];
  /** Non-shipped file entries validated on hit when small, so external in-place size edits stay fresh. */
  files: { disk: string; stamp: string | null }[];
  result: Found;
}

/** Whether `target` equals `ancestor` or sits beneath it on disk. */
function isAtOrBelow(target: string, ancestor: string): boolean {
  return target === ancestor || target.startsWith(`${ancestor}${sep}`);
}

export function treeFiles(deps: TreeFilesDeps): TreeFiles {
  const d = deps.disk ?? hostDisk(deps.env ?? machineEnv({ cwd: deps.files }), { flushFolders: deps.flushFolders ?? false });
  /** What RPE knows of the files it has appended to or read a range of: their hash, size and lines. */
  const running = new RunningFiles(deps.hashStatesKept ?? TREE_DEFAULTS.hashStates, d);
  /** Self-validating caches invalidated surgically on tree writes/updates and watcher events. */
  const readCache = new Map<string, CachedRead>();
  const maxReadCacheBytes = deps.readCacheMaxBytes ?? READ_CACHE_MAX_BYTES;
  const maxReadCacheEntryBytes = deps.readCacheMaxEntryBytes ?? READ_CACHE_MAX_ENTRY_BYTES;
  let readCacheBytes = 0;
  const cachedReadBytes = (entry: CachedRead): number => (entry.kind === "read" ? entry.result.bytes : 0);
  const deleteReadCache = (key: string): void => {
    const prev = readCache.get(key);
    if (prev === undefined) return;
    readCache.delete(key);
    readCacheBytes = Math.max(0, readCacheBytes - cachedReadBytes(prev));
  };
  const clearReadCache = (): void => {
    readCache.clear();
    readCacheBytes = 0;
  };
  const touchReadCache = (key: string, entry: CachedRead): void => {
    readCache.delete(key);
    readCache.set(key, entry);
  };
  const listCache = new Map<string, CachedList>();
  const settingsCache = new Map<string, { stamps: (string | null)[]; settings: TreeSettings }>();
  let movedCache: { folderStamp: string | null; fileStamps: { path: string; stamp: string | null }[]; moved: Moved } | null = null;
  let cacheGen = 0;
  interface ActiveShippedWatch {
    disk: string;
    recursive: boolean;
    exclude?: WatchTarget["exclude"];
  }
  /** Active native `@shipped/` watch targets; cached reads/listings under `@shipped/` skip per-call `lstat` only when an active target actually covers that exact file or directory. */
  const activeShippedWatches = new Set<readonly ActiveShippedWatch[]>();
  const isExcludedByWatch = (segments: readonly string[], exclude: WatchTarget["exclude"] | undefined): boolean => {
    if (exclude === undefined) return false;
    for (const seg of segments) {
      if (exclude.hidden === true && seg.startsWith(".")) return true;
      if (exclude.names !== undefined && exclude.names.includes(seg)) return true;
    }
    return false;
  };
  const isShippedPathCovered = (diskPath: string, isDir: boolean): boolean => {
    for (const group of activeShippedWatches) {
      for (const target of group) {
        if (isDir) {
          if (!target.recursive) continue;
          if (target.exclude !== undefined && (target.exclude.hidden === true || (target.exclude.names !== undefined && target.exclude.names.length > 0))) continue;
          if (isAtOrBelow(diskPath, target.disk)) return true;
        } else {
          if (diskPath === target.disk) return true;
          if (!diskPath.startsWith(`${target.disk}${sep}`)) continue;
          const below = relative(target.disk, diskPath).split(sep);
          if (isExcludedByWatch(below, target.exclude)) continue;
          if (target.recursive || below.length === 1) return true;
        }
      }
    }
    return false;
  };
  const movesFolder = join(deps.files, SHIPPED_FOLDER, MOVES_FOLDER);
  const invalidateCaches = (): void => {
    cacheGen += 1;
    clearReadCache();
    listCache.clear();
    settingsCache.clear();
    movedCache = null;
  };
  /** Invalidates only cache entries that could be affected by a change at `diskPath`, preserving unrelated `@shipped/` and guidance caches across turn/session writes. */
  const invalidateDiskPath = (diskPath: string): void => {
    const parent = dirname(diskPath);
    for (const [k, entry] of readCache) {
      if (entry.kind === "read") {
        if (isAtOrBelow(entry.disk, diskPath) || isAtOrBelow(diskPath, entry.disk)) deleteReadCache(k);
      } else if (entry.missingAt !== null) {
        if (isAtOrBelow(diskPath, entry.missingAt) || isAtOrBelow(entry.missingAt, diskPath)) deleteReadCache(k);
      }
    }
    for (const [k, entry] of listCache) {
      if (
        entry.dirs.some((dir) => isAtOrBelow(diskPath, dir.disk) || isAtOrBelow(dir.disk, diskPath) || dir.disk === parent) ||
        entry.files.some((f) => isAtOrBelow(f.disk, diskPath) || isAtOrBelow(diskPath, f.disk))
      ) {
        listCache.delete(k);
      }
    }
    if (diskPath.endsWith(`${sep}${GLOBAL_CONFIG}`) || diskPath.endsWith(`${sep}${CHAT_CONFIG}`) || diskPath.endsWith(`${sep}${CHARACTER_CONFIG}`)) {
      settingsCache.clear();
    }
    if (isAtOrBelow(diskPath, movesFolder) || isAtOrBelow(movesFolder, diskPath)) {
      movedCache = null;
    }
  };
  const rememberRead = (gen: number, key: string, entry: CachedRead): void => {
    if (cacheGen !== gen) return;
    const bytes = cachedReadBytes(entry);
    if (bytes > maxReadCacheEntryBytes || bytes > maxReadCacheBytes) {
      deleteReadCache(key);
      return;
    }
    deleteReadCache(key);
    while (readCache.size >= MAX_READ_CACHE || (readCache.size > 0 && readCacheBytes + bytes > maxReadCacheBytes)) {
      const oldest = readCache.keys().next().value;
      if (oldest === undefined) break;
      deleteReadCache(oldest);
    }
    readCache.set(key, entry);
    readCacheBytes += bytes;
  };
  const rememberList = (gen: number, key: string, entry: CachedList): void => {
    if (cacheGen !== gen) return;
    if (listCache.size >= MAX_LIST_CACHE) {
      const oldest = listCache.keys().next().value;
      if (oldest !== undefined) listCache.delete(oldest);
    }
    listCache.set(key, entry);
  };
  const locKeyOf = (loc: ChatLocation): string => `${loc.character ?? ""}\0${loc.chat ?? ""}\0${loc.jobs === true ? "1" : "0"}`;
  async function cachedMovedTable(): Promise<Moved> {
    if (movedCache !== null && isShippedPathCovered(movesFolder, true)) return movedCache.moved;
    const gen = cacheGen;
    const folder = join(deps.files, SHIPPED_FOLDER, MOVES_FOLDER);
    const folderInfo = await d.info(folder).catch(() => undefined);
    const folderStamp = statStamp(folderInfo);
    const snapshot = movedCache;
    if (snapshot !== null && snapshot.folderStamp === folderStamp) {
      if (snapshot.fileStamps.length === 0) return snapshot.moved;
      const now = await Promise.all(snapshot.fileStamps.map(async (f) => statStamp(await d.info(f.path).catch(() => undefined))));
      if (now.every((s, i) => s === snapshot.fileStamps[i]?.stamp)) return snapshot.moved;
    }
    const moved = await readMovedTable(d, deps.files);
    const entries = folderInfo?.kind === "directory" ? ((await d.list(folder)) ?? []) : [];
    const fileStamps = await Promise.all(
      entries
        .filter((e) => e.kind === "file" && e.name.endsWith(".yml"))
        .map(async (e) => {
          const p = join(folder, e.name);
          return { path: p, stamp: statStamp(await d.info(p).catch(() => undefined)) };
        }),
    );
    if (cacheGen === gen) movedCache = { folderStamp, fileStamps, moved };
    return moved;
  }
  async function cachedTreeSettings(loc: ChatLocation): Promise<TreeSettings> {
    const gen = cacheGen;
    const paths: (string | null)[] = [
      join(loc.files, SHIPPED_FOLDER, GLOBAL_CONFIG),
      join(loc.files, GLOBAL_CONFIG),
      loc.character !== null && loc.jobs !== true ? join(loc.files, CHATS_FOLDER, loc.character, CHARACTER_CONFIG) : null,
      loc.jobs === true ? join(loc.files, JOBS_FOLDER, CHAT_CONFIG) : loc.character !== null && loc.chat !== null ? join(loc.files, CHATS_FOLDER, loc.character, loc.chat, CHAT_CONFIG) : null,
    ];
    const infos = await Promise.all(paths.map((p) => (p === null ? Promise.resolve(undefined) : d.info(p).catch(() => undefined))));
    if (infos.some((info) => info?.kind === "symlink")) return await readTreeSettings(d, loc);
    const stamps = infos.map(statStamp);
    const key = locKeyOf(loc);
    const cached = settingsCache.get(key);
    if (cached !== undefined && cached.stamps.length === stamps.length && cached.stamps.every((s, i) => s === stamps[i])) {
      return cached.settings;
    }
    const settings = await readTreeSettings(d, loc);
    if (cacheGen === gen) settingsCache.set(key, { stamps, settings });
    return settings;
  }
  /** Per-chat cached index of shared window folders and `sessions/<sess>/turns/<turn>/` folders: scanned once on first `places()` and updated incrementally on writes and unseen off-path turn lookups. */
  interface SessionFolderIndex {
    windows: Set<string>;
    turns: Map<string, Set<string>>;
    seenTurnNames: Set<string>;
  }
  const sessionIndexKept = new Map<string, Promise<SessionFolderIndex>>();
  const sessionRefreshInFlight = new Map<string, Promise<SessionFolderIndex>>();
  const chatDiskOf = (loc: ChatLocation): string | null => (loc.character === null || loc.chat === null || loc.jobs === true ? null : join(deps.files, CHATS_FOLDER, loc.character, loc.chat));
  async function sessionIndexOf(loc: ChatLocation): Promise<{ index: SessionFolderIndex; fresh: boolean } | null> {
    const disk = chatDiskOf(loc);
    if (disk === null) return null;
    let kept = sessionIndexKept.get(disk);
    let fresh = false;
    if (kept === undefined) {
      fresh = true;
      kept = sessionFoldersOnDisk(d, disk).then(({ windows, turns }) => ({
        windows,
        turns,
        seenTurnNames: new Set(turns.keys()),
      }));
      sessionIndexKept.set(disk, kept);
    }
    return { index: await kept, fresh };
  }
  async function refreshSessionIndex(disk: string, current: SessionFolderIndex): Promise<SessionFolderIndex> {
    let inFlight = sessionRefreshInFlight.get(disk);
    if (inFlight === undefined) {
      inFlight = sessionFoldersOnDisk(d, disk)
        .then(({ windows, turns }) => {
          for (const w of windows) current.windows.add(w);
          for (const [name, paths] of turns) {
            let set = current.turns.get(name);
            if (set === undefined) current.turns.set(name, (set = new Set()));
            for (const p of paths) set.add(p);
            current.seenTurnNames.add(name);
          }
          return current;
        })
        .finally(() => {
          sessionRefreshInFlight.delete(disk);
        });
      sessionRefreshInFlight.set(disk, inFlight);
    }
    return await inFlight;
  }
  /** A file written at a chat's level: keeps cached window and session/turn folders up to date with zero re-scans. */
  async function wroteAt(loc: ChatLocation, rest: readonly string[]): Promise<void> {
    const disk = chatDiskOf(loc);
    if (disk === null) return;
    const keptPromise = sessionIndexKept.get(disk);
    if (keptPromise === undefined) return;
    const winFolder = windowsFolderOf(rest);
    const turnName = rest[0] === SESSIONS_FOLDER && rest[1] !== undefined && rest[2] === TURNS_FOLDER && rest[3] !== undefined ? rest[3] : null;
    if (winFolder === null && turnName === null) return;
    const index = await keptPromise;
    if (winFolder !== null) index.windows.add(winFolder);
    if (turnName !== null) {
      const turnPath = `${SESSIONS_FOLDER}/${rest[1]}/${TURNS_FOLDER}/${turnName}/`;
      let set = index.turns.get(turnName);
      if (set === undefined) index.turns.set(turnName, (set = new Set()));
      set.add(turnPath);
      index.seenTurnNames.add(turnName);
    }
  }
  function check(scope: RunScope | UserScope): void {
    if (scope.user !== deps.user) throw new Error(`This RPE belongs to the Lumiverse user ${JSON.stringify(deps.user)}, not ${JSON.stringify(scope.user)}.`);
    const run = runOf(scope);
    if (run === undefined) return;
    safeId("session", run.session);
    if (run.turn !== undefined) safeId("turn", run.turn);
  }

  /** Where a scope's levels are on disk: its chat's; a job of no chat's notes and sessions under `jobs/`; or, with no chat in view, the tree's folder alone. */
  async function location(scope: RunScope | UserScope): Promise<ChatLocation> {
    check(scope);
    if (!namesChat(scope)) return { files: deps.files, character: null, chat: null, ...(runOf(scope) === undefined ? {} : { jobs: true as const }) };
    const folders = await deps.chats.folders(scope.user, scope.chat);
    return { files: deps.files, character: folders?.character ?? null, chat: folders?.chat ?? null };
  }

  /** Finds a path of the scope's view: with no chat in view, a path at a character's or a chat's level, the root among them, is outside it, save a job's own notes and sessions (`locate` keeps it to them). */
  async function lookupIn(scope: RunScope | UserScope, loc: ChatLocation, path: string): Promise<Lookup> {
    const found = await locate(loc, path, d);
    if (found.ok && !namesChat(scope) && !SHARED.includes(found.at.level) && !(loc.jobs === true && found.at.level === "chat")) return { ok: false, path: found.at.path, reason: "outside" };
    return found;
  }

  /**
   * Finds a path of the scope's view for a write. A path at a level of the scope's chat that has no folder yet places the chat first,
   * as its first turn places it, and is found again: whatever writes first (a job started before the chat's first message, his
   * switch of a rule) writes, and is never refused for a turn not yet played. A chat Lumiverse does not have is refused in words.
   */
  async function lookupToWrite(scope: RunScope | UserScope, path: string): Promise<{ loc: ChatLocation; lookup: Lookup }> {
    const loc = await location(scope);
    const lookup = await lookupIn(scope, loc, path);
    if (!lookup.ok || lookup.at.disk !== null || !namesChat(scope) || scope.chat === NO_CHAT || deps.place === undefined) return { loc, lookup };
    await deps.place(scope.user, scope.chat);
    const placed = await location(scope);
    return { loc: placed, lookup: await lookupIn(scope, placed, path) };
  }

  /**
   * The scope's places, for an agent where one is named: its session's and its turn's ids name folders, each no longer than the setting
   * `files.maxIdChars` at the chat's levels. An agent that plays a character, of a chat whose cast RPE reads, is given that character's
   * own folder of the workspace (`placesOf`); one of the character definition that plays no one (the stack's view of the definition)
   * is given none, as one whose character the cast does not hold. An ensemble's agent plays a group, never a character: it is given its
   * group's own folder, by the group's key, and none where it plays no group.
   */
  async function places(scope: RunScope, agent?: AgentRef): Promise<Places> {
    const loc = await location(scope);
    const { idChars } = await cachedTreeSettings(loc);
    for (const [what, id] of [["session", scope.session], ["turn", scope.turn]] as const) {
      if (id !== undefined && id.length > idChars) throw new Error(`A ${what} id names a folder, so it is at most ${idChars} characters (the setting files.maxIdChars), and this one is ${id.length}.`);
    }
    const turnFolder = namesChat(scope) && scope.turn !== undefined ? await deps.turnFolder(scope) : null;
    if (agent === undefined || !namesChat(scope)) return placesOf(scope, turnFolder);
    const [sessionInfo, rawUnreachedTurns] = await Promise.all([
      sessionIndexOf(loc),
      deps.unreachedTurns !== undefined ? Promise.resolve(deps.unreachedTurns(scope)) : Promise.resolve<readonly string[]>([]),
    ]);
    const activeTurnPath =
      scope.turn !== undefined && turnFolder !== null
        ? `${SESSIONS_FOLDER}/${safeId("session", scope.session)}/${TURNS_FOLDER}/${turnFolder}/`
        : undefined;
    const directUnreached: string[] = [];
    const bareTurnNames: string[] = [];
    for (const raw of rawUnreachedTurns) {
      const trimmed = raw.trim();
      if (trimmed === "") continue;
      if (trimmed.includes("/")) {
        const normalized = trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
        if (normalized !== activeTurnPath) directUnreached.push(normalized);
      } else if (trimmed !== turnFolder) {
        bareTurnNames.push(trimmed);
      }
    }
    const expandedTurnPaths: string[] = [];
    if (bareTurnNames.length > 0 && sessionInfo !== null) {
      const { index, fresh } = sessionInfo;
      const unseen = bareTurnNames.filter((name) => !index.seenTurnNames.has(name));
      if (unseen.length > 0) {
        const disk = chatDiskOf(loc);
        if (!fresh && disk !== null) {
          await refreshSessionIndex(disk, index);
        }
        for (const name of unseen) index.seenTurnNames.add(name);
      }
      for (const name of bareTurnNames) {
        for (const path of index.turns.get(name) ?? []) {
          if (path !== activeTurnPath) expandedTurnPaths.push(path);
        }
      }
    }
    const windows = sessionInfo === null ? [] : [...sessionInfo.index.windows];
    const unreached = [...directUnreached, ...expandedTurnPaths];
    const moves = readMoved(await cachedMovedTable());
    const defName = moves.definition(agent.definition);
    // An agent whose definition's name moved keeps the working folder kept under its old name where none stands under the new (4.42).
    const ownDefinition = async (): Promise<string> => {
      const disk = chatDiskOf(loc);
      if (disk === null) return defName;
      const folderOf = (def: string) => join(disk, WORKSPACE_FOLDER, AGENTS_WORKSPACE, def.replace(/[^A-Za-z0-9_-]/g, "-"));
      if ((await d.info(folderOf(defName)))?.kind === "directory") return defName;
      for (const old of moves.formerly(defName)) {
        if ((await d.info(folderOf(old)))?.kind === "directory") return old;
      }
      return defName;
    };
    const calls = deps.characterCalls?.of(scope, agent);
    // `workspace/agents/<definition>/` is used ONLY when the agent plays nobody; a character or ensemble always uses its cast folder.
    if (defName === ENSEMBLE_DEFINITION) {
      const resolved = agent.plays === undefined ? null : deps.castGroup !== undefined ? await deps.castGroup(scope, agent.plays) : ensembleKeyOf(agent.plays);
      const key = resolved === null ? null : ensembleKeyOf(resolved);
      return placesOf(scope, turnFolder, { id: agent.id, definition: defName, windows, unreached, ensemble: key, calls });
    }
    if (agent.plays === undefined) {
      return placesOf(scope, turnFolder, { id: agent.id, definition: await ownDefinition(), windows, unreached, ...(defName === CHARACTER_DEFINITION ? { character: null } : {}) });
    }
    // An ensemble-spawned reader/helper carries the ensemble's group key in `agent.plays` while `defName` is not `"ensemble"`.
    const explicitEnsemble = agent.plays.trim().toLowerCase().startsWith(ENSEMBLE_PREFIX) || isEnsembleParent(agent);
    if (explicitEnsemble && defName !== CHARACTER_DEFINITION) {
      const resolved = deps.castGroup !== undefined ? await deps.castGroup(scope, agent.plays) : ensembleKeyOf(agent.plays);
      const key = resolved === null ? null : ensembleKeyOf(resolved);
      return placesOf(scope, turnFolder, { id: agent.id, definition: defName, windows, unreached, ensemble: key, calls });
    }
    const character = deps.castCharacter === undefined ? null : await deps.castCharacter(scope, agent.plays);
    if (character !== null) {
      return placesOf(scope, turnFolder, { id: agent.id, definition: defName, windows, unreached, character: id8(character), calls });
    }
    if (defName !== CHARACTER_DEFINITION) {
      const resolved = deps.castGroup !== undefined ? await deps.castGroup(scope, agent.plays) : ensembleKeyOf(agent.plays);
      const key = resolved === null ? null : ensembleKeyOf(resolved);
      if (key !== null) return placesOf(scope, turnFolder, { id: agent.id, definition: defName, windows, unreached, ensemble: key, calls });
    }
    return placesOf(scope, turnFolder, { id: agent.id, definition: defName, windows, unreached, character: null, calls });
  }

  async function refusal(scope: RunScope | UserScope, path: string, reason: Refused["reason"], writer: Writer | OwnerWrite | undefined): Promise<Refused> {
    // A scope that names only the user writes nowhere; the owner's own press writes his config files alone.
    const run = runOf(scope);
    if (run === undefined || writer === "owner") return { status: "refused", path, reason, writable: [] };
    const at = await places(run, typeof writer === "object" ? writer : undefined);
    return { status: "refused", path, reason, writable: writer === undefined ? at.writable : writableFor(at, writer) };
  }

  async function disk(scope: RunScope, view: string): Promise<string | null> {
    const lookup = await locate(await location(scope), view, d);
    return lookup.ok ? lookup.at.disk : null;
  }

  async function find(scope: Scope | UserScope, query: FileQuery, signal?: AbortSignal): Promise<Found | Refused> {
    const gen = cacheGen;
    const loc = await location(scope);
    const limit = query.limit ?? (await cachedTreeSettings(loc)).findLimit;
    const listCacheKey =
      query.by === "list"
        ? `${namesChat(scope) ? "c" : "u"}\0${locKeyOf(loc)}\0${query.path ?? ""}\0${query.depth ?? 1}\0${limit}\0${query.after ?? ""}`
        : undefined;
    if (listCacheKey !== undefined) {
      const cached = listCache.get(listCacheKey);
      if (cached !== undefined) {
        if (cached.level === "shipped" && cached.dirs.length > 0 && cached.dirs.every((dir) => isShippedPathCovered(dir.disk, true))) return cached.result;
        const dirStamps = await Promise.all(cached.dirs.map(async (dir) => statStamp(await d.info(dir.disk).catch(() => undefined))));
        const dirsOk = dirStamps.every((s, i) => s === cached.dirs[i]?.stamp);
        if (dirsOk) {
          if (cached.files.length === 0) return cached.result;
          const fileStamps = await Promise.all(cached.files.map(async (f) => statStamp(await d.info(f.disk).catch(() => undefined))));
          if (fileStamps.every((s, i) => s === cached.files[i]?.stamp)) return cached.result;
        }
        listCache.delete(listCacheKey);
      }
    }
    const lookup = await lookupIn(scope, loc, query.path ?? "");
    if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, undefined);
    const at = lookup.at;
    const hits: FileHit[] = [];
    if (limit <= 0) return { status: "found", hits };
    // One hit past the limit is looked for, so that a find stopped at its limit knows that more were there and says so.
    const room = limit + 1;
    const found = (all: FileHit[], stopped: FindStopped = {}): Found => {
      const more = all.length > limit;
      const why: FindStopped = { ...stopped, ...(more ? { limit: { max: limit } } : {}) };
      return { status: "found", hits: more ? all.slice(0, limit) : all, ...(Object.keys(why).length > 0 ? { stopped: why } : {}) };
    };
    const root = at.level === "chat" && at.rest.length === 0;
    if (at.is === "none" || at.disk === null) {
      // A chat's folder not made yet still shows where the other levels are mounted.
      if (!root || query.by !== "list") {
        const empty = found(hits);
        if (listCacheKey !== undefined) {
          const missDisk = at.disk === null ? null : (at.missingAt ?? at.disk);
          rememberList(gen, listCacheKey, { level: at.level, dirs: missDisk === null ? [] : [{ disk: missDisk, stamp: null }], files: [], result: empty });
        }
        return empty;
      }
    }

    if (query.by === "list") {
      const walkedDirs: { disk: string; stamp: string | null }[] = [];
      const walkedFiles: { disk: string; stamp: string | null }[] = [];
      const trackFiles = at.level !== "shipped";
      if (at.is === "file" && at.disk !== null) {
        const info = at.info ?? (await d.info(at.disk));
        const size = at.size ?? info?.size;
        const res = found(size === undefined ? [] : [fileHit(at.level, at.rest, size)]);
        if (listCacheKey !== undefined) {
          rememberList(gen, listCacheKey, { level: at.level, dirs: [{ disk: at.disk, stamp: statStamp(info) }], files: [], result: res });
        }
        return res;
      }
      if (at.is === "folder" && at.disk !== null) {
        const depth = query.depth ?? 1;
        walkedDirs.push({ disk: at.disk, stamp: statStamp(at.info ?? (await d.info(at.disk).catch(() => undefined))) });
        const batch: Walked[] = [];
        const flush = async () => {
          const entries = batch.splice(0);
          const infos = await Promise.all(entries.map(e =>
            (e.folder ? depth > 1 : e.bytes === undefined || (trackFiles && walkedFiles.length < 16))
              ? d.info(e.disk).catch(() => undefined) : undefined));
          for (const [i, e] of entries.entries()) {
            const info = infos[i];
            if (e.folder) {
              if (depth > 1) walkedDirs.push({ disk: e.disk, stamp: statStamp(info) });
              hits.push({ path: viewPath(at.level, e.rest), type: "folder", level: at.level, kind: kindOf(at.level, e.rest) });
            } else {
              const size = e.bytes ?? info?.size;
              if (size === undefined) continue;
              hits.push(fileHit(at.level, e.rest, size));
              if (trackFiles && walkedFiles.length <= 16) walkedFiles.push({ disk: e.disk, stamp: statStamp(info) });
            }
          }
        };
        for await (const e of walk(loc, at.level, at.rest, at.disk, depth, d)) {
          if (query.after && viewPath(at.level, e.rest) + (e.folder ? "/" : "") <= query.after) continue;
          batch.push(e);
          if (batch.length === 16 || hits.length + batch.length >= room) await flush();
          if (hits.length >= room) break;
        }
        if (batch.length) await flush();
      }
      // The root shows where the other levels are mounted.
      if (root) {
        for (const level of ["shipped", "global", "character"] as const) hits.push({ path: MOUNTS[level], type: "folder", level, kind: "yours" });
        hits.sort((a, b) => byPath({ name: a.path, folder: a.type === "folder" }, { name: b.path, folder: b.type === "folder" }));
      }
      const res = found(hits);
      if (listCacheKey !== undefined && !root && (!trackFiles || walkedFiles.length <= 16)) {
        rememberList(gen, listCacheKey, { level: at.level, dirs: walkedDirs, files: trackFiles ? walkedFiles : [], result: res });
      }
      return res;
    }
    const settings = await cachedTreeSettings(loc);
    if (at.disk === null) return found(hits);
    const within = { ...at, disk: at.disk };

    if (query.by === "glob") {
      const glob = new Bun.Glob(query.pattern);
      const { grepMs } = settings;
      const stopAt = performance.now() + grepMs;
      const bounds: WalkBounds = { stopAt, maxEntries: GLOB_MAX_ENTRIES, ...(signal !== undefined ? { signal } : {}), visited: 0, stopped: false };
      let late = false;
      for await (const f of filesAt(loc, within, d, bounds)) {
        if (hits.length >= room) break;
        if (signal?.aborted === true || performance.now() >= stopAt) {
          late = true;
          break;
        }
        if (!glob.match(below(at, f.rest))) continue;
        const size = f.bytes ?? (await d.info(f.disk))?.size;
        if (size !== undefined) hits.push(fileHit(at.level, f.rest, size));
      }
      if (bounds.stopped === true) late = true;
      return found(hits, late ? { time: { ms: grepMs } } : {});
    }

    const pattern = new RegExp(query.literal === true ? query.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : query.pattern, query.ignoreCase === true ? "i" : "");
    const only = query.glob === undefined ? undefined : new Bun.Glob(query.glob);
    const { grepBytes, grepLineChars, grepMs } = settings;
    // A pattern may take time that grows with the cube of the text it is tested on, and the turn's folder holds very long lines:
    // each test slice is bounded to `grepLineChars` (chunking long lines with overlap so matches past char `grepLineChars` are still found,
    // while keeping each displayed snippet <= `grepLineChars`), and stops with what it found once it has run `grepMs`.
    const stopAt = performance.now() + grepMs;
    /** The files over the grep's size that it passed over, the hits whose line it cut, and whether it ran out of time with more to look at. */
    let large = 0;
    const cutLines = new Set<FileHit>();
    let late = false;
    const runGrep = async (text: string, most: number): Promise<GrepLines | "late"> => {
      const left = stopAt - performance.now();
      if (left <= 0) return "late";
      const ask = { text, source: pattern.source, flags: pattern.flags, lineChars: grepLineChars, most };
      try {
        return deps.workers === undefined ? grepLines({ ...ask, until: stopAt }) : await deps.workers.run("grepLines", ask, [], { timeoutMs: Math.ceil(left) });
      } catch (error) {
        if (error instanceof TaskTimedOut) return "late";
        throw error;
      }
    };
    const overlap = grepLineChars >= 4 ? Math.min(Math.floor(grepLineChars / 4), 128) : 0;
    const chunkStep = Math.max(1, grepLineChars - overlap);
    const grepBounds: WalkBounds = { stopAt, ...(signal !== undefined ? { signal } : {}), stopped: false };
    files: for await (const f of filesAt(loc, within, d, grepBounds)) {
      if (hits.length >= room) break;
      if (signal?.aborted === true || performance.now() >= stopAt) {
        late = true;
        break;
      }
      if (only !== undefined && !only.match(below(at, f.rest))) continue;
      const knownBytes = f.bytes ?? (await d.info(f.disk))?.size;
      if (knownBytes === undefined) continue;
      if (knownBytes > grepBytes) {
        large += 1;
        continue;
      }
      // Read, then looked at again from the tree's folder with no link followed: a file reached through a folder swapped for a link since the walk listed it is another file than the one that path names, and is passed over.
      const read = await d.opened(f.disk);
      if (read === undefined || read === "other") continue;
      const now = await lookAgain(d, loc, at.level, f.rest);
      if (now.is !== "file" || !sameFile(now.info, read.info)) continue;
      const data = read.data;
      if (data.byteLength > grepBytes) {
        large += 1;
        continue;
      }
      if (data.includes(0)) continue;
      if (stopAt - performance.now() <= 0) {
        late = true;
        break;
      }
      const bytes = data.byteLength;
      const fullText = textOf(data);
      const rawLines = fullText.split("\n");
      if (rawLines.at(-1) === "") rawLines.pop();
      const hasLong = rawLines.some((line) => line.length > grepLineChars);
      if (!hasLong) {
        const tested = await runGrep(fullText, room - hits.length);
        if (tested === "late") {
          late = true;
          break;
        }
        for (const m of tested.hits) {
          const hit: FileHit = { path: viewPath(at.level, f.rest), type: "file", level: at.level, kind: kindOf(at.level, f.rest), bytes, line: m.line, text: m.text };
          hits.push(hit);
          if (m.cut) cutLines.add(hit);
        }
        if (tested.late) {
          late = true;
          break;
        }
        continue;
      }
      // Mixed or long-line file: batch contiguous normal-length lines, and scan each long line in bounded overlapping chunks so matches past `grepLineChars` are found while keeping snippets <= `grepLineChars`.
      let batch: string[] = [];
      let batchStart = 1;
      const flushBatch = async (): Promise<boolean> => {
        if (batch.length === 0) return true;
        const tested = await runGrep(batch.join("\n"), room - hits.length);
        const startLine = batchStart;
        batch = [];
        if (tested === "late") {
          late = true;
          return false;
        }
        for (const m of tested.hits) {
          const hit: FileHit = { path: viewPath(at.level, f.rest), type: "file", level: at.level, kind: kindOf(at.level, f.rest), bytes, line: startLine + m.line - 1, text: m.text };
          hits.push(hit);
          if (m.cut) cutLines.add(hit);
        }
        if (tested.late) {
          late = true;
          return false;
        }
        return hits.length < room;
      };
      for (let i = 0; i < rawLines.length; i++) {
        if (hits.length >= room) break;
        const whole = rawLines[i]!;
        if (whole.length <= grepLineChars) {
          if (batch.length === 0) batchStart = i + 1;
          batch.push(whole);
          continue;
        }
        if (!(await flushBatch())) break files;
        const chunks: string[] = [];
        for (let off = 0; off < whole.length; off += chunkStep) {
          chunks.push(whole.slice(off, off + grepLineChars));
          if (off + grepLineChars >= whole.length) break;
        }
        const tested = await runGrep(chunks.join("\n"), 1);
        if (tested === "late") {
          late = true;
          break files;
        }
        const matched = tested.hits[0];
        if (matched !== undefined) {
          const hit: FileHit = { path: viewPath(at.level, f.rest), type: "file", level: at.level, kind: kindOf(at.level, f.rest), bytes, line: i + 1, text: matched.text };
          hits.push(hit);
          cutLines.add(hit);
        }
        if (tested.late) {
          late = true;
          break files;
        }
      }
      if (hits.length < room && !(await flushBatch())) break files;
    }
    if (grepBounds.stopped === true) late = true;
    const cutCount = hits.slice(0, limit).filter((hit) => cutLines.has(hit)).length;
    return found(hits, {
      ...(large > 0 ? { large: { files: large, bytes: grepBytes } } : {}),
      ...(cutCount > 0 ? { cut: { lines: cutCount, chars: grepLineChars } } : {}),
      ...(late ? { time: { ms: grepMs } } : {}),
    });
  }

  /**
   * Pi's watch over targets of the view, each target found as a read finds it (refused where a read
   * is), and its reports told back as view paths: a path below a target by its target's path and the
   * names below it; at a level's top, only a name the view holds there (`topRule`), or held there
   * when it was last seen and now gone. Reports are told in the order they came.
   */
  async function watch(scope: Scope | UserScope, targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher | Refused> {
    const loc = await location(scope);
    const mapped: {
      level: LayerLevel;
      rest: string[];
      disk: string;
      recursive: boolean;
      exclude?: WatchTarget["exclude"];
      top?: { allow: (entry: FileInfo) => Promise<boolean>; seen: Set<string> };
    }[] = [];
    for (const target of targets) {
      const lookup = await lookupIn(scope, loc, target.path);
      if (!lookup.ok) return refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      if (at.disk === null) continue;
      const allow = at.rest.length === 0 ? await topRule(loc, at.level, d) : null;
      const seen = new Set<string>();
      if (allow !== null) {
        for (const entry of (await d.list(at.disk)) ?? []) {
          if (entry.kind !== "symlink" && !isOsDropping(entry.name) && (await allow(entry))) seen.add(entry.name);
        }
      }
      mapped.push({
        level: at.level,
        rest: at.rest,
        disk: at.disk,
        recursive: target.recursive === true,
        ...(target.exclude !== undefined ? { exclude: target.exclude } : {}),
        ...(allow !== null ? { top: { allow, seen } } : {}),
      });
    }
    /** A reported path of the disk as the view's path; none where the view does not hold it. */
    const viewOf = async (path: string): Promise<string | undefined> => {
      const target = mapped.filter((m) => path === m.disk || path.startsWith(`${m.disk}${sep}`)).sort((a, b) => b.disk.length - a.disk.length)[0];
      if (target === undefined) return undefined;
      const below = path === target.disk ? [] : relative(target.disk, path).split(sep);
      if (below.some((seg) => isOsDropping(seg))) return undefined;
      const name = below[0];
      if (target.top !== undefined && name !== undefined) {
        let now: FileInfo | undefined;
        try {
          now = await d.info(join(target.disk, name));
        } catch (error) {
          if (error instanceof FileError && error.code === "invalid") return undefined;
          throw error;
        }
        if (now === undefined) {
          if (!target.top.seen.delete(name)) return undefined;
        } else if (now.kind !== "symlink" && (await target.top.allow(now))) target.top.seen.add(name);
        else return undefined;
      } else if (below.length > 0 && (await d.look(target.disk, below)).is === "link") {
        return undefined;
      }
      return viewPath(target.level, [...target.rest, ...below]);
    };
    let told = Promise.resolve();
    const shippedTargets: ActiveShippedWatch[] = mapped
      .filter((m) => m.level === "shipped")
      .map((m) => ({ disk: m.disk, recursive: m.recursive, ...(m.exclude !== undefined ? { exclude: m.exclude } : {}) }));
    const watcher = await d.watch(
      mapped.map((m) => ({ path: m.disk, recursive: m.recursive, ...(m.exclude !== undefined ? { exclude: m.exclude } : {}) })),
      (change) => {
        if (change.kind === "paths") {
          for (const p of change.paths) invalidateDiskPath(p);
        } else {
          if (change.kind === "failed") activeShippedWatches.delete(shippedTargets);
          invalidateCaches();
        }
        told = told
          .then(async () => {
            if (change.kind !== "paths") return onChange(change);
            const paths = [...new Set((await Promise.all(change.paths.map(viewOf))).filter((p): p is string => p !== undefined))].sort();
            if (paths.length > 0) onChange({ kind: "paths", paths });
          })
          .catch(() => onChange({ kind: "overflow" }));
      },
    );
    if (shippedTargets.length === 0 || watcher.mode !== "native") return watcher;
    activeShippedWatches.add(shippedTargets);
    let released = false;
    const origStop = watcher.stop.bind(watcher);
    return {
      mode: watcher.mode,
      async stop(ctx) {
        if (!released) {
          released = true;
          activeShippedWatches.delete(shippedTargets);
        }
        return await origStop(ctx);
      },
    };
  }

  return {
    disk: d,

    async layers(scope) {
      check(scope);
      // With no chat in view, the two levels every chat shares, under the same mounts.
      return namesChat(scope) ? treeLayers() : treeLayers().filter((layer) => SHARED.includes(layer.level));
    },

    places,

    async moved(scope) {
      check(scope);
      return await cachedMovedTable();
    },

    ...(deps.carried === undefined
      ? {}
      : {
          async carried(scope: Scope | UserScope): Promise<CarriedKey[]> {
            const loc = await location(scope);
            return await deps.carried!(scope.user, loc);
          },
        }),

    async read(scope, path, range): Promise<FileRead> {
      const gen = cacheGen;
      const loc = await location(scope);
      const cacheKey = range === undefined ? `${namesChat(scope) ? "c" : "u"}\0${locKeyOf(loc)}\0${path}` : undefined;
      if (cacheKey !== undefined) {
        const cached = readCache.get(cacheKey);
        if (cached !== undefined) {
          if (cached.kind === "missing") {
            if (cached.missingAt === null) {
              touchReadCache(cacheKey, cached);
              return cached.result;
            }
            const now = await d.info(cached.missingAt).catch(() => undefined);
            if (now === undefined) {
              touchReadCache(cacheKey, cached);
              return cached.result;
            }
          } else {
            if (cached.result.level === "shipped" && isShippedPathCovered(cached.disk, false)) {
              touchReadCache(cacheKey, cached);
              return cached.result;
            }
            const now = await d.info(cached.disk).catch(() => undefined);
            if (now !== undefined && now.kind === "file" && sameFile(cached.info, now) && cached.info.size === now.size && cached.info.mtimeMs === now.mtimeMs) {
              touchReadCache(cacheKey, cached);
              return cached.result;
            }
          }
          deleteReadCache(cacheKey);
        }
      }
      const lookup = await lookupIn(scope, loc, path);
      if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      if (at.is === "none" || at.disk === null) {
        const result: Extract<FileRead, { status: "missing" }> = { status: "missing", path: at.path };
        if (cacheKey !== undefined) rememberRead(gen, cacheKey, { kind: "missing", missingAt: at.disk === null ? null : (at.missingAt ?? at.disk), result });
        return result;
      }
      if (at.is === "folder") return { status: "missing", path: at.path, folder: true };
      if (range === undefined) {
        const data = await bytesOf(d, { ...at, disk: at.disk });
        if (data === undefined) return { status: "missing", path: at.path };
        if (data === "other") return await refusal(scope, at.path, "link", undefined);
        const part = cut(textOf(data), range);
        const result: Extract<FileRead, { status: "read" }> = { status: "read", path: at.path, level: at.level, kind: at.kind, text: part.text, start: part.start, end: part.end, lines: part.lines, bytes: data.byteLength, hash: sha256(data), modified: at.modified ?? 0 };
        if (cacheKey !== undefined && at.info !== undefined) rememberRead(gen, cacheKey, { kind: "read", disk: at.disk, info: at.info, result });
        return result;
      }
      // A range is read as a stream: the file's size, lines and hash come from what RPE kept of it, or from one pass over it that keeps them, never from holding it whole.
      const start = range.start ?? 1;
      if (!Number.isInteger(start) || start < 1) throw new RangeError(`A range starts at line 1 or later, not ${start}.`);
      if (range.end !== undefined && !Number.isInteger(range.end)) throw new RangeError(`A range ends at a whole line, not ${range.end}.`);
      const info = at.info ?? (await d.info(at.disk));
      if (info === undefined || info.kind !== "file") return { status: "missing", path: at.path };
      const state = running.valid(at.disk, info) ?? (await running.seed(at.disk));
      const lines = linesOf(state);
      const end = Math.min(range.end ?? lines, lines);
      const part = end < start ? { text: "" } : await scan(at.disk, start, end - start + 1, { early: true, host: d });
      return { status: "read", path: at.path, level: at.level, kind: at.kind, text: part.text, start, end: end < start ? start - 1 : end, lines, bytes: state.bytes, hash: state.hash.copy().digest("hex"), modified: state.mtimeMs };
    },

    async readBytes(scope, path, span?: ByteSpan): Promise<FileBytesRead> {
      const lookup = await lookupIn(scope, await location(scope), path);
      if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      if (at.is === "none" || at.disk === null) return { status: "missing", path: at.path };
      if (at.is === "folder") return { status: "missing", path: at.path, folder: true };
      const all = await bytesOf(d, { ...at, disk: at.disk });
      if (all === undefined) return { status: "missing", path: at.path };
      if (all === "other") return await refusal(scope, at.path, "link", undefined);
      const data =
        span === undefined
          ? all
          : all.subarray(
              Math.max(0, Math.min(span.offset, all.byteLength)),
              Math.max(0, Math.min(span.offset + Math.max(0, span.length), all.byteLength)),
            );
      return { status: "bytes", path: at.path, level: at.level, kind: at.kind, data: new Uint8Array(data), size: all.byteLength, hash: sha256(all), modified: at.modified ?? 0 };
    },

    find,

    watch,

    write(scope, path, op, by) {
      // The write takes its place as it is asked, before its file is found, so the writes of one file run in the order asked.
      return d.inOrder(async (place) => {
        const { loc, lookup } = await lookupToWrite(scope, path);
        if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, by);
        const run = runOf(scope);
        let writerPlaces: Places | undefined;
        if (by === "owner") {
          // The owner's own press writes the chat's config file or the global one; with no chat in view, the global one alone. Never journaled.
          const reason = lookup.at.disk === null ? "outside" : !namesChat(scope) && lookup.at.level !== "global" ? "mounted" : ownerRefusalFor(lookup.at);
          if (reason !== undefined || lookup.at.disk === null) return await refusal(scope, lookup.at.path, reason ?? "outside", by);
        } else {
          // With no chat in view, what is found is a level every chat shares: no one's to write through the port; save a job's own notes and session folder.
          if (run === undefined || (!namesChat(run) && lookup.at.level !== "chat")) return await refusal(scope, lookup.at.path, "mounted", by);
          writerPlaces = await places(run, typeof by === "object" ? by : undefined);
          const reason = lookup.at.disk === null ? "outside" : refusalFor(lookup.at, writableFor(writerPlaces, by));
          if (reason !== undefined || lookup.at.disk === null) return await refusal(scope, lookup.at.path, reason ?? "outside", by);
        }
        // One queue for each file on disk, however its path is spelt: a disk that folds case or Unicode holds `a.md` and `A.md` as one even before creation.
        const queueKey = lookup.at.is === "none" ? await fileKey(deps.files, lookup.at.disk, d) : lookup.at.disk;
        return place.one(queueKey, async () => {
          // Found again in this file's turn, so a write that waited sees what the one before it left.
          const again = await locate(loc, path, d);
          if (!again.ok) return await refusal(scope, again.path, again.reason, by);
          if (again.at.disk === null) return await refusal(scope, again.at.path, "outside", by);
          const before = again.at.size ?? 0;
          // Every write of an agent in a turn is recorded against `run.turn`, save what RPH keeps under the agent's own `cache/` (4.50).
          const inOwnCache = writerPlaces?.own !== undefined && again.at.path.startsWith(`${writerPlaces.own}${OWN_CACHE}`);
          const recorded = by !== "harness" && by !== "owner" && run !== undefined && namesChat(run) && run.turn !== undefined && !inOwnCache;
          const { result, oldBytes, afterBytes } = await apply(d, { ...again.at, disk: again.at.disk }, op, running, recorded);
          if (result.status === "written") invalidateDiskPath(again.at.disk);
          if (result.status === "written" && again.at.level === "chat" && run !== undefined && namesChat(run)) {
            await deps.chats.grew(run.user, run.chat, areaOf(again.at.rest), result.bytes - before);
            await wroteAt(loc, again.at.rest);
          }
          if (result.status === "written" && recorded && run !== undefined && namesChat(run) && run.turn !== undefined) {
            const { user, chat, turn } = run;
            const oldEnc = encodeBytes(oldBytes);
            const afterEnc = encodeBytes(afterBytes);
            await deps.writes.run(async (db) => {
              const row = await db.get<{ id: number }>(
                'INSERT INTO note_version ("user", chat, turn, agent, path, before, after, text, at, before_b64, text_b64) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id',
                [user, chat, turn, JSON.stringify(by), result.path, oldEnc.text, result.hash, afterEnc.text, deps.now(), oldEnc.b64, afterEnc.b64],
              );
              if (row !== null) await db.run('INSERT INTO tree_applied ("user", chat, write_id) VALUES ($1, $2, $3)', [user, chat, row.id]);
            }, "recording an agent's write");
          }
          return result;
        });
      });
    },

    async turnDisk(scope) {
      const at = await places(scope);
      return at.turn === undefined ? null : await disk(scope, at.turn);
    },

    async sessionDisk(scope) {
      return await disk(scope, (await places(scope)).session);
    },

    update(scope, path, change) {
      return d.inOrder(async (place) => {
        const { loc, lookup } = await lookupToWrite(scope, path);
        if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, "harness");
        const reason = lookup.at.disk === null ? "outside" : refusalFor(lookup.at, writableFor(await places(scope), "harness"));
        if (reason !== undefined || lookup.at.disk === null) return await refusal(scope, lookup.at.path, reason ?? "outside", "harness");
        const queueKey = lookup.at.is === "none" ? await fileKey(deps.files, lookup.at.disk, d) : lookup.at.disk;
        return place.one(queueKey, async () => {
          const again = await locate(loc, path, d);
          if (!again.ok) return await refusal(scope, again.path, again.reason, "harness");
          if (again.at.disk === null) return await refusal(scope, again.at.path, "outside", "harness");
          const old = again.at.is === "file" ? ((await d.text(again.at.disk)) ?? null) : null;
          const before = again.at.size ?? 0;
          const { result } = await apply(d, { ...again.at, disk: again.at.disk }, { op: "write", text: change(old) }, running, false);
          if (result.status !== "written") throw new Error(`${again.at.path} could not be changed (${result.reason}).`);
          invalidateDiskPath(again.at.disk);
          await deps.chats.grew(scope.user, scope.chat, areaOf(again.at.rest), result.bytes - before);
          await wroteAt(loc, again.at.rest);
          return result;
        });
      });
    },
  };
}
