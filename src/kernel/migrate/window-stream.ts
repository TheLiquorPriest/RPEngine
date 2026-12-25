// CORE §13.1 #3. Keep a single inline line and one unindexed UTF-8 block live.
// Oversize lines are scanned as bytes. No JSON decoder sees the source line.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { isUtf8 } from "node:buffer";
import type { Tx } from "./staging";

const block = 256 * 1024, highWaterMark = 64 * 1024;
class BinaryContent extends Error {
  constructor() { super("Window content contains NUL or invalid UTF-8."); }
}
const binary=(value:Uint8Array)=>value.includes(0) || !isUtf8(value);
function decode(value:Uint8Array) {
  if (binary(value)) throw new BinaryContent();
  return new TextDecoder("utf-8",{ignoreBOM:true}).decode(value);
}

export type WindowText = {
  text:string; hash:string; size:number; cold:boolean; metadata:Record<string,unknown>;
};

// The final key is unknown until the last byte. Stage inside the caller's
// transaction, then deduplicate by the world and the hash without a JS readback.
class Cold {
  readonly key = randomUUID();
  readonly digest = createHash("sha256");
  private readonly bytes = Buffer.allocUnsafe(block+4);
  private written = 0;
  private index = 0;
  length = 0;
  get size() { return this.written + this.length; }
  constructor(private tx:Tx,private world:string,private sample:()=>void) {}
  async write(data:Buffer) {
    let pos=0;
    while (pos<data.length) {
      const n=data.copy(this.bytes,this.length,pos,pos+Math.min(data.length-pos,this.bytes.length-this.length));
      this.length+=n;
      pos+=n;
      if (this.length>block) await this.flush();
    }
  }
  private async flush() {
    let end=Math.min(block,this.length);
    while (end<this.length && (this.bytes[end]&0xc0)===0x80) {
      if (block-end===3) throw new BinaryContent();
      end--;
    }
    const payload=this.bytes.subarray(0,end);
    const text=decode(payload);
    this.digest.update(payload);
    await this.tx`insert into rpe_v5.rpe_window_cold_chunk
      (world_id,content_sha256,chunk_index,byte_start,byte_end,payload_text)
      values(${this.world},${this.key},${this.index++},${this.written},${this.written+end},${text})`;
    this.bytes.copy(this.bytes,0,end,this.length);
    this.length-=end;
    this.written+=end;
    this.sample();
  }
  async discard() {
    await this.tx`delete from rpe_v5.rpe_window_cold_chunk where world_id=${this.world} and content_sha256=${this.key}`;
  }
  async finish(metadata:Record<string,unknown>):Promise<WindowText> {
    // The edit history can overflow one block even when the surviving text fits.
    if (!this.written && this.length<=block) {
      const payload=this.bytes.subarray(0,this.length);
      return {hash:this.digest.update(payload).digest("hex"),size:this.length,text:decode(payload),cold:false,metadata};
    }
    while (this.length) await this.flush();
    const hash=this.digest.digest("hex");
    await this.tx`insert into rpe_v5.rpe_window_cold_chunk
      (world_id,content_sha256,chunk_index,byte_start,byte_end,payload_text)
      select world_id,${hash},chunk_index,byte_start,byte_end,payload_text from rpe_v5.rpe_window_cold_chunk
      where world_id=${this.world} and content_sha256=${this.key} and not exists (
        select from rpe_v5.rpe_window_cold_chunk where world_id=${this.world} and content_sha256=${hash})`;
    await this.discard();
    return {hash,size:this.written,text:"",cold:true,metadata};
  }
}

const escaped:Record<number,number>={34:34,47:47,92:92,98:8,102:12,110:10,114:13,116:9};
type Journal = {
  op?:string; part?:string; name?:string; order?:number|string[]; version?:number; n?:number;
  turn?:string; text?:string|null; edit?:{old?:string;new?:string;all?:boolean;delete?:boolean;deleted?:boolean};
  deleted?:boolean; title?:string; owner?:string; by?:string; readers?:string[]; writers?:string[];
  add?:string[]; remove?:string[];
};
type Line={record:Journal;body?:WindowText;old?:WindowText;replacement?:WindowText};
type Sample=()=>void;
function inline(text:string,metadata:Record<string,unknown>={}):WindowText {
  return {text,size:Buffer.byteLength(text),hash:createHash("sha256").update(text).digest("hex"),cold:false,metadata};
}

// Keep string payloads separate. A version often contains both the authoritative
// text and an edit describing the change. Concatenating them corrupts its hash.
// Only the bounded envelope, with body strings removed, reaches the SQL decoder.
async function scan(tx:Tx,world:string,input:AsyncIterable<Buffer>,sample:Sample):Promise<Line> {
  const envelope=Buffer.allocUnsafe(block);
  const output=Buffer.allocUnsafe(highWaterMark+8);
  let len=0,start=-1,key="",value=false,escape=false,unicode="",high=0;
  const fields=new Map<string,Cold>();
  let current:Cold|undefined;
  for await (const chunk of input) {
    let used=0;
    for (const byte of chunk) {
      if (current) {
        if (unicode) {
          unicode+=String.fromCharCode(byte);
          if (unicode.length<5) continue;
          if (!/^u[0-9a-f]{4}$/i.test(unicode)) throw Error("Invalid window Unicode escape");
          let point=parseInt(unicode.slice(1),16);
          unicode="";
          if (high) {
            if (point<0xdc00 || point>0xdfff) throw Error("Invalid window surrogate pair");
            point=0x10000+(high-0xd800)*1024+point-0xdc00;
            high=0;
          } else if (point>=0xd800 && point<=0xdbff) { high=point; continue; }
          else if (!point || point>=0xdc00 && point<=0xdfff) throw Error("Invalid window code point");
          used+=output.write(String.fromCodePoint(point),used);
          continue;
        }
        if (escape) {
          escape=false;
          if (byte===117) { unicode="u"; continue; }
          if (high || escaped[byte]===undefined) throw Error("Invalid window escape");
          output[used++]=escaped[byte];
          continue;
        }
        if (byte===92) { escape=true; continue; }
        if (high || byte<32) throw Error("Invalid character in window string");
        if (byte!==34) { output[used++]=byte; continue; }
        if (used) await current.write(output.subarray(0,used));
        used=0;
        current=undefined;
        key="";
        if (len===block) throw Error("Window journal metadata exceeds 256 KiB");
        envelope[len++]=byte;
        continue;
      }
      if (len===block) throw Error("Window journal metadata exceeds 256 KiB");
      envelope[len++]=byte;
      if (start>=0) {
        if (escape) escape=false;
        else if (byte===92) escape=true;
        else if (byte===34) {
          key=envelope.toString("utf8",start,len-1);
          start=-1;
        }
      } else if (byte===34) {
        if (value && (key==="text" || key==="old" || key==="new")) {
          if (fields.has(key)) throw Error("Duplicate window body");
          current=new Cold(tx,world,sample);
          fields.set(key,current);
        } else start=len;
        value=false;
      } else if (byte>32) value=byte===58;
    }
    if (current && used) await current.write(output.subarray(0,used));
    sample();
  }
  if (current || start>=0) throw Error("Truncated window journal");
  const [row]=await tx`select ${decode(envelope.subarray(0,len))}::text::jsonb as record`;
  const text=fields.get("text"),old=fields.get("old"),replacement=fields.get("new");
  if (text) {
    await old?.discard();
    await replacement?.discard();
    return {record:row.record,body:await text.finish({})};
  }
  return {record:row.record,old:await old?.finish({}),replacement:await replacement?.finish({})};
}

// A journal can fail on its last byte, after earlier records changed the
// desk. Validate the stream before folding anything. Preserve unsafe input
// as one raw history record, including NUL escapes that jsonb cannot store.
async function readableJournal(file:string,sample:Sample) {
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let pending="";
  for await (const chunk of createReadStream(file,{highWaterMark})) {
    sample();
    let text:string;
    try { text=pending+decoder.decode(chunk,{stream:true}); }
    catch (e) { if (e instanceof TypeError) return false; throw e; }
    if (text.includes("\0") || /(?:^|[^\\])(?:\\\\)*\\u0000/.test(text)) return false;
    // Only an unpaired backslash can start an escape split across reads.
    pending=/(?:^|[^\\])(?:\\\\)*(\\(?:u0{0,3})?)$/.exec(text)?.[1] ?? "";
  }
  try { decoder.decode(); }
  catch (e) { if (e instanceof TypeError) return false; throw e; }
  return true;
}

async function* windowLines(tx:Tx,world:string,file:string,sample:Sample) {
  const line=Buffer.allocUnsafe(block);
  let offset=0,size=0,number=0;
  async function record():Promise<Line|undefined> {
    const start=offset;
    offset+=size+1;
    number++;
    if (size>block) return scan(tx,world,createReadStream(file,{start,end:start+size-1,highWaterMark}),sample);
    const raw=decode(line.subarray(0,size));
    if (!raw.trim()) return;
    const data:Journal=JSON.parse(raw);
    if (!data || typeof data!=="object") throw Error("Invalid window journal entry");
    return {record:data,body:typeof data.text==="string" ? inline(data.text) : undefined};
  }
  for await (const chunk of createReadStream(file,{highWaterMark})) {
    let pos=0;
    while (pos<chunk.length) {
      const newline=chunk.indexOf(10,pos), end=newline<0 ? chunk.length : newline;
      if (size+end-pos<=block) chunk.copy(line,size,pos,end);
      size+=end-pos;
      if (newline<0) break;
      const entry=await record();
      if (entry) yield {number,...entry};
      size=0;
      pos=end+1;
    }
    sample();
  }
  if (size) {
    const entry=await record();
    if (entry) yield {number,...entry};
  }
}

type Source=Iterable<Buffer>|AsyncIterable<Buffer>;
async function archiveBytes(tx:Tx,world:string,bytes:Source,sample:Sample,metadata:Record<string,unknown>={raw:true}) {
  const sink=new Cold(tx,world,sample);
  try {
    for await (const part of bytes) {
      // UTF-8 sequences may straddle reads. Validate only on aligned flushes.
      if (part.includes(0)) throw new BinaryContent();
      await sink.write(part);
    }
    return await sink.finish(metadata);
  } catch (error) {
    await sink.discard();
    throw error;
  }
}

// Short reads must not introduce base64 padding before the last chunk.
async function* base64Chunks(source:Source) {
  const raw=Buffer.allocUnsafe(48*1024);
  let used=0;
  for await (const chunk of source) {
    for (let offset=0;offset<chunk.length;) {
      const n=chunk.copy(raw,used,offset,offset+Math.min(raw.length-used,chunk.length-offset));
      used+=n;
      offset+=n;
      if (used===raw.length) {
        yield Buffer.from(raw.toString("base64"),"ascii");
        used=0;
      }
    }
  }
  if (used) yield Buffer.from(raw.toString("base64",0,used),"ascii");
}

const encoded={raw:true,encoding:"base64"};
// A file and a SQLite history row both support a fresh bounded read after
// a late encoding failure. I/O, cancellation and database failures propagate.
export async function archiveSource(tx:Tx,world:string,bytes:number,open:()=>Source,sample:Sample):Promise<WindowText> {
  try { return await archiveBytes(tx,world,open(),sample); }
  catch (error) { if (!(error instanceof BinaryContent)) throw error; }
  if (bytes<=16*1024*1024) return archiveBytes(tx,world,base64Chunks(open()),sample,encoded);
  const digest=createHash("sha256");
  for await (const chunk of open()) {
    digest.update(chunk);
    sample();
  }
  return {text:"",hash:digest.digest("hex"),size:bytes,cold:false,metadata:{raw:true,binarySkipped:true}};
}

export async function inlinePart(tx:Tx,world:string,data:Buffer,sample:Sample) {
  if (!binary(data)) return inline(data.toString("utf8"));
  if (data.length<=block*3/4) return inline(data.toString("base64"),encoded);
  return archiveBytes(tx,world,base64Chunks([data]),sample,encoded);
}

export async function windowPart(tx:Tx,world:string,file:string,bytes:number,sample:Sample) {
  if (bytes>block) return archiveSource(tx,world,bytes,()=>createReadStream(file,{highWaterMark}),sample);
  return inlinePart(tx,world,Buffer.from(await Bun.file(file).bytes()),sample);
}

async function* chunks(tx:Tx,world:string,body:WindowText,start=0,end=body.size) {
  if (start>=end) return;
  if (!body.cold) { yield Buffer.from(body.text).subarray(start,end); return; }
  while (start<end) {
    const [row]=await tx`select payload_text,byte_start,byte_end from rpe_v5.rpe_window_cold_chunk
      where world_id=${world} and content_sha256=${body.hash} and byte_start<=${start}
      order by byte_start desc limit 1`;
    if (!row || Number(row.byte_end)<=start) throw Error("Incomplete window archive");
    const base=Number(row.byte_start),bytes=Buffer.from(row.payload_text);
    if (bytes.length!==Number(row.byte_end)-base) throw Error("Invalid window archive range");
    yield bytes.subarray(start-base,end-base);
    start=Number(row.byte_end);
  }
}

// Emit unchanged bytes and the absolute byte offset of each non-overlapping
// match. Keep at most half a block of overlap so even a boundary hit fits.
// A longer literal is checked by streaming the rest into its digest.
async function* segments(tx:Tx,world:string,prior:WindowText,old:WindowText,start:number,sample:Sample) {
  const stride=prior.cold ? block/2 : block;
  const needle=Buffer.allocUnsafe(Math.min(old.size,stride));
  let filled=0;
  for await (const piece of chunks(tx,world,old,0,needle.length)) filled+=piece.copy(needle,filled);
  let tail:Buffer=Buffer.alloc(0),base=start,resume=start;
  for await (const chunk of chunks(tx,world,prior,start)) {
    sample();
    for (let pos=0;pos<chunk.length;pos+=stride) {
      const next=chunk.subarray(pos,pos+stride);
      const data=tail.length ? Buffer.concat([tail,next]) : next;
      let from=Math.max(0,resume-base);
      for (let i=data.indexOf(needle,from);i>=0 && base+i+old.size<=prior.size;) {
        if (needle.length<old.size) {
          const digest=createHash("sha256").update(needle);
          for await (const bytes of chunks(tx,world,prior,base+i+needle.length,base+i+old.size)) {
            digest.update(bytes);
            sample();
          }
          if (digest.digest("hex")!==old.hash) {
            i=data.indexOf(needle,i+1);
            continue;
          }
        }
        if (i>from) yield data.subarray(from,i);
        yield base+i;
        // The matched suffix may extend past several more source chunks.
        resume=base+i+old.size;
        from=resume-base;
        i=data.indexOf(needle,from);
      }
      const stop=Math.max(from,data.length-needle.length+1);
      if (stop>from) yield data.subarray(from,stop);
      tail=data.subarray(stop);
      base+=data.length-tail.length;
    }
  }
  if (tail.length) yield tail;
}

async function findOffset(tx:Tx,world:string,prior:WindowText,old:WindowText,sample:Sample):Promise<number|undefined> {
  if (old.size>prior.size) return;
  if (!old.size || old.hash===prior.hash) return 0;
  if (!prior.cold) {
    const at=Buffer.from(prior.text).indexOf(old.text);
    return at<0 ? undefined : at;
  }
  for await (const part of segments(tx,world,prior,old,0,sample)) if (typeof part==="number") return part;
}

// Direct snapshots are already final. For patch-only records, never search
// the inserted text, and keep an empty old string a single insertion.
async function editPart(tx:Tx,world:string,prior:WindowText,at:number,old:WindowText,replacement:WindowText,
  all:boolean,sample:Sample) {
  if (old.hash===prior.hash) return replacement;
  const repeat=all && old.size>0;
  const maxHits=repeat ? Math.floor(prior.size/old.size) : 1;
  if (!prior.cold && !old.cold && !replacement.cold &&
      prior.size+maxHits*Math.max(0,replacement.size-old.size)<=block) {
    const literal=()=>replacement.text;
    return inline(repeat ? prior.text.replaceAll(old.text,literal) : prior.text.replace(old.text,literal));
  }
  async function* replace() {
    const start=at+old.size;
    const insert=replacement.cold ? undefined : Buffer.from(replacement.text);
    yield* chunks(tx,world,prior,0,at);
    if (insert) yield insert;
    else yield* chunks(tx,world,replacement);
    if (!repeat || start+old.size>prior.size) {
      yield* chunks(tx,world,prior,start);
      return;
    }
    for await (const piece of segments(tx,world,prior,old,start,sample)) {
      if (typeof piece!=="number") yield piece;
      else if (insert) yield insert;
      else yield* chunks(tx,world,replacement);
    }
  }
  // Cold.finish still returns an inline body when the actual result fits.
  return archiveBytes(tx,world,replace(),sample);
}

const role=(id:string)=>id==="director" ? "stage-director" : id==="author" ? "lead" : id;
const members=(value:unknown)=>Array.isArray(value) ? value.filter((x):x is string=>typeof x==="string").map(role) :
  typeof value==="string" ? [role(value)] : [];
function bodyOf(r:Record<string,unknown>):WindowText {
  return {hash:String(r.hash),text:String(r.body),size:Number(r.bytes),cold:!!r.cold,
    metadata:(r.metadata ?? {}) as Record<string,unknown>};
}
type Desk={world:string;branch:string;seq:string;name:string};
class JournalFold {
  readonly seats=new Set<string>();
  owner:string;
  title:string;
  constructor(readonly tx:Tx,readonly desk:Desk,readonly sample:Sample) {
    this.owner=desk.name.includes("/") ? role(desk.name.split("/")[0]) : "lead";
    this.title=desk.name;
  }

  // A retry can reuse a version, and a recreated desk can skip versions.
  // Seek each priority separately so a normal edit reads just its base, even
  // on a long journal. Exclude earlier tiers, including when turn is NULL.
  private async editBase(part:string,version:number,turn:string|undefined,old:WindowText) {
    const {tx,desk:{world}}=this, predecessor=version-1;
    const other=turn ? tx`turn is distinct from ${turn}` : tx`true`;
    const tiers=[
      ...(turn ? [tx`turn=${turn} and version=${predecessor}`,tx`turn=${turn} and version<>${predecessor}`] : []),
      tx`${other} and version=${predecessor}`,tx`${other} and version<>${predecessor}`,
    ];
    for (const tier of tiers) {
      let before:string|undefined;
      for (;;) {
        const [row]=await tx`select seq,body,bytes,hash,cold from campaign_part_versions
          where part=${part} and bytes>=${old.size} and ${tier}
          ${before ? tx`and seq<${before}` : tx``} order by seq desc limit 1`;
        if (!row) break;
        before=row.seq;
        this.sample();
        const prior=bodyOf(row);
        const at=await findOffset(tx,world,prior,old,this.sample);
        if (at!==undefined) return {prior,at};
      }
    }
    throw Error("Window edit does not match its base version");
  }

  async apply(source:string,line:Line,number:number,updated:number) {
    const {tx,desk}=this, r=line.record;
    for (const body of [line.body,line.old,line.replacement])
      if (body?.cold) await tx`insert into campaign_hash values(${desk.world},${body.hash}) on conflict do nothing`;
    if (r.op==="made") {
      this.owner=members(r.owner)[0] ?? members(r.by)[0] ?? this.owner;
      this.seats.clear();
      for (const id of [...members(r.readers),...members(r.writers)]) this.seats.add(id);
      this.title=r.title || this.title;
      return;
    }
    if (r.op==="members") {
      for (const id of members(r.add)) this.seats.add(id);
      for (const id of members(r.remove)) this.seats.delete(id);
      return;
    }
    if (Array.isArray(r.order)) {
      await tx`insert into campaign_parts(part,position)
        select name,n from unnest(${r.order}::text[]) with ordinality as names(name,n)
        on conflict(part) do update set position=excluded.position`;
    }
    const journal=source==="record.jsonl",versions=source==="versions.jsonl";
    const part=r.part ?? (journal || versions ? undefined : r.name ?? source.replace(/\.jsonl$/i,""));
    if (!part) {
      if (versions) throw Error("Window version has no part");
      if (r.title) this.title=r.title;
      return;
    }
    if (typeof part!=="string" || part.split("/").some(p=>!p || p==="." || p===".."))
      throw Error("Invalid window part name");
    const removed=r.deleted || r.text===null || r.edit?.delete || r.edit?.deleted ||
      ["delete","deleted","remove","removed","drop","dropped","archive","excise"].includes(r.op ?? "");
    const position=typeof r.order==="number" ? r.order : null;
    const version=versions ? r.version ?? r.n ?? number : 0;
    if (journal) {
      await tx`insert into campaign_parts(part,position,removed,title)
        values(${part},${position},${!!removed},${r.title ?? null})
        on conflict(part) do update set position=coalesce(excluded.position,campaign_parts.position),
          title=coalesce(excluded.title,campaign_parts.title),removed=excluded.removed`;
    }
    if (removed && journal) return;
    let body=line.body;
    if (!removed && !body && r.edit) {
      const [previous]=await tx`select removed from campaign_parts where part=${part} limit 1`;
      if (previous?.removed) return;
      const old=line.old ?? (typeof r.edit.old==="string" ? inline(r.edit.old) : undefined);
      const replacement=line.replacement ?? (typeof r.edit.new==="string" ? inline(r.edit.new) : undefined);
      if (!old || !replacement) throw Error("Missing window edit text");
      const {prior,at}=await this.editBase(part,version,r.turn,old);
      body=await editPart(tx,desk.world,prior,at,old,replacement,!!r.edit.all,this.sample);
      if (body.cold) await tx`insert into campaign_hash values(${desk.world},${body.hash}) on conflict do nothing`;
    }
    if (!body && !removed) return;
    if (body && !removed) {
      await tx`insert into campaign_part_versions(part,version,turn,body,bytes,hash,cold)
        values(${part},${version},${r.turn ?? null},${body.text},${body.size},${body.hash},${body.cold})`;
    }
    await tx`insert into campaign_parts(part,position,version,deleted,body,bytes,hash,cold,metadata,updated)
      values(${part},${position},${version},${!!removed},${body?.text ?? ""},${body?.size ?? 0},${body?.hash ?? null},
        ${body?.cold ?? false},${JSON.stringify(body?.metadata ?? {})}::text::jsonb,${updated})
      on conflict(part) do update set version=excluded.version,deleted=excluded.deleted,body=excluded.body,
        bytes=excluded.bytes,hash=excluded.hash,cold=excluded.cold,metadata=excluded.metadata,updated=excluded.updated
      where not campaign_parts.removed and (${versions || journal} or campaign_parts.hash is null)`;
  }

  async *parts() {
    const {tx,desk:{world,branch,seq,name}}=this;
    this.seats.add(this.owner);
    let after="";
    for (;;) {
      const [row]=await tx`select * from campaign_parts where part>${after} and not deleted and not removed and hash is not null
        order by part limit 1`;
      if (!row) break;
      after=row.part;
      const meta={windowName:name,partName:row.part,order:Number(row.position ?? row.ordinal),version:Number(row.version),
        title:this.title,owner:this.owner,allowSeats:[...this.seats],...(row.title && {partTitle:row.title})};
      const target={world,branch,seq:Number(seq),path:"windows/"+name+"/parts/"+row.part+".md"};
      yield {target,body:bodyOf(row),updated:Number(row.updated),meta};
      this.sample();
    }
  }
}

// Sort the file inventory in PostgreSQL, independent of directory traversal.
// Retain alternate bases only for the current desk. The last journal entry
// wins in campaign_parts, regardless of the version number on its take.
export async function* foldWindows(tx:Tx,sample:Sample) {
  await tx`create temp table campaign_hash(world text,hash text,primary key(world,hash)) on commit drop`;
  await tx`create temp table campaign_parts(part text primary key,ordinal bigint generated always as identity,
    position bigint,version bigint default 0,title text,removed boolean default false,deleted boolean default false,
    body text,bytes bigint,hash text,cold boolean,metadata jsonb,updated bigint) on commit drop`;
  await tx`create temp table campaign_part_versions(part text,seq bigint generated always as identity,
    version bigint,turn text,body text,bytes bigint,hash text,cold boolean,primary key(part,seq)) on commit drop`;
  await tx`create index on campaign_part_versions(part,turn,version,seq)`;
  await tx`create index on campaign_part_versions(part,turn,seq)`;
  await tx`create index on campaign_part_versions(part,version,seq)`;
  let world="",branch="",name="";
  for (;;) {
    const [desk]=await tx<Desk[]>`select world,branch,name,seq from campaign_windows
      where (world,branch,name)>(${world},${branch},${name}) order by world,branch,name limit 1`;
    if (!desk) break;
    ({world,branch,name}=desk);
    await tx`truncate campaign_parts,campaign_part_versions restart identity`;
    const fold=new JournalFold(tx,desk,sample);
    let priority=-1,source="";
    for (;;) {
      const files=await tx`select * from (select *,case source when 'record.jsonl' then 0 when 'said.jsonl' then 2
          when 'versions.jsonl' then 3 else 1 end priority from campaign_windows
          where world=${world} and branch=${branch} and name=${name}) sources
        where (priority,source)>(${priority},${source}) order by priority,source limit 64`;
      for (const file of files) {
        source=file.source;
        priority=file.priority;
        if (source.endsWith(".jsonl")) {
          let history=!await readableJournal(file.file,sample);
          const lines=history ? [] : windowLines(tx,world,file.file,sample);
          for await (const line of lines) {
            // Unaddressed speech is a window log, never a desk part or a
            // version of an unrelated part. Preserve the original log once.
            if (source==="said.jsonl" && !line.record.part && !line.record.name) {
              history=true;
              for (const body of [line.body,line.old,line.replacement]) if (body?.cold)
                await tx`insert into campaign_hash values(${world},${body.hash}) on conflict do nothing`;
            } else await fold.apply(source,line,line.number,Number(file.updated));
          }
          if (history) {
            const body=await windowPart(tx,world,file.file,Number(file.bytes),sample);
            const path="windows/"+name+"/"+source;
            yield {target:{world,branch,seq:Number(desk.seq),path:"history/"+body.hash+"/"+path},
              body,updated:Number(file.updated),meta:{windowName:name,path,source,partName:undefined}};
          }
        } else {
          const body=await windowPart(tx,world,file.file,Number(file.bytes),sample);
          const part=source.replace(/^parts\//,"").replace(/\.md$/i,"");
          await fold.apply(source,{record:{part},body},0,Number(file.updated));
        }
        sample();
      }
      if (files.length<64) break;
    }
    yield* fold.parts();
  }
  // Superseded versions and tombstones never leak orphan payloads. A hash
  // shared with another surviving part or private archive remains live.
  await tx`delete from rpe_v5.rpe_window_cold_chunk c using campaign_hash h
    where c.world_id=h.world and c.content_sha256=h.hash and not exists (
      select from rpe_v5.rpe_workspace_artifact a where a.world_id=h.world and a.cold_content_sha256=h.hash)`;
}
