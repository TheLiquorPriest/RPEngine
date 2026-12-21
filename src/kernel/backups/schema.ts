// CORE §§2.3, 13.2. Install the same system tables on initial boot and inside a full restore.
import type { Sql, TransactionSql } from "postgres";
import { BoundedLru } from "../../supervisor";
import { ensureHalfvecPartitionTable, ensureRpeV5Schema } from "../ddl";

export const systemDdl = `
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_setting (
  scope text not null, world_id text not null, branch_id text not null, key text not null, value jsonb not null,
  primary key(scope,world_id,branch_id,key)
);
CREATE UNIQUE INDEX IF NOT EXISTS rpe_company_profile_name ON rpe_v5.rpe_system_setting ((value->>'name'))
  WHERE scope='global' AND world_id='' AND branch_id='' AND key LIKE 'profile:%';
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_job (
  job_id text primary key, session_id text not null unique, world_id text not null, branch_id text not null,
  purpose text not null, spoiler_scope text not null, ask_first boolean not null, status text not null,
  request_id text not null, submission_id bigint, created_at bigint not null, updated_at bigint not null
);
CREATE INDEX IF NOT EXISTS rpe_job_recent ON rpe_v5.rpe_system_job(updated_at desc,job_id desc);
CREATE INDEX IF NOT EXISTS rpe_receipt_job ON rpe_v5.rpe_kernel_receipt
  (world_id,branch_id,(after_slice->>'jobId'),state_seq desc,beat_index desc,receipt_id);
CREATE INDEX IF NOT EXISTS rpe_receipt_take_job ON rpe_v5.rpe_kernel_receipt(world_id,branch_id,take_id,state_seq desc);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_rule (
  rule_id text primary key, name text not null, enabled boolean not null, priority int not null, trigger_facts jsonb not null,
  kind text not null, world_id text not null, branch_id text not null, fingerprint text, updated_at bigint not null
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_firing_log (
  firing_id uuid default gen_random_uuid() primary key, rule_id text not null, world_id text not null,
  branch_id text not null, turn_seq bigint not null, entity_id text, trigger_facts jsonb not null, outcome text not null,
  created_at bigint not null
);
CREATE INDEX IF NOT EXISTS rpe_hook_date ON rpe_v5.rpe_kernel_receipt(created_at desc) WHERE after_slice ? 'blueprintCalls';
CREATE INDEX IF NOT EXISTS rpe_firing_date ON rpe_v5.rpe_system_firing_log(created_at desc);
CREATE INDEX IF NOT EXISTS rpe_firing_time ON rpe_v5.rpe_system_firing_log(world_id,branch_id,turn_seq,created_at desc);
CREATE INDEX IF NOT EXISTS rpe_firing_branch ON rpe_v5.rpe_system_firing_log(world_id,branch_id,firing_id desc);
CREATE INDEX IF NOT EXISTS rpe_firing_rule ON rpe_v5.rpe_system_firing_log(rule_id,firing_id desc);
CREATE INDEX IF NOT EXISTS rpe_firing_entity ON rpe_v5.rpe_system_firing_log(entity_id,firing_id desc);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_assistant_thread (
  thread_id text primary key, scope text not null check(scope in ('story','general')), world_id text not null,
  branch_id text not null, title text not null, pinned_context jsonb not null, created_at bigint not null, updated_at bigint not null
);
CREATE INDEX IF NOT EXISTS rpe_thread_scope ON rpe_v5.rpe_system_assistant_thread(scope,world_id,branch_id,updated_at desc,thread_id desc);
ALTER TABLE rpe_v5.rpe_system_assistant_thread
  ADD COLUMN IF NOT EXISTS principal_kind text not null default 'owner',
  ADD COLUMN IF NOT EXISTS seat_id text,
  ADD COLUMN IF NOT EXISTS spoiler_scope text not null default 'open';
CREATE INDEX IF NOT EXISTS rpe_thread_viewer ON rpe_v5.rpe_system_assistant_thread
  (principal_kind,spoiler_scope,seat_id,scope,world_id,branch_id,updated_at desc,thread_id desc);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_consent (
  kind text not null, fingerprint text not null, granted_at bigint not null, enabled boolean not null default true,
  primary key(kind,fingerprint)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_audio (
  request_hash text primary key, media_sha256 text not null references rpe_v5.rpe_media_asset(media_sha256),
  created_at bigint not null
);
CREATE INDEX IF NOT EXISTS rpe_usage_period ON rpe_v5.rpe_chronicle_take(created_at desc,world_id)
  WHERE provenance ? 'calls';
CREATE INDEX IF NOT EXISTS rpe_usage_world ON rpe_v5.rpe_chronicle_take(world_id,created_at desc)
  WHERE provenance ? 'calls';
CREATE INDEX IF NOT EXISTS rpe_media_thumbs ON rpe_v5.rpe_media_asset(thumb_sha256) WHERE thumb_sha256 is not null;
`;

// CORE §1.3. A request during archive verification can rewarm the old
// pool's cache. Never reuse that result on a newly opened pool at the same URL.
type Setup = {pool:WeakRef<Sql>;promise:Promise<void>};
const ready = new BoundedLru<string,Setup>({maxBytes:65536,maxEntries:32,sizeOf:(_,k)=>Buffer.byteLength(k)+256});
export function resetSystemOpsSchemaCache() {
  ready.clear();
}
export function ensureSystemOpsSchema(sql:Sql,connectionUrl?:string) {
  const {host,port,database,user} = sql.options;
  const key = JSON.stringify([host,port,database,user]);
  const known = ready.get(connectionUrl ?? key) ?? ready.get(key);
  if (known?.pool.deref()===sql) return known.promise;
  const promise = sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(7245011)`;
    await tx.unsafe(systemDdl).simple();
  }).catch(error=>{
    if (ready.get(key)?.promise===promise) ready.delete(key);
    if (connectionUrl && ready.get(connectionUrl)?.promise===promise) ready.delete(connectionUrl);
    throw error;
  });
  const setup={pool:new WeakRef(sql),promise};
  ready.set(key,setup);
  if (connectionUrl) ready.set(connectionUrl,setup);
  return promise;
}

// The API installs these optional tables at startup. COPY needs the target
// release's column order before the API can start, even on a blank cluster.
const connections = `
ALTER TABLE rpe_v5.rpe_pending_external_request ADD COLUMN presentation jsonb;
CREATE TABLE rpe_v5.rpe_connection (
  id text primary key, profile jsonb not null, revision uuid not null,
  fallback_connection_id text references rpe_v5.rpe_connection(id) on delete set null,
  check (id<>fallback_connection_id)
);
CREATE TABLE rpe_v5.rpe_connection_refusal (
  request_id uuid primary key,connection_id text not null,model_id text not null,
  reason text not null,preserved_request jsonb not null,created_at bigint not null
);
CREATE TABLE rpe_v5.rpe_connection_probe (
  connection_id text references rpe_v5.rpe_connection(id) on delete cascade,harness_version text,
  model_id text,result jsonb not null, primary key(connection_id,harness_version,model_id)
);
CREATE TABLE rpe_v5.rpe_connection_mcp (
  name text primary key,transport text not null,target text not null,fingerprint text not null,
  approved boolean not null default false,tool_count integer not null default 0
);
`;

export async function rebuildSchema(tx:TransactionSql,names:string[]) {
  await tx`select pg_advisory_xact_lock(7245011)`;
  resetSystemOpsSchemaCache();
  await tx`DROP SCHEMA IF EXISTS rpe_v5 CASCADE`;
  await ensureRpeV5Schema(tx);
  // COPY verifies an exact catalog. Older archives without system tables
  // acquire them on the next startup, after archive verification.
  if (names.some(name=>name.startsWith("rpe_system_"))) await tx.unsafe(systemDdl).simple();
  if (names.some(name=>name.startsWith("rpe_connection"))) await tx.unsafe(connections).simple();
  for (const name of names) {
    const vector=/^rpe_search_vec_([a-z0-9_-]+)_([1-9][0-9]*)$/.exec(name);
    if (vector && !await ensureHalfvecPartitionTable(tx,vector[1],Number(vector[2])))
      throw Error("Install vector support before restoring this backup.");
  }
}
