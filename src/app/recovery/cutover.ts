// A real import and its backup stand on their own. The account, keys and
// going-back record published by the subsequent switch are one reversible
// change, backed by PostgreSQL (plan 4.1.1.3 W2).

import { closeSync, fsyncSync, openSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { PgDb, PgQueryable } from "../../store/postgres";
import { SIGN_IN_PART } from "../command-routes";
import { CONFIG_LOCK_FOLDER, dataPaths, type DataPaths } from "../config";
import { openRpePostgres } from "../postgres";
import { operationRoot } from "./operation";
import { fragment, owns, publish, publishOwned, requireFact, unchanged, type Receipt } from "./unit";
import { takeFolderLock, type LockHolder } from "../data-folder";
import { oneFileAtATime } from "../disk";
import { sha256 } from "../build-statement";
import { isRecord, type JsonValue } from "../../shared/json";

export interface PriorState {
  name: string;
  identity: string;
  enabled: boolean;
  active: boolean;
  invocation: string;
  pid: number;
}

export interface Cutover {
  owner: string;
  prior?: PriorState;
  stopping?: boolean;
  disabling?: boolean;
  qualified?: boolean;
  launch?: {
    owner: LockHolder;
    lease: string;
    marker?: string;
    departed?: { invocation: string; boot: string };
    id: string;
    generation: string;
    starts: number;
    process?: { invocation: string; pid: number };
    stopped?: string;
  };
  admission?: { owner: LockHolder; lease: string; open: boolean };
  committed?: { config: string; settings: string | null; source: string; pre: string };
  returning?: "preparing" | "prior" | "responder" | "verified";
  resumed?: PriorState;
  candidate?: { invocation: string; pid: number; boot: string };
  marks: { id: string; identity: string }[];
  snapshot?: Snapshot;
}

interface Snapshot {
  id: string;
  at: string;
  digest: string;
  config?: Receipt;
  converted?: boolean;
  settings?: Receipt;
  cap?: Receipt;
  login?: Receipt;
  rows?: string;
  guard?: string;
}

interface Key {
  hash: string;
  last4: string;
  made: number;
  taken: number;
  models: string | null;
}

async function rows(db: PgQueryable, user: string, at: string) {
  const keys = await db.all<Key>(
    'SELECT hash, last4, made, taken, models FROM provider_key WHERE "user" = $1 ORDER BY made ASC, hash ASC',
    [user],
  );
  const record = await db.get<{ record: string }>(
    'SELECT record FROM migration_swap WHERE "user" = $1 AND at = $2',
    [user, at],
  );
  return { keys, record };
}

interface Local {
  config: string | null;
  settings?: string | null;
  login: string;
  database: string;
  rows: Awaited<ReturnType<typeof rows>>;
}

const digest = (value: unknown) => sha256(JSON.stringify(value));
const part = (id: string) => "cutover-" + id;

function secrets(paths: DataPaths) {
  const file = fragment(paths.secrets);
  if (!file) return { file, parts: {} as Record<string, JsonValue> };
  let doc: unknown;
  try { doc = JSON.parse(file.text); }
  catch { throw new Error("Cannot read the secrets file."); }
  requireFact(isRecord(doc) && doc.v === 1 && isRecord(doc.parts));
  return { file, parts: doc.parts as Record<string, JsonValue> };
}

function encode(parts: Record<string, JsonValue>) {
  return JSON.stringify({ v: 1, parts }, null, 2) + "\n";
}

function backup(data: string, id: string) {
  requireFact(/^[0-9a-f]{32}$/.test(id));
  return join(operationRoot(data), part(id));
}

function witness(saved: Snapshot) {
  requireFact(/^[0-9a-f]{32}$/.test(saved.id));
  return "cutover_" + saved.id;
}

async function watch(db: PgQueryable, saved: Snapshot, user: string) {
  const name = witness(saved);
  await db.exec(`CREATE TABLE ${name} ("user" TEXT, at TEXT, dirty BIGINT)`);
  await db.run(`INSERT INTO ${name} ("user", at, dirty) VALUES ($1, $2, 0)`, [user, saved.at]);
  for (const table of ["provider_key", "migration_swap"]) {
    const fnName = `${name}_${table}_fn`;
    const cond = table === "migration_swap"
      ? `("user" = OLD."user" AND at = OLD.at) OR ("user" = NEW."user" AND at = NEW.at)`
      : `"user" = OLD."user" OR "user" = NEW."user"`;
    const insCond = table === "migration_swap"
      ? `"user" = NEW."user" AND at = NEW.at`
      : `"user" = NEW."user"`;
    const delCond = table === "migration_swap"
      ? `"user" = OLD."user" AND at = OLD.at`
      : `"user" = OLD."user"`;
    await db.exec(`
      CREATE OR REPLACE FUNCTION ${fnName}() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          UPDATE ${name} SET dirty = 1 WHERE ${insCond};
          RETURN NEW;
        ELSIF TG_OP = 'DELETE' THEN
          UPDATE ${name} SET dirty = 1 WHERE ${delCond};
          RETURN OLD;
        ELSE
          UPDATE ${name} SET dirty = 1 WHERE ${cond};
          RETURN NEW;
        END IF;
      END;
      $$;
      CREATE TRIGGER ${name}_${table}_insert AFTER INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fnName}();
      CREATE TRIGGER ${name}_${table}_update AFTER UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fnName}();
      CREATE TRIGGER ${name}_${table}_delete AFTER DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fnName}();
    `);
  }
  saved.guard = await schema(db, name);
}

async function schema(db: PgQueryable, name: string) {
  const tables = await db.all<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1",
    [name],
  );
  const triggers = await db.all<{ tgname: string }>(
    "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE $1 ORDER BY tgname",
    [`${name}_%`],
  );
  requireFact(tables.length === 1 && triggers.length === 6);
  return digest({ tables, triggers });
}

async function checkRows(db: PgQueryable, saved: Snapshot, user: string) {
  const name = witness(saved);
  requireFact(
    saved.guard === (await schema(db, name))
      && !!(await db.get(`SELECT 1 FROM ${name} WHERE "user" = $1 AND at = $2 AND dirty = 0`, [user, saved.at]))
      && digest(await rows(db, user, saved.at)) === saved.rows,
  );
}

async function unwatch(db: PgQueryable, saved: Snapshot) {
  const name = witness(saved);
  const exists = await db.get(
    "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1",
    [name],
  );
  if (!exists) return;
  requireFact((await schema(db, name)) === saved.guard);
  for (const table of ["provider_key", "migration_swap"]) {
    for (const event of ["insert", "update", "delete"]) {
      await db.exec(`DROP TRIGGER IF EXISTS ${name}_${table}_${event} ON ${table}`);
    }
    await db.exec(`DROP FUNCTION IF EXISTS ${name}_${table}_fn()`);
  }
  await db.exec(`DROP TABLE IF EXISTS ${name}`);
}

async function databaseIdentity(db: PgQueryable): Promise<string> {
  const row = await db.get<{ id: string }>(
    "SELECT current_database() || '/' || oid::text AS id FROM pg_database WHERE datname = current_database()",
  );
  requireFact(!!row?.id);
  return row!.id;
}

export async function serialized<T>(paths: DataPaths, waitMs: number, run: () => Promise<T>) {
  const lock = await takeFolderLock(join(paths.root, CONFIG_LOCK_FOLDER), "migration", { waitMs });
  try { return await oneFileAtATime(paths.globalConfig, run); }
  finally { lock.release(); }
}

export async function snapshot(
  paths: DataPaths,
  db: PgDb,
  user: string,
  at: string,
  cut: Cutover,
  checkpoint: () => void,
  convert: (text: string) => string,
) {
  const id = crypto.randomUUID().replaceAll("-", "");
  const config = fragment(paths.config);
  const global = fragment(paths.globalConfig);
  const next = convert(global?.text ?? "");
  const { file, parts } = secrets(paths);
  const prior = parts[SIGN_IN_PART] ?? null;
  requireFact((prior === null || (isRecord(prior) && prior.user === user)) && !Object.hasOwn(parts, part(id)));
  const dbId = await databaseIdentity(db);
  const before: Local = { config: config?.text ?? null, login: digest(prior), database: dbId, rows: await rows(db, user, at) };
  if (next !== (global?.text ?? "")) before.settings = global?.text ?? null;
  const saved: Snapshot = { id, at, digest: digest(before), converted: before.settings !== undefined };
  cut.snapshot = saved;
  checkpoint();
  publish(backup(paths.root, id), null, JSON.stringify(before), 0o600);
  const fd = openSync(operationRoot(paths.root), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  return async (text: string, login: JsonValue | undefined, change: (tx: PgQueryable) => Promise<void> | void) => {
    unchanged(paths.config, config);
    unchanged(paths.globalConfig, global);
    unchanged(paths.secrets, file);
    await db.tx(async (tx) => {
      requireFact((await databaseIdentity(tx)) === before.database && digest(await rows(tx, user, at)) === digest(before.rows));
      await change(tx);
      saved.rows = digest(await rows(tx, user, at));
      await watch(tx, saved, user);
      checkpoint();
    });
    if (login !== undefined && digest(login) !== before.login) {
      requireFact(isRecord(login) && login.user === user);
      if (prior !== null) parts[part(id)] = prior;
      parts[SIGN_IN_PART] = login;
      publishOwned(paths.secrets, file, encode(parts), (receipt) => {
        saved.login = receipt;
        checkpoint();
      });
    }
    if (saved.converted) publishOwned(paths.globalConfig, global, next, (receipt) => {
      saved.settings = receipt;
      checkpoint();
    });
    if (text !== before.config) publishOwned(paths.config, config, text, (receipt) => {
      saved.config = receipt;
      checkpoint();
    });
  };
}

async function original(paths: DataPaths, db: PgQueryable, saved: Snapshot) {
  const file = fragment(backup(paths.root, saved.id));
  if (!file) return null;
  requireFact(!(file.mode & 0o077));
  const before: Local = JSON.parse(file.text);
  requireFact(digest(before) === saved.digest && (await databaseIdentity(db)) === before.database);
  return before;
}

export async function forget(data: string, c?: Cutover, existingDb?: PgDb) {
  const saved = c?.snapshot;
  if (!saved) return;
  const paths = dataPaths(data);
  const file = backup(data, saved.id);
  const held = fragment(file);
  const ownedPg = existingDb ? null : await openRpePostgres({ dataDir: paths.root });
  const db = existingDb ?? ownedPg!.db;
  try {
    const before = await original(paths, db, saved);
    if (!before) return;
    if (saved.guard) {
      await db.tx(async (tx) => { await unwatch(tx, saved); });
    }
    const store = secrets(paths);
    const key = part(saved.id);
    if (Object.hasOwn(store.parts, key)) {
      requireFact(saved.login && digest(store.parts[key]) === before.login);
      delete store.parts[key];
      publish(paths.secrets, store.file, encode(store.parts), 0o600);
    }
    unchanged(file, held);
    unlinkSync(file);
  } finally {
    await ownedPg?.close();
  }
}

export async function written(data: string, user: string, saved: Snapshot, existingDb?: PgDb) {
  const paths = dataPaths(data);
  const ownedPg = existingDb ? null : await openRpePostgres({ dataDir: paths.root });
  const db = existingDb ?? ownedPg!.db;
  try {
    const before = await original(paths, db, saved);
    requireFact(before);
    const config = fragment(paths.config);
    if (saved.converted) requireFact(owns(fragment(paths.globalConfig), saved.cap ?? saved.settings));
    requireFact(saved.config ? owns(config, saved.config) : (config?.text ?? null) === before.config);
    const { file, parts } = secrets(paths);
    requireFact(saved.login ? owns(file, saved.login) : digest(parts[SIGN_IN_PART] ?? null) === before.login);
    await db.tx(async (tx) => { await checkRows(tx, saved, user); }, { readOnly: true });
  } finally {
    await ownedPg?.close();
  }
}

export async function putBack(data: string, user: string, saved: Snapshot, existingDb?: PgDb) {
  const paths = dataPaths(data);
  const ownedPg = existingDb ? null : await openRpePostgres({ dataDir: paths.root });
  const db = existingDb ?? ownedPg!.db;
  try {
    const before = await original(paths, db, saved);
    const config = fragment(paths.config);
    const { file, parts } = secrets(paths);
    const key = part(saved.id);
    const login = parts[SIGN_IN_PART] ?? null;
    const global = fragment(paths.globalConfig);
    if (!before) {
      requireFact(!Object.hasOwn(parts, key) && digest({
        config: config?.text ?? null,
        login: digest(login),
        database: await databaseIdentity(db),
        rows: await rows(db, user, saved.at),
        ...(saved.converted ? { settings: global?.text ?? null } : {}),
      }) === saved.digest);
      return;
    }
    const restoreSettings = before.settings !== undefined && (global?.text ?? null) !== before.settings;
    requireFact(!restoreSettings || owns(global, saved.settings) || owns(global, saved.cap));
    const restoreConfig = (config?.text ?? null) !== before.config;
    const restoreLogin = digest(login) !== before.login && login !== null;
    requireFact(!restoreConfig || owns(config, saved.config));
    requireFact(!restoreLogin || (owns(file, saved.login) && digest(parts[key] ?? null) === before.login));
    await db.tx(async (tx) => {
      const current = digest(await rows(tx, user, saved.at));
      if (current === digest(before.rows)) return;
      await checkRows(tx, saved, user);
      await unwatch(tx, saved);
      await tx.run('DELETE FROM provider_key WHERE "user" = $1', [user]);
      for (const k of before.rows.keys) {
        await tx.run(
          'INSERT INTO provider_key ("user", hash, last4, made, taken, models) VALUES ($1, $2, $3, $4, $5, $6)',
          [user, k.hash, k.last4, k.made, k.taken, k.models],
        );
      }
      await tx.run('DELETE FROM migration_swap WHERE "user" = $1 AND at = $2', [user, saved.at]);
      const record = before.rows.record;
      if (record) {
        await tx.run(
          'INSERT INTO migration_swap ("user", at, record) VALUES ($1, $2, $3)',
          [user, saved.at, record.record],
        );
      }
      requireFact(digest(await rows(tx, user, saved.at)) === digest(before.rows));
    });
    if (restoreLogin || Object.hasOwn(parts, key)) {
      requireFact(saved.login && digest(parts[key] ?? null) === before.login);
      if (restoreLogin) {
        if (parts[key] === undefined) delete parts[SIGN_IN_PART];
        else parts[SIGN_IN_PART] = parts[key];
      }
      delete parts[key];
      publish(paths.secrets, file, encode(parts), 0o600);
    }
    if (restoreSettings) {
      unchanged(paths.globalConfig, global);
      if (before.settings === null) unlinkSync(paths.globalConfig);
      else publish(paths.globalConfig, global, before.settings!, 0o600);
    }
    if (restoreConfig) {
      unchanged(paths.config, config);
      if (before.config === null) unlinkSync(paths.config);
      else publish(paths.config, config, before.config, 0o600);
    }
    requireFact((fragment(paths.config)?.text ?? null) === before.config
      && digest(secrets(paths).parts[SIGN_IN_PART] ?? null) === (login === null ? digest(null) : before.login));
  } finally {
    await ownedPg?.close();
  }
}
