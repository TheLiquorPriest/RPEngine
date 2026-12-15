// Harness 35. Cleanup reads only producer-attested reverse indexes. Digest
// equality, user input and serialized bodies are never evidence of location.
import type { Database } from "bun:sqlite";

const sources = [
  "evidence_revision", "evidence_head", "evidence_edge", "evidence_audience", "evidence_stale",
  "dependency", "delivery", "evidence_cut", "event_inbox", "effect_intent", "effect_receipt",
  "effect_member", "effect_reversal", "effect_fence", "effect_pin", "event_outbox", "event_ack",
];
// A refusal has no source links. Its identity must still travel with a full backup.
const records = [...sources, "effect_refusal", "evidence_retention", "evidence_peer", "evidence_unplaced"];

const triggers = ["evidence_revision", "evidence_edge", "dependency", "delivery", "evidence_cut",
  "event_inbox", "effect_intent", "effect_receipt"].map(table => "retain_" + table);
for (const table of ["evidence_peer", "evidence_retention"]) triggers.push("lost_" + table, "changed_" + table);
const layouts = new WeakMap<Database, { version: number; state: "absent" | "partial" | "complete" }>();

/** Missing tables in a restored store must never be interpreted as empty ledgers. */
export function retainedSchema(db: Database): "absent" | "partial" | "complete" {
  const version = db.query<{ schema_version: number }, []>("PRAGMA schema_version").get()?.schema_version;
  if (version === undefined) return "partial";
  const cached = layouts.get(db);
  if (cached?.version === version) return cached.state;
  const n = db.query<{ n: number }, []>(
    `SELECT count(*) AS n FROM sqlite_schema WHERE (type='table' AND name IN ('${records.join("','")}'))
      OR (type='trigger' AND name IN ('${triggers.join("','")}')) OR (type='index' AND name='retention_item')`,
  ).get()?.n;
  const missing = n === 0 && db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='migration'").get()
    && db.query("SELECT 1 FROM migration WHERE area='harness' AND version=35 LIMIT 1").get();
  const state = n === 0 && !missing ? "absent" : n === records.length + triggers.length + 1 ? "complete" : "partial";
  if (!db.inTransaction) layouts.set(db, { version, state });
  return state;
}

// turn, run and job name database rows. Include each physical session root
// separately for disk dependencies, or files for indivisible shared files.
export type SourceLocation = { chat: string | undefined } & (
  | { kind: "scope" | "notes" | "suggestions" | "files" }
  | { kind: "turn" | "session" | "job" | "run"; item: string }
);

export function unplaced(db: Database, user: string): boolean {
  return retainedSchema(db) !== "complete" || !!db.query("SELECT 1 FROM evidence_unplaced WHERE user=? LIMIT 1").get(user);
}

// R has one queued writer per database. Enter before the final synchronous
// recheck, and keep new provenance out until asynchronous deletion settles.
// A forget can call clearForgotten within the outer prune.
const cleaning = new WeakMap<Database, Map<string, number>>();

export function removing(db: Database, user: string): boolean {
  return !!cleaning.get(db)?.has(user);
}

export async function duringCleanup<T>(db: Database, user: string, remove: () => Promise<T>): Promise<T> {
  const users = cleaning.get(db) ?? new Map<string, number>();
  cleaning.set(db, users);
  users.set(user, (users.get(user) ?? 0) + 1);
  try { return await remove(); }
  finally {
    const left = (users.get(user) ?? 1) - 1;
    if (left) users.set(user, left);
    else users.delete(user);
  }
}

export function retainedSources(db: Database, user: string, chat: string | undefined,
  kind?: SourceLocation["kind"], item?: string): boolean {
  const schema = retainedSchema(db);
  if (schema !== "complete") return schema === "partial";
  if (unplaced(db, user)) return true;
  const origin = chat ?? "";
  const prefix = "SELECT 1 FROM evidence_retention WHERE user=? AND origin=?";
  if (!kind) return !!db.query(prefix + " LIMIT 1").get(user, origin);
  if (db.query(prefix + " AND kind='scope' LIMIT 1").get(user, origin)) return true;
  if (item === undefined) return !!db.query(prefix + " AND kind=? LIMIT 1").get(user, origin, kind);
  return !!db.query(prefix + " AND kind=? AND item=? LIMIT 1").get(user, origin, kind, item);
}

// A forgotten talk and its job links are keyed by account, with no chat
// column. A different callback scope must never authorize dropping them.
export function retainedLink(db: Database, user: string, kind: "session" | "job", id: string): boolean {
  const schema = retainedSchema(db);
  if (schema !== "complete") return schema === "partial";
  return unplaced(db, user) || !!db.query(
    "SELECT 1 FROM evidence_retention WHERE user=? AND kind=? AND item=? LIMIT 1").get(user, kind, id);
}

// Pin the actual rows selected by the existing expiry indexes, including
// chatless runs. An unplaced record makes absence unprovable for this user.
export function expiryFilter(db: Database, user: string, table: "job" | "call" | "agent_sent" | "turn_prompt" | "own_job"): string {
  const schema = retainedSchema(db);
  if (schema === "absent") return "";
  if (schema === "partial" || unplaced(db, user)) return " AND 0";
  const where = `SELECT 1 FROM evidence_retention p WHERE p.user=${table}.user`;
  if (table === "own_job") {
    return ` AND NOT EXISTS(${where} AND p.kind='session' AND p.item=own_job.session)
      AND NOT EXISTS(${where} AND p.kind='job' AND p.item=own_job.job)`;
  }
  const origin = `p.origin=coalesce(${table}.chat,'')`;
  const scope = ` AND NOT EXISTS(${where} AND ${origin} AND p.kind='scope')`;
  const keep = (kind: string, column: string) =>
    ` AND NOT EXISTS(${where} AND ${origin} AND p.kind='${kind}' AND p.item=${table}.${column})`;
  if (table === "job") return scope + keep("job", "id") + keep("turn", "turn");
  if (table === "turn_prompt") return scope + keep("turn", "turn");
  return scope + keep("turn", "turn") + keep("run", "run") + keep("job", "job");
}

/** A whole database can only be archived for its owner. Use two index ranges
 * instead of scanning for an unequal user, and never return an account id. */
export function retainedBackup(db: Database, owner: string | null): boolean {
  const schema = retainedSchema(db);
  if (schema === "partial") throw new Error("unavailable");
  if (schema === "absent") return false;
  let present = false;
  for (const table of records) {
    const row = db.query<{ mine: number; other: number }, [string]>(
      `SELECT EXISTS(SELECT 1 FROM ${table} WHERE user=?1) AS mine,
        EXISTS(SELECT 1 FROM ${table} WHERE user<?1) OR EXISTS(SELECT 1 FROM ${table} WHERE user>?1) AS other`,
    ).get(owner ?? "");
    if (!row || row.other || (row.mine && !owner)) throw new Error("forbidden");
    if (row.mine) present = true;
  }
  if (owner && unplaced(db, owner)) throw new Error("unavailable");
  // An installation opened for another user may also carry their files and
  // account state even when their journal has no entry yet.
  if (present) for (const table of ["meta", "tree_chat"]) {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) continue;
    if (db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM ${table} WHERE user<?1)
      OR EXISTS(SELECT 1 FROM ${table} WHERE user>?1)`).get(owner)) throw new Error("forbidden");
  }
  return present;
}
