// 5.resiliency, D29. The CLI composes the adapter's existing authenticated
// install calls. No credential, session id or row crosses the service port.
import { dirname, format, join } from "node:path";
import { renameSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { isRecord, safeKey } from "../../shared/json";
import { pinned, recoveryPin, type RecoveryBinding } from "../../shared/recovery";
import { enrollmentSession, grants } from "../../adapter/lumiverse/recovery-install";
import { EXTENSION_IDENTIFIER } from "../../adapter/lumiverse/pipe-wire";
import type { CliIO } from "../cli";
import type { AppConfig, DataPaths } from "../config";
import { writeWhole } from "../disk";
import { takeFolderLock } from "../data-folder";
import { SIGN_IN_PART } from "../command-routes";
import { SecretsFile } from "../secrets";
import { fragment, requireFact, safePath, unchanged } from "../recovery/unit";
import { lumiverseFolderOf } from "./lumiverse-folder";

export async function saved(paths: DataPaths, user: string) {
  const value = await new SecretsFile(paths.secrets).read(SIGN_IN_PART);
  requireFact(isRecord(value) && value.user === user && typeof value.username === "string" && typeof value.savedAt === "number" &&
    typeof value.token === "string" && value.token.length > 0);
  return { user, username: value.username, savedAt: value.savedAt, token: value.token };
}

export async function installation(paths: DataPaths, config: AppConfig, io: CliIO, user: string, expected?: Record<string, unknown>, signal?: AbortSignal) {
  const base = config.lumiverse.url;
  requireFact(base && safeKey(user) && config.lumiverse.user === user);
  const url = new URL(base);
  requireFact(base === url.origin && (url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))));
  const signIn = await saved(paths, user);
  return enrollmentSession(base, signIn, (url, init) => io.fetch(url, { ...init, signal: signal ?? AbortSignal.timeout(config.commandLine.signInMs) }), expected);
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
    value.entry_frontend === "dist/frontend.js" && grants(value.permissions));
  return { file, stat, text, value };
}

// Across data folders of the same service account. The only host file replaced
// is the verified manifest. Keep the account lock through host readback and
// undo only our own publication if the host no longer agrees.
export async function changePin(home: string, source: string, uid: number, binding: RecoveryBinding, add: boolean,
  expected?: string, valid?: () => boolean, confirm?: (value: Record<string, unknown>) => Promise<void>) {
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
    if (subjects.has(pin.subject) === add) return await confirm?.(value);
    const next = add ? [...pins, pin] : pins.filter(p => p.subject !== pin.subject);
    if (next.length) value.rpeRecovery = next;
    else delete value.rpeRecovery;
    const before = fragment(file);
    const again = await manifest(source, uid);
    requireFact(before?.text === current.text && again.stat.dev === stat.dev && again.stat.ino === stat.ino && again.text === current.text);
    const text = JSON.stringify(value, null, 2) + "\n";
    let written: ReturnType<typeof fragment> = null;
    await writeWhole(file, text, before.mode, beside => {
      unchanged(file, before);
      requireFact(!valid || valid());
      renameSync(beside, file);
      written = fragment(file);
      requireFact(written?.text === text);
    });
    try {
      const actual = await manifest(source, uid);
      requireFact(actual.text === text && await pinned(actual.value, binding) === add);
      await confirm?.(actual.value);
    } catch (error) {
      if (confirm) await writeWhole(file, before.text, before.mode, beside => {
        unchanged(file, written);
        renameSync(beside, file);
      });
      throw error;
    }
  } finally {
    lock.release();
  }
}
