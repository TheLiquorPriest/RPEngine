// API §11. Read a bounded reverse window from the runtime journal.
import { createReadStream } from "node:fs";
import { join } from "node:path";
export async function readRuntimeLogs(signal:AbortSignal,{dataDir,cursor,limit=50,...filters}:{
    dataDir:string;cursor?:string;limit?:number;level?:string;area?:string;worldId?:string;jobId?:string;turnSeq?:number}) {
    if (cursor && !/^\d+$/.test(cursor)) throw new Error("Invalid log cursor");
    const file = join(dataDir,"runtime.jsonl");
    const items:Record<string,unknown>[] = [];
    if (!(await Bun.file(file).exists())) return {items,nextCursor:null};
    const end = Math.min(Number(cursor ?? Infinity),Bun.file(file).size);
    const start = Math.max(0,end-256*1024);
    const lines:Buffer[] = [];
    if (end>0) for await (const b of createReadStream(file,{start,end:end-1,signal})) lines.push(b);
    const data = Buffer.concat(lines);
    let at = data.length,bytes = 0;
    while (at>0) {
      const nl = at<2 ? -1 : data.lastIndexOf(10,at-2);
      if (nl===-1 && start>0) break;
      const line = data.subarray(nl+1,at);
      at = nl+1;
      try {
        const row = JSON.parse(line.toString());
        if (Object.entries(filters).every(([key,v])=>row[key]===v)) {
          if (bytes+line.length>240*1024) { at+=line.length;break; }
          items.push(row);
          bytes+=line.length;
          if (items.length>=limit) break;
        }
      } catch { /* A crash can leave an incomplete final record. */ }
    }
    if (at===data.length && end>0) throw new Error("Invalid log record size");
    return {items,nextCursor:at+start ? String(at+start) : null};
}
