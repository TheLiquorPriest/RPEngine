// §4.6, §16 and 5.resiliency. Local consent binds exactly one account to
// one verified runtime. The monitor never opens the runtime or writes secrets.
import { deniedFile, eraseId, lease, stagingFile } from "../recovery/lease";
import { constants, unlinkSync, closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { lstat, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isRecord } from "../../shared/json";
import { type RecoveryBinding } from "../../shared/recovery";
import { appCopyPlaces, copiedFile, copyBuild, recordedSource } from "../app-copy";
import { sha256, STATEMENT_FILE, verifyBuild } from "../build-statement";
import type { CliIO } from "../cli";
import { loadConfig, loadManagedConfig, type AppConfig, type DataPaths } from "../config";
import { takeFolderLock } from "../data-folder";
import { readText, writeWhole } from "../disk";
import { RECOVERY_KEY, SecretsFile, signingKey } from "../secrets";
import { rpeService, rpeServiceOf, unitNameRefusal, type Systemctl, type RpeService } from "../up";
import { arm, digest, localManager, managerPath, monitorFile, monitorUnit, runningProcess, runtimeBuild, sampleRuntime, submit } from "../recovery/manager";
import { activeOwner, exclusive, operationRoot } from "../recovery/operation";
import { control, target } from "../recovery/runtime";
import { initializeJournal, Journal } from "../recovery/enrollment-journal";
import { approvedRuntime, consentFile, initializeInstallation, manifestShape, recoverySnapshot, refreshPin, renewUpdatedPin, repository, verifyPin, type Approval, type Consent } from "../recovery/enrollment";
import type { Sample } from "../recovery/health";
import { LocalRecovery, type Manager } from "../recovery/service";
import { effective, field, fragment, removeManaged, replaceUnit, requireFact, safePath, verifyRuntime } from "../recovery/unit";
import type { RecoveryTransportOptions } from "../recovery/transport-port";
import { changePin, installation, manifest, saved } from "./recovery-host";
import { readConfig, diskTexts } from "../config-read";
import { sharedLevels } from "../../tree";
import { recoveryTiming } from "../../adapter/lumiverse/recovery-install";
import { sessionState } from "../../adapter/lumiverse/recovery-session";
import { updateSettingsOf } from "./update-settings";
import { unitFor } from "./up-service";

export type RecoveryFactory = (options: RecoveryTransportOptions) => { stop(): void };

const startedFile = (data: string) => join(operationRoot(data), "started");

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

function enrolledCommand(config: AppConfig, c: Consent) {
  // The independent unit keeps its enrolled limits through a runtime
  // refresh. Its actual command and hardening must still match exactly.
  const enrolled = { ...config, service: { ...config.service,
    monitorMemory: field(c.monitorText, "MemoryMax"),
    managerStopMs: Number(field(c.monitorText, "TimeoutStopSec")) * 1000,
    restartWait: Number(field(c.monitorText, "RestartSec")),
  } };
  const command = monitorUnit(c.data, c.bun, enrolled, Number(field(c.monitorText, "StartLimitBurst")),
    Number(field(c.monitorText, "StartLimitIntervalSec")) * 1000);
  requireFact(c.monitorText === command.text);
  return command;
}

async function verifyExecutables(c: Consent) {
  requireFact(c.manager === await digest(managerPath, 0) && c.executable === await digest(c.bun, c.uid));
  requireFact(c.program === await digest(monitorFile(c.data), c.uid));
}

async function verifyMonitor(paths: DataPaths, io: CliIO, config: AppConfig, c: Consent) {
  const { data, uid, monitor } = c;
  checkOwner(resolve(paths.root), process.getuid?.() ?? 0, c, io);
  requireFact(c.bun === process.execPath && c.device === await identity(data, uid));
  const command = enrolledCommand(config, c);
  safePath(monitor.file, uid);
  await verifyExecutables(c);
  const ctl = localManager(uid, config.commandLine.waitMs);
  const loaded = await effective(ctl, monitor, command.text, [command.command]);
  const proc = await runningProcess(loaded, uid, command.command);
  requireFact(proc.pid === process.pid && proc.invocation === io.env.INVOCATION_ID && loaded("ActiveState") === "active" && loaded("SubState") === "running");
  return ctl;
}

// An enrolled monitor runs the program copied at consent, even after Update.
// Reconcile only the public pin and source record. The monitor still verifies
// its own manager, process, login and registration before signing any reply.
export async function reconcileUpdate(paths: DataPaths, config: AppConfig, io: CliIO, service: RpeService,
  approval: Approval, build: string, hash: string, signal: AbortSignal) {
  const data = resolve(paths.root);
  const permission = fragment(consentFile(data));
  if (!permission) return;
  const c = JSON.parse(permission.text) as Consent;
  const { uid, binding } = c;
  checkOwner(data, process.getuid?.() ?? 0, c, io);
  requireFact(c.journal.generation === approval.generation && c.binding.base === config.lumiverse.url &&
    binding.user === config.lumiverse.user && c.target === target(config) && c.bun === process.execPath &&
    c.device === await identity(data, uid) && permission.text === JSON.stringify(c));
  const monitor = monitorFile(data);
  const statement = join(dirname(monitor), STATEMENT_FILE);
  const stamp = (path: string) => {
    safePath(path, uid);
    const s = lstatSync(path, { bigint: true });
    return [s.dev, s.ino, s.ctimeNs, s.size].join("/");
  };
  const files = [paths.secrets, c.bun, monitor, statement, c.monitor.file, service.file, appCopyPlaces(data).source, c.source,
    join(dirname(c.source), STATEMENT_FILE)];
  const stamps = files.map(stamp);
  const valid = () => !signal.aborted && !existsSync(deniedFile(data)) && !existsSync(stagingFile(data)) &&
    fragment(consentFile(data))?.stamp === permission.stamp && files.every((file, i) => stamp(file) === stamps[i]);
  requireFact(valid() && fragment(c.monitor.file)?.text === enrolledCommand(config, c).text &&
    c.statement === await digest(statement, uid));
  await verifyExecutables(c);
  const snapshot = await recoverySnapshot(data, service, fragment(service.file)?.text, { build, hash }, c.target);
  requireFact(snapshot?.generation === approval.generation && !snapshot.failed &&
    JSON.stringify(snapshot.previous) === JSON.stringify(approval.current));
  await signingKey(new SecretsFile(paths.secrets), binding.publicKey);
  const journal = new Journal(data, binding.publicKey, c.journal, config.service.receipts);
  try {
    await renewUpdatedPin(c, io.home, approval, hash, valid, async value => {
      requireFact(valid());
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(config.commandLine.waitMs)]);
      const host = await installation(paths, config, io, binding.user, value, deadline);
      await verifyExecutables(c);
      requireFact(host.installation === binding.installation && host.scope === binding.scope &&
        sessionState(config.lumiverse.database, binding.user, binding.user, Date.now(), config.service.sessionRows) !== "inactive" && valid());
      journal.check();
    });
  } finally { journal.close(); }
}

async function verifyLocal(paths: DataPaths, io: CliIO, config: AppConfig, c: Consent, expected?: Sample) {
  const { data, uid, runtime, source, binding } = c;
  const ctl = await verifyMonitor(paths, io, config, c);
  requireFact(c.target === target(config) && binding.base === config.lumiverse.url &&
    binding.user === config.lumiverse.user && await recordedSource(data) === source);
  requireFact((await rpeServiceOf(data, io.env, io.home))?.file === runtime.file);
  const copy = await approvedRuntime(c);
  requireFact(Number(field(copy.text, "TimeoutStopSec")) * 1000 > config.service.stopWaitMs);
  for (const file of [runtime.file, appCopyPlaces(data).beforeStart, paths.secrets]) safePath(file, uid);
  const live = await verifyRuntime(ctl, runtime, copy.text, data, c.bun);
  if (expected) requireFact(expected.target === c.target && expected.build === copy.build && expected.statement === copy.hash &&
    expected.unit === sha256(JSON.stringify([runtime, copy.text])) && live("ActiveState") === "active" &&
    live("SubState") === "running" && ["", "0"].includes(live("Job")));
  if (live("ActiveState") === "active") {
    const proc = await runningProcess(live, uid, [c.bun, copiedFile(data), "serve", "--data", data]);
    if (expected) requireFact(proc.pid === expected.pid && proc.invocation === expected.invocation);
  }
}

export async function enroll(paths: DataPaths, config: AppConfig, io: CliIO, name: string, user: string) {
  await loadManagedConfig(paths, io.env, config);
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
    requireFact(device === await identity(data, uid) && target(await loadManagedConfig(paths, io.env, config)) === target(config));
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
    const installed = await manifest(source, uid);
    const host = await installation(paths, config, io, user, installed.value);
    const location = await repository(source);
    delete installed.value.rpeRecovery;
    const build = await runtimeBuild(data, uid);
    requireFact(build.build === current.build && build.hash === await digest(join(dirname(source), STATEMENT_FILE), uid));
    const folder = dirname(monitorFile(data));
    requireFact(!existsSync(folder));
    const places = appCopyPlaces(data);
    requireFact(!existsSync(places.swapped));
    let undo: (() => Promise<void>) | undefined;
    let binding: RecoveryBinding | undefined;
    let staged: Consent | undefined;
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
        repository: await repository(source), program, executable: await digest(bun, uid), manifest: manifestShape(installed.value),
      };
      const last = await check();
      requireFact(last.ready?.boot === current.ready?.boot && last.invocation === current.invocation);
      requireFact(location === consent.repository && await recordedSource(data) === source);
      await initializeInstallation(consent);
      staged = consent;
      await writeWhole(stagingFile(data), JSON.stringify(consent));
      amended = true;
      await changePin(io.home, source, uid, binding, true, installed.text);
      const actual = await installation(paths, config, io, user, (await manifest(source, uid)).value);
      requireFact(actual.installation === host.installation && actual.scope === host.scope);
      await rm(startedFile(data), { force: true });
      consentChange(data, () => {
        requireFact(!existsSync(deniedFile(data)) && !existsSync(consentFile(data)) &&
          readFileSync(stagingFile(data), "utf8") === JSON.stringify(consent));
        renameSync(stagingFile(data), consentFile(data));
      });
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
      if (staged) consentChange(data, () => select(data, io, user, staged));
      await undo?.();
      if (amended && binding) await changePin(io.home, source, uid, binding, false);
      await rm(folder, { recursive: true, force: true });
      if (binding) requireFact(await control(data, config.commandLine.waitMs, "erase", eraseId(data, binding.publicKey)) === true);
      if (staged && existsSync(deniedFile(data))) retire(data, staged);
      throw error;
    }
  });
}

// Serialize the synchronous read-and-rename with retiring a revoked record.
// The operation lock cannot serve this purpose while confirmation owns it.
// Never hold this short lock over I/O to a runtime, host or manager.
function consentChange<T>(data: string, change: () => T) {
  const file = join(operationRoot(data), "withdrawal.lock");
  if (existsSync(file)) safePath(file, process.getuid?.() ?? 0);
  let fd: number;
  try {
    fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      try {
        const pid = Number(readFileSync(file, "utf8").trim());
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
          process.kill(pid, 0);
          throw error;
        }
      } catch (probe) {
        if (probe === error) throw error;
      }
      rmSync(file, { force: true });
      fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600);
    } else {
      throw error;
    }
  }
  try {
    writeFileSync(fd, `${process.pid}\n`);
    return change();
  } finally {
    closeSync(fd);
    rmSync(file, { force: true });
  }
}

// A deny must be visible while recovery owns the operation lock. Renaming
// also cancels an enrollment that has staged a pin but not published consent.
export function withdraw(paths: DataPaths, io: CliIO, user?: string) {
  const data = resolve(paths.root);
  if (![consentFile(data), stagingFile(data), deniedFile(data)].some(file => existsSync(file))) return null;
  return consentChange(data, () => select(data, io, user));
}

function select(data: string, io: CliIO, user?: string, expected?: Consent) {
  const files = [consentFile(data), stagingFile(data), deniedFile(data)].filter(file => existsSync(file));
  if (!files.length) return null;
  const file = files[0]!;
  requireFact(files.length === 1);
  safePath(file, process.getuid?.() ?? 0);
  const c = JSON.parse(readFileSync(file, "utf8")) as Consent;
  checkOwner(data, process.getuid?.() ?? 0, c, io);
  requireFact(user === undefined || c.binding.user === user);
  if (expected) requireFact(JSON.stringify(c) === JSON.stringify(expected));
  if (file !== deniedFile(data)) {
    renameSync(file, deniedFile(data));
    const fd = openSync(operationRoot(data), "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
  return c;
}

export function stillWithdrawn(data: string, selected: Consent | null) {
  requireFact(!existsSync(consentFile(data)) && !existsSync(stagingFile(data)));
  if (selected === null) return requireFact(!existsSync(deniedFile(data)));
  safePath(deniedFile(data), selected.uid);
  requireFact(readFileSync(deniedFile(data), "utf8") === JSON.stringify(selected));
}

function retire(data: string, selected: Consent) {
  consentChange(data, () => {
    stillWithdrawn(data, selected);
    unlinkSync(deniedFile(data));
  });
}

export { removeManaged };

// Called with the operation lock held. Keep revoked.json until every
// independent cleanup step succeeds, even if the source is unavailable.
export async function revoke(paths: DataPaths, config: AppConfig, io: CliIO, c: Consent) {
  const data = resolve(paths.root);
  checkOwner(data, process.getuid?.() ?? 0, c, io);
  const owner = lease(data);
  const check = () => {
    requireFact(lease(data) === owner);
    stillWithdrawn(data, c);
    return true;
  };
  const operation = await activeOwner(data);
  requireFact(operation && ["deny", "remove"].includes(operation.what) && operation.pid === process.pid);
  const secrets = new SecretsFile(paths.secrets);
  const current = await secrets.read(RECOVERY_KEY);
  requireFact(current === null || isRecord(current) && current.publicKey === c.binding.publicKey);
  check();
  if (existsSync(c.monitor.file)) {
    const ctl = localManager(c.uid, config.service.managerStopMs + config.commandLine.waitMs);
    safePath(c.monitor.file, c.uid);
    const command = [c.bun, monitorFile(data), "serve", "--monitor", "--data", data];
    await removeManaged(args => {
      check();
      return ctl(args);
    }, c.monitor, c.monitorText, enabled => effective(ctl, c.monitor, c.monitorText, [command], enabled));
  }
  if (current !== null) {
    try {
      check();
      requireFact(await control(data, config.commandLine.waitMs, "erase", eraseId(data, c.binding.publicKey)) === true);
    } catch {
      const lock = await takeFolderLock(data, "deny", { waitMs: 0 });
      try {
        const held = await secrets.read(RECOVERY_KEY);
        requireFact(isRecord(held) && held.publicKey === c.binding.publicKey);
        check();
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
    check();
    await rm(folder, { recursive: true });
  }
  check();
  await changePin(io.home, c.source, c.uid, c.binding, false, undefined, check);
  check();
  retire(data, c);
  return true;
}

export async function monitorCommand(paths: DataPaths, config: AppConfig, io: CliIO, start: RecoveryFactory) {
  await loadManagedConfig(paths, io.env, config);
  const data = resolve(paths.root);
  const permission = fragment(consentFile(data));
  const record = permission ?? fragment(deniedFile(data));
  if (!record) throw new Error("This monitor has no recovery enrollment.");
  const c = JSON.parse(record.text) as Consent;
  // A manually invoked or stale command must never take the lifetime lock.
  await verifyMonitor(paths, io, config, c);
  const stopped = io.stopped();
  if (permission) {
    const lock = await takeFolderLock(join(operationRoot(data), "instance"), "monitor", { waitMs: 0 });
    try { await runMonitor(paths, config, io, start, permission.text, c, stopped); }
    finally { lock.release(); }
  }
  if (existsSync(deniedFile(data))) await awaitMonitorRemoval(data, c, stopped, config.service.heartbeatMs);
  return 0;
}

// Withdrawal renames permission before it can acquire the operation lock and
// stop the unit. Exiting first makes Restart=always relaunch a revoked monitor.
// Wait with no transport, journal or lock, including after a manager restart.
export async function awaitMonitorRemoval(data: string, c: Consent, stopped: Promise<void>, heartbeatMs: number) {
  stillWithdrawn(data, c);
  const retired = Promise.withResolvers<void>();
  const timer = setInterval(() => {
    if (!existsSync(deniedFile(data)) || existsSync(consentFile(data))) retired.resolve();
  }, heartbeatMs);
  try { await Promise.race([stopped, retired.promise]); }
  finally { clearInterval(timer); }
}

async function runMonitor(paths: DataPaths, config: AppConfig, io: CliIO, start: RecoveryFactory, raw: string, c: Consent, stopped: Promise<void>) {
  const data = resolve(paths.root);
  const { uid, binding, runtime, bun } = c;
  checkOwner(data, process.getuid?.() ?? 0, c, io);
  const secrets = new SecretsFile(paths.secrets);
  const stop = new AbortController();
  void stopped.then(() => stop.abort());
  const permission = () => {
    try { return !stop.signal.aborted && readFileSync(consentFile(data), "utf8") === raw && !existsSync(deniedFile(data)); }
    catch { return false; }
  };
  const stamp = () => {
    const st = statSync(paths.secrets, { bigint: true });
    return [st.dev, st.ino, st.ctimeNs].join("/");
  };
  let snapshot: string | undefined;
  const authorized = () => {
    try { return permission() && snapshot === stamp(); }
    catch { return false; }
  };
  const local = async () => verifyLocal(paths, io, await loadConfig(paths, io.env), c);
  const linked = async () => {
    if (!authorized()) return false;
    await local();
    await signingKey(secrets, binding.publicKey);
    return authorized();
  };
  const ctl = localManager(uid, config.commandLine.waitMs);
  const manager: Manager = {
    data, config, user: binding.user, publicKey: binding.publicKey, journal: c.journal,
    authorized: () => sessionState(config.lumiverse.database, binding.user, binding.user,
      Date.now(), config.service.sessionRows) !== "inactive" && authorized(),
    async allowed() {
      try {
        if (!await linked()) return false;
        await verifyPin(c);
        return authorized();
      } catch { return false; }
    },
    async returning(expected) {
      await verifyLocal(paths, io, await loadConfig(paths, io.env), c, expected);
      return true;
    },
    async activeSession(user) {
      return sessionState(config.lumiverse.database, binding.user, user, Date.now(), config.service.sessionRows);
    },
    async sample(hold) {
      const copy = await approvedRuntime(c);
      const sample = await sampleRuntime(ctl, runtime, copy.text, config, data, bun, uid, hold);
      requireFact(sample.statement === copy.hash && sample.target === c.target);
      if (sample.state === "stopped") {
        const loaded = await verifyRuntime(ctl, runtime, copy.text, data, bun);
        requireFact(loaded("ActiveState") === "inactive" && loaded("SubState") === "dead" && loaded("MainPID") === "0" &&
          ["", "0"].includes(loaded("Job")) && loaded("Result") !== "start-limit-hit" &&
          sample.generation === loaded("InactiveEnterTimestampMonotonic"));
      }
      if (sample.state === "running") {
        // The owner socket can take the entire probe deadline. Read back
        // the actual manager and process after it, including on timeout.
        const loaded = await verifyRuntime(ctl, runtime, copy.text, data, bun);
        const proc = await runningProcess(loaded, uid, [bun, copiedFile(data), "serve", "--data", data]);
        requireFact(loaded("ActiveState") === "active" && loaded("SubState") === "running" &&
          ["", "0"].includes(loaded("Job")) && sample.pid === proc.pid && sample.invocation === proc.invocation);
      }
      return sample;
    },
    async release(id) { await control(data, config.commandLine.waitMs, "release", id); },
    async arm(action, sample) {
      // Refuse an impossible next boot without disconnecting receipt queries.
      await loadManagedConfig(paths, io.env);
      return arm(ctl, runtime, action, sample);
    },
    execute: (_command, admission) => submit(ctl, runtime, config, data, admission),
    async fallback(from, to) {
      const copy = await approvedRuntime(c);
      return from === copy.failed && to === copy.build;
    },
  };
  const service = new LocalRecovery(manager, await settings(paths));
  let handle: ReturnType<RecoveryFactory> | undefined;
  let registered = false;
  let started = false;
  const disconnect = () => {
    snapshot = undefined;
    handle?.stop();
    handle = undefined;
    registered = false;
  };
  try {
    let backoff = config.service.heartbeatMs;
    while (!stop.signal.aborted) {
      if (!permission()) return 0;
      try {
        if (handle && !authorized()) disconnect();
        await local();
        if (registered && !await service.allowed()) disconnect();
        if (!handle) {
          snapshot = stamp();
          const signIn = await saved(paths, binding.user);
          const privateKey = await signingKey(secrets, binding.publicKey);
          const timing = recoveryTiming(readConfig(await diskTexts(sharedLevels(paths.files)), null));
          requireFact(authorized());
          handle = start({
            binding, signIn, privateKey, service, linked, timing,
            requestsPerSecond: config.service.recoveryRequestsPerSecond,
            registered(ready) { registered = ready; },
            async refresh(hash, live, current, instance) {
              await exclusive(data, "pin", async () => {
                requireFact(current() && await linked());
                await refreshPin(c, io.home, hash, live, () => current() && authorized(), instance);
              });
            },
          });
          if (!started) {
            await writeWhole(startedFile(data), String(io.env.INVOCATION_ID));
            started = true;
          }
        }
        await service.observe();
        backoff = config.service.heartbeatMs;
      } catch {
        // A temporary update, lost login or unavailable manager is not a
        // process crash. Remain disarmed until the original binding verifies.
        disconnect();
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
    try { disconnect(); } finally { await service.close(); }
  }
}
