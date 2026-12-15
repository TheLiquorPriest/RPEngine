// 5.resiliency, D29. The CLI composes the adapter's existing authenticated
// install calls. No credential, session id or row crosses the service port.
import { dirname, format, join } from "node:path";
import { lstat, readFile } from "node:fs/promises";
import { isRecord, safeKey } from "../../shared/json";
import { pinned, recoveryPin, type RecoveryBinding } from "../../shared/recovery";
import { LIGHT_PERMISSIONS } from "../../migrate/going-back";
import { installedExtension } from "../../adapter/lumiverse/install-calls";
import { EXTENSION_IDENTIFIER } from "../../adapter/lumiverse/pipe-wire";
import type { CliIO } from "../cli";
import type { AppConfig, DataPaths } from "../config";
import { writeWhole } from "../disk";
import { takeFolderLock } from "../data-folder";
import { SIGN_IN_PART } from "../command-routes";
import { SecretsFile } from "../secrets";
import { requireFact, safePath } from "../recovery/unit";
import { lumiverseFolderOf } from "./lumiverse-folder";
import { keptSession } from "./sign-in";

export async function saved(paths: DataPaths, user: string) {
  const value = await new SecretsFile(paths.secrets).read(SIGN_IN_PART);
  requireFact(isRecord(value) && value.user === user && typeof value.username === "string" && typeof value.savedAt === "number" &&
    typeof value.token === "string" && value.token.length > 0);
  return { user, username: value.username, savedAt: value.savedAt, token: value.token };
}

function hasGrants(value: unknown) {
  return Array.isArray(value) && LIGHT_PERMISSIONS.every(name => value.includes(name));
}

export async function installation(paths: DataPaths, config: AppConfig, io: CliIO, user: string) {
  const base = config.lumiverse.url;
  requireFact(base && safeKey(user) && config.lumiverse.user === user);
  const url = new URL(base);
  requireFact(base === url.origin && (url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))));
  const signIn = await saved(paths, user);
  let checkingLogin = true;
  const session = await keptSession(base, signIn.username, paths, config, {
    ...io, async fetch(address, init) {
      const response = await io.fetch(address, init);
      if (!checkingLogin) return response;
      const login = await response.clone().json().catch(() => null);
      requireFact(isRecord(login) && isRecord(login.user) && login.user.id === user);
      checkingLogin = false;
      return response;
    },
  });
  requireFact(session && !checkingLogin);
  const entries: Record<string, unknown>[] = [];
  const extension = await installedExtension(async (method, path) => {
    const res = await session.request(method, path);
    const body = await res.clone().json().catch(() => null);
    requireFact(isRecord(body) && Array.isArray(body.extensions));
    for (const row of body.extensions) if (isRecord(row)) entries.push(row);
    return res;
  }, EXTENSION_IDENTIFIER);
  const info = entries.find(row => row.identifier === EXTENSION_IDENTIFIER);
  requireFact(extension?.on && info && entries.filter(row => row.id === info.id || row.identifier === EXTENSION_IDENTIFIER).length === 1 &&
    isRecord(info.metadata) && info.status === "running" &&
    safeKey(info.id) && /^[\w-]+$/.test(info.id) && hasGrants(info.granted_permissions));
  const scope = info.metadata.install_scope;
  requireFact(scope === "operator" || (scope === "user" && info.metadata.installed_by_user_id === user));
  return { base, user, installation: info.id, scope } satisfies Omit<RecoveryBinding, "publicKey">;
}

export async function manifest(source: string, uid: number) {
  const folder = lumiverseFolderOf(source);
  requireFact(folder?.identifier === EXTENSION_IDENTIFIER &&
    source === join(folder.data, "extensions", EXTENSION_IDENTIFIER, "repo", "dist", "rpe.js"));
  const file = format({ dir: dirname(dirname(source)), name: "spindle", ext: ".json" });
  safePath(source, uid);
  safePath(file, uid);
  const stat = await lstat(file);
  requireFact(stat.uid === uid);
  const text = await readFile(file, "utf8");
  const value: unknown = JSON.parse(text);
  requireFact(isRecord(value) && value.identifier === EXTENSION_IDENTIFIER && value.entry_backend === "dist/backend.js" &&
    value.entry_frontend === "dist/frontend.js" && hasGrants(value.permissions));
  return { file, stat, text, value };
}

// Across data folders of the same service account. The only host file replaced
// is the verified manifest, and only after an explicit local consent or denial.
export async function changePin(home: string, source: string, uid: number, binding: RecoveryBinding, add: boolean, expected?: string) {
  const lock = await takeFolderLock(join(home, ".rpe-pins"), "pin", { waitMs: 0 });
  try {
    const current = await manifest(source, uid);
    const { file, stat, value } = current;
    requireFact(expected === undefined || expected === current.text);
    const pin = await recoveryPin(binding);
    const pins = value.rpeRecovery === undefined ? [] : value.rpeRecovery;
    requireFact(Array.isArray(pins));
    if (!add && !pins.some(p => isRecord(p) && p.subject === pin.subject && p.publicKey === pin.publicKey)) return;
    const subjects = new Set<string>();
    const keys = new Set<string>();
    for (const entry of pins) {
      requireFact(isRecord(entry) && typeof entry.subject === "string" && /^[a-f0-9]{64}$/.test(entry.subject) &&
        !subjects.has(entry.subject) && typeof entry.publicKey === "string" && /^[a-f0-9]{64}$/.test(entry.publicKey) &&
        (entry.scope === "operator" || entry.scope === "user"));
      requireFact(!keys.has(entry.publicKey) && (entry.publicKey !== pin.publicKey || entry.subject === pin.subject));
      keys.add(entry.publicKey);
      subjects.add(entry.subject);
      requireFact(entry.subject !== pin.subject || (entry.publicKey === pin.publicKey && entry.scope === pin.scope));
    }
    if (subjects.has(pin.subject) === add) return;
    const next = add ? [...pins, pin] : pins.filter(p => p.subject !== pin.subject);
    if (next.length) value.rpeRecovery = next;
    else delete value.rpeRecovery;
    const again = await manifest(source, uid);
    requireFact(again.stat.dev === stat.dev && again.stat.ino === stat.ino && again.text === current.text);
    const text = JSON.stringify(value, null, 2) + "\n";
    await writeWhole(file, text, stat.mode & 0o777);
    const actual = await manifest(source, uid);
    requireFact(actual.text === text && await pinned(actual.value, binding) === add);
  } finally {
    lock.release();
  }
}
