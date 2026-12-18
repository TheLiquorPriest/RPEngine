// The agents' view of RPE's tree (plan §5, §5.1): a chat's folder as the root, the shipped, global and
// character levels mounted read-only, the three kinds of file, and where each writer may write. Every
// path is normalized here before anything acts on it; one that leaves the view or passes through a
// link is refused.
//
// What a mounted level leaves out of the view (the global level's `chats/` and `defaults/`; a character
// level's chats) is told by what a folder is on disk, never by how a path spells it: on a disk that
// folds case or Unicode, `@global/CHATS` or a name with a letter that folds to `s` reaches the same
// folder as `chats`, so the first folder below a mount is compared with the hidden ones by its device
// and inode. So is every segment of a path on such a disk: it is taken as the name of the entry that is
// there (`Persistent-Workspace/plan.md` is the note `persistent-workspace/plan.md`), so a file's kind and
// where it may be written follow from what it is, and two spellings of one file are one file to its
// writers' queue (`fileKey`).

import { basename, dirname, join } from "node:path";
import type { AgentRef, FileKind, Layer, TraceRecord } from "../shared/host-contracts";
import type { LayerLevel, OwnerWrite, Places, RefusalReason, RunScope, Writer } from "rp-harness/contracts";
import { FileError, type FileInfo, type HostDisk, type Looked, sameFile } from "rp-harness/helpers";
import { AGENTS_WORKSPACE, CAST_WORKSPACE, CHARACTER_CONFIG, CHARACTER_FOLDERS, CHAT_CONFIG, CHAT_FOLDERS, CHATS_FOLDER, ENSEMBLES_WORKSPACE, GENERATED_FILES, GLOBAL_CONFIG, GLOBAL_FOLDERS, JOBS_FOLDER, KEPT_ANSWER_FOLDERS, keptAnswerFile, MOUNTS, NOTES_FOLDER, SESSION_WRITABLE, SESSIONS_FOLDER, SHARED_WORKSPACE, SHIPPED_FOLDER, SHIPPED_FOLDERS, TURN_WRITABLE, TURNS_FOLDER, WINDOWS_FOLDER, WORKSPACE_FOLDER } from "./layout";
import { defaultDisk, BG_CONTEXT } from "./ranged";

/** The levels, farthest first, as every chat has them. */
export function treeLayers(): Layer[] {
  return [
    { level: "shipped", mount: MOUNTS.shipped, folders: { ...SHIPPED_FOLDERS }, config: GLOBAL_CONFIG },
    { level: "global", mount: MOUNTS.global, folders: { ...GLOBAL_FOLDERS }, config: GLOBAL_CONFIG },
    { level: "character", mount: MOUNTS.character, folders: { ...CHARACTER_FOLDERS }, config: CHARACTER_CONFIG },
    { level: "chat", mount: "", folders: { ...CHAT_FOLDERS }, config: CHAT_CONFIG },
  ];
}

/** An id that names a folder (a session's, a turn's): letters, digits, `_` and `-`, so it can reach nowhere else. How long one may be is a setting (`files.maxIdChars`). */
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

export function safeId(what: string, id: string): string {
  if (!SAFE_ID.test(id)) throw new Error(`A ${what} id must be letters, digits, "_" and "-": ${JSON.stringify(id)}.`);
  return id;
}

/** Whom a scope's places are asked for (`FilesPort.places(scope, agent)`): its handle (`id`), its definition, and for an agent that plays a character the folder name of that cast character (`id8` of its id), null where the cast holds no character of the name it plays, or for an ensemble's agent its group's (`ensemble`, the group's key), null where it plays none, each with the ids of its tool calls in the run (`CharacterCalls`); and the folders of shared windows the chat keeps now (`windowsFolderOf`), which no agent's file tools reach. */
export interface PlacesFor {
  id?: string;
  definition: string;
  character?: string | null;
  ensemble?: string | null;
  calls?: readonly string[];
  windows?: readonly string[];
  /** Additional chat-level folders (each ending in "/", e.g. discarded off-path turn folders) kept out of agents' file tools. */
  unreached?: readonly string[];
}

/**
 * A scope's places, its turn's folder named `turnFolder`; with no turn (a job's), its notes and its session's own folders. A chat's
 * agents may also write in its lasting workspace's shared folder (item 10); a job of no chat's are under `jobs/`, which has its notes
 * and sessions alone. Asked for an agent of a chat (item 10): the agent that plays a cast character reads and writes its character's
 * own folder of the workspace and nothing else of the chat's level (`own`, `reads`; none at all while the cast holds no such
 * character) but the whole of its own calls' answers, kept in its turn's folder (its session's, with no turn) when they were clipped or
 * given as a receipt, so the path such an answer names is one it may follow; no character reaches another's keeping, the notes, the
 * shared workspace or the rest of a turn's folders. Every other agent writes in its definition's own folder of the workspace as well
 * (`own`), reads the whole workspace, and reads and writes the characters' folders (`workspace/cast/`) and the ensembles' (`workspace/ensembles/`), so that the story's other
 * agents may leave a character something to find. No agent's file tools reach a folder of shared windows (`unreached`): the chat's,
 * its session's and its turn's, and every other the chat keeps (`windows`); an agent reads a window through the harness alone, as a
 * member of it, and RPH writes them as itself. An ensemble's agent is held as a character's is, to its group's own folder
 * (`workspace/ensembles/<group key>/`), which no character's agent and no other ensemble's reaches.
 */
export function placesOf(scope: RunScope, turnFolder: string | null, agent?: PlacesFor): Places {
  const notes = `${NOTES_FOLDER}/`;
  const session = `${SESSIONS_FOLDER}/${safeId("session", scope.session)}/`;
  const ofChat = "chat" in scope && typeof scope.chat === "string";
  const lasting = ofChat ? [notes, `${WORKSPACE_FOLDER}/${SHARED_WORKSPACE}/`] : [notes];
  const turn = scope.turn === undefined || turnFolder === null ? undefined : `${session}${TURNS_FOLDER}/${turnFolder}/`;
  const working = turn === undefined ? SESSION_WRITABLE.map((f) => `${session}${f}/`) : TURN_WRITABLE.map((f) => `${turn}${f}/`);
  // A chat's own shared windows are in its folder, written by RPH as itself (`writableFor`).
  const places: Places = { notes, session, ...(turn !== undefined ? { turn } : {}), writable: [...lasting, ...working], ...(ofChat ? { windows: `${WINDOWS_FOLDER}/` } : {}) };
  if (agent === undefined || !ofChat) return places;
  // A cast session's own folder: a character's, or an ensemble's; null where it plays nobody the cast holds.
  const castOwn = agent.character !== undefined ? (agent.character === null ? null : `${WORKSPACE_FOLDER}/${CAST_WORKSPACE}/${agent.character}/`) : agent.ensemble !== undefined ? (agent.ensemble === null ? null : `${WORKSPACE_FOLDER}/${ENSEMBLES_WORKSPACE}/${agent.ensemble}/`) : undefined;
  if (castOwn !== undefined) {
    if (castOwn === null) return { ...places, writable: [], reads: [] };
    const base = turn ?? session;
    const answers = (agent.calls ?? []).flatMap((call) => [
      ...KEPT_ANSWER_FOLDERS.map((folder) => `${base}${folder}${keptAnswerFile(call)}`),
      `${base}cache/results/${keptAnswerFile(`${call}.rescued`)}`,
    ]);
    // Per-agent prefixes for this agent's own given attachments (`cache/given/<agent>.`) and saved reads (`queries/<agent>.`):
    // keeps cast/ensemble given files in the turn/session cache instead of leaking permanently into `workspace/cast/<id8>/cache/given/`,
    // and lets the agent read its own doored reads without ever exposing another agent's or company head's files.
    const ownTag = agent.id !== undefined ? `${agent.definition}-${agent.id}`.replace(/[^A-Za-z0-9_-]/g, "-") : undefined;
    const ownFiles = ownTag !== undefined ? [`${base}cache/given/${ownTag}.`, `${base}queries/${ownTag}.`] : [];
    return { ...places, writable: [castOwn], own: castOwn, reads: [castOwn, ...ownFiles, ...answers] };
  }
  const own = `${WORKSPACE_FOLDER}/${AGENTS_WORKSPACE}/${agent.definition.replace(/[^A-Za-z0-9_-]/g, "-")}/`;
  const unreached = [...new Set([`${WINDOWS_FOLDER}/`, `${session}${WINDOWS_FOLDER}/`, ...(turn === undefined ? [] : [`${turn}${WINDOWS_FOLDER}/`]), ...(agent.windows ?? []), ...(agent.unreached ?? [])])];
  return { ...places, writable: [...lasting, own, `${WORKSPACE_FOLDER}/${CAST_WORKSPACE}/`, `${WORKSPACE_FOLDER}/${ENSEMBLES_WORKSPACE}/`, ...working], own, unreached };
}

/**
 * The tool calls of each agent that plays a character, by its run, as the trace hears each start (before the tool runs, so before its
 * answer is clipped or kept): what `placesOf` reads of a character's own answers. A run's calls are let go when it ends, a turn's with
 * its `run_ended`, a job's with the view that says it ended.
 */
export class CharacterCalls {
  /** Each run going on, by RPH's id for it: each of its agents that plays a character (`keyOf`), with the ids of its calls. */
  readonly #runs = new Map<string, Map<string, Set<string>>>();

  /** Takes a trace record: a tool call's start by an agent that plays a character, or a run's end. */
  heard(record: TraceRecord): void {
    const { event, agent } = record;
    if (event.kind === "tool_started") {
      if (agent?.plays === undefined) return;
      const key = keyOf(record.scope, agent);
      let run = this.#runs.get(record.run);
      if (run === undefined) this.#runs.set(record.run, (run = new Map()));
      let calls = run.get(key);
      if (calls === undefined) run.set(key, (calls = new Set()));
      calls.add(event.callId);
      return;
    }
    const ended = event.kind === "run_ended" ? record.run : event.kind === "job" && event.job.ended !== undefined ? event.job.id : null;
    if (ended !== null) this.#runs.delete(ended);
  }

  /** The ids of the calls `agent` made at `scope` in a run going on; none where it made none. */
  of(scope: RunScope, agent: AgentRef): string[] {
    const key = keyOf(scope, agent);
    for (const run of this.#runs.values()) {
      const calls = run.get(key);
      if (calls !== undefined) return [...calls];
    }
    return [];
  }
}

/** An agent of a run, by its scope and its handle. */
const keyOf = (scope: RunScope, agent: AgentRef): string => JSON.stringify([scope.user, scope.chat ?? null, scope.session, scope.turn ?? null, agent.id]);

/** Where a writer may write: its places, and for RPH itself the session's folder and the chat's own windows too (`Writer`); the owner's own press (`OwnerWrite`) is listed as an agent is. */
export function writableFor(places: Places, writer: Writer | OwnerWrite): string[] {
  return writer === "harness" ? [...places.writable, places.session, ...(places.windows !== undefined ? [places.windows] : [])] : places.writable;
}

/** Why the owner's own press may not write `at`: through the port only the config file of the chat's level, a character's or the global one is his to write (`OwnerWrite`). */
export function ownerRefusalFor(at: Located): RefusalReason | undefined {
  const config = at.level === "chat" ? CHAT_CONFIG : at.level === "character" ? CHARACTER_CONFIG : at.level === "global" ? GLOBAL_CONFIG : null;
  if (config !== null && at.rest.length === 1 && at.rest[0] === config) return undefined;
  return at.level === "shipped" ? "mounted" : "yours";
}

/** Where a chat's levels are on disk: the tree's folder, and the chat's character folder and its own folder; null for a chat not placed yet, whose two levels hold nothing. `jobs`: a job of no chat's view, whose chat level is the tree's `jobs/` folder (its notes and sessions alone). */
export interface ChatLocation {
  files: string;
  character: string | null;
  chat: string | null;
  jobs?: true;
}

/** A path in the view, found. */
export interface Located {
  /** The path as normalized, in the agents' view. */
  path: string;
  level: LayerLevel;
  /** Its segments below its level's folder. */
  rest: string[];
  /** Where it is on disk; null for a level of a chat not placed yet. */
  disk: string | null;
  kind: FileKind;
  is: "file" | "folder" | "none";
  /** A file's size and when it last changed, as it was found. */
  size?: number;
  modified?: number;
  /** What the file found is on its disk (Pi's `FileInfo`), to know that what is read is that file (`sameFile`). */
  info?: FileInfo;
  /** When `is === "none"`, the shallowest missing path on disk below `loc.files`, for fast missing-path revalidation. */
  missingAt?: string;
}

export type Lookup = { ok: true; at: Located } | { ok: false; path: string; reason: RefusalReason };

/** A file's kind by its level and its segments below the level's folder (plan §5.1): the global level's notes folder holds notes too (R-175), and a chat's workspace is of the notes kind (item 10) though it does not follow the turn (`followsTurn`). */
export function kindOf(level: LayerLevel, rest: readonly string[]): FileKind {
  if (level === "global") return rest[0] === NOTES_FOLDER ? "notes" : "yours";
  if (level !== "chat") return "yours";
  if (rest[0] === NOTES_FOLDER || rest[0] === WORKSPACE_FOLDER) return "notes";
  if (rest[0] === SESSIONS_FOLDER || rest[0] === WINDOWS_FOLDER) return "generated";
  if (rest.length === 1 && rest[0] !== undefined && GENERATED_FILES.includes(rest[0])) return "generated";
  return "yours";
}

/** Whether an agent's write to a file is taken back with its turn (a swipe, a deleted turn, a branch): the chat's notes alone. The workspace outlasts the turn, and a file of the user's own is his. */
export function followsTurn(level: LayerLevel, rest: readonly string[]): boolean {
  return level === "chat" && rest[0] === NOTES_FOLDER;
}

export function viewPath(level: LayerLevel, rest: readonly string[]): string {
  return level === "chat" ? rest.join("/") : `${MOUNTS[level]}${rest.join("/")}`;
}

/** The segments from the tree's folder down to a level's own folder; null for a level of a chat not placed. */
export function levelBase(loc: ChatLocation, level: LayerLevel): string[] | null {
  if (level === "shipped") return [SHIPPED_FOLDER];
  if (level === "global") return [];
  if (level === "chat" && loc.jobs === true) return [JOBS_FOLDER];
  if (loc.character === null) return null;
  if (level === "character") return [CHATS_FOLDER, loc.character];
  return loc.chat === null ? null : [CHATS_FOLDER, loc.character, loc.chat];
}

async function infoOf(d: HostDisk, path: string): Promise<FileInfo | undefined> {
  try {
    return await d.info(path);
  } catch (error) {
    if (error instanceof FileError && error.code === "invalid") return undefined;
    throw error;
  }
}

function sameIdentity(a: FileInfo, b: FileInfo): boolean {
  return a.dev !== undefined && a.ino !== undefined && b.dev !== undefined && b.ino !== undefined && a.dev === b.dev && a.ino === b.ino;
}

/** A name as a disk that folds case and Unicode compares it. */
function fold(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/** Whether the disk of each tree folder folds case, once it is known: the folder found again under its name in another case is itself. */
const FOLDS = new Map<string, { folds: boolean; canonicalizes: boolean }>();

async function foldsCase(files: string, d: HostDisk): Promise<{ folds: boolean; canonicalizes: boolean }> {
  const key = `${d.env.id}\0${files}`;
  const known = FOLDS.get(key);
  if (known !== undefined) return known;
  const name = basename(files);
  const other = name.toUpperCase() === name ? name.toLowerCase() : name.toUpperCase();
  const otherPath = join(dirname(files), other);
  const [own, again] = await Promise.all([d.folderIdentity(files), other === name ? undefined : d.folderIdentity(otherPath)]);
  // Not known until the folder is there: a tree not made yet is asked again.
  if (own === undefined) return { folds: false, canonicalizes: false };
  const folds = again !== undefined && own === again;
  let canonicalizes = false;
  if (folds && other !== name) {
    const [c1, c2] = await Promise.all([d.env.canonicalPath(files, BG_CONTEXT), d.env.canonicalPath(otherPath, BG_CONTEXT)]);
    canonicalizes = c1.ok && c2.ok && c1.value === c2.value;
  }
  const result = { folds, canonicalizes };
  FOLDS.set(key, result);
  return result;
}

/** What the queue of a file's writers is keyed by: its place on disk, as the disk tells names apart. */
export async function fileKey(files: string, disk: string, d: HostDisk = defaultDisk()): Promise<string> {
  return (await foldsCase(files, d)).folds ? fold(disk) : disk;
}

/** The names a chat's folder holds at its top that RPE gives: one not there yet is that name however it is spelt, on a disk that folds. */
const CHAT_TOP: readonly string[] = [NOTES_FOLDER, WORKSPACE_FOLDER, SESSIONS_FOLDER, WINDOWS_FOLDER, CHAT_CONFIG, ...GENERATED_FILES, ...Object.values(CHAT_FOLDERS)];
/** And the global level's. */
const GLOBAL_TOP: readonly string[] = [NOTES_FOLDER, GLOBAL_CONFIG, ...Object.values(GLOBAL_FOLDERS)];

/** The name of the entry of `parent` that `found` is: its own spelling where the disk folds case or Unicode. */
async function nameOf(d: HostDisk, parent: string, name: string, found: FileInfo, canonicalizes: boolean): Promise<string> {
  if (canonicalizes && found.kind !== "symlink") {
    const canon = await d.env.canonicalPath(join(parent, name), BG_CONTEXT);
    if (canon.ok) {
      const own = basename(canon.value);
      if (fold(own) === fold(name)) return own;
    }
  }
  const entries = await d.list(parent);
  if (entries === undefined) return name;
  if (entries.some((e) => e.name === name)) return name;
  for (const entry of entries) {
    if (entry.dev !== undefined && entry.ino !== undefined && found.dev !== undefined && found.ino !== undefined) {
      if (sameIdentity(entry, found)) return entry.name;
    } else {
      const info = await infoOf(d, join(parent, entry.name));
      if (info !== undefined && sameFile(info, found)) return entry.name;
    }
  }
  return name;
}

/** A level's segments as the disk names what is there, on a disk that folds: each that exists by its own entry's name, the first that does not by RPE's name for it, when it is one. */
async function asOnDisk(d: HostDisk, levelDisk: string, level: LayerLevel, rest: readonly string[], canonicalizes: boolean): Promise<string[]> {
  const out: string[] = [];
  let parent = levelDisk;
  for (const [i, name] of rest.entries()) {
    const found = await infoOf(d, join(parent, name));
    if (found === undefined) {
      const top = i === 0 ? (level === "chat" ? CHAT_TOP : level === "global" ? GLOBAL_TOP : []) : [];
      out.push(top.find((known) => fold(known) === fold(name)) ?? name, ...rest.slice(i + 1));
      return out;
    }
    const own = await nameOf(d, parent, name, found, canonicalizes);
    out.push(own);
    // Links are not followed: what is below one is refused as it is found.
    if (found.kind !== "directory") {
      out.push(...rest.slice(i + 1));
      return out;
    }
    parent = join(parent, own);
  }
  return out;
}

/**
 * What decides whether an entry right under a mounted level's folder is in the view, by what it is on
 * disk: the global level hides the folder of the chats and the shipped level's; a character level shows
 * its files and its three guidance folders, never its chats. Null: everything there is in the view.
 */
export async function topRule(loc: ChatLocation, level: LayerLevel, d: HostDisk = defaultDisk()): Promise<((entry: FileInfo) => Promise<boolean>) | null> {
  const identityOf = async (entry: FileInfo): Promise<string | undefined> =>
    entry.dev !== undefined && entry.ino !== undefined ? `${entry.dev}:${entry.ino}` : await d.folderIdentity(entry.path);
  if (level === "global") {
    const hidden = new Set<string>();
    for (const name of [CHATS_FOLDER, SHIPPED_FOLDER, JOBS_FOLDER]) {
      const id = await d.folderIdentity(join(loc.files, name));
      if (id !== undefined) hidden.add(id);
    }
    return async (entry) => {
      if (entry.kind !== "directory") return true;
      const id = await identityOf(entry);
      return id === undefined || !hidden.has(id);
    };
  }
  if (level === "character") {
    const base = levelBase(loc, level);
    if (base === null) return async () => false;
    const folder = join(loc.files, ...base);
    const shown = new Set<string>();
    for (const name of Object.values(CHARACTER_FOLDERS)) {
      const id = await d.folderIdentity(join(folder, name));
      if (id !== undefined) shown.add(id);
    }
    return async (entry) => {
      if (entry.kind !== "directory") return true;
      const id = await identityOf(entry);
      return id !== undefined && shown.has(id);
    };
  }
  return null;
}

/**
 * Finds a path of the view. Refused: `invalid` (a NUL, a backslash), `outside` (above the root, or into
 * what a mounted level leaves out), `link` (any part of it on disk, from the tree's folder down, is a
 * link).
 */
export async function locate(loc: ChatLocation, path: string, d: HostDisk = defaultDisk()): Promise<Lookup> {
  if (path.includes("\0") || path.includes("\\")) return { ok: false, path, reason: "invalid" };
  const segments: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.pop() === undefined) return { ok: false, path, reason: "outside" };
      continue;
    }
    segments.push(part);
  }
  const first = segments[0];
  // A mount is a name of the view, not a folder: on a disk that folds, it is named in any case.
  const { folds, canonicalizes } = await foldsCase(loc.files, d);
  const mount = first === undefined ? undefined : folds ? first.toLowerCase() : first;
  const level: LayerLevel = mount === "@global" ? "global" : mount === "@character" ? "character" : mount === "@shipped" ? "shipped" : "chat";
  const spelt = level === "chat" ? segments : segments.slice(1);
  const base = levelBase(loc, level);
  const rest = folds && base !== null ? await asOnDisk(d, join(loc.files, ...base), level, spelt, canonicalizes) : spelt;
  const normalized = viewPath(level, rest);
  // A job of no chat sees, at the root, its notes and `sessions/` and nothing else of a character's or a chat's level.
  if (loc.jobs === true && (level === "character" || (level === "chat" && rest[0] !== NOTES_FOLDER && rest[0] !== SESSIONS_FOLDER))) return { ok: false, path: normalized, reason: "outside" };
  const kind = kindOf(level, rest);
  if (base === null) return { ok: true, at: { path: normalized, level, rest, disk: null, kind, is: "none" } };
  const disk = join(loc.files, ...base, ...rest);

  // Links are not followed (§5.1): every part that exists, from the tree's folder down, is looked at itself.
  let is: Located["is"] = "folder";
  let fileInfo: FileInfo | undefined;
  let missingAt: string | undefined;
  let top: ((entry: FileInfo) => Promise<boolean>) | null | undefined;
  const parts = [...base, ...rest];
  for (let i = 1; i <= parts.length; i++) {
    const stepDisk = join(loc.files, ...parts.slice(0, i));
    const found = await infoOf(d, stepDisk);
    if (found === undefined) {
      is = "none";
      missingAt = stepDisk;
      break;
    }
    if (found.kind === "symlink") return { ok: false, path: normalized, reason: "link" };
    if (i === base.length + 1 && found.kind === "directory") {
      top ??= await topRule(loc, level, d);
      if (top !== null && !(await top(found))) return { ok: false, path: normalized, reason: "outside" };
    }
    if (found.kind !== "directory") {
      is = i === parts.length && found.kind === "file" ? "file" : "none";
      if (is === "file") fileInfo = found;
      break;
    }
  }
  return { ok: true, at: { path: normalized, level, rest, disk, kind, is, ...(fileInfo !== undefined ? { size: fileInfo.size, modified: fileInfo.mtimeMs, info: fileInfo } : {}), ...(missingAt !== undefined ? { missingAt } : {}) } };
}

/** What a path below a level's folder is now, each part looked at itself (`HostDisk.look`): for a file read from a walk, the look after its read. */
export function lookAgain(d: HostDisk, loc: ChatLocation, level: LayerLevel, rest: readonly string[]): Promise<Looked> {
  const base = levelBase(loc, level);
  if (base === null) return Promise.resolve({ is: "none" });
  return d.look(loc.files, [...base, ...rest]);
}

/** What an operating system leaves in a folder of its own accord, compared without case: Finder's `.DS_Store`, Windows' `Thumbs.db` and `desktop.ini`. */
const OS_DROPPINGS: Readonly<Record<string, true>> = { ".ds_store": true, "thumbs.db": true, "desktop.ini": true };

/**
 * Whether a name is an operating system's own dropping and no file of the user's or of guidance: one of `OS_DROPPINGS`, or an AppleDouble
 * file (`._` and a name) that macOS writes beside a file on a disk that cannot hold its attributes. The tree's entries leave them out
 * (`entriesOf`), so no listing, count, stack or update holds one, at any level; nothing of RPE's deletes one but the removal of an empty
 * folder, which takes a folder that holds only droppings with them.
 */
export function isOsDropping(name: string): boolean {
  return name.startsWith("._") || OS_DROPPINGS[name.toLowerCase()] === true;
}

/** The entries of a folder in the view, by name, links, anything but files and folders, and an operating system's droppings (`isOsDropping`) left out; at a mounted level's top, only what is part of the view. */
export async function entriesOf(loc: ChatLocation, level: LayerLevel, rest: readonly string[], disk: string, d: HostDisk = defaultDisk()): Promise<{ name: string; folder: boolean; bytes: number }[]> {
  const found = await d.list(disk);
  if (found === undefined) return [];
  const plain = found.filter((e) => e.kind !== "symlink" && (e.kind === "directory" || e.kind === "file") && !isOsDropping(e.name));
  const top = rest.length === 0 ? await topRule(loc, level, d) : null;
  if (top === null) return plain.map((e) => ({ name: e.name, folder: e.kind === "directory", bytes: e.size }));
  const kept: { name: string; folder: boolean; bytes: number }[] = [];
  for (const e of plain) {
    if (await top(e)) kept.push({ name: e.name, folder: e.kind === "directory", bytes: e.size });
  }
  return kept;
}

/**
 * Why a writer may not write at a path, or undefined when it may: only inside one of its writable
 * folders (§5.1). A mounted level is no one's to write through the port; a generated file outside the
 * writer's folders is refused as generated; everything else outside them is the user's.
 */
export function refusalFor(at: Located, writable: readonly string[]): RefusalReason | undefined {
  if (at.level !== "chat") return "mounted";
  if (writable.some((w) => at.path.startsWith(w) && at.path.length > w.length)) return undefined;
  return at.kind === "generated" ? "generated" : "yours";
}
