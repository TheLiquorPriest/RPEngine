// Worlds as the store keeps them on PostgreSQL (plan §4.5, §15.2; R-10, 4.1.1.3 W2): every
// revision's bytes exactly as received, under its id, with their checksum, and beside them each
// world's index, draft and history notes in `world_part`.

import { createHash } from "node:crypto";
import { hashJson } from "../shared/hash";
import type { RevisionId, WorldId } from "../shared/ids";
import { pathSafe } from "../shared/ids";
import { isRecord } from "../shared/json";
import type { RevisionNote, WorldDoc } from "../shared/world";
import { isWorldDoc, migrateWorld } from "../engine/authoring";
import { BLANK_REVISION } from "./blank";
import type { PgQueryable } from "./postgres/client";
import { StoreInputError, StoreSchemaError } from "./types";

/** Defaults for reading world documents. */
export const WORLD_DOCS_DEFAULTS = Object.freeze({
  /** Revisions held in memory once read, the least recently used going first. */
  kept: 256,
});

/** A kept revision, as the store lists it. */
export interface WorldRevisionRow {
  revision: RevisionId;
  world: WorldId;
  created: number;
}

/** A file of a world as today's world store names it in the world's folder. */
export const WORLD_PART = /^(index\.json|draft\.json|history\.json|rev\/([^/]+)\.json)$/;

/** A revision file as the migration carried it. */
export const MIGRATED_REVISION = /^rev\/([0-9a-f]{32})\.json$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The SHA-256 of some bytes (a part's checksum). */
export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function bytesOf(data: string | Uint8Array): Uint8Array {
  return typeof data === "string" ? encoder.encode(data) : data;
}

function toUint8(raw: Uint8Array): Uint8Array {
  return raw instanceof Uint8Array ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw);
}

/** A kept document read as a world document, upgraded to this build's shape; null when it is none. */
export function readWorldDoc(text: string): WorldDoc | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  return isWorldDoc(raw) ? migrateWorld(raw) : null;
}

/** Callable LRU cache of stored world documents, with an async `load()` backed by PostgreSQL. */
export interface StoredWorlds {
  (revision: RevisionId): WorldDoc | undefined;
  load(revision: RevisionId): Promise<WorldDoc | undefined>;
  has(revision: RevisionId): boolean;
  drop(revision?: RevisionId): void;
}

/**
 * The world documents the store keeps, by revision: synchronous calls read the LRU cache (so pure
 * synchronous `foldSteps()` / `TreeView` never touch the database), and `load(revision)` fetches
 * missing revisions asynchronously from PostgreSQL `world_part` into the cache.
 */
export function storedWorlds(db: PgQueryable | (() => PgQueryable), options: { kept?: number } = {}): StoredWorlds {
  const kept = Math.max(1, Math.floor(options.kept ?? WORLD_DOCS_DEFAULTS.kept));
  const held = new Map<RevisionId, WorldDoc>();
  const pending = new Map<RevisionId, Promise<WorldDoc | undefined>>();
  const getDb = (): PgQueryable => (typeof db === "function" ? db() : db);

  const touch = (revision: RevisionId, doc: WorldDoc): WorldDoc => {
    held.delete(revision);
    held.set(revision, doc);
    for (const oldest of held.keys()) {
      if (held.size <= kept) break;
      held.delete(oldest);
    }
    return doc;
  };

  const lookup = ((revision: RevisionId): WorldDoc | undefined => {
    const hit = held.get(revision);
    if (!hit) return undefined;
    return touch(revision, hit);
  }) as StoredWorlds;

  lookup.has = (revision: RevisionId): boolean => held.has(revision);
  lookup.drop = (revision?: RevisionId): void => {
    if (revision === undefined) { held.clear(); pending.clear(); }
    else { held.delete(revision); pending.delete(revision); }
  };
  lookup.load = async (revision: RevisionId): Promise<WorldDoc | undefined> => {
    const hit = held.get(revision);
    if (hit) return touch(revision, hit);
    const loading = pending.get(revision);
    if (loading) return loading;
    const read: Promise<WorldDoc | undefined> = getDb().get<{ bytes: Uint8Array }>(
      "SELECT bytes FROM world_part WHERE file = ? LIMIT 1", [`rev/${revision}.json`],
    ).then(row => {
      const doc = row ? readWorldDoc(decoder.decode(row.bytes)) : null;
      return doc && pending.get(revision) === read ? touch(revision, doc) : undefined;
    }).finally(() => { if (pending.get(revision) === read) pending.delete(revision); });
    pending.set(revision, read);
    return read;
  };

  return lookup;
}

/** What the store tells of a change to a world, once it is durable (`StoreOptions.worldChanged`). */
export interface WorldChange {
  user: string;
  world: WorldId;
  part: "revision" | "index" | "draft" | "history" | "removed";
  revision?: RevisionId;
  version?: number;
  stored?: boolean;
}

/** A world's working copy as it stands. */
export interface DraftRead {
  bytes: Uint8Array | null;
  version: number;
  stored: boolean;
}

/** A draft write or drop result. */
export type DraftWrite = { done: true; version: number } | { done: false; current: DraftRead };

/** A part as kept. */
export interface KeptPart {
  bytes: Uint8Array;
  sha256: string;
  version: number;
  created: number;
}

function draftCountOf(bytes: Uint8Array | null): number {
  if (bytes === null) return 0;
  try {
    const raw: unknown = JSON.parse(decoder.decode(bytes));
    return isRecord(raw) && typeof raw.draftVersion === "number" && Number.isSafeInteger(raw.draftVersion) && raw.draftVersion > 0 ? raw.draftVersion : 0;
  } catch {
    return 0;
  }
}

const NOTE_SOURCES: Record<string, true> = { create: true, build: true, agent: true, import: true };

function isRevisionNote(v: unknown): v is RevisionNote {
  return isRecord(v) && typeof v.revision === "string" && typeof v.at === "number" && typeof v.source === "string" && NOTE_SOURCES[v.source] === true && (v.note === undefined || typeof v.note === "string");
}

/**
 * One user's worlds, as `UserStore.worlds` gives them: each write runs inside a PostgreSQL
 * transaction/savepoint and then notifies `told`.
 */
export class UserWorlds {
  constructor(
    private readonly dbSource: PgQueryable | (() => PgQueryable),
    private readonly user: string,
    private readonly run: <T>(fn: () => Promise<T>) => Promise<T>,
    private readonly now: () => number,
    private readonly told: ((change: WorldChange) => void) | undefined,
  ) {}

  private get db(): PgQueryable {
    return typeof this.dbSource === "function" ? this.dbSource() : this.dbSource;
  }

  private tell(change: Omit<WorldChange, "user">): void {
    this.told?.({ user: this.user, ...change });
  }

  /** A part's bytes and checksum as kept; null when the world has none such. */
  async part(world: WorldId, file: string): Promise<KeptPart | null> {
    const row = await this.db.get<KeptPart & Record<string, unknown>>(
      'SELECT bytes, sha256, version, created FROM world_part WHERE "user" = ? AND world = ? AND file = ?',
      [this.user, world, file],
    );
    return row ? { ...row, bytes: toUint8(row.bytes) } : null;
  }

  private async keep(world: WorldId, file: string, bytes: Uint8Array, version: number): Promise<boolean> {
    const had = (await this.part(world, file)) !== null;
    await this.db.run(
      `INSERT INTO world_part ("user", world, file, bytes, sha256, version, created) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT ("user", world, file) DO UPDATE SET bytes = excluded.bytes, sha256 = excluded.sha256, version = excluded.version, edited = excluded.created`,
      [this.user, world, file, bytes, sha256Of(bytes), version, this.now()],
    );
    return !had;
  }

  // ---------------------------------------------------------------- revisions

  async putRevision(world: WorldId, data: string | Uint8Array, revision?: RevisionId): Promise<{ revision: RevisionId; added: boolean }> {
    if (!pathSafe(world)) throw new StoreInputError(`"${world}" cannot name a world`);
    const bytes = bytesOf(data);
    const text = decoder.decode(bytes);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new StoreInputError("a world revision is a JSON document");
    }
    if (!isWorldDoc(raw)) throw new StoreInputError(`${revision ?? "the revision"} is not a world document`);
    const id = revision ?? hashJson(raw);
    if (id === "" || id === BLANK_REVISION || !pathSafe(id)) throw new StoreInputError(`"${id}" cannot name a kept revision`);
    const added = await this.run(async () => {
      const existing = await this.db.get<{ n: number }>(
        'SELECT count(*) AS n FROM world_part WHERE "user" = ? AND file = ?',
        [this.user, `rev/${id}.json`],
      );
      if (existing && existing.n > 0) return false;
      return await this.keep(world, `rev/${id}.json`, bytes, 0);
    });
    if (added) this.tell({ world, part: "revision", revision: id });
    return { revision: id, added };
  }

  async revisionBytes(revision: RevisionId): Promise<Uint8Array | null> {
    const row = await this.db.get<{ bytes: Uint8Array }>(
      'SELECT bytes FROM world_part WHERE "user" = ? AND file = ? LIMIT 1',
      [this.user, `rev/${revision}.json`],
    );
    return row ? toUint8(row.bytes) : null;
  }

  async doc(revision: RevisionId): Promise<WorldDoc | null> {
    const bytes = await this.revisionBytes(revision);
    return bytes === null ? null : readWorldDoc(decoder.decode(bytes));
  }

  async revisions(world?: WorldId): Promise<WorldRevisionRow[]> {
    const rows =
      world === undefined
        ? await this.db.all<{ world: string; file: string; created: number }>(
            'SELECT world, file, created FROM world_part WHERE "user" = ? AND file LIKE \'rev/%\' ORDER BY created, file',
            [this.user],
          )
        : await this.db.all<{ world: string; file: string; created: number }>(
            'SELECT world, file, created FROM world_part WHERE "user" = ? AND world = ? AND file LIKE \'rev/%\' ORDER BY created, file',
            [this.user, world],
          );
    return rows.map((r) => ({ revision: r.file.slice(4, -5), world: r.world, created: r.created }));
  }

  // ---------------------------------------------------------------- index, draft, history

  async index(world: WorldId): Promise<Uint8Array | null> {
    return (await this.part(world, "index.json"))?.bytes ?? null;
  }

  /** One snapshot of the user's world cards. Match the working copy only while newer than
   * the index's discard counter. An older installation may have only the revision note's time. */
  async cards() {
    return this.db.all<{ world: string; body: string; edited: number; entities: number | null; places: number | null; active: number }>(
      `WITH cards AS MATERIALIZED (
        SELECT world, public.rpe_try_jsonb(convert_from(bytes, 'UTF8')) AS idx, created, edited
        FROM world_part WHERE "user" = $1 AND file = 'index.json'
      ), playing AS (
        SELECT world, count(*) AS active FROM chat WHERE "user" = $1 AND deleted IS NULL AND world IS NOT NULL GROUP BY world
      )
      SELECT c.world, c.idx::text AS body, coalesce(p.active, 0) AS active,
        greatest(c.edited, coalesce(d.edited, d.created), coalesce(h.summary[3], r.created, c.created)) AS edited,
        coalesce(d.summary[1], r.summary[1]) AS entities, coalesce(d.summary[2], r.summary[2]) AS places
      FROM cards c
      LEFT JOIN playing p ON p.world = c.world
      LEFT JOIN world_part r ON r."user" = $1 AND r.world = c.world AND r.file = 'rev/' || (c.idx->>'head') || '.json'
      LEFT JOIN world_part h ON h."user" = $1 AND h.world = c.world AND h.file = 'history.json'
      LEFT JOIN world_part d ON d."user" = $1 AND d.world = c.world AND d.file = 'draft.json'
        AND d.version > CASE WHEN jsonb_typeof(c.idx->'draftVersion') = 'number' THEN (c.idx->>'draftVersion')::numeric ELSE 0 END
      WHERE jsonb_typeof(c.idx->'head') = 'string'`,
      [this.user],
    );
  }

  async worlds(): Promise<WorldId[]> {
    const rows = await this.db.all<{ world: string }>(
      'SELECT world FROM world_part WHERE "user" = ? AND file = \'index.json\' ORDER BY world',
      [this.user],
    );
    return rows.map((r) => r.world);
  }

  async putIndex(world: WorldId, data: string | Uint8Array): Promise<void> {
    if (!pathSafe(world)) throw new StoreInputError(`"${world}" cannot name a world`);
    await this.run(async () => {
      await this.keep(world, "index.json", bytesOf(data), 0);
    });
    this.tell({ world, part: "index" });
  }

  async draft(world: WorldId): Promise<DraftRead> {
    const count = draftCountOf(await this.index(world));
    const row = await this.part(world, "draft.json");
    return row !== null && row.version > count
      ? { bytes: row.bytes, version: row.version, stored: true }
      : { bytes: null, version: count, stored: false };
  }

  async writeDraft(world: WorldId, data: string | Uint8Array, madeOn: number): Promise<DraftWrite> {
    const out = await this.run(async (): Promise<DraftWrite> => {
      if ((await this.index(world)) === null) throw new StoreInputError(`no world ${world}`);
      const current = await this.draft(world);
      if (madeOn !== current.version) return { done: false, current };
      await this.keep(world, "draft.json", bytesOf(data), madeOn + 1);
      return { done: true, version: madeOn + 1 };
    });
    if (out.done) this.tell({ world, part: "draft", version: out.version, stored: true });
    return out;
  }

  async dropDraft(world: WorldId, madeOn: number): Promise<DraftWrite> {
    const out = await this.run(async (): Promise<DraftWrite> => {
      const index = await this.part(world, "index.json");
      if (index === null) throw new StoreInputError(`no world ${world}`);
      const current = await this.draft(world);
      if (madeOn !== current.version) return { done: false, current };
      if (!current.stored) return { done: true, version: current.version };
      const count = Math.max(draftCountOf(index.bytes), madeOn) + 1;
      let raw: unknown;
      try {
        raw = JSON.parse(decoder.decode(index.bytes));
      } catch {
        raw = {};
      }
      await this.keep(world, "index.json", encoder.encode(JSON.stringify({ ...(isRecord(raw) ? raw : {}), draftVersion: count })), 0);
      await this.db.run('DELETE FROM world_part WHERE "user" = ? AND world = ? AND file = \'draft.json\'', [this.user, world]);
      return { done: true, version: count };
    });
    if (out.done && out.version !== madeOn) this.tell({ world, part: "draft", version: out.version, stored: false });
    return out;
  }

  async removeDraft(world: WorldId): Promise<void> {
    const had = await this.run(async () => {
      const res = await this.db.run('DELETE FROM world_part WHERE "user" = ? AND world = ? AND file = \'draft.json\'', [this.user, world]);
      return res.changes > 0;
    });
    if (had) this.tell({ world, part: "draft", version: (await this.draft(world)).version, stored: false });
  }

  async history(world: WorldId): Promise<RevisionNote[]> {
    const row = await this.part(world, "history.json");
    if (row === null) return [];
    try {
      const raw: unknown = JSON.parse(decoder.decode(row.bytes));
      return isRecord(raw) && Array.isArray(raw.notes) ? raw.notes.filter(isRevisionNote) : [];
    } catch {
      return [];
    }
  }

  async appendHistory(world: WorldId, note: RevisionNote): Promise<void> {
    if (!isRevisionNote(note)) throw new StoreInputError("a history note names its revision, when it was made and what made it");
    await this.run(async () => {
      if (!pathSafe(world)) throw new StoreInputError(`"${world}" cannot name a world`);
      const current = await this.history(world);
      await this.keep(world, "history.json", encoder.encode(JSON.stringify({ v: 1, notes: [...current, note] })), 0);
    });
    this.tell({ world, part: "history" });
  }

  async remove(world: WorldId, options: { keepRevisions?: boolean } = {}): Promise<void> {
    const had = await this.run(async () => {
      const res = await this.db.run(
        `DELETE FROM world_part WHERE "user" = ? AND world = ?${options.keepRevisions === true ? " AND file NOT LIKE 'rev/%'" : ""}`,
        [this.user, world],
      );
      return res.changes > 0;
    });
    if (had) this.tell({ world, part: "removed" });
  }

  async copyCarried(): Promise<{ added: number; held: number; unreadable: { world: WorldId; revision: RevisionId }[] }> {
    if (!(await tableHeld(this.db, "world_file"))) {
      throw new StoreSchemaError("This database holds no world_file table: the migration's tables are not here, so it carried no worlds into it.");
    }
    const moved = await this.run(() => moveWorldFiles(this.db, "world_file", { user: this.user, now: this.now(), overwrite: false }));
    return { added: moved.revisionsAdded, held: moved.revisionsHeld, unreadable: moved.unreadable };
  }

  async putCarried(world: WorldId, file: "index.json" | "draft.json" | "history.json", bytes: Uint8Array): Promise<void> {
    const version = file === "draft.json" ? carriedDraftVersion(bytes, (await this.part(world, "index.json"))?.bytes ?? null) : 0;
    await this.run(async () => {
      await this.keep(world, file, bytes, version);
    });
    if (file === "index.json") this.tell({ world, part: "index" });
    else if (file === "history.json") this.tell({ world, part: "history" });
    else this.tell({ world, part: "draft", version, stored: true });
  }
}

// ------------------------------------------------------------------ moving the other tables' files in

/** Whether PostgreSQL holds a base table with `name` in the `public` schema. */
export async function tableHeld(db: PgQueryable, name: string): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    "SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = ?",
    [name],
  );
  return (row?.n ?? 0) > 0;
}

/** What `moveWorldFiles` did. */
export interface WorldFilesMoved {
  moved: number;
  held: number;
  differing: number;
  revisionsAdded: number;
  revisionsHeld: number;
  unreadable: { world: WorldId; revision: RevisionId }[];
}

interface SourceFile {
  user: string;
  world: string;
  file: string;
  bytes: Uint8Array;
  sha256: string;
}

const BUILD_PATH = /^worlds\/([^/]+)\/(index\.json|draft\.json|history\.json|rev\/[^/]+\.json)$/;

async function filesOf(db: PgQueryable, table: "world_file" | "build_file", user: string | undefined): Promise<SourceFile[]> {
  if (!(await tableHeld(db, table))) return [];
  if (table === "world_file") {
    const rows =
      user === undefined
        ? await db.all<{ user: string; world: string; file: string; bytes: Uint8Array; sha256: string }>(
            'SELECT "user", world, file, bytes, sha256 FROM world_file ORDER BY "user", world, file',
          )
        : await db.all<{ user: string; world: string; file: string; bytes: Uint8Array; sha256: string }>(
            'SELECT "user", world, file, bytes, sha256 FROM world_file WHERE "user" = ? ORDER BY world, file',
            [user],
          );
    return rows.filter((r) => WORLD_PART.test(r.file)).map((r) => ({ ...r, bytes: toUint8(r.bytes) }));
  }
  const rows =
    user === undefined
      ? await db.all<{ user: string; path: string; body: string }>(
          'SELECT "user", path, body FROM build_file WHERE path LIKE \'worlds/%\' ORDER BY "user", path',
        )
      : await db.all<{ user: string; path: string; body: string }>(
          'SELECT "user", path, body FROM build_file WHERE "user" = ? AND path LIKE \'worlds/%\' ORDER BY path',
          [user],
        );
  const out: SourceFile[] = [];
  for (const r of rows) {
    const match = BUILD_PATH.exec(r.path);
    if (!match) continue;
    const bytes = encoder.encode(r.body);
    out.push({ user: r.user, world: match[1] ?? "", file: match[2] ?? "", bytes, sha256: sha256Of(bytes) });
  }
  return out;
}

function carriedDraftVersion(bytes: Uint8Array, indexBytes: Uint8Array | null): number {
  let n = 0;
  try {
    const raw: unknown = JSON.parse(decoder.decode(bytes));
    n = isRecord(raw) && typeof raw.version === "number" && Number.isSafeInteger(raw.version) && raw.version > 0 ? raw.version : 0;
  } catch {
    n = 0;
  }
  return n > 0 ? n : draftCountOf(indexBytes) + 1;
}

export async function moveWorldFiles(
  db: PgQueryable,
  table: "world_file" | "build_file",
  options: { user?: string; now: number; overwrite: boolean },
): Promise<WorldFilesMoved> {
  const out: WorldFilesMoved = { moved: 0, held: 0, differing: 0, revisionsAdded: 0, revisionsHeld: 0, unreadable: [] };
  let files = await filesOf(db, table, options.user);
  if (table === "world_file" && (await tableHeld(db, "build_seed")) && (await tableHeld(db, "build_file"))) {
    const seededRows = await db.all<{ user: string; world: string }>('SELECT "user", world FROM build_seed');
    const indexedRows = await db.all<{ user: string; path: string }>('SELECT "user", path FROM build_file WHERE path LIKE \'worlds/%/index.json\'');
    const seeded = new Set(seededRows.map((r) => `${r.user}\0${r.world}`));
    const indexed = new Set(indexedRows.map((r) => `${r.user}\0${r.path.split("/")[1] ?? ""}`));
    files = files.filter((f) => !seeded.has(`${f.user}\0${f.world}`) || indexed.has(`${f.user}\0${f.world}`));
  }
  for (const f of files) {
    const revision = f.file.startsWith("rev/") ? f.file.slice(4, -5) : null;
    const alreadyRow = await db.get<{ bytes: Uint8Array }>(
      'SELECT bytes FROM world_part WHERE "user" = ? AND world = ? AND file = ?',
      [f.user, f.world, f.file],
    );
    const already = alreadyRow ? toUint8(alreadyRow.bytes) : null;
    const revHeldRow = revision !== null && already === null
      ? await db.get<{ n: number }>('SELECT count(*) AS n FROM world_part WHERE "user" = ? AND file = ?', [f.user, f.file])
      : null;
    const sameId = (revHeldRow?.n ?? 0) > 0;
    const readable = revision !== null && readWorldDoc(decoder.decode(f.bytes)) !== null;
    if (revision !== null && !readable) out.unreadable.push({ world: f.world, revision });
    const getIndexBytes = async (): Promise<Uint8Array | null> => {
      const fromBatch = files.find((x) => x.user === f.user && x.world === f.world && x.file === "index.json")?.bytes;
      if (fromBatch) return fromBatch;
      const stored = await db.get<{ bytes: Uint8Array }>(
        'SELECT bytes FROM world_part WHERE "user" = ? AND world = ? AND file = ?',
        [f.user, f.world, "index.json"],
      );
      return stored ? toUint8(stored.bytes) : null;
    };
    const version = f.file === "draft.json" ? carriedDraftVersion(f.bytes, await getIndexBytes()) : 0;
    if (already !== null) {
      const same = already.length === f.bytes.length && already.every((b, i) => b === f.bytes[i]);
      if (same) {
        out.held++;
        if (readable) out.revisionsHeld++;
        continue;
      }
      if (revision !== null || !options.overwrite) {
        out.differing++;
        continue;
      }
    } else if (sameId) {
      out.held++;
      if (readable) out.revisionsHeld++;
      continue;
    }
    await db.run(
      `INSERT INTO world_part ("user", world, file, bytes, sha256, version, created) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT ("user", world, file) DO UPDATE SET bytes = excluded.bytes, sha256 = excluded.sha256, version = excluded.version, edited = excluded.created`,
      [f.user, f.world, f.file, f.bytes, f.sha256, version, options.now],
    );
    const keptRow = await db.get<{ bytes: Uint8Array }>(
      'SELECT bytes FROM world_part WHERE "user" = ? AND world = ? AND file = ?',
      [f.user, f.world, f.file],
    );
    const kept = keptRow ? toUint8(keptRow.bytes) : null;
    if (!kept || sha256Of(kept) !== f.sha256) {
      throw new StoreSchemaError(`The checksum of ${f.world}/${f.file} differs once kept in the store's world table: nothing was moved.`);
    }
    out.moved++;
    if (readable) out.revisionsAdded++;
  }
  return out;
}

export async function keepWorldsOnce(db: PgQueryable, now: number): Promise<void> {
  await moveWorldFiles(db, "world_file", { now, overwrite: false });
  await moveWorldFiles(db, "build_file", { now, overwrite: true });
  if (!(await tableHeld(db, "world_revision"))) return;
  const rows = await db.all<{ user: string; revision: string; world: string; doc: string; created: number }>(
    'SELECT "user", revision, world, doc, created FROM world_revision ORDER BY created, revision',
  );
  for (const r of rows) {
    const existing = await db.get<{ n: number }>(
      'SELECT count(*) AS n FROM world_part WHERE "user" = ? AND file = ?',
      [r.user, `rev/${r.revision}.json`],
    );
    if ((existing?.n ?? 0) > 0) continue;
    const bytes = encoder.encode(r.doc);
    await db.run(
      'INSERT INTO world_part ("user", world, file, bytes, sha256, version, created) VALUES (?, ?, ?, ?, ?, 0, ?)',
      [r.user, r.world, `rev/${r.revision}.json`, bytes, sha256Of(bytes), r.created],
    );
  }
  await db.run("DROP TABLE world_revision");
}
