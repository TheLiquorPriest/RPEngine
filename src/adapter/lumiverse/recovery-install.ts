// Host response interpretation belongs to the adapter. No host rows or
// credentials cross the recovery service interface.
import { installedFields } from "../../app/recovery/manifest";
import type { ConfigRead } from "../../app/config-read";
import { lumiverseSettings } from "./settings";
import { missing } from "../../ext/permissions";
import { isRecord, safeKey } from "../../shared/json";
import type { RecoveryBinding } from "../../shared/recovery";
import { EXTENSION_IDENTIFIER } from "./pipe-wire";
import { LumiverseSession, type Fetch, type StoredSignIn } from "./session";

export function recoveryTiming(read: ConfigRead) {
  const { sessionCheckMs, socket } = lumiverseSettings(read);
  return { sessionCheckMs, socket };
}

export function grants(value: unknown) {
  return Array.isArray(value) && !missing(value).length;
}

export async function recoveryInstallation(session: LumiverseSession, user: string, expected?: string) {
  const login = await session.json("GET", "/api/auth/get-session");
  if (!isRecord(login) || !isRecord(login.user) || login.user.id !== user) return { reason: "authentication" } as const;
  const list = await session.json("GET", "/api/v1/spindle");
  if (!isRecord(list) || !Array.isArray(list.extensions)) return { reason: "unavailable" } as const;
  const rows = list.extensions;
  const info = rows.find(e => isRecord(e) && e.identifier === EXTENSION_IDENTIFIER);
  if (!isRecord(info) || !safeKey(info.id) || !/^[\w-]+$/.test(info.id) || expected && expected !== info.id ||
    rows.filter(e => isRecord(e) && (e.id === info.id || e.identifier === EXTENSION_IDENTIFIER)).length !== 1 ||
    info.enabled !== true || info.status !== "running" || !isRecord(info.metadata)) return { reason: "unpaired" } as const;
  const scope = info.metadata.install_scope;
  if (scope !== "operator" && !(scope === "user" && info.metadata.installed_by_user_id === user)) return { reason: "unpaired" } as const;
  if (!grants(info.granted_permissions)) return { reason: "permission" } as const;
  const binding: Omit<RecoveryBinding, "publicKey"> = { base: session.base, installation: info.id, user, scope };
  return { binding } as const;
}

export async function enrollmentSession(base: string, signIn: StoredSignIn, fetch: Fetch, expected?: Record<string, unknown>) {
  const session = new LumiverseSession({
    base, signIn, fetch, owner: () => signIn.user, save: async () => {}, log: () => {},
    clock: { now: Date.now, setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: handle => clearTimeout(handle as Timer) },
  });
  const result = await recoveryInstallation(session, signIn.user);
  if (result.reason) throw new Error("Cannot verify the recovery installation.");
  if (expected) {
    const live = await session.json("GET", "/api/v1/spindle/" + result.binding.installation + "/manifest");
    if (!isRecord(live) || JSON.stringify(installedFields(live)) !== JSON.stringify(installedFields(expected))) throw new Error("Cannot verify the installed manifest.");
  }
  return result.binding;
}
