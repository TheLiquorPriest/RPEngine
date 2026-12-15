// §4.6, 5.resiliency. One short-lived manager lock, separate from the lifetime writer lock.
import { Database } from "bun:sqlite";
import { closeSync, existsSync, fsyncSync, openSync } from "node:fs";
import { rm } from "node:fs/promises";
import { readText, writeWhole } from "../disk";
import { isRecord } from "../../shared/json";
import type { Pulse } from "./runtime";
import { join } from "node:path";
import { takeFolderLock, lockHolder, LOCK_FILE, type LockHolder, type FolderLock } from "../data-folder";

export const operationRoot = (data: string) => join(data, ".service");

/** The descriptive holder file alone can survive a crash. Confirm the
 * exclusive SQLite lock without acquiring it or changing the holder. */
export async function activeOwner(data: string): Promise<LockHolder | null> {
  const root = operationRoot(data);
  const owner = await lockHolder(root);
  if (!owner) return null;
  const db = new Database(join(root, LOCK_FILE), { readonly: true });
  try {
    db.run("PRAGMA busy_timeout = 0");
    db.query("SELECT count(*) FROM sqlite_master").get();
    return null;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY")) return null;
    const current = await lockHolder(root);
    return sameOwner(owner, current) ? owner : null;
  } finally {
    db.close();
  }
}

export function sameOwner(owner: LockHolder, current: LockHolder | null): boolean {
  return current !== null && current.pid === owner.pid && current.since === owner.since && current.what === owner.what;
}

export const returning = (data: string) => join(operationRoot(data), "return");

function syncRoot(data: string) {
  const fd = openSync(operationRoot(data), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function pendingOperation(data: string) {
  return existsSync(returning(data)) || existsSync(join(data, "app", "transition.json"));
}

/** SQLite releases the old process's lock at exit. Preserve its reservation
 * across the gap before the manager starts the replacement. */
export async function acquire(data: string, why: string): Promise<FolderLock> {
  const blocked = () => !["deny", "remove", "repair"].includes(why) &&
    (why === "return" ? existsSync(returning(data)) : pendingOperation(data));
  if (blocked()) throw new Error("RPE is still returning from maintenance.");
  const lock = await takeFolderLock(operationRoot(data), why, { waitMs: 0 });
  try {
    if (blocked()) throw new Error("RPE is still returning from maintenance.");
    return lock;
  } catch (error) {
    lock.release();
    throw error;
  }
}

/** Only the writer holding the update lock calls this before handoff. */
export async function expectReturn(data: string, prior: Pulse, build: string, hash: string | null, previous: string | null) {
  if (!prior.invocation || !prior.boot || !build || !prior.sequence) throw new Error("Missing runtime identity.");
  if (await readText(returning(data)) !== null) throw new Error("The service is already returning.");
  await writeWhole(returning(data), JSON.stringify({ prior, build, hash, previous }));
  syncRoot(data);
}

/** A failed swap may leave the previous verified copy in place. This clears
 * only the local exclusion. It never attributes a manager job or reports success. */
export interface Handoff {
  prior: Pulse;
  build: string;
  hash: string | null;
  previous: string | null;
  check(): Promise<void>;
}

export async function finishReturn(data: string, current: Pulse, installed: string | null, settled: (handoff?: Handoff) => Promise<void>) {
  const path = returning(data);
  const pending = await readText(path);
  if (pending === null) return await settled();
  const lock = await takeFolderLock(operationRoot(data), "return", { waitMs: 0 });
  let held = true;
  try {
    const marker: unknown = JSON.parse(pending);
    if (await readText(path) !== pending || !isRecord(marker) || !isRecord(marker.prior) ||
        !current.invocation || !current.boot || !Number.isSafeInteger(current.sequence) || current.sequence < 2 ||
        !Number.isSafeInteger(marker.prior.pid) || Number(marker.prior.pid) < 1 || !Number.isSafeInteger(current.pid) || current.pid < 1 ||
        !Number.isSafeInteger(marker.prior.sequence) || Number(marker.prior.sequence) < 1 ||
        typeof marker.build !== "string" || !marker.build || typeof marker.prior.build !== "string" ||
        (marker.hash !== null && typeof marker.hash !== "string") || (marker.previous !== null && typeof marker.previous !== "string") ||
        typeof marker.prior.invocation !== "string" || !marker.prior.invocation || marker.prior.invocation === current.invocation ||
        typeof marker.prior.boot !== "string" || !marker.prior.boot || marker.prior.boot === current.boot ||
        marker.prior.target !== current.target ||
        !((marker.build === current.build && marker.hash === installed) ||
          (installed && marker.prior.build === current.build && marker.previous === installed))) {
      throw new Error("Cannot verify the returning runtime.");
    }
    const check = async () => {
      if (!held || await readText(path) !== pending) throw new Error("The return reservation changed.");
    };
    await settled({ ...marker as unknown as Handoff, check });
    await check();
    // A verified previous copy can also mean rollback. Never restage the
    // failed candidate just because the new process can read its old inbox.
    const inbox = join(operationRoot(data), "arrival");
    if (typeof marker.hash === "string" && await readText(inbox) === marker.hash) await rm(inbox);
    await rm(path);
    syncRoot(data);
  } finally {
    held = false;
    lock.release();
  }
}

export async function exclusive<T>(data: string, why: string, work: () => Promise<T>): Promise<T> {
  const lock = await acquire(data, why);
  try {
    return await work();
  } finally {
    lock.release();
  }
}
