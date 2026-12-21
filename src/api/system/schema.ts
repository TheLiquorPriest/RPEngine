// CORE §§1.3, 11.1, 13.2 and API §11. Serialize schema setup across isolates and
// share in-flight setup on each database. A failed attempt must be retryable.
import type { Sql } from "postgres";
import { BoundedLru } from "../../supervisor";
import { route, type Context } from "../server/wire";
import type { Schema } from "@earendil-works/pi-schema";

const ddl = `
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_setting (
  scope text not null, world_id text not null, branch_id text not null, key text not null, value jsonb not null,
  primary key(scope,world_id,branch_id,key)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_profile (
  profile_id text primary key, name text not null unique, bindings jsonb not null, updated_at bigint not null
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_agent_config (
  role text primary key, config jsonb not null, profile_id text, updated_at bigint not null
);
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
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_file_pin (
  world_id text not null, branch_id text not null, path text not null, roles text[] not null,
  primary key(world_id,branch_id,path)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_file (
  layer text not null, world_id text not null, branch_id text not null, path text not null,
  content text not null, previous_shipped text, off boolean not null default false, updated_at bigint not null,
  primary key(layer,world_id,branch_id,path)
);
CREATE INDEX IF NOT EXISTS rpe_file_search ON rpe_v5.rpe_system_file USING gin ((path||' '||content) gin_trgm_ops);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_prompt_config (
  world_id text not null, branch_id text not null, slots jsonb not null default '[]', previous jsonb,
  note jsonb, previous_note jsonb, updated_at bigint not null, primary key(world_id,branch_id)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_system_assistant_thread (
  thread_id text primary key, scope text not null check(scope in ('story','general')), world_id text not null,
  branch_id text not null, title text not null, pinned_context jsonb not null, created_at bigint not null, updated_at bigint not null
);
CREATE INDEX IF NOT EXISTS rpe_thread_scope ON rpe_v5.rpe_system_assistant_thread(scope,world_id,branch_id,updated_at desc,thread_id desc);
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
const ready = new BoundedLru<string,Promise<void>>({maxBytes:65536,maxEntries:32,sizeOf:(_,k)=>Buffer.byteLength(k)+256});
export function ensureSystemOpsSchema(sql:Sql,connectionUrl?:string) {
  const {host,port,database,user} = sql.options;
  const key = JSON.stringify([host,port,database,user]);
  const known = ready.get(connectionUrl ?? key) ?? ready.get(key);
  if (known) {
    if (connectionUrl) ready.set(connectionUrl,known);
    return known;
  }
  const promise = sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(7245011)`;
    await tx.unsafe(ddl).simple();
  }).catch(error=>{ ready.delete(key);if (connectionUrl) ready.delete(connectionUrl);throw error; });
  ready.set(key,promise);
  if (connectionUrl) ready.set(connectionUrl,promise);
  return promise;
}

// Main receives the authenticated owner and dispatches terminal work explicitly.
// The generic worker request intentionally does not contain the owner's daemon.
export function opsRoute<I>(method:string,path:string,schema:Schema<I>,run:(c:Context,q:I)=>Promise<unknown>) {
  return route(method,path,path.startsWith("/assistant/threads") ? "simulate" : "owner",schema,async (c,q)=>{
    await ensureSystemOpsSchema(c.sql,c.connectionUrl);
    return await run(c,q);
  },"main");
}
