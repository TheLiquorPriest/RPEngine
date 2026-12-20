// API §§11, 12.4 and CORE §13.3. The CLI and Studio share the owner,
// recovery operations, connection registry and worker distribution.
import { chmod, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { TrackedTimerRegistry } from "../../supervisor";
import { runRpeCli, type RpeCliDeps } from "../cli/rpe-cli";
import { apiClient, flags, segment, streams } from "../cli/io";
import { down, hasSocket, up, type Lifecycle } from "../cli/lifecycle";
import { exclusive, readOptional, startServer } from "../cli/local";
import { checkUpdateOp, rollbackUpdateOp, stageAndApplyUpdateOp, resumeUpdateOp } from "../system";
import { localRequest, socketDirectory } from "./socket";
import { syncGrants, withStorage } from "./control";
import { createRpeV5Server, createSupervisor } from "./index";
export { turnScene } from "./history";
export { apiActor, apiTerminal } from "./operations";
export { branchBaseSnapshot, fitVaultImage, solveActorSensoryEnvelope, solveSensoryEnvelope } from "../../kernel";
export { editWikiArticleOp, previewWorldUpgradeOp, applyWorldUpgradeOp } from "../../wiki";
export { createRpeV5Server };

const database = process.env.RPH_DATABASE_URL ?? process.env.DATABASE_URL;
const active = (dir:string)=>hasSocket(dir);
async function client(dir:string) {
  const url = process.env.RPE_URL || (await localRequest(dir)).url;
  const key = process.env.RPE_TOKEN || (!process.env.RPE_URL ? (await readOptional(join(dir,"owner-key.txt")))?.trim() : undefined);
  return apiClient({},url,key);
}
function shutdown(stop:()=>Promise<void>) {
  const finish=()=>{
    process.off("SIGTERM",finish);
    process.off("SIGINT",finish);
    void stop().catch(e=>{console.error(e);process.exitCode=1;});
  };
  process.once("SIGTERM",finish);
  process.once("SIGINT",finish);
}

// Only the independent managed monitor restarts a systemd service for an
// update. In standalone mode the monitor supervises a child directly.
async function monitor(q:Lifecycle) {
  const {dataDir} = q;
  await mkdir(dataDir,{recursive:true,mode:0o700});
  const dir=socketDirectory(dataDir);
  await mkdir(dir,{recursive:true,mode:0o700});
  const info=await lstat(dir);
  if (!info.isDirectory() || info.uid!==process.getuid?.() || info.mode&0o022 || dir!==dataDir && info.mode&0o077) throw Error("Unsafe monitor folder");
  const unix = join(dir,"monitor.sock");
  let operation:Promise<void>|undefined,lastError:string|undefined;
  const timers = new TrackedTimerRegistry();
  let child:Bun.Subprocess|undefined,stopping=false,failures=0;
  function launch() {
    const start = Date.now();
    child=Bun.spawn([process.execPath,process.argv[1],"serve","--data",dataDir,
      ...q.port==null ? [] : ["--port",String(q.port)],...q.host ? ["--host",q.host] : [],
      ...q.uiDir ? ["--ui-dir",q.uiDir] : []],{stdout:"inherit",stderr:"inherit",
      onExit() {
        child=undefined;
        if (stopping) return;
        failures=Date.now()-start>60000 ? 0 : failures+1;
        timers.scheduleTimeout(launch,Math.min(30000,500*2**failures));
      }});
  }
  async function stop() {
    stopping=true;
    await operation;
    timers.clearAll();
    child?.kill("SIGTERM");
    await child?.exited;
    void listener.stop(false).catch(e=>console.error(e));
  }
  const listener=Bun.serve({unix,maxRequestBodySize:65536,async fetch(req,server) {
    if (req.headers.has("origin")) return new Response(null,{status:403});
    const path=new URL(req.url).pathname;
    if (req.method==="POST" && path==="/_local/recovery") {
      if (operation || stopping) return Response.json({error:{message:"Monitor is busy."}},{status:409});
      const {operation:action,channel,expectedVersion}=await req.json();
      if (process.env.RPE_MANAGED_UNIT!=="1" || !["rollback","update"].includes(action) ||
        action==="update" && !["alpha","beta","release"].includes(channel))
        return Response.json({error:{message:"A managed monitor is required."}},{status:422});
      if (operation || stopping) return Response.json({error:{message:"Monitor is busy."}},{status:409});
      const kernel=createSupervisor();
      lastError=undefined;
      // Complete admission before restarting the unit that owns the HTTP request.
      const work=action==="update" ? kernel.dispatch(stageAndApplyUpdateOp,{dataDir,channel,expectedVersion})
        : kernel.dispatch(rollbackUpdateOp,{dataDir});
      operation=work.then(()=>{}).finally(()=>kernel.close()).catch(e=>{
        lastError=String(e);
        console.error(e);
      }).finally(()=>{operation=undefined;});
      return Response.json({stage:"accepted",operation:action},{status:202});
    }
    if (req.method==="GET" && path==="/status") return Response.json({monitor:true,failures,updating:!!operation,lastError,
      ...await localRequest(dataDir).catch(()=>({ready:false}))});
    if (req.method==="POST" && path==="/stop") {
      server.timeout(req,0);
      await stop();
      return Response.json({stopped:true});
    }
    return new Response(null,{status:404});
  }});
  try {
    await chmod(unix,0o600);
    if (await Bun.file(join(dataDir,"app/update.json")).exists()) {
      const kernel=createSupervisor();
      try { await kernel.dispatch(resumeUpdateOp,{dataDir}); } finally { await kernel.close(); }
    }
    shutdown(stop);
    if (process.env.RPE_MANAGED_UNIT!=="1") launch();
  } catch (e) { await listener.stop(true); throw e; }
}
async function storage<T>(dir:string,run:Parameters<typeof withStorage<T>>[2]) {
  return exclusive(dir,async ()=>{
    const running=await Bun.file(join(dir,"pg/data/postmaster.pid")).exists();
    const url=running ? (await Bun.file(join(dir,"pg/connection.json")).json()).connectionUrl : database;
    if (running && !url) throw Error("Wait until PostgreSQL is ready.");
    return withStorage<T>(dir,url,run);
  });
}
export async function serveInstallation(q:Lifecycle) {
    if (q.monitor) return monitor(q);
    const runtime=await startServer(q);
    shutdown(runtime.close);
    console.log("Listening at "+runtime.url);
}
const deps:RpeCliDeps={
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
    if (!process.env.RPE_URL) return localRequest(dataDir);
    return (await client(dataDir)).json("/status");
  },
  async connection({dataDir,action,id}) {
    const base="/connections"+(id?"/"+segment(id):""), http=await client(dataDir);
    return action==="test" ? http.json(base+"/test","POST",{}) : http.json(base,action==="remove"?"DELETE":"GET");
  },
  async update({dataDir,channel="alpha",check}) {
    if (!check && await active(dataDir)) return localRequest(dataDir,{operation:"update",channel});
    const kernel=createSupervisor();
    try {
      return check ? await kernel.dispatch(checkUpdateOp,{dataDir,channel}) :
        await kernel.dispatch(stageAndApplyUpdateOp,{dataDir,channel});
    } finally { await kernel.close(); }
  },
};
if (Bun.isMainThread && import.meta.main) {
  const args=process.argv.slice(2);
  if (args[0]==="unit-prestart") args[0]="check";
  const amend=args[0]==="allow" || args[0]==="deny";
  let record="";
  const code=await runRpeCli(args,amend ? {...deps,stdout:s=>{record+=s;}} : deps);
  process.exitCode=code;
  if (amend && !code) {
    const {args:items,has,value}=flags(args.slice(1),["data"],["list","recovery"]);
    const dir=streams(deps).data(value.data);
    const kind=has("recovery") ? "recovery" : items[0];
    if (kind && (database || await Bun.file(join(dir,"pg/data/PG_VERSION")).exists())) {
      const fingerprint=args[0]==="allow" ? items[1] || kind : undefined;
      await storage(dir,async (_kernel,_url,sql)=>syncGrants(sql,dir,{kind,fingerprint}));
    }
    process.stdout.write(record);
  }
}
