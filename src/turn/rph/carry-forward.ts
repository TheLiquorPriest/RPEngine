// PLAN §§1,3, D173. RPE discovers historical identities once. RPH imports their partitions.
import { createHash } from "node:crypto";
import { readdir, lstat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { openLegacyReader, readLegacyDoc } from "rp-harness";
import type { App } from "../../app";
import type { RphService } from "./service";

type Identity = {
  user: string; chat: string | null; id: string; session: string; opened: number;
  kind: "assistant" | "job" | "standing";
};
type Seat = { path: string; user: string; chat: string | null; character?: string; session?: string };

// Strictly read-only inspection of a legacy SQLite seat's rph.key bindings (never mutates SQLite).
export async function prepareSeat(path: string, _dataDir: string) {
  const db = await openLegacyReader(path);
  try {
    const keys: Record<string, number> = Object.create(null);
    for (const row of await db.all<{ id: number; key_value: string }>(`SELECT id,key_value FROM documents
      WHERE scope_kind='session' AND owner_id=0 AND kind='rph.key' AND retired_at IS NULL ORDER BY id`)) {
      const { value } = await readLegacyDoc(db, row.id);
      if (typeof value.id === "number") keys[row.key_value] = value.id;
    }
    return keys;
  } finally { await db.close(); }
}

async function directories(root: string) {
  try {
    return (await readdir(root, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
}

async function* seats(app: App, owner: string): AsyncGenerator<Seat> {
  const { files } = app.paths;
  const chats = join(files, "chats");
  for (const character of await directories(chats)) {
    for (const folder of await directories(join(chats, character))) {
      const root = join(chats, character, folder);
      const placed = await app.db.get<{ chat: string; user: string }>(
        'SELECT "user", chat FROM tree_chat WHERE character=$1 AND folder=$2',
        [character, folder],
      );
      const at = { character, chat: placed?.chat ?? folder, user: placed?.user ?? owner };
      yield { ...at, path: join(root, "rph.sqlite") };
      for (const session of await directories(join(root, "sessions"))) {
        yield { ...at, session, path: join(root, "sessions", session, "rph.sqlite") };
      }
    }
  }
  const jobs = join(files, "jobs", "sessions");
  for (const session of await directories(jobs)) {
    yield { session, path: join(jobs, session, "rph.sqlite"), user: owner, chat: null };
  }
}

// Page through primary keys without retaining a cursor across event loop turns.
async function* identities(app: App) {
  for (const table of ["talk", "job"] as const) {
    const columns = table === "talk" ? "id AS session, opened, 'assistant' AS kind"
      : `coalesce(CASE WHEN public.rpe_try_jsonb(value) IS NOT NULL THEN public.rpe_try_jsonb(value)#>>'{scope,session}' END, id) AS session,
        coalesce(started, 0) AS opened, 'job' AS kind`;
    const sql = `SELECT "user", id, nullif(chat, '') AS chat, ${columns}
      FROM ${table} WHERE ("user", id) > ($1, $2) ORDER BY "user", id LIMIT 128`;
    let user = "", id = "";
    for (;;) {
      const rows = await app.db.all<Identity>(sql, [user, id]);
      for (const row of rows) yield row;
      if (rows.length < 128) break;
      ({ user, id } = rows.at(-1)!);
      await Bun.sleep(0);
    }
  }
}

export async function carryForwardLegacySessions({ app, service }: { app: App; service: RphService }) {
  const sourcePath = resolve(app.paths.files);
  const started = performance.now();
  const existing = await app.db.get<{ status: string }>(
    "SELECT status FROM rpe_pg_migration_import WHERE source_kind = 'carry-forward' AND source_path = $1",
    [sourcePath],
  );
  const report = { prepared: 0, indexed: 0, failed: 0 };
  if (existing?.status === "imported") return { ...report, skipped: true };

  const owner = app.auth.owner ?? app.config.lumiverse.user ?? "";
  const catalog = service.daemon.catalog;
  const bySession = new Map<string, Identity[]>();
  const byChat = new Map<string, Identity[]>();
  const group = (user: string, chat: string | null) => JSON.stringify([user, chat]);
  for await (const row of identities(app)) {
    for (const key of new Set([row.session, row.id])) {
      const items = bySession.get(key) ?? [];
      items.push(row);
      bySession.set(key, items);
    }
    const k = group(row.user, row.chat);
    const items = byChat.get(k) ?? [];
    items.push(row);
    byChat.set(k, items);
  }
  const shared = new Map<string, { seat: Seat; updatedAt: number }>();
  const unavailable = new Set<string>();
  const seen = new Set<string>();
  const register = async (row: Identity, seat: Seat | undefined, updatedAt: number, conversationId?: number) => {
    const { user, chat, kind, id: legacyId, session } = row;
    const id = "legacy-" + createHash("sha256").update(JSON.stringify([user, kind, kind === "standing" ? chat : null, legacyId])).digest("hex").slice(0, 32);
    if (seen.has(id)) return;
    seen.add(id);
    // Native Assistant calls also have talk_change rows under their own catalog id.
    if (conversationId === undefined && await catalog.getSession(legacyId)) return;
    // An unopened thread can have a row but no Pi file yet. Give it its own
    // lazy catalog location, never another conversation's root.
    const dbPath = seat?.path ?? join(service.dataDir, "sessions", id, "session.sqlite");
    const scope: Record<string, string> = { user, legacyId, sourcePath: seat ? relative(app.paths.files, dbPath) : "rpe.db" };
    if (chat) scope.chat = chat;
    if (seat?.character) scope.character = seat.character;
    if (kind === "standing") scope.key = session.replace(/^st-/, "");
    if (await catalog.upsertSession({ id, kind, scope, title: legacyId, dbPath, conversationId,
      createdAt: row.opened, updatedAt, archived: false, meta: { legacy: true, session, user, chat } }, true)) report.indexed++;
  };
  for await (const seat of seats(app, owner)) {
    try {
      const info = await lstat(seat.path).catch(e => { if (e.code !== "ENOENT") throw e; });
      if (!info?.isFile()) continue;
      const keys = await app.workers.run("prepareLegacy", { path: seat.path, dataDir: service.dataDir });
      report.prepared++;
      const candidates = new Map<Identity, number | undefined>();
      const updatedAt = Math.floor(info.mtimeMs);
      const choose = (name: string) => {
        const matches = (bySession.get(name) ?? []).filter(r => !seat.chat || (r.user === seat.user && r.chat === seat.chat));
        return matches.length === 1 ? matches[0] : matches.find(r => r.user === seat.user);
      };
      function add(name: string, kind: Identity["kind"], conversation?: number) {
        const row = choose(name) ?? { user: seat.user, chat: seat.chat, id: name, session: name, kind, opened: updatedAt };
        if (!row.user || !name) return;
        if (!candidates.has(row) || conversation !== undefined) candidates.set(row, conversation);
      }
      const talks = new Set(Object.keys(keys).filter(k => k.startsWith("talk:")).map(k => k.split(":")[1]));
      for (const [key, conversation] of Object.entries(keys)) {
        const [prefix, name] = key.split(":");
        if (!name) continue;
        if (prefix === "standing") add(seat.session ?? (name.startsWith("st-") ? name : "st-" + name), "standing", conversation);
        else if (prefix === "talk" || prefix === "agent" || prefix === "job") {
          if (prefix === "agent" && (!choose(name) && !name.startsWith("st-") ||
              talks.has(name))) continue;
          add(name, prefix === "job" ? "job" : name.startsWith("st-") ? "standing" : "assistant", conversation);
        }
      }
      if (seat.session && !candidates.size) add(seat.session, seat.session.startsWith("st-") ? "standing" : "job", Object.values(keys)[0]);
      for (const [row, conversation] of candidates) await register(row, seat, updatedAt, conversation);
      // Prefer a keyed conversation or a dedicated database to an unkeyed shared chat seat.
      if (!seat.session && !Object.keys(keys).length) shared.set(group(seat.user, seat.chat), { seat, updatedAt });
    } catch (error) {
      report.failed++;
      unavailable.add(seat.session ?? group(seat.user, seat.chat));
      app.log.warn("A legacy session could not be indexed.", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const [key, rows] of byChat) {
    const source = shared.get(key);
    for (const row of rows) {
      if (unavailable.has(key) || unavailable.has(row.session)) continue;
      await register(row, source?.seat, source?.updatedAt ?? row.opened);
    }
    await Bun.sleep(0);
  }
  // On direct 3.2.2 upgrades, only this pass knows the seats outside RPH's own folder.
  if (report.indexed > 0) {
    const migrated = await service.daemon.migrateLegacy();
    report.failed += migrated.errors.length;
    for (const error of migrated.errors) app.log.warn("A legacy session could not be imported.", error);
  }
  if (report.failed === 0) {
    await app.db.run(
      `INSERT INTO rpe_pg_migration_import (
         source_kind, source_path, source_sha256, source_bytes, imported_at, elapsed_ms, status, counts, warnings
       ) VALUES ('carry-forward', $1, '', 0, $2, $3, 'imported', $4, '[]')
       ON CONFLICT (source_kind, source_path) DO UPDATE SET
         imported_at = EXCLUDED.imported_at, elapsed_ms = EXCLUDED.elapsed_ms, status = EXCLUDED.status,
         counts = EXCLUDED.counts, warnings = EXCLUDED.warnings`,
      [sourcePath, app.now(), Math.round(performance.now() - started), JSON.stringify(report)],
    );
  }
  return { ...report, skipped: false };
}
