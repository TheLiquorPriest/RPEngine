// CORE §13.1 #3. One read-only legacy snapshot and a one-shot transaction.
// Disk heads take precedence. Keep older distinct SQLite versions as private history.
import type { Database } from "bun:sqlite";
import { openSnapshot } from "./sqlite-reader";
import { lstat, opendir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { flightLog } from "../log";
import { sha, uuid, type Tx } from "./staging";
import { stagePath, upgradeCampaignRoles } from "../ddl/roles";
import { isUtf8 } from "node:buffer";
import { archiveSource, foldWindows, inlinePart, windowPart, type WindowText } from "./window-stream";

type Target={world:string;branch:string;seq:number;path:string};
type Source={text:string;updated:number;source:string};
const marker="migration.v52.campaign_files_v1";
const layer=(t:Target)=>t.branch ? "branch" : t.world ? "world" : "global";
function logical(path:string) {
  return stagePath(path.replace(/^\.workflows\//,"workflows/").replace(/^(agents|prompts|rules|skills)\//,".$1/").replace(
    /^chat-defaults\/(WORLD|BOUNDARIES|SHOWRUNNER_NOTES|WRITING|SIMULATION)\.md$/,"$1.md"));
}
const relativePath=(path:string)=>path.replace(/^\/+|\/+$/g,"").replace(/^(?:\.\/)?files\/+/,"");
function isIgnoredRuntimePath(relPath:string):boolean {
  const path=relPath.replace(/^\/+|\/+$/g,"");
  return /^(?:rph(?:\.pre-[^/]+)?\.sqlite.*|index\.sqlite.*|lock\.db.*|.*\.(?:sqlite3?|db)(?:-(?:wal|shm|journal)|\.telemetry)?)$/i.test(basename(path))
    || /(?:^|\/)(?:\.hooks|hooks|\.tools|tools)(?:\/|$)/.test(path)
    || /^chats\/[^/]+\/[^/]+\/(?:sessions|turns|jobs)(?:\/|$)/.test(path)
    || /^(?:defaults|\.profiles|jobs)(?:\/|$)/.test(path);
}
async function exists(path:string) {
  try { return await lstat(path); }
  catch (e) { if ((e as NodeJS.ErrnoException).code!=="ENOENT") throw e; }
}
async function* walk(root:string,dir=""):AsyncGenerator<string> {
  const folder=join(root,dir);
  if (!(await exists(folder))?.isDirectory()) return;
  for await (const entry of await opendir(folder)) {
    const path=dir ? dir+"/"+entry.name : entry.name;
    if (isIgnoredRuntimePath(path)) continue;
    if (entry.isDirectory()) {
      if (dir || [".agents",".rules",".skills",".prompts",".workflows","workflows","chats","persistent-workspace","imported"].includes(path))
        yield* walk(root,path);
    } else if (entry.isFile() && (dir || /\.(md|ya?ml)$/i.test(path))) yield path;
  }
}

async function supplement(root:string,t:Target,text:string,base?:string) {
  // Campaign pillars replace their instructional starter text. An agent's
  // branch prompt is also a complete document, regardless of its length.
  if (!/\.md$/i.test(t.path) || /^(?:chat-defaults\/)?(?:WORLD|BOUNDARIES|SHOWRUNNER_NOTES)\.md$/.test(t.path) ||
      t.branch && /^\.?agents\/[^/]+\/system-prompt\.md$/.test(t.path)) return false;
  for (const path of new Set([t.path,t.path.replace(/^\./,""),"chat-defaults/"+t.path])) {
    const file=resolve(root,"defaults",path);
    if (!file.startsWith(resolve(root,"defaults")+"/") || !(await exists(file))?.isFile() || await realpath(file)!==file) continue;
    const shipped=await readFile(file,"utf8");
    if (sha(shipped)===base) return false;
    return Buffer.byteLength(text)*2<Buffer.byteLength(shipped);
  }
}

function* folders(db:Database) {
  const read=db.query<{rid:bigint;person:string;folder:string;chat:string;world:string|null},[bigint]>(
    `select t.rowid rid,t."character" person,t.folder,t.chat,c.world from tree_chat t left join chat c
      on t."user"=c."user" and t.chat=c.id where t.rowid>? order by t.rowid limit 100`);
  let cursor=0n;
  for (;;) {
    const page=read.all(cursor);
    yield* page;
    if (page.length<100) return;
    cursor=page.at(-1)!.rid;
  }
}

function* versionsOf(db:Database) {
  const read=db.query<{file:string;at:bigint;user:string;rid:bigint},[string,string,bigint,bigint]>(
    `select rowid rid,"user",file,at from file_version
      where ("user",file,-at,rowid)>(?,?,?,?) order by "user",file,at desc,rowid limit 64`);
  let cursor:[string,string,bigint,bigint]=["","",-9223372036854775808n,0n];
  for (;;) {
    const page=read.all(...cursor);
    yield* page;
    if (page.length<64) return;
    const last=page.at(-1)!;
    cursor=[last.user,last.file,-last.at,last.rid];
  }
}

function* carriedRows(db:Database) {
  const read=db.query<{rid:bigint;level:string;scope_key:string;key_json:string;at:bigint},[bigint]>(
    "select rowid rid,level,scope_key,key_json,at from tree_carried where rowid>? order by rowid limit 1");
  let cursor=0n;
  for (;;) {
    const row=read.get(cursor);
    if (!row) return;
    yield row;
    cursor=row.rid;
  }
}

async function mapFolders(tx:Tx,db?:Database) {
  await tx`create temp table campaign_chats(person text,folder text,chat text,world text,branch text,seq bigint,
    primary key(person,folder,branch)) on commit drop`;
  if (db?.query("select 1 from sqlite_schema where name='tree_chat' limit 1").get()) {
    for (const row of folders(db)) {
      await tx`insert into campaign_chats select ${row.person},${row.folder},${row.chat},world_id,branch_id,head_seq
        from rpe_v5.rpe_branch where (branch_id=world_id||':'||${row.chat} or branch_id=${row.chat})
          and (${row.world}::text is null or world_id=${row.world}) on conflict do nothing`;
    }
  }
}
async function targets(tx:Tx,path:string):Promise<Target[]> {
  if (!path.startsWith("chats/")) return [{world:"",branch:"",seq:0,path:logical(path)}];
  const [,person,folder,...tail]=path.split("/");
  if (!folder) return [];
  const rows=await tx`select world,branch,seq from campaign_chats where person=${person} and folder=${folder} limit 2`;
  if (rows.length===1 && tail.length)
    return [{world:rows[0].world,branch:rows[0].branch,seq:Number(rows[0].seq),path:logical(tail.join("/"))}];
  if (rows.length || tail.length && !/^(agents|skills|rules|prompts|workflows|persistent-workspace|workspace|\.agents|\.skills|\.rules|\.prompts|\.workflows)$/.test(folder)) return [];
  const found:Target[]=[];
  let after="";
  for (;;) {
    const worlds=await tx`select distinct world from campaign_chats where person=${person} and world>${after} order by world limit 100`;
    for (const row of worlds) found.push({world:row.world,branch:"",seq:0,path:logical([folder,...tail].join("/"))});
    if (worlds.length<100) return found;
    after=worlds.at(-1)!.world;
  }
}

function owner(path:string) {
  const [scope,id,third]=path.split("/");
  if (scope==="unmapped") return {visibility:"private_cast",seat:null};
  if (scope==="workspace" && id==="cast") return {visibility:"private_cast",seat:third};
  if (scope==="workspace" && id==="shared") return {visibility:"shared_room",seat:null};
  if (scope==="workspace" && (id==="agents" || id==="ensembles")) return {visibility:"company",seat:third};
  return {visibility:"company",seat:["persistent-workspace","windows"].includes(scope) && path.split("/").length>2 ? id : null};
}
async function workspace(tx:Tx,t:Target,body:WindowText,updated:number,meta:Record<string,unknown>,window=false) {
  const {seat,visibility}=owner(t.path.startsWith("history/") && typeof meta.path==="string" ? meta.path : t.path);
  await tx`insert into rpe_v5.rpe_workspace_artifact
    (world_id,branch_id,scope_kind,rel_path,state_seq,owner_seat_id,visibility,content_inline,
      cold_content_sha256,byte_size,is_cold_archive,content_sha256,metadata_jsonb,updated_at)
    values(${t.world},${t.branch},${window ? "window_desk" : layer(t)},${t.path},${t.seq},${window ? String(meta.owner) : seat ?? null},
      ${visibility},${body.text},${body.cold ? body.hash : null},${body.size},${body.cold},${body.hash},
      ${JSON.stringify({...meta,...body.metadata})}::text::jsonb,${updated}) on conflict do nothing`;
}

async function save(tx:Tx,root:string,t:Target,file:Source) {
  const {text,updated,source}=file, hash=sha(text),scope=layer(t);
  const body={text,size:Buffer.byteLength(text),hash,cold:false,metadata:{}};
  const [first]=await tx`insert into campaign_seen values(${scope},${t.world},${t.branch},${t.path},${hash})
    on conflict do nothing returning path`;
  if (!first) return false;
  const history=()=>workspace(tx,{...t,path:"history/"+hash+"/"+t.path},body,updated,{source,path:t.path});
  if (source!=="disk" && (await tx`select from campaign_seen where scope=${scope} and world=${t.world}
    and branch=${t.branch} and path=${t.path} and digest<>${hash} limit 1`).length) {
    await history();
  } else if (t.path.startsWith("imported/")) {
    const result=await tx`insert into rpe_v5.rpe_imported_reference(ref_id,world_id,source_kind,title,category,content_md,metadata_jsonb,created_at)
      select ${uuid("file",t.path,hash)},world_id,'imported_codex',${basename(t.path)},${dirname(t.path)},${text},
        ${tx.json({source,path:t.path,sha256:hash})},${updated} from rpe_v5.rpe_world
        where (${t.world}='' or world_id=${t.world}) on conflict do nothing`;
    if (!result.count) await history();
  } else if (t.branch && t.path.startsWith("workspace/cast/")) {
    const [,,slug,...rest]=t.path.split("/");
    const [actor]=await tx`select min(actor_id) as id from rpe_v5.rpe_cast_seat_config c
      where c.world_id=${t.world} and c.branch_id=${t.branch} and c.state_seq<=${t.seq}
      and (c.actor_id=${slug} or c.geological_self->>'slug'=${slug}
        or exists(select from rpe_v5.rpe_kernel_head_ptr h where h.world_id=c.world_id and h.branch_id=c.branch_id
          and h.entity_id=c.actor_id and (h.human_handle=${slug} or
            trim(both '-' from regexp_replace(lower(h.canonical_name),'[^[:alnum:]]+','-','g'))=${slug}))
        or exists(select from rpe_v5.rpe_cast_private_desk d where d.world_id=c.world_id and d.branch_id=c.branch_id
          and d.actor_id=c.actor_id and d.doc_path='migration/v4.json' and d.state_seq<=${t.seq}
          and case when d.content_md is json object then ${slug} in
            (d.content_md::jsonb->>'id',d.content_md::jsonb->>'slug',d.content_md::jsonb->>'character_id') else false end))
      having count(distinct actor_id)=1 limit 1`;
    if (!actor || !rest.length) await workspace(tx,t,body,updated,{source,unresolvedCast:true});
    else {
      const result=await tx`insert into rpe_v5.rpe_cast_private_desk(world_id,branch_id,actor_id,doc_path,state_seq,content_md)
        values(${t.world},${t.branch},${actor.id},${rest.join("/")},${t.seq},${text}) on conflict do nothing`;
      if (!result.count) await workspace(tx,t,body,updated,{source});
    }
  } else if (/^(workspace|persistent-workspace|history|carried|unmapped)\//.test(t.path)
    || !/\.(md|ya?ml)$/i.test(t.path) && t.path!==".prompts/studio.json") {
    await workspace(tx,t,body,updated,{source});
  } else {
    const additive=await supplement(root,t,text);
    const mode=additive ? "append" : "replace";
    const inserted=await tx`insert into rpe_v5.rpe_guidance_artifact
      (artifact_id,layer,world_id,branch_id,rel_path,state_seq,mode,content,updated_at)
      select gen_random_uuid(),${scope},${t.world},${t.branch},${t.path},${t.seq},${mode},${text},${updated}
      where not exists (select from rpe_v5.rpe_guidance_artifact where layer=${scope} and world_id=${t.world}
        and branch_id=${t.branch} and rel_path=${t.path})`;
    if (!inserted.count && !(await tx`select from rpe_v5.rpe_guidance_artifact where layer=${scope} and world_id=${t.world}
        and branch_id=${t.branch} and rel_path=${t.path} and content=${text} limit 1`).length) await history();
  }
  return true;
}

async function repairSupplements(tx:Tx,root:string,sample:()=>void) {
  let after="00000000-0000-0000-0000-000000000000", repaired=0;
  for (;;) {
    const [row]=await tx`select artifact_id,rel_path,world_id,branch_id,mode,base_shipped_sha256,content from rpe_v5.rpe_guidance_artifact
      where (mode='replace' or rel_path ~ '^(chat-defaults/)?(WORLD|BOUNDARIES|SHOWRUNNER_NOTES)[.]md$'
        or layer='branch' and rel_path like '.agents/%/system-prompt.md') and rel_path ilike '%.md' and not deleted
        and artifact_id>${after} order by artifact_id limit 1`;
    if (!row) return repaired;
    after=row.artifact_id;
    const additive=await supplement(root,{path:row.rel_path,world:row.world_id,seq:0,branch:row.branch_id},row.content,row.base_shipped_sha256);
    const mode=additive ? "append" : "replace";
    if (row.mode!==mode) {
      await tx`update rpe_v5.rpe_guidance_artifact set mode=${mode} where artifact_id=${after}`;
      repaired++;
    }
    sample();
  }
}

async function reconcile(tx:Tx,db:Database,root:string,sample:()=>void) {
  const has=(name:string)=>db.query("select 1 from sqlite_schema where name=? limit 1").get(name);
  let versions=0,carried=0;
  if (has("file_version")) {
    const measure=db.query<{bytes:bigint},[bigint]>(
      "select length(cast(text as blob)) bytes from file_version where rowid=? limit 1");
    const read=db.query<{piece:Uint8Array},[number,bigint]>(
      "select substr(cast(text as blob),?,65536) piece from file_version where rowid=? limit 1");
    const small=db.query<{data:Uint8Array},[bigint]>("select cast(text as blob) data from file_version where rowid=? limit 1");
    for (const row of versionsOf(db)) {
      const path=relativePath(row.file);
      if (isIgnoredRuntimePath(path)) continue;
      const mapped=await targets(tx,path);
      if (!mapped.length) mapped.push({world:"",branch:"",seq:0,path:"unmapped/"+path});
      const bytes=Number(measure.get(row.rid)!.bytes);
      const data=bytes<=262144 ? Buffer.from(small.get(row.rid)!.data) : undefined;
      for (const t of mapped) {
        const body=data ? await inlinePart(tx,t.world,data,sample)
          : await archiveSource(tx,t.world,bytes,function*(){
            for (let i=0;i<bytes;i+=65536) yield Buffer.from(read.get(1+i,row.rid)!.piece);
          },sample);
        if (body.metadata.raw) {
          await workspace(tx,{...t,path:"history/"+body.hash+"/"+t.path},body,Number(row.at),{source:"file_version",path:t.path});
        } else await save(tx,root,t,{text:body.text,updated:Number(row.at),source:"file_version"});
      }
      versions++;
      sample();
    }
  }
  if (has("tree_carried")) {
    const read=db.query<{value_json:string},[bigint]>("select value_json from tree_carried where rowid=? limit 1");
    for (const row of carriedRows(db)) {
      const key=JSON.parse(row.key_json);
      const raw=typeof key==="string" ? key : Array.isArray(key) ? key.join("/") : key?.file ?? key?.path;
      const path=typeof raw==="string" ? relativePath(raw) : undefined;
      if (path && (isIgnoredRuntimePath(path) || row.level==="chat" && /^(?:sessions|turns|jobs)(?:\/|$)/.test(path))) continue;
      const value=JSON.parse(read.get(row.rid)!.value_json);
      const text=typeof value==="string" ? value : value?.text ?? value?.content;
      const scopes=await tx`select distinct world,branch,seq from campaign_chats where
        ${row.level==="chat" ? tx`(person || '/' || folder)=${row.scope_key} or chat=${row.scope_key}` :
          tx`branch=${row.scope_key} or world=${row.scope_key} or person=${row.scope_key}`} limit 2`;
      const match=scopes.length===1 ? scopes[0] : undefined;
      const branch=match && ["branch","chat"].includes(row.level) ? match.branch : "";
      const t={world:match?.world ?? "",branch,seq:branch ? Number(match!.seq) : 0};
      if ((match || row.level==="global") && typeof text==="string" && !text.includes("\0") && typeof path==="string" && !path.includes("\0")
        && !path.includes("..") && /^(?:[^/]+\.(md|ya?ml)|\.?(?:agents|rules|skills|prompts|workflows)\/|workspace\/|persistent-workspace\/)/i.test(path)) {
        await save(tx,root,{...t,path:logical(path)},{text,updated:Number(row.at),source:"tree_carried"});
      } else {
        await save(tx,root,{...t,path:"carried/"+uuid(row.level,row.scope_key,row.key_json)},
          {text:JSON.stringify({level:row.level,scope:row.scope_key,key,value}),updated:Number(row.at),source:"tree_carried"});
      }
      carried++;
      sample();
    }
  }
  return {versions,carried};
}

export async function hydrateCampaign(tx:Tx,dataDir:string,check?:()=>void) {
  const [first]=await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
    values('global','','',${marker},'true'::jsonb) on conflict do nothing returning key`;
  if (!first) return;
  const started=Date.now(),canonical=await realpath(dataDir);
  const root=join(canonical,"files"),sqlite=join(canonical,"rpe.db");
  const stats={files:0,unmapped:0,unresolvedCast:0,windows:0,inline:0,cold:0,coldBytes:0,versions:0,carried:0,repaired:0,peakRssBytes:0};
  const sample=()=>{
    if (process.memoryUsage.rss()>384*1024*1024) Bun.gc(true);
    stats.peakRssBytes=Math.max(stats.peakRssBytes,process.memoryUsage.rss());
    if (stats.peakRssBytes>512*1024*1024) throw Error("Campaign hydration exceeded 512 MiB RSS");
    check?.();
  };
  await tx`create temp table campaign_seen(scope text,world text,branch text,path text,digest text,
    primary key(scope,world,branch,path,digest)) on commit drop`;
  await tx`create temp table campaign_windows(world text,branch text,seq bigint,name text,source text,file text,
    bytes bigint,updated bigint,primary key(world,branch,name,source)) on commit drop`;
  using snapshot=(await exists(sqlite))?.isFile() ? await openSnapshot(sqlite) : undefined;
  const db=snapshot?.db;
  await mapFolders(tx,db);
  for await (const rel of walk(root)) {
    sample();
    const file=join(root,rel), stat=await lstat(file), updated=Math.trunc(stat.mtimeMs);
    const mapped=await targets(tx,rel);
    if (!mapped.length) {
      stats.unmapped++;
      mapped.push({world:"",branch:"",seq:0,path:"unmapped/"+rel});
    }
    stats.files++;
    for (const t of mapped) {
      if (t.path.startsWith("windows/")) {
        const relative=t.path.slice("windows/".length);
        const folder=relative.indexOf("/parts/");
        const name=folder>=0 ? relative.slice(0,folder) : relative.includes("/") ? dirname(relative)
          : relative.replace(/\.(jsonl|md)$/i,"");
        const source=relative.includes("/") ? relative.slice(name.length+1) : relative;
        await tx`insert into campaign_windows values(${t.world},${t.branch},${t.seq},${name},${source},${file},${stat.size},${updated})`;
      } else if (t.path.startsWith("unmapped/") || stat.size>4*1024*1024 ||
        stat.size>262144 && (/^(persistent-workspace|workspace)\//.test(t.path) ||
          !/\.(md|ya?ml)$/i.test(t.path) && t.path!==".prompts/studio.json")) {
        await workspace(tx,t,await windowPart(tx,t.world,file,stat.size,sample),updated,{source:rel});
      } else {
        const bytes=await Bun.file(file).bytes();
        const binary=bytes.includes(0) || !isUtf8(bytes);
        const text=binary ? Buffer.from(bytes).toString("base64") : new TextDecoder("utf-8",{fatal:true}).decode(bytes);
        await save(tx,root,t,{text,updated,source:binary ? "base64" : "disk"});
      }
    }
  }
  let previous="";
  for await (const part of foldWindows(tx,sample)) {
    const {target,body,updated,meta}=part;
    if (!meta.partName) {
      await workspace(tx,target,body,updated,meta);
      continue;
    }
    await workspace(tx,target,body,updated,meta,true);
    const key=JSON.stringify([target.world,target.branch,meta.windowName]);
    if (key!==previous) stats.windows++;
    previous=key;
    if (body.cold) { stats.cold++; stats.coldBytes+=body.size; }
    else stats.inline++;
  }
  if (db) Object.assign(stats,await reconcile(tx,db,root,sample));
  const [desks]=await tx`select count(*)::int as unresolved from rpe_v5.rpe_workspace_artifact
    where visibility='private_cast' and metadata_jsonb->>'unresolvedCast'='true' limit 1`;
  stats.unresolvedCast=desks.unresolved;
  await upgradeCampaignRoles(tx);
  stats.repaired=await repairSupplements(tx,root,sample);
  sample();
  await tx`update rpe_v5.rpe_system_setting set value=${tx.json(stats)}
    where scope='global' and world_id='' and branch_id='' and key=${marker}`;
  if (!check) await reportCampaign(tx,started,stats);
  flightLog.info({area:"migration",event:"hydrate.campaign_summary",message:"Hydrated campaign files and windows.",data:stats});
  return stats;
}

// Offline imports publish their own verified receipt. On a standalone v51
// crossing keep the original compiler counts, digests and backup provenance.
async function reportCampaign(tx:Tx,started:number,stats:{peakRssBytes:number;files:number;versions:number;carried:number;repaired:number}) {
  const patch=tx.json({schemaVersion:52,campaign:stats});
  const result=await tx`update rpe_v5.rpe_migration_report set summary_jsonb=summary_jsonb||${patch}::jsonb,
    to_schema_version=52,peak_rss_bytes=greatest(peak_rss_bytes,${stats.peakRssBytes})
    where migration_id=(select migration_id from rpe_v5.rpe_migration_report
      where schema_pointer_flipped and status='completed' order by started_at desc,migration_id desc limit 1)`;
  if (result.count || !(stats.files || stats.versions || stats.carried || stats.repaired)) return;
  await tx`insert into rpe_v5.rpe_migration_report(migration_id,from_schema_version,to_schema_version,source_kind,
      pre_upgrade_backup_id,summary_jsonb,created_at,schema_pointer_flipped,status,started_at,completed_at,peak_rss_bytes,table_digests_jsonb)
    select ${marker},51,52,'pg_v51','',${patch}::jsonb||jsonb_build_object(
      'worldId',world_id,'branchId',substr(branch_id,length(world_id)+2),'headSeq',head_seq,
      'worlds',(select count(*) from rpe_v5.rpe_world),'branches',(select count(*) from rpe_v5.rpe_branch),
      'turns',(select count(*) from rpe_v5.rpe_chronicle_turn),'sourceUntouched',true),
      ${started},true,'completed',${started},${Date.now()},${stats.peakRssBytes},'[]'::jsonb
    from rpe_v5.rpe_branch where disposition='live' and parent_branch_id is null
    order by head_turn_seq desc,branch_id limit 1`;
}
