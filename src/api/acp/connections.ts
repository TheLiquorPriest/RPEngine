// API §§1,11.8, CORE §§1.2,7.3,12, CONTRACT §4. A connection has one public
// profile, a separate credential and a revision that fences stale sign-ins and probes.
import type { TransactionSql } from "postgres";
import { join, resolve } from "node:path";
import { bool, int, nullable, map, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { builtinProviders, configFingerprint, createAgyAcpConfig, OPENAI_COMPATIBLE_PROVIDER } from "rp-harness";
import { conflict, id, invalid, key, label, missing, one, page, type Context } from "../server/wire";
import { approvals, updateSecrets } from "./store";

const kind=oneOf(["api_key","oauth","openai_compatible","bedrock","antigravity_acp"]);
const rate=opt(num({minimum:0}));
export const pricing=obj({input:rate,output:rate,cacheRead:rate,cacheWrite:rate});
const fields={maxConcurrentAcpPrompts:opt(int({minimum:1})),modelId:opt(label),baseUrl:opt(label),pricing:opt(pricing),prices:opt(map(pricing)),
  api:opt(oneOf(["openai-completions","openai-responses","anthropic-messages"])),effort:opt(id),
  limits:opt(map(obj({contextWindow:rate,maxTokens:rate,supportsImages:opt(bool())}))),
  replyFormat:opt(oneOf(["streaming_tags","two_step"])),audioMode:opt(oneOf(["default","sent","off"])),
  harnessVersion:opt(label),binaryPath:opt(label)};
const credentials={apiKey:opt(str({minLength:1})),env:opt(map(str()))};
export const create=obj({label,kind,provider:opt(id),...fields,...credentials});
export const patch=obj({fallbackConnectionId:opt(nullable(id)),label:opt(label),...fields,...credentials});
export const catalogPage={limit:page.limit,cursor:page.cursor};
export const discover=obj({...catalogPage,connectionId:opt(id),kind:opt(kind),provider:opt(id),modelId:opt(label),baseUrl:opt(label),
  pricing:opt(pricing),prices:opt(map(pricing)),apiKey:credentials.apiKey,live:opt(bool())});
export type Profile=Omit<Static<typeof create>,"apiKey"|"env"|"provider"> & {provider:string};
export type Connection=Profile & {id:string;revision:string;fallbackConnectionId?:string};
// CONTRACT §11.5. Listing a connection fingerprints the same isolated launch
// as the probe and seat, without creating files on a passive read.
export function acpProfileDirs(dataDir:string,connectionId:string) {
  if (!dataDir || !/^[-a-zA-Z0-9._]+$/.test(connectionId) || connectionId==="." || connectionId==="..") invalid();
  const root=resolve(dataDir,"acp"),base=join(root,connectionId);
  return {root,base,app:join(base,"app-data"),gemini:join(base,"gemini")};
}
export function acpConfig(p:Profile & {id:string},dataDir:string) {
  const {base,gemini}=acpProfileDirs(dataDir,p.id);
  const env:Record<string,string>={HOME:base,AGY_CLI_FORCE_FILE_TOKEN_STORAGE:"true"};
  for (const key of ["PATH","LANG","TMPDIR"]) {
    const value=process.env[key];
    if (value!==undefined) env[key]=value;
  }
  // The app-data flag names a directory relative to the Gemini directory.
  const config=createAgyAcpConfig({binaryPath:p.binaryPath,extraArgs:["--app-data-dir","antigravity-cli",
    "--gemini-dir",gemini,"--include-default-customizations=false","--disable-telemetry"]});
  return {...config,env};
}

export function profile(q:Omit<Static<typeof create>,"apiKey"|"env">):Profile {
  const acp=q.kind==="antigravity_acp",compatible=q.kind==="openai_compatible";
  const provider=acp ? "agy" : q.kind==="bedrock" ? "amazon-bedrock" :
    compatible ? OPENAI_COMPATIBLE_PROVIDER : q.provider ?? invalid();
  if (q.provider && q.provider!==provider || !acp && (q.maxConcurrentAcpPrompts!=null || q.binaryPath || q.harnessVersion)) invalid();
  if (acp && (q.baseUrl || q.pricing || q.prices) || compatible && !q.baseUrl) invalid();
  if (q.baseUrl) {
    if (q.kind==="oauth" || q.kind==="bedrock" || !URL.canParse(q.baseUrl)) invalid();
    const u=new URL(q.baseUrl);
    if (!["http:","https:"].includes(u.protocol) || u.username || u.password || u.search || u.hash) invalid();
  }
  if (!compatible && !acp) {
    const definition=builtinProviders().find(p=>p.id===provider);
    if (!definition || !(q.kind==="oauth" ? definition.auth.oauth : definition.auth.apiKey)) invalid("Choose a matching provider and sign-in method.");
  }
  return {...q,...acp && {maxConcurrentAcpPrompts:q.maxConcurrentAcpPrompts ?? 2},provider,replyFormat:q.replyFormat ?? "streaming_tags",audioMode:q.audioMode ?? "default"};
}
type Row={id:string;profile:Profile;revision:string;fallback_connection_id:string|null;probe?:unknown};
const record=(r:Row):Connection=>({...r.profile,...r.profile.kind==="antigravity_acp" && {maxConcurrentAcpPrompts:r.profile.maxConcurrentAcpPrompts ?? 2},id:r.id,revision:r.revision,fallbackConnectionId:r.fallback_connection_id ?? undefined});
export async function connection(c:Context,name=c.params.id) {
  return record(one(await c.sql<Row[]>`select * from rpe_v5.rpe_connection where id=${name} limit 1`));
}
export async function list(c:Context,name?:string) {
  const rows=await c.sql<Row[]>`select a.*,p.result as probe from rpe_v5.rpe_connection a
    left join rpe_v5.rpe_connection_probe p on p.connection_id=a.id and p.model_id=a.profile->>'modelId'
      and p.harness_version=a.profile->>'harnessVersion'
    ${name ? c.sql`where a.id=${name}` : c.sql``} order by a.id limit ${name ? 1 : 200}`;
  if (name && !rows.length) missing();
  const approvedApps=rows.some(row=>row.profile.kind==="antigravity_acp")
    ? await approvals(c.owner!.dataDir,"acp-local-app") : undefined;
  return rows.map(row=>{
    const {revision,...publicRecord}=record(row);
    if (publicRecord.kind!=="antigravity_acp") return publicRecord;
    const fingerprint=configFingerprint(acpConfig(publicRecord,c.owner!.dataDir));
    const approved=approvedApps?.has(fingerprint);
    return {...publicRecord,fingerprint,acpStatus:approved ? "approved" : "approval_required",acpProbe:row.probe};
  });
}
export async function save(c:Context,q:Static<typeof create>|Static<typeof patch>) {
  const {apiKey,env,fallbackConnectionId,...fields}={fallbackConnectionId:undefined as string|null|undefined,...q};
  const name=c.params.id ?? key();
  await updateSecrets(c,async (doc,tx)=>{
    if (fallbackConnectionId!==undefined) await tx`select pg_advisory_xact_lock(hashtext('rpe_v5.rpe_connection.fallback'))`;
    const [current]=await tx<Row[]>`select * from rpe_v5.rpe_connection where id=${name} limit 1 for update`;
    if (c.params.id && !current) missing();
    if (!c.params.id && current) conflict();
    const next=profile("kind" in fields ? fields : {...current.profile,...fields});
    if ((apiKey || env) && (next.kind==="oauth" || next.kind==="antigravity_acp")) invalid();
    const entries=doc.connections ??= {};
    const old=entries[name]?.credential;
    if (current && next.baseUrl!==current.profile.baseUrl && old && !apiKey) invalid("Re-enter the key to change the provider address.");
    if (apiKey || env) {
      const prior=old?.type==="api_key" && current?.profile.baseUrl===next.baseUrl ? old : undefined;
      entries[name]={credential:{type:"api_key",key:apiKey ?? prior?.key,env:env ? {...prior?.env,...env} : prior?.env}};
    }
    if (current) {
      await tx`update rpe_v5.rpe_connection set profile=${tx.json(next)},revision=${key()} where id=${name}`;
      if (fallbackConnectionId!==undefined) await setFallback(tx,current,fallbackConnectionId ?? undefined);
      if (current.profile.binaryPath!==next.binaryPath)
        await tx`delete from rpe_v5.rpe_connection_probe where connection_id=${name}`;
    } else await tx`insert into rpe_v5.rpe_connection(id,profile,revision) values (${name},${tx.json(next)},${key()})`;
  });
  return one(await list(c,name));
}
export async function remove(c:Context) {
  return updateSecrets(c,async (doc,tx)=>{
    const row=one(await tx`delete from rpe_v5.rpe_connection where id=${c.params.id} returning id`);
    if (doc.connections) delete doc.connections[c.params.id];
    return row;
  });
}
export async function fallback(c:Context,destination?:string) {
  await c.sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(hashtext('rpe_v5.rpe_connection.fallback'))`;
    const source=one(await tx<Row[]>`select * from rpe_v5.rpe_connection where id=${c.params.id} limit 1 for update`);
    await setFallback(tx,source,destination);
  });
  return one(await list(c,c.params.id));
}
async function setFallback(tx:TransactionSql,source:Row,destination?:string) {
    if (source.id===destination) invalid();
    if (destination) {
      const target=one(await tx<Row[]>`select * from rpe_v5.rpe_connection where id=${destination} limit 1 for share`);
      if (target.profile.kind==="antigravity_acp" || !target.profile.modelId) invalid("Choose a direct connection with a model.");
      const [cycle]=await tx`with recursive links(id) as (values(${destination}::text) union
        select a.fallback_connection_id from rpe_v5.rpe_connection a join links on a.id=links.id)
        select id from links where id=${source.id} limit 1`;
      if (cycle) invalid("Choose a fallback that doesn’t loop back to this connection.");
    }
    await tx`update rpe_v5.rpe_connection set fallback_connection_id=${destination ?? null} where id=${source.id}`;
}
