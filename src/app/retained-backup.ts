// A backup reads only the host's authenticated inventory. The admission
// owner holds all seats (including unopened ones) at a verified cut until
// release. Metadata catches replacement and writes outside that agreement.
import type { Database } from "bun:sqlite";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isMissing } from "./disk";

export interface BackupAdmission {
  readonly user: string;
  readonly complete: true;
  readonly rows: number;
  readonly bytes: number;
  readonly peers: readonly { path: string; store: string; generation: string }[];
  valid(): boolean;
  release(): void;
}

async function stamp(files: string, relative: string) {
  const file = join(files, relative);
  const root = await realpath(files).catch(() => undefined);
  if (!root || await realpath(file).catch(() => undefined) !== join(root, relative)) throw new Error("unavailable");
  const stat = async (path: string, optional: boolean) => {
    try {
      const s = await lstat(path, { bigint: true });
      if (!s.isFile()) throw new Error("unavailable");
      return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":");
    } catch (error) {
      if (optional && isMissing(error)) return "";
      throw new Error("unavailable");
    }
  };
  return [await stat(file, false), await stat(file + "-wal", true)].join("/");
}

export async function verifyInventory(db: Database, owner: string | null, files: string, gate?: BackupAdmission) {
  if (!owner || (gate && (gate.user !== owner || gate.complete !== true || gate.valid() !== true))) throw new Error("unavailable");
  const required = db.query("SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?");
  const expected = new Map<string, { store: string; generation: string; original: string }>();
  const keys = new Set<string>();
  let matched = 0;
  // Bound the proof independently of the number of receipts sharing a peer.
  let bytes = gate?.bytes ?? 0;
  if (gate && (!Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isSafeInteger(gate.rows) || gate.rows <= 0 ||
      !Array.isArray(gate.peers) || gate.peers.length > gate.rows)) throw new Error("unavailable");
  for (const { path, store, generation } of gate?.peers ?? []) {
    for (const field of [path, store, generation]) {
      if (typeof field !== "string" || field.length > bytes || !field.trim() || !field.isWellFormed() || field.includes("\0") ||
          (bytes -= Buffer.byteLength(field)) < 0) throw new Error("unavailable");
    }
    const key = JSON.stringify([store, generation]);
    if (keys.has(key) || expected.has(path) || path.includes("\\") ||
        path.split("/").some(s => !s || s === "." || s === "..") || !(path === "rph.sqlite" || path.endsWith("/rph.sqlite"))) {
      throw new Error("unavailable");
    }
    if (required.get(owner, store, generation)) matched++;
    keys.add(key);
    expected.set(path, { store, generation, original: "" });
  }
  // A missing required peer cannot be substituted by any extra store.
  if (db.query("SELECT 1 FROM evidence_peer WHERE user=? LIMIT 1 OFFSET ?").get(owner, matched)) throw new Error("unavailable");
  for (const [path, peer] of expected) peer.original = await stamp(files, path);
  return {
    has(path: string) { return expected.has(path); },
    check(seen?: Set<string>) {
      if (gate && (gate.user !== owner || gate.complete !== true || gate.valid() !== true)) throw new Error("unresolved");
      if (!seen) return;
      if (seen.size !== expected.size || [...seen].some(path => !expected.has(path))) throw new Error("unavailable");
      if (gate) {
        const pending = new Set(expected.keys());
        if (gate.peers.length !== expected.size) throw new Error("unresolved");
        for (const { path, store, generation } of gate.peers) {
          const peer = expected.get(path);
          if (!pending.delete(path) || !peer || peer.store !== store || peer.generation !== generation) throw new Error("unresolved");
        }
      }
    },
    async verify() {
      for (const [path, { original }] of expected) {
        if (await stamp(files, path) !== original) throw new Error("unresolved");
      }
    },
  };
}
