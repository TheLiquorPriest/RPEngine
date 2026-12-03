// What the Storage page prunes (plan §5.5, §14, item 10). On his press, of one chat: its old turn folders,
// the folders of its closed sessions (each whole, RPH's database of the session with it, but for the shared
// windows of its scene), one shared window of a scene or of the chat that he names, the other files of a chat
// Lumiverse deleted, its decided suggestions and note versions past what is kept, its database rows when
// deleted, its derived rows; or a backup or a copy of the database he names. By a setting, of one chat
// or of every chat: the turn folders, note versions and suggestions past what their settings keep, the
// closed sessions past `retention.closedSessions`, the workspace files untouched for `retention.workspaceDays`,
// the empty folders RPE drew (`storage.tidy.emptyFolders`); and of no chat, the sessions of jobs ended
// `retention.jobSessionsDays` ago. Tidy: every one of those by its setting, in one plan. Each is asked first:
// the plan says which places go, of what kind, how many files and how many bytes, and a token that stands
// for exactly that; the prune is then asked with the token, and takes exactly the plan, or, if the tree has
// changed since it was asked, takes nothing and says so. The tidy that runs by itself (`tidy.ts`) takes the
// same plan, with no token.
//
// Never removed by any of it: the user's own files, the notes (`persistent-workspace/`), a workspace file
// unless `retention.workspaceDays` is set, what the migration carried (`imported/`), a backup he does not
// name, a session open or with work going on in its database (RPH's `SessionView.live`), the session the
// chat's newest scene is in, a job's session while the job is waiting, running or asking; a standing
// session (`sessions/st-<key>/`: it lives as long as its chat, and goes only with what is left of a deleted
// chat); a scene's or the chat's own shared window but by his press on that one window, never while the
// chat's work goes on; and nothing of a chat while one of its turns goes on (a prune of every chat passes it
// over). A turn's windows are kept in an old turn folder, and go with the turn's folder when its session's
// does. As shipped every setting keeps all, so nothing goes but what he asks for.

import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import { lstat, readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import type { JobView, SessionView, StandingView } from "rp-harness/contract";
import { RouteError } from "../app";
import { listBackups } from "../app/backups-route";
import type { TreeChats, TreeWrites } from "./chats";
import { chatWindows } from "./keeping";
import { CHATS_FOLDER, isStandingSession, JOBS_FOLDER, SESSIONS_FOLDER, WINDOWS_FOLDER, WORKSPACE_FOLDER } from "./layout";
import { TreeNotes } from "./notes";
import { below, emptyFolders, folderNames, measure, type Planned, planTurnPrune, retentionOf, takePlanned } from "./retention";
import { isOsDropping } from "./view";
import { keepSettingsOf, versionsKeptOf } from "./settings";
import { chatRows, removeChatRows } from "./rows";
import type { DerivedMeans } from "./route-kit";
import type { TreeSuggestions } from "./suggestions";
import type { ChatLocation } from "./view";

export type PruneWhat = "turns" | "sessions" | "chat" | "window" | "backup" | "suggestions" | "versions" | "rows" | "derived" | "closed-sessions" | "workspace" | "job-sessions" | "empty-folders" | "tidy";

/** What is pruned by a setting, of the chat named or, with none, of every chat (and, for empty folders, of the jobs of no chat too). */
const BY_SETTING: readonly PruneWhat[] = ["turns", "versions", "suggestions", "closed-sessions", "workspace", "empty-folders"];

/** The kinds a tidy takes of each chat, by their settings, in this order: what goes whole first, so nothing inside it is counted again. */
const TIDIED: readonly PruneWhat[] = ["closed-sessions", "workspace", "turns", "versions", "suggestions", "empty-folders"];

const DAY_MS = 86_400_000;

/** The states a job is under way in: its session is kept whatever its setting says. */
const UNDER_WAY: readonly JobView["state"][] = ["queued", "held", "running", "asking"];

export interface PruneDeps {
  /** The tree's folder. */
  files: string;
  chats: TreeChats;
  /** The data folder's backups: the migration's, the copies taken before migrations, the archives. */
  backups: string;
  writes: TreeWrites;
  now(): number;
  /** Whether a turn of the chat is going on: nothing of its files is pruned while one is. */
  turning(user: string, chat: string): boolean;
  /** Every session of the chat as RPH lists them: open or closed, when it closed, whether its database has work going on (`live`). */
  sessions(user: string, chat: string): Promise<SessionView[]>;
  /** The chat's standing sessions as RPH says of them (`SessionsApi.standing`): which is at work. None given: the chat's standing sessions are known by their folders alone, and none is taken as at work. */
  standing?(user: string, chat: string): Promise<StandingView[]>;
  /** Every job of the user's of no chat, as RPH holds it: its session, where it stands, when it ended. */
  jobsOfNoChat(user: string): Promise<JobView[]>;
  /** Every job of the chat, as RPH holds it: a window is not removed while one is under way. None given: none is known. */
  jobsOfChat?(user: string, chat: string): Promise<JobView[]>;
  /** RPE's database, read at any time. */
  db: Database;
  suggestions: TreeSuggestions;
  derived?: readonly DerivedMeans[];
  dropStored?(user: string, chat: string): Promise<{ kept: boolean }>;
}

/** What a page asks to prune: the chat (for a prune by a setting, none means every chat), and the backup's name. */
export interface PruneAsk {
  what: PruneWhat;
  chat?: string | null | undefined;
  name?: string | null | undefined;
}

/** What a prune would take, or took. */
export interface PruneItem {
  kind: Planned["kind"] | "backup";
  /** Below the tree's folder, or for a backup its file's name. */
  path: string;
  files: number;
  bytes: number;
}

export interface PrunePlan {
  items: PruneItem[];
  files: number;
  bytes: number;
  /** Stands for exactly these items: asking the prune with it takes them and nothing else. */
  plan: string;
  /** The chats it takes from, by id: each is measured again once it has. */
  chats: string[];
  /** Where the plan goes by `retention.closedSessions` (of a chat whose setting keeps a number): how many closed sessions that setting keeps, which stay; null where it goes by none. Sessions spared whatever the setting (open, at work, the newest scene's, a sub-agent's) are not counted. */
  sessionsKept: number | null;
  /** Takes them: on his press (kept as when he last pruned), or by the tidy that runs by itself, which keeps its own record. */
  take(by?: "you" | "tidy"): Promise<void>;
}

function chatFolder(deps: PruneDeps, user: string, chat: string): { loc: ChatLocation; disk: string } {
  const folders = deps.chats.folders(user, chat);
  if (folders === null) throw new RouteError(404, `RPE has no folder for chat ${chat}.`);
  return { loc: { files: deps.files, character: folders.character, chat: folders.chat }, disk: join(deps.files, CHATS_FOLDER, folders.character, folders.chat) };
}

function chatNamed(ask: PruneAsk): string {
  if (typeof ask.chat !== "string" || ask.chat === "") throw new RouteError(400, `Pruning ${ask.what} names the chat.`);
  return ask.chat;
}

/** The sessions of a chat no prune touches: open, with work going on in their database, the one its newest scene is in, or a standing session (by RPH's word or its folder's name). */
function spared(sessions: readonly SessionView[], folders: readonly string[] = []): Set<string> {
  const newest = sessions.filter((s) => s.kind === "scene").reduce<SessionView | null>((a, s) => (a === null || s.opened > a.opened ? s : a), null);
  return new Set([...sessions.filter((s) => s.state === "open" || s.live === true || s.kind === "standing").map((s) => s.id), ...(newest === null ? [] : [newest.id]), ...folders.filter((id) => isStandingSession(id))]);
}

/** What taking a session's folder takes: the folder whole, or, where it keeps the shared windows of its scene, all of it but those (`windows/`), which stay for his press on each. Null where nothing would go. */
async function sessionTaken(deps: PruneDeps, folder: string): Promise<Planned | null> {
  const entries = await readdir(folder).catch(() => null);
  if (entries === null) return null;
  if (!entries.includes(WINDOWS_FOLDER)) {
    const one = await measure(folder);
    return { kind: "session", path: below(deps.files, folder), files: one.files, bytes: one.bytes, disks: [folder] };
  }
  const disks = entries.filter((e) => e !== WINDOWS_FOLDER).map((e) => join(folder, e));
  if (disks.length === 0) return null;
  let files = 0;
  let bytes = 0;
  for (const disk of disks) {
    const one = await measure(disk);
    files += one.files;
    bytes += one.bytes;
  }
  return { kind: "session", path: below(deps.files, folder), files, bytes, disks };
}

/** Why the chat's work goes on now, in words; null where none does: a turn of it, a stretch of one of its standing sessions, a job of it under way. */
async function workGoingOn(deps: PruneDeps, user: string, chat: string): Promise<string | null> {
  if (deps.turning(user, chat)) return "a turn of this chat is going on";
  const working = ((await deps.standing?.(user, chat)) ?? []).find((s) => s.state !== "idle");
  if (working !== undefined) return `its standing session ${working.key} is at work`;
  const job = ((await deps.jobsOfChat?.(user, chat)) ?? []).find((j) => UNDER_WAY.includes(j.state));
  if (job !== undefined) return `a job of it is under way (${job.agent})`;
  return null;
}

/** Each file below a folder on disk, links not followed, with its size and when it was last written. */
async function filesOf(disk: string): Promise<{ disk: string; bytes: number; at: number }[]> {
  let names: string[];
  try {
    names = await readdir(disk);
  } catch {
    return [];
  }
  const out: { disk: string; bytes: number; at: number }[] = [];
  for (const name of names) {
    const at = join(disk, name);
    const info = await lstat(at).catch(() => null);
    if (info === null) continue;
    if (info.isDirectory()) out.push(...(await filesOf(at)));
    else out.push({ disk: at, bytes: info.size, at: info.mtimeMs });
  }
  return out;
}

/**
 * Removes a folder that still holds no file, its empty folders first; one that came to hold anything since is left as it is. An operating
 * system's droppings (`isOsDropping`) are the system's, not the user's: a folder that holds only those goes with them.
 */
async function removeIfEmpty(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (entries === null) return;
  for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink()) await removeIfEmpty(join(dir, e.name));
  const left = await readdir(dir).catch(() => null);
  if (left === null || left.some((name) => !isOsDropping(name))) return;
  for (const name of left) await rm(join(dir, name), { force: true }).catch(() => undefined);
  await rmdir(dir).catch(() => undefined);
}

/** The empty folders below `root`, outside every folder of `skip` (held sessions, and folders the plan already takes whole). */
async function plannedEmpty(deps: PruneDeps, root: string, skip: readonly string[]): Promise<Planned[]> {
  const outside = (dir: string): boolean => !skip.some((s) => dir === s || dir.startsWith(`${s}/`));
  return (await emptyFolders(root)).filter(outside).map((dir) => ({ kind: "empty-folder", path: below(deps.files, dir), files: 0, bytes: 0, disks: [], run: () => removeIfEmpty(dir) }));
}

/** What the settings a plan goes by kept, counted as it is made: the closed sessions `retention.closedSessions` keeps, null until a chat's setting keeps a number. */
interface Tally {
  sessionsKept: number | null;
}

/** What `what` takes of one chat, by its setting or (for his presses of one chat) as asked; `taken`: folders already in the plan, which empty folders are not looked for inside; `name`: the window he named. */
async function planChat(deps: PruneDeps, user: string, chat: string, what: PruneWhat, tally: Tally, taken: readonly string[] = [], name?: string | null): Promise<Planned[]> {
  const { loc, disk } = chatFolder(deps, user, chat);
  const sessions = join(disk, SESSIONS_FOLDER);
  switch (what) {
    case "turns":
      return await planTurnPrune(loc, await retentionOf(loc), new Set(), deps.chats.turnsBegun(user, chat));
    case "sessions": {
      // Every session not open nor at work; never a standing session, and never the windows of a scene.
      const on = await folderNames(sessions);
      const listed = await deps.sessions(user, chat);
      const held = new Set([...listed.filter((s) => s.state === "open" || s.live === true || s.kind === "standing").map((s) => s.id), ...on.filter((id) => isStandingSession(id))]);
      const out: Planned[] = [];
      for (const id of on) {
        if (held.has(id)) continue;
        const goes = await sessionTaken(deps, join(sessions, id));
        if (goes !== null) out.push(goes);
      }
      return out;
    }
    case "closed-sessions": {
      const kept = (await keepSettingsOf(loc)).closedSessions;
      if (kept === null) return [];
      const listed = await deps.sessions(user, chat);
      const on = new Set(await folderNames(sessions));
      const skip = spared(listed, [...on]);
      // Root sessions closed, newest closed first: a sub-agent's session keeps its lines in its root's database. A standing session is never closed, and never counted here.
      const closed = listed.filter((s) => s.state === "closed" && s.kind !== "agent" && !skip.has(s.id) && on.has(s.id)).sort((a, b) => (b.closedAt ?? b.opened) - (a.closedAt ?? a.opened));
      const out: Planned[] = [];
      tally.sessionsKept = (tally.sessionsKept ?? 0) + Math.min(kept, closed.length);
      for (const s of closed.slice(kept)) {
        const goes = await sessionTaken(deps, join(sessions, s.id));
        if (goes !== null) out.push(goes);
      }
      return out;
    }
    case "window": {
      // One scene's or the chat's own window he names by its folder, with the windows inside it, never while the chat's work goes on.
      const going = await workGoingOn(deps, user, chat);
      if (going !== null) throw new RouteError(409, `A window is not removed while the chat's work goes on, and ${going}: remove it once that is over.`);
      const named = typeof name === "string" ? name.replace(/\/?$/, "/") : "";
      const windows = await chatWindows(disk);
      const window = windows.find((w) => w.path === named);
      if (window === undefined) throw new RouteError(404, `The chat keeps no scene's or chat's window at ${named === "" ? "the folder named" : named}: name one as the chat's keeping lists it.`);
      const out: Planned[] = [];
      for (const w of windows.filter((o) => o === window || o.path.startsWith(window.path))) out.push({ kind: "window", path: below(deps.files, w.disk), files: w.files, bytes: w.bytes, disks: w.own });
      // Its folders left empty once its files are gone (`gm/` of a window `gm/sub/table`) go with it; one that came to hold anything since stays.
      const last = out.at(-1);
      if (last !== undefined) last.run = () => removeIfEmpty(window.disk);
      return out;
    }
    case "workspace": {
      const days = (await keepSettingsOf(loc)).workspaceDays;
      if (days === null) return [];
      const before = deps.now() - days * DAY_MS;
      return (await filesOf(join(disk, WORKSPACE_FOLDER))).filter((f) => f.at < before).map((f) => ({ kind: "workspace-file", path: below(deps.files, f.disk), files: 1, bytes: f.bytes, disks: [f.disk] }));
    }
    case "empty-folders": {
      if (!(await keepSettingsOf(loc)).tidy.emptyFolders) return [];
      const skip = [...spared(await deps.sessions(user, chat), await folderNames(sessions))].map((id) => join(sessions, id));
      return await plannedEmpty(deps, sessions, [...skip, ...taken]);
    }
    case "suggestions": {
      const { decidedKept } = await deps.chats.suggestionLimits(user, chat);
      const past = deps.suggestions.decidedPast(user, chat, decidedKept);
      return past.count > 0 ? [{ kind: "suggestions", path: `suggestions of ${chat}`, files: past.count, bytes: past.bytes, disks: [], run: async () => void (await deps.suggestions.pruneDecided(user, chat, decidedKept)) }] : [];
    }
    case "versions": {
      const kept = await versionsKeptOf(loc);
      const notes = new TreeNotes({ files: deps.files, db: deps.db, writes: deps.writes, chats: deps.chats });
      const past = kept === null ? { ids: [], bytes: 0 } : notes.foldable(user, chat, kept);
      return kept !== null && past.ids.length > 0 ? [{ kind: "note-versions", path: `note versions of ${chat}`, files: past.ids.length, bytes: past.bytes, disks: [], run: async () => void (await notes.fold(user, chat, kept)) }] : [];
    }
    case "rows": {
      if (deps.chats.placed(user).find((c) => c.chat === chat)?.deleted == null) throw new RouteError(409, `Lumiverse has not deleted chat ${chat}: only a deleted chat's rows are pruned whole.`);
      const linked = deps.db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'message_link'").get()?.n === 1;
      if (linked && (deps.db.query<{ n: number }, [string, string]>("SELECT count(*) AS n FROM message_link WHERE user = ? AND source_chat = ?").get(user, chat)?.n ?? 0) > 0) {
        throw new RouteError(409, `A chat made from chat ${chat} still reads its turns, so its rows stay until the last of them goes.`);
      }
      const held = chatRows(deps.db, user, chat);
      if (held.length === 0) return [];
      return [
        {
          kind: "chat-rows",
          path: `database rows of ${chat}`,
          files: held.reduce((n, t) => n + t.rows, 0),
          bytes: held.reduce((n, t) => n + t.bytes, 0),
          disks: [],
          run: async () => {
            await deps.dropStored?.(user, chat);
            await deps.writes.run((db) => removeChatRows(db, user, chat), "removing a deleted chat's rows");
          },
        },
      ];
    }
    case "derived": {
      const out: Planned[] = [];
      for (const means of deps.derived ?? []) {
        const held = chatRows(deps.db, user, chat, means.keeps);
        const outside = (await means.held?.(user, chat)) ?? { rows: 0, bytes: 0 };
        const rows = held.reduce((n, t) => n + t.rows, 0) + outside.rows;
        if (rows > 0) out.push({ kind: "derived-rows", path: `${means.name} of ${chat}`, files: rows, bytes: held.reduce((n, t) => n + t.bytes, 0) + outside.bytes, disks: [], run: () => means.drop(user, chat) });
      }
      return out;
    }
    case "chat": {
      if (deps.chats.placed(user).find((c) => c.chat === chat)?.deleted == null) throw new RouteError(409, `Lumiverse has not deleted chat ${chat}: only a deleted chat's files are pruned whole.`);
      // The folder goes whole; its standing sessions and its scenes' and own windows are named apart first, each counted once, so he sees them before he presses.
      const out: Planned[] = [];
      for (const id of (await folderNames(sessions)).filter((id) => isStandingSession(id))) {
        const one = await measure(join(sessions, id));
        out.push({ kind: "standing-session", path: below(deps.files, join(sessions, id)), files: one.files, bytes: one.bytes, disks: [] });
      }
      for (const w of (await chatWindows(disk)).filter((o) => o.session === null || !isStandingSession(o.session))) out.push({ kind: "window", path: below(deps.files, w.disk), files: w.files, bytes: w.bytes, disks: [] });
      const whole = await measure(disk);
      out.push({ kind: "chat", path: below(deps.files, disk), files: whole.files - out.reduce((n, p) => n + p.files, 0), bytes: whole.bytes - out.reduce((n, p) => n + p.bytes, 0), disks: [disk] });
      return out;
    }
    default:
      throw new RouteError(400, `Pruning ${what} names no chat.`);
  }
}

/** The sessions of jobs of no chat whose job ended `retention.jobSessionsDays` ago, each folder whole; one with no job RPH still holds goes by when its folder was last written. Never one whose job is under way, and never a standing session's folder, which is no job's. */
async function planJobSessions(deps: PruneDeps, user: string): Promise<Planned[]> {
  const days = (await keepSettingsOf({ files: deps.files, character: null, chat: null })).jobSessionsDays;
  if (days === null) return [];
  const before = deps.now() - days * DAY_MS;
  const root = join(deps.files, JOBS_FOLDER, SESSIONS_FOLDER);
  const jobs = await deps.jobsOfNoChat(user);
  const out: Planned[] = [];
  for (const id of await folderNames(root)) {
    if (isStandingSession(id)) continue;
    const of = jobs.filter((j) => j.scope.session === id);
    if (of.some((j) => UNDER_WAY.includes(j.state))) continue;
    const ended = of.flatMap((j) => (j.ended === undefined ? [] : [j.ended]));
    const last = ended.length > 0 ? Math.max(...ended) : Math.max(0, ...(await filesOf(join(root, id))).map((f) => f.at));
    if (last >= before) continue;
    const one = await measure(join(root, id));
    out.push({ kind: "job-session", path: below(deps.files, join(root, id)), files: one.files, bytes: one.bytes, disks: [join(root, id)] });
  }
  return out;
}

/** The empty folders of the jobs of no chat's sessions, never one of a job under way or of a standing session, nor inside one `taken` already. */
async function planJobsEmpty(deps: PruneDeps, user: string, taken: readonly string[]): Promise<Planned[]> {
  if (!(await keepSettingsOf({ files: deps.files, character: null, chat: null })).tidy.emptyFolders) return [];
  const root = join(deps.files, JOBS_FOLDER, SESSIONS_FOLDER);
  const going = (await deps.jobsOfNoChat(user)).filter((j) => UNDER_WAY.includes(j.state)).map((j) => join(root, j.scope.session));
  const standing = (await folderNames(root)).filter((id) => isStandingSession(id)).map((id) => join(root, id));
  return await plannedEmpty(deps, root, [...going, ...standing, ...taken]);
}

/** The chats a prune of every chat takes from: those placed and not deleted, and with no turn going on. */
function everyChat(deps: PruneDeps, user: string): string[] {
  return deps.chats
    .placed(user)
    .filter((c) => c.deleted == null && !deps.turning(user, c.chat))
    .map((c) => c.chat);
}

/**
 * What `kinds` take by their settings of every chat, each chat's in turn, its empty folders looked for outside what the plan takes
 * already; and of the jobs of no chat, `jobs`: none, their empty folders, or (a tidy) their sessions by their setting and then those.
 */
async function planEvery(deps: PruneDeps, user: string, kinds: readonly PruneWhat[], jobs: "none" | "empty" | "all", tally: Tally): Promise<{ planned: Planned[]; chats: string[] }> {
  const planned: Planned[] = [];
  const chats: string[] = [];
  for (const chat of everyChat(deps, user)) {
    const before = planned.length;
    for (const what of kinds) {
      const taken = planned.flatMap((p) => p.disks);
      const inside = (disk: string): boolean => taken.some((t) => disk === t || disk.startsWith(`${t}/`));
      for (const p of await planChat(deps, user, chat, what, tally, taken)) if (p.disks.length === 0 || !p.disks.every(inside)) planned.push(p);
    }
    if (planned.length > before) chats.push(chat);
  }
  if (jobs === "all") planned.push(...(await planJobSessions(deps, user)));
  if (jobs !== "none") planned.push(...(await planJobsEmpty(deps, user, planned.flatMap((p) => p.disks))));
  return { planned, chats };
}

/** The places `ask` would prune now. */
export async function planPrune(deps: PruneDeps, user: string, ask: PruneAsk): Promise<PrunePlan> {
  let planned: Planned[] = [];
  let chats: string[] = [];
  let backup: { name: string; bytes: number } | null = null;
  const tally: Tally = { sessionsKept: null };
  if (ask.what === "backup") {
    const name = ask.name;
    const found = (await listBackups(deps.backups)).find((b) => b.name === name);
    if (found === undefined) throw new RouteError(404, `The backups folder holds no ${String(name)}.`);
    backup = { name: found.name, bytes: found.bytes };
  } else if (ask.what === "job-sessions") {
    planned = await planJobSessions(deps, user);
  } else if (ask.what === "tidy") {
    ({ planned, chats } = await planEvery(deps, user, TIDIED, "all", tally));
  } else if (BY_SETTING.includes(ask.what) && (ask.chat === undefined || ask.chat === null)) {
    ({ planned, chats } = await planEvery(deps, user, [ask.what], ask.what === "empty-folders" ? "empty" : "none", tally));
  } else {
    const chat = chatNamed(ask);
    if (deps.turning(user, chat)) throw new RouteError(409, "A turn of this chat is going on: prune once it is over.");
    planned = await planChat(deps, user, chat, ask.what, tally, [], ask.name);
    chats = [chat];
  }
  const items: PruneItem[] = backup === null ? planned.map(({ kind, path, files, bytes }) => ({ kind, path, files, bytes })) : [{ kind: "backup", path: backup.name, files: 1, bytes: backup.bytes }];
  const plan = createHash("sha256").update(JSON.stringify(items)).digest("hex").slice(0, 24);
  return {
    items,
    files: items.reduce((n, i) => n + i.files, 0),
    bytes: items.reduce((n, i) => n + i.bytes, 0),
    plan,
    chats,
    sessionsKept: tally.sessionsKept,
    take: async (by = "you") => {
      if (backup !== null) await rm(join(deps.backups, backup.name), { force: true });
      else await takePlanned(planned);
      if (by === "you") await deps.writes.run((db) => db.run("INSERT INTO tree_prune (user, at) VALUES (?, ?) ON CONFLICT (user) DO UPDATE SET at = excluded.at", [user, deps.now()]), "keeping when you last pruned");
    },
  };
}

/** What a prune reads of RPH: every session of a chat, the chat's standing sessions, every job of no chat and every job of a chat, each a page at a time. */
export function harnessReads(harness: {
  sessions: { list(user: string, chat: string, page?: { after?: string }): Promise<{ sessions: SessionView[]; next?: string }>; standing(user: string, chat: string): Promise<StandingView[]> };
  jobs: { list(filter: { user: string; chat?: string; cursor?: string }): Promise<{ jobs: JobView[]; next?: string }> };
}): Required<Pick<PruneDeps, "sessions" | "standing" | "jobsOfNoChat" | "jobsOfChat">> {
  const jobs = async (user: string, chat?: string): Promise<JobView[]> => {
    const all: JobView[] = [];
    let cursor: string | undefined;
    do {
      const page = await harness.jobs.list({ user, ...(chat !== undefined ? { chat } : {}), ...(cursor !== undefined ? { cursor } : {}) });
      all.push(...page.jobs);
      cursor = page.next;
    } while (cursor !== undefined);
    return all;
  };
  return {
    async sessions(user, chat) {
      const all: SessionView[] = [];
      let after: string | undefined;
      do {
        const page = await harness.sessions.list(user, chat, after === undefined ? undefined : { after });
        all.push(...page.sessions);
        after = page.next;
      } while (after !== undefined);
      return all;
    },
    standing: (user, chat) => harness.sessions.standing(user, chat),
    jobsOfNoChat: async (user) => (await jobs(user)).filter((j) => !("chat" in j.scope) || j.scope.chat === undefined),
    jobsOfChat: async (user, chat) => (await jobs(user, chat)).filter((j) => "chat" in j.scope && j.scope.chat === chat),
  };
}
