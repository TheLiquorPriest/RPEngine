// CORE §§2.1, 13.2 and API §2. A portable world is a positive list of public
// projections. Never copy private minds, credentials, raw input or session history.
import { createReadStream } from "node:fs";
import { link, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import type { TransactionSql } from "postgres";
import { bool, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { createPostgresPool, SessionCatalog } from "rp-harness";
import { defineAsyncOp } from "../../supervisor";
import { RPE_SCHEMA_VERSION, RPE_TABLE_LIFECYCLE_REGISTRY, verifyTableLifecycleRegistry } from "../ddl/registry";
import { LiteraryBeats } from "./chronicle";
import { Archive, type Entry } from "./archive";

const terminal = { plane:"worker-terminal", moduleUrl:import.meta.url, timeoutMs:3_600_000,
  memoryBudgetMiB:256,maxInputBytes:64*1024 } as const;
const id = str({pattern:"^[a-zA-Z0-9_@.-]{1,128}$"});
const db = {connectionUrl:str(),dataDir:str()};
const from = { ...db,worldId:id,includeChronicle:opt(bool()),includeBranches:opt(bool()) };
const to = { ...db,newWorldId:opt(id),title:opt(str({minLength:1,maxLength:512})) };
const exportAsk = obj({...from,path:str()});
const importAsk = obj({...to,path:str()});
function portableParts(chronicle: boolean, media: boolean, cold: boolean) {
  return RPE_TABLE_LIFECYCLE_REGISTRY.filter(t=>(t.worldExportIncluded || cold && t.tableName==="rpe_window_cold_chunk") &&
    (chronicle || !t.tableName.startsWith("rpe_chronicle_")) && (media || !t.tableName.startsWith("rpe_media_")))
    .map(t=>t.tableName.slice(4));
}

async function* rows(tx:TransactionSql,q:Static<typeof exportAsk>,part:string,main:string,signal:AbortSignal) {
  const entry = RPE_TABLE_LIFECYCLE_REGISTRY.find(t=>t.tableName==="rpe_"+part)!;
  if (part==="chronicle_beat") {
    for await (const row of new LiteraryBeats(tx,q.worldId,signal).rows(undefined,0,undefined,q.includeBranches ? undefined : main)) yield Buffer.from(row.body+"\n");
    return;
  }
  const table = tx.identifier("rpe_v5","rpe_"+part);
  const key = (alias:string)=>entry.pkCols.map(k=>tx`${tx.identifier(alias,k)}`).reduce((a,b)=>tx`${a},${b}`);
  const chronicle = !!q.includeChronicle;
  const clean = part==="branch" ? tx`jsonb_build_object('rph_session_id',null)` :
    part==="chronicle_take" ? tx`jsonb_build_object('regeneration_feedback',null,'beat_actor_entry_points','{}'::jsonb,'provenance',
      jsonb_build_object('realityId',t.provenance->'realityId'))` :
    part==="chronicle_turn" ? tx`jsonb_build_object('player_input_raw',null,'player_channels',null,
      'phase_b1_status','settled','phase_b2_status','settled')` :
    tx`'{}'::jsonb`;
  let last:string|undefined;
  for (;;) {
    signal.throwIfAborted();
    const page = await tx`with candidates as materialized (
      select (to_jsonb(t)-'tsv_en'-'tsv_simple'-'owning_world_id'||${clean})::text as body
      from ${table} t ${last ? tx`cross join jsonb_populate_record(null::${table},${last}::text::jsonb) p` : tx``}
      where ${part==="media_asset" ? tx`exists(select 1 from rpe_v5.rpe_media_binding b
        where b.media_sha256=t.media_sha256 and b.world_id=${q.worldId}
        ${q.includeBranches ? tx`` : tx`and b.branch_id=${main}`})` : tx`t.world_id=${q.worldId}`}
      ${last ? tx`and (${key("t")})>(${key("p")})` : tx``}
      ${q.includeBranches || (part!=="branch" && !entry.scope.startsWith("branch_")) ? tx`` :
        tx`and (t.branch_id=${main} or t.branch_id='')`}
      ${part==="workspace_artifact" ? tx`and t.visibility<>'private_cast'` : tx``}
      ${part==="window_cold_chunk" ? tx`and exists (
        select from rpe_v5.rpe_workspace_artifact a where a.world_id=t.world_id
          and a.cold_content_sha256=t.content_sha256 and a.visibility<>'private_cast'
          ${q.includeBranches ? tx`` : tx`and a.branch_id in (${main},'')`})` : tx``}
      ${part==="search_chunk" ? tx`and ((t.layer=1 and t.source_kind='wiki') or (${chronicle} and t.source_kind in ('prose','beat','dialogue')))` : tx``}
      ${part==="chronicle_take" ? tx`and exists(select 1 from rpe_v5.rpe_chronicle_turn z
        where z.world_id=t.world_id and z.branch_id=t.branch_id and z.turn_seq=t.turn_seq and z.active_take_id=t.take_id)` : tx``}
      order by ${key("t")} limit 100)
      select body from (select body,row_number() over () n,sum(octet_length(body)) over (rows unbounded preceding) bytes
        from candidates) s where n=1 or bytes<=4194304 order by n limit 100`;
    if (!page.length) break;
    for (const row of page) {
      if (Buffer.byteLength(row.body)>4194304) throw new Error("Invalid world entry size");
      last = row.body;
      yield Buffer.from(row.body+"\n");
    }
  }
}
async function* bundle(tx:TransactionSql,q:Static<typeof exportAsk>, signal:AbortSignal):AsyncGenerator<Entry> {
  await verifyTableLifecycleRegistry(tx);
  const [root] = await tx`select branch_id from rpe_v5.rpe_branch where world_id=${q.worldId}
    and parent_branch_id is null and disposition='live' order by created_at,branch_id limit 1`;
  if (!root) throw new Error("World not found");
  const main = String(root.branch_id);
  yield { name:"world/manifest",data:[Buffer.from(JSON.stringify({schemaVersion:RPE_SCHEMA_VERSION,
    worldId:q.worldId,main,chronicle:!!q.includeChronicle,media:true,cold:true}))] };
  for (const part of portableParts(!!q.includeChronicle,true,true)) {
    yield {name:"world/"+part,data:rows(tx,q,part,main,signal)};
  }
  let after = "";
  for (;;) {
    const page = await tx`select distinct h.sha from rpe_v5.rpe_media_binding b
      join rpe_v5.rpe_media_asset a using(media_sha256)
      cross join lateral (values(a.media_sha256),(a.thumb_sha256)) h(sha)
      where b.world_id=${q.worldId} ${q.includeBranches ? tx`` : tx`and b.branch_id=${main}`}
      and h.sha>${after} order by h.sha limit 200`;
    if (!page.length) return;
    for (const {sha} of page) {
      if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid asset hash");
      const file = join(q.dataDir,"media",sha);
      if (!(await lstat(file)).isFile()) throw new Error("Invalid media file");
      yield {name:"media/"+sha,data:createReadStream(file,{signal})};
      after=sha;
    }
  }
}
async function save(q:Static<typeof exportAsk>,signal:AbortSignal) {
  await using sql = createPostgresPool(q.connectionUrl,{max:1});
  return await sql.begin("isolation level repeatable read read only",tx=>
    Archive.write(q.path,"world",bundle(tx,q,signal),signal));
}
function unique(world:string,value:string) {
  const h = createHash("sha256").update(JSON.stringify([world,value])).digest("hex");
  return [h.slice(0,8),h.slice(8,12),"5"+h.slice(13,16),"8"+h.slice(17,20),h.slice(20,32)].join("-");
}
async function load(q:Static<typeof importAsk>,signal:AbortSignal) {
  await using archive = await Archive.read(q.path,"world",q.dataDir,signal);
  const path = (name:string)=>join(archive.root,"world",name);
  const manifest = Bun.file(path("manifest"));
  if (manifest.size>1024) throw new Error("Invalid world manifest");
  const {schemaVersion,worldId:source,main,chronicle,media:hasMedia,cold} = await manifest.json();
  if (schemaVersion!==RPE_SCHEMA_VERSION || typeof main!=="string" || !main) throw new Error("Invalid world schema");
  const parts = portableParts(chronicle,hasMedia,cold===true);
  if (typeof source!=="string" || !source) throw new Error("Invalid world manifest");
  const worldId = q.newWorldId ?? crypto.randomUUID();
  const branch = (b:string)=>{
    if (b === main) return worldId+":main";
    if (typeof b!=="string" || !/^[a-zA-Z0-9_@.:-]{1,257}$/.test(b)) throw new Error("Invalid branch identity");
    return b.startsWith(source+":") ? worldId+b.slice(source.length) : worldId+":"+unique(worldId,b);
  };
  const sessions:string[] = [];
  const catalog = await SessionCatalog.open(q.dataDir,{databaseUrl:q.connectionUrl});
  try {
    return await catalog.sql.begin(async tx=>{
      await verifyTableLifecycleRegistry(tx);
      let title:string|undefined;
      await tx`create temporary table imported_media(sha text primary key,original boolean) on commit drop`;
      if (hasMedia) await mkdir(join(q.dataDir,"media"),{mode:0o700,recursive:true});
      let blobs=0;
      for (const part of parts) {
        let archiveHash:string|undefined,offset=0,index=0;
        let digest=createHash("sha256");
        const finishContent=()=>{
          if (archiveHash && digest.digest("hex")!==archiveHash) throw new Error("Window archive digest mismatch");
        };
        const table = tx.identifier("rpe_v5","rpe_"+part);
        const columns = await tx`select attname from pg_attribute where attrelid=${"rpe_v5.rpe_"+part}::regclass
          and attnum>0 and not attisdropped and attgenerated='' order by attnum limit 200`;
        const fields = columns.map(r=>tx`${tx(r.attname)}`).reduce((a,b)=>tx`${a},${b}`);
        const lines = createInterface({input:createReadStream(path(part),{signal}),crlfDelay:Infinity});
        for await (const text of lines) {
          signal.throwIfAborted();
          if (Buffer.byteLength(text)>4194304) throw new Error("Invalid world entry size");
          const r = JSON.parse(text);
          if (part==="media_asset") {
            for (const sha of [r.media_sha256,r.thumb_sha256]) {
              if (sha==null && sha!==r.media_sha256) continue;
              if (typeof sha!=="string" || !/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid media hash");
              const file=join(archive.root,"media",sha),dest=join(q.dataDir,"media",sha);
              const original=sha===r.media_sha256;
              if (original && (await lstat(file)).size!==r.byte_size) throw new Error("Invalid asset length");
              const added=await tx`insert into imported_media values(${sha},${original}) on conflict do nothing returning sha`;
              if (!added.length) {
                if (original) await tx`update imported_media set original=true where sha=${sha}`;
                continue;
              }
              blobs++;
              try { await link(file,dest); }
              catch (error) {
                if ((error as NodeJS.ErrnoException).code!=="EEXIST" || !(await lstat(dest)).isFile()) throw error;
                const digest=createHash("sha256");
                for await (const chunk of createReadStream(dest,{signal})) digest.update(chunk);
                if (digest.digest("hex")!==sha) throw new Error("Invalid existing media");
              }
            }
            await tx`insert into rpe_v5.rpe_media_asset select * from jsonb_populate_record(
              null::rpe_v5.rpe_media_asset,${text}::text::jsonb||jsonb_build_object('storage_rel_path',${"media/"+r.media_sha256}::text))
              limit 1 on conflict(media_sha256) do nothing`;
            continue;
          }
          if (r.world_id!==source) throw new Error("Invalid world scope");
          if (part==="workspace_artifact" && r.visibility==="private_cast") continue;
          if (part==="window_cold_chunk") {
            if (archiveHash!==r.content_sha256) {
              finishContent();
              if (!(await tx`select from rpe_v5.rpe_workspace_artifact
                where world_id=${worldId} and cold_content_sha256=${r.content_sha256} and visibility<>'private_cast' limit 1`).length)
                throw new Error("Unreferenced window archive");
              archiveHash=r.content_sha256;
              offset=index=0;
              digest=createHash("sha256");
            }
            if (r.chunk_index!==index++ || r.byte_start!==offset || r.byte_end!==offset+Buffer.byteLength(r.payload_text)
              || r.byte_end-offset>262144) throw new Error("Invalid window archive range");
            digest.update(r.payload_text);
            offset=r.byte_end;
          }
          // Preserve native JSON numbers (including 64-bit PRNG seeds) in PostgreSQL.
          const patch:Record<string,unknown> = {world_id:worldId};
          if (r.branch_id) patch.branch_id = branch(r.branch_id);
          if (r.rev_id) patch.rev_id = unique(worldId,r.rev_id);
          if (r.receipt_id) patch.receipt_id = unique(worldId,r.receipt_id);
          if (r.artifact_id) patch.artifact_id = unique(worldId,r.artifact_id);
          if (part==="world") {
            title = q.title ?? r.title;
            Object.assign(patch,{title,archived:false,created_at:Date.now(),updated_at:Date.now()});
          }
          if (part==="branch") {
            const branchId = branch(r.branch_id);
            await tx`select pg_advisory_xact_lock(1,hashtext(${branchId}))`;
            if ((await tx`select 1 from rpe_v5.rpe_branch where branch_id=${branchId} limit 1`).length)
              throw new Error("Branch id already exists");
            const session = await catalog.createSession({kind:"branch",scope:{worldId,branchId},title:r.label});
            sessions.push(session.id);
            patch.rph_session_id = session.id;
            patch.ancestry = r.ancestry.map((v:{branchId:string})=>({...v,branchId:branch(v.branchId)}));
            if (r.parent_branch_id) patch.parent_branch_id = branch(r.parent_branch_id);
            if (r.base_snapshot_id) patch.base_snapshot_id = unique(worldId,r.base_snapshot_id);
            patch.lineage_path = r.lineage_path.split(".").map((label:string)=>
              "b"+Buffer.from(branch(Buffer.from(label.slice(1),"hex").toString())).toString("hex")).join(".");
          }
          if (part==="branch_snapshot") {
            patch.snapshot_id = unique(worldId,r.snapshot_id);
            const snapshot = r.payload_jsonb;
            for (const key of snapshot.keys) { key[0] = branch(key[0]); key[4] = unique(worldId,key[4]); }
            for (const slice of snapshot.slices) slice.branchId = branch(slice.branchId);
            patch.payload_jsonb = snapshot;
          }
          if (part==="reality" && r.source_world_id===source) patch.source_world_id = worldId;
          if (part==="reality" && r.linked_world_id===source) patch.linked_world_id = worldId;
          if (part==="media_binding") {
            if (!(await tx`select 1 from imported_media where original and sha=${r.media_sha256} limit 1`).length)
              throw new Error("Missing asset in world");
            patch.binding_id = unique(worldId,r.binding_id);
          }
          if (part==="protected_unknown") patch.lock_id = unique(worldId,r.lock_id);
          if (part==="search_chunk") patch.chunk_id = unique(worldId,r.chunk_id);
          if (part==="chronicle_turn") Object.assign(patch,{player_input_raw:null,player_channels:null});
          if (part==="chronicle_beat") patch.receipt_ids = [];
          if (part==="chronicle_take") Object.assign(patch,{provenance:{realityId:r.provenance?.realityId},beat_actor_entry_points:{},regeneration_feedback:null});
          await tx`insert into ${table} (${fields}) select ${fields}
            from jsonb_populate_record(null::${table},${text}::text::jsonb || ${JSON.stringify(patch)}::text::jsonb) limit 1`;
        }
        finishContent();
      }
      if (cold && (await tx`select from rpe_v5.rpe_workspace_artifact a
        where a.world_id=${worldId} and a.cold_content_sha256 is not null and a.byte_size>0
          and a.byte_size is distinct from (select c.byte_end from rpe_v5.rpe_window_cold_chunk c
            where c.world_id=a.world_id and c.content_sha256=a.cold_content_sha256 order by c.chunk_index desc limit 1)
        limit 1`).length) throw new Error("Incomplete window archive");
      if (parts.length+1+blobs!==archive.entries || !title || !sessions.length || !(await tx`select 1 from rpe_v5.rpe_branch
        where world_id=${worldId} and branch_id=${worldId+":main"} limit 1`).length) throw new Error("Invalid world root");
      signal.throwIfAborted();
      return {worldId,title,branches:sessions.length,sha256:archive.sha256};
    });
  } catch (error) {
    for (const id of sessions) await catalog.deleteSession(id);
    throw error;
  } finally { await catalog.close(); }
}
export const exportWorldBundleOp = defineAsyncOp({
  ...terminal,name:"exportWorldBundle",inputSchema:exportAsk,fn:({signal},q)=>save(q,signal),
});
export const importWorldBundleOp = defineAsyncOp({
  ...terminal,name:"importWorldBundle",inputSchema:importAsk,fn:({signal},q)=>load(q,signal),
});
export const duplicateWorldOp = defineAsyncOp({
  ...terminal,name:"duplicateWorld",inputSchema:obj({...from,...to}),
  async fn({signal},q) {
    const dir = await mkdtemp(join(q.dataDir,".clone-")),path = join(dir,"copy.rpe-world");
    try {
      await save({...q,path},signal);
      return await load({...q,path},signal);
    } finally { await rm(dir,{recursive:true,force:true}); }
  },
});
