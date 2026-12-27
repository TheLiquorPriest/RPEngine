// CONTRACT §11.5, API §14.2. Only the official CLI handles account credentials.
// Bind the in-memory stdin continuation to its daemon, login, principal and profile revision.
import { chmod, lstat, mkdir, readlink, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { configFingerprint } from "rp-harness";
import { conflict, denied, invalid, key, missing, type Context } from "../server/wire";
import { acpConfig, connection } from "./connections";
import { consentRequired, hasConsent } from "./store";

async function directory(path:string) {
  await mkdir(path,{recursive:true,mode:0o700});
  const stat=await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) invalid("Choose a private profile directory.");
  await chmod(path,0o700);
}
async function link(path:string,target:string) {
  try { await symlink(target,path,"dir"); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code!=="EEXIST" || await readlink(path)!==target)
      invalid("This profile contains an unexpected directory link.");
  }
}
export async function ensureAcpIsolatedDirs(rootDir:string,connectionId:string) {
  if (!/^[\w@:-][\w@.:-]*$/.test(connectionId)) invalid();
  const root=join(rootDir,"acp"),base=join(root,connectionId),app=join(base,"app-data"),gemini=join(base,"gemini");
  for (const path of [root,base,app,gemini]) await directory(path);
  await link(join(base,".gemini"),"gemini");
  await link(join(gemini,"antigravity-cli"),"../app-data");
  const path=join(gemini,"settings.json");
  const settings={tools:{exclude:["run_shell_command","read_file","read_many_files","write_file","replace","list_directory","glob","search_file_content"]},
    security:{disableYoloMode:true},telemetry:{enabled:false}};
  try { await writeFile(path,JSON.stringify(settings),{mode:0o600,flag:"wx"}); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code!=="EEXIST" || !(await lstat(path)).isFile()) throw e;
  }
  return {base,app,gemini};
}
const clean=(text:string)=>text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,"");
function failure():never { return invalid("The connected app could not complete the request. Check its installation and sign-in status."); }
async function launch(c:Context,args:string[],observe?:(text:string)=>void) {
  const owner=c.owner ?? denied(),p=await connection(c);
  if (p.kind!=="antigravity_acp") invalid();
  const cfg=acpConfig(p);
  if (!await hasConsent(owner.dataDir,"acp-local-app",configFingerprint(cfg))) consentRequired();
  const {base,app}=await ensureAcpIsolatedDirs(owner.dataDir,p.id);
  c.signal.throwIfAborted();
  const abort=new AbortController();
  const lifetime=AbortSignal.any([abort.signal,AbortSignal.timeout(observe ? 600000 : 30000),
    ...owner.lifetimeSignal ? [owner.lifetimeSignal] : []]);
  // login and usage resolve the profile through HOME and reject ACP runtime flags.
  const child=spawn(cfg.command,args,{
    cwd:base,env:{HOME:base,TMPDIR:process.env.TMPDIR,PATH:process.env.PATH,LANG:process.env.LANG,NO_COLOR:"1",TERM:"dumb"},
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
  if (!await hasConsent(c.owner!.dataDir,"acp-local-app",configFingerprint(acpConfig(p)))) consentRequired();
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
  const text=out+"\n"+err;
  if (/\b(?:not (?:logged|signed) in|signed out|logged out|unauthenticated|not authenticated)\b/i.test(text))
    return {signedIn:false,isolatedProfilePath};
  const accountLabel=text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0];
  if (code!==0 || !accountLabel && !/\b(?:signed in|logged in|authenticated)\b/i.test(text)) failure();
  return {signedIn:true,accountLabel,isolatedProfilePath};
}
export async function readAcpQuotaUsage(c:Context) {
  const {out,code,isolatedProfilePath}=await collect(c,["usage","--json"]);
  if (code!==0) failure();
  let data;
  try { data=JSON.parse(out); } catch { return failure(); }
  const rows=Array.isArray(data) ? data : data?.windows ?? data?.quotas ?? data?.models ?? data?.usage;
  if (!Array.isArray(rows)) failure();
  const windows=rows.map(row=>{
    const label=row?.label ?? row?.displayName ?? row?.model ?? row?.name;
    const quota=row?.quotaInfo ?? row;
    const remainingPercent=quota?.remainingPercent ?? (typeof quota?.remainingFraction==="number" ?
      Math.round(quota.remainingFraction*100) : undefined);
    const resetsAt=quota?.resetsAt ?? quota?.resetTime;
    if (typeof label!=="string" || remainingPercent!=null && (!Number.isFinite(remainingPercent) || remainingPercent<0 || remainingPercent>100)
      || resetsAt!=null && typeof resetsAt!=="string") failure();
    const summary=typeof row.summary==="string" ? row.summary : [label,remainingPercent!=null && remainingPercent+"% remaining",
      resetsAt && "resets "+resetsAt].filter(Boolean).join(" · ");
    return {label,remainingPercent,resetsAt,summary};
  });
  return {windows,isolatedProfilePath};
}
