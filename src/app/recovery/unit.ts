// §4.6, 5.resiliency. Only replace a complete generated unit. Verify both the
// fragment and systemd's loaded commands and limits before relying on it.
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appCopyPlaces, BEFORE_START, copiedFile } from "../app-copy";
import { readText, writeWhole } from "../disk";
import { memoryBytes, memoryRefusal } from "../service-memory";
import { mustRun, type RpeService, rpeUnitText, type Systemctl, unitNameRefusal } from "../up";

export function requireFact(ok: unknown): asserts ok {
  if (!ok) throw new Error("Cannot verify the managed service.");
}

export function safePath(file: string, uid: number, directory = false): void {
  requireFact(realpathSync(file) === file);
  for (let at = file; ; at = dirname(at)) {
    const info = lstatSync(at);
    requireFact((info.uid === uid || info.uid === 0) && !(info.mode & 0o022));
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
  requireFact(unitNameRefusal(service.name) === null && service.unit === `rpe-${service.name}.service`);
  const memory = field(text, "MemoryMax");
  requireFact(memoryRefusal(memory) === null);
  const tries = Number(field(text, "StartLimitBurst")) - 1;
  const windowMs = Number(field(text, "StartLimitIntervalSec")) * 1000;
  const restartWait = Number(field(text, "RestartSec"));
  const timeout = text.includes("\nTimeoutStopSec=") ? Number(field(text, "TimeoutStopSec")) : 30;
  requireFact([tries, windowMs, restartWait, timeout].every(n => Number.isSafeInteger(n) && n > 0));
  let expected = rpeUnitText({ name: service.name, data, bun, memory, startLimit: { tries, windowMs }, restartWait, timeout });
  if (!text.includes("\nTimeoutStopSec=")) expected = expected.replace("TimeoutStopSec=30\n", "");
  if (!text.includes("\nMemoryHigh=")) expected = expected.replace(/^MemoryHigh=.*\n/m, "");
  requireFact(text === expected);
}

const properties = [
  "Id", "FragmentPath", "LoadState", "DropInPaths", "NeedDaemonReload", "ExecStart", "ExecStartPre",
  "ExecStartPost", "ExecStop", "ExecStopPost", "MemoryMax", "MemoryHigh", "TimeoutStopUSec", "Restart",
  "MainPID", "InvocationID", "ActiveState", "SubState", "Result", "Job", "StartLimitBurst", "UnitFileState",
];

function seconds(value: string): number {
  if (!/^(?:\d+(?:h|min|s) ?)+$/.test(value)) return NaN;
  return Array.from(value.matchAll(/(\d+)(h|min|s)/g)).reduce((total, [, n, unit]) =>
    total + Number(n) * (unit === "h" ? 3600 : unit === "min" ? 60 : 1), 0);
}

export async function inspect(ctl: Systemctl, service: RpeService, mayBeAbsent = false) {
  const result = await ctl(["show", "--all", "--no-pager", "--property=" + properties.join(","), service.unit]);
  requireFact(result.code === 0 || (mayBeAbsent && result.code === 4 && field(result.out, "LoadState") === "not-found"));
  return (name: string) => field(result.out, name);
}

export type Loaded = Awaited<ReturnType<typeof inspect>>;

export async function effective(ctl: Systemctl, service: RpeService, text: string, commands: string[][]): Promise<Loaded> {
  requireFact(await readFile(service.file, "utf8") === text);
  const get = await inspect(ctl, service);
  requireFact(get("Id") === service.unit && get("FragmentPath") === service.file && get("LoadState") === "loaded");
  requireFact(get("NeedDaemonReload") === "no" && get("DropInPaths") === "" && get("Restart") === "always");
  requireFact(get("UnitFileState") === "enabled" && get("StartLimitBurst") === field(text, "StartLimitBurst"));
  for (const name of ["ExecStartPost", "ExecStop", "ExecStopPost"]) requireFact(!get(name));
  for (const [index, name] of ["ExecStart", "ExecStartPre"].entries()) {
    const cmd = commands[index];
    const actual = get(name);
    if (!cmd) requireFact(!actual);
    else {
      requireFact(actual.startsWith(`{ path=${cmd[0]} ; argv[]=${cmd.join(" ")} ; ignore_errors=no ;`));
      requireFact(actual.split("argv[]=").length === 2);
    }
  }
  for (const name of ["MemoryMax", "MemoryHigh"]) {
    const value = text.includes("\n" + name + "=") ? field(text, name) : "infinity";
    requireFact(get(name) === (memoryBytes(value)?.toString() ?? "infinity"));
  }
  if (text.includes("\nTimeoutStopSec=")) requireFact(seconds(get("TimeoutStopUSec")) === Number(field(text, "TimeoutStopSec")));
  return get;
}

export async function verifyRuntime(ctl: Systemctl, service: RpeService, text: string, data: string, bun: string) {
  generated(text, service, data, bun);
  const pre = appCopyPlaces(data).beforeStart;
  requireFact(await readFile(pre, "utf8") === BEFORE_START);
  return effective(ctl, service, text, [
    [bun, copiedFile(data), "serve", "--data", data],
    [bun, pre, data, String(Number(field(text, "StartLimitBurst")) - 1)],
  ]);
}

export async function replaceUnit(ctl: Systemctl, service: RpeService, text: string, verify: () => Promise<unknown>, install: boolean, createOnly = false) {
  await mkdir(dirname(service.file), { recursive: true, mode: 0o755 });
  const previous = await readText(service.file);
  if (createOnly) requireFact(previous === null);
  if (previous === null) {
    requireFact(install && !lstatSync(service.file, { throwIfNoEntry: false }));
    const get = await inspect(ctl, service, true);
    requireFact(get("LoadState") === "not-found" && !get("DropInPaths"));
  }
  const undo = async () => {
    requireFact(await readText(service.file) === text);
    if (previous === null) {
      await mustRun(ctl, ["disable", "--now", service.unit]);
      await rm(service.file);
    } else await writeWhole(service.file, previous, 0o644);
    await mustRun(ctl, ["daemon-reload"]);
  };
  await writeWhole(service.file, text, 0o644);
  try {
    await mustRun(ctl, ["daemon-reload"]);
    if (install) await mustRun(ctl, ["enable", service.unit]);
    await verify();
    if (install) await mustRun(ctl, ["restart", service.unit]);
    return undo;
  } catch (error) {
    await undo();
    throw error;
  }
}

// On re-install retain the original tree by rename until readback succeeds.
export async function installTransaction<T>(data: string, replace: boolean, work: (restore: () => Promise<void>) => Promise<T>): Promise<T> {
  const p = appCopyPlaces(data);
  const old = join(p.root, "install-previous");
  requireFact(!existsSync(old));
  const saved = await Promise.all([p.source, p.beforeStart, p.swapped, p.fellBack].map(async path => [path, await readText(path)] as const));
  const hadCopy = existsSync(p.current);
  if (replace && hadCopy) await rename(p.current, old);
  let restoring: Promise<void> | undefined;
  const restore = () => restoring ??= (async () => {
    if (replace) {
      await rm(p.current, { recursive: true, force: true });
      if (hadCopy) await rename(old, p.current);
    }
    for (const [path, value] of saved) {
      if (value === null) await rm(path, { force: true });
      else await writeWhole(path, value);
    }
  })();
  let result: T;
  try {
    result = await work(restore);
  } catch (error) {
    await restore();
    throw error;
  }
  if (!restoring && replace && hadCopy) await rm(old, { recursive: true });
  return result;
}

// Update runs after close while the process still holds the writer and operation locks.
// A failed swap may have completed either rename. Recover only the copy we observed.
export async function managedSwap(ctl: Systemctl, service: RpeService, text: string, data: string, bun: string, swap: () => Promise<void>) {
  const p = appCopyPlaces(data);
  const old = await readFile(service.file, "utf8");
  const loaded = await verifyRuntime(ctl, service, old, data, bun);
  requireFact(Number(loaded("MainPID")) === process.pid);
  const original = lstatSync(p.current);
  requireFact(original.isDirectory() && lstatSync(p.next).isDirectory() && lstatSync(service.file).isFile());
  const fallback = await readText(p.fellBack);
  requireFact(!existsSync(p.swapped));
  const undo = await replaceUnit(ctl, service, text, () => verifyRuntime(ctl, service, text, data, bun), false);
  try {
    await swap();
    await verifyRuntime(ctl, service, text, data, bun);
  } catch (error) {
    try {
      if (lstatSync(p.knownGood, { throwIfNoEntry: false })?.ino === original.ino) {
        if (existsSync(p.current)) await rename(p.current, p.next);
        await rename(p.knownGood, p.current);
        await rm(p.swapped, { force: true });
        if (fallback !== null) await writeWhole(p.fellBack, fallback);
      }
    } finally {
      await undo();
    }
    throw error;
  }
}
