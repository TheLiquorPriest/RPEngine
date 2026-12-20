// CORE §§1.3, 11.1 and API §11. One searchable shipped index per installation,
// sparse overrides, a frozen shipped preimage and a line-based three-way merge.
import { join } from "node:path";
import { lstat, readFile, realpath } from "node:fs/promises";
import { arr, bool, compile, int, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import type { Sql, TransactionSql } from "postgres";
import { defineAsyncOp } from "../../supervisor";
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

const indexed = new WeakMap<Sql,Promise<void>>();
async function shipped(tx:TransactionSql,root:string,name:string) {
  if (name.split("/").some(part=>!part || part===".." || part===".") || name.includes("\\")) invalid();
  const dest = join(root,name);
  let content:string;
  try {
    if (!(await lstat(dest)).isFile() || await realpath(dest)!==dest) invalid();
    content = await readFile(dest,"utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code!=="ENOENT") throw e;
    await tx`delete from rpe_v5.rpe_system_file where layer='shipped' and path=${name}`;
    return;
  }
  await tx`insert into rpe_v5.rpe_system_file(layer,world_id,branch_id,path,content,updated_at)
    values('shipped','','',${name},${content},${Date.now()}) on conflict(layer,world_id,branch_id,path)
    do update set content=excluded.content,updated_at=excluded.updated_at
    where rpe_system_file.content is distinct from excluded.content`;
}
export async function indexFiles(c:Context) {
  const {sql}=c;
  const known = indexed.get(sql);
  if (known) return await known;
  const task = sql.begin(async tx=>{
    const root=await realpath(c.owner!.providers.workspace);
    await tx`select pg_advisory_xact_lock(7245012)`;
    await tx`delete from rpe_v5.rpe_system_file where layer='shipped'`;
    for await (const name of new Bun.Glob("**/*").scan({cwd:root,dot:true,onlyFiles:true,followSymlinks:false}))
      await shipped(tx,root,name);
  }).catch(e=>{indexed.delete(sql);throw e;});
  indexed.set(sql,task);
  await task;
}
function location(q:{worldId?:string;branchId?:string;layer?:Layer}) {
  const layer = q.layer ?? (q.branchId ? "branch" : q.worldId ? "world" : "user_global");
  if ((layer==="branch" || layer==="world") && !q.worldId || layer==="branch" && !q.branchId || q.branchId && !q.worldId) invalid();
  const w = q.worldId ?? "",b = q.branchId ? branchKey(w,q.branchId) : "";
  return {layer,w,b,world:layer==="world" || layer==="branch" ? w : "",branch:layer==="branch" ? b : ""};
}
function visible(tx:TransactionSql,q:{worldId?:string;branchId?:string;layer?:Layer}) {
  const {w,b} = location(q);
  return tx`f.world_id in ('',${w}) and f.branch_id in ('',${b})
    ${q.layer ? tx`and f.layer=${q.layer}` : tx``}`;
}
async function getFile(tx:TransactionSql,q:FileAsk) {
  const cumulative = !q.layer && /(^|\/)AGENTS\.md$/.test(q.path);
  const offset = Number(q.offset ?? 0),full = String(q.full)==="true";
  if (!Number.isSafeInteger(offset) || offset<0) invalid();
  const [row] = await tx`with parts as (
    select layer,content,off,array_position(${[...layers]}::text[],layer) n from rpe_v5.rpe_system_file f
    where ${visible(tx,q)} and path=${q.path} order by n desc limit 4
  ), chosen as (
    select layer,off,${cumulative ? tx`coalesce((select string_agg(content,E'\\n' order by n) from parts where not off),'')` :
      tx`content`} body from parts order by n desc limit 1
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
async function update(tx:TransactionSql,q:Static<typeof write>|Static<typeof merge>|Static<ReturnType<typeof deleteAsk>>) {
  const {layer,world,branch} = location(q);
  if (layer==="shipped") invalid("Choose an override layer.");
  const where = tx`layer=${layer} and world_id=${world} and branch_id=${branch} and path=${q.path}`;
  const [old] = await tx`select *,md5(content) as revision from rpe_v5.rpe_system_file where ${where} limit 1 for update`;
  if (q.expectedRevision && q.expectedRevision!==old?.revision) conflict();
  if (!("content" in q) && !("action" in q) || "action" in q && q.action==="take_shipped") {
    if (!old) missing();
    await tx`delete from rpe_v5.rpe_system_file where ${where}`;
    return {deleted:q.path,layer};
  }
  const [current] = await tx`select content from rpe_v5.rpe_system_file where layer='shipped' and path=${q.path} limit 1`;
  let content = q.content,previous = old ? old.previous_shipped : current?.content;
  if ("action" in q) {
    if (!old) missing();
    if (q.action==="keep_mine") content = old.content;
    if (q.action==="auto_merge") {
      const result = mergeFile(previous ?? "",old.content,current?.content ?? "");
      if (result.conflict) return {...result,previousShipped:previous,mine:old.content,newShipped:current?.content};
      content = result.content;
    }
    previous = current?.content;
  }
  if (content===undefined) invalid();
  const off = "off" in q && q.off!=null ? q.off : old?.off;
  await tx`insert into rpe_v5.rpe_system_file(layer,world_id,branch_id,path,content,previous_shipped,off,updated_at)
    values(${layer},${world},${branch},${q.path},${content},${previous ?? null},${off ?? false},${Date.now()})
    on conflict(layer,world_id,branch_id,path) do update set content=excluded.content,off=excluded.off,
    previous_shipped=excluded.previous_shipped,updated_at=excluded.updated_at`;
  return await getFile(tx,q);
}
function deleteAsk() { return obj({...path,layer,expectedRevision:opt(id)}); }
async function listFiles(c:Context,q:Static<typeof list>,updates=false) {
  await indexFiles(c);
  return c.sql.begin(async tx=>{
    c.signal.throwIfAborted();
    const limit=q.limit ?? 50;
    const rows = await tx`select f.layer,f.path,f.off,octet_length(f.content) as "byteSize",md5(f.content) revision,
      f.layer<>'shipped' and f.previous_shipped is distinct from s.content as "updateAvailable"
      ${updates ? tx`,f.previous_shipped as "previousShipped",f.content mine,s.content as "newShipped"` : tx``}
      from rpe_v5.rpe_system_file f left join rpe_v5.rpe_system_file s on s.layer='shipped' and s.path=f.path
      where ${visible(tx,q)} and f.path||':'||f.layer>${q.cursor ?? ""}
      ${q.q ? tx`and (f.path||' '||f.content) ilike ${"%"+q.q+"%"}` : tx``}
      ${updates ? tx`and f.layer<>'shipped' and f.previous_shipped is distinct from s.content` : tx``}
      order by f.path||':'||f.layer limit ${limit+1}`;
    return slice(rows,limit,r=>r.path+":"+r.layer,0,"r1");
  });
}
export async function readScopedFile(c:Context,q:FileAsk) {
  const dir=await realpath(c.owner!.providers.workspace);
  return c.sql.begin(async tx=>{
    c.signal.throwIfAborted();
    await tx`select pg_advisory_xact_lock_shared(7245013)`;
    await tx`select pg_advisory_xact_lock(11,hashtext(${q.path}))`;
    await shipped(tx,dir,q.path);
    return getFile(tx,q);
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
      await shipped(tx,dir,q.path);
      return await update(tx,input as Static<typeof write>);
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
    const [r] = await sql`select roles from rpe_v5.rpe_system_file_pin where world_id=${w} and branch_id=${b} and path=${q.path} limit 1`;
    return {path:q.path,roles:r?.roles ?? []};
  }),
  opsRoute("PUT","/files/pins",obj({...pins,roles:arr(id)}),async ({sql},q)=>{
    const {w,b} = location(q),roles = [...new Set(q.roles)];
    if (roles.some(role=>!pinRoles.includes(role))) invalid("Choose an installed seat role.");
    await sql`insert into rpe_v5.rpe_system_file_pin values(${w},${b},${q.path},${roles})
      on conflict(world_id,branch_id,path) do update set roles=excluded.roles`;
    return {path:q.path,roles};
  }),
  ...["updates","conflicts"].flatMap(name=>[
    opsRoute("GET","/files/"+name,list,(c,q)=>listFiles(c,q,true)),
    opsRoute("POST","/files/"+name+"/resolve",merge,(c,q)=>run(c,"merge",q)),
  ]),
];
