// A real import and its backup stand on their own. The account, keys and
// going-back record published by the subsequent switch are one reversible
// change. Never snapshot other users, the monitor identity or the whole DB.
import { Database } from "bun:sqlite";
import { closeSync, fsyncSync, openSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { everyConnection, markConnection, type LumiverseCall } from "../adapter/lumiverse/install-calls";
import { rpeMarked, RPE_MARK_KEY } from "../adapter/lumiverse/pipe-wire";
import { SIGN_IN_PART } from "../app/command-routes";
import { dataPaths } from "../app/config";
import { operationRoot } from "../app/recovery/operation";
import { fragment, publish, requireFact, unchanged } from "../app/recovery/unit";
import { SecretsFile } from "../app/secrets";
import { hashJson } from "../shared/hash";
import type { JsonValue } from "../shared/json";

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
  candidate?: { invocation: string; pid: number; boot: string };
  marks: { id: string; identity: string }[];
  snapshot?: { id: string; at: string; digest: string; written?: Record<keyof Local, string> };
}

interface Key {
  hash: string;
  last4: string;
  made: number;
  taken: number;
  models: string | null;
}

function rows(db: Database, user: string, at: string) {
  return {
    keys: db.query<Key, [string]>("SELECT hash,last4,made,taken,models FROM provider_key WHERE user=? ORDER BY rowid").all(user),
    record: db.query<{ record: string }, [string, string]>("SELECT record FROM migration_swap WHERE user=? AND at=?").get(user, at)?.record ?? null,
  };
}

interface Local {
  config: string | null;
  login: JsonValue;
  rows: ReturnType<typeof rows>;
}

async function local(data: string, user: string, at: string): Promise<Local> {
  const p = dataPaths(data);
  const db = new Database(p.database, { readonly: true });
  try {
    return { config: fragment(p.config)?.text ?? null, login: await new SecretsFile(p.secrets).read(SIGN_IN_PART), rows: rows(db, user, at) };
  } finally { db.close(); }
}

function backup(data: string, id: string) {
  requireFact(/^[0-9a-f]{32}$/.test(id));
  return join(operationRoot(data), "cutover-" + id);
}

export async function snapshot(data: string, user: string, at: string) {
  const id = crypto.randomUUID().replaceAll("-", "");
  const before = await local(data, user, at);
  publish(backup(data, id), null, JSON.stringify(before), 0o600);
  const fd = openSync(operationRoot(data), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  return { id, at, digest: hashJson(before) };
}

export function forget(data: string, c?: Cutover) {
  if (!c?.snapshot) return;
  const file = backup(data, c.snapshot.id);
  const held = fragment(file);
  if (!held) return;
  requireFact(hashJson(JSON.parse(held.text)) === c.snapshot.digest);
  unchanged(file, held);
  unlinkSync(file);
}

export async function written(data: string, user: string, at: string) {
  const state = await local(data, user, at);
  return { config: hashJson(state.config), login: hashJson(state.login), rows: hashJson(state.rows) };
}

// The caller owns the data folder and has proved the candidate stopped.
// Refuse an intervening change. A second attempt can see each part already
// restored if the first process died between the three publications.
export async function putBack(data: string, user: string, saved: NonNullable<Cutover["snapshot"]>) {
  const p = dataPaths(data);
  const copy = fragment(backup(data, saved.id));
  if (!copy) {
    // A process can die after retiring its undo file but before unlinking
    // the transition. Only an independently verified restoration can pass.
    requireFact(hashJson(await local(data, user, saved.at)) === saved.digest);
    return;
  }
  requireFact(!(copy.mode & 0o077));
  const before: Local = JSON.parse(copy.text);
  requireFact(hashJson(before) === saved.digest);
  const current = await local(data, user, saved.at);
  for (const key of ["config", "login", "rows"] as const)
    requireFact(hashJson(current[key]) === hashJson(before[key]) || hashJson(current[key]) === saved.written?.[key]);
  if (hashJson(current.rows) !== hashJson(before.rows)) {
    const db = new Database(p.database, { readwrite: true });
    try {
      db.transaction(() => {
        requireFact(hashJson(rows(db, user, saved.at)) === saved.written?.rows);
        db.run("DELETE FROM provider_key WHERE user=?", [user]);
        for (const k of before.rows.keys) db.run("INSERT INTO provider_key(user,hash,last4,made,taken,models) VALUES (?,?,?,?,?,?)",
          [user, k.hash, k.last4, k.made, k.taken, k.models]);
        db.run("DELETE FROM migration_swap WHERE user=? AND at=?", [user, saved.at]);
        if (before.rows.record !== null) db.run("INSERT INTO migration_swap(user,at,record) VALUES (?,?,?)", [user, saved.at, before.rows.record]);
        requireFact(hashJson(rows(db, user, saved.at)) === hashJson(before.rows));
      }).immediate();
    } finally { db.close(); }
  }
  if (hashJson(current.login) !== hashJson(before.login)) await new SecretsFile(p.secrets).write(SIGN_IN_PART, before.login);
  if (current.config !== before.config) {
    const file = fragment(p.config);
    requireFact((file?.text ?? null) === current.config);
    if (before.config === null) unlinkSync(p.config);
    else publish(p.config, file, before.config, file?.mode ?? 0o600);
  }
  requireFact(hashJson(await local(data, user, saved.at)) === saved.digest);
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
