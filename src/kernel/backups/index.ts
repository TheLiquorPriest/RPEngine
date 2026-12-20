// CORE §§1.3, 2.2, 13.2 and API §11. PostgreSQL COPY owns serialization, including
// arrays, exact decimals and durable harness records. Only the drained monitor restores.
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { createPostgresPool, probePgVector } from "rp-harness";
import type { TransactionSql } from "postgres";
import { defineAsyncOp } from "../../supervisor";
import { Archive, type Entry } from "./archive";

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
  const rows = await tx`select n.nspname as ns,c.relname as name,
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
  return rows.map(({ns,name,columns,ordering})=>{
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
        const catalog = await tables(tx);
        for (const {path} of catalog) if (!(await exists(join(archive.root,path)))?.isFile())
          throw new Error("Missing database table in backup");
        for (const ns of ["public","rpe_v5"]) {
          const folder = join(archive.root,"db",ns);
          if (await exists(folder)) for (const name of await readdir(folder))
            if (!catalog.some(t=>t.path===join("db",ns,name))) throw new Error("Invalid backup table");
        }
        // One transaction, no CASCADE outside the captured tables. COPY IN uses only
        // locally discovered identifiers. The archive contains no executable SQL.
        await tx.unsafe("TRUNCATE "+catalog.map(t=>t.table).join(","));
        for (const {table,path,columns} of catalog) {
          signal.throwIfAborted();
          const stream = await tx.unsafe("COPY "+table+" ("+columns+") FROM STDIN").writable();
          await pipeline(createReadStream(join(archive.root,path)),stream,{signal});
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

async function backups(dir:string) {
  const folder = join(dir,"backups");
  if (!(await exists(folder))) return [];
  const names = (await readdir(folder,{withFileTypes:true}))
    .filter(f=>f.isFile() && /^[a-zA-Z0-9_-]{1,128}\.rpe-backup$/.test(f.name));
  return names.map(f=>f.name.slice(0,-11)).sort().reverse();
}
async function info(dataDir:string,id:string) {
  const { size,mtimeMs } = await stat(locate({dataDir,id}));
  return { id,byteSize:size,createdAt:Math.trunc(mtimeMs) };
}
export const listBackupsOp = defineAsyncOp({
  ...terminal,name:"listBackups",inputSchema:obj({dataDir:str(),cursor:opt(id),limit:opt(int({minimum:1,maximum:200}))}),
  async fn(_,q) {
    const list = (await backups(q.dataDir)).filter(id=>!q.cursor || id<q.cursor);
    const items = await Promise.all(list.slice(0,q.limit ?? 50).map(id=>info(q.dataDir,id)));
    return { items,nextCursor:list.length>items.length ? items.at(-1)!.id : null };
  },
});
export const storageStatusOp = defineAsyncOp({
  ...terminal,name:"storageStatus",inputSchema:obj(storage),
  async fn(_,q) {
    await using sql = createPostgresPool(q.connectionUrl,{max:1});
    const pgvector = await probePgVector(sql);
    const [db] = await sql`select current_setting('server_version') version,pg_database_size(current_database())::float8 bytes`;
    const categories = await sql`select x.category, x.count::float8, x.oldest::float8, x.bytes::float8 from (
      select 'worlds' category,count(*),min(created_at) oldest,pg_total_relation_size('rpe_v5.rpe_world') bytes from rpe_v5.rpe_world
      union all select 'turns',count(*),min(created_at),pg_total_relation_size('rpe_v5.rpe_chronicle_turn')
        +pg_total_relation_size('rpe_v5.rpe_chronicle_beat')+pg_total_relation_size('rpe_v5.rpe_chronicle_take') from rpe_v5.rpe_chronicle_turn
      union all select 'receipts',count(*),min(created_at),pg_total_relation_size('rpe_v5.rpe_kernel_receipt') from rpe_v5.rpe_kernel_receipt
      union all select 'media',count(*),min(created_at),coalesce(sum(byte_size),0) from rpe_v5.rpe_media_asset
      union all select 'sessions',count(*),min(created_at),pg_total_relation_size('rpe_v5.rpe_auth_session') from rpe_v5.rpe_auth_session
      ) x limit 5`;
    let bytes = 0, oldest:number|null = null;
    const list = await backups(q.dataDir);
    for (const id of list) {
      const entry = await info(q.dataDir,id);
      bytes += entry.byteSize;
      oldest = Math.min(oldest ?? Infinity,entry.createdAt);
    }
    return { healthy:true,pgVersion:db.version,byteSize:db.bytes,pgvector,
      categories:[...categories,{category:"backups",count:list.length,oldest,bytes}] };
  },
});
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
