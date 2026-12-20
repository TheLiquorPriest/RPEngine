// CORE §13.3 and API §12.4. CLI and Studio must address the same private
// Unix socket even when a data directory is longer than sockaddr_un allows.
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { lstat } from "node:fs/promises";
import { createHash } from "node:crypto";

export function socketDirectory(dir:string) {
  if (Buffer.byteLength(join(dir,"command.sock"))<=96) return dir;
  const hash = createHash("sha256").update(resolve(dir)).digest("hex").slice(0,20);
  return join(tmpdir(),"rpe-"+hash);
}
export async function localRequest(dir:string,action?:object) {
  const unix = join(socketDirectory(dir),"command.sock");
  const info = await lstat(unix);
  if (!info.isSocket() || info.uid!==process.getuid?.() || (info.mode&0o077)) throw Error("Unsafe command socket");
  const response = await fetch("http://localhost/_local/recovery",{unix,redirect:"error",
    ...action && {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(action)}});
  const body = await response.json();
  if (!response.ok) throw Error(body.error?.message ?? "Local operation failed");
  return body;
}
