// API §11 #9, CORE §1.4. Offsets are exclusive byte ends, newest first.
// Scan at most one window per generation, even for a filter with no hits.
import { open } from "node:fs/promises";
import { join } from "node:path";

const windowBytes = 256 * 1024;
const payloadBytes = 240 * 1024;
// Reserve space for the page object, cursor and JSON array delimiters.
const envelope = 64;

interface LogQuery {
  dataDir: string;
  cursor?: string;
  limit?: number;
  level?: string;
  area?: string;
  worldId?: string;
  jobId?: string;
  turnSeq?: number;
}

function filter(value?: string) {
  return value ? new Set(value.toLowerCase().split(",")) : undefined;
}

export async function readRuntimeLogs(signal: AbortSignal, q: LogQuery) {
  const match = q.cursor === undefined ? undefined : /^(?:([01]):)?(\d+)$/.exec(q.cursor);
  if (match === null || match && !Number.isSafeInteger(Number(match[2]))) throw Error("Invalid log cursor");
  const first = Number(match?.[1] ?? 0), offset = match ? Number(match[2]) : Infinity;
  const levels = filter(q.level), areas = filter(q.area);
  const limit = Math.max(1,Math.min(200,Math.floor(q.limit ?? 50) || 1));
  const items: Record<string,unknown>[] = [];
  let bytes = envelope;
  for (let file = first; file <= 1; file++) {
    signal.throwIfAborted();
    const path = join(q.dataDir,file ? "runtime.jsonl.1" : "runtime.jsonl");
    await using handle = await open(path,"r").catch((error: NodeJS.ErrnoException)=>{
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!handle) continue;
    const {size} = await handle.stat();
    const end = file === first ? Math.min(offset,size) : size;
    if (!end) continue;
    const page = (at: number)=>({items,nextCursor:file+":"+at});
    if (items.length === limit) return page(end);
    const start = Math.max(0,end-windowBytes);
    const buf = Buffer.allocUnsafe(end-start);
    for (let read=0; read<buf.length;) {
      signal.throwIfAborted();
      const {bytesRead} = await handle.read(buf,read,buf.length-read,start+read);
      if (!bytesRead) throw Error("The runtime log changed during the read.");
      read += bytesRead;
    }
    signal.throwIfAborted();
    let at = buf.length, scanned = 0;
    // A cursor inside an oversized record must skip its remaining prefix.
    // Only a true EOF may contain a complete record without a newline.
    if (end < size && buf[at-1] !== 10) at = buf.lastIndexOf(10)+1;
    while (at > 0) {
      if (++scanned > 2048) return page(start+at);
      const stop = buf[at-1] === 10 ? at-1 : at;
      const begin = stop ? buf.lastIndexOf(10,stop-1)+1 : 0;
      // Carry a split record into the next window. When it consumes the
      // entire window it cannot fit a response, so advance by a full window.
      if (!begin && start) return page(at === buf.length ? start : start+at);
      const resume = at;
      at = begin;
      if (begin === stop || stop-begin > payloadBytes-envelope) continue;
      let row: Record<string,unknown>;
      try { row = JSON.parse(buf.toString("utf8",begin,stop)); }
      catch { continue; } // Interrupted append, or a malformed historical row.
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      if (levels && (typeof row.level!=="string" || !levels.has(row.level.toLowerCase())) ||
          areas && (typeof row.area!=="string" || !areas.has(row.area.toLowerCase())) ||
          q.worldId !== undefined && row.worldId !== q.worldId ||
          q.jobId !== undefined && row.jobId !== q.jobId ||
          q.turnSeq !== undefined && row.turnSeq !== q.turnSeq) continue;
      row.timestamp ??= row.ts;
      let length: number;
      try { length = Buffer.byteLength(JSON.stringify(row))+1; }
      catch { continue; } // Excessive nesting in an old record.
      if (length > payloadBytes-envelope) continue;
      if (bytes+length > payloadBytes) return page(start+resume);
      items.push(row);
      bytes += length;
      if (items.length === limit && start+at) return page(start+at);
    }
    if (start) return page(start);
  }
  return {items,nextCursor:null};
}
