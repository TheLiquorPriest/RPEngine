// A real import and its backup stand on their own. The account, keys and
// going-back record published by the subsequent switch are one reversible
// change. Never snapshot other users, the monitor identity or the whole DB.
import { Database } from "bun:sqlite";
import { closeSync, fsyncSync, openSync, lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { everyConnection, markConnection, type LumiverseCall } from "../adapter/lumiverse/install-calls";
import { rpeMarked, RPE_MARK_KEY } from "../adapter/lumiverse/pipe-wire";
import { SIGN_IN_PART } from "../app/command-routes";
import { CONFIG_LOCK_FOLDER, dataPaths, type DataPaths } from "../app/config";
import { operationRoot } from "../app/recovery/operation";
import { fragment, owns, publish, publishOwned, requireFact, unchanged, type Receipt } from "../app/recovery/unit";
import { takeFolderLock, type LockHolder } from "../app/data-folder";
import { oneFileAtATime } from "../app/disk";
import { sha256 } from "../app/build-statement";
import { hashJson } from "../shared/hash";
import { isRecord, type JsonValue } from "../shared/json";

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
  rowid: number;
  hash: string;
  last4: string;
  made: number;
  taken: number;
  models: string | null;
}

function rows(db: Database, user: string, at: string) {
  return {
    keys: db.query<Key, [string]>("SELECT rowid,hash,last4,made,taken,models FROM provider_key WHERE user=? ORDER BY rowid").all(user),
    record: db.query<{ rowid: number; record: string }, [string, string]>("SELECT rowid, record FROM migration_swap WHERE user=? AND at=?").get(user, at),
  };
}

interface Local {
  config: string | null;
  settings?: string | null;
  login: string;
  database: string;
  rows: ReturnType<typeof rows>;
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

// Rowids can be reused, and even an UPDATE to the same value is another
// writer. A transaction-local readback alone cannot see either after a crash.
// Keep a write witness in the same database until undo or confirmation.
// Its only inputs are the operation id and the selected account and record.
function witness(saved: Snapshot) {
  requireFact(/^[0-9a-f]{32}$/.test(saved.id));
  return "cutover_" + saved.id;
}

function watch(db: Database, saved: Snapshot, user: string) {
  const name = witness(saved);
  db.run(`CREATE TABLE ${name} (user TEXT, at TEXT, dirty INTEGER)`);
  db.run(`INSERT INTO ${name} VALUES (?,?,0)`, [user, saved.at]);
  for (const table of ["provider_key", "migration_swap"]) {
    for (const event of ["INSERT", "UPDATE", "DELETE"]) {
      const refs = event === "INSERT" ? ["NEW"] : event === "DELETE" ? ["OLD"] : ["OLD", "NEW"];
      const when = refs.map(ref => `(user=${ref}.user` + (table === "migration_swap" ? ` AND at=${ref}.at` : "") + ")").join(" OR ");
      db.run(`CREATE TRIGGER ${name}_${table}_${event} AFTER ${event} ON ${table}
        BEGIN UPDATE ${name} SET dirty=1 WHERE ${when}; END`);
    }
  }
  saved.guard = schema(db, name);
}

function schema(db: Database, name: string) {
  const objects = db.query("SELECT sql FROM sqlite_master WHERE name=? OR name GLOB ? ORDER BY name").all(name, name + "_*");
  requireFact(objects.length === 7);
  return digest(objects);
}

function checkRows(db: Database, saved: Snapshot, user: string) {
  const name = witness(saved);
  requireFact(saved.guard === schema(db, name) &&
    db.query(`SELECT 1 FROM ${name} WHERE user=? AND at=? AND dirty=0`).get(user, saved.at) &&
    digest(rows(db, user, saved.at)) === saved.rows);
}

function unwatch(db: Database, saved: Snapshot) {
  const name = witness(saved);
  if (!db.query("SELECT 1 FROM sqlite_master WHERE name=?").get(name)) return;
  requireFact(schema(db, name) === saved.guard);
  for (const table of ["provider_key", "migration_swap"])
    for (const event of ["INSERT", "UPDATE", "DELETE"]) db.run(`DROP TRIGGER ${name}_${table}_${event}`);
  db.run(`DROP TABLE ${name}`);
}

function database(paths: DataPaths) {
  const stat = lstatSync(paths.database, { bigint: true });
  requireFact(stat.isFile());
  return stat.dev + "/" + stat.ino;
}

export async function serialized<T>(paths: DataPaths, waitMs: number, run: () => Promise<T>) {
  const lock = await takeFolderLock(join(paths.root, CONFIG_LOCK_FOLDER), "migration", { waitMs });
  try { return await oneFileAtATime(paths.globalConfig, run); }
  finally { lock.release(); }
}

// The caller holds both writer locks. Seal each intent before its effect.
// Read back rows inside the same IMMEDIATE transaction, never after unlocking.
export function snapshot(paths: DataPaths, db: Database, user: string, at: string, cut: Cutover, checkpoint: () => void,
  convert: (text: string) => string) {
  const id = crypto.randomUUID().replaceAll("-", "");
  const config = fragment(paths.config);
  const global = fragment(paths.globalConfig);
  const next = convert(global?.text ?? "");
  const { file, parts } = secrets(paths);
  const prior = parts[SIGN_IN_PART] ?? null;
  requireFact((prior === null || isRecord(prior) && prior.user === user) && !Object.hasOwn(parts, part(id)));
  const before: Local = { config: config?.text ?? null, login: digest(prior), database: database(paths), rows: rows(db, user, at) };
  if (next !== (global?.text ?? "")) before.settings = global?.text ?? null;
  const saved: Snapshot = { id, at, digest: digest(before), converted: before.settings !== undefined };
  cut.snapshot = saved;
  checkpoint();
  publish(backup(paths.root, id), null, JSON.stringify(before), 0o600);
  const fd = openSync(operationRoot(paths.root), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  return (text: string, login: JsonValue | undefined, change: () => void) => {
    unchanged(paths.config, config);
    unchanged(paths.globalConfig, global);
    unchanged(paths.secrets, file);
    db.transaction(() => {
      requireFact(database(paths) === before.database && digest(rows(db, user, at)) === digest(before.rows));
      change();
      saved.rows = digest(rows(db, user, at));
      watch(db, saved, user);
      checkpoint();
    }).immediate();
    if (login !== undefined && digest(login) !== before.login) {
      requireFact(isRecord(login) && login.user === user);
      if (prior !== null) parts[part(id)] = prior;
      parts[SIGN_IN_PART] = login;
      publishOwned(paths.secrets, file, encode(parts), receipt => {
        saved.login = receipt;
        checkpoint();
      });
    }
    if (saved.converted) publishOwned(paths.globalConfig, global, next, receipt => {
      saved.settings = receipt;
      checkpoint();
    });
    if (text !== before.config) publishOwned(paths.config, config, text, receipt => {
      saved.config = receipt;
      checkpoint();
    });
  };
}

function original(paths: DataPaths, saved: Snapshot) {
  const file = fragment(backup(paths.root, saved.id));
  if (!file) return null;
  requireFact(!(file.mode & 0o077));
  const before: Local = JSON.parse(file.text);
  requireFact(digest(before) === saved.digest && database(paths) === before.database);
  return before;
}

export function forget(data: string, c?: Cutover) {
  const saved = c?.snapshot;
  if (!saved) return;
  const paths = dataPaths(data);
  const file = backup(data, saved.id);
  const held = fragment(file);
  const before = original(paths, saved);
  if (!before) return;
  if (saved.guard) {
    const db = new Database(paths.database, { readwrite: true });
    try { db.transaction(() => unwatch(db, saved)).immediate(); }
    finally { db.close(); }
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
}

export function written(data: string, user: string, saved: Snapshot) {
  const paths = dataPaths(data);
  const before = original(paths, saved);
  requireFact(before);
  const config = fragment(paths.config);
  if (saved.converted) requireFact(owns(fragment(paths.globalConfig), saved.cap ?? saved.settings));
  requireFact(saved.config ? owns(config, saved.config) : (config?.text ?? null) === before.config);
  const { file, parts } = secrets(paths);
  requireFact(saved.login ? owns(file, saved.login) : digest(parts[SIGN_IN_PART] ?? null) === before.login);
  const db = new Database(paths.database, { readonly: true });
  try { db.transaction(() => checkRows(db, saved, user))(); }
  finally { db.close(); }
}

// Never replace an intervening write. A retry can observe a partially
// completed restoration. Withdrawing a sign-in never resurrects it.
export function putBack(data: string, user: string, saved: Snapshot) {
  const paths = dataPaths(data);
  const before = original(paths, saved);
  const config = fragment(paths.config);
  const { file, parts } = secrets(paths);
  const key = part(saved.id);
  const login = parts[SIGN_IN_PART] ?? null;
  const db = new Database(paths.database, { readwrite: true });
  try {
    const global = fragment(paths.globalConfig);
    if (!before) {
      requireFact(!Object.hasOwn(parts, key) && digest({ config: config?.text ?? null, login: digest(login),
        database: database(paths), rows: rows(db, user, saved.at), ...(saved.converted ? { settings: global?.text ?? null } : {}) }) === saved.digest);
      return;
    }
    const restoreSettings = before.settings !== undefined && (global?.text ?? null) !== before.settings;
    requireFact(!restoreSettings || owns(global, saved.settings) || owns(global, saved.cap));
    const restoreConfig = (config?.text ?? null) !== before.config;
    const restoreLogin = digest(login) !== before.login && login !== null;
    requireFact(!restoreConfig || owns(config, saved.config));
    requireFact(!restoreLogin || owns(file, saved.login) && digest(parts[key] ?? null) === before.login);
    db.transaction(() => {
      const current = digest(rows(db, user, saved.at));
      if (current === digest(before.rows)) return;
      checkRows(db, saved, user);
      unwatch(db, saved);
      db.run("DELETE FROM provider_key WHERE user=?", [user]);
      for (const k of before.rows.keys) db.run("INSERT INTO provider_key(rowid,user,hash,last4,made,taken,models) VALUES (?,?,?,?,?,?,?)",
        [k.rowid, user, k.hash, k.last4, k.made, k.taken, k.models]);
      db.run("DELETE FROM migration_swap WHERE user=? AND at=?", [user, saved.at]);
      const record = before.rows.record;
      if (record) db.run("INSERT INTO migration_swap(rowid,user,at,record) VALUES (?,?,?,?)", [record.rowid, user, saved.at, record.record]);
      requireFact(digest(rows(db, user, saved.at)) === digest(before.rows));
    }).immediate();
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
    requireFact((fragment(paths.config)?.text ?? null) === before.config &&
      digest(secrets(paths).parts[SIGN_IN_PART] ?? null) === (login === null ? digest(null) : before.login));
  } finally { db.close(); }
}

export async function connectionState(call: LumiverseCall, id: string) {
  const found = (await everyConnection(call)).filter(profile => profile.id === id);
  requireFact(found.length === 1);
  const { metadata, ...profile } = found[0]!;
  const marked = rpeMarked(metadata);
  requireFact(marked || !Object.hasOwn(metadata, RPE_MARK_KEY));
  return { identity: hashJson(profile), marked };
}

export async function verifyMark(call: LumiverseCall, id: string, identity: string, on: boolean) {
  const state = await connectionState(call, id);
  requireFact(state.identity === identity);
  if (state.marked === on) return;
  // A lost PUT answer is ambiguous. Read the same connection again.
  await markConnection(call, id, on).catch(() => {});
  const after = await connectionState(call, id);
  requireFact(after.identity === identity && after.marked === on);
}
