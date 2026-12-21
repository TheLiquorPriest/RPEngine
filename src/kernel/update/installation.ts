// CORE §13.3 and API §12.4. Seed a standalone installation once from the
// running distribution. Never replace a release selected by the updater.
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { channelSchema, flip, home, release, save, sequence, tree, version } from "./releases";
import { localJson } from "./restart";

const distribution = import.meta.url.endsWith(".ts") ? resolve(import.meta.dir,"../../../dist") : import.meta.dir;
const validSequence=compile(sequence),validChannel=compile(channelSchema),validVersion=compile(version);

async function inspect(path:string) {
  try { return await lstat(path); }
  catch (e) { if ((e as NodeJS.ErrnoException).code!=="ENOENT") throw e; }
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
      await rename(root,dest);
    }
    return meta.version;
  } finally {
    if (!existing) await rm(root,{recursive:true,force:true});
  }
}

export async function initializeRelease(dataDir:string) {
  const app=home({dataDir}),pointer=join(app,"current");
  const current=await inspect(pointer);
  if (current?.isSymbolicLink()) {
    await release(app,"current");
    if (!await Bun.file(join(pointer,"dist/rpe.js")).exists()) throw Error("The selected release is incomplete.");
    return;
  }
  if (current && !current.isDirectory()) throw Error("Invalid current release.");
  await mkdir(join(app,"releases"),{recursive:true,mode:0o700});
  const id=await seed(app);
  // 4.1.1.4.02 stored its executable and workers directly under current.
  // Preserve those bytes intact. They cannot run the new monitor protocol.
  for (const name of ["known-good","previous","current"]) {
    const path=join(app,name);
    if ((await inspect(path))?.isDirectory()) await rename(path,path+".prior-"+crypto.randomUUID());
  }
  await flip(app,"current",id);
  if (!await inspect(join(app,"known-good"))) await flip(app,"known-good",id);
}
