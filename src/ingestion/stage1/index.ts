// CORE §§1.3, 4.1–4.4, 10.1 and API §9. Immutable source passages and
// one-time conversions. Byte ranges refer to UTF-8 in the decoded corpus.
import { obj, str } from "@earendil-works/pi-schema";
import { defineAsyncOp } from "../../supervisor";
import { compileMacro } from "../../macros/parser/cache";
import { manualRule } from "../../wiki/compiler";
import { kernelValidators } from "../../kernel/types";
import { CsvTable, JsonSpans, scenarioCard, SourceContainer } from "./formats";
import { Identity, IntakeError, sourceSchema, type Chunk, type Fields, type Source } from "./model";

const invalid=IntakeError.invalid;
const json=(s:string)=>{
  try { return JSON.parse(s); } catch { return invalid("Check the JSON syntax in the source."); }
};
const body=(d:Fields)=>d.text ?? d.mes ?? d.content ?? d.prose_literal ?? d.prose ?? d.message;
const color=(values:unknown,name:string)=>{
  const value=typeof values==="string" ? values : (values as Fields)?.[name] ?? (values as Fields)?.[Identity.key(name)];
  if (typeof value==="string" && /^#[\da-f]{3}$/i.test(value)) return value.replace(/[\da-f]/gi,digit=>digit+digit);
  if (typeof value==="string" && /^#[\da-f]{6}$/i.test(value)) return value;
};
const secret='{{#secret known="owner" hidden_from="owner"}}';
function convert(text:string) {
  // A comment with no inline body protects the following span up to an explicit
  // terminator or end of input. Missing terminators never make the tail public.
  const fields:Fields[]=[], outlets:string[]=[];
  let open=false;
  const marked=text.replace(/\{\{\s*\/\/\s*(end\s*secret|\/secret|secret)\b([\s\S]*?)(\}\}|$)/gi,
    (_,tag:string,rest:string)=>{
      if (tag.toLowerCase()!=="secret") {
        if (!open) return "";
        open=false;
        return "{{/secret}}";
      }
      const content=rest.replace(/^\s*(?:::|:|-)?\s*/,"").trim();
      if (content) return secret+content+"{{/secret}}";
      if (open) return "";
      open=true;
      return secret;
    })+(open ? "{{/secret}}" : "");
  const ast=compileMacro(marked);
  if (ast.diagnostics.some(d=>d.code.endsWith("_LIMIT"))) invalid("Split the template into smaller passages.");
  // Use the parser's ranges so a private variable never becomes a public field.
  let cursor=0,template="",literal="";
  for (const n of ast.nodes) {
    if (n.kind==="text") literal+=n.value;
    if (n.kind==="expression" && n.expr.kind==="outlet") outlets.push(n.expr.key);
    if (n.kind!=="invalid") continue;
    const m=marked.slice(n.start,n.end).match(/^\{\{\s*(setvar|getvar)::([^{}:]+?)(?:::([\s\S]*?))?\s*\}\}$/i);
    if (!m) continue;
    const key=m[2].trim(), raw=m[3]?.trim();
    const value=raw && /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw==="true" || raw==="false" ? raw==="true" : raw;
    fields.push({key,value,operation:m[1].toLowerCase(),scope:key.includes(".") ? "blueprint":"scene",
      fieldType:value===undefined ? "reference":typeof value});
    template+=marked.slice(cursor,n.start);
    cursor=n.end;
  }
  template+=marked.slice(cursor);
  literal=literal.replace(/<\/?font\b[^>]*>/gi,"").trim();
  return {template,literal,fields,outlets,secret:ast.hasSecrets};
}

function scenario(card:Fields) {
  const {title,world,writing,greetings}=scenarioCard(card);
  const pages=[["WORLD.md",world],["WRITING.md",writing]].filter(([,text])=>text);
  const fields:Fields[]=[];
  let secret=false;
  function template(text:string) {
    const part=convert(text);
    fields.push(...part.fields);
    secret ||= part.secret;
    return part.template;
  }
  const guidance=pages.map(([relPath,text])=>({relPath,title:relPath,text:template(text)}));
  const openings=greetings.map((text,sortOrder)=>({
    label:title+" "+(sortOrder+1),modePreset:"solo_play",sortOrder,proseTemplate:template(text),
    initialPovEntityIds:[],initialCastPlacements:[],
  }));
  if (!guidance.length && !openings.length && !card.character_book) invalid("Add a setting, writing sample or opening to this scenario.");
  return {guidance,openings,fields,secret};
}

// Split only at public boundaries. In particular, never let a blank line,
// chapter heading or the chunk budget reopen a secret in the next passage.
function* manuscript(raw:string) {
  let start=0,depth=0,comment=false;
  const delimiters=/\{\{[\s\S]*?(?:\}\}|$)|\n\r?\n|\f|^(?:[#]{1,6}[ \t]+|chapter[ \t]+|[ \t]*scene[ \t]*:)/gim;
  for (const match of raw.matchAll(delimiters)) {
    const i=match.index,tag=match[0],end=i+tag.length;
    const heading=!tag.startsWith("{{") && !tag.startsWith("\n") && tag!=="\f";
    if (!depth && !comment) {
      while (i-start>8192) {
        let pos=start+8192;
        if (/[\uD800-\uDBFF]/.test(raw[pos-1])) pos--;
        yield raw.slice(start,pos);
        start=pos;
      }
      if (heading && start<i) {
        yield raw.slice(start,i);
        start=i;
      }
    }
    if (tag.startsWith("{{")) {
      if (/^\{\{\s*\/\/\s*secret\s*\}\}$/i.test(tag)) comment=true;
      else if (/^\{\{\s*\/\/\s*(?:end\s*secret|\/secret)\s*\}\}$/i.test(tag)) comment=false;
      else if (/^\{\{-?\s*#secret/.test(tag)) depth++;
      else if (/^\{\{-?\s*\/secret/.test(tag)) depth=Math.max(0,depth-1);
    }
    if (!depth && !comment && !heading && (end-start>=8192 || !tag.startsWith("{{"))) {
      yield raw.slice(start,end);
      start=end;
    }
    if (end-start>131072) invalid("Split long protected passages at a public boundary.");
  }
  while (start<raw.length) {
    let pos=depth || comment ? raw.length : Math.min(start+8192,raw.length);
    if (pos<raw.length && /[\uD800-\uDBFF]/.test(raw[pos-1])) pos--;
    yield raw.slice(start,pos);
    start=pos;
  }
}

function article(book:Fields,entry:Fields,index:string,sourceId:string) {
  const e={...entry.extensions,...entry};
  if (typeof e.content!=="string") invalid("A World Book entry needs text.");
  const text=convert(e.content);
  const outlet=e.outlet ?? e.outletName ?? text.outlets[0];
  const primaryKeys=Identity.people(e.keys ?? e.key ?? e.primaryKeys);
  const secondaryKeys=Identity.people(e.secondary_keys ?? e.keysecondary ?? e.secondaryKeys);
  const position=e.position ?? e.injection_position;
  const promptSlot=outlet ? "OUTLET:"+outlet : e.promptSlot ??
    ({0:"WORLD_LAW",1:"ACTIVE_CANON",2:"DIRECTOR_NOTE",3:"DIRECTOR_NOTE",4:"SCENE_FRAME",
      before_char:"WORLD_LAW",after_char:"ACTIVE_CANON",at_depth:"SCENE_FRAME"} as Fields)[position] ??
    (e.depth!=null ? "SCENE_FRAME":"ACTIVE_CANON");
  const probability=Number(e.probability ?? 100);
  const activationRule={...manualRule,primaryKeys,secondaryKeys,
    mode:e.disabled || e.enabled===false ? "manual":e.constant ? "always_on":primaryKeys.length ? "triggered":"manual",
    wholeWord:!!(e.wholeWord ?? e.match_whole_words),caseSensitive:!!(e.caseSensitive ?? e.case_sensitive),
    scanDepthTurns:Number(e.scanDepth ?? e.scan_depth ?? e.depth ?? manualRule.scanDepthTurns),
    probability:probability>1 ? probability/100:probability,promptSlot};
  if (!kernelValidators.canonActivationRule.check(activationRule)) invalid("Check the World Book activation settings.");
  return {...text,article:{collectionId:Identity.key(String(book.id ?? book.name ?? sourceId)),
    collectionTitle:book.name ?? sourceId,slug:Identity.key(String(e.slug ?? sourceId+"-"+(e.id ?? e.uid ?? index))),
    title:e.title || e.comment || e.name || primaryKeys[0] || sourceId+" "+index,markdownTemplate:text.template,
    activationRule,promptSlot}};
}

export class SourceParser {
  *chunks(source:Source,sourceId:string,signal:AbortSignal):Generator<Chunk> {
    const {kind,authority,content}=source;
    if (content==null) invalid("Supply source content or a complete upload.");
    const format=(source.format ?? source.name?.split(".").at(-1) ?? "").toLowerCase();
    const binary=typeof content==="string" && (source.encoding==="base64" || /^(epub|png|db|sqlite)$/.test(format) ||
      /^data:[^,]+;base64,/.test(content) || /^(iVBORw0KGgo|UEsDB|U1FMaXRlIGZvcm1hdCAz)/.test(content)) ?
      new SourceContainer(Buffer.from(content.replace(/^data:[^,]+;base64,/,""),"base64")) : undefined;
    let raw=typeof content==="string" ? content : JSON.stringify(content);
    if (binary && kind==="character_card_v2_v3") raw=binary.card();
    else if (binary && kind==="novels") raw=binary.epub();
    else if (binary && kind!=="rpe_v4_db") raw=new TextDecoder("utf-8",{fatal:true}).decode(binary.bytes);
    let ordinal=0;
    function chunk(passage:string,offset:number,converted:Fields,label?:string,pointer?:string):Chunk {
      signal.throwIfAborted();
      if (Buffer.byteLength(passage)+Buffer.byteLength(JSON.stringify(converted))>512*1024)
        invalid("Split this source record into smaller entries.");
      return {kind,authority,ordinal:++ordinal,passage,citation:{sourceId,chapterOrMsg:label ?? String(ordinal),
        byteRange:[offset,offset+Buffer.byteLength(passage)],pointer},converted};
    }
    function chat(d:Fields) {
      const name=d.name ?? d.speaker ?? d.actorId ?? source.actorId;
      const text=body(d);
      if (typeof text!=="string") return invalid("A chat message needs text.");
      const visible=convert(text.replace(/\*\*[\s\S]*?\*\*/g,""));
      return {...visible,chat:true,name,actorId:d.actorId ?? source.actorId,
        speakerColor:name && color(d.speakerColor ?? d.memory_font_colors ?? source.memory_font_colors,name),
        witnesses:Identity.people(d.witnesses ?? d.attendance ?? d.present ?? d.participants ?? (name ? [name]:[])),
        explicitAttendance:[d.witnesses,d.attendance,d.present,d.participants].some(v=>v!=null),
        place:d.place ?? d.location,clockMs:d.worldClockMs,sceneId:d.sceneId ?? d.id,rumors:d.rumors ?? [],
        causedBySceneId:d.causedBySceneId,
        claims:d.claims,openThreads:d.openThreads,protectedUnknowns:d.protectedUnknowns,aliases:d.aliases};
    }
    if (kind==="novels" || kind==="chat_jsonl") {
      let offset=0;
      const records=kind==="chat_jsonl" ? raw.split(/(?<=\n)/):manuscript(raw);
      let chapter="";
      for (const record of records) {
        const base=offset;
        offset+=Buffer.byteLength(record);
        if (!record.trim()) continue;
        if (kind==="chat_jsonl") {
          const passage=record.replace(/\r?\n$/,""), d=json(passage);
          if (body(d)==null && (d.chat_metadata || d.user_name || d.character_name)) {
            if (d.memory_font_colors ?? d.chat_metadata?.memory_font_colors)
              source={...source,memory_font_colors:d.memory_font_colors ?? d.chat_metadata.memory_font_colors};
            continue;
          }
          yield chunk(passage,base,chat(d),String(d.id ?? ordinal+1));
        } else {
          const title=record.match(/^(?:[#]{1,6}\s+|chapter\s+|scene\s*:\s*)([^\n]+)/i)?.[1];
          if (title) chapter=convert(title).literal.slice(0,160);
          const text=convert(record);
          yield chunk(record,base,{...text,actorId:source.actorId},chapter || undefined);
        }
      }
    } else if (kind==="rpe_v4_db") {
      if (!binary) invalid("Upload the SQLite database as base64.");
      for (const {table,row} of binary!.database()) {
        const passage=JSON.stringify(row), d:Fields=row;
        const text=body(d);
        const projection=typeof text==="string" && /^(chat|turn|swipe|take|beat)$/.test(table) ? chat(d) :
          table==="character" && d.name ? {card:d,name:d.name,actorId:d.id} :
          {...convert(typeof text==="string" ? text:passage),record:d};
        yield chunk(passage,0,{...projection,table},table+" "+row._row);
      }
    } else if (kind==="stat_sheet_csv_json" && !/^\s*[\[{]/.test(raw)) {
      for (const {row,offset,passage} of new CsvTable(raw).rows()) yield chunk(passage,offset,{stats:row});
    } else {
      const d=json(raw);
      if (!d || typeof d!=="object") invalid("Check the source document.");
      if (kind==="stat_sheet_csv_json") {
        const rows=Array.isArray(d) ? d : d.rows ?? d.characters;
        if (rows) {
          if (!Array.isArray(rows)) invalid("Provide an array of stat blocks.");
          const path=Array.isArray(d) ? []:[d.rows ? "rows":"characters"];
          for (const {key,passage,offset,pointer} of new JsonSpans(raw).rows(path))
            yield chunk(passage,offset,{stats:rows[Number(key)]},String(Number(key)+1),pointer);
        } else yield chunk(raw,0,{stats:d});
      } else {
        const card=d.data ?? d;
        if (kind==="character_card_v2_v3") {
          if (d.spec && !["chara_card_v2","chara_card_v3"].includes(d.spec)) invalid("Check the character card version.");
          if (format==="scenario_world_card") {
            yield chunk(raw,0,scenario(card));
          } else {
            if (!card.name) invalid("Check the character card name.");
            const colors=card.speakerColor ?? card.memory_font_colors ?? card.extensions?.memory_font_colors ?? d.memory_font_colors ?? source.memory_font_colors;
            const dossier=convert([card.description,card.personality,card.scenario].filter(Boolean).join("\n"));
            const greetings=[card.first_mes,...(card.alternate_greetings ?? [])].filter(Boolean).map(convert);
            yield chunk(raw,0,{...dossier,name:card.name,actorId:source.actorId ?? card.actorId,
              card:{name:card.name,aliases:card.aliases ?? [],speakerColor:color(colors,card.name),
                dossier:dossier.template,greetings},fields:[...dossier.fields,...greetings.flatMap(g=>g.fields)]});
          }
        }
        const book=kind==="lumiverse_world_book" ? d.world_book ?? d : card.character_book;
        if (book || kind==="lumiverse_world_book") {
          if (!book?.entries) invalid("A World Book needs entries.");
          const path=kind==="lumiverse_world_book" ? (d.world_book ? ["world_book"]:[]) :
            [...(d.data ? ["data"]:[]),"character_book"];
          for (const {key,passage,offset,pointer} of new JsonSpans(raw).rows([...path,"entries"]))
            yield chunk(passage,offset,article(book,book.entries[key],key,sourceId),key,pointer);
        }
      }
    }
    if (!ordinal) invalid("The source contains no readable passages.");
  }
}

export const parseSourceOp=defineAsyncOp({
  name:"ingestion.source",plane:"worker-terminal",moduleUrl:import.meta.url,
  inputSchema:obj({source:sourceSchema,sourceId:str()}),timeoutMs:30000,memoryBudgetMiB:128,maxInputBytes:4194304,
  async fn(ctx,{source,sourceId}) { return Array.from(new SourceParser().chunks(source,sourceId,ctx.signal)); },
});
