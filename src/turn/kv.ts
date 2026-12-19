// RPH's small durable state (`StorePort` in `rp-harness/contract`; plan Appendix B, `kv`): JSON values
// by key, each read and written whole, in RPE's database, each one a user's: every call names the user
// in its scope, and one user's values are never read, listed or changed for another. Reads go straight
// to the database; every change goes through the application's write queue, so changes to one user's
// key run one at a time, each seeing the last one's result, and counts kept by agents running at once
// add up. Its typed part, RPH's job records, is RPE's one record of each job (the `job` table, the store area's, which also holds
// the turn that started the job and when the store recorded its end): RPH's record is its `value`, kept nowhere else.

import type { PgDb, PgTx } from "../app";
import { expiryFilter } from "../app/retained";
import type { JsonValue, UserScope } from "rp-harness/contracts";
import type { JobPage, JobQuery, JobRecords, JobView, StorePort } from "../app/host-contracts";

/** How RPE's database takes a write: the application's write queue. */
export interface Writes {
  run<T>(write: (tx: PgTx) => Promise<T> | T, label?: string, signal?: AbortSignal, lockKey?: string): Promise<T>;
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;

function checked(key: string): string {
  const segments = key.split("/");
  if (!segments.every((s) => SEGMENT.test(s) && s !== "." && s !== "..")) throw new Error(`A store key is segments of letters, digits, ".", "_" and "-" joined by "/": ${JSON.stringify(key)}.`);
  return key;
}

/** The user this RPE serves, read when asked: none yet (null or empty) refuses the call, as the file port does. */
export function servedUser(owner: () => string | null): string {
  const user = owner();
  if (user === null || user === "") throw new Error("This RPE belongs to no Lumiverse user yet: set lumiverse.user in its config.json.");
  return user;
}

/** The user a call's scope names: a scope that names none keeps and gives nothing (READINGS R-179: no row is written without a user). */
function userOf(scope: UserScope): string {
  if (scope.user === "") throw new Error("A store call's scope names no user, so nothing is kept or read for it.");
  return scope.user;
}

/** The users RPH's state holds values or job records of, each once: whose jobs a restart may have cut off. */
export async function storeUsers(db: PgDb): Promise<string[]> {
  return (await db.all<{ user: string }>('SELECT "user" FROM kv UNION SELECT "user" FROM job ORDER BY "user"'))
    .map((r) => r.user);
}

/** Where a job's record stands in a page's order, the latest started first: what a page's `next` names, its last record's. */
export function placeOf(job: Pick<JobView, "started" | "id">): string {
  return `${job.started}~${job.id}`;
}

/** The place a page's `next` names, read back. */
export function placeIn(cursor: string): { started: number; id: string } {
  const at = cursor.indexOf("~");
  const started = at < 0 ? Number.NaN : Number(cursor.slice(0, at));
  if (Number.isNaN(started)) throw new Error(`${JSON.stringify(cursor)} is not where a page of jobs begins: a cursor is the next of the page before.`);
  return { started, id: cursor.slice(at + 1) };
}

/**
 * The store's typed part for RPH's job records (Appendix B, the `job` table): each record whole, under its user and id, with its
 * start, chat, turn and state beside it so a page is chosen and ordered in the database and only that page is read. A row the store
 * made for a job's end alone (an old job RPE held no record of) is no record.
 */
type Commit = (tx: PgTx, job: JobView, fresh: boolean) => Promise<void> | void;
function jobRecords(db: PgDb, writes: Writes, commit?: Commit): JobRecords {
  return {
    async get(scope, id) {
      const row = await db.get<{ value: string }>('SELECT value FROM job WHERE "user" = $1 AND id = $2 AND value IS NOT NULL', [userOf(scope), id]);
      return row === null ? undefined : (JSON.parse(row.value) as JobView);
    },
    async set(scope, job) {
      const user = userOf(scope);
      // A job of no chat (C-23) is kept under the chat "", which no chat's list names.
      // The store's record of the job's end (`ended`) is the store's alone, never written here.
      const row = [user, job.id, job.started, job.scope.chat ?? "", job.scope.turn ?? null, job.state, JSON.stringify(job)];
      await writes.run(
        async (into) => {
          const fresh = !!commit && !(await into.get('SELECT 1 FROM job WHERE "user" = $1 AND id = $2', [user, job.id]));
          await into.run(
            'INSERT INTO job ("user", id, started, chat, turn, state, value) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT ("user", id) DO UPDATE SET started = EXCLUDED.started, chat = EXCLUDED.chat, turn = EXCLUDED.turn, state = EXCLUDED.state, value = EXCLUDED.value',
            row,
          );
          await commit?.(into, job, fresh);
        },
        "keeping a job's record", undefined, `jobs:${user}`,
      );
    },
    async list(scope, query: JobQuery): Promise<JobPage> {
      // A scope that names no user holds nothing: there is nothing to list.
      if (scope.user === "" || query.states?.length === 0) return { jobs: [] };
      const where = ['"user" = $1', "value IS NOT NULL"];
      const args: (string | number)[] = [scope.user];
      if (query.chat !== undefined) {
        args.push(query.chat);
        where.push(`chat = $${args.length}`);
      }
      if (query.states !== undefined) {
        const placeholders = query.states.map((s) => {
          args.push(s);
          return `$${args.length}`;
        });
        where.push(`state IN (${placeholders.join(", ")})`);
      }
      if (query.cursor !== undefined) {
        const from = placeIn(query.cursor);
        args.push(from.started, from.id);
        const sIdx = args.length - 1;
        const iIdx = args.length;
        where.push(`(started < $${sIdx} OR (started = $${sIdx} AND id < $${iIdx}))`);
      }
      let limitClause = "";
      if (query.limit !== undefined) {
        args.push(query.limit + 1);
        limitClause = ` LIMIT $${args.length}`;
      }
      // A carried job's record keeps the earlier build's whole transcript beside its report (`carryJob`), outside RPH's view of a job and
      // read by no list: it is left in the database, so a page of jobs never parses it.
      const jobs = (await db.all<{ value: string }>(
        `SELECT ((value::jsonb) - 'transcript')::text AS value FROM job WHERE ${where.join(" AND ")} ORDER BY started DESC, id DESC${limitClause}`,
        args,
      )).map((r) => JSON.parse(r.value) as JobView);
      if (query.limit === undefined || jobs.length <= query.limit) return { jobs };
      const page = jobs.slice(0, query.limit);
      return { jobs: page, next: placeOf(page[page.length - 1] as JobView) };
    },
    // A job that recorded changes keeps its record past the setting's days: they are listed with it until he undoes them, and its end
    // places them (plan §10.9).
    async prune(scope, before) {
      const user = userOf(scope);
      return await writes.run(
        async (into) => (await into.run(
          'DELETE FROM job WHERE "user" = $1 AND started < $2 AND NOT EXISTS (SELECT 1 FROM change c WHERE c."user" = job."user" AND c.job = job.id)'
            + await expiryFilter(into, user, "job"),
          [user, before],
        )).changes,
        "removing old job records",
      );
    },
    async delete(scope, id) {
      const user = userOf(scope);
      await writes.run(async (into) => {
        const removed = await into.run('DELETE FROM job WHERE "user" = $1 AND id = $2' + await expiryFilter(into, user, "job"), [user, id]);
        if (!removed.changes && await into.get('SELECT 1 FROM job WHERE "user" = $1 AND id = $2', [user, id])) throw new Error("unresolved");
      }, "removing a forgotten job's record");
    },
  };
}

/** The store port: each call kept under the user its scope names, never under the one this RPE serves by itself. */
export function kvStore(db: PgDb, writes: Writes, commit?: Commit): StorePort {
  const read = async (from: PgDb | PgTx, user: string, key: string): Promise<JsonValue | undefined> => {
    const row = await from.get<{ value: string }>('SELECT value FROM kv WHERE "user" = $1 AND key = $2', [user, key]);
    return row === null ? undefined : (JSON.parse(row.value) as JsonValue);
  };
  const put = async (into: PgTx, user: string, key: string, value: JsonValue | undefined): Promise<void> => {
    if (value === undefined) await into.run('DELETE FROM kv WHERE "user" = $1 AND key = $2', [user, key]);
    else await into.run('INSERT INTO kv ("user", key, value) VALUES ($1, $2, $3) ON CONFLICT ("user", key) DO UPDATE SET value = EXCLUDED.value', [user, key, JSON.stringify(value)]);
  };
  return {
    async get(scope, key) {
      return await read(db, userOf(scope), checked(key));
    },
    async set(scope, key, value) {
      const user = userOf(scope);
      checked(key);
      await writes.run(async (into) => await put(into, user, key, value), "keeping the harness's state");
    },
    async update(scope, key, change) {
      const user = userOf(scope);
      checked(key);
      return await writes.run(async (into) => {
        const next = change(await read(into, user, key));
        await put(into, user, key, next);
        return next;
      }, "changing the harness's state");
    },
    async delete(scope, key) {
      const user = userOf(scope);
      checked(key);
      await writes.run(async (into) => await put(into, user, key, undefined), "removing the harness's state");
    },
    async list(scope, prefix, page) {
      // A scope that names no user holds nothing: there is nothing to list.
      if (scope.user === "") return [];
      if (page) return (await db.all<{ key: string }>(
        'SELECT key FROM kv WHERE "user" = $1 AND key >= $2 AND key < $3 AND key > $4 ORDER BY key LIMIT $5',
        [scope.user, prefix, prefix + "\uffff", page.after ?? "", page.limit],
      )).map(row => row.key);
      return (await db.all<{ key: string }>(
        'SELECT key FROM kv WHERE "user" = $1 AND starts_with(key, $2)',
        [scope.user, prefix],
      )).map((r) => r.key);
    },
    jobs: jobRecords(db, writes, commit),
  };
}
