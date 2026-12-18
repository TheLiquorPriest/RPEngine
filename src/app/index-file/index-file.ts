// The index file (plan §4.2 "No copy", Appendix B; R-14): beside `rpe.db`, readable by its owner alone,
// written by its own worker thread and by nothing else. Its five indexes (chat messages, lore entries,
// facts, beats, memories) hold tokens and ids, never text: a lane feeds each text it searches (`put`, a new
// revision replacing the one before; `drop`), and a search answers ids, revisions and rank, the user's
// alone and within a chat or a book, which the lane then reads from its own store or from Lumiverse.
// Searches run on the app's pool, over connections that read alone, so a search never waits for a write.
//
// The file is rebuilt from its sources: it is not in `rpe backup`, and one found missing at the start is
// made new (`made`), which tells each lane that feeds it to feed it whole again. An area may add a table of
// its own (`table`), made and written by the writer, keyed by user, id and revision, holding no text.

import type { Log } from "rp-harness/contracts";
import { Workers, WorkersClosed } from "../workers/pool";
import type { IndexAt, IndexDoc, IndexHit, IndexName, TableDef, TableRow } from "./thread";

export { INDEXES, type ColumnKind, type ColumnValue, type IndexDoc, type IndexHit, type IndexName, type TableDef, type TableRow } from "./thread";

export interface IndexFileOptions {
  /** The file, beside the database. */
  path: string;
  /** The app's pool, which runs the searches. */
  workers: Workers;
  /** Rows the writer writes in one transaction (`database.indexBatch`). */
  batch: number;
  /** Milliseconds its connections wait for a lock another of them holds on the file (`database.busyMs`). */
  busyMs: number;
  log: Log;
}

export class IndexFile {
  #revision = 0;
  #closing: Promise<void> | null = null;
  readonly #at: IndexAt;
  // The SQLite thread may be blocked in BEGIN IMMEDIATE when the main thread reaches its deadline.
  readonly #expired = new Int32Array(new SharedArrayBuffer(4));
  readonly #writer: Workers;
  readonly #workers: Workers;
  readonly #batch: number;

  private constructor(
    options: IndexFileOptions,
    writer: Workers,
    /** The file was missing at the start and was made new: each lane that feeds it feeds it whole again. */
    readonly made: boolean,
  ) {
    this.#at = { path: options.path, busyMs: options.busyMs, expired: this.#expired };
    this.#writer = writer;
    this.#workers = options.workers;
    this.#batch = options.batch;
  }

  /** Opens the file on its own writer thread, making it where it is missing. The writer's thread ends when it has nothing to do as the app pool's do; the next write opens the file again on the next. */
  static async open(options: IndexFileOptions): Promise<IndexFile> {
    const writer = new Workers({ threads: 1, name: "the index file's writer", log: options.log, idleMs: options.workers.idleMs });
    try {
      const { made } = await writer.run("indexOpen", { path: options.path, busyMs: options.busyMs });
      if (made) options.log.info("the index file was made new; each area feeds it again from its own rows", { file: options.path });
      return new IndexFile(options, writer, made);
    } catch (error) {
      await writer.close();
      throw error;
    }
  }

  /** How many threads its writer runs now: one while it writes or waits for the next write, none once it has ended for want of any. */
  get threads(): number {
    return this.#writer.running;
  }

  get pending(): number {
    return this.#writer.pending;
  }

  expire(): void {
    Atomics.store(this.#expired, 0, 1);
  }

  #checkOpen(): void {
    if (this.#closing !== null || Atomics.load(this.#expired, 0) !== 0) throw new WorkersClosed("RPE is stopping, so the index file is closed.");
  }

  /** Indexes `docs` of the user's in `index`: a text of a new revision replaces the one before; one of the same revision is left as it is. */
  async put(index: IndexName, user: string, docs: readonly IndexDoc[]): Promise<{ written: number }> {
    this.#checkOpen();
    try { return await this.#writer.run("indexPut", { ...this.#at, index, user, docs, batch: this.#batch }); }
    finally { this.#revision++; }
  }

  /** Drops the user's `ids` from `index`. */
  async drop(index: IndexName, user: string, ids: readonly string[]): Promise<{ dropped: number }> {
    this.#checkOpen();
    try { return await this.#writer.run("indexDrop", { ...this.#at, index, user, ids, batch: this.#batch }); }
    finally { this.#revision++; }
  }

  /** The user's texts in `index` that hold every word of `query` (with `prefix`, every word as the start of a word), within `scope` (a chat, a book) when one is named, best first, `limit` at most. */
  async search(index: IndexName, user: string, query: string, options: { scope?: string | null; limit: number; prefix?: boolean; signal?: AbortSignal }): Promise<IndexHit[]> {
    this.#checkOpen();
    const input = { ...this.#at, index, user, query, scope: options.scope ?? null, limit: options.limit, prefix: options.prefix === true };
    const key = JSON.stringify(["indexSearch", this.#revision, input.path, index, user, query, input.scope, input.limit, input.prefix]);
    const read = (signal: AbortSignal) => this.#workers.run("indexSearch", input, [], { signal });
    const signal = options.signal ?? this.#workers.closed;
    const hits = this.#writer.pending ? await read(signal) : await this.#workers.shared(key, signal, read);
    return hits.map(hit => ({ ...hit }));
  }

  /** The id and revision of each of the user's texts in `index` within `scope` (a chat, a book): what a lane that feeds it from its source holds there. */
  async held(index: IndexName, user: string, scope: string): Promise<{ id: string; revision: string }[]> {
    this.#checkOpen();
    return await this.#workers.run("indexHeld", { ...this.#at, index, user, scope });
  }

  /** Makes an area's own table, by its own step; one standing with other columns is made again, empty (`made`), and the area feeds it again. */
  async table(table: TableDef): Promise<{ made: boolean }> {
    this.#checkOpen();
    return await this.#writer.run("indexTable", { ...this.#at, table });
  }

  /** Writes rows of the user's in an area's own table, each replacing the row of its id. */
  async putRows(table: TableDef, user: string, rows: readonly TableRow[]): Promise<{ written: number }> {
    this.#checkOpen();
    return await this.#writer.run("indexPutRows", { ...this.#at, table, user, rows, batch: this.#batch });
  }

  /** Drops rows of the user's from an area's own table. */
  async dropRows(table: TableDef, user: string, ids: readonly string[]): Promise<{ dropped: number }> {
    this.#checkOpen();
    return await this.#writer.run("indexDropRows", { ...this.#at, table, user, ids, batch: this.#batch });
  }

  /** The user's rows of an area's own table, within `scope` when one is named. */
  async rows(table: TableDef, user: string, scope: string | null = null): Promise<TableRow[]> {
    this.#checkOpen();
    return await this.#workers.run("indexRows", { ...this.#at, table, user, scope });
  }

  /** Closes the file and stops its writer, once the writes it was given have landed. */
  close(): Promise<void> {
    return this.#closing ??= this.#close();
  }

  async #close(): Promise<void> {
    try {
      await this.#writer.run("indexClose", { path: this.#at.path });
    } finally {
      await this.#writer.close();
    }
  }
}
