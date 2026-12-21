// CORE §13.3. Recovery never exports raw configuration, exception objects,
// arbitrary structured fields or owner credentials.
import { join } from "node:path";
import { readRuntimeLogs } from "./logs";
import { localJson } from "./restart";

const privateText=/(?:password|passwd|secret|token|api[-_ ]?key|private[-_ ]?key|owner[-_ ]?key|authorization|bearer|sessionid|cookie|credential|passphrase|sign[-_ ]?in code|client[-_ ]?id|(?:^|\W)key\b|[a-z]+:\/\/\S+@|[?&]\w+=|[a-z0-9_+/-]{32,})/i;
export function cleanMessage(value:unknown) {
  if (typeof value!=="string") return;
  if (privateText.test(value)) return "Private details removed.";
  return value.replace(/[\x00-\x1f\x7f]/g," ").slice(0,2048);
}
const label=(v:unknown)=>typeof v==="string" && /^[a-zA-Z0-9._-]{1,128}$/.test(v) ? v : undefined;
const number=(n:unknown)=>Number.isSafeInteger(n) ? n as number : undefined;
export async function updateInfo(dataDir:string) {
  const state=await localJson(join(dataDir,"app/update.json")) ?? {};
  return {stage:label(state.stage) ?? "idle",version:label(state.version),current:label(state.current),
    previous:label(state.previous),channel:label(state.channel),releaseSeq:number(state.releaseSeq),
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
