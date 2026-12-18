// A held physical store may include earlier generations only when the
// authenticated writer attests their continued membership in this same file.
import type { PgQueryable } from "../store/postgres";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isMissing } from "./disk";

export type BackupPeer = {
  path: string;
  store: string;
  generation: string;
  history?: readonly string[];
  file: { dev: bigint; ino: bigint };
};

export interface BackupAdmission {
  readonly user: string;
  readonly complete: true;
  readonly rows: number;
  readonly bytes: number;
  readonly peers: readonly BackupPeer[];
  valid(): boolean;
  confirm(): Promise<boolean>;
  release(): void;
}

export async function databaseIdentity(path: string) {
  const { dev, ino } = await lstat(path, { bigint: true });
  const identity = { path: basename(path), file: { dev, ino } };
  const stamp = () => storeStamp(dirname(path), identity);
  await stamp();
  return stamp;
}

export async function storeStamp(files: string, peer: Pick<BackupPeer, "file" | "path">) {
  const file = join(files, peer.path);
  const root = await realpath(files).catch(() => undefined);
  if (!root || !(await lstat(files)).isDirectory() || await realpath(file).catch(() => undefined) !== join(root, peer.path))
    throw new Error("unavailable");
  const stat = async (path: string, optional: boolean) => {
    try {
      const s = await lstat(path, { bigint: true });
      if (!s.isFile() || s.nlink !== 1n || (!optional && (s.dev !== peer.file.dev || s.ino !== peer.file.ino)))
        throw new Error("unavailable");
      return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":");
    } catch (error) {
      if (optional && isMissing(error)) return "";
      throw new Error("unavailable");
    }
  };
  const main = await stat(file, false);
  const wal = await stat(file + "-wal", true);
  // A reader can change shared memory. Check its type, never copy it.
  await stat(file + "-shm", true);
  return main + "/" + wal;
}

// One indexed point per authorized generation and at most that many plus
// one index entries. Count only actual matches, never extra inventory.
export async function requirePeers(db: PgQueryable, owner: string, peers: readonly BackupPeer[], rows: number, bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isSafeInteger(rows) || rows <= 0 ||
      !Array.isArray(peers) || peers.length > rows) throw new Error("unavailable");
  const stores = new Set<string>();
  const paths = new Set<string>();
  let matched = 0;
  for (const { path, store, generation, history = [], file } of peers) {
    if (!Array.isArray(history) || (rows -= history.length + 1) < 0 || typeof file?.dev !== "bigint" ||
        typeof file.ino !== "bigint") throw new Error("unavailable");
    for (const field of [path, store, generation, ...history]) {
      if (typeof field !== "string" || field.length > bytes || !field.trim() || !field.isWellFormed() || field.includes("\0") ||
          (bytes -= Buffer.byteLength(field)) < 0) throw new Error("unavailable");
    }
    if (stores.has(store) || paths.has(path) || path.includes("\\") || new Set([generation, ...history]).size !== history.length + 1 ||
        path.split("/").some((s: string) => !s || s === "." || s === "..") || !(path === "rph.sqlite" || path.endsWith("/rph.sqlite")))
      throw new Error("unavailable");
    for (const id of [generation, ...history]) {
      if (await db.get('SELECT 1 FROM evidence_peer WHERE "user" = $1 AND store = $2 AND generation = $3', [owner, store, id])) matched++;
    }
    stores.add(store);
    paths.add(path);
  }
  if (await db.get('SELECT 1 FROM evidence_peer WHERE "user" = $1 LIMIT 1 OFFSET $2', [owner, matched])) throw new Error("unavailable");
}

export async function verifyInventory(db: PgQueryable, owner: string | null, files: string, gate?: BackupAdmission) {
  if (!owner || !gate || gate.user !== owner || gate.complete !== true || gate.valid() !== true) throw new Error("unavailable");
  await requirePeers(db, owner, gate.peers, gate.rows, gate.bytes);
  const peers = structuredClone(gate.peers);
  const expected = new Map<string, string>();
  for (const peer of peers) expected.set(peer.path, await storeStamp(files, peer));
  return {
    has(path: string) { return expected.has(path); },
    check(seen?: Set<string>) {
      if (gate.user !== owner || gate.complete !== true || gate.valid() !== true) throw new Error("unresolved");
      if (!seen) return;
      if (seen.size !== expected.size || [...seen].some(path => !expected.has(path))) throw new Error("unavailable");
      if (gate.peers.length !== peers.length) throw new Error("unresolved");
      for (const [i, peer] of peers.entries()) {
        const now = gate.peers[i];
        if (!now || now.path !== peer.path || now.store !== peer.store || now.generation !== peer.generation ||
            now.file?.dev !== peer.file.dev || now.file.ino !== peer.file.ino ||
            now.history?.length !== peer.history?.length || peer.history?.some((v, j) => now.history?.[j] !== v))
          throw new Error("unresolved");
      }
    },
    async verify() {
      for (const peer of peers) {
        if (await storeStamp(files, peer) !== expected.get(peer.path)) throw new Error("unresolved");
      }
      if (await gate.confirm() !== true) throw new Error("unresolved");
    },
  };
}
