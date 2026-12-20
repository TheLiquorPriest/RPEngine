// API §12.4. Deterministic offline snapshot of a stopped installation.
// Each length-delimited entry has a SHA-256 receipt. The final digest also
// binds the sorted paths and lengths. Verify in isolation before cutover.
import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, open, readdir, rename, rm, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { exclusive } from "./local";

const signature = "RPE offline backup 1\n";
const excluded = ["pg-bin", "app", "backups", "command.sock", "logs", "monitor.sock", ".admin.lock"];
function eligible(name: string) {
  return !!name && !excluded.includes(name) && !name.startsWith(".restore-") && !name.endsWith(".rpe-backup");
}

async function stopped(dir: string) {
  for (const path of ["pg/data/postmaster.pid", "pg/connection.json", "command.sock", "monitor.sock"]) {
    if (await lstat(join(dir,path)).catch(e => { if (e.code !== "ENOENT") throw e; }))
      throw Error("Stop RPE before a local snapshot or use the running server for an online backup.");
  }
}
async function* walk(dir: string, ignore: string[], prefix = ""): AsyncGenerator<{path:string; size:number}> {
  const entries = await readdir(join(dir,prefix), { withFileTypes: true });
  for (const entry of entries.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!prefix && !eligible(entry.name)) continue;
    const path = prefix + entry.name;
    const file = join(dir,path);
    if (ignore.includes(file)) continue;
    if (entry.name.includes("\\") || !entry.isFile() && !entry.isDirectory())
      throw Error("Cannot snapshot special file " + path);
    if (entry.isDirectory()) {
      yield { path, size: -1 };
      yield* walk(dir,ignore,path + "/");
    } else yield { path, size: (await lstat(file)).size };
  }
}
async function writeAll(file: FileHandle, bytes: Buffer) {
  let start = 0;
  while (start < bytes.length) {
    const { bytesWritten } = await file.write(bytes,start,bytes.length - start);
    if (!bytesWritten) throw Error("Incomplete file write.");
    start += bytesWritten;
  }
}
function descriptor(path: string, size: number) {
  return Buffer.from(JSON.stringify([path,size]) + "\n");
}
async function copy(from: FileHandle, to: FileHandle, size: number, position: number) {
  const digest = createHash("sha256");
  const buf = Buffer.allocUnsafe(Math.min(256 * 1024, size));
  while (size > 0) {
    const { bytesRead } = await from.read(buf,0,Math.min(size,buf.length),position);
    if (!bytesRead) throw Error("Incomplete archive entry.");
    const bytes = buf.subarray(0,bytesRead);
    digest.update(bytes);
    await writeAll(to,bytes);
    position += bytesRead;
    size -= bytesRead;
  }
  return digest.digest("hex");
}

export function offlineBackup({dataDir, out}: {dataDir:string; out:string}) {
  return exclusive(dataDir, async () => {
    await stopped(dataDir);
    const output = resolve(out);
    const temp = join(dirname(output),"." + basename(output) + "." + crypto.randomUUID());
    const file = await open(temp,"wx",0o600);
    const manifest = createHash("sha256").update(signature);
    let files = 0;
    try {
      await writeAll(file,Buffer.from(signature));
      for await (const {path,size} of walk(dataDir,[temp, output])) {
        const header = descriptor(path,size);
        manifest.update(header);
        await writeAll(file,header);
        if (size < 0) continue;
        const input = await open(join(dataDir,path),"r");
        try {
          const before = await input.stat();
          const receipt = (await copy(input,file,size,0)) + "\n";
          const after = await input.stat();
          if (before.mtimeMs !== after.mtimeMs || after.size !== size) throw Error("Data changed during backup.");
          manifest.update(receipt);
          await writeAll(file,Buffer.from(receipt));
          files++;
        } finally { await input.close(); }
      }
      const sha256 = manifest.digest("hex");
      await writeAll(file,Buffer.from("END " + sha256 + "\n"));
      await file.sync();
      await stopped(dataDir);
      await link(temp,output);
      return { file: output, files, sha256 };
    } finally { await file.close(); await unlink(temp); }
  });
}

async function unpack(archive: FileHandle, stage: string) {
  const scratch = Buffer.allocUnsafe(16384);
  const total = (await archive.stat()).size;
  let position = 0, files = 0;
  async function line() {
    const { bytesRead } = await archive.read(scratch,0,scratch.length,position);
    const length = scratch.subarray(0,bytesRead).indexOf(10) + 1;
    if (!length) throw Error("Truncated archive header.");
    position += length;
    return scratch.toString("utf8",0,length);
  }
  if (await line() !== signature) throw Error("Unknown backup format.");
  const manifest = createHash("sha256").update(signature);
  for (;;) {
    const header = await line();
    if (header.startsWith("END ")) {
      const sha256 = manifest.digest("hex");
      if (header !== "END " + sha256 + "\n" || position !== total) throw Error("Backup checksum mismatch.");
      return { files, sha256 };
    }
    const [path,size] = JSON.parse(header);
    const parts = typeof path === "string" ? path.split("/") : [];
    if (!eligible(parts[0]) || parts.some((p:string) => !p || p === "." || p === ".." || /[\\\0:]/.test(p)) ||
      !Number.isSafeInteger(size) || size < -1 || position + size > total || header !== descriptor(path,size).toString())
      throw Error("Invalid backup entry.");
    manifest.update(header);
    const target = join(stage,path);
    if (size === -1) { await mkdir(target,{mode:0o700}); continue; }
    const output = await open(target,"wx",0o600);
    try {
      const digest = await copy(archive,output,size,position);
      position += size;
      const receipt = await line();
      if (receipt !== digest + "\n") throw Error("Backup file checksum mismatch.");
      manifest.update(receipt);
      files++;
    } finally { await output.close(); }
  }
}

export function offlineRestore({dataDir, file}: {dataDir:string; file:string}) {
  return exclusive(dataDir, async () => {
    await stopped(dataDir);
    const stage = await mkdtemp(join(dataDir,".restore-next-"));
    try {
      const archive = await open(file,"r");
      const verified = await unpack(archive,stage).finally(() => archive.close());
      await stopped(stage);
      await stopped(dataDir);
      const previous = await mkdtemp(join(dataDir,".restore-before-"));
      const moved: [string,string][] = [];
      async function move(from:string,to:string) {
        await rename(from,to);
        moved.push([from,to]);
      }
      try {
        for (const name of await readdir(stage)) {
          const target = join(dataDir,name);
          if (await lstat(target).catch(e => { if (e.code !== "ENOENT") throw e; }))
            await move(target,join(previous,name));
          await move(join(stage,name),target);
        }
      } catch (e) {
        for (const [from,to] of moved.reverse()) await rename(to,from);
        throw e;
      }
      return { ...verified, previous };
    } finally { await rm(stage,{force:true,recursive:true}); }
  });
}
