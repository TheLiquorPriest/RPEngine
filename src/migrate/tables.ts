// The migration's own tables (STANDALONE-PLAN Appendix B, "Migration"), kept under the app's
// migration area `migrate`: each real run with its report, each row of the plan's table per run,
// each chat the migration imported with what came of it, and each imported turn's record as today's
// build kept it, beside the turn and read-only; and RPE's copy of the user's worlds, every file byte
// for byte (plan §4.5: world definitions are kept as they are, by revision, in the database). Every
// table carries the user. Canonical PostgreSQL DDL lives in `src/store/postgres/ddl-world.ts`.

import type { PgQueryable } from "../app";
import type { Migration } from "../app/migrations";
import type { ChatCarried } from "./briefing";
import type { MigrationReport } from "./report";

/**
 * Versioned migration metadata for the `migrate` area.
 * Canonical PostgreSQL tables (`migration_run`, `migration_item`, `migration_chat`,
 * `imported_record`, `world_file`, `migration_person`, `migration_file`, `migration_put`,
 * `migration_swap`, `migration_no_going_back`, `migration_answer`) are created idempotently
 * by `ensureRpePostgresSchema`.
 */
export const MIGRATE_TABLES: readonly Migration[] = [
  { version: 1, name: "runs, rows, imported chats and records" },
  { version: 2, name: "worlds, byte for byte" },
  { version: 3, name: "what a run keeps in the backup only" },
  { version: 4, name: "what a run carried of each chat" },
  { version: 5, name: "which character each of the previous build's people became" },
  { version: 6, name: "the files a run wrote into the file tree" },
  { version: 7, name: "what a run put into RPE's own documents" },
  { version: 8, name: "the switch's record and your word on going back" },
  { version: 9, name: "your answers to the questions the previous build left" },
];

/** Whether PostgreSQL holds the named table in the `public` schema. */
export async function hasPgTable(db: PgQueryable, name: string): Promise<boolean> {
  const row = await db.get<{ ok: number }>(
    "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1",
    [name],
  );
  return row !== null;
}

/** Whether the database holds the migration's tables yet. */
async function hasTables(db: PgQueryable): Promise<boolean> {
  return await hasPgTable(db, "migration_run");
}

/** Keeps what a run carried of a chat it imported, beside what it did with the chat. */
export async function keepCarried(db: PgQueryable, user: string, chat: string, carried: ChatCarried): Promise<void> {
  await db.run(
    'UPDATE migration_chat SET carried = $1 WHERE "user" = $2 AND chat = $3',
    [JSON.stringify(carried), user, chat],
  );
}

/** The character one of today's people became in a chat (the one it was made in); null where no run made one. */
export async function personOf(db: PgQueryable, user: string, chat: string, entity: string): Promise<string | null> {
  const row = await db.get<{ character: string }>(
    'SELECT "character" FROM migration_person WHERE "user" = $1 AND chat = $2 AND entity = $3',
    [user, chat, entity],
  );
  return row?.character ?? null;
}

/** Whether a run made `character` of one of today's people. */
export async function isPerson(db: PgQueryable, user: string, character: string): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    'SELECT count(*)::bigint AS n FROM migration_person WHERE "user" = $1 AND "character" = $2',
    [user, character],
  );
  return (row?.n ?? 0) !== 0;
}

/** Notes the character one of today's people became in a chat, inside the caller's write. */
export async function keepPerson(db: PgQueryable, user: string, chat: string, entity: string, character: string): Promise<void> {
  await db.run(
    'INSERT INTO migration_person ("user", chat, entity, "character") VALUES ($1, $2, $3, $4) ON CONFLICT ("user", chat, entity) DO UPDATE SET "character" = EXCLUDED."character"',
    [user, chat, entity, character],
  );
}

/** Today's people of a chat and the characters they became there, as runs made them. */
export async function peopleOf(db: PgQueryable, user: string, chat: string): Promise<{ entity: string; character: string }[]> {
  return await db.all<{ entity: string; character: string }>(
    'SELECT entity, "character" FROM migration_person WHERE "user" = $1 AND chat = $2 ORDER BY entity',
    [user, chat],
  );
}

/** A file a run wrote into the file tree, below its folder: the chat whose notes it is ("" at the user's level), the folder it was written under and its path there, and the SHA-256 of what was written. */
export interface WrittenFile {
  chat: string;
  base: string;
  path: string;
  sha256: string;
}

/** The files the user's earlier runs wrote into the file tree, as the last run left the list. */
export async function writtenFiles(db: PgQueryable, user: string): Promise<WrittenFile[]> {
  return await db.all<WrittenFile>(
    'SELECT chat, base, path, sha256 FROM migration_file WHERE "user" = $1 ORDER BY base, path',
    [user],
  );
}

/** Keeps the list of files in the file tree that are the migration's, in place of the last. */
export async function keepWritten(db: PgQueryable, user: string, files: readonly WrittenFile[]): Promise<void> {
  await db.tx(async (tx) => {
    await tx.run('DELETE FROM migration_file WHERE "user" = $1', [user]);
    for (const f of files) {
      await tx.run(
        'INSERT INTO migration_file ("user", chat, base, path, sha256) VALUES ($1, $2, $3, $4, $5) ON CONFLICT ("user", base, path) DO UPDATE SET chat = EXCLUDED.chat, sha256 = EXCLUDED.sha256',
        [user, f.chat, f.base, f.path, f.sha256],
      );
    }
  });
}

/**
 * What the user's earlier runs put into RPE's own documents, each as the last of them put it there:
 * by what it is (`connection <id>`, `default`, `setting <key>`), the fingerprint (`hashJson`) of
 * the value put.
 */
export async function putPrints(db: PgQueryable, user: string): Promise<Map<string, string>> {
  const rows = await db.all<{ what: string; print: string }>(
    'SELECT what, print FROM migration_put WHERE "user" = $1',
    [user],
  );
  return new Map(rows.map((r) => [r.what, r.print]));
}

/** What a later run did about a thing today's side reset, removed or rotated since an earlier run: followed where RPE's copy is still what a run put there, else left as RPE has it. */
export interface Followed {
  /** What it is, where it is in RPE. */
  what: string;
  /** What changed on today's side. */
  change: string;
  /** True where RPE's copy was changed to follow; false where RPE's copy is not what a run put there, and stands. */
  followed: boolean;
}

/** Keeps what a run put into RPE's own documents, over what an earlier run put of the same; `drop` are the prints of what the run followed out of RPE, which no run keeps any more. */
export async function keepPutPrints(db: PgQueryable, user: string, prints: ReadonlyMap<string, string>, drop: Iterable<string> = []): Promise<void> {
  await db.tx(async (tx) => {
    for (const [what, print] of prints) {
      await tx.run(
        'INSERT INTO migration_put ("user", what, print) VALUES ($1, $2, $3) ON CONFLICT ("user", what) DO UPDATE SET print = EXCLUDED.print',
        [user, what, print],
      );
    }
    for (const what of drop) {
      await tx.run('DELETE FROM migration_put WHERE "user" = $1 AND what = $2', [user, what]);
    }
  });
}

/** What the last run that imported a chat did with it, and what it carried of it. */
export interface ChatRecord {
  run: string;
  outcome: string;
  marked: boolean;
  carried: ChatCarried;
}

/** What the last run that imported a chat did with it and carried of it; null when no run imported it, or this database holds no such record (no run here, or only runs by a build that kept none). */
export async function chatRecord(db: PgQueryable, user: string, chat: string): Promise<ChatRecord | null> {
  if (!(await hasTables(db))) return null;
  const col = await db.get<{ ok: number }>(
    "SELECT 1 AS ok FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'migration_chat' AND column_name = 'carried'",
  );
  if (col === null) return null;
  const row = await db.get<{ run: string; outcome: string; marked: number; carried: string | null }>(
    'SELECT run, outcome, marked, carried FROM migration_chat WHERE "user" = $1 AND chat = $2',
    [user, chat],
  );
  return row === null || row.carried === null
    ? null
    : { run: row.run, outcome: row.outcome, marked: row.marked === 1, carried: JSON.parse(row.carried) as ChatCarried };
}

/** The report of the user's last real run, or null when there was none. */
export async function lastReport(db: PgQueryable, user: string): Promise<MigrationReport | null> {
  if (!(await hasTables(db))) return null;
  const row = await db.get<{ report: string }>(
    'SELECT report FROM migration_run WHERE "user" = $1 ORDER BY at DESC, id DESC LIMIT 1',
    [user],
  );
  return row === null ? null : (JSON.parse(row.report) as MigrationReport);
}

/** The users whose data earlier real runs carried into this database: one RPE serves one Lumiverse user. */
export async function runUsers(db: PgQueryable): Promise<string[]> {
  if (!(await hasTables(db))) return [];
  const rows = await db.all<{ user: string }>('SELECT DISTINCT "user" FROM migration_run ORDER BY "user"');
  return rows.map((r) => r.user);
}

/** The chats an earlier run imported for the user, with the chat each shares turns with. */
export async function importedChats(db: PgQueryable, user: string): Promise<{ chat: string; source: string | null }[]> {
  if (!(await hasTables(db))) return [];
  return await db.all<{ chat: string; source: string | null }>(
    'SELECT chat, source FROM migration_chat WHERE "user" = $1 ORDER BY chat',
    [user],
  );
}

/** His answers to the questions today's build left chats paused on, oldest first; none where the database holds no such table (no run here). */
export async function answersOf(db: PgQueryable, user: string): Promise<{ chat: string; message: string; choice: "keep" | "discard"; at: number }[]> {
  if (!(await hasPgTable(db, "migration_answer"))) return [];
  const rows = await db.all<{ chat: string; message: string; choice: string; at: number }>(
    'SELECT chat, message, choice, at FROM migration_answer WHERE "user" = $1 ORDER BY at, chat, message',
    [user],
  );
  return rows.map((r) => ({ ...r, choice: r.choice === "discard" ? "discard" : "keep" }));
}

/** Keeps his answer to the question a chat was paused on: the first is the only one, and a second to the same question is refused by the table itself. Inside the caller's write. */
export async function keepAnswer(db: PgQueryable, user: string, answer: { chat: string; message: string; choice: "keep" | "discard"; at: number }): Promise<void> {
  await db.run(
    'INSERT INTO migration_answer ("user", chat, message, choice, at) VALUES ($1, $2, $3, $4, $5)',
    [user, answer.chat, answer.message, answer.choice, answer.at],
  );
}

/** The turns a run imported for a chat, each with the message and swipe it is tied to, from the records kept beside them. */
export async function importedTurns(db: PgQueryable, user: string, chat: string): Promise<{ turn: string; message: string; swipe: number }[]> {
  return await db.all<{ turn: string; message: string; swipe: number }>(
    'SELECT turn, message, swipe FROM imported_record WHERE "user" = $1 AND chat = $2',
    [user, chat],
  );
}

/** Keeps a run's report, with its rows and where each now lands. */
export async function keepRun(db: PgQueryable, user: string, id: string, report: MigrationReport, landed: (row: string) => string): Promise<void> {
  await db.tx(async (tx) => {
    await tx.run(
      'INSERT INTO migration_run ("user", id, at, report) VALUES ($1, $2, $3, $4)',
      [user, id, report.at, JSON.stringify(report)],
    );
    for (const r of report.rows) {
      await tx.run(
        'INSERT INTO migration_item ("user", run, store, found, carried, attached, archived, backup, bytes, checksum, landed) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
        [user, id, r.row, r.count.found, r.count.carried, r.count.attached, r.count.archived, r.count.backup, r.bytes, r.digest, landed(r.row)],
      );
    }
  });
}

/** Notes what a run did with a chat. */
export async function keepChat(db: PgQueryable, user: string, chat: string, run: string, source: string | null, outcome: string, marked: boolean): Promise<void> {
  await db.run(
    'INSERT INTO migration_chat ("user", chat, run, source, outcome, marked) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("user", chat) DO UPDATE SET run = EXCLUDED.run, source = EXCLUDED.source, outcome = EXCLUDED.outcome, marked = EXCLUDED.marked',
    [user, chat, run, source, outcome, marked ? 1 : 0],
  );
}

/**
 * Forgets the chats a run removed from the store, and the records kept beside their turns: the migration's own, and what a run put in the
 * turn lane's tables for their turns (each carried turn's run record, his requests, chips and jobs), whose turns the store no longer holds.
 * The lane's tables are there only where the run was given the lane.
 */
export async function forgetChats(db: PgQueryable, user: string, chats: readonly string[]): Promise<void> {
  const lane =
    (await hasPgTable(db, "turn_run")) &&
    (await hasPgTable(db, "request")) &&
    (await hasPgTable(db, "chip")) &&
    (await hasPgTable(db, "job"));
  for (const chat of chats) {
    await db.run('DELETE FROM imported_record WHERE "user" = $1 AND chat = $2', [user, chat]);
    await db.run('DELETE FROM migration_chat WHERE "user" = $1 AND chat = $2', [user, chat]);
    if (!lane) continue;
    await db.run(
      'DELETE FROM turn_run WHERE "user" = $1 AND chat = $2 AND session = \'\' AND id LIKE \'carried-%\'',
      [user, chat],
    );
    await db.run('DELETE FROM chip WHERE "user" = $1 AND chat = $2 AND source = \'import\'', [user, chat]);
    await db.run('DELETE FROM request WHERE "user" = $1 AND chat = $2 AND id LIKE \'carried:%\'', [user, chat]);
    await db.run(
      'DELETE FROM job WHERE "user" = $1 AND chat = $2 AND value IS NOT NULL AND ((value::jsonb)->>\'carried\') IN (\'1\', \'true\')',
      [user, chat],
    );
  }
}

/** Keeps today's record of one swipe beside the turn it became. */
export async function keepRecord(db: PgQueryable, user: string, row: { chat: string; turn: string; message: string; swipe: number; record: unknown }): Promise<void> {
  await db.run(
    'INSERT INTO imported_record ("user", chat, turn, message, swipe, record) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("user", turn) DO UPDATE SET chat = EXCLUDED.chat, message = EXCLUDED.message, swipe = EXCLUDED.swipe, record = EXCLUDED.record',
    [user, row.chat, row.turn, row.message, row.swipe, JSON.stringify(row.record)],
  );
}
