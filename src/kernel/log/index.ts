// CORE §1.4, API §11 #9. Capture correlation fields at emission time and
// serialize rotation and appends across logger instances in this isolate.
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { redactSecrets } from "./redact";
export { redactSecrets };

export type FlightLogLevel = "debug" | "info" | "warn" | "error";
export type FlightLogArea = "runtime" | "migration" | "http" | "turn" | "seat" | "draft" | "chord" | "update";
export interface FlightLogFields {
  readonly area: FlightLogArea;
  readonly event: string;
  readonly message: string;
  readonly worldId?: string;
  readonly branchId?: string;
  readonly turnSeq?: number;
  readonly takeId?: string;
  readonly jobId?: string;
  readonly seatId?: string;
  readonly role?: string;
  readonly connectionId?: string;
  readonly connectionName?: string;
  readonly modelId?: string;
  readonly effort?: string;
  readonly tool?: string;
  readonly toolLabel?: string;
  readonly durationMs?: number;
  readonly status?: number | string;
  readonly data?: Readonly<Record<string, unknown>>;
}
export interface FlightLogger {
  log(level: FlightLogLevel, fields: FlightLogFields): void;
  debug(fields: FlightLogFields): void;
  info(fields: FlightLogFields): void;
  warn(fields: FlightLogFields): void;
  error(fields: FlightLogFields): void;
  flush(): Promise<void>;
}

const maxBytes = 16 * 1024 * 1024;
const correlations = ["worldId","branchId","turnSeq","takeId","jobId","seatId","role","connectionId",
  "connectionName","modelId","effort","tool","toolLabel","durationMs","status"] as const;
let queue = Promise.resolve();

async function append(dir: string, line: string) {
  const file = join(dir,"runtime.jsonl");
  try {
    const {size} = await stat(file);
    if (size + Buffer.byteLength(line) > maxBytes) await rename(file, file + ".1");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(dir,{recursive:true,mode:0o700});
  }
  await appendFile(file,line,{mode:0o600});
}

function output(level: FlightLogLevel, line: string) {
  const stream = level === "warn" || level === "error" ? process.stderr : process.stdout;
  try { stream.write(line.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g," ") + "\n"); }
  catch { /* A closed pipe must not interrupt the file queue or its caller. */ }
}

function reportFailure(action: string, error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const status = typeof code === "string" && /^E[A-Z]{2,20}$/.test(code) ? " status=" + code : "";
  output("error",new Date().toISOString() + " ERROR [runtime] runtime.log_fault" + status +
    " — Could not " + action + " the runtime log.");
}

function logger(log: FlightLogger["log"], flush: FlightLogger["flush"]): FlightLogger {
  return {log,flush,debug:f=>log("debug",f),info:f=>log("info",f),warn:f=>log("warn",f),error:f=>log("error",f)};
}

export function createFlightLogger(dataDir?: string): FlightLogger {
  let tail = Promise.resolve();
  return logger((level,fields)=>{
    try {
      const ts = Date.now(), iso = new Date(ts).toISOString();
      const {area} = fields, event = redactSecrets(fields.event), message = redactSecrets(fields.message);
      const ids: Record<string,unknown> = {};
      for (const key of correlations) {
        const value = fields[key];
        if (value !== undefined) ids[key] = redactSecrets(value);
      }
      const data = redactSecrets(fields.data);
      if (dataDir) {
        const line = JSON.stringify({ts,timestamp:ts,iso,level,area,event,message,...ids,data}) + "\n";
        tail = queue = queue.then(()=>append(dataDir,line)).catch(error=>reportFailure("write",error));
      }
      if (level === "debug" && process.env.RPE_LOG_DEBUG !== "1") return;
      const summary = [iso,level.toUpperCase(),"["+area+"]",event];
      for (const [key,value] of [...Object.entries(ids),...Object.entries(data ?? {})]) {
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
          summary.push(key+"="+(typeof value === "string" && /\s/.test(value) ? JSON.stringify(value) : value));
      }
      output(level,summary.join(" ")+" — "+message);
    } catch (error) { reportFailure("format",error); }
  },()=>tail);
}

let active = createFlightLogger();
export function configureFlightLog(dataDir: string): FlightLogger {
  return active = createFlightLogger(dataDir);
}
export function getFlightLogger(): FlightLogger {
  return active;
}
export function flushFlightLog(): Promise<void> {
  return queue;
}
export const flightLog: FlightLogger = logger((level,fields)=>active.log(level,fields),flushFlightLog);
