// 5.resiliency. Invented private folders and manager observations. No systemd calls.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readFile, symlink, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { runCli } from "../../src/app/cli";
import { sha256 } from "../../src/app/build-statement";
import { SIGN_IN_PART } from "../../src/app/command-routes";
import { revoke } from "../../src/app/commands/recovery";
import { sessionState } from "../../src/adapter/lumiverse/recovery-session";
import { rpeService } from "../../src/app/up";
import { changePin, manifest, installation } from "../../src/app/commands/recovery-host";
import { lineLog } from "../../src/app/app";
import { Builds } from "../../src/app/update";
import { RECOVERY_KEY, SecretsFile, rotateRecovery, signingKey } from "../../src/app/secrets";
import { HealthHistory, type Sample } from "../../src/app/recovery/health";
import { monitorUnit } from "../../src/app/recovery/manager";
import { exclusive, operationRoot } from "../../src/app/recovery/operation";
import { control, controlPath, newId, pulseFile } from "../../src/app/recovery/runtime";
import { LocalRecovery, type Manager } from "../../src/app/recovery/service";
import { pinned, type RecoveryBinding } from "../../src/shared/recovery";
import { cliIo, makeBed, type Bed } from "./helpers";

let bed: Bed;
beforeEach(async () => {
  bed = await makeBed();
  await mkdir(operationRoot(bed.paths.root), { recursive: true, mode: 0o700 });
});
afterEach(async () => { await bed.remove(); });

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
  await writeFile(fileOfConsent, JSON.stringify({ data, binding: a, uid, source, runtime: rpeService("example", io.env, io.home), monitor }));
  const deny = (user: string) => exclusive(data, "deny", () => revoke(bed.paths, bed.config(), io, user));
  await expect(deny("two")).rejects.toThrow();
  expect(await present(a)).toBeTrue();
  expect(await deny("one")).toBeTrue();
  expect(await deny("one")).toBeFalse();
  expect(await secrets.read(RECOVERY_KEY)).toBeNull();
  expect(await present(a)).toBeFalse();
  expect(await present(b)).toBeTrue();
  await secrets.write(RECOVERY_KEY, null);
  await expect(signingKey(secrets, b.publicKey)).rejects.toThrow();
  await writeFile(file, original);
  expect(await present(b)).toBeFalse();
  await rm(file);
  await symlink(source, file);
  await expect(change(b)).rejects.toThrow();
  expect(await readFile(source, "utf8")).toBe("fixture");
});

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
  const io = { ...cliIo(), fetch: async (url: string) => Response.json(url.endsWith("get-session") ? { user: { id: account } } : { extensions: entries }) };
  const check = () => installation(bed.paths, config, io, user);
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
    await exclusive(bed.paths.root, "deny", () => control(bed.paths.root, 3000, "erase"));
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

const burst = { startTries: 2, startWindowMs: 60000 };
function fixture() {
  const config = bed.config();
  config.service.heartbeatMs = 5;
  config.service.managerStopMs = 60;
  config.commandLine.startMs = 80;
  const state = { current: { ...running(), state: "stopped" as Sample["state"], pulse: undefined, ready: undefined } as Sample,
    allowed: true, executions: 0, session: true, answered: false };
  const manager: Manager = {
    data: bed.paths.root, config, user: "one", publicKey: newId() + newId(),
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
      return state.answered;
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
  const db = new Database(join(operationRoot(manager.data), "operations.db"));
  const id = newId();
  db.run("INSERT INTO receipts VALUES (?,?,'pending',?,NULL,'test',1)", [manager.publicKey, id, newId()]);
  db.close();
  expect(await service.outcome(id)).toBe("unknown");
  expect(await service.outcome(newId())).toBeNull();
  expect((await service.observe()).action).toBeNull();
  expect(state.executions).toBe(0);
  await service.close();
});

test("a manager timeout cannot count as a new boot or be retried", async () => {
  const { manager, state } = fixture();
  manager.execute = async () => { state.executions++; return false; };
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
    const result = await service.perform({ id, observed, action: "restart", expires: Date.now() + 10000,
      admit: async () => {
        calls++;
        if (cause === "busy") state.current.ready!.work = "busy";
        if (cause === "invocation") state.current = running();
        if (cause === "deny") state.allowed = false;
        if (cause === "login") state.session = false;
        return true;
      },
    });
    expect(result).toBe("pending");
    await service.settled();
    expect(await service.outcome(id)).toBe("refused");
    expect(state.executions).toBe(0);
    expect(calls).toBe(1);
    await service.close();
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
    return true;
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
