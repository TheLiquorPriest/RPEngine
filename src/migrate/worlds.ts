// The worlds (STANDALONE-PLAN §15.2, "Worlds", "What a world holds" and "Pins"): every world's
// index, every revision, the draft and the history notes, copied byte for byte into RPE's database,
// then kept in the store's own world table, which Build and play read. Revision ids are content hashes
// that chats, drafts and markers refer to, so nothing is re-stamped or rewritten. RPE reads its copy
// with today's own world store, so a world, what it holds and its pins read as today's build reads them.

import type { PgQueryable } from "../app";
import { join } from "node:path";
import { WorldStore } from "../worlds/worlds";
import type { Registry } from "../engine/registry-impl";
import { STARTER_TABLES } from "../packs/index";
import type { RevisionId, WorldId } from "../shared/ids";
import { StoreInputError, type UserWorlds } from "../store";
import { readBytes, sha256 } from "./files";
import type { Item } from "./report";
import { StandIn, StorageView, type AttemptedWrite } from "./stand-in";
import { keepPutPrints, putPrints } from "./tables";

/** A world's file by its path in today's user storage: the world, and the file's name in the world's folder (`worlds.ts` `worldDir`, `revisionFile`). */
const WORLD_FILE = /^worlds\/([^/]+)\/(index\.json|draft\.json|history\.json|rev\/[0-9a-f]{32}\.json)$/;

export interface WorldsCarried {
  worlds: number;
  revisions: number;
  drafts: number;
  histories: number;
  bytes: number;
  /** Worlds an earlier run carried that today's side has deleted since: each kept (`kept`) while a chat this run imported plays one of its revisions, else gone from RPE's copy as well. Absent where none, and from a report kept before runs named them. */
  gone?: { world: string; kept: boolean }[];
}

/**
 * Copies the world files the report classifies as carried from the user's storage folder into RPE's
 * database, byte for byte with each one's checksum, in place of what an earlier run copied: a world
 * gone from today's data is gone from RPE's copy too, and named, unless a chat this run imported plays
 * one of its revisions (`plays`, the revision ids those chats name): then it is kept as it was, and named.
 */
export async function carryWorlds(db: PgQueryable, user: string, folder: string | null, items: readonly Item[], run: string, plays: ReadonlySet<string> = new Set()): Promise<WorldsCarried> {
  const files: { world: string; file: string; bytes: Uint8Array }[] = [];
  for (const item of items) {
    const match = item.where === "user storage" && item.row === "worlds" && item.fate === "carried" ? WORLD_FILE.exec(item.path) : null;
    if (!match || folder === null) continue;
    const bytes = await readBytes(join(folder, item.path));
    if (bytes !== null) files.push({ world: match[1] ?? "", file: match[2] ?? "", bytes });
  }
  const today = new Set(files.map((f) => f.world));
  const gone: { world: string; kept: boolean }[] = [];
  await db.tx(async (tx) => {
    const had = await tx.all<{ world: string; file: string }>('SELECT world, file FROM world_file WHERE "user" = $1', [user]);
    for (const world of new Set(had.map((r) => r.world))) {
      if (today.has(world)) continue;
      const kept = had.some((r) => r.world === world && plays.has(/^rev\/([0-9a-f]{32})\.json$/.exec(r.file)?.[1] ?? ""));
      gone.push({ world, kept });
    }
    const keep = new Set(gone.filter((g) => g.kept).map((g) => g.world));
    for (const world of new Set(had.map((r) => r.world))) {
      if (!keep.has(world)) await tx.run('DELETE FROM world_file WHERE "user" = $1 AND world = $2', [user, world]);
    }
    for (const f of files) {
      await tx.run(
        'INSERT INTO world_file ("user", world, file, bytes, sha256, run) VALUES ($1, $2, $3, $4, $5, $6)',
        [user, f.world, f.file, f.bytes, sha256(f.bytes), run],
      );
    }
  });
  const count = (name: string): number => files.filter((f) => f.file === name).length;
  return { worlds: count("index.json"), revisions: files.filter((f) => f.file.startsWith("rev/")).length, drafts: count("draft.json"), histories: count("history.json"), bytes: files.reduce((n, f) => n + f.bytes.length, 0), ...(gone.length > 0 ? { gone } : {}) };
}

/**
 * What a run did with the carried worlds in the store's own table: revisions added, held already, and
 * those that read as no world document (kept in the migration's copy and the backup, and listed); worlds
 * new to RPE, put whole; each index, draft or history today's side changed since a run put it where RPE's
 * copy was still the run's (`followed`, "world/file"); each changed in RPE since a run put it, kept as RPE
 * has it (`newer`: today's side changed it too); and each world he removed in RPE, which stays removed.
 */
export interface WorldsFollowed {
  added: number;
  held: number;
  unreadable: { world: WorldId; revision: RevisionId }[];
  copied: string[];
  followed: string[];
  kept: { world: string; file: string; newer: boolean }[];
  removed: string[];
}

/** What a run put of a world's file into the store's table, by its key in `migration_put`. */
const printOf = (world: string, file: string): string => `world-part ${world}/${file}`;

/**
 * Keeps this run's copy of the worlds (`world_file`) in the store's own table, through the store, by the
 * later-run rule (R-79): every revision not kept yet; a world new to RPE whole; an index, draft or history
 * replaced only where RPE's copy is still what a run put there, else kept as RPE has it and named; a world
 * he removed in RPE since a run put it stays removed, its revisions kept for the chats that play them. One
 * transaction; what it put is remembered for the next run.
 */
export async function followWorlds(db: PgQueryable, worlds: UserWorlds, user: string): Promise<WorldsFollowed> {
  const out: WorldsFollowed = { added: 0, held: 0, unreadable: [], copied: [], followed: [], kept: [], removed: [] };
  const prints = await putPrints(db, user);
  const put = new Map<string, string>();
  const rows = await db.all<{ world: string; file: string; bytes: Uint8Array; sha256: string }>(
    'SELECT world, file, bytes, sha256 FROM world_file WHERE "user" = $1 ORDER BY world, file',
    [user],
  );
  // The index first: a draft's version is read against the world's index as kept.
  const order = (file: string): number => (file === "index.json" ? 0 : file === "history.json" ? 1 : file === "draft.json" ? 2 : 3);
  await db.tx(async (tx) => {
    for (const world of new Set(rows.map((r) => r.world))) {
      const id = world as WorldId;
      const files = rows.filter((r) => r.world === world).sort((a, b) => order(a.file) - order(b.file));
      for (const f of files) {
        const revision = /^rev\/(.+)\.json$/.exec(f.file)?.[1];
        if (revision === undefined) continue;
        try {
          if ((await worlds.putRevision(id, new Uint8Array(f.bytes), revision as RevisionId)).added) out.added++;
          else out.held++;
        } catch (error) {
          if (!(error instanceof StoreInputError)) throw error;
          out.unreadable.push({ world: id, revision: revision as RevisionId });
        }
      }
      const existingIndex = await worlds.index(id);
      const isNew = existingIndex === null && prints.get(printOf(world, "index.json")) === undefined;
      if (!isNew && existingIndex === null) {
        out.removed.push(world);
        continue;
      }
      if (isNew) out.copied.push(world);
      for (const f of files) {
        const file = f.file === "index.json" || f.file === "draft.json" || f.file === "history.json" ? f.file : null;
        if (file === null) continue;
        const printed = prints.get(printOf(world, file));
        const kept = await worlds.part(id, file);
        const take = async (): Promise<void> => {
          await worlds.putCarried(id, file, new Uint8Array(f.bytes));
          put.set(printOf(world, file), f.sha256);
        };
        if (kept === null) {
          // A draft or history he committed, dropped or removed in RPE since a run put it stays as RPE has it.
          if (printed !== undefined) out.kept.push({ world, file, newer: printed !== f.sha256 });
          else await take();
        } else if (kept.sha256 === f.sha256) put.set(printOf(world, file), f.sha256);
        else if (printed === kept.sha256) {
          await take();
          out.followed.push(`${world}/${file}`);
        } else out.kept.push({ world, file, newer: printed === undefined || printed !== f.sha256 });
      }
    }
    await keepPutPrints(tx, user, put);
  });
  return out;
}

/**
 * RPE's copy of the user's worlds, read by today's own world store over it: the same index, revisions
 * (each upgraded as today's store upgrades it), draft and history today's build gives. What that store
 * would write as it reads (a damaged history set aside) stays in memory; the copy is never changed.
 */
export async function carriedWorlds(db: PgQueryable, user: string, registry: Registry): Promise<WorldStore> {
  const decoder = new TextDecoder();
  const files = new Map<string, string>();
  const rows = await db.all<{ world: string; file: string; bytes: Uint8Array }>(
    'SELECT world, file, bytes FROM world_file WHERE "user" = $1',
    [user],
  );
  for (const row of rows) files.set(`worlds/${row.world}/${row.file}`, decoder.decode(row.bytes));
  const writes: AttemptedWrite[] = [];
  const view = new StorageView("RPE's copy", null, writes, files);
  return new WorldStore(new StandIn({ userId: user, user: view, extension: view, db: null }, writes).host, registry, STARTER_TABLES);
}
