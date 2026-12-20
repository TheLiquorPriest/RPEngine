// CORE §§1.3, 13.1. Lumiverse owns these files, including its live WAL.
// Read just one chat at a time. Never checkpoint or recover the source.
import { Database } from "bun:sqlite";
import { realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { jsonOrText } from "./staging";

export async function configuredLumiverse(dataDir?: string) {
  if (!dataDir) return;
  try {
    const config = Bun.file(join(dataDir,"config.json"));
    if (!await config.exists()) return;
    const path = (await config.json())?.lumiverse?.database;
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

interface Chat { id: string; name: string|null; updated_at: number }
interface Message {
  id: string; index_in_chat: number; is_user: number; content: string;
  swipes: string; swipe_id: number; send_date: number; swipe_dates: string;
}
export interface Telling {
  id: string; index: number; user: boolean; text: string; active: number;
  swipes: string[]; dates: (number|null)[]; sent: number;
}
const chatSql = "SELECT id,name,updated_at FROM chats WHERE id=? LIMIT 1";
const messagesSql = `SELECT id,index_in_chat,is_user,content,swipes,swipe_id,send_date,swipe_dates
  FROM messages WHERE chat_id=? ORDER BY index_in_chat ASC`;
const clean = (s: string) => s.replaceAll("\0","");
function telling(row: Message): Telling {
  const values = jsonOrText(row.swipes), dates = jsonOrText(row.swipe_dates);
  const content = clean(row.content ?? "");
  const swipes: string[] = Array.isArray(values) && values.length && values.every(s => typeof s==="string")
    ? values.map(clean) : [content];
  const active = Number.isInteger(row.swipe_id) && row.swipe_id>=0 && row.swipe_id<swipes.length ? row.swipe_id : -1;
  return {id:row.id,index:row.index_in_chat,user:row.is_user===1,text:swipes[active] ?? content,active,
    swipes,dates:Array.isArray(dates) ? dates.map(v => Number.isFinite(v) ? v : null) : [],sent:milliseconds(row.send_date)};
}

export class SourceUnavailable extends Error {
  constructor() { super("Lumiverse history was unavailable or changed while being read. Will retry on a later boot."); }
}

async function stamp(path: string) {
  const files = await Promise.all(["","-wal","-journal"].map(async suffix => {
    try {
      const s = await stat(path+suffix,{bigint:true});
      if (!s.isFile() || (suffix==="-journal" && s.size)) throw new SourceUnavailable();
      return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(":");
    } catch (error) {
      if (suffix && (error as NodeJS.ErrnoException).code==="ENOENT") return "";
      throw new SourceUnavailable();
    }
  }));
  return files;
}

async function openSource(path: string, queries: string[]) {
  let db: Database|undefined;
  try {
    path = await realpath(path);
    const before = await stamp(path);
    // Do not let SQLite create a missing WAL on a writable directory.
    const header = await Bun.file(path).slice(0,20).bytes();
    if (header[18]===2 && !before[1]) throw new SourceUnavailable();
    // unix-none implements no file locks. SQLite's connection-local exclusive
    // mode on this VFS keeps the WAL index in heap instead of mapping -shm.
    // Check the source stamp before accepting this lock-free snapshot.
    db = new Database(pathToFileURL(path).href+"?mode=ro&vfs=unix-none",{readonly:true});
    db.run("PRAGMA locking_mode=EXCLUSIVE");
    db.run("PRAGMA query_only=ON");
    if (db.query<{query_only:number},[]>("PRAGMA query_only").get()?.query_only!==1) throw new SourceUnavailable();
    db.run("BEGIN");
    for (const query of queries) db.query(query);
    return {
      db,
      async verify() {
        const after = await stamp(path);
        if (after.some((s,i) => s!==before[i])) throw new SourceUnavailable();
      },
      [Symbol.dispose]() { this.db.close(); },
    };
  } catch {
    db?.close();
    console.warn(new SourceUnavailable().message);
  }
}

export class LumiverseReader {
  private constructor(private source: NonNullable<Awaited<ReturnType<typeof openSource>>>) {}

  static async open(path?: string) {
    const source = path && await openSource(path,[chatSql,messagesSql]);
    if (source) return new LumiverseReader(source);
  }

  chat(id: string) {
    try {
      const row = this.source.db.query<Chat,[string]>(chatSql).get(id);
      if (row) return {name:clean(row.name ?? "").trim() || undefined,updatedAt:milliseconds(row.updated_at)};
    } catch { throw new SourceUnavailable(); }
  }

  *messages(id: string) {
    try {
      using statement = this.source.db.prepare<Message,[string]>(messagesSql);
      for (const row of statement.iterate(id)) yield telling(row);
    } catch { throw new SourceUnavailable(); }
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
