// CORE §§11, 13.2–13.3 and API §§2–3, 10–12. Owner routes keep server paths,
// release channels, target hosts and worker operations separate from document data.
import { link, lstat, mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { bool, int, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, openPostgresStorage, type RphDaemonHandle } from "rp-harness";
import { createSession } from "@earendil-works/pi-durable";
import { initSessionLineage, MuxLineageDocToken } from "pi-multiplex";
import { createBackupOp, duplicateWorldOp, exportChronicleOp, exportWorldBundleOp, importWorldBundleOp,
  listBackups, storageStatus, storageTidyOp, verifyBackupOp } from "../../kernel/backups";
import { activeChannel, approvedRestart, backupId, channelSchema, checkUpdateOp, readRuntimeLogs, releaseVersion, rollbackPlan } from "../../kernel/update";
import { runProgram } from "../../kernel/update/restart";
import { buildRelease } from "../../kernel/update/installation";
import { home, release, selection as selectedRelease } from "../../kernel/update/releases";
import { socketDirectory } from "../server/socket";
import { appLogAreas } from "../auth";
import { ApiFault, branch, denied, empty, id, invalid, label, page, seq, world, type Context, type Route } from "../server/wire";
import { ensureSystemOpsSchema, opsRoute } from "./schema";
import { fileRoutes } from "./files";
import { companyRoutes } from "./company";
import { workRoutes } from "./work";
import { mediaRoutes } from "./media";
import { requireSystemConsent, ruleRoutes } from "./rules";
import { readSystemSettings, settingsRoutes } from "./settings";
import { monitorSocket, type RecoveryAction } from "./command-socket";

export * from "../../kernel/backups";
export * from "../../kernel/update";
export * from "./command-socket";
export { ensureSystemOpsSchema, readSystemSettings };
export { mediaProviderOp, webSearchConnection } from "./media";
export { setSystemConsent, requireSystemConsent, recordSystemFiring } from "./rules";
export { fileRequestOp } from "./files";
export { undoJobOp, systemToolDefinitions, systemToolAccess } from "./work";

const flag = union([bool(),oneOf(["true","false"])]);
const natural = union([seq,str({pattern:"^[0-9]+$"})]);
const selection = {includeChronicle:opt(flag),includeBranches:opt(flag)};
const target = {newWorldId:opt(id),title:opt(label)};
const chronicle = obj({format:oneOf(["markdown","epub","json"]),fromTurnSeq:opt(natural),toTurnSeq:opt(natural)});
const channel = obj({channel:opt(channelSchema),expectedVersion:opt(id)});
const logFilter = str({ minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9_,-]+$" });
const logQuery=obj({cursor:page.cursor,limit:page.limit,level:opt(logFilter),area:opt(logFilter),
  turnSeq:opt(seq),worldId:opt(id),jobId:opt(id)});
// An app event can still contain a story path, a provider error, or a
// migration diagnostic in its message or data. Only expose known labels.
const appEvents=new Map([
  ["runtime.boot","Starting the server."],["runtime.ready","Server ready."],["runtime.shutdown","Shutting down."],
  ["rph.error","Session service error."],["http.client_disconnect","Client disconnected."],
  ["http.fault","Network request failed."],["chord.branch_watch_attached","Live sync connected."],
  ["migration.start","Starting the upgrade."],["migration.step","Upgrade step recorded."],
  ["migration.done","Upgrade complete."],["migration.fault","Upgrade failed. Check the upgrade report."],
  ["migration.wiki_repair","Wiki repair completed."],["migration.wiki_repair_deferred","Wiki repair deferred."],
  ["hydrate.campaign_summary","Campaign import completed."],
]);
const migrationSteps=new Map([
  ["catalog","Checking the source database."],["backup","Preparing the pre-upgrade backup."],
  ["sources","Reading legacy records and media."],["compile","Converting legacy records."],
  ["publish","Verifying and publishing the converted records."],["roster","Restoring company profiles."],
  ["campaign","Restoring campaign files and windows."],
]);
async function runtimeLogs(c:Context,q:Static<typeof logQuery>) {
  const dataDir=c.owner!.dataDir;
  if (c.viewer.veilPolicy==="open") return readRuntimeLogs(c.signal,{dataDir,...q});
  const requested=q.area?.toLowerCase().split(",");
  const area=appLogAreas.filter(a=>!requested || requested.includes(a)).join(",");
  if (!area) denied();
  const {items,nextCursor}=await readRuntimeLogs(c.signal,{dataDir,area,level:q.level,cursor:q.cursor,limit:q.limit});
  return {nextCursor,items:items.flatMap(row=>{
    if (row.turnSeq!=null || row.seatId!=null || row.takeId!=null || row.role!=null) return [];
    const area=appLogAreas.find(a=>typeof row.area==="string" && a===row.area.toLowerCase());
    const level=typeof row.level==="string" && row.level.toLowerCase();
    if (!area || !level || !["info","debug","warn","error"].includes(level)) return [];
    const event=typeof row.event==="string" && appEvents.has(row.event) ? row.event : undefined;
    const stage=(row.data as {stage?:unknown}|null)?.stage;
    const step=event==="migration.step" && typeof stage==="string" ? migrationSteps.get(stage) : undefined;
    const message=step ?? (event ? appEvents.get(event) : undefined) ?? {runtime:"Server activity",migration:"Migration activity",
      update:"Update activity",http:"Network activity",chord:"Live sync activity"}[area];
    return [{area,level,event,message,timestamp:typeof row.timestamp==="number" ? row.timestamp : undefined,
      durationMs:typeof row.durationMs==="number" ? row.durationMs : undefined,
      status:typeof row.status==="number" ? row.status : undefined}];
  })};
}
const base = (c:Context)=>({connectionUrl:c.connectionUrl,dataDir:c.owner!.dataDir});
const select = (q:{includeChronicle?:string|boolean;includeBranches?:string|boolean})=>({
  includeChronicle:String(q.includeChronicle)==="true",includeBranches:String(q.includeBranches)==="true",
});
async function download(c:Context,extension:string,type:string,write:(path:string)=>Promise<{byteSize:number}>) {
  const dir = await mkdtemp(join(c.owner!.dataDir,".export-"));
  const path = join(dir,"export."+extension);
  try {
    const {byteSize} = await write(path);
    c.signal.throwIfAborted();
    // The open descriptor survives unlink. Closing or cancelling the response
    // releases the last reference, including a disconnect during a large export.
    const file = await open(path,"r");
    try {
      const stream = file.createReadStream({autoClose:true,signal:c.signal});
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream,{headers:{
        "content-type":type,"content-length":String(byteSize),
        "content-disposition":'attachment; filename="'+c.w+'.'+extension+'"',
      }});
    } catch (e) { await file.close();throw e; }
  } finally { await rm(dir,{recursive:true,force:true}); }
}
async function manuscript(c:Context,q:Static<typeof chronicle>) {
  const from = q.fromTurnSeq==null ? undefined : Number(q.fromTurnSeq);
  const to = q.toTurnSeq==null ? undefined : Number(q.toTurnSeq);
  if (from!=null && to!=null && to<from) invalid();
  const type = {markdown:"text/markdown; charset=utf-8",epub:"application/epub+zip",json:"application/json"};
  return await download(c,q.format==="markdown" ? "md" : q.format,type[q.format],path=>
    c.supervisor.dispatch(exportChronicleOp,{connectionUrl:c.connectionUrl,worldId:c.w,branchId:c.b,path,
      format:q.format,fromTurnSeq:from,toTurnSeq:to},{signal:c.signal}));
}
// CORE §§2, 13. Migrated branches may have only a synthetic ID. Bundle
// imports already reserve a scoped catalog row, but still need Pi lineage.
export async function provisionBranchSessions(daemon:RphDaemonHandle,worldId?:string) {
  const {sql}=daemon.pg;
  type Row={world_id:string;branch_id:string;rph_session_id:string;label:string;disposition:"live"|"rehearsal"};
  let after:Row|undefined;
  for (;;) {
    const rows = await sql<Row[]>`select world_id,branch_id,rph_session_id,label,disposition from rpe_v5.rpe_branch
      where disposition in ('live','rehearsal')
        ${worldId===undefined ? sql`` : sql`and world_id=${worldId}`}
        ${after ? sql`and (world_id,branch_id)>(${after.world_id},${after.branch_id})` : sql``}
      order by world_id,branch_id limit 50`;
    if (!rows.length) return;
    const sessions=await Promise.all(rows.map(row=>daemon.catalog.getSession(row.rph_session_id)));
    for (const [index,row] of rows.entries()) {
      const summary=sessions[index];
      const scope={worldId:row.world_id,branchId:row.branch_id};
      const valid=summary && !summary.archived && summary.scope?.worldId===scope.worldId && summary.scope.branchId===scope.branchId;
      if (valid && worldId===undefined) continue;
      const created=valid ? undefined : await daemon.catalog.createSession({kind:"branch",title:row.label,scope});
      const sessionId=created?.id ?? row.rph_session_id;
      let linked=!created;
      try {
        const writer=createSession(await openPostgresStorage(sql,sessionId,{ownsPool:false}));
        try {
          if (created || !await writer.snapshot(MuxLineageDocToken,"header",BACKGROUND_CONTEXT))
            await writer.commit(tx=>initSessionLineage(tx,{sessionId,disposition:row.disposition}),BACKGROUND_CONTEXT);
        } finally { await writer.close(BACKGROUND_CONTEXT); }
        if (created) {
          const updated=await sql`update rpe_v5.rpe_branch set rph_session_id=${sessionId}
            where world_id=${row.world_id} and branch_id=${row.branch_id} and rph_session_id=${row.rph_session_id}
              and disposition=${row.disposition} returning branch_id`;
          linked=updated.length>0;
        }
      } finally {
        if (!linked) await daemon.catalog.deleteSession(sessionId);
      }
    }
    after=rows.at(-1);
  }
}
async function initialize(c:Context,world:{worldId:string}) {
  await provisionBranchSessions(c.owner!.daemon,world.worldId);
  return world;
}
async function upload(c:Context,source:Uint8Array|Request,q:{title?:string;newWorldId?:string}) {
  const dir = await mkdtemp(join(c.owner!.dataDir,".import-"));
  const path = join(dir,"bundle.rpe-world");
  try {
    if (source instanceof Request) await pipeline(source.body!,async function* (chunks) {
      let total=0;
      for await (const chunk of chunks) { if ((total+=chunk.byteLength)>128*1024*1024) invalid(); yield chunk; }
    },createWriteStream(path,{flags:"wx",mode:0o600}),{signal:c.signal});
    else await Bun.write(path,source);
    const result = await c.supervisor.dispatch(importWorldBundleOp,{...base(c),path,...q},{signal:c.signal});
    return await initialize(c,result);
  } finally { await rm(dir,{recursive:true,force:true}); }
}
// Call after the same owner authorization and before the small JSON body decoder.
export async function importWorldRequest(c:Context,request:Request) {
  if (!c.viewer.authenticated || c.viewer.principalKind!=="owner" || c.viewer.veilPolicy!=="open") denied();
  if (!request.body || request.method!=="POST" || new URL(request.url).search) invalid();
  await ensureSystemOpsSchema(c.sql,c.connectionUrl);
  if (new URL(request.url).pathname.endsWith("/backups/restore")) {
    await recoveryMonitor(c);
    const dir=await mkdtemp(join(c.owner!.dataDir,".restore-")),path=join(dir,"upload.rpe-backup");
    try {
      await pipeline(request.body,createWriteStream(path,{flags:"wx",mode:0o600}),{signal:c.signal});
      return await recovery(c,{operation:"restore",path});
    } finally { await rm(dir,{force:true,recursive:true}); }
  }
  const limit=128*1024*1024;
  if (Number(request.headers.get("content-length"))>limit) invalid();
  return await upload(c,request,{});
}
const portable:Route[] = [
  opsRoute("POST",world+"/duplicate",obj({...target,...selection}),async (c,q)=>{
    const result = await c.supervisor.dispatch(duplicateWorldOp,{...base(c),worldId:c.w,...select(q),
      newWorldId:q.newWorldId,title:q.title},{signal:c.signal});
    return await initialize(c,result);
  }),
  opsRoute("POST","/worlds/import",obj({...target,data:str({minLength:1,pattern:"^[a-zA-Z0-9+/]+=*$"})}),
    (c,{data,...q})=>upload(c,Buffer.from(data,"base64"),q)),
  ...["GET","POST"].flatMap(method=>[
    opsRoute(method,world+"/export",obj(selection),(c,q)=>download(c,"rpe-world","application/octet-stream",
      path=>c.supervisor.dispatch(exportWorldBundleOp,{...base(c),worldId:c.w,path,...select(q)},{signal:c.signal}))),
    opsRoute(method,branch+"/chronicle/export",chronicle,manuscript),
  ]),
];

async function recoveryMonitor(c:Context) {
  const path=await monitorSocket(socketDirectory(c.owner!.dataDir));
  if (path) return path;
  // Only separately enrolled installations need an explicit recovery grant.
  // The built-in monitor already runs under the local owner's private socket.
  await requireSystemConsent(c.sql,"recovery","recovery");
}
async function recovery(c:Context,q:RecoveryAction) {
  const monitor=await recoveryMonitor(c);
  const dataDir=c.owner!.dataDir;
  if (q.operation==="rollback") await rollbackPlan({...q,dataDir});
  const dir=socketDirectory(dataDir);
  if (["restart","rollback","update"].includes(q.operation)) {
    const argv=await approvedRestart(dataDir);
    if (argv && q.operation==="restart" && !monitor) {
      await runProgram(argv,c.signal,"The approved restart command");
      return Response.json({stage:"restarted"});
    }
  }
  // The live engine can check its own work before handing a supervised
  // action directly to the monitor. Uploaded paths stay on the command
  // socket until the synchronous restore has released the temporary file.
  const supervised=monitor && !q.path;
  if (supervised && c.owner!.kernel.resources()["control-main"].activeTasks)
    throw new ApiFault("head_seq_conflict","Wait for active work to finish.");
  const path = supervised ? monitor : join(dir,"command.sock");
  return await fetch("http://localhost/_local/recovery",{unix:path,method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify(q),signal:c.signal,redirect:"error"});
}
const status = (c:Context)=>storageStatus(c.sql,base(c));
async function restartAllowed(c:Context) {
  try {
    await recoveryMonitor(c);
    await approvedRestart(c.owner!.dataDir);
    return true;
  }
  catch (e) {
    if ((e as {code?:string}).code==="owner_consent_required") return false;
    throw e;
  }
}
async function updateStatus(c:Context) {
  const dataDir=c.owner!.dataDir,app=home({dataDir});
  const [channel,restart]=await Promise.all([activeChannel(dataDir),restartAllowed(c)]);
  if (!await release(app,"current")) {
    const {version,schemaVersion,releaseSeq}=await buildRelease();
    return {stage:"idle",version,current:version,channel,schemaVersion,releaseSeq,restartAllowed:restart};
  }
  const {current,meta,state,high}=await selectedRelease(app);
  return {stage:"idle",...state,...meta,version:current,current,channel,highestReleaseSeq:high,restartAllowed:restart};
}
async function check(c:Context,q:Static<typeof channel>) {
  const dataDir=c.owner!.dataDir;
  const result=await c.supervisor.dispatch(checkUpdateOp,{dataDir,...q,channel:q.channel ?? await activeChannel(dataDir)},{signal:c.signal});
  return {...result,restartAllowed:await restartAllowed(c)};
}
const operations:Route[] = [
  opsRoute("GET","/storage",empty,status),
  opsRoute("GET","/storage/status",empty,status),
  opsRoute("POST","/storage/tidy",obj({dryRun:bool(),keepBackups:opt(int({minimum:1})),beforeMs:opt(seq)}),async (c,q)=>{
    const {values} = await readSystemSettings(c.sql,{},["retention.days","retention.keepBackups"]);
    return await c.supervisor.dispatch(storageTidyOp,{...base(c),dryRun:q.dryRun,
      beforeMs:q.beforeMs ?? Math.max(0,Date.now()-Number(values["retention.days"])*86400000),
      keepBackups:q.keepBackups ?? Number(values["retention.keepBackups"])},{signal:c.signal});
  }),
  opsRoute("GET","/backups",obj({cursor:page.cursor,limit:page.limit}),async (c,q)=>
    listBackups({dataDir:c.owner!.dataDir,...q})),
  opsRoute("POST","/backups",empty,async c=>{
    const {path,...result} = await c.supervisor.dispatch(createBackupOp,base(c),{signal:c.signal});
    return result;
  }),
  opsRoute("GET","/backups/:id/download",empty,async c=>{
    const id=c.params.id,dataDir=c.owner!.dataDir;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) invalid();
    return download(c,"rpe-backup","application/gzip",async path=>{
      await link(join(dataDir,"backups",id+".rpe-backup"),path);
      const file=await lstat(path);
      if (!file.isFile()) invalid();
      await c.supervisor.dispatch(verifyBackupOp,{dataDir,path},{signal:c.signal});
      return {byteSize:file.size};
    });
  }),
  opsRoute("POST","/backups/restore",obj({id}),async (c,{id})=>recovery(c,{operation:"restore",id})),
  opsRoute("POST","/backups/:id/restore",empty,c=>recovery(c,{operation:"restore",id:c.params.id})),
  opsRoute("GET","/runtime/logs",logQuery,runtimeLogs),
  opsRoute("GET","/runtime/update",channel,(c,q)=>q.channel || q.expectedVersion ? check(c,q) : updateStatus(c)),
  opsRoute("POST","/runtime/update",obj({channel:opt(channelSchema),expectedVersion:opt(id),action:opt(oneOf(["check","apply"]))}),
    async (c,{action,...q})=>action==="apply" ? recovery(c,{operation:"update",...q,channel:q.channel ?? await activeChannel(c.owner!.dataDir)}) : check(c,q)),
  opsRoute("GET","/runtime/update/status",empty,updateStatus),
  opsRoute("POST","/runtime/update/apply",channel,async (c,q)=>recovery(c,{operation:"update",...q,channel:q.channel ?? await activeChannel(c.owner!.dataDir)})),
  opsRoute("POST","/runtime/update/rollback",obj({targetVersion:opt(releaseVersion),restoreBackupId:opt(backupId)}),
    (c,q)=>recovery(c,{operation:"rollback",...q})),
  opsRoute("POST","/runtime/restart",empty,c=>recovery(c,{operation:"restart"})),
];
export const systemOpsRoutes:Route[] = [
  ...portable,...workRoutes,...companyRoutes,...fileRoutes,...ruleRoutes,...settingsRoutes,...operations,...mediaRoutes,
];
