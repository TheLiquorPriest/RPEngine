// CORE §13.1. Use SQLite's immutable URI in addition to a read-only handle.
// Never recover a journal, create a shared-memory file, or ignore uncheckpointed data.
import { Database } from "bun:sqlite";
import { open, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { budget, ident, recognized, sha, startInput, type TableDigest, type InputLedger, type Doc, type Tx } from "./staging";

export async function fileHash(path: string, sample: () => void) {
  for (const suffix of ["-wal","-journal"]) {
    try {
      if ((await stat(path+suffix)).size) throw new Error("SQLite source has an outstanding journal");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  await using file = await open(path,"r");
  const hash = createHash("sha256"), chunk = Buffer.alloc(1024*1024);
  for (;;) {
    const { bytesRead } = await file.read(chunk,0,chunk.length,null);
    if (!bytesRead) return hash.digest("hex");
    hash.update(chunk.subarray(0,bytesRead));
    sample();
  }
}

function clean(value: any, key: string): any {
  if (typeof value === "bigint") {
    if (!Number.isSafeInteger(Number(value))) return String(value);
    return Number(value);
  }
  if (typeof value === "string") {
    const composite = /(^|_)(key|id|what|node|path|ref|chat|turn|world|name_key)$/.test(key);
    if (/^(doc_json|context|value|bytes|path|fields|data_json|speaker_spans)$/.test(key) && /^\s*[\[{]/.test(value)) {
      return JSON.stringify(clean(JSON.parse(value.replaceAll("\0","\\u0000")), ""));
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

export async function readSqlite(tx: Tx, path: string, digests: TableDigest[], sample: () => void) {
  const before = await fileHash(path,sample);
  using db = new Database(pathToFileURL(path).href+"?mode=ro&immutable=1",{ readonly:true, safeIntegers:true });
  db.run("PRAGMA query_only=ON");
  let last = "", found = 0;
  for (;;) {
    const tables = db.query<{name:string},[string]>(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name>? ORDER BY name LIMIT 200").all(last);
    for (const {name:t} of tables) {
      last = t;
      if (!recognized(t)) continue;
      found++;
      const ledger = await startInput(tx,"sqlite_v4."+t);
      const cols = db.query<{name:string;pk:bigint},[string]>(
        "SELECT name,pk FROM pragma_table_info(?) ORDER BY pk LIMIT 200").all(t);
      const keys = cols.filter(c => c.pk).map(c => ident(c.name)).join(",") || "rowid";
      const stmt = db.query<Doc,[number]>(`SELECT * FROM ${ident(t)} ORDER BY ${keys} LIMIT ?`);
      // One streaming VM, no OFFSET rescans. The count is the immutable upper bound.
      const count = db.query<{n:bigint},[]>(`SELECT count(*) AS n FROM ${ident(t)}`).get()!.n;
      let batch: string[] = [], bytes = 2, seen = 0;
      for (const row of stmt.iterate(Number(count))) {
        if (row.bytes instanceof Uint8Array) {
          if (row.sha256 && row.sha256 !== sha(row.bytes)) throw new Error("World part SHA-256 mismatch");
          row.bytes = row.file?.endsWith(".json") ? new TextDecoder("utf-8",{fatal:true}).decode(row.bytes) : null;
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
  return before;
}
