// CORE §§2.1, 13.2 and API §3. Walk active literary takes across frozen CoW cuts.
// EPUB3 uses stored ZIP entries and a data descriptor for the streamed manuscript.
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import type { TransactionSql } from "postgres";
import { defineAsyncOp } from "../../supervisor";
import { readCut, lineage, type Cut } from "../cow/read";

const seq = int({minimum:0,maximum:Number.MAX_SAFE_INTEGER});
const ask = obj({connectionUrl:str(),worldId:str(),branchId:str(),path:str(),
  format:oneOf(["markdown","epub","json"]),fromTurnSeq:opt(seq),toTurnSeq:opt(seq)});
type Q = Static<typeof ask>;
const xml = (s:string)=>s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,"").replaceAll("&","&amp;")
  .replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const preamble = '<?xml version="1.0" encoding="utf-8"?>';
const html = (title:string)=>preamble+'<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en"><head><title>'+
  xml(title)+'</title></head><body>';
// Flatten partial revisions onto the active take before removing provenance from
// a portable world. An inactive ending never travels with an inherited prefix.
export class LiteraryBeats {
  constructor(private tx:TransactionSql,private worldId:string,private signal:AbortSignal) {}
  async *rows(cut?:Cut,from=0,to=Number.MAX_SAFE_INTEGER,only?:string) {
    const {tx,worldId,signal} = this;
    let branch = "",turn = from,beat = -1;
    for (;;) {
      signal.throwIfAborted();
      const turns = cut ? tx`select distinct on (t.turn_seq) t.* from (${lineage(tx,cut)}) l
        cross join lateral (select t.* from rpe_v5.rpe_chronicle_turn t
          join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq)
          where t.world_id=${worldId} and t.branch_id=l.branch_id and t.turn_seq between ${turn} and ${to}
          and k.take_id=t.active_take_id and coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq,t.turn_seq)<=l.max_seq
          order by t.turn_seq limit 32) t order by t.turn_seq,l.ord desc limit 32` :
        tx`select * from rpe_v5.rpe_chronicle_turn where world_id=${worldId}
          ${only ? tx`and branch_id=${only}` : tx``} and (branch_id,turn_seq)>=(${branch},${turn}) order by branch_id,turn_seq limit 32`;
      const page = await tx`with turns as materialized (${turns})
        select t.branch_id,t.turn_seq,t.chapter_title,b.beat_index,
          (to_jsonb(b)||jsonb_build_object('take_id',t.active_take_id,'receipt_ids','[]'::jsonb))::text body
        from turns t left join lateral (
          with recursive parts as (
            select take_id,provenance->'prefix' base,2147483647 stop
            from rpe_v5.rpe_chronicle_take where world_id=t.world_id and branch_id=t.branch_id
              and turn_seq=t.turn_seq and take_id=t.active_take_id
            union all
            select k.take_id,k.provenance->'prefix',least(p.stop,(p.base->>'before')::int)
            from parts p join rpe_v5.rpe_chronicle_take k on k.world_id=t.world_id and k.branch_id=t.branch_id
              and k.turn_seq=t.turn_seq and k.take_id=p.base->>'takeId' where (p.base->>'before')::int<p.stop)
          select b.* from parts p join rpe_v5.rpe_chronicle_beat b on b.world_id=t.world_id and b.branch_id=t.branch_id
            and b.turn_seq=t.turn_seq and b.take_id=p.take_id and b.beat_index<p.stop
            and b.beat_index>=coalesce((p.base->>'before')::int,0)
          where b.beat_index>case when t.turn_seq=${turn} and t.branch_id=${branch} then ${beat}::int else -1 end
          order by b.beat_index limit 32
        ) b on true order by ${cut ? tx`t.turn_seq` : tx`t.branch_id,t.turn_seq`},b.beat_index limit 32`;
      if (!page.length) break;
      for (const row of page) {
        branch = row.branch_id;
        turn = Number(row.turn_seq);
        if (row.beat_index==null) {turn++;beat=-1;continue;}
        beat = row.beat_index;
        yield {turn,beat,chapter:row.chapter_title,body:row.body as string};
      }
    }
  }
}
async function* manuscript(tx:TransactionSql,q:Q,title:string,signal:AbortSignal) {
  const cut = await readCut(tx,q), json = q.format==="json",epub = q.format==="epub";
  let prior = -1,first = true;
  yield json ? '{"title":'+JSON.stringify(title)+',"beats":[' : epub ? html(title)+"<h1>"+xml(title)+"</h1>" : "# "+title+"\n\n";
  const beats = new LiteraryBeats(tx,q.worldId,signal);
  for await (const {turn,beat,body,chapter} of beats.rows(cut,q.fromTurnSeq,q.toTurnSeq)) {
      const row = JSON.parse(body);
      const text:string = row.prose_literal;
      if (json) yield (first ? "" : ",")+JSON.stringify({turnSeq:turn,beatIndex:beat,proseLiteral:text,
        chapterTitle:chapter,worldClockMs:row.world_clock_ms,speakerSpans:row.speaker_spans});
      else {
        if (chapter && prior!==turn) yield epub ? "<h2>"+xml(chapter)+"</h2>" : "## "+chapter+"\n\n";
        yield epub ? "<p>"+xml(text).replace(/\r?\n/g,"<br/>")+"</p>" : text+"\n\n";
      }
      first = false;
      prior = turn;
  }
  if (json) yield "]}";
  if (epub) yield "</body></html>";
}
function numbers(...values:number[]) {
  const b = Buffer.alloc(values.length*4);
  values.forEach((n,i)=>b.writeUInt32LE(n,4*i));
  return b;
}
function shorts(...values:number[]) {
  const b = Buffer.alloc(values.length*2);
  values.forEach((n,i)=>b.writeUInt16LE(n,2*i));
  return b;
}
async function* book(title:string,body:AsyncIterable<string>,identifier:string,updated:number) {
  const t = xml(title);
  const entries:[string,string|AsyncIterable<string>][] = [
    ["mimetype","application/epub+zip"],
    ["META-INF/container.xml",preamble+'<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">'+
      '<rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ["content.opf",preamble+'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book">'+
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>'+t+'</dc:title><dc:language>en</dc:language>'+
      '<dc:identifier id="book">'+xml(identifier)+'</dc:identifier><meta property="dcterms:modified">'+
      new Date(updated).toISOString().split(".")[0]+'Z</meta></metadata><manifest>'+
      '<item id="toc" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>'+
      '<item id="text" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest>'+
      '<spine><itemref idref="text"/></spine></package>'],
    ["nav.xhtml",html(title)+'<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol>'+
      '<li><a href="chapter.xhtml">'+t+'</a></li></ol></nav></body></html>'],
    ["chapter.xhtml",body],
  ];
  const directory:Buffer[] = [];
  let offset = 0;
  for (const [path,content] of entries) {
    const name = Buffer.from(path), start = offset;
    const fixed = typeof content==="string" ? Buffer.from(content) : undefined;
    const common = shorts(20,fixed ? 0 : 8,0,0,33);
    let length = fixed?.length ?? 0,crc = fixed ? Bun.hash.crc32(fixed) : 0;
    const header = Buffer.concat([numbers(0x04034b50),common,numbers(crc,length,length),shorts(name.length,0),name]);
    yield header;
    if (fixed) yield fixed;
    else {
      for await (const part of content) {
        const data = Buffer.from(part);
        length += data.length;
        crc = Bun.hash.crc32(data,crc);
        yield data;
      }
      yield numbers(0x08074b50,crc,length,length);
    }
    offset += header.length+length+(fixed ? 0 : 16);
    directory.push(Buffer.concat([numbers(0x02014b50),shorts(20),common,numbers(crc,length,length),
      shorts(name.length,0,0,0,0),numbers(0,start),name]));
  }
  const central = Buffer.concat(directory);
  yield central;
  yield Buffer.concat([numbers(0x06054b50),shorts(0,0,entries.length,entries.length),numbers(central.length,offset),shorts(0)]);
}
export const exportChronicleOp = defineAsyncOp({
  name:"exportChronicle",plane:"worker-terminal",moduleUrl:import.meta.url,inputSchema:ask,
  timeoutMs:3_600_000,maxInputBytes:65536,memoryBudgetMiB:128,
  async fn({signal},q) {
    if ((q.fromTurnSeq ?? 0)>(q.toTurnSeq ?? Infinity)) throw new Error("Invalid turn range");
    await using sql = createPostgresPool(q.connectionUrl,{max:1});
    const tmp = q.path+"."+crypto.randomUUID();
    await mkdir(dirname(q.path),{recursive:true,mode:0o700});
    try {
      await sql.begin("isolation level repeatable read read only",async tx=>{
        const [world] = await tx`select title,updated_at from rpe_v5.rpe_world where world_id=${q.worldId} limit 1`;
        if (!world) throw new Error("World not found");
        const body = manuscript(tx,q,world.title,signal);
        const stream = q.format==="epub" ? book(world.title,body,q.branchId,Number(world.updated_at)) : body;
        await pipeline(stream,createWriteStream(tmp,{flags:"wx",mode:0o600}),{signal});
      });
      await rename(tmp,q.path);
      return {format:q.format,path:q.path,byteSize:(await stat(q.path)).size};
    } finally { await rm(tmp,{force:true}); }
  },
});
