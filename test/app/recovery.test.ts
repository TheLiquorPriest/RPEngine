// 5.resiliency. Invented private folders and manager observations. No systemd calls.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmod, lstat, mkdir, readFile, rename, symlink, writeFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { takeFolderLock } from "../../src/app/data-folder";
import { loadConfig } from "../../src/app/config";
import { runCli } from "../../src/app/cli";
import { compose } from "../../src/app/compose";
import { appCopyPlaces, copyBuild, copyUpdate, installCopy } from "../../src/app/app-copy";
import { approvedRuntime, consentFile, initializeInstallation, manifestShape, recordRecoverySwap, recoverySnapshot, refreshPin, repository, restoreRecoverySwap, verifyPin, type Consent } from "../../src/app/recovery/enrollment";
import { sha256, STATEMENT_FILE, statementOf, statementText } from "../../src/app/build-statement";
import { SIGN_IN_PART } from "../../src/app/command-routes";
import { inspect, safeOwnership } from "../../src/app/recovery/unit";
import { deniedFile, eraseId, stagingFile } from "../../src/app/recovery/lease";
import { awaitMonitorRemoval, reconcileUpdate, removeManaged, revoke, withdraw, stillWithdrawn } from "../../src/app/commands/recovery";
import { startRecoveryTransport } from "../../src/adapter/lumiverse/recovery";
import { recoveryPage } from "../../src/adapter/lumiverse/recovery-page";
import { KEEP_EVERY_MS } from "../../src/adapter/lumiverse/session";
import { startRecoveryWorker } from "../../src/ext/recovery";
import { ALL, Rig, USER } from "../ext/rig";
import { FakeClock, settle } from "../standin/clock";
import { isRecord } from "../../src/shared/json";
import { sessionState } from "../../src/adapter/lumiverse/recovery-session";
import { rpeService, rpeUnitText } from "../../src/app/up";
import { changePin, manifest, installation } from "../../src/app/commands/recovery-host";
import { lineLog } from "../../src/app/app";
import { Builds } from "../../src/app/update";
import { RECOVERY_KEY, SecretsFile, rotateRecovery, signingKey } from "../../src/app/secrets";
import { HealthHistory, type Sample } from "../../src/app/recovery/health";
import * as platform from "../../src/app/recovery/manager";
import { arm, monitorUnit, submit } from "../../src/app/recovery/manager";
import { exclusive, expectReturn, finishReturn, operationRoot } from "../../src/app/recovery/operation";
import { control, controlPath, exitId, newId, pulseFile, target } from "../../src/app/recovery/runtime";
import { initializeJournal, Journal } from "../../src/app/recovery/enrollment-journal";
import { LocalRecovery, type Dispatch, type Manager } from "../../src/app/recovery/service";
import { RecoveryProtocol } from "../../src/app/recovery/protocol";
import { RECOVERY, signRecovery, verifyRecovery, type RecoveryAnswer, type RecoveryRoute } from "../../src/shared/recovery-wire";
import { hex, permitted, pinned, recoveryPin, type RecoveryBinding } from "../../src/shared/recovery";
import { cliIo, makeBed, OWNER, type Bed } from "./helpers";

test("update paths accept 0775 only for the owner's private or primary group and always reject world write", () => {
  const owner = 501, primary = 20;
  const accepts = (uid: number, gid: number, mode: number) => safeOwnership({ uid, gid, mode }, owner, primary);
  expect(accepts(owner, owner, 0o775)).toBeTrue();
  expect(accepts(owner, primary, 0o775)).toBeTrue();
  expect(accepts(owner, 42, 0o775)).toBeFalse();
  expect(accepts(502, primary, 0o775)).toBeFalse();
  expect(accepts(0, primary, 0o775)).toBeFalse();
  expect(accepts(0, 0, 0o755)).toBeTrue();
  expect(accepts(owner, owner, 0o777)).toBeFalse();
  expect(accepts(owner, primary, 0o757)).toBeFalse();
  expect(safeOwnership({ uid: 0, gid: 0, mode: 0o775 }, 0, 0)).toBeFalse();
});

let bed: Bed;
beforeEach(async () => {
  bed = await makeBed();
  await mkdir(operationRoot(bed.paths.root), { recursive: true, mode: 0o700 });
});
afterEach(async () => { await bed.remove(); });

test.each(["foreground", "managed"])("default startup reports runnable jobs without listing the queue (%s)", async mode => {
  const original = process.env.INVOCATION_ID;
  if (mode === "managed") process.env.INVOCATION_ID = newId();
  else delete process.env.INVOCATION_ID;
  try {
    const composition = compose();
    const app = await bed.open({ areas: composition.areas });
    const { commandSocket } = await app.start();
    const { env, harness } = composition.turns()!;
    const list = spyOn(harness.jobs, "list");
    const check = async (busy: number) => {
      expect(await control(bed.paths.root, 3000, "ready")).toMatchObject({ work: busy ? "busy" : "idle" });
      const response = await fetch("http://rpe.local/api/v1/command/busy", { unix: commandSocket!, signal: AbortSignal.timeout(3000) });
      expect(await response.json()).toEqual({ busy });
    };
    await check(0);
    await exclusive(bed.paths.root, "recovery", async () => {
      const id = newId(), until = Date.now() + 10000;
      if (mode === "foreground") {
        expect(() => app.runtime!.identity()).toThrow();
        await expect(control(bed.paths.root, 3000, "hold", id, until)).rejects.toThrow();
        return;
      }
      for (const op of ["hold", "recheck"] as const) {
        expect(await control(bed.paths.root, 3000, op, id, until)).toMatchObject({ work: "idle" });
      }
      await control(bed.paths.root, 3000, "release", id);
    });
    const scope = { user: OWNER, chat: "harbour", session: "session" };
    const job = {
      id: "waiting", scope, agent: "historian", brief: "Count the ships.", startedBy: "user" as const,
      started: bed.clock.now, usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    await env.store.jobs.set(scope, { ...job, state: "queued" });
    await check(1);
    await env.store.set(scope, "jobs/switches", { off: false, held: true });
    await check(0);
    await env.store.set(scope, "jobs/switches", { off: true, held: false });
    await check(0);
    await env.store.jobs.set(scope, { ...job, state: "running" });
    await check(1);
    expect(list).not.toHaveBeenCalled();
    app.config.lumiverse.user = "another";
    expect(await control(bed.paths.root, 3000, "ready")).toMatchObject({ work: "unknown" });
  } finally {
    if (original === undefined) delete process.env.INVOCATION_ID;
    else process.env.INVOCATION_ID = original;
  }
});

test("no implicit consent, no enrollment or monitor without the transport", async () => {
  const io = cliIo();
  const run = (...args: string[]) => runCli([...args, "--data", bed.paths.root], io, { version: "fixture" });
  expect(await run("allow", "--recovery")).toBe(2);
  expect(await run("allow", "--recovery", "--user", "one", "--name", "example")).toBe(1);
  expect(await run("serve", "--monitor")).toBe(1);
  expect(await new SecretsFile(bed.paths.secrets).read(RECOVERY_KEY)).toBeNull();
});

test("exact active account only, including a second login, UTC text in INTEGER affinity", async () => {
  const file = join(bed.root, "host.db");
  const db = new Database(file);
  const now = Date.now();
  const lookup = (name = "one") => sessionState(file, "one", name, now, bed.config().service.sessionRows);
  try {
    expect(lookup).toThrow();
    db.run("CREATE TABLE session(userId TEXT, expiresAt INTEGER)");
    db.run("CREATE INDEX account ON session(userId)");
    const expires = new Date(now + 30000).toISOString();
    db.run("INSERT INTO session VALUES ('two', ?)", [expires]);
    expect(lookup("two")).toBe("inactive");
    expect(lookup()).toBe("inactive");
    for (const expiry of [new Date(now).toISOString(), now + 30000, expires.replace(/\.\d{3}/, ""), expires + "0", "bad"]) {
      db.run("INSERT INTO session VALUES ('one', ?)", [expiry]);
      expect(lookup()).toBe("inactive");
    }
    for (let i = 0; i < 130; i++) db.run("INSERT INTO session VALUES ('one', ?)", [new Date(now - i).toISOString()]);
    db.run("INSERT INTO session VALUES ('one', ?)", [expires]);
    expect(lookup()).toBe("active");
    expect(sessionState(file, "one", "one", now, 1)).toBe("active");
    expect(sessionState(null, "one", "one", now, bed.config().service.sessionRows)).toBe("unavailable");
    expect(sessionState(file + ".absent", "one", "one", now, bed.config().service.sessionRows)).toBe("unavailable");
  } finally { db.close(); }
});

test("two public pins coexist, a changed key conflicts and extension replacement invalidates pairing", async () => {
  const repo = join(bed.root, "extensions/lumi_rp_engine/repo");
  const source = join(repo, "dist/rpe.js");
  const file = join(repo, "spindle.json");
  const uid = process.getuid!();
  await mkdir(join(repo, "dist"), { recursive: true });
  await writeFile(source, "fixture");
  const original = JSON.stringify({ identifier: "lumi_rp_engine", entry_backend: "dist/backend.js", entry_frontend: "dist/frontend.js", permissions: ["interceptor", "generation_parameters", "generation", "cors_proxy", "ui_panels"] });
  await writeFile(file, original);
  const secrets = new SecretsFile(bed.paths.secrets);
  const publicKey = await rotateRecovery(secrets);
  const firstKey = await secrets.read(RECOVERY_KEY);
  const a: RecoveryBinding = { base: "https://example.invalid", user: "one", installation: "fixture", scope: "operator", publicKey };
  const b = { ...a, user: "two", publicKey: await rotateRecovery(secrets) };
  const change = (binding: RecoveryBinding, add = true) => changePin(bed.root, source, uid, binding, add);
  await expect(signingKey(secrets, a.publicKey)).rejects.toThrow();
  expect((await signingKey(secrets, b.publicKey)).extractable).toBeFalse();
  expect(await readFile(file, "utf8")).toBe(original);
  await change(a);
  await expect(changePin(bed.root, source, uid, b, true, original)).rejects.toThrow();
  await expect(change({ ...a, user: "two" })).rejects.toThrow();
  await change(b);
  const present = async (binding: RecoveryBinding) => pinned((await manifest(source, uid)).value, binding);
  expect(await present(a)).toBeTrue();
  expect(await present(b)).toBeTrue();
  await expect(change({ ...a, publicKey: b.publicKey })).rejects.toThrow();
  const data = bed.paths.root;
  const io = { ...cliIo(), home: bed.root };
  const monitor = rpeService("monitor-" + sha256(data).slice(0, 32), io.env, io.home);
  const fileOfConsent = join(operationRoot(data), "allowed.json");
  await writeFile(fileOfConsent, JSON.stringify({ data, binding: a, uid, source, runtime: rpeService("example", io.env, io.home), monitor,
    journal: initializeJournal(data, publicKey) }));
  const deny = async (user: string) => {
    const selected = withdraw(bed.paths, io, user);
    return selected ? exclusive(data, "deny", () => revoke(bed.paths, bed.config(), io, selected)) : false;
  };
  await expect(deny("two")).rejects.toThrow();
  expect(await present(a)).toBeTrue();
  await secrets.write(RECOVERY_KEY, firstKey);
  const run = () => runCli(["deny", "--recovery", "--data", data, "--user", "one"], io, { version: "fixture" });
  await exclusive(data, "recovery", async () => {
    expect(await run()).toBe(1);
    expect(await Bun.file(fileOfConsent).exists()).toBeFalse();
    expect(await Bun.file(join(operationRoot(data), "revoked.json")).exists()).toBeTrue();
  });
  const originalSelection = withdraw(bed.paths, io, "one")!;
  const stopped = Promise.withResolvers<void>();
  const disarmed = awaitMonitorRemoval(data, originalSelection, stopped.promise, 10);
  await expect(awaitMonitorRemoval(data, { ...originalSelection, binding: b }, stopped.promise, 10)).rejects.toThrow();
  expect(await Promise.race([disarmed.then(() => "exited"), Bun.sleep(15).then(() => "waiting")])).toBe("waiting");
  stopped.resolve();
  await disarmed;
  const wedged = await takeFolderLock(data, "serve", { waitMs: 0 });
  try {
    expect(await run()).toBe(1);
    expect(await secrets.read(RECOVERY_KEY)).not.toBeNull();
  } finally { wedged.release(); }
  const originalPins = await readFile(file, "utf8");
  await rm(file);
  expect(await run()).toBe(1);
  expect(await secrets.read(RECOVERY_KEY)).toBeNull();
  await writeFile(file, originalPins);
  expect(await deny("one")).toBeTrue();
  expect(await deny("one")).toBeFalse();
  expect(await secrets.read(RECOVERY_KEY)).toBeNull();
  expect(await present(a)).toBeFalse();
  expect(await present(b)).toBeTrue();
  const fresh = { ...a, publicKey: await rotateRecovery(secrets) };
  await change(fresh);
  const replacement = { ...originalSelection, binding: fresh, journal: initializeJournal(data, fresh.publicKey) };
  await writeFile(fileOfConsent, JSON.stringify(replacement));
  const stale = () => exclusive(data, "deny", () => revoke(bed.paths, bed.config(), io, originalSelection));
  await expect(stale()).rejects.toThrow();
  expect(() => stillWithdrawn(data, originalSelection)).toThrow();
  expect(() => stillWithdrawn(data, null)).toThrow();
  expect(await present(fresh)).toBeTrue();
  expect(await present(b)).toBeTrue();
  expect(await secrets.read(RECOVERY_KEY)).toMatchObject({ publicKey: fresh.publicKey });
  // A withdrawal can also select an enrollment between pin and publication.
  await rename(fileOfConsent, stagingFile(data));
  const retry = withdraw(bed.paths, io, "one")!;
  expect(await Bun.file(stagingFile(data)).exists()).toBeFalse();
  expect(await Bun.file(fileOfConsent).exists()).toBeFalse();
  await expect(stale()).rejects.toThrow();
  await expect(exclusive(data, "remove", () => revoke(bed.paths, bed.config(), io,
    { ...retry, journal: originalSelection.journal }))).rejects.toThrow();
  expect(await present(fresh)).toBeTrue();
  expect(await secrets.read(RECOVERY_KEY)).toMatchObject({ publicKey: fresh.publicKey });
  expect(await deny("one")).toBeTrue();
  expect(await present(fresh)).toBeFalse();
  expect(await present(b)).toBeTrue();
  await expect(signingKey(secrets, b.publicKey)).rejects.toThrow();
  await writeFile(file, original);
  expect(await present(b)).toBeFalse();
  await rm(file);
  await symlink(source, file);
  await expect(change(b)).rejects.toThrow();
  expect(await readFile(source, "utf8")).toBe("fixture");
});

test("Down rejects replacement of the selected approval or unit before it gets the lock", async () => {
  const data = bed.paths.root;
  const io = { ...cliIo(), home: bed.root };
  const uid = process.getuid!();
  const runtime = rpeService("fixture", io.env, io.home);
  const monitor = rpeService("monitor-" + sha256(data).slice(0, 32), io.env, io.home);
  const text = rpeUnitText({ data, name: runtime.name, bun: process.execPath, memory: "1G",
    startLimit: { tries: 5, windowMs: 60000 }, restartWait: 2 });
  const secrets = new SecretsFile(bed.paths.secrets);
  const make = async () => {
    const publicKey = await rotateRecovery(secrets);
    const binding = { user: "fixture", publicKey };
    await writeFile(consentFile(data), JSON.stringify({ data, uid, bun: process.execPath, binding, runtime, monitor,
      journal: initializeJournal(data, publicKey) }));
    return publicKey;
  };
  await mkdir(join(runtime.file, ".."), { recursive: true });
  await writeFile(runtime.file, text);
  let key = await make();
  let reads = 0;
  const actions: string[] = [];
  const fake = spyOn(platform, "localManager").mockReturnValue(async args => {
    if (args[0] !== "show") actions.push(args.join(" "));
    reads++;
    // The second administrator completes revocation and pairs again.
    if (reads === 1) {
      await rm(deniedFile(data));
      key = await make();
    } else {
      await rm(runtime.file);
      await writeFile(runtime.file, text);
    }
    return { code: 0, err: "", out: "Id=" + runtime.unit };
  });
  try {
    for (const attempt of [1, 2]) {
      expect(await runCli(["down", "--data", data], io, { version: "fixture" })).toBe(1);
      expect(reads).toBe(attempt);
      expect(actions).toEqual([]);
      expect(await readFile(runtime.file, "utf8")).toBe(text);
      expect(await secrets.read(RECOVERY_KEY)).toMatchObject({ publicKey: key });
      expect(JSON.parse(await readFile(attempt === 1 ? consentFile(data) : deniedFile(data), "utf8")).binding.publicKey).toBe(key);
    }
  } finally { fake.mockRestore(); }
});

// Lumiverse appends these fields to the installed manifest when available.
function hostFields() {
  return {
    frontend_cache_key: newId(), frontend_widget_cache_key: newId(), frontend_assets_cache_key: newId(),
    frontend_assets_entry: "dist/frontend.js", frontend_assets_widget_entry: "dist/widget.js",
  };
}

const manifestChanges = [
  { unexpected: true }, { frontend_assets_extra: true }, { permissions: [] }, { version: "other" }, { rpeRecovery: [] },
  { entry_frontend_widget: "different" }, { metadata: { frontend_cache_key: "nested" } },
];

test("the authenticated account, installation ownership, status and grants must agree", async () => {
  const config = bed.config();
  const user = config.lumiverse.user!;
  const secrets = new SecretsFile(bed.paths.secrets);
  await secrets.write(SIGN_IN_PART, { user, username: "fixture", token: newId(), savedAt: 1 });
  const extension = { identifier: "lumi_rp_engine", id: "fixture", enabled: true, status: "running",
    metadata: { install_scope: "user", installed_by_user_id: user },
    granted_permissions: ["interceptor", "generation_parameters", "generation", "cors_proxy", "ui_panels"] };
  let account = user;
  let entries = [extension];
  const disk = JSON.parse(await readFile(join(import.meta.dir, "../../spindle.json"), "utf8"));
  let live = { ...disk };
  const io = { ...cliIo(), fetch: async (url: string) => Response.json(url.endsWith("get-session") ? { user: { id: account } } :
    url.endsWith("/manifest") ? live : { extensions: entries }) };
  const check = () => installation(bed.paths, config, io, user, disk);
  expect((await check()).installation).toBe("fixture");
  live = { ...disk, frontend_cache_key: "one", frontend_widget_cache_key: "two" };
  expect((await check()).installation).toBe("fixture");
  for (const change of manifestChanges) {
    live = { ...disk, ...hostFields(), ...change };
    await expect(check()).rejects.toThrow("Cannot verify the installed manifest.");
  }
  live = { ...disk, ...hostFields() };
  expect((await check()).installation).toBe("fixture");
  expect(manifestShape(live)).toBe(manifestShape(disk));
  expect(manifestShape({ ...live, frontend_assets_extra: true })).not.toBe(manifestShape(disk));
  live = { ...disk, frontend_widget_cache_key: "three" };
  expect(await check()).toEqual({ base: config.lumiverse.url!, user, scope: "user", installation: "fixture" });
  account = "second";
  await expect(check()).rejects.toThrow();
  account = user;
  entries = [extension, extension];
  await expect(check()).rejects.toThrow();
  entries = [extension];
  extension.metadata.installed_by_user_id = "second";
  await expect(check()).rejects.toThrow();
  extension.metadata.installed_by_user_id = user;
  extension.enabled = false;
  await expect(check()).rejects.toThrow();
  extension.enabled = true;
  extension.granted_permissions.pop();
  await expect(check()).rejects.toThrow();
});

test("the owner socket verifies the main-loop pulse and the TCP listener cannot reach recovery", async () => {
  const original = process.env.INVOCATION_ID;
  const invocation = newId();
  process.env.INVOCATION_ID = invocation;
  try {
    const app = await bed.open();
    const running = await app.start();
    const id = newId();
    const pulse = JSON.parse(await readFile(pulseFile(bed.paths.root), "utf8"));
    expect(pulse.invocation).toBe(invocation);
    expect(pulse.sequence).toBeGreaterThan(0);
    expect(await control(bed.paths.root, 3000, "ready", id)).toMatchObject({ invocation, id, boot: pulse.boot, work: "unknown" });
    expect((await fetch(running.loopback + controlPath, { method: "POST", headers: { "x-id": id, "x-operation": "rotate" } })).ok).toBeFalse();
    await expect(control(bed.paths.root, 3000, "rotate")).rejects.toThrow();
    const secrets = new SecretsFile(bed.paths.secrets);
    expect(await secrets.read(RECOVERY_KEY)).toBeNull();
    await exclusive(bed.paths.root, "enroll", async () => {
      const { publicKey } = await control(bed.paths.root, 3000, "rotate") as { publicKey: string };
      expect((await signingKey(secrets, publicKey)).extractable).toBeFalse();
    });
    const data = bed.paths.root;
    const part = await secrets.read(RECOVERY_KEY) as { publicKey: string };
    const revoked = { data, binding: { publicKey: part.publicKey }, journal: initializeJournal(data, part.publicKey) };
    await writeFile(deniedFile(data), JSON.stringify(revoked));
    const stale = await exclusive(data, "deny", async () => eraseId(data, part.publicKey));
    await exclusive(data, "deny", async () => {
      await expect(control(data, 3000, "erase", stale)).rejects.toThrow();
      const token = eraseId(data, part.publicKey);
      await writeFile(deniedFile(data), JSON.stringify({ ...revoked, journal: initializeJournal(data, part.publicKey) }));
      await expect(control(data, 3000, "erase", token)).rejects.toThrow();
      expect(await secrets.read(RECOVERY_KEY)).toMatchObject({ publicKey: part.publicKey });
      await control(data, 3000, "erase", eraseId(data, part.publicKey));
    });
    expect(await secrets.read(RECOVERY_KEY)).toBeNull();
    await app.close();
    await expect(control(bed.paths.root, 3000, "ready", id)).rejects.toThrow();
  } finally {
    if (original === undefined) delete process.env.INVOCATION_ID;
    else process.env.INVOCATION_ID = original;
  }
});

test("the barrier closes before the final count and never turns an unproved result into idle", async () => {
  const builds = new Builds({ version: "fixture", file: null, log: lineLog(() => {}) });
  expect(await builds.recoveryWork()).toBe("unknown");
  builds.recoveryActivity(async () => "idle");
  const hold = { id: newId(), until: Date.now() + 10000 };
  let busy = 0;
  builds.counts(async () => {
    expect(builds.barred).toBeTrue();
    return busy;
  });
  expect(await builds.recoveryWork(hold)).toBe("idle");
  builds.release(newId());
  expect(builds.barred).toBeTrue();
  builds.release(hold.id);
  expect(builds.barred).toBeFalse();
  busy = 1;
  expect(await builds.recoveryWork(hold)).toBe("busy");
  builds.close();
  expect(await builds.recoveryWork(hold)).toBe("unknown");
});

function running(): Sample {
  const pulse = { sequence: 1, pid: 22, boot: newId(), invocation: newId(), build: "test", target: "fixture" };
  return { ...pulse, pulse, state: "running", ready: { ...pulse, work: "idle", updating: false }, maintenance: "none" };
}

test("a stationary pulse and failed readiness need continuous loss after startup and suspension", () => {
  const config = bed.config();
  const history = new HealthHistory(config);
  const current = running();
  const at = (time: number) => history.observe(current, false, time, time);
  expect(at(0).action).toBeNull();
  current.pulse!.sequence++;
  expect(at(2000).action).toBe("restart");
  current.ready!.work = "busy";
  expect(at(3000).action).toBeNull();
  current.ready = undefined;
  current.issue = "timeout";
  expect(at(4000).action).toBeNull();
  for (let n = 1; n <= 3; n++) expect(at(4000 + n * 9000).action).toBeNull();
  expect(at(35000).action).toBe("interrupt");
  expect(at(100000).action).toBeNull();
  current.maintenance = "backup";
  expect(at(101000).action).toBeNull();
  current.maintenance = "none";
  current.pulse!.invocation = newId();
  expect(at(102000).heartbeat).toBe("unknown");
  const unit = monitorUnit(bed.root, "/bin/bun", config, 3, 60000);
  expect(unit.text).toContain("MemoryMax=512M");
  expect(unit.text).not.toContain("Watchdog");
  expect(unit.command).toContain("--monitor");
});

test("outages without a prior advancing and answering boot never offer interruption", () => {
  for (const cause of ["pulse", "control", "startup", "timeout"] as const) {
    const history = new HealthHistory(bed.config());
    const sample = running();
    sample.ready = undefined;
    sample.issue = cause;
    if (cause === "pulse" || cause === "startup") {
      sample.pulse = undefined;
      sample.state = "starting";
    }
    for (let t = 0; t <= 60000; t += 3000) {
      const view = history.observe(sample, false, t, t);
      expect(view.action).toBeNull();
      expect(view.issue).toBe(cause === "timeout" ? "unverified" : cause);
    }
  }
});

const burst = { startTries: 2, startWindowMs: 60000 };
function fixture() {
  const config = bed.config();
  config.service.heartbeatMs = 5;
  config.service.managerStopMs = 60;
  config.commandLine.startMs = 80;
  const state = { current: { ...running(), state: "stopped" as Sample["state"], pulse: undefined, ready: undefined } as Sample,
    allowed: true, executions: 0, session: true };
  const publicKey = newId() + newId();
  const manager: Manager = {
    data: bed.paths.root, config, user: "one", publicKey, journal: initializeJournal(bed.paths.root, publicKey),
    authorized: () => state.allowed && state.session,
    allowed: async () => state.allowed,
    activeSession: async () => state.session ? "active" : "inactive",
    sample: async () => {
      if (state.current.pulse) state.current.pulse.sequence++;
      return structuredClone(state.current);
    },
    release: async () => {},
    async execute() {
      state.executions++;
      state.current = running();
      return { invocation: state.current.invocation };
    },
    fallback: async () => false,
  };
  return { manager, state };
}

test("confirmation is exclusive, lost reply rejoins after monitor restart, cooldown blocks another action", async () => {
  const { manager, state } = fixture();
  const service = new LocalRecovery(manager, burst);
  const observed = await service.observe();
  expect(observed.action).toBe("start");
  const request = { id: newId(), observed, action: "start" as const, expires: Date.now() + 10000, admit: async () => true };
  expect(await service.activeSession("other")).toBe("inactive");
  state.session = false;
  expect(await service.perform(request)).toBe("refused");
  state.session = true;
  expect(await service.perform({ ...request, expires: 0 })).toBe("refused");
  await exclusive(manager.data, "backup", async () => {
    expect((await service.observe()).maintenance).toBe("backup");
    expect(await service.perform(request)).toBe("refused");
  });
  expect(await service.perform(request)).toBe("refused");
  request.observed = await service.observe();
  const duplicate = await Promise.all([service.perform(request), service.perform(request)]);
  expect(duplicate).toContain("pending");
  await service.settled();
  expect(state.executions).toBe(1);
  expect(await service.outcome(request.id)).toBe("recovered");
  expect((await service.observe()).action).toBeNull();
  await service.close();
  const reopened = new LocalRecovery(manager, burst);
  expect(await reopened.perform(request)).toBe("recovered");
  expect(state.executions).toBe(1);
  await reopened.close();
});

test("an interrupted intent is ambiguous, never replayed even after the lock releases", async () => {
  const { manager, state } = fixture();
  const service = new LocalRecovery(manager, burst);
  const journal = new Journal(manager.data, manager.publicKey, manager.journal, 10);
  const id = newId();
  journal.record(id, state.current);
  journal.close();
  expect(await service.outcome(id)).toBe("unknown");
  expect(await service.outcome(newId())).toBeNull();
  expect((await service.observe()).action).toBeNull();
  expect(state.executions).toBe(0);
  await service.close();
});

test("withdrawal after dispatch closes admissions but leaves the verified result durable", async () => {
  const { manager, state } = fixture();
  const service = new LocalRecovery(manager, burst);
  const execute = manager.execute;
  manager.execute = async (action, admission) => {
    const completed = await execute(action, admission);
    state.allowed = false;
    return completed;
  };
  manager.returning = async () => true;
  const id = newId();
  const observed = await service.observe();
  expect(await service.perform({ id, observed, action: "start", expires: Date.now() + 10000, admit: async () => true })).toBe("pending");
  await service.close();
  const next = new LocalRecovery(manager, burst);
  expect(await next.outcome(id)).toBe("recovered");
  expect(state.executions).toBe(1);
  await next.close();
});

test("a manager timeout cannot count as a new boot or be retried", async () => {
  const { manager, state } = fixture();
  manager.execute = async () => { state.executions++; return "unknown"; };
  const service = new LocalRecovery(manager, burst);
  const observed = await service.observe();
  const request = { id: newId(), observed, action: "start" as const, expires: Date.now() + 1000, admit: async () => true };
  expect(await service.perform(request)).toBe("pending");
  await service.settled();
  expect(await service.perform(request)).toBe("unknown");
  expect(state.executions).toBe(1);
  await service.close();
});

test("a late busy transition, a changed invocation or withdrawal invalidates a confirmed restart", async () => {
  for (const cause of ["busy", "invocation", "deny", "login"]) {
    const { manager, state } = fixture();
    state.current = running();
    const service = new LocalRecovery(manager, burst);
    await service.observe();
    const observed = await service.observe();
    expect(observed.action).toBe("restart");
    let calls = 0;
    const id = newId();
    const sample = manager.sample;
    manager.sample = async hold => {
      if (cause === "busy") state.current.ready!.work = "busy";
      if (cause === "invocation") state.current = running();
      return sample(hold);
    };
    const result = await service.perform({ id, observed, action: "restart", expires: Date.now() + 10000,
      admit: async () => {
        calls++;
        if (cause === "deny") state.allowed = false;
        if (cause === "login") state.session = false;
        return true;
      },
    });
    expect(result).toBe("refused");
    await service.settled();
    expect(await service.outcome(id)).toBeNull();
    expect(state.executions).toBe(0);
    expect(calls).toBe(cause === "busy" || cause === "invocation" ? 0 : 1);
    await service.close();
  }
});

test("the final document check cannot transfer a hold or start to another generation", async () => {
  for (const cause of ["replacement", "epoch", "busy", "start", "statement", "target", "pid", "unit", "boot", "close"]) {
    const { manager, state } = fixture();
    const builds = new Builds({ version: "fixture", file: null, log: lineLog(() => {}) });
    builds.recoveryActivity(() => "idle" as const);
    const service = new LocalRecovery(manager, burst);
    const id = newId();
    const action = cause === "start" ? "start" : "restart";
    if (action === "restart") state.current = running();
    const sample = manager.sample;
    let open = true;
    let until: number | undefined;
    manager.sample = async hold => {
      const next = await sample(hold);
      if (hold && next.ready) {
        until ??= hold.until;
        expect(hold).toMatchObject({ id, until });
        next.ready.work = await builds.recoveryWork(hold);
        if (cause === "close" && admitted) open = false;
      }
      return next;
    };
    let admitted = false;
    try {
      await service.observe();
      const observed = await service.observe();
      expect(observed.action).toBe(action);
      expect(await service.perform({ id, action, observed, expires: Date.now() + 10000, valid: () => open, admit: async () => {
        admitted = true;
        if (cause === "replacement" || cause === "start") state.current = running();
        if (cause === "busy") builds.recoveryActivity(() => "busy" as const);
        if (cause === "epoch") builds.admitted();
        if (cause === "statement" || cause === "target" || cause === "unit") state.current[cause] = newId();
        if (cause === "pid") state.current.pid++;
        if (cause === "boot") state.current.pulse!.boot = newId();
        return true;
      } })).toBe("refused");
      expect(admitted).toBeTrue();
      expect(state.executions).toBe(0);
      expect(await service.outcome(id)).toBeNull();
    } finally { builds.close(); await service.close(); }
  }
});

test("restart admits once under a barrier and verifies a different known-good build after return", async () => {
  const { manager, state } = fixture();
  state.current = running();
  const id = newId();
  const sample = manager.sample;
  let held = false;
  manager.sample = async hold => {
    if (hold) held = hold.id === id && hold.until > Date.now();
    return sample(hold);
  };
  manager.release = async released => { if (released === id) held = false; };
  manager.execute = async command => {
    expect(command).toBe("restart");
    expect(held).toBeTrue();
    state.executions++;
    state.current = running();
    state.current.build = state.current.pulse!.build = state.current.ready!.build = "previous";
    return { invocation: state.current.invocation };
  };
  manager.fallback = async (from, to) => from === "test" && to === "previous";
  const service = new LocalRecovery(manager, burst);
  await service.observe();
  const observed = await service.observe();
  expect(await service.perform({ id, observed, action: "restart", expires: Date.now() + 10000, admit: async () => held })).toBe("pending");
  await service.settled();
  expect(held).toBeFalse();
  expect(await service.outcome(id)).toBe("fallback");
  expect(state.executions).toBe(1);
  await service.close();
});

test("an unrelated automatic boot cannot prove that a lost manager request ran", async () => {
  const { manager } = fixture();
  manager.execute = async () => { state.current = running(); return "unknown"; };
  const state = { current: await manager.sample() };
  manager.sample = async () => {
    if (state.current.pulse) state.current.pulse.sequence++;
    return structuredClone(state.current);
  };
  const service = new LocalRecovery(manager, burst);
  const observed = await service.observe();
  const id = newId();
  try {
    await service.perform({ id, action: "start", observed, expires: Date.now() + 10000, admit: async () => true });
    await service.settled();
    expect(await service.outcome(id)).toBe("unknown");
  } finally { await service.close(); }
});

test("reopening checks the exact enrollment, independent intent list and receipt table", async () => {
  for (const loss of ["missing", "table", "rows", "generation", "list"]) {
    const { manager, state } = fixture();
    const ref = manager.journal;
    const journal = new Journal(manager.data, manager.publicKey, ref, 10);
    journal.record(newId(), state.current);
    journal.close();
    const stem = join(operationRoot(manager.data), "operations-" + ref.generation);
    if (loss === "missing") await rm(stem + ".db");
    else if (loss === "list") await rm(stem + ".ids");
    else {
      const db = new Database(stem + ".db");
      try {
        db.run(loss === "generation" ? "UPDATE enrollment SET generation='other'" :
          loss === "table" ? "DROP TABLE receipts" : "DELETE FROM receipts");
      } finally { db.close(); }
    }
    expect(() => new LocalRecovery(manager, burst)).toThrow();
    if (loss === "missing") expect(await Bun.file(stem + ".db").exists()).toBeFalse();
  }
});

test("absence needs the lock and completion survives monitor loss before return verification", async () => {
  const { manager, state } = fixture();
  const service = new LocalRecovery(manager, burst);
  const other = new LocalRecovery(manager, burst);
  const id = newId();
  await exclusive(manager.data, "recovery", async () => {
    await expect(other.outcome(id)).rejects.toThrow();
    const journal = new Journal(manager.data, manager.publicKey, manager.journal, 10);
    try {
      journal.record(id, state.current);
      expect(await other.outcome(id)).toBe("pending");
      state.current = running();
      journal.completed(id, state.current.invocation);
    } finally { journal.close(); }
  });
  await service.close();
  expect(await other.outcome(id)).toBe("recovered");
  expect(state.executions).toBe(0);
  await other.close();
});

test("a reopened completion cannot lend its invocation to a different PID", async () => {
  const { manager, state } = fixture();
  const id = newId();
  const journal = new Journal(manager.data, manager.publicKey, manager.journal, 10);
  journal.record(id, state.current);
  state.current = running();
  journal.completed(id, state.current.invocation, state.current.pid + 1);
  journal.close();
  const service = new LocalRecovery(manager, burst);
  try {
    expect(await service.outcome(id)).toBe("unknown");
    expect(state.executions).toBe(0);
  } finally { await service.close(); }
});

test("status polling cannot consume a cold receipt's pulse history", async () => {
  const { manager, state } = fixture();
  const id = newId();
  const journal = new Journal(manager.data, manager.publicKey, manager.journal, 10);
  journal.record(id, state.current);
  state.current = running();
  journal.completed(id, state.current.invocation);
  journal.close();
  const service = new LocalRecovery(manager, burst);
  const sample = manager.sample;
  let polling = false;
  let polls = 0;
  manager.sample = async hold => {
    if (!polling) {
      polling = true;
      try {
        expect((await service.observe()).action).toBeNull();
        polls++;
      } finally { polling = false; }
    }
    return sample(hold);
  };
  try {
    expect(await service.outcome(id)).toBe("recovered");
    expect(polls).toBeGreaterThan(2);
    expect(state.executions).toBe(0);
  } finally { await service.close(); }
});

test("an invocation replaced during return or fallback verification never earns the receipt", async () => {
  for (const cause of ["return", "fallback", "target", "statement", "pid", "unit", "boot"]) {
    const { manager, state } = fixture();
    const service = new LocalRecovery(manager, burst);
    const id = newId();
    const execute = manager.execute;
    manager.execute = async (command, admission) => {
      const result = await execute(command, admission);
      if (cause === "fallback") state.current.build = state.current.ready!.build = state.current.pulse!.build = "earlier";
      return result;
    };
    manager.fallback = async () => { state.current = running(); return true; };
    manager.returning = async () => {
      if (cause === "return") state.current = running();
      if (cause === "target" || cause === "statement" || cause === "unit") state.current[cause] = newId();
      if (cause === "pid") state.current.pid++;
      if (cause === "boot") state.current.pulse!.boot = newId();
      return true;
    };
    try {
      const observed = await service.observe();
      expect(await service.perform({ id, observed, action: "start", expires: Date.now() + 10000, admit: async () => true })).toBe("pending");
      await service.settled();
      expect(await service.outcome(id)).toBe("unknown");
      expect(state.executions).toBe(1);
    } finally { await service.close(); }
  }
});

async function managedProof() {
  const data = bed.paths.root;
  const service = rpeService("example", {}, bed.root);
  const config = bed.config();
  const text = "Restart=always\n";
  const statement = "fixture";
  await mkdir(join(service.file, ".."), { recursive: true });
  await mkdir(appCopyPlaces(data).current, { recursive: true });
  await writeFile(service.file, text);
  await writeFile(join(appCopyPlaces(data).current, STATEMENT_FILE), statement);
  config.commandLine.askEveryMs = 1;
  const evidence = { statement: sha256(statement), unit: sha256(JSON.stringify([service, text])) };
  const show = (invocation: string, pid: number, active: string, sub: string, job: string, restarts: number) => ({
    code: 0, err: "", out: ["Id=" + service.unit, "InvocationID=" + invocation, "MainPID=" + pid, "ActiveState=" + active,
      "SubState=" + sub, "Job=" + job, "NRestarts=" + restarts, "InactiveEnterTimestampMonotonic=1"].join("\n"),
  });
  return { data, service, config, evidence, show };
}

test("a failed service at its start limit needs the same stopped unit and a zero PID", async () => {
  const { service, config, evidence, show } = await managedProof();
  const sample: Sample = { ...evidence, state: "failed", generation: "1", invocation: "", pid: 0,
    target: "fixture", build: "test", maintenance: "none", issue: "limit" };
  const history = new HealthHistory(config);
  const observed = history.observe(sample, false, 1, 1);
  expect(permitted(observed)).toBe("start");
  expect(permitted({ ...observed, work: "busy" })).toBeNull();
  expect(history.observe({ ...sample, pid: 7 }, false, 2, 2).action).toBeNull();
  const failed = (pid: number) => async () => show("", pid, "failed", "failed", "", 0);
  expect(await arm(failed(0), service, "start", sample)).toBeDefined();
  await expect(arm(failed(7), service, "start", sample)).rejects.toThrow();
});

test("start must witness its own job on the activation and an unambiguous completion", async () => {
  const { data, service, config, evidence, show } = await managedProof();
  const invocation = newId();
  const sample: Sample = { ...evidence, state: "stopped", generation: "1", invocation: "", pid: 0, target: "fixture", build: "test", maintenance: "none" };
  const guard = await arm(async () => show("", 0, "inactive", "dead", "", 0), service, "start", sample);
  await expect(arm(async () => show(invocation, 17, "active", "running", "", 0), service, "start", sample)).rejects.toThrow();
  for (const condition of ["failed", "automatic", "no-op", "different", "missing", "replacement", "completed"]) {
    let probes = 0;
    let jobs = 0;
    const result = await submit(async args => {
      if (args[0] === "show") {
        if (probes++ === 0 && condition !== "no-op") return show(invocation, 0, "activating", "start-pre", condition === "different" ? "2" : "1", 0);
        return show(condition === "replacement" ? newId() : invocation, 71, "active", "running", "", condition === "automatic" ? 1 : 0);
      }
      jobs++;
      expect(args).toEqual(["--job-mode=fail", "--show-transaction", "--no-block", "start", service.unit]);
      return { code: condition === "failed" ? 1 : 0, err: condition === "missing" ? "" : "Enqueued anchor job 1 " + service.unit + "/start.", out: "" };
    }, service, config, data, { id: newId(), action: "start", until: Date.now() + 1000, sample, guard, valid: () => true });
    expect(jobs).toBe(1);
    expect(result).toEqual(condition === "completed" ? { invocation, pid: 71 } : "unknown");
  }
});

test("only the attributed cold start reaches a durable recovered receipt", async () => {
  const { data, service, evidence, show } = await managedProof();
  for (const witnessed of [true, false]) {
    const { manager, state } = fixture();
    const { config } = manager;
    config.commandLine.askEveryMs = 1;
    Object.assign(state.current, evidence, { generation: "1", invocation: "", pid: 0 });
    const next = { ...running(), ...evidence };
    let starting = false;
    const ctl = async (args: readonly string[]) => {
      if (args[0] !== "show") {
        expect(args).toEqual(["--job-mode=fail", "--show-transaction", "--no-block", "start", service.unit]);
        state.executions++;
        state.current = next;
        starting = witnessed;
        return { code: 0, out: "Enqueued anchor job 1 " + service.unit + "/start.", err: "" };
      }
      if (!state.executions) return show("", 0, "inactive", "dead", "", 0);
      if (starting) {
        starting = false;
        return show(next.invocation, 0, "activating", "start-pre", "1", 0);
      }
      return show(next.invocation, next.pid, "active", "running", "", 0);
    };
    manager.arm = (action, sample) => arm(ctl, service, action, sample);
    manager.execute = (_, admission) => submit(ctl, service, config, data, admission);
    const live = new LocalRecovery(manager, burst);
    const id = newId();
    const request = { id, observed: await live.observe(), action: "start" as const, expires: Date.now() + 10000, admit: async () => true };
    try {
      expect(await live.perform(request)).toBe("pending");
      await live.settled();
    } finally { await live.close(); }
    const reopened = new LocalRecovery(manager, burst);
    try {
      expect(await reopened.perform(request)).toBe(witnessed ? "recovered" : "unknown");
      expect(state.executions).toBe(1);
    } finally { await reopened.close(); }
  }
});

test("graceful exit is local to the same owner, hold epoch, deadline, statement and boot", async () => {
  const original = process.env.INVOCATION_ID;
  process.env.INVOCATION_ID = newId();
  const { data, service, config, evidence, show } = await managedProof();
  const next = newId();
  try {
    const app = await bed.open();
    await app.start();
    const runtime = app.runtime!;
    const pulse = runtime.identity();
    const sample: Sample = { ...pulse, ...evidence, state: "running", pulse, maintenance: "none" };
    await writeFile(consentFile(data), JSON.stringify({ runtime: service, target: pulse.target }));
    await rotateRecovery(new SecretsFile(bed.paths.secrets));
    app.builds.recoveryActivity(() => "idle" as const);
    let stops = 0;
    runtime.onRecoveryStop(() => { stops++; });
    await exclusive(data, "recovery", async () => {
      const ask = (op: "hold" | "recheck" | "exit", id: string, until: number) => control(data, 3000, op, id, until);
      const until = Date.now() + 10000;
      const first = newId();
      expect(await ask("hold", first, until)).toMatchObject({ work: "idle" });
      const stale = exitId(data, first, until, pulse, sample);
      app.builds.admitted();
      await expect(ask("recheck", first, until)).rejects.toThrow();
      await expect(ask("exit", stale, until)).rejects.toThrow();
      await control(data, 3000, "release", first);
      const id = newId();
      expect(await ask("hold", id, until)).toMatchObject({ work: "idle" });
      expect(await ask("recheck", id, until)).toMatchObject({ work: "idle" });
      const proof = exitId(data, id, until, pulse);
      await expect(ask("exit", proof, until + 1)).rejects.toThrow();
      await expect(ask("exit", exitId(data, id, until, { ...pulse, boot: newId() }), until)).rejects.toThrow();
      await writeFile(join(appCopyPlaces(data).current, STATEMENT_FILE), "changed");
      await expect(ask("exit", proof, until)).rejects.toThrow();
      await writeFile(join(appCopyPlaces(data).current, STATEMENT_FILE), "fixture");
      expect(stops).toBe(0);
      let polls = 0;
      const result = await submit(async args => {
        expect(args[0]).toBe("show");
        return polls++ ? show(next, 33, "active", "running", "", 2) : show(pulse.invocation, 0, "activating", "auto-restart", "", 1);
      }, service, config, data, { id, until, action: "restart", sample, guard: { restarts: 1, close() {} }, valid: () => true });
      expect(result).toEqual({ invocation: next, pid: 33 });
      expect(stops).toBe(1);
      await expect(ask("exit", exitId(data, id, until, pulse), until)).rejects.toThrow();
    });
  } finally {
    if (original === undefined) delete process.env.INVOCATION_ID;
    else process.env.INVOCATION_ID = original;
  }
});

test("interruption needs the original pinned handle and a still stationary pulse", async () => {
  const { data, service, config, evidence, show } = await managedProof();
  const sample = { ...running(), ...evidence, ready: undefined, issue: "timeout" as const };
  const pulse = sample.pulse!;
  let interrupts = 0;
  const request: Dispatch = { id: newId(), until: Date.now() + 1000, sample, action: "interrupt", valid: () => true,
    guard: { restarts: 0, close() {}, interrupt() { interrupts++; return true; } } };
  const next = newId();
  for (const mode of ["pulse", "boot", "lost", "unrelated", "completed"]) {
    let polls = 0;
    await writeFile(pulseFile(data), JSON.stringify({ ...pulse, sequence: mode === "pulse" ? 9 : pulse.sequence, boot: mode === "boot" ? newId() : pulse.boot }));
    const result = await submit(async args => {
      expect(args[0]).toBe("show");
      if (polls++ === 0 && mode === "completed") return show(pulse.invocation, 0, "activating", "auto-restart", "", 0);
      return show(next, 57, "active", "running", "", 1);
    }, service, config, data, mode === "lost" ? { ...request, guard: { restarts: 0, close() {} } } : request);
    expect(result).toEqual(mode === "completed" ? { invocation: next, pid: 57 } : mode === "unrelated" ? "unknown" : "refused");
  }
  expect(interrupts).toBe(2);
});

test("the real admission and protocol honor cancellation through dispatch and sign rejoined results", async () => {
  for (const change of ["grant", "document", "registration", "local", "lost-reply"]) {
    const { manager, state } = fixture();
    const signer = new SecretsFile(bed.paths.secrets);
    manager.publicKey = await rotateRecovery(signer);
    manager.journal = initializeJournal(manager.data, manager.publicKey);
    const secret = await signingKey(signer, manager.publicKey);
    const service = new LocalRecovery(manager, burst);
    const route: RecoveryRoute = { user: manager.user, publicKey: manager.publicKey, base: "https://example.invalid",
      scope: "operator", installation: "fixture", worker: newId(), epoch: newId(), monitor: newId() };
    let grant = true;
    const checks = { authority: async () => grant ? null : "permission" as const, connected: async () => true, now: Date.now };
    const protocol = new RecoveryProtocol(route, service, checks);
    const document = newId();
    const pair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const key = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
    const id = newId();
    const observed = await service.observe();
    const prepared = await protocol.handle(document, { rid: newId(), key, command: {
      op: "prepare", action: "start", id, revision: observed.revision, boot: null, worker: route.worker,
    } });
    if (prepared.kind !== "prepared") throw new Error();
    const sample = manager.sample;
    manager.sample = async hold => {
      const result = await sample(hold);
      if (change === "grant") grant = false;
      if (change === "document") protocol.drop(document);
      if (change === "registration") protocol.drop();
      if (change === "local") state.allowed = false;
      return result;
    };
    const execute = manager.execute;
    manager.execute = (command, admission) => {
      const reply = execute(command, admission);
      protocol.drop();
      return reply;
    };
    const { challenge } = prepared;
    await protocol.handle(document, { rid: newId(), key, command: {
      op: "confirm", id, challenge: challenge.nonce, proof: await signRecovery(pair.privateKey, challenge),
    } });
    await service.settled();
    await service.close();
    const reopened = new LocalRecovery(manager, burst);
    const next = { ...route, worker: newId(), monitor: newId(), epoch: newId() };
    const fresh = new RecoveryProtocol(next, reopened, checks);
    const request = { rid: newId(), key, command: { op: "outcome", id } } as const;
    const result = await fresh.handle(document, request);
    const body: RecoveryAnswer = { kind: "answer", result, document, route: next, request };
    expect(await verifyRecovery(route.publicKey, body, await signRecovery(secret, body))).toBeTrue();
    if (change === "lost-reply") expect(result).toEqual({ kind: "outcome", outcome: "recovered" });
    else expect(await reopened.outcome(id)).toBeNull();
    expect(state.executions).toBe(change === "lost-reply" ? 1 : 0);
    await reopened.close();
  }
});

test("removal resumes after disable only for the verified inactive unit and unchanged bytes", async () => {
  const unit = { name: "example", unit: "rpe-example.service", file: join(bed.root, "rpe-example.service") };
  const text = "invented managed fragment";
  await writeFile(unit.file, text);
  let pid = 27;
  const called: string[] = [];
  const ctl = async (args: readonly string[]) => {
    called.push(args[0]!);
    if (!await Bun.file(unit.file).exists()) return { code: 0, err: "", out:
      "Id=" + unit.unit + "\nLoadState=not-found\nFragmentPath=\nDropInPaths=\nJob=\nActiveState=inactive" };
    const out = ["Id=" + unit.unit, "LoadState=loaded", "FragmentPath=" + unit.file, "UnitFileState=disabled",
      "DropInPaths=", "NeedDaemonReload=no", "ExecStop=", "ExecStopPost=", "Job=", "MainPID=" + pid,
      "ActiveState=inactive", "SubState=dead"].join("\n");
    return { code: 0, err: "", out };
  };
  const remove = () => removeManaged(ctl, unit, text, async enabled => {
    expect(enabled).toBeFalse();
    return inspect(ctl, unit);
  });
  await expect(remove()).rejects.toThrow();
  pid = 0;
  await writeFile(unit.file, "other");
  await expect(remove()).rejects.toThrow();
  expect(await readFile(unit.file, "utf8")).toBe("other");
  await writeFile(unit.file, text);
  await remove();
  expect(await Bun.file(unit.file).exists()).toBeFalse();
  expect(called.filter(c => c !== "show")).toEqual(["daemon-reload"]);
});

test("verified source and runtime transitions preserve independent consent, two pins and a pending receipt", async () => {
  const data = bed.paths.root;
  const uid = process.getuid!();
  const p = appCopyPlaces(data);
  const repo = join(bed.root, "extensions/lumi_rp_engine/repo");
  const source = join(repo, "dist/rpe.js");
  const file = join(repo, "spindle.json");
  const base = JSON.parse(await readFile(join(import.meta.dir, "../../spindle.json"), "utf8"));
  const put = async (dir: string, build: string) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "rpe.js"), build);
    const statement = statementText(await statementOf(dir, build));
    await writeFile(join(dir, STATEMENT_FILE), statement);
    return sha256(statement);
  };
  const reset = async (version: string) => {
    await rm(repo, { force: true, recursive: true });
    const hash = await put(join(repo, "dist"), version);
    await writeFile(file, JSON.stringify({ ...base, version }));
    return hash;
  };
  const original = await reset("A");
  await put(p.current, "A");
  await writeFile(p.source, JSON.stringify({ file: source }));
  const unit = (folder: string, memory = "1G") => rpeUnitText({ name: "fixture", bun: process.execPath, data: folder,
    memory, startLimit: { tries: 3, windowMs: 60000 }, restartWait: 2, timeout: 30 });
  const setup = async (user: string, folder: string) => {
    await mkdir(operationRoot(folder), { recursive: true, mode: 0o700 });
    await mkdir(appCopyPlaces(folder).root, { recursive: true });
    await writeFile(appCopyPlaces(folder).source, JSON.stringify({ file: source }));
    const publicKey = newId() + newId();
    const binding = { base: "https://fixture.invalid", user, installation: "fixed", publicKey, scope: "operator" } as const;
    const runtime = { ...rpeService("fixture", {}, bed.root), file: join(folder, "runtime.service") };
    const c: Consent = { data: folder, source, uid, binding, device: "fixture", bun: process.execPath, manager: "fixed",
      target: "fixed", text: unit(folder), runtime, monitor: rpeService("watch", {}, bed.root), monitorText: "fixed",
      journal: initializeJournal(folder, publicKey), statement: original, build: "A", manifest: manifestShape(base),
      program: sha256("A"), executable: "fixed", repository: await repository(source) };
    await writeFile(runtime.file, c.text);
    await initializeInstallation(c);
    await writeFile(consentFile(folder), JSON.stringify(c));
    await changePin(bed.root, source, uid, binding, true);
    return c;
  };
  const first = await setup("first", data);
  const second = await setup("second", join(bed.root, "second"));
  const id = newId();
  const journal = new Journal(data, first.binding.publicKey, first.journal, 5);
  journal.record(id, running());
  journal.close();
  let instance = newId();
  const refresh = (c: Consent, hash: string, valid = true, fields: object = {}) => exclusive(c.data, "pin", async () =>
    refreshPin(c, bed.root, hash, { ...JSON.parse(await readFile(file, "utf8")), ...hostFields(), ...fields }, () => valid, instance));
  for (const change of manifestChanges) {
    await expect(refresh(first, original, true, change)).rejects.toThrow();
  }
  await refresh(first, original);
  await reset("A");
  await expect(refresh(first, original)).rejects.toThrow();
  instance = newId();
  await expect(verifyPin(first)).rejects.toThrow();
  await expect(refresh(first, original, false)).rejects.toThrow();
  await refresh(first, original);
  await refresh(second, original);
  await verifyPin(first);
  await verifyPin(second);
  const next = await reset("B");
  instance = newId();
  await expect(refresh(first, original)).rejects.toThrow();
  await expect(refresh({ ...first, binding: { ...first.binding, installation: "replacement" } }, next)).rejects.toThrow();
  expect((await manifest(source, uid)).value.rpeRecovery).toBeUndefined();
  await refresh(second, next);
  await refresh(first, next);
  await verifyPin(first);
  await verifyPin(second);
  expect((await approvedRuntime(first)).build).toBe("A");
  await rename(p.current, p.knownGood);
  await put(p.current, "B");
  const text = unit(data, "768M");
  await writeFile(first.runtime.file, text);
  await writeFile(p.swapped, JSON.stringify({ from: "A", to: "B", starts: 0, at: Date.now() }));
  await expect(approvedRuntime(first)).rejects.toThrow();
  await exclusive(data, "update", () => recordRecoverySwap(data, next, text));
  expect(await approvedRuntime(first)).toMatchObject({ build: "B", text, failed: null });
  await rm(p.current, { recursive: true });
  await rename(p.knownGood, p.current);
  await writeFile(first.runtime.file, first.text);
  await rm(p.swapped);
  await expect(approvedRuntime(first)).rejects.toThrow();
  await writeFile(p.fellBack, JSON.stringify({ from: "B", to: "A", starts: 3, at: Date.now() }));
  // A plausible fallback notice alone cannot promote an unconfirmed copy.
  await expect(approvedRuntime(first)).rejects.toThrow();
  await exclusive(data, "update", () => restoreRecoverySwap(data, original, first.text));
  expect((await approvedRuntime(first)).failed).toBeNull();
  await verifyPin(first);
  await verifyPin(second);
  const reopened = new Journal(data, first.binding.publicKey, first.journal, 5);
  expect(reopened.read(id)?.result).toBe("pending");
  reopened.close();
  await writeFile(source, "unexpected");
  await expect(refresh(first, next)).rejects.toThrow();
  expect(await readFile(source, "utf8")).toBe("unexpected");
});

test("an ordinary Update restores a pin missed under the operation lock without replacing the enrolled monitor", async () => {
  const { paths } = bed;
  const data = paths.root, config = bed.config(), uid = process.getuid!(), bun = process.execPath;
  const repo = join(bed.root, "extensions/lumi_rp_engine/repo");
  const dir = join(repo, "dist"), source = join(dir, "rpe.js"), file = join(repo, "spindle.json");
  const base = await Bun.file(join(import.meta.dir, "../../spindle.json")).json();
  const build = async (id: string, version: string) => {
    for (const name of ["guidance", "guidance-harness", "ui/_runtime"]) await mkdir(join(dir, name), { recursive: true });
    const named = { series: "River", release: "Valley", build: "Birch", type: "alpha", version, commit: id.repeat(5) };
    await writeFile(join(dir, "ui/_runtime/identity.json"), JSON.stringify({ state: "verified", id,
      identity: { ...named, harness: { ...named, tag: "v" + version + "-alpha" } } }));
    await writeFile(source, id);
    const text = statementText(await statementOf(dir, id));
    await writeFile(join(dir, STATEMENT_FILE), text);
    await writeFile(file, JSON.stringify({ ...base, version }));
    return sha256(text);
  };
  const old = "aaaaaaaa", next = "bbbbbbbb";
  const original = await build(old, "2.3.4.5.01");
  await chmod(data, 0o700);
  await installCopy(data, source, 1);
  await copyBuild(source, dirname(platform.monitorFile(data)));
  const secrets = new SecretsFile(paths.secrets);
  const binding = { base: config.lumiverse.url!, user: OWNER, installation: "fixed", publicKey: await rotateRecovery(secrets), scope: "user" } as const;
  await secrets.write(SIGN_IN_PART, { user: OWNER, username: "fixture", token: newId(), savedAt: 1 });
  const runtime = rpeService("fixture", {}, bed.root);
  const monitor = rpeService("monitor-" + sha256(data).slice(0, 32), {}, bed.root);
  const st = await lstat(data, { bigint: true });
  const digest = platform.digest;
  const systemd = await Bun.file(platform.managerPath).exists();
  const manager = systemd ? await digest(platform.managerPath, 0) : sha256("manager");
  const c: Consent = { data, source, uid, binding, device: st.dev + "/" + st.ino, bun, manager, runtime, monitor,
    text: rpeUnitText({ name: runtime.name, bun, data, memory: "1G", startLimit: { tries: 3, windowMs: 60000 }, restartWait: 2, timeout: 30 }),
    monitorText: monitorUnit(data, bun, config, 3, 60000).text, target: target(config),
    journal: initializeJournal(data, binding.publicKey), statement: original, build: old, manifest: manifestShape(base),
    program: sha256(old), executable: await digest(bun, uid), repository: await repository(source) };
  await mkdir(dirname(runtime.file), { recursive: true });
  await writeFile(runtime.file, c.text);
  await writeFile(monitor.file, c.monitorText);
  await initializeInstallation(c);
  await writeFile(consentFile(data), JSON.stringify(c));
  await changePin(bed.root, source, uid, binding, true);
  await verifyPin(c);
  const copy = copyUpdate(data, source, async () => null);
  const hash = await build(next, "2.3.4.5.02");
  const other = { ...binding, publicKey: newId() + newId(), user: "another" };
  await changePin(bed.root, source, uid, other, true);
  const unpaired = await readFile(file, "utf8");
  const prior = { invocation: newId(), boot: newId(), pid: 10, target: c.target, build: old, sequence: 2 };
  const approval = await exclusive(data, "update", async () => {
    const snapshot = await recoverySnapshot(data, runtime, c.text, { build: old, hash: original }, c.target);
    await expect(exclusive(data, "pin", () => refreshPin(c, bed.root, hash, JSON.parse(unpaired), () => true, newId()))).rejects.toThrow();
    expect(await copy.fetch(hash)).toEqual({ build: next });
    await expectReturn(data, prior, next, hash, original);
    await copy.swapIn(old, next, 1, hash);
    await recordRecoverySwap(data, hash, c.text, snapshot);
    return snapshot!;
  });
  await finishReturn(data, { ...prior, build: next, invocation: newId(), boot: newId(), pid: 11 }, hash, () => copy.cameUp());
  await expect(verifyPin(c)).rejects.toThrow();
  const entry = { id: binding.installation as string, identifier: base.identifier, status: "running", enabled: true,
    metadata: { install_scope: "user", installed_by_user_id: OWNER }, granted_permissions: ALL };
  let reads = 0, account = OWNER, mismatch = false, replaced = false;
  const identity = join(dir, "ui/_runtime/identity.json");
  const io = { ...cliIo(), home: bed.root, async fetch(url: string) {
    if (url.endsWith("get-session")) return Response.json({ user: { id: account } });
    if (url.endsWith("/manifest")) {
      const disk = JSON.parse(await readFile(file, "utf8"));
      reads++;
      if (replaced && disk.rpeRecovery.length > 1) await writeFile(identity, "{}");
      return Response.json({ ...disk, ...hostFields(), ...(mismatch && disk.rpeRecovery.length > 1 && { unexpected: true }) });
    }
    return Response.json({ extensions: [entry] });
  } };
  const reconcile = async () => {
    const stub = systemd ? null : spyOn(platform, "digest").mockImplementation(async (path, owner) =>
      path === platform.managerPath && owner === 0 ? manager : digest(path, owner));
    try { await reconcileUpdate(paths, config, io, runtime, approval, next, hash, new AbortController().signal); }
    finally { stub?.mockRestore(); }
  };
  const refused = async () => {
    await expect(reconcile()).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe(unpaired);
    await expect(verifyPin(c)).rejects.toThrow();
  };
  await exclusive(data, "update", refused);
  for (const change of [{ executable: sha256("different") }, { manager: sha256("different") }, { uid: uid + 1 },
    { repository: "replaced" }, { journal: { ...c.journal, generation: newId() } }]) {
    await writeFile(consentFile(data), JSON.stringify({ ...c, ...change }));
    await refused();
  }
  await writeFile(consentFile(data), JSON.stringify(c));
  account = "other"; await refused(); account = OWNER;
  entry.id = "replacement"; await refused(); entry.id = binding.installation;
  entry.metadata.installed_by_user_id = "other"; await refused(); entry.metadata.installed_by_user_id = OWNER;
  entry.granted_permissions = []; await refused(); entry.granted_permissions = ALL;
  reads = 0; mismatch = true; await refused(); mismatch = false;
  expect(reads).toBe(2);
  const signed = await readFile(identity);
  replaced = true; await refused(); replaced = false;
  await writeFile(identity, signed);
  for (const change of [{ version: "2.3.4.5.03" }, { unexpected: true }]) {
    const altered = JSON.stringify({ ...JSON.parse(unpaired), ...change });
    await writeFile(file, altered);
    await expect(reconcile()).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe(altered);
  }
  await writeFile(file, unpaired);
  await writeFile(source, "changed"); await refused(); await writeFile(source, next);
  await writeFile(platform.monitorFile(data), next); await refused(); await writeFile(platform.monitorFile(data), old);
  await rename(consentFile(data), deniedFile(data));
  await reconcile();
  expect(await readFile(file, "utf8")).toBe(unpaired);
  await rename(deniedFile(data), consentFile(data));
  reads = 0;
  await reconcile();
  await verifyPin(c);
  expect(reads).toBe(2);
  expect(await pinned(JSON.parse(await readFile(file, "utf8")), other)).toBeTrue();
  expect(await readFile(platform.monitorFile(data), "utf8")).toBe(old);
  expect(await readFile(consentFile(data), "utf8")).toBe(JSON.stringify(c));
  await changePin(bed.root, source, uid, binding, false);
  await reconcile();
  expect(reads).toBe(2);
  await expect(verifyPin(c)).rejects.toThrow();
});

test("the real transport registers before the runtime answers, renews, drops expiry and rejoins after worker replacement", async () => {
  const rig = await new Rig().start();
  const { manager, state } = fixture();
  const clock = new FakeClock();
  const secrets = new SecretsFile(bed.paths.secrets);
  manager.user = USER;
  manager.publicKey = await rotateRecovery(secrets);
  manager.journal = initializeJournal(manager.data, manager.publicKey);
  const privateKey = await signingKey(secrets, manager.publicKey);
  const service = new LocalRecovery(manager, burst);
  const binding = { user: USER, installation: "fixture", base: "https://fixture.invalid",
    publicKey: manager.publicKey, scope: "operator" } as const;
  const pin = await recoveryPin(binding);
  const id = binding.installation;
  const identifier = "lumi_rp_engine";
  const stated = sha256("installed");
  const manifest = { identifier, permissions: ALL, rpeRecovery: [] as (typeof pin)[] };
  const host = { extensionInstallationId: id, capabilities: { "frontend-session-routing-v1": 1 } };
  const startWorker = () => startRecoveryWorker({ ...rig.ext, host, manifest: { identifier } }, stated);
  let worker = startWorker();
  const storage = new Map<string, string>();
  let document = newId();
  let receive: ((message: unknown) => void) | undefined;
  let event: (name: string, payload: object) => void;
  let live = false;
  let lost = false;
  let renewals = 0;
  let ready = Promise.withResolvers<void>();
  let dropReply = false;
  let controller = new AbortController();
  let patches = 0;
  function connect(requestsPerSecond?: number) {
    return startRecoveryTransport({
      requestsPerSecond,
      binding, privateKey, service, signIn: { username: "fixture", user: USER, savedAt: clock.now(), token: newId() },
      linked: async () => true,
      async refresh(hash, value, current) {
        expect(current()).toBeTrue();
        expect(hash).toBe(stated);
        expect(value).toEqual(manifest);
        manifest.rpeRecovery = [pin];
        patches++;
      },
      registered(on) { live = on; if (on) ready.resolve(); },
    }, {
      sessionClock: clock,
      async fetch(address) {
        const path = new URL(address).pathname;
        if (path === "/api/v1/ws-ticket") return Response.json({ ticket: newId() });
        if (path === "/api/auth/get-session") {
          renewals++;
          return Response.json(lost ? null : { user: { id: USER } });
        }
        if (path === "/api/v1/spindle") return Response.json({ extensions: [
          { id, identifier, status: "running", enabled: true, metadata: { install_scope: "operator" }, granted_permissions: ALL },
        ] });
        expect(path).toBe("/api/v1/spindle/fixture/manifest");
        return Response.json(manifest);
      },
      open(url, events) {
        const query = new URL(url).searchParams;
        const monitor = query.get("frontend_session")!;
        expect(query.get("frontend_runtime")).toBe("widget");
        event = (name, payload) => events.message(JSON.stringify({ event: name, payload }));
        rig.lv.frontends = message => {
          if (!isRecord(message.payload) || message.payload.recovery !== RECOVERY || message.user !== USER) return false;
          if (message.session === monitor) event("SPINDLE_FRONTEND_MSG", { extensionId: id, identifier, data: message.payload });
          if (message.session === document) {
            if (dropReply) controller.abort();
            else receive?.(message.payload);
          }
          return true;
        };
        queueMicrotask(() => event("CONNECTED", {}));
        return {
          send(raw) {
            const frame = JSON.parse(raw);
            expect(frame.type).toBe("SPINDLE_BACKEND_MSG");
            rig.ext.fromFrontend(frame.payload, USER, monitor);
          },
          close() {},
        };
      },
    });
  }
  const page = () => recoveryPage({
    host, frontendSessionId: document,
    onBackendMessage(handler) { receive = handler; return () => { receive = undefined; }; },
    sendToBackend(payload) { rig.ext.fromFrontend(payload, USER, document); },
  }, {
    origin: binding.base,
    storage: () => ({ getItem: key => storage.get(key) ?? null, setItem: (key, raw) => { storage.set(key, raw); }, removeItem: key => { storage.delete(key); } }),
    async fetch(path) { return Response.json(path.endsWith("get-session") ? { user: { id: USER }, session: { id: "session" } } : manifest); },
  });
  let handle = connect();
  try {
    await ready.promise;
    const first = page();
    expect(await first.ask("status", 3000, controller.signal)).toMatchObject({ observed: { action: "start" } });
    expect((await first.ask("prepare", 3000, controller.signal)).kind).toBe("prepared");
    dropReply = true;
    expect((await first.ask("confirm", 3000, controller.signal)).kind).toBe("error");
    await service.settled();
    expect(state.executions).toBe(1);
    manifest.rpeRecovery = [];
    worker.stop();
    worker = startWorker();
    ready = Promise.withResolvers<void>();
    event!("SPINDLE_EXTENSION_LOADED", { extensionId: id, identifier });
    await ready.promise;
    document = newId();
    dropReply = false;
    controller = new AbortController();
    expect(await page().ask("outcome", 3000, controller.signal)).toEqual({ kind: "outcome", outcome: "recovered" });
    expect(patches).toBe(2);
    const prior = renewals;
    await clock.advance(KEEP_EVERY_MS);
    expect(renewals).toBe(prior + 1);
    lost = true;
    await clock.advance(KEEP_EVERY_MS);
    await settle();
    expect(live).toBeFalse();
    expect(clock.pending).toBe(0);
    handle.stop();
    lost = false;
    ready = Promise.withResolvers<void>();
    // Each fresh monitor reads the effective global rate. The signed
    // responses share a window across documents within one registration.
    let now = Date.now();
    const wall = spyOn(Date, "now").mockImplementation(() => now);
    try {
      for (const rate of [4, 6]) {
        if (rate !== 4) {
          handle.stop();
          ready = Promise.withResolvers<void>();
          await mkdir(bed.paths.files, { recursive: true });
          await writeFile(bed.paths.globalConfig, "service:\n  recoveryRequestsPerSecond: 6\n");
        }
        const { service: limits } = await loadConfig(bed.paths, {});
        expect(limits.recoveryRequestsPerSecond).toBe(rate);
        handle = connect(limits.recoveryRequestsPerSecond);
        await ready.promise;
        expect(live).toBeTrue();
        const status = () => page().ask("status", 3000, controller.signal);
        for (let i = 0; i < rate; i++) expect((await status()).kind).toBe("status");
        document = newId();
        now += 999;
        expect(await status()).toEqual({ kind: "error", reason: "busy" });
        now++;
        expect((await status()).kind).toBe("status");
      }
    } finally {
      wall.mockRestore();
    }
    expect(state.executions).toBe(1);
  } finally {
    handle.stop();
    worker.stop();
    rig.running.stop();
    await service.close();
  }
  expect(clock.pending).toBe(0);
});

test("non-systemd serve clears a stale swapped.json marker once listening", async () => {
  const { serveCommand } = await import("../../src/app/commands/serve");
  const places = appCopyPlaces(bed.paths.root);
  await mkdir(places.root, { recursive: true, mode: 0o700 });
  await writeFile(places.swapped, JSON.stringify({ from: "4.1.1.1.00", to: "4.1.1.2.00", starts: 1, at: Date.now() }));
  const config = bed.config();
  const stopDeferred = Promise.withResolvers<void>();
  const out: string[] = [];
  const io = {
    ...cliIo(),
    out: (line: string) => {
      out.push(line);
      if (line.includes("listens on")) stopDeferred.resolve();
    },
    stopped: () => stopDeferred.promise,
    env: {},
  };
  const code = await serveCommand(bed.paths, config, io, { version: "4.1.1.2.00", areas: [] });
  expect(code).toBe(0);
  expect(out.some((l) => l.includes("listens on"))).toBeTrue();
  expect(await Bun.file(places.swapped).exists()).toBeFalse();
});

test("before-start.mjs refuses unsafe schema downgrade on rollback and allows equal or newer targets", async () => {
  const { preStart } = await import("../../src/app/recovery/unit-prestart");
  const { realpathSync } = await import("node:fs");
  const root = realpathSync(bed.paths.root);
  const places = appCopyPlaces(root);
  await mkdir(places.current, { recursive: true, mode: 0o755 });
  await mkdir(places.knownGood, { recursive: true, mode: 0o755 });
  await writeFile(places.beforeStart, preStart("0".repeat(64)));
  await writeFile(join(places.current, "rpe.js"), "// new build");
  await writeFile(join(places.knownGood, "rpe.js"), "// old build");
  await writeFile(join(places.knownGood, STATEMENT_FILE), JSON.stringify({ build: "4.1.1.2.00", schemaVersion: 8, files: {} }));
  await writeFile(places.swapped, JSON.stringify({ from: "4.1.1.2.00", to: "4.2.0.0.00", starts: 2, at: Date.now() }));

  // 1. Refuse rollback when DB schema version is newer than known-good manifest
  const dbPath = join(root, "rpe.db");
  const db = new Database(dbPath, { create: true });
  db.run("PRAGMA user_version = 12");
  db.run("CREATE TABLE migration (user TEXT NOT NULL, area TEXT NOT NULL, version INTEGER NOT NULL, name TEXT, build TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user, area, version))");
  db.query("INSERT INTO migration (user, area, version, name, build, at) VALUES (?, ?, ?, ?, ?, ?)").run(OWNER, "store", 12, "future", "4.2.0.0.00", Date.now());
  db.close();
  await chmod(dbPath, 0o600);

  const refused = Bun.spawn([process.execPath, places.beforeStart, root, "2"], { stdout: "ignore", stderr: "pipe" });
  expect(await refused.exited).not.toBe(0);
  const errText = await new Response(refused.stderr).text();
  expect(errText).toContain("Refusing unsafe schema downgrade");
  expect(await readFile(join(places.current, "rpe.js"), "utf8")).toBe("// new build");
  expect(await Bun.file(places.swapped).exists()).toBeTrue();

  // 2. Allow rollback when DB schema version and build are not newer than target
  const db2 = new Database(dbPath, { readwrite: true });
  db2.run("PRAGMA user_version = 8");
  db2.run("DELETE FROM migration");
  db2.query("INSERT INTO migration (user, area, version, name, build, at) VALUES (?, ?, ?, ?, ?, ?)").run(OWNER, "store", 8, "compat", "4.1.1.1.00", Date.now());
  db2.close();

  const allowed = Bun.spawn([process.execPath, places.beforeStart, root, "2"], { stdout: "ignore", stderr: "pipe" });
  expect(await allowed.exited).toBe(0);
  expect(await readFile(join(places.current, "rpe.js"), "utf8")).toBe("// old build");
  expect(await Bun.file(places.swapped).exists()).toBeFalse();
});

test("before-start uses the owner's current PostgreSQL state even with a stale rpe.db and rejects invalid state", async () => {
  const { preStart } = await import("../../src/app/recovery/unit-prestart");
  const { realpathSync } = await import("node:fs");
  const root = realpathSync(bed.paths.root);
  const build = "4.1.1.3.00";
  const app = await bed.open({ version: build, areas: compose().areas });
  const row = await app.db.get<{ v: number }>("SELECT MAX(version) AS v FROM migration");
  const schemaVersion = row!.v;
  expect(schemaVersion).toBeGreaterThan(0);
  await app.close();
  const state = join(root, "pg", "schema-state.json");
  expect((await lstat(state)).mode & 0o777).toBe(0o600);
  expect(await Bun.file(state).json()).toEqual({ schemaVersion, build });

  const places = appCopyPlaces(root);
  const target = "1234abcd";
  const header = "ui/_runtime/identity.json";
  await mkdir(places.current, { recursive: true });
  await mkdir(dirname(join(places.knownGood, header)), { recursive: true });
  await writeFile(places.beforeStart, preStart("0".repeat(64)));
  await writeFile(join(places.current, "rpe.js"), "// current");
  await writeFile(join(places.knownGood, "rpe.js"), "// rollback");
  await writeFile(places.swapped, JSON.stringify({ from: target, to: build, starts: 2, at: Date.now() }));
  const prepare = async (version: string, schema?: number) => {
    const raw = JSON.stringify({ state: "verified", id: target, identity: { commit: target.padEnd(40, "0"), version } });
    await writeFile(join(places.knownGood, header), raw);
    await writeFile(join(places.knownGood, STATEMENT_FILE), JSON.stringify({ build: target, schemaVersion: schema, files: { [header]: sha256(raw) } }));
  };
  const attempt = async (reason?: string) => {
    const proc = Bun.spawn([process.execPath, places.beforeStart, root, "2"], { stdout: "ignore", stderr: "pipe" });
    const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    if (reason) {
      expect(code).not.toBe(0);
      expect(err).toContain(reason);
    } else expect(code, err).toBe(0);
    expect(await Bun.file(places.swapped).exists()).toBe(!!reason);
    expect(await readFile(join(places.current, "rpe.js"), "utf8")).toBe(reason ? "// current" : "// rollback");
  };

  await prepare(build, schemaVersion - 1);
  await attempt("Refusing unsafe schema downgrade");
  const legacy = new Database(join(root, "rpe.db"), { create: true });
  legacy.run("PRAGMA user_version = 1");
  legacy.close();
  await attempt("Refusing unsafe schema downgrade");
  await prepare("4.1.1.2.00");
  await attempt("Refusing unsafe schema downgrade");
  await prepare(build, schemaVersion);
  for (const invalid of [{ schemaVersion: 1.5, build }, { schemaVersion, build: 2 }, null]) {
    await writeFile(state, JSON.stringify(invalid));
    await attempt("Unsafe service transition");
  }
  await writeFile(state, JSON.stringify({ schemaVersion, build }));
  await attempt();
}, 30_000);
