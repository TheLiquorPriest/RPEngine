// §4.6, 5.resiliency. One short-lived manager lock, separate from the lifetime writer lock.
import { join } from "node:path";
import { takeFolderLock, type FolderLock } from "../data-folder";

export const operationRoot = (data: string) => join(data, ".service");

export function acquire(data: string, why: string): Promise<FolderLock> {
  return takeFolderLock(operationRoot(data), why, { waitMs: 0 });
}

export async function exclusive<T>(data: string, why: string, work: () => Promise<T>): Promise<T> {
  const lock = await acquire(data, why);
  try {
    return await work();
  } finally {
    lock.release();
  }
}
