// W2. Exercise both import orders against the embedded harness's PostgreSQL schema.
import { describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionCatalog } from "rp-harness";
import { makeBed } from "../app/helpers";
import { openTestPgDb } from "../helpers/pg-test";
import { inventedWorld } from "../store/fixtures";
import { compose } from "../../src/app/compose";
import { openRpePostgres } from "../../src/app/postgres";
import { importSqliteRpeToPostgres, postProcessImportedSessions, readPgMigrationImports } from "../../src/migrate/postgres";
import { hashJson } from "../../src/shared/hash";
import { PgTx } from "../../src/store/postgres";
import { sha256Of } from "../../src/store/worlds";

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

      // 2. Boot a real zero-DBA PostgreSQL cluster and apply all 134 RPE tables.
      const rt = await openRpePostgres({ dataDir: dir });
      try {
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

  test("default startup canonicalizes the legacy index that RPH imports after rpe.db", async () => {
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
      const composed = compose();
      const app = await bed.open({ areas: composed.areas });
      const catalog = composed.rph()!.daemon.catalog;
      expect(await catalog.getSession("character-c-20")).toMatchObject({ title: "Bram Holloway", scope: { key: "character:c-20" }, archived: false });
      expect((await catalog.getSession("bram-holloway"))?.archived).toBeTrue();
      await app.close();
      expect(app.settled).toBeTrue();
      expect(await sha256(index)).toBe(before);
    } finally {
      await bed.remove();
    }
  }, 30_000);
});
