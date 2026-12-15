// §4.6, §16 and 5.resiliency. Local consent binds exactly one account to
// one verified runtime. The monitor never opens the runtime or writes secrets.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync } from "node:fs";
import { lstat, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isRecord } from "../../shared/json";
import { pinned, type RecoveryBinding } from "../../shared/recovery";
import { appCopyPlaces, copiedFile, copyBuild, recordedSource } from "../app-copy";
import { sha256, STATEMENT_FILE, verifyBuild } from "../build-statement";
import type { CliIO } from "../cli";
import { loadConfig, type AppConfig, type DataPaths } from "../config";
import { takeFolderLock } from "../data-folder";
import { readText, writeWhole } from "../disk";
import { RECOVERY_KEY, SecretsFile, signingKey } from "../secrets";
import { mustRun, rpeService, rpeServiceOf, unitNameRefusal, type Systemctl, type RpeService } from "../up";
import { digest, localManager, managerPath, monitorFile, monitorUnit, runningProcess, runtimeBuild, sampleRuntime, submit } from "../recovery/manager";
import { exclusive, operationRoot } from "../recovery/operation";
import { control, target } from "../recovery/runtime";
import { initializeJournal, type JournalRef } from "../recovery/enrollment-journal";
import { LocalRecovery, type Manager } from "../recovery/service";
import { effective, inspect, replaceUnit, requireFact, safePath, verifyRuntime } from "../recovery/unit";
import type { RecoveryTransportOptions } from "../recovery/transport-port";
import { changePin, installation, manifest, saved } from "./recovery-host";
import { sessionState } from "../../adapter/lumiverse/recovery-session";
import { updateSettingsOf } from "./update-settings";
import { unitFor } from "./up-service";

export type RecoveryFactory = (options: RecoveryTransportOptions) => { stop(): void };

interface Consent {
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
  fallback?: { build: string; hash: string };
  manifest: string;
  repository: string;
}

const consentFile = (data: string) => join(operationRoot(data), "allowed.json");
const deniedFile = (data: string) => join(operationRoot(data), "revoked.json");
const stagingFile = (data: string) => join(operationRoot(data), "enrolling.json");
const startedFile = (data: string) => join(operationRoot(data), "started");

async function repository(source: string) {
  const st = await lstat(dirname(dirname(source)), { bigint: true });
  requireFact(st.isDirectory());
  return st.dev + "/" + st.ino;
}

async function identity(data: string, uid: number) {
  safePath(data, uid, true);
  const st = await lstat(data, { bigint: true });
  requireFact(Number(st.uid) === uid && !(Number(st.mode) & 0o077));
  return st.dev + "/" + st.ino;
}

function units(data: string, io: CliIO, name: string) {
  requireFact(unitNameRefusal(name) === null && /^[\w.:-]+$/.test(name));
  return {
    runtime: rpeService(name, io.env, io.home),
    monitor: rpeService("monitor-" + sha256(data).slice(0, 32), io.env, io.home),
  };
}

async function settings(paths: DataPaths) {
  return updateSettingsOf(paths, { info() {}, warn() {}, error() {}, debug() {} });
}

function checkOwner(data: string, uid: number, c: Consent, io: CliIO) {
  requireFact(uid > 0 && c.uid === uid && c.data === data);
  const pair = units(data, io, c.runtime.name);
  requireFact(JSON.stringify(pair.runtime) === JSON.stringify(c.runtime) && JSON.stringify(pair.monitor) === JSON.stringify(c.monitor));
}

async function verifyLocal(paths: DataPaths, io: CliIO, config: AppConfig, c: Consent) {
  const { data, uid, runtime, monitor, source, binding } = c;
  checkOwner(resolve(paths.root), process.getuid?.() ?? 0, c, io);
  requireFact(c.bun === process.execPath && c.device === await identity(data, uid) && c.target === target(config) && binding.base === config.lumiverse.url &&
    binding.user === config.lumiverse.user && await recordedSource(data) === source);
  requireFact((await rpeServiceOf(data, io.env, io.home))?.file === runtime.file);
  const update = await settings(paths);
  requireFact(c.text === unitFor({ config, bun: c.bun, service: runtime, update, data }));
  const command = monitorUnit(data, c.bun, config, update.startTries, update.startWindowMs);
  requireFact(c.monitorText === command.text);
  for (const file of [runtime.file, monitor.file, appCopyPlaces(data).beforeStart, paths.secrets]) safePath(file, uid);
  requireFact(c.manager === await digest(managerPath, 0) && c.executable === await digest(c.bun, uid));
  const installed = await manifest(source, uid);
  requireFact(await pinned(installed.value, binding) && c.repository === await repository(source));
  delete installed.value.rpeRecovery;
  requireFact(sha256(JSON.stringify(installed.value)) === c.manifest);
  requireFact(await digest(join(dirname(source), STATEMENT_FILE), uid) === c.statement);
  const build = await runtimeBuild(data, uid);
  requireFact(c.program === await digest(monitorFile(data), uid) && c.program === await digest(source, uid));
  const places = appCopyPlaces(data);
  if (build.hash === c.statement && build.build === c.build) {
    if (existsSync(places.swapped)) {
      const marker = JSON.parse(await readFile(places.swapped, "utf8"));
      requireFact(c.fallback && marker.from === c.fallback.build && marker.to === c.build &&
        Number.isSafeInteger(marker.starts) && marker.starts >= 0 && marker.starts <= update.startTries &&
        c.fallback.hash === await digest(join(places.knownGood, STATEMENT_FILE), uid));
      safePath(join(places.knownGood, "rpe.js"), uid);
      requireFact("statement" in await verifyBuild(places.knownGood, c.fallback.hash));
    }
  } else {
    const record = JSON.parse(await readFile(places.fellBack, "utf8"));
    requireFact(!existsSync(places.swapped) && c.fallback && build.hash === c.fallback.hash &&
      build.build === c.fallback.build && record.from === c.build && record.to === build.build &&
      Number.isSafeInteger(record.at) && record.starts === update.startTries);
  }
  const ctl = localManager(uid, config.commandLine.waitMs);
  const loaded = await effective(ctl, monitor, command.text, [command.command]);
  const proc = await runningProcess(loaded, uid, command.command);
  requireFact(proc.pid === process.pid && proc.invocation === io.env.INVOCATION_ID);
  const live = await verifyRuntime(ctl, runtime, c.text, data, c.bun);
  if (live("ActiveState") === "active") await runningProcess(live, uid, [c.bun, copiedFile(data), "serve", "--data", data]);
}

export async function enroll(paths: DataPaths, config: AppConfig, io: CliIO, name: string, user: string) {
  const data = resolve(paths.root);
  const uid = process.getuid?.() ?? 0;
  const bun = process.execPath;
  const ctl = localManager(uid, config.commandLine.waitMs);
  const { runtime, monitor } = units(data, io, name);
  const device = await identity(data, uid);
  requireFact(config.lumiverse.user === user && !existsSync(consentFile(data)) && !existsSync(deniedFile(data)) && !existsSync(stagingFile(data)));
  const source = await recordedSource(data);
  requireFact(source && (await rpeServiceOf(data, io.env, io.home))?.file === runtime.file);
  const update = await settings(paths);
  const text = unitFor({ config, bun, service: runtime, update, data });
  const { text: monitorText, command } = monitorUnit(data, bun, config, update.startTries, update.startWindowMs);
  const check = async () => {
    requireFact(!existsSync(monitor.file) && !existsSync(consentFile(data)) && !existsSync(deniedFile(data)) && !existsSync(stagingFile(data)));
    requireFact(device === await identity(data, uid) && target(await loadConfig(paths, io.env)) === target(config));
    for (const file of [runtime.file, appCopyPlaces(data).beforeStart, paths.secrets, bun, source]) safePath(file, uid);
    const read = () => sampleRuntime(ctl, runtime, text, config, data, bun, uid);
    const first = await read();
    requireFact(first.ready && !first.ready.updating && first.pulse && first.state === "running");
    const end = performance.now() + config.commandLine.startMs;
    let sample = first;
    while (sample.pulse?.sequence === first.pulse.sequence && performance.now() < end) {
      await Bun.sleep(config.commandLine.askEveryMs);
      sample = await read();
    }
    requireFact(sample.ready && !sample.ready.updating && sample.state === "running" &&
      sample.pulse && sample.pulse.sequence > first.pulse.sequence && sample.pulse.boot === first.pulse.boot &&
      sample.invocation === first.invocation && performance.now() < end);
    requireFact(sessionState(config.lumiverse.database, user, user, Date.now(), config.service.sessionRows) !== "inactive");
    return sample;
  };
  const before = await check();
  await exclusive(data, "enroll", async () => {
    const current = await check();
    requireFact(before.invocation === current.invocation && before.ready?.boot === current.ready?.boot);
    const host = await installation(paths, config, io, user);
    const installed = await manifest(source, uid);
    const location = await repository(source);
    delete installed.value.rpeRecovery;
    const build = await runtimeBuild(data, uid);
    requireFact(build.build === current.build && build.hash === await digest(join(dirname(source), STATEMENT_FILE), uid));
    const folder = dirname(monitorFile(data));
    requireFact(!existsSync(folder));
    const places = appCopyPlaces(data);
    requireFact(!existsSync(places.swapped));
    let fallback: Consent["fallback"];
    if (existsSync(join(places.knownGood, STATEMENT_FILE))) {
      safePath(join(places.knownGood, "rpe.js"), uid);
      const hash = await digest(join(places.knownGood, STATEMENT_FILE), uid);
      const checked = await verifyBuild(places.knownGood, hash);
      requireFact("statement" in checked);
      fallback = { build: checked.statement.build, hash };
    }
    let undo: (() => Promise<void>) | undefined;
    let binding: RecoveryBinding | undefined;
    let amended = false;
    try {
      await copyBuild(copiedFile(data), folder);
      requireFact("statement" in await verifyBuild(folder, build.hash));
      const program = await digest(monitorFile(data), uid);
      requireFact(program === await digest(source, uid));
      const key = await control(data, config.commandLine.waitMs, "rotate");
      requireFact(isRecord(key) && typeof key.publicKey === "string" && /^[0-9a-f]{64}$/.test(key.publicKey));
      binding = { ...host, publicKey: key.publicKey };
      await signingKey(new SecretsFile(paths.secrets), binding.publicKey);
      const consent: Consent = {
        data, device, uid, bun, manager: await digest(managerPath, 0), source, target: target(config), binding,
        journal: initializeJournal(data, binding.publicKey), runtime, monitor, text, monitorText, build: build.build, statement: build.hash,
        repository: await repository(source), fallback, program, executable: await digest(bun, uid), manifest: sha256(JSON.stringify(installed.value)),
      };
      const last = await check();
      requireFact(last.ready?.boot === current.ready?.boot && last.invocation === current.invocation);
      requireFact(location === consent.repository && await recordedSource(data) === source);
      await writeWhole(stagingFile(data), JSON.stringify(consent));
      amended = true;
      await changePin(io.home, source, uid, binding, true, installed.text);
      await rm(startedFile(data), { force: true });
      await rename(stagingFile(data), consentFile(data));
      undo = await replaceUnit(ctl, monitor, monitorText, () => effective(ctl, monitor, monitorText, [command]), true, true);
      const end = performance.now() + config.commandLine.startMs;
      while (performance.now() < end) {
        const started = await readText(startedFile(data));
        if (started) {
          const loaded = await effective(ctl, monitor, monitorText, [command]);
          const proc = await runningProcess(loaded, uid, command);
          requireFact(await readText(consentFile(data)) === JSON.stringify(consent) && started === proc.invocation && loaded("ActiveState") === "active");
          return;
        }
        await Bun.sleep(config.commandLine.askEveryMs);
      }
      throw new Error("Recovery monitor failed to start.");
    } catch (error) {
      if (existsSync(consentFile(data))) await rename(consentFile(data), deniedFile(data));
      if (existsSync(stagingFile(data))) await rename(stagingFile(data), deniedFile(data));
      await undo?.();
      if (amended && binding) await changePin(io.home, source, uid, binding, false);
      await rm(folder, { recursive: true, force: true });
      if (binding) requireFact(await control(data, config.commandLine.waitMs, "erase") === true);
      await rm(deniedFile(data), { force: true });
      throw error;
    }
  });
}

// A deny must be visible while recovery owns the operation lock. Renaming
// also cancels an enrollment that has staged a pin but not published consent.
export function withdraw(paths: DataPaths, io: CliIO, user?: string) {
  const data = resolve(paths.root);
  const files = [consentFile(data), stagingFile(data), deniedFile(data)].filter(file => existsSync(file));
  if (!files.length) return null;
  const file = files[0]!;
  requireFact(files.length === 1);
  const c = JSON.parse(readFileSync(file, "utf8")) as Consent;
  checkOwner(data, process.getuid?.() ?? 0, c, io);
  requireFact(user === undefined || c.binding.user === user);
  if (file !== deniedFile(data)) {
    renameSync(file, deniedFile(data));
    const fd = openSync(operationRoot(data), "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
  return c;
}

// A crash can leave the generated fragment disabled on disk. Only unlink
// this intermediate state after checking both the stopped unit and its bytes.
export async function removeManaged(ctl: Systemctl, unit: RpeService, text: string, verify: () => Promise<unknown>) {
  const before = await inspect(ctl, unit);
  if (before("UnitFileState") !== "disabled") {
    await verify();
    await mustRun(ctl, ["stop", unit.unit]);
    requireFact(await readText(unit.file) === text);
    await mustRun(ctl, ["disable", unit.unit]);
  }
  const get = await inspect(ctl, unit);
  requireFact(get("Id") === unit.unit && get("LoadState") === "loaded" && get("FragmentPath") === unit.file &&
    get("UnitFileState") === "disabled" && get("DropInPaths") === "" && get("NeedDaemonReload") === "no" &&
    !get("ExecStop") && !get("ExecStopPost") && ["", "0"].includes(get("Job")) &&
    get("MainPID") === "0" && get("ActiveState") === "inactive" && get("SubState") === "dead");
  requireFact(await readText(unit.file) === text);
  await rm(unit.file);
  await mustRun(ctl, ["daemon-reload"]);
}

// Called with the operation lock held. Keep revoked.json until every
// independent cleanup step succeeds, even if the source is unavailable.
export async function revoke(paths: DataPaths, config: AppConfig, io: CliIO, user?: string) {
  const data = resolve(paths.root);
  const c = withdraw(paths, io, user);
  if (!c) return false;
  if (existsSync(c.monitor.file)) {
    const ctl = localManager(c.uid, config.service.managerStopMs + config.commandLine.waitMs);
    safePath(c.monitor.file, c.uid);
    const command = [c.bun, monitorFile(data), "serve", "--monitor", "--data", data];
    await removeManaged(ctl, c.monitor, c.monitorText, () => effective(ctl, c.monitor, c.monitorText, [command]));
  }
  const secrets = new SecretsFile(paths.secrets);
  if (await secrets.read(RECOVERY_KEY) !== null) {
    try {
      requireFact(await control(data, config.commandLine.waitMs, "erase") === true);
    } catch {
      const lock = await takeFolderLock(data, "deny", { waitMs: 0 });
      try {
        await secrets.write(RECOVERY_KEY, null);
      } finally {
        lock.release();
      }
    }
    requireFact(await secrets.read(RECOVERY_KEY) === null);
  }
  const folder = dirname(monitorFile(data));
  if (existsSync(folder)) {
    safePath(folder, c.uid, true);
    requireFact(c.program === await digest(monitorFile(data), c.uid) && "statement" in await verifyBuild(folder, c.statement));
    await rm(folder, { recursive: true });
  }
  await changePin(io.home, c.source, c.uid, c.binding, false);
  await rm(deniedFile(data));
  return true;
}

export async function monitorCommand(paths: DataPaths, config: AppConfig, io: CliIO, start: RecoveryFactory) {
  const lock = await takeFolderLock(join(operationRoot(resolve(paths.root)), "instance"), "monitor", { waitMs: 0 });
  try { return await runMonitor(paths, config, io, start); }
  finally { lock.release(); }
}

async function runMonitor(paths: DataPaths, config: AppConfig, io: CliIO, start: RecoveryFactory) {
  const data = resolve(paths.root);
  const raw = await readFile(consentFile(data), "utf8");
  const c = JSON.parse(raw) as Consent;
  const { uid, binding, runtime, text, bun } = c;
  await verifyLocal(paths, io, config, c);
  const signIn = await saved(paths, binding.user);
  const secrets = new SecretsFile(paths.secrets);
  const privateKey = await signingKey(secrets, binding.publicKey);
  const ctl = localManager(uid, config.commandLine.waitMs);
  const manager: Manager = {
    data, config, user: binding.user, publicKey: binding.publicKey, journal: c.journal,
    authorized() {
      try { return readFileSync(consentFile(data), "utf8") === raw && !existsSync(deniedFile(data)) && !existsSync(stagingFile(data)); }
      catch { return false; }
    },
    async allowed() {
      try {
        if (await readText(consentFile(data)) !== raw) return false;
        await verifyLocal(paths, io, await loadConfig(paths, io.env), c);
        await signingKey(secrets, binding.publicKey);
        return JSON.stringify(await saved(paths, binding.user)) === JSON.stringify(signIn);
      } catch {
        return false;
      }
    },
    async activeSession(user) {
      return sessionState(config.lumiverse.database, binding.user, user, Date.now(), config.service.sessionRows);
    },
    sample: hold => sampleRuntime(ctl, runtime, text, config, data, bun, uid, hold),
    async release(id) { await control(data, config.commandLine.waitMs, "release", id); },
    execute: command => submit(localManager(uid, config.service.managerStopMs + config.commandLine.startMs), runtime, command),
    async fallback(from, to) {
      const file = await readText(appCopyPlaces(data).fellBack);
      if (!file) return false;
      const record = JSON.parse(file);
      return record.from === from && record.to === to && from === c.build && to === c.fallback?.build;
    },
  };
  const service = new LocalRecovery(manager, await settings(paths));
  let handle: ReturnType<RecoveryFactory> | undefined;
  const stop = new AbortController();
  void io.stopped().then(() => stop.abort());
  try {
    requireFact(await service.allowed());
    handle = start({ binding, signIn, privateKey, service });
    await writeWhole(startedFile(data), String(io.env.INVOCATION_ID));
    let backoff = config.service.heartbeatMs;
    while (!stop.signal.aborted) {
      if (!await service.allowed()) return 1;
      try {
        await service.observe();
        backoff = config.service.heartbeatMs;
      } catch {
        backoff = Math.min(config.service.lossMs, backoff * 2);
      }
      if (stop.signal.aborted) break;
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, Math.max(backoff, config.service.heartbeatMs));
        function done() {
          clearTimeout(timer);
          stop.signal.removeEventListener("abort", done);
          resolve();
        }
        stop.signal.addEventListener("abort", done, { once: true });
      });
    }
    return 0;
  } finally {
    try { handle?.stop(); } finally { await service.close(); }
  }
}
