// Harness 35. The path and owner columns are digests. A cleanup with only a chat,
// session or turn id cannot prove that a source is unrelated, including on a fork.
// Probe the account prefix of the indexes only. Never load bodies for retention.
import type { Database } from "bun:sqlite";

const sources = [
  "evidence_revision", "evidence_head", "evidence_edge", "evidence_audience", "evidence_stale",
  "dependency", "delivery", "evidence_cut", "event_inbox", "effect_intent", "effect_receipt",
  "effect_member", "effect_reversal", "effect_fence", "effect_pin", "event_outbox", "event_ack",
];
// A refusal has no source links. Its identity must still travel with a full backup.
const records = [...sources, "effect_refusal"];

/** Missing tables in a restored store must never be interpreted as empty ledgers. */
export function retainedSchema(db: Database): "absent" | "partial" | "complete" {
  const n = db.query<{ n: number }, []>(
    `SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('${records.join("','")}')`,
  ).get()?.n;
  return n === 0 ? "absent" : n === records.length ? "complete" : "partial";
}

const holds = sources.map(table => `EXISTS(SELECT 1 FROM ${table} WHERE user=?1)`).join(" OR ");

/** Check again inside the queued deletion. Other accounts never pin this one's rows. */
export function retainedSources(db: Database, user: string): boolean {
  const schema = retainedSchema(db);
  if (schema !== "complete") return schema === "partial";
  return db.query(`SELECT 1 WHERE ${holds}`).get(user) !== null;
}

/** A whole database can only be archived for its owner. Use two index ranges
 * instead of scanning for an unequal user, and never return an account id. */
export function retainedBackup(db: Database, owner: string | null): boolean {
  const schema = retainedSchema(db);
  if (schema === "partial") throw new Error("unavailable");
  if (schema === "absent") {
    if (db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='migration'").get() &&
        db.query("SELECT 1 FROM migration WHERE area='harness' AND version=35 LIMIT 1").get()) throw new Error("unavailable");
    return false;
  }
  let present = false;
  for (const table of records) {
    const row = db.query<{ mine: number; other: number }, [string]>(
      `SELECT EXISTS(SELECT 1 FROM ${table} WHERE user=?1) AS mine,
        EXISTS(SELECT 1 FROM ${table} WHERE user<?1) OR EXISTS(SELECT 1 FROM ${table} WHERE user>?1) AS other`,
    ).get(owner ?? "");
    if (!row || row.other || (row.mine && !owner)) throw new Error("forbidden");
    if (row.mine) present = true;
  }
  // An installation opened for another user may also carry their files and
  // account state even when their journal has no entry yet.
  if (present) for (const table of ["meta", "tree_chat"]) {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) continue;
    if (db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM ${table} WHERE user<?1)
      OR EXISTS(SELECT 1 FROM ${table} WHERE user>?1)`).get(owner)) throw new Error("forbidden");
  }
  return present;
}
