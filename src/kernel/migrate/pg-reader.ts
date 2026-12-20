// CORE §13.1. The v4 database and staging share a repeatable-read snapshot.
// Materialize the byte window on the server so large bytea never crosses IPC as hex.
import { budget, ident, recognized, startInput, type TableDigest, type Tx } from "./staging";

export async function readPostgres(tx: Tx, schema: string, digests: TableDigest[], sample: () => void) {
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
      const pk = await tx`SELECT a.attname FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey)
        WITH ORDINALITY k(att,ord) JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.att
        WHERE i.indrelid=${table}::regclass AND i.indisprimary AND k.ord<=i.indnkeyatts ORDER BY k.ord LIMIT 32`;
      if (!pk.length) throw new Error("Missing v4 primary key on "+t);
      const cols = pk.map(k => ident(k.attname)).join(",");
      const world = t === "world_file" || t === "world_part";
      const doc = world
        ? `jsonb_build_object('user',s."user",'world',s.world,'file',s.file,'sha256',s.sha256,
            'bytes',CASE WHEN s.file LIKE '%.json' THEN convert_from(s.bytes,'UTF8') END,
            'valid',encode(sha256(s.bytes),'hex')=s.sha256)`
        : "to_jsonb(s)";
      let cursor: string[] = [];
      for (;;) {
        const where = cursor.length ? `WHERE (${cols}) > (${cursor.map((_,i) => "$"+(i+2)).join(",")})` : "";
        // A document larger than the window is spooled alone, entirely in PG.
        const window = await tx.unsafe(`WITH page AS MATERIALIZED (
            SELECT ${cols},${doc} AS payload FROM ${table} s ${where} ORDER BY ${cols} LIMIT 250
          ), sized AS (SELECT *,octet_length(payload::text) AS bytes FROM page),
          bounded AS (SELECT *,sum(bytes) OVER(ORDER BY ${cols}) AS running FROM sized),
          batch AS MATERIALIZED (SELECT * FROM bounded WHERE running<=${budget} OR running=bytes ORDER BY ${cols} LIMIT 250),
          copied AS (INSERT INTO v4_input(t,d) SELECT $1,payload FROM batch ORDER BY ${cols} LIMIT 250 RETURNING n)
          SELECT ${cols},sha256(convert_to(payload::text,'UTF8')) AS input_sha FROM batch ORDER BY ${cols} LIMIT 250`, [t,...cursor]);
        if (!window.length) break;
        ledger.add(window);
        const tail = window[window.length-1];
        cursor = pk.map(k => String(tail[k.attname]));
        sample();
      }
      await ledger.verify(tx,digests,sample);
    }
    if (list.length < 200) break;
  }
  if (!found) throw new Error("No v4 tables found in source schema");
  const bad = await tx`SELECT 1 FROM v4_input WHERE t IN ('world_part','world_file') AND d->>'valid'='false' LIMIT 1`;
  if (bad.length) throw new Error("World part SHA-256 mismatch");
}
