// §4.6, 5.resiliency. Only replace a complete generated unit. Verify both the
// fragment and systemd's loaded commands and limits before relying on it.
import { lstatSync, realpathSync, readFileSync, linkSync, renameSync, unlinkSync, writeFileSync, fsyncSync, closeSync, openSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { appCopyPlaces, LEGACY_START, copiedFile, managedStart } from "../app-copy";
import { randomUUID } from "node:crypto";
import { sha256 } from "../build-statement";
import { CONFIG_DEFAULTS } from "../config";
import { memoryBytes, memoryRefusal } from "../service-memory";
import { mustRun, type RpeService, rpeUnitText, type Systemctl, unitNameRefusal, unitWord } from "../up";

export function requireFact(ok: unknown): asserts ok {
  if (!ok) throw new Error("Cannot verify the managed service.");
}

/** A user-owned path may inherit group write from a private or primary group. */
export function safeOwnership(info: { uid: number; gid: number; mode: number }, uid: number, primary: number): boolean {
  if (info.mode & 0o002 || (info.uid !== uid && info.uid !== 0)) return false;
  if (!(info.mode & 0o020)) return true;
  return info.uid !== 0 && info.uid === uid && (info.gid === uid || info.gid === primary);
}

export function safePath(file: string, uid: number, directory = false): void {
  requireFact(realpathSync(file) === file);
  const primary = process.getgid?.() ?? -1;
  for (let at = file; ; at = dirname(at)) {
    const info = lstatSync(at);
    requireFact(safeOwnership(info, uid, primary));
    requireFact(at !== file || (directory ? info.isDirectory() : info.isFile() && info.nlink === 1));
    if (at === dirname(at)) break;
  }
}

export function field(text: string, name: string): string {
  const entries = text.split("\n").filter(line => line.startsWith(name + "="));
  requireFact(entries.length === 1);
  return entries[0]!.slice(name.length + 1);
}

// Older generated units can lack a soft ceiling and explicit stop deadline.
// Reconstruct the whole old unit, including its original, possibly different settings.
export function generated(text: string, service: RpeService, data: string, bun: string): void {
  requireFact(!/^monitor-[a-f0-9]{32}$/.test(service.name) && unitNameRefusal(service.name) === null && service.unit === `rpe-${service.name}.service`);
  const memory = field(text, "MemoryMax");
  requireFact(memoryRefusal(memory) === null);
  requireFact(memoryBytes(memory) !== 2n ** 64n - 1n);
  const tries = Number(field(text, "StartLimitBurst")) - 1;
  const windowMs = Number(field(text, "StartLimitIntervalSec")) * 1000;
  const restartWait = Number(field(text, "RestartSec"));
  const timeout = text.includes("\nTimeoutStopSec=") ? Number(field(text, "TimeoutStopSec")) : 30;
  requireFact(tries < 0xffffffff && [tries, windowMs, restartWait, timeout].every(n => Number.isSafeInteger(n) && n > 0));
  let expected = rpeUnitText({ name: service.name, data, bun, memory, startLimit: { tries, windowMs }, restartWait, timeout });
  if (!text.includes("\nTimeoutStopSec=")) expected = expected.replace("TimeoutStopSec=30\n", "");
  if (!text.includes("\nMemoryHigh=")) expected = expected.replace(/^MemoryHigh=.*\n/m, "");
  requireFact(text === expected);
}

const commands = ["ExecCondition", "ExecStartPre", "ExecStart", "ExecStartPost", "ExecReload", "ExecStop", "ExecStopPost"];
const properties = [
  "Id", "FragmentPath", "LoadState", "DropInPaths", "NeedDaemonReload", "Type", ...commands,
  "MemoryMax", "MemoryHigh", "TimeoutStopUSec", "Restart", "RestartUSec", "StartLimitIntervalUSec",
  "MainPID", "InvocationID", "ActiveState", "SubState", "Result", "Job", "StartLimitBurst", "UnitFileState",
  "NoNewPrivileges", "UMask", "LimitCORE", "ActiveEnterTimestampMonotonic", "InactiveEnterTimestampMonotonic",
];

// systemctl show formats durations, including composite and fractional seconds.
// Compare integer microseconds without rounding a partial second into agreement.
export function micros(value: string): bigint {
  const scales: Record<string, bigint> = {
    y: 31557600000000n, month: 2629800000000n, w: 604800000000n, d: 86400000000n,
    h: 3600000000n, min: 60000000n, s: 1000000n, ms: 1000n, us: 1n, "µs": 1n,
  };
  let sum = 0n;
  let prior: bigint | undefined;
  for (const part of value.split(" ")) {
    const m = /^(\d+)(?:\.(\d{1,6}))?(month|min|ms|us|µs|[ywdhs])$/.exec(part);
    requireFact(m);
    const scale = scales[m[3]!]!;
    requireFact((prior === undefined || prior > scale) && (!m[2] || scale === 1000000n));
    sum += BigInt(m[1]!) * scale + BigInt((m[2] ?? "").padEnd(6, "0"));
    prior = scale;
  }
  return sum;
}

export type Loaded = (name: string) => string;

export async function inspect(ctl: Systemctl, service: RpeService, mayBeAbsent = false): Promise<Loaded> {
  requireFact(!unitNameRefusal(service.name) && service.unit === "rpe-" + service.name + ".service" && basename(service.file) === service.unit);
  return readUnit(ctl, service.unit, mayBeAbsent);
}

export function inspectPriorRuntime(ctl: Systemctl, name: string) {
  requireFact(/^[a-z0-9][a-z0-9_-]{0,39}$/.test(name));
  return readUnit(ctl, "lumiah-" + name + ".service", false);
}

async function readUnit(ctl: Systemctl, unit: string, mayBeAbsent: boolean): Promise<Loaded> {
  const result = await ctl(["show", "--all", "--no-pager", "--property=" + properties.join(","), unit]);
  const values = new Map<string, string>();
  for (const line of result.out.replace(/\n$/, "").split("\n")) {
    const index = line.indexOf("=");
    const key = line.slice(0, index);
    requireFact(index > 0 && properties.includes(key) && !values.has(key));
    values.set(key, line.slice(index + 1));
  }
  // systemd's structured Exec* printer emits one row per command, including
  // zero rows for an empty list. Scalars and string arrays must be present.
  const get: Loaded = key => {
    const value = values.get(key);
    if (value === undefined && commands.includes(key)) return "";
    requireFact(value !== undefined && value !== "[unprintable]");
    return value;
  };
  requireFact(get("Id") === unit);
  requireFact(result.code === 0 || (mayBeAbsent && result.code === 4 && get("LoadState") === "not-found"));
  return get;
}

/** Both manager states prove the service has no main process. */
export function stoppedState(get: Loaded) {
  if (get("MainPID") !== "0") return;
  if (get("ActiveState") === "inactive" && get("SubState") === "dead") return "inactive";
  if (get("ActiveState") === "failed" && get("SubState") === "failed") return "failed";
}

export function quiet(get: Loaded) {
  requireFact(["", "0"].includes(get("Job")) && get("Result") !== "start-limit-hit");
}

export async function vacant(ctl: Systemctl, service: RpeService) {
  const get = await inspect(ctl, service, true);
  requireFact(get("LoadState") === "not-found" && get("ActiveState") === "inactive" && !get("FragmentPath") &&
    !get("DropInPaths") && ["", "0"].includes(get("Job")) && !fragment(service.file));
}

export function commandMatches(actual: string, command: string[]) {
  const start = "{ path=" + command[0] + " ; argv[]=" + command.map(unitWord).join(" ") + " ; ignore_errors=no ; ";
  requireFact(actual.startsWith(start) &&
    /^start_time=\[[^\[\]\n]*\] ; stop_time=\[[^\[\]\n]*\] ; pid=\d+ ; code=[\w()-]+ ; status=\d+(?:\/[\w+-]*)? \}$/.test(actual.slice(start.length)));
}

function limit(text: string, name: string) {
  const value = text.includes("\n" + name + "=") ? field(text, name) : "infinity";
  const bytes = memoryBytes(value);
  requireFact(bytes !== undefined && bytes !== 2n ** 64n - 1n);
  return bytes?.toString() ?? "infinity";
}

export async function effective(ctl: Systemctl, service: RpeService, text: string, expected: string[][], enabled = true): Promise<Loaded> {
  const before = fragment(service.file);
  requireFact(before?.text === text);
  const get = await inspect(ctl, service);
  requireFact(get("FragmentPath") === service.file && get("LoadState") === "loaded" && get("Type") === "simple");
  requireFact(get("NeedDaemonReload") === "no" && !get("DropInPaths") && get("Restart") === "always");
  requireFact(get("UnitFileState") === (enabled ? "enabled" : "disabled") && get("StartLimitBurst") === field(text, "StartLimitBurst"));
  for (const name of commands) {
    const command = name === "ExecStart" ? expected[0] : name === "ExecStartPre" ? expected[1] : undefined;
    if (command) commandMatches(get(name), command);
    else requireFact(!get(name));
  }
  if (expected.length === 1) requireFact(get("NoNewPrivileges") === "yes" && get("UMask") === "0077" && get("LimitCORE") === "0");
  for (const name of ["MemoryMax", "MemoryHigh"]) requireFact(get(name) === limit(text, name));
  for (const [property, key] of [["RestartUSec", "RestartSec"], ["StartLimitIntervalUSec", "StartLimitIntervalSec"], ["TimeoutStopUSec", "TimeoutStopSec"]] as const) {
    const actual = micros(get(property));
    if (text.includes("\n" + key + "=")) requireFact(actual === BigInt(field(text, key)) * 1000000n);
    else requireFact(key === "TimeoutStopSec" && actual > 0n);
  }
  unchanged(service.file, before);
  return get;
}

export async function verifyRuntime(ctl: Systemctl, service: RpeService, text: string, data: string, bun: string, enabled = true) {
  generated(text, service, data, bun);
  const pre = appCopyPlaces(data).beforeStart;
  const script = fragment(pre);
  requireFact(script && (managedStart(script.text) || script.text === LEGACY_START && !text.includes("\nTimeoutStopSec=")));
  const get = await effective(ctl, service, text, [
    [bun, copiedFile(data), "serve", "--data", data],
    [bun, pre, data, String(Number(field(text, "StartLimitBurst")) - 1)],
  ], enabled);
  unchanged(pre, script);
  return get;
}

export type Fragment = { text: string; stamp: string; mode: number };

export function fragment(file: string): Fragment | null {
  const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!info) return null;
  safePath(file, process.getuid?.() ?? -1);
  const bytes = readFileSync(file);
  const text = bytes.toString();
  requireFact(bytes.equals(Buffer.from(text)));
  return { text, stamp: [info.dev, info.ino, info.ctimeNs].join("/"), mode: Number(info.mode & 0o777n) };
}

export function unchanged(file: string, expected: Fragment | null) {
  const now = fragment(file);
  requireFact(now?.stamp === expected?.stamp && now?.text === expected?.text);
}

// No asynchronous gap between the last identity check and publication. For
// a fresh install link(2) also refuses a competing creator atomically.
export function publish(file: string, previous: Fragment | null, text: string, mode = 0o644, prepared?: (identity: string) => void) {
  const temp = file + "." + randomUUID();
  writeFileSync(temp, text, { mode, flag: "wx" });
  try {
    const fd = openSync(temp, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    if (prepared) {
      const s = lstatSync(temp, { bigint: true });
      prepared([s.dev, s.ino].join("/"));
    }
    unchanged(file, previous);
    if (previous) renameSync(temp, file);
    else linkSync(temp, file);
  } finally {
    if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
  }
  const result = fragment(file);
  requireFact(result?.text === text);
  return result;
}

// Journal the intended bytes and staged inode before rename. Record ctime
// after publication too, so even an identical rewrite invalidates ownership.
export interface Receipt { digest: string; inode: string; stamp?: string }

export function owns(current: Fragment | null, receipt?: Receipt) {
  return !!current && !!receipt && current.stamp.startsWith(receipt.inode + "/") &&
    (!receipt.stamp || current.stamp === receipt.stamp) && sha256(current.text) === receipt.digest;
}

export function publishOwned(file: string, previous: Fragment | null, text: string, record: (r: Receipt) => void) {
  let staged: Receipt | undefined;
  const result = publish(file, previous, text, 0o600, inode => {
    staged = { inode, digest: sha256(text) };
    record(staged);
  });
  requireFact(staged && owns(result, staged));
  const fd = openSync(dirname(file), "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  record({ ...staged, stamp: result.stamp });
}

// Only the monitor still uses this creation path. Its caller checks the
// actual invocation and registration before completing enrollment.
export async function replaceUnit(ctl: Systemctl, service: RpeService, text: string, verify: () => Promise<unknown>, install: boolean, createOnly = false) {
  requireFact(install && createOnly && /^monitor-[a-f0-9]{32}$/.test(service.name));
  const command = field(text, "ExecStart").split(" ");
  const { monitorFile, monitorUnit } = await import("./manager");
  requireFact(command.length === 6 && command[1] === monitorFile(command[5]!) && command.slice(2, 5).join(" ") === "serve --monitor --data");
  const data = command[5]!;
  requireFact(service.name === "monitor-" + sha256(data).slice(0, 32));
  const burst = Number(field(text, "StartLimitBurst"));
  const windowMs = Number(field(text, "StartLimitIntervalSec")) * 1000;
  const restartWait = Number(field(text, "RestartSec"));
  const managerStopMs = Number(field(text, "TimeoutStopSec")) * 1000;
  const monitorMemory = field(text, "MemoryMax");
  requireFact(burst <= 0xffffffff && [burst, windowMs, restartWait, managerStopMs].every(n => Number.isSafeInteger(n) && n > 0));
  const config = { ...CONFIG_DEFAULTS, service: { ...CONFIG_DEFAULTS.service, restartWait, managerStopMs, monitorMemory } };
  requireFact(monitorUnit(data, command[0]!, config, burst, windowMs).text === text);
  const uid = process.getuid?.();
  requireFact(uid && uid > 0);
  safePath(command[0]!, uid);
  safePath(command[1], uid);
  const inactive = async () => {
    const get = await effective(ctl, service, text, [command], false);
    quiet(get);
    requireFact(get("ActiveState") === "inactive" && get("SubState") === "dead" && get("MainPID") === "0");
  };
  await mkdir(dirname(service.file), { recursive: true, mode: 0o755 });
  safePath(dirname(service.file), process.getuid?.() ?? -1, true);
  await vacant(ctl, service);
  const written = publish(service.file, null, text);
  const undo = async () => {
    unchanged(service.file, written);
    const get = await inspect(ctl, service);
    if (get("LoadState") !== "not-found") {
      requireFact(get("FragmentPath") === service.file && !get("DropInPaths") && get("NeedDaemonReload") === "no");
      if (get("UnitFileState") === "enabled") {
        await verify();
        unchanged(service.file, written);
        const enabled = await effective(ctl, service, text, [command]);
        quiet(enabled);
        if (enabled("ActiveState") === "active") {
          const { runningProcess } = await import("./manager");
          await runningProcess(enabled, uid, command);
        } else requireFact(["failed", "inactive"].includes(enabled("ActiveState")) && enabled("MainPID") === "0");
        unchanged(service.file, written);
        await mustRun(ctl, ["disable", "--now", service.unit]);
      }
      await inactive();
    }
    unchanged(service.file, written);
    unlinkSync(service.file);
    await mustRun(ctl, ["daemon-reload"]);
    await vacant(ctl, service);
  };
  try {
    await mustRun(ctl, ["daemon-reload"]);
    await inactive();
    unchanged(service.file, written);
    await mustRun(ctl, ["enable", service.unit]);
    await verify();
    const enabled = await effective(ctl, service, text, [command]);
    quiet(enabled);
    requireFact(enabled("ActiveState") === "inactive" && enabled("MainPID") === "0");
    unchanged(service.file, written);
    await mustRun(ctl, ["start", service.unit]);
    return undo;
  } catch (error) {
    await undo();
    throw error;
  }
}

// Both services use this under the same removal lock. A previous attempt
// may already have disabled the unit. The loaded commands still have to match.
export async function removeManaged(ctl: Systemctl, service: RpeService, text: string, verify: (enabled: boolean) => Promise<Loaded>) {
  const before = fragment(service.file);
  requireFact(before?.text === text);
  const enabled = (await inspect(ctl, service))("UnitFileState") === "enabled";
  const state = await verify(enabled);
  requireFact(["", "0"].includes(state("Job")));
  const active = state("ActiveState") === "active";
  if (active) {
    requireFact(state("SubState") === "running");
    const { runningProcess } = await import("./manager");
    await runningProcess(state, process.getuid?.() ?? -1, field(text, "ExecStart").split(" "));
  } else requireFact(["inactive", "failed"].includes(state("ActiveState")) && state("MainPID") === "0");
  unchanged(service.file, before);
  if (enabled) await mustRun(ctl, ["disable", "--now", service.unit]);
  else if (active || state("ActiveState") === "failed") await mustRun(ctl, ["stop", service.unit]);
  const after = await verify(false);
  requireFact(["", "0"].includes(after("Job")) && after("UnitFileState") === "disabled" &&
    after("MainPID") === "0" && after("ActiveState") === "inactive" && after("SubState") === "dead");
  unchanged(service.file, before);
  unlinkSync(service.file);
  await mustRun(ctl, ["daemon-reload"]);
  await vacant(ctl, service);
}

export { checkManagedSwap, managedSwap } from "./unit-install";
