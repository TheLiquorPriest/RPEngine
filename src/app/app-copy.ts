// RPE's own installed copy (plan §4.6; READINGS R-13): the service never runs the file inside the
// extension's folder, which an update of the extension replaces under it. `rpe up --systemd` copies the
// app file and the folders it reads beside it into RPE's data folder, and records the file it ran from
// as the one source of updates. An update replaces the copy only after the new file has passed, keeping
// the copy it replaces as known-good. The unit's pre-start step is refreshed with the managed copy
// and puts the known-good copy back when a swapped-in build does not come up.
//
//   <data>/app/current/      the copy the service runs: rpe.js, guidance/, guidance-harness/, ui/ (its _docs/ the build's documents), and whatever else a later build's statement names
//   <data>/app/known-good/   the copy the last swap replaced
//   <data>/app/next/         a build being checked; gone once it is swapped in or refused
//   <data>/app/source.json   the file updates come from: { file, recorded }
//   <data>/app/swapped.json  a build swapped in that has not yet come up: { from, to, starts }
//   <data>/app/fell-back.json  what the pre-start step did when it did not come up: { from, to, starts, at }
//   <data>/app/before-start.mjs  the pre-start step

import { chmodSync, existsSync, lstatSync, realpathSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isRecord } from "../shared/json";
import { readStatement, statedHash, statedNames, STATEMENT_FILE, verifyBuild } from "./build-statement";
import { ownerOnlyFolder, readText, writeWhole } from "./disk";
import { preStart, PREVIOUS_START_HASHES } from "./recovery/unit-prestart";
import type { CopyUpdate } from "./update";

/** The app file in a build's folder. */
export const APP_FILE = "rpe.js";
/** The folders without which a build cannot run. */
const REQUIRED = ["guidance", "guidance-harness"] as const;

export interface AppCopyPlaces {
  root: string;
  current: string;
  knownGood: string;
  next: string;
  source: string;
  swapped: string;
  fellBack: string;
  beforeStart: string;
}

/** Where each part of the installed copy is, under RPE's data folder. */
export function appCopyPlaces(data: string): AppCopyPlaces {
  const root = join(resolve(data), "app");
  return { root, current: join(root, "current"), knownGood: join(root, "known-good"), next: join(root, "next"), source: join(root, "source.json"), swapped: join(root, "swapped.json"), fellBack: join(root, "fell-back.json"), beforeStart: join(root, "before-start.mjs") };
}

/** The app file the service runs. */
export const copiedFile = (data: string): string => join(appCopyPlaces(data).current, APP_FILE);

/** Whether `file` is the app file of RPE's installed copy for `data`. */
export function isInstalledCopy(file: string, data: string): boolean {
  return resolve(file) === copiedFile(data);
}

/**
 * The step the unit runs before each start. Plain JavaScript on its own, so it runs whatever the build
 * in `current/` is: while a swapped-in build has not come up, each start counts, and the start after
 * the `tries`th puts the known-good copy back in `current/` and says so in `fell-back.json`.
 */
export const LEGACY_START = `// Written by \`rpe up --systemd\`; an update of RPE does not replace it. It runs before each start of RPE's service.
// A swapped-in build (swapped.json) that has not come up within the starts allowed is put back to the known-good copy.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [, , data, tries] = process.argv;
const app = join(data, "app");
const marker = join(app, "swapped.json");
if (existsSync(marker)) {
  let swapped = null;
  try {
    swapped = JSON.parse(readFileSync(marker, "utf8"));
  } catch {}
  const starts = Number.isInteger(swapped?.starts) ? swapped.starts : 0;
  if (swapped !== null && starts >= Number(tries) && existsSync(join(app, "known-good"))) {
    const failed = join(app, "failed");
    rmSync(failed, { recursive: true, force: true });
    renameSync(join(app, "current"), failed);
    renameSync(join(app, "known-good"), join(app, "current"));
    rmSync(failed, { recursive: true, force: true });
    rmSync(marker, { force: true });
    writeFileSync(join(app, "fell-back.json"), JSON.stringify({ from: swapped.to ?? null, to: swapped.from ?? null, starts, at: Date.now() }));
  } else if (swapped !== null) {
    writeFileSync(marker, JSON.stringify({ ...swapped, starts: starts + 1 }));
  }
}
`;

export const BEFORE_START = preStart(statedHash(LEGACY_START));

/** An earlier updater can still own the handoff when this build first boots. */
export function managedStart(script: string | null | undefined): boolean {
  return script === BEFORE_START || (typeof script === "string" && (PREVIOUS_START_HASHES as readonly string[]).includes(statedHash(script)));
}

// Validate names before verifyBuild reads anything named by the statement.
// Links, special files and entries outside the service's ownership rules are refused.
export async function checkedTree(root: string, hash?: string, source = false,
  runtime?: { assets: Map<string, string>; observe(path: string): void }) {
  const { safeOwnership } = await import("./recovery/unit");
  const uid = process.getuid?.() ?? -1;
  const primary = process.getgid?.() ?? -1;
  const check = (path: string) => {
    const s = lstatSync(path);
    if (!safeOwnership(s, uid, primary) ||
        !(s.isDirectory() || (s.isFile() && s.nlink === 1))) throw new Error("Unsafe build entry.");
    runtime?.observe(path);
  };
  check(root);
  if (realpathSync(root) !== root) throw new Error("Unsafe build path.");
  const file = join(root, STATEMENT_FILE);
  check(file);
  const raw = await readFile(file, "utf8");
  const statement = readStatement(raw);
  const names = new Set(statedNames(statement));
  if (!statement?.build || Object.keys(statement.files).some(path =>
    path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..") ||
    !names.has(path.split("/")[0]!))) throw new Error("Invalid build statement.");
  for (const name of await readdir(root)) {
    if (name === STATEMENT_FILE || source && !names.has(name)) continue;
    if (!names.has(name)) throw new Error("Unexpected installed file.");
    const entry = join(root, name);
    check(entry);
    if (lstatSync(entry).isDirectory()) {
      for (const inside of await readdir(entry, { recursive: true })) check(join(entry, inside));
    }
  }
  const why = buildRefusal(join(root, APP_FILE));
  if (why) throw new Error(why);
  const result = await verifyBuild(root, hash ?? statedHash(raw), runtime?.assets);
  if ("refused" in result) throw new Error(result.refused);
  if (runtime && !result.statement.files[APP_FILE]) throw new Error("Invalid build statement.");
  return { hash: result.hash, build: result.statement.build };
}

export async function stageCopy(data: string, appFile: string, version: string, installedHash?: string) {
  const places = appCopyPlaces(data);
  const source = resolve(appFile);
  if (basename(source) !== APP_FILE || realpathSync(source) !== source) throw new Error("Unexpected service program.");
  const checked = await checkedTree(dirname(source), undefined, true);
  if (checked.build !== version) throw new Error("The running build and its statement disagree.");
  if (!isInstalledCopy(source, data) && checked.hash !== installedHash) {
    await copyBuild(source, places.next);
    await checkedTree(places.next, checked.hash);
  }
  return checked;
}

/** Why a folder holds no build RPE can run: its app file or a folder it reads is not there; null where it does. */
export function buildRefusal(appFile: string): string | null {
  if (!existsSync(appFile)) return `${appFile} is not there.`;
  const folder = dirname(appFile);
  const missing = REQUIRED.filter((name) => !existsSync(join(folder, name)));
  return missing.length === 0 ? null : `${folder} has no ${missing.join(" and no ")} beside ${basename(appFile)}: RPE reads its shipped files from there, so this is not a whole build. Build it first (bun run build).`;
}

/**
 * Copies the build whose app file is `appFile` into `into`, made new: the file, its statement, and every name beside it the statement
 * names (this build's own where it has none), so a later build that ships a folder this one has never heard of is copied whole.
 */
export async function copyBuild(appFile: string, into: string): Promise<void> {
  const why = buildRefusal(appFile);
  if (why !== null) throw new Error(why);
  const from = dirname(appFile);
  const stated = existsSync(join(from, STATEMENT_FILE)) ? readStatement(await readFile(join(from, STATEMENT_FILE), "utf8")) : null;
  await rm(into, { recursive: true, force: true });
  await mkdir(into, { recursive: true, mode: 0o755 });
  await cp(appFile, join(into, APP_FILE));
  if (existsSync(join(from, STATEMENT_FILE))) await cp(join(from, STATEMENT_FILE), join(into, STATEMENT_FILE));
  for (const name of statedNames(stated)) if (name !== APP_FILE && existsSync(join(from, name))) await cp(join(from, name), join(into, name), { recursive: true });
  // cp can preserve group write from the source even with a restrictive umask.
  for (const name of await readdir(into, { recursive: true })) {
    const path = join(into, name);
    const s = lstatSync(path);
    if (!(s.isDirectory() || (s.isFile() && s.nlink === 1))) throw new Error("Unsafe build entry.");
    if (s.mode & 0o022) chmodSync(path, s.mode & 0o755);
  }
}

/** The file updates come from, as the install recorded it; null where none is recorded. */
export async function recordedSource(data: string): Promise<string | null> {
  const text = await readText(appCopyPlaces(data).source);
  if (text === null) return null;
  try {
    const record: unknown = JSON.parse(text);
    return isRecord(record) && typeof record.file === "string" ? record.file : null;
  } catch {
    return null;
  }
}

/**
 * Installs the copy of the build whose app file is `appFile` as the one the service runs, and records
 * that file as the only source of updates (unless it is the installed copy itself, which makes no
 * source). A copy made before is replaced; a swap marker of an earlier update is let go. The unit's
 * pre-start step is written. Run from the installed copy itself, it leaves the copy and the source as
 * they are.
 */
export async function installCopy(data: string, appFile: string, now: number): Promise<void> {
  const places = appCopyPlaces(data);
  await ownerOnlyFolder(places.root);
  await writeWhole(places.beforeStart, BEFORE_START, 0o600);
  if (isInstalledCopy(appFile, data)) return;
  const staging = join(places.root, "installing");
  await copyBuild(appFile, staging);
  await rm(places.current, { recursive: true, force: true });
  await rename(staging, places.current);
  await rm(places.swapped, { force: true });
  await rm(places.fellBack, { force: true });
  await writeWhole(places.source, `${JSON.stringify({ file: resolve(appFile), recorded: now }, null, 2)}\n`);
}

/** What the unit's pre-start step wrote when a swapped-in build did not come up, as words; null where it did nothing. */
export async function fellBackWords(places: AppCopyPlaces): Promise<string | null> {
  const text = await readText(places.fellBack);
  if (text === null) return null;
  try {
    const said: unknown = JSON.parse(text);
    if (!isRecord(said)) return null;
    const build = (value: unknown): string => (typeof value === "string" ? `build ${value}` : "the build before it");
    const when = typeof said.at === "number" ? ` at ${new Date(said.at).toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
    return `${build(said.from).replace(/^./, (c) => c.toUpperCase())} did not come up within the ${typeof said.starts === "number" ? `${said.starts} ` : ""}starts it was allowed after it was swapped in, so RPE's service put back the known-good copy${when}, and RPE runs ${build(said.to)}.`;
  } catch {
    return null;
  }
}

/** Keeps `keep` copies of RPE's own build as `known-good`, `known-good-2`, and so on, the newest first, making room for the one the swap is about to put there. */
async function makeRoomForKnownGood(places: AppCopyPlaces, keep: number): Promise<void> {
  const named = (n: number): string => (n === 1 ? places.knownGood : `${places.knownGood}-${n}`);
  await rm(named(keep), { recursive: true, force: true });
  for (let n = keep - 1; n >= 1; n--) if (existsSync(named(n))) await rename(named(n), named(n + 1));
}

/**
 * What RPE does about a new build as its own installed copy (`CopyUpdate`, update.ts): the build is
 * copied from the recorded `source` into `next/` and checked there, against the hash stated for it, so
 * that what is started and swapped in is what was checked; `startsOn` starts it for real on a scratch
 * copy of the data.
 */
export function copyUpdate(data: string, source: string, startsOn: (file: string, waitMs: number) => Promise<string | null>): CopyUpdate {
  const places = appCopyPlaces(data);
  return {
    source,
    async installed() {
      const text = await readText(join(places.current, STATEMENT_FILE));
      return text === null ? null : statedHash(text);
    },
    async fetch(hash) {
      if (existsSync(join(places.root, "transition.json"))) return { refused: "An installation is still pending." };
      const why = buildRefusal(source);
      if (why !== null) return { refused: "the folder the extension updates holds no whole build beside its app file (its guidance folders are not there), so there is nothing to take" };
      try {
        const { safePath } = await import("./recovery/unit");
        safePath(source, process.getuid?.() ?? -1);
        if (await recordedSource(data) !== source || basename(source) !== APP_FILE) throw new Error("Unexpected update source.");
        await checkedTree(dirname(source), hash, true);
        await copyBuild(source, places.next);
        await checkedTree(places.next, hash);
      } catch (error) {
        return { refused: `the build could not be copied beside RPE's own copy (${error instanceof Error ? error.message.replace(/\s\/\S+/g, "") : String(error)})` };
      }
      const verified = await verifyBuild(places.next, hash);
      return "refused" in verified ? verified : { build: verified.statement.build };
    },
    tryStart: (waitMs) => startsOn(join(places.next, APP_FILE), waitMs),
    drop: async () => { if (!existsSync(join(places.root, "transition.json"))) await rm(places.next, { recursive: true, force: true }); },
    async swapIn(from, to, keep, hash) {
      const journal = join(places.root, "transition.json");
      if (existsSync(journal)) {
        const { swapTrees } = await import("./recovery/unit-transition");
        await swapTrees(data, from, to, keep, hash);
        return;
      }
      await makeRoomForKnownGood(places, keep);
      await rename(places.current, places.knownGood);
      await rename(places.next, places.current);
      await rm(places.fellBack, { force: true });
      await writeWhole(places.swapped, `${JSON.stringify({ from, to, starts: 0, at: Date.now() })}\n`);
    },
    fellBack: () => fellBackWords(places),
    async cameUp(arrival) {
      if (existsSync(join(places.root, "transition.json"))) {
        const { confirmManagedReturn } = await import("./recovery/unit-install");
        await confirmManagedReturn(data, arrival);
      } else await rm(places.swapped, { force: true });
    },
  };
}
