// CORE §§1.2,12, API §§11.8,12.2, CONTRACT §§4,6. PostgreSQL holds public metadata.
// A serialized Pi CredentialStore updates just this connection in the owner's secrets file.
import { constants, watch } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import { OwnerGate, configFingerprint, type AcpConfig, type McpConnection } from "rp-harness";
import type { Sql, TransactionSql } from "postgres";
import { ApiFault, conflict, invalid, key, type Context } from "../server/wire";

export async function ensureAcpSchema(sql:Sql) {
  await sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(hashtext('rpe_v5.rpe_connection'))`;
    await tx`alter table rpe_v5.rpe_pending_external_request add column if not exists presentation jsonb`;
    await tx`create table if not exists rpe_v5.rpe_connection (
      id text primary key, profile jsonb not null, revision uuid not null,
      fallback_connection_id text references rpe_v5.rpe_connection(id) on delete set null,
      check (id<>fallback_connection_id))`;
    await tx`create table if not exists rpe_v5.rpe_connection_refusal (
      request_id uuid primary key,connection_id text not null,model_id text not null,
      reason text not null,preserved_request jsonb not null,created_at bigint not null)`;
    await tx`create table if not exists rpe_v5.rpe_connection_probe (
      connection_id text references rpe_v5.rpe_connection(id) on delete cascade,harness_version text,
      model_id text,result jsonb not null, primary key(connection_id,harness_version,model_id))`;
    await tx`create table if not exists rpe_v5.rpe_connection_mcp (
      name text primary key,transport text not null,target text not null,fingerprint text not null,
      approved boolean not null default false,tool_count integer not null default 0)`;
  });
}

type Secret = { credential?:Credential; deviceId?:string };
type SecretsDocument = Record<string,unknown> & {
  connections?:Record<string,Secret>;
  mcpServers?:Record<string,McpConnection>;
};
async function readPrivate<T>(path:string):Promise<T|undefined> {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch((e:NodeJS.ErrnoException)=>{
    if (e.code!=="ENOENT") throw e;
  });
  if (!file) return;
  try {
    const stat=await file.stat();
    if (!stat.isFile() || (stat.mode & 0o777)!==0o600 || stat.nlink!==1) invalid("Check private file permissions.");
    const value=JSON.parse(await file.readFile("utf8"));
    if (!value || typeof value!=="object" || Array.isArray(value)) invalid();
    return value;
  } catch { invalid("Couldn’t read the private settings file. Check its format and permissions."); }
  finally { await file.close(); }
}
export function readSecrets(c:Context) {
  return readPrivate<SecretsDocument>(join(c.owner!.dataDir,"secrets.json"));
}
export function updateSecrets<T>(c:Context,fn:(d:SecretsDocument,tx:TransactionSql)=>Promise<T>) {
  return c.sql.begin(tx=>editSecrets(tx,c.owner!.dataDir,doc=>fn(doc,tx)));
}
export async function editSecrets<T>(tx:TransactionSql,dataDir:string,fn:(d:SecretsDocument)=>Promise<T>) {
  const path=join(dataDir,"secrets.json");
  // Also serializes token rotation with simultaneous settings edits from other owners of this database.
  await tx`select pg_advisory_xact_lock(hashtext('rpe_v5.secrets.json'))`;
  const doc=await readPrivate<SecretsDocument>(path) ?? {};
  const previous=JSON.stringify(doc);
  const result=await fn(doc);
  const text=JSON.stringify(doc);
  if (previous===text) return result;
  const temp=path+"."+key();
  const file=await open(temp,"wx",0o600);
  try {
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {await file.close();}
    await rename(temp,path);
  } finally {await rm(temp,{force:true});}
  return result;
}
export function credentials(c:Context,id:string,provider:string,revision:string):CredentialStore {
  const check=(name:string)=>{ if (name!==provider) invalid(); };
  // A provider address and its key form one revision. Never transport a
  // replacement key using the address captured by an earlier request.
  const read=()=>c.sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock_shared(hashtext('rpe_v5.secrets.json'))`;
    const [row]=await tx`select 1 from rpe_v5.rpe_connection where id=${id} and revision=${revision} limit 1`;
    if (!row) conflict();
    return (await readSecrets(c))?.connections?.[id]?.credential;
  });
  return {
    async read(name) {check(name);return read();},
    async list() {
      const item=await read();
      return item ? [{providerId:provider,type:item.type}] : [];
    },
    async modify(name,fn,opts) {
      check(name);
      return updateSecrets(c,async (doc,tx)=>{
        opts?.signal?.throwIfAborted();
        const entry=((doc.connections ??= {})[id] ??= {});
        // Once Pi starts rotating a token, it must store the replacement
        // even if the caller has already cancelled the original request.
        const next=await fn(entry.credential);
        const [row]=await tx`select 1 from rpe_v5.rpe_connection where id=${id} and revision=${revision} limit 1`;
        if (!row) conflict();
        if (next) entry.credential=next;
        return entry.credential;
      });
    },
    async delete(name) {
      check(name);
      await updateSecrets(c,async (doc,tx)=>{
        const [row]=await tx`select 1 from rpe_v5.rpe_connection where id=${id} and revision=${revision} limit 1`;
        if (!row) conflict();
        if (doc.connections?.[id]) delete doc.connections[id].credential;
      });
    },
  };
}
export function deviceId(c:Context,id:string,revision:string) {
  return updateSecrets(c,async (doc,tx)=>{
    const [row]=await tx`select 1 from rpe_v5.rpe_connection where id=${id} and revision=${revision} limit 1`;
    if (!row) conflict();
    return ((doc.connections ??= {})[id] ??= {}).deviceId ??= key();
  });
}

type Capability="mcp-command"|"acp-local-app";
export async function approvals(dir:string,capability:Capability) {
  const doc=await readPrivate<{version:number;grants:{capability:string;fingerprint:string}[]}>(join(dir,"consents.json"));
  const grants=doc?.version===1 && Array.isArray(doc.grants) ? doc.grants : [];
  return new Set(grants.filter(g=>g?.capability===capability).map(g=>g.fingerprint));
}
export async function hasConsent(dir:string,capability:Capability,fingerprint:string) {
  return (await approvals(dir,capability)).has(fingerprint);
}
export function consentRequired():never {
  throw new ApiFault("owner_consent_required","Approve this configuration with rpe allow on the server first.");
}
// Subscribe before the read so a concurrent CLI deny cannot slip between checking and opening.
export async function consent(dir:string,capability:Capability,config:AcpConfig|McpConnection) {
  const gate=new OwnerGate(),fingerprint=configFingerprint(config);
  let revoked=false;
  const close=()=>{ revoked=true;gate.revoke(config.name,fingerprint);watcher.close(); };
  const watcher=watch(dir,{persistent:false},(_event,name)=>{
    if (!name || name==="consents.json") {
      void hasConsent(dir,capability,fingerprint).then(valid=>{if (!valid) close();},close);
    }
  });
  watcher.on("error",close);
  try {
    if (!await hasConsent(dir,capability,fingerprint) || revoked) consentRequired();
    gate.enable(config);
    return {gate,fingerprint,[Symbol.dispose]:close};
  } catch(e) {close();throw e;}
}
