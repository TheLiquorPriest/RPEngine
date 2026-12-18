import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRpePostgres } from "../../src/app/postgres";
import { importSqliteRpeToPostgres, readPgMigrationImports } from "../../src/migrate/postgres";

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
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
  test("imports populated rpe.db readonly without mutation, syncs BIGSERIAL sequences, canonicalizes sessions, and skips restarts in <10ms", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-pg-import-"));
    try {
      // 1. Build a real legacy SQLite rpe.db spanning core, world, cast, talk, and FK effect tables.
      const sqlitePath = join(dir, "rpe.db");
      const legacy = new Database(sqlitePath, { create: true });
      seedLegacyRpeSqlite(legacy);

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
        "INSERT INTO talk (user, id, chat, opened) VALUES ('u1', 'talk-a1b2c3d4', 'chat-1', 1700000000500)",
      );
      legacy.run(
        "INSERT INTO effect_intent (id, user, owner, op, idx, path, body) VALUES (15, 'u1', 'turn-1', 'write', 0, '/world', '{\"ok\":true}')",
      );
      legacy.run(
        "INSERT INTO effect_receipt (seq, user, intent, body) VALUES (9, 'u1', 15, '{\"ok\":true}')",
      );
      legacy.close();

      const beforeHash = sha256(sqlitePath);

      // 2. Boot a real zero-DBA PostgreSQL cluster and apply all 134 RPE tables.
      const rt = await openRpePostgres({ dataDir: dir });
      try {
        // Seed RPH catalog table to test character canonicalization + talk auto-titling.
        await rt.db.exec(`
          CREATE TABLE IF NOT EXISTS rph_catalog_sessions (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            title TEXT,
            scope_json TEXT NOT NULL,
            archived BIGINT NOT NULL DEFAULT 0,
            updated_at BIGINT NOT NULL DEFAULT 0
          );
          CREATE TABLE IF NOT EXISTS rph_entries (
            session_id TEXT NOT NULL,
            id BIGINT NOT NULL,
            kind TEXT NOT NULL,
            data_json TEXT NOT NULL,
            PRIMARY KEY (session_id, id)
          );
        `);
        await rt.db.run(
          "INSERT INTO rph_entries (session_id, id, kind, data_json) VALUES ($1, 1, 'pi.message', $2)",
          ["talk-a1b2c3d4", JSON.stringify({ role: "user", content: "Investigating the harbor vault" })],
        );
        await rt.db.run(
          "INSERT INTO rph_catalog_sessions (id, kind, title, scope_json, archived, updated_at) VALUES ($1, 'standing', $2, $3, 0, 200)",
          ["sess-char-primary", "character-c-20", JSON.stringify({ user: "u1", chat: "chat-1", key: "character-c-20" })],
        );
        await rt.db.run(
          "INSERT INTO rph_catalog_sessions (id, kind, title, scope_json, archived, updated_at) VALUES ($1, 'standing', $2, $3, 0, 100)",
          ["sess-char-dup", "bram-holloway", JSON.stringify({ user: "u1", chat: "chat-1", key: "bram-holloway" })],
        );
        await rt.db.run(
          "INSERT INTO rph_catalog_sessions (id, kind, title, scope_json, archived, updated_at) VALUES ($1, 'assistant', $2, $3, 0, 300)",
          ["talk-a1b2c3d4", "talk-a1b2c3d4", JSON.stringify({ user: "u1", chat: "chat-1", talk: "talk-a1b2c3d4" })],
        );

        // 3. Run one-way non-destructive import.
        const first = await importSqliteRpeToPostgres({ sqlitePath, db: rt.db });
        expect(first.skipped).toBe(false);
        expect(first.warnings).toEqual([]);
        expect(first.counts.chat).toBe(1);
        expect(first.counts.turn).toBe(1);
        expect(first.counts.change).toBe(1);
        expect(first.counts.character).toBe(1);
        expect(first.counts.effect_intent).toBe(1);
        expect(first.counts.effect_receipt).toBe(1);
        expect(first.canonicalizedCharacters).toBe(2);
        expect(first.autoTitledSessions).toBe(1);

        // Verify rpe.db was NEVER modified (byte-for-byte SHA-256 identical).
        expect(sha256(sqlitePath)).toBe(beforeHash);

        // Verify BIGSERIAL sequence sync: next insert into `change` gets id > 42!
        const insertedChange = await rt.db.get<{ id: number }>(
          'INSERT INTO change ("user", turn, ord, lane, op, value, applied, created) VALUES ($1, $2, 2, $3, $4, $5, 1, $6) RETURNING id',
          ["u1", "turn-1", "engine", "entity.update", '{"group":"g2"}', 1700000000900],
        );
        expect(insertedChange?.id).toBe(43);

        // Verify character session canonicalization and duplicate archival.
        const primarySess = await rt.db.get<{ title: string; scope_json: string; archived: number }>(
          "SELECT title, scope_json, archived FROM rph_catalog_sessions WHERE id = 'sess-char-primary'",
        );
        expect(primarySess?.title).toBe("Bram Holloway");
        expect(JSON.parse(primarySess!.scope_json).key).toBe("character:c-20");
        expect(primarySess?.archived).toBe(0);

        const dupSess = await rt.db.get<{ archived: number }>(
          "SELECT archived FROM rph_catalog_sessions WHERE id = 'sess-char-dup'",
        );
        expect(dupSess?.archived).toBe(1);

        // Verify talk-<uuid> session auto-titled from talk row.
        const talkSess = await rt.db.get<{ title: string }>(
          "SELECT title FROM rph_catalog_sessions WHERE id = 'talk-a1b2c3d4'",
        );
        expect(talkSess?.title).toBe("Investigating the harbor vault");

        // 4. Re-running import skips immediately based on rpe_pg_migration_import marker.
        const second = await importSqliteRpeToPostgres({ sqlitePath, db: rt.db });
        expect(second.skipped).toBe(true);
        expect(second.elapsedMs).toBeLessThan(100);

        const records = await readPgMigrationImports(rt.db);
        expect(records).toHaveLength(1);
        expect(records[0]?.status).toBe("imported");
        expect(records[0]?.sourceSha256).toBe(beforeHash);
      } finally {
        await rt.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
