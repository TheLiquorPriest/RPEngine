// CORE 13.1–13.3. The normal v51 backup enumerator requires a complete live
// registry. Before installation COPY the actual catalog, including v50-only
// tables. Reserve a separate name for each read-only v4 source in the archive.
import { createReadStream } from "node:fs";
import { opendir } from "node:fs/promises";
import { join } from "node:path";
import type { Sql } from "postgres";
import { Archive, type Entry } from "../../backups/archive";
import { backupPath, verifyArchive } from "../../update/releases";
import { SUPERSEDED_V50_TABLES } from "../../ddl";
import { recognized, type Tx } from "../staging";

export async function isV50(sql: Sql | Tx) {
  const [row] = await sql`select exists (
    select from pg_class c join pg_namespace n on c.relnamespace=n.oid
    where n.nspname='rpe_v5' and c.relkind in ('r','p') and (c.relname=any(${[...SUPERSEDED_V50_TABLES]}::text[])
      or c.relname in ('rpe_world','rpe_entity_rev') and not exists (
        select from pg_attribute a where a.attrelid=c.oid and not a.attisdropped
        and a.attname=case c.relname when 'rpe_world' then 'surface_voice' else 'state_seq' end))) as legacy`;
  return !!row.legacy;
}

type Request = {dataDir:string;upgradeFromV50:boolean;sqlitePath?:string;sourceSchema?:string;backupId?:string;backupSha256?:string};
async function* files(dir:string, prefix:string):AsyncGenerator<Entry> {
  const folder=await opendir(dir).catch((e:NodeJS.ErrnoException)=>{
    if (e.code!=="ENOENT") throw e;
  });
  if (!folder) return;
  for await (const item of folder) {
    const name=prefix+"/"+item.name,path=join(dir,item.name);
    if (item.isDirectory() && prefix!=="media") yield* files(path,name);
    else if (item.isFile() && (prefix!=="media" || /^[a-f0-9]{64}$/.test(item.name)))
      yield {name,data:createReadStream(path)};
    else if (item.isSymbolicLink()) throw Error("Unexpected link in backup source");
  }
}
async function* dump(tx:Tx,q:Request):AsyncGenerator<Entry> {
  const schema=q.sourceSchema ?? "public";
  let cursor=0;
  for (;;) {
    const page=await tx`select c.oid, n.nspname ns,c.relname name,
      string_agg(quote_ident(a.attname),',' order by a.attnum) cols
      from pg_class c join pg_namespace n on c.relnamespace=n.oid
      join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.attgenerated=''
      where c.oid>${cursor} and c.relkind in ('r','p') and not c.relispartition
        and (n.nspname in ('rpe_v5',${schema}) or n.nspname='public' and c.relname ~ '^rph_')
      group by c.oid,n.nspname,c.relname order by c.oid limit 100`;
    if (!page.length) break;
    for (const row of page) {
      cursor=row.oid;
      const native=row.ns==="rpe_v5" || row.ns==="public" && row.name.startsWith("rph_");
      // v50 rollback uses that binary’s exact native COPY catalog. v4 sources stay in place.
      if (!native && q.upgradeFromV50) continue;
      if (!native && !recognized(row.name) && !row.name.startsWith("rpe_")) continue;
      const name=native ? "db/"+row.ns+"/"+row.name : "db/rpe_v5/v4_public_"+row.name;
      yield {name,data:await tx`copy (select ${tx.unsafe(row.cols)} from ${tx.identifier(row.ns,row.name)}) to stdout`.readable()};
    }
  }
  // The original SQLite pair may include committed, uncheckpointed pages.
  if (!q.upgradeFromV50 && q.sqlitePath) for (const suffix of ["","-wal"]) {
    const path=q.sqlitePath+suffix;
    if (!suffix || await Bun.file(path).exists()) yield {name:"db/rpe_v5/v4_sqlite"+suffix,data:createReadStream(path)};
  }
  yield* files(join(q.dataDir,"files"),"files");
  yield* files(join(q.dataDir,"media"),"media");
}

export async function preUpgradeBackup(sql:Sql,q:Request,signal:AbortSignal) {
  const id=q.backupId ?? Date.now()+"-"+crypto.randomUUID();
  let expected=q.backupSha256;
  if (!q.backupId) {
    const path=backupPath(q.dataDir,id);
    const result=await sql.begin("isolation level repeatable read read only",async tx=>{
      await tx`select pg_advisory_xact_lock_shared(7245013)`;
      return Archive.write(path,"backup",dump(tx,q),signal);
    });
    expected=result.sha256;
  }
  const sha=await verifyArchive(q.dataDir,id,signal);
  if (expected && sha!==expected) throw Error("Pre-upgrade backup digest mismatch");
  return {backupId:id,backupVerified:true,backupSha256:sha};
}
