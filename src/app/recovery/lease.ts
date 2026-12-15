// Owner-only requests carry a digest of this particular lock acquisition.
// A recycled PID, or even a second operation in the same millisecond, is
// insufficient. The holder is published by atomic file replacement.
import { join } from "node:path";
import { sha256 } from "../build-statement";
import { LOCK_HOLDER_FILE } from "../data-folder";
import { operationRoot } from "./operation";
import { fragment, requireFact } from "./unit";

export const deniedFile = (data: string) => join(operationRoot(data), "revoked.json");
export const stagingFile = (data: string) => join(operationRoot(data), "enrolling.json");

export function lease(data: string) {
  const holder = fragment(join(operationRoot(data), LOCK_HOLDER_FILE));
  requireFact(holder);
  return sha256(JSON.stringify(holder));
}

export function eraseId(data: string, publicKey: string) {
  requireFact(/^[a-f0-9]{64}$/.test(publicKey));
  const denied = fragment(deniedFile(data));
  requireFact(!fragment(join(operationRoot(data), "allowed.json")) && !fragment(stagingFile(data)));
  if (denied) {
    const c = JSON.parse(denied.text);
    requireFact(c.data === data && c.binding.publicKey === publicKey);
  }
  return sha256(JSON.stringify([lease(data), publicKey, denied])).slice(0, 32);
}
