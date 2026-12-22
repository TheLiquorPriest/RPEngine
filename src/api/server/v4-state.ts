// CORE §§11–13 and API §§11.8,12.3. Carry forward owner settings once,
// independently of the world cutover (an installation can have no worlds).
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Credential } from "@earendil-works/pi-ai";
import type { Sql, TransactionSql } from "postgres";
import type { KernelSupervisor } from "../../supervisor";
import { backfillV4Prose, proseMarker, repairSeatConnections, repairV4Prose } from "../../kernel/migrate";
import { flightLog, flushFlightLog } from "../../kernel/log";
import { configuredLumiverse } from "../../kernel/migrate/lumiverse-reader";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { profile, type Profile } from "../acp/connections";
import { editSecrets } from "../acp/store";
import { keys, privateWrite } from "../cli/local";
import { checkId } from "./wire";

type Limit = number | {tokens:number};
interface LegacyConnection {
  id:string; name?:string; provider:string; api?:string; auth?:string;
  model?:string; effort?:string; baseUrl?:string;
  limits?:Record<string,{
    contextWindow?:Limit; maxTokens?:Limit; pictures?:{takes:boolean}; supportsImages?:boolean;
    cost?:Profile["pricing"];
  }>;
}
type Models = {connections?:LegacyConnection[];default?:string};
type Secrets = {keys?:Record<string,string>;signins?:Record<string,Credential>};
type Choice = {connection?:string;model?:string;effort?:string;connectionId?:string;modelId?:string;thinkingLevel?:string;
  enabled?:boolean;limits?:Record<string,unknown>;sampling?:Record<string,unknown>};
type Binding = {connectionId:string;modelId:string;effort:string};
const tokens = (v?:Limit) => typeof v === "number" ? v : v?.tokens;
function connection(c:LegacyConnection) {
  const limits:NonNullable<Profile["limits"]> = Object.create(null);
  const prices:NonNullable<Profile["prices"]> = Object.create(null);
  for (const [model,lim] of Object.entries(c.limits ?? {})) {
    limits[model] = {contextWindow:tokens(lim.contextWindow),maxTokens:tokens(lim.maxTokens),
      supportsImages:lim.pictures?.takes ?? lim.supportsImages};
    if (lim.cost) {
      const {input,output,cacheRead,cacheWrite} = lim.cost;
      prices[model] = {input,output,cacheRead,cacheWrite};
    }
  }
  const fields = {label:c.name || c.id,modelId:c.model || undefined,effort:c.effort || undefined,
    limits:Object.keys(limits).length ? limits : undefined,prices:Object.keys(prices).length ? prices : undefined};
  if (c.provider === "openai-compatible") return profile({...fields,kind:"openai_compatible",baseUrl:c.baseUrl,
    api:c.api === "openai-responses" ? c.api : "openai-completions"});
  if (c.provider === "anthropic-compatible") return profile({...fields,kind:"api_key",
    provider:"anthropic",api:"anthropic-messages",baseUrl:c.baseUrl});
  if (c.auth === "signin") return profile({...fields,kind:"oauth",provider:c.provider});
  if (c.provider === "amazon-bedrock") return profile({...fields,kind:"bedrock"});
  return profile({...fields,kind:"api_key",provider:c.provider,baseUrl:c.baseUrl || undefined});
}

async function importConnections(tx:TransactionSql,dataDir:string,models:Record<string,Models>) {
  const all:LegacyConnection[] = [];
  let preferred:LegacyConnection|undefined;
  const find = (list:LegacyConnection[],ref?:string) => ref ?
    list.find(c=>c.id===ref) ?? list.find(c=>c.name===ref) : undefined;
  if (Object.keys(models).length) await editSecrets(tx,dataDir,async doc=>{
    const parts = doc.parts as {models?:Record<string,Secrets> & Secrets}|undefined;
    for (const [user,settings] of Object.entries(models)) {
      const list = settings.connections ?? [];
      const secrets = parts?.models?.[user] ?? parts?.models;
      for (const c of list) {
        if (!checkId(c.id)) throw Error("Check connection IDs in RPE-global.yml.");
        const saved = connection(c);
        const [inserted] = await tx`insert into rpe_v5.rpe_connection(id,profile,revision)
          values(${c.id},${tx.json(saved)},gen_random_uuid()) on conflict do nothing returning id`;
        if (inserted) {
          const key = secrets?.keys?.[c.id];
          const credential = saved.kind === "oauth" ? secrets?.signins?.[c.provider] :
            key ? {type:"api_key" as const,key} : undefined;
          if (credential) (doc.connections ??= {})[c.id] ??= {credential};
        }
        all.push(c);
      }
      preferred ??= find(list,settings.default);
    }
  });
  const [fallback] = await tx<{id:string;model:string|null;effort:string|null}[]>`
    select id,profile->>'modelId' model,profile->>'effort' effort from rpe_v5.rpe_connection
    where profile->>'kind' is distinct from 'antigravity_acp'
    order by case when id=${preferred?.id ?? null} then 0 else 1 end,id limit 1`;
  const bind = (config:Choice):Binding|undefined=>{
    const ref = config.connectionId || config.connection;
    const named = ref && ref!=="default" ? find(all,ref) : undefined;
    const c = named ?? fallback;
    if (!c || !ref && !preferred && !config.modelId && !config.model) return;
    const deleted = ref && ref!=="default" && !named;
    const modelId = deleted && c.model || config.modelId || config.model || c.model;
    if (modelId) return {connectionId:c.id,modelId,effort:config.effort || config.thinkingLevel || c.effort || "high"};
  };
  return {bind,fallback};
}

function yaml<T>(files:Map<string,string>,path:string):Partial<T> {
  const text = files.get(path);
  if (!text) return {};
  try { return (Bun.YAML.parse(text) ?? {}) as Partial<T>; }
  catch { throw Error("Check the YAML in files/" + path + "."); }
}
async function importFiles(tx:TransactionSql,root:string) {
  const config = new Map<string,string>();
  async function walk(dir:string) {
    const entries = await readdir(join(root,dir),{withFileTypes:true}).catch((e:NodeJS.ErrnoException)=>{
      if (e.code!=="ENOENT") throw e;
      return [];
    });
    for (const entry of entries) {
      const name = entry.name, path = dir ? dir+"/"+name : name;
      if (entry.isDirectory()) {
        if (!dir && ![".agents",".rules",".skills",".prompts",".profiles"].includes(name)) continue;
        if (["defaults","chats","imported","jobs","persistent-workspace"].includes(name)) continue;
        await walk(path);
        continue;
      }
      if (!entry.isFile() || !/\.(?:md|ya?ml)$/i.test(name)) continue;
      if (!dir && !["RPE-global.yml","ALL-AGENTS.md","AGENTS.md"].includes(name)) continue;
      const isProfile = path.startsWith(".profiles/");
      const stub = (isProfile || path.startsWith(".agents/")) && name === "config.yml";
      if (isProfile && name!=="profile.yml" && !stub) continue;
      const content = await readFile(join(root,path),"utf8");
      if (isProfile || stub || path==="RPE-global.yml") config.set(path,content);
      if (isProfile || stub) continue;
      await tx`insert into rpe_v5.rpe_guidance_artifact(artifact_id,layer,rel_path,content,updated_at)
        select gen_random_uuid(),'global',${path},${content},${Date.now()} where not exists (
          select 1 from rpe_v5.rpe_guidance_artifact where layer='global' and world_id='' and branch_id='' and rel_path=${path})`;
    }
  }
  await walk("");
  return config;
}

async function importCompany(tx:TransactionSql,dataDir:string,files:Map<string,string>) {
  const global = yaml<{models:Record<string,Models>}>(files,"RPE-global.yml");
  const {bind,fallback} = await importConnections(tx,dataDir,global.models ?? {});
  const roles = Object.keys(SEAT_EPISTEMIC_MATRIX).map(name=>name==="Principal Character" ?
    "character" : name.toLowerCase().replaceAll(" ","-"));
  const choice = (root:string,role:string)=>yaml<Choice>(files,root+"/"+role+"/config.yml");
  const common = choice(".agents","_all");
  for (const role of roles) {
    const local = choice(".agents",role);
    const settings = {...common,...local};
    const config:Partial<Binding> & {enabled?:boolean;limits?:Record<string,number>;sampling?:Record<string,number>} =
      bind(settings) ?? {};
    if (typeof settings.enabled==="boolean") config.enabled=settings.enabled;
    if (!config.effort && (settings.effort || settings.thinkingLevel)) config.effort=settings.effort || settings.thinkingLevel;
    // Null means inheritance in the old folder settings. Keep numeric
    // overrides even for roles whose provider has not been selected yet.
    for (const name of ["limits","sampling"] as const) {
      for (const layer of [common,local]) for (const [field,value] of Object.entries(layer[name] ?? {})) {
        if (typeof value==="number" && Number.isFinite(value) && (name==="sampling" || value>=0))
          (config[name] ??= {})[field] = value;
      }
    }
    if (Object.keys(config).length) await tx`insert into rpe_v5.rpe_seat_model_override(role,config,profile_id,updated_at)
      values(${role},${tx.json(config)},null,${Date.now()}) on conflict(role) do update
        set config=excluded.config || rpe_seat_model_override.config`;
  }
  for (const path of files.keys()) {
    const slug = /^\.profiles\/([^/]+)\/profile\.yml$/.exec(path)?.[1];
    if (!slug) continue;
    const root = ".profiles/"+slug;
    const meta = yaml<Choice & {name:string}>(files,path);
    const base = {...meta,...choice(root,"_all")};
    const bindings:Record<string,Binding> = Object.create(null);
    for (const role of roles) {
      if (!files.has(root+"/"+role+"/config.yml")) continue;
      const value = bind({...base,...choice(root,role)});
      if (value) bindings[role] = value;
    }
    const fallback = bind(base) ?? bindings.author ?? Object.values(bindings)[0];
    if (fallback) bindings.default = fallback;
    await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','',${"profile:"+slug},${tx.json({name:meta.name || slug,bindings,updatedAt:Date.now()})}) on conflict do nothing`;
  }
  return repairSeatConnections(tx,fallback ? [{role:"default",id:fallback.id,model:fallback.model}] : []);
}

async function importKeys(tx:TransactionSql,dataDir:string) {
  const [table] = await tx`select to_regclass('public.page_token') is not null as present`;
  if (!table.present) return;
  const existing = await keys(dataDir);
  const known = new Set(existing.map(k=>k.sha256));
  let after = "";
  const now = Date.now();
  for (;;) {
    const rows = await tx`select hash,made from public.page_token where kind in ('web','extension')
      and (expires is null or expires>${now}) and hash ~ '^[a-fA-F0-9]{64}$'
      and hash>${after} order by hash limit 200`;
    for (const {hash,made} of rows) {
      const sha256 = hash.toLowerCase();
      if (known.has(sha256)) continue;
      known.add(sha256);
      existing.push({id:sha256.slice(0,16),sha256,createdAt:Number(made)});
    }
    if (rows.length < 200) break;
    after = rows[rows.length-1].hash;
  }
  if (existing.length) await privateWrite(join(dataDir,"owner-keys.json"),JSON.stringify({version:1,keys:existing}));
}

export async function migrateV4SystemState(sql:Sql,dataDir:string,runtime?:{supervisor:KernelSupervisor;connectionUrl:string}) {
  const repaired = await sql.begin(async tx=>{
    const [labels] = await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','','migration.v4.timeline','true'::jsonb) on conflict do nothing returning key`;
    if (labels) await tx`update rpe_v5.rpe_reality set label='Main timeline' where reality_id='r1' and label='r1'`;
    // This row serializes the crossing and only becomes visible on commit.
    // File writes can survive an interrupted transaction and merge by ID on retry.
    const [first] = await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','','migration.v4.system','true'::jsonb) on conflict do nothing returning key`;
    if (!first) return;
    await tx`create index if not exists rpe_branch_recent_live on rpe_v5.rpe_branch(updated_at desc,branch_id)
      where disposition='live'`;
    const files = await importFiles(tx,join(dataDir,"files"));
    const count=await importCompany(tx,dataDir,files);
    await importKeys(tx,dataDir);
    return count;
  });
  if (repaired!==undefined) {
    flightLog.info({area:"migration",event:"migration.step",message:"Imported company settings and checked role connections.",
      data:{repaired}});
    await flushFlightLog();
  }
  // A restored installation may already have the system marker. A missing
  // source can appear on a later boot, so only mark a successful import.
  if ((await sql`select 1 from rpe_v5.rpe_system_setting where scope='global' and world_id='' and branch_id=''
      and key=${proseMarker} limit 1`).length) return;
  const lumiverseSqlitePath = await configuredLumiverse(dataDir);
  if (!lumiverseSqlitePath) return;
  if (runtime) await runtime.supervisor.dispatch(backfillV4Prose,{connectionUrl:runtime.connectionUrl,dataDir,lumiverseSqlitePath});
  else await repairV4Prose(sql,dataDir,lumiverseSqlitePath);
}
