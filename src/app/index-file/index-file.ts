// PostgreSQL full-text and auxiliary index store (plan §4.2 "No copy", 4.1.1.3 W2).
// Replaces the legacy SQLite `index.db` + dedicated writer worker thread with native PostgreSQL
// `TSVECTOR` + `GIN` tables (`rpe_fts_*`) and dynamic `TableDef` tables (`rpe_idx_*`) on RPE's
// shared PostgreSQL pool. Only tokens (`TSVECTOR`) are persisted—raw text is never stored.

import type { Log } from "rp-harness/contracts";
import { quotePgIdent, type PgDb, type PgParam } from "../../store/postgres";

/** The five full-text indexes: chat messages, lore entries, facts, beats, memories. */
export const INDEXES = ["messages", "entries", "facts", "beats", "memories"] as const;
export type IndexName = (typeof INDEXES)[number];

/** A text to index: its id, its revision, its scope (chat or book) and its text, tokenized into TSVECTOR and never stored verbatim. */
export interface IndexDoc {
  id: string;
  revision: string;
  scope: string;
  text: string;
}

/** A search hit: id, revision indexed, scope, and rank (lower is better). */
export interface IndexHit {
  id: string;
  revision: string;
  scope: string;
  rank: number;
}

/** Column kinds an area's auxiliary table holds: numbers and bytes, never text. */
export type ColumnKind = "integer" | "real" | "blob";
export type ColumnValue = number | Uint8Array | null;

/** An area's auxiliary table in PostgreSQL beside the user, id, revision and scope every row carries. */
export interface TableDef {
  name: string;
  columns: Readonly<Record<string, ColumnKind>>;
}

/** A row of an area's auxiliary table. */
export interface TableRow {
  id: string;
  revision: string;
  scope: string;
  values: Record<string, ColumnValue>;
}

export interface IndexFileOptions {
  /** Shared RPE PostgreSQL database pool. */
  db: PgDb;
  /** Rows written per batch transaction. */
  batch?: number;
  log?: Log;
}

export class IndexClosed extends Error {
  override name = "IndexClosed";
}

const NAME = /^[a-z][a-z0-9_]{0,54}$/;
const KEY_COLUMNS = new Set(["user", "id", "revision", "scope"]);

function indexTable(index: IndexName): string {
  if (!(INDEXES as readonly string[]).includes(index)) {
    throw new Error(`The index store has no index ${index}; it has ${INDEXES.join(", ")}.`);
  }
  return `rpe_fts_${index}`;
}

function auxTable(name: string): string {
  if (!NAME.test(name)) {
    throw new Error(`An index table's name is lower-case letters, digits and _, starting with a letter: not ${JSON.stringify(name)}.`);
  }
  if (INDEXES.some((index) => name === index || name.startsWith(`${index}_`))) {
    throw new Error(`The table ${name} would sit among the index store's own.`);
  }
  return `rpe_idx_${name}`;
}

function columnsOf(def: TableDef): [string, ColumnKind][] {
  const columns = Object.entries(def.columns);
  for (const [column, kind] of columns) {
    if (!NAME.test(column) || KEY_COLUMNS.has(column)) {
      throw new Error(`The table ${def.name} cannot have a column ${JSON.stringify(column)}.`);
    }
    if (kind !== "integer" && kind !== "real" && kind !== "blob") {
      throw new Error(`The table ${def.name}'s column ${column} holds numbers or bytes, not ${String(kind)}.`);
    }
  }
  return columns;
}

function pgTypeOf(kind: ColumnKind): string {
  if (kind === "integer") return "BIGINT";
  if (kind === "real") return "DOUBLE PRECISION";
  return "BYTEA";
}

/** Converts user search text into a safe PostgreSQL `to_tsquery('simple', ...)` expression. */
function tsQueryOf(query: string, prefix: boolean): string | null {
  const words = query.match(/[\p{L}\p{N}]+/gu);
  if (words === null || words.length === 0) return null;
  return words.map((word) => (prefix ? `${word}:*` : word)).join(" & ");
}

export class IndexFile {
  #closed = false;
  #inFlight = 0;
  #idle: PromiseWithResolvers<void> | null = null;
  readonly #expireController = new AbortController();
  readonly #db: PgDb;
  readonly #batch: number;

  private constructor(
    db: PgDb,
    batch: number,
    /** True when the FTS tables were empty/newly created on startup so lanes should feed them. */
    readonly made: boolean,
  ) {
    this.#db = db;
    this.#batch = Math.max(1, batch);
  }

  /** Ensures the PostgreSQL FTS and auxiliary metadata tables exist and returns an `IndexFile`. */
  static async open(options: IndexFileOptions): Promise<IndexFile> {
    const db = options.db;
    await db.exec(`
      CREATE TABLE IF NOT EXISTS rpe_idx_meta (
        name TEXT PRIMARY KEY,
        signature TEXT NOT NULL
      )
    `);
    for (const name of INDEXES) {
      const tbl = indexTable(name);
      await db.exec(`
        CREATE TABLE IF NOT EXISTS ${tbl} (
          "user" TEXT NOT NULL,
          id TEXT NOT NULL,
          revision TEXT NOT NULL,
          scope TEXT NOT NULL,
          tokens TSVECTOR NOT NULL,
          PRIMARY KEY ("user", id)
        );
        CREATE INDEX IF NOT EXISTS ${tbl}_scope ON ${tbl} ("user", scope);
        CREATE INDEX IF NOT EXISTS ${tbl}_gin ON ${tbl} USING GIN (tokens);
      `);
    }
    let hasAny = false;
    for (const name of INDEXES) {
      const row = await db.get<{ ok: number }>(`SELECT 1 AS ok FROM ${indexTable(name)} LIMIT 1`);
      if (row) { hasAny = true; break; }
    }
    const made = !hasAny;
    if (made) options.log?.info("the full-text index tables are empty; each area feeds them from its own rows");
    return new IndexFile(db, options.batch ?? 200, made);
  }

  /** No background SQLite writer thread exists on PostgreSQL. */
  get threads(): number {
    return 0;
  }

  get pending(): number {
    return this.#inFlight;
  }

  expire(): void {
    this.#closed = true;
    if (!this.#expireController.signal.aborted) this.#expireController.abort();
  }

  #checkOpen(): void {
    if (this.#closed) throw new IndexClosed("RPE is stopping, so the index store is closed.");
  }

  /** Indexes `docs` of the user's in `index`: a new revision replaces the prior one; unchanged `(revision, scope)` is skipped. */
  async put(index: IndexName, user: string, docs: readonly IndexDoc[]): Promise<{ written: number }> {
    this.#checkOpen();
    if (docs.length === 0) return { written: 0 };
    const tbl = indexTable(index);
    this.#inFlight++;
    const work = (async () => {
      let written = 0;
      for (let at = 0; at < docs.length; at += this.#batch) {
        const chunk = docs.slice(at, at + this.#batch);
        await this.#db.tx(async (tx) => {
          if (this.#closed) throw new IndexClosed("RPE reached its shutdown deadline before the index write finished.");
          for (const doc of chunk) {
            const res = await tx.run(
              `INSERT INTO ${tbl} ("user", id, revision, scope, tokens)
               VALUES ($1, $2, $3, $4, to_tsvector('simple', $5))
               ON CONFLICT ("user", id) DO UPDATE SET
                 revision = EXCLUDED.revision,
                 scope = EXCLUDED.scope,
                 tokens = EXCLUDED.tokens
               WHERE ${tbl}.revision IS DISTINCT FROM EXCLUDED.revision
                  OR ${tbl}.scope IS DISTINCT FROM EXCLUDED.scope`,
              [user, doc.id, doc.revision, doc.scope, doc.text],
            );
            written += res.changes;
          }
          // Re-check after SQL unblocks so an expired shutdown rolls back instead of committing late.
          if (this.#closed) throw new IndexClosed("RPE reached its shutdown deadline before the index write finished.");
        });
      }
      return { written };
    })();
    const settled = work.finally(() => {
      this.#inFlight--;
      if (this.#inFlight === 0 && this.#idle !== null) {
        const done = this.#idle;
        this.#idle = null;
        done.resolve();
      }
    });
    const onExpire = new Promise<never>((_resolve, reject) => {
      const fail = () => reject(new IndexClosed("RPE reached its shutdown deadline before the index write finished."));
      if (this.#expireController.signal.aborted) {
        fail();
        return;
      }
      this.#expireController.signal.addEventListener("abort", fail, { once: true });
      void settled.then(
        () => this.#expireController.signal.removeEventListener("abort", fail),
        () => this.#expireController.signal.removeEventListener("abort", fail),
      );
    });
    void settled.catch(() => {});
    return await Promise.race([settled, onExpire]);
  }

  /** Drops the user's `ids` from `index`. */
  async drop(index: IndexName, user: string, ids: readonly string[]): Promise<{ dropped: number }> {
    this.#checkOpen();
    if (ids.length === 0) return { dropped: 0 };
    const tbl = indexTable(index);
    this.#inFlight++;
    try {
      let dropped = 0;
      for (let at = 0; at < ids.length; at += this.#batch) {
        const chunk = ids.slice(at, at + this.#batch);
        const placeholders = chunk.map((_, i) => `$${i + 2}`).join(", ");
        const res = await this.#db.run(
          `DELETE FROM ${tbl} WHERE "user" = $1 AND id IN (${placeholders})`,
          [user, ...chunk],
        );
        dropped += res.changes;
      }
      return { dropped };
    } finally {
      this.#inFlight--;
    }
  }

  /** Searches the user's indexed texts in `index` matching every word in `query` (prefix mode optional), best first. */
  async search(
    index: IndexName,
    user: string,
    query: string,
    options: { scope?: string | null; limit: number; prefix?: boolean; signal?: AbortSignal },
  ): Promise<IndexHit[]> {
    this.#checkOpen();
    if (options.signal?.aborted) throw options.signal.reason;
    const tsq = tsQueryOf(query, options.prefix === true);
    if (tsq === null || options.limit <= 0) return [];
    const tbl = indexTable(index);
    const scope = options.scope ?? null;
    const rows = scope === null
      ? await this.#db.all<{ id: string; revision: string; scope: string; rank: number }>(
          `SELECT id, revision, scope, -ts_rank_cd(tokens, to_tsquery('simple', $2))::double precision AS rank
           FROM ${tbl}
           WHERE "user" = $1 AND tokens @@ to_tsquery('simple', $2)
           ORDER BY rank ASC, id ASC
           LIMIT $3`,
          [user, tsq, options.limit],
        )
      : await this.#db.all<{ id: string; revision: string; scope: string; rank: number }>(
          `SELECT id, revision, scope, -ts_rank_cd(tokens, to_tsquery('simple', $2))::double precision AS rank
           FROM ${tbl}
           WHERE "user" = $1 AND scope = $3 AND tokens @@ to_tsquery('simple', $2)
           ORDER BY rank ASC, id ASC
           LIMIT $4`,
          [user, tsq, scope, options.limit],
        );
    return rows.map((r) => ({ id: r.id, revision: r.revision, scope: r.scope, rank: Number(r.rank) }));
  }

  /** The id and revision of each of the user's texts indexed in `index` within `scope`. */
  async held(index: IndexName, user: string, scope: string): Promise<{ id: string; revision: string }[]> {
    this.#checkOpen();
    const tbl = indexTable(index);
    return await this.#db.all<{ id: string; revision: string }>(
      `SELECT id, revision FROM ${tbl} WHERE "user" = $1 AND scope = $2`,
      [user, scope],
    );
  }

  /** Creates an area's auxiliary table; recreates it empty if its column signature changed. */
  async table(def: TableDef): Promise<{ made: boolean }> {
    this.#checkOpen();
    const tbl = auxTable(def.name);
    const cols = columnsOf(def);
    const signature = JSON.stringify(cols);
    const existing = await this.#db.get<{ signature: string }>(
      "SELECT signature FROM rpe_idx_meta WHERE name = $1",
      [tbl],
    );
    const existsRow = await this.#db.get<{ ok: number }>(
      "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1",
      [tbl],
    );
    if (existsRow && existing?.signature === signature) return { made: false };
    const colDdl = cols.map(([c, k]) => `, ${quotePgIdent(c)} ${pgTypeOf(k)}`).join("");
    await this.#db.tx(async (tx) => {
      if (existsRow) await tx.exec(`DROP TABLE IF EXISTS ${tbl}`);
      await tx.exec(
        `CREATE TABLE ${tbl} ("user" TEXT NOT NULL, id TEXT NOT NULL, revision TEXT NOT NULL, scope TEXT NOT NULL${colDdl}, PRIMARY KEY ("user", id));
         CREATE INDEX ${tbl}_scope ON ${tbl} ("user", scope);`,
      );
      await tx.run(
        "INSERT INTO rpe_idx_meta (name, signature) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET signature = EXCLUDED.signature",
        [tbl, signature],
      );
    });
    return { made: true };
  }

  /** Upserts rows of the user's in an area's auxiliary table. */
  async putRows(def: TableDef, user: string, rows: readonly TableRow[]): Promise<{ written: number }> {
    this.#checkOpen();
    if (rows.length === 0) return { written: 0 };
    const tbl = auxTable(def.name);
    const cols = columnsOf(def);
    const colNames = cols.map(([c]) => quotePgIdent(c));
    const allCols = ['"user"', "id", "revision", "scope", ...colNames];
    const placeholders = allCols.map((_, i) => `$${i + 1}`).join(", ");
    const updates = ["revision = EXCLUDED.revision", "scope = EXCLUDED.scope", ...colNames.map((c) => `${c} = EXCLUDED.${c}`)].join(", ");
    const sql = `INSERT INTO ${tbl} (${allCols.join(", ")}) VALUES (${placeholders}) ON CONFLICT ("user", id) DO UPDATE SET ${updates}`;
    this.#inFlight++;
    try {
      let written = 0;
      for (let at = 0; at < rows.length; at += this.#batch) {
        const chunk = rows.slice(at, at + this.#batch);
        await this.#db.tx(async (tx) => {
          for (const row of chunk) {
            const params: PgParam[] = [user, row.id, row.revision, row.scope];
            for (const [col] of cols) {
              const v = row.values[col];
              params.push(v === undefined ? null : v);
            }
            await tx.run(sql, params);
            written++;
          }
        });
      }
      return { written };
    } finally {
      this.#inFlight--;
    }
  }

  /** Drops rows of the user's from an area's auxiliary table. */
  async dropRows(def: TableDef, user: string, ids: readonly string[]): Promise<{ dropped: number }> {
    this.#checkOpen();
    if (ids.length === 0) return { dropped: 0 };
    const tbl = auxTable(def.name);
    this.#inFlight++;
    try {
      let dropped = 0;
      for (let at = 0; at < ids.length; at += this.#batch) {
        const chunk = ids.slice(at, at + this.#batch);
        const placeholders = chunk.map((_, i) => `$${i + 2}`).join(", ");
        const res = await this.#db.run(
          `DELETE FROM ${tbl} WHERE "user" = $1 AND id IN (${placeholders})`,
          [user, ...chunk],
        );
        dropped += res.changes;
      }
      return { dropped };
    } finally {
      this.#inFlight--;
    }
  }

  /** Reads the user's rows from an area's auxiliary table, optionally filtered by `scope`. */
  async rows(def: TableDef, user: string, scope: string | null = null): Promise<TableRow[]> {
    this.#checkOpen();
    const tbl = auxTable(def.name);
    const cols = columnsOf(def);
    const colList = cols.map(([c]) => `, ${quotePgIdent(c)}`).join("");
    const sql = scope === null
      ? `SELECT id, revision, scope${colList} FROM ${tbl} WHERE "user" = $1`
      : `SELECT id, revision, scope${colList} FROM ${tbl} WHERE "user" = $1 AND scope = $2`;
    const found = await this.#db.all<Record<string, unknown>>(sql, scope === null ? [user] : [user, scope]);
    return found.map((row) => {
      const values: Record<string, ColumnValue> = {};
      for (const [col, kind] of cols) {
        const raw = row[col];
        if (raw === null || raw === undefined) values[col] = null;
        else if (kind === "blob") values[col] = raw instanceof Uint8Array ? new Uint8Array(raw) : null;
        else values[col] = Number(raw);
      }
      return {
        id: String(row.id),
        revision: String(row.revision),
        scope: String(row.scope),
        values,
      };
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#inFlight === 0) return;
    this.#idle ??= Promise.withResolvers<void>();
    await this.#idle.promise;
  }
}
