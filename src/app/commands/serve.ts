// `rpe serve`: RPE in the foreground.

import { acquire } from "../recovery/operation";
import { verifyBuild } from "../build-statement";
import { managedSwap, requireFact } from "../recovery/unit";
import { unitFor } from "./up-service";
import { loadConfig } from "../config";
import { existsSync } from "node:fs";
import { type App, lineLog, openApp } from "../app";
import { appCopyPlaces, copyUpdate, isInstalledCopy, recordedSource } from "../app-copy";
import { currentKeys, NO_OWNER } from "../auth";
import type { CliIO, CliOptions } from "../cli";
import { type AppConfig, CHECK_ENV, type DataPaths } from "../config";
import { accountSystemctl, rpeServiceOf } from "../up";
import { type AppFile, startCheck, versionOf } from "../update";
import { beginRun, endRun, type EndingAsk, readRun, startedLine } from "../run-record";
import { runLine } from "./run-line";
import { updateSettingsOf } from "./update-settings";
import { takeLock } from "./writer";

/** Whether this process is the one RPE's service runs (its unit's main process), which the account's manager starts again when it exits. */
async function runByService(paths: DataPaths, io: CliIO): Promise<boolean> {
  const service = await rpeServiceOf(paths.root, io.env, io.home);
  if (service === null) return false;
  const ran = await accountSystemctl(io.env, process.getuid?.() ?? null)(["show", "--property=MainPID", "--value", service.unit]);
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
  const lock = await takeLock({ paths, config, io, version: options.version, what: "rpe serve" });
  try {
    return await serving(paths, config, io, options);
  } finally {
    lock.release();
  }
}

async function serving(paths: DataPaths, config: AppConfig, io: CliIO, options: CliOptions): Promise<number> {
  const log = lineLog(io.err, io.now);
  // A restart onto a new build ends `serve` as a stop does, and RPE's service starts the new file; a swap into RPE's own copy is made once the app has closed.
  const restart = Promise.withResolvers<void>();
  const after: { run: (() => Promise<void>) | null } = { run: null };
  /** How this run ends: a stop, unless it restarts (and says why) or fails. */
  const ending: { is: EndingAsk } = { is: { why: "stop" } };
  const startsOn = (path: string, waitMs: number): Promise<string | null> => startCheck(process.execPath, path, paths.root, waitMs);
  // Run as RPE's own installed copy, it takes a new build from the one file the install recorded, on the extension's word alone.
  const source = options.appFile !== undefined && isInstalledCopy(options.appFile, paths.root) ? await recordedSource(paths.root) : null;
  const copy = source === null ? undefined : copyUpdate(paths.root, source, startsOn);
  const appFile: AppFile | null =
    options.appFile === undefined
      ? null
      : {
          path: options.appFile,
          buildOf: (path, waitMs) => versionOf(process.execPath, path, waitMs),
          startsOn,
          settings: () => updateSettingsOf(paths, log),
          service: () => runByService(paths, io),
          unit: async () => ((await runByService(paths, io)) ? ((await rpeServiceOf(paths.root, io.env, io.home))?.unit ?? null) : null),
          restart: (then, why) => {
            after.run = then ?? null;
            ending.is = why ?? { why: "restart" };
            restart.resolve();
          },
          sleep: (ms) => Bun.sleep(ms),
          ...(copy && {
            maintenance: () => acquire(paths.root, "update"),
            copy: {
              ...copy,
              async swapIn(from, to, keep, hash) {
                const service = await rpeServiceOf(paths.root, io.env, io.home);
                if (!service) throw new Error("No managed runtime.");
                const config = await loadConfig(paths, io.env);
                const update = await updateSettingsOf(paths, log);
                const text = unitFor({ config, bun: process.execPath, service, update, data: paths.root });
                const ctl = accountSystemctl(io.env, process.getuid?.() ?? null);
                await managedSwap(ctl, service, text, paths.root, process.execPath, async () => {
                  const next = await verifyBuild(appCopyPlaces(paths.root).next, hash);
                  requireFact("statement" in next && next.statement.build === to);
                  await copy.swapIn(from, to, keep, hash);
                });
              },
            },
          }),
        };
  // How the run before this one ended, and what this run is: the log's first line says why RPE started, and this run's record is written for the next start to read.
  // The data folder is new in this start only where its database is not there yet: opening it is what makes it.
  const fresh = !existsSync(paths.database);
  const previous = await readRun(paths.root);
  await beginRun(paths.root, options.version, io.now());
  const started = startedLine(previous, options.version, await runByService(paths, io), fresh);
  const failed = (error: unknown): EndingAsk => ({ why: "failed", error: error instanceof Error ? error.message : String(error) });
  let shutdown: Awaited<ReturnType<typeof acquire>> | undefined;
  let app: App;
  try {
    app = await openApp({ paths, config, version: options.version, areas: options.areas ?? [], now: io.now, log, appFile, started, check: io.env[CHECK_ENV] === "1" });
  } catch (error) {
    await endRun(paths.root, failed(error), io.now());
    throw error;
  }
  try {
    const running = await app.start();
    // A swapped-in build that is up and listening has come up: the service's pre-start step counts its starts no more.
    await app.builds.cameUp();
    // Told to stop from here on, RPE closes and ends cleanly: the wait begins before anything else that takes time.
    const stop = io.stopped();
    io.out(`RPE ${options.version} listens on ${running.url} (data folder: ${paths.root}).`);
    if (!currentKeys(app.db, app.auth.owner).some((k) => k.kind === "provider")) io.out(`There is no provider key yet: make one with ${runLine(io, paths, "key", "provider")}`);
    // The listing of the files waits on the disk, a step per stretch of a pass that runs (src/store/prepare.ts): a stop does not wait for it,
    // and one that fails after the stop came is let go.
    const counted = app.hooks.listFiles().then((files) => app.switches.list(files).filter((s) => s.state === "waiting").length);
    counted.catch(() => undefined);
    const waiting = await Promise.race([counted, stop.then(() => 0)]);
    if (waiting > 0) io.out(`${waiting} waiting to be switched on: \`${runLine(io, paths, "status")}\` lists them.`);
    // The file as it is once RPE listens: a build put there while it started is noticed now.
    await Promise.race([app.builds.check(), stop]);
    await Promise.race([stop, restart.promise]);
  } catch (error) {
    ending.is = failed(error);
    throw error;
  } finally {
    // A recovery or CLI stop already holds the operation lock through the manager job.
    shutdown = await acquire(paths.root, "shutdown").catch(() => undefined);
    try {
      await app.close();
      // How this run ended, written for the next start before the process goes.
      await endRun(paths.root, ending.is, io.now());
      if (after.run) {
        shutdown ??= await acquire(paths.root, "update");
        await after.run();
      }
    } finally {
      shutdown?.release();
    }
  }
  return 0;
}
