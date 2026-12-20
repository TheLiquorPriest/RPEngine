// CORE §13.3 and API §§11, 12.4. The independent monitor owns the release journal,
// preflight, symlink cutover, service restart and health-confirmed rollback.
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, lstat, mkdir, mkdtemp, readFile, readlink, rename, rm, statfs, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { arr, compile, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineAsyncOp, TrackedTimerRegistry } from "../../supervisor";

const terminal = {plane:"worker-terminal",moduleUrl:import.meta.url,timeoutMs:900_000,memoryBudgetMiB:128,maxInputBytes:65536} as const;
export const channelSchema = oneOf(["alpha","beta","release"]);
const version = str({pattern:"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$"});
const manifest = compile(obj({channel:channelSchema,version,files:arr(obj({
  path:str({minLength:1,maxLength:512}),size:int({minimum:1,maximum:Number.MAX_SAFE_INTEGER}),
  sha256:str({pattern:"^[0-9a-f]{64}$"}),url:str(),
}),{minItems:1})}));
const envelope = compile(obj({payload:str(),signature:str()}));
const control = {dataDir:str(),instance:opt(version),healthUrl:opt(str()),startupMs:opt(int({minimum:1}))};
const ask = obj({...control,channel:channelSchema,manifestUrl:opt(str()),expectedVersion:opt(version)});
type Ask = Static<typeof ask>;
type Control = Static<ReturnType<typeof controlSchema>>;
function controlSchema() { return obj(control); }
const digest = (s:string)=>createHash("sha256").update(s).digest("hex").slice(0,16);
export function socketDirectory(dir:string) {
  const data=resolve(dir);
  return Buffer.byteLength(join(data,"command.sock"))<=96 ? data : join(tmpdir(),"rpe-"+digest(data));
}
export async function activeChannel(dataDir:string):Promise<Static<typeof channelSchema>> {
  for (const name of ["config.json","app/update.json"]) {
    const file=Bun.file(join(dataDir,name));
    if (!await file.exists()) continue;
    const state=await file.json(),channel=state?.update?.channel ?? state?.updateChannel ?? state?.channel;
    if (channel!=null && compile(channelSchema).check(channel)) return channel;
  }
  return "alpha";
}
const instance = (q:Control)=>q.instance ?? digest(resolve(q.dataDir));
const home = (q:Control)=>resolve(q.dataDir,"app");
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
async function preflight(q:Ask,signal:AbortSignal) {
  const app = home(q);
  const url = safeUrl(q.manifestUrl ??
    "https://raw.githubusercontent.com/TheLiquorPriest/LumiRPEngine/"+({alpha:"alpha",beta:"dev",release:"main"})[q.channel]+"/manifest.json");
  const key = createPublicKey(await readFile(join(app,"update-public.pem")));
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
  const {files,version} = check.value, paths = new Set<string>();
  let needed = 0;
  for (const f of files) {
    if (paths.has(f.path) || f.path.split("/").some(s=>!/^[-a-zA-Z0-9_.@+]+$/.test(s) || s==="." || s===".."))
      throw new Error("Invalid release path");
    paths.add(f.path);
    f.url = safeUrl(f.url,url.href).href;
    needed += f.size;
  }
  if (!paths.has("dist/rpe.js") || !Number.isSafeInteger(needed)) throw new Error("Invalid release contents");
  const fs = await statfs(app), available = fs.bavail*fs.bsize;
  if (needed>available) throw new Error("Insufficient space for update");
  const current = await release(app,"current");
  return {files,summary:{channel:q.channel,version,needed,available,current,updateAvailable:current!==version}};
}
async function release(app:string,name:string) {
  try {
    const path = resolve(app,await readlink(join(app,name)));
    const id = path.split("/").at(-1)!;
    if (!compile(version).check(id) || join(app,"releases",id)!==path || !(await lstat(path)).isDirectory())
      throw new Error("Invalid release pointer");
    return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code==="ENOENT") return null;
    throw error;
  }
}
async function flip(app:string,name:string,id:string) {
  const tmp = join(app,".link-"+crypto.randomUUID());
  try {
    await symlink(join("releases",id),tmp);
    await rename(tmp,join(app,name));
  } finally { await rm(tmp,{force:true}); }
}
async function command(cmd:string[],signal:AbortSignal) {
  const child = Bun.spawn(cmd,{stdin:"ignore",stdout:"ignore",stderr:"ignore",signal});
  if (await child.exited!==0) throw new Error("Cannot complete "+cmd[1]+" validation or restart");
}
async function journal(app:string,state:object) {
  const temp = join(app,".update-"+crypto.randomUUID());
  await writeFile(temp,JSON.stringify({...state,updatedAt:Date.now()}),{flag:"wx",mode:0o600});
  await rename(temp,join(app,"update.json"));
}
async function healthy(q:Control,id:string,signal:AbortSignal) {
  if (!q.healthUrl) await command(["systemctl","--user","restart","rpe-"+instance(q)+".service"],signal);
  const deadline = Date.now()+(q.startupMs ?? 30000);
  using timers = new TrackedTimerRegistry();
  const timeout = new AbortController();
  timers.scheduleTimeout(()=>timeout.abort(),Math.max(1,deadline-Date.now()));
  const combined = AbortSignal.any([signal,timeout.signal]);
  while (!combined.aborted) {
    try {
      const r = await fetch(q.healthUrl ? safeUrl(q.healthUrl) : "http://localhost/api/v1/status",{
        ...!q.healthUrl && {unix:join(socketDirectory(q.dataDir),"command.sock")},signal:combined,redirect:"error",
      });
      const data = await r.json() as {ready?:boolean;version?:string};
      if (r.ok && data.ready && data.version===id) return;
    } catch { signal.throwIfAborted(); }
    if (Date.now()>=deadline) break;
    await new Promise<void>(done=>timers.scheduleTimeout(done,Math.min(250,deadline-Date.now())));
  }
  throw new Error("Release failed startup health check");
}
async function rollback(q:Control,signal:AbortSignal) {
  const app = home(q),previous = await release(app,"previous");
  if (!previous) throw new Error("Missing known good release");
  await flip(app,"current",previous);
  const channel=await activeChannel(q.dataDir);
  await journal(app,{stage:"rolling_back",version:previous,channel});
  await healthy(q,previous,signal);
  const status = {stage:"rolled_back",version:previous,channel};
  await journal(app,status);
  return status;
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
  async fn({signal},q) { return (await preflight(q,signal)).summary; },
});
export const rollbackUpdateOp = defineAsyncOp({
  ...terminal,name:"rollbackUpdate",inputSchema:controlSchema(),
  async fn({signal},q) { return await exclusive(q,()=>rollback(q,signal)); },
});
export const stageAndApplyUpdateOp = defineAsyncOp({
  ...terminal,name:"stageAndApplyUpdate",inputSchema:ask,
  async fn({signal},q) {
    return await exclusive(q,async()=>{
      const app = home(q), root = join(app,"releases");
      const {files,summary} = await preflight(q,signal);
      const {current,version} = summary;
      if (!current || !summary.updateAvailable) throw new Error("Missing current release or already installed");
      const tmp = await mkdtemp(join(root,".stage-")),dest = join(root,version);
      let stage = "downloading";
      try {
        await journal(app,{stage,version,current,channel:q.channel});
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
        stage = "unit-prestart";
        await journal(app,{stage,version,current,channel:q.channel});
        await command([process.execPath,join(tmp,"dist/rpe.js"),"unit-prestart","--data",q.dataDir],signal);
        // A previously tried version can be staged again. Never replace a
        // live or known-good tree with a different build under the same name.
        try { await rename(tmp,dest); }
        catch (error) {
          if (!["ENOTEMPTY","EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          const expected = new Map(files.map(file=>[file.path,file]));
          for await (const name of new Bun.Glob("**/*").scan({cwd:dest,dot:true,onlyFiles:false,followSymlinks:false})) {
            const path = join(dest,name),stat = await lstat(path);
            if (stat.isDirectory()) continue;
            const file = expected.get(name);
            if (!stat.isFile() || !file || stat.size!==file.size) throw new Error("Invalid installed release");
            const digest = createHash("sha256");
            for await (const chunk of Bun.file(path).stream()) digest.update(chunk);
            if (digest.digest("hex")!==file.sha256) throw new Error("Invalid installed release checksum");
            expected.delete(name);
          }
          if (expected.size) throw new Error("Missing installed release files");
        }
        await flip(app,"previous",current);
        stage = "starting";
        await journal(app,{stage,version,current,channel:q.channel});
        await flip(app,"current",version);
        try {
          await healthy(q,version,signal);
          await journal(app,{stage:"healthy",version,current,channel:q.channel});
        } catch {
          stage = "rolling_back";
          return await rollback(q,new AbortController().signal);
        }
        return {stage:"healthy",version,previous:current};
      } catch (error) {
        await journal(app,{stage:"failed",failedAt:stage,version,channel:q.channel,current:await release(app,"current")});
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
      "\nAfter=network.target\n[Service]\nType=simple\nEnvironment=RPE_MANAGED_UNIT=1\nTimeoutStopSec=infinity\nUMask=0077\n"+
      (monitor ? "" : "ExecStartPre="+prefix+" unit-prestart"+data+"\n")+
      "ExecStart="+prefix+" serve"+(monitor ? " --monitor" : "")+data+(q.port==null ? "" : " --port "+q.port)+
      "\nRestart=on-failure\n[Install]\nWantedBy=default.target\n";
    return {service:{name:"rpe-"+id+".service",content:unit(false)},
      monitor:{name:"rpe-monitor-"+id+".service",content:unit(true)}};
}
export async function readRuntimeLogs(signal:AbortSignal,{dataDir,cursor,limit=50,...filters}:{
    dataDir:string;cursor?:string;limit?:number;level?:string;area?:string;worldId?:string;jobId?:string;turnSeq?:number}) {
    if (cursor && !/^\d+$/.test(cursor)) throw new Error("Invalid log cursor");
    const file = join(dataDir,"runtime.jsonl");
    const items:Record<string,unknown>[] = [];
    if (!(await Bun.file(file).exists())) return {items,nextCursor:null};
    const end = Math.min(Number(cursor ?? Infinity),Bun.file(file).size);
    const start = Math.max(0,end-256*1024);
    const lines:Buffer[] = [];
    if (end>0) for await (const b of createReadStream(file,{start,end:end-1,signal})) lines.push(b);
    const data = Buffer.concat(lines);
    let at = data.length,bytes = 0;
    while (at>0) {
      const nl = at<2 ? -1 : data.lastIndexOf(10,at-2);
      if (nl===-1 && start>0) break;
      const line = data.subarray(nl+1,at);
      at = nl+1;
      try {
        const row = JSON.parse(line.toString());
        if (Object.entries(filters).every(([key,v])=>row[key]===v)) {
          if (bytes+line.length>240*1024) { at+=line.length;break; }
          items.push(row);
          bytes+=line.length;
          if (items.length>=limit) break;
        }
      } catch { /* A crash can leave an incomplete final record. */ }
    }
    if (at===data.length && end>0) throw new Error("Invalid log record size");
    return {items,nextCursor:at+start ? String(at+start) : null};
}

// After a monitor crash a symlink can have moved before the success journal
// was flushed. Recheck that exact candidate or finish the recorded rollback.
export const resumeUpdateOp = defineAsyncOp({
  ...terminal,name:"resumeUpdate",inputSchema:controlSchema(),
  async fn({signal},q) {
    const app = home(q),file = Bun.file(join(app,"update.json"));
    if (!await file.exists()) return {stage:"idle"};
    return await exclusive(q,async()=>{
      const state = await file.json() as {stage:string;version?:string;current?:string;failedAt?:string};
      const current = await release(app,"current");
      if (state.stage==="rolling_back" || state.failedAt==="rolling_back") return await rollback(q,signal);
      if (state.stage==="starting" && state.version && state.version===current) {
        try {
          await healthy(q,current,signal);
          const status = {stage:"healthy",version:current,previous:state.current,channel:await activeChannel(q.dataDir)};
          await journal(app,status);
          return status;
        } catch { return await rollback(q,new AbortController().signal); }
      }
      if (["downloading","unit-prestart","starting"].includes(state.stage)) {
        const status = {stage:"interrupted",version:state.version,current,channel:await activeChannel(q.dataDir)};
        await journal(app,status);
        return status;
      }
      return state;
    });
  },
});
