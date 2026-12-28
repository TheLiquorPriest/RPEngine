// CORE §§1.3, 11.1 and API §11. One searchable shipped index per installation,
// sparse overrides, a frozen shipped preimage and a line-based three-way merge.
import { realpath } from "node:fs/promises";
import { arr, bool, compile, int, map, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { createPostgresPool, mapping, parseFrontmatter, parseYaml } from "rp-harness";
import type { Sql, TransactionSql } from "postgres";
import { BoundedLru, defineAsyncOp } from "../../supervisor";
import { branch, lineage, readCut } from "../../kernel/cow/read";
import { parseWorkflow, workflowPath } from "../../guidance/workflows";
import { compositionMode, appendContent, artifactCut, layers, logicalPath, overrides, resolveParts, resolveArtifact, safePath, shipped,
  shippedFiles, spellings, type Layer, type Part } from "../../guidance/artifacts";
import { stripWorldGuidanceMembraneOp, type ImportedReference } from "../../guidance";
import { advanceSettingsRevision, guidanceRevision } from "../../guidance/revision";
import { filePins, pinnedText, normalizeSlots, parseStudio, studioPath } from "../../guidance/studio";
import type { Delta } from "../../kernel/cow/projections";
import { ApiFault, head, write as request, shortId } from "../server/wire";
import { advance, lockBranch, mutate } from "../../kernel/cow/write";
import { branch as branchPath, branchKey, conflict, empty, id, invalid, missing, one, page, route, slice, wire, world as worldPath, type Context, type Route } from "../server/wire";
import { opsRoute } from "./schema";
import { effortDocument, EffortLocked, isGuidanceConfigYaml, isGuidanceDocument, protectActionEffort } from "../actions/actions";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";

export { layers };
const layer = oneOf(layers);
const scope = {worldId:opt(id),branchId:opt(id)};
const file = str({minLength:1,maxLength:512,pattern:"^(?!/)(?!.*(?:^|/)\\.{1,2}(?:/|$))(?!.*//)[^\\\\\\x00-\\x1f]+$"});
const path = { ...scope,path:file,layer:opt(layer) };
const list = obj({...scope,path:opt(file),layer:opt(layer),q:opt(str()),cursor:page.cursor,limit:page.limit,asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq});
const mode = oneOf(["replace","append"]);
const read = obj({...path,asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq,actorRole:opt(str()),offset:opt(union([int({minimum:0}),str({pattern:"^[0-9]+$"})])),full:opt(union([bool(),oneOf(["true","false"])]))});
const undoRestore = obj({artifactId:id,quarantinedAt:int(),restoredAt:int(),restoredMode:mode});
const write = obj({...path,expectedAbsent:opt(bool()),layer,content:opt(str()),mode:opt(mode),off:opt(bool()),expectedRevision:opt(id),
  undoRestore:opt(undoRestore)});
const merge = obj({...path,layer,action:oneOf(["auto_merge","take_shipped","keep_mine","apply_merged"]),
  content:opt(str()),expectedRevision:opt(id)});
type FileAsk = Static<typeof read>;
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
type Shipped = { path:string; key:string; revision:string; bytes:number; sha:string; search:string };
const digest = (content:string)=>new Bun.CryptoHasher("sha256").update(content).digest("hex");
function indexEntry(path:string,content:string):Shipped {
  return {path,key:logicalPath(path),bytes:Buffer.byteLength(content),sha:digest(content),
    revision:new Bun.CryptoHasher("md5").update(content).digest("hex"),search:(path+" "+content).toLowerCase()};
}
const indexed = new BoundedLru<string,Shipped[]>({maxBytes:4*1024*1024,maxEntries:4,
  sizeOf:rows=>rows.reduce((n,row)=>n+256+2*(row.path.length+row.search.length),0)});
const indexing = new WeakMap<Sql,Promise<Shipped[]>>();
async function indexFiles(c:Context,path?:string) {
  const {sql}=c,root=await realpath(c.owner!.providers.workspace);
  if (path) {
    const content=await shipped(root,path);
    return content==null ? [] : [indexEntry(path,content)];
  }
  const known=indexed.get(root) ?? indexing.get(sql);
  if (known) return known;
  const task=(async ()=>{
    const rows=(await shippedFiles(root)).map(({path,content})=>indexEntry(path,content));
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

export async function readBranchArtifact(tx:TransactionSql,w:string,b:string,path:string) {
  const [row] = await tx`select content from (${overrides(tx,w,await artifactCut(tx,w,b),path)}) f where layer='branch' and not off limit 1`;
  return row?.content as string | undefined;
}
export async function writeBranchArtifact(tx:TransactionSql,w:string,b:string,path:string,content:string,
  off=false,base:string|null=null,deleted=false,mode="replace",stateSeq?:number) {
  if (!safePath(path)) invalid();
  path=logicalPath(path);
  const ref={worldId:w,branchId:b};
  await lockBranch(tx,ref);
  const seq=stateSeq ?? (await advance(tx,{...ref,expectedHeadSeq:(await branch(tx,ref)).headSeq,actorSeat:"owner"})).seq;
  await tx`insert into rpe_v5.rpe_guidance_artifact
    (artifact_id,layer,world_id,branch_id,rel_path,state_seq,content,off_flag,base_shipped_sha256,deleted,mode,updated_at)
    values(gen_random_uuid(),'branch',${w},${b},${path},${seq},${content},${off},${base},${deleted},${mode},${Date.now()})`;
  return seq;
}
async function getFile(tx:TransactionSql,q:FileAsk,current:string|null,context?:Context,windowBytes=65536) {
  const {w,b}=location(q),path=logicalPath(q.path);
  const offset=Number(q.offset ?? 0),full=String(q.full)==="true";
  if (!Number.isSafeInteger(offset) || offset<0 || (!b && (q.asOfStateSeq!=null || q.asOfTurnSeq!=null))) invalid();
  const cut=await artifactCut(tx,w,b,q.asOfStateSeq,q.asOfTurnSeq);
  const preview=q.actorRole!==undefined;
  if (preview && (!context || !/(^|\/)world\.md$/i.test(path))) invalid();
  let row;
  if (q.layer && !preview) {
    // An editor page of an individual artifact need not detoast the rest
    // of the document into JS. Leave room to detect a split UTF-8 scalar.
    [row]=await tx`select layer,off,mode,md5(content) revision,octet_length(content) bytes,
      ${full ? tx`convert_to(content,'UTF8')` :
        tx`substring(convert_to(content,'UTF8') from ${offset+1} for ${windowBytes+1})`} data
      from (${q.layer==="shipped" ?
        tx`select 'shipped' layer,false as off,'replace' mode,${current}::text as content where ${current!=null}` :
        overrides(tx,w,cut,path)}) f where layer=${q.layer} limit 1`;
    if (!row) missing();
  } else {
    const part=q.layer==="shipped" ? current!=null && {layer:q.layer,mode:"replace",off:false,content:current} :
      q.layer ? (await tx`select * from (${overrides(tx,w,cut,path)}) f where layer=${q.layer} limit 1`)[0] :
      await resolveArtifact(tx,w,cut,path,current);
    if (!part) missing();
    const body=preview ? context!.owner!.kernel.runSync(stripWorldGuidanceMembraneOp,
      {actorRole:q.actorRole,content:part.off ? "" : part.content}) : part.content;
    const data=Buffer.from(body);
    row={layer:part.layer,mode:part.mode,off:part.off,bytes:data.length,
      revision:new Bun.CryptoHasher("md5").update(data).digest("hex"),data:full ? data : data.subarray(offset,offset+windowBytes+1)};
  }
  const bytes=Buffer.from(row.data);
  if (offset>row.bytes || (bytes[full?offset:0]&192)===128) invalid();
  let end=full ? bytes.length : Math.min(bytes.length,windowBytes);
  while (end>0 && (bytes[end]&192)===128) end--;
  return {path:q.path,compositionMode:compositionMode({layer:row.layer,mode:row.mode,off:row.off}),layer:row.layer,mode:row.mode,revision:row.revision,off:row.off,
    content:bytes.toString("utf8",full?offset:0,end),byteSize:row.bytes,offset,
    nextOffset:full || offset+end===row.bytes ? null : offset+end};
}
type Action = "write"|"delete"|"merge"|"copy"|"notes";
async function lockDocument(tx:TransactionSql,path:string) {
  await tx`select pg_advisory_xact_lock_shared(7245013)`;
  await tx`select pg_advisory_xact_lock(11,hashtext(${logicalPath(path)}))`;
}
// CORE §§11.1, 17.6, API §15.5. Compare paths as well as values: moving an
// unchanged level between two profiles is still a change for both seats.
function effortFields(text:string) {
  function collect(parse:(text:string)=>unknown) {
    const fields=new Map<string,unknown>();
    let root:unknown;
    try { root=parse(text); }
    catch { return {fields,invalid:true}; }
    if (root==null || root==="") return {fields,invalid:false};
    const visited=new WeakSet<object>();
    function visit(value:unknown,path:(number|string)[]) {
      if (!value || typeof value!=="object") return;
      if (visited.has(value)) throw new EffortLocked();
      visited.add(value);
      if (Array.isArray(value)) value.forEach((child,i)=>visit(child,[...path,i]));
      else if (mapping(value)) for (const [key,child] of Object.entries(value)) {
        const next=[...path,key];
        if (/^(thinking[_ -]?level|(?:reasoning[_ -]?)?effort)$/i.test(key)) fields.set(JSON.stringify(next),child);
        else visit(child,next);
      }
    }
    visit(root,[]);
    return {fields,invalid:!mapping(root)};
  }
  // Standing seats read Bun YAML. The guidance overlay composes with the
  // harness parser. Reject ambiguous documents as well as malformed ones.
  const harness=collect(parseYaml),bun=collect(source=>Bun.YAML.parse(source));
  if (!Bun.deepEquals(harness.fields,bun.fields)) throw new EffortLocked();
  if (harness.invalid || bun.invalid) invalid("YAML content could not be parsed.");
  return harness.fields;
}

async function assertEffortUntouched(tx:TransactionSql,q:FileAsk,current:string|null,change?:Part|"suppress"|"pin") {
  if (!effortDocument(q.path)) return;
  const {world,branch,layer}=location(q),cut=await artifactCut(tx,world,branch);
  const parts=await tx<Part[]>`select layer,content,mode,off from (${overrides(tx,world,cut,q.path)}) f limit 3`;
  const inherited=parts.filter(p=>p.layer!==layer);
  const prior=parts.find(p=>p.layer===layer);
  // A pin can hide this document from other seats, including when a
  // higher layer is later removed. Never redistribute an effort setting.
  if (change==="pin") {
    if (current!=null && effortFields(current).size || parts.some(p=>effortFields(p.content).size)) throw new EffortLocked();
    return;
  }
  const next=change==="suppress" ? undefined : change;
  function active(rows:Part[]) {
    let effective:Part|undefined;
    try { effective=resolveParts(q.path,rows,current); }
    catch { invalid("YAML content could not be parsed."); }
    return effective && !effective.off ? effortFields(effective.content) : new Map();
  }
  const beforeEff=active(parts);
  const after=change==="suppress" ? new Map() : active(next ? [...inherited,next] : inherited);
  if (!Bun.deepEquals(beforeEff,after)) throw new EffortLocked();
  // Compare raw layer fields too: null-key supplements, toggling off, or
  // deleting/changing a layer that holds a different effort value must fail.
  // Allow first-time mode="replace" overrides (and their Undo deletion) when
  // they echo the exact inherited effort map unchanged.
  const saved=prior ? effortFields(prior.content) : new Map();
  const proposed=next ? effortFields(next.content) : new Map();
  if ([...proposed.values()].some(v=>v==null)) throw new EffortLocked();
  if (prior?.off || next?.off) {
    if (!Bun.deepEquals(saved,proposed) || saved.size && prior?.off!==next?.off) throw new EffortLocked();
  } else if (!next) {
    const inheritedEff=active(inherited);
    if (saved.size && !(prior?.mode==="replace" && Bun.deepEquals(saved,inheritedEff))) throw new EffortLocked();
  } else if (next.mode==="append") {
    if (!Bun.deepEquals(saved,proposed)) throw new EffortLocked();
  } else if (prior && !Bun.deepEquals(saved,proposed) && !Bun.deepEquals(proposed,beforeEff)) {
    throw new EffortLocked();
  }
}

// CORE §§15.1, 15.6.5. Both the returned PUT and the stored receipt undo the
// restore on its original row. A normal file write would replace the UUID or
// hide the archive under a new branch revision. Never accept archive metadata
// from the caller as a replacement for the persisted restoration marker.
async function reQuarantine(tx:TransactionSql,q:Static<typeof write>) {
  const {layer,world,branch}=location(q),stamp=q.undoRestore;
  if (layer==="shipped" || !q.path.endsWith(".md") || !q.mode || !q.expectedRevision ||
      !q.off || q.content!==undefined) invalid();
  const level=layer==="user_global" ? "global" : layer;
  const rows=await tx`select artifact_id from rpe_v5.rpe_guidance_artifact
    where (layer,world_id,branch_id,rel_path)=(${level},${world},${branch},${q.path})
      and not deleted and not off_flag and quarantine_reason is null and quarantined_at is not null
      ${stamp ? tx`and artifact_id=${stamp.artifactId} and quarantined_at=${stamp.quarantinedAt}
        and updated_at=${stamp.restoredAt} and mode=${stamp.restoredMode}` : tx``}
      and md5(content)=${q.expectedRevision} limit 2 for update`;
  if (rows.length!==1) conflict();
  await tx`update rpe_v5.rpe_guidance_artifact set mode=${q.mode},off_flag=true,
    quarantine_reason='legacy_v3_tool_override',updated_at=greatest(updated_at+1,${Date.now()})
    where artifact_id=${rows[0].artifact_id}`;
  return {artifactId:rows[0].artifact_id,path:q.path,layer,mode:q.mode,off:true,guidanceRevision:await guidanceRevision(tx)};
}
async function update(tx:TransactionSql,q:Static<typeof write>|Static<typeof merge>|Static<ReturnType<typeof deleteAsk>>,current:string|null,action:Action,stateSeq?:number) {
  const protectedYaml=effortDocument(q.path);
  const {layer,world,branch} = location(q);
  if (layer==="shipped") invalid("Choose an override layer.");
  // Match the branch-first order used by steward writes, trials and Undo.
  if (branch) await lockBranch(tx,{worldId:world,branchId:branch});
  await lockDocument(tx,q.path);
  if (!branch && world) one(await tx`select world_id from rpe_v5.rpe_world where world_id=${world} limit 1 for key share`);
  if ("undoRestore" in q && q.undoRestore) {
    if (action!=="write") invalid();
    return reQuarantine(tx,q);
  }
  const cut=await artifactCut(tx,world,branch);
  const [old] = await tx`select f.*,md5(content) as revision,s.value#>>'{}' as previous_shipped
    from (${overrides(tx,world,cut,q.path)}) f left join rpe_v5.rpe_system_setting s
      on s.scope='global' and s.world_id='' and s.branch_id='' and s.key='guidance-base:'||f.base_shipped_sha256
    where f.layer=${layer} limit 1`;
  if ("expectedAbsent" in q && q.expectedAbsent && old) conflict();
  if (q.expectedRevision) {
    // The Notes reader exposes the resolved document, even on the first
    // branch edit. The file editor compares its individual layer instead.
    const revision=action==="notes" ? (await getFile(tx,{...q,layer:undefined},current)).revision : old?.revision;
    if (q.expectedRevision!==revision) conflict();
  }
  const reset=action==="delete" || "action" in q && q.action==="take_shipped";
  if (reset && !old) missing();
  let content = "content" in q ? q.content : undefined;
  if (action==="write" && content===undefined && ("mode" in q || "off" in q)) {
    if (!old && protectedYaml && "off" in q && q.off)
      await assertEffortUntouched(tx,q,current,"suppress");
    if (!old) missing();
    content=old.content;
  }
  const previous = old?.previous_shipped;
  if (!reset && "action" in q) {
    if (!old) missing();
    if (q.action==="keep_mine") content = old.content;
    if (q.action==="auto_merge") {
      // Append overrides contain only a suffix. A new shipped base is
      // consumed at read time and must never get copied into the suffix.
      const result = old.mode==="append" ? {conflict:false,content:old.content} :
        mergeFile(previous ?? "",old.content,current ?? "");
      if (result.conflict) return {...result,previousShipped:previous,mine:old.content,newShipped:current};
      content = result.content;
    }
  }
  if (reset) content="";
  const off = "off" in q && q.off!=null ? q.off : old?.off ?? false;
  let mode = ("mode" in q && q.mode) || old?.mode || (q.path===studioPath ? "replace" : "append");
  // Rules toggles echo the effective document. Keep the saved suffix when
  // only visibility changed, or re-enabling would append the base twice.
  if (action==="write" && "off" in q && !("mode" in q) && old?.mode==="append"
    && !old.off && content!==old.content && content===(await resolveArtifact(tx,world,cut,q.path,current))?.content) {
    content=old.content;
  }
  if (content===undefined) invalid();
  if (workflowPath(q.path) && !reset && !off && (mode==="replace" || content.startsWith("---")))
    parseWorkflow(content,q.path.slice(10,-3));
  if (action==="copy" && mode==="append" && old) {
    if (protectedYaml && effortFields(content).size) throw new EffortLocked();
    try { content=appendContent(q.path,old.content,content); }
    catch (e) { if (protectedYaml) invalid("YAML content could not be parsed."); throw e; }
    mode=old.mode;
  }
  if (protectedYaml) await assertEffortUntouched(tx,q,current,reset ? undefined : {layer,mode,off,content});
  if (!reset && q.path===studioPath) {
    if (mode==="append") invalid("Save a complete prompt configuration.");
    try { normalizeSlots(parseStudio(content)); }
    catch { invalid("Check the saved prompt configuration."); }
  }
  const base = old && !("action" in q) ? old.base_shipped_sha256 : current==null ? null : digest(current);
  if (!reset && base && current!=null && base===digest(current)) {
    await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','',${"guidance-base:"+base},to_jsonb(${current}::text)) on conflict do nothing`;
  }
  if (branch) await writeBranchArtifact(tx,world,branch,q.path,content,off,base,reset,mode,stateSeq);
  else {
    const level=layer==="user_global" ? "global" : layer;
    await tx`delete from rpe_v5.rpe_guidance_artifact
      where layer=${level} and world_id=${world} and branch_id='' and rel_path=any(${spellings(q.path)}::text[])`;
    if (!reset) await tx`insert into rpe_v5.rpe_guidance_artifact
      (artifact_id,layer,world_id,rel_path,content,off_flag,base_shipped_sha256,mode,updated_at)
      values(gen_random_uuid(),${level},${world},${logicalPath(q.path)},${content},${off},${base},${mode},${Date.now()})`;
  }
  if (workflowPath(q.path)) {
    const effective=await resolveArtifact(tx,world,await artifactCut(tx,world,branch),q.path,current);
    if (effective && !effective.off) parseWorkflow(effective.content,q.path.slice(10,-3));
  }
  if (action==="notes") {
    const document=await getFile(tx,{...q,layer:undefined,full:true},current);
    return {...document,content:document.off ? "" : document.content,guidanceRevision:await guidanceRevision(tx)};
  }
  const result=reset ? {deleted:q.path,layer} : await getFile(tx,q,current);
  return {...result,guidanceRevision:await guidanceRevision(tx)};
}
function deleteAsk() { return obj({...path,layer,expectedRevision:opt(id)}); }
export async function guidanceFiles(c:Context,q:{worldId?:string;branchId?:string;layer?:Layer;path?:string;q?:string;asOfStateSeq?:number;asOfTurnSeq?:number}) {
  const {w,b}=location(q),{sql}=c;
  if (q.path && !isGuidanceDocument(q.path)) invalid("Choose a guidance file.");
  const query=q.q?.toLowerCase();
  const catalog=(await indexFiles(c,q.path))
    .map(({search,...file})=>({...file,matched:!query || search.includes(query)}));
  if (!b && (q.asOfStateSeq!=null || q.asOfTurnSeq!=null)) invalid();
  return {w,cut:await artifactCut(sql,w,b,q.asOfStateSeq,q.asOfTurnSeq),query,catalog,path:q.path};
}
export function guidanceRows(sql:Sql,{w,cut,query,catalog,path}:Awaited<ReturnType<typeof guidanceFiles>>) {
  return sql`with shipped as (
    select * from jsonb_to_recordset(${sql.json(catalog)}) s(path text,key text,bytes int,revision text,sha text,matched boolean)
  )
  select f.layer,f.path,f.world_id,f.branch_id,f.off,f.mode,octet_length(f.content) as "byteSize",md5(f.content) revision,
    f.base_shipped_sha256 is distinct from s.sha as "updateAvailable",f.base_shipped_sha256,f.content
  from (${overrides(sql,w,cut,path)}) f left join shipped s on s.key=f.path
  where ${query ? sql`(f.path||' '||f.content) ilike ${"%"+query+"%"}` : sql`true`}
  union all select 'shipped',path,'','',false,'replace',bytes,revision,false,null,null from shipped where matched`;
}
async function listFiles(c:Context,q:Static<typeof list>,updates=false) {
  const {sql}=c,limit=q.limit ?? 50;
  const files=await guidanceFiles(c,q);
  c.signal.throwIfAborted();
  const rows=await sql`select f.layer,f.path,f.off,f.mode,f."byteSize",f.revision,f."updateAvailable"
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
  for (const row of rows) row.compositionMode=compositionMode({layer:row.layer,mode:row.mode,off:row.off});
  const selected=rows.filter(row=>workflowPath(row.path));
  if (selected.length) {
    const tree=await shippedFiles(await realpath(c.owner!.providers.workspace));
    const parts=await sql`select path,layer,content,off,mode from (${overrides(sql,files.w,files.cut,selected.map(r=>r.path))}) f limit ${selected.length*3}`;
    for (const row of selected) {
      const visible=parts.filter(p=>p.path===row.path && layers.indexOf(p.layer)<=layers.indexOf(row.layer));
      const part=resolveParts(row.path,visible.map(p=>({layer:p.layer,mode:p.mode,off:p.off,content:p.content})),
        tree.find(f=>f.path===row.path)?.content);
      if (part && !part.off) row.workflowObligations=parseWorkflow(part.content,row.path.slice(10,-3)).required;
    }
  }
  return slice(rows,limit,r=>r.path+":"+r.layer,files.cut?.seq ?? 0,files.cut?.realityId ?? "r1",files.cut?.asOfTurnSeq);
}
// Read the effective file and individual overrides under the same document
// lock. Every layer has its own UTF-8 offset for a subsequent full read.
export async function readScopedLayers(c:Context,q:FileAsk) {
  if (!isGuidanceDocument(q.path)) invalid();
  const current=await shipped(await realpath(c.owner?.providers.workspace ?? c.workspace ?? missing()),q.path);
  return c.sql.begin(async tx=>{
    c.signal.throwIfAborted();
    await lockDocument(tx,q.path);
    let file;
    try { file=await getFile(tx,q,current,c,16384); }
    catch (e) {
      // A role can have no config file at any layer. Report that absence
      // explicitly without presenting a generated or empty config as saved.
      if (!(e instanceof ApiFault) || e.code!=="not_found" || q.layer || !isGuidanceConfigYaml(q.path)) throw e;
      file={path:q.path,inherited:true};
    }
    const layers=[];
    for (const layer of ["shipped","user_global","world","branch"] as const) {
      try {
        const part=await getFile(tx,{...q,offset:0,layer},current,c,16384);
        layers.push(part);
      } catch (e) {
        if (!(e instanceof ApiFault) || e.code!=="not_found") throw e;
        layers.push({layer,inherited:true});
      }
    }
    return {...file,layers};
  });
}
export async function readScopedFile(c:Context,q:FileAsk,editor:boolean|"delete"|Part=false) {
  if (!safePath(q.path)) invalid();
  const current=await shipped(await realpath(c.owner?.providers.workspace ?? c.workspace ?? missing()),q.path);
  return c.sql.begin(async tx=>{
    c.signal.throwIfAborted();
    await lockDocument(tx,q.path);
    if (editor==="delete" || typeof editor==="object")
      await assertEffortUntouched(tx,q,current,editor==="delete" ? undefined : editor);
    const file=await getFile(tx,q,current,c);
    if (editor || file.off || !q.full || q.layer) return file;
    const role=/^\.agents\/([^/]+)\/system-prompt\.md$/.exec(q.path)?.[1];
    if (!role && !q.path.startsWith("chat-defaults/")) return file;
    const {w,b}=location(q),pins=await filePins(tx,w,b);
    // Assigned pillars are delivered to the selected role below, never
    // through the unscoped pillar read shared by the whole turn.
    const assigned=pins.get(logicalPath(q.path));
    if (assigned?.length && (!role || !assigned.includes(role))) return {...file,off:true,content:""};
    if (!role) return file;
    const paths=[...pins].filter(([,roles])=>roles.includes(role)).map(([path])=>path);
    if (!paths.length) return file;
    const cut=await artifactCut(tx,w,b);
    const rows=await tx`select * from (${overrides(tx,w,cut,paths)}) resolved limit ${paths.length*3}`;
    const defaults=await shippedFiles(await realpath(c.owner!.providers.workspace));
    const content=[file.content];
    for (const path of paths) {
      const part=resolveParts(path,rows.filter(row=>row.path===path).map(row=>({
        layer:row.layer,mode:row.mode,off:row.off,content:row.content})),
        defaults.find(d=>d.path===path)?.content ?? defaults.find(d=>logicalPath(d.path)===path)?.content);
      if (!part || part.off) continue;
      const text=pinnedText(path,part.content,role);
      if (text) content.push(text);
    }
    return {...file,content:content.join("\n\n")};
  });
}
const referenceFilters=obj({sourceKind:opt(oneOf(["preset","loom_item","lumia_item","imported_codex","legacy_regex_pcre","legacy_regex_prompt"])),
  category:opt(str()),q:opt(str()),cursor:page.cursor,limit:page.limit});
const copyTarget={targetPath:file,layer:oneOf(["world","branch"]),branchId:opt(id),mode:opt(mode)};
const copyRequest=obj({...copyTarget,worldId:id,refId:id});
async function referenceList(c:Context,q:Static<typeof referenceFilters>) {
  const {sql,w,b}=c,limit=q.limit ?? 50;
  const cut=await artifactCut(sql,w,c.params.branchId ? b : "");
  const rows=await sql`select ref_id,world_id,source_kind,title,category,created_at,octet_length(content_md) as "byteSize"
    from rpe_v5.rpe_imported_reference where world_id=${w} and ref_id>${q.cursor ?? ""}
    ${q.sourceKind ? sql`and source_kind=${q.sourceKind}` : sql``}
    ${q.category!==undefined ? sql`and category=${q.category}` : sql``}
    ${q.q ? sql`and position(lower(${q.q}) in lower(title||' '||category||' '||content_md))>0` : sql``}
    order by ref_id limit ${limit+1}`;
  return slice(rows.map(wire),limit,r=>r.refId,cut?.seq ?? 0,cut?.realityId ?? "r1",cut?.asOfTurnSeq);
}
async function readReference(c:Context) {
  const {sql,w,params}=c;
  const row=one(await sql`select ref_id,world_id,source_kind,title,category,content_md,metadata_jsonb as metadata,created_at
    from rpe_v5.rpe_imported_reference where world_id=${w} and ref_id=${params.refId} limit 1`);
  const reference:ImportedReference={refId:row.ref_id,worldId:row.world_id,sourceKind:row.source_kind,title:row.title,
    category:row.category,contentMd:row.content_md,metadata:row.metadata,createdAt:Number(row.created_at)};
  return Response.json(reference);
}

export const fileRequestOp = defineAsyncOp({
  name:"system.files",moduleUrl:import.meta.url,plane:"worker-terminal",timeoutMs:30000,maxInputBytes:256*1024,memoryBudgetMiB:128,
  inputSchema:obj({connectionUrl:str(),root:str(),action:oneOf(["write","delete","merge","copy","notes"]),input:map(unknown())}),
  async fn({signal},{connectionUrl,root,action,input}) {
    const dir = await realpath(root);
    await using sql = createPostgresPool(connectionUrl,{max:1});
    return await sql.begin(async tx=>{
      signal.throwIfAborted();
      if (action==="copy") {
        if (!compile(copyRequest).check(input)) invalid();
        const {worldId,branchId,refId,targetPath,layer,mode}=input;
        if (!safePath(targetPath) || layer==="branch" && !branchId) invalid();
        const path=logicalPath(targetPath);
        await tx`select pg_advisory_xact_lock_shared(7245013)`;
        const row=one(await tx`select content_md from rpe_v5.rpe_imported_reference
          where world_id=${worldId} and ref_id=${refId} limit 1`);
        return update(tx,{worldId,branchId,layer,path,off:false,content:row.content_md,mode:mode ?? "append"},
          await shipped(dir,path),action);
      }
      const schema=action==="write" || action==="notes" ? write : action==="delete" ? deleteAsk() : merge;
      const q = input as FileAsk;
      if (!compile(schema).check(q) || !safePath(q.path)) invalid();
      return await update(tx,input as Static<typeof write>,await shipped(dir,q.path),action);
    });
  },
});
// Undo may restore a long prior supplement without routing its body through
// a bounded browser response. Reuse the same writer and the Undo revision.
export async function restoreSupplement(tx:TransactionSql,c:Context,method:string,body:Record<string,unknown>,seq:number,name:string) {
  const q=body as Static<typeof write>;
  if (!compile(method==="DELETE"?deleteAsk():write).check(body) || !isGuidanceDocument(q.path) ||
      q.worldId!==c.w || branchKey(c.w,q.branchId ?? "main")!==c.b) invalid();
  protectActionEffort(name,body);
  // Earlier receipts have only the layer, path and content revision. Require
  // a unique explicitly restored row when there is no artifact stamp.
  if (name==="guidance.restore_quarantined") {
    await lockDocument(tx,q.path);
    return (await reQuarantine(tx,q)).guidanceRevision;
  }
  const result=await update(tx,q,await shipped(await realpath(c.workspace ?? c.owner?.providers.workspace ?? missing()),q.path),
    method==="DELETE"?"delete":"write",seq);
  if (!("guidanceRevision" in result)) conflict();
  return result.guidanceRevision;
}
async function run(c:Context,action:Action,input:Record<string,unknown>) {
  if ("savepoint" in c.sql && (action==="write" || action==="delete")) return c.sql.begin(async tx=>{
    const q=input as Static<typeof write>;
    if (!safePath(q.path)) invalid();
    return update(tx,q,await shipped(await realpath(c.owner?.providers.workspace ?? c.workspace ?? missing()),q.path),action);
  });
  const result=await c.supervisor.dispatch(fileRequestOp,{connectionUrl:c.connectionUrl,root:c.owner!.providers.workspace,
    action,input},{signal:c.signal});
  if ("guidanceRevision" in result) await c.owner!.providers.invalidateGuidance(result.guidanceRevision);
  return result;
}
async function copyReference(c:Context,q:Omit<Static<typeof copyRequest>,"worldId"|"refId">) {
  const {worldId,refId,branchId}=c.params;
  if (branchId && q.branchId && branchId!==q.branchId) invalid();
  if (branchId && q.layer==="world") await branch(c.sql,{worldId,branchId:c.b});
  return run(c,"copy",{...q,worldId,refId,branchId:branchId ?? q.branchId});
}
async function storyFile(c:Context,path:string) {
  const row=await readScopedFile(c,{worldId:c.w,branchId:c.params.branchId,path,full:true});
  return Response.json({path,content:row.off ? "" : row.content,layer:row.layer,revision:row.revision,off:row.off,mode:row.mode});
}
const references=worldPath+"/imported-references",archive=branchPath+"/imported-reference";
const notes=branchPath+"/showrunner-notes";
async function deleteOverride(c:Context,q:Static<ReturnType<typeof deleteAsk>>) {
  if (!isGuidanceDocument(q.path) || q.layer==="shipped") invalid();
  const prior=await readScopedFile(c,{...q,full:true},"delete");
  if (q.expectedRevision && q.expectedRevision!==prior.revision) conflict();
  const target={...q,expectedRevision:prior.revision},path="/guidance/artifacts/content";
  const body={worldId:q.worldId,branchId:q.branchId,path:q.path,layer:q.layer,mode:prior.mode,
    content:prior.content,off:prior.off,expectedAbsent:true};
  const undo={path,method:"PUT",body};
  // A global editor with no branch has no branch journal. Return the same
  // absence-guarded inverse directly in that case.
  if (!q.worldId) return {...await run(c,"delete",target),undo};
  const h=await head(c,{}),name="guidance.delete_override";
  const image=(undo?:object):Delta & {name:string;undo?:object}=>({name,undo});
  const root=await realpath(c.owner?.providers.workspace ?? c.workspace ?? missing());
  let guidanceRevision:string|undefined;
  const result=await mutate(c.sql,await request(c,{expectedHeadSeq:h.n}),"mcp.change",async(tx,cut)=>{
    const deleted=await update(tx,target,await shipped(root,q.path),"delete",cut.seq);
    if (!("guidanceRevision" in deleted)) conflict();
    guidanceRevision=deleted.guidanceRevision;
    return {before:image(undo),after:image(),wordedSummary:"Removed the override for "+q.path};
  });
  if (guidanceRevision && !("savepoint" in c.sql)) await c.owner?.providers.invalidateGuidance(guidanceRevision);
  return {...result,deleted:q.path,layer:q.layer,guidanceRevision,undo:{
    path:"/worlds/"+c.w+"/branches/"+shortId(c.b)+"/receipts/"+result.receiptId+"/undo",
    method:"POST",body:{expectedHeadSeq:result.headSeq,realityId:h.r}}};
}
const documentRoutes=(base:string)=>[
  opsRoute("GET",base,list,(c,q)=>listFiles(c,q)),
  opsRoute("GET",base+"/content",read,async(c,q)=>{
    if (base==="/guidance/artifacts" && q.path!==studioPath && !isGuidanceDocument(q.path)) invalid("Choose a guidance file.");
    const result=await readScopedFile(c,q,true);
    return String(q.full)==="true" ? Response.json(result) : result;
  }),
  opsRoute("PUT",base+"/content",write,(c,q)=>{
    if (base==="/guidance/artifacts" && q.path!==studioPath && !isGuidanceDocument(q.path)) invalid("Choose a guidance file.");
    return run(c,"write",q);
  }),
  opsRoute("DELETE",base+"/content",deleteAsk(),(c,q)=>base==="/guidance/artifacts" ? deleteOverride(c,q) : run(c,"delete",q)),
];
const pins = { ...scope,path:file };
const pinRoles = Object.keys(SEAT_EPISTEMIC_MATRIX).map(name=>
  name==="Principal Character" ? "character" : name.toLowerCase().replaceAll(" ","-"));
const validation=obj({content:str(),path:opt(file),workflowId:opt(id)});
function validateWorkflow(q:Static<typeof validation>) {
  if (q.path && !workflowPath(q.path)) invalid();
  const result=parseWorkflow(q.content,q.workflowId ?? q.path?.slice(10,-3) ?? "draft");
  return {...result,workflowObligations:result.required};
}
const workflowQuery=obj({q:opt(str({maxLength:200})),limit:page.limit,cursor:page.cursor});
const builtIns=["auto","line","scene","production","skip","ruling"];
const workflowFile=(id:string)=>"workflows/"+id+".md";
const reserved=[...builtIns,"base-older","continue","delete","earlier","edited","group","growth","impersonate",
  "new","no-premise","prefill","request","revise","swipe","unplayed"].map(workflowFile);
// Only the immutable shipped basis is cached. Auto is a routing choice even
// without a shipped file. A user can suppress it like any other workflow.
const bases=new WeakMap<NonNullable<Context["owner"]>["providers"],Promise<Map<string,string|null>>>();
function workflowDefaults(c:Context) {
  const {providers}=c.owner!;
  const known=bases.get(providers);
  if (known) return known;
  const task=Promise.all(builtIns.map(workflowFile).map(async path=>
    [path,await shipped(providers.workspace,path)] as const)).then(rows=>new Map(rows));
  bases.set(providers,task);
  void task.catch(()=>bases.delete(providers));
  return task;
}
async function workflows(c:Context,q:Static<typeof workflowQuery>) {
  const {sql,w,b}=c,limit=q.limit ?? 25,term=q.q?.trim().toLowerCase() ?? "";
  const [cut,defaults]=await Promise.all([readCut(sql,{worldId:w,branchId:b}),workflowDefaults(c)]);
  const customCursor=q.cursor && !builtIns.includes(q.cursor);
  const after=customCursor ? workflowFile(q.cursor!) : "workflows/";
  const paths=customCursor ? [] : builtIns.slice(q.cursor ? builtIns.indexOf(q.cursor)+1 : 0)
    .filter(id=>id.includes(term)).map(workflowFile);
  // Seek just the workflow directory on each visible lineage slice, then
  // resolve the winning revisions (including branch resets) in one batch.
  const names=await sql<{path:string}[]>`with levels(layer,world_id,branch_id,max_seq) as (
      select 'global','','',null::bigint union all select 'world',${w},'',null
      union all select 'branch',${w},branch_id,max_seq from (${lineage(sql,cut)}) l
    )
    select distinct d.rel_path as path from levels l cross join lateral (
      select distinct a.rel_path from rpe_v5.rpe_guidance_artifact a
      where (a.layer,a.world_id,a.branch_id)=(l.layer,l.world_id,l.branch_id)
        and a.state_seq<=coalesce(l.max_seq,9223372036854775807)
        and a.rel_path>${after} and a.rel_path like 'workflows/%.md'
        and a.rel_path ~ '^workflows/[a-zA-Z0-9_.-]{1,128}[.]md$' and a.rel_path not like '%..%'
        and a.rel_path<>all(${reserved}::text[])
        ${term ? sql`and (position(${term} in lower(left(substr(a.rel_path,11),-3)))>0
          or position(${term} in regexp_replace(lower(left(substr(a.rel_path,11),-3)),'[-_]+',' ','g'))>0)` : sql``}
      order by a.rel_path limit ${limit+1}
    ) d order by path limit ${limit+1}`;
  paths.push(...names.slice(0,limit).map(row=>row.path));
  c.signal.throwIfAborted();
  const rows=paths.length ? await sql<(Part & {path:string})[]>`select path,layer,content,off,mode
    from (${overrides(sql,w,cut,paths)}) f limit ${3*paths.length}` : [];
  const byPath=Map.groupBy(rows,row=>row.path);
  const active=paths.flatMap(path=>{
    const id=path.slice(10,-3),custom=!builtIns.includes(id);
    const part=resolveParts(path,byPath.get(path) ?? [],defaults.get(path));
    if (part?.off || !part && id!=="auto") return [];
    const metadata=part && parseFrontmatter(part.content);
    if (metadata?.disabled) return [];
    const requiresOutline=id==="auto" || parseWorkflow(part!.content,id).required.some(r=>r.kind==="BeatOutline");
    const label=id.replace(/[-_]+/g," ").replace(/\b\w/g,ch=>ch.toUpperCase());
    const description=part?.layer==="shipped" || c.viewer.veilPolicy==="open" ?
      metadata?.header.summary ?? metadata?.header.when : undefined;
    const summary=typeof description==="string" && description.trim() ? description.trim() :
      id==="auto" ? "Let the Author choose the workflow." : requiresOutline ? "Requires a beat outline." : "No outline required.";
    return [{id,label,summary,requiresOutline,custom}];
  });
  const {items,nextCursor}=slice(active,limit,row=>row.id,cut.seq,cut.realityId);
  // Suppressed and deleted entries still advance a short or empty page.
  return {items,nextCursor:nextCursor ?? (names.length>limit ? names[limit-1].path.slice(10,-3) : null)};
}
export const fileRoutes:Route[] = [
  route("GET",branchPath+"/guidance/workflows","play",workflowQuery,workflows),
  ...["/guidance/workflows/validate",branchPath+"/guidance/workflows/validate"].map(path=>
    route("POST",path,"owner",validation,async (_,q)=>validateWorkflow(q),"main")),
  ...documentRoutes("/files"),...documentRoutes("/guidance/artifacts"),
  opsRoute("POST","/guidance/merge",merge,(c,q)=>run(c,"merge",q)),
  route("GET",branchPath+"/table-pact","play",empty,c=>storyFile(c,"BOUNDARIES.md")),
  opsRoute("GET",notes,empty,c=>storyFile(c,"SHOWRUNNER_NOTES.md")),
  opsRoute("PUT",notes,obj({content:str(),expectedRevision:opt(id),mode:opt(mode),off:opt(bool())}),
    (c,q)=>run(c,"notes",{...q,worldId:c.w,branchId:c.params.branchId,path:"SHOWRUNNER_NOTES.md",layer:"branch"})),
  opsRoute("GET",references,referenceFilters,referenceList),
  opsRoute("GET",references+"/:refId",empty,readReference),
  opsRoute("POST",references+"/:refId/copy-to-craft",obj(copyTarget),copyReference),
  opsRoute("GET",archive,referenceFilters,referenceList),
  opsRoute("POST",archive+"/:refId/copy-into-craft",obj(copyTarget),copyReference),
  opsRoute("GET","/files/pins",obj(pins),async ({sql},q)=>{
    const {w,b} = location(q);
    const assignments=await sql.begin(tx=>filePins(tx,w,b));
    return {path:q.path,roles:assignments.get(logicalPath(q.path)) ?? []};
  }),
  opsRoute("PUT","/files/pins",obj({...pins,roles:arr(id)}),async (c,q)=>{
    const {w,b} = location(q),roles = [...new Set(q.roles)];
    if (!safePath(q.path) || roles.some(role=>!pinRoles.includes(role))) invalid("Choose an installed seat role.");
    const revision=await c.sql.begin(async tx=>{
      if (effortDocument(q.path)) {
        await lockDocument(tx,q.path);
        await assertEffortUntouched(tx,q,await shipped(c.owner!.providers.workspace,q.path),"pin");
      }
      await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
        values(${b?"branch":w?"world":"global"},${w},${b},${"pin:"+logicalPath(q.path)},${tx.json(roles)})
        on conflict(scope,world_id,branch_id,key) do update set value=excluded.value`;
      return advanceSettingsRevision(tx);
    });
    await c.owner!.providers.invalidateGuidance(revision);
    return {path:q.path,roles,guidanceRevision:revision};
  }),
  ...["updates","conflicts"].flatMap(name=>[
    opsRoute("GET","/files/"+name,list,(c,q)=>listFiles(c,q,true)),
    opsRoute("POST","/files/"+name+"/resolve",merge,(c,q)=>run(c,"merge",q)),
  ]),
];
