// API §11.2b, CORE §§2.2, 2.3 and CONTRACT §8.9. Metadata first. No session opens on this plane.
import { arr, int, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { TransactionSql } from "postgres";
import { lineage, json, type Cut, type Database } from "../../kernel/cow/read";
import { advance, lockBranch } from "../../kernel/cow/write";
import { safePath } from "../../guidance/artifacts";
import { isShowrunner, MembraneForbiddenError } from "../../minds/tiers/access";
import { writePrivateDeskDoc, deletePrivateDeskDoc, readPrivateDeskDoc, listPrivateDeskDocs } from "../../minds/desk";
import { branch, conflict, head, id, invalid, missing, page, ref, route, seq, slice, type Context, type Route } from "../server/wire";

const windows=branch+"/windows",workspace=branch+"/workspace-files";
const path=str({minLength:1,maxLength:512});
const query=str({maxLength:256});
const number=union([seq,str({pattern:"^[0-9]{1,16}$"})]);
const directory=obj({limit:page.limit,cursor:opt(str({maxLength:1024})),q:opt(query),asOfStateSeq:page.asOfStateSeq});
const range=obj({byteOffset:opt(number),maxBytes:opt(number),partId:opt(path),revision:opt(number),q:opt(query),
  cursor:page.cursor,limit:page.limit});
const curate=obj({action:oneOf(["drop_entry","restore_entry","handoff","edit_part","replace_slice","archive_part"]),
  expectedRevision:seq,entryIds:opt(arr(int({minimum:1}))),partId:opt(path),text:opt(str()),byteOffset:opt(seq),byteLength:opt(seq)});
type RangeAsk=Static<typeof range>;
const visibility=oneOf(["company","shared_room","private_cast"]);
const fileFields={path,ownerSeatId:opt(id)};
const fileWrite={...fileFields,expectedStateSeq:seq,visibility:opt(visibility)};
type FileInput=Static<ReturnType<typeof writeSchema>>;
function writeSchema() {return obj({...fileWrite,content:str()});}
const ctx=(c:Context)=>withAbortSignal(c.signal,BACKGROUND_CONTEXT);
const digest=(text:string)=>new Bun.CryptoHasher("sha256").update(text).digest("hex");
const chunk=65536;

// Resolve tombstones before filtering. The catalog never selects archive payloads.
function artifacts(sql:Database,cut:Cut,desk:boolean,content=false,atPath?:string) {
  return sql`select * from (select distinct on(a.rel_path)
    a.rel_path,a.scope_kind,a.owner_seat_id,a.visibility,a.byte_size,a.state_seq,a.updated_at,a.is_cold_archive,
    a.cold_content_sha256,a.metadata_jsonb,a.deleted,a.housekeeping_checkpoint,a.world_id,a.branch_id
    ${content ? sql`,a.content_inline` : sql``}
    from (select ${cut.worldId}::text wid,branch_id bid,max_seq,ord from (${lineage(sql,cut)}) l
      ${desk ? sql`` : sql`union all select ${cut.worldId},'',9223372036854775807,-1
        union all select '','',9223372036854775807,-2`}) s
    join rpe_v5.rpe_workspace_artifact a on a.world_id=s.wid and a.branch_id=s.bid and a.state_seq<=s.max_seq
    where ${desk ? sql`a.scope_kind='window_desk'` : sql`a.scope_kind in ('branch','world','global')`}
      ${atPath ? sql`and a.rel_path=${atPath}` : sql``}
    order by a.rel_path,s.ord desc,a.state_seq desc) current where not deleted`;
}
function windowRows(sql:Database,cut:Cut,selection?:string) {
  const session=cut.rphSessionId;
  const numeric=Number(selection?.split(".")[1]);
  const doc=Number.isSafeInteger(numeric) ? numeric : -1;
  return sql`select 'desk.'||md5(rel_path) as "windowId",'desk.'||rel_path as cursor,
      'window_desk' as kind,coalesce(metadata_jsonb->>'title',rel_path) title,owner_seat_id as "ownerSeatId",
      metadata_jsonb->>'role' as role,state_seq::float8 as revision,byte_size::float8 as "byteSize",
      is_cold_archive as "isColdArchive",updated_at::float8 as "updatedAtMs",
      coalesce((metadata_jsonb->>'partCount')::int,1) as "partCount",rel_path as path,
      coalesce((metadata_jsonb->>'tokenEstimate')::float8,ceil(byte_size/4.0)) as "tokenEstimate",
      (metadata_jsonb->>'capacityTokens')::int as "capacityTokens"
    from (${artifacts(sql,cut,true)}) d
    ${selection ? sql`where 'desk.'||md5(rel_path)=${selection}` : sql``}
    union all
    select 'part.'||d.id,'part.'||lpad(d.id::text,20,'0'),d.kind,d.key_value,null,null,r.seq::float8,
      r.size::float8,r.size>262144,d.created_at::float8,1,null,ceil(r.size/4.0),null
    from rph_documents d cross join lateral (select seq,octet_length(content) as size from rph_document_revisions
      where session_id=d.session_id and document_id=d.id order by seq desc limit 1) r
    where d.session_id=${session} and d.kind='mux.artifact.part' and d.scope_kind='session' and d.retired_at is null
      ${selection ? sql`and d.id=${doc} and 'part.'||d.id=${selection}` : sql``}
    union all
    select 'seat.'||d.owner_id,'seat.'||lpad(d.owner_id::text,20,'0'),'standing',coalesce(r.actor->>'name',r.actor->>'id'),
      r.actor->>'id',r.actor->>'role',coalesce(t.id,0)::float8,coalesce(t.bytes,0)::float8,false,
      d.created_at::float8,coalesce(t.parts,0)::int,null,ceil(coalesce(t.bytes,0)/4.0),null
    from rph_documents d cross join lateral (select content::jsonb actor from rph_document_revisions
      where session_id=d.session_id and document_id=d.id and kind='base' order by seq desc limit 1) r
    left join lateral (select max(e.id) id,sum(octet_length(e.record)) bytes,count(*) parts from rph_entries e
      where e.session_id=d.session_id and e.conversation_id=d.owner_id and e.id>=coalesce((
        select head from rph_entries where session_id=d.session_id and conversation_id=d.owner_id and head is not null
        order by id desc limit 1),0)) t on true
    where d.session_id=${session} and d.kind='rph.actor.state' and d.scope_kind='conversation'
      and d.retired_at is null and r.actor->>'standing'='true'
      ${selection ? sql`and d.owner_id=${doc} and 'seat.'||d.owner_id=${selection}` : sql``}`;
}
async function catalog(c:Context,q:Static<typeof directory>) {
  const {sql}=c,{cut}=await head(c,q),limit=q.limit ?? 50;
  const rows=await sql`select * from (${windowRows(sql,cut)}) w where cursor>${q.cursor ?? ""}
    ${q.q ? sql`and strpos(lower(title),lower(${q.q}))>0` : sql``} order by cursor limit ${limit+1}`;
  return slice(rows,limit,r=>r.cursor,cut.seq,cut.realityId,cut.asOfTurnSeq);
}
async function target(c:Context,sql:Database,cut:Cut) {
  const rows=await sql`select * from (${windowRows(sql,cut,c.params.windowId)}) w limit 2`;
  if (rows.length!==1) missing();
  return rows[0];
}
function pageText(bytes:Uint8Array,start:number,totalBytes:number,max:number,seq:number) {
  let first=0;
  while (first<bytes.length && (bytes[first]&192)===128) first++;
  let end=Math.min(first+max,bytes.length);
  while (end>first && end<bytes.length && (bytes[end]&192)===128) end--;
  if (first===end && start+first<totalBytes) invalid("Increase the page size to include a whole character.");
  const sliceText=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes.subarray(first,end));
  return {sliceText,byteOffset:start+first,nextByteOffset:start+end<totalBytes ? start+end : null,totalBytes,seq};
}
async function deskPage(sql:Database,cut:Cut,name:string,offset:number,max:number) {
  const [d]=await sql`select cold_content_sha256,byte_size,state_seq,is_cold_archive,
    case when not is_cold_archive then substring(convert_to(content_inline,'UTF8') from ${offset+1} for ${max+7}) end as bytes
    from (${artifacts(sql,cut,true,true,name)}) a limit 1`;
  if (!d) missing();
  if (offset>Number(d.byte_size)) invalid();
  let data=d.bytes;
  if (d.is_cold_archive) {
    const rows=await sql`select substring(convert_to(payload_text,'UTF8') from greatest(1,${offset}::bigint-byte_start+1)::int
        for ${max+7}) bytes,byte_start,byte_end from rpe_v5.rpe_window_cold_chunk
      where world_id=${cut.worldId} and content_sha256=${d.cold_content_sha256}
      and byte_start>=${Math.max(0,offset-262144)} and byte_start<${offset+max+7} and byte_end>${offset}
      order by byte_start limit ${max+7}`;
    let next=offset;
    for (const row of rows) {
      if (Number(row.byte_start)>next || Number(row.byte_end)<=next) throw new Error("Cold archive range is incomplete");
      next=Number(row.byte_end);
    }
    if (next<Math.min(offset+max+7,Number(d.byte_size))) throw new Error("Cold archive range is incomplete");
    data=Buffer.concat(rows.map(r=>r.bytes));
  }
  return pageText(data,offset,Number(d.byte_size),max,Number(d.state_seq));
}
async function openWindow(c:Context,q:RangeAsk,detail:boolean) {
  const {cut}=await head(c,{}),meta=await target(c,c.sql,cut),plane=c.owner!.daemon.readPlane;
  const offset=Number(q.byteOffset ?? 0),max=Number(q.maxBytes ?? chunk);
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(max) || max<1 || max>chunk) invalid();
  if (q.revision!=null && Number(q.revision)!==meta.revision) conflict();
  const [kind,n]=c.params.windowId.split(".");
  if (kind==="seat") {
    if (q.partId) {
      const entry=Number(q.partId);
      if (!Number.isSafeInteger(entry) || entry<1 || entry>meta.revision) missing();
      // Use the selected conversation's ancestry bounds, including the head
      // marker, and page the durable record itself. Inventory previews are lossy.
      const sql=c.sql;
      const [record]=await sql`with recursive chain as (
        select id,record::jsonb->'parent' parent,${meta.revision}::bigint cap
        from rph_conversations where session_id=${cut.rphSessionId} and id=${Number(n)}
        union all
        select p.id,p.record::jsonb->'parent',least(s.cap,(s.parent->>'at')::bigint)
          from chain s join rph_conversations p on p.session_id=${cut.rphSessionId}
            and p.id=(s.parent->>'conversationId')::bigint
      ) select octet_length(e.record) size,substring(convert_to(e.record,'UTF8')
          from ${Math.min(1073741824,offset+1)} for ${max+7}) bytes
        from chain a join rph_entries e on e.session_id=${cut.rphSessionId} and e.conversation_id=a.id
          and e.id=${entry} and e.id<=a.cap
        where not exists(select 1 from chain s join rph_entries marker on marker.session_id=${cut.rphSessionId}
          and marker.conversation_id=s.id and marker.id<=s.cap where marker.head>e.id)
        limit 1`;
      if (!record) missing();
      if (offset>record.size) invalid();
      return pageText(record.bytes,offset,record.size,max,meta.revision);
    }
    const inventory=await plane.readContextInventory({id:cut.rphSessionId,conversationId:Number(n)},ctx(c)) ?? missing();
    if (!detail) invalid("Choose a window entry.");
    const limit=q.limit ?? 50;
    const items=inventory.items.filter(i=>i.entryId>Number(q.cursor ?? 0) && (!q.q || i.preview.toLowerCase().includes(q.q.toLowerCase())))
      .sort((a,b)=>a.entryId-b.entryId).slice(0,limit+1);
    return {meta:{...meta,capacityTokens:inventory.capacity,tokenEstimate:inventory.tokens},
      ...slice(items,limit,i=>String(i.entryId),cut.seq,cut.realityId)};
  }
  if (q.partId && q.partId!==meta.path && q.partId!==meta.title && q.partId!==meta.windowId) missing();
  const result=kind==="part" ? await plane.readDocumentSlice({id:cut.rphSessionId,documentId:Number(n),
    seq:meta.revision,byteOffset:offset,maxBytes:max},ctx(c)) ?? missing() :
    await deskPage(c.sql,cut,meta.path,offset,max);
  const hit=q.q ? result.sliceText.indexOf(q.q) : -1;
  const initialSlice={...result,...q.q && {matchByteOffset:hit<0 ? null :
    result.byteOffset+Buffer.byteLength(result.sliceText.slice(0,hit))}};
  return detail ? {meta,isColdArchive:meta.isColdArchive,...meta.isColdArchive && {badge:"Cold Archive (Paged View)"},initialSlice} : initialSlice;
}

type Artifact={path:string;ownerSeatId?:string|null;visibility:string;content:string;deleted?:boolean;
  metadata?:object;cold?:{hash:string;size:number}};
async function save(tx:TransactionSql,c:Context,cut:Cut,a:Artifact,desk:boolean) {
  const next=await advance(tx,{...ref(c),expectedHeadSeq:cut.headSeq,actorSeat:c.viewer.seatId ?? "owner"});
  const hash=a.cold?.hash ?? digest(a.content),size=a.cold?.size ?? Buffer.byteLength(a.content);
  await tx`insert into rpe_v5.rpe_workspace_artifact(world_id,branch_id,scope_kind,rel_path,state_seq,owner_seat_id,visibility,
    content_inline,cold_content_sha256,byte_size,is_cold_archive,housekeeping_checkpoint,content_sha256,metadata_jsonb,deleted,updated_at)
    values(${c.w},${c.b},${desk ? "window_desk" : "branch"},${a.path},${next.seq},${a.ownerSeatId ?? null},${a.visibility},
    ${a.content},${a.cold?.hash ?? null},${size},${!!a.cold},true,${hash},${json(tx,a.metadata ?? {})},${!!a.deleted},${Date.now()})`;
  return {stateSeq:next.seq,revision:next.seq,housekeepingCheckpoint:true,byteSize:size};
}

// Immutable archives share chunks by digest. Rebuild a changed archive incrementally,
// keeping at most a single source page and one replacement in the JS heap.
async function replaceRange(tx:TransactionSql,c:Context,cut:Cut,name:string,size:number,q:Static<typeof curate>) {
  if (q.text===undefined || q.byteOffset===undefined || q.byteLength===undefined || q.byteOffset+q.byteLength>size) invalid();
  const from=q.byteOffset,to=from+q.byteLength,addition=q.text;
  const hasher=new Bun.CryptoHasher("sha256");
  const temporary=crypto.randomUUID();
  let start=0,index=0;
  async function emit(text:string) {
    if (!text) return;
    hasher.update(text);
    const end=start+Buffer.byteLength(text);
    await tx`insert into rpe_v5.rpe_window_cold_chunk(world_id,content_sha256,chunk_index,byte_start,byte_end,payload_text)
      values(${c.w},${temporary},${index++},${start},${end},${text})`;
    start=end;
  }
  async function copy(begin:number,stop:number) {
    let pos=begin;
    while (pos<stop) {
      c.signal.throwIfAborted();
      const p=await deskPage(tx,cut,name,pos,Math.min(chunk,stop-pos));
      if (p.byteOffset!==pos) invalid("Select whole characters.");
      await emit(p.sliceText);
      pos+=Buffer.byteLength(p.sliceText);
    }
  }
  await copy(0,from);
  const bytes=Buffer.from(addition);
  for (let i=0;i<bytes.length;) {
    const page=pageText(bytes.subarray(i,i+chunk+7),i,bytes.length,chunk,0);
    await emit(page.sliceText);
    i=page.nextByteOffset ?? bytes.length;
  }
  await copy(to,size);
  const hash=hasher.digest("hex");
  const cold=start>262144;
  if (cold) {
    await tx`select pg_advisory_xact_lock(12,hashtext(${hash}))`;
    await tx`insert into rpe_v5.rpe_window_cold_chunk(world_id,content_sha256,chunk_index,byte_start,byte_end,payload_text)
      select world_id,${hash},chunk_index,byte_start,byte_end,payload_text from rpe_v5.rpe_window_cold_chunk
      where world_id=${c.w} and content_sha256=${temporary} and not exists(
        select 1 from rpe_v5.rpe_window_cold_chunk where world_id=${c.w} and content_sha256=${hash} limit 1)`;
  }
  const [inline]=cold ? [] : await tx`select string_agg(payload_text,'' order by chunk_index) body
    from rpe_v5.rpe_window_cold_chunk where world_id=${c.w} and content_sha256=${temporary}`;
  await tx`delete from rpe_v5.rpe_window_cold_chunk where world_id=${c.w} and content_sha256=${temporary}`;
  return {content:inline?.body ?? "",cold:cold ? {hash,size:start} : undefined};
}
async function curateWindow(c:Context,q:Static<typeof curate>) {
  if (c.params.windowId.startsWith("seat.")) {
    const {cut}=await head(c,{}),meta=await target(c,c.sql,cut);
    if (q.expectedRevision!==meta.revision) conflict();
    if (q.action!=="drop_entry" && q.action!=="restore_entry" && q.action!=="handoff") invalid();
    if (q.action==="handoff" ? !q.text?.trim() : !q.entryIds?.length) invalid();
    const result=await c.owner!.daemon.readPlane.curateWindowDirect({id:cut.rphSessionId,
      conversationId:Number(c.params.windowId.split(".")[1]),expectedHeadEntryId:q.expectedRevision,
      action:q.action==="drop_entry" ? "let_go" : q.action==="restore_entry" ? "bring_back" : "handoff",
      text:q.text,entryIds:q.entryIds,housekeepingCheckpoint:true},ctx(c));
    if (!result.ok) conflict();
    return {...result,revision:result.newHeadEntryId,housekeepingCheckpoint:true};
  }
  return c.sql.begin(async tx=>{
    await lockBranch(tx,ref(c));
    const {cut}=await head(c,{},tx),meta=await target(c,tx,cut);
    if (meta.revision!==q.expectedRevision) conflict();
    if (meta.isColdArchive && q.action==="edit_part") return Response.json({error:{
      code:"cold_archive_pull_refused",message:"Edit a page of this archive instead."}},{status:422});
    if (q.action==="edit_part" && q.text!==undefined && Buffer.byteLength(q.text)>262144)
      invalid("Use a range replacement to create a paged archive.");
    if (!meta.path || q.partId && q.partId!==meta.path && q.partId!==meta.windowId) invalid();
    const [d]=await tx`select visibility,metadata_jsonb from (${artifacts(tx,cut,true,false,meta.path)}) d limit 1`;
    const patch=q.action==="replace_slice" ? await replaceRange(tx,c,cut,meta.path,meta.byteSize,q) :
      q.action==="archive_part" ? {content:"",deleted:true} :
      q.action==="edit_part" && q.text!==undefined ? {content:q.text} : invalid();
    return save(tx,c,cut,{path:meta.path,visibility:d.visibility,ownerSeatId:meta.ownerSeatId,metadata:d.metadata_jsonb,...patch},true);
  });
}

function privateKey(c:Context,ownerSeatId?:string) {
  if (!ownerSeatId && isShowrunner(c.viewer)) return;
  const actorId=(ownerSeatId ?? c.viewer.seatId)?.replace(/^character:/,"");
  if (!actorId) throw new MembraneForbiddenError();
  return {...ref(c),actorId,callerPrincipal:{...c.viewer,branchId:c.b},veilState:c.viewer.veilPolicy};
}
const tree=obj({ownerSeatId:opt(id),q:opt(query),limit:page.limit,cursor:page.cursor,asOfStateSeq:page.asOfStateSeq});
async function files(c:Context,q:Static<typeof tree>) {
  const {cut}=await head(c,q),key=privateKey(c,q.ownerSeatId),limit=q.limit ?? 50;
  if (key) {
    const rows=await listPrivateDeskDocs(c.sql,{...key,asOfStateSeq:cut.seq,afterPath:q.cursor,limit:Math.min(limit+1,200)});
    const values=rows.slice(0,limit).filter(r=>!q.q || r.docPath.includes(q.q)).map(r=>({
      path:r.docPath,visibility:"private_cast",ownerSeatId:key.actorId,byteSize:r.bytes,stateSeq:r.stateSeq}));
    return {items:values,nextCursor:rows.length>limit || rows.length===200 ? rows[limit-1].docPath : null,asOfStateSeq:cut.seq};
  }
  const rows=await c.sql`select rel_path path,scope_kind as "scopeKind",visibility,owner_seat_id as "ownerSeatId",
    byte_size::float8 as "byteSize",state_seq::float8 as "stateSeq",updated_at::float8 as "updatedAtMs",
    housekeeping_checkpoint as "housekeepingCheckpoint" from (${artifacts(c.sql,cut,false)}) a
    where rel_path>${q.cursor ?? ""} ${q.q ? c.sql`and strpos(lower(rel_path),lower(${q.q}))>0` : c.sql``}
    order by rel_path limit ${limit+1}`;
  return slice(rows,limit,r=>r.path,cut.seq,cut.realityId);
}
async function readFile(c:Context,q:{path:string;ownerSeatId?:string;asOfStateSeq?:number}) {
  if (!safePath(q.path)) invalid();
  const {cut}=await head(c,q),key=privateKey(c,q.ownerSeatId);
  if (key) {
    const doc=await readPrivateDeskDoc(c.sql,{...key,docPath:q.path,asOfStateSeq:cut.seq}) ?? missing();
    return {path:q.path,ownerSeatId:key.actorId,visibility:"private_cast",stateSeq:doc.stateSeq,content:doc.contentMd,housekeepingCheckpoint:true};
  }
  const [file]=await c.sql`select rel_path path,visibility,owner_seat_id as "ownerSeatId",content_inline content,
    state_seq::float8 as "stateSeq",housekeeping_checkpoint as "housekeepingCheckpoint"
    from (${artifacts(c.sql,cut,false,true,q.path)}) a limit 1`;
  return file ?? missing();
}
async function writeFile(c:Context,q:FileInput|Omit<FileInput,"content">) {
  if (!safePath(q.path)) invalid();
  const key=privateKey(c,q.ownerSeatId),deleted=!("content" in q);
  if ((key && q.visibility && q.visibility!=="private_cast") || (!key && q.visibility==="private_cast")) throw new MembraneForbiddenError();
  return c.sql.begin(async tx=>{
    await lockBranch(tx,ref(c));
    const {cut}=await head(c,{},tx);
    const [row]=key ? [] : await tx`select state_seq,visibility,metadata_jsonb from (${artifacts(tx,cut,false,false,q.path)}) a limit 1`;
    const desk=key && await readPrivateDeskDoc(tx,{...key,docPath:q.path});
    if (!key && (row?.visibility==="private_cast" || q.path.startsWith("cast/"))) throw new MembraneForbiddenError();
    if (Number(desk?.stateSeq ?? row?.state_seq ?? 0)!==q.expectedStateSeq || deleted && !desk && !row) conflict();
    const content="content" in q ? q.content : "";
    const result=await save(tx,c,cut,{path:key ? "cast/"+key.actorId+"/"+q.path : q.path,content,deleted,
      ownerSeatId:key?.actorId,visibility:key ? "private_cast" : q.visibility ?? row?.visibility ?? "company",
      metadata:row?.metadata_jsonb},false);
    if (key) {
      const input={...key,docPath:q.path,turnSeq:cut.headTurnSeq};
      if (deleted) await deletePrivateDeskDoc(tx,input);
      else await writePrivateDeskDoc(tx,{...input,contentMd:content});
    }
    return result;
  });
}
export const windowsWorkspaceRoutes:Route[]=[
  route("GET",windows,"owner",directory,catalog),
  route("GET",windows+"/:windowId","owner",range,(c,q)=>openWindow(c,q,true)),
  route("GET",windows+"/:windowId/slice","owner",range,(c,q)=>openWindow(c,q,false)),
  route("POST",windows+"/:windowId/curate","owner",curate,curateWindow,"main"),
  route("GET",workspace,"play",tree,files),
  route("GET",workspace+"/content","play",obj({...fileFields,asOfStateSeq:page.asOfStateSeq}),readFile),
  route("PUT",workspace+"/content","play",writeSchema(),writeFile,"main"),
  route("DELETE",workspace+"/content","play",obj(fileWrite),writeFile,"main"),
];
