// Native PostgreSQL client wrapper for RPE (plan 4.1.1.3 W2, D168/D170).
// Wraps `porsager/postgres` with OID 20 (BIGINT) -> JS number parsing, deterministic parameter
// binding, nested transaction SAVEPOINTs, and optional per-key transactional advisory locks.

import { AsyncLocalStorage } from "node:async_hooks";
import postgres, { type Sql, type TransactionSql } from "postgres";

export type PgParam = string | number | boolean | Uint8Array | null;
export type PgParams = readonly PgParam[] | Record<string, PgParam>;

export interface PgTxOptions {
  /** Acquires `pg_advisory_xact_lock(hashtext(lockKey))` at transaction start to serialize per-(user, chat) writers. */
  lockKey?: string;
  /** Runs the transaction in `READ ONLY` mode (with `REPEATABLE READ` snapshot isolation when requested). */
  readOnly?: boolean;
  /** Uses `REPEATABLE READ` isolation (useful for multi-query consistent reads). */
  repeatableRead?: boolean;
}

export interface PgQueryable {
  /** Underlying `porsager/postgres` handle for tagged template queries. */
  readonly sql: Sql;
  /** PostgreSQL connection URL for this pool when opened via `openRpePgPool`. */
  readonly connectionUrl?: string;
  /** True when executing inside an open PostgreSQL transaction or savepoint. */
  readonly inTransaction: boolean;
  /** Run a query and return all matching rows. */
  all<Row = Record<string, unknown>>(text: string, params?: PgParams): Promise<Row[]>;
  /** Run a query and return the first row, or null when none matched. */
  get<Row = Record<string, unknown>>(text: string, params?: PgParams): Promise<Row | null>;
  /** Execute a statement and return affected row count. */
  run(text: string, params?: PgParams): Promise<{ changes: number }>;
  /** Execute one or more DDL/SQL statements via PostgreSQL's simple query protocol. */
  exec(text: string): Promise<void>;
  /** Run work in a PostgreSQL transaction (or a nested `SAVEPOINT` when already in a transaction). */
  tx<T>(work: (tx: PgTx) => Promise<T>, options?: PgTxOptions): Promise<T>;
}

const PG_CLOSED_CODES = new Set(["CONNECTION_ENDED", "CONNECTION_CLOSED", "CONNECTION_DESTROYED", "57P01", "57P02", "57P03"]);

/** True when `error` came from a closed or terminating PostgreSQL connection/pool. */
export function isPgClosedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  if (PG_CLOSED_CODES.has(code)) return true;
  return /CONNECTION_ENDED|CONNECTION_CLOSED|connection closed|terminating connection|database system is shutting down/i.test(error.message);
}

const poolConnectionUrls = new WeakMap<object, string>();

/**
 * Opens an RPE PostgreSQL connection pool with OID 20 (`int8` / `BIGINT`) parsed as JS `number`
 * so epoch-ms timestamps, row counts, and bigserial ids match RPE's TypeScript types directly.
 */
export function openRpePgPool(connectionUrl: string, options: { max?: number; idleTimeout?: number; connectTimeout?: number } = {}): Sql {
  const url = new URL(connectionUrl);
  const hostParam = url.searchParams.get("host");
  const isUnixSocket = Boolean(hostParam && hostParam.startsWith("/"));
  const port = url.port ? Number(url.port) : 5432;
  const database = url.pathname.replace(/^\//, "") || "rpe";
  const username = decodeURIComponent(url.username || "rph");
  const password = decodeURIComponent(url.password || "");
  const shared = {
    max: options.max ?? 16,
    idle_timeout: options.idleTimeout ?? 20,
    connect_timeout: options.connectTimeout ?? 15,
    onnotice: () => {},
    types: {
      bigint: {
        to: 20,
        from: [20],
        serialize: (value: number | bigint) => String(value),
        parse: (value: string) => Number(value),
      },
    },
  };
  const pool = isUnixSocket
    ? postgres({
        host: hostParam!,
        port,
        database,
        username,
        ...(password ? { password } : {}),
        ...shared,
      })
    : postgres(connectionUrl, shared);
  poolConnectionUrls.set(pool, connectionUrl);
  return pool;
}

interface CompiledNamed {
  sql: string;
  order: string[];
}

const MAX_CACHE = 4096;
const positionalCache = new Map<string, string>();
const namedCache = new Map<string, CompiledNamed>();

function remember<K, V>(cache: Map<K, V>, key: K, value: V): V {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
}

/**
 * Scans SQL outside single-quoted literals, double-quoted identifiers, dollar-quoted strings,
 * and `--` / `/*` comments, rewriting positional `?` / `?N` or named `$name` / `:name` bindings
 * into PostgreSQL `$1..$N` placeholders.
 */
function scanSql(
  text: string,
  onPlaceholder: (kind: "q" | "qnum" | "named", token: string) => string,
): string {
  let out = "";
  let i = 0;
  const len = text.length;
  while (i < len) {
    const ch = text[i]!;
    // Line comment: -- ... \n
    if (ch === "-" && text[i + 1] === "-") {
      const end = text.indexOf("\n", i + 2);
      if (end === -1) { out += text.slice(i); break; }
      out += text.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    // Block comment: /* ... */
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) { out += text.slice(i); break; }
      out += text.slice(i, end + 2);
      i = end + 2;
      continue;
    }
    // Single-quoted string literal ('...''...')
    if (ch === "'") {
      let j = i + 1;
      while (j < len) {
        if (text[j] === "'") {
          if (text[j + 1] === "'") { j += 2; continue; }
          j++;
          break;
        }
        j++;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    // Double-quoted identifier ("...""...")
    if (ch === '"') {
      let j = i + 1;
      while (j < len) {
        if (text[j] === '"') {
          if (text[j + 1] === '"') { j += 2; continue; }
          j++;
          break;
        }
        j++;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    // Dollar-quoted string ($tag$...$tag$ or $$...$$)
    if (ch === "$") {
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = text.indexOf(tag, i + tag.length);
        if (end === -1) { out += text.slice(i); break; }
        out += text.slice(i, end + tag.length);
        i = end + tag.length;
        continue;
      }
      // Named placeholder: $name (non-numeric identifier after $, not followed by $)
      const nameMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(text.slice(i));
      if (nameMatch) {
        out += onPlaceholder("named", nameMatch[1]!);
        i += nameMatch[0].length;
        continue;
      }
    }
    // Positional placeholder: ? or ?N
    if (ch === "?") {
      const numMatch = /^\?([1-9][0-9]*)/.exec(text.slice(i));
      if (numMatch) {
        out += onPlaceholder("qnum", numMatch[1]!);
        i += numMatch[0].length;
      } else {
        out += onPlaceholder("q", "?");
        i++;
      }
      continue;
    }
    // Named placeholder :name (avoiding PostgreSQL ::type casts!)
    if (ch === ":" && text[i + 1] !== ":" && text[i - 1] !== ":") {
      const nameMatch = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(text.slice(i));
      if (nameMatch) {
        out += onPlaceholder("named", nameMatch[1]!);
        i += nameMatch[0].length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

export function bindSqlParams(text: string, params?: PgParams): { sql: string; values: PgParam[] } {
  if (params === undefined) return { sql: text, values: [] };
  if (Array.isArray(params)) {
    let translated = positionalCache.get(text);
    if (translated === undefined) {
      let next = 0;
      translated = scanSql(text, (kind, token) => {
        if (kind === "q") return `$${++next}`;
        if (kind === "qnum") return `$${token}`;
        return `$${token}`;
      });
      remember(positionalCache, text, translated);
    }
    return { sql: translated, values: params.slice() };
  }
  const named = params as Record<string, PgParam>;
  let compiled = namedCache.get(text);
  if (compiled === undefined) {
    const slot = new Map<string, number>();
    const order: string[] = [];
    const sql = scanSql(text, (kind, token) => {
      if (kind !== "named") return kind === "qnum" ? `?${token}` : "?";
      let index = slot.get(token);
      if (index === undefined) {
        order.push(token);
        index = order.length;
        slot.set(token, index);
      }
      return `$${index}`;
    });
    compiled = remember(namedCache, text, { sql, order });
  }
  const values = compiled.order.map((name) => {
    const value = name in named ? named[name] : (`$${name}` in named ? named[`$${name}`] : undefined);
    if (value === undefined) throw new Error(`Missing SQL parameter "${name}".`);
    return value;
  });
  return { sql: compiled.sql, values };
}

function txMode(options?: PgTxOptions): string | undefined {
  if (!options?.readOnly && !options?.repeatableRead) return undefined;
  const parts: string[] = [];
  if (options.repeatableRead) parts.push("ISOLATION LEVEL REPEATABLE READ");
  if (options.readOnly) parts.push("READ ONLY");
  return parts.join(" ");
}

/** Active PostgreSQL transaction (or savepoint) handle. */
export class PgTx implements PgQueryable {
  readonly inTransaction = true;

  constructor(private readonly handle: TransactionSql) {}

  get sql(): Sql {
    return this.handle as unknown as Sql;
  }

  async all<Row = Record<string, unknown>>(text: string, params?: PgParams): Promise<Row[]> {
    const bound = bindSqlParams(text, params);
    const rows = await this.sql.unsafe(bound.sql, bound.values as never[]);
    return Array.from(rows) as unknown as Row[];
  }

  async get<Row = Record<string, unknown>>(text: string, params?: PgParams): Promise<Row | null> {
    const bound = bindSqlParams(text, params);
    const rows = await this.sql.unsafe(bound.sql, bound.values as never[]);
    return (rows[0] as unknown as Row | undefined) ?? null;
  }

  async run(text: string, params?: PgParams): Promise<{ changes: number }> {
    const bound = bindSqlParams(text, params);
    const rows = await this.sql.unsafe(bound.sql, bound.values as never[]);
    return { changes: rows.count ?? 0 };
  }

  async exec(text: string): Promise<void> {
    await this.sql.unsafe(text).simple();
  }

  async tx<T>(work: (tx: PgTx) => Promise<T>, options?: PgTxOptions): Promise<T> {
    return (await this.handle.savepoint(async (sp) => {
      const nested = new PgTx(sp);
      if (options?.lockKey) {
        await nested.get("SELECT pg_advisory_xact_lock(hashtext($1))", [options.lockKey]);
      }
      return await work(nested);
    })) as T;
  }
}

/** Top-level RPE PostgreSQL database wrapper over a pooled `porsager/postgres` connection. */
export class PgDb implements PgQueryable {
  private readonly activeTx = new AsyncLocalStorage<{ tx: PgTx; done: boolean }>();
  #closed = false;

  constructor(
    readonly sql: Sql,
    private readonly ownsPool = false,
  ) {}

  get inTransaction(): boolean {
    const frame = this.activeTx.getStore();
    return frame !== undefined && !frame.done;
  }

  /** Runs `work` outside any active transaction context bound via `PgDb.tx`. */
  exitTx<T>(work: () => T): T {
    return this.activeTx.exit(work);
  }

  get connectionUrl(): string | undefined {
    return poolConnectionUrls.get(this.sql);
  }

  get closed(): boolean {
    return this.#closed;
  }

  private currentTx(): PgTx | undefined {
    const frame = this.activeTx.getStore();
    return frame && !frame.done ? frame.tx : undefined;
  }

  async all<Row = Record<string, unknown>>(text: string, params?: PgParams): Promise<Row[]> {
    const tx = this.currentTx();
    if (tx) return await tx.all<Row>(text, params);
    const bound = bindSqlParams(text, params);
    const rows = await this.sql.unsafe(bound.sql, bound.values as never[]);
    return Array.from(rows) as unknown as Row[];
  }

  async get<Row = Record<string, unknown>>(text: string, params?: PgParams): Promise<Row | null> {
    const tx = this.currentTx();
    if (tx) return await tx.get<Row>(text, params);
    const bound = bindSqlParams(text, params);
    const rows = await this.sql.unsafe(bound.sql, bound.values as never[]);
    return (rows[0] as unknown as Row | undefined) ?? null;
  }

  async run(text: string, params?: PgParams): Promise<{ changes: number }> {
    const tx = this.currentTx();
    if (tx) return await tx.run(text, params);
    const bound = bindSqlParams(text, params);
    const rows = await this.sql.unsafe(bound.sql, bound.values as never[]);
    return { changes: rows.count ?? 0 };
  }

  async exec(text: string): Promise<void> {
    const tx = this.currentTx();
    if (tx) {
      await tx.exec(text);
      return;
    }
    await this.sql.unsafe(text).simple();
  }

  async tx<T>(work: (tx: PgTx) => Promise<T>, options?: PgTxOptions): Promise<T> {
    const existing = this.currentTx();
    if (existing) {
      return await existing.tx(async (sp) => {
        const frame = { tx: sp, done: false };
        try {
          return await this.activeTx.run(frame, () => work(sp));
        } finally {
          frame.done = true;
        }
      }, options);
    }
    const mode = txMode(options);
    const body = async (txSql: TransactionSql) => {
      const tx = new PgTx(txSql);
      if (options?.lockKey) {
        await tx.get("SELECT pg_advisory_xact_lock(hashtext($1))", [options.lockKey]);
      }
      const frame = { tx, done: false };
      try {
        return await this.activeTx.run(frame, () => work(tx));
      } finally {
        frame.done = true;
      }
    };
    if (mode) {
      return (await this.sql.begin(mode, body)) as T;
    }
    return (await this.sql.begin(body)) as T;
  }

  /** Lists existing base tables in the public schema. */
  async tableNames(): Promise<Set<string>> {
    const rows = await this.all<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
    );
    return new Set(rows.map((r) => r.table_name));
  }

  /** Lists column names of a table in the public schema; empty set when missing. */
  async columnNames(table: string): Promise<Set<string>> {
    const rows = await this.all<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [table],
    );
    return new Set(rows.map((r) => r.column_name));
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.ownsPool) {
      await this.sql.end({ timeout: 5 });
    }
  }
}
