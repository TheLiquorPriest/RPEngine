// CORE §§1.3, 2.2, 13.2 and API §11. PostgreSQL COPY owns serialization, including
// arrays, exact decimals and durable harness records. Only the drained monitor restores.
import { createReadStream } from "node:fs";
import { lstat, mkdir, opendir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { createPostgresPool, probePgVector } from "rp-harness";
import type { Sql, TransactionSql } from "postgres";
import { defineAsyncOp } from "../../supervisor";
import { verifyTableLifecycleRegistry } from "../ddl/registry";
import { Archive, type Entry } from "./archive";
import { rebuildSchema } from "./schema";

export { duplicateWorldOp, exportWorldBundleOp, importWorldBundleOp } from "./world";
export { exportChronicleOp } from "./chronicle";
const terminal = { plane:"worker-terminal", moduleUrl:import.meta.url, timeoutMs:3_600_000,
  memoryBudgetMiB:256,maxInputBytes:64*1024 } as const;
const storage = { connectionUrl:str(),dataDir:str() };
const id = str({ pattern:"^[a-zA-Z0-9_-]{1,128}$" });
const target = { dataDir:str(),id:opt(id),path:opt(str()) };
function locate(q:{ dataDir:string;id?:string;path?:string }) {
  if (q.path) return q.path;
  if (!q.id) throw new Error("Missing backup id");
  return join(q.dataDir,"backups",q.id+".rpe-backup");
}
async function tables(tx:TransactionSql) {
  const { live } = await verifyTableLifecycleRegistry(tx);
  const rows = await tx`select c.oid::text as oid,array(select confrelid::text from pg_constraint
      where conrelid=c.oid and contype='f' and confrelid<>c.oid limit 4097) as parents,n.nspname as ns,c.relname as name,
    string_agg(quote_ident(a.attname),',' order by a.attnum) as columns,
    (select string_agg(quote_ident(key.attname),',' order by ord) from pg_index pk
      cross join lateral unnest(pk.indkey) with ordinality as p(num,ord)
      join pg_attribute key on key.attrelid=c.oid and key.attnum=p.num
      where pk.indrelid=c.oid and pk.indisprimary and ord<=pk.indnkeyatts limit 1) as ordering
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.attgenerated=''
    where c.relkind='r' and (n.nspname='rpe_v5' or n.nspname='public' and c.relname ~ '^rph_')
    group by c.oid,n.nspname,c.relname order by case c.relname when 'rpe_world' then 0
      when 'rpe_seat_grant' then 1 when 'rpe_media_asset' then 2 else 3 end,n.nspname,c.relname limit 4097`;
  if (rows.length>4096 || rows[0]?.name!=="rpe_world") throw new Error("Invalid database schema");
  const included = new Set(rows.filter(r=>r.ns==="rpe_v5").map(r=>r.name));
  for (const name of live) if (!included.has(name)) throw new Error("Backup would omit rpe_v5."+name);
  const pending = new Set(rows.map(r=>r.oid));
  const ordered = [];
  while (pending.size) {
    const ready = rows.filter(r=>pending.has(r.oid) && r.parents.every((p:string)=>!pending.has(p)));
    if (!ready.length) throw new Error("Cyclic database dependencies");
    for (const row of ready) { ordered.push(row); pending.delete(row.oid); }
  }
  return ordered.map(({ns,name,columns,ordering})=>{
    if (!/^[a-z0-9_-]+$/.test(name)) throw new Error("Invalid table name");
    return { table:ns+".\""+name+"\"", path:join("db",ns,name), columns,ordering };
  });
}
async function* files(dir:string, prefix:string):AsyncGenerator<Entry> {
  const entries = await readdir(dir,{ withFileTypes:true });
  for (const item of entries.sort((a,b)=>Buffer.compare(Buffer.from(a.name),Buffer.from(b.name)))) {
    const name = prefix+"/"+item.name, path = join(dir,item.name);
    if (item.isDirectory()) yield* files(path,name);
    else if (item.isFile()) yield {name,data:createReadStream(path)};
    else throw new Error("Invalid file in override tree");
  }
}
async function exists(path:string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
async function* media(tx:TransactionSql) {
  let cursor = "";
  for (;;) {
    const rows = await tx`select media_sha256,thumb_sha256 from rpe_v5.rpe_media_asset
      where media_sha256>${cursor} order by media_sha256 limit 200`;
    if (!rows.length) break;
    for (const r of rows) {
      cursor = r.media_sha256;
      for (const sha of [cursor,r.thumb_sha256]) {
        if (sha == null) continue;
        if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid media hash");
        yield sha as string;
      }
    }
  }
}
async function* dump(tx:TransactionSql,dir:string):AsyncGenerator<Entry> {
  for (const {table,path,columns,ordering} of await tables(tx)) {
    // COPY OUT is backpressured. Ordering the native stream by the primary key
    // keeps checksum identity independent of physical row placement.
    const source = ordering ? "(SELECT "+columns+" FROM "+table+" ORDER BY "+ordering+")" : table+" ("+columns+")";
    yield {name:path,data:await tx.unsafe("COPY "+source+" TO STDOUT").readable()};
  }
  const folder = join(dir,"files"), info = await exists(folder);
  if (info) {
    if (!info.isDirectory()) throw new Error("Invalid override folder");
    yield* files(folder,"files");
  }
  // Different vault objects may share the same thumbnail. Deduplicate at source.
  let after = "";
  for (;;) {
    const page = await tx`select sha from (select media_sha256 sha from rpe_v5.rpe_media_asset
      where media_sha256>${after} union select thumb_sha256 from rpe_v5.rpe_media_asset where thumb_sha256>${after}) s
      order by sha limit 200`;
    if (!page.length) break;
    for (const {sha} of page) {
      if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid media hash");
      const path = join(dir,"media",sha);
      if (!(await lstat(path)).isFile()) throw new Error("Invalid media file");
      yield { name:"media/"+sha,data:createReadStream(path) };
      after = sha;
    }
  }
}
export const createBackupOp = defineAsyncOp({
  ...terminal,name:"createBackup",inputSchema:obj({...target,...storage}),
  async fn({signal},q) {
    const id = q.id ?? Date.now()+"-"+crypto.randomUUID(),path = locate({...q,id});
    if (await exists(path)) throw new Error("Cannot overwrite a backup");
    await using sql = createPostgresPool(q.connectionUrl,{max:1});
    return await sql.begin("isolation level repeatable read read only",async tx=>{
      await tx`select pg_advisory_xact_lock_shared(7245013)`;
      return { id,...await Archive.write(path,"backup",dump(tx,q.dataDir),signal) };
    });
  },
});
export const verifyBackupOp = defineAsyncOp({
  ...terminal,name:"verifyBackup",inputSchema:obj(target),
  async fn({signal},q) {
    await using archive = await Archive.read(locate(q),"backup",q.dataDir,signal,false);
    return { verified:true,entries:archive.entries,sha256:archive.sha256 };
  },
});

export const restoreBackupOp = defineAsyncOp({
  ...terminal,name:"restoreBackup",inputSchema:obj({...storage,...target}),
  async fn({signal},q) {
    await using archive = await Archive.read(locate(q),"backup",q.dataDir,signal);
    await using sql = createPostgresPool(q.connectionUrl,{max:1});
    const undo: Array<()=>Promise<void>> = [];
    try {
      const restored = await sql.begin(async tx=>{
        await tx`select pg_advisory_xact_lock(7245013)`;
        // The source can be newer than this release. Keep the reset, schema
        // verification and COPY in one transaction so a bad archive restores
        // the previous schema and all its rows on rollback.
        await rebuildSchema(tx,await readdir(join(archive.root,"db/rpe_v5")));
        const catalog = await tables(tx);
        for (const {path} of catalog) if (!(await exists(join(archive.root,path)))?.isFile())
          throw new Error("Missing database table in backup");
        for (const ns of ["public","rpe_v5"]) {
          const folder = join(archive.root,"db",ns);
          if (await exists(folder)) for (const name of await readdir(folder))
            if (!catalog.some(t=>t.path===join("db",ns,name))) throw new Error("Invalid backup table");
        }
        // Only the harness tables survived the schema reset. COPY IN uses
        // locally discovered identifiers, never SQL supplied by the archive.
        const harness=catalog.filter(t=>t.path.startsWith("db/public/"));
        if (harness.length) await tx.unsafe("TRUNCATE "+harness.map(t=>t.table).join(","));
        for (const {table,path,columns} of catalog) {
          signal.throwIfAborted();
          const links = path==="db/rpe_v5/rpe_connection";
          if (links) await tx`create temporary table restore_links (like rpe_v5.rpe_connection including indexes) on commit drop`;
          const stream = await tx.unsafe("COPY "+(links ? "restore_links" : table)+" ("+columns+") FROM STDIN").writable();
          await pipeline(createReadStream(join(archive.root,path)),stream,{signal});
          if (links) {
            let last:string|null = null;
            for (;;) {
              const [batch]:{id:string}[] = await tx`with inserted as (
                insert into rpe_v5.rpe_connection(id,profile,revision,fallback_connection_id)
                select id,profile,revision,null from restore_links where ${last===null ? tx`true` : tx`id>${last}`}
                order by id limit 200 returning id)
                select id from inserted order by id desc limit 1`;
              if (!batch) break;
              last = batch.id;
            }
            await tx`update rpe_v5.rpe_connection c set fallback_connection_id=l.fallback_connection_id
              from restore_links l where c.id=l.id and l.fallback_connection_id is not null`;
          }
        }
        for await (const hash of media(tx)) if (!(await exists(join(archive.root,"media",hash)))?.isFile())
          throw new Error("Missing media in backup");
        for (const folder of ["files","media"]) {
          const dest = join(q.dataDir,folder),next = join(archive.root,folder),old = next+".prior";
          await mkdir(next,{recursive:true,mode:0o700});
          if (await exists(dest)) {
            await rename(dest,old);
            undo.push(()=>rename(old,dest));
          }
          await rename(next,dest);
          undo.push(()=>rename(dest,next));
        }
        signal.throwIfAborted();
        return catalog.length;
      });
      return { restored,entries:archive.entries,sha256:archive.sha256 };
    } catch (error) {
      for (const revert of undo.reverse()) await revert();
      throw error;
    }
  },
});

async function backups(dir:string,cursor?:string,limit?:number) {
  const folder=join(dir,"backups");
  if (!(await exists(folder))) return [];
  const ids:string[]=[];
  // Directory entries arrive in filesystem order. Retain only one page and
  // its lookahead on the read plane. Only a terminal tidy needs every name.
  for await (const entry of await opendir(folder,{bufferSize:64})) {
    if (!entry.isFile() || !/^[a-zA-Z0-9_-]{1,128}\.rpe-backup$/.test(entry.name)) continue;
    const id=entry.name.slice(0,-11);
    if (cursor && id>=cursor) continue;
    if (limit==null) ids.push(id);
    else if (ids.length<limit || id>ids[ids.length-1]) {
      const at=ids.findIndex(prior=>prior<id);
      ids.splice(at<0 ? ids.length : at,0,id);
      if (ids.length>limit) ids.pop();
    }
  }
  return limit==null ? ids.sort().reverse() : ids;
}
async function info(dataDir:string,id:string) {
  const { size,mtimeMs } = await stat(locate({dataDir,id}));
  return { id,byteSize:size,createdAt:Math.trunc(mtimeMs) };
}
export async function listBackups(q:{dataDir:string;cursor?:string;limit?:number}) {
  const limit=q.limit ?? 50;
  const list=await backups(q.dataDir,q.cursor,limit+1);
  const items=await Promise.all(list.slice(0,limit).map(id=>info(q.dataDir,id)));
  return {items,nextCursor:list.length>limit ? items.at(-1)!.id : null};
}
export async function storageStatus(sql:Sql,q:{dataDir:string}) {
    const pgvector = await probePgVector(sql);
    const [db] = await sql`select current_setting('server_version') version,pg_database_size(current_database())::float8 bytes`;
    const categories = await sql`select x.category,greatest(x.count,coalesce(s.n_live_tup,0))::float8 as count,
      x.oldest::float8, x.bytes::float8, x.count>=200 as estimated from (
      select 'worlds' category,'rpe_world' rel,count(*),min(created_at) oldest,pg_total_relation_size('rpe_v5.rpe_world') bytes
        from (select created_at from rpe_v5.rpe_world limit 200) w
      union all select 'turns','rpe_chronicle_turn',count(*),min(created_at),pg_total_relation_size('rpe_v5.rpe_chronicle_turn')
        +pg_total_relation_size('rpe_v5.rpe_chronicle_beat')+pg_total_relation_size('rpe_v5.rpe_chronicle_take')
        from (select created_at from rpe_v5.rpe_chronicle_turn limit 200) t
      union all select 'receipts','rpe_kernel_receipt',count(*),min(created_at),pg_total_relation_size('rpe_v5.rpe_kernel_receipt')
        from (select created_at from rpe_v5.rpe_kernel_receipt limit 200) r
      union all select 'media','rpe_media_asset',count(*),min(created_at),coalesce(sum(byte_size),0)
        from (select created_at,byte_size from rpe_v5.rpe_media_asset limit 200) m
      union all select 'sessions','rpe_auth_session',count(*),min(created_at),pg_total_relation_size('rpe_v5.rpe_auth_session')
        from (select created_at from rpe_v5.rpe_auth_session limit 200) a
      ) x left join pg_stat_all_tables s on s.schemaname='rpe_v5' and s.relname=x.rel limit 5`;
    let bytes = 0, oldest:number|null = null;
    const {items,nextCursor} = await listBackups({...q,limit:200});
    for (const entry of items) {
      bytes += entry.byteSize;
      oldest = Math.min(oldest ?? Infinity,entry.createdAt);
    }
    return { healthy:true,pgVersion:db.version,byteSize:db.bytes,pgvector,
      categories:[...categories,{category:"backups",count:items.length,oldest,bytes,estimated:!!nextCursor}] };
}
export const storageTidyOp = defineAsyncOp({
  ...terminal,name:"storageTidy",inputSchema:obj({...storage,dryRun:bool(),keepBackups:int({minimum:1}),beforeMs:int({minimum:0})}),
  async fn({signal},q) {
    await using sql = createPostgresPool(q.connectionUrl,{max:1});
    return await sql.begin(async tx=>{
      await tx`select pg_advisory_xact_lock(7245013)`;
      const cutoff = Math.min(Date.now(),q.beforeMs);
      const [sessions] = await tx`select count(*)::int n from rpe_v5.rpe_auth_session where expires_at<${cutoff} or revoked_at<${cutoff}`;
      const list = await backups(q.dataDir);
      let count = 0,bytes = 0;
      for (const id of list.slice(q.keepBackups)) {
        signal.throwIfAborted();
        const meta = await info(q.dataDir,id);
        if (meta.createdAt>=cutoff) continue;
        count++;
        bytes += meta.byteSize;
        if (!q.dryRun) await rm(locate({dataDir:q.dataDir,id}));
      }
      if (!q.dryRun) await tx`delete from rpe_v5.rpe_auth_session where expires_at<${cutoff} or revoked_at<${cutoff}`;
      return { dryRun:q.dryRun,backups:count,bytes,sessions:sessions.n };
    });
  },
});
