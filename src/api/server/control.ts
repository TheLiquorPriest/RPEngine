// CORE §§1.3, 13.3 and API §12.4. The local control socket survives a
// runtime drain. Verification precedes shutdown and a failed restore reopens PG.
import { socketDirectory } from "./socket";
import { join } from "node:path";
import { lstat, mkdir, rmdir } from "node:fs/promises";
import type { Sql } from "postgres";
import { localPg, readOptional } from "../cli/local";
import { startCommandSocket, ensureSystemOpsSchema, verifyBackupOp, restoreBackupOp, rollbackUpdateOp, stageAndApplyUpdateOp } from "../system";
import { createSupervisor, type RpeV5Options } from "./index";
import type { KernelSupervisor } from "../../supervisor";

export async function withStorage<T>(dataDir:string,databaseUrl:string|undefined,
  run:(kernel:KernelSupervisor,connectionUrl:string,sql:Sql)=>Promise<T>) {
  const pg = await localPg(dataDir,databaseUrl);
  const kernel = createSupervisor();
  try { return await run(kernel,pg.connectionUrl,pg.sql); }
  finally { try { await kernel.close(); } finally { await pg.close(); } }
}
// Server-local grants are the authority. A browser can suspend an existing
// grant. Reopening the service must not enable it again without a local allow.
export async function syncGrants(sql:Sql,dir:string,changed?:{kind:string;fingerprint?:string}) {
  const file=await readOptional(join(dir,"consents.json"));
  if (!file) return;
  const {version,grants}=JSON.parse(file);
  if (version!==1 || !Array.isArray(grants)) throw Error("Check consents.json.");
  const supported=["recovery","web-search","acp-local-app","mcp-command","code-mode"];
  const rows=grants.filter(g=>supported.includes(g?.capability) && typeof g.fingerprint==="string" &&
    (g.fingerprint || g.capability==="recovery") && Number.isSafeInteger(g.grantedAt))
    .map(g=>({kind:g.capability,fingerprint:g.fingerprint || "recovery",at:g.grantedAt}));
  if (!changed && !rows.length) return;
  await ensureSystemOpsSchema(sql);
  await sql.begin(async tx=>{
    if (changed && supported.includes(changed.kind)) {
      await tx`delete from rpe_v5.rpe_system_consent where kind=${changed.kind}
        ${changed.fingerprint ? tx`and fingerprint=${changed.fingerprint}` : tx``}`;
    }
    if (rows.length) await tx`insert into rpe_v5.rpe_system_consent(kind,fingerprint,granted_at,enabled)
      select kind,fingerprint,at,true from jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
        as grants(kind text,fingerprint text,at bigint) limit ${rows.length}
      on conflict(kind,fingerprint) do nothing`;
  });
}
type Runtime = {port:number;url:string;supervisor:KernelSupervisor;close(drain?:boolean):Promise<void>};
export async function commandOwner<S extends Runtime>(options:RpeV5Options,start:(q:RpeV5Options)=>Promise<S>) {
  const {dataDir} = options, dir = socketDirectory(dataDir);
  if (dir!==dataDir) {
    await mkdir(dir,{recursive:true,mode:0o700});
    const info=await lstat(dir);
    if (!info.isDirectory() || info.uid!==process.getuid?.() || (info.mode&0o077)) throw Error("Unsafe control folder");
  }
  let running = await start(options);
  const port = running.port;
  let closing:Promise<void>|undefined, draining = false;
  const status = async ()=>{
    if (draining || closing) return {ready:false};
    const response = await fetch(running.url+"/api/v1/status");
    return {...await response.json(),url:running.url,pid:process.pid,resources:running.supervisor.resources()};
  };
  try {
    const socket = await startCommandSocket({dataDir:dir,status,
      busy:()=>draining || closing ? 1 : running.supervisor.resources()["control-main"].activeTasks,
      async recover(q) {
        const kernel=running.supervisor;
        if (q.operation==="update" && q.channel) return kernel.dispatch(stageAndApplyUpdateOp,
          {dataDir,channel:q.channel,expectedVersion:q.expectedVersion});
        if (q.operation==="rollback") return kernel.dispatch(rollbackUpdateOp,{dataDir});
        const target={dataDir,id:q.id,path:q.path};
        if (q.operation==="restore") await kernel.dispatch(verifyBackupOp,target);
        draining=true;
        await running.close(true);
        let result;
        try {
          if (q.operation==="restore") result=await withStorage(dataDir,options.databaseUrl,(worker,connectionUrl)=>
            worker.dispatch(restoreBackupOp,{...target,connectionUrl}));
        } finally {
          if (!closing) running=await start({...options,port,ownerKey:undefined});
          draining=false;
        }
        return result ?? status();
      },
    });
    const close = ()=>closing ??= (async ()=>{
      try { await socket.close(); } finally {
        await running.close();
        if (dir!==dataDir) await rmdir(dir).catch((e:NodeJS.ErrnoException)=>{if (e.code!=="ENOTEMPTY" && e.code!=="ENOENT") throw e;});
      }
    })();
    const owner = {...running,commandPath:socket.path,close,[Symbol.asyncDispose]:close};
    for (const name of Object.keys(running)) if (name!=="close")
      Object.defineProperty(owner,name,{enumerable:true,get:()=>running[name as keyof S]});
    return owner;
  } catch (e) { await running.close(); throw e; }
}
