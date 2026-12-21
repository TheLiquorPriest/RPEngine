// CORE §§2.2 and 13.1, API ch. 10. Stream original bytes into the Media Vault
// without fitting or re-encoding. Publish only verified content-addressed files.
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { compileImages, openImageJob } from "@earendil-works/pi-images";
import { workerAssetUrl } from "../../supervisor/ipc";
import { hashFile, type Tx } from "./staging";

const chunkSize = 1024 * 1024;
type ReadChunk = (offset: number, length: number) => Promise<Uint8Array> | Uint8Array;

export class MigrationMedia {
  private readonly seen = new Set<string>();
  private stage?: string;
  private module?: ReturnType<typeof compileImages>;
  constructor(private readonly dataDir: string | undefined, private readonly sample: () => void) {}

  async add(tx: Tx, file: string, size: number, expected: string|undefined, read: ReadChunk) {
    if (!this.dataDir) throw new Error("The data directory is required for v4 media");
    if (!Number.isSafeInteger(size) || size<0 || expected && !/^[a-f0-9]{64}$/.test(expected)) {
      throw new Error("Invalid world asset size or SHA-256");
    }
    if (!this.stage) {
      const dir = join(this.dataDir,"media");
      await mkdir(dir,{recursive:true});
      this.stage = await mkdtemp(join(dir,".v4-"));
    }
    const pending = join(this.stage,"incoming"), hash = createHash("sha256");
    let image: Bun.Image.Metadata | undefined;
    {
      await using out = await open(pending,"wx");
      for (let offset=0; offset<size; offset+=chunkSize) {
        const length = Math.min(size-offset,chunkSize);
        const bytes = await read(offset,length);
        if (bytes.byteLength!==length) throw new Error("Incomplete world asset");
        hash.update(bytes);
        if (!offset) {
          const header = bytes.subarray(0, Math.min(bytes.byteLength, 65536));
          image = await new Bun.Image(header).metadata().catch(() => undefined);
          if (!image && header.byteLength < bytes.byteLength) {
            image = await new Bun.Image(bytes).metadata().catch(() => undefined);
          }
        }
        await out.writeFile(bytes);
        this.sample();
      }
      await out.sync();
    }
    const digest = hash.digest("hex");
    expected ??= digest;
    if (digest!==expected) throw new Error("World part SHA-256 mismatch");
    if (this.seen.has(digest)) {
      await rm(pending);
      return digest;
    }
    await rename(pending,join(this.stage,expected));
    const mime = image ? "image/"+image.format : Bun.file("asset"+extname(file)).type;
    let thumbHash:string|null=null;
    if (image && ["png","jpeg","jpg","webp","gif"].includes(image.format)) {
      const wasm=import.meta.url.endsWith(".ts") ? new URL(import.meta.resolve("@earendil-works/pi-images/pi-images.wasm"))
        : workerAssetUrl("photon_rs_bg.wasm");
      this.module ??= compileImages(await readFile(wasm));
      // Bound decoder memory independently of the size of the original.
      const side=Math.min(256,Math.max(image.width,image.height));
      const bytes=await new Bun.Image(Bun.file(join(this.stage,expected))).resize(side,side,{fit:"inside"}).png().bytes();
      const job=await openImageJob(await this.module);
      try {
        const thumb=job.fit(bytes,256,256,1) && job.png();
        if (!thumb) throw Error("Thumbnail generation failed");
        thumbHash=createHash("sha256").update(thumb).digest("hex");
        await writeFile(join(this.stage,thumbHash),thumb);
      } finally { job.close(); }
      Bun.gc?.(true);
      this.sample();
    }
    await tx`INSERT INTO v4_assets
      (media_sha256,mime_type,width,height,byte_size,storage_rel_path,created_at,thumb_sha256)
      VALUES(${expected},${mime},${image?.width ?? 0},${image?.height ?? 0},${size},${"media/"+expected},0,${thumbHash})
      ON CONFLICT(media_sha256) DO NOTHING`;
    this.seen.add(digest);
    return digest;
  }

  async install(tx: Tx) {
    if (!this.stage || !this.dataDir) return;
    let cursor = "";
    for (;;) {
      const batch = await tx`SELECT media_sha256 FROM (SELECT media_sha256 FROM v4_assets UNION SELECT thumb_sha256 FROM v4_assets) assets
        WHERE media_sha256>${cursor} ORDER BY media_sha256 LIMIT 250`;
      for (const row of batch) {
        cursor = row.media_sha256;
        const target = join(this.dataDir,"media",cursor);
        // An interrupted cutover may already have installed this immutable file.
        try { await link(join(this.stage,cursor),target); }
        catch (error) { if ((error as NodeJS.ErrnoException).code!=="EEXIST") throw error; }
        if (await hashFile(target,this.sample)!==cursor) throw new Error("Media Vault SHA-256 mismatch");
      }
      if (batch.length<250) break;
    }
    this.module = undefined;
    Bun.gc?.(true);
  }

  async [Symbol.asyncDispose]() {
    this.module = undefined;
    if (this.stage) await rm(this.stage,{recursive:true,force:true});
  }
}
