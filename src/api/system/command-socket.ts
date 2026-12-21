// CORE §13.3 and API §§1.2, 12.4. Local ownership is the filesystem boundary.
// Only the recovery process can drain, restart, update or restore an installation.
import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "node:net";
import { compile, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { backupId, channelSchema, releaseVersion, rollbackUpdateOp, stageAndApplyUpdateOp, resumeUpdateOp } from "../../kernel/update";
import { restoreBackupOp, verifyBackupOp } from "../../kernel/backups";
import { resetSystemOpsSchemaCache } from "./schema";
import type { KernelSupervisor } from "../../supervisor";
import { failure, id, invalid, json, missing, readInput } from "../server/wire";

const operation = obj({operation:oneOf(["ready","restart","restore","update","rollback"]),id:opt(id),
  targetVersion:opt(releaseVersion),restoreBackupId:opt(backupId),path:opt(str()),channel:opt(channelSchema),expectedVersion:opt(id)});
export const parseRecovery = compile(operation);
export type RecoveryAction = Static<typeof operation>;
export interface CommandSocketOptions {
  dataDir:string;
  busy:()=>number|Promise<number>;
  status:()=>object|Promise<object>;
  recover:(action:RecoveryAction)=>Promise<unknown>;
  log?:(error:unknown)=>void;
}

async function liveSocket(path:string,privateOnly:boolean) {
  const inspect=()=>lstat(path).catch(e=>{if (e.code!=="ENOENT") throw e;});
  const info=await inspect();
  if (!info) return;
  if (!info.isSocket() || info.uid!==process.getuid?.() || privateOnly && info.mode&0o077)
    throw new Error("Unsafe control socket");
  const live = await new Promise<boolean>((done,reject)=>{
    const socket = connect({path});
    socket.once("connect",()=>{ socket.destroy();done(true); });
    socket.once("error",(e:NodeJS.ErrnoException)=>{
      if (e.code==="ECONNREFUSED" || e.code==="ENOENT") done(false);
      else reject(e);
    });
  });
  const current=await inspect();
  if (!current) return;
  if (current.ino!==info.ino || current.dev!==info.dev) throw new Error("Control socket changed during startup");
  if (live) return path;
  await unlink(path).catch(e=>{if (e.code!=="ENOENT") throw e;});
}
export async function removeStale(path:string) {
  if (await liveSocket(path,false)) throw new Error("Command socket in use");
}
export function monitorSocket(dir:string) {
  return liveSocket(join(dir,"monitor.sock"),true);
}

export async function startCommandSocket(options:CommandSocketOptions) {
  const {dataDir,busy,status,recover} = options;
  await mkdir(dataDir,{recursive:true,mode:0o700});
  const path = join(dataDir,"command.sock");
  await removeStale(path);
  let ready = false,active = false;
  const server = Bun.serve({unix:path,maxRequestBodySize:65536,
    async fetch(request,listener) {
      const url = new URL(request.url);
      if (!ready || url.search || request.headers.has("origin")) missing();
      if (request.method==="GET") {
        if (url.pathname==="/api/v1/command/busy") return json({busy:await busy(),recovering:active});
        if (url.pathname==="/api/v1/status") return json(await status());
        if (url.pathname==="/_local/recovery") return json({...await status(),busy:await busy(),recovering:active});
      }
      if (request.method==="POST" && url.pathname==="/_local/recovery") {
        listener.timeout(request,0);
        const body = await readInput(request,url);
        const header = request.headers.get("x-operation");
        if (header && body.operation && header!==body.operation) invalid();
        const result = parseRecovery.validate({...body,operation:header ?? body.operation});
        if (!result.ok) invalid();
        const q = result.value;
        if (q.operation!=="rollback" && (q.targetVersion || q.restoreBackupId)) invalid();
        if (q.operation==="ready") return json({...await status(),busy:await busy(),recovering:active});
        if (q.operation==="restore" ? !!q.id===!!q.path : q.id || q.path) invalid();
        if (q.operation==="update" ? !q.channel : q.channel || q.expectedVersion) invalid();
        if (active) return Response.json({error:{code:"head_seq_conflict",message:"Recovery is in progress."}},{status:409});
        active = true;
        try {
          if (await busy()) return Response.json({error:{code:"head_seq_conflict",message:"Wait for active work to finish."}},{status:409});
          if (["update","rollback","restart"].includes(q.operation)) {
            // Preserve structured admission errors from the monitor across the
            // Unix hop, before the service that owns this request is drained.
            const unix=await monitorSocket(dataDir);
            if (unix) {
              return await fetch("http://localhost/_local/recovery",{unix,method:"POST",redirect:"error",
                headers:{"content-type":"application/json"},body:JSON.stringify(q),signal:request.signal});
            }
          }
          // The terminal worker drops the schema in a separate isolate.
          // Invalidate this owner before recover reopens the original URL.
          if (q.operation==="restore") resetSystemOpsSchemaCache();
          return json(await recover(q));
        } catch (error) {
          // A standalone command owner can restore or restart locally, but
          // delegates release changes back to the monitor when installed.
          const cause=error as NodeJS.ErrnoException;
          if ((q.operation==="update" || q.operation==="rollback") &&
            cause.code==="ENOENT" && cause.path===join(dataDir,"monitor.sock"))
            invalid("Start the recovery monitor before switching releases.");
          throw error;
        } finally { active = false; }
      }
      missing();
    },
    error:e=>failure(e,options.log ?? console.error),
  });
  try {
    await chmod(path,0o600);
    const {ino,mode,uid} = await lstat(path);
    if ((mode&0o777)!==0o600 || uid!==process.getuid?.()) throw new Error("Invalid command socket permissions");
    ready = true;
    async function close() {
      ready = false;
      await server.stop(true);
      try { if ((await lstat(path)).ino===ino) await unlink(path); }
      catch (e) { if ((e as NodeJS.ErrnoException).code!=="ENOENT") throw e; }
    }
    return {path,close,[Symbol.asyncDispose]:close};
  } catch (e) { await server.stop(true);throw e; }
}

// The CLI owns the service lifetime and the coordinated PG connection. The
// monitor remains alive while the service drains and reports actual readiness.
export interface SystemMonitorOptions extends Omit<CommandSocketOptions,"recover"> {
  supervisor:Pick<KernelSupervisor,"dispatch">;
  connectionUrl:string;
  instance?:string;
  drain:()=>Promise<void>;
  restart:()=>Promise<void>;
}
export async function startSystemMonitor(options:SystemMonitorOptions) {
  const {supervisor,dataDir,connectionUrl,instance} = options;
  const control = {dataDir,instance};
  let starting = true;
  const socket = await startCommandSocket({...options,
    busy:()=>starting ? 1 : options.busy(),
    async recover(q) {
      switch (q.operation) {
        case "ready": return await options.status();
        case "update":
          if (!q.channel) invalid();
          return await supervisor.dispatch(stageAndApplyUpdateOp,{...control,channel:q.channel,expectedVersion:q.expectedVersion});
        case "rollback": return await supervisor.dispatch(rollbackUpdateOp,{...control,targetVersion:q.targetVersion,restoreBackupId:q.restoreBackupId});
        case "restart":
          await options.drain();
          await options.restart();
          return await options.status();
        case "restore": {
          const target = {dataDir,path:q.path,id:q.id};
          await supervisor.dispatch(verifyBackupOp,target);
          await options.drain();
          try { return await supervisor.dispatch(restoreBackupOp,{...target,connectionUrl}); }
          finally { await options.restart(); }
        }
      }
    },
  });
  try {
    await supervisor.dispatch(resumeUpdateOp,control);
    starting = false;
    return socket;
  } catch (e) { await socket.close();throw e; }
}
