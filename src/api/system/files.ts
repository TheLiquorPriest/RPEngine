// CORE §§1.3, 11.1 and API §11. One searchable shipped index per installation,
// sparse overrides, a frozen shipped preimage and a line-based three-way merge.
import { join } from "node:path";
import { lstat, readFile, realpath } from "node:fs/promises";
import { arr, bool, compile, int, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import type { Sql, TransactionSql } from "postgres";
import { BoundedLru, defineAsyncOp } from "../../supervisor";
import { branch, lineage, readCut, type Cut, type Database } from "../../kernel/cow/read";
import { advance, lockBranch } from "../../kernel/cow/write";
import { branchKey, conflict, id, invalid, missing, page, slice, type Context, type Route } from "../server/wire";
import { opsRoute } from "./schema";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";

export const layers = ["shipped","user_global","world","branch"] as const;
const layer = oneOf(layers);
const scope = {worldId:opt(id),branchId:opt(id)};
const file = str({minLength:1,maxLength:512,pattern:"^(?!/)(?!.*(?:^|/)\\.{1,2}(?:/|$))(?!.*//)[^\\\\\\x00-\\x1f]+$"});
const path = { ...scope,path:file,layer:opt(layer) };
const list = obj({...scope,layer:opt(layer),q:opt(str()),cursor:page.cursor,limit:page.limit});
const read = obj({...path,offset:opt(union([int({minimum:0}),str({pattern:"^[0-9]+$"})])),full:opt(union([bool(),oneOf(["true","false"])]))});
const write = obj({...path,layer,content:str(),off:opt(bool()),expectedRevision:opt(id)});
const merge = obj({...path,layer,action:oneOf(["auto_merge","take_shipped","keep_mine","apply_merged"]),
  content:opt(str()),expectedRevision:opt(id)});
type FileAsk = Static<typeof read>;
type Layer = typeof layers[number];
type Change = {start:number;end:number;lines:string[]};
const lines = (text:string)=>text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
// Hirschberg splits the LCS with linear scratch space. Equal heads/tails also
// keep the common case of a small edit to a long file cheap.
function edits(base:string[],next:string[]) {
  const hunks:Change[] = [];
  function lengths(a:string[],b:string[]) {
    const row = new Uint32Array(b.length+1);
    for (const line of a) {
      let prev = 0;
      for (let j=0;j<b.length;j++) {
        const old = row[j+1];
        row[j+1] = line===b[j] ? prev+1 : Math.max(old,row[j]);
        prev = old;
      }
    }
    return row;
  }
  function visit(i:number,n:number,j:number,m:number) {
    while (i<n && j<m && base[i]===next[j]) {i++;j++;}
    while (i<n && j<m && base[n-1]===next[m-1]) {n--;m--;}
    if (i===n && j===m) return;
    if (i===n || j===m || (n-i)*(m-j)>20_000_000) {
      hunks.push({start:i,end:n,lines:next.slice(j,m)});
      return;
    }
    if (n-i===1) {
      const k = next.indexOf(base[i],j);
      if (k<0 || k>=m) hunks.push({start:i,end:n,lines:next.slice(j,m)});
      else {visit(i,i,j,k);visit(n,n,k+1,m);}
      return;
    }
    const mid = (i+n)>>>1;
    const left = lengths(base.slice(i,mid),next.slice(j,m));
    const right = lengths(base.slice(mid,n).reverse(),next.slice(j,m).reverse());
    let split = j;
    for (let k=j+1;k<=m;k++) if (left[k-j]+right[m-k]>left[split-j]+right[m-split]) split=k;
    visit(i,mid,j,split);
    visit(mid,n,split,m);
  }
  visit(0,base.length,0,next.length);
  const compact:Change[] = [];
  for (const h of hunks) {
    const prev = compact.at(-1);
    if (prev && prev.end===h.start) { prev.end=h.end; prev.lines=prev.lines.concat(h.lines); }
    else compact.push(h);
  }
  return compact;
}
export function mergeFile(previous:string,mine:string,shipped:string) {
  const source = lines(previous);
  const changes = [...edits(source,lines(mine)),...edits(source,lines(shipped))].sort((a,b)=>a.start-b.start || a.end-b.end);
  let pos = 0,prior:Change|undefined;
  const output:string[] = [];
  for (const h of changes) {
    if (prior && prior.start===h.start && prior.end===h.end && prior.lines.join("")===h.lines.join("")) continue;
    if (h.start<pos || prior && prior.start===h.start && prior.end===h.end) return {conflict:true,line:h.start+1};
    output.push(source.slice(pos,h.start).join(""),h.lines.join(""));
    pos=h.end;
    prior=h;
  }
  return {conflict:false,content:output.join("")+source.slice(pos).join("")};
}

// The shipped root is immutable for this installation. Search its bounded
// catalog without inserting shipped copies in any user table.
type Shipped = { path:string; revision:string; bytes:number; sha:string; search:string };
const digest = (content:string)=>new Bun.CryptoHasher("sha256").update(content).digest("hex");
const indexed = new BoundedLru<string,Shipped[]>({maxBytes:4*1024*1024,maxEntries:4,
  sizeOf:rows=>rows.reduce((n,row)=>n+256+2*(row.path.length+row.search.length),0)});
const indexing = new WeakMap<Sql,Promise<Shipped[]>>();
async function shipped(root:string,name:string) {
  if (name.split("/").some(part=>!part || part===".." || part===".") || name.includes("\\")) invalid();
  const dest = join(root,name);
  try {
    if (!(await lstat(dest)).isFile() || await realpath(dest)!==dest) invalid();
    return await readFile(dest,"utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code!=="ENOENT") throw e;
    return null;
  }
}
async function indexFiles(c:Context) {
  const {sql}=c,root=await realpath(c.owner!.providers.workspace);
  const known=indexed.get(root) ?? indexing.get(sql);
  if (known) return known;
  const task=(async ()=>{
    const rows:Shipped[]=[];
    for await (const name of new Bun.Glob("**/*").scan({cwd:root,dot:true,onlyFiles:true,followSymlinks:false})) {
      const content=await shipped(root,name);
      if (content!=null) rows.push({path:name,bytes:Buffer.byteLength(content),sha:digest(content),
        revision:new Bun.CryptoHasher("md5").update(content).digest("hex"),search:(name+" "+content).toLowerCase()});
    }
    indexed.set(root,rows);
    return rows;
  })();
  indexing.set(sql,task);
  try { return await task; } finally { indexing.delete(sql); }
}
function location(q:{worldId?:string;branchId?:string;layer?:Layer}) {
  const layer = q.layer ?? (q.branchId ? "branch" : q.worldId ? "world" : "user_global");
  if ((layer==="branch" || layer==="world") && !q.worldId || layer==="branch" && !q.branchId || q.branchId && !q.worldId) invalid();
  const w = q.worldId ?? "",b = q.branchId ? branchKey(w,q.branchId) : "";
  return {layer,w,b,world:layer==="world" || layer==="branch" ? w : "",branch:layer==="branch" ? b : ""};
}

// Choose the winning revision (including a reset) before search, pagination,
// or resolving inheritance. A reset shadows frozen overrides in a fork.
function artifactCut(sql:Database,w:string,b:string) {
  return b ? readCut(sql,{worldId:w,branchId:b}) : undefined;
}
function overrides(sql:Database,w:string,cut?:Cut,path?:string) {
  const levels=sql`select 'global' layer,'' world_id,'' branch_id,null::bigint max_seq,0::bigint ord
    ${w ? sql`union all select 'world',${w},'',null,0` : sql``}
    ${cut ? sql`union all select 'branch',${w},branch_id,max_seq,ord from (${lineage(sql,cut)}) l` : sql``}`;
  return sql`select case layer when 'global' then 'user_global' else layer end layer,world_id,branch_id,
    rel_path path,content,off_flag as off,mode,base_shipped_sha256 from (
    select distinct on (layer,rel_path) a.* from (${levels}) l
    join rpe_v5.rpe_guidance_artifact a using(layer,world_id,branch_id)
    where (l.max_seq is null or a.state_seq<=l.max_seq) ${path ? sql`and a.rel_path=${path}` : sql``}
    order by layer,rel_path,l.ord desc,a.state_seq desc,a.updated_at desc,a.artifact_id desc
  ) chosen where not deleted`;
}
export async function readBranchArtifact(tx:TransactionSql,w:string,b:string,path:string) {
  const [row] = await tx`select content from (${overrides(tx,w,await artifactCut(tx,w,b),path)}) f where layer='branch' and not off limit 1`;
  return row?.content as string | undefined;
}
export async function writeBranchArtifact(tx:TransactionSql,w:string,b:string,path:string,content:string,
  off=false,base:string|null=null,deleted=false,mode="replace") {
  const ref={worldId:w,branchId:b};
  await lockBranch(tx,ref);
  const cut=await advance(tx,{...ref,expectedHeadSeq:(await branch(tx,ref)).headSeq,actorSeat:"owner"});
  await tx`insert into rpe_v5.rpe_guidance_artifact
    (artifact_id,layer,world_id,branch_id,rel_path,state_seq,content,off_flag,base_shipped_sha256,deleted,mode,updated_at)
    values(gen_random_uuid(),'branch',${w},${b},${path},${cut.seq},${content},${off},${base},${deleted},${mode},${Date.now()})`;
}
async function getFile(tx:TransactionSql,q:FileAsk,current:string|null) {
  const {w,b}=location(q);
  const cumulative = !q.layer && /(^|\/)AGENTS\.md$/.test(q.path);
  const offset = Number(q.offset ?? 0),full = String(q.full)==="true";
  if (!Number.isSafeInteger(offset) || offset<0) invalid();
  const overlay=overrides(tx,w,await artifactCut(tx,w,b),q.path);
  const [row] = await tx`with parts as (
    select layer,content,off,mode,array_position(${[...layers]}::text[],layer) n from (
      select layer,content,off,mode from (${overlay}) o
      union all select 'shipped',${current}::text,false,'replace' where ${current!=null}
    ) f where ${q.layer ? tx`layer=${q.layer}` : tx`true`}
  ), chosen as (
    select layer,off,${q.layer ? tx`content` : tx`case when off then content else (
      select string_agg(content,E'\\n' order by n) from parts where not off
        and (${cumulative} or n>=(select coalesce(max(n),0) from parts where mode='replace' or off))
      ) end`} body from parts order by n desc limit 1
  )
  select layer,off,md5(body) revision,octet_length(body) bytes,
    ${full ? tx`convert_to(body,'UTF8')` :
      tx`substring(convert_to(body,'UTF8') from ${offset+1} for 65537)`} data from chosen limit 1`;
  if (!row) missing();
  const bytes = Buffer.from(row.data);
  if (offset>row.bytes || (bytes[full?offset:0]&192)===128) invalid();
  if (full) return {path:q.path,layer:row.layer,revision:row.revision,off:row.off,content:bytes.toString("utf8",offset),
    byteSize:row.bytes,offset,nextOffset:null};
  let end = Math.min(bytes.length,65536);
  while (end>0 && (bytes[end]&192)===128) end--;
  return {path:q.path,layer:row.layer,revision:row.revision,off:row.off,content:bytes.toString("utf8",0,end),
    byteSize:row.bytes,offset,nextOffset:offset+end===row.bytes ? null : offset+end};
}
async function update(tx:TransactionSql,q:Static<typeof write>|Static<typeof merge>|Static<ReturnType<typeof deleteAsk>>,current:string|null) {
  const {layer,world,branch} = location(q);
  if (layer==="shipped") invalid("Choose an override layer.");
  if (branch) await lockBranch(tx,{worldId:world,branchId:branch});
  const [old] = await tx`select f.*,md5(content) as revision,s.value#>>'{}' as previous_shipped
    from (${overrides(tx,world,await artifactCut(tx,world,branch),q.path)}) f left join rpe_v5.rpe_system_setting s
      on s.scope='global' and s.world_id='' and s.branch_id='' and s.key='guidance-base:'||f.base_shipped_sha256
    where f.layer=${layer} limit 1`;
  if (q.expectedRevision && q.expectedRevision!==old?.revision) conflict();
  const reset=!("content" in q) && !("action" in q) || "action" in q && q.action==="take_shipped";
  if (reset && !old) missing();
  let content = "content" in q ? q.content : undefined;
  const previous = old?.previous_shipped;
  if (!reset && "action" in q) {
    if (!old) missing();
    if (q.action==="keep_mine") content = old.content;
    if (q.action==="auto_merge") {
      const result = mergeFile(previous ?? "",old.content,current ?? "");
      if (result.conflict) return {...result,previousShipped:previous,mine:old.content,newShipped:current};
      content = result.content;
    }
  }
  if (reset) content="";
  if (content===undefined) invalid();
  const off = "off" in q && q.off!=null ? q.off : old?.off ?? false;
  const mode = old?.mode ?? "replace";
  const base = old && !("action" in q) ? old.base_shipped_sha256 : current==null ? null : digest(current);
  if (!reset && base && current!=null && base===digest(current)) {
    await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','',${"guidance-base:"+base},to_jsonb(${current}::text)) on conflict do nothing`;
  }
  if (branch) await writeBranchArtifact(tx,world,branch,q.path,content,off,base,reset,mode);
  else {
    const level=layer==="user_global" ? "global" : layer;
    await tx`delete from rpe_v5.rpe_guidance_artifact
      where layer=${level} and world_id=${world} and branch_id='' and rel_path=${q.path}`;
    if (!reset) await tx`insert into rpe_v5.rpe_guidance_artifact
      (artifact_id,layer,world_id,rel_path,content,off_flag,base_shipped_sha256,mode,updated_at)
      values(gen_random_uuid(),${level},${world},${q.path},${content},${off},${base},${mode},${Date.now()})`;
  }
  return reset ? {deleted:q.path,layer} : await getFile(tx,q,current);
}
function deleteAsk() { return obj({...path,layer,expectedRevision:opt(id)}); }
export async function guidanceFiles(c:Context,q:{worldId?:string;branchId?:string;layer?:Layer;q?:string}) {
  const {w,b}=location(q),{sql}=c;
  const query=q.q?.toLowerCase();
  const catalog=(await indexFiles(c)).map(({search,...file})=>({...file,matched:!query || search.includes(query)}));
  return {w,cut:await artifactCut(sql,w,b),query,catalog};
}
export function guidanceRows(sql:Sql,{w,cut,query,catalog}:Awaited<ReturnType<typeof guidanceFiles>>) {
  return sql`with shipped as (
    select * from jsonb_to_recordset(${sql.json(catalog)}) s(path text,bytes int,revision text,sha text,matched boolean)
  )
  select f.layer,f.path,f.world_id,f.branch_id,f.off,octet_length(f.content) as "byteSize",md5(f.content) revision,
    f.base_shipped_sha256 is distinct from s.sha as "updateAvailable",f.base_shipped_sha256,f.content
  from (${overrides(sql,w,cut)}) f left join shipped s using(path)
  where ${query ? sql`(f.path||' '||f.content) ilike ${"%"+query+"%"}` : sql`true`}
  union all select 'shipped',path,'','',false,bytes,revision,false,null,null from shipped where matched`;
}
async function listFiles(c:Context,q:Static<typeof list>,updates=false) {
  const {sql}=c,limit=q.limit ?? 50;
  const files=await guidanceFiles(c,q);
  c.signal.throwIfAborted();
  const rows=await sql`select f.layer,f.path,f.off,f."byteSize",f.revision,f."updateAvailable"
    ${updates ? sql`,s.value#>>'{}' as "previousShipped",f.content mine` : sql``}
    from (${guidanceRows(sql,files)}) f
    ${updates ? sql`left join rpe_v5.rpe_system_setting s on s.scope='global' and s.world_id='' and s.branch_id=''
      and s.key='guidance-base:'||f.base_shipped_sha256` : sql``}
    where f.path||':'||f.layer>${q.cursor ?? ""}
    ${q.layer ? sql`and f.layer=${q.layer}` : sql``}
    ${updates ? sql`and f."updateAvailable"` : sql``}
    order by f.path||':'||f.layer limit ${limit+1}`;
  if (updates) {
    const root=await realpath(c.owner!.providers.workspace);
    await Promise.all(rows.map(async row=>{ row.newShipped=await shipped(root,row.path); }));
  }
  return slice(rows,limit,r=>r.path+":"+r.layer,0,"r1");
}
export async function readScopedFile(c:Context,q:FileAsk) {
  const current=await shipped(await realpath(c.owner!.providers.workspace),q.path);
  return c.sql.begin(async tx=>{
    c.signal.throwIfAborted();
    await tx`select pg_advisory_xact_lock_shared(7245013)`;
    await tx`select pg_advisory_xact_lock(11,hashtext(${q.path}))`;
    return getFile(tx,q,current);
  });
}
export const fileRequestOp = defineAsyncOp({
  name:"system.files",moduleUrl:import.meta.url,plane:"worker-terminal",timeoutMs:30000,maxInputBytes:256*1024,memoryBudgetMiB:128,
  inputSchema:obj({connectionUrl:str(),root:str(),action:oneOf(["write","delete","merge"]),input:map(unknown())}),
  async fn({signal},{connectionUrl,root,action,input}) {
    const dir = await realpath(root);
    await using sql = createPostgresPool(connectionUrl,{max:1});
    return await sql.begin(async tx=>{
      await tx`select pg_advisory_xact_lock_shared(7245013)`;
      signal.throwIfAborted();
      const schema=action==="write" ? write : action==="delete" ? deleteAsk() : merge;
      const q = input as FileAsk;
      if (!compile(schema).check(q)) invalid();
      await tx`select pg_advisory_xact_lock(11,hashtext(${q.path}))`;
      return await update(tx,input as Static<typeof write>,await shipped(dir,q.path));
    });
  },
});
async function run(c:Context,action:"write"|"delete"|"merge",input:Record<string,unknown>) {
  return await c.supervisor.dispatch(fileRequestOp,{connectionUrl:c.connectionUrl,root:c.owner!.providers.workspace,
    action,input},{signal:c.signal});
}
const pins = { ...scope,path:file };
const pinRoles = Object.keys(SEAT_EPISTEMIC_MATRIX).map(name=>
  name==="Principal Character" ? "character" : name.toLowerCase().replaceAll(" ","-"));
export const fileRoutes:Route[] = [
  opsRoute("GET","/files",list,(c,q)=>listFiles(c,q)),
  opsRoute("GET","/files/content",read,async(c,q)=>{
    const result=await readScopedFile(c,q);
    return String(q.full)==="true" ? Response.json(result) : result;
  }),
  opsRoute("PUT","/files/content",write,(c,q)=>run(c,"write",q)),
  opsRoute("DELETE","/files/content",deleteAsk(),(c,q)=>run(c,"delete",q)),
  opsRoute("GET","/files/pins",obj(pins),async ({sql},q)=>{
    const {w,b} = location(q);
    const [r] = await sql`select value as roles from rpe_v5.rpe_system_setting
      where scope=${b?"branch":w?"world":"global"} and world_id=${w} and branch_id=${b} and key=${"pin:"+q.path} limit 1`;
    return {path:q.path,roles:r?.roles ?? []};
  }),
  opsRoute("PUT","/files/pins",obj({...pins,roles:arr(id)}),async ({sql},q)=>{
    const {w,b} = location(q),roles = [...new Set(q.roles)];
    if (roles.some(role=>!pinRoles.includes(role))) invalid("Choose an installed seat role.");
    await sql`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values(${b?"branch":w?"world":"global"},${w},${b},${"pin:"+q.path},${sql.json(roles)})
      on conflict(scope,world_id,branch_id,key) do update set value=excluded.value`;
    return {path:q.path,roles};
  }),
  ...["updates","conflicts"].flatMap(name=>[
    opsRoute("GET","/files/"+name,list,(c,q)=>listFiles(c,q,true)),
    opsRoute("POST","/files/"+name+"/resolve",merge,(c,q)=>run(c,"merge",q)),
  ]),
];
