// CORE §§11–13 and API §§11.8,12.3. Carry forward owner settings once,
// independently of the world cutover (an installation can have no worlds).
import { createSession, type Storage } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, openPostgresStorage, type RphDaemonHandle } from "rp-harness";
import { bindLineage, MuxArtifactDocFamily, MuxLineageDocToken, mutateMuxArtifact } from "pi-multiplex";
import { hydrateCampaign } from "../../kernel/migrate/campaign-hydrator";
import { stagePath, upgradeStandingActors } from "../../kernel/ddl/roles";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Credential } from "@earendil-works/pi-ai";
import type { Sql, TransactionSql } from "postgres";
import type { KernelSupervisor } from "../../supervisor";
import { backfillV4Prose, proseMarker, repairSeatConnections, repairV4Prose } from "../../kernel/migrate";
import { flightLog, flushFlightLog } from "../../kernel/log";
import { bookOf, configuredLumiverse, extractLegacyEntryTriggers, LumiverseReader, seedWikiSettings,
  SourceUnavailable, uidOf, wikiBooksMarker, type LumiverseWorldInfoSettings } from "../../kernel/migrate/lumiverse-reader";
import { jsonOrText, uuid } from "../../kernel/migrate/staging";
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
async function companyFiles(root:string) {
  const config=new Map<string,string>();
  async function walk(dir:string) {
    let entries;
    try { entries=await readdir(join(root,dir),{withFileTypes:true}); }
    catch (e) { if ((e as NodeJS.ErrnoException).code==="ENOENT") return; throw e; }
    for (const entry of entries) {
      const path=dir ? dir+"/"+entry.name : entry.name;
      if (entry.isDirectory() && (dir || path===".agents" || path===".profiles")) await walk(path);
      else if (entry.isFile() && (path==="RPE-global.yml" || dir && ["profile.yml","config.yml"].includes(entry.name))) {
        const target=stagePath(path);
        if (path===target || !config.has(target)) config.set(target,await readFile(join(root,path),"utf8"));
      }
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
    await hydrateCampaign(tx,dataDir);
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
    const files = await companyFiles(join(dataDir,"files"));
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
  if (!(await sql`select 1 from rpe_v5.rpe_system_setting where scope='global' and world_id='' and branch_id=''
      and key=${proseMarker} limit 1`).length) {
    const lumiverseSqlitePath = await configuredLumiverse(dataDir);
    if (lumiverseSqlitePath && runtime)
      await runtime.supervisor.dispatch(backfillV4Prose,{connectionUrl:runtime.connectionUrl,dataDir,lumiverseSqlitePath});
    else if (lumiverseSqlitePath) await repairV4Prose(sql,dataDir,lumiverseSqlitePath);
  }
  await repairMigratedV51WikiState(sql,dataDir);
}

const audienceMarker="migration.v51.wiki_audience_v1";

async function claimRepair(tx:TransactionSql,key:string) {
  const [row]=await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
    values ('global','','',${key},'true'::jsonb) on conflict do nothing returning key`;
  return !!row;
}

// Match the exact revision. A later public edit must never open a previous
// secret revision, a restricted seat list or a fragment inside a secret block.
async function repairAudience(tx:TransactionSql) {
  if (!await claimRepair(tx,audienceMarker)) return;
  const [counts]=await tx`with widened as (
    update rpe_v5.rpe_wiki_article set native_activation=jsonb_set(native_activation,'{audienceLayers}',
      case when epistemic_tier='meta_secret' or needs_public_review then '["company","gm","narrator"]'::jsonb
        else '["company","gm","narrator","public_cast"]'::jsonb end)
    where native_activation->'audienceLayers'='["company"]'::jsonb
      and (epistemic_tier in ('meta_secret','objective_truth','shared_belief') or needs_public_review)
    returning world_id,branch_id,slug,state_seq,epistemic_tier,needs_public_review,
      position('{{' in markdown_template)=0 as plain
  ), published as (
    select * from widened where epistemic_tier in ('objective_truth','shared_belief') and not needs_public_review
  ), unlocked as (
    update rpe_v5.rpe_kernel_receipt k set after_slice=jsonb_set(
      case when a.plain and k.after_slice#>'{parts,0,acl}'=k.after_slice->'membraneAcl'
        and jsonb_array_length(k.after_slice->'parts')=1
        then jsonb_set(k.after_slice,'{parts,0,acl}','{"visibility":"public"}')
        else k.after_slice end,'{membraneAcl}','{"visibility":"public"}')
    from published a where k.world_id=a.world_id and k.branch_id=a.branch_id and k.state_seq=a.state_seq
      and k.op_kind='wiki.article' and k.after_slice->>'slug'=a.slug
      and k.after_slice#>>'{membraneAcl,visibility}'='secret'
      and coalesce(k.after_slice#>'{membraneAcl,knownSeatIds}','[]')='[]'::jsonb
      and coalesce(k.after_slice#>'{membraneAcl,hiddenFromSeatIds}','[]')='[]'::jsonb
  ), refreshed as (
    update rpe_v5.rpe_search_chunk c set membrane_acl=
      (c.membrane_acl-'knownSeatIds'-'hiddenFromSeatIds')||'{"visibility":"public"}'::jsonb
    from published a where a.epistemic_tier='objective_truth' and a.plain and c.source_kind='wiki'
      and c.world_id=a.world_id and c.branch_id=a.branch_id and c.source_id=a.slug and c.state_seq=a.state_seq
      and c.membrane_acl->>'visibility'='secret' and not (c.membrane_acl ? 'twinHash')
      and coalesce(c.membrane_acl->'knownSeatIds','[]')='[]'::jsonb
      and coalesce(c.membrane_acl->'hiddenFromSeatIds','[]')='[]'::jsonb
      and not exists(select 1 from rpe_v5.rpe_kernel_receipt k where k.world_id=a.world_id and k.branch_id=a.branch_id
        and k.state_seq=a.state_seq and k.op_kind='wiki.article' and k.after_slice->>'slug'=a.slug
        and (k.after_slice#>>'{membraneAcl,visibility}'='restricted'
          or coalesce(k.after_slice#>'{membraneAcl,knownSeatIds}','[]')<>'[]'::jsonb
          or coalesce(k.after_slice#>'{membraneAcl,hiddenFromSeatIds}','[]')<>'[]'::jsonb))
  ) select count(*)::int as n from widened`;
  return Number(counts.n);
}

async function repairCollections(tx:TransactionSql,w:string,b:string,enabled:string[]) {
  const [counts]=await tx`with changed as (
    update rpe_v5.rpe_wiki_collection c set enabled=(c.collection_id=any(${enabled}::text[]))
    where c.world_id=${w} and c.branch_id=${b} and not c.deleted and c.activation_rule->>'triage_status'='unclassified'
      and c.enabled is distinct from (c.collection_id=any(${enabled}::text[]))
      and not exists(select 1 from rpe_v5.rpe_kernel_receipt k where k.world_id=c.world_id and k.branch_id=c.branch_id
        and k.op_kind='wiki.collection' and k.after_slice->'record'->>'collection_id'=c.collection_id)
    returning c.enabled
  ) select count(*) filter(where enabled)::int as enabled,count(*) filter(where not enabled)::int as disabled from changed`;

  // Resolve both heads before looking at enablement. A manual toggle on a
  // newer collection revision wins even when the imported row was enabled.
  if (enabled.length) await tx`with collections as (
    select distinct on (collection_id) collection_id,enabled,deleted from rpe_v5.rpe_wiki_collection
    where world_id=${w} and branch_id=${b} order by collection_id,state_seq desc
  ), articles as (
    select distinct on (slug) slug,collection_id,state_seq,deleted,legacy_trigger_facet->'memberCollectionIds' members
    from rpe_v5.rpe_wiki_article where world_id=${w} and branch_id=${b} order by slug,state_seq desc
  ), moves as (
    select a.slug,a.state_seq,m.id,m.n from articles a join collections c using(collection_id)
    cross join lateral (
      select x.id,x.n from jsonb_array_elements_text(a.members) with ordinality x(id,n)
      join collections other on other.collection_id=x.id and other.enabled and not other.deleted
      where x.id=any(${enabled}::text[]) order by x.n limit 1
    ) m where not a.deleted and not c.enabled
  ) update rpe_v5.rpe_wiki_article a set collection_id=m.id,legacy_trigger_facet=jsonb_set(a.legacy_trigger_facet,
      array['memberCollectionIds',(m.n-1)::text],to_jsonb(a.collection_id))
    from moves m where a.world_id=${w} and a.branch_id=${b} and a.slug=m.slug and a.state_seq=m.state_seq`;
  return counts;
}

type BookTargets={roots:{w:string;b:string}[];settings?:LumiverseWorldInfoSettings};

// Share one source walk per user across the root page. Send only the trigger
// fields and stable entry identity to Postgres, never the source body.
async function backfillBookTriggers(tx:TransactionSql,lumi:LumiverseReader,user:string|undefined,targets:BookTargets) {
  const where:Record<string,string>={};
  if (user && lumi.columns("world_book_entries").has("user_id")) where.user_id=user;
  const entries:{slug:string;facet:ReturnType<typeof extractLegacyEntryTriggers>["facet"];
    flags:{caseSensitive:boolean;wholeWord:boolean}}[]=[];
  let total=0;
  const roots=JSON.stringify(targets.roots);
  async function flush() {
    const changed=await tx`with entries as (
      select * from jsonb_to_recordset(${JSON.stringify(entries)}::text::jsonb) as e(slug text,facet jsonb,flags jsonb)
    ), roots as (
      select * from jsonb_to_recordset(${roots}::text::jsonb) as r(w text,b text)
    )
    update rpe_v5.rpe_wiki_article a set legacy_trigger_facet=a.legacy_trigger_facet||e.facet,
      native_activation=case when jsonb_typeof(a.native_activation->'customKeywordRule')='object'
        then jsonb_set(a.native_activation,'{customKeywordRule}',(a.native_activation->'customKeywordRule')||e.flags)
        else a.native_activation end
      from entries e,roots r where a.world_id=r.w and a.branch_id=r.b and a.slug=e.slug
        and a.legacy_trigger_facet->>'readOnlyMigrationFacet'='true'
        and (not (a.legacy_trigger_facet @> e.facet) or (jsonb_typeof(a.native_activation->'customKeywordRule')='object'
          and not ((a.native_activation->'customKeywordRule') @> e.flags)))`;
    total+=changed.count;
    entries.length=0;
  }
  for (const row of lumi.records("world_book_entries",where)) {
    const e={...row,...jsonOrText(row.doc_json ?? row.data_json ?? row.entry_json ?? {})};
    const {facet,...flags}=extractLegacyEntryTriggers(e,targets.settings);
    entries.push({slug:"book-"+uuid(bookOf(e),uidOf(e)),facet,flags});
    if (entries.length===200) await flush();
  }
  if (entries.length) await flush();
  return total;
}

async function repairChatBooks(tx:TransactionSql,lumi:LumiverseReader) {
  if (!await claimRepair(tx,wikiBooksMarker)) return;
  let world="",branch="",enabledCollections=0,disabledCollections=0,backfilledTriggers=0;
  for (;;) {
    const roots=await tx`select world_id,branch_id from rpe_v5.rpe_branch
      where parent_branch_id is null and disposition='live' and (world_id,branch_id)>(${world},${branch})
      order by world_id,branch_id limit 100`;
    const targets=new Map<string|undefined,BookTargets>();
    for (const {world_id:w,branch_id:b} of roots) {
      world=w;
      branch=b;
      const sourceBranch=b.startsWith(w+":") ? b.slice(w.length+1) : b;
      const attached=lumi.chatWorldBookAttachments(sourceBranch);
      if (!attached) continue;
      if (attached.worldInfoSettings) await seedWikiSettings(tx,w,attached.worldInfoSettings);
      const enabled=[...attached.attachedBookIds].filter(id=>id!==attached.lumibooksDigestBookId);
      const counts=await repairCollections(tx,w,b,enabled);
      enabledCollections+=counts.enabled;
      disabledCollections+=counts.disabled;
      const target:BookTargets=targets.get(attached.userId) ?? {roots:[],settings:attached.worldInfoSettings};
      target.roots.push({w,b});
      targets.set(attached.userId,target);
    }
    for (const [user,target] of targets) backfilledTriggers+=await backfillBookTriggers(tx,lumi,user,target);
    if (roots.length<100) break;
  }
  await lumi.verify();
  return {enabledCollections,disabledCollections,backfilledTriggers};
}

async function repairMigratedV51WikiState(sql:Sql,dataDir:string) {
  const markers=await sql`select key from rpe_v5.rpe_system_setting where scope='global' and world_id='' and branch_id=''
    and key in (${audienceMarker},${wikiBooksMarker}) limit 2`;
  if (markers.length===2) return;
  const updated=markers.some(r=>r.key===audienceMarker) ? undefined : await sql.begin(repairAudience);
  let books:Awaited<ReturnType<typeof repairChatBooks>>;
  try {
    if (!markers.some(r=>r.key===wikiBooksMarker)) {
      using lumi=await LumiverseReader.open(await configuredLumiverse(dataDir));
      if (lumi) books=await sql.begin(tx=>repairChatBooks(tx,lumi));
    }
  } catch (error) {
    if (!(error instanceof SourceUnavailable)) throw error;
    flightLog.warn({area:"migration",event:"migration.wiki_repair_deferred",message:error.message});
    await flushFlightLog();
  } finally {
    if (updated!==undefined || books) {
      flightLog.info({area:"migration",event:"migration.wiki_repair",
        message:"Repaired imported World Book canon activation and story book attachments.",
        data:{updatedArticles:updated ?? 0,enabledCollections:books?.enabledCollections ?? 0,
          disabledCollections:books?.disabledCollections ?? 0,backfilledTriggers:books?.backfilledTriggers ?? 0}});
      await flushFlightLog();
    }
  }
}

// CORE §13.1 #3. Synthetic v4 session IDs are replaced by provisionBranchSessions.
// Pi commits precede the marker. A restart skips already committed parts.
export async function finalizeCampaignSessions(daemon:RphDaemonHandle) {
  const {sql}=daemon.pg;
  await sql.begin(async tx=>{
    if (!await claimRepair(tx,"migration.v52.campaign_sessions_v1")) return;
    // The daemon may have imported legacy RPH documents after schema upgrade.
    await upgradeStandingActors(tx);
    await tx`create temp table campaign_session_parts on commit drop as
      select world_id,branch_id,rel_path,state_seq,row_number() over (partition by world_id,branch_id
        order by meta->>'windowName',(meta->>'order')::bigint,rel_path) as ordinal
      from (select distinct on (a.world_id,a.branch_id,a.rel_path) a.world_id,a.branch_id,a.rel_path,a.state_seq,
        a.metadata_jsonb meta,a.deleted from rpe_v5.rpe_workspace_artifact a join rpe_v5.rpe_branch b
          on a.world_id=b.world_id and a.branch_id=b.branch_id and a.state_seq<=b.head_seq
        where a.scope_kind='window_desk' and b.disposition in ('live','rehearsal')
        order by a.world_id,a.branch_id,a.rel_path,a.state_seq desc) current
      where not deleted and meta ? 'windowName' and meta ? 'partName'`;
    await tx`create unique index on campaign_session_parts(world_id,branch_id,ordinal)`;
    let world="",after="";
    for (;;) {
      const [branch]=await tx`select b.world_id,b.branch_id,b.rph_session_id from rpe_v5.rpe_branch b
        where (b.world_id,b.branch_id)>(${world},${after}) and exists(
          select from campaign_session_parts a where a.world_id=b.world_id and a.branch_id=b.branch_id)
        order by b.world_id,b.branch_id limit 1`;
      if (!branch) break;
      world=branch.world_id;
      after=branch.branch_id;
      const sessionId=branch.rph_session_id;
      const storage=await openPostgresStorage(sql,sessionId,{ownsPool:false});
      const writer=createSession(storage), parents=new Map<string,Storage>();
      try {
        const lineage=await writer.snapshot(MuxLineageDocToken,"header",BACKGROUND_CONTEXT);
        if (!lineage || lineage.sessionId!==sessionId) throw Error("Missing branch lineage during window hydration");
        for (const parent of lineage.ancestry) if (!parents.has(parent.sessionId))
          parents.set(parent.sessionId,await openPostgresStorage(sql,parent.sessionId,{ownsPool:false}));
        let cursor=0;
        for (;;) {
          const [part]=await tx`select ordinal,rel_path,content_inline,metadata_jsonb,owner_seat_id,
              cold_content_sha256,byte_size,updated_at from campaign_session_parts p
            join rpe_v5.rpe_workspace_artifact a using(world_id,branch_id,rel_path,state_seq)
            where world_id=${world} and branch_id=${after} and scope_kind='window_desk'
              and ordinal>${cursor} order by ordinal limit 1`;
          if (!part) break;
          cursor=Number(part.ordinal);
          const id="window-"+uuid(branch.world_id,branch.branch_id,part.metadata_jsonb.windowName);
          const partId=uuid(id,part.metadata_jsonb.partName);
          const metadata={...part.metadata_jsonb,path:part.rel_path,byteSize:Number(part.byte_size),
            ...(part.cold_content_sha256 && {isColdArchive:true,coldContentSha256:part.cold_content_sha256})};
          const prior=await writer.snapshot(MuxArtifactDocFamily,id,BACKGROUND_CONTEXT);
          if (prior?.partOrder.includes(partId)) continue;
          const seat=part.owner_seat_id;
          const allowSeats:string[]=part.metadata_jsonb.allowSeats;
          if (!seat || !Array.isArray(allowSeats) || !allowSeats.includes(seat)) throw Error("Missing migrated window membership");
          await writer.commit(async edit=>{
            if (lineage.ancestry.length) await bindLineage(edit,parents,BACKGROUND_CONTEXT);
            if (!prior) {
              const created=await mutateMuxArtifact(edit,{action:"create",artifactId:id,kind:"Window",expectedRevision:0,
                membrane:{allowSeats},now:Number(part.updated_at)});
              if (!created.ok) throw Error("Window creation failed: "+created.error);
            }
            const saved=await mutateMuxArtifact(edit,{action:"upsertPart",artifactId:id,partId,authorSeatId:seat,
              expectedRevision:prior?.revision ?? 1,content:part.content_inline,metadata,now:Number(part.updated_at)});
            if (!saved.ok) throw Error("Window hydration failed: "+saved.error);
          },BACKGROUND_CONTEXT);
        }
      } finally {
        await writer.close(BACKGROUND_CONTEXT);
        await Promise.all([...parents.values()].map(parent=>parent.close(BACKGROUND_CONTEXT)));
      }
    }
  });
}
