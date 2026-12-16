// §4.6 and §15.3. Install, migration and Update share one transition under
// the caller's operation lock. Only a verified boot may retire its journal.
import type { Cutover } from "./cutover";
import { lstatSync, renameSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { APP_FILE, appCopyPlaces, BEFORE_START, checkedTree, copiedFile, isInstalledCopy, LEGACY_START, managedStart, recordedSource, stageCopy } from "../app-copy";
import { type AppConfig, dataPaths, loadConfig } from "../config";
import { mustRun, type RpeService, type Systemctl } from "../up";
import { lease, deniedFile } from "./lease";
import { consentFile, recordRecoverySwap, recoverySnapshot } from "./enrollment";
import { matches, type Sample } from "./health";
import { sha256 } from "../build-statement";
import { arm, submit, runningProcess, sampleRuntime } from "./manager";
import { activeOwner, sameOwner, exclusive, returning as returnPath, type Handoff } from "./operation";
import { control, newId, pulseFile, target, type Pulse } from "./runtime";
import { field, fragment, generated, inspect, micros, quiet, requireFact, safePath, unchanged, vacant, verifyRuntime, type Loaded } from "./unit";
import { applyUnit, checkpoint, commitReturn, finish, installationStamps, neverLaunched, prepare, restore, returning, swapTrees, testing, transition, verifyCandidate, verifyRestored, type Transition } from "./unit-transition";

export interface Driver {
  ctl: Systemctl;
  sample: typeof sampleRuntime;
  clearWindow: (ms: number) => Promise<void>;
  process: typeof runningProcess;
  release: (data: string, wait: number, id: string) => Promise<unknown>;
}

export function driver(ctl: Systemctl): Driver {
  return { ctl, clearWindow: async ms => {
    const since = performance.now();
    while (performance.now() - since <= ms) await Bun.sleep(Math.max(1, ms - (performance.now() - since)));
  }, sample: (ctl, service, text, config, data, bun, uid, hold) =>
    sampleRuntime(ctl, service, text, config, data, bun, uid, hold, runningProcess),
    process: runningProcess, release: (data, wait, id) => control(data, wait, "release", id) };
}

export interface Install {
  service: RpeService;
  data: string;
  bun: string;
  text: string;
  config: AppConfig;
  appFile: string;
  version: string;
  existing: RpeService | null;
  keep: number;
  now: number;
  memory?: Transition["memory"];
  cutover?: Cutover;
  verifySettings?: (config: AppConfig, commit?: boolean, published?: boolean) => Promise<void>;
}

function owner() {
  const uid = process.getuid?.();
  requireFact(uid && uid > 0);
  return uid;
}

function limits(get?: Loaded) {
  return get ? Object.fromEntries(["MemoryMax", "MemoryHigh", "TimeoutStopUSec", "StartLimitBurst", "StartLimitIntervalUSec", "RestartUSec", "Restart", "Type"].map(k => [k, get(k)])) : {};
}

function stopped(get: Loaded) {
  requireFact((get("ActiveState") === "inactive" && get("SubState") === "dead" ||
    get("ActiveState") === "failed" && get("SubState") === "failed") && get("MainPID") === "0");
}

// systemd doesn't expose a remaining token count. A full quiet interval
// since entry into the current state proves earlier starts cannot take the
// slot reserved for fallback. Never reset the user's limiter.
function windowMs(get: Loaded, text: string) {
  return Math.max(Number(micros(get("StartLimitIntervalUSec")) / 1000n), Number(field(text, "StartLimitIntervalSec")) * 1000);
}

export function reserveStarts(get: Loaded, text: string, elapsed = process.uptime() * 1000) {
  if (!(elapsed > windowMs(get, text)))
    throw new Error("The start window has not cleared. Leave room for the previous build to start.");
}

function ready(sample: Sample, config: AppConfig, build: string, startup = false, admissionOnly = false) {
  return /^[0-9a-f]{32}$/.test(sample.invocation) && sample.pid > 1 && sample.state === "running" && sample.maintenance === "none" && sample.target === target(config) &&
    sample.build === build && matches(sample, sample.ready) && !sample.issue &&
    (startup && sample.ready.returning === true && sample.ready.updating && sample.ready.work === "unknown" ||
      (!startup || sample.ready.returning === undefined) && !sample.ready.returning && sample.ready.updating === false &&
        (["idle", "busy"].includes(sample.ready.work) || admissionOnly && sample.ready.work === "unknown")) &&
    matches(sample, sample.pulse) && sample.ready.boot === sample.pulse.boot && sample.ready.sequence <= sample.pulse.sequence;
}

type Boot = Pick<Transition, "kind" | "service" | "bun" | "candidate" | "original" | "text" | "previous" | "invocation" | "boot">;

async function healthy(d: Driver, data: string, t: Boot, config: AppConfig, rollback = false, same = false, self?: Arrival, deadline?: number) {
  const { startMs, askEveryMs } = config.commandLine;
  const end = deadline ?? performance.now() + startMs;
  const tree = rollback ? t.original! : t.candidate;
  const text = rollback ? t.previous!.text : t.text;
  let last: Sample | undefined;
  while (performance.now() < end) {
    const s = await d.sample(d.ctl, t.service, text, config, data, t.bun, owner()).catch(() => undefined);
    if (!rollback && t.kind !== "update" && s && (s.state === "failed" || s.state === "starting")) {
      const state = await verifyRuntime(d.ctl, t.service, text, data, t.bun);
      if (state("ActiveState") === "failed" || state("SubState") === "auto-restart") break;
    }
    self?.signal.throwIfAborted();
    if (s && ready(s, config, tree.build, !same) &&
        (!self || s.invocation === self.pulse.invocation && s.pid === self.pulse.pid && s.pulse!.boot === self.pulse.boot &&
          s.pulse!.sequence >= self.pulse.sequence && s.ready!.returning === true) && (s.invocation === t.invocation) === same && (s.ready!.boot === t.boot) === same) {
      if (last && s.pid === last.pid && s.invocation === last.invocation && s.ready!.boot === last.ready!.boot &&
          s.pulse!.sequence > last.pulse!.sequence && s.ready!.sequence > last.ready!.sequence) {
        await checkedTree(appCopyPlaces(data).current, tree.hash);
        const get = await verifyRuntime(d.ctl, t.service, text, data, t.bun);
        quiet(get);
        const proc = await d.process(get, owner(), [t.bun, copiedFile(data), "serve", "--data", data]);
        requireFact(proc.pid === s.pid && proc.invocation === s.invocation && get("ActiveState") === "active" && get("SubState") === "running" && performance.now() < end);
        return { ...proc, boot: s.ready!.boot };
      }
      // A sample can straddle a tick (old socket reply, new disk pulse).
      // Keep the original pair until both channels have advanced.
      if (!last || last.pid !== s.pid || last.invocation !== s.invocation || last.ready!.boot !== s.ready!.boot ||
          s.ready!.sequence < last.ready!.sequence || s.pulse!.sequence < last.pulse!.sequence) last = s;
    } else last = undefined;
    await Bun.sleep(Math.max(0, Math.min(askEveryMs, end - performance.now())));
  }
  throw new Error("No verified return from the managed service.");
}

// The manager must tie this invocation to the submitted start job. Reusing
// the same bytes, command or even PID is insufficient after a lost reply.
async function launchMigration(d: Driver, data: string, t: Transition, config: AppConfig, free?: () => boolean) {
  const cut = t.cutover;
  const restart = t.phase === "confirmed";
  requireFact(cut && (t.phase === "testing" || restart && free) && t.target === target(config));
  const end = performance.now() + config.commandLine.startMs;
  const until = Date.now() + config.commandLine.startMs;
  const { service, text, bun } = t;
  const get = await verifyRuntime(d.ctl, service, text, data, bun);
  quiet(get);
  stopped(get);
  const generation = get("InactiveEnterTimestampMonotonic");
  if (!cut.launch) await neverLaunched(data, t, get);
  const departed = cut.candidate;
  if (restart) {
    requireFact(departed && cut.launch?.process?.invocation === departed.invocation && cut.launch.process.pid === departed.pid &&
      !cut.launch.stopped && generation !== cut.launch.generation && (!get("InvocationID") || get("InvocationID") === departed.invocation));
  } else if (cut.launch) requireFact(cut.returning === "responder" && cut.launch.stopped === generation);
  const marker = JSON.parse(fragment(appCopyPlaces(data).swapped)?.text ?? "null");
  requireFact(marker?.to === t.candidate.build && marker.from === (t.original?.build ?? "") &&
    Number.isSafeInteger(marker.starts) && marker.starts >= 0 && marker.starts + 1 < Number(get("StartLimitBurst")));
  if (restart) requireFact(cut.launch && marker.starts === cut.launch.starts + 1);
  await checkedTree(appCopyPlaces(data).current, t.candidate.hash);
  const sample: Sample = { state: "stopped", pid: 0, invocation: "", generation, target: t.target, maintenance: "none",
    build: t.candidate.build, statement: t.candidate.hash, unit: sha256(JSON.stringify([service, text])) };
  const guard = await arm(d.ctl, service, "start", sample);
  try {
    const id = newId();
    const holder = await activeOwner(data);
    requireFact(holder?.pid === process.pid && ["migration", "repair"].includes(holder.what));
    if (restart) {
      requireFact(holder.what === "repair" && free?.() && JSON.stringify(transition(data)) === JSON.stringify(t));
      delete cut.admission;
    }
    cut.launch = { owner: holder, lease: lease(data), id, generation, starts: marker.starts, departed };
    delete cut.candidate;
    checkpoint(data, t, cut);
    const valid = () => {
      unchanged(service.file, t.written ?? t.previous);
      return JSON.stringify(transition(data)) === JSON.stringify(t) && (!free || free());
    };
    const launched = await submit(args => {
      requireFact(performance.now() < end);
      return d.ctl(args);
    }, service, config, data, { guard, id, action: "start", until, sample, valid });
    requireFact(typeof launched === "object" && sameOwner(holder, await activeOwner(data)) && lease(data) === cut.launch.lease);
    const consumed = fragment(appCopyPlaces(data).swapped);
    requireFact(consumed && consumed.text === JSON.stringify({ ...marker, starts: marker.starts + 1 }));
    cut.launch.marker = consumed.stamp;
    requireFact(!departed || departed.invocation !== launched.invocation);
    cut.launch.process = launched;
    checkpoint(data, t, cut);
    const booted = await healthy(d, data, t, config, false, false, undefined, end);
    requireFact(booted.invocation === launched.invocation && booted.pid === launched.pid);
    requireFact(!departed || departed.boot !== booted.boot);
    cut.candidate = booted;
    checkpoint(data, t, cut);
  } finally { guard.close(); }
}

async function candidateReady(d: Driver, data: string, t: Transition, config: AppConfig, admitted: boolean) {
  const cut = t.cutover;
  const expected = cut?.candidate;
  requireFact(expected && cut?.launch?.process?.invocation === expected.invocation &&
    cut.launch.process.pid === expected.pid && !cut.launch.stopped && t.target === target(config));
  const end = performance.now() + config.commandLine.startMs;
  for (;;) {
    const sample = await d.sample(d.ctl, t.service, t.text, config, data, t.bun, owner());
    requireFact(sample.pid === expected.pid && sample.invocation === expected.invocation &&
      sample.ready?.boot === expected.boot && performance.now() < end);
    // An open, authenticated gate proves admission even without an activity
    // source. It grants no permission to hold, stop or restart this service.
    if (ready(sample, config, t.candidate.build, !admitted, admitted) && sample.ready.returning === !admitted) break;
    requireFact(admitted && sample.ready.returning && ready(sample, config, t.candidate.build, true));
    await Bun.sleep(Math.min(config.commandLine.askEveryMs, end - performance.now()));
  }
  const get = await verifyRuntime(d.ctl, t.service, t.text, data, t.bun);
  quiet(get);
  const proc = await d.process(get, owner(), [t.bun, copiedFile(data), "serve", "--data", data]);
  requireFact(proc.pid === expected.pid && proc.invocation === expected.invocation && get("ActiveState") === "active" &&
    get("SubState") === "running" && JSON.stringify(transition(data)) === JSON.stringify(t));
}

// Only a still-owned, previously verified installation may answer in place
// of an independently proven stopped predecessor. This is one new launch.
export async function rescueMigration(d: Driver, data: string, cut: Cutover, free: () => boolean,
  check: (config: AppConfig, running: boolean) => Promise<void>) {
  const t = transition(data);
  requireFact(t?.phase === "testing" && t.kind === "migration" && JSON.stringify(t.cutover) === JSON.stringify(cut) &&
    cut.returning === "responder" && cut.candidate && cut.launch?.stopped && cut.launch.process?.invocation === cut.candidate.invocation);
  t.cutover = cut;
  const settings = async () => {
    const { config, update } = await managedSettings(t.service, t.text, data, t.bun, t.memory);
    requireFact(update.keepCopies === t.keep && target(config) === t.target);
    return config;
  };
  const config = await settings();
  await check(config, false);
  await launchMigration(d, data, t, config, free);
  await commitReturn(data, t, async () => {
    await check(await settings(), true);
    await candidateReady(d, data, t, config, false);
  }, () => candidateReady(d, data, t, config, true));
}

async function stopCandidate(d: Driver, data: string, t: Transition, retire = true, inspectOnly = false) {
  const { service, text, bun } = t;
  if (!t.written && !t.previous) {
    requireFact(!t.cutover || t.phase !== "testing");
    return;
  }
  unchanged(service.file, t.written ?? t.previous);
  const state = await inspect(d.ctl, service, true);
  if (!t.previous && state("LoadState") === "not-found") {
    requireFact(!t.cutover?.launch && !(t.phase === "testing" && t.cutover));
    return;
  }
  const enabled = state("UnitFileState") === "enabled";
  const get = await verifyRuntime(d.ctl, service, text, data, bun, enabled);
  requireFact(["", "0"].includes(get("Job")));
  const launch = t.cutover?.launch;
  if (t.cutover && t.phase === "testing") {
    if (!launch) await neverLaunched(data, t, get);
    else {
      requireFact(launch.process);
      if (launch.stopped) requireFact(get("InactiveEnterTimestampMonotonic") === launch.stopped);
    }
    requireFact(JSON.stringify(transition(data)) === JSON.stringify(t));
  }
  const restarting = get("ActiveState") === "activating" && get("SubState") === "auto-restart" && get("MainPID") === "0";
  if (get("ActiveState") === "active" || restarting) {
    if (t.cutover) requireFact(!launch?.stopped && launch?.process?.invocation === get("InvocationID") && !restarting);
    if (!restarting) {
      const proc = await d.process(get, owner(), [bun, copiedFile(data), "serve", "--data", data]);
      const expected = launch?.process;
      if (expected) requireFact(proc.pid === expected.pid && proc.invocation === expected.invocation);
    }
    if (inspectOnly) return;
    unchanged(service.file, t.written ?? t.previous);
    await d.ctl(["stop", service.unit]).catch(() => {});
    const after = await verifyRuntime(d.ctl, service, text, data, bun, enabled);
    quiet(after);
    stopped(after);
    if (launch && t.cutover) {
      launch.stopped = after("InactiveEnterTimestampMonotonic");
      requireFact(/^\d+$/.test(launch.stopped));
      checkpoint(data, t, t.cutover);
    }
  } else {
    stopped(get);
    if (launch) requireFact(launch.stopped || launch.process?.invocation === get("InvocationID"));
  }
  if (!inspectOnly && retire && !t.previous && enabled) {
    unchanged(service.file, t.written!);
    await d.ctl(["disable", service.unit]).catch(() => {});
    stopped(await verifyRuntime(d.ctl, service, text, data, bun, false));
  }
}

async function unwind(d: Driver, data: string, t: Transition, config: AppConfig) {
  if (t.phase === "confirmed") return commitReturn(data, t);
  if (t.phase === "returning") {
    requireFact(t.previous && t.original);
    const old = await verifyRuntime(d.ctl, t.service, t.previous.text, data, t.bun);
    quiet(old);
    if (old("ActiveState") !== "active") {
      stopped(old);
      await verifyRestored(data, t);
      await mustRun(d.ctl, ["start", t.service.unit]);
    }
    await healthy(d, data, t, config, true);
    await verifyRestored(data, t);
    finish(data);
    return;
  }
  // Once restore has already removed a fresh unit, a later settings
  // conflict must not demand that same fragment again on explicit retry.
  if (t.phase === "testing" || !t.previous && t.written && fragment(t.service.file)) await stopCandidate(d, data, t);
  else if (!t.previous && t.written) {
    requireFact(t.phase === "restoring");
    await vacant(d.ctl, t.service);
  }
  await restore(data, d.ctl, t);
  if (t.previous) {
    const old = await verifyRuntime(d.ctl, t.service, t.previous.text, data, t.bun);
    quiet(old);
    unchanged(t.service.file, t.restored ?? t.previous);
    if (old("ActiveState") === "active") {
      requireFact(t.running && old("InvocationID") === t.invocation);
      await d.process(old, owner(), [t.bun, copiedFile(data), "serve", "--data", data]);
    } else {
      stopped(old);
      if (t.running) {
        returning(data, t);
        await mustRun(d.ctl, ["start", t.service.unit]);
        await healthy(d, data, t, config, true);
        await verifyRestored(data, t);
      }
    }
  } else await vacant(d.ctl, t.service);
  finish(data);
}

// The migration takes its own data and connection undo steps between these
// lifecycle calls. It never writes a unit itself.
export interface Lifecycle {
  checkpoint(cutover: Cutover): void;
  retain(): void;
  committed(): boolean;
  commit(check: () => Promise<void>, beforePublish?: () => void): Promise<void>;
  stop(): Promise<void>;
  start(config: AppConfig): Promise<void>;
  stopNew(): Promise<void>;
  undo(): Promise<void>;
}

interface CommittedSwitch {
  check(pending: boolean): Promise<void>;
  free(config: AppConfig): boolean;
}

// Repair may release the exact committed boot or request a fresh start
// after independent evidence of retirement and a free listener.
async function repairAdmission(d: Driver, data: string, t: Transition,
  committed: CommittedSwitch) {
  const cut = t.cutover;
  const holder = await activeOwner(data);
  const repairLease = lease(data);
  requireFact(cut?.committed && cut.launch?.process && !cut.launch.stopped && holder?.what === "repair" && holder.pid === process.pid);
  const expected = cut.candidate;
  const processId = cut.launch.process;
  requireFact(expected ? expected.pid === processId.pid && expected.invocation === processId.invocation :
    !cut.admission && cut.launch.owner.what === "repair" && cut.launch.departed && cut.launch.departed.invocation !== processId.invocation);
  const config = await loadConfig(dataPaths(data), process.env);
  requireFact(target(config) === t.target);
  const check = async (pending: boolean) => {
    await verifyCandidate(data, t);
    await committed.check(pending);
    if (pending) {
      const settings = await managedSettings(t.service, t.text, data, t.bun);
      requireFact(settings.update.keepCopies === t.keep && target(settings.config) === t.target &&
        JSON.stringify(installationStamps(data)) === JSON.stringify(cut.committed));
    }
    requireFact(sameOwner(holder, await activeOwner(data)) && lease(data) === repairLease && JSON.stringify(transition(data)) === JSON.stringify(t));
  };
  const get = await verifyRuntime(d.ctl, t.service, t.text, data, t.bun);
  quiet(get);
  const finish = () => commitReturn(data, t, undefined, () => candidateReady(d, data, t, config, true));
  if (get("ActiveState") === "active") {
    const proc = await d.process(get, owner(), [t.bun, copiedFile(data), "serve", "--data", data]);
    requireFact(get("SubState") === "running" && proc.pid === processId.pid && proc.invocation === processId.invocation);
    const current = await d.sample(d.ctl, t.service, t.text, config, data, t.bun, owner());
    requireFact(current.pid === proc.pid && current.invocation === proc.invocation && current.ready &&
      (!expected || current.ready.boot === expected.boot));
    if (current.ready.returning === false) {
      // A lost reply may hide a gate that already opened. Cleanup may not
      // reapply committed settings or erase a subsequent operator edit.
      requireFact(expected && cut.admission && ready(current, config, t.candidate.build, false, true));
      await check(false);
      return finish();
    }
    requireFact(!cut.admission?.open && current.ready.returning === true && ready(current, config, t.candidate.build, true));
    await check(true);
    const boot = await healthy(d, data, t, config);
    requireFact(boot.pid === proc.pid && boot.invocation === proc.invocation && boot.boot === current.ready.boot &&
      boot.boot !== cut.launch.departed?.boot);
    if (!expected) {
      cut.candidate = boot;
      checkpoint(data, t, cut);
    }
  } else {
    requireFact(expected && get("ActiveState") === "inactive" && get("SubState") === "dead" && get("MainPID") === "0");
    await check(true);
    await launchMigration(d, data, t, config, () => committed.free(config));
  }
  await check(true);
  await candidateReady(d, data, t, config, false);
  cut.admission = { owner: holder, lease: repairLease, open: false };
  checkpoint(data, t, cut);
  await finish();
}

// Only the explicit migration command may compensate a pending switch.
// It must verify and prepare the earlier runtime before stopping this one.
export async function repairMigration(d: Driver, data: string, t: Transition,
  compensate: (stop: () => Promise<void>) => Promise<AppConfig | null>,
  committed: CommittedSwitch) {
  requireFact(t.kind === "migration" && JSON.stringify(transition(data)) === JSON.stringify(t));
  if (t.phase === "confirmed") {
    return repairAdmission(d, data, t, committed);
  }
  if (t.phase === "testing") await stopCandidate(d, data, t, false, true);
  const before = await compensate(async () => {
    if (t.phase === "testing") {
      await stopCandidate(d, data, t, !t.cutover || !!t.cutover.launch && !t.cutover.candidate);
      if (!t.cutover) t.phase = "restoring";
    }
  });
  if (before) await unwind(d, data, t, before);
}

// An explicit installer may reconcile an abandoned reservation, even if
// its descriptive marker was torn. Never dispatch from that marker. Verify
// the selected unit, loaded state and the private journal independently.
export async function repairInstallation(data: string, d: Driver, service: RpeService, bun: string, config: AppConfig) {
  await exclusive(data, "repair", async () => {
    const t = transition(data);
    const path = returnPath(data);
    const pending = fragment(path);
    const archive = () => {
      if (pending) {
        unchanged(path, pending);
        renameSync(path, path + ".interrupted");
      }
    };
    if (!t) {
      requireFact(pending && !fragment(appCopyPlaces(data).swapped));
      const file = fragment(service.file);
      requireFact(file);
      const state = await verifyRuntime(d.ctl, service, file.text, data, bun);
      requireFact(["", "0"].includes(state("Job")));
      stopped(state);
      const tree = await checkedTree(appCopyPlaces(data).current);
      await recoverySnapshot(data, service, file.text, tree, target(config));
      unchanged(service.file, file);
      archive();
      return;
    }
    requireFact(t.service.file === service.file && t.service.unit === service.unit && t.bun === bun &&
      t.kind !== "migration");
    const state = await inspect(d.ctl, service, true);
    if (state("ActiveState") === "active" && t.phase === "testing") {
      requireFact(t.target === target(config));
      const { update } = await managedSettings(service, t.text, data, bun, t.memory);
      requireFact(update.keepCopies === t.keep);
      await healthy(d, data, t, config);
      await commitReturn(data, t);
      archive();
      return;
    }
    // The journal itself keeps the reservation while a previous process
    // comes back. It must see the CLI as the owner and never take this lock.
    requireFact(["", "0"].includes(state("Job")));
    if (pending) stopped(state);
    archive();
    await unwind(d, data, t, config);
  });
  throw new Error("Reconciled the interrupted installation. Check service status before trying again.");
}

export async function install<T>(i: Install, d: Driver, migrate?: (steps: Lifecycle) => Promise<T | null>): Promise<T | null> {
  const { service, data, bun, text, appFile, config } = i;
  const p = appCopyPlaces(data);
  const uid = owner();
  generated(text, service, data, bun);
  safePath(data, uid, true);
  safePath(bun, uid);
  safePath(resolve(appFile), uid);
  requireFact(i.existing === null || i.existing.file === service.file && i.existing.unit === service.unit);
  await mkdir(p.root, { recursive: true, mode: 0o700 });
  safePath(p.root, uid, true);
  const interrupted = transition(data);
  if (interrupted) {
    requireFact(interrupted.kind !== "migration" && interrupted.service.file === service.file && interrupted.service.unit === service.unit && interrupted.bun === bun);
    if (interrupted.phase === "testing" && (await inspect(d.ctl, service))("ActiveState") === "active") {
      // A dead installer may have left a working process. Do not interrupt
      // that process or silently replay an unfinished migration.
      requireFact(interrupted.target === target(config) && interrupted.text === text);
      await i.verifySettings?.(config);
      await healthy(d, data, interrupted, config);
      await commitReturn(data, interrupted);
    } else await unwind(d, data, interrupted, config);
    throw new Error("Reconciled the interrupted installation. Check service status before trying again.");
  }
  await i.verifySettings?.(config);
  const previous = fragment(service.file);
  requireFact(Boolean(previous) === Boolean(i.existing));
  const old = previous ? await verifyRuntime(d.ctl, service, previous.text, data, bun) : undefined;
  if (!old) await vacant(d.ctl, service);
  else {
    quiet(old);
    if (fragment(p.beforeStart)?.text !== LEGACY_START) stopBudget(old, config.service.stopWaitMs);
  }
  requireFact(config.service.managerStopMs > config.service.stopWaitMs);
  const original = lstatSync(p.current, { throwIfNoEntry: false }) ? await checkedTree(p.current) : null;
  requireFact(!old || original);
  const running = old?.("ActiveState") === "active";
  const consent = i.cutover ? fragment(consentFile(data)) : null;
  const approval = await recoverySnapshot(data, service, previous?.text, original, target(config));
  if (i.cutover) {
    unchanged(consentFile(data), consent);
    requireFact(!approval || !fragment(deniedFile(data)));
  }
  const id = newId();
  let boot: string | undefined;
  if (running) {
    requireFact(original && old("SubState") === "running");
    await d.process(old, uid, [bun, copiedFile(data), "serve", "--data", data]);
    if (fragment(p.beforeStart)?.text === LEGACY_START) throw new Error("Stop the earlier service locally before installing. It cannot hold new work.");
    const s = await d.sample(d.ctl, service, previous!.text, config, data, bun, uid);
    requireFact(ready(s, config, original.build) && s.invocation === old("InvocationID"));
    boot = s.ready!.boot;
  } else if (old) stopped(old);
  const savedSource = fragment(p.source);
  const source = await recordedSource(data);
  requireFact(!savedSource || source);
  requireFact(!fragment(p.swapped));
  const external = !isInstalledCopy(appFile, data);
  requireFact(external || source);
  const file = external ? resolve(appFile) : source!;
  requireFact(!source || source === file);
  safePath(file, uid);
  const candidate = await stageCopy(data, appFile, i.version, original?.hash);
  const replace = original?.hash !== candidate.hash;
  if (running && !migrate && !replace && previous!.text === text && source === file && fragment(p.beforeStart)?.text === BEFORE_START) {
    unchanged(service.file, previous);
    unchanged(p.source, savedSource);
    await healthy(d, data, { kind: "install", service, bun, text, previous, original, candidate, invocation: old("InvocationID"), boot }, config, false, true);
    const after = await verifyRuntime(d.ctl, service, text, data, bun);
    quiet(after);
    requireFact(after("InvocationID") === old("InvocationID") && after("ActiveState") === "active");
    await i.verifySettings?.(config, true);
    return null;
  }
  if (old) {
    // The CLI has no common clock origin with the manager. Observe a whole
    // interval while the old service remains undisturbed, before taking a hold.
    await d.clearWindow(windowMs(old, text));
    const after = await verifyRuntime(d.ctl, service, previous!.text, data, bun);
    quiet(after);
    for (const key of ["ActiveState", "MainPID", "InvocationID", "ActiveEnterTimestampMonotonic", "InactiveEnterTimestampMonotonic"])
      requireFact(after(key) === old(key));
  }
  await mkdir(dirname(service.file), { recursive: true, mode: 0o755 });
  unchanged(p.source, savedSource);
  await i.verifySettings?.(config);
  const t = await prepare(data, {
    cutover: i.cutover, consent: consent?.stamp ?? null, approval, memory: i.memory, kind: migrate ? "migration" : "install", service, bun, text, previous, original, candidate, replace, keep: i.keep,
    running, invocation: old?.("InvocationID") ?? "", boot, limits: limits(old), wait: config.commandLine.waitMs,
    nextSource: source ? fragment(p.source)!.text : JSON.stringify({ file, recorded: i.now }, null, 2) + "\n",
  });
  let held = false;
  let done = false;
  let started: AppConfig | undefined;
  const steps: Lifecycle = {
    checkpoint: cutover => checkpoint(data, t, cutover),
    retain() { done = true; },
    committed: () => done,
    async commit(check, beforePublish) {
      requireFact(started && !done);
      const next = started;
      await i.verifySettings?.(next);
      try {
        await commitReturn(data, t, async () => {
          await check();
          if (t.cutover) await candidateReady(d, data, t, next, false);
          await i.verifySettings?.(next, false, true);
          beforePublish?.();
        }, () => candidateReady(d, data, t, next, true));
        done = true;
      } catch (error) {
        // Once confirmed, cleanup can be retried but undo would destroy
        // the committed responder. Resolve a lost journal-write reply.
        const durable = transition(data);
        if (t.phase === "confirmed" || durable?.phase === "confirmed") {
          done = true;
          if (t.cutover && t.phase !== "confirmed" && durable)
            await candidateReady(d, data, durable, next, true);
        }
        throw error;
      }
    },
    async stop() {
      await i.verifySettings?.(config);
      if (!running) return;
      const until = Date.now() + Math.min(config.service.managerStopMs, Number(micros(old!("TimeoutStopUSec")) / 1000n));
      held = true;
      const s = await d.sample(d.ctl, service, previous!.text, config, data, bun, uid, { id, until });
      requireFact(ready(s, config, original!.build) && s.ready!.work === "idle" && s.invocation === t.invocation && s.ready!.boot === boot);
      const get = await verifyRuntime(d.ctl, service, previous!.text, data, bun);
      quiet(get);
      const process = await d.process(get, uid, [bun, copiedFile(data), "serve", "--data", data]);
      requireFact(process.invocation === s.invocation && process.pid === s.pid && Date.now() < until);
      unchanged(service.file, previous);
      await mustRun(d.ctl, ["stop", service.unit]);
      stopped(await verifyRuntime(d.ctl, service, previous!.text, data, bun));
      held = false;
    },
    async start(nextConfig) {
      await i.verifySettings?.(nextConfig);
      if (old) {
        const get = await verifyRuntime(d.ctl, service, previous!.text, data, bun);
        quiet(get);
        stopped(get);
      } else await vacant(d.ctl, service);
      unchanged(service.file, previous);
      const checked = await checkedTree(dirname(file), undefined, true);
      requireFact(!external || checked.hash === candidate.hash);
      await swapTrees(data, original?.build ?? "", candidate.build, i.keep, candidate.hash);
      const loaded = await applyUnit(data, d.ctl, t);
      quiet(loaded);
      stopped(loaded);
      stopBudget(loaded, nextConfig.service.stopWaitMs);
      requireFact(!approval || target(nextConfig) === target(config));
      await recordRecoverySwap(data, candidate.hash, text, approval);
      const cutover = t.cutover;
      Object.assign(t, await testing(data, limits(loaded), target(nextConfig), loaded), { cutover });
      await i.verifySettings?.(nextConfig);
      unchanged(service.file, t.written ?? previous);
      if (t.cutover) await launchMigration(d, data, t, nextConfig);
      else {
        await mustRun(d.ctl, ["start", service.unit]);
        await healthy(d, data, t, nextConfig);
      }
      await i.verifySettings?.(nextConfig);
      started = nextConfig;
    },
    async stopNew() {
      if (t.phase === "testing") {
        // Keep a verified candidate enabled until its predecessor answers.
        await stopCandidate(d, data, t, !t.cutover || !!t.cutover.launch && !t.cutover.candidate);
        if (!t.cutover) t.phase = "restoring";
      }
    },
    async undo() {
      if (done) return;
      done = true;
      if (transition(data)) await unwind(d, data, t, config);
    },
  };
  try {
    let result: T | null = null;
    if (migrate) {
      result = await migrate(steps);
      if (result === null) {
        await steps.undo();
        return null;
      }
    } else {
      await steps.stop();
      await steps.start(config);
    }
    if (!done) await steps.commit(async () => {});
    return result;
  } catch (error) {
    if (!done && (t.cutover?.stopping || t.cutover?.snapshot)) throw error;
    if (!done && transition(data)) {
      try { await steps.undo(); }
      catch (undo) { throw new AggregateError([error, undo], "Installation failed and rollback is incomplete.", { cause: error }); }
    }
    throw error;
  } finally {
    if (held) await d.release(data, config.commandLine.waitMs, id).catch(() => {});
  }
}

async function managedSettings(service: RpeService, text: string, data: string, bun: string, memory?: Transition["memory"]) {
  const paths = dataPaths(data);
  const config = await loadConfig(paths, process.env);
  if (memory) {
    requireFact([memory.before, memory.next].includes(config.service.memory));
    config.service.memory = memory.next;
  }
  const { updateSettingsOf } = await import("../commands/update-settings");
  const { lineLog } = await import("../app");
  const { unitFor, managedTiming } = await import("../commands/up-service");
  const { settingsLimits } = await import("../config");
  managedTiming(await settingsLimits(paths));
  const update = await updateSettingsOf(paths, lineLog(() => {}));
  requireFact(text === unitFor({ config, bun, data, service, update }));
  return { config, update };
}

function stopBudget(get: Loaded, wait: number) {
  requireFact(Number.isSafeInteger(wait) && wait >= 0 && micros(get("TimeoutStopUSec")) > BigInt(wait) * 1000n);
}

// The caller can run this check while the old process still admits work.
// Repeat under the operation lock at handoff because the unit can change.
export async function checkManagedSwap(ctl: Systemctl, service: RpeService, text: string, data: string, bun: string,
  processOf = runningProcess, elapsed?: number) {
  const p = appCopyPlaces(data);
  const uid = owner();
  safePath(bun, uid);
  const { config, update } = await managedSettings(service, text, data, bun);
  const previous = fragment(service.file);
  requireFact(previous && managedStart(fragment(p.beforeStart)?.text));
  const old = await verifyRuntime(ctl, service, previous.text, data, bun);
  quiet(old);
  requireFact(old("ActiveState") === "active" && old("SubState") === "running");
  const proc = await processOf(old, uid, [bun, copiedFile(data), "serve", "--data", data]);
  requireFact(proc.pid === process.pid && proc.invocation === old("InvocationID"));
  stopBudget(old, config.service.stopWaitMs);
  reserveStarts(old, text, elapsed);
  return { config, previous, old, proc, update };
}

export interface SwapFacts { from: string; to: string; hash: string; keep: number }

export interface PlannedSwap {
  facts: SwapFacts;
  previous: string;
  installed: string;
  pulse: Pulse;
  text: string;
}

// Before the runtime agrees to exit, prove all inputs it can verify while
// still serving. A later disk check cannot repair a premature stop.
export async function planSwap(ctl: Systemctl, service: RpeService, text: string, data: string, bun: string,
  facts: SwapFacts, pulse: Pulse, stopMs: number, processOf = runningProcess, elapsed?: number): Promise<PlannedSwap> {
  const p = appCopyPlaces(data);
  requireFact(!transition(data) && !fragment(p.swapped) && stopMs > 0);
  const { config, previous, old, proc, update } = await checkManagedSwap(ctl, service, text, data, bun, processOf, elapsed);
  stopBudget(old, stopMs);
  requireFact(config.service.managerStopMs > stopMs && facts.keep === update.keepCopies &&
    matches({ ...proc, build: facts.from, target: target(config), state: "running", maintenance: "none" }, pulse));
  const original = await checkedTree(p.current);
  await recoverySnapshot(data, service, previous.text, original, pulse.target);
  requireFact(original.build === facts.from && (await checkedTree(p.next, facts.hash)).build === facts.to);
  const file = await recordedSource(data);
  requireFact(file && basename(file) === APP_FILE && !isInstalledCopy(file, data));
  safePath(file, owner());
  await checkedTree(dirname(file), facts.hash, true);
  unchanged(service.file, previous);
  return { facts, previous: previous.stamp, installed: original.hash, pulse, text };
}

export async function managedSwap(ctl: Systemctl, service: RpeService, text: string, data: string, bun: string,
  swap: () => Promise<void>, facts?: SwapFacts, processOf = runningProcess, elapsed?: number, plan?: PlannedSwap, within: () => void = () => {}) {
  const p = appCopyPlaces(data);
  const uid = owner();
  const { config, previous, old, proc, update } = await checkManagedSwap(ctl, service, text, data, bun, processOf, elapsed);
  const original = await checkedTree(p.current);
  const pulse: Pulse = JSON.parse(fragment(pulseFile(data))?.text ?? "null");
  requireFact(matches({ ...proc, build: original.build, target: target(config), state: "running", maintenance: "none" }, pulse));
  if (plan) requireFact(facts && facts.from === plan.facts.from && facts.to === plan.facts.to && facts.keep === plan.facts.keep &&
    facts.hash === plan.facts.hash && plan.text === text && plan.previous === previous.stamp && plan.installed === original.hash &&
    plan.pulse.boot === pulse.boot && plan.pulse.invocation === pulse.invocation && pulse.sequence >= plan.pulse.sequence);
  within();
  const candidate = await checkedTree(p.next, facts?.hash);
  if (facts) requireFact(original.build === facts.from && candidate.build === facts.to && facts.keep === update.keepCopies);
  const file = await recordedSource(data);
  requireFact(file && basename(file) === APP_FILE && !isInstalledCopy(file, data));
  safePath(file, uid);
  await checkedTree(dirname(file), candidate.hash, true);
  within();
  const t = await prepare(data, {
    approval: await recoverySnapshot(data, service, previous.text, original, pulse.target),
    kind: "update", service, bun, text, previous, original, candidate, replace: true, keep: facts?.keep ?? 1,
    running: true, invocation: proc.invocation, pid: proc.pid, boot: pulse.boot, limits: limits(old), wait: config.commandLine.waitMs,
    nextSource: fragment(p.source)!.text,
  });
  try {
    within();
    await swap();
    within();
    t.keep = transition(data)!.keep;
    requireFact(t.keep === update.keepCopies);
    const fresh = await checkManagedSwap(ctl, service, text, data, bun, processOf, elapsed);
    requireFact(fresh.proc.invocation === proc.invocation && fresh.update.keepCopies === t.keep &&
      target(fresh.config) === pulse.target && fresh.previous.stamp === previous.stamp);
    const last: Pulse = JSON.parse(fragment(pulseFile(data))?.text ?? "null");
    requireFact(matches({ ...proc, build: original.build, target: pulse.target, state: "running", maintenance: "none" }, last) &&
      last.boot === pulse.boot && last.sequence >= pulse.sequence);
    within();
    const get = await applyUnit(data, ctl, t);
    quiet(get);
    requireFact(get("InvocationID") === proc.invocation && get("MainPID") === String(process.pid));
    stopBudget(get, config.service.stopWaitMs);
    within();
    await recordRecoverySwap(data, candidate.hash, text, t.approval);
    await testing(data, limits(get), target(config));
    await checkedTree(dirname(file), candidate.hash, true);
    within();
  } catch (error) {
    await restore(data, ctl, t);
    finish(data);
    throw error;
  }
}

export interface Arrival {
  d: Driver;
  service: RpeService;
  config: AppConfig;
  pulse: Pulse;
  hash: string;
  handoff?: Handoff;
  signal: AbortSignal;
}

// The CLI owns an external install through its private readiness check. Keep
// the gate shut, but let that owner sample us without waiting for its lock.
export async function confirmManagedReturn(data: string, arrival?: Arrival) {
  const pending = transition(data);
  if (!pending) return;
  requireFact(arrival);
  const { d, service, config, pulse, hash, handoff, signal } = arrival;
  requireFact(pending.service.file === service.file && pending.service.unit === service.unit &&
    pending.bun === process.execPath && pulse.pid === process.pid && pulse.target === target(config));
  const settle = async () => {
    const t = transition(data);
    requireFact(t && JSON.stringify(t) === JSON.stringify(pending));
    if (handoff) {
      await handoff.check();
      requireFact(t.kind === "update" && t.original && t.previous && handoff.prior.pid === t.pid && handoff.prior.boot === t.boot && handoff.prior.invocation === t.invocation &&
        handoff.prior.build === t.original.build && handoff.previous === t.original.hash &&
        handoff.build === t.candidate.build && handoff.hash === t.candidate.hash);
    }
    const rollback = t.phase === "returning";
    const tree = rollback ? t.original : t.candidate;
    requireFact(tree && tree.hash === hash && tree.build === pulse.build && (rollback || t.phase === "testing" || t.phase === "confirmed"));
    if (!rollback) {
      if (t.phase === "testing") {
        const marker = JSON.parse(fragment(appCopyPlaces(data).swapped)?.text ?? "null");
        requireFact(marker?.from === (t.original?.build ?? "") && marker.to === t.candidate.build && Number.isSafeInteger(marker.starts) &&
          marker.starts > 0 && marker.starts < Number(t.candidateLimits?.StartLimitBurst));
      }
      const settings = await managedSettings(service, t.text, data, t.bun, t.memory);
      requireFact(settings.update.keepCopies === t.keep && target(settings.config) === t.target && t.target === pulse.target);
    }
    await healthy(d, data, t, config, rollback, false, arrival);
    await handoff?.check();
    signal.throwIfAborted();
    if (rollback) {
      await verifyRestored(data, t);
      finish(data);
    } else await commitReturn(data, t);
  };
  if (!handoff && (pending.kind !== "update" || (await activeOwner(data))?.what === "repair")) {
    const tree = pending.phase === "returning" ? pending.original : pending.candidate;
    requireFact(tree?.hash === hash && tree.build === pulse.build);
    const end = performance.now() + config.commandLine.startMs;
    while (transition(data)) {
      signal.throwIfAborted();
      const live = transition(data);
      if (pending.cutover && pending.phase !== "returning") {
        const owner = await activeOwner(data);
        requireFact(live?.cutover?.owner === pending.cutover.owner && live.candidateStamp === pending.candidateStamp &&
          live.cutover.launch && owner && live.cutover.launch.id === pending.cutover.launch?.id &&
          live.target === pulse.target && live.candidate.hash === hash);
        const cut = live.cutover;
        if (live.phase === "confirmed") {
          const expected = cut.candidate;
          requireFact(!cut.admission?.open && (owner.what === "repair" || sameOwner(live.cutover.launch.owner, owner)));
          if (cut.admission && sameOwner(cut.admission.owner, owner) && lease(data) === cut.admission.lease) {
            requireFact(expected && expected.pid === pulse.pid && expected.invocation === pulse.invocation &&
              expected.boot === pulse.boot && live.cutover.launch.process?.invocation === pulse.invocation &&
              live.cutover.launch.process.pid === pulse.pid && !live.cutover.launch.stopped && pulse.sequence >= 2);
            await verifyCandidate(data, live);
            signal.throwIfAborted();
            requireFact(sameOwner(owner, await activeOwner(data)) && lease(data) === cut.admission.lease && JSON.stringify(transition(data)) === JSON.stringify(live) &&
              JSON.stringify(installationStamps(data)) === JSON.stringify(cut.committed));
            return;
          }
        } else requireFact(live.phase === "testing" && sameOwner(live.cutover.launch.owner, owner) && lease(data) === live.cutover.launch.lease);
      }
      requireFact(performance.now() < end);
      if (!await activeOwner(data)) {
        if (!transition(data)) break;
        // A dead installer cannot finish a migration on its own. For a
        // plain install take the real lock, then verify the journal again.
        requireFact(pending.kind !== "migration");
        return exclusive(data, "return", settle);
      }
      await Bun.sleep(Math.min(config.commandLine.askEveryMs, end - performance.now()));
    }
    requireFact(!pending.cutover || pending.phase === "returning");
    await checkedTree(appCopyPlaces(data).current, hash);
    return;
  }
  if (handoff) await settle();
  else await exclusive(data, "return", settle);
}
