// CORE §1.3, §2.2 and API ch. 10. Content-addressed immutable bytes, with authority only on bindings.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compileImages, openImageJob } from "@earendil-works/pi-images";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import { int, obj, str, unknown } from "@earendil-works/pi-schema";
import { defineAsyncOp, DisposableHandle, type KernelSupervisor } from "../../supervisor";
import { workerAssetUrl } from "../../supervisor/ipc";
import { branch, lineage, pageSize, scopeAt, type Database, type Scope } from "../cow/read";
import { mutate, type WriteRequest } from "../cow/write";

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const positive = int({ minimum: 1 });
const imageSchema = obj({ bytes: unknown(), mimeType: str(), maxWidth: positive, maxHeight: positive,
  maxBytes: positive, thumbnailSize: positive });

export const fitVaultImage = defineAsyncOp({
  name: "fitVaultImage", plane: "worker-terminal", moduleUrl: import.meta.url,
  timeoutMs: 30_000, maxInputBytes: 128 * 1024 * 1024, memoryBudgetMiB: 512, inputSchema: imageSchema,
  async fn(ctx, input) {
    if (!(input.bytes instanceof Uint8Array)) throw new Error("Invalid image bytes");
    const wasm = import.meta.url.endsWith(".ts") ? new URL(import.meta.resolve("@earendil-works/pi-images/pi-images.wasm"))
      : workerAssetUrl("photon_rs_bg.wasm");
    const module = await compileImages(new Uint8Array(await readFile(wasm, { signal: ctx.signal })));
    const result = await fitImage(input.bytes, input.mimeType, input, createPiImages(module, { idleMs: 0 }));
    if (result.kind !== "fitted") throw new Error("Image cannot be decoded or fitted");
    ctx.signal.throwIfAborted();
    const bytes = new Uint8Array(Buffer.from(result.image.data, "base64"));
    using job = new DisposableHandle(await openImageJob(module), j => j.close());
    const size = job.value.fit(bytes, input.thumbnailSize, input.thumbnailSize, 1);
    const thumb = size && job.value.png()?.slice();
    if (!size || !thumb) throw new Error("Thumbnail generation failed");
    return { bytes, thumb, width: size.from.width, height: size.from.height, mimeType: result.image.mimeType };
  },
});

async function storeBlob(dir: string, bytes: Uint8Array, signal?: AbortSignal) {
  const hash = digest(bytes), file = join(dir, hash), temp = join(dir, crypto.randomUUID());
  try {
    await writeFile(temp, bytes, { signal, flag: "wx" });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  return hash;
}
export interface MediaAsset {
  mediaSha256: string; byteSize: number; width: number; height: number; mimeType: string; thumbSha256: string | null;
}
export async function storeMediaAsset(sql: Database, q: {
  dataDir: string; bytes: Uint8Array; mimeType: string; supervisor: KernelSupervisor;
  limits?: ReturnType<typeof imageLimits>; thumbnailSize?: number; signal?: AbortSignal;
}): Promise<MediaAsset> {
  q.signal?.throwIfAborted();
  if (!q.bytes.length) throw new Error("Empty media");
  const asset = q.mimeType.startsWith("image/") ? await q.supervisor.dispatch(fitVaultImage, {
    bytes: q.bytes, mimeType: q.mimeType, ...(q.limits ?? imageLimits(undefined)), thumbnailSize: q.thumbnailSize ?? 256,
  }, { signal: q.signal }) : { bytes: q.bytes, thumb: undefined, width: 0, height: 0, mimeType: q.mimeType };
  const dir = join(q.dataDir, "media");
  await mkdir(dir, { recursive: true });
  const hash = await storeBlob(dir, asset.bytes, q.signal);
  const thumb = asset.thumb ? await storeBlob(dir, asset.thumb, q.signal) : null;
  await sql`INSERT INTO rpe_v5.rpe_media_asset(media_sha256,mime_type,width,height,byte_size,thumb_sha256,
    storage_rel_path,created_at) VALUES(${hash},${asset.mimeType},${asset.width},${asset.height},${asset.bytes.byteLength},
    ${thumb},${"media/" + hash},${Date.now()}) ON CONFLICT(media_sha256) DO NOTHING`;
  const [row] = await sql`SELECT * FROM rpe_v5.rpe_media_asset WHERE media_sha256=${hash} LIMIT 1`;
  return { mediaSha256: hash, byteSize: Number(row.byte_size), width: row.width, height: row.height,
    mimeType: row.mime_type, thumbSha256: row.thumb_sha256 };
}

export interface MediaBinding {
  bindingId: string; mediaSha256: string;
  targetKind: "entity_portrait" | "entity_expression" | "place_map" | "wiki_plate" | "turn_picture" | "chat_attachment";
  targetId: string; expressionTag?: string; pictureLedgerState?: "kept" | "lost";
  membraneVisibility: { public?: boolean; allowSeatIds?: string[]; denySeatIds?: string[] };
}
export async function bindMediaAsset(sql: Database, q: WriteRequest & { binding: Omit<MediaBinding, "bindingId"> }) {
  const binding = { ...q.binding, bindingId: crypto.randomUUID() };
  const change = await mutate(sql, q, "media.bind", async () => ({
    before: { binding: { ...binding, deleted: true } }, after: { binding }, targetEntityIds: [binding.targetId],
  }));
  return { ...change, bindingId: binding.bindingId };
}
type Viewer = Scope & { veilState: "open" | "down"; viewerSeatId?: string };
async function visible(sql: Database, q: Viewer & { mediaSha256?: string; targetId?: string; cursor?: string; limit?: number }) {
  const cut = scopeAt(await branch(sql, q), q);
  const open = q.veilState === "open" && q.viewerSeatId === undefined;
  const seat = q.viewerSeatId ?? "";
  // Resolve the revision first so a tombstone or a tighter visibility rule shadows older grants.
  return sql`WITH bindings AS (
    SELECT DISTINCT ON (m.binding_id) m.*,l.max_seq
    FROM (${lineage(sql, cut)}) l JOIN rpe_v5.rpe_media_binding m USING(branch_id)
    WHERE m.world_id=${q.worldId} AND m.state_seq<=l.max_seq
      ${q.cursor === undefined ? sql`` : sql`AND m.binding_id>${q.cursor}::uuid`}
    ORDER BY m.binding_id,l.ord DESC,m.state_seq DESC
  ) SELECT binding_id,target_kind,target_id,expression_tag,
    picture_ledger_state,a.media_sha256,a.thumb_sha256,a.mime_type,a.width,a.height,a.byte_size
    FROM bindings m JOIN rpe_v5.rpe_media_asset a USING(media_sha256)
    WHERE NOT m.deleted
      AND coalesce((membrane_visibility->>'retiredAtTurnSeq')::bigint>m.max_seq,true)
      ${q.mediaSha256 === undefined ? sql`` : sql`AND m.media_sha256=${q.mediaSha256}`}
      ${q.targetId === undefined ? sql`` : sql`AND m.target_id=${q.targetId}`}
      AND (${open} OR (NOT coalesce(membrane_visibility->'denySeatIds' ? ${seat},false)
        AND (membrane_visibility->'public'='true'::jsonb OR
          (${!!seat} AND membrane_visibility->'allowSeatIds' ? ${seat}))))
      ORDER BY binding_id LIMIT ${pageSize(q.limit)}`;
}
export async function listMediaBindingsForSeat(sql: Database, q: Viewer & { targetId?: string; cursor?: string; limit?: number }) {
  const rows = await visible(sql, q);
  return rows.map(r => ({ bindingId: r.binding_id, mediaSha256: r.media_sha256, targetKind: r.target_kind,
    targetId: r.target_id, expressionTag: r.expression_tag, pictureLedgerState: r.picture_ledger_state,
    width: r.width, height: r.height, hasThumbnail: !!r.thumb_sha256 }));
}
export async function readMediaAssetBytes(sql: Database, q: Viewer & {
  dataDir: string; mediaSha256: string; thumbnail?: boolean; signal?: AbortSignal;
}) {
  if (!/^[0-9a-f]{64}$/.test(q.mediaSha256)) return undefined;
  const [row] = await visible(sql, { ...q, limit: 1 });
  const hash = q.thumbnail ? row?.thumb_sha256 : row?.media_sha256;
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return undefined;
  const bytes = await readFile(join(q.dataDir, "media", hash), { signal: q.signal });
  return { bytes, mimeType: q.thumbnail ? "image/png" : row.mime_type as string, etag: '"' + hash + '"',
    cacheControl: "private, max-age=31536000, immutable" };
}
