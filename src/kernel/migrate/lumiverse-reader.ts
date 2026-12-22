// CORE §§1.3, 13.1. Lumiverse owns these files, including its live WAL.
// Read just one chat at a time. Never checkpoint or recover the source.
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { MigrationMedia } from "./media";
import { ident, jsonOrText, type Doc, type Tx } from "./staging";

export async function configuredLumiverse(dataDir?: string) {
  if (!dataDir) return;
  try {
    const config = Bun.file(join(dataDir,"config.json"));
    const path = (await config.exists() && (await config.json())?.lumiverse?.database) ||
      (await Bun.file(join(dataDir,"lumiverse.db")).exists() && "lumiverse.db");
    if (typeof path !== "string" || !path.trim()) return;
    const file = resolve(dataDir,path);
    if ((await stat(file)).isFile()) return file;
  } catch {
    console.warn("The configured Lumiverse database is unavailable. Story import can resume on a later boot.");
  }
}

export function milliseconds(value: number | string | null | undefined) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n < 1e11 ? n*1000 : n) : 0;
}

interface Message {
  id: string; index_in_chat: number; is_user: number; content: string;
  swipes: string; swipe_id: number; send_date: number; swipe_dates: string; extra?: string;
}
export interface Telling {
  id: string; index: number; user: boolean; text: string; active: number;
  swipes: string[]; dates: (number|null)[]; sent: number; systemOnly?: boolean;
}
const clean = (s: string) => s.replaceAll("\0","");
function isSystemOnly(value:unknown) {
  if (typeof value==="string" && !value.includes("spindle_role") &&
      !value.includes("is_system") && !value.includes("_loom_inject")) return false;
  const extra=jsonOrText(value);
  return extra?.spindle_role==="system" || extra?.is_system===true || extra?._loom_inject===true;
}
function telling(row: Message): Telling {
  const values = jsonOrText(row.swipes), dates = jsonOrText(row.swipe_dates);
  const content = clean(row.content ?? ""),systemOnly=isSystemOnly(row.extra);
  const swipes: string[] = Array.isArray(values) && values.length && values.every(s => typeof s==="string")
    ? values.map(clean) : [content];
  const active = Number.isInteger(row.swipe_id) && row.swipe_id>=0 && row.swipe_id<swipes.length ? row.swipe_id : -1;
  return {id:row.id,index:row.index_in_chat,user:row.is_user===1,text:swipes[active] ?? content,active,
    ...(systemOnly && {systemOnly:true}),swipes,dates:Array.isArray(dates) ? dates.map(v => Number.isFinite(v) ? v : null) : [],sent:milliseconds(row.send_date)};
}

export class SourceUnavailable extends Error {
  constructor() { super("Lumiverse history was unavailable or changed while being read. Will retry on a later boot."); }
}

async function sourceFile(path: string) {
  const file = await stat(path,{bigint:true});
  if (!file.isFile()) throw new SourceUnavailable();
  try {
    if ((await stat(path+"-journal")).size>0) throw new SourceUnavailable();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code!=="ENOENT") throw new SourceUnavailable();
  }
  return file;
}

function closeSource(db: Database) {
  try { db.run("ROLLBACK"); } catch { /* BEGIN may have failed. */ }
  db.close();
}

async function openSource(path: string, queries: string[]) {
  let db: Database|undefined;
  try {
    path = await realpath(path);
    const before = await sourceFile(path);
    db = new Database(path,{readonly:true});
    db.run("PRAGMA busy_timeout=5000");
    db.run("PRAGMA query_only=ON");
    db.run("PRAGMA mmap_size=0");
    db.run("PRAGMA cache_size=-4000");
    if (db.query<{query_only:number},[]>("PRAGMA query_only").get()?.query_only!==1) throw new SourceUnavailable();
    db.run("BEGIN");
    // BEGIN is deferred. Pin the read mark before the first chat or metadata
    // lookup, so later commits can extend the WAL without changing our view.
    const probe = db.query("SELECT 1 FROM sqlite_schema LIMIT 1");
    probe.get();
    for (const query of queries) db.query(query);
    return {
      db,
      async verify() {
        try {
          const after = await sourceFile(path);
          if (before.dev!==after.dev || before.ino!==after.ino) throw new SourceUnavailable();
          probe.get();
        } catch { throw new SourceUnavailable(); }
      },
      [Symbol.dispose]() { closeSource(this.db); },
    };
  } catch {
    if (db) closeSource(db);
    console.warn(new SourceUnavailable().message);
  }
}

export const wikiBooksMarker="migration.v51.wiki_chat_books_v1";

export interface LumiverseWorldInfoSettings {
  forceCaseSensitive:boolean;
  forceMatchWholeWords:boolean;
  globalScanDepth:number|null;
  maxRecursionPasses:number;
  maxTokenBudget:number;
}

export const bookOf=(e:Doc)=>String(e.book_id ?? e.bookId ?? e.world_book_id ?? e.book ?? "lore");
export const uidOf=(e:Doc)=>String(e.entry_uid ?? e.entryUid ?? e.uid ?? e.entry_id ?? e.entry ?? e.id);

// CORE §§8.2–8.4, 13.1. The compiler and the one-time repair must agree on
// the imported switches, including forces applied above the individual entry.
export function extractLegacyEntryTriggers(entry:Doc,wi?:LumiverseWorldInfoSettings) {
  const e={...jsonOrText(entry.extensions),...entry};
  const groupName=String(e.group_name || e.group || "").trim();
  return {
    caseSensitive:!!(wi?.forceCaseSensitive || e.case_sensitive || e.caseSensitive),
    wholeWord:!!(wi?.forceMatchWholeWords || e.match_whole_words || e.matchWholeWords || e.wholeWord),
    facet:{
      priority:Number(e.priority ?? 100),orderValue:Number(e.order_value ?? e.order ?? 100),
      scanDepthMessages:e.scan_depth!=null && Number(e.scan_depth)>0 ? Math.trunc(Number(e.scan_depth)):undefined,
      preventRecursion:!!(e.prevent_recursion ?? e.preventRecursion),
      excludeRecursion:!!(e.exclude_recursion ?? e.excludeRecursion),
      delayUntilRecursion:!!(e.delay_until_recursion ?? e.delayUntilRecursion),
      outletOnly:Number(e.position)===8,
      inclusionGroup:groupName ? {groupId:groupName,groupOverride:Boolean(e.group_override ?? e.groupOverride),
        priority:Number(e.group_weight ?? e.priority ?? 100),weight:Number(e.group_weight ?? e.weight ?? 100)}:undefined,
    }
  };
}

export async function seedWikiSettings(tx:Tx,world:string,wi:LumiverseWorldInfoSettings) {
  const [table]=await tx`select to_regclass('rpe_v5.rpe_system_setting') as settings`;
  if (!table.settings) return;
  const depth=wi.globalScanDepth!=null && wi.globalScanDepth>0 ? Math.max(1,Math.ceil(wi.globalScanDepth/2)):2;
  await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value) values
    ('world',${world},'','wiki.inlineTokenBudget',to_jsonb(${wi.maxTokenBudget}::numeric)),
    ('world',${world},'','wiki.scanDepthTurns',to_jsonb(${depth}::numeric)),
    ('world',${world},'','wiki.maxRecursionPasses',to_jsonb(${wi.maxRecursionPasses}::numeric))
    on conflict do nothing`;
}

const nonempty=(id:unknown):id is string=>typeof id==="string" && !!id.trim();
const ids=(value:unknown):string[]=>Array.isArray(value) ? value.filter(nonempty):[];

export class LumiverseReader {
  private constructor(private source: NonNullable<Awaited<ReturnType<typeof openSource>>>) {}

  static async open(path?: string) {
    const source = path && await openSource(path,[]);
    if (source) return new LumiverseReader(source);
  }

  private *query<T>(sql:string,...bindings:SQLQueryBindings[]) {
    try {
      using stmt=this.source.db.prepare<T,SQLQueryBindings[]>(sql);
      yield* stmt.iterate(...bindings);
    } catch (error) {
      if (error instanceof SourceUnavailable) throw error;
      throw new SourceUnavailable();
    }
  }

  columns(table:string) {
    const columns=this.query<{name:string}>("SELECT name FROM pragma_table_info(?) LIMIT 250",table);
    return new Set(Array.from(columns,c=>c.name));
  }

  *records(table:string, where:Record<string,string>={},fields?:string[]) {
    const columns=this.columns(table);
    if (!columns.size || Object.keys(where).some(k=>!columns.has(k))) return;
    const names=(fields ?? [...columns]).filter(k=>columns.has(k)).map(ident);
    if (!names.length) return;
    const filter=Object.keys(where).map(k=>ident(k)+"=?").join(" AND ");
    yield* this.query<Doc>("SELECT "+names.join(",")+" FROM "+ident(table)+(filter ? " WHERE "+filter:""),...Object.values(where));
  }

  chat(id:string) {
    for (const row of this.records("chats",{id},["id","name","updated_at","metadata","character_id","active_branch_id","user_id"])) {
      const metadata=jsonOrText(row.metadata) ?? {};
      return {name:clean(row.name ?? "").trim() || undefined,updatedAt:milliseconds(row.updated_at),
        metadata,characterId:row.character_id,userId:row.user_id,active:row.active_branch_id ?? metadata.active_branch_id};
    }
  }

  private setting(key:string,userId?:string) {
    const where:Record<string,string>={key};
    if (userId && this.columns("settings").has("user_id")) where.user_id=userId;
    for (const row of this.records("settings",where,["value"])) return jsonOrText(row.value);
  }

  worldInfoSettings(userId?:string):LumiverseWorldInfoSettings|undefined {
    const v=this.setting("worldInfoSettings",userId);
    if (v===undefined) return;
    const natural=(n:unknown,fallback:number)=>typeof n==="number" && Number.isFinite(n) && n>=0 ? Math.floor(n):fallback;
    return {
      forceCaseSensitive:v?.forceCaseSensitive===true,forceMatchWholeWords:v?.forceMatchWholeWords===true,
      globalScanDepth:Number.isFinite(v?.globalScanDepth) && v.globalScanDepth>0 ? Math.floor(v.globalScanDepth):null,
      maxRecursionPasses:natural(v?.maxRecursionPasses,3),maxTokenBudget:natural(v?.maxTokenBudget,50000),
    };
  }

  private personaBook(active:unknown,userId?:string) {
    const where:Record<string,string>={};
    if (userId && this.columns("personas").has("user_id")) where.user_id=userId;
    const fields=["id","attached_world_book_id"];
    const find=(id:string)=>{
      for (const row of this.records("personas",{...where,id},fields)) return row;
    };
    if (nonempty(active)) {
      const persona=find(active);
      if (persona) return persona.attached_world_book_id;
    }
    for (const key of ["activePersonaId","active_persona_id"]) {
      const id=this.setting(key,userId);
      if (!nonempty(id)) continue;
      const persona=find(id.replace(/^"|"$/g,""));
      if (persona) return persona.attached_world_book_id;
    }
    for (const p of this.records("personas",{...where,is_default:"1"},fields)) return p.attached_world_book_id;
    let only:Doc|undefined;
    for (const p of this.records("personas",where,fields)) {
      if (only) return;
      only=p;
    }
    return only?.attached_world_book_id;
  }

  chatWorldBookAttachments(chatId:string) {
    const chat=this.chat(chatId);
    if (!chat) return;
    const meta=chat.metadata,attachedBookIds=new Set(ids(meta.chat_world_book_ids));
    let characters:string[]=[];
    if (meta.group===true || meta.group===1) {
      let mode=meta.group_lorebook_mode ?? "follow_card_mode";
      if (mode==="follow_card_mode") mode=meta.group_card_mode==="merge" ? "all":
        meta.group_card_mode==="merge_ignore_muted" ? "all_unmuted":"active_character";
      if (mode==="all" || mode==="all_unmuted") {
        const muted=new Set(ids(meta.group_muted_ids));
        characters=ids(meta.character_ids).filter(id=>mode==="all" || !muted.has(id));
      }
    }
    if (!characters.length && nonempty(chat.characterId)) characters.push(chat.characterId);
    for (const id of new Set(characters)) for (const row of this.records("characters",{id},["extensions"])) {
      const ext=jsonOrText(row.extensions),books=ids(ext?.world_book_ids);
      if (!books.length && nonempty(ext?.world_book_id)) books.push(ext.world_book_id);
      for (const book of books) attachedBookIds.add(book);
    }
    const persona=this.personaBook(meta.active_persona_id,chat.userId);
    if (nonempty(persona)) attachedBookIds.add(persona);
    for (const book of ids(this.setting("globalWorldBooks",chat.userId))) attachedBookIds.add(book);
    if (nonempty(meta.lumibooks_codex_book_id)) attachedBookIds.add(meta.lumibooks_codex_book_id);
    return {attachedBookIds,lumibooksDigestBookId:meta.lumibooks_book_id ? String(meta.lumibooks_book_id):undefined,
      worldInfoSettings:this.worldInfoSettings(chat.userId),userId:chat.userId};
  }

  *forks() {
    for (const row of this.records("chats",{},["id","name","metadata"])) {
      const meta=jsonOrText(row.metadata);
      if (meta?.branched_from) yield {id:String(row.id),parent:String(meta.branched_from),name:row.name,
        at:meta.branch_at_message,source:String(row.id),active:meta.active_branch_id};
    }
    for (const r of this.records("chat_branches")) {
      const source=String(r.chat_id),id=String(r.id ?? r.branch_id),active=this.chat(source)?.active;
      if (id===String(active)) continue;
      const parent=r.parent_branch_id && r.parent_branch_id!==active ? source+":"+r.parent_branch_id : source;
      yield {id:source+":"+id,parent,name:r.name ?? r.label,source,active:id,
        at:r.branch_at_message ?? r.fork_message_id ?? r.branch_at_message_id ?? r.fork_index};
    }
  }

  *messages(id:string, selected?:string) {
    const cols=this.columns("messages");
    if (!cols.has("chat_id")) return;
    const fields=["id","index_in_chat","is_user","content","swipes","swipe_id","send_date","swipe_dates","extra"]
      .filter(k=>cols.has(k)).map(k=>"m."+ident(k)).join(",");
    let active=selected ?? this.chat(id)?.active;
    if (cols.has("branch_id")) {
      const ids=[...this.query<{branch_id:string}>(`SELECT DISTINCT branch_id FROM messages
        WHERE chat_id=? AND branch_id IS NOT NULL LIMIT 2`,id)];
      if (ids.length===1 && !selected) active=ids[0].branch_id;
      if (ids.length>1 && active==null) throw Error("Missing active branch for a multi-branch chat");
    }
    const filter=cols.has("branch_id") ? "AND (branch_id IS NULL OR branch_id=$active)" : "";
    const parent=cols.has("parent_message_id") ? "parent_message_id" : "NULL";
    // Walk only IDs. Keep payloads out of recursive rows and the sort.
    // Cross-branch ancestors are valid when explicitly linked by a parent.
    const query=`WITH RECURSIVE active_path(id,parent,idx) AS (
      SELECT * FROM (SELECT id,${parent},index_in_chat FROM messages WHERE chat_id=$chat ${filter}
        ORDER BY index_in_chat DESC,id DESC LIMIT 1)
      UNION ALL
      SELECT m.id,${parent},m.index_in_chat FROM active_path p JOIN messages m ON m.id=p.parent
        AND m.chat_id=$chat AND m.index_in_chat<p.idx
    ), visible AS (
      SELECT id FROM active_path
      UNION SELECT id FROM messages WHERE chat_id=$chat ${filter}
        AND index_in_chat<(SELECT min(idx) FROM active_path)
        AND NOT EXISTS(SELECT 1 FROM active_path WHERE parent IS NOT NULL)
    ) SELECT ${fields} FROM visible v JOIN messages m ON m.id=v.id AND m.chat_id=$chat
      ORDER BY m.index_in_chat,m.id`;
    for (const row of this.query<Message>(query,{$chat:id,...filter && {$active:active ?? null}})) yield telling(row);
  }

  // A pure v50 upgrade already has the prose. Read only injection metadata
  // for those messages, including swipes on previously selected branches.
  *systemMessages(chat:string) {
    const cols=this.columns("messages");
    if (!cols.has("id") || !cols.has("chat_id") || !cols.has("extra")) return;
    let after:string|undefined;
    for (;;) {
      const cursor=after===undefined ? "" : "AND id>?";
      const rows=this.query<{id:string;extra:string}>(`SELECT id, extra FROM messages
        WHERE chat_id=? ${cursor} AND extra IS NOT NULL
          AND (instr(extra,'spindle_role')>0 OR instr(extra,'is_system')>0 OR instr(extra,'_loom_inject')>0)
        ORDER BY id LIMIT 128`,chat,...after===undefined ? [] : [after]);
      let count=0;
      for (const m of rows) {
        after=m.id;
        count++;
        if (isSystemOnly(m.extra)) yield String(m.id);
      }
      if (count<128) return;
    }
  }

  async images(tx:Tx,path:string,media:MigrationMedia,sample:()=>void) {
    const folder=join(dirname(path),"images");
    const missing=(error:unknown):undefined=>{
      if ((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;
    };
    if (!(await lstat(folder).catch(missing))?.isDirectory()) return;
    // add finishes writing each chunk before requesting the next one.
    let buf=Buffer.allocUnsafe(1024*1024);
    for (const {filename} of this.records("images",{},["filename"])) {
      sample();
      if (!filename || basename(filename)!==filename || filename===".." || filename===".") continue;
      const file=join(folder,filename);
      if (!(await lstat(file).catch(missing))?.isFile()) continue;
      await using source=await open(file,"r").catch(missing);
      if (!source) continue;
      const {size}=await source.stat();
      const digest=await media.add(tx,filename,size,undefined,async (offset,length)=>{
        if (length>buf.byteLength) buf=Buffer.allocUnsafe(length);
        let seen=0;
        while (seen<length) {
          const {bytesRead}=await source.read(buf,seen,length-seen,offset+seen);
          if (!bytesRead) throw new SourceUnavailable();
          seen+=bytesRead;
        }
        return buf.subarray(0,length);
      });
      await tx`insert into v4_images values(${filename},${digest}) on conflict do nothing`;
    }
  }

  verify() { return this.source.verify(); }
  [Symbol.dispose]() { this.source[Symbol.dispose](); }
}

// Older cutovers stored intent in the player field without retaining its
// origin. Read only the identifying columns needed to restore that origin.
export async function oldTurns(dataDir: string) {
  const path = join(dataDir,"rpe.db");
  if (!await Bun.file(path).exists()) return;
  const source = await openSource(path,[]);
  if (!source) return;
  try {
    const fieldsOf = (table: string) => new Set(source.db.query<{name:string},[string]>(
      "SELECT name FROM pragma_table_info(?) LIMIT 250").all(table).map(c => c.name));
    const columns = fieldsOf("turn"), chats = fieldsOf("chat"), projected = fieldsOf("store_proj_turn");
    if (columns.has("id") && columns.has("chat")) {
      const fields = ["id","intent","player_input_raw","active","active_take_id","place_id","place","node","kind","text"]
        .filter(f => columns.has(f));
      const choices = projected.has("turn") && projected.has("chat")
        ? ",EXISTS(SELECT 1 FROM store_proj_turn p WHERE p.chat=t.chat AND p.turn=t.id LIMIT 1) AS projected" : "";
      const query = "SELECT "+fields.join(",")+choices+" FROM turn t WHERE chat=?";
      const meta = ["head","path"].filter(f => chats.has(f));
      return {
        *read(chat: string) {
          try {
            const state = meta.length && chats.has("id") ? source.db.query<{head:string;path:string},[string]>(
              "SELECT "+meta.join(",")+" FROM chat WHERE id=? LIMIT 1").get(chat) : null;
            const path = jsonOrText(state?.path);
            const selected = new Set(Array.isArray(path) ? path.map(p => p.turn) : []);
            using stmt = source.db.prepare<Record<string,any>,[string]>(query);
            for (const row of stmt.iterate(chat)) yield {
              id:row.id,intent:row.intent ?? null,place:row.place_id ?? row.place ?? null,
              player:row.player_input_raw ?? (row.kind==="user" ? row.text : null),
              selected:!!row.active || !!row.projected || row.active_take_id!=null || selected.has(row.id)
                || (row.node!=null && row.node===state?.head),
            };
          } catch { throw new SourceUnavailable(); }
        },
        verify:source.verify,
        [Symbol.dispose]() { source[Symbol.dispose](); },
      };
    }
  } catch { console.warn("Could not read legacy turn metadata."); }
  source[Symbol.dispose]();
}
