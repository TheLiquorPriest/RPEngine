// CORE §12.4 and API §12.3. Register one user-scoped Spindle request
// listener. An installation can provision the registration in its enclave.
import { localRpe, spindleBackendHelper, type Pairing, type SpindleBackend } from "./proxy";

declare const spindle: SpindleBackend & { enclave: { get(key: string, userId: string): Promise<string | null> } };
export const teardown = spindleBackendHelper(spindle, localRpe, async userId => {
  const registration = await spindle.enclave.get("rpe.hud", userId);
  if (registration) return JSON.parse(registration) as Pairing;
}, { build: process.env.LRE_BUILD_ID ?? "dev", hash: process.env.RPE_STATED_HASH });
