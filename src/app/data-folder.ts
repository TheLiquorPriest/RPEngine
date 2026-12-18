// What the data folder holds besides RPE's own data, so that one process writes it at a time (plan
// §4.1 "One writer"): its exclusive OS lockfile and the socket the running server answers the
// command line on.
//
// The lock is acquired atomically via `O_CREAT | O_EXCL` on `lock.pid` (0600) with stale-PID
// reclamation when a prior holder crashed, plus `lock.holder` beside it so waiters print who holds
// the folder. Waiting is polled asynchronously, never blocking the event loop.

import { chmodSync, closeSync, constants, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord } from "../shared/json";
import { OWNER_ONLY_FILE, ownerOnlyFolder, readText, writeWhole } from "./disk";

export const LOCK_FILE = "lock.pid";
export const LOCK_HOLDER_FILE = "lock.holder";
export const COMMAND_SOCKET_FILE = "command.sock";

/** In-process held lock paths so two callers in the same process never mistake each other for stale locks. */
const inProcessLocks = new Set<string>();

/** The Unix socket the running server answers the command line on: in the data folder, openable by its owner alone. */
export function commandSocketPath(root: string): string {
  return join(root, COMMAND_SOCKET_FILE);
}

/** Who holds the lock, as the holder wrote it. */
export interface LockHolder {
  pid: number;
  /** What the holder is doing, in the words a waiter prints: `rpe serve`, `rpe key`. */
  what: string;
  /** When it took the lock, epoch milliseconds. */
  since: number;
}

/** The lock stayed with another process for the whole wait. */
export class DataFolderBusy extends Error {
  override name = "DataFolderBusy";
  constructor(
    readonly root: string,
    readonly holder: LockHolder | null,
    readonly waitedMs: number,
  ) {
    super(`The data folder ${root} is held by ${holder === null ? "another rpe process" : `${holder.what} (process ${holder.pid})`}, which did not let go in ${waitedMs < 1000 ? `${waitedMs} ms` : `${waitedMs / 1000} s`}: run this again once it has finished.`);
  }
}

/** A lock taken; `release` lets it go (a second call does nothing). */
export interface FolderLock {
  readonly what: string;
  release(): void;
}

export interface LockOptions {
  /** How long to wait for the holder, in milliseconds (`commandLine.waitMs`); 0 tries once. */
  waitMs: number;
  /** How often to try again while waiting; 25 ms where not given. */
  pollMs?: number;
  /** The moment written as the holder's own `since`; the real clock where not given. The wait itself is always real time. */
  now?: () => number;
  /** Called once, when the lock is held by another, with who holds it: the words that say why the process waits. */
  onWait?: (holder: LockHolder | null) => void;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function readLockPid(lockPath: string): number | null {
  try {
    const raw = readFileSync(lockPath, "utf8").trim();
    if (!raw) return null;
    const pid = Number(raw.split(/\s+/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** True when `root`'s lockfile exists and belongs to a live holder. */
export function isFolderLocked(root: string): boolean {
  const lockPath = resolve(join(root, LOCK_FILE));
  if (inProcessLocks.has(lockPath)) return true;
  const pid = readLockPid(lockPath);
  if (pid === null) return false;
  if (pid === process.pid) return inProcessLocks.has(lockPath);
  return isPidAlive(pid);
}

/** The holder as its file says; null where there is none or it cannot be read. */
export async function lockHolder(root: string): Promise<LockHolder | null> {
  try {
    const text = await readText(join(root, LOCK_HOLDER_FILE));
    if (text === null) return null;
    const value: unknown = JSON.parse(text);
    return isRecord(value) && typeof value.pid === "number" && typeof value.what === "string" && typeof value.since === "number" ? { pid: value.pid, what: value.what, since: value.since } : null;
  } catch {
    return null;
  }
}

function tryCreateLock(lockPath: string): boolean {
  if (inProcessLocks.has(lockPath)) return false;
  try {
    const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, OWNER_ONLY_FILE);
    try {
      writeFileSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
    chmodSync(lockPath, OWNER_ONLY_FILE);
    inProcessLocks.add(lockPath);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      // Reclaim stale lock left behind by a crashed process.
      const existingPid = readLockPid(lockPath);
      if (existingPid !== null && existingPid !== process.pid && !isPidAlive(existingPid)) {
        rmSync(lockPath, { force: true });
        return tryCreateLock(lockPath);
      }
      return false;
    }
    throw error;
  }
}

/**
 * Takes the data folder's lock for `what`, waiting up to `options.waitMs` for another holder; throws
 * `DataFolderBusy` when it is still held then. The folder is made (readable by its owner alone) where
 * it is not there yet.
 */
export async function takeFolderLock(root: string, what: string, options: LockOptions): Promise<FolderLock> {
  await ownerOnlyFolder(root);
  const lockPath = resolve(join(root, LOCK_FILE));
  const poll = options.pollMs ?? 25;
  const began = performance.now();
  let said = false;
  for (;;) {
    if (tryCreateLock(lockPath)) break;
    const holder = await lockHolder(root);
    if (!said) {
      said = true;
      options.onWait?.(holder);
    }
    const waited = performance.now() - began;
    if (waited >= options.waitMs) {
      throw new DataFolderBusy(root, holder, options.waitMs);
    }
    await Bun.sleep(Math.min(poll, Math.max(1, options.waitMs - waited)));
  }
  const holderFile = join(root, LOCK_HOLDER_FILE);
  try {
    await writeWhole(holderFile, `${JSON.stringify({ pid: process.pid, what, since: (options.now ?? Date.now)() } satisfies LockHolder)}\n`);
  } catch (error) {
    inProcessLocks.delete(lockPath);
    rmSync(lockPath, { force: true });
    throw error;
  }
  let held = true;
  return {
    what,
    release() {
      if (!held) return;
      held = false;
      // The name goes while the lock is still ours: no waiter reads a holder that has let go.
      rmSync(holderFile, { force: true });
      inProcessLocks.delete(lockPath);
      rmSync(lockPath, { force: true });
    },
  };
}
