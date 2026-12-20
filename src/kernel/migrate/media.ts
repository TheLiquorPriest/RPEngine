// CORE §§2.2 and 13.1, API ch. 10. Stream original bytes into the Media Vault
// without fitting or re-encoding. Publish only verified content-addressed files.
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { hashFile, type Tx } from "./staging";

const chunkSize = 1024 * 1024;
type ReadChunk = (offset: number, length: number) => Promise<Uint8Array> | Uint8Array;

export class MigrationMedia {
  private stage?: string;
  constructor(private readonly dataDir: string | undefined, private readonly sample: () => void) {}

  async add(tx: Tx, file: string, size: number, expected: string, read: ReadChunk) {
    if (!this.dataDir) throw new Error("The data directory is required for v4 media");
    if (!Number.isSafeInteger(size) || size<0 || !/^[a-f0-9]{64}$/.test(expected)) {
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
        if (!offset) image = await new Bun.Image(bytes).metadata().catch(() => undefined);
        await out.writeFile(bytes);
        this.sample();
      }
      await out.sync();
    }
    if (hash.digest("hex")!==expected) throw new Error("World part SHA-256 mismatch");
    await rename(pending,join(this.stage,expected));
    const mime = image ? "image/"+image.format : Bun.file("asset"+extname(file)).type;
    await tx`INSERT INTO pg_temp.rpe_media_asset
      (media_sha256,mime_type,width,height,byte_size,storage_rel_path,created_at)
      VALUES(${expected},${mime},${image?.width ?? 0},${image?.height ?? 0},${size},${"media/"+expected},0)
      ON CONFLICT(media_sha256) DO NOTHING`;
  }

  async install(tx: Tx) {
    if (!this.stage || !this.dataDir) return;
    let cursor = "";
    for (;;) {
      const batch = await tx`SELECT media_sha256 FROM pg_temp.rpe_media_asset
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
  }

  async [Symbol.asyncDispose]() {
    if (this.stage) await rm(this.stage,{recursive:true,force:true});
  }
}
