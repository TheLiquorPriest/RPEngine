// RPE's file port (plan §5, §5.1; `FilesPort` in `rp-harness/contract`): reads and finds over a chat's
// view of the tree, and writes held to where each writer may write. Every note an agent writes in a
// turn is recorded against that turn as a version of the note (`note_version`), with what the file
// held before and after, so a swipe, a delete or a branch can put the notes back (`notes.ts`). A scope
// that names only the user sees the shipped and global levels alone, and writes nowhere. A find that
// stopped before it had looked everywhere says why: its limit, a file too large, a line cut, its time.

import { appendFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import type { AgentRef, ByteSpan, CarriedKey, FileBytesRead, FileHit, FileOp, FileQuery, FileRead, FilesPort, FindStopped, Found, LayerLevel, OwnerWrite, Places, Range, Refused, RunScope, Scope, Unapplied, UserScope, Writer, Written } from "rp-harness/contract";
import { movesOf as readMoved } from "rp-harness/helpers";
import { type GrepLines, grepLines, TaskTimedOut, type Workers } from "../app";
import { isMissing, oneFileAtATime, writeWhole } from "../app/disk";
import type { TreeChats, TreeWrites } from "./chats";
import { windowFolders } from "./keeping";
import { AGENTS_WORKSPACE, areaOf, CHARACTER_DEFINITION, CHATS_FOLDER, id8, MOUNTS, NO_CHAT, windowsFolderOf, WORKSPACE_FOLDER } from "./layout";
import { readMovedNames } from "./moves";
import { ENSEMBLE_DEFINITION, groupKey } from "../shared/cast-group";
import { TREE_DEFAULTS, treeSettingsOf } from "./settings";
import { scan } from "./ranged";
import { linesOf, RunningFiles } from "./running";
import { type CharacterCalls, type ChatLocation, entriesOf, fileKey, kindOf, type Located, locate, type Lookup, ownerRefusalFor, placesOf, refusalFor, safeId, treeLayers, viewPath, writableFor } from "./view";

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
  chats: TreeChats;
  /** Places a chat not placed yet (`chatPlacer`), so a write at its levels has their folders; absent where RPE cannot (a test's own tree), and a write there is refused as outside. */
  place?(user: string, chat: string): Promise<unknown>;
  /** The folder name of the scope's turn (`turnFolderName`); null for a turn RPE does not know. */
  turnFolder(scope: Scope): Promise<string | null>;
  /**
   * The id of the cast character an agent that plays `plays` plays at the scope's chat and turn, as the cast finds it by name; null where
   * the cast holds none of the name. Its own folder of the workspace is named by it (item 10). Absent: no agent has a character's folder
   * (a test's own tree), and every agent is given the places of one that plays nobody.
   */
  castCharacter?(scope: Scope, plays: string): Promise<string | null>;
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
}

/** RPE's file port, and where a chat's turn folder is on disk for the parts of RPE that write it. */
export interface TreeFiles extends FilesPort {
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
}

/** Everything below a folder, `depth` folders deep, in the order of their paths: no links, nothing but files and folders, and at a mounted level's top only what is in the view. */
export async function* walk(loc: ChatLocation, level: LayerLevel, rest: readonly string[], disk: string, depth: number): AsyncGenerator<Walked> {
  const entries = (await entriesOf(loc, level, rest, disk)).sort(byPath);
  for (const e of entries) {
    const below = [...rest, e.name];
    const at = join(disk, e.name);
    yield { rest: below, folder: e.folder, disk: at };
    if (e.folder && depth > 1) yield* walk(loc, level, below, at, depth - 1);
  }
}

async function* filesAt(loc: ChatLocation, at: Located & { disk: string }): AsyncGenerator<Walked> {
  if (at.is === "file") {
    yield { rest: at.rest, folder: false, disk: at.disk };
    return;
  }
  for await (const e of walk(loc, at.level, at.rest, at.disk, Number.POSITIVE_INFINITY)) if (!e.folder) yield e;
}

/** A file's path below the folder a find looked under; a file found itself is its own name. */
function below(at: Located, rest: readonly string[]): string {
  return at.is === "file" ? (rest.at(-1) ?? "") : rest.slice(at.rest.length).join("/");
}

/** A file as a hit, with its size now; null for a file that is gone since its folder was listed, as the temporary file of an atomic write is when it is renamed to its name. */
async function fileHit(level: LayerLevel, rest: string[], disk: string): Promise<FileHit | null> {
  try {
    return { path: viewPath(level, rest), type: "file", level, kind: kindOf(level, rest), bytes: (await stat(disk)).size };
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** A file's size now; 0 for none. */
async function sizeOfFile(disk: string): Promise<number> {
  return await stat(disk).then(
    (s) => s.size,
    () => 0,
  );
}

function occurrences(text: string, old: string): number {
  let n = 0;
  for (let i = text.indexOf(old); i !== -1; i = text.indexOf(old, i + old.length)) n++;
  return n;
}

/** Applies a change to a file the writer may write, and gives the result with the file's bytes before and after it (null: none) when `keepOld` is true. */
async function apply(at: Located & { disk: string }, op: FileOp, running: RunningFiles, keepOld: boolean): Promise<{ result: Written | Unapplied; oldBytes: Uint8Array | null; afterBytes: Uint8Array | null }> {
  if (at.is === "folder") return { result: { status: "unapplied", path: at.path, reason: "folder" }, oldBytes: null, afterBytes: null };
  // An append to a file whose texts nobody records costs the append alone: its hashes come from what is known of the file.
  if (op.op === "append" && !keepOld) {
    const info = at.is === "file" ? await stat(at.disk) : null;
    const was = info === null ? null : (running.valid(at.disk, info) ?? (await running.seed(at.disk)));
    await mkdir(dirname(at.disk), { recursive: true });
    await appendFile(at.disk, op.text, "utf8");
    const now = await running.appended(at.disk, was, op.text);
    return { result: { status: "written", path: at.path, kind: at.kind, op: "append", bytes: now.bytes, hash: now.after, before: now.before }, oldBytes: null, afterBytes: null };
  }
  const oldBytes = at.is === "file" ? await readFile(at.disk) : null;
  const beforeHash = oldBytes === null ? null : sha256(oldBytes);
  const old = oldBytes === null ? null : oldBytes.toString("utf8");
  const unapplied = (result: Unapplied) => ({ result, oldBytes, afterBytes: oldBytes });
  if (op.op === "bytes") {
    await mkdir(dirname(at.disk), { recursive: true });
    await writeWhole(at.disk, op.data);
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
  if (after === null) await rm(at.disk);
  else {
    await mkdir(dirname(at.disk), { recursive: true });
    if (op.op === "append" && old !== null) await appendFile(at.disk, op.text, "utf8");
    else await writeWhole(at.disk, after);
  }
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

export function treeFiles(deps: TreeFilesDeps): TreeFiles {
  /** What RPE knows of the files it has appended to or read a range of: their hash, size and lines. */
  const running = new RunningFiles(deps.hashStatesKept ?? TREE_DEFAULTS.hashStates);
  /** The folders of shared windows each chat keeps, by its folder on disk: found by one look through its sessions the first time an agent's places are asked there, and grown by each file written in one since. */
  const windowsKept = new Map<string, Promise<Set<string>>>();
  const chatDiskOf = (loc: ChatLocation): string | null => (loc.character === null || loc.chat === null || loc.jobs === true ? null : join(deps.files, CHATS_FOLDER, loc.character, loc.chat));
  async function windowsOf(loc: ChatLocation): Promise<string[]> {
    const disk = chatDiskOf(loc);
    if (disk === null) return [];
    let kept = windowsKept.get(disk);
    if (kept === undefined) windowsKept.set(disk, (kept = windowFolders(disk).then((found) => new Set(found))));
    return [...(await kept)];
  }
  /** A file written at a chat's level: where it is in a folder of shared windows the chat's look has found already, that folder is kept with them. */
  async function wroteAt(loc: ChatLocation, rest: readonly string[]): Promise<void> {
    const folder = windowsFolderOf(rest);
    const disk = chatDiskOf(loc);
    if (folder === null || disk === null) return;
    (await windowsKept.get(disk))?.add(folder);
  }
  function check(scope: RunScope | UserScope): void {
    if (scope.user !== deps.user) throw new Error(`This RPE belongs to the Lumiverse user ${JSON.stringify(deps.user)}, not ${JSON.stringify(scope.user)}.`);
    const run = runOf(scope);
    if (run === undefined) return;
    safeId("session", run.session);
    if (run.turn !== undefined) safeId("turn", run.turn);
  }

  /** Where a scope's levels are on disk: its chat's; a job of no chat's notes and sessions under `jobs/`; or, with no chat in view, the tree's folder alone. */
  function location(scope: RunScope | UserScope): ChatLocation {
    check(scope);
    if (!namesChat(scope)) return { files: deps.files, character: null, chat: null, ...(runOf(scope) === undefined ? {} : { jobs: true as const }) };
    const folders = deps.chats.folders(scope.user, scope.chat);
    return { files: deps.files, character: folders?.character ?? null, chat: folders?.chat ?? null };
  }

  /** Finds a path of the scope's view: with no chat in view, a path at a character's or a chat's level, the root among them, is outside it, save a job's own notes and sessions (`locate` keeps it to them). */
  async function lookupIn(scope: RunScope | UserScope, loc: ChatLocation, path: string): Promise<Lookup> {
    const found = await locate(loc, path);
    if (found.ok && !namesChat(scope) && !SHARED.includes(found.at.level) && !(loc.jobs === true && found.at.level === "chat")) return { ok: false, path: found.at.path, reason: "outside" };
    return found;
  }

  /**
   * Finds a path of the scope's view for a write. A path at a level of the scope's chat that has no folder yet places the chat first,
   * as its first turn places it, and is found again: whatever writes first (a job started before the chat's first message, his
   * switch of a rule) writes, and is never refused for a turn not yet played. A chat Lumiverse does not have is refused in words.
   */
  async function lookupToWrite(scope: RunScope | UserScope, path: string): Promise<{ loc: ChatLocation; lookup: Lookup }> {
    const loc = location(scope);
    const lookup = await lookupIn(scope, loc, path);
    if (!lookup.ok || lookup.at.disk !== null || !namesChat(scope) || scope.chat === NO_CHAT || deps.place === undefined) return { loc, lookup };
    await deps.place(scope.user, scope.chat);
    const placed = location(scope);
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
    const { idChars } = await treeSettingsOf(location(scope));
    for (const [what, id] of [["session", scope.session], ["turn", scope.turn]] as const) {
      if (id !== undefined && id.length > idChars) throw new Error(`A ${what} id names a folder, so it is at most ${idChars} characters (the setting files.maxIdChars), and this one is ${id.length}.`);
    }
    const turnFolder = namesChat(scope) && scope.turn !== undefined ? await deps.turnFolder(scope) : null;
    if (agent === undefined || !namesChat(scope)) return placesOf(scope, turnFolder);
    const loc = location(scope);
    const windows = await windowsOf(loc);
    const moves = readMoved(await readMovedNames(deps.files));
    const defName = moves.definition(agent.definition);
    // An agent whose definition's name moved keeps the working folder kept under its old name where none stands under the new (4.42).
    const ownDefinition = async (): Promise<string> => {
      const disk = chatDiskOf(loc);
      if (disk === null) return defName;
      const folderOf = (def: string) => join(disk, WORKSPACE_FOLDER, AGENTS_WORKSPACE, def.replace(/[^A-Za-z0-9_-]/g, "-"));
      if (await stat(folderOf(defName)).then((s) => s.isDirectory(), () => false)) return defName;
      for (const old of moves.formerly(defName)) {
        if (await stat(folderOf(old)).then((s) => s.isDirectory(), () => false)) return old;
      }
      return defName;
    };
    // `workspace/agents/<definition>/` is used ONLY when the agent plays nobody; a character or ensemble always uses its cast folder.
    if (defName === ENSEMBLE_DEFINITION) {
      const key = agent.plays === undefined ? "" : groupKey(agent.plays);
      return placesOf(scope, turnFolder, { definition: defName, windows, ensemble: /[\p{L}\p{N}]/u.test(key) ? key : null, calls: deps.characterCalls?.of(scope, agent) });
    }
    if (agent.plays === undefined) {
      return placesOf(scope, turnFolder, { definition: await ownDefinition(), windows, ...(defName === CHARACTER_DEFINITION ? { character: null } : {}) });
    }
    const character = deps.castCharacter === undefined ? null : await deps.castCharacter(scope, agent.plays);
    return placesOf(scope, turnFolder, { definition: defName, windows, character: character === null ? null : id8(character), calls: deps.characterCalls?.of(scope, agent) });
  }

  async function refusal(scope: RunScope | UserScope, path: string, reason: Refused["reason"], writer: Writer | OwnerWrite | undefined): Promise<Refused> {
    // A scope that names only the user writes nowhere; the owner's own press writes his config files alone.
    const run = runOf(scope);
    if (run === undefined || writer === "owner") return { status: "refused", path, reason, writable: [] };
    const at = await places(run, typeof writer === "object" ? writer : undefined);
    return { status: "refused", path, reason, writable: writer === undefined ? at.writable : writableFor(at, writer) };
  }

  async function disk(scope: RunScope, view: string): Promise<string | null> {
    const lookup = await locate(location(scope), view);
    return lookup.ok ? lookup.at.disk : null;
  }

  async function find(scope: Scope | UserScope, query: FileQuery): Promise<Found | Refused> {
    const loc = location(scope);
    const lookup = await lookupIn(scope, loc, query.path ?? "");
    if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, undefined);
    const at = lookup.at;
    // A find that names no limit gives at most the user's setting; one that names a limit gets that many, `Infinity` every hit. The port can't tell an agent's find from RPE's or RPH's own, which list a turn's folder or a chat's sessions whole, and RPH holds a limit an agent names to the user's `tools.perCall` before it asks.
    const settings = await treeSettingsOf(loc);
    const limit = query.limit ?? settings.findLimit;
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
      if (!root || query.by !== "list") return found(hits);
    }

    if (query.by === "list") {
      if (at.is === "file" && at.disk !== null) {
        const hit = await fileHit(at.level, at.rest, at.disk);
        return found(hit === null ? [] : [hit]);
      }
      if (at.is === "folder" && at.disk !== null) {
        for await (const e of walk(loc, at.level, at.rest, at.disk, query.depth ?? 1)) {
          if (hits.length >= room) break;
          if (e.folder) {
            hits.push({ path: viewPath(at.level, e.rest), type: "folder", level: at.level, kind: kindOf(at.level, e.rest) });
            continue;
          }
          const hit = await fileHit(at.level, e.rest, e.disk);
          if (hit !== null) hits.push(hit);
        }
      }
      // The root shows where the other levels are mounted.
      if (root) {
        for (const level of ["shipped", "global", "character"] as const) hits.push({ path: MOUNTS[level], type: "folder", level, kind: "yours" });
        hits.sort((a, b) => byPath({ name: a.path, folder: a.type === "folder" }, { name: b.path, folder: b.type === "folder" }));
      }
      return found(hits);
    }
    if (at.disk === null) return found(hits);
    const within = { ...at, disk: at.disk };

    if (query.by === "glob") {
      const glob = new Bun.Glob(query.pattern);
      for await (const f of filesAt(loc, within)) {
        if (hits.length >= room) break;
        if (!glob.match(below(at, f.rest))) continue;
        const hit = await fileHit(at.level, f.rest, f.disk);
        if (hit !== null) hits.push(hit);
      }
      return found(hits);
    }

    const pattern = new RegExp(query.literal === true ? query.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : query.pattern, query.ignoreCase === true ? "i" : "");
    const only = query.glob === undefined ? undefined : new Bun.Glob(query.glob);
    const { grepBytes, grepLineChars, grepMs } = settings;
    // A pattern may take time that grows with the cube of the text it is tested on, and the turn's folder holds lines of whole prompts:
    // a grep tests no more of a line than a hit shows, and stops with what it found once it has run `grepMs`, so it never holds RPE's one thread long.
    const stopAt = performance.now() + grepMs;
    /** The files over the grep's size that it passed over, the hits whose line it cut, and whether it ran out of time with more to look at. */
    let large = 0;
    const cutLines = new Set<FileHit>();
    let late = false;
    files: for await (const f of filesAt(loc, within)) {
      if (hits.length >= room) break;
      if (performance.now() >= stopAt) {
        late = true;
        break;
      }
      if (only !== undefined && !only.match(below(at, f.rest))) continue;
      // A file renamed away since the listing, as a temporary file of an atomic write is, is passed over.
      let bytes: number;
      let data: Buffer;
      try {
        bytes = (await stat(f.disk)).size;
        if (bytes > grepBytes) {
          large += 1;
          continue;
        }
        data = await readFile(f.disk);
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }
      if (data.includes(0)) continue;
      const left = stopAt - performance.now();
      if (left <= 0) {
        late = true;
        break;
      }
      // The pattern runs on a thread the pool ends when the time is out, even inside one line; without a pool, where it is, between lines.
      const ask = { text: data.toString("utf8"), source: pattern.source, flags: pattern.flags, lineChars: grepLineChars, most: room - hits.length };
      let tested: GrepLines;
      try {
        tested = deps.workers === undefined ? grepLines({ ...ask, until: stopAt }) : await deps.workers.run("grepLines", ask, [], { timeoutMs: Math.ceil(left) });
      } catch (error) {
        if (!(error instanceof TaskTimedOut)) throw error;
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
    }
    const cutCount = hits.slice(0, limit).filter((hit) => cutLines.has(hit)).length;
    return found(hits, {
      ...(large > 0 ? { large: { files: large, bytes: grepBytes } } : {}),
      ...(cutCount > 0 ? { cut: { lines: cutCount, chars: grepLineChars } } : {}),
      ...(late ? { time: { ms: grepMs } } : {}),
    });
  }

  return {
    async layers(scope) {
      check(scope);
      // With no chat in view, the two levels every chat shares, under the same mounts.
      return namesChat(scope) ? treeLayers() : treeLayers().filter((layer) => SHARED.includes(layer.level));
    },

    places,

    async moved(scope) {
      check(scope);
      return await readMovedNames(deps.files);
    },

    ...(deps.carried === undefined
      ? {}
      : {
          async carried(scope: Scope | UserScope): Promise<CarriedKey[]> {
            const loc = location(scope);
            return await deps.carried!(scope.user, loc);
          },
        }),

    async read(scope, path, range): Promise<FileRead> {
      const lookup = await lookupIn(scope, location(scope), path);
      if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      if (at.is === "none" || at.disk === null) return { status: "missing", path: at.path };
      if (at.is === "folder") return { status: "missing", path: at.path, folder: true };
      const info = await stat(at.disk);
      if (range === undefined) {
        const data = await readFile(at.disk);
        const part = cut(data.toString("utf8"), range);
        return { status: "read", path: at.path, level: at.level, kind: at.kind, text: part.text, start: part.start, end: part.end, lines: part.lines, bytes: data.byteLength, hash: sha256(data), modified: info.mtimeMs };
      }
      // A range is read as a stream: the file's size, lines and hash come from what RPE kept of it, or from one pass over it that keeps them, never from holding it whole.
      const start = range.start ?? 1;
      if (!Number.isInteger(start) || start < 1) throw new RangeError(`A range starts at line 1 or later, not ${start}.`);
      if (range.end !== undefined && !Number.isInteger(range.end)) throw new RangeError(`A range ends at a whole line, not ${range.end}.`);
      const state = running.valid(at.disk, info) ?? (await running.seed(at.disk));
      const lines = linesOf(state);
      const end = Math.min(range.end ?? lines, lines);
      const part = end < start ? { text: "" } : await scan(at.disk, start, end - start + 1, { early: true });
      return { status: "read", path: at.path, level: at.level, kind: at.kind, text: part.text, start, end: end < start ? start - 1 : end, lines, bytes: state.bytes, hash: state.hash.copy().digest("hex"), modified: state.mtimeMs };
    },

    async readBytes(scope, path, span?: ByteSpan): Promise<FileBytesRead> {
      const lookup = await lookupIn(scope, location(scope), path);
      if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      if (at.is === "none" || at.disk === null) return { status: "missing", path: at.path };
      if (at.is === "folder") return { status: "missing", path: at.path, folder: true };
      const info = await stat(at.disk);
      const raw = await readFile(at.disk);
      const all = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      const data =
        span === undefined
          ? all
          : all.subarray(
              Math.max(0, Math.min(span.offset, all.byteLength)),
              Math.max(0, Math.min(span.offset + Math.max(0, span.length), all.byteLength)),
            );
      return { status: "bytes", path: at.path, level: at.level, kind: at.kind, data, size: all.byteLength, hash: sha256(all), modified: info.mtimeMs };
    },

    find,

    async write(scope, path, op, by) {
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
      // One queue for each file on disk, however its path is spelt: a disk that folds case or Unicode holds `a.md` and `A.md` as one.
      return oneFileAtATime(await fileKey(deps.files, lookup.at.disk), async () => {
        // Found again in this file's turn, so a write that waited sees what the one before it left.
        const again = await locate(loc, path);
        if (!again.ok) return await refusal(scope, again.path, again.reason, by);
        if (again.at.disk === null) return await refusal(scope, again.at.path, "outside", by);
        const before = await sizeOfFile(again.at.disk);
        // Every write of an agent in a turn is recorded against `run.turn`, save what RPH keeps under the agent's own `cache/` (4.50).
        const inOwnCache = writerPlaces?.own !== undefined && again.at.path.startsWith(`${writerPlaces.own}${OWN_CACHE}`);
        const recorded = by !== "harness" && by !== "owner" && run !== undefined && namesChat(run) && run.turn !== undefined && !inOwnCache;
        const { result, oldBytes, afterBytes } = await apply({ ...again.at, disk: again.at.disk }, op, running, recorded);
        if (result.status === "written" && again.at.level === "chat" && run !== undefined && namesChat(run)) {
          await deps.chats.grew(run.user, run.chat, areaOf(again.at.rest), result.bytes - before);
          await wroteAt(loc, again.at.rest);
        }
        if (result.status === "written" && recorded && run !== undefined && namesChat(run) && run.turn !== undefined) {
          const { user, chat, turn } = run;
          const oldEnc = encodeBytes(oldBytes);
          const afterEnc = encodeBytes(afterBytes);
          await deps.writes.run((db) => {
            const row = db.run(
              "INSERT INTO note_version (user, chat, turn, agent, path, before, after, text, at, before_b64, text_b64) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
              [user, chat, turn, JSON.stringify(by), result.path, oldEnc.text, result.hash, afterEnc.text, deps.now(), oldEnc.b64, afterEnc.b64],
            );
            db.run("INSERT INTO tree_applied (user, chat, write_id) VALUES (?, ?, ?)", [user, chat, Number(row.lastInsertRowid)]);
          }, "recording an agent's write");
        }
        return result;
      });
    },

    async turnDisk(scope) {
      const at = await places(scope);
      return at.turn === undefined ? null : await disk(scope, at.turn);
    },

    async sessionDisk(scope) {
      return await disk(scope, (await places(scope)).session);
    },

    async update(scope, path, change) {
      const { loc, lookup } = await lookupToWrite(scope, path);
      if (!lookup.ok) return await refusal(scope, lookup.path, lookup.reason, "harness");
      const reason = lookup.at.disk === null ? "outside" : refusalFor(lookup.at, writableFor(await places(scope), "harness"));
      if (reason !== undefined || lookup.at.disk === null) return await refusal(scope, lookup.at.path, reason ?? "outside", "harness");
      return oneFileAtATime(await fileKey(deps.files, lookup.at.disk), async () => {
        const again = await locate(loc, path);
        if (!again.ok) return await refusal(scope, again.path, again.reason, "harness");
        if (again.at.disk === null) return await refusal(scope, again.at.path, "outside", "harness");
        const old = again.at.is === "file" ? await readFile(again.at.disk, "utf8") : null;
        const before = await sizeOfFile(again.at.disk);
        const { result } = await apply({ ...again.at, disk: again.at.disk }, { op: "write", text: change(old) }, running, false);
        if (result.status !== "written") throw new Error(`${again.at.path} could not be changed (${result.reason}).`);
        await deps.chats.grew(scope.user, scope.chat, areaOf(again.at.rest), result.bytes - before);
        await wroteAt(loc, again.at.rest);
        return result;
      });
    },
  };
}
