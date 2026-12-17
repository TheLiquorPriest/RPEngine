// The enrollment and monitor stay outside both replaceable trees. A worker
// states its source independently of the copy currently serving requests.
import { installedFields } from "./manifest";
import { existsSync, lstatSync, renameSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isRecord } from "../../shared/json";
import { decodeHeader } from "../../shared/build-identity";
import { pinned, type RecoveryBinding } from "../../shared/recovery";
import { isId, isKey } from "../../shared/recovery-wire";
import { appCopyPlaces, checkedTree, recordedSource } from "../app-copy";
import { readStatement, sha256, STATEMENT_FILE, verifyBuild } from "../build-statement";
import { readText, writeWhole } from "../disk";
import type { RpeService } from "../up";
import { changePin, manifest } from "../commands/recovery-host";
import type { JournalRef } from "./enrollment-journal";
import { digest, runtimeBuild } from "./manager";
import { exclusive, operationRoot } from "./operation";
import { field, fragment, generated, requireFact, safePath, unchanged } from "./unit";

export interface Consent {
  data: string;
  device: string;
  uid: number;
  bun: string;
  manager: string;
  source: string;
  target: string;
  binding: RecoveryBinding;
  journal: JournalRef;
  runtime: RpeService;
  monitor: RpeService;
  text: string;
  monitorText: string;
  build: string;
  statement: string;
  executable: string;
  program: string;
  manifest: string;
  repository: string;
}

export const consentFile = (data: string) => join(operationRoot(data), "allowed.json");

interface Copy { build: string; hash: string; text: string }
export interface Approval {
  generation: string;
  current: Copy;
  previous?: Copy;
  failed?: string;
}
interface Installation extends Approval {
  source: { hash: string; program: string; instance?: string; manifest?: string };
}

function record(c: Consent) {
  requireFact(isId(c.journal.generation));
  return join(operationRoot(c.data), "installation-" + c.journal.generation + ".json");
}

export async function initializeInstallation(c: Consent) {
  requireFact(!existsSync(record(c)));
  const initial: Installation = {
    generation: c.journal.generation, current: { build: c.build, hash: c.statement, text: c.text },
    source: { hash: c.statement, program: c.program },
  };
  await writeWhole(record(c), JSON.stringify(initial));
}

async function installation(c: Consent) {
  safePath(record(c), c.uid);
  const state = JSON.parse(await readFile(record(c), "utf8")) as Installation;
  requireFact(state.generation === c.journal.generation && isKey(state.source.hash) && isKey(state.source.program));
  for (const copy of [state.current, state.previous]) if (copy) {
    requireFact(isKey(copy.hash) && typeof copy.build === "string");
    generated(copy.text, c.runtime, c.data, c.bun);
  }
  return state;
}

// The installation directory survives the host replacing its repo child.
export async function repository(source: string) {
  const st = await lstat(dirname(dirname(dirname(source))), { bigint: true });
  requireFact(st.isDirectory());
  return st.dev + "/" + st.ino;
}

export function manifestShape(value: Record<string, unknown>) {
  const { version, rpeRecovery, ...fixed } = installedFields(value);
  return sha256(JSON.stringify(fixed));
}

async function installed(c: Consent) {
  requireFact(await recordedSource(c.data) === c.source && await repository(c.source) === c.repository);
  const local = await manifest(c.source, c.uid);
  requireFact(manifestShape(local.value) === c.manifest);
  return local;
}

function manifestHash(value: Record<string, unknown>) {
  const { rpeRecovery, ...rest } = installedFields(value);
  return sha256(JSON.stringify(rest));
}

export async function verifyPin(c: Consent) {
  const { source } = await installation(c);
  const local = await installed(c);
  requireFact((!source.manifest || source.manifest === manifestHash(local.value)) && await pinned(local.value, c.binding) &&
    source.hash === await digest(join(dirname(c.source), STATEMENT_FILE), c.uid) &&
    source.program === await digest(c.source, c.uid));
}

// Reject unsafe statement paths before the ordinary build verifier reads them.
async function checked(dir: string, hash: string, uid: number) {
  const file = join(dir, STATEMENT_FILE);
  requireFact(isKey(hash) && await digest(file, uid) === hash);
  const statement = readStatement(await readFile(file, "utf8"));
  requireFact(statement);
  for (const path of Object.keys(statement.files)) {
    requireFact(path.split("/").every(part => part && part !== "." && part !== ".." && !part.includes("\\")));
    safePath(join(dir, path), uid);
  }
  const verified = await verifyBuild(dir, hash);
  requireFact("statement" in verified);
  return verified.statement;
}

/** Under the operation lock after an authenticated worker challenge. The
 * caller checks the live login, exact installation, ownership and grants.
 * The host must expose the exact installed manifest before and after this. */
export async function refreshPin(c: Consent, home: string, hash: string, live: unknown, valid: () => boolean, instance: string) {
  const state = await installation(c);
  const local = await installed(c);
  requireFact(isRecord(live) && manifestShape(live) === c.manifest && live.version === local.value.version &&
    JSON.stringify(live.rpeRecovery) === JSON.stringify(local.value.rpeRecovery));
  const already = await pinned(local.value, c.binding);
  const manifest = manifestHash(local.value);
  // A reconnect to the same worker is not evidence of an update. In
  // particular it must not reverse an out-of-band pin removal.
  requireFact(isId(instance) && (instance !== state.source.instance ||
    already && state.source.hash === hash && state.source.manifest === manifest));
  const statement = await checked(dirname(c.source), hash, c.uid);
  requireFact(valid() && await readText(consentFile(c.data)) === JSON.stringify(c));
  if (!already) {
    await changePin(home, c.source, c.uid, c.binding, true, local.text, valid);
  }
  requireFact(valid() && await digest(c.source, c.uid) === statement.files["rpe.js"]);
  state.source = { hash, program: statement.files["rpe.js"]!, manifest, instance };
  await writeWhole(record(c), JSON.stringify(state));
  await verifyPin(c);
}

/** A successful managed Update can outlive a missed worker challenge. The
 * outgoing runtime verified the extension's stated hash under the update
 * lock. Only its confirmed successor can use this path, once per new source.
 * Do expensive file checks before contending with the monitor for the lock. */
export async function renewUpdatedPin(c: Consent, home: string, approval: Approval, hash: string,
  valid: () => boolean, host: (value: Record<string, unknown>) => Promise<void>) {
  const match = (state: Installation) => {
    requireFact(valid() && state.generation === approval.generation && !state.failed &&
      state.current.hash === hash && state.previous?.hash !== hash &&
      JSON.stringify(state.previous) === JSON.stringify(approval.current));
    return state.source.hash !== hash;
  };
  const initial = await installation(c);
  if (!match(initial)) return;
  const local = await installed(c);
  const dir = dirname(c.source);
  const assets = new Map<string, string>();
  // Host readback yields to another Update. Publish only while the files
  // whose bytes we verified (including the version) are still in place.
  const files = new Map<string, string>();
  const stamp = (file: string) => {
    const s = lstatSync(file, { bigint: true });
    return [s.dev, s.ino, s.ctimeNs, s.size].join("/");
  };
  const tree = await checkedTree(dir, hash, true, { assets, observe: path => files.set(path, stamp(path)) });
  const unchangedSource = () => {
    for (const [path, before] of files) if (stamp(path) !== before) return false;
    return valid();
  };
  const header = decodeHeader(JSON.parse(assets.get("ui/_runtime/identity.json") ?? "null"), tree.build);
  requireFact(header.state === "verified" && header.identity.version === local.value.version && tree.build === initial.current.build);
  const statement = join(dir, STATEMENT_FILE);
  const raw = await readFile(statement, "utf8");
  const program = readStatement(raw)?.files["rpe.js"];
  requireFact(program && sha256(raw) === hash && await digest(c.source, c.uid) === program);
  await host(local.value);
  await exclusive(c.data, "pin", async () => {
    const file = record(c);
    const before = fragment(file);
    const state = await installation(c);
    if (!match(state)) return;
    requireFact(before && JSON.stringify(state) === JSON.stringify(initial));
    const check = async () => {
      const current = await installed(c);
      const copy = await approvedRuntime(c);
      requireFact(copy.hash === hash && copy.build === tree.build && await readText(c.runtime.file) === copy.text &&
        await digest(statement, c.uid) === hash && await digest(c.source, c.uid) === program && valid());
      return current;
    };
    requireFact((await check()).text === local.text);
    await changePin(home, c.source, c.uid, c.binding, true, local.text, unchangedSource, async value => {
      await host(value);
      const actual = await check();
      requireFact(JSON.stringify(actual.value) === JSON.stringify(value) && await pinned(value, c.binding));
      const next = { ...state, source: { hash, program, manifest: manifestHash(value) } };
      await writeWhole(file, JSON.stringify(next), before.mode, beside => {
        unchanged(file, before);
        requireFact(fragment(actual.file)?.text === actual.text && unchangedSource());
        renameSync(beside, file);
      });
    });
  });
}

// Capture the approved runtime before moving any tree. A source refresh
// is independent and must never be undone with the runtime.
export async function recoverySnapshot(data: string, service: RpeService, text: string | undefined,
  original: { hash: string; build: string } | null, target: string): Promise<Approval | undefined> {
  const raw = await readText(consentFile(data));
  if (raw === null) return;
  const c = JSON.parse(raw) as Consent;
  requireFact(c.data === data && c.uid === process.getuid?.() && c.bun === process.execPath && c.target === target &&
    c.runtime.file === service.file && c.runtime.unit === service.unit && c.runtime.name === service.name &&
    await recordedSource(data) === c.source && await repository(c.source) === c.repository);
  const stat = await lstat(data, { bigint: true });
  requireFact(c.device === stat.dev + "/" + stat.ino && Number(stat.uid) === c.uid && !(Number(stat.mode) & 0o077));
  const { generation, current, previous, failed } = await installation(c);
  requireFact(current.text === text && current.hash === original?.hash && current.build === original.build);
  return { generation, current, previous, failed };
}

async function permittedInstallation(data: string, snapshot?: Approval) {
  const raw = await readText(consentFile(data));
  if (raw === null) return;
  const c = JSON.parse(raw) as Consent;
  requireFact(c.data === data && c.uid === process.getuid?.() && c.bun === process.execPath &&
    (!snapshot || snapshot.generation === c.journal.generation) &&
    await recordedSource(data) === c.source && await repository(c.source) === c.repository);
  return { c, raw, state: await installation(c) };
}

/** Under the unit transaction, after loaded readback and before testing. */
export async function recordRecoverySwap(data: string, hash: string, text: string, snapshot?: Approval): Promise<void> {
  const permission = await permittedInstallation(data, snapshot);
  if (!permission) return;
  const { raw, c, state } = permission;
  const p = appCopyPlaces(data);
  const marker = JSON.parse(await readFile(p.swapped, "utf8"));
  requireFact(marker.starts === 0 && Number.isSafeInteger(marker.at));
  generated(text, c.runtime, data, c.bun);
  requireFact(await readText(c.runtime.file) === text);
  const next = await checked(p.current, hash, c.uid);
  const previous = state.current;
  requireFact(!snapshot || JSON.stringify(previous) === JSON.stringify(snapshot.current));
  requireFact(previous.build === marker.from && marker.to === next.build &&
    (await checked(hash === previous.hash ? p.current : p.knownGood, previous.hash, c.uid)).build === previous.build);
  requireFact(await readText(consentFile(data)) === raw);
  await writeWhole(record(c), JSON.stringify({ ...state, current: { build: next.build, hash, text }, previous, failed: undefined }));
}

/** Only a verified unit rollback can select the old generation. The public
 * fallback notice is never authority to change the enrolled runtime. */
export async function restoreRecoverySwap(data: string, hash: string, text: string, snapshot?: Approval, failed?: string): Promise<void> {
  const permission = await permittedInstallation(data, snapshot);
  if (!permission) return;
  const { raw, c, state } = permission;
  const build = await checked(appCopyPlaces(data).current, hash, c.uid);
  requireFact(await readText(c.runtime.file) === text);
  const current = [state.current, state.previous].find(copy => copy?.hash === hash && copy.text === text);
  requireFact(current && build.build === current.build && (!snapshot || JSON.stringify(current) === JSON.stringify(snapshot.current)));
  requireFact(await readText(consentFile(data)) === raw);
  await writeWhole(record(c), JSON.stringify({ ...state, current, previous: snapshot?.previous, failed: failed ?? snapshot?.failed }));
}

export async function approvedRuntime(c: Consent) {
  const { current, previous, failed } = await installation(c);
  const { hash, build } = await runtimeBuild(c.data, c.uid);
  requireFact(hash === current.hash && build === current.build);
  const p = appCopyPlaces(c.data);
  if (existsSync(p.swapped)) {
    const marker = JSON.parse(await readFile(p.swapped, "utf8"));
    requireFact(previous && marker.from === previous.build && marker.to === current.build &&
      Number.isSafeInteger(marker.starts) && marker.starts >= 0 && marker.starts < Number(field(current.text, "StartLimitBurst")));
    if (previous.hash !== hash) requireFact((await checked(p.knownGood, previous.hash, c.uid)).build === previous.build);
  }
  return { ...current, failed: failed ?? null };
}
