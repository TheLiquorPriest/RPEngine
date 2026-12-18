// What the backups folder holds (plan §4.5, §15.6): every copy of the database taken before a new version's migrations, every
// archive `rpe backup` made there, and every backup the migration took of today's data, each with its kind, size and date, so
// he sees what the data folder holds. RPE lists them and removes none of the archives or the migration's backups: going back
// needs them. Only the copies are kept to a number, by `database.copiesKept` (`pruneCopies`).

import { exclusive } from "./recovery/operation";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PgDb } from "../store/postgres";
import type { Auth } from "./auth";
import { walk } from "./archive";
import { backupName, heldStore, isDatabase, makeBackup, observeBackup, sessionOfStore, type StoreCopier } from "./backup";
import { COMMAND_PATHS } from "./command-routes";
import type { BackupSkip } from "../shared/backup-words";
import { type DataPaths, FILES_FOLDER } from "./config";
import { COPY_PREFIX, stampOf } from "./migrations";
import { type Infer, route, RouteError, shape } from "./routes";

export const BACKUPS_PATH = "/api/v1/backups";
export const BACKUP_PLAN_PATH = "/api/v1/backups/next";

/** The kinds of file the backups folder holds, by how each name begins. */
const KINDS = [
  { kind: "copy", prefix: COPY_PREFIX },
  { kind: "migration", prefix: "rpe-migration-backup-" },
  { kind: "archive", prefix: "rpe-backup-" },
] as const;

type BackupKind = (typeof KINDS)[number]["kind"];

export interface BackupShown {
  name: string;
  kind: BackupKind;
  bytes: number;
  /** When it was made: as its name says, else its file's time (epoch milliseconds). */
  at: number;
}

const backupShown = shape.named(
  "BackupShown",
  "A file of the backups folder: its name, its kind (a copy of the database taken before a new version's migrations, an archive `rpe backup` made, or the migration's backup of today's data), its size and when it was made.",
  shape.object({ name: shape.text(), kind: shape.oneOf("copy", "migration", "archive"), bytes: shape.number(), at: shape.number() }),
);

/** Every copy and backup in `folder`, newest first. */
export async function listBackups(folder: string): Promise<BackupShown[]> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  const shown: BackupShown[] = [];
  for (const name of names) {
    const kind = KINDS.find((k) => name.startsWith(k.prefix))?.kind;
    if (kind === undefined) continue;
    const info = await stat(join(folder, name)).catch(() => null);
    if (info === null || !info.isFile()) continue;
    shown.push({ name, kind, bytes: info.size, at: stampOf(name) ?? info.mtimeMs });
  }
  return shown.sort((a, b) => b.at - a.at);
}

const backupSkip = shape.named(
  "BackupSkip",
  "What a backup leaves out: a link in the tree (cause link: a backup holds what is in the folder, not what a link points to), or a session's store another process holds alone (cause held: nothing else can read it while it does), with the session it is the store of. Its path is its name in the archive.",
  shape.object({ path: shape.text(), cause: shape.oneOf("link", "held"), session: shape.optional(shape.text(), "The session whose store it is.") }),
);
const backupPlan = shape.named(
  "BackupPlan",
  "What a backup made now would hold, said before it is made: the name it would have, the database's size as its file stands now, how many files of the tree and how many bytes they take, and what it leaves out, each with its cause: a session's store another process holds alone now, and the links in the tree.",
  shape.object({ name: shape.text(), database: shape.number(), files: shape.number(), bytes: shape.number(), skipped: shape.list(backupSkip) }),
);
export const backupMade = shape.named(
  "BackupMadeReply",
  "A backup made: its name and where it is, its size, how many files of the tree it holds beside the database, its sha256, and what it left out, each with its cause: a session's store another process held alone, and the links in the tree.",
  shape.object({ name: shape.text(), path: shape.text(), bytes: shape.number(), files: shape.number(), sha256: shape.text(), skipped: shape.list(backupSkip) }),
);
export type BackupMadeReply = Infer<typeof backupMade>;

/** What `rpe backup` would put in an archive now: the database as its file stands, and every file of the tree but the links and the stores another process holds alone now (the app's own copies through RPH). */
async function planBackup(paths: DataPaths, now: number, stores: StoreCopier | undefined, auth?: Auth, db?: PgDb): Promise<Infer<typeof backupPlan>> {
  try {
    return await exclusive(paths.root, "backup", async () => {
      const observer = await observeBackup(paths, auth, stores, db);
      try { return await scanBackup(paths, now, observer, stores); }
      finally { await observer.close(); }
    });
  } catch {
    throw new RouteError(409, "unavailable");
  }
}

async function scanBackup(paths: DataPaths, now: number, observer: Awaited<ReturnType<typeof observeBackup>>, stores?: StoreCopier) {
  const found = await walk(paths.files);
  const skipped: BackupSkip[] = found.filter((f) => f.link).map((f) => ({ path: `${FILES_FOLDER}/${f.path}`, cause: "link" }));
  const held = new Set<string>();
  const present = new Set(found.map(f => f.path));
  let incomplete = false;
  const seen = new Set<string>();
  for (const f of found) {
    if (f.link || basename(f.path) === "rph.schema-2.sqlite") continue;
    const name = basename(f.path);
    if (/^rph\.sqlite-(wal|shm)$/.test(name)) {
      if (!present.has(f.path.slice(0, -4))) incomplete = true;
      continue;
    }
    const database = await isDatabase(join(paths.files, f.path));
    const owned = database && stores ? stores.owns(f.path) : undefined;
    if (name === "rph.sqlite") {
      if (!database || owned === false) incomplete = true;
      else seen.add(f.path);
    }
    if (!database || owned || !heldStore(join(paths.files, f.path))) continue;
    held.add(f.path);
    const session = sessionOfStore(f.path);
    skipped.push({ path: `${FILES_FOLDER}/${f.path}`, cause: "held", ...(session !== undefined ? { session } : {}) });
  }
  // A store held open goes with its log and shared-memory file.
  const kept = found.filter((f) => !f.link && !held.has(f.path) && !held.has(f.path.replace(/-(?:wal|shm)$/, "")));
  const database = (await stat(paths.database).then((s) => s.size, () => 0)) + (await stat(`${paths.database}-wal`).then((s) => s.size, () => 0));
  if (observer.retained && incomplete) throw new Error("unavailable");
  await observer.inventory?.verify();
  observer.check(skipped, seen);
  return { name: backupName(now), database, files: kept.length, bytes: kept.reduce((n, f) => n + f.bytes, 0), skipped };
}

/** A backup made by the running app, at `out` or in the backups folder, as a route answers it; a refusal in words. */
async function madeHere(paths: DataPaths, now: number, out: string | undefined, stores: StoreCopier | undefined, auth?: Auth, db?: PgDb): Promise<BackupMadeReply> {
  try {
    const activePg = db?.connectionUrl ? { connectionUrl: db.connectionUrl, db } : undefined;
    const made = await exclusive(paths.root, "backup", () => makeBackup(paths, now, out, stores, auth, activePg));
    return { name: basename(made.path), path: made.path, bytes: made.bytes, files: made.files, sha256: made.sha256, skipped: made.skipped };
  } catch (error) {
    const exists = error instanceof Error && "code" in error && error.code === "EEXIST";
    throw new RouteError(409, exists ? (out === undefined ? "A backup was made this second already: wait a moment and make it again." : `There is a file at ${out} already; nothing was written over it.`) : error instanceof Error ? error.message : String(error));
  }
}

export type BackupPlan = Infer<typeof backupPlan>;
export type BackupsListed = { folder: string; items: BackupShown[] };

/** What the backups folder and the backups do, as functions: the work of the routes below, which the Assistant's tools call as the routes do. A refusal is the `RouteError` a route answers with. */
export interface BackupOps {
  /** Every copy and backup the folder holds, newest first, and where the folder is. */
  list(): Promise<BackupsListed>;
  /** What a backup made now would hold. */
  plan(): Promise<BackupPlan>;
  /** Makes one in the backups folder. */
  make(): Promise<BackupMadeReply>;
}

export function backupOps(paths: DataPaths, now: () => number, stores?: StoreCopier, auth?: Auth, db?: PgDb): BackupOps {
  return {
    list: async () => ({ folder: paths.backups, items: await listBackups(paths.backups) }),
    plan: () => planBackup(paths, now(), stores, auth, db),
    make: () => madeHere(paths, now(), undefined, stores, auth, db),
  };
}

/**
 * The routes of the backups folder: what is in it, what a backup made now would hold, and making one (the same archive `rpe backup`
 * makes); and the command line's own, by which `rpe backup` beside the running app has the app make it. `stores` copies each session's
 * store through RPH, so a backup the app makes holds every one, open or not.
 */
export function backupsRoutes(paths: DataPaths, now: () => number, stores?: StoreCopier, ops?: BackupOps, auth?: Auth, db?: PgDb) {
  const backup = ops ?? backupOps(paths, now, stores, auth, db);
  return [
    route({
      method: "GET",
      path: BACKUPS_PATH,
      access: "page",
      group: "service",
      does: "Every copy of the database taken before a migration, every archive rpe backup made in the data folder, and every backup the migration took, with its kind, size and date; RPE removes none but the copies past database.copiesKept.",
      reply: shape.named("BackupsReply", "The backups folder's files, newest first, and where the folder is.", shape.object({ folder: shape.text(), items: shape.list(backupShown) })),
      handle: () => backup.list(),
    }),
    route({
      method: "GET",
      path: BACKUP_PLAN_PATH,
      access: "page",
      group: "service",
      does: "What a backup made now would hold, said first: its name, the database's size, how many files of the tree and how many bytes, and what it leaves out: a session's store another process holds alone now, and the links.",
      reply: backupPlan,
      handle: () => backup.plan(),
    }),
    route({
      method: "POST",
      path: BACKUPS_PATH,
      access: "page",
      group: "service",
      does: "Makes a backup now: the archive `rpe backup` makes, of the database (copied whole by SQLite while RPE runs), every session's store (copied whole by RPH, open or not) and the file tree, in the backups folder, readable by you alone and never written over another. Refused where the database is not there yet, or an archive of that second exists.",
      reply: backupMade,
      handle: () => backup.make(),
    }),
    route({
      method: "POST",
      path: COMMAND_PATHS.backup,
      access: "command",
      group: "service",
      does: "Makes the backup `rpe backup` asks for while RPE runs: the archive Make a backup now makes, at the file the command line names or in the backups folder, every session's store in it, open or not. Refused where a file is at that name already.",
      body: shape.named("BackupAsk", "Where the archive goes: a file that must not exist yet, its folder there; the backups folder under a name from the time where left out.", shape.object({ out: shape.optional(shape.text({ blank: false }), "The archive's absolute path.") })),
      reply: backupMade,
      handle: ({ body }) => madeHere(paths, now(), body.out, stores, auth, db),
    }),
  ] as const;
}
