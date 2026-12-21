// CORE §13.3 and API §12.4. Seed a standalone installation once from the
// running distribution. Never replace a release selected by the updater.
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readlink, rename, rm, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { channelSchema, flip, home, release, save, sequence, tree, version } from "./releases";
import { localJson } from "./restart";

const distribution = import.meta.url.endsWith(".ts") ? resolve(import.meta.dir,"../../../dist") : import.meta.dir;
export const buildPublicKey = join(distribution,"update-public.pem");
const validSequence=compile(sequence),validChannel=compile(channelSchema),validVersion=compile(version);

async function inspect(path:string) {
  try { return await lstat(path); }
  catch (e) { if ((e as NodeJS.ErrnoException).code!=="ENOENT") throw e; }
}

// Both launcher paths must resolve the same files. Only these exact relative
// links are installation metadata outside the signed distribution.
const flatFiles = ["rpe.js","rpe.files.json","update-public.pem"];
const flatEntries = [...flatFiles,"ui","workers","guidance","guidance-harness"];
export async function isFlatLink(root:string,name:string) {
  return flatEntries.includes(name) && await readlink(join(root,name))===join("dist",name);
}
export async function prepareRelease(root:string) {
  if (!(await inspect(join(root,"dist")))?.isDirectory()) throw Error("Invalid release distribution.");
  for (const name of flatEntries) {
    const target=join("dist",name),path=join(root,name);
    const source=await inspect(join(root,target)),entry=await inspect(path);
    if (!source && !entry) continue;
    if (!source || !(flatFiles.includes(name) ? source.isFile() : source.isDirectory()))
      throw Error("Invalid release target for "+name);
    if (!entry) await symlink(target,path);
    else if (!entry.isSymbolicLink() || !await isFlatLink(root,name)) throw Error("Invalid installed release link for "+name);
  }
}

export async function buildRelease() {
  const files=await localJson(join(distribution,"rpe.files.json"));
  if (!files || !validVersion.check(files.version) || !validChannel.check(files.channel) ||
      !validSequence.check(files.schemaVersion) || !validSequence.check(files.releaseSeq) ||
      !files.files?.["rpe.js"] || !files.files?.["update-public.pem"])
    throw Error("Build or install the complete RPE distribution before starting the service.");
  const {version,channel,schemaVersion,releaseSeq}=files;
  return {version,channel,schemaVersion,releaseSeq,files:files.files as Record<string,string>};
}

// A status response names the short build ID, while release pointers can
// name semantic versions. Read the identity from the selected tree itself.
export async function releaseBuild(app:string,id:string) {
  const dist=join(tree(app,id),"dist");
  const identity=await localJson(join(dist,"ui/_runtime/identity.json"));
  if (identity?.state==="verified" && identity.identity?.version===id) return identity.id;
  return (await localJson(join(dist,"rpe.files.json")))?.build ?? id;
}

async function seed(app:string) {
  const {files,...meta}=await buildRelease();
  const dest=tree(app,meta.version);
  const existing=await inspect(dest);
  if (existing) {
    // A crash after staging can leave a complete release without a pointer.
    if (!existing.isDirectory()) throw Error("Invalid release folder.");
    const staged=await localJson(join(dest,"release-meta.json"));
    if (staged?.version!==meta.version || staged.releaseSeq!==meta.releaseSeq ||
        staged.schemaVersion!==meta.schemaVersion) throw Error("Check the previously staged release.");
  }
  const root=existing ? dest : await mkdtemp(join(app,"releases/.install-"));
  try {
    for (const [name,sha] of Object.entries(files)) {
      if (name.split("/").some(p=>!p || p==="." || p===".." || p.includes("\\"))) throw Error("Invalid build path.");
      const file=join(root,"dist",name);
      if (!existing) {
        await mkdir(dirname(file),{recursive:true,mode:0o700});
        await copyFile(join(distribution,name),file);
      }
      const hash=createHash("sha256");
      for await (const part of Bun.file(file).stream()) hash.update(part);
      if (hash.digest("hex")!==sha) throw Error("Release checksum mismatch for "+name);
    }
    if (!existing) {
      await copyFile(join(distribution,"rpe.files.json"),join(root,"dist/rpe.files.json"));
      await save(join(root,"release-meta.json"),meta);
    }
    await prepareRelease(root);
    if (!existing) await rename(root,dest);
    return meta.version;
  } finally {
    if (!existing) await rm(root,{recursive:true,force:true});
  }
}

export async function initializeRelease(dataDir:string) {
  const app=home({dataDir}),pointer=join(app,"current");
  const current=await inspect(pointer);
  if (current?.isSymbolicLink()) {
    const id=await release(app,"current");
    if (!id || !await Bun.file(join(tree(app,id),"dist/rpe.js")).exists()) throw Error("The selected release is incomplete.");
    await prepareRelease(tree(app,id));
    return;
  }
  if (current && !current.isDirectory()) throw Error("Invalid current release.");
  await mkdir(join(app,"releases"),{recursive:true,mode:0o700});
  const id=await seed(app);
  // 4.1.1.4.02 stored its executable and workers directly under current.
  // Preserve those bytes intact. They cannot run the new monitor protocol.
  for (const name of ["previous","current"]) {
    const path=join(app,name);
    if ((await inspect(path))?.isDirectory()) await rename(path,path+".prior-"+crypto.randomUUID());
  }
  await flip(app,"current",id);
}

// Only the owner of a successful startup can retire the flat recovery copy.
export async function promoteRelease(app:string,id:string) {
  if (await release(app,"current")!==id) throw Error("The selected release changed during startup.");
  const path=join(app,"known-good"),prior=await inspect(path);
  if (prior?.isSymbolicLink() && await readlink(path)===join("releases",id)) return;
  const saved=prior?.isDirectory() ? path+".prior-"+crypto.randomUUID() : undefined;
  if (saved) await rename(path,saved);
  try { await flip(app,"known-good",id); }
  catch (error) {
    if (saved) await rename(saved,path);
    throw error;
  }
}
