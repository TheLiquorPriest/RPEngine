// CORE §13.1. Stream one SQLite snapshot, including uncheckpointed WAL frames.
// The old PG import receipt identifies the main file alone.
import { Database, constants, type SQLQueryBindings } from "bun:sqlite";
import { lstat, realpath, stat } from "node:fs/promises";
import { budget, hashFile, ident, jsonOrText, recognized, sha, startInput, type TableDigest, type InputLedger, type Doc, type Tx } from "./staging";
import type { MigrationMedia } from "./media";

async function sidecarSize(path: string) {
  try { return (await stat(path)).size; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function fileHash(path: string, sample: () => void) {
  if (await sidecarSize(path+"-journal")) throw new Error("SQLite source has an outstanding journal");
  return hashFile(path,sample);
}

function closeSnapshot(db: Database) {
  try { db.run("ROLLBACK"); } catch { /* BEGIN may have failed. */ }
  db.close();
}

function snapshot(path: string, transientWal: boolean) {
  const db = new Database(path,transientWal
    ? {readwrite:true,create:false,safeIntegers:true}
    : {readonly:true,safeIntegers:true});
  try {
    db.run("PRAGMA busy_timeout=5000");
    db.run("PRAGMA query_only=ON");
    db.run("PRAGMA mmap_size=0");
    db.run("PRAGMA cache_size=-4000");
    // Bun returns integer pragma values as bigint with safeIntegers enabled.
    if (Number(db.query<{query_only:bigint},[]>("PRAGMA query_only").get()?.query_only)!==1)
      throw new Error("SQLite source is not query-only");
    if (transientWal) {
      db.run("PRAGMA wal_autocheckpoint=0");
      if (db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL,new Int32Array([0,0]))!==0)
        throw new Error("Cannot disable persistent SQLite WAL");
    }
    db.run("BEGIN");
    db.query("SELECT 1 FROM sqlite_schema LIMIT 1").get();
    return { db, [Symbol.dispose]() { closeSnapshot(db); } };
  } catch (error) {
    closeSnapshot(db);
    throw error;
  }
}

async function openSnapshot(path: string, walSize: number|undefined) {
  try { return snapshot(path,false); }
  catch (error) {
    // A checkpointed WAL database may need SQLite to create its own index.
    // Never grant that access for an existing journal, WAL or shared index.
    if ((error as NodeJS.ErrnoException).code!=="SQLITE_CANTOPEN" || walSize ||
        (await Bun.file(path).slice(0,20).bytes())[18]!==2) throw error;
    for (const suffix of ["-journal","-wal","-shm"]) {
      try { await lstat(path+suffix); }
      catch (cause) {
        if ((cause as NodeJS.ErrnoException).code==="ENOENT") continue;
        throw cause;
      }
      throw error;
    }
    return snapshot(path,true);
  }
}

function clean(value: any, key: string): any {
  if (typeof value === "bigint") {
    if (!Number.isSafeInteger(Number(value))) return String(value);
    return Number(value);
  }
  if (typeof value === "string") {
    const composite = /(^|_)(key|id|what|node|path|ref|chat|turn|world|name_key)$/.test(key);
    if (/^(doc_json|context|value|bytes|path|fields|data_json|speaker_spans)$/.test(key)) {
      const parsed = jsonOrText(value.replaceAll("\0","\\u0000"));
      if (typeof parsed !== "string") return JSON.stringify(clean(parsed, ""));
    }
    return value.replaceAll("\0",composite ? "\x1f" : "");
  }
  if (Array.isArray(value)) return value.map(v => clean(v,key));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k,v]) => [k.replaceAll("\0","\x1f"),clean(v,k)]));
}

async function spool(tx: Tx, table: string, batch: string[], ledger: InputLedger) {
  if (!batch.length) return;
  ledger.add(await tx`WITH page AS MATERIALIZED (
      SELECT value,ord FROM jsonb_array_elements(${"["+batch.join(",")+"]"}::text::jsonb)
      WITH ORDINALITY AS f(value,ord) ORDER BY ord LIMIT 250
    ), copied AS (INSERT INTO v4_input(t,d) SELECT ${table},value FROM page ORDER BY ord LIMIT 250)
    SELECT sha256(convert_to(value::text,'UTF8')) AS input_sha FROM page ORDER BY ord LIMIT 250`);
}

// 4.1.1 leaves the original SQLite file in place after its PG import. Only an
// exact, completed receipt can establish which tables PG already superseded.
async function importedTables(tx: Tx, digest: string) {
  const [receipt] = await tx`SELECT to_regclass('public.rpe_pg_migration_import') IS NOT NULL AS present`;
  if (!receipt.present) return;
  const [row] = await tx`SELECT counts::jsonb AS tables FROM public.rpe_pg_migration_import
    WHERE source_kind='rpe.db' AND status='imported' AND source_sha256=${digest}
    ORDER BY imported_at DESC LIMIT 1`;
  return row?.tables;
}

export async function readSqlite(tx: Tx, path: string, digests: TableDigest[], sample: () => void,
  media: MigrationMedia, combined: boolean) {
  path = await realpath(path);
  const before = await fileHash(path,sample);
  const imported = combined && await importedTables(tx,before);
  const wal = path+"-wal", walSize = await sidecarSize(wal);
  const walBefore = walSize===undefined ? undefined : await hashFile(wal,sample);
  {
    using source = await openSnapshot(path,walSize);
    await readTables(source.db,tx,digests,sample,media,imported);
  }
  if (walBefore===undefined ? await sidecarSize(wal) : walBefore!==await hashFile(wal,sample))
    throw new Error("SQLite WAL changed during migration");
  return before;
}

async function readTables(db: Database, tx: Tx, digests: TableDigest[], sample: () => void,
  media: MigrationMedia, imported: Record<string,number>|undefined|false) {
  let last = "", found = 0;
  for (;;) {
    const tables = db.query<{name:string},[string]>(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name>? ORDER BY name LIMIT 200").all(last);
    for (const {name:t} of tables) {
      last = t;
      if (!recognized(t)) continue;
      found++;
      if (imported && Object.hasOwn(imported,t) && digests.some(d => d.table==="pg_v4."+t)) continue;
      const ledger = await startInput(tx,"sqlite_v4."+t);
      const cols = db.query<{name:string;pk:bigint},[string]>(
        "SELECT name,pk FROM pragma_table_info(?) ORDER BY pk LIMIT 200").all(t);
      const primary = cols.filter(c => c.pk).map(c => c.name);
      const pk = primary.length ? primary : ["rowid"], keys = pk.map(ident).join(",");
      const world = t==="world_file" || t==="world_part";
      // Keep binary bodies out of SQLite's JS row conversion, including the
      // single-row case. Fetch each slice by the same immutable primary key.
      const projection = world ? [
        ...cols.filter(c => c.name!=="bytes").map(c => ident(c.name)),
        ...(primary.length ? [] : ["rowid"]),
        "CASE WHEN lower(file) LIKE '%.json' THEN bytes END AS bytes",
        "CASE WHEN lower(file) NOT LIKE '%.json' THEN length(bytes) END AS byte_size",
      ].join(",") : "*";
      using chunk = world ? db.prepare<{fragment:Uint8Array},SQLQueryBindings[]>(`SELECT substr(bytes,?,?) AS fragment
        FROM ${ident(t)} WHERE (${keys})=(${pk.map(() => "?").join(",")}) LIMIT 1`) : undefined;
      using stmt = db.prepare<Doc,[number]>(`SELECT ${projection} FROM ${ident(t)} ORDER BY ${keys} LIMIT ?`);
      // One streaming VM, no OFFSET rescans. The count is the immutable upper bound.
      const count = db.query<{n:bigint},[]>(`SELECT count(*) AS n FROM ${ident(t)}`).get()!.n;
      let batch: string[] = [], bytes = 2, seen = 0;
      for (const row of stmt.iterate(Number(count))) {
        if (chunk && row.byte_size!=null) {
          const key = pk.map(k => row[k]);
          row.sha256 = await media.add(tx,row.file,Number(row.byte_size),row.sha256,
            (offset,length) => chunk.get(offset+1,length,...key)!.fragment);
          delete row.bytes;
        } else if (row.bytes instanceof Uint8Array) {
          if (row.sha256 && row.sha256 !== sha(row.bytes)) throw new Error("World part SHA-256 mismatch");
          row.bytes = new TextDecoder("utf-8",{fatal:true}).decode(row.bytes);
        }
        const data = JSON.stringify(clean(row,"")), size = Buffer.byteLength(data)+1;
        if (batch.length === 250 || bytes+size > budget) {
          await spool(tx,t,batch,ledger);
          batch = [];
          bytes = 2;
          sample();
        }
        if (size+2 > budget) {
          const buf = Buffer.from(data);
          await tx`CREATE TEMP TABLE IF NOT EXISTS v4_fragment (pos int PRIMARY KEY,chunk bytea) ON COMMIT DROP`;
          for (let pos=0; pos<buf.length; pos+=budget) {
            await tx`INSERT INTO v4_fragment VALUES(${pos},${buf.subarray(pos,pos+budget)})`;
            sample();
          }
          ledger.add(await tx`WITH page AS MATERIALIZED (
              SELECT convert_from(string_agg(chunk,''::bytea ORDER BY pos),'UTF8')::jsonb AS doc FROM v4_fragment
            ), copied AS (INSERT INTO v4_input(t,d) SELECT ${t},doc FROM page LIMIT 1)
            SELECT sha256(convert_to(doc::text,'UTF8')) AS input_sha FROM page LIMIT 1`);
          await tx`TRUNCATE v4_fragment`;
        } else {
          batch.push(data);
          bytes += size;
        }
        seen++;
      }
      await spool(tx,t,batch,ledger);
      await ledger.verify(tx,digests,sample);
      if (seen !== Number(count)) throw new Error("SQLite row count mismatch for "+t);
      sample();
    }
    if (tables.length < 200) break;
  }
  if (!found) throw new Error("No v4 tables found in SQLite");
}
