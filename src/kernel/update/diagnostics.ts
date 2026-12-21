// CORE §13.3. Recovery never exports raw configuration, exception objects,
// arbitrary structured fields or owner credentials.
import { join } from "node:path";
import { readRuntimeLogs } from "./logs";
import { localJson } from "./restart";
import { activeChannel, home, release } from "./releases";

// Match credential values in headers, JSON, connection strings and plain
// diagnostics. A SQL key error or a parser's "Unexpected token" is useful.
const field=/((?<!unexpected |duplicate |foreign )\b(?:[a-z0-9]+_)*(?:password|passwd|passphrase|(?:client[-_ ]?)?secret|(?:api|owner|private|connection)[-_ ]?key|(?:access|owner|auth|refresh|session|csrf|bearer)[-_ ]?token|token|sessionid|credential|rpe_sid|rpe_recovery|x-rpe-csrf|sign[-_ ]?in code|key)\b["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&"']+)/gi;
const token=/(\b(?:bearer|owner[-_ ]?(?:key|token)|api[-_ ]?key)\s+)(?!missing\b|required\b|invalid\b|at\b)[a-z0-9._~+\/=-]+/gi;
const opaque=/(?<![\w./\\-])(?:sk-[a-z0-9_-]+|[a-z0-9_-]{43})(?![\w/\\-]|\.[a-z0-9])/gi;
export function cleanMessage(value:unknown) {
  if (typeof value!=="string") return;
  return value.replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n]+/gi,"$1[REDACTED]")
    .replace(/[\x00-\x1f\x7f]/g," ")
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/]*@/gi,"$1[REDACTED]@")
    .replace(/(\b(?:authorization|proxy-authorization)\s*["']?\s*[:=]\s*["']?(?:bearer\s+|basic\s+)?)[^\s,;"']+/gi,"$1[REDACTED]")
    .replace(token,"$1[REDACTED]")
    .replace(field,"$1[REDACTED]")
    .replace(opaque,"[REDACTED]").slice(0,2048);
}
const label=(v:unknown)=>typeof v==="string" && /^[a-zA-Z0-9._-]{1,128}$/.test(v) ? v : undefined;
const number=(n:unknown)=>Number.isSafeInteger(n) ? n as number : undefined;
export async function updateInfo(dataDir:string) {
  const state=await localJson(join(dataDir,"app/update.json")) ?? {};
  const current=await release(home({dataDir}),"current");
  return {stage:label(state.stage) ?? "idle",version:label(state.version),current:current ?? label(state.current),
    previous:label(state.previous),channel:await activeChannel(dataDir),releaseSeq:number(state.releaseSeq),
    schemaVersion:number(state.schemaVersion),highestReleaseSeq:number(state.highestReleaseSeq),
    targetSchemaVersion:number(state.targetSchemaVersion),targetReleaseSeq:number(state.targetReleaseSeq),
    schemaPending:state.schemaPending===true,elapsedMs:number(state.elapsedMs),updatedAt:number(state.updatedAt),
    preUpgradeBackupId:label(state.preUpgradeBackupId),backupVersion:label(state.backupVersion),failedAt:label(state.failedAt)};
}
export async function diagnosticConfig(dataDir:string) {
  const cfg=await localJson(join(dataDir,"config.json"));
  if (!cfg) return {present:false};
  return {port:number(cfg.port),address:cfg.address ? "[redacted]" : undefined,
    update:{channel:label(cfg.update?.channel),restartCommand:cfg.update?.restartCommand ? "[redacted]" : undefined},
    otherSettings:"[redacted]"};
}
function row(r:Record<string,unknown>) {
  return {time:number(r.time ?? r.at ?? r.timestamp) ?? cleanMessage(r.timestamp ?? r.time ?? r.at),
    level:cleanMessage(r.level),area:cleanMessage(r.area),
    message:cleanMessage(r.message ?? r.msg ?? r.error) ?? "See the server log for details."};
}
export async function logTail(dataDir:string,signal:AbortSignal,limit:number) {
  const logs:ReturnType<typeof row>[]=[];
  let cursor:string|undefined;
  do {
    const page=await readRuntimeLogs(signal,{dataDir,cursor,limit:limit-logs.length});
    logs.push(...page.items.map(row));
    cursor=page.nextCursor ?? undefined;
  } while (cursor && logs.length<limit);
  return logs;
}
