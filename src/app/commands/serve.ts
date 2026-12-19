// `rpe serve`: RPE in the foreground.

import { isRecord } from "../../shared/json";
import { acquire, expectReturn, finishReturn, pendingOperation } from "../recovery/operation";
import { driver, planSwap, type PlannedSwap } from "../recovery/unit-install";
import { transition } from "../recovery/unit-transition";
import { reconcileUpdate } from "./recovery";
import { localManager } from "../recovery/manager";
import type { Pulse } from "../recovery/runtime";
import { verifyBuild } from "../build-statement";
import { managedSwap, requireFact, verifyRuntime, fragment } from "../recovery/unit";
import { unitFor } from "./up-service";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { type App, lineLog, openApp } from "../app";
import { appCopyPlaces, copyUpdate, isInstalledCopy, recordedSource } from "../app-copy";
import { currentKeys, NO_OWNER } from "../auth";
import type { CliIO, CliOptions } from "../cli";
import { type AppConfig, CHECK_ENV, type DataPaths, loadConfig, loadManagedConfig } from "../config";
import { rpeServiceOf, type Systemctl } from "../up";
import { type AppFile, startCheck, versionOf } from "../update";
import { beginRun, endRun, type EndingAsk, readRun, startedLine } from "../run-record";
import { runLine } from "./run-line";
import { updateSettingsOf } from "./update-settings";
import { takeLock } from "./writer";

/** Whether this process is the one RPE's service runs (its unit's main process), which the account's manager starts again when it exits. */
async function runByService(paths: DataPaths, io: CliIO, ctl: Systemctl): Promise<boolean> {
  if (!io.env.INVOCATION_ID) return false;
  const service = await rpeServiceOf(paths.root, io.env, io.home);
  if (service === null) return false;
  const ran = await ctl(["show", "--property=MainPID", "--value", service.unit]);
  return ran.code === 0 && Number(ran.out.trim()) === process.pid;
}

/**
 * RPE in the foreground. It holds the data folder's lock for as long as it runs: it is the one writer,
 * and a command that changes something asks it, on its socket. A command that holds the lock when it
 * starts (one that is writing with RPE stopped) is waited for, and the wait is said. Before the install names its user nothing is
 * written, not even the lock, which would make the data folder (R-179).
 */
export async function serveCommand(paths: DataPaths, config: AppConfig, io: CliIO, options: CliOptions): Promise<number> {
  if (config.lumiverse.user === null || config.lumiverse.user === "") throw new Error(NO_OWNER);
  // Refuse the installed entry before even creating a writer lock. Check
  // again after waiting for the writer and verifying the manager.
  if (io.env.INVOCATION_ID && options.appFile && isInstalledCopy(options.appFile, paths.root))
    await loadManagedConfig(paths, io.env, config);
  const stop = new AbortController();
  const stopped = Promise.withResolvers<void>();
  let deadline = Infinity;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const begin = () => {
    if (finished || stop.signal.aborted) return;
    deadline = performance.now() + config.service.stopWaitMs;
    // Only the foreground CLI owns this process. Keep the failsafe armed
    // through endRun, any swap and any remaining handles that prevent exit.
    if (io.env === process.env && options.appFile === Bun.main) {
      timer = setTimeout(() => process.exit(finished ? (process.exitCode ?? 0) : 1), config.service.stopWaitMs);
      timer.unref();
    }
    stop.abort();
    stopped.resolve();
  };
  void io.stopped().then(begin);
  const left = () => Math.max(0, Math.ceil(deadline - performance.now()));
  const lock = await takeLock({ paths, config, io, version: options.version, what: "rpe serve" });
  try {
    if (stop.signal.aborted) return 0;
    return await serving(paths, config, io, options, { signal: stop.signal, stopped: stopped.promise, begin, left });
  } finally {
    lock.release();
    finished = true;
  }
}

interface Lifetime {
  signal: AbortSignal;
  stopped: Promise<void>;
  begin(): void;
  left(): number;
}

async function serving(paths: DataPaths, config: AppConfig, io: CliIO, options: CliOptions, life: Lifetime): Promise<number> {
  const log = lineLog(io.err, io.now);
  const within = () => requireFact(life.left() > 0);
  const manager: Systemctl = args => {
    within();
    return localManager(process.getuid?.() ?? -1, Math.min(config.commandLine.waitMs, life.left()))(args);
  };
  const service = async () => !life.signal.aborted && await runByService(paths, io, manager) && !life.signal.aborted;
  let returning = true;
  let prior: Pulse | undefined;
  let planned: PlannedSwap | undefined;
  let runningHash: string | null = null;
  const after: { run: (() => Promise<void>) | null; renew?: () => Promise<void> } = { run: null };
  /** How this run ends: a stop, unless it restarts (and says why) or fails. */
  const ending: { is: EndingAsk } = { is: { why: "stop" } };
  const startsOn = (path: string, waitMs: number): Promise<string | null> => startCheck(process.execPath, path, paths.root, waitMs, life.signal);
  // Run as RPE's own installed copy, it takes a new build from the one file the install recorded, on the extension's word alone.
  const source = options.appFile !== undefined && isInstalledCopy(options.appFile, paths.root) ? await recordedSource(paths.root) : null;
  const copy = source === null ? undefined : copyUpdate(paths.root, source, startsOn);
  const appFile: AppFile | null =
    options.appFile === undefined
      ? null
      : {
          path: options.appFile,
          buildOf: (path, waitMs) => versionOf(process.execPath, path, waitMs, life.signal),
          startsOn,
          settings: () => updateSettingsOf(paths, log),
          returning: () => returning,
          service,
          unit: async () => ((await service()) ? ((await rpeServiceOf(paths.root, io.env, io.home))?.unit ?? null) : null),
          restart: (then, why) => {
            requireFact(!returning && !life.signal.aborted && app.runtime);
            prior = app.runtime.identity();
            after.run = then ?? null;
            ending.is = why ?? { why: "restart" };
            life.begin();
          },
          sleep: (ms) => new Promise(resolve => {
            const done = () => {
              clearTimeout(timer);
              life.signal.removeEventListener("abort", done);
              resolve();
            };
            const timer = setTimeout(done, ms);
            life.signal.addEventListener("abort", done, { once: true });
          }),
          ...(copy && {
            async prepareSwap(facts) {
              const service = await rpeServiceOf(paths.root, io.env, io.home);
              requireFact(service && app.runtime && !life.signal.aborted);
              const current = await loadConfig(paths, io.env);
              const update = await updateSettingsOf(paths, log);
              const text = unitFor({ config: current, bun: process.execPath, service, update, data: paths.root });
              planned = await planSwap(manager, service, text, paths.root, process.execPath, facts,
                app.runtime.identity(), config.service.stopWaitMs);
              requireFact(planned.installed === runningHash);
              life.signal.throwIfAborted();
            },
            copy: {
              ...copy,
              async swapIn(from, to, keep, hash) {
                const service = await rpeServiceOf(paths.root, io.env, io.home);
                if (!service) throw new Error("No managed runtime.");
                const config = await loadConfig(paths, io.env);
                const update = await updateSettingsOf(paths, log);
                const text = unitFor({ config, bun: process.execPath, service, update, data: paths.root });
                within();
                requireFact(planned && prior?.boot === planned.pulse.boot);
                await managedSwap(manager, service, text, paths.root, process.execPath, async () => {
                  const next = await verifyBuild(appCopyPlaces(paths.root).next, hash);
                  requireFact("statement" in next && next.statement.build === to);
                  within();
                  await copy.swapIn(from, to, keep, hash);
                }, { from, to, hash, keep }, undefined, undefined, planned, within);
              },
            },
          }),
        };
  // How the run before this one ended, and what this run is: the log's first line says why RPE started, and this run's record is written for the next start to read.
  // The data folder is new in this start only where its database is not there yet: opening it is what makes it.
  const fresh = !existsSync(paths.database);
  const previous = await readRun(paths.root);
  const managed = await service();
  if (managed) await loadManagedConfig(paths, io.env, config);
  await beginRun(paths.root, options.version, io.now());
  const started = startedLine(previous, options.version, managed, fresh);
  const failed = (error: unknown): EndingAsk => ({ why: "failed", error: isRecord(error) && typeof error.message === "string" ? error.message : String(error) });
  let app: App;
  try {
    app = await openApp({ paths, config, version: options.version, areas: options.areas ?? [], now: io.now, log, appFile, started, signal: life.signal, check: io.env[CHECK_ENV] === "1" });
  } catch (error) {
    await endRun(paths.root, failed(error), io.now());
    throw error;
  }
  try {
    if (life.signal.aborted) return 0;
    if (!managed && (pendingOperation(paths.root) || copy && io.env.INVOCATION_ID)) throw new Error("Cannot verify the managed startup.");
    const running = await Promise.race([app.start(), life.stopped]);
    if (!running || life.signal.aborted) return 0;
    if (managed) {
      requireFact(app.runtime);
      await loadManagedConfig(paths, io.env, config);
      const pulse = await app.runtime.returned(life.signal);
      const hash = await copy?.installed() ?? null;
      runningHash = hash;
      if (copy) {
        requireFact(hash);
        const current = await verifyBuild(appCopyPlaces(paths.root).current, hash);
        requireFact("statement" in current && current.statement.build === pulse.build);
      }
      requireFact(await service());
      await finishReturn(paths.root, pulse, hash, async handoff => {
        life.signal.throwIfAborted();
        const unit = await rpeServiceOf(paths.root, io.env, io.home);
        const d = driver(manager);
        requireFact(unit);
        const file = fragment(unit.file);
        requireFact(file);
        const loaded = await verifyRuntime(manager, unit, file.text, paths.root, process.execPath);
        const proc = await d.process(loaded, process.getuid?.() ?? -1, [process.execPath, options.appFile!, "serve", "--data", paths.root]);
        requireFact(copy && hash && proc.pid === pulse.pid && proc.invocation === pulse.invocation && loaded("ActiveState") === "active");
        const update = handoff && transition(paths.root);
        await app.builds.cameUp({ d, service: unit, config, pulse, hash, handoff, signal: life.signal });
        life.signal.throwIfAborted();
        if (update?.kind === "update" && update.approval && update.phase !== "returning" &&
            update.candidate.hash === hash && update.original?.hash !== hash) {
          const approval = update.approval;
          after.renew = () => reconcileUpdate(paths, config, io, unit, approval, pulse.build, hash, life.signal);
        }
      });
      // The old monitor's challenge can race the return reservation. Release
      // it first and never wait for Lumiverse on the runtime readiness path.
      void after.renew?.().catch((error) => {
        if (!life.signal.aborted) log.warn("RPE could not verify the recovery pairing after Update.", { error: error instanceof Error ? error.message : String(error) });
      });
    } else if (!pendingOperation(paths.root)) {
      await app.builds.cameUp();
      await rm(appCopyPlaces(paths.root).swapped, { force: true });
    }
    returning = false;
    if (life.signal.aborted) return 0;
    app.builds.returned();
    const stop = life.stopped;
    io.out(`RPE ${options.version} listens on ${running.url} (data folder: ${paths.root}).`);
    if (!(await currentKeys(app.db, app.auth.owner)).some((k) => k.kind === "provider")) io.out(`There is no provider key yet: make one with ${runLine(io, paths, "key", "provider")}`);
    // The listing of the files waits on the disk, a step per stretch of a pass that runs (src/store/prepare.ts): a stop does not wait for it,
    // and one that fails after the stop came is let go.
    const counted = app.hooks.listFiles().then(async (files) => life.signal.aborted ? 0 : (await app.switches.list(files)).filter((s) => s.state === "waiting").length);
    counted.catch(() => undefined);
    const waiting = await Promise.race([counted, stop.then(() => 0)]);
    if (waiting > 0) io.out(`${waiting} waiting to be switched on: \`${runLine(io, paths, "status")}\` lists them.`);
    // The file as it is once RPE listens: a build put there while it started is noticed now.
    if (!life.signal.aborted) {
      await Promise.race([app.builds.resumeArrival().catch(() => log.warn("RPE could not resume the pending update.")), stop]);
      await Promise.race([app.builds.check(), stop]);
    }
    await stop;
  } catch (error) {
    if (life.signal.aborted && error === life.signal.reason) return 0;
    ending.is = failed(error);
    throw error;
  } finally {
    life.begin();
    // A signal is always a stop. Only the reservation taken by this exact
    // local request can authorize an update, never a competing holder.
    const local = app.builds.takeReservation();
    const outside = !local && await app.runtime?.outsideStop().catch(() => false);
    const shutdown = local ?? (outside ? undefined : await acquire(paths.root, "shutdown").catch(() => undefined));
    try {
      await app.close({ stopTimeoutMs: life.left() });
      if (!app.settled || !life.left()) throw new Error("RPE did not settle before shutdown.");
      if (ending.is.why === "restart" || ending.is.why === "update") {
        requireFact(local && prior && managed);
        const previous = await copy?.installed() ?? null;
        requireFact(previous === runningHash);
        within();
        await expectReturn(paths.root, prior, ending.is.why === "update" ? ending.is.to : options.version, after.run ? app.builds.stagedHash : previous, previous);
        if (after.run) {
          within();
          await after.run();
        }
      }
      within();
      await endRun(paths.root, ending.is, io.now());
      within();
    } finally {
      shutdown?.release();
    }
  }
  return 0;
}
