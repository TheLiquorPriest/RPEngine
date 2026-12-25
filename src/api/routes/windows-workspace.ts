// API §11.2b, CORE §§2.2, 2.3 and CONTRACT §8.9. Metadata first. No session opens on this plane.
import { arr, bool, compile, int, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { TransactionSql } from "postgres";
import { lineage, json, type Cut, type Database } from "../../kernel/cow/read";
import { advance, lockBranch } from "../../kernel/cow/write";
import { safePath } from "../../guidance/artifacts";
import { pov } from "../server/blueprint";
import { isShowrunner, lineage as mindLineage, MembraneForbiddenError } from "../../minds/tiers/access";
import { writePrivateDeskDoc, deletePrivateDeskDoc, readPrivateDeskDoc, authorizeRead, documents } from "../../minds/desk";
import { branch, conflict, head, id, invalid, missing, page, ref, route, seq, slice, type Context, type Route } from "../server/wire";

const windows=branch+"/windows",workspace=branch+"/workspace-files";
const path=str({minLength:1,maxLength:512});
const query=str({maxLength:256});
const number=union([seq,str({pattern:"^[0-9]{1,16}$"})]);
const directory=obj({limit:page.limit,cursor:opt(str({maxLength:1024})),q:opt(query),asOfStateSeq:page.asOfStateSeq});
const range=obj({byteOffset:opt(number),maxBytes:opt(number),partId:opt(path),revision:opt(number),q:opt(query),
  cursor:page.cursor,limit:page.limit});
const curate=obj({action:oneOf(["drop_entry","restore_entry","handoff","edit_part","replace_slice","archive_part"]),
  expectedRevision:seq,entryIds:opt(arr(int({minimum:1}))),partId:opt(path),text:opt(str()),byteOffset:opt(seq),byteLength:opt(seq),
  housekeepingCheckpoint:opt(bool())});
type RangeAsk=Static<typeof range>;
const visibility=oneOf(["company","shared_room","private_cast"]);
const fileFields={path,ownerSeatId:opt(id)};
const fileWrite={...fileFields,expectedStateSeq:seq,visibility:opt(visibility),housekeepingCheckpoint:opt(bool())};
type FileInput=Static<ReturnType<typeof writeSchema>>;
function writeSchema() {return obj({...fileWrite,content:str()});}
const ctx=(c:Context)=>withAbortSignal(c.signal,BACKGROUND_CONTEXT);
const digest=(text:string)=>new Bun.CryptoHasher("sha256").update(text).digest("hex");
const chunk=65536;

// Resolve tombstones before filtering. The catalog never selects archive payloads.
function artifacts(sql:Database,cut:Cut,desk:boolean,content=false,atPath?:string,tombstones=false) {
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
    order by a.rel_path,s.ord desc,a.state_seq desc) current ${tombstones ? sql`` : sql`where not deleted`}`;
}
// A migrated desk is one ordered collection, even if it also has an RPH mirror.
function deskParts(sql:Database,cut:Cut,tombstones=false) {
  return sql`select * from (select d.*,max(state_seq) over(partition by win) win_rev
    from (select a.*,aliases.legacy,coalesce(aliases.canonical,nullif(metadata_jsonb->>'windowName',''),
      case when rel_path like 'windows/%/parts/%' then split_part(substr(rel_path,9),'/parts/',1)
        when rel_path like 'windows/%/%' then split_part(rel_path,'/',2)
        when rel_path like '%/parts/%' then split_part(rel_path,'/parts/',1) end,rel_path) win,
    coalesce(metadata_jsonb->>'partName',rel_path) part,
    case when metadata_jsonb->>'order' ~ '^[0-9]+$' then (metadata_jsonb->>'order')::numeric end pos
    from (${artifacts(sql,cut,true,false,undefined,true)}) a
    left join (values ('author/notebook','author-notebook'),('gm/table','gm-table'),
      ('stage-director/tables','stage-director-tables'),('clerk/desk','clerk-desk')) aliases(legacy,canonical)
      on case when nullif(metadata_jsonb->>'windowName','') is not null
        then metadata_jsonb->>'windowName' in (aliases.legacy,aliases.canonical)
        else starts_with(rel_path,'windows/'||aliases.legacy||'/') or starts_with(rel_path,aliases.legacy||'/parts/')
          or starts_with(rel_path,'windows/'||aliases.canonical||'/') end) d) revisions
    ${tombstones ? sql`` : sql`where not deleted`}`;
}
export function deskRevisions(sql:Database,cut:Cut,names:readonly string[]) {
  return sql`select win,max(win_rev)::float8 revision from (${deskParts(sql,cut)}) p
    where win=any(${[...names]}::text[]) group by win limit ${names.length}`;
}
function windowRows(sql:Database,cut:Cut,selection?:string,revision?:number) {
  const session=cut.rphSessionId;
  const numeric=Number(selection?.split(".")[1]);
  const doc=Number.isSafeInteger(numeric) ? numeric : -1;
  // Retain the real tip for range validation, but size only the parts or
  // entries belonging to this snapshot. Catalog and curation use the tip.
  const partCap=selection?.startsWith("part.") ? revision : undefined;
  const seatCap=selection?.startsWith("seat.") ? revision : undefined;
  // Campaign hydration hashes the original name. Match both spellings and
  // their UUID mirrors while keeping the source path intact for byte reads.
  return sql`with desk as (${deskParts(sql,cut,true)}), spellings as (
    select world_id,branch_id,win from desk
    union select world_id,branch_id,legacy from desk where legacy is not null
  ), names as (
    select win,encode(sha256(convert_to('['||to_json(world_id)::text||','||to_json(branch_id)::text||','||
      to_json(win)::text||']','UTF8')),'hex') h from spellings
  ), mirrors as (
    select 'window-'||substr(h,1,8)||'-'||substr(h,9,4)||'-5'||substr(h,14,3)||'-a'||substr(h,18,3)||'-'||substr(h,21,12) artifact
    from names union select win from names
  ), mux as (
    select split_part(d.key_value,':',1) artifact,d.id,d.created_at,r.seq,
      ${partCap===undefined ? sql`r.size` : sql`case when r.seq<=${partCap} then r.size else (
        select octet_length(content) from rph_document_revisions where session_id=d.session_id
          and document_id=d.id and seq<=${partCap} order by seq desc limit 1) end`} as size
    from rph_documents d cross join lateral (select seq,octet_length(content) as size from rph_document_revisions
      where session_id=d.session_id and document_id=d.id order by seq desc limit 1) r
    where d.session_id=${session} and d.kind='mux.artifact.part' and d.scope_kind='session' and d.retired_at is null
      ${selection ? sql`and split_part(d.key_value,':',1)=(select split_part(key_value,':',1) from rph_documents
        where session_id=${session} and id=${doc} and kind='mux.artifact.part')` : sql``}
      and not exists(select from mirrors where artifact=split_part(d.key_value,':',1))
  )
    select 'desk.'||md5(win) as "windowId",'desk.'||win as cursor,'window_desk' as kind,
      coalesce(min(metadata_jsonb->>'title'),win) title,min(owner_seat_id) as "ownerSeatId",
      min(metadata_jsonb->>'role') as role,max(win_rev)::float8 as revision,sum(byte_size)::float8 as "byteSize",
      bool_or(is_cold_archive) as "isColdArchive",max(updated_at)::float8 as "updatedAtMs",
      count(*)::int as "partCount",win as path,
      sum(coalesce((metadata_jsonb->>'tokenEstimate')::float8,ceil(byte_size/4.0))) as "tokenEstimate",
      max((metadata_jsonb->>'capacityTokens')::int) as "capacityTokens"
    from desk where not deleted ${selection ? sql`and 'desk.'||md5(win)=${selection}` : sql``} group by win
    union all
    select 'part.'||min(id),'part.'||lpad(min(id)::text,20,'0'),'mux.artifact.part',artifact,null,null,max(seq)::float8,
      sum(size)::float8,bool_or(size>262144),(max(created_at) filter(where size is not null))::float8,
      count(size)::int,null,ceil(sum(size)/4.0),null
    from mux group by artifact ${selection ? sql`having min(id)=${doc} and 'part.'||min(id)=${selection}` : sql``}
    union all
    select 'seat.'||d.owner_id,'seat.'||lpad(d.owner_id::text,20,'0'),'standing',coalesce(r.actor->>'name',r.actor->>'id'),
      r.actor->>'id',r.actor->>'role',coalesce(t.id,0)::float8,coalesce(t.bytes,0)::float8,false,
      d.created_at::float8,coalesce(t.parts,0)::int,null,ceil(coalesce(t.bytes,0)/4.0),null
    from rph_documents d cross join lateral (select content::jsonb actor from rph_document_revisions
      where session_id=d.session_id and document_id=d.id and kind='base' order by seq desc limit 1) r
    left join lateral (select ${seatCap===undefined ? sql`max(e.id)` : sql`(select id from rph_entries
        where session_id=d.session_id and conversation_id=d.owner_id order by id desc limit 1)`} id,
      sum(octet_length(e.record)) bytes,count(*) parts from rph_entries e
      where e.session_id=d.session_id and e.conversation_id=d.owner_id
        ${seatCap===undefined ? sql`` : sql`and e.id<=${seatCap}`} and e.id>=coalesce((
        select head from rph_entries where session_id=d.session_id and conversation_id=d.owner_id and head is not null
        ${seatCap===undefined ? sql`` : sql`and id<=${seatCap}`}
        order by id desc limit 1),0)) t on true
    where d.session_id=${session} and d.kind='rph.actor.state' and d.scope_kind='conversation'
      and d.retired_at is null and r.actor->>'standing'='true'
      ${selection ? sql`and d.owner_id=${doc} and 'seat.'||d.owner_id=${selection}` : sql``}`;
}
async function catalog(c:Context,q:Static<typeof directory>) {
  const {sql}=c,{cut}=await head(c,q),limit=q.limit ?? 50;
  const rows=await sql`select * from (${windowRows(sql,cut)}) w where cursor>${q.cursor ?? ""}
    ${q.q ? sql`and (strpos(lower(title),lower(${q.q}))>0 or strpos(lower(path),lower(${q.q}))>0)` : sql``} order by cursor limit ${limit+1}`;
  return slice(rows,limit,r=>r.cursor,cut.seq,cut.realityId,cut.asOfTurnSeq);
}
async function target(c:Context,sql:Database,cut:Cut,revision?:number) {
  const rows=await sql`select * from (${windowRows(sql,cut,c.params.windowId,revision)}) w limit 2`;
  if (!rows.length && cut.seq===0 && cut.headSeq>0) conflict();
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
async function chooseDeskPart(sql:Database,cut:Cut,win:string,partId?:string) {
  const [part]=await sql`select rel_path,part,byte_size,is_cold_archive,cold_content_sha256,owner_seat_id from (${deskParts(sql,cut)}) d
    where win=${win} ${partId ? sql`and (part=${partId} or rel_path=${partId})` : sql``}
    order by pos,rel_path limit 1`;
  return part ?? missing();
}

// Live panes use a single revision and a byte cursor over the ordered desk.
export async function deskPane(sql:Database,cut:Cut,win:string,offset:number,revision?:number) {
  if (revision!==undefined && (revision<0 || revision>cut.seq)) conflict();
  const viewCut=revision===undefined ? cut : {...cut,seq:revision};
  const [row]=await sql`select * from (select rel_path,byte_size,
      sum(byte_size) over(order by pos,rel_path) as stop,sum(byte_size) over() as total,max(win_rev) over() rev
    from (${deskParts(sql,viewCut)}) p where win=${win}) d
    where stop>${offset} or stop=total and total=${offset} order by stop limit 1`;
  if (!row && revision===0 && cut.seq>0) conflict();
  if (!row) missing();
  const rev=revision ?? Number(row.rev),base=Number(row.stop)-Number(row.byte_size),totalBytes=Number(row.total);
  const p=await deskPage(sql,viewCut,row.rel_path,offset-base,chunk);
  return {...p,windowId:win,revision:rev,seq:rev,totalBytes,byteOffset:base+p.byteOffset,
    nextByteOffset:p.nextByteOffset!==null ? base+p.nextByteOffset : Number(row.stop)<totalBytes ? Number(row.stop) : null};
}

type Page=Awaited<ReturnType<typeof deskPage>>;
// Seek on the archive range index and compare bytes in PostgreSQL. A match
// may need the first needle.length-1 bytes of several following short chunks.
async function coldMatch(c:Context,hash:string,offset:number,needle:Buffer) {
  let from=Math.max(0,offset-262144);
  for (;;) {
    c.signal.throwIfAborted();
    const page=await c.sql`with chunks as materialized (
      select byte_start,byte_end,payload_text from rpe_v5.rpe_window_cold_chunk
      where world_id=${c.w} and content_sha256=${hash} and byte_start>=${from} and byte_end>${offset}
      order by byte_start limit 16)
      select d.byte_start,d.byte_end,greatest(d.byte_start,${offset}::bigint) as base,
        position(${needle}::bytea in substring(convert_to(d.payload_text,'UTF8')
          from greatest(1,${offset}::bigint-d.byte_start+1)::int) || coalesce((
            select string_agg(substring(convert_to(n.payload_text,'UTF8') from 1
                for (d.byte_end+${needle.length-1}-n.byte_start)::int),''::bytea order by n.byte_start)
            from rpe_v5.rpe_window_cold_chunk n where n.world_id=${c.w} and n.content_sha256=${hash}
              and n.byte_start>=d.byte_end and n.byte_start<d.byte_end+${needle.length-1}
          ),''::bytea)) as hit from chunks d order by d.byte_start limit 16`;
    for (const row of page) {
      if (Number(row.byte_start)>Math.max(from,offset)) throw new Error("Cold archive range is incomplete");
      if (row.hit) return Number(row.base)+Number(row.hit)-1;
      from=Number(row.byte_end);
    }
    if (page.length<16) return null;
  }
}

async function searchPages(c:Context,read:(offset:number,max:number)=>Promise<Page>,offset:number,max:number,q?:string,coldHash?:string) {
  const initial=await read(offset,max);
  if (!q) return initial;
  const needle=Buffer.from(q);
  if (coldHash) {
    const matchByteOffset=await coldMatch(c,coldHash,initial.byteOffset,needle);
    const found=matchByteOffset!==null && !initial.sliceText.includes(q) ? await read(matchByteOffset,max) : initial;
    return {...found,matchByteOffset};
  }
  let tail=Buffer.alloc(0),page=initial;
  for (;;) {
    c.signal.throwIfAborted();
    const bytes=Buffer.concat([tail,Buffer.from(page.sliceText)]),hit=bytes.indexOf(needle);
    if (hit>=0) {
      const matchByteOffset=page.byteOffset-tail.length+hit;
      return {...(page===initial ? initial : await read(matchByteOffset,max)),matchByteOffset};
    }
    if (page.nextByteOffset===null) return {...initial,matchByteOffset:null};
    tail=bytes.subarray(Math.max(0,bytes.length-needle.length+1));
    page=await read(page.nextByteOffset,chunk);
  }
}

async function openWindow(c:Context,q:RangeAsk,detail:boolean) {
  const {cut}=await head(c,{}),plane=c.owner!.daemon.readPlane;
  const offset=Number(q.byteOffset ?? 0),max=Number(q.maxBytes ?? chunk);
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(max) || max<1 || max>chunk) invalid();
  const [kind,n]=c.params.windowId.split(".");
  // Only a desk uses the branch state clock. Resolve its name and tombstones
  // at the pin too, even if the last part has since been archived.
  const requested=q.revision==null ? undefined : Number(q.revision);
  if (requested!==undefined && (requested<0 || kind==="desk" && requested>cut.seq)) conflict();
  // A zero-turn import can have real desk parts at state zero. Resolve
  // those parts at the pin even after a later turn advances the branch.
  const viewCut=kind==="desk" && requested!==undefined ? {...cut,seq:requested} : cut;
  const meta=await target(c,c.sql,viewCut,detail ? requested : undefined);
  if (kind!=="desk" && requested!==undefined && (requested>meta.revision || requested===0 && meta.revision>0)) conflict();
  const revision=requested ?? meta.revision;
  if (kind==="seat") {
    if (q.partId) {
      const entry=Number(q.partId);
      if (!Number.isSafeInteger(entry) || entry<1 || entry>revision) missing();
      // Use the selected conversation's ancestry bounds, including the head
      // marker, and page the durable record itself. Inventory previews are lossy.
      const sql=c.sql;
      const [record]=await sql`with recursive chain as (
        select id,record::jsonb->'parent' parent,${revision}::bigint cap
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
      return pageText(record.bytes,offset,record.size,max,revision);
    }
    if (!detail) invalid("Choose a window entry.");
    const inventory=await plane.readContextInventory({id:cut.rphSessionId,conversationId:Number(n)},ctx(c)) ?? missing();
    const limit=q.limit ?? 50,cursor=Number(q.cursor ?? 0),term=q.q?.toLowerCase();
    // The read plane orders entries by ascending ID. Seek past the cursor
    // and stop at the pin or the first matching entry beyond this page.
    const entries=inventory.items;
    let start=0,end=entries.length;
    while (start<end) {
      const mid=Math.floor((start+end)/2);
      if (entries[mid].entryId<=cursor) start=mid+1;
      else end=mid;
    }
    const items=[];
    for (let i=start;i<entries.length && items.length<=limit;i++) {
      const item=entries[i];
      if (requested!==undefined && item.entryId>requested) break;
      if (!term || item.preview.toLowerCase().includes(term)) items.push(item);
    }
    // A newer inventory's total includes messages outside the pin. Use
    // the same capped byte estimate as the window directory in that case.
    const tokenEstimate=requested!==undefined && (entries.at(-1)?.entryId ?? 0)>requested ? meta.tokenEstimate : inventory.tokens;
    return {meta:{...meta,revision,capacityTokens:inventory.capacity,tokenEstimate},
      ...slice(items,limit,i=>String(i.entryId),cut.seq,cut.realityId,cut.asOfTurnSeq)};
  }
  const partId=q.partId===meta.windowId ? undefined : q.partId;
  let read:(start:number,size:number)=>Promise<Page>,coldHash:string|undefined;
  if (kind==="part") {
    const [doc]=await c.sql`select d.id,r.seq from rph_documents d cross join lateral (select seq from rph_document_revisions
      where session_id=d.session_id and document_id=d.id and seq<=${revision} order by seq desc limit 1) r
      where d.session_id=${cut.rphSessionId} and d.kind='mux.artifact.part' and d.scope_kind='session'
        and d.retired_at is null and split_part(d.key_value,':',1)=${meta.title}
        ${partId ? c.sql`and d.key_value=${meta.title+":"+partId}` : c.sql`and d.id=${Number(n)}`} limit 1`;
    if (!doc) missing();
    read=async(byteOffset,maxBytes)=>await plane.readDocumentSlice({id:cut.rphSessionId,documentId:Number(doc.id),
      seq:Number(doc.seq),byteOffset,maxBytes},ctx(c)) ?? missing();
  } else {
    const part=await chooseDeskPart(c.sql,viewCut,meta.path,partId);
    if (part.is_cold_archive) coldHash=part.cold_content_sha256;
    meta.partId=part.part;
    meta.relPath=part.rel_path;
    read=(start,size)=>deskPage(c.sql,viewCut,part.rel_path,start,size);
    if (detail) {
      const limit=q.limit ?? 50;
      const rows=await c.sql`select part as "partId",rel_path path,byte_size::float8 as "byteSize",is_cold_archive as "isColdArchive"
        from (${deskParts(c.sql,viewCut)}) d where win=${meta.path} and rel_path>${q.cursor ?? ""}
        order by rel_path limit ${limit+1}`;
      const parts=slice(rows,limit,p=>p.path,viewCut.seq,viewCut.realityId);
      meta.parts=parts.items;
      meta.nextCursor=parts.nextCursor;
    }
  }
  const initialSlice=await searchPages(c,read,offset,max,q.q,coldHash);
  return detail ? {meta:{...meta,revision},isColdArchive:meta.isColdArchive,
    ...meta.isColdArchive && {badge:"Cold Archive (Paged View)"},initialSlice} : initialSlice;
}

type Artifact={path:string;ownerSeatId?:string|null;visibility:string;content:string;deleted?:boolean;
  metadata?:object;cold?:{hash:string;size:number};housekeepingCheckpoint?:boolean};
async function save(tx:TransactionSql,c:Context,cut:Cut,a:Artifact,desk:boolean) {
  const next=await advance(tx,{...ref(c),expectedHeadSeq:cut.headSeq,actorSeat:c.viewer.seatId ?? "owner"});
  const hash=a.cold?.hash ?? digest(a.content),size=a.cold?.size ?? Buffer.byteLength(a.content);
  const checkpoint=a.housekeepingCheckpoint ?? true;
  await tx`insert into rpe_v5.rpe_workspace_artifact(world_id,branch_id,scope_kind,rel_path,state_seq,owner_seat_id,visibility,
    content_inline,cold_content_sha256,byte_size,is_cold_archive,housekeeping_checkpoint,content_sha256,metadata_jsonb,deleted,updated_at)
    values(${c.w},${c.b},${desk ? "window_desk" : "branch"},${a.path},${next.seq},${a.ownerSeatId ?? null},${a.visibility},
    ${a.content},${a.cold?.hash ?? null},${size},${!!a.cold},${checkpoint},${hash},${json(tx,a.metadata ?? {})},${!!a.deleted},${Date.now()})`;
  return {stateSeq:next.seq,revision:next.seq,housekeepingCheckpoint:checkpoint,byteSize:size};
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
    const checkpoint=q.housekeepingCheckpoint ?? true;
    const result=await c.owner!.daemon.readPlane.curateWindowDirect({id:cut.rphSessionId,
      conversationId:Number(c.params.windowId.split(".")[1]),expectedHeadEntryId:q.expectedRevision,
      action:q.action==="drop_entry" ? "let_go" : q.action==="restore_entry" ? "bring_back" : "handoff",
      text:q.text,entryIds:q.entryIds,housekeepingCheckpoint:checkpoint},ctx(c));
    if (!result.ok) conflict();
    return {...result,revision:result.newHeadEntryId,housekeepingCheckpoint:checkpoint};
  }
  return c.sql.begin(async tx=>{
    await lockBranch(tx,ref(c));
    const {cut}=await head(c,{},tx),meta=await target(c,tx,cut);
    if (meta.revision!==q.expectedRevision) conflict();
    if (!meta.path || meta.partCount>1 && (!q.partId || q.partId===meta.windowId)) invalid("Choose a window part.");
    const part=await chooseDeskPart(tx,cut,meta.path,q.partId===meta.windowId ? undefined : q.partId);
    if (part.is_cold_archive && q.action==="edit_part") return Response.json({error:{
      code:"cold_archive_pull_refused",message:"Edit a page of this archive instead."}},{status:422});
    if (q.action==="edit_part" && q.text!==undefined && Buffer.byteLength(q.text)>262144)
      invalid("Use a range replacement to create a paged archive.");
    const [d]=await tx`select visibility,metadata_jsonb from (${artifacts(tx,cut,true,false,part.rel_path)}) d limit 1`;
    const patch=q.action==="replace_slice" ? await replaceRange(tx,c,cut,part.rel_path,Number(part.byte_size),q) :
      q.action==="archive_part" ? {content:"",deleted:true} :
      q.action==="edit_part" && q.text!==undefined ? {content:q.text} : invalid();
    return save(tx,c,cut,{path:part.rel_path,visibility:d.visibility,ownerSeatId:part.owner_seat_id,metadata:d.metadata_jsonb,
      housekeepingCheckpoint:q.housekeepingCheckpoint,...patch},true);
  });
}

async function privateKey(c:Context,cut:Cut,ownerSeatId?:string) {
  if (!ownerSeatId && isShowrunner(c.viewer)) return;
  const seatId=c.viewer.seatId ?? (c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="down" ?
    await pov(c,cut) : undefined);
  const actorId=(ownerSeatId ?? seatId)?.replace(/^character:/,"");
  if (!actorId) throw new MembraneForbiddenError();
  const key={...ref(c),actorId,callerPrincipal:{...c.viewer,seatId,branchId:c.b},veilState:c.viewer.veilPolicy};
  authorizeRead(key);
  return key;
}
const actorKey=compile(id);
function fileTarget(c:Context,cut:Cut,q:{path:string;ownerSeatId?:string}) {
  const m=/^(?:workspace\/)?cast\/([^/]+)\/(.+)$/.exec(q.path);
  const actor=m?.[1].replace(/^character:/,""),docPath=m?.[2] ?? q.path;
  if (!safePath(docPath) || m && (!actorKey.check(actor) || !safePath(actor.replaceAll(":","_")))) invalid();
  if (actor && q.ownerSeatId && actor!==q.ownerSeatId.replace(/^character:/,"")) throw new MembraneForbiddenError();
  return privateKey(c,cut,actor ?? q.ownerSeatId).then(key=>({key,docPath}));
}
const tree=obj({ownerSeatId:opt(id),q:opt(query),limit:page.limit,cursor:page.cursor,asOfStateSeq:page.asOfStateSeq});
async function files(c:Context,q:Static<typeof tree>) {
  const {sql}=c,{cut}=await head(c,q),key=await privateKey(c,cut,q.ownerSeatId),limit=q.limit ?? 50;
  const privateFiles=key ? sql`select doc_path path,${key.actorId}::text owner,state_seq,octet_length(content_md) bytes
    from (${documents(sql,key,undefined,q.cursor)}) d` : sql`
    select 'cast/'||actor_id||'/'||doc_path path,actor_id owner,state_seq,octet_length(content_md) bytes
    from (select distinct on (actor_id,doc_path) actor_id,doc_path,state_seq,deleted,retcon_fence_id,content_md
      from lineage l join rpe_v5.rpe_cast_private_desk p on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
      order by actor_id,doc_path,l.hop desc,state_seq desc) d where not deleted and retcon_fence_id is null`;
  const rows=await sql`with ${mindLineage(sql,{...ref(c),asOfStateSeq:cut.seq})}, files as (
    select path,'branch' as "scopeKind",'private_cast' as visibility,owner as "ownerSeatId",
      bytes::float8 as "byteSize",state_seq::float8 as "stateSeq",null::float8 as "updatedAtMs",true as "housekeepingCheckpoint"
      from (${privateFiles}) p
    ${key ? sql`` : sql`union all select rel_path,scope_kind,visibility,owner_seat_id,byte_size::float8,
        state_seq::float8,updated_at::float8,housekeeping_checkpoint from (${artifacts(sql,cut,false)}) a
      where rel_path not like 'cast/%' and rel_path not like 'workspace/cast/%'`})
    select * from files where path>${q.cursor ?? ""} ${q.q ? sql`and strpos(lower(path),lower(${q.q}))>0` : sql``}
    order by path limit ${limit+1}`;
  return slice(rows,limit,r=>r.path,cut.seq,cut.realityId);
}
async function readFile(c:Context,q:{path:string;ownerSeatId?:string;asOfStateSeq?:number}) {
  const {cut}=await head(c,q),{key,docPath}=await fileTarget(c,cut,q);
  if (key) {
    const doc=await readPrivateDeskDoc(c.sql,{...key,docPath,asOfStateSeq:cut.seq}) ?? missing();
    return {path:q.path,ownerSeatId:key.actorId,visibility:"private_cast",stateSeq:doc.stateSeq,content:doc.contentMd,housekeepingCheckpoint:true};
  }
  const [file]=await c.sql`select rel_path path,visibility,owner_seat_id as "ownerSeatId",content_inline content,
    state_seq::float8 as "stateSeq",housekeeping_checkpoint as "housekeepingCheckpoint"
    from (${artifacts(c.sql,cut,false,true,q.path)}) a limit 1`;
  return file ?? missing();
}
async function writeFile(c:Context,q:FileInput|Omit<FileInput,"content">) {
  const deleted=!("content" in q);
  // Resolve an implicit POV without waiting for another connection under
  // the write lock. A changed head invalidates that choice of private desk.
  const current=await head(c,{}),{key,docPath}=await fileTarget(c,current.cut,q);
  return c.sql.begin(async tx=>{
    await lockBranch(tx,ref(c));
    const {cut}=await head(c,{},tx);
    if (key && !c.viewer.seatId && c.viewer.veilPolicy==="down" && cut.seq!==current.at) conflict();
    if ((key && q.visibility && q.visibility!=="private_cast") || (!key && q.visibility==="private_cast")) throw new MembraneForbiddenError();
    const [row]=key ? [] : await tx`select state_seq,visibility,metadata_jsonb,owner_seat_id from (${artifacts(tx,cut,false,false,q.path)}) a limit 1`;
    const desk=key && await readPrivateDeskDoc(tx,{...key,docPath});
    if (!key && (row?.visibility==="private_cast" || q.path.startsWith("cast/"))) throw new MembraneForbiddenError();
    if (Number(desk?.stateSeq ?? row?.state_seq ?? 0)!==q.expectedStateSeq || deleted && !desk && !row) conflict();
    const content="content" in q ? q.content : "";
    if (key) {
      const next=await advance(tx,{...ref(c),expectedHeadSeq:cut.headSeq,actorSeat:c.viewer.seatId ?? "owner"});
      const input={...key,docPath,turnSeq:cut.headTurnSeq,stateSeq:next.seq};
      if (deleted) await deletePrivateDeskDoc(tx,input);
      else await writePrivateDeskDoc(tx,{...input,contentMd:content});
      return {stateSeq:next.seq,revision:next.seq,housekeepingCheckpoint:true,byteSize:Buffer.byteLength(content)};
    }
    const result=await save(tx,c,cut,{path:q.path,content,deleted,ownerSeatId:row?.owner_seat_id,
      visibility:q.visibility ?? row?.visibility ?? "company",metadata:row?.metadata_jsonb,
      housekeepingCheckpoint:q.housekeepingCheckpoint},false);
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
