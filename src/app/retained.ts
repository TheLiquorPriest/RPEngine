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
const work = ["work_link", "work_interval", "work_claim"];
const indexes = ["evidence_cut_high", "evidence_from", "evidence_to", "evidence_audience_to", "evidence_frontier",
  "dependency_latest", "dependency_scene", "delivery_latest", "delivery_request", "inbox_work", "receipt_latest",
  "effect_open", "effect_exclusive", "effect_unpin", "outbox_reader", "outbox_work", "retention_item"];
const steps = [
  { version: 35, tables: records, triggers, indexes },
  { version: 36, tables: work, triggers: [...work.map(t => "retain_" + t), "reclaim_work"], indexes: ["work_by_attempt", "work_high"] },
  { version: 37, tables: ["dependency_choice"], triggers: ["retain_dependency_choice"],
    indexes: ["dependency_current", "dependency_beat", "dependency_required", "dependency_retention"] },
  { version: 38, tables: [], triggers: [], indexes: ["job_by_state"] },
  { version: 39, tables: ["trace_projection"], triggers: [], indexes: ["turn_ledger_speech_source"] },
  { version: 40, tables: ["talk_authorization"],
    triggers: ["retain_talk_authorization", "lost_talk_authorization", "immutable_talk_authorization"],
    indexes: ["talk_authorization_op", "talk_authorization_invocation"] },
  { version: 41, tables: [], triggers: [], indexes: ["job_by_chat"] },
  { version: 42, tables: [], triggers: [], indexes: ["approval_by_job"] },
  { version: 43, tables: ["work_issuance"], indexes: [], triggers: ["retain_work_issuance",
    "lost_work_issuance", "immutable_work_issuance", "unique_work_issuance"] },
];

type Layout = { version: number; state: "absent" | "partial" | "complete"; tables: string[] };
const layouts = new WeakMap<Database, Layout>();

// Step 39 rebuilds four primary keys and extends an existing speech table.
// Their names and most of their index names also exist before that step.
function scopedHistory(db: Database) {
  const key = db.query("SELECT 1 FROM pragma_table_info(?) WHERE name='trace_scope' AND pk>0");
  for (const table of ["call", "agent_sent", "turn_ledger_piece", "turn_ledger_call", "trace_projection"]) {
    if (!key.get(table)) return false;
  }
  const indexes = ["call_started", "call_chat", "call_turn", "call_dedup", "agent_sent_started",
    "agent_sent_turn", "turn_ledger_piece_turn", "turn_ledger_piece_id", "turn_ledger_call_turn"];
  return !!db.query(`SELECT 1 WHERE
    EXISTS(SELECT 1 FROM pragma_table_info('trace_projection') WHERE name='through')
    AND (SELECT count(*) FROM pragma_table_info('turn_ledger_speech') WHERE name IN ('trace_scope','source_seq'))=2
    AND (SELECT count(*) FROM sqlite_schema WHERE type='index' AND name IN ('${indexes.join("','")}'))=${indexes.length}
    AND EXISTS(SELECT 1 FROM pragma_index_info('call_dedup') WHERE name='trace_scope')`).get();
}

// Accept a genuine prefix during upgrade. A missing table, trigger, index or
// migration in a recorded prefix is not evidence of an empty store.
function layout(db: Database, inspect = false): Layout {
  const version = db.query<{ schema_version: number }, []>("PRAGMA schema_version").get()?.schema_version;
  if (version === undefined) throw new Error("unavailable");
  const cached = layouts.get(db);
  // Migration rows can change without a schema cookie change. Re-read them
  // for startup and backup, leaving the fast path for live cleanup queries.
  if (!inspect && cached?.version === version) return cached;
  const recorded = db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='migration'").get()
    ? new Set(db.query<{ version: number }, []>(
      "SELECT version FROM migration WHERE area='harness' AND version BETWEEN 35 AND 43").all().map(r => r.version)) : undefined;
  const result: Layout = { version, state: "absent", tables: [] };
  let ended = false;
  for (const step of steps) {
    const { tables, indexes, triggers } = step;
    const n = db.query<{ n: number }, []>(
      `SELECT count(*) AS n FROM sqlite_schema WHERE (type='table' AND name IN ('${tables.join("','")}'))
        OR (type='trigger' AND name IN ('${triggers.join("','")}')) OR (type='index' AND name IN ('${indexes.join("','")}'))`,
    ).get()?.n;
    // Fresh stores skip retired Work and Talk DDL. Existing tables still
    // participate in the integrity check and backup inventory.
    if (n === 0 && [36, 40, 43].includes(step.version) && recorded?.has(step.version)) continue;
    if (n === 0 && !recorded?.has(step.version)) {
      ended = true;
      continue;
    }
    if (ended || n !== tables.length + triggers.length + indexes.length || (recorded && !recorded.has(step.version)) ||
        (step.version === 38 && !db.query(`SELECT 1 FROM pragma_index_list('job') WHERE name='job_by_state' AND partial=0
          AND (SELECT group_concat(name, ',' ORDER BY seqno) FROM pragma_index_info('job_by_state'))='user,state'`).get()) ||
        (step.version === 39 && !scopedHistory(db)) ||
        (step.version === 41 && !db.query(`SELECT 1 FROM pragma_index_list('job') WHERE name='job_by_chat' AND partial=0 AND "unique"=0
          AND (SELECT group_concat(coalesce(name,'') || ':' || coll, ',' ORDER BY seqno)
            FROM pragma_index_xinfo('job_by_chat') WHERE key=1)='user:BINARY,chat:BINARY'`).get()) ||
        (step.version === 42 && !db.query(`SELECT 1 FROM pragma_index_list('approval') WHERE name='approval_by_job' AND partial=0 AND "unique"=0
          AND (SELECT group_concat(coalesce(name,'') || ':' || coll || ':' || "desc", ',' ORDER BY seqno)
            FROM pragma_index_xinfo('approval_by_job') WHERE key=1)='user:BINARY:0,chat:BINARY:0,turn:BINARY:0,job:BINARY:0,state:BINARY:0'`).get())) {
      result.state = "partial";
      break;
    }
    result.state = "complete";
    result.tables.push(...tables);
  }
  const inventory = ["retention_owner", "retention_store", "retention_alias", "retention_original"];
  const found = db.query<{ n: number }, []>(
    `SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('${inventory.join("','")}')`,
  ).get()?.n;
  const issued = recorded && db.query("SELECT 1 FROM migration WHERE area='retention' AND version=1").get();
  if (found) {
    // The creator uses a separate area starting at Harness 39. Either area
    // may still be waiting for its last migration on the first joined open.
    if (!result.tables.includes("trace_projection") || !issued || found !== inventory.length) result.state = "partial";
    else result.tables.push(...inventory);
  }
  if (inspect && !recorded && result.state !== "absent") return { ...result, state: "partial" };
  if (!db.inTransaction) layouts.set(db, result);
  return result;
}

export function retainedSchema(db: Database) {
  return layout(db, true).state;
}

// Only the verified event intake or decision writer can place a derived row.
// Its parent has just pinned the complete producer closure in this same write.
export function placeDerived(db: Database, scope: { user: string; chat: string | undefined }, destination: string,
  session: string, origin: { table: "work_link"; row: number | bigint; interval: number | bigint; store: string; generation: string }
    | { table: "dependency_choice"; row: number | bigint; run: string }) {
  const { user, chat } = scope;
  if (!db.inTransaction || removing(db, user) || !Object.hasOwn(scope, "chat") || !session ||
      !db.query("SELECT 1 FROM evidence_retention WHERE user=? AND origin=? AND kind='session' AND item=? AND destination=?")
        .get(user, chat ?? "", session, destination)) throw new Error("unavailable");
  const clear = (table: string, row: number | bigint) => {
    if (db.run("DELETE FROM evidence_unplaced WHERE user=? AND source=? AND record=?", [user, table, row]).changes !== 1)
      throw new Error("unavailable");
  };
  if (origin.table === "work_link") {
    if (!db.query("SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?")
      .get(user, origin.store, origin.generation)) throw new Error("unavailable");
    clear("work_interval", origin.interval);
  } else {
    if (!origin.run) throw new Error("unavailable");
    db.run("INSERT OR IGNORE INTO evidence_retention VALUES(?,?,?,?,?)", [user, destination, chat ?? "", "run", origin.run]);
  }
  clear(origin.table, origin.row);
}

// turn, run and job name database rows. Include each physical session root
// separately for disk dependencies, or files for indivisible shared files.
export type SourceLocation = { chat: string | undefined } & (
  | { kind: "scope" | "notes" | "suggestions" | "files" }
  | { kind: "turn" | "session" | "job" | "run"; item: string }
);

export function unplaced(db: Database, user: string): boolean {
  return layout(db).state !== "complete" || !!db.query("SELECT 1 FROM evidence_unplaced WHERE user=? LIMIT 1").get(user);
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
  const schema = layout(db).state;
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
  const schema = layout(db).state;
  if (schema !== "complete") return schema === "partial";
  return unplaced(db, user) || !!db.query(
    "SELECT 1 FROM evidence_retention WHERE user=? AND kind=? AND item=? LIMIT 1").get(user, kind, id);
}

// Pin the actual rows selected by the existing expiry indexes, including
// chatless runs. An unplaced record makes absence unprovable for this user.
export function expiryFilter(db: Database, user: string, table: "job" | "call" | "agent_sent" | "turn_prompt" | "own_job"): string {
  const schema = layout(db).state;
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
  const { state: schema, tables } = layout(db, true);
  if (schema === "partial") throw new Error("unavailable");
  if (schema === "absent") return false;
  let present = false;
  for (const table of tables) {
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
