// CORE §13.3. The journal records the selected binary, its highest accepted
// sequence and the verified archive that belongs to a schema transition.
import { lstat, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { compile, int, oneOf, str, type Static } from "@earendil-works/pi-schema";
import { Archive } from "../backups/archive";
import { fault, localJson } from "./restart";

export const channelSchema=oneOf(["alpha","beta","rc","stable"]);
export const version=str({pattern:"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$"});
export const backupId=str({pattern:"^[a-zA-Z0-9_-]{1,128}$"});
export const sequence=int({minimum:1,maximum:Number.MAX_SAFE_INTEGER});
const valid=compile(sequence), validId=compile(backupId);
export type Pair={preUpgradeBackupId?:string;backupSha256?:string;backupSchemaVersion?:number;backupVersion?:string};
export type Meta=Pair & {schemaVersion:number;releaseSeq:number;channel?:Static<typeof channelSchema>};
export interface Rollback {dataDir:string;targetVersion?:string;restoreBackupId?:string}
export const home=(q:{dataDir:string})=>resolve(q.dataDir,"app");
export const tree=(app:string,id:string)=>join(app,"releases",id);
export const backupPath=(dir:string,id:string)=>join(dir,"backups",id+".rpe-backup");
export const stateFile=(app:string)=>join(app,"update.json");
export async function save(path:string,state:object) {
  const temp=path+"-"+crypto.randomUUID();
  try {
    await writeFile(temp,JSON.stringify(state),{flag:"wx",mode:0o600});
    await rename(temp,path);
  } finally { await rm(temp,{force:true}); }
}
export async function journal(app:string,state:object) {
  await save(stateFile(app),{...state,updatedAt:Date.now()});
}
export async function activeChannel(dataDir:string):Promise<Static<typeof channelSchema>> {
  for (const name of ["config.json","app/update.json","app/current/release-meta.json","app/current/dist/rpe.files.json"]) {
    const file=Bun.file(join(dataDir,name));
    if (!await file.exists()) continue;
    const state=await file.json(),channel=state?.update?.channel ?? state?.updateChannel ?? state?.channel;
    if (channel!=null && compile(channelSchema).check(channel)) return channel;
  }
  return "alpha";
}
export async function release(app:string,name:string) {
  let link:string;
  try { link=await readlink(join(app,name)); }
  catch (e) {
    const code=(e as NodeJS.ErrnoException).code;
    if (code==="ENOENT" || code==="EINVAL" && (await lstat(join(app,name))).isDirectory()) return null;
    throw e;
  }
  const path=resolve(app,link), id=path.split("/").at(-1)!;
  await checkTree(app,id);
  if (tree(app,id)!==path) throw Error("Invalid release pointer");
  return id;
}
async function checkTree(app:string,id:string) {
  if (!compile(version).check(id) || !(await lstat(tree(app,id))).isDirectory()) throw Error("Invalid release folder");
}
export async function flip(app:string,name:string,id:string) {
  const tmp = join(app,".link-"+crypto.randomUUID());
  try {
    await symlink(join("releases",id),tmp);
    await rename(tmp,join(app,name));
  } finally { await rm(tmp,{force:true}); }
}

export function pair(value?:Pair):Pair {
  if (!value?.preUpgradeBackupId) return {};
  const {preUpgradeBackupId,backupSha256,backupSchemaVersion,backupVersion}=value;
  if (!validId.check(preUpgradeBackupId) || backupSchemaVersion!==undefined && !valid.check(backupSchemaVersion) ||
    backupVersion!==undefined && !compile(version).check(backupVersion)) throw Error("Check the recorded backup.");
  return {preUpgradeBackupId,backupSha256,backupSchemaVersion,backupVersion};
}
export function record(app:string,id:string,meta:Meta) {
  return save(join(tree(app,id),"release-meta.json"),{version:id,...meta});
}
export async function installed(app:string,id:string,state?:Record<string,unknown>):Promise<Meta> {
  await checkTree(app,id);
  const dir=tree(app,id);
  const meta=await localJson(join(dir,"release-meta.json"));
  const selected=state?.current===id || !state?.current && (state?.version===id || !state?.version && await release(app,"current")===id);
  const saved=selected && state?.schemaVersion!==undefined ? state : undefined;
  let value=meta ?? saved;
  if (!value) {
    const manifest=await localJson(join(dir,"manifest.json"));
    const files=await localJson(join(dir,"dist/rpe.files.json"));
    value=manifest?.payload ? JSON.parse(manifest.payload) : manifest ?? files;
    if (files?.schemaVersion>=51 && !value?.schemaVersion) throw Error("Missing installed schema version.");
  }
  // Only an already installed pre-v51 release can lack either field.
  const schemaVersion=value?.schemaVersion ?? 50;
  const releaseSeq=value?.releaseSeq ?? (schemaVersion<51 ? 1 : undefined);
  if (!valid.check(schemaVersion) || !valid.check(releaseSeq) || meta?.version && meta.version!==id ||
    value?.schemaVersion===undefined && value?.releaseSeq!==undefined)
    throw Error("Check the installed release information for "+id+".");
  return {schemaVersion,releaseSeq,...compile(channelSchema).check(value?.channel) && {channel:value.channel},...pair(value)};
}
export async function selection(app:string,uninitialized?:()=>Promise<Meta & {version:string}>) {
  const selected=await release(app,"current");
  const build=selected ? undefined : await uninitialized?.();
  const current=selected ?? build?.version;
  if (!current) throw Error("Missing current release");
  const state=await localJson(stateFile(app));
  const meta:Meta=build ?? await installed(app,current,state);
  for (const n of [state?.highestReleaseSeq,state?.releaseSeq]) {
    if (n!==undefined && !valid.check(n)) throw Error("Invalid installed release sequence");
  }
  const high=Math.max(meta.releaseSeq,state?.highestReleaseSeq ?? 1,state?.releaseSeq ?? 1);
  return {current,meta,high,state,fromBuild:!!build};
}
export async function verifyArchive(dataDir:string,id:string,signal:AbortSignal) {
  if (!validId.check(id)) throw Error("Choose a local backup.");
  const path=backupPath(dataDir,id);
  if (!(await lstat(path)).isFile()) throw Error("Choose a regular backup file.");
  await using archive=await Archive.read(path,"backup",dataDir,signal,false);
  return archive.sha256;
}
export async function rollbackPlan(q:Rollback) {
  const app=home(q), {current,meta,high,state}=await selection(app);
  // Until cutover completes the compiler may have committed while the
  // original link still points at the old executable.
  const pending=state?.schemaPending===true || state?.stage==="restoring";
  const known=q.targetVersion ?? (pending ? state.backupVersion : await release(app,"known-good"));
  const target:string|null=known && (known!==current || pending || q.targetVersion) ? known : await release(app,"previous");
  if (!target || target===current && !pending) throw fault("schema_invalid","Choose an earlier installed release.");
  const next=await installed(app,target,state);
  const backup=pair(state?.preUpgradeBackupId ? state : meta);
  const cross=pending || meta.schemaVersion!==next.schemaVersion;
  const available=backup.backupSchemaVersion===undefined || backup.backupSchemaVersion===next.schemaVersion
    ? backup.preUpgradeBackupId : undefined;
  const required=()=>fault("schema_rollback_requires_backup",
    "This release uses a different data format. Restore the matching pre-upgrade backup before switching versions. "+
      (available ? "Choose backup "+available+"." : "No matching backup is recorded for this version."));
  if (cross && (!q.restoreBackupId || q.restoreBackupId!==available)) throw required();
  if (q.restoreBackupId && q.restoreBackupId===backup.preUpgradeBackupId && !available)
    throw fault("schema_rollback_requires_backup","Choose the release that goes with this pre-upgrade backup.");
  return {current,meta,high,target,next,cross,backup,required};
}
export async function verifyRestore(q:Rollback,plan:Awaited<ReturnType<typeof rollbackPlan>>,signal:AbortSignal) {
  if (!q.restoreBackupId) return;
  try {
    const sha=await verifyArchive(q.dataDir,q.restoreBackupId,signal);
    if (plan.cross && plan.backup.backupSha256 && sha!==plan.backup.backupSha256)
      throw Error("The selected backup has changed.");
  } catch (e) {
    signal.throwIfAborted();
    if (plan.cross) throw plan.required();
    throw e;
  }
}
