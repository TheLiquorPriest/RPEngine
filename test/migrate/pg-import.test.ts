// W2, D173. Exercise both import orders, checkpoints and warm restarts against PostgreSQL.
import { describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionCatalog } from "rp-harness";
import { cliIo, makeBed } from "../app/helpers";
import { openTestPgDb } from "../helpers/pg-test";
import { inventedWorld } from "../store/fixtures";
import { compose } from "../../src/app/compose";
import { checkCommand } from "../../src/app/commands/check";
import { openRpePostgres } from "../../src/app/postgres";
import { guardSwitches } from "../../src/app/switches";
import { Workers } from "../../src/app/workers/pool";
import { importSqliteRpeToPostgres, postProcessImportedSessions, preflightLegacySqlite, readPgMigrationImports } from "../../src/migrate/postgres";
import { hashJson } from "../../src/shared/hash";
import { ensureRpePostgresSchema, PgTx } from "../../src/store/postgres";
import { sha256Of } from "../../src/store/worlds";
import * as carry from "../../src/turn/rph/carry-forward";

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function seedLegacyRpeSqlite(legacy: Database): void {
  legacy.exec(`
    CREATE TABLE chat (
      user TEXT NOT NULL, id TEXT NOT NULL, world TEXT, revision TEXT,
      source_chat TEXT, source_message TEXT, head TEXT, path TEXT NOT NULL DEFAULT '[]',
      created INTEGER NOT NULL, deleted INTEGER, heard TEXT NOT NULL DEFAULT '{}',
      heard_count INTEGER NOT NULL DEFAULT 0, compared INTEGER, seed TEXT, started INTEGER,
      was_on INTEGER, engine TEXT, kept TEXT, PRIMARY KEY (user, id)
    );
    CREATE TABLE turn (
      user TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, parent TEXT,
      node TEXT, depth INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
      message TEXT, hash TEXT, date INTEGER, created INTEGER NOT NULL,
      PRIMARY KEY (user, id)
    );
    CREATE TABLE change (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, turn TEXT NOT NULL,
      ord INTEGER NOT NULL, lane TEXT NOT NULL, op TEXT NOT NULL, value TEXT NOT NULL,
      applied INTEGER NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE "character" (
      n INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, id TEXT NOT NULL,
      chat TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL, created INTEGER NOT NULL, person TEXT
    );
    CREATE TABLE talk (
      user TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, opened INTEGER NOT NULL,
      PRIMARY KEY (user, id)
    );
    CREATE TABLE effect_intent (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, owner TEXT NOT NULL,
      op TEXT NOT NULL, idx INTEGER NOT NULL, path TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE TABLE effect_receipt (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL,
      intent INTEGER NOT NULL, body TEXT NOT NULL
    );
  `);
}

describe("RPE PostgreSQL schema and non-destructive SQLite importer (W2)", () => {
  test("imports rpe.db read-only, preserves the switch guard, syncs sequences, canonicalizes sessions and skips rehashing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-pg-import-"));
    try {
      // Build a real legacy SQLite rpe.db spanning core, world, cast, talk, and FK effect tables.
      const sqlitePath = join(dir, "rpe.db");
      const legacy = new Database(sqlitePath, { create: true });
      seedLegacyRpeSqlite(legacy);
      legacy.exec(`
        CREATE TABLE "switch" (user TEXT, name TEXT, digest TEXT, kind TEXT, what TEXT, state TEXT, listed INTEGER);
        INSERT INTO "switch" VALUES ('u1', 'a', 'x', 'hook', 'one', 'on', 1),
          ('u1', 'b', 'y', 'hook', 'two', 'off', 2), ('u1', 'c', 'z', 'hook', 'three', 'waiting', 3);
      `);

      // Seed representative rows across multiple areas including BIGSERIAL + FK tables.
      legacy.run(
        "INSERT INTO chat (user, id, world, revision, head, path, created) VALUES ('u1', 'chat-1', 'w1', 'rev-1', 'n1', '[]', 1700000000100)",
      );
      legacy.run(
        "INSERT INTO turn (user, id, chat, node, depth, kind, status, created) VALUES ('u1', 'turn-1', 'chat-1', 'n1', 1, 'reply', 'done', 1700000000200)",
      );
      legacy.run(
        "INSERT INTO change (id, user, turn, ord, lane, op, value, applied, created) VALUES (42, 'u1', 'turn-1', 1, 'engine', 'entity.add', '{\"group\":\"g1\"}', 1, 1700000000300)",
      );
      legacy.run(
        `INSERT INTO "character" (n, user, chat, id, name, name_key, created) VALUES (7, 'u1', 'chat-1', 'c-20', 'Bram Holloway', 'bram holloway', 1700000000400)`,
      );
      legacy.run(
        "INSERT INTO talk (user, id, chat, opened) VALUES ('u1', 'talk-a1b2c3d4-1234-4078-bcab-123456789abc', 'chat-1', 1700000000500)",
      );
      legacy.run(
        "INSERT INTO effect_intent (id, user, owner, op, idx, path, body) VALUES (15, 'u1', 'turn-1', 'write', 0, '/world', '{\"ok\":true}')",
      );
      legacy.run(
        "INSERT INTO effect_receipt (seq, user, intent, body) VALUES (9, 'u1', 15, '{\"ok\":true}')",
      );
      legacy.close();

      const beforeHash = await sha256(sqlitePath);

      // Reuse the same PostgreSQL connection after the switch transaction.
      const rt = await openRpePostgres({ dataDir: dir, maxConnections: 1 });
      try {
        await guardSwitches(rt.db);
        await rt.db.exec("DROP TABLE rpe_pg_migration_table"); // Cluster from before D173.
        // SessionCatalog.open installs both RPH's durable and catalog tables on this handle.
        const catalog = await SessionCatalog.open(dir, { pg: rt.handle });
        const talk = "talk-a1b2c3d4-1234-4078-bcab-123456789abc";
        const scope = { user: "u1", chat: "chat-1" };
        const base = { archived: false, createdAt: 10, dbPath: sqlitePath, meta: {} };
        for (const [id, key, updatedAt] of [["sess-char-primary", "character-c-20", 200], ["sess-char-dup", "bram-holloway", 100]] as const) {
          await catalog.upsertSession({ ...base, id, kind: "standing", title: key, scope: { ...scope, key }, updatedAt });
        }
        await catalog.upsertSession({ ...base, id: talk, kind: "assistant", title: talk, scope: { ...scope, talk }, updatedAt: 300 });
        const entries = [
          { id: 1, kind: "pi.assistant", model: [{ role: "assistant", content: "A different message" }] },
          { id: 2, kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "Investigating the harbor vault" }] }] },
        ];
        for (const entry of entries) {
          await rt.db.run("INSERT INTO rph_entries (session_id, id, conversation_id, commit_seq, record) VALUES ($1, $2, 1, $2, $3)",
            [talk, entry.id, JSON.stringify(entry)]);
        }

        const first = await importSqliteRpeToPostgres({ sqlitePath, db: rt.db });
        expect(first.skipped).toBe(false);
        expect(first.warnings).toEqual([]);
        expect(first.counts.chat).toBe(1);
        expect(first.counts.turn).toBe(1);
        expect(first.counts.change).toBe(1);
        expect(first.counts.character).toBe(1);
        expect(first.counts.effect_intent).toBe(1);
        expect(first.counts.effect_receipt).toBe(1);
        expect(await rt.db.all('SELECT state FROM "switch" ORDER BY name')).toEqual([{ state: "on" }, { state: "off" }, { state: "waiting" }]);
        await expect(rt.db.run(`INSERT INTO "switch" ("user", name, digest, kind, what, state, listed)
          VALUES ('u1', 'd', 'w', 'hook', 'four', 'on', 4)`)).rejects.toThrow("Only the command line on the server (rpe allow, rpe deny) changes a switch.");
        expect(first.canonicalizedCharacters).toBe(2);
        expect(first.autoTitledSessions).toBe(1);

        // Verify rpe.db was NEVER modified (byte-for-byte SHA-256 identical).
        expect(await sha256(sqlitePath)).toBe(beforeHash);

        // Verify BIGSERIAL sequence sync: next insert into `change` gets id > 42!
        const insertedChange = await rt.db.get<{ id: number }>(
          'INSERT INTO change ("user", turn, ord, lane, op, value, applied, created) VALUES ($1, $2, 2, $3, $4, $5, 1, $6) RETURNING id',
          ["u1", "turn-1", "engine", "entity.update", '{"group":"g2"}', 1700000000900],
        );
        expect(insertedChange?.id).toBe(43);

        // Verify character session canonicalization and duplicate archival.
        expect(await catalog.getSession("sess-char-primary")).toMatchObject({
          title: "Bram Holloway", scope: { ...scope, key: "character:c-20", entity: "c-20", definition: "character" }, archived: false,
        });
        expect(await catalog.getSession("sess-char-dup")).toMatchObject({ scope: { key: "character:c-20" }, archived: true });
        expect((await catalog.getSession(talk))?.title).toBe("Investigating the harbor vault");
        // A more recently archived alias must not displace the one live session.
        await catalog.updateSession("sess-char-dup", { archived: true });
        for (const [id, entry, title] of [
          ["talk-bacdef", { kind: "message", model: [{ role: "user", content: "The keeper's map" }] }, "The keeper's map"],
          ["talk-abcdef", { kind: "pi.user", data: { text: "A quiet crossing" } }, "A quiet crossing"],
        ] as const) {
          await catalog.upsertSession({ ...base, id, kind: "assistant", title: id, scope, updatedAt: 400 });
          await rt.db.run("INSERT INTO rph_entries (session_id, id, conversation_id, commit_seq, record) VALUES ($1, 1, 1, 1, $2)", [id, JSON.stringify({ id: 1, ...entry })]);
          expect((await rt.db.tx(tx => postProcessImportedSessions(tx))).autoTitledSessions).toBe(1);
          expect((await catalog.getSession(id))?.title).toBe(title);
        }
        expect((await catalog.getSession("sess-char-primary"))?.archived).toBeFalse();
        expect(await rt.db.tx(tx => postProcessImportedSessions(tx))).toEqual({ canonicalizedCharacters: 0, autoTitledSessions: 0 });
        await catalog.close();

        using reads = spyOn(fs, "readSync");
        const second = await importSqliteRpeToPostgres({ sqlitePath, db: rt.db });
        expect(reads).not.toHaveBeenCalled();
        expect(second).toEqual({ ...first, skipped: true, canonicalizedCharacters: 0, autoTitledSessions: 0, elapsedMs: expect.any(Number) });
        expect(second.elapsedMs).toBeLessThan(20);

        const records = await readPgMigrationImports(rt.db);
        expect(records).toHaveLength(1);
        expect(records[0]?.status).toBe("imported");
        expect(records[0]?.sourceSha256).toBe(beforeHash);
        await rt.db.run("UPDATE rpe_pg_migration_import SET source_bytes = 0");
        expect((await importSqliteRpeToPostgres({ sqlitePath, db: rt.db })).skipped).toBeTrue();
        expect(reads).toHaveBeenCalled(); // Mismatched size falls back to the digest.
      } finally {
        await rt.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("resumes committed tables by digest after a later table fails, then clears checkpoints", async () => {
    const pg = await openTestPgDb();
    const dir = mkdtempSync(join(tmpdir(), "rpe-pg-resume-"));
    try {
      const sqlitePath = join(dir, "rpe.db");
      const { db } = pg;
      {
        using legacy = new Database(sqlitePath, { create: true });
        seedLegacyRpeSqlite(legacy);
        legacy.exec(`
          INSERT INTO chat (user, id, created) VALUES ('u', 'c', 1);
          INSERT INTO effect_intent VALUES (7, 'u', 't', 'write', 0, 'file', '{}');
          INSERT INTO talk VALUES ('u', 'thread', 'c', 2);
        `);
      }
      await db.exec(`INSERT INTO chat ("user", id, created) VALUES ('u', 'c', 1);
        ALTER TABLE talk ADD CONSTRAINT interrupt CHECK (opened <> 2)`);
      await db.run(`INSERT INTO rpe_pg_migration_table VALUES ($1, $2, 'chat', 1, 1), ($1, 'stale', 'talk', 5, 1)`,
        [sqlitePath, await sha256(sqlitePath)]);
      using writes = spyOn(PgTx.prototype, "run");
      await expect(importSqliteRpeToPostgres({ db, sqlitePath })).rejects.toThrow("interrupt");
      expect(await db.get("SELECT id FROM effect_intent")).toEqual({ id: 7 });
      expect(await db.get("SELECT * FROM rpe_pg_migration_import")).toBeNull();
      expect(await db.get("SELECT row_count FROM rpe_pg_migration_table WHERE table_name = 'change'")).toEqual({ row_count: -1 });
      expect(await db.get("SELECT * FROM rpe_pg_migration_table WHERE table_name = 'talk'")).toBeNull();
      await db.exec("ALTER TABLE talk DROP CONSTRAINT interrupt");
      const imported = await importSqliteRpeToPostgres({ db, sqlitePath });
      expect(imported.counts).toEqual({ chat: 1, effect_intent: 1, talk: 1 });
      expect(imported.totalRows).toBe(3);
      expect(writes.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO chat "))).toHaveLength(0);
      expect(writes.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO effect_intent "))).toHaveLength(1);
      expect(await db.get("SELECT id FROM talk")).toEqual({ id: "thread" });
      expect(await db.all("SELECT * FROM rpe_pg_migration_table")).toEqual([]);
      // A failed forced run must invalidate the old success receipt, even with an unchanged size.
      await db.run("INSERT INTO rpe_pg_migration_table VALUES ($1, $2, 'chat', 1, 1)", [sqlitePath, imported.sourceSha256]);
      await db.exec("ALTER TABLE talk ADD CONSTRAINT interrupt CHECK (opened <> 2) NOT VALID");
      await expect(importSqliteRpeToPostgres({ db, sqlitePath, force: true })).rejects.toThrow("interrupt");
      expect(writes.mock.calls.some(([sql]) => sql.startsWith("INSERT INTO chat "))).toBeTrue();
      await db.exec("ALTER TABLE talk DROP CONSTRAINT interrupt");
      const retried = await importSqliteRpeToPostgres({ db, sqlitePath });
      expect(retried.skipped).toBeFalse();
      expect(retried.counts).toEqual({ chat: 0, effect_intent: 0, talk: 0 });
    } finally {
      await pg.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("both check paths validate legacy constraints before startup without modifying SQLite", async () => {
    const bed = await makeBed();
    try {
      const { paths } = bed;
      mkdirSync(join(paths.root, "rph"), { recursive: true });
      const index = join(paths.root, "rph", "index.sqlite");
      {
        using db = new Database(paths.database, { create: true });
        db.exec(`CREATE TABLE "switch" (state TEXT); INSERT INTO "switch" VALUES ('on');
          CREATE TABLE page_token (kind TEXT); INSERT INTO page_token VALUES ('extension');
          CREATE TABLE provider_key (taken INTEGER); INSERT INTO provider_key VALUES (0), (1)`);
        using catalog = new Database(index, { create: true });
        catalog.run("CREATE TABLE sessions (id TEXT)");
      }
      const hashes = () => Promise.all([sha256(paths.database), sha256(index)]);
      const before = await hashes();
      preflightLegacySqlite(paths);
      expect(await hashes()).toEqual(before);
      using legacy = new Database(paths.database);
      legacy.run("UPDATE provider_key SET taken = NULL");
      expect(() => preflightLegacySqlite(paths)).toThrow("provider_key.taken");
      legacy.exec("UPDATE provider_key SET taken = 0; UPDATE page_token SET kind = 'unknown'");
      expect(() => preflightLegacySqlite(paths)).toThrow("page_token.kind");
      legacy.exec(`UPDATE page_token SET kind = 'web'; UPDATE "switch" SET state = 'unknown'`);
      expect(() => preflightLegacySqlite(paths)).toThrow("switch.state");
      for (const appFile of [undefined, "unreachable.js"]) {
        await expect(checkCommand(paths, bed.config(), undefined, undefined, cliIo(), { version: "test", appFile })).rejects.toThrow("switch.state");
      }
      legacy.run(`UPDATE "switch" SET state = 'waiting'`);
      fs.writeFileSync(index, "invalid SQLite index");
      expect(() => preflightLegacySqlite(paths)).toThrow();
    } finally {
      await bed.remove();
    }
  });

  test("imports seconds from SQLite world clocks declared as INTEGER without truncating them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-pg-clocks-"));
    try {
      const sqlitePath = join(dir, "rpe.db");
      const clock = 13669.383333333333;
      {
        using legacy = new Database(sqlitePath, { create: true });
        legacy.exec(`
          CREATE TABLE turn (user TEXT, id TEXT, chat TEXT, node TEXT, depth INTEGER, kind TEXT, status TEXT, story_time INTEGER, created INTEGER);
          CREATE TABLE trial (id INTEGER PRIMARY KEY, user TEXT, turn TEXT, chat TEXT, name TEXT, owner TEXT, who TEXT, status TEXT,
            seed TEXT, base_upto INTEGER, open_state TEXT, base_state TEXT, at_clock INTEGER, created INTEGER, updated INTEGER);
          CREATE TABLE store_proj_mark (user TEXT, chat TEXT, node TEXT, reality TEXT, fingerprint TEXT, fold_mark INTEGER,
            source_mark TEXT, scene INTEGER, clock INTEGER NOT NULL, revision TEXT, context TEXT, tree TEXT, missed TEXT, other_refs TEXT, updated_at INTEGER);
          CREATE TABLE store_proj_due (user TEXT, chat TEXT, node TEXT, reality TEXT, due_id TEXT, kind TEXT, at_time INTEGER NOT NULL, phase TEXT, doc_json TEXT);
          INSERT INTO turn VALUES ('u', 't', 'c', 'n', 0, 'normal', 'done', ${clock}, 1);
          INSERT INTO trial VALUES (1, 'u', 't', 'c', 'bell', 'gm', 'gm', 'open', 'seed', 0, '{}', '{}', ${clock}, 1, 1);
          INSERT INTO store_proj_mark VALUES ('u', 'c', 'n', 'r', 'fp', 1, 'm', 1, ${clock}, 'rev', '{}', '{}', '{}', '{}', 1);
          INSERT INTO store_proj_due VALUES ('u', 'c', 'n', 'r', 'elapsed0', 'future', ${clock}, 'elapsed', '{}');
        `);
      }
      const before = await sha256(sqlitePath);
      const pg = await openTestPgDb();
      try {
        const imported = await importSqliteRpeToPostgres({ sqlitePath, db: pg.db });
        expect(imported).toMatchObject({
          skipped: false, warnings: [], totalRows: 4, counts: { turn: 1, trial: 1, store_proj_mark: 1, store_proj_due: 1 },
        });
        expect(await pg.db.get("SELECT story_time, at_clock, clock, at_time FROM turn, trial, store_proj_mark, store_proj_due")).toEqual({
          story_time: clock, at_clock: clock, clock, at_time: clock,
        });
        expect(await sha256(sqlitePath)).toBe(before);
      } finally {
        await pg.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("upgrades existing BIGINT world clocks and skips the alterations on restart", async () => {
    const pg = await openTestPgDb();
    try {
      const { db } = pg;
      await db.exec(`
        ALTER TABLE turn ALTER COLUMN story_time TYPE BIGINT;
        ALTER TABLE trial ALTER COLUMN at_clock TYPE BIGINT;
        ALTER TABLE store_proj_mark ALTER COLUMN clock TYPE BIGINT;
        ALTER TABLE store_proj_due ALTER COLUMN at_time TYPE BIGINT;
        INSERT INTO turn ("user", id, chat, node, depth, kind, status, story_time, created)
          VALUES ('u', 't', 'c', 'n', 0, 'normal', 'done', 13669, 1);
      `);
      await ensureRpePostgresSchema(db);
      expect(await db.get("SELECT story_time FROM turn")).toEqual({ story_time: 13669 });
      expect(await db.all(`SELECT table_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type = 'double precision' AND (table_name, column_name) IN
        (('turn', 'story_time'), ('trial', 'at_clock'), ('store_proj_mark', 'clock'), ('store_proj_due', 'at_time'))
        ORDER BY table_name`)).toEqual([
        { table_name: "store_proj_due", is_nullable: "NO" }, { table_name: "store_proj_mark", is_nullable: "NO" },
        { table_name: "trial", is_nullable: "YES" }, { table_name: "turn", is_nullable: "YES" },
      ]);
      await db.tx(async (tx) => {
        await ensureRpePostgresSchema(tx);
        expect(await tx.all(`SELECT relation::regclass FROM pg_locks
          WHERE pid = pg_backend_pid() AND mode = 'AccessExclusiveLock'
          AND relation IN ('turn'::regclass, 'trial'::regclass, 'store_proj_mark'::regclass, 'store_proj_due'::regclass)`)).toEqual([]);
      });
    } finally {
      await pg.close();
    }
  });

  test("converts legacy NUL key separators, strips stray text NULs and preserves binary zeros", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-pg-nul-"));
    try {
      const sqlitePath = join(dir, "rpe.db");
      const bytes = new Uint8Array([0, 65, 0, 255, 0]);
      const indexTable = "CREATE TABLE index_doc (id TEXT PRIMARY KEY, scope TEXT NOT NULL)";
      {
        using legacy = new Database(sqlitePath, { create: true });
        legacy.exec(`
          CREATE TABLE migration_put (user TEXT, what TEXT, print TEXT, PRIMARY KEY (user, what));
          CREATE TABLE turn_ledger_meta (user TEXT, turn TEXT, kind TEXT, key TEXT, value TEXT, PRIMARY KEY (user, turn, kind, key));
          CREATE TABLE turn_read (user TEXT, node TEXT, kind TEXT, fingerprint TEXT, key TEXT, value TEXT, PRIMARY KEY (user, node, kind));
          CREATE TABLE world_part (user TEXT, world TEXT, file TEXT, bytes BLOB, sha256 TEXT, created INTEGER, PRIMARY KEY (user, world, file));
          ${indexTable};
        `);
        // Stripping the separators would collapse the first two primary keys.
        legacy.run("INSERT INTO migration_put VALUES ('u1', ?, '1'), ('u1', ?, '2'), ('u1', ?, '3'), ('u1', ?, '4')",
          ["chat setting cfg\0k1", "chat setting cf\0gk1", "pin cfg\0f\0a", "value c1\0name"]);
        legacy.run("INSERT INTO turn_ledger_meta VALUES ('u1', 't1', 'overwritten_later', ?, ?)",
          ["who\u0000t1\u0000100\u0000abcd", "pré\0fix\0"]);
        legacy.run("INSERT INTO turn_read VALUES ('u1', 'n1', 'notes', 'fp', ?, '[]')", ["wording\0m1\0words"]);
        legacy.run("INSERT INTO index_doc VALUES (?, ?)", ["state\0c1\0facts\0f1", "c1\0facts"]);
        legacy.run("INSERT INTO world_part VALUES ('u1', 'w1', 'map.bin', ?, ?, 100)", [bytes, sha256Of(bytes)]);
      }
      const before = await sha256(sqlitePath);
      const pg = await openTestPgDb();
      try {
        // The current schema uses rpe_fts_* tables. Exercise both legacy index columns when present.
        await pg.db.exec(indexTable);
        const imported = await importSqliteRpeToPostgres({ sqlitePath, db: pg.db });
        expect(imported).toMatchObject({
          skipped: false, warnings: [], totalRows: 8,
          counts: { migration_put: 4, turn_ledger_meta: 1, turn_read: 1, index_doc: 1, world_part: 1 },
        });
        expect(await pg.db.all("SELECT what FROM migration_put ORDER BY print")).toEqual([
          { what: "chat setting cfg\u001fk1" }, { what: "chat setting cf\u001fgk1" },
          { what: "pin cfg\u001ff\u001fa" }, { what: "value c1\u001fname" },
        ]);
        expect(await pg.db.get("SELECT key, value FROM turn_ledger_meta")).toEqual({
          key: "who\u001ft1\u001f100\u001fabcd", value: "préfix",
        });
        expect(await pg.db.get("SELECT key FROM turn_read")).toEqual({ key: "wording\u001fm1\u001fwords" });
        expect(await pg.db.get("SELECT id, scope FROM index_doc")).toEqual({ id: "state\u001fc1\u001ffacts\u001ff1", scope: "c1\u001ffacts" });
        const part = await pg.db.get<{ bytes: Uint8Array }>("SELECT bytes FROM world_part");
        expect(Buffer.from(bytes).equals(part!.bytes)).toBeTrue();
        expect(await sha256(sqlitePath)).toBe(before);
      } finally {
        await pg.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("hashes rpe.db in 1 MiB chunks and imports large world revisions in 4 MiB batches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-pg-parts-"));
    try {
      const sqlitePath = join(dir, "rpe.db");
      const world = inventedWorld();
      world.entities[world.pov].fields.description = "é".repeat(790_000);
      const parts = Array.from({ length: 4 }, (_, i) => {
        const doc = { ...world, name: `Revision ${i}` };
        const bytes = Buffer.from(JSON.stringify(doc));
        return { file: `rev/${hashJson(doc)}.json`, bytes, sha256: sha256Of(bytes) };
      });
      expect(parts.reduce((sum, part) => sum + part.bytes.byteLength, 0)).toBeGreaterThan(7 * 1024 * 1024);
      {
        using legacy = new Database(sqlitePath, { create: true });
        legacy.exec(`CREATE TABLE world_part (user TEXT, world TEXT, file TEXT, bytes BLOB, sha256 TEXT,
          version INTEGER, created INTEGER, PRIMARY KEY (user, world, file))`);
        for (const part of parts) {
          legacy.run("INSERT INTO world_part VALUES ('u1', ?, ?, ?, ?, 0, 100)", [world.id, part.file, part.bytes, part.sha256]);
        }
      }
      const expected = await sha256(sqlitePath);
      const pg = await openTestPgDb();
      try {
        using reads = spyOn(fs, "readSync");
        using writes = spyOn(PgTx.prototype, "run");
        const imported = await importSqliteRpeToPostgres({ sqlitePath, db: pg.db });
        expect(imported).toMatchObject({
          skipped: false, warnings: [], counts: { world_part: 4 }, totalRows: 4,
          sourceSha256: expected, sourceBytes: fs.statSync(sqlitePath).size,
        });
        expect(reads.mock.calls.length).toBeGreaterThan(7);
        expect(new Set(reads.mock.calls.map(([, buffer]) => buffer)).size).toBe(1);
        expect(reads.mock.calls[0][1].byteLength).toBe(1024 * 1024);
        const batches = writes.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO world_part "));
        expect(batches).toHaveLength(2);
        for (const [, params] of batches) {
          const blobs = Object.values(params!).filter(value => value instanceof Uint8Array);
          expect(blobs).toHaveLength(2);
          expect(blobs.reduce((sum, blob) => sum + blob.byteLength, 0)).toBeLessThanOrEqual(4 * 1024 * 1024);
        }
        for (const part of parts) {
          const row = await pg.db.get<{ bytes: Uint8Array; sha256: string; entities: number; places: number }>(
            "SELECT bytes, sha256, summary[1] AS entities, summary[2] AS places FROM world_part WHERE file = $1", [part.file],
          );
          expect(part.bytes.equals(row!.bytes)).toBeTrue();
          expect(row!.sha256).toBe(part.sha256);
          expect(row!.entities).toBe(Object.keys(world.entities).length);
          expect(row!.places).toBe(Object.keys(world.places).length);
        }
      } finally {
        await pg.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("default startup canonicalizes the legacy index and reopens without preparing any seats", async () => {
    const bed = await makeBed();
    try {
      const dir = join(bed.paths.root, "rph");
      mkdirSync(dir, { recursive: true });
      const legacy = new Database(join(bed.paths.root, "rpe.db"), { create: true });
      seedLegacyRpeSqlite(legacy);
      legacy.run(`INSERT INTO "character" (user, chat, id, name, name_key, created) VALUES ('u1', 'chat-1', 'c-20', 'Bram Holloway', 'bram holloway', 100)`);
      legacy.close();
      const index = join(dir, "index.sqlite");
      const db = new Database(index, { create: true });
      db.run("CREATE TABLE sessions (id TEXT, kind TEXT, title TEXT, scope_json TEXT, db_path TEXT, archived INTEGER, created_at INTEGER, updated_at INTEGER, meta_json TEXT)");
      for (const [key, updated] of [["character-c-20", 200], ["bram-holloway", 100]] as const) {
        db.run("INSERT INTO sessions VALUES (?, 'standing', ?, ?, ?, 0, 10, ?, '{}')",
          [key, key, JSON.stringify({ user: "u1", chat: "chat-1", key }), join(dir, key, "session.sqlite"), updated]);
      }
      db.close();
      const before = await sha256(index);
      const chat = join(bed.paths.files, "chats", "actor", "room");
      mkdirSync(chat, { recursive: true });
      {
        using seat = new Database(join(chat, "rph.sqlite"), { create: true });
        seat.run("CREATE TABLE documents (id INTEGER, key_value TEXT, scope_kind TEXT, owner_id INTEGER, kind TEXT, retired_at INTEGER)");
      }
      const composed = compose();
      const app = await bed.open({ areas: composed.areas });
      const catalog = composed.rph()!.daemon.catalog;
      expect(await catalog.getSession("character-c-20")).toMatchObject({ title: "Bram Holloway", scope: { key: "character:c-20" }, archived: false });
      expect((await catalog.getSession("bram-holloway"))?.archived).toBeTrue();
      await app.close();
      expect(app.settled).toBeTrue();
      expect(await sha256(index)).toBe(before);
      using carries = spyOn(carry, "carryForwardLegacySessions");
      using runs = spyOn(Workers.prototype, "run");
      const reopened = await bed.open({ areas: compose().areas });
      const receipt = (await readPgMigrationImports(reopened.db)).find(row => row.sourceKind === "carry-forward");
      expect(receipt).toMatchObject({ sourcePath: bed.paths.files, status: "imported", counts: { prepared: 1, failed: 0 } });
      expect(carries).toHaveBeenCalledTimes(1);
      expect(await carries.mock.results[0].value).toEqual({ skipped: true, prepared: 0, indexed: 0, failed: 0 });
      expect(runs.mock.calls.filter(([task]) => task === "prepareLegacy")).toHaveLength(0);
    } finally {
      await bed.remove();
    }
  }, 30_000);
});
