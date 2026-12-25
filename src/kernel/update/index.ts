// CORE §13.3 and API §§11, 12.4. The independent monitor owns the release journal,
// preflight, symlink cutover, service restart and health-confirmed rollback.
import { createHash, createPublicKey, verify } from "node:crypto";
import { createWriteStream } from "node:fs";
import { link, lstat, mkdir, mkdtemp, readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { arr, compile, int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineAsyncOp, TrackedTimerRegistry } from "../../supervisor";

import { approvedRestart, localJson, runProgram } from "./restart";
import { buildPublicKey, buildRelease, isFlatLink, prepareRelease, promoteRelease, releaseBuild } from "./installation";
import { activeChannel, backupId, backupPath, channelSchema, flip, home, installed as installedMeta, journal, pair, record, release, rollbackPlan,
  selection, sequence, stateFile, tree, verifyArchive, verifyRestore, version, type Meta, type Rollback } from "./releases";
export { activeChannel, backupId, channelSchema, rollbackPlan, version as releaseVersion } from "./releases";
export { approvedRestart } from "./restart";
export { readRuntimeLogs } from "./logs";

const compilerMs=3_600_000;
const terminal = {plane:"worker-terminal",moduleUrl:import.meta.url,timeoutMs:900_000,memoryBudgetMiB:128,maxInputBytes:65536} as const;
const manifest = compile(obj({channel:channelSchema,version,schemaVersion:sequence,releaseSeq:sequence,files:arr(obj({
  path:str({minLength:1,maxLength:512}),size:int({minimum:1,maximum:Number.MAX_SAFE_INTEGER}),
  sha256:str({pattern:"^[0-9a-f]{64}$"}),url:str(),
}),{minItems:1})}));
const envelope = compile(obj({payload:str(),signature:str({pattern:"^[A-Za-z0-9+/]{86}==$"})}));
const control = {dataDir:str(),monitorToken:opt(str()),instance:opt(version),healthUrl:opt(str()),startupMs:opt(int({minimum:1}))};
const ask = obj({...control,channel:channelSchema,manifestUrl:opt(str()),expectedVersion:opt(version)});
type Ask = Static<typeof ask>;
type Control = Static<ReturnType<typeof controlSchema>>;
function controlSchema() { return obj(control); }
const digest = (s:string)=>createHash("sha256").update(s).digest("hex").slice(0,16);
export function socketDirectory(dir:string) {
  const data=resolve(dir);
  return Buffer.byteLength(join(data,"command.sock"))<=96 ? data : join(tmpdir(),"rpe-"+digest(data));
}
const instance = (q:Control)=>q.instance ?? digest(resolve(q.dataDir));
const windowed={...terminal,timeoutMs:terminal.timeoutMs+3*compilerMs+60_000};
function safeUrl(raw:string,base?:string) {
  const url = new URL(raw,base);
  if (url.username || url.password || (url.protocol!=="https:" &&
    (url.protocol!=="http:" || !["127.0.0.1","[::1]","localhost"].includes(url.hostname)))) throw new Error("Invalid update URL");
  return url;
}
async function response(url:URL,signal:AbortSignal) {
  const r = await fetch(url,{signal,redirect:"error"});
  if (!r.ok || !r.body) throw new Error("Cannot download the release");
  return r.body;
}
async function preflight(q:Ask,signal:AbortSignal,checkOnly=false) {
  const app = home(q);
  const url = safeUrl(q.manifestUrl ??
    "https://raw.githubusercontent.com/TheLiquorPriest/LumiRPEngine/"+({
      alpha:"alpha/manifest.json",beta:"dev/manifest-beta.json",rc:"dev/manifest-rc.json",stable:"main/manifest.json",
    })[q.channel]);
  // An uninitialized Studio can check the shipped build. Applying still
  // requires an installed tree to back up and roll back to.
  const installed=await selection(app,checkOnly ? buildRelease : undefined);
  const pem=await readFile(installed.fromBuild ? buildPublicKey : join(tree(app,installed.current),"dist/update-public.pem"));
  const key=createPublicKey(pem);
  const body = await response(url,signal);
  const chunks:Uint8Array[] = [];
  let n = 0;
  for await (const bytes of body) {
    if ((n+=bytes.length)>1048576) throw new Error("Invalid manifest size");
    chunks.push(bytes);
  }
  const signed = envelope.validate(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  if (!signed.ok || key.asymmetricKeyType!=="ed25519" ||
    !verify(null,Buffer.from(signed.value.payload),key,Buffer.from(signed.value.signature,"base64")))
    throw new Error("Invalid update signature");
  const check = manifest.validate(JSON.parse(signed.value.payload));
  if (!check.ok || check.value.channel!==q.channel || (q.expectedVersion && check.value.version!==q.expectedVersion))
    throw new Error("Invalid channel or version");
  const {files,version,schemaVersion,releaseSeq} = check.value, paths = new Set<string>();
  if (releaseSeq<installed.high || version!==installed.current && releaseSeq<=installed.meta.releaseSeq)
    throw Error("This update does not advance the installed release sequence.");
  if (schemaVersion<installed.meta.schemaVersion) throw Error("Use rollback with a matching pre-upgrade backup.");
  let needed = 0;
  for (const f of files) {
    if (f.path.split("/")[0].toLowerCase()==="release-meta.json" || paths.has(f.path) || f.path.split("/").some(s=>!/^[-a-zA-Z0-9_.@+]+$/.test(s) || s==="." || s===".."))
      throw new Error("Invalid release path");
    paths.add(f.path);
    f.url = safeUrl(f.url,url.href).href;
    needed += f.size;
  }
  if (!paths.has("dist/rpe.js") || !Number.isSafeInteger(needed)) throw new Error("Invalid release contents");
  const fs = await statfs(app).catch(error=>{
    if (error.code==="ENOENT" && installed.fromBuild) return statfs(q.dataDir);
    throw error;
  });
  const available = fs.bavail*fs.bsize;
  if (needed>available) throw new Error("Insufficient space for update");
  const {current}=installed;
  return {files,installed,summary:{channel:q.channel,version,schemaVersion,releaseSeq,needed,available,current,updateAvailable:current!==version}};
}

async function service(q:Control,action:"stop"|"restart",signal:AbortSignal) {
  const argv=action==="restart" ? await approvedRestart(q.dataDir) : undefined;
  if (argv) await runProgram(argv,signal,"The approved restart command");
  if (q.monitorToken) {
    const reply=await fetch("http://localhost/child/"+action,{method:"POST",redirect:"error",
      unix:join(socketDirectory(q.dataDir),"monitor.sock"),headers:{"x-monitor-operation":q.monitorToken},signal});
    if (!reply.ok) throw Error("The monitor could not "+action+" the service.");
  } else if (!q.healthUrl && !argv) {
    await runProgram(["systemctl","--user",action,"rpe-"+instance(q)+".service"],signal,"Service "+action);
  }
}
async function prestart(q:Control,path:string,signal:AbortSignal,progress:(elapsedMs:number)=>Promise<void>) {
  using timers=new TrackedTimerRegistry();
  const timeout=new AbortController(),start=Date.now();
  timers.scheduleTimeout(()=>timeout.abort(),compilerMs);
  const combined=AbortSignal.any([signal,timeout.signal]);
  const child=runProgram([process.execPath,path,"unit-prestart","--data",q.dataDir],combined,"Startup checks and migration");
  // Serialize progress writes with completion so a late tick cannot overwrite
  // the cutover receipt. This window includes no HTTP probe time.
  let done=false;
  const finished=child.finally(()=>{done=true;});
  try {
    while (!done) {
      await Promise.race([finished,new Promise<void>(resolve=>timers.scheduleTimeout(resolve,2000))]);
      if (!done) await progress(Date.now()-start);
    }
    await finished;
    combined.throwIfAborted();
  } finally {
    timeout.abort();
    await Promise.allSettled([finished]);
  }
}
async function healthy(q:Control,id:string,signal:AbortSignal) {
  await service(q,"restart",signal);
  const expected=await releaseBuild(home(q),id);
  const deadline = Date.now()+(q.startupMs ?? 30000);
  using timers = new TrackedTimerRegistry();
  const timeout = new AbortController();
  timers.scheduleTimeout(()=>timeout.abort(),Math.max(1,deadline-Date.now()));
  const combined = AbortSignal.any([signal,timeout.signal]);
  while (!combined.aborted) {
    let ready=false;
    try {
      const path=q.monitorToken ? "/child/status" : "/api/v1/status";
      const r = await fetch(q.healthUrl ? safeUrl(q.healthUrl) : "http://localhost"+path,{
        ...!q.healthUrl && {unix:join(socketDirectory(q.dataDir),q.monitorToken ? "monitor.sock" : "command.sock")},
        ...!q.healthUrl && q.monitorToken && {headers:{"x-monitor-operation":q.monitorToken}},
        signal:combined,redirect:"error",
      });
      const data = await r.json() as {ready?:boolean;version?:string};
      ready=r.ok && !!data.ready && (data.version===expected || data.version===id);
    } catch { signal.throwIfAborted(); }
    if (ready && !combined.aborted) return await promoteRelease(home(q),id);
    if (Date.now()>=deadline) break;
    await new Promise<void>(done=>timers.scheduleTimeout(done,Math.min(250,deadline-Date.now())));
  }
  throw new Error("Release failed startup health check");
}

async function rollback(q:Control & Rollback,signal:AbortSignal) {
  const app=home(q),plan=await rollbackPlan(q);
  const {current,meta,high,target,next}=plan;
  if ((await localJson(join(app,"recovery-mode.json")))?.readOnly) throw Error("Leave safe mode before rolling back.");
  await verifyRestore(q,plan,signal);
  await approvedRestart(q.dataDir);
  await prepareRelease(tree(app,target));
  const channel=await activeChannel(q.dataDir);
  if (q.restoreBackupId) {
    await service(q,"stop",signal);
    const restoring={stage:"restoring",version:target,current,channel,...meta,...plan.backup,
      highestReleaseSeq:high,schemaPending:plan.cross,restoreBackupId:q.restoreBackupId};
    await journal(app,restoring);
    // The target's own offline restore owns its table layout. It validates
    // the archive again under the same local lease as normal CLI restores.
    await runProgram([process.execPath,join(tree(app,target),"dist/rpe.js"),"restore",
      backupPath(q.dataDir,q.restoreBackupId),"--data",q.dataDir],signal,"Restoring the backup");
  }
  await record(app,target,next);
  const status={version:target,previous:current,channel,...next,highestReleaseSeq:high,
    ...q.restoreBackupId && {restoredBackupId:q.restoreBackupId}};
  await journal(app,{...status,stage:"rolling_back"});
  await flip(app,"current",target);
  await healthy(q,target,signal);
  const receipt={...status,stage:"rolled_back"};
  await journal(app,receipt);
  return receipt;
}
async function exclusive<T>(q:Control,run:()=>Promise<T>) {
  const path = join(home(q),".update.lock");
  const token = path+"-"+crypto.randomUUID();
  await writeFile(token,String(process.pid),{flag:"wx",mode:0o600});
  try {
    try { await link(token,path); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code!=="EEXIST") throw e;
      const owner = await lstat(path);
      const pid = Number(await readFile(path,"utf8"));
      if (!Number.isSafeInteger(pid) || pid<1) throw new Error("Invalid update lock");
      try { process.kill(pid,0);throw new Error("Update already in progress"); }
      catch (probe) { if ((probe as NodeJS.ErrnoException).code!=="ESRCH") throw probe; }
      if ((await lstat(path)).ino!==owner.ino) throw new Error("Update already in progress");
      await rm(path);
      await link(token,path);
    }
    try { return await run(); }
    finally { if ((await lstat(token)).ino===(await lstat(path)).ino) await rm(path); }
  } finally { await rm(token,{force:true}); }
}
export const checkUpdateOp = defineAsyncOp({
  ...terminal,name:"checkUpdate",inputSchema:ask,
  async fn({signal},q) { return (await preflight(q,signal,true)).summary; },
});

const rollbackInput=obj({...control,targetVersion:opt(version),restoreBackupId:opt(backupId)});
export const rollbackUpdateOp=defineAsyncOp({
  ...windowed,name:"rollbackUpdate",inputSchema:rollbackInput,
  async fn({signal},q) { return await exclusive(q,()=>rollback(q,signal)); },
});
// Both monitor admission and the locked updater must pair a failed compiler
// with the release that can read and restore its pre-upgrade archive.
export function canRecoverPrestart(state:Record<string,unknown>|undefined,current:string,meta:Meta) {
  return state?.schemaPending===true && state.stage==="failed" && state.failedAt==="unit-prestart" &&
    typeof state.preUpgradeBackupId==="string" && state.backupVersion===current &&
    (state.backupSchemaVersion===undefined || state.backupSchemaVersion===meta.schemaVersion);
}
export const stageAndApplyUpdateOp = defineAsyncOp({
  ...windowed,name:"stageAndApplyUpdate",inputSchema:ask,
  async fn({signal},q) {
    return await exclusive(q,async()=>{
      const app = home(q), root = join(app,"releases");
      if ((await localJson(join(app,"recovery-mode.json")))?.readOnly) throw Error("Leave safe mode before updating.");
      const {files,summary,installed} = await preflight(q,signal);
      const {current,version} = summary;
      if (!current || !summary.updateAvailable) throw new Error("Missing current release or already installed");
      await approvedRestart(q.dataDir);
      const {schemaVersion,releaseSeq}=summary;
      const {meta,high,state}=installed;
      const recoverablePrestart=canRecoverPrestart(state,current,meta);
      if (state?.stage==="restoring" || state?.schemaPending && !recoverablePrestart)
        throw Error("Finish the pending recovery before updating.");
      const cross=schemaVersion!==meta.schemaVersion;
      const priorBackup=recoverablePrestart ? pair(state) : pair(meta);
      let currentMeta=meta,highestReleaseSeq=high,schemaPending=recoverablePrestart,selected=current;
      let next:Meta={schemaVersion,releaseSeq,channel:q.channel,...priorBackup};
      const progress=(elapsedMs?:number)=>journal(app,{stage,version,current:selected,...currentMeta,channel:q.channel,
        ...pair(next),highestReleaseSeq,schemaPending,elapsedMs,targetSchemaVersion:schemaVersion,targetReleaseSeq:releaseSeq});
      await record(app,current,meta);
      const tmp = await mkdtemp(join(root,".stage-")),dest = join(root,version);
      let stage = "downloading";
      try {
        await progress();
        for (const f of files) {
          const path = join(tmp,f.path), sha = createHash("sha256");
          await mkdir(dirname(path),{recursive:true,mode:0o700});
          let size = 0;
          const body = await response(safeUrl(f.url),signal);
          async function* verified() {
            for await (const b of body) {
              if ((size+=b.length)>f.size) throw new Error("Invalid release size");
              sha.update(b);
              yield b;
            }
          }
          await pipeline(verified(),createWriteStream(path,{flags:"wx",mode:0o600}),{signal});
          if (size!==f.size || sha.digest("hex")!==f.sha256) throw new Error("Invalid release checksum");
        }
        // A previously tried version can be staged again. Never replace a
        // live or known-good tree with a different build under the same name.
        try { await rename(tmp,dest); }
        catch (error) {
          if (!["ENOTEMPTY","EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          if (!(await lstat(dest)).isDirectory()) throw Error("Invalid release directory");
          const known=await localJson(join(dest,"release-meta.json"));
          if (known && (known.schemaVersion!==schemaVersion || known.releaseSeq!==releaseSeq))
            throw Error("The staged release does not match the previously installed version.");
          const expected = new Map(files.map(file=>[file.path,file]));
          for await (const name of new Bun.Glob("**/*").scan({cwd:dest,dot:true,onlyFiles:false,followSymlinks:false})) {
            const path = join(dest,name),stat = await lstat(path);
            if (stat.isDirectory() || name==="release-meta.json" && stat.isFile()) continue;
            if (stat.isSymbolicLink() && await isFlatLink(dest,name)) continue;
            const file = expected.get(name);
            if (!stat.isFile() || !file || stat.size!==file.size) throw new Error("Invalid installed release");
            const digest = createHash("sha256");
            for await (const chunk of Bun.file(path).stream()) digest.update(chunk);
            if (digest.digest("hex")!==file.sha256) throw new Error("Invalid installed release checksum");
            expected.delete(name);
          }
          if (expected.size) throw new Error("Missing installed release files");
        }
        await prepareRelease(dest);
        stage="draining";
        await progress();
        await service(q,"stop",signal);
        if (recoverablePrestart) {
          const restoreId=state.preUpgradeBackupId;
          const sha=await verifyArchive(q.dataDir,restoreId,signal);
          if (state.backupSha256 && sha!==state.backupSha256) throw Error("The selected backup has changed.");
          stage="restoring";
          await progress();
          await runProgram([process.execPath,join(tree(app,current),"dist/rpe.js"),"restore",
            backupPath(q.dataDir,restoreId),"--data",q.dataDir],signal,"Restoring the pre-upgrade backup");
          schemaPending=false;
        }
        stage="backup";
        await progress();
        const id=Date.now()+"-"+crypto.randomUUID();
        await runProgram([process.execPath,join(tree(app,current),"dist/rpe.js"),"backup","--out",
          backupPath(q.dataDir,id),"--data",q.dataDir],signal,"The pre-upgrade backup");
        const backupSha256=await verifyArchive(q.dataDir,id,signal);
        next={schemaVersion,releaseSeq,channel:q.channel,preUpgradeBackupId:id,backupSha256,
          backupSchemaVersion:meta.schemaVersion,backupVersion:current};
        await record(app,version,next);
        schemaPending=cross;
        stage="unit-prestart";
        await progress(0);
        await prestart(q,join(dest,"dist/rpe.js"),signal,progress);
        await flip(app,"previous",current);
        stage="starting";
        await progress();
        await flip(app,"current",version);
        selected=version;
        currentMeta=next;
        highestReleaseSeq=Math.max(high,releaseSeq);
        schemaPending=false;
        await progress();
        try { await healthy(q,version,signal); }
        catch (error) {
          if (cross) throw error;
          stage="rolling_back";
          return await rollback({...q,targetVersion:current},signal);
        }
        const status={stage:"healthy",version,previous:current,channel:q.channel,...next,highestReleaseSeq};
        await journal(app,status);
        return status;
      } catch (error) {
        if (stage!=="rolling_back" && stage!=="restoring") {
          const failedAt=recoverablePrestart && (stage==="downloading" || stage==="draining") ? "unit-prestart" : stage;
          await journal(app,{stage:"failed",failedAt,version,current:selected,
            ...currentMeta,channel:q.channel,...pair(next),highestReleaseSeq,schemaPending});
        }
        throw error;
      } finally { await rm(tmp,{recursive:true,force:true}); }
    });
  },
});
export const readSystemdUnitSpecsOp = defineAsyncOp({
  ...terminal,name:"readSystemdUnitSpecs",inputSchema:obj({dataDir:str(),instance:opt(version),bunPath:opt(str())}),
  async fn(_,q) { return systemdUnits(q); },
});
export function systemdUnits(q:Control & {bunPath?:string;port?:number}) {
    const id = instance(q);
    const quote = (s:string)=>{
      if (/[\n\r\0]/.test(s)) throw new Error("Invalid unit path");
      return JSON.stringify(s.replaceAll("%","%%").replaceAll("$","$$"));
    };
    const prefix = quote(q.bunPath ?? process.execPath)+" "+quote(join(home(q),"current/dist/rpe.js"));
    const data = " --data "+quote(resolve(q.dataDir));
    const unit = (monitor:boolean)=>"[Unit]\nDescription="+(monitor ? "RPE monitor" : "RPE")+" "+id+
      "\nAfter=network.target\n[Service]\nType=simple\nEnvironment=RPE_MANAGED_UNIT=1\nTimeoutStartSec=3600\nTimeoutStopSec=infinity\nUMask=0077\n"+
      (monitor ? "" : "ExecStartPre="+prefix+" unit-prestart"+data+"\n")+
      "ExecStart="+prefix+" serve"+(monitor ? " --monitor" : "")+data+
      (monitor ? (q.port==null ? "" : " --port "+q.port) : " --host 127.0.0.1 --port 0")+
      "\nRestart=on-failure\n[Install]\nWantedBy=default.target\n";
    return {service:{name:"rpe-"+id+".service",content:unit(false)},
      monitor:{name:"rpe-monitor-"+id+".service",content:unit(true)}};
}

// A crash between link replacement and the health receipt is recoverable.
// Never replay a restore after an uncertain acknowledgement.
export const resumeUpdateOp=defineAsyncOp({
  ...windowed,name:"resumeUpdate",inputSchema:controlSchema(),
  async fn({signal},q) {
    const app=home(q);
    if (!await Bun.file(stateFile(app)).exists()) return {stage:"idle"};
    return await exclusive(q,async()=>{
      const state=await localJson(stateFile(app));
      if (state.stage==="restoring") throw Error("A restore was interrupted. Verify the backup before retrying.");
      if (state.stage==="rolling_back" && state.version) {
        const {meta,high}=await selection(app);
        const target=await installedMeta(app,state.version);
        if (target.schemaVersion!==meta.schemaVersion && (!state.restoredBackupId ||
          state.restoredBackupId!==meta.preUpgradeBackupId || meta.backupSchemaVersion!==target.schemaVersion))
          throw Error("Confirm the matching pre-upgrade backup.");
        await prepareRelease(tree(app,state.version));
        await flip(app,"current",state.version);
        await healthy(q,state.version,signal);
        const status={...state,...target,stage:"rolled_back",highestReleaseSeq:high};
        await journal(app,status);
        return status;
      }
      if (state.stage==="starting" && state.version===await release(app,"current")) {
        const {current,meta,high}=await selection(app);
        if (state.schemaPending) await journal(app,{...state,...meta,current,highestReleaseSeq:high,schemaPending:false});
        try { await healthy(q,current,signal); }
        catch (error) {
          const plan=await rollbackPlan(q);
          if (plan.cross) throw error;
          return await rollback(q,signal);
        }
        const status={stage:"healthy",version:current,...meta,previous:await release(app,"previous"),
          highestReleaseSeq:high,channel:await activeChannel(q.dataDir)};
        await journal(app,status);
        return status;
      }
      if (state.schemaPending) throw Error("The data upgrade was interrupted. Restore the pre-upgrade backup to continue.");
      if (["downloading","draining","backup","unit-prestart","starting"].includes(state.stage)) {
        const status={...state,stage:"interrupted"};
        await journal(app,status);
        return status;
      }
      return state;
    });
  },
});
