// CONTRACT §11.5, API §14.2. Only the official CLI handles account credentials.
// Bind the in-memory stdin continuation to its daemon, login, principal and profile revision.
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { configFingerprint } from "rp-harness";
import { conflict, denied, invalid, key, missing, type Context } from "../server/wire";
import { acpConfig, acpProfileDirs, connection } from "./connections";
import { consentRequired, hasConsent } from "./store";

async function directory(path:string) {
  await mkdir(path,{recursive:true,mode:0o700});
  const stat=await lstat(path);
  if (!stat.isDirectory() || process.getuid && stat.uid!==process.getuid()) invalid("Choose a private profile directory.");
  await chmod(path,0o700);
}
async function link(path:string,target:string) {
  try { await symlink(target,path,"dir"); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code!=="EEXIST" || await readlink(path)!==target)
      invalid("This profile contains an unexpected directory link.");
  }
}
const blockedTools=["run_shell_command","read_file","read_many_files","write_file","replace","list_directory","glob","search_file_content"];
function fields(value:unknown):Record<string,unknown> {
  if (!value || typeof value!=="object" || Array.isArray(value)) invalid("Check the connected app profile settings.");
  return value as Record<string,unknown>;
}
function blocked(prior:unknown=[]) {
  if (!Array.isArray(prior) || prior.some(v=>typeof v!=="string")) invalid("Check the connected app tool restrictions.");
  return [...new Set([...prior,...blockedTools])];
}
// Upgrade profiles created before the deny list was enforced. Never follow
// a settings link or replace unrelated preferences saved by the CLI.
async function restrictTools(dir:string) {
  const path=join(dir,"settings.json");
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch((e:NodeJS.ErrnoException)=>{
    if (e.code!=="ENOENT") throw e;
  });
  let prior:Record<string,unknown>={};
  if (file) {
    try {
      const stat=await file.stat();
      if (!stat.isFile() || stat.nlink!==1) invalid("Choose a private settings file.");
      if ((stat.mode & 0o777)!==0o600) await file.chmod(0o600);
      const raw=await file.readFile("utf8");
      try { prior=fields(JSON.parse(raw)); } catch { invalid("Check the connected app profile settings."); }
    } finally { await file.close(); }
  }
  const tools=fields(prior.tools ?? {}),permissions=fields(prior.permissions ?? {});
  const settings={...prior,tools:{...tools,exclude:blocked(tools.exclude)},permissions:{...permissions,deny:blocked(permissions.deny)},
    security:{...fields(prior.security ?? {}),disableYoloMode:true},telemetry:{...fields(prior.telemetry ?? {}),enabled:false}};
  if (Bun.deepEquals(prior,settings)) return;
  const temp=path+"."+key();
  try {
    await writeFile(temp,JSON.stringify(settings),{mode:0o600,flag:"wx"});
    await rename(temp,path);
  } finally { await rm(temp,{force:true}); }
}
export async function ensureAcpIsolatedDirs(rootDir:string,connectionId:string) {
  const {root,base,app,gemini}=acpProfileDirs(rootDir,connectionId);
  for (const path of [root,base,app,gemini]) await directory(path);
  await link(join(base,".gemini"),"gemini");
  await link(join(gemini,"antigravity-cli"),"../app-data");
  await Promise.all([restrictTools(gemini),restrictTools(app)]);
  return {base,app,gemini};
}
const clean=(text:string)=>text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,"");
function failure():never { return invalid("The connected app could not complete the request. Check its installation and sign-in status."); }
async function launch(c:Context,args:string[],observe?:(text:string)=>void) {
  const dataDir=c.owner?.dataDir ?? (c as Context & {dataDir?:string}).dataDir ?? denied(),p=await connection(c);
  if (p.kind!=="antigravity_acp") invalid();
  const cfg=acpConfig(p,dataDir);
  if (!await hasConsent(dataDir,"acp-local-app",configFingerprint(cfg))) consentRequired();
  const {base,app}=await ensureAcpIsolatedDirs(dataDir,p.id);
  c.signal.throwIfAborted();
  const abort=new AbortController();
  const lifetime=AbortSignal.any([abort.signal,AbortSignal.timeout(observe ? 600000 : 30000),
    ...c.owner?.lifetimeSignal ? [c.owner.lifetimeSignal] : []]);
  // login and usage resolve the profile through HOME and reject ACP runtime flags.
  const child=spawn(cfg.command,args,{
    cwd:base,env:{...cfg.env,NO_COLOR:"1",TERM:"dumb"},
    shell:false,stdio:"pipe",signal:lifetime,killSignal:"SIGKILL"});
  const stop=()=>abort.abort();
  c.signal.addEventListener("abort",stop,{once:true});
  const detach=()=>c.signal.removeEventListener("abort",stop);
  const done=new Promise<{code:number|null;out:string;err:string}>((resolve,reject)=>{
    let out="",err="";
    function failed() { stop();reject(new Error("Connected app unavailable.")); }
    child.once("error",failed);
    child.stdin.on("error",failed);
    for (const stream of [child.stdout,child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("error",failed);
      stream.on("data",(part:string)=>{
        if (out.length+err.length+part.length>262144) return failed();
        if (stream===child.stdout) out+=part;
        else err+=part;
        observe?.(clean(stream===child.stdout ? out : err));
      });
    }
    child.once("close",code=>resolve({code,out:clean(out),err:clean(err)}));
  }).finally(detach);
  if (!observe) child.stdin.end();
  return {child,done,detach,stop,revision:p.revision,isolatedProfilePath:app};
}
type Login={id:string;revision:string;owner?:string;child:ChildProcessWithoutNullStreams;
  done:Awaited<ReturnType<typeof launch>>["done"];stop:()=>void;isolatedProfilePath:string;submitted?:boolean};
const pending=new WeakMap<object,Map<string,Login>>();
export function cancelAcpLogin(daemon:object,id?:string) {
  const flows=pending.get(daemon);
  if (flows) for (const [name,flow] of flows) if (!id || id===name) {
    flows.delete(name);
    flow.stop();
  }
}
export async function startAcpHeadlessLogin(c:Context) {
  const {daemon}=c.owner!,name=c.params.id;
  const url=Promise.withResolvers<string>();
  const job=await launch(c,["login","--no-browser"],text=>{
    const match=text.match(/https:\/\/[^\s<>"']+(?=[\s<>"'])/g);
    for (const value of match ?? []) {
      if (!URL.canParse(value)) continue;
      const u=new URL(value);
      if (!u.username && !u.password && !u.searchParams.has("code") && (u.searchParams.has("client_id") ||
        /oauth|auth|signin|login|device/i.test(u.pathname))) url.resolve(u.href);
    }
  });
  const flows=pending.get(daemon) ?? new Map<string,Login>();
  pending.set(daemon,flows);
  const loginId=key(),flow={...job,owner:c.viewer.sessionId,id:loginId};
  cancelAcpLogin(daemon,name);
  flows.set(name,flow);
  const expire=()=>{
    if (flows.get(name)===flow) flows.delete(name);
    url.reject(new Error("Sign-in ended."));
  };
  void job.done.then(expire,expire);
  try {
    const authUrl=await url.promise;
    if (flows.get(name)!==flow || (await connection(c)).revision!==job.revision) conflict();
    job.detach();
    return {loginId,authUrl,isolatedProfilePath:job.isolatedProfilePath};
  } catch { job.stop();return failure(); }
}
export async function completeAcpHeadlessLogin(c:Context,q:{loginId:string;code:string}) {
  const flow=pending.get(c.owner!.daemon)?.get(c.params.id);
  if (!flow || flow.owner!==c.viewer.sessionId || flow.id!==q.loginId) missing();
  const p=await connection(c);
  const {dataDir}=c.owner!;
  if (!await hasConsent(dataDir,"acp-local-app",configFingerprint(acpConfig(p,dataDir)))) consentRequired();
  if (flow.submitted || p.revision!==flow.revision || flow.child.exitCode!=null) conflict();
  if (!q.code.trim() || /[\r\n\x00]/.test(q.code)) invalid();
  c.signal.throwIfAborted();
  flow.submitted=true;
  c.signal.addEventListener("abort",flow.stop,{once:true});
  try {
    flow.child.stdin.end(q.code+"\n");
    if ((await flow.done).code!==0) failure();
  } catch { return failure(); }
  finally { c.signal.removeEventListener("abort",flow.stop); }
  if ((await connection(c)).revision!==flow.revision) conflict();
  return readAcpAuthStatus(c);
}
async function collect(c:Context,args:string[]) {
  const task=await launch(c,args);
  const answer=await task.done.catch(failure);
  if ((await connection(c)).revision!==task.revision) conflict();
  return {...answer,isolatedProfilePath:task.isolatedProfilePath};
}
export async function readAcpAuthStatus(c:Context) {
  const {out,err,code,isolatedProfilePath}=await collect(c,["login","--status"]);
  if (code===1) return {signedIn:false,isolatedProfilePath};
  const text=out+"\n"+err;
  if (code!==0 || /\b(?:not (?:logged|signed) in|signed out|logged out|unauthenticated|not authenticated|authentication failed|login failed)\b|^\s*(?:error|fatal)\b/im.test(text)) failure();
  const accountLabel=text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0];
  return {signedIn:true,accountLabel,isolatedProfilePath};
}
export async function readAcpQuotaUsage(c:Context) {
  const {out,code,isolatedProfilePath}=await collect(c,["usage","--json"]);
  if (code!==0) failure();
  let data;
  try { data=JSON.parse(out); } catch { return failure(); }
  const groups=data?.command?.data?.groups ?? data?.data?.groups ?? data?.groups;
  const rows=groups ?? (Array.isArray(data) ? data : data?.windows ?? data?.quotas ?? data?.models ?? data?.usage);
  if (!Array.isArray(rows)) failure();
  const windows=rows.flatMap(group=>{
    if (group?.buckets!=null && !Array.isArray(group.buckets)) failure();
    const buckets=group?.buckets?.length ? group.buckets : [group];
    return buckets.map((row:typeof group)=>{
      const name=row?.label ?? row?.displayName ?? row?.model ?? row?.name ?? group?.name ?? group?.label;
      const label=[...new Set([name,row?.window].filter(v=>typeof v==="string" && v.trim()))].join(" · ");
      const quota=row?.quotaInfo ?? row;
      const fraction=quota?.remaining_fraction ?? quota?.remainingFraction;
      if (fraction!=null && (!Number.isFinite(fraction) || fraction<0 || fraction>1)) failure();
      const remainingPercent=quota?.remainingPercent ?? (fraction==null ? undefined : Math.round(fraction*10000)/100);
      const resetsAt=quota?.reset_time ?? quota?.resetsAt ?? quota?.resetTime;
      if (!label || remainingPercent!=null && (!Number.isFinite(remainingPercent) || remainingPercent<0 || remainingPercent>100)
        || resetsAt!=null && typeof resetsAt!=="string") failure();
      const description=row?.description ?? row?.summary;
      const summary=typeof description==="string" && description.trim() ? description :
        [label,remainingPercent!=null && remainingPercent+"% remaining",resetsAt && "resets "+resetsAt].filter(Boolean).join(" · ");
      return {label,remainingPercent,resetsAt,summary};
    });
  });
  if (!windows.length) failure();
  return {windows,isolatedProfilePath};
}
