// CORE §13.1. The v4 database and staging share a repeatable-read snapshot.
// Materialize the byte window on the server so large bytea never crosses IPC as hex.
import { budget, ident, recognized, startInput, type TableDigest, type Tx } from "./staging";
import type { MigrationMedia } from "./media";

export async function readPostgres(tx: Tx, schema: string, digests: TableDigest[], sample: () => void, media: MigrationMedia, optional=false) {
  if (schema === "rpe_v5" || schema.startsWith("pg_")) throw new Error("Invalid v4 schema");
  let last = "", found = 0;
  for (;;) {
    const list = await tx`SELECT table_name FROM information_schema.tables WHERE table_schema=${schema}
      AND table_type='BASE TABLE' AND table_name>${last} ORDER BY table_name LIMIT 200`;
    for (const {table_name:t} of list) {
      last = t;
      if (!recognized(t)) continue;
      found++;
      const ledger = await startInput(tx,"pg_v4."+t);
      const table = ident(schema)+"."+ident(t);
      const columns = await tx`SELECT a.attname,quote_ident(a.attname) AS col,k.ord,
          a.atttypid IN ('text'::regtype,'varchar'::regtype,'bytea'::regtype) AS has_length
        FROM pg_attribute a LEFT JOIN pg_index i ON a.attrelid=i.indrelid AND i.indisprimary
        LEFT JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(att,ord) ON k.att=a.attnum AND k.ord<=i.indnkeyatts
        WHERE a.attrelid=${table}::regclass AND a.attnum>0 AND NOT a.attisdropped
        ORDER BY k.ord,a.attnum LIMIT 250`;
      const pk = columns.filter(k => k.ord!=null);
      // Some v4 projections have no PK. CTIDs remain fixed for this
      // repeatable-read snapshot, including during a concurrent update.
      if (!pk.length) pk.push({attname:"ctid",col:"ctid",ord:1});
      const cols = pk.map(k => k.col).join(",");
      const pickedKey = pk.map(k => "p."+k.col).join(",");
      const world = t === "world_file" || t === "world_part";
      // PG 17 fetches external values to form the composite for pg_column_size(s).
      // Size fields directly, using uncompressed lengths for v4 text and bytea.
      const size = world
        ? "CASE WHEN lower(s.file) LIKE '%.json' THEN coalesce(octet_length(s.bytes),0)+256 ELSE 256 END"
        : ["64::bigint",...columns.map(c => `coalesce(${c.has_length ? "octet_length":"pg_column_size"}(s.${c.col}),0)`)].join("+");
      // Hash once: fill a missing digest OR check a supplied JSON digest.
      // Media verifies supplied digests while streaming the original bytes.
      const hasSha256 = columns.some(c => c.attname==="sha256");
      const hash = "encode(sha256(s.bytes),'hex')";
      const expected = hasSha256 ? `coalesce(s.sha256,${hash})` : hash;
      const valid = hasSha256 ? `CASE WHEN s.sha256 IS NULL THEN true ELSE ${hash}=s.sha256 END` : "true";
      const doc = world
        ? `jsonb_build_object('user',${columns.some(c=>c.attname==='user') ? 's."user"':'null'},'world',s.world,'file',s.file,'sha256',${expected}) ||
            CASE WHEN lower(s.file) LIKE '%.json'
            THEN jsonb_build_object('bytes',convert_from(s.bytes,'UTF8'),'valid',${valid})
            ELSE jsonb_build_object('byte_size',octet_length(s.bytes)) END`
        : "to_jsonb(s)";
      const asset = world ? ",payload->>'file' AS asset_file,payload->>'byte_size' AS asset_size,payload->>'sha256' AS asset_hash" : "";
      const chunk = `SELECT substring(bytes FROM $1::int FOR $2::int) AS fragment FROM ${table}
        WHERE (${cols})=(${pk.map((_,i) => "$"+(i+3)).join(",")}) LIMIT 1`;
      let cursor: string[] = [];
      for (;;) {
        const where = cursor.length ? `WHERE (${cols}) > (${cursor.map((_,i) => "$"+(i+2)).join(",")})` : "";
        // Pick the byte window (or one oversized row) before fetching any bodies.
        // The lateral lookup keeps a hash join from flattening every s.* for to_jsonb.
        const window = await tx.unsafe(`WITH keys AS MATERIALIZED (
            SELECT ${cols},${size} AS bytes FROM ${table} s ${where} ORDER BY ${cols} LIMIT 250
          ), bounded AS (SELECT *,sum(bytes) OVER(ORDER BY ${cols}) AS running FROM keys),
          picked AS MATERIALIZED (
            SELECT ${cols} FROM bounded WHERE running<=${budget} OR running=bytes ORDER BY ${cols} LIMIT 250
          ), batch AS MATERIALIZED (
            SELECT ${cols},payload FROM picked p CROSS JOIN LATERAL (
              SELECT ${doc} AS payload FROM ${table} s WHERE (${cols})=(${pickedKey}) LIMIT 1
            ) body ORDER BY ${cols} LIMIT 250
          ),
          copied AS (INSERT INTO v4_input(t,d) SELECT $1,payload FROM batch ORDER BY ${cols} LIMIT 250 RETURNING n)
          SELECT ${cols}${asset},sha256(convert_to(payload::text,'UTF8')) AS input_sha FROM batch ORDER BY ${cols} LIMIT 250`, [t,...cursor]);
        if (!window.length) break;
        if (world) for (const row of window) {
          if (row.asset_size==null) continue;
          const key = pk.map(k => row[k.attname]);
          await media.add(tx,row.asset_file,Number(row.asset_size),row.asset_hash,async (offset,length) => {
            const [part] = await tx.unsafe(chunk,[offset+1,length,...key]);
            return part.fragment;
          });
        }
        ledger.add(window);
        const tail = window[window.length-1];
        cursor = pk.map(k => String(tail[k.attname]));
        sample();
      }
      await ledger.verify(tx,digests,sample);
    }
    if (list.length < 200) break;
  }
  if (!found && !optional) throw new Error("No v4 tables found in source schema");
  const bad = await tx`SELECT 1 FROM v4_input WHERE t IN ('world_part','world_file') AND d->>'valid'='false' LIMIT 1`;
  if (bad.length) throw new Error("World part SHA-256 mismatch");
}
