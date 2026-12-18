// RPE's agent file tree laid over a test's folder: its database with the tree's tables, the shipped
// level laid out from two shipped folders (one standing for RPH's, one for RPE's; invented, or the
// real ones), and the kit's seed placed at each level as RPE keeps its chats. Every name and text
// here is made up.

import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LayerLevel, Scope } from "rp-harness/contracts";
import type { ExecutionEnv, HostDisk } from "rp-harness/helpers";
import type { CarriedKey } from "rp-harness/contracts";
import { type PgDb, WriteQueue } from "../../src/app";
import { migrate, Migrations } from "../../src/app/migrations";
import { carriedKeysFor, CHATS_FOLDER, type ChatFolders, layShipped, recordCarriedKeys, SHIPPED_FOLDER, TREE_MIGRATIONS, TreeChats, type TreeFiles, treeFiles, turnFolderName } from "../../src/tree/index";
import { openTestPgDb } from "../helpers/pg-test";

interface KitFile { level: LayerLevel; path: string; text: string }
interface KitSeed { scope: Scope; files: KitFile[]; carried?: CarriedKey[] }
export const KIT_SEED = {
  scope: { user: "kit-user", chat: "kit-chat", session: "kit-session", turn: "kitturn1" },
  files: [
    { level: "shipped", path: "TURN.md", text: "The shipped turn guidance.\n" },
    { level: "shipped", path: ".agents/narrator.md", text: "---\ndescription: Narrator\n---\nTell the story.\n" },
    { level: "global", path: "ALL-AGENTS.md", text: "The global instructions.\n" },
    { level: "character", path: "AGENTS.md", text: "The character instructions.\n" },
    { level: "chat", path: "WORLD.md", text: "The drowned bell.\n" },
    { level: "chat", path: "persistent-workspace/story/threads.md", text: "An open thread.\n" },
  ],
} satisfies KitSeed;

/** A read-only guidance fixture mounted through the same tree port as the server. */
export function guidanceFiles(dir: string, user: string, character = "hero"): TreeFiles {
  return treeFiles({
    files: join(dir, "files"), user, turnFolder: async () => null, now: () => 0,
    chats: { folders: async (_, chat) => ({ character, chat }), grew: async () => { throw new Error("Unexpected write"); } },
    writes: { run: async () => { throw new Error("Unexpected write"); } },
  });
}

/** The invented names the seed's chat and its character are placed under. */
export const KIT_NAMES = { character: { id: "kit-wren", name: "Wren Alder" }, chat: { name: "The Drowned Bell" } } as const;

export interface LaidTree {
  /** The tree's folder: the global level. */
  files: string;
  /** Where the shipped level's new copy is made before it moves in. */
  scratch: string;
  /** The shipped folders the level is laid out from. */
  sources: { rph: string; rpe: string };
  folders: ChatFolders;
  chats: TreeChats;
  port: TreeFiles;
  /** The tree's database, and its write queue. */
  db: PgDb;
  writes: WriteQueue;
  /** A level's folder on disk. */
  levelDir(level: LayerLevel): string;
  close(): Promise<void>;
}

async function put(folder: string, path: string, text: string): Promise<void> {
  const at = join(folder, path);
  await mkdir(dirname(at), { recursive: true });
  await writeFile(at, text);
}

/**
 * Makes RPE's tree under `place` for `seed.scope.user`, the seed's files at their levels. The shipped
 * level is laid out from `sources` when given (the real shipped folders); otherwise from two folders
 * under `place`, made at the first opening: RPH's holding the seed's shipped files, RPE's holding
 * `rpe`. Opening the same place again keeps what is there (the chat's folders, every file, the
 * shipped folders as a test left them) and lays the shipped level out again.
 */
export async function layTree(seed: KitSeed, place: string, options: { rpe?: readonly KitFile[]; sources?: { rph: string; rpe: string }; disk?: HostDisk; env?: ExecutionEnv } = {}): Promise<LaidTree> {
  const files = join(place, "files");
  const scratch = join(place, "scratch");
  const own = { rph: join(place, "shipped-rph"), rpe: join(place, "shipped-rpe") };
  const sources = options.sources ?? own;
  if (options.sources === undefined && !(await stat(own.rph).then(() => true, () => false))) {
    for (const folder of [own.rph, own.rpe]) await mkdir(folder, { recursive: true });
    for (const f of seed.files.filter((f) => f.level === "shipped")) await put(own.rph, f.path, f.text);
    for (const f of options.rpe ?? []) await put(own.rpe, f.path, f.text);
  }

  const pg = await openTestPgDb();
  const db = pg.db;
  const migrations = new Migrations();
  migrations.add("files", TREE_MIGRATIONS);
  await migrate(db, migrations, { user: seed.scope.user, version: "tree-test", backups: join(place, "backups"), now: () => 0 });
  const writes = new WriteQueue(db, 50);

  await layShipped(files, scratch, sources);
  const chats = new TreeChats(db, writes, files);
  const known = await chats.folders(seed.scope.user, seed.scope.chat);
  const folders = await chats.place(seed.scope.user, seed.scope.chat, KIT_NAMES);
  const levelDir = (level: LayerLevel): string =>
    level === "shipped" ? join(files, SHIPPED_FOLDER) : level === "global" ? files : level === "character" ? join(files, CHATS_FOLDER, folders.character) : join(files, CHATS_FOLDER, folders.character, folders.chat);
  if (known === null) {
    for (const f of seed.files.filter((f) => f.level !== "shipped")) await put(levelDir(f.level), f.path, f.text);
    if (seed.carried !== undefined && seed.carried.length > 0) {
      await recordCarriedKeys(writes, seed.scope.user, { files, character: folders.character, chat: folders.chat }, seed.carried, 0);
    }
  }

  let clock = 0;
  const port = treeFiles({
    files,
    user: seed.scope.user,
    chats,
    carried: (user, loc) => carriedKeysFor(db, user, loc),
    turnFolder: async (scope: Scope) => (scope.turn === undefined ? null : turnFolderName(1, scope.turn)),
    writes,
    now: () => ++clock,
    ...(options.disk !== undefined ? { disk: options.disk } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  return {
    files,
    scratch,
    sources,
    folders,
    chats,
    port,
    db,
    writes,
    levelDir,
    async close() {
      await writes.close();
      await pg.close();
    },
  };
}
