// 5.resiliency. Invented private folders and manager observations. No systemd calls.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readFile, symlink, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { takeFolderLock } from "../../src/app/data-folder";
import { runCli } from "../../src/app/cli";
import { sha256 } from "../../src/app/build-statement";
import { SIGN_IN_PART } from "../../src/app/command-routes";
import { removeManaged, revoke } from "../../src/app/commands/recovery";
import { sessionState } from "../../src/adapter/lumiverse/recovery-session";
import { rpeService } from "../../src/app/up";
import { changePin, manifest, installation } from "../../src/app/commands/recovery-host";
import { lineLog } from "../../src/app/app";
import { Builds } from "../../src/app/update";
import { RECOVERY_KEY, SecretsFile, rotateRecovery, signingKey } from "../../src/app/secrets";
import { HealthHistory, type Sample } from "../../src/app/recovery/health";
import { monitorUnit, submit } from "../../src/app/recovery/manager";
import { exclusive, operationRoot } from "../../src/app/recovery/operation";
import { control, controlPath, newId, pulseFile } from "../../src/app/recovery/runtime";
import { initializeJournal, Journal } from "../../src/app/recovery/enrollment-journal";
import { LocalRecovery, type Manager } from "../../src/app/recovery/service";
import { RecoveryProtocol } from "../../src/app/recovery/protocol";
import { signRecovery, verifyRecovery, type RecoveryAnswer, type RecoveryRoute } from "../../src/shared/recovery-wire";
import { hex, pinned, type RecoveryBinding } from "../../src/shared/recovery";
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
  const run = () => runCli(["deny", "--recovery", "--data", data, "--user", "one"], io, { version: "fixture" });
  await exclusive(data, "recovery", async () => {
    expect(await run()).toBe(1);
    expect(await Bun.file(fileOfConsent).exists()).toBeFalse();
    expect(await Bun.file(join(operationRoot(data), "revoked.json")).exists()).toBeTrue();
  });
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

test("a manager failure or an automatic restart after job completion is ambiguous", async () => {
  const service = rpeService("example", {}, bed.root);
  const invocation = newId();
  for (const condition of ["failed", "automatic", "completed"]) {
    const result = await submit(async args => {
      if (args[0] === "show") return { code: 0, err: "", out: [
        "Id=" + service.unit, "InvocationID=" + invocation, "ActiveState=active", "SubState=running", "Job=",
        "NRestarts=" + (condition === "automatic" ? "1" : "0"),
      ].join("\n") };
      expect(args).toEqual(["--job-mode=fail", "start", service.unit]);
      return { code: condition === "failed" ? 1 : 0, err: "", out: "" };
    }, service, "start");
    expect(result).toEqual(condition === "completed" ? { invocation } : "unknown");
  }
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
    manager.execute = command => {
      const reply = execute(command);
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
  const remove = () => removeManaged(async args => {
    called.push(args[0]!);
    const out = ["Id=" + unit.unit, "LoadState=loaded", "FragmentPath=" + unit.file, "UnitFileState=disabled",
      "DropInPaths=", "NeedDaemonReload=no", "ExecStop=", "ExecStopPost=", "Job=", "MainPID=" + pid,
      "ActiveState=inactive", "SubState=dead"].join("\n");
    return { code: 0, err: "", out };
  }, unit, text, async () => { throw new Error("disabled"); });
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
