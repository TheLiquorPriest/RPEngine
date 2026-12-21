// CORE §13.3, API §§1.2, 11, UX §§9.11, 12. This page and its owner
// gate depend only on local files. The monitor supplies service operations.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { bool, compile, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { cleanMessage, diagnosticConfig, logTail, updateInfo } from "./diagnostics";
import { backupId, channelSchema, version } from "./releases";
import { localJson } from "./restart";

const actionSchema=obj({operation:oneOf(["restart","rollback","restore","safe","update"]),
  restoreBackupId:opt(backupId),targetVersion:opt(version),channel:opt(channelSchema),readOnly:opt(bool())});
const action=compile(actionSchema);
const signin=compile(obj({key:opt(str()),ownerKey:opt(str())}));
const cursor=compile(backupId);
const base="/_local/recovery";
const lifetime=3600;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const equal=(a:string,b:string)=>Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
export type EmergencyAction=Static<typeof actionSchema>;
interface Recovery {
  dataDir:string;
  status:()=>{ready:boolean;readOnly:boolean;updating:boolean;stage:string;failures:number;lastError?:string;version?:string};
  backups:(cursor?:string)=>Promise<{items:{id:string;createdAt:number;byteSize:number}[];nextCursor:string|null}>;
  run:(request:EmergencyAction)=>Promise<Response>;
}
async function ownerDigests(dir:string) {
  const primary=Bun.file(join(dir,"owner-key.txt"));
  const key=await primary.exists() ? (await primary.text()).trim() : "";
  const list=key ? [hash(key)] : [];
  const additional=await localJson(join(dir,"owner-keys.json"));
  if (additional?.version===1 && Array.isArray(additional.keys)) {
    for (const record of additional.keys) if (/^[a-f0-9]{64}$/.test(record?.sha256) &&
      record.id===record.sha256.slice(0,16)) list.push(record.sha256);
  }
  return list;
}
async function input(req:Request) {
  if (req.headers.get("content-type")?.split(";")[0]!=="application/json" || !req.body) return;
  const chunks:Uint8Array[]=[];
  let size=0;
  for await (const chunk of req.body) {
    if ((size+=chunk.byteLength)>65536) return;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { return undefined; }
}
const headers={"cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"};
const reject=(status:number,message:string)=>Response.json({error:{message}},{status,headers});
export function recoveryShell(options:Recovery) {
  const {dataDir}=options,secret=randomBytes(32);
  // Bind the cookie to this process, its expiry and a still-authorized key.
  // No key or key hash is included in the cookie.
  const sign=(prefix:string,digest:string)=>createHmac("sha256",secret).update(prefix+"."+digest).digest("base64url");
  return async function handle(req:Request,url:URL) {
    const path=url.pathname;
    if (req.method==="GET" && (path===base || path==="/recovery" || !path.startsWith(base+"/"))) {
      const nonce=randomBytes(24).toString("base64");
      return new Response(page(nonce),{headers:{...headers,"content-type":"text/html; charset=utf-8",
        "content-security-policy":"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+
          "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
    }
    if (req.headers.has("origin") && req.headers.get("origin")!==url.origin || req.headers.get("sec-fetch-site")==="cross-site")
      return reject(403,"Open recovery on this server.");
    const digests=await ownerDigests(dataDir);
    const cookie=(token:string,age:number)=>"rpe_recovery="+token+"; Path="+base+"; HttpOnly; SameSite=Lax; Max-Age="+age+
      (url.protocol==="https:" ? "; Secure" : "");
    const unauthorized=()=>reject(401,"Sign in with an owner key.");
    if (path===base+"/signin" && req.method==="POST") {
      const body=signin.validate(await input(req));
      if (!body.ok) return unauthorized();
      const key=body.value.ownerKey ?? body.value.key;
      if (!key) return unauthorized();
      const digest=hash(key);
      if (!digests.some(candidate=>equal(candidate,digest))) return unauthorized();
      const prefix=(Date.now()+lifetime*1000)+"."+randomBytes(24).toString("base64url");
      return Response.json({authenticated:true},{headers:{...headers,"set-cookie":cookie(prefix+"."+sign(prefix,digest),lifetime)}});
    }
    const token=req.headers.get("cookie")?.match(/(?:^|;\s*)rpe_recovery=([^;]+)/)?.[1];
    const [expires,nonce,signature]=token?.split(".") ?? [];
    if (!signature || !(Number(expires)>Date.now()) || !digests.some(d=>equal(signature,sign(expires+"."+nonce,d))))
      return unauthorized();
    if (req.method==="POST" && path===base+"/signout")
      return Response.json({authenticated:false},{headers:{...headers,"set-cookie":cookie("",0)}});
    const invalid=()=>reject(422,"Check the recovery options and try again.");
    if (req.method==="POST" && path===base+"/action") {
      const parsed=action.validate(await input(req));
      if (!parsed.ok) return invalid();
      const q=parsed.value;
      if (q.operation==="safe" ? q.readOnly===undefined : q.readOnly!==undefined) return invalid();
      if (q.operation==="update" ? !q.channel : q.channel) return invalid();
      if (q.targetVersion && q.operation!=="rollback" || q.operation==="restore" && !q.restoreBackupId ||
        q.restoreBackupId && !["rollback","restore"].includes(q.operation)) return invalid();
      return options.run(q);
    }
    if (req.method==="GET" && path===base+"/backups") {
      const after=url.searchParams.get("cursor") ?? undefined;
      if (after && !cursor.check(after)) return invalid();
      return Response.json(await options.backups(after),{headers});
    }
    const bundle=path===base+"/bundle";
    if (req.method==="GET" && (bundle || path===base+"/status")) {
      const status=options.status();
      const [update,logs]=await Promise.all([
        updateInfo(dataDir).catch(()=>({stage:"unreadable"})),
        logTail(dataDir,req.signal,bundle ? 200 : 12).catch(()=>[{message:"Could not read the server log."}]),
      ]);
      const config=bundle ? await diagnosticConfig(dataDir).catch(()=>({error:"Check the configuration file."})) : undefined;
      return Response.json({...status,lastError:cleanMessage(status.lastError) ?? null,update,logs,config},
        {headers:{...headers,...bundle && {"content-disposition":'attachment; filename="rpe-recovery.json"'}}});
    }
    return reject(404,"This recovery action is unavailable.");
  };
}

// UX §§2.1, 9.11. Both color schemes use the Studio parchment palette.
function page(nonce:string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Emergency recovery · RPE</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--paper:light-dark(#F7F3EA,#181512);--panel:light-dark(#FAF7F0,#2C2621);
--ink:light-dark(#1E1A16,#F0E9DC);--muted:light-dark(#595046,#B8AC9D);--line:light-dark(#877A6B,#8C7F70);
--accent:light-dark(#7C3A1D,#E08E63);--on:light-dark(#FFFFFF,#181512);--alert:light-dark(#9B2226,#F07167)}
*{box-sizing:border-box} [hidden]{display:none!important}
body{margin:0;background:var(--paper);color:var(--ink);font:1rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
main{width:min(100%,58rem);margin:auto;padding:clamp(20px,5vw,48px) max(16px,env(safe-area-inset-left)) max(32px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-right))}
header,.row{display:flex;align-items:center;flex-wrap:wrap;gap:12px}header{justify-content:space-between}
header{border-bottom:1px solid var(--line);padding-bottom:16px;color:var(--accent)}
h1,h2{font-family:Georgia,serif;line-height:1.16;margin:0;font-weight:normal}h1{font-size:clamp(2rem,5vw,3rem);margin:28px 0 16px}
h2{font-size:1.5rem}p{color:var(--muted);margin:8px 0 16px}
section,form,details{border:1px solid color-mix(in oklch,var(--line) 60%,var(--paper));border-radius:12px;background:var(--panel);padding:20px;min-width:0}
form{max-width:32rem;margin:24px auto}label,summary{font-weight:600}summary{cursor:pointer;min-height:44px;padding:8px 0}
input,select,button,a{font:inherit;min-height:44px;border:1px solid var(--line);border-radius:8px;padding:8px 12px;max-width:100%;background:var(--paper);color:var(--ink)}
input,select{display:block;width:100%;margin:8px 0 16px}
button,a{font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-align:center;text-decoration:none;color:var(--accent)}
button:hover,a:hover{border-color:var(--accent);text-decoration:underline}button:disabled{cursor:not-allowed;color:var(--muted);background:var(--paper);border-color:var(--line)}
.primary{background:var(--accent);color:var(--on);border-color:var(--accent)}
:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:16px;margin:20px 0}
#state{padding-left:16px;border-left:4px solid var(--accent)}#state strong{font-size:1.125rem}
#warning,#error{color:var(--alert)}#notice:empty,#error:empty,#warning:empty{display:none}
pre{font:0.875rem/1.5 ui-monospace,monospace;white-space:pre-wrap;max-height:24rem;overflow:auto;overflow-wrap:anywhere}
@media(max-width:480px){section,form,details{padding:16px}.grid{gap:12px}section button,section a{width:100%}}
</style></head>
<body><main><header><strong>RPE &nbsp; / &nbsp; Studio</strong><button id="out" hidden>Sign out</button></header>
<h1>Emergency recovery</h1>
<p id="error" role="alert"></p><p id="notice" role="status">Connecting to the monitor…</p>
<form id="login" hidden><h2>Owner sign-in</h2>
<p>Use the owner key from <code>rpe key</code> on this server to check startup, view logs and recover Studio.</p>
<label for="key">Owner key</label><input id="key" type="password" autocomplete="current-password" required>
<button class="primary">Sign in</button></form>
<div id="desk" hidden>
<div id="state" role="status"><strong id="stage"></strong><p id="progress"></p></div>
<p id="warning"></p>
<div class="row"><a id="studio" href="/ui/">Open Studio</a><button id="refresh">Refresh</button></div>
<div class="grid">
<section><h2>Start Studio</h2><p>Retry startup after a failure or restart the running service. Open connections will close.</p>
<div class="row"><button class="primary" id="retry">Retry startup</button><button id="safe">Switch to safe read-only mode</button></div>
<p id="mode">Safe mode keeps your data closed while you review diagnostics.</p></section>
<section><h2>Crash report</h2><p>Download the release, startup status, configuration summary and last 200 log entries. Private details are removed.</p>
<a href="/_local/recovery/bundle" download>Download sanitized crash bundle</a></section>
<section><h2>Restore a backup</h2><p>Restoring replaces current data. Choose the copy saved before the upgrade to return to that release.</p>
<label for="copies">Local backup</label><select id="copies"></select>
<div class="row"><button id="more" hidden>More backups</button><button id="restore" disabled>Restore backup</button></div><p id="backupError" role="alert"></p></section>
<section><h2>Installed release</h2><p id="release"></p>
<label for="channel">Update channel</label><select id="channel"><option value="alpha">Alpha</option><option value="beta">Beta</option>
<option value="rc">RC</option><option value="stable">Stable</option></select>
<div class="row"><button id="update">Update now</button><button id="rollback">Roll back</button></div></section>
</div>
<details><summary>Technical details and recent logs</summary><pre tabindex="0" id="logs"></pre></details>
</div></main>
<script nonce="${nonce}">
const el=id=>document.getElementById(id);
const text=(id,value)=>{if(el(id).textContent!==value)el(id).textContent=value};
let state,after,timer,loading=false,sending=false;
const date=n=>new Date(n).toLocaleString('en-US',{month:'2-digit',day:'2-digit',year:'numeric',hour:'numeric',minute:'2-digit'});
const phases={idle:'Waiting to start',starting:'Starting Studio',healthy:'Studio is ready',downloading:'Downloading the release',
draining:'Closing active connections',backup:'Saving a pre-upgrade backup','unit-prestart':'Legacy Compiler · Preparing your data',
restoring:'Restoring your backup',rolling_back:'Returning to the earlier release',rolled_back:'Earlier release restored',failed:'Update stopped',
faulted:'Startup stopped',interrupted:'Update interrupted',safe:'Safe read-only mode',unreadable:'Could not read the update history',
restart:'Restarting Studio',update:'Checking for updates',rollback:'Checking the earlier release',restore:'Checking the backup'};
function signedIn(ok){el('login').hidden=ok;el('desk').hidden=el('out').hidden=!ok;
if(!ok){clearTimeout(timer);state=undefined;el('copies').replaceChildren();text('logs','');text('notice','')}}
async function request(path,body){
 const r=await fetch('/_local/recovery/'+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});
 const data=await r.json();
 if(r.status===401){signedIn(false);if(path==='status')return}
 if(!r.ok)throw Error(data.error?.message||'Could not complete this action.');
 return data;
}
const problem=e=>text('error',e instanceof TypeError?'Connection lost. Check the server and refresh.':e.message);
function controls(){
 const busy=sending||state.updating;
 for(const id of ['retry','update','rollback','restore','safe'])el(id).disabled=busy||(state.readOnly&&id!=='safe')||(id==='restore'&&!el('copies').value);
 const paired=el('copies').value&&el('copies').value===state.update.preUpgradeBackupId;
 text('restore',paired?'Restore pre-upgrade backup and roll back':'Restore backup');
}
async function backups(more=false){
 try{
 const result=await request('backups'+(more?'?cursor='+encodeURIComponent(after):''));
 if(!state)return;
 const select=el('copies');
 if(!more)select.replaceChildren();
 for(const item of result.items){
 const paired=item.id===state.update.preUpgradeBackupId;
 select.add(new Option((paired?'Pre-upgrade · ':'')+date(item.createdAt)+' · '+Math.ceil(item.byteSize/1024)+' KB',item.id,false,paired));
 }
 if(!select.length)select.add(new Option('No local backups found',''));
 after=result.nextCursor;el('more').hidden=!after;controls();text('backupError','');
 }catch(e){text('backupError','Could not list backups. Refresh to try again.')}
}
async function refresh(force=false){
 if(loading||document.hidden&&state&&!force)return;
 loading=true;clearTimeout(timer);
 try{
 const next=await request('status');if(!next)return;
 const first=!state,changed=state?.update.preUpgradeBackupId!==next.update.preUpgradeBackupId;
 state=next;signedIn(true);if(first){text('notice','');if(state.update.channel)el('channel').value=state.update.channel}
 if(el('error').textContent.startsWith('Connection lost'))text('error','');
 if(!state.updating&&el('notice').textContent.startsWith('Request accepted'))text('notice','');
 const u=state.update;
 const failed=state.stage==='faulted'||state.stage==='failed'||state.stage==='starting'&&state.lastError;
 text('stage',state.ready?'✓ Studio is ready':state.readOnly?'● Safe read-only mode':
   failed?'● Startup failed — recovery active':'● Main engine stopped — recovery active');
 const phase=state.updating&&['idle','healthy','rolled_back'].includes(u.stage)?state.stage:u.stage;
 text('progress',(phases[phase]&&!['idle','healthy'].includes(phase)?phases[phase]+' · ':'')+(u.elapsedMs!==undefined?Math.round(u.elapsedMs/1000)+' seconds · ':'')+
 (u.updatedAt?'Last change '+date(u.updatedAt):'Live status'));
 text('warning',state.lastError||'');text('retry',state.ready?'Restart':'Retry startup');
 text('safe',state.readOnly?'Leave safe mode and restart':'Switch to safe read-only mode');
 el('studio').hidden=!state.ready;
 text('release','Current version · '+(u.current||state.version||u.version||'Unavailable'));
 text('logs',JSON.stringify(u,null,2)+'\\n\\n'+state.logs.map(line=>[typeof line.time==='number'?date(line.time):line.time,line.level,line.area,line.message].filter(Boolean).join(' · ')).join('\\n'));
 controls();if(first||force||changed)await backups();
 }catch(e){problem(e)}finally{loading=false;if(!document.hidden&&(state||el('login').hidden))timer=setTimeout(refresh,3000)}
}
async function act(body,question){
 if(sending||!confirm(question))return;
 sending=true;controls();text('error','');text('notice','Checking your request…');
 try{await request('action',body);text('notice','Request accepted. Follow progress above.');await refresh(true)}
 catch(e){text('notice','');problem(e)}finally{sending=false;if(state)controls()}
}
el('login').onsubmit=async e=>{e.preventDefault();try{await request('signin',{key:el('key').value});text('error','');await refresh()}catch(e){problem(e)}finally{el('key').value=''}};
el('out').onclick=async()=>{try{await request('signout',{});location.replace('/recovery')}catch(e){problem(e)}};
el('copies').onchange=controls;el('more').onclick=()=>backups(true);el('refresh').onclick=()=>refresh(true);
el('retry').onclick=()=>act({operation:'restart'},'Restart Studio and close active connections?');
el('safe').onclick=()=>act({operation:'safe',readOnly:!state.readOnly},state.readOnly?'Restart Studio with changes enabled?':'Close Studio and keep recovery open in read-only mode?');
el('update').onclick=()=>act({operation:'update',channel:el('channel').value},'Install the latest '+el('channel').value+' release and restart Studio?');
el('rollback').onclick=()=>act({operation:'rollback'},'Return to the previous working release and restart Studio?');
el('restore').onclick=()=>{
 const select=el('copies'),id=select.value,paired=id===state.update.preUpgradeBackupId;
 act({operation:paired?'rollback':'restore',restoreBackupId:id,targetVersion:paired?state.update.backupVersion:undefined},
 'Replace current data with '+select.selectedOptions[0].text+(paired?' and return to the earlier release':'')+'? Later changes will be lost.');
};
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(timer);else if(state||el('login').hidden)refresh()});
refresh();
</script></body></html>`;
}
