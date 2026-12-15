// `rpe up --systemd`: RPE as a service of the account (plan §4.6; READINGS R-13). It runs RPE's own
// installed copy under a user unit, as today's runtime runs under one (LumiAH's `up --systemd`): what
// stops it before anything is written, the lingering the unit needs, the wait for the turns under way
// before a running RPE is restarted, and the copy and the unit written.

import { existsSync } from "node:fs";
import { driver, install, repairInstallation, type Driver } from "../recovery/unit-install";
import { managerPath } from "../recovery/manager";
import { exclusive, pendingOperation } from "../recovery/operation";
import { requireFact, generated, fragment, quiet, safePath, vacant, verifyRuntime } from "../recovery/unit";
import { dirname, resolve } from "node:path";
import { appCopyPlaces, checkedTree, copiedFile, isInstalledCopy, LEGACY_START, recordedSource } from "../app-copy";
import type { CliIO } from "../cli";
import { lineLog } from "../app";
import { target } from "../recovery/runtime";
import { updateSettingsOf } from "./update-settings";
import { settingsLimits, loadConfig, type AppConfig, type DataPaths } from "../config";
import { COMMAND_PATHS } from "../command-routes";
import { accountProgram, accountSystemctl, lingering, type RpeService, rpeUnitText } from "../up";
import type { UpdateSettings } from "../update";
import { isRecord } from "../../shared/json";
import { lumiverseFolderOf } from "./lumiverse-folder";
import { changeableRefusal } from "./safety";
import { shellWord } from "../../migrate/going-back";
import { writeGlobalSetting } from "./global-setting";
import { runLine } from "./run-line";
import { runningServer, type WriterContext } from "./writer";

/** The machine, as the command line reads it. */
export interface Host {
  platform: string;
  driver?: Driver;
  uid: number | null;
  bun: string;
}

/** Whether RPE can be a systemd service here; if not, why not. */
export type Manager = { systemd: true } | { systemd: false; why: string };

/** The folder at `path` or the nearest one above it that is there. */
function nearestExisting(path: string): string {
  let at = path;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return at;
}

/**
 * What `--systemd` can do here, decided before anything is written. It is refused (an error, nothing
 * changed) as root, whose account has no service manager of its own; for an RPE run from its sources;
 * and where the app file, the Bun, or a folder above them or above RPE's data folder is one another
 * account could change. Without systemd (macOS, Windows, a container, no systemctl) it answers why, and
 * `rpe up` says how to keep RPE running there and serves in the foreground instead.
 */
export async function managerOf(io: CliIO, host: Host, appFile: string | undefined, bun: string, paths: DataPaths): Promise<Manager> {
  if (host.platform !== "linux") return { systemd: false, why: `this is ${host.platform === "darwin" ? "macOS" : host.platform === "win32" ? "Windows" : host.platform}` };
  if (host.uid === 0) throw new Error("--systemd installs a service of your own account, and root's account has none on most systems. Run RPE as the account Lumiverse runs as (sudo -u <account> …): it needs no more rights than that. Nothing was changed.");
  if (!host.driver && (existsSync("/.dockerenv") || existsSync("/run/.containerenv"))) return { systemd: false, why: "this is a container, where there is no systemd and 127.0.0.1 is the container's own" };
  if (!host.driver && !existsSync(managerPath)) return { systemd: false, why: "there is no systemctl at the supported location" };
  if (appFile === undefined || /\.ts$/.test(appFile)) throw new Error(`The service runs a built RPE, and this runs from source${appFile === undefined ? "" : ` (${appFile})`}. Build first (bun run build), then run dist/rpe.js. Nothing was changed.`);
  if (host.uid !== null) {
    const refusal = await changeableRefusal([appFile, bun, nearestExisting(paths.root)], host.uid, io.env);
    if (refusal !== null) throw new Error(`${refusal}\nNothing was changed.`);
  }
  return { systemd: true };
}

/**
 * What `rpe up --systemd` says where there is no systemd: that, and how to keep RPE running there. It still runs on a copy of its own
 * (R-13): the line to keep running is that copy's. Nothing restarts it onto an update there, so an update of the extension reaches the
 * copy when this is run again, and RPE is then restarted by hand. With no single app file to copy, the line is `rpe serve`.
 */
export function withoutSystemd(why: string, io: CliIO, paths: DataPaths, bun: string, appFile: string | undefined): string[] {
  const data = resolve(paths.root);
  const keep = appFile === undefined ? runLine(io, paths, "serve") : [bun, copiedFile(data), "serve", "--data", data].map(shellWord).join(" ");
  return [
    `--systemd installs a systemd service, and ${why}, so none is installed here; ${appFile === undefined ? "" : "RPE's own copy is, and "}RPE runs in the foreground below instead.`,
    `To keep RPE running here, have your system start this line when you log in and again whenever it stops: ${keep}`,
    "On macOS that is launchd, on Windows Task Scheduler, in a container a second process or a compose service that shares Lumiverse's network (127.0.0.1 is then the same for both); docs/install.md, \"Keep it running on macOS, Windows and in a container\", has the entries.",
    appFile === undefined
      ? "RPE does not restart itself onto an update there: stop it and start it again after you update the extension."
      : `RPE does not restart itself onto an update there: after you update the extension, run ${runLine(io, paths, "up", "--systemd")} again, which puts the new build in RPE's copy, then restart RPE.`,
  ];
}

/** Waits for the turns and jobs a running RPE has under way to end, at most `waitMs`, asking every `lookMs`; says so once. A stopped RPE has none. */
export async function waitForTurns(ctx: WriterContext, waitMs: number, lookMs: number): Promise<void> {
  const { io, paths, config } = ctx;
  const began = performance.now();
  let said = false;
  for (;;) {
    const server = await runningServer(paths, config, io);
    if (server === null) return;
    const res = await server.api("GET", COMMAND_PATHS.busy);
    const body: unknown = await res.json().catch(() => null);
    requireFact(res.ok && isRecord(body) && typeof body.busy === "number" && Number.isSafeInteger(body.busy) && body.busy >= 0);
    const busy = body.busy;
    if (busy === 0) return;
    if (!said) {
      said = true;
      io.out(`RPE has ${busy} turn(s) or job(s) under way: waiting up to ${Math.round(waitMs / 1000)} s for them to end before RPE's service is restarted.`);
    }
    const waited = performance.now() - began;
    if (waited >= waitMs) {
      throw new Error(`${busy} still under way after ${Math.round(waitMs / 1000)} s. Service unchanged.`);
    }
    await Bun.sleep(Math.min(lookMs, waitMs - waited));
  }
}

/** What the service is installed with. */
export interface ServiceInstall {
  ctx: WriterContext;
  config: AppConfig;
  host: Host;
  bun: string;
  /** The file this `rpe up` ran from: copied, and recorded as the one source of updates. */
  appFile: string;
  service: RpeService;
  /** The service already there for this data folder, if any. A different name is a conflict. */
  existing: RpeService | null;
  update: UpdateSettings;
  memory?: { before: string; next: string };
}

// Both the managed runtime and its independent observer must see an
// advancing pulse before the startup deadline. Neither dispatch nor the
// first successful local request can stand in for the second pulse.
export function managedTiming(config: Pick<AppConfig, "service" | "commandLine">) {
  const { startMs, askEveryMs } = config.commandLine;
  const { heartbeatMs } = config.service;
  if (![heartbeatMs, startMs, askEveryMs].every(n => Number.isSafeInteger(n) && n > 0) ||
      startMs <= Math.ceil(heartbeatMs / askEveryMs) * askEveryMs)
    throw new Error("commandLine.startMs must allow a second service heartbeat and readiness check.");
}

/**
 * The unit's text for the install: RPE's installed copy under the unit's `service.memory`, restart wait
 * and start limit.
 */
export function unitFor(i: Pick<ServiceInstall, "config" | "bun" | "service" | "update"> & { data: string }): string {
  managedTiming(i.config);
  const timeout = i.config.service.managerStopMs / 1000;
  requireFact(Number.isSafeInteger(timeout) && timeout * 1000 > i.config.service.stopWaitMs);
  requireFact(Number.isSafeInteger(i.update.startTries) && i.update.startTries > 0 && i.update.startTries < 0xffffffff &&
    Number.isSafeInteger(i.update.startWindowMs / 1000) && i.update.startWindowMs > 0);
  const text = rpeUnitText({ timeout, name: i.service.name, bun: i.bun, data: i.data, startLimit: { tries: i.update.startTries, windowMs: i.update.startWindowMs }, memory: i.config.service.memory, restartWait: i.config.service.restartWait });
  generated(text, i.service, i.data, i.bun);
  return text;
}

// Refuse an ambiguous installation before sign-in, changing account
// settings or enabling lingering. Install repeats the checks under lock.
export async function preflightService(io: CliIO, host: Host, paths: DataPaths, config: AppConfig, service: RpeService,
  existing: RpeService | null, appFile: string | undefined, version: string, bun: string, allowRepair = false) {
  const data = resolve(paths.root);
  const uid = process.getuid?.();
  requireFact(uid && uid === host.uid && appFile && (!existing || existing.file === service.file));
  managedTiming(config);
  managedTiming(await settingsLimits(paths));
  safePath(bun, uid);
  safePath(nearestExisting(dirname(service.file)), uid, true);
  const p = appCopyPlaces(data);
  const source = resolve(appFile);
  safePath(source, uid);
  requireFact((await checkedTree(dirname(source), undefined, true)).build === version);
  const recorded = await recordedSource(data);
  requireFact(!fragment(p.source) || recorded && (recorded === source || isInstalledCopy(source, data)));
  const d = host.driver ?? driver(accountSystemctl(io.env, uid, config.service.managerStopMs + config.commandLine.waitMs));
  if (pendingOperation(data)) {
    if (allowRepair) return repairInstallation(data, d, service, bun, config);
    return;
  }
  requireFact(!fragment(p.swapped));
  if (!existing) return vacant(d.ctl, service);
  const previous = fragment(service.file);
  requireFact(previous);
  const state = await verifyRuntime(d.ctl, service, previous.text, data, bun);
  quiet(state);
  await checkedTree(p.current);
  if (state("ActiveState") === "active") {
    await d.process(state, uid, [bun, copiedFile(data), "serve", "--data", data]);
    if (fragment(p.beforeStart)?.text === LEGACY_START) throw new Error("Stop the earlier service locally before installing. It cannot hold new work.");
  }
}

export function verifySettings(paths: DataPaths, io: CliIO, bun: string, service: RpeService, text: string, keep: number, memory?: ServiceInstall["memory"]) {
  return async (expected: AppConfig, commit = false, published = false) => {
    const read = await loadConfig(paths, io.env);
    managedTiming(await settingsLimits(paths));
    requireFact(read.commandLine.startMs === expected.commandLine.startMs && read.commandLine.askEveryMs === expected.commandLine.askEveryMs &&
      read.service.heartbeatMs === expected.service.heartbeatMs);
    requireFact(!memory || read.service.memory === (published ? memory.next : memory.before));
    const config = memory ? { ...read, service: { ...read.service, memory: memory.next } } : read;
    const update = await updateSettingsOf(paths, lineLog(io.err, io.now));
    requireFact(update.keepCopies === keep && target(config) === target(expected) &&
      unitFor({ data: resolve(paths.root), service, config, bun, update }) === text);
    if (commit && memory) {
      await writeGlobalSetting(paths, "service.memory", memory.next);
      requireFact((await loadConfig(paths, io.env)).service.memory === memory.next);
    }
  };
}

/**
 * Installs the service: lingering is turned on for the account first (it starts the account's service
 * manager, which `systemctl --user` needs), a running RPE is given the time to finish the turns under
 * way, the copy of RPE and the unit are written, and the service is started. The copy is made only
 * after the wait, so a running RPE is not changed under its turns.
 */
export async function installService(i: ServiceInstall): Promise<void> {
  const { ctx, config, host, service, existing, update } = i;
  const { io, paths } = ctx;
  const data = resolve(paths.root);
  const text = unitFor({ config, bun: i.bun, service, update, data });
  const program = accountProgram(io.env, host.uid);
  const account = (await program("id", ["-nu"])).out.trim();
  if (account !== "") {
    const linger = await lingering(program, account);
    if (linger.turnedOn) io.out(`Turned lingering on for ${account}, so RPE's service starts at boot and keeps running after you log out.`);
    if (linger.why !== null) io.err(linger.why);
  }
  const d = host.driver ?? driver(accountSystemctl(io.env, host.uid, config.service.managerStopMs + config.commandLine.waitMs));
  await waitForTurns({ ...ctx, config }, config.service.drainWaitMs, update.lookEveryMs);
  await exclusive(data, "update", async () => {
    await install({ ...i, data, text, verifySettings: verifySettings(paths, io, i.bun, service, text, update.keepCopies, i.memory), version: ctx.version, now: io.now(), keep: update.keepCopies }, d);
  });
  if (!isInstalledCopy(i.appFile, data) && lumiverseFolderOf(i.appFile) === null) io.out(`RPE was set up from ${i.appFile}, which is not the extension's own folder in Lumiverse: updates will come only from that copy, so update that copy to update RPE (${runLine(io, paths, "status")} names the file).`);
  io.out(`Installed RPE's own copy in ${appCopyPlaces(data).current} and ${service.unit}, which runs it (memory cap ${config.service.memory}); started.`);
}
