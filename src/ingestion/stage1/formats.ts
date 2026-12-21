// CORE §§4, 10.1 and API §9. Decode binary containers on the terminal plane.
// No archive member is written to disk. Read the EPUB's declared spine in order.
import { inflateRawSync, inflateSync } from "node:zlib";
import { posix } from "node:path";
import { Database } from "bun:sqlite";
import { recognized, ident } from "../../kernel/migrate/staging";
import { IntakeError, type Fields } from "./model";

// CORE §10.1. A scenario has a title and passages, never a speaker identity.
export function scenarioCard(card:Fields) {
  function passage(value:unknown) {
    if (value==null) return "";
    if (typeof value!=="string") return IntakeError.invalid("Use text for the scenario and each opening.");
    return value.trim() ? value : "";
  }
  const alternates=card.alternate_greetings ?? [];
  if (!Array.isArray(alternates)) return IntakeError.invalid("List each alternate opening separately.");
  return {
    title:passage(card.name).trim() || "Opening",
    world:[card.description,card.scenario].map(passage).filter(Boolean).join("\n\n"),
    writing:passage(card.mes_example),
    greetings:[card.first_mes,...alternates].map(passage).filter(Boolean),
  };
}

function invalid(): never { throw new RangeError("Invalid or unsupported source container"); }
const utf8 = new TextDecoder("utf-8",{ fatal:true });
const xml = (s:string) => s.replace(/&(amp|quot|apos|lt|gt|nbsp|#x[\da-f]+|#\d+);/gi, (_,name:string) =>
  ({ amp:"&",quot:'"',apos:"'",lt:"<",gt:">",nbsp:" " } as Record<string,string>)[name.toLowerCase()] ??
  String.fromCodePoint(name[1].toLowerCase()==="x" ? parseInt(name.slice(2),16) : Number(name.slice(1))));
function attr(tag:string, name:string) {
  return xml(tag.match(new RegExp("\\s"+name+"\\s*=\\s*['\"]([^'\"]*)['\"]","i"))?.[1] ?? "");
}

// JSON.parse validates the document. Recover original UTF-8 spans rather
// than reserializing nested rows (which loses whitespace and escape forms).
export class JsonSpans {
  constructor(readonly text:string) {}
  *rows(path:string[]) {
    const s=this.text;
    let i=0, offset=0, from=0;
    const skip=()=>{ while (i<s.length && /\s/.test(s[i])) i++; };
    function string() {
      const start=i++;
      while (i<s.length && s[i]!=='"') i+=s[i]==="\\" ? 2:1;
      return s.slice(start,++i);
    }
    function value() {
      let depth=0;
      while (i<s.length) {
        const c=s[i];
        if (!depth && ",}]".includes(c)) break;
        if (c==='"') { string(); continue; }
        if ("[{".includes(c)) depth++;
        if ("]}".includes(c)) depth--;
        i++;
      }
    }
    function* fields() {
      skip();
      const array=s[i]==="[";
      i++;
      let n=0;
      skip();
      while (i<s.length && s[i]!=="]" && s[i]!=="}") {
        const key=array ? String(n++):JSON.parse(string()) as string;
        if (!array) { skip(); i++; skip(); }
        yield key;
        skip();
        if (s[i]===",") { i++; skip(); }
      }
    }
    for (const segment of path) {
      let found=false;
      for (const key of fields()) {
        if (key===segment) { found=true; break; }
        value();
      }
      if (!found) invalid();
    }
    for (const key of fields()) {
      const start=i;
      value();
      offset+=Buffer.byteLength(s.slice(from,start));
      from=start;
      const pointer="/"+[...path,key].map(k=>k.replaceAll("~","~0").replaceAll("/","~1")).join("/");
      yield {key,passage:s.slice(start,i).trimEnd(),offset,pointer};
    }
  }
}

export class SourceContainer {
  constructor(readonly bytes:Buffer) {}
  card() {
    const b=this.bytes;
    if (b.subarray(0,8).toString("hex")!=="89504e470d0a1a0a") invalid();
    let card:string | undefined;
    for (let i=8; i+12<=b.length;) {
      const end=i+8+b.readUInt32BE(i);
      if (end+4>b.length) invalid();
      const type=b.toString("ascii",i+4,i+8);
      if (type==="IEND") break;
      if (["tEXt","zTXt","iTXt"].includes(type)) {
        const field=b.subarray(i+8,end),sep=field.indexOf(0);
        const key=field.toString("latin1",0,sep);
        if (sep>0 && (key==="chara" || key==="ccv3")) {
          let start=sep+1;
          const flag=type==="iTXt" ? field[start++]:Number(type==="zTXt");
          if (flag!==0 && flag!==1 || type!=="tEXt" && field[start++]!==0) invalid();
          if (type==="iTXt") {
            for (let n=0;n<2;n++) {
              const zero=field.indexOf(0,start);
              if (zero<0) invalid();
              start=zero+1;
            }
          }
          const data=field.subarray(start);
          const raw=utf8.decode(flag ? inflateSync(data,{maxOutputLength:32*1024*1024}):data);
          card=raw.trimStart().startsWith("{") ? raw:utf8.decode(Buffer.from(raw,"base64"));
          if (key==="ccv3") break;
        }
      }
      i=end+4;
    }
    return card ?? invalid();
  }

  epub() {
    const b=this.bytes, end=b.lastIndexOf(Buffer.from("504b0506","hex"));
    if (end<0 || end+22>b.length) invalid();
    const entries=new Map<string,number>();
    for (let i=b.readUInt32LE(end+16),n=b.readUInt16LE(end+10); n>0; n--) {
      if (i+46>end || b.readUInt32LE(i)!==0x02014b50) invalid();
      const len=b.readUInt16LE(i+28);
      entries.set(b.toString("utf8",i+46,i+46+len),i);
      i+=46+len+b.readUInt16LE(i+30)+b.readUInt16LE(i+32);
    }
    let remaining=32*1024*1024;
    function read(path:string) {
      const i=entries.get(path) ?? invalid(), p=b.readUInt32LE(i+42);
      if (p+30>end || b.readUInt32LE(p)!==0x04034b50 || (b.readUInt16LE(i+8)&1)) invalid();
      const start=p+30+b.readUInt16LE(p+26)+b.readUInt16LE(p+28);
      const data=b.subarray(start,start+b.readUInt32LE(i+20)), size=b.readUInt32LE(i+24);
      if (size>remaining) invalid();
      const method=b.readUInt16LE(i+10);
      const value=method===0 ? data : method===8 ? inflateRawSync(data,{maxOutputLength:size || 1}) : invalid();
      if (value.length!==size) invalid();
      remaining-=size;
      return utf8.decode(value);
    }
    const index=attr(read("META-INF/container.xml").match(/<rootfile\b[^>]*>/i)?.[0] ?? "","full-path");
    const opf=read(index);
    const items=new Map(Array.from(opf.matchAll(/<item\b[^>]*>/gi),m=>[attr(m[0],"id"),attr(m[0],"href")]));
    const chapters:string[]=[];
    for (const [tag] of opf.matchAll(/<itemref\b[^>]*>/gi)) {
      const href=items.get(attr(tag,"idref")) ?? invalid();
      const page=read(posix.join(posix.dirname(index),decodeURIComponent(href.split(/[?#]/)[0])));
      const body=page.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? page;
      chapters.push(xml(body.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,"")
        .replace(/<(?:br\b[^>]*|\/(?:p|div|h[1-6]|li))>/gi,"\n").replace(/<[^>]+>/g,"")).trim());
    }
    return chapters.join("\n\f\n");
  }

  *database() {
    using db=Database.deserialize(this.bytes,true);
    db.run("PRAGMA query_only=ON");
    db.run("PRAGMA trusted_schema=OFF");
    const tables=db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name LIMIT 200").all() as {name:string}[];
    for (const {name} of tables) {
      if (!recognized(name)) continue;
      const stmt=db.query("SELECT rowid AS _row, * FROM "+ident(name)+" WHERE rowid > ? ORDER BY rowid LIMIT 32");
      let cursor=Number.MIN_SAFE_INTEGER;
      for (;;) {
        const rows=stmt.all(cursor) as { _row:number }[];
        if (!rows.length) break;
        for (const row of rows) {
          cursor=row._row;
          yield {table:name,row};
        }
      }
    }
  }
}

// Preserve quoted commas, escaped quotes and line breaks. Ranges include the
// exact row, excluding the record separator, in the original UTF-8 document.
export class CsvTable {
  constructor(readonly text:string) {}
  *rows() {
    const s=this.text;
    let fields:string[]=[], header:string[] | undefined, value="", quoted=false, start=0, offset=0;
    for (let i=0; i<=s.length; i++) {
      const ch=s[i];
      if (ch==='"') {
        if (quoted && s[i+1]==='"') { value+='"'; i++; }
        else quoted=!quoted;
      } else if (ch==null || !quoted && (ch==="," || ch==="\n" || ch==="\r")) {
        if (quoted) invalid();
        fields.push(value.trim());
        value="";
        if (ch===",") continue;
        const passage=s.slice(start,i);
        if (passage.trim()) {
          if (!header) {
            if (fields.some(k=>!k) || new Set(fields).size!==fields.length) invalid();
            header=fields;
          } else {
            if (header.length!==fields.length) invalid();
            yield { passage,offset,row:Object.fromEntries(header.map((key,n)=>[key,fields[n]])) };
          }
        }
        if (ch==="\r" && s[i+1]==="\n") i++;
        offset+=Buffer.byteLength(s.slice(start,i+1));
        start=i+1;
        fields=[];
      } else value+=ch;
    }
  }
}
