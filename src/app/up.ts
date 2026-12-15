// `rpe up`'s part on this machine (plan §4.6): RPE's service, which `rpe up` installs and `rpe down`
// removes: a systemd user unit of the account, as today's runtime runs under one (LumiAH
// `runtime/update/service.ts`), found again by the data folder its first lines name; and where a
// program on this machine reaches RPE. The command line signs in and hands over its calls and the
// account's systemctl; its calls into Lumiverse are the adapter's (`adapter/lumiverse/install-calls.ts`),
// and this file names no other area.

import { requireFact } from "./recovery/unit";
import { unlinkSync } from "node:fs";
import { readdir, readFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { appCopyPlaces, copiedFile } from "./app-copy";
import type { Env } from "./config";

import { CONFIG_DEFAULTS } from "./config";
import { memoryBytes } from "./service-memory";

/** Where a program on this machine reaches what listens on `address` at `port`: an address that takes every one of the machine's is reached on its loopback. */
export function localUrl(address: string, port: number): string {
  const host = address === "0.0.0.0" ? "127.0.0.1" : address === "::" ? "[::1]" : address.includes(":") ? `[${address}]` : address;
  return `http://${host}:${port}`;
}

/** What a run of systemctl gave. */
export interface Ran {
  code: number;
  out: string;
  err: string;
}

/** `systemctl --user <args>`: the account's own service manager. */
export type Systemctl = (args: readonly string[]) => Promise<Ran>;

/**
 * A program of the account, found on the PATH the command line was given, as the account runs it:
 * where its service manager is found by XDG_RUNTIME_DIR, which `sudo -u <account>` leaves unset (the
 * account's is /run/user/<uid>). A program that is not there answers 127, with the words that say so.
 */
export type Program = (command: string, args: readonly string[]) => Promise<Ran>;

export function accountProgram(env: Env, uid: number | null): Program {
  return async (command, args) => {
    const path = Bun.which(command, { PATH: env.PATH ?? "" });
    if (path === null) return { code: 127, out: "", err: `There is no ${command} on this machine's PATH.` };
    const runtimeDir = env.XDG_RUNTIME_DIR ?? (uid === null ? undefined : `/run/user/${uid}`);
    const vars = Object.fromEntries(Object.entries({ ...env, ...(runtimeDir === undefined ? {} : { XDG_RUNTIME_DIR: runtimeDir }) }).filter((e): e is [string, string] => e[1] !== undefined));
    const proc = Bun.spawn([path, ...args], { env: vars, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, out, err };
  };
}

/** Keep all command-line operations on the same fixed user manager as recovery. */
export function accountSystemctl(_env: Env, uid: number | null, wait = CONFIG_DEFAULTS.commandLine.waitMs): Systemctl {
  return async args => (await import("./recovery/manager")).localManager(uid ?? 0, wait)(args);
}

/**
 * Whether the account's units start at boot and outlive a logout (systemd-logind's lingering): on
 * already, or turned on now (logind lets an account do it for itself where its policy allows); else why
 * not, with the line that does it.
 */
export async function lingering(run: Program, account: string): Promise<{ on: boolean; turnedOn: boolean; why: string | null }> {
  const on = async (): Promise<boolean> => (await run("loginctl", ["show-user", account, "--property=Linger", "--value"])).out.trim() === "yes";
  if (await on()) return { on: true, turnedOn: false, why: null };
  const asked = await run("loginctl", ["enable-linger", account]);
  if (asked.code === 0 && (await on())) return { on: true, turnedOn: true, why: null };
  return { on: false, turnedOn: false, why: `Lingering is off for ${account} and could not be turned on from here${asked.err.trim() === "" ? "" : ` (${asked.err.trim()})`}: RPE's service will not start at boot and stops when you log out. Turn it on with: sudo loginctl enable-linger ${account}` };
}

/** Runs systemctl and throws its own words when it fails. */
export async function mustRun(systemctl: Systemctl, args: readonly string[]): Promise<void> {
  const ran = await systemctl(args);
  if (ran.code !== 0) throw new Error(`systemctl --user ${args.join(" ")} failed (${ran.code})${ran.err.trim() === "" ? "" : `: ${ran.err.trim()}`}`);
}

/** Where the account's user units are (systemd's rule, and today's runtime's): `$XDG_CONFIG_HOME/systemd/user` where that is absolute, else `~/.config/systemd/user`. */
export function unitFolder(env: Env, home: string): string {
  const config = env.XDG_CONFIG_HOME;
  return join(config !== undefined && config.startsWith("/") ? config : join(home, ".config"), "systemd", "user");
}

/** RPE's service: its unit `rpe-<name>.service` and the unit's file. */
export interface RpeService {
  name: string;
  unit: string;
  file: string;
}

/** The line of RPE's unit that names its data folder: how `rpe down` and the next `rpe up` find it. */
const DATA_LINE = "# RPE's data folder: ";

/** A unit's name for RPE's service: `rpe-<name>.service`, in the account's user units. */
export function rpeService(name: string, env: Env, home: string): RpeService {
  const unit = `rpe-${name}.service`;
  return { name, unit, file: join(unitFolder(env, home), unit) };
}

/** The most a unit's name may hold, with its suffix (systemd.unit(5)): there is no length of RPE's own. */
const UNIT_NAME_MOST = 255;

/**
 * Why `name` cannot be the name of RPE's service, by systemd's own rule for a unit's name (its
 * ASCII letters, digits and `: _ . -`, the whole name with `rpe-` and `.service` at most 255
 * characters); null where it can.
 */
export function unitNameRefusal(name: string): string | null {
  if (!/^[A-Za-z0-9:_.-]+$/.test(name)) return "a unit's name is made of ASCII letters, digits and these: : _ . -";
  const unit = `rpe-${name}.service`;
  return unit.length > UNIT_NAME_MOST ? `the unit's name, ${unit.length} characters with its "rpe-" and ".service", is more than the ${UNIT_NAME_MOST} systemd allows` : null;
}

/** A service name made from a Lumiverse username, held to systemd's rule for a unit's name: what the rule does not take becomes `-`, and it is cut only where the rule's own length ends it. */
export function serviceNameOf(username: string): string {
  const room = UNIT_NAME_MOST - "rpe-.service".length;
  return (
    username
      .toLowerCase()
      .replace(/[^a-z0-9:_.-]+/g, "-")
      .replace(/^[-_.]+/, "")
      .slice(0, room) || "rpe"
  );
}

/** systemctl show joins argv with spaces. Only render words we can recover
 * literally, without quoting, environment expansion or specifiers. */
export function unitWord(word: string): string {
  if (!/^[\p{L}\p{M}\p{N}_@+=:,./[\]-]+$/u.test(word)) throw new Error("This path cannot be verified in a systemd command.");
  return word;
}

/** What RPE's unit holds besides its name. */
export interface UnitFacts {
  name: string;
  /** The Bun the service runs, by its real path. */
  bun: string;
  /** RPE's data folder: its installed copy is what the unit runs. */
  data: string;
  /** No more than `tries` starts within `windowMs` (`update.startTries`, `update.startWindowSeconds`): the one start after the last allowed to a swapped-in build is the known-good copy's. */
  startLimit: { tries: number; windowMs: number };
  /** The unit's `MemoryMax` (`service.memory`). */
  memory: string;
  /** Seconds before the service is started again (`service.restartWaitSeconds`). */
  restartWait: number;
  timeout?: number;
}

const MIB = 1024n ** 2n;

/**
 * The unit's soft reclaim ceiling (`MemoryHigh`) for a concrete `MemoryMax` limit: 80% rounded down to whole `M`
 * (e.g. `4G` -> `3276M`, `768M` -> `614M`) so cgroup v2 reclaims SQLite page cache gently before hitting `MemoryMax`;
 * null for `infinity` or values smaller than 2M.
 */
export function memoryHighOf(memory: string): string | null {
  const bytes = memoryBytes(memory);
  if (bytes === null || bytes === undefined) return null;
  const highM = (bytes * 4n) / (5n * MIB);
  return highM > 0n ? `${highM}M` : null;
}

/**
 * RPE's unit: `rpe serve` on its data folder, run from RPE's installed copy and never from the
 * extension's file (R-13), by the Bun `rpe up` ran with, always restarted, as today's runtime's unit is,
 * held to its memory cap, and started no more than `tries` times within the window (the settings
 * `update.startTries` and `update.startWindowSeconds`) besides the one start that puts back the known-good
 * copy: a build that cannot serve, such as one an update put in place, is first put back, and one that
 * still cannot is left stopped, and `systemctl --user status` says it failed, rather than started
 * every two seconds for good. Its pre-start step is the copy's own, written at install, which an
 * update does not replace.
 */
export function rpeUnitText(u: UnitFacts): string {
  const places = appCopyPlaces(u.data);
  const exec = [u.bun, copiedFile(u.data), "serve", "--data", u.data].map(unitWord).join(" ");
  const before = [u.bun, places.beforeStart, u.data, String(u.startLimit.tries)].map(unitWord).join(" ");
  const high = memoryHighOf(u.memory);
  return [
    `# Written by \`rpe up --systemd\`: RPE's service. \`rpe down\` stops and removes it, and leaves RPE's data where it is.`,
    `${DATA_LINE}${u.data}`,
    "[Unit]",
    `Description=RPE (${u.name})`,
    `StartLimitIntervalSec=${Math.round(u.startLimit.windowMs / 1000)}`,
    `StartLimitBurst=${u.startLimit.tries + 1}`,
    "",
    "[Service]",
    "Type=simple",
    `ExecStartPre=${before}`,
    `ExecStart=${exec}`,
    "Restart=always",
    `TimeoutStopSec=${u.timeout ?? 30}`,
    `RestartSec=${u.restartWait}`,
    // The soft ceiling lets cgroup v2 reclaim file page cache smoothly; past MemoryMax systemd stops RPE rather than let it take the machine's memory from Lumiverse.
    ...(high === null ? [] : [`MemoryHigh=${high}`]),
    `MemoryMax=${u.memory}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/** RPE's service for the data folder `data`: the unit among the account's whose data line names it; null where there is none. */
export async function rpeServiceOf(data: string, env: Env, home: string): Promise<RpeService | null> {
  const folder = unitFolder(env, home);
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
  let found: RpeService | null = null;
  for (const unit of names.sort()) {
    const name = /^rpe-(.+)\.service$/.exec(unit)?.[1];
    if (name === undefined) continue;
    const info = await lstat(join(folder, unit));
    if (!info.isFile() || (info.uid !== process.getuid?.() && info.uid !== 0)) continue;
    const text = await readFile(join(folder, unit), "utf8");
    if (text.split("\n").includes(`${DATA_LINE}${data}`)) {
      if (found) throw new Error("Multiple services name this data folder.");
      found = { name, unit, file: join(folder, unit) };
    }
  }
  return found;
}

/** Stops RPE's service and removes its unit; RPE's data folder is not touched. */
export async function removeRpeService(service: RpeService, systemctl: Systemctl): Promise<void> {
  const { fragment, quiet, unchanged, vacant, verifyRuntime } = await import("./recovery/unit");
  const { runningProcess } = await import("./recovery/manager");
  const { transition } = await import("./recovery/unit-transition");
  const before = fragment(service.file);
  requireFact(before);
  const data = before.text.split("\n")[1]?.slice(DATA_LINE.length);
  requireFact(data && data.startsWith("/") && before.text.split("\n")[1] === DATA_LINE + data);
  requireFact(!transition(data));
  const state = await verifyRuntime(systemctl, service, before.text, data, process.execPath);
  quiet(state);
  if (state("ActiveState") === "active") {
    await runningProcess(state, process.getuid?.() ?? -1, [process.execPath, copiedFile(data), "serve", "--data", data]);
  } else requireFact(["inactive", "failed"].includes(state("ActiveState")) && state("MainPID") === "0");
  unchanged(service.file, before);
  await mustRun(systemctl, ["disable", "--now", service.unit]);
  const after = await verifyRuntime(systemctl, service, before.text, data, process.execPath, false);
  quiet(after);
  requireFact(after("ActiveState") === "inactive" && after("SubState") === "dead" && after("MainPID") === "0");
  unchanged(service.file, before);
  unlinkSync(service.file);
  await mustRun(systemctl, ["daemon-reload"]);
  await vacant(systemctl, service);
}
