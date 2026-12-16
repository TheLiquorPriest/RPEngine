// A connection-local stamp only. It rolls back with the original write and
// disappears on close. No second copy of placement, session or job history.
import { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { App } from "../app/app";
import { LOCK_FILE, LOCK_HOLDER_FILE, lockHolder } from "../app/data-folder";
import { requireEvidence } from "./evidence/scope";

export function stamp(path: string) {
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (file?.isFile() && file.nlink === 1n) return [file.dev, file.ino, file.ctimeNs, file.size].join("/");
}

// serveCommand holds the lifetime lock before mounting areas. Its descriptor
// alone can survive a crash. Probe the lock read-only, never reacquire it.
export async function exclusive(root: string) {
  const path = join(root, LOCK_FILE), holder = join(root, LOCK_HOLDER_FILE);
  const lock = stamp(path), descriptor = stamp(holder);
  requireEvidence(lock && descriptor, "unavailable");
  const current = () => stamp(path) === lock && stamp(holder) === descriptor;
  const owner = await lockHolder(root);
  requireEvidence(owner?.pid === process.pid && owner.what === "rpe serve" && current(), "forbidden");
  const reader = new Database(path, { readonly: true });
  try {
    reader.run("PRAGMA busy_timeout = 0");
    reader.query("SELECT 1 FROM sqlite_schema LIMIT 1").get();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "SQLITE_BUSY" && current()) return current;
    throw error;
  } finally { reader.close(); }
  throw new Error("unavailable");
}

const columns = {
  tree_chat: ["user", "chat", "character", "folder"],
  chat: ["user", "id", "created", "seed", "source_chat", "source_message", "deleted"],
  talk: ["user", "id", "chat", "opened"],
  session: ["user", "id", "chat", "scene", "opened_by"],
  job: ["user", "id", "chat", "started", "turn"],
};

// Job writes also carry progress and transcript updates. Observe only the
// immutable indexed owner's scope, refusing malformed or over-budget values.
function job(row: "OLD" | "NEW") {
  return `CASE WHEN octet_length(${row}.value) <= (SELECT budget FROM retention_stamp)
    THEN CASE WHEN json_valid(${row}.value) THEN json_extract(${row}.value,
      '$.id','$.started','$.scope.user','$.scope.chat','$.scope.turn','$.scope.session') END END`;
}

export async function placementStamp(app: App, signal: AbortSignal) {
  const { db, writes, paths, auth } = app;
  const held = await exclusive(paths.root);
  await writes.run(into => {
    requireEvidence(into === db && held(), "unavailable");
    into.run("CREATE TEMP TABLE retention_stamp (owner TEXT, budget INTEGER, additions INTEGER, changed INTEGER, replacing INTEGER)");
    into.run("INSERT INTO retention_stamp VALUES(?,?,0,0,0)", [auth.owner, app.config.workers.readBytes]);
    // Changes to creator records also need an admitted refresh. The
    // signed count and ordered membership are rechecked before publication.
    for (const table of ["retention_store", "retention_alias"]) {
      for (const action of ["INSERT", "DELETE", "UPDATE"]) {
        into.run(`CREATE TEMP TRIGGER retain_${table}_${action} AFTER ${action} ON main.${table}
          BEGIN UPDATE retention_stamp SET additions=additions+1; END`);
      }
    }
    for (const [table, names] of Object.entries(columns)) {
      const owner = "(SELECT owner FROM retention_stamp)";
      const changed = names.map(name => `NEW.${name} IS NOT OLD.${name}`);
      if (table === "job") changed.push(`(CASE WHEN NEW.value IS NULL AND OLD.value IS NULL THEN 0
        ELSE ${job("NEW")} IS NULL OR ${job("NEW")} IS NOT ${job("OLD")} END)`);
      // REPLACE can bypass the DELETE trigger. Count it as a loss even
      // if the replacement reuses the same primary key and placement.
      const id = table === "tree_chat" ? "chat" : "id";
      const conflict = table === "tree_chat"
        ? " OR EXISTS(SELECT 1 FROM main.tree_chat WHERE user=NEW.user AND character=NEW.character AND folder=NEW.folder)" : "";
      into.run(`CREATE TEMP TRIGGER retain_${table}_adding BEFORE INSERT ON main.${table}
        WHEN NEW.user=${owner} BEGIN
          UPDATE retention_stamp SET replacing=EXISTS(
            SELECT 1 FROM main.${table} WHERE user=NEW.user AND ${id}=NEW.${id})${conflict};
        END`);
      // Observe real additions after the write. An UPSERT that updates
      // progress must not be mistaken for a newly enrolled job.
      into.run(`CREATE TEMP TRIGGER retain_${table}_added AFTER INSERT ON main.${table}
        WHEN NEW.user=${owner} BEGIN UPDATE retention_stamp SET additions=additions+1,changed=changed OR replacing; END`);
      into.run(`CREATE TEMP TRIGGER retain_${table}_removed AFTER DELETE ON main.${table}
        WHEN OLD.user=${owner} BEGIN UPDATE retention_stamp SET changed=1; END`);
      into.run(`CREATE TEMP TRIGGER retain_${table}_moved AFTER UPDATE ON main.${table}
        WHEN (OLD.user=${owner} OR NEW.user=${owner}) AND (${changed.join(" OR ")})
        BEGIN UPDATE retention_stamp SET changed=1; END`);
    }
  }, undefined, signal);
  const data = db.query<{ data_version: number }, []>("PRAGMA data_version");
  const version = data.get()?.data_version;
  const inside = db.query<{ additions: number }, []>("SELECT additions FROM temp.retention_stamp WHERE changed=0");
  requireEvidence(version !== undefined && held(), "unavailable");
  return () => {
    if (held() && data.get()?.data_version === version) return inside.get()?.additions;
  };
}
