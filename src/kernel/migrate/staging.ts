// CORE §§2, 5 and 13. Keep the source spool and independently typed candidate tables
// in the worker transaction. Only bounded pages and fixed-size hashes leave PostgreSQL.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { TransactionSql } from "postgres";
import type { Fragment } from "postgres";

export type Tx = TransactionSql;
export type Doc = Record<string, any>;
export const budget = 4 * 1024 * 1024;
export const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export async function hashFile(path: string, sample: () => void) {
  await using file = await open(path,"r");
  const hash = createHash("sha256"), chunk = Buffer.alloc(1024*1024);
  for (;;) {
    const { bytesRead } = await file.read(chunk,0,chunk.length,null);
    if (!bytesRead) return hash.digest("hex");
    hash.update(chunk.subarray(0,bytesRead));
    sample();
  }
}
export function uuid(...parts: unknown[]) {
  const hex = sha(JSON.stringify(parts));
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
export function ident(name: string) {
  if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)) throw new Error("Invalid source identifier");
  return `"${name}"`;
}
export const unref = (id: string) => id.replace(/^(entity|place|quest):/,"");
export function parse(value: any) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
// Several v4 text fields hold either a serialized object/array or literal prose.
export function jsonOrText(value: any) {
  if (typeof value !== "string" || !/^\s*[\[{]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
}
export const tables = [
  "world","world_opening","branch","reality","branch_snapshot","kernel_receipt","entity_rev","kernel_head_ptr",
  "relation_rev","place_floor_plan","portal","chronicle_turn","chronicle_take","chronicle_beat",
  "cast_seat_config","cast_episode","cast_belief","cast_private_desk","cast_sensory_inbox",
  "blueprint_mount","blueprint_record_rev","blueprint_head_ptr","blueprint_ref_edge",
  "wiki_collection","wiki_article","wiki_activation_state","wiki_backlink","secret_twin_hash","search_chunk",
  "story_horizon","canon_proposal","guidance_artifact","imported_reference","display_style_rule","media_asset","media_binding",
] as const;

export function recognized(t: string) {
  return /^(world|world_part|world_file|fold_mark|snapshot|snapshot_part|branch|chat|reality|turn|turn_change|change|swipe|take|beat|character|character_doc|note_version|migration_put|store_proj_\w+|cast_\w+|entity|floor_plan|pack_record|economy_\w+|lore_index|lore_entry_number|lore_old_id|lore_binding|lore_proposal|world_books|world_book_entries|memory_font_colors|regex_scripts|presets|loom_items|lumia_items|personas|characters|portal)$/.test(t);
}

export async function setupInput(tx: Tx) {
  await tx`CREATE TEMP TABLE v4_input (
    n bigserial PRIMARY KEY, t text NOT NULL, d jsonb NOT NULL,
    owner_id text GENERATED ALWAYS AS (coalesce(d->>'user','')) STORED,
    b text GENERATED ALWAYS AS (coalesce(d->>'chat',d->>'branch_id',d->>'branch')) STORED,
    rid text GENERATED ALWAYS AS (coalesce(d->>'reality',d->>'reality_id','r1')) STORED
  ) ON COMMIT DROP`;
  await tx`CREATE TEMP TABLE v4_assets(media_sha256 text primary key,mime_type text,width int,height int,
    byte_size bigint,storage_rel_path text,created_at bigint,thumb_sha256 text) ON COMMIT DROP`;
}
export async function setup(tx: Tx) {
  for (const t of tables) {
    const name = ident("rpe_" + t);
    await tx.unsafe(`CREATE TEMP TABLE ${name} (LIKE rpe_v5.${name} INCLUDING DEFAULTS INCLUDING GENERATED INCLUDING INDEXES) ON COMMIT DROP`);
  }
}
export async function indexInput(tx: Tx) {
  await tx`CREATE INDEX ON v4_input(t,b,rid,n)`;
  await tx`CREATE INDEX ON v4_input(t,n)`;
  await tx`CREATE INDEX ON v4_input(t,(coalesce(d->>'turn',d->>'turn_id')),n)`;
  await tx`CREATE INDEX ON v4_input(t,b,(d->>'character_id'),n)`;
  await tx`CREATE INDEX ON v4_input(t,b,(d->>'turn'))`;
  await tx`CREATE INDEX ON v4_input(t,(d->>'id'))`;
  await tx`CREATE INDEX ON v4_input(t,(d->>'world'),(d->>'file'))`;
  await tx`CREATE INDEX ON v4_input(t,(d->>'character'),n)`;
  await tx`CREATE INDEX ON v4_input((d->>'hash')) WHERE t='snapshot_part'`;
  await tx`CREATE INDEX ON v4_input((d->>'node')) WHERE t='snapshot'`;
  await tx`ANALYZE v4_input`;
  const users = await tx`SELECT DISTINCT owner_id FROM v4_input WHERE owner_id<>'' LIMIT 2`;
  if (users.length > 1) throw new Error("Multiple owners require separate migration destinations");
}

// Each page is capped before transit. A single oversize document travels in
// UTF-8 fragments, never as part of a row batch.
export async function* rows(tx: Tx, filter: Fragment, sample: () => void) {
  let cursor = "0";
  for (;;) {
    const page = await tx`WITH sizes AS MATERIALIZED (
        SELECT n,octet_length(d::text) AS bytes FROM v4_input
        WHERE n>${cursor} AND (${filter}) ORDER BY n LIMIT 250
      ), bounded AS (SELECT n,bytes,sum(bytes) OVER(ORDER BY n) AS total FROM sizes)
      SELECT i.n,i.t,CASE WHEN bytes<=${budget} THEN i.d END AS d,bytes
      FROM bounded JOIN v4_input i USING(n) WHERE total<=${budget} OR total=bytes ORDER BY n LIMIT 250`;
    if (!page.length) break;
    for (const r of page) {
      cursor = r.n;
      if (r.d === null) {
        const buf = Buffer.alloc(Number(r.bytes));
        for (let pos = 0; pos < buf.length; pos += budget) {
          const [part] = await tx`SELECT substring(convert_to(d::text,'UTF8') FROM ${pos + 1} FOR ${budget}) AS fragment
            FROM v4_input WHERE n=${cursor} LIMIT 1`;
          buf.set(part.fragment, pos);
          sample();
        }
        r.d = JSON.parse(buf.toString());
      }
      yield { t: String(r.t), d: r.d as Doc, n: String(r.n) };
      sample();
    }
  }
}

export async function put(tx: Tx, table: typeof tables[number], record: Doc, deduplicateBy?: string[]) {
  const name = ident("rpe_" + table);
  const cols = Object.keys(record).filter(k => record[k] !== undefined).map(ident).join(",");
  const conflict = deduplicateBy ? `ON CONFLICT (${deduplicateBy.map(ident).join(",")}) DO NOTHING` : "";
  await tx.unsafe(`INSERT INTO pg_temp.${name} (${cols})
    SELECT ${cols} FROM jsonb_populate_record(NULL::pg_temp.${name},$1::text::jsonb) LIMIT 1 ${conflict}`, [JSON.stringify(record)]);
}

export interface TableDigest {
  table: string; sourceCount: number; targetCount: number; sourceSha256: string; targetSha256: string;
}

// Fingerprints returned by the source SELECT are computed before the insert.
// Reread by spool sequence so a dropped, duplicated or changed row aborts even
// when its v4 table is a many-to-one projection or ancillary migration metadata.
export class InputLedger {
  private readonly hash = createHash("sha256");
  private count = 0;
  constructor(private readonly table: string, private readonly offset: string) {}
  add(fingerprints: Doc[]) {
    for (const row of fingerprints) this.hash.update(row.input_sha);
    this.count += fingerprints.length;
  }
  async verify(tx: Tx, digests: TableDigest[], sample: () => void) {
    const hash = createHash("sha256");
    let count = 0, cursor = this.offset;
    for (;;) {
      const page = await tx`SELECT n,sha256(convert_to(d::text,'UTF8')) AS fingerprint FROM v4_input
        WHERE n>${cursor} ORDER BY n LIMIT 250`;
      for (const r of page) hash.update(r.fingerprint);
      count += page.length;
      sample();
      if (page.length<250) break;
      cursor = page[page.length-1].n;
    }
    const sourceSha256 = this.hash.digest("hex"), targetSha256 = hash.digest("hex");
    digests.push({table:this.table,sourceCount:this.count,targetCount:count,sourceSha256,targetSha256});
    if (count!==this.count || sourceSha256!==targetSha256) throw new Error("Input checksum mismatch for "+this.table);
  }
}
export async function startInput(tx: Tx, table: string) {
  const [r] = await tx`SELECT coalesce(max(n),0) AS last FROM v4_input`;
  return new InputLedger(table,r.last);
}

async function digest(tx: Tx, table: string, keys: string[], sample: () => void) {
  const hash = createHash("sha256"), cols = keys.map(ident).join(",");
  let count = 0, cursor: string[] = [];
  for (;;) {
    const where = cursor.length ? `WHERE (${cols}) > (${keys.map((_, i) => "$"+(i+1)).join(",")})` : "";
    const page = await tx.unsafe(`SELECT ${cols},sha256(convert_to(to_jsonb(r)::text,'UTF8')) AS fingerprint
      FROM ${table} AS r ${where} ORDER BY ${cols} LIMIT 250`, cursor);
    for (const r of page) hash.update(r.fingerprint);
    count += page.length;
    sample();
    if (page.length < 250) return { count, sha256: hash.digest("hex") };
    cursor = keys.map(k => String(page[page.length-1][k]));
  }
}

export async function publish(tx: Tx, fail: boolean, digests: TableDigest[], sample: () => void) {
  const catalog: {name:string;table:string;keys:string[]}[] = [];
  for (const t of tables) {
    const name = "rpe_" + t, table = ident(name);
    const columns = await tx`SELECT attname,attgenerated,attnum=ANY(indkey) AS pk
      FROM pg_attribute a JOIN pg_index i ON a.attrelid=i.indrelid AND i.indisprimary
      WHERE a.attrelid=${"rpe_v5."+name}::regclass AND a.attnum>0 AND NOT a.attisdropped
      ORDER BY a.attnum LIMIT 200`;
    const keys = columns.filter(c => c.pk).map(c => String(c.attname));
    const cols = columns.filter(c => !c.attgenerated).map(c => ident(c.attname)).join(",");
    if (!keys.length) throw new Error("Missing v5 primary key for " + name);
    // Set transfer stays server-side. No source or destination contents are RETURNING.
    const [size] = await tx.unsafe(`SELECT count(*) AS n FROM pg_temp.${table}`);
    await tx.unsafe(`INSERT INTO rpe_v5.${table} (${cols}) SELECT ${cols} FROM pg_temp.${table} LIMIT $1`,[size.n]);
    catalog.push({name,table,keys});
  }
  if (fail) await tx`UPDATE rpe_v5.rpe_world SET title=title || '!'`;
  for (const {name,table,keys} of catalog) {
    const source = await digest(tx, "pg_temp."+table, keys, sample);
    const target = await digest(tx, "rpe_v5."+table, keys, sample);
    digests.push({ table: name, sourceCount: source.count, targetCount: target.count,
      sourceSha256: source.sha256, targetSha256: target.sha256 });
    if (source.count !== target.count || source.sha256 !== target.sha256) throw new Error("Checksum mismatch for " + name);
  }
}

export interface Scope {
  tx: Tx; sample: () => void; world: string; sourceBranch: string; branch: string; reality: string;
  seq: number; turn?: number; chatId?: string; active?: string; fork?: number; node: string; clock: number; created: number;
}
export function scope(c: Scope) {
  return { world_id: c.world, branch_id: c.branch, reality_id: c.reality, state_seq: c.seq, literary_turn_seq: c.turn ?? c.seq };
}
export async function receipt(c: Scope, op: string, key: string, after: Doc, targets: string[] = [],
  take = "v4", index = 0, originalId?: string) {
  const id = originalId ?? uuid(c.world,c.branch,c.reality,c.seq,take,op,key);
  await put(c.tx,"kernel_receipt",{ ...scope(c), receipt_id: id, take_id: take, beat_index: index,
    world_clock_ms: c.clock, actor_seat: "Keeper", op_kind: op, target_entity_ids: targets,
    before_slice: {}, after_slice: after, worded_summary: op, sovereignty_snapshot: {master:0.5}, created_at:c.created },
    ["receipt_id"]);
  return id;
}
