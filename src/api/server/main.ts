// API §§11, 12.4 and CORE §13.3. The CLI and Studio share the owner,
// recovery operations, connection registry and worker distribution.
import { chmod, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { TrackedTimerRegistry } from "../../supervisor";
import { configureFlightLog, flightLog, flushFlightLog } from "../../kernel/log";
import { runRpeCli, type RpeCliDeps } from "../cli/rpe-cli";
import { apiClient, flags, segment, streams } from "../cli/io";
import { down, hasSocket, up, type Lifecycle } from "../cli/lifecycle";
import { recoveryShell, type EmergencyAction } from "../../kernel/update/recovery-shell";
import { cleanMessage } from "../../kernel/update/diagnostics";
import { activeChannel, backupPath, home, installed, release, save, verifyArchive, verifyRestore } from "../../kernel/update/releases";
import { initializeRelease, promoteRelease, releaseBuild } from "../../kernel/update/installation";
import { approvedRestart, drainStderr, fault, runProgram } from "../../kernel/update/restart";
import { ownerKey } from "../auth";
import { gateway } from "../cli/gateway";
import { failure, invalid } from "./wire";
import { assets, checkInstallation, exclusive, pendingSchema, readObject, readOptional, runningDatabase, startServer } from "../cli/local";
import { canRecoverPrestart, listBackups, parseRecovery, removeStale, rollbackPlan, systemdUnits,
  checkUpdateOp, rollbackUpdateOp, stageAndApplyUpdateOp, resumeUpdateOp } from "../system";
import { localRequest, socketDirectory } from "./socket";
import { syncGrants, withStorage } from "./control";
import { createRpeV5Server, createSupervisor } from "./index";
export { turnScene } from "./history";
export { apiActor, apiTerminal } from "./operations";
export { branchBaseSnapshot, fitVaultImage, solveActorSensoryEnvelope, solveSensoryEnvelope } from "../../kernel";
export { editWikiArticleOp, previewWorldUpgradeOp, applyWorldUpgradeOp } from "../../wiki";
export { createRpeV5Server };

const database = process.env.RPE_DATABASE_URL ?? process.env.RPH_DATABASE_URL ?? process.env.DATABASE_URL;
const active = (dir:string)=>hasSocket(dir);
async function client(dir:string) {
  const url = process.env.RPE_URL || (await localRequest(dir)).url;
  const key = process.env.RPE_TOKEN || (!process.env.RPE_URL ? (await readOptional(join(dir,"owner-key.txt")))?.trim() : undefined);
  return apiClient({},url,key);
}
const buildVersion = process.env.LRE_BUILD_ID ?? "dev";
let flightCommand:string|undefined;
function boot(dataDir:string,command:string) {
  configureFlightLog(dataDir);
  flightCommand=command;
  flightLog.info({area:"runtime",event:"runtime.boot",message:"Starting "+command+".",data:{command,version:buildVersion}});
}
async function cliFault(e:unknown) {
  const command=flightCommand;
  if (!command) return;
  flightLog.error({area:"runtime",event:"runtime.cli_fault",
    message:cleanMessage(e instanceof Error ? e.message : String(e)) || "Startup check failed.",data:{command}});
  await flushFlightLog();
}
async function prestartCheck(dataDir:string) {
  const check=await checkInstallation(dataDir,database);
  if (check.ok===false) {
    const storage=check.storage;
    const missing=storage && "missing" in storage && storage.missing?.length ? "Missing tables: "+storage.missing.join(", ") : "";
    await cliFault(check.errors.join(" ") || missing || "Startup check failed.");
  }
  return check;
}
function shutdown(stop:()=>Promise<void>) {
  async function close() {
    flightLog.info({area:"runtime",event:"runtime.shutdown",message:"Shutting down."});
    try { await stop(); }
    finally { await flushFlightLog(); }
  }
  const finish=()=>{
    process.off("SIGTERM",finish);
    process.off("SIGINT",finish);
    void close().catch(e=>{console.error(cleanMessage(String(e)));process.exitCode=1;});
  };
  process.once("SIGTERM",finish);
  process.once("SIGINT",finish);
}

// The monitor is the only owner of the public listener. The service may
// disappear for an entire compile or restore without taking recovery down.
async function monitor(q:Lifecycle) {
  const {dataDir}=q,managed=process.env.RPE_MANAGED_UNIT==="1";
  boot(dataDir,"monitor");
  await mkdir(dataDir,{recursive:true,mode:0o700});
  const dir=socketDirectory(dataDir);
  await mkdir(dir,{recursive:true,mode:0o700});
  const info=await lstat(dir);
  if (!info.isDirectory() || info.uid!==process.getuid?.() || info.mode&0o022 || dir!==dataDir && info.mode&0o077)
    throw Error("Unsafe monitor folder");
  const unix=join(dir,"monitor.sock"),app=join(dataDir,"app"),modePath=join(app,"recovery-mode.json");
  await removeStale(unix);
  await mkdir(app,{recursive:true,mode:0o700});
  const timers=new TrackedTimerRegistry();
  let child:Bun.Subprocess|undefined,stopping=false,draining=false,failures=0,readOnly=false;
  let operation:Promise<void>|undefined,admitting=false,monitorToken:string|undefined;
  let lastError:string|undefined,stage="starting",version:string|undefined;
  let health:Record<string,unknown>|undefined;
  let loopback:string|undefined,destination:string|undefined,checked=0,probe:Promise<string|undefined>|undefined,generation=0;
  const report=(error:unknown)=>{
    stage="faulted";
    lastError=cleanMessage(error instanceof Error ? error.message : String(error));
    console.error(lastError);
  };
  const cfg=await readObject(dataDir,"config.json").catch(report);
  const mode=await readObject(app,"recovery-mode.json").catch(e=>{report(e);return {readOnly:true};});
  readOnly=mode?.readOnly===true;
  const hostname=q.host || (typeof cfg?.address==="string" && cfg.address.trim()) || "127.0.0.1";
  const port=q.recoveryPort ?? q.port ?? (Number.isInteger(cfg?.port) && cfg.port>0 && cfg.port<=65535 ? cfg.port : 7891);
  function unavailable() { health=undefined;destination=undefined;checked=0;generation++; }
  function target() {
    if (stopping || readOnly || operation || draining || !managed && (!child || !loopback)) return Promise.resolve(undefined);
    if (Date.now()-checked<750) return Promise.resolve(destination);
    const epoch=generation;
    return probe ??= (async()=>{
      try {
        const origin=managed ? undefined : loopback;
        const response=await fetch((origin ?? "http://localhost")+"/api/v1/status",{
          ...!origin && {unix:join(dir,"command.sock")},redirect:"error",signal:AbortSignal.timeout(1500)});
        const status=await response.json();
        if (epoch!==generation) return;
        if (!response.ok || !status.ready || !origin && !status.url) {
          destination=undefined;
          return;
        }
        health=status;
        version=status.version;
        stage="healthy";
        return destination=origin ?? status.url as string;
      } catch {
        if (epoch===generation) {destination=undefined;if (stage==="healthy") stage="starting";}
      } finally { probe=undefined;checked=Date.now(); }
    })();
  }
  async function launch() {
    if (managed || child || readOnly || stopping || draining) return;
    const executable=join(app,"current/dist/rpe.js");
    if (!await Bun.file(executable).exists()) throw Error("The selected release is incomplete. Open recovery to roll back.");
    if (child || readOnly || stopping || draining) return;
    stage="starting";
    const start=Date.now();
    child=Bun.spawn([process.execPath,executable,"serve","--data",dataDir,"--host","127.0.0.1","--port","0",
      ...q.uiDir ? ["--ui-dir",q.uiDir] : []],{stdout:"inherit",stderr:"inherit",
      ipc(message,proc) {
        if (child?.pid!==proc.pid || !message || typeof message!=="object" || !("studio" in message)) return;
        const url=URL.parse(String(message.studio));
        if (!url || url.protocol!=="http:" || url.hostname!=="127.0.0.1" || !url.port) return;
        loopback=url.origin;
        unavailable();
      },
      onExit(proc,code) {
        if (child?.pid!==proc.pid) return;
        child=undefined;
        loopback=undefined;
        unavailable();
        if (stopping || draining || readOnly || operation) return;
        failures=Date.now()-start>60000 ? 1 : failures+1;
        report(Error("Studio stopped during startup or operation (exit "+code+"). Retrying automatically."));
        timers.scheduleTimeout(()=>{if (!operation) void launch().catch(report);},Math.min(30000,500*2**failures));
      }});
  }
  const unit=systemdUnits({dataDir}).service.name;
  const service=(action:string)=>runProgram(["systemctl","--user",action,unit],AbortSignal.timeout(3_600_000),"Service "+action);
  async function drain() {
    draining=true;
    unavailable();
    try {
      if (managed) await service("stop");
      else {
        const running=child;
        loopback=undefined;
        running?.kill("SIGTERM");
        await running?.exited;
        if (child===running) child=undefined;
      }
    } finally { draining=false; }
  }
  async function restart() {
    const argv=await approvedRestart(dataDir);
    if (!managed) await drain();
    if (argv) await runProgram(argv,AbortSignal.timeout(3_600_000),"The approved restart command");
    if (managed && !argv) await service("restart");
    else if (!managed) await launch();
    stage="starting";
  }
  function background(work:()=>Promise<unknown>) {
    operation=work().then(()=>{}).catch(report).finally(()=>{
      operation=undefined;monitorToken=undefined;unavailable();
      if (!lastError) stage=readOnly ? "safe" : "starting";
    });
  }
  const program=join(app,"current/dist/rpe.js");
  const cli=(args:string[],label:string)=>runProgram([process.execPath,program,...args,"--data",dataDir],
    AbortSignal.timeout(3_600_000),label);
  // Use the CLI child for all PG and worker lifetimes. The capability for
  // /child/* travels on a private pipe, never in argv or the environment.
  async function changeRelease(args:string[],control:ReleaseControl={}) {
    monitorToken=managed ? undefined : crypto.randomUUID();
    const options={shell:false,stdin:"ignore",stdout:"ignore",stderr:"pipe",
      env:{...process.env,RPE_TOKEN:undefined,RPE_URL:undefined},
      ipc(message:unknown,proc:Pick<Bun.Subprocess,"send">) {
        if (message==="ready") proc.send({...control,monitorToken});
      }} as const;
    const task=Bun.spawn([process.execPath,program,...args,"--data",dataDir],options);
    const [code,detail]=await Promise.all([task.exited,drainStderr(task.stderr,true)]);
    if (code!==0) throw Error(detail ? "The release operation stopped: "+detail : "The release operation stopped. Check the server log.");
  }
  async function resume() {
    await ownerKey(dataDir);
    if (!managed) await exclusive(dataDir,()=>initializeRelease(dataDir));
    if (readOnly) {stage="safe";return;}
    const state=await readObject(app,"update.json");
    if (state && (state.schemaPending || !["idle","healthy","rolled_back","failed","interrupted"].includes(state.stage))) {
      await changeRelease(["unit-resume"]);
    }
    if (!managed && !child) {
      await cli(["check"],"Startup checks");
      await launch();
    }
  }
  type Action=EmergencyAction & {expectedVersion?:string};
  async function admit(q:Action) {
    const action=q.operation;
    if (operation || stopping || admitting) return Response.json({error:{code:"head_seq_conflict",message:"Recovery is in progress."}},{status:409});
    if (readOnly && action!=="safe") return Response.json({error:{message:"Leave safe mode before making changes."}},{status:409});
    admitting=true;
    try {
      const pending=await readObject(app,"update.json");
      const interrupted=pending?.schemaPending || pending?.stage==="restoring";
      if (action!=="rollback" && action!=="safe" && interrupted) {
        const current=action==="update" && pending.stage==="failed" ? await release(app,"current").catch(()=>null) : null;
        if (!current || !canRecoverPrestart(pending,current,await installed(app,current,pending)))
          throw fault("schema_rollback_requires_backup","Restore the matching pre-upgrade backup before restarting.");
      }
      if (action==="rollback") {
        const input={dataDir,targetVersion:q.targetVersion,restoreBackupId:q.restoreBackupId};
        // Refuse incompatible binaries synchronously, before issuing a 202.
        const plan=await rollbackPlan(input);
        await verifyRestore(input,plan,AbortSignal.timeout(3_600_000));
        q.targetVersion=plan.target;
      }
      if (action==="restore") {
        if (!q.restoreBackupId || q.restoreBackupId===pending?.preUpgradeBackupId)
          throw fault("schema_rollback_requires_backup","Use the pre-upgrade backup with its earlier release.");
        await verifyArchive(dataDir,q.restoreBackupId,AbortSignal.timeout(3_600_000));
      }
      if (action!=="safe" || !q.readOnly) await approvedRestart(dataDir);
      if (stopping) throw Error("The monitor is stopping.");
      lastError=undefined;
      stage=action;
      unavailable();
      // Release the initiating HTTP response before draining its service.
      background(async()=>{
        await new Promise<void>(resolve=>timers.scheduleTimeout(resolve,100));
        if (action==="safe") {
          await save(modePath,{readOnly:q.readOnly,updatedAt:Date.now()});
          readOnly=!!q.readOnly;
          if (readOnly) return await drain();
          if (interrupted) throw Error("Restore the pre-upgrade backup before restarting.");
          return await restart();
        }
        if (action==="restart") return await restart();
        if (action==="restore") {
          await drain();
          await cli(["restore",backupPath(dataDir,q.restoreBackupId!)],"Restoring the backup");
          return await restart();
        }
        if (action==="update") return changeRelease(["unit-update","--channel",q.channel!],{expectedVersion:q.expectedVersion});
        return changeRelease(["unit-update","--rollback",...q.restoreBackupId ? ["--backup",q.restoreBackupId] : []],
          {targetVersion:q.targetVersion});
      });
      return Response.json({stage:"accepted",operation:action},{status:202});
    } catch (e) {
      return failure(e,report);
    } finally { admitting=false; }
  }
  const status=()=>({ready:!!destination && !readOnly && !operation,readOnly,updating:!!operation,stage,failures,lastError,
    version:version ?? process.env.LRE_BUILD_ID});
  const shell=recoveryShell({dataDir,status,run:admit,backups:cursor=>listBackups({dataDir,cursor,limit:25})});
  const http=gateway({hostname,port,target,unavailable,async recovery(req,url) {
    if (url.pathname==="/_local/recovery/status") await target();
    return shell(req,url);
  }});
  async function stop() {
    stopping=true;
    await operation;
    timers.clearAll();
    if (!managed) await drain();
    await http.stop(true);
    void listener.stop(false).catch(report);
  }
  const listener=Bun.serve({unix,maxRequestBodySize:65536,async fetch(req,server) {
    if (req.headers.has("origin")) return new Response(null,{status:403});
    const path=new URL(req.url).pathname;
    server.timeout(req,0);
    if (path.startsWith("/child/")) {
      if (managed || !operation || !monitorToken || monitorToken!==req.headers.get("x-monitor-operation"))
        return new Response(null,{status:403});
      if (req.method==="GET" && path==="/child/status") {
        if (!loopback || !child) return Response.json({ready:false});
        return fetch(loopback+"/api/v1/status",{signal:req.signal,redirect:"error"});
      }
      if (req.method!=="POST" || path!=="/child/stop" && path!=="/child/restart") return new Response(null,{status:404});
      await drain();
      if (path==="/child/restart") await launch();
      return Response.json({stage});
    }
    if (req.method==="POST" && path==="/_local/recovery") {
      const parsed=parseRecovery.validate(await req.json());
      if (!parsed.ok) invalid();
      const a=parsed.value;
      if (a.path || (a.operation==="restore" ? !a.id : a.id) || (a.operation==="update" ? !a.channel : a.channel || a.expectedVersion) ||
        a.operation!=="rollback" && (a.targetVersion || a.restoreBackupId)) invalid();
      if (a.operation==="restore") {
        return admit({operation:"restore",restoreBackupId:a.id});
      }
      if (a.operation!=="rollback" && a.operation!=="update" && a.operation!=="restart") invalid();
      return admit({...a,operation:a.operation});
    }
    if (req.method==="GET" && (path==="/status" || path==="/_local/recovery")) {
      await target();
      return Response.json({...destination && health,monitor:true,...status(),url:http.url.origin});
    }
    if (req.method==="POST" && path==="/stop") {
      await stop();
      return Response.json({stopped:true});
    }
    return new Response(null,{status:404});
  },error:e=>failure(e,report)});
  try {
    await chmod(unix,0o600);
    shutdown(stop);
    flightLog.info({area:"runtime",event:"runtime.ready",message:"Recovery is available at /recovery.",
      data:{url:http.url.origin,port:http.port,version:buildVersion}});
    background(resume);
  } catch (e) { await listener.stop(true);await http.stop(true);throw e; }
}
async function storage<T>(dir:string,run:Parameters<typeof withStorage<T>>[2]) {
  return exclusive(dir,async ()=>{
    const url=await runningDatabase(dir) ?? database;
    return withStorage<T>(dir,url,run);
  });
}
export async function serveInstallation(q:Lifecycle) {
    if (q.monitor) return monitor(q);
    boot(q.dataDir,"serve");
    if (!process.send && !process.env.RPE_MANAGED_UNIT) await exclusive(q.dataDir,()=>initializeRelease(q.dataDir));
    const mode=await readObject(join(q.dataDir,"app"),"recovery-mode.json");
    if (mode?.readOnly) {
      console.log("Safe read-only mode is active. Open recovery to start Studio.");
      return;
    }
    const app=home(q),journal=await readObject(app,"update.json");
    if (journal?.stage==="restoring" || journal?.schemaPending)
      throw Error("Recovery must finish before Studio can start.");
    // A staged cutover has its own version-bound monitor health check. This
    // path also covers a seeded first boot retried by systemd or the monitor.
    const initial=journal?.stage==="starting" || journal?.stage==="rolling_back" ? null : await release(app,"current");
    const runtime=await startServer(q);
    try {
      const response=await fetch(runtime.url+"/api/v1/status",{signal:AbortSignal.timeout(30000),redirect:"error"});
      const status=await response.json();
      if (!response.ok || !status.ready) throw Error("Release failed startup health check");
      if (initial && (status.version===initial || status.version===await releaseBuild(app,initial))) await promoteRelease(app,initial);
      flightLog.info({area:"runtime",event:"runtime.ready",message:"Studio is listening.",
        data:{url:runtime.url,port:runtime.port,version:status.version}});
      if (process.send) process.send({studio:runtime.url});
    } catch (error) { await runtime.close();throw error; }
    shutdown(async()=>{
      try { await runtime.close(); }
      finally { if (process.connected) process.disconnect?.(); }
    });
}
type ReleaseControl={monitorToken?:string;targetVersion?:string;expectedVersion?:string};
const unitUpdate=process.argv[2]==="unit-update";
async function releaseControl() {
  if (!process.send) throw Error("Start release operations through the monitor.");
  const control=await new Promise<ReleaseControl>(resolve=>{
    process.once("message",resolve);
    process.send!("ready");
  });
  process.disconnect?.();
  return control;
}
const deps:RpeCliDeps={
  onError:cliFault,
  serve:serveInstallation,
  up,
  async down(q) {
    if (q.systemd || await hasSocket(q.dataDir,true)) return down(q);
    const {pid}=await localRequest(q.dataDir);
    if (!Number.isSafeInteger(pid) || pid<2) throw Error("No local service to stop.");
    process.kill(pid,"SIGTERM");
    const deadline=Date.now()+60000;
    for (;;) {
      try { process.kill(pid,0); } catch (e) {
        if ((e as NodeJS.ErrnoException).code==="ESRCH") return {stopped:true};
        throw e;
      }
      if (Date.now()>deadline) throw Error("Shutdown is still in progress.");
      await Bun.sleep(100);
    }
  },
  async status({dataDir}) {
    if (!process.env.RPE_URL) {
      return localRequest(dataDir,undefined,await hasSocket(dataDir,true));
    }
    return (await client(dataDir)).json("/status");
  },
  async connection({dataDir,action,id}) {
    const base="/connections"+(id?"/"+segment(id):""), http=await client(dataDir);
    return action==="test" ? http.json(base+"/test","POST",{}) : http.json(base,action==="remove"?"DELETE":"GET");
  },
  async update({dataDir,channel:requested,check,rollback,restoreBackupId}) {
    if (unitUpdate) boot(dataDir,"unit-update");
    else {
      configureFlightLog(dataDir);
      flightCommand="update";
    }
    const delegated=unitUpdate ? await releaseControl() : undefined;
    const channel=requested ?? (rollback ? "alpha" : await activeChannel(dataDir));
    if (!check && !delegated) {
      const action=rollback ? {operation:"rollback",restoreBackupId} : {operation:"update",channel};
      const monitored=await hasSocket(dataDir,true);
      if (monitored) {
        const status=await localRequest(dataDir,undefined,true);
        if (status.supervisor?.activeTasks) throw Error("Wait for active work to finish.");
        return localRequest(dataDir,action,true);
      }
      if (await active(dataDir)) return localRequest(dataDir,action);
    }
    if (!delegated) await exclusive(dataDir,()=>initializeRelease(dataDir));
    const kernel=createSupervisor();
    try {
      if (rollback) return await kernel.dispatch(rollbackUpdateOp,{dataDir,restoreBackupId,...delegated});
      return check ? await kernel.dispatch(checkUpdateOp,{dataDir,channel}) :
        await kernel.dispatch(stageAndApplyUpdateOp,{dataDir,channel,...delegated});
    } finally { await kernel.close(); }
  },
};
if (Bun.isMainThread && import.meta.main) {
  const args=process.argv.slice(2);
  const resuming=args[0]==="unit-resume";
  if (resuming || unitUpdate) {
    // Keep the IPC handshake inside the configured CLI fault boundary.
    // A monitor-only operation must never be sent to a remote CLI target.
    deps.env={...process.env,RPE_URL:undefined,RPE_TOKEN:undefined};
    args[0]=resuming ? "check" : "update";
  }
  const prestart=args[0]==="unit-prestart";
  if (prestart) args[0]="check";
  const amend=args[0]==="allow" || args[0]==="deny";
  let record="";
  const code=await runRpeCli(args,resuming ? {...deps,async check({dataDir}) {
    boot(dataDir,"unit-resume");
    const delegated=await releaseControl();
    const kernel=createSupervisor();
    try { return await kernel.dispatch(resumeUpdateOp,{dataDir,...delegated}); }
    finally { await kernel.close(); }
  }} : amend ? {...deps,stdout:s=>{record+=s;}} :
    prestart ? {...deps,async check({dataDir}) {
      boot(dataDir,"unit-prestart");
      const app=join(dataDir,"app");
      const journal=await readObject(app,"update.json");
      if ((await readObject(app,"recovery-mode.json"))?.readOnly)
        return {readOnly:true,workers:await assets()};
      if (journal?.stage==="restoring" || journal?.schemaPending && journal.stage!=="unit-prestart")
        throw Error("Recovery must finish before Studio can start.");
      // checkInstallation runs databaseCheck once on the warm path. The
      // installer journal and a local pre-v51 marker independently require
      // the same isolated compiler window, even on a direct systemd start.
      if (!(journal?.schemaPending && journal.stage==="unit-prestart") && !await pendingSchema(dataDir)) {
        const check=await prestartCheck(dataDir);
        if (!check.storage?.needsMigration || !check.ok) return check;
      } else {
        await assets();
      }
      const runtime=await startServer({dataDir,host:"127.0.0.1",port:0});
      await runtime.close();
      return await prestartCheck(dataDir);
    }} : deps);
  await flushFlightLog();
  process.exitCode=code;
  if (amend && !code) {
    const {args:items,has,value}=flags(args.slice(1),["data"],["list","recovery"]);
    const dir=streams(deps).data(value.data);
    const kind=has("recovery") ? "recovery" : items[0];
    if (kind && kind!=="restart-command" && (database || await Bun.file(join(dir,"pg/data/PG_VERSION")).exists())) {
      const fingerprint=args[0]==="allow" ? items[1] || kind : undefined;
      await storage(dir,async (_kernel,_url,sql)=>syncGrants(sql,dir,{kind,fingerprint}));
    }
    process.stdout.write(record);
  }
}
