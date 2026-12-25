// CORE §13.1 #3. Keep a single inline line and one unindexed UTF-8 block live.
// Oversize lines are scanned as bytes. No JSON decoder sees the source line.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import type { Tx } from "./staging";

const block = 256 * 1024, highWaterMark = 64 * 1024;
const decode = (value:Uint8Array)=>new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(value);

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
    while (end<this.length && (this.bytes[end]&0xc0)===0x80) end--;
    if (!end) throw Error("Invalid window UTF-8");
    const payload=this.bytes.subarray(0,end);
    this.digest.update(payload);
    await this.tx`insert into rpe_v5.rpe_window_cold_chunk
      (world_id,content_sha256,chunk_index,byte_start,byte_end,payload_text)
      values(${this.world},${this.key},${this.index++},${this.written},${this.written+end},${decode(payload)})`;
    this.bytes.copy(this.bytes,0,end,this.length);
    this.length-=end;
    this.written+=end;
    this.sample();
  }
  async discard() {
    await this.tx`delete from rpe_v5.rpe_window_cold_chunk where world_id=${this.world} and content_sha256=${this.key}`;
  }
  async finish(metadata:Record<string,unknown>):Promise<WindowText> {
    if (this.length) await this.flush();
    const hash=this.digest.digest("hex");
    await this.tx`insert into rpe_v5.rpe_window_cold_chunk
      (world_id,content_sha256,chunk_index,byte_start,byte_end,payload_text)
      select world_id,${hash},chunk_index,byte_start,byte_end,payload_text from rpe_v5.rpe_window_cold_chunk
      where world_id=${this.world} and content_sha256=${this.key} on conflict do nothing`;
    await this.discard();
    return {hash,size:this.written,text:"",cold:true,metadata};
  }
}

const escaped:Record<number,number>={34:34,47:47,92:92,98:8,102:12,110:10,114:13,116:9};
type Field = {key:string;start:number;end:number};

// Preserve the envelope and byte ranges so that an edit with two large
// strings can be recovered exactly. Unknown formats are archived verbatim.
async function scan(input:AsyncIterable<Buffer>,sink:Cold) {
  const fields:Field[]=[];
  const envelope=Buffer.allocUnsafe(highWaterMark);
  let output=Buffer.allocUnsafe(highWaterMark+8);
  let len=0,start=-1,key="",value=false,escape=false,unicode="",high=0;
  let current:Field|undefined;
  for await (const chunk of input) {
    if (chunk.length+8>output.length) output=Buffer.allocUnsafe(chunk.length+8);
    let used=0;
    for (const byte of chunk) {
      if (current) {
        if (unicode) {
          unicode+=String.fromCharCode(byte);
          if (unicode.length<5) continue;
          if (!/^u[0-9a-f]{4}$/i.test(unicode)) return;
          let point=parseInt(unicode.slice(1),16);
          unicode="";
          if (high) {
            if (point<0xdc00 || point>0xdfff) return;
            point=0x10000+(high-0xd800)*1024+point-0xdc00;
            high=0;
          } else if (point>=0xd800 && point<=0xdbff) { high=point; continue; }
          else if (!point || point>=0xdc00 && point<=0xdfff) return;
          used+=output.write(String.fromCodePoint(point),used);
          continue;
        }
        if (escape) {
          escape=false;
          if (byte===117) { unicode="u"; continue; }
          if (high || escaped[byte]===undefined) return;
          output[used++]=escaped[byte];
          continue;
        }
        if (byte===92) { escape=true; continue; }
        if (high || byte<32) return;
        if (byte!==34) { output[used++]=byte; continue; }
        current.end=sink.size+used;
        current=undefined;
        key="";
        if (len===envelope.length) return;
        envelope[len++]=byte;
        continue;
      }
      if (len===envelope.length) return;
      envelope[len++]=byte;
      if (start>=0) {
        if (escape) escape=false;
        else if (byte===92) escape=true;
        else if (byte===34) {
          key=envelope.toString("utf8",start,len-1);
          start=-1;
        }
      } else if (byte===34) {
        if (value && ["text","old","new"].includes(key)) {
          current={key,start:sink.size+used,end:0};
          fields.push(current);
        } else start=len;
        value=false;
      } else if (byte>32) value=byte===58;
    }
    if (used) await sink.write(output.subarray(0,used));
  }
  if (current || start>=0 || !fields.length || !sink.size) return;
  return {envelope:decode(envelope.subarray(0,len)),fields};
}

async function coldLine(tx:Tx,world:string,file:string,start:number,end:number,sample:()=>void,raw=false) {
  const stream=()=>createReadStream(file,{start,end:end-1,highWaterMark});
  if (!raw) {
    const sink=new Cold(tx,world,sample);
    const meta=await scan(stream(),sink);
    if (meta) return sink.finish(meta);
    await sink.discard();
  }
  const sink=new Cold(tx,world,sample);
  for await (const bytes of stream()) await sink.write(bytes);
  return sink.finish({raw:true});
}

export async function* windowLines(tx:Tx,world:string,file:string,sample:()=>void) {
  const line=Buffer.allocUnsafe(block);
  let offset=0,size=0,number=0;
  async function record() {
    const start=offset;
    offset+=size+1;
    number++;
    if (size>block) return coldLine(tx,world,file,start,start+size,sample);
    const raw=decode(line.subarray(0,size));
    if (!raw.trim()) return;
    const data=JSON.parse(raw);
    const text=typeof data?.text==="string" ? data.text : raw;
    if (data && typeof data==="object") delete data.text;
    return {text,size:Buffer.byteLength(text),hash:createHash("sha256").update(text).digest("hex"),
      cold:false,metadata:{record:data}};
  }
  for await (const chunk of createReadStream(file,{highWaterMark})) {
    let pos=0;
    while (pos<chunk.length) {
      const newline=chunk.indexOf(10,pos), end=newline<0 ? chunk.length : newline;
      if (size+end-pos<=block) chunk.copy(line,size,pos,end);
      size+=end-pos;
      if (newline<0) break;
      const body=await record();
      if (body) yield {number,body};
      size=0;
      pos=end+1;
    }
    sample();
  }
  if (size) {
    const body=await record();
    if (body) yield {number,body};
  }
}

export async function windowPart(tx:Tx,world:string,file:string,bytes:number,sample:()=>void) {
  if (bytes>block) return coldLine(tx,world,file,0,bytes,sample,true);
  const data=await Bun.file(file).bytes();
  return {text:decode(data),hash:createHash("sha256").update(data).digest("hex"),size:data.length,cold:false,metadata:{}};
}

export async function archiveBytes(tx:Tx,world:string,bytes:Iterable<Buffer>,sample:()=>void) {
  const sink=new Cold(tx,world,sample);
  for (const part of bytes) await sink.write(part);
  return sink.finish({raw:true});
}
