// The prunes by a setting and the tidy (item 10): each kind goes as its setting says and nothing else, asked
// first and taken exactly as planned; as shipped every setting keeps all. Never any of them: his own files,
// the notes, what the migration carried, a backup, a session open or at work, the session the chat's newest
// scene is in, a job's session while the job is under way, or a chat while one of its turns goes on. And the
// tidy by itself: nothing while it is off, the same plan when on, once in its hours. Every name is invented.

import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { JobView, SessionView } from "../../src/shared/host-contracts";
import type { Log } from "rp-harness/contracts";
import { KIT_SEED } from "./fixtures";
import { migrate, Migrations } from "../../src/app/migrations";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { TREE_MIGRATIONS } from "../../src/tree/chats";
import { pruneChat } from "../../src/tree/retention";
import { planPrune, type PruneDeps } from "../../src/tree/prune";
import { TreeSuggestions } from "../../src/tree/suggestions";
import { lastTidy, Tidy } from "../../src/tree/tidy";
import { storageKinds } from "../../src/tree/kinds";
import { type LaidTree, layTree } from "./fixtures";

const user = KIT_SEED.scope.user;
const chat = KIT_SEED.scope.chat;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 20);

let place: string;
let tree: LaidTree;
let sessions: SessionView[];
let jobs: JobView[];
let turning: boolean;
let logged: string[];

beforeEach(async () => {
  place = await mkdtemp(join(tmpdir(), "rpe-prune-settings-"));
  tree = await layTree(KIT_SEED, place);
  sessions = [];
  jobs = [];
  turning = false;
  logged = [];
});

afterEach(async () => {
  await tree.close();
  await rm(place, { recursive: true, force: true });
});

const log: Log = { debug: () => undefined, info: (m) => void logged.push(m), warn: (m) => void logged.push(m), error: (m) => void logged.push(m) };

function deps(now = NOW): PruneDeps & { log: Log } {
  const suggestions = new TreeSuggestions({ db: tree.db, writes: tree.writes, now: () => now, limits: (u, c) => tree.chats.suggestionLimits(u, c) });
  return { files: tree.files, chats: tree.chats, backups: join(place, "backups"), writes: tree.writes, now: () => now, turning: () => turning, sessions: async () => sessions, jobsOfNoChat: async () => jobs, db: tree.db, suggestions, log };
}

async function put(at: string, text: string, daysOld = 0): Promise<void> {
  await mkdir(dirname(at), { recursive: true });
  await writeFile(at, text);
  if (daysOld > 0) await utimes(at, (NOW - daysOld * DAY) / 1000, (NOW - daysOld * DAY) / 1000);
}

const session = (id: string, over: Partial<SessionView>): SessionView => ({ id, user, chat, kind: "scene", state: "closed", opened: 0, turns: 1, ...over });

async function global(text: string): Promise<void> {
  await writeFile(join(tree.files, "RPE-global.yml"), text);
}

/** His own files and the places nothing removes, laid in the tree: they must all stand after any prune. */
async function keepers(): Promise<string[]> {
  const c = tree.levelDir("chat");
  const paths = [join(c, "WORLD.md"), join(c, "persistent-workspace", "notes", "tide.md"), join(tree.files, "imported", "agents", "scout.md"), join(tree.files, "ALL-AGENTS.md"), join(place, "backups", "rpe-backup-20261001T000000Z.tar")];
  for (const p of paths) await put(p, "kept", 400);
  return paths;
}

test("an intervening dependency stops a planned prune and automatic cleanup without exposing its path", async () => {
  const at = join(tree.levelDir("chat"), "sessions", "s-past", "turns", "turn-1-abc1", "snapshot");
  await put(at, "map");
  await global("retention:\n  turnFolders: 0\n");
  const registry = new Migrations();
  registry.add("files", TREE_MIGRATIONS);
  registry.add("harness", [EVIDENCE_STEP]);
  await tree.writes.run(db => {
    migrate(db, registry, { user, version: "tree-test", backups: null, now: () => NOW });
    db.run("INSERT INTO effect_pin VALUES('another','space','source',1,1)");
    db.run("INSERT INTO effect_refusal VALUES(?,'scope','key',0,'identity')", [user]);
  });
  const plan = await planPrune(deps(), user, { what: "sessions", chat });
  expect(plan.files).toBeGreaterThan(0);
  await tree.writes.run(db => db.run("INSERT INTO dependency(user,path,id,rev,scene,body) VALUES(?,'private','id','one','landing','{}')", [user]));
  await expect(plan.take()).rejects.toThrow("unresolved");
  await expect(planPrune(deps(), user, { what: "sessions", chat })).rejects.toThrow("unresolved");
  expect((await planPrune(deps(), user, { what: "tidy" })).items).toEqual([]);
  expect((await pruneChat(deps(), user, chat)).files).toBe(0);
  expect(existsSync(at)).toBe(true);
});

test("closed sessions go past Closed sessions kept, newest closed kept first, each folder whole; never one open, at work, the newest scene's, a sub-agent's, nor while a turn goes on", async () => {
  const kept = await keepers();
  const s = join(tree.levelDir("chat"), "sessions");
  for (const id of ["s-open", "s-live", "s-newest", "s-a", "s-b", "s-c", "s-agent"]) await put(join(s, id, "rph.sqlite"), `db of ${id}`);
  await put(join(s, "s-a", "turns", "turn-1-aaa", "turn.json"), "{}");
  sessions = [
    session("s-open", { state: "open", opened: 50 }),
    session("s-live", { live: true, opened: 40, closedAt: 400 }),
    session("s-newest", { opened: 90, closedAt: 100 }),
    session("s-a", { opened: 1, closedAt: 100 }),
    session("s-b", { opened: 2, closedAt: 200 }),
    session("s-c", { opened: 3, closedAt: 300 }),
    session("s-agent", { kind: "agent", opened: 4, closedAt: 50 }),
  ];
  // As shipped, all are kept, and the plan goes by no number.
  const shipped = await planPrune(deps(), user, { what: "closed-sessions" });
  expect(shipped.items).toEqual([]);
  expect(shipped.sessionsKept).toBeNull();
  // The chat's own press goes by the setting as the prune of every chat does, and says how many it keeps.
  await global("retention:\n  closedSessions: 2\n");
  const ofChat = await planPrune(deps(), user, { what: "closed-sessions", chat });
  expect(ofChat.items.map((i) => i.path.split("/").at(-1))).toEqual(["s-a"]);
  expect(ofChat.sessionsKept).toBe(2);
  await global("retention:\n  closedSessions: 1\n");
  const plan = await planPrune(deps(), user, { what: "closed-sessions" });
  expect(plan.items.map((i) => [i.kind, i.path.split("/").at(-1)])).toEqual([
    ["session", "s-b"],
    ["session", "s-a"],
  ]);
  expect(plan.sessionsKept).toBe(1);
  expect(plan.chats).toEqual([chat]);
  turning = true;
  expect((await planPrune(deps(), user, { what: "closed-sessions" })).items).toEqual([]);
  await expect(planPrune(deps(), user, { what: "closed-sessions", chat })).rejects.toThrow("A turn of this chat is going on");
  turning = false;
  await plan.take();
  expect((await readdir(s)).sort()).toEqual(["s-agent", "s-c", "s-live", "s-newest", "s-open"]);
  for (const p of kept) expect(existsSync(p)).toBe(true);
});

test("workspace files untouched for retention.workspaceDays go, one by one; the notes never, and none as shipped", async () => {
  const kept = await keepers();
  const w = join(tree.levelDir("chat"), "workspace");
  await put(join(w, "shared", "old-chart.md"), "old", 10);
  await put(join(w, "agents", "gm", "fresh.md"), "fresh", 1);
  expect((await planPrune(deps(), user, { what: "workspace" })).items).toEqual([]);
  await global("retention:\n  workspaceDays: 5\n");
  const plan = await planPrune(deps(), user, { what: "workspace" });
  expect(plan.items.map((i) => [i.kind, i.path.split("/").slice(-2).join("/")])).toEqual([["workspace-file", "shared/old-chart.md"]]);
  await plan.take();
  expect(existsSync(join(w, "shared", "old-chart.md"))).toBe(false);
  expect(existsSync(join(w, "agents", "gm", "fresh.md"))).toBe(true);
  for (const p of kept) expect(existsSync(p)).toBe(true);
});

test("jobs of no chat's sessions go once their job ended retention.jobSessionsDays ago (by the folder's own time where RPH holds no job), never one under way", async () => {
  const root = join(tree.files, "jobs", "sessions");
  for (const [id, days] of [["j-old", 30], ["j-going", 30], ["j-orphan", 30], ["j-new", 1]] as const) await put(join(root, id, "rph.sqlite"), id, days);
  await put(join(tree.files, "jobs", "persistent-workspace", "notes", "build.md"), "a job's note", 30);
  const job = (id: string, session: string, state: JobView["state"], ended?: number): JobView => ({ id, agent: "build-refine", brief: "", state, scope: { user, session }, startedBy: "user", started: 0, usage: { calls: 0, input: 0, output: 0 }, ...(ended !== undefined ? { ended } : {}) }) as JobView;
  jobs = [job("1", "j-old", "done", NOW - 20 * DAY), job("2", "j-going", "running"), job("3", "j-new", "done", NOW - DAY)];
  expect((await planPrune(deps(), user, { what: "job-sessions" })).items).toEqual([]);
  await global("retention:\n  jobSessionsDays: 7\n");
  const plan = await planPrune(deps(), user, { what: "job-sessions" });
  expect(plan.items.map((i) => [i.kind, i.path.split("/").at(-1)]).sort()).toEqual([
    ["job-session", "j-old"],
    ["job-session", "j-orphan"],
  ]);
  await plan.take();
  expect((await readdir(root)).sort()).toEqual(["j-going", "j-new"]);
  expect(existsSync(join(tree.files, "jobs", "persistent-workspace", "notes", "build.md"))).toBe(true);
});

test("empty folders RPE drew go while storage.tidy.emptyFolders is on, never those of a session open, nor the sessions/ the layout makes; one that came to hold a file is left", async () => {
  const s = join(tree.levelDir("chat"), "sessions");
  await mkdir(join(s, "s-done", "turns", "turn-1-abc", "queries"), { recursive: true });
  await put(join(s, "s-done", "turns", "turn-1-abc", "turn.json"), "{}");
  await mkdir(join(s, "s-gone", "scratch"), { recursive: true });
  await mkdir(join(s, "s-open", "scratch"), { recursive: true });
  await put(join(s, "s-open", "rph.sqlite"), "db");
  sessions = [session("s-open", { state: "open", opened: 9 }), session("s-done", { opened: 1, closedAt: 5 })];
  const plan = await planPrune(deps(), user, { what: "empty-folders" });
  expect(plan.items.map((i) => i.path.split("/").slice(-2).join("/")).sort()).toEqual(["sessions/s-gone", "turn-1-abc/queries"]);
  await global("storage:\n  tidy:\n    emptyFolders: false\n");
  expect((await planPrune(deps(), user, { what: "empty-folders" })).items).toEqual([]);
  // Taken as planned: a folder that came to hold a file since stays, with its file.
  await put(join(s, "s-gone", "scratch", "late.md"), "late");
  await plan.take();
  expect(existsSync(join(s, "s-done", "turns", "turn-1-abc", "queries"))).toBe(false);
  expect(existsSync(join(s, "s-gone", "scratch", "late.md"))).toBe(true);
  expect(existsSync(join(s, "s-open", "scratch"))).toBe(true);
  expect(existsSync(s)).toBe(true);
});

test("a folder that holds only an operating system's droppings is counted empty and goes with them; one that holds a file of the user's beside them stays whole", async () => {
  const s = join(tree.levelDir("chat"), "sessions");
  await put(join(s, "s-done", "scratch", ".DS_Store"), "finder");
  await put(join(s, "s-done", "notes", ".DS_Store"), "finder");
  await put(join(s, "s-done", "notes", "kept.md"), "his");
  // The chat's newest scene is in s-open, which is spared; s-done is closed.
  sessions = [session("s-open", { state: "open", opened: 9 }), session("s-done", { opened: 1, closedAt: 5 })];
  const plan = await planPrune(deps(), user, { what: "empty-folders" });
  expect(plan.items.map((i) => i.path.split("/").slice(-2).join("/"))).toEqual(["s-done/scratch"]);
  await plan.take();
  expect(existsSync(join(s, "s-done", "scratch"))).toBe(false);
  expect((await readdir(join(s, "s-done", "notes"))).sort()).toEqual([".DS_Store", "kept.md"]);
});

test("Tidy now plans every kind by its setting in one plan, counting nothing inside a folder it takes whole, and leaves every place nothing removes", async () => {
  const kept = await keepers();
  const c = tree.levelDir("chat");
  await put(join(c, "sessions", "s-a", "rph.sqlite"), "db");
  await mkdir(join(c, "sessions", "s-a", "scratch"), { recursive: true });
  await put(join(c, "sessions", "s-b", "rph.sqlite"), "db");
  await put(join(c, "workspace", "shared", "old.md"), "old", 10);
  await put(join(tree.files, "jobs", "sessions", "j-1", "rph.sqlite"), "db", 30);
  sessions = [session("s-a", { opened: 1, closedAt: 10 }), session("s-b", { opened: 2, closedAt: 20 })];
  // As shipped, every kind is kept but the empty folders RPE drew.
  expect((await planPrune(deps(), user, { what: "tidy" })).items.map((i) => [i.kind, i.path.split("/").slice(-2).join("/")])).toEqual([["empty-folder", "s-a/scratch"]]);
  await global("retention:\n  closedSessions: 0\n  workspaceDays: 5\n  jobSessionsDays: 7\n");
  const plan = await planPrune(deps(), user, { what: "tidy" });
  // s-b is the newest scene's session: kept. s-a goes whole, so its empty scratch/ is not listed apart.
  expect(plan.items.map((i) => [i.kind, i.path.split("/").at(-1)])).toEqual([
    ["session", "s-a"],
    ["workspace-file", "old.md"],
    ["job-session", "j-1"],
  ]);
  expect((await planPrune(deps(), user, { what: "tidy" })).plan).toBe(plan.plan);
  await plan.take();
  expect(existsSync(join(c, "sessions", "s-a"))).toBe(false);
  expect(existsSync(join(c, "sessions", "s-b", "rph.sqlite"))).toBe(true);
  for (const p of kept) expect(existsSync(p)).toBe(true);
});

test("the tidy by itself does nothing while storage.tidy.auto is off; on, it takes Tidy now's plan, keeps and logs what it took, and runs again only once its hours have passed", async () => {
  const c = tree.levelDir("chat");
  await put(join(c, "workspace", "shared", "old.md"), "old", 10);
  await global("retention:\n  workspaceDays: 5\n");
  await new Tidy(deps()).afterTurn(user);
  expect([lastTidy(tree.db, user), existsSync(join(c, "workspace", "shared", "old.md"))]).toEqual([null, true]);

  await global("retention:\n  workspaceDays: 5\nstorage:\n  tidy:\n    auto: true\n    everyHours: 24\n");
  await new Tidy(deps()).afterTurn(user);
  expect(existsSync(join(c, "workspace", "shared", "old.md"))).toBe(false);
  expect(lastTidy(tree.db, user)).toEqual({ at: NOW, files: 1, bytes: 3, took: [{ kind: "workspace-file", places: 1, files: 1, bytes: 3 }] });
  expect(logged.some((l) => l.startsWith("RPE tidied the files by itself"))).toBe(true);
  // What it took is on the Storage page, and it is not his own prune.
  const kinds = await storageKinds({ files: tree.files, chats: tree.chats, db: tree.db, backups: join(place, "backups"), copiesKept: 3 }, user);
  expect([kinds.lastTidy?.at, kinds.lastPrune]).toEqual([NOW, null]);

  // Within its hours it does not run again; past them it does.
  await put(join(c, "workspace", "shared", "older.md"), "older", 10);
  await new Tidy(deps(NOW + 3_600_000)).afterTurn(user);
  expect(existsSync(join(c, "workspace", "shared", "older.md"))).toBe(true);
  await new Tidy(deps(NOW + 25 * 3_600_000)).afterTurn(user);
  expect(existsSync(join(c, "workspace", "shared", "older.md"))).toBe(false);
});
