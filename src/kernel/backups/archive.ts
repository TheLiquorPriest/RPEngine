// CORE §§1.3, 13.2. A bounded gzip stream of length-framed entries, each followed by
// its digest. The closing manifest binds the name, size, order and digest of every entry.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, link, rm, stat, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

type Kind = "backup" | "world";
export type Entry = { name: string; data: AsyncIterable<Uint8Array> | Iterable<Uint8Array> };
const hash = () => createHash("sha256");
const magic = (kind: Kind) => Buffer.from("rpe-" + kind + "/1\n");
const block = 64 * 1024;
function size(n: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid archive or checksum");
}
function valid(name: string, kind: Kind) {
  check(name.length && Buffer.byteLength(name) <= 4096 && !/[\\\0-\x1f]/.test(name));
  check(name.split("/").every(p => p && p !== "." && p !== ".."));
  if (kind === "world") check(/^(?:world\/[a-z_]+|media\/[0-9a-f]{64})$/.test(name));
  else check(/^(?:files\/.+|media\/[0-9a-f]{64}|db\/(?:rpe_v5\/[a-z0-9_-]+|public\/rph_[a-z0-9_-]+))$/.test(name));
}

export class Archive implements AsyncDisposable {
  private constructor(readonly root: string, readonly entries: number, readonly sha256: string) {}
  async [Symbol.asyncDispose]() { await rm(this.root, { recursive: true, force: true }); }

  static async write(path: string, kind: Kind, entries: AsyncIterable<Entry>, signal: AbortSignal) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = path + "." + crypto.randomUUID();
    const manifest = hash();
    let count = 0, sha256 = "";
    async function* encode() {
      yield magic(kind);
      for await (const { name, data } of entries) {
        signal.throwIfAborted();
        valid(name,kind);
        const header = Buffer.from(name), digest = hash();
        yield size(header.length);
        yield header;
        let length = 0;
        // Canonical chunks keep the archive independent of socket and filesystem reads.
        const buffer = Buffer.allocUnsafe(block);
        let used = 0;
        for await (const bytes of data) {
          signal.throwIfAborted();
          digest.update(bytes);
          length += bytes.length;
          for (let i = 0; i < bytes.length;) {
            const n = Math.min(block-used, bytes.length-i);
            buffer.set(bytes.subarray(i,i+n),used);
            used += n;
            i += n;
            if (used === block) {
              yield size(used);
              yield Buffer.from(buffer);
              used = 0;
            }
          }
        }
        if (used) {
          yield size(used);
          yield buffer.subarray(0,used);
        }
        const sum = digest.digest();
        if (name.startsWith("media/")) check(name.slice(6) === sum.toString("hex"));
        yield size(0);
        yield sum;
        manifest.update(JSON.stringify([name,length,sum.toString("hex")]));
        count++;
      }
      yield size(0);
      sha256 = manifest.digest("hex");
      yield Buffer.from(sha256,"hex");
    }
    try {
      await pipeline(encode(), createGzip(), createWriteStream(tmp, { flags:"wx", mode:0o600 }), { signal });
      signal.throwIfAborted();
      await link(tmp,path);
      return { path, entries:count, sha256, byteSize:(await stat(path)).size };
    } finally {
      await rm(tmp,{ force:true });
    }
  }

  static async read(path: string, kind: Kind, dir: string, signal: AbortSignal, extract = true) {
    const root = await mkdtemp(join(dir,".verify-"));
    const manifest = hash();
    let count = 0, sha256 = "";
    try {
      await pipeline(createReadStream(path),createGunzip(),async source => {
        const iterator = source[Symbol.asyncIterator]();
        let buf: Uint8Array = new Uint8Array();
        async function take(n: number) {
          const part = Buffer.allocUnsafe(n);
          for (let offset = 0; offset < n;) {
            if (!buf.length) {
              const next = await iterator.next();
              check(!next.done);
              buf = next.value;
            }
            const length = Math.min(n-offset,buf.length);
            part.set(buf.subarray(0,length),offset);
            offset += length;
            buf = buf.subarray(length);
          }
          return part;
        }
        const length = async () => (await take(4)).readUInt32BE();
        check((await take(magic(kind).length)).equals(magic(kind)));
        for (let namesize = await length(); namesize; namesize = await length()) {
          check(namesize <= 4096);
          const name = new TextDecoder("utf-8",{ fatal:true }).decode(await take(namesize));
          valid(name,kind);
          const target = join(root,name), digest = hash();
          let total = 0, file: FileHandle | undefined;
          if (extract) {
            await mkdir(dirname(target),{ recursive:true,mode:0o700 });
            file = await open(target,"wx",0o600);
          }
          try {
            for (let n = await length(); n; n = await length()) {
              check(n <= block);
              const bytes = await take(n);
              digest.update(bytes);
              if (file) await file.writeFile(bytes);
              total += n;
            }
          } finally { await file?.close(); }
          const sum = digest.digest();
          check(sum.equals(await take(32)));
          if (name.startsWith("media/")) check(name.slice(6) === sum.toString("hex"));
          manifest.update(JSON.stringify([name,total,sum.toString("hex")]));
          count++;
        }
        sha256 = manifest.digest("hex");
        check(count && (await take(32)).toString("hex") === sha256);
        check(!buf.length && (await iterator.next()).done);
      }, { signal });
      return new Archive(root,count,sha256);
    } catch (error) {
      await rm(root,{ recursive:true,force:true });
      signal.throwIfAborted();
      throw new Error("Invalid archive or checksum",{ cause:error });
    }
  }
}
