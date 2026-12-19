// RPE's update of its own installed copy (plan §4.6; READINGS R-12, R-13): a new app file is taken
// only on the extension's word with the hash stated for it, only when every file matches, only when it
// starts, and is swapped in once no turn or job runs, the copy it replaces kept as known-good; a
// swapped-in build that does not come up is put back by the unit's pre-start step.

import { approvedRuntime, consentFile, initializeInstallation, repository, type Consent } from "../../src/app/recovery/enrollment";
import { initializeJournal } from "../../src/app/recovery/enrollment-journal";
import * as manager from "../../src/app/recovery/manager";
import { serveCommand } from "../../src/app/commands/serve";
import { monitorFile, monitorUnit } from "../../src/app/recovery/manager";
import { exclusive, expectReturn, finishReturn, acquire, returning } from "../../src/app/recovery/operation";
import { journal, transition, verifyCandidate } from "../../src/app/recovery/unit-transition";
import { target, pulseFile } from "../../src/app/recovery/runtime";
import { install, type Driver, reserveStarts, planSwap, repairInstallation, type PlannedSwap } from "../../src/app/recovery/unit-install";
import { loadConfig, dataPaths } from "../../src/app/config";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { lstat, chmod, chown, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineLog } from "../../src/app";
import { appRoutes, BUILDS_PATH, CHANGELOG_PATH, STATUS_PATH } from "../../src/app/app";
import { Answers } from "../../src/app/answers";
import { RouteTable } from "../../src/app/routes";
import { callRoute } from "./call";
import { appCopyPlaces, BEFORE_START, checkedTree, copyUpdate, copyBuild, installCopy, LEGACY_START, managedStart } from "../../src/app/app-copy";
import { PREVIOUS_START_HASH, PREVIOUS_START_HASHES } from "../../src/app/recovery/unit-prestart";
import { sha256, statedHash, STATEMENT_FILE, statementOf, statementText, verifyBuild } from "../../src/app/build-statement";
import * as statements from "../../src/app/build-statement";
import { effective, replaceUnit, managedSwap, micros, verifyRuntime, commandMatches } from "../../src/app/recovery/unit";
import { unitWord, removeRpeService, rpeUnitText, type Systemctl } from "../../src/app/up";
import { ARRIVED_PATH, serviceRoutes } from "../../src/app/service-routes";
import { type AppFile, Builds, type UpdateSettings } from "../../src/app/update";
import { bearer, cliIo, makeBed, makeKey, OWNER, writeConfig } from "./helpers";
import { stageIdentity } from "../../scripts/build-identity";
import { readBuild } from "../../src/app/build-identity";
import { decodeBuild, historyPage, sameIdentity, upgradeHistory, type BuildRead, type ChangeEntry, type MatchedBuild } from "../../src/shared/build-identity";

const SETTINGS: UpdateSettings = { restart: true, versionWaitMs: 1000, lookEveryMs: 1, startTries: 2, startWindowMs: 60_000, checkWaitMs: 1000, keepCopies: 1 };

describe("RPE's own copy takes a new build", () => {
  let root: string;
  let data: string;
  let dist: string;

  /** A build in `dist`: its app file and what it reads beside it (its documents inside the web app's folder), with its statement; what the extension states for it. `more`: a folder beside the app a later build ships. */
  async function build(name: string, shipped = "shipped", more?: string): Promise<string> {
    await rm(dist, { recursive: true, force: true });
    for (const folder of ["guidance", "guidance-harness", "ui/_docs/rpe", "ui/_docs/rph"]) await mkdir(join(dist, folder), { recursive: true });
    await writeFile(join(dist, "rpe.js"), `// build ${name}\n`);
    await writeFile(join(dist, "guidance", "a.md"), shipped);
    await writeFile(join(dist, "guidance-harness", "b.md"), "harness");
    await writeFile(join(dist, "ui", "index.html"), `<html>${name}</html>`);
    await writeFile(join(dist, "ui", "_docs", "rpe", "guide.md"), `guide of ${name}`);
    await writeFile(join(dist, "ui", "_docs", "rph", "files.md"), `harness files of ${name}`);
    const statement = await statementOf(dist, name);
    if (more !== undefined) {
      // As a later build states a folder of its own: named in its statement, which this build's own list does not hold.
      await mkdir(join(dist, more), { recursive: true });
      await writeFile(join(dist, more, "x.md"), `${more} of ${name}`);
      statement.files[`${more}/x.md`] = sha256(`${more} of ${name}`);
    }
    const text = statementText(statement);
    await writeFile(join(dist, STATEMENT_FILE), text);
    return statedHash(text);
  }

  const current = (): Promise<string> => readFile(join(appCopyPlaces(data).current, "rpe.js"), "utf8");

  function release(id: string, patch: string, previous: ChangeEntry[] = []): MatchedBuild {
    const version = "2.3.4.5." + patch;
    const names = { series: "Beryl", release: "Plain", build: "Elm" };
    const identity = {
      ...names, version, commit: id.padEnd(40, "0"), type: "alpha",
      harness: { ...names, version: "1.2.3.4.00", type: "stable", commit: "b".repeat(40), tag: "v1.2.3.4.00" },
    } satisfies MatchedBuild["identity"];
    const entry: ChangeEntry = { version, type: "alpha", date: "1 Jan 2027", build: "Elm", sections: [{ kind: "added", text: "Entry " + patch }] };
    return { state: "verified", id, identity, engine: [entry, ...previous], harness: [{ ...entry, type: "stable", version: identity.harness.version }] };
  }

  async function restate(id: string) {
    const text = statementText(await statementOf(dist, id));
    await writeFile(join(dist, STATEMENT_FILE), text);
    return statedHash(text);
  }

  async function runtimeRoutes(stamp: BuildRead, startError: string | null = null) {
    const version = stamp.id!;
    const file: AppFile = {
      path: join(appCopyPlaces(data).current, "rpe.js"),
      copy: copyUpdate(data, join(dist, "rpe.js"), async () => startError),
      settings: async () => ({ ...SETTINGS, restart: false }),
      service: async () => true, sleep: async () => {},
      buildOf: async () => { throw Error("unexpected version check"); },
      startsOn: async () => { throw Error("unexpected start"); },
      restart: () => { throw Error("unexpected restart"); },
    };
    const builds = new Builds({ data, version, running: stamp, file, log: lineLog(() => {}) });
    await builds.start();
    const routes = appRoutes(version, 1, null, builds, new Answers(60_000));
    new RouteTable().add("app", routes);
    const status = routes.find(r => r.path === STATUS_PATH)!;
    const read = routes.find(r => r.path === BUILDS_PATH)!;
    const history = routes.find(r => r.path === CHANGELOG_PATH)!;
    expect(read.access).toBe("page");
    expect(history.access).toBe("page");
    expect(history.paged?.filtered).toBeTrue();
    expect(await callRoute(status, { user: OWNER })).toEqual({ name: "rpe", version, lumiverse: null });
    return {
      builds,
      status: async () => (await callRoute(read, { user: OWNER })).builds,
      page: (build: string, cursor?: string, project = "engine") =>
        callRoute(history, { user: OWNER, query: { build, project, ...(cursor && { cursor }) } }),
    };
  }

  async function stage(value: MatchedBuild) {
    await build(value.id);
    stageIdentity(dist, value);
    return restate(value.id);
  }

  test("Runtime routes bind active slots to independently stated copies and reject stale pages across replacement", async () => {
    const old = release("abcd0010", "08");
    const next = release("abcd0011", "10", [...release("abcd0012", "09").engine, ...old.engine]);
    const original = await stage(old);
    await installCopy(data, join(dist, "rpe.js"), 1);
    const { builds, status, page } = await runtimeRoutes(old);
    builds.registered(old.id);
    const initial = (await status()).identities!;
    expect(initial.disk.state).toBe("unverified");
    expect(initial.extension.state).toBe("unverified");
    if (initial.running.state !== "verified") throw Error("running");
    const runningKey = initial.running.key;
    expect((await page(runningKey)).items).toEqual([...old.engine]);
    await expect(page(old.id)).rejects.toThrow();
    await expect(page("../next")).rejects.toThrow();
    expect((await builds.arrived(original)).taken).toBeFalse();
    expect((await status()).identities).toMatchObject({ disk: { identity: old.identity }, extension: { identity: old.identity } });
    const hash = await stage(next);
    builds.registered(next.id);
    expect((await status()).identities!.extension.state).toBe("unverified");
    expect((await builds.arrived(hash)).taken).toBeTrue();
    const ready = await status();
    expect(ready).toMatchObject({ running: old.id, extension: next.id, disk: next.id, restart: "off", broken: null });
    const { waiting, extension, disk } = ready.identities!;
    if (waiting.state !== "verified" || extension.state !== "verified" || disk.state !== "verified") throw Error("slots");
    expect(waiting.identity).toEqual(next.identity);
    expect(disk.identity).toEqual(next.identity);
    expect(extension.identity).toEqual(next.identity);
    const first = await page(waiting.key);
    expect(first.items).toEqual(next.engine.slice(0, 1));
    const second = await page(waiting.key, first.next!);
    expect(second.items).toEqual(next.engine.slice(1, 2));
    expect(await page(waiting.key, second.next!)).toEqual({ items: next.engine.slice(2), next: null });
    expect((await page(waiting.key, undefined, "harness")).items).toEqual([...next.harness]);
    await expect(page(waiting.key, first.next!, "harness")).rejects.toThrow();
    await expect(page(disk.key, first.next!)).rejects.toThrow();
    await expect(page(extension.key, first.next!)).rejects.toThrow();
    builds.registered(old.id);
    expect((await status()).identities!.extension.state).toBe("unverified");
    builds.registered(next.id);
    await expect(page(extension.key)).rejects.toThrow();

    // The program changes after its bytes were hashed, before publication.
    const p = appCopyPlaces(data);
    const originalVerify = statements.verifyBuild;
    const replace = spyOn(statements, "verifyBuild").mockImplementation(async (...args) => {
      const verified = await originalVerify(...args);
      if (args[0] === p.next) await writeFile(join(p.next, "rpe.js"), "throw Error();");
      return verified;
    });
    try {
      await expect(page(waiting.key, first.next!)).rejects.toThrow();
    } finally {
      replace.mockRestore();
    }
    expect((await status()).identities).toMatchObject({ waiting: { state: "unverified" }, disk: { state: "unverified" }, extension: { state: "verified" } });
    expect((await page(runningKey)).items).toEqual([...old.engine]);
    expect((await builds.arrived(hash)).taken).toBeTrue();
    await expect(page(waiting.key, first.next!)).rejects.toThrow();
    const refreshed = (await status()).identities!.waiting;
    if (refreshed.state !== "verified") throw Error("refreshed");
    expect((await builds.receive(null)).taken).toBeFalse();
    await expect(page(refreshed.key)).rejects.toThrow();
    expect((await status()).identities!.waiting.state).toBe("unverified");
    expect((await builds.arrived("a".repeat(64))).taken).toBeFalse();
    expect((await status()).identities).toMatchObject({ waiting: { state: "unknown" }, extension: { state: "unverified" }, disk: { identity: old.identity } });
    builds.close();
  });

  test("Runtime routes keep a downgrade distinct, clear a refused start and withhold malformed or legacy history", async () => {
    const running = release("abcd0020", "20");
    const older = release("abcd0021", "02");
    const hash = await stage(older);
    const refused = await runtimeRoutes(running, "failed");
    refused.builds.registered(older.id);
    expect((await refused.builds.arrived(hash)).taken).toBeFalse();
    expect((await refused.status()).identities).toMatchObject({ waiting: { state: "unknown" }, extension: { state: "unverified" } });
    refused.builds.close();
    const { builds, status } = await runtimeRoutes(running);
    expect((await builds.arrived(hash)).taken).toBeTrue();
    const waiting = (await status()).identities!.waiting;
    if (waiting.state !== "verified") throw Error("downgrade");
    expect(waiting.identity.version).toBe(older.identity.version);
    expect(upgradeHistory(running, older)).toEqual({ change: "rollback", entries: [] });
    await writeFile(join(dist, "ui/_runtime/identity.json"), "{");
    expect((await builds.arrived(await restate(older.id))).taken).toBeTrue();
    expect((await status()).identities!.waiting.state).toBe("unverified");
    expect((await builds.arrived(await build("legacy"))).taken).toBeTrue();
    expect((await status()).identities!.waiting).toEqual({ state: "unknown", id: "legacy" });
    builds.close();
  });

  test("Runtime only restores waiting history after replay verifies the retained arrival", async () => {
    const running = release("abcd0030", "04");
    const candidate = release("abcd0031", "05", [...running.engine]);
    const hash = await stage(candidate);
    const first = await runtimeRoutes(running);
    first.builds.registered(candidate.id);
    expect((await first.builds.receive(hash)).taken).toBeTrue();
    await first.builds.drained();
    const waiting = (await first.status()).identities!.waiting;
    if (waiting.state !== "verified") throw Error("waiting");
    const cursor = (await first.page(waiting.key)).next!;
    first.builds.close();

    const resumed = await runtimeRoutes(running);
    resumed.builds.registered(candidate.id);
    expect((await resumed.status()).identities!.waiting.state).toBe("unknown");
    await resumed.builds.resumeArrival();
    await resumed.builds.drained();
    expect((await resumed.status()).identities!.waiting).toMatchObject({ identity: candidate.identity });
    await expect(resumed.page(waiting.key, cursor)).rejects.toThrow();
    resumed.builds.close();

    // A replacement with the same id and a newly calculated adjacent statement cannot supply the receipt.
    await writeFile(join(dist, "ui/_runtime/engine.json"), JSON.stringify(running.engine));
    await restate(candidate.id);
    const changed = await runtimeRoutes(running);
    changed.builds.registered(candidate.id);
    await changed.builds.resumeArrival();
    await changed.builds.drained();
    expect((await changed.status()).identities).toMatchObject({ waiting: { state: "unknown" }, extension: { state: "unverified" } });
    expect(changed.builds.stagedHash).toBeNull();
    changed.builds.close();
  });

  test("Runtime matches verified assets before a swap and keeps running history through replacement and rollback", async () => {
    const old = release("abcd0001", "09");
    const next = release("abcd0002", "11", [...release("abcd0003", "10").engine, ...old.engine]);
    const places = appCopyPlaces(data);
    await build(old.id);
    stageIdentity(dist, old);
    const original = await restate(old.id);
    await installCopy(data, join(dist, "rpe.js"), 1);
    const running = decodeBuild(JSON.parse(JSON.stringify(old)), old.id);
    expect(Object.isFrozen(historyPage(running, "engine")?.entry.sections)).toBe(true);

    const runtime = await runtimeRoutes(running);
    await runtime.builds.arrived(original);
    const { hash: stated, swap, prestart } = await managed(old.id, next);
    expect((await runtime.builds.arrived(stated)).taken).toBeTrue();
    runtime.builds.close();
    const candidate = await readBuild(places.next, next.id, stated);
    expect(candidate).toEqual(next);
    expect(await readBuild(places.next, old.id, stated)).toEqual({ state: "unverified", id: old.id });
    expect(upgradeHistory(running, candidate)).toEqual({ change: "upgrade", entries: next.engine.slice(0, 2) });
    const cursor = historyPage(candidate, "engine")?.next;
    expect(historyPage(candidate, "engine", cursor ?? "")?.entry).toEqual(next.engine[1]);
    expect(historyPage(candidate, "harness", cursor ?? "")).toBeNull();
    expect(historyPage(running, "engine", cursor ?? "")).toBeNull();
    expect(historyPage(candidate, "engine", "../")).toBeNull();
    await exclusive(data, "update", () => swap());
    expect(await readBuild(places.current, old.id, original)).toEqual({ state: "unverified", id: old.id });
    expect(await readBuild(places.current, next.id, stated)).toEqual(candidate);
    expect(running).toEqual(old);
    const restarted = await runtimeRoutes(candidate);
    expect((await restarted.status()).identities).toMatchObject({ running: { identity: next.identity }, disk: { identity: next.identity } });
    restarted.builds.close();
    for (let attempt = 0; attempt <= 5; attempt++) await prestart();
    expect(transition(data)).toBeNull();
    const restored = await readBuild(places.current, old.id, original);
    expect(restored).toEqual(old);
    const rollback = await runtimeRoutes(running);
    rollback.builds.registered(next.id);
    expect((await rollback.status()).identities).toMatchObject({
      running: { identity: old.identity }, disk: { identity: old.identity }, extension: { state: "unverified" }, waiting: { state: "unknown" },
    });
    rollback.builds.close();
    expect(upgradeHistory(candidate, restored)).toEqual({ change: "rollback", entries: [] });
    expect(upgradeHistory(running, restored).change).toBe("same");
    const harness = { ...old.identity.harness, commit: "e".repeat(40) };
    const skew = { ...old, identity: { ...old.identity, harness } };
    expect(sameIdentity(running, skew)).toBe(false);
    expect(upgradeHistory(running, skew).change).toBe("unknown");
    expect(upgradeHistory(running, release("abcd0004", "09")).change).toBe("unknown");
  });

  test("Runtime refuses missing proof, malformed history, mismatched identity and a replaced program without executing it", async () => {
    const value = release("abcd0005", "00");
    const id = value.id;
    const legacy = await readBuild(dist, id, await build(id));
    expect(legacy).toEqual({ state: "unknown", id });
    expect(sameIdentity(legacy, value)).toBeNull();
    expect(upgradeHistory(legacy, value)).toEqual({ change: "unknown", entries: [] });
    stageIdentity(dist, value);
    const stated = await restate(id);
    const refused: BuildRead = { state: "unverified", id };
    expect(await readBuild(dist, id, null)).toEqual(refused);
    const app = join(dist, "rpe.js");
    await writeFile(app, "throw new Error();");
    expect(await readBuild(dist, id, stated)).toEqual(refused);
    await rm(app);
    expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    await mkdir(app);
    await writeFile(join(app, "nested"), "fixture");
    expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    await rm(app, { recursive: true });
    await writeFile(app, "// build " + id + "\n");
    const page = join(dist, "ui/_runtime/engine.json");
    await writeFile(page, "[]");
    expect(await readBuild(dist, id, stated)).toEqual(refused);
    for (const body of ["[", "[]", JSON.stringify(value.harness), JSON.stringify([...value.engine, ...value.engine])]) {
      await writeFile(page, body);
      expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    }
    await rm(page);
    expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    stageIdentity(dist, value);
    await writeFile(join(dist, "ui/_runtime/identity.json"), JSON.stringify({ ...value, id: "abcd0006" }));
    expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    stageIdentity(dist, value);
    await rename(page, join(root, "outside.json"));
    await symlink(join(root, "outside.json"), page);
    expect(await readBuild(dist, id, stated)).toEqual(refused);
  });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "rpe-update-copy-"));
    data = join(root, "data");
    dist = join(root, "extension", "dist");
    await mkdir(data, { recursive: true });
    await build("old1");
    await installCopy(data, join(dist, "rpe.js"), 1);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("Update accepts primary-group writes under umask 0002 and removes them only from the staged copy", async () => {
    const mask = process.umask(0o002);
    try {
      const hash = await build("new2");
      const copy = copyUpdate(data, join(dist, "rpe.js"), async () => null);
      const folder = join(dist, "guidance");
      await chmod(folder, 0o775);
      await chmod(join(folder, "a.md"), 0o664);
      expect(await checkedTree(dist)).toEqual({ hash, build: "new2" });
      expect(await copy.fetch(hash)).toEqual({ build: "new2" });
      const { next } = appCopyPlaces(data);
      for (const name of ["", ...await readdir(next, { recursive: true })]) {
        const s = await lstat(join(next, name));
        expect(s.mode & 0o777).toBe(s.isDirectory() ? 0o755 : 0o644);
      }
      expect((await lstat(join(folder, "a.md"))).mode & 0o777).toBe(0o664);
      const refused = async () => {
        await expect(checkedTree(dist)).rejects.toThrow("Unsafe build entry.");
        expect(await copy.fetch(hash)).toMatchObject({ refused: expect.stringContaining("Unsafe build entry.") });
      };
      await chmod(folder, 0o777);
      await refused();
      const other = process.getgroups?.().find(g => g !== process.getuid!() && g !== process.getgid!());
      if (other !== undefined) {
        await chown(folder, process.getuid!(), other);
        await chmod(folder, 0o775);
        await refused();
      }
    } finally { process.umask(mask); }
  });

  async function managed(from = "old1", candidate?: MatchedBuild) {
    const bun = process.execPath;
    const p = appCopyPlaces(data);
    await mkdir(join(root, "systemd", "user"), { recursive: true });
    const service = { name: "reader", unit: "rpe-reader.service", file: join(root, "systemd", "user", "rpe-reader.service") };
    const paths = dataPaths(data);
    await mkdir(paths.files, { recursive: true });
    await writeFile(paths.globalConfig, "service:\n  memory: infinity\n  managerStopSeconds: 45\n");
    await writeConfig(paths, { port: 0, lumiverse: { user: OWNER, url: "https://fixture.invalid" } });
    const config = await loadConfig(paths, {});
    const source = join(dist, "rpe.js");
    await build("earlier");
    await copyBuild(source, p.knownGood);
    await writeFile(p.fellBack, "earlier record");
    const to = candidate?.id ?? "new2";
    let hash = await build(to);
    if (candidate) {
      stageIdentity(dist, candidate);
      hash = await restate(to);
    }
    const copy = copyUpdate(data, source, async () => null);
    expect(await copy.fetch(hash)).toEqual({ build: to });
    const facts = { name: service.name, bun, data, startLimit: { tries: 5, windowMs: 60_000 }, restartWait: 2 };
    const old = rpeUnitText({ ...facts, memory: "768M" });
    const text = rpeUnitText({ ...facts, memory: "infinity", timeout: 45 });
    await writeFile(service.file, old);
    const invocation = "a".repeat(32);
    await mkdir(join(data, ".service"), { recursive: true });
    await writeFile(pulseFile(data), JSON.stringify({ invocation, pid: process.pid, boot: "b".repeat(32), target: target(config), sequence: 3, build: from }));
    const exec = (argv: string) => "{ path=" + bun + " ; argv[]=" + bun + " " + argv + " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }";
    const fields = {
      Id: "rpe-reader.service", FragmentPath: service.file, LoadState: "loaded", Type: "simple", UnitFileState: "enabled",
      Job: "", NeedDaemonReload: "no", DropInPaths: "", Restart: "always", Result: "success", MainPID: String(process.pid),
      ActiveEnterTimestampMonotonic: "51000", InactiveEnterTimestampMonotonic: "32000",
      ActiveState: "active", SubState: "running", InvocationID: invocation, MemoryMax: "805306368", MemoryHigh: "643825664",
      RestartUSec: "2s", TimeoutStopUSec: "30s", StartLimitIntervalUSec: "1min", StartLimitBurst: "6",
      ExecStartPre: exec(data + "/app/before-start.mjs " + data + " 5"),
      ExecStart: exec(data + "/app/current/rpe.js serve --data " + data),
    };
    const overrides: Record<string, string> = {};
    const actions: string[] = [];
    const ctl: Systemctl = async args => {
      if (args[0] !== "show") actions.push(args.join(" "));
      const fresh = await readFile(service.file, "utf8") === text;
      const values = { ...fields, ...(fresh ? { MemoryMax: "infinity", MemoryHigh: "infinity", TimeoutStopUSec: "45s" } : {}), ...overrides };
      return { code: 0, err: "", out: Object.entries(values).map(([k, v]) => k + "=" + v).join("\n") };
    };
    const processOf: Driver["process"] = async get => ({ pid: Number(get("MainPID")), invocation: get("InvocationID") });
    const swap = (after?: () => Promise<void>, elapsed = 60_001) => managedSwap(ctl, service, text, data, bun, async () => {
      await copy.swapIn(from, to, 1, hash);
      await after?.();
    }, undefined, processOf, elapsed);
    // Run the installed script unchanged. No real manager or service calls.
    const preload = join(root, "manager.mjs");
    await writeFile(preload, [
      'import fs from "node:fs";',
      'const fields = ' + JSON.stringify(fields) + ';',
      'const exe = "/usr/bin/systemctl";',
      'const real = fs.realpathSync, stat = fs.lstatSync;',
      'fs.realpathSync = (file, ...args) => file === exe ? file : real(file, ...args);',
      'fs.lstatSync = (file, ...args) => file === exe ? { uid: 0n, mode: 0o755n, nlink: 1n, isFile: () => true } : stat(file, ...args);',
      'Bun.spawnSync = argv => {',
      '  if (argv[0] !== exe || argv[1] !== "--user") throw Error("manager");',
      '  if (argv[2] === "daemon-reload" && argv.length === 3) return { exitCode: 0, stdout: "" };',
      '  if (argv[2] !== "show" || argv.at(-1) !== fields.Id) throw Error("action");',
      '  const changed = fs.readFileSync(fields.FragmentPath, "utf8").includes("MemoryMax=infinity");',
      '  const values = changed ? { ...fields, MemoryHigh: "infinity", MemoryMax: "infinity", TimeoutStopUSec: "45s" } : fields;',
      '  return { exitCode: 0, stdout: Object.entries(values).map(([k,v]) => k+"="+v).join("\\n") };',
      '};',
    ].join("\n"));
    const prestart = async (failure?: string) => {
      const run = Bun.spawn([bun, "--preload", preload, p.beforeStart, data, "5"], { stdout: "ignore", stderr: "pipe" });
      const error = await new Response(run.stderr).text();
      if (failure) {
        expect(error).toContain(failure);
        expect(await run.exited).not.toBe(0);
      } else {
        expect(error).toBe("");
        expect(await run.exited).toBe(0);
      }
    };
    return { p, old, text, hash, copy, service, bun, config, fields, overrides, ctl, actions, swap, prestart, source, processOf };
  }

  test("readback, lossless command values, time units, pending work and refused ambiguity", async () => {
    const { ctl, service, bun, fields, overrides, old, text, actions, swap } = await managed();
    const read = () => verifyRuntime(ctl, service, old, data, bun);
    const good = await read();
    expect(good("ExecCondition")).toBe("");
    expect(micros("1d 1h 2min 3.004005s")).toBe(90123004005n);
    expect(micros("750ms 3us")).toBe(750003n);
    for (const bad of ["", "infinity", "1.0000001s", "10s 1s", "2ms 1s", "0.3min"]) expect(() => micros(bad)).toThrow();
    for (const word of ["file name", "a\\b", 'a"b', "a$b", "a%b", "a;b", "a\nb"]) expect(() => unitWord(word)).toThrow();
    expect(unitWord("/rêve/argv[]=literal")).toBe("/rêve/argv[]=literal");
    const literal = fields.ExecStart.replaceAll(data, "/rêve/argv[]=literal");
    commandMatches(literal, [bun, "/rêve/argv[]=literal/app/current/rpe.js", "serve", "--data", "/rêve/argv[]=literal"]);
    expect(() => commandMatches(literal + " ; argv[]=extra", [bun])).toThrow();
    expect(() => reserveStarts(good, text, 60_000)).toThrow();
    await expect(swap(undefined, 1000)).rejects.toThrow("start window");
    for (const [key, value] of Object.entries({
      ExecCondition: fields.ExecStart, ExecStart: fields.ExecStart + "\nExecStart=" + fields.ExecStart,
      ExecStartPre: "[unprintable]", ExecStopPost: fields.ExecStart, ExecReload: fields.ExecStart,
      DropInPaths: "/extra.conf", RestartUSec: "2s 1ms", StartLimitIntervalUSec: "2min", StartLimitBurst: "7",
      NeedDaemonReload: "yes", MemoryHigh: "infinity", TimeoutStopUSec: "1d", MemoryMax: "768M",
    })) {
      overrides[key] = value;
      await expect(read()).rejects.toThrow();
      delete overrides[key];
    }
    overrides.Job = "19";
    await expect(swap()).rejects.toThrow();
    overrides.Job = "";
    overrides.Result = "start-limit-hit";
    await expect(swap()).rejects.toThrow();
    expect(actions).toEqual([]);
  });

  test("incompatible next runtime timing refuses the managed replacement before its first change", async () => {
    const { config, actions, old, service, swap, p } = await managed();
    const settings = dataPaths(data).globalConfig;
    await writeFile(settings, (await readFile(settings, "utf8")) + "commandLine:\n  startMs: " + config.service.heartbeatMs + "\n");
    await expect(swap()).rejects.toThrow("commandLine.startMs");
    expect(actions).toEqual([]);
    expect(await readFile(service.file, "utf8")).toBe(old);
    expect(await current()).toContain("old1");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(transition(data)).toBeNull();
  });

  test("a failed effective reload restores the previous unit, source, current, earlier fallback and marker", async () => {
    const { service, old, actions, p, swap, overrides } = await managed();
    await expect(swap(async () => {
      overrides.MemoryMax = "805306368";
    })).rejects.toThrow();
    expect(actions).toEqual(["daemon-reload", "daemon-reload"]);
    expect(await readFile(service.file, "utf8")).toBe(old);
    expect(await current()).toContain("old1");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(await readFile(p.fellBack, "utf8")).toBe("earlier record");
    expect(transition(data)).toBeNull();
  });

  test("a replacement fragment between validation and publication is never overwritten", async () => {
    const { service, p, swap, actions } = await managed();
    await expect(swap(async () => { await writeFile(service.file, "user unit"); })).rejects.toThrow();
    expect(await readFile(service.file, "utf8")).toBe("user unit");
    expect(await current()).toContain("old1");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(actions).toEqual([]);
  });

  test("pre-start accepts primary-group writes on current and its parents but refuses world write", async () => {
    const { p, swap, prestart } = await managed();
    await exclusive(data, "update", () => swap());
    await chmod(p.current, 0o775);
    await chmod(p.root, 0o775);
    await prestart();
    expect(await Bun.file(p.swapped).json()).toMatchObject({ starts: 1 });
    await chmod(p.root, 0o777);
    await prestart("Unsafe service transition.");
    expect(await Bun.file(p.swapped).json()).toMatchObject({ starts: 1 });
    await chmod(p.root, 0o775);
    await chmod(p.current, 0o777);
    await prestart();
    expect(await current()).toContain("old1");
  });

  test("the autonomous pre-start cannot spend a start while another owner still holds the transaction", async () => {
    const { p, swap, prestart } = await managed();
    await exclusive(data, "update", async () => {
      await swap();
      await prestart("Unsafe service transition.");
      expect(await Bun.file(p.swapped).json()).toMatchObject({ starts: 0 });
    });
    await prestart();
    expect(await Bun.file(p.swapped).json()).toMatchObject({ starts: 1 });
  });

  test("the actual pre-start restores both generations, prior limits and timeout after the last failed boot", async () => {
    const { service, old, text, p, swap, prestart } = await managed();
    await exclusive(data, "update", () => swap());
    for (let attempt = 1; attempt <= 5; ++attempt) {
      await prestart();
      expect(await current()).toContain("new2");
      expect(await readFile(service.file, "utf8")).toBe(text);
      expect(await Bun.file(p.swapped).json()).toMatchObject({ starts: attempt });
    }
    await prestart();
    expect(await current()).toContain("old1");
    expect(await readFile(service.file, "utf8")).toBe(old);
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(await Bun.file(p.fellBack).json()).toMatchObject({ from: "new2", to: "old1", starts: 5 });
    expect(transition(data)).toBeNull();
  });

  test("pre-start quarantines a damaged candidate without using the last start or deleting the earlier fallback", async () => {
    const { p, service, old, swap, prestart } = await managed();
    await swap();
    await writeFile(join(p.current, "rpe.js"), "// damaged");
    await prestart();
    expect(await current()).toContain("old1");
    expect(await readFile(service.file, "utf8")).toBe(old);
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(await readFile(join(p.next, "rpe.js"), "utf8")).toContain("damaged");
    expect(transition(data)).toBeNull();
  });

  test("the actual pre-start repairs a death between the two directory renames, without claiming a failed boot", async () => {
    const { p, service, old, swap, prestart } = await managed();
    await swap();
    const t = transition(data)!;
    await rename(p.current, p.next);
    await rm(p.swapped);
    await writeFile(journal(data), JSON.stringify({ ...t, phase: "prepared" }));
    await prestart();
    expect(await current()).toContain("old1");
    expect(await readFile(service.file, "utf8")).toBe(old);
    expect(await readFile(p.fellBack, "utf8")).toBe("earlier record");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(transition(data)).toBeNull();
  });

  test("cold monitor creation checks the disabled unit before enabling, with separate limits and no runtime hook", async () => {
    const config = await loadConfig(dataPaths(data), {});
    const bun = process.execPath;
    const name = "monitor-" + sha256(data).slice(0, 32);
    const unit = "rpe-" + name + ".service";
    const service = { name, unit, file: join(root, unit) };
    await mkdir(join(data, ".service", "monitor"), { recursive: true });
    await writeFile(monitorFile(data), "// disposable");
    const { text, command } = monitorUnit(data, bun, config, 5, 60000);
    let enabled = false, extra = true;
    const actions: string[] = [];
    const ctl: Systemctl = async args => {
      if (args[0] !== "show") actions.push(args.join(" "));
      if (args[0] === "enable") enabled = true;
      if (args[0] === "disable") enabled = false;
      const values = [
        "Id=" + unit, "DropInPaths=", "ActiveState=inactive", "Job=", "Result=success", "SubState=dead", "MainPID=0",
        ...(await Bun.file(service.file).exists() ? [
          "FragmentPath=" + service.file, "LoadState=loaded", "Type=simple", "NeedDaemonReload=no",
          "UnitFileState=" + (enabled ? "enabled" : "disabled"), "Restart=always", "RestartUSec=2s",
          "StartLimitIntervalUSec=1min", "StartLimitBurst=5", "TimeoutStopUSec=30s", "MemoryHigh=428867584", "MemoryMax=536870912",
          "NoNewPrivileges=yes", "UMask=0077", "LimitCORE=0",
          "ExecStart={ path=" + bun + " ; argv[]=" + bun + " " + data + "/.service/monitor/rpe.js serve --monitor --data " + data +
          " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }",
          ...(extra ? ["ExecStartPre=extra"] : []),
        ] : ["LoadState=not-found", "FragmentPath="]),
      ];
      return { code: 0, out: values.join("\n"), err: "" };
    };
    const create = () => replaceUnit(ctl, service, text, () => effective(ctl, service, text, [command]), true, true);
    await expect(create()).rejects.toThrow();
    expect(actions).toEqual(["daemon-reload"]);
    expect(enabled).toBe(false);
    // A conflicting loaded action is left untouched. Simulate its removal.
    await rm(service.file);
    extra = false;
    const undo = await create();
    expect(actions.slice(-2)).toEqual(["enable " + unit, "start " + unit]);
    await expect(create()).rejects.toThrow();
    await undo();
    expect(await Bun.file(service.file).exists()).toBe(false);
  });

  async function replacement() {
    const m = await managed();
    const { config, service, fields, ctl, source, bun, text, processOf } = m;
    const starts: string[] = [];
    const holds: number[] = [];
    let sequence = 0;
    let stale = false;
    const d: Driver = {
      async ctl(args) {
        if (args[0] === "stop") Object.assign(fields, { ActiveState: "inactive", SubState: "dead", MainPID: "0", InvocationID: "" });
        if (args[0] === "start") {
          await m.prestart();
          starts.push(await current());
          Object.assign(fields, { ActiveState: "active", SubState: "running", MainPID: "201", InvocationID: String(starts.length).padStart(32, "f") });
        }
        return ctl(args);
      },
      process: processOf,
      clearWindow: async ms => { expect(ms).toBe(60000); },
      release: async () => {},
      async sample(_ctl, _service, _text, cfg, _data, _bun, _uid, hold) {
        if (hold) holds.push(hold.until - Date.now());
        const build = String((await Bun.file(join(m.p.current, STATEMENT_FILE)).json()).build);
        const pulse = { invocation: fields.InvocationID, pid: Number(fields.MainPID), boot: starts.length.toString().padStart(32, "d"),
          target: target(cfg), sequence: stale && build === "new2" ? 1 : ++sequence, build };
        const returning = ["testing", "returning"].includes(transition(data)?.phase ?? "");
        return { ...pulse, pulse, ready: { ...pulse, work: returning ? "unknown" : "idle", updating: returning, returning }, state: "running", maintenance: "none" };
      },
    };
    const request = { data, config: { ...config, commandLine: { ...config.commandLine, startMs: 200, askEveryMs: 2 } },
      appFile: source, service, existing: service, bun, now: 1, version: "new2", keep: 1, text };
    return { ...m, d, request, starts, holds, stall: () => { stale = true; } };
  }

  async function enrolled(m: Awaited<ReturnType<typeof replacement>>) {
    await chmod(data, 0o700);
    const stat = await lstat(data, { bigint: true });
    const publicKey = "a".repeat(64);
    const c: Consent = {
      uid: process.getuid!(), data, bun: m.bun, runtime: m.service, text: await readFile(m.service.file, "utf8"), source: m.source,
      statement: (await m.copy.installed())!, build: (await Bun.file(join(m.p.current, STATEMENT_FILE)).json()).build, repository: await repository(m.source),
      program: sha256(await current()), device: stat.dev + "/" + stat.ino, target: target(m.config),
      binding: { base: "https://fixture.invalid", scope: "user", user: OWNER, publicKey, installation: "fixture" },
      journal: initializeJournal(data, publicKey), monitor: m.service, monitorText: "fixture", executable: "fixture",
      manager: "fixture", manifest: "fixture",
    };
    await initializeInstallation(c);
    await writeFile(consentFile(data), JSON.stringify(c));
    return c;
  }

  for (const change of ["same", "replace", "failed", "withdrawn"] as const) {
    test("enrollment follows the actual installer and its verified return for " + change, async () => {
      const m = await replacement();
      const c = await enrolled(m);
      const { request, d, text, old, p } = m;
      if (change === "same") {
        await build("old1");
        request.version = "old1";
      }
      const sample = d.sample;
      d.sample = async (...args) => {
        if (transition(data)?.phase === "testing") {
          if (change === "withdrawn") await rm(consentFile(data), { force: true });
          expect((await approvedRuntime(c)).text).toBe(text);
        }
        return sample(...args);
      };
      const run = () => exclusive(data, "update", () => install(request, d));
      if (change === "failed") {
        m.stall();
        await expect(run()).rejects.toThrow("verified return");
        expect((await approvedRuntime(c)).text).toBe(old);
        expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
      } else {
        await run();
        if (change === "withdrawn") expect(await Bun.file(consentFile(data)).exists()).toBeFalse();
        else expect(await approvedRuntime(c)).toMatchObject({ build: request.version, text });
      }
      expect(transition(data)).toBeNull();
    });
  }

  test("damaged startup keeps the prior approval pending until the actual return, even with a forged notice", async () => {
    const m = await replacement();
    const c = await enrolled(m);
    const { copy, swap, hash, prestart, p, service, request, d, fields } = m;
    const prior = await Bun.file(pulseFile(data)).json();
    await exclusive(data, "update", async () => {
      await expectReturn(data, prior, "new2", hash, c.statement);
      await swap();
    });
    expect((await approvedRuntime(c)).build).toBe("new2");
    await writeFile(join(p.current, "rpe.js"), "// broken");
    await prestart();
    expect(transition(data)?.phase).toBe("returning");
    await writeFile(p.fellBack, JSON.stringify({ from: "other", to: "old1", starts: 5 }));
    await expect(approvedRuntime(c)).rejects.toThrow();
    const pulse = { boot: "0".padStart(32, "d"), invocation: "c".repeat(32), pid: process.pid, sequence: 2, target: c.target, build: "old1" };
    fields.InvocationID = pulse.invocation;
    await finishReturn(data, pulse, c.statement, handoff =>
      copy.cameUp({ handoff, d, service, config: request.config, pulse, hash: c.statement, signal: new AbortController().signal }));
    expect(await approvedRuntime(c)).toMatchObject({ build: "old1", text: c.text, failed: "new2" });
    expect(transition(data)).toBeNull();
    // A second attempt must be based on the restored identity.
    const now = await Bun.file(consentFile(data)).json();
    expect(now.journal).toEqual(c.journal);
    await exclusive(data, "update", () => install(request, d));
    expect(await approvedRuntime(c)).toMatchObject({ build: "new2", failed: null });
  });

  test("Down resumes a disabled installation only with the same full loaded definition and data folder", async () => {
    const { service, fields, overrides, ctl, actions } = await managed();
    Object.assign(fields, { UnitFileState: "disabled", ActiveState: "inactive", SubState: "dead", MainPID: "0", InvocationID: "" });
    const manager: Systemctl = async args => {
      if (await Bun.file(service.file).exists()) return ctl(args);
      if (args[0] === "daemon-reload") actions.push("daemon-reload");
      return { code: 0, err: "", out: "Id=" + service.unit + "\nLoadState=not-found\nActiveState=inactive\nDropInPaths=\nFragmentPath=\nJob=" };
    };
    const remove = (root: string) => exclusive(data, "remove", () => removeRpeService(service, manager, root));
    await expect(remove(data + "-other")).rejects.toThrow();
    overrides.ExecStartPre = "not the approved pre-start";
    await expect(remove(data)).rejects.toThrow();
    delete overrides.ExecStartPre;
    expect(actions).toEqual([]);
    await remove(data);
    expect(await Bun.file(service.file).exists()).toBeFalse();
    expect(actions).toEqual(["daemon-reload"]);
  });

  test("an orphaned installer leaves its candidate gated until serve proves it under the abandoned lock", async () => {
    const m = await replacement();
    const c = await enrolled(m);
    const { d, fields, copy, hash, request, service } = m;
    const ctl = d.ctl;
    let lost = false;
    d.ctl = async args => {
      if (lost) throw new Error("unavailable");
      const answer = await ctl(args);
      if (args[0] === "start") {
        lost = true;
        throw new Error("lost reply");
      }
      return answer;
    };
    await expect(exclusive(data, "update", () => install(request, d))).rejects.toThrow("rollback is incomplete");
    expect(transition(data)?.phase).toBe("testing");
    await expect(acquire(data, "recovery")).rejects.toThrow();
    d.ctl = ctl;
    fields.MainPID = String(process.pid);
    const pulse = { invocation: fields.InvocationID, pid: process.pid, boot: "1".padStart(32, "d"), sequence: 2,
      target: c.target, build: "new2" };
    const arrive = (boot: string) => copy.cameUp({ d, service, config: request.config, hash,
      pulse: { ...pulse, boot }, signal: new AbortController().signal });
    await expect(arrive("f".repeat(32))).rejects.toThrow("verified return");
    expect(transition(data)?.phase).toBe("testing");
    await arrive(pulse.boot);
    expect((await approvedRuntime(c)).hash).toBe(hash);
    expect(transition(data)).toBeNull();
    expect(m.starts).toHaveLength(1);
  });

  test("a torn return reservation requires a stopped verified unit and an explicit installer", async () => {
    const { d, service, request, fields, actions, bun, overrides } = await replacement();
    const repair = () => repairInstallation(data, d, service, bun, request.config);
    await writeFile(returning(data), "{");
    await expect(acquire(data, "recovery")).rejects.toThrow();
    await expect(repair()).rejects.toThrow("Cannot verify");
    expect(await Bun.file(returning(data)).exists()).toBeTrue();
    Object.assign(fields, { ActiveState: "inactive", SubState: "dead", MainPID: "0", InvocationID: "" });
    overrides.Id = "rpe-elsewhere.service";
    await expect(repair()).rejects.toThrow("Cannot verify");
    delete overrides.Id;
    await expect(repair()).rejects.toThrow("Reconciled");
    expect(await Bun.file(returning(data) + ".interrupted").text()).toBe("{");
    expect(actions).toEqual([]);
    (await acquire(data, "backup")).release();
  });

  test("the installer repairs a no-start promotion under one reservation and can resume a denied fallback", async () => {
    const m = await replacement();
    const c = await enrolled(m);
    const { d, service, request, fields, actions, bun, swap, hash } = m;
    await exclusive(data, "update", async () => {
      await expectReturn(data, await Bun.file(pulseFile(data)).json(), "new2", hash, c.statement);
      await swap();
    });
    Object.assign(fields, { ActiveState: "inactive", SubState: "dead", MainPID: "0", InvocationID: "" });
    const ctl = d.ctl;
    let denied = true;
    d.ctl = async args => {
      if (args[0] === "start") {
        await expect(acquire(data, "recovery")).rejects.toThrow();
        expect((await approvedRuntime(c)).build).toBe("old1");
        expect(await Bun.file(returning(data)).exists()).toBeFalse();
        if (denied) return { code: 1, out: "", err: "denied" };
      }
      return ctl(args);
    };
    const repair = () => repairInstallation(data, d, service, bun, request.config);
    await expect(repair()).rejects.toThrow();
    expect(transition(data)?.phase).toBe("returning");
    await expect(acquire(data, "update")).rejects.toThrow();
    denied = false;
    await expect(repair()).rejects.toThrow("Reconciled");
    expect(transition(data)).toBeNull();
    expect(actions).toEqual(["daemon-reload", "daemon-reload", "start rpe-reader.service"]);
    expect(await current()).toContain("old1");
  });

  test("a late settings failure restores the effective cap, both copies and enrollment", async () => {
    const m = await replacement();
    const c = await enrolled(m);
    const { request, d, p, old } = m;
    const paths = dataPaths(data);
    const prior = "service:\n  memory: 768M\n  managerStopSeconds: 45\n";
    await writeFile(paths.globalConfig, prior);
    await expect(exclusive(data, "update", () => install({
      ...request, memory: { before: "768M", next: "infinity" },
      async verifySettings(_config, _commit, published) {
        if (published) {
          expect((await loadConfig(paths, {})).service.memory).toBe("infinity");
          throw new Error("readback failed");
        }
      },
    }, d))).rejects.toThrow("readback failed");
    expect((await loadConfig(paths, {})).service.memory).toBe("768M");
    expect((await approvedRuntime(c)).text).toBe(old);
    expect(await current()).toContain("old1");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(transition(data)).toBeNull();
  });

  test("a staged explicit Update refuses unsafe budgets or windows before giving up its process and checks the pulse again", async () => {
    const { hash, copy, p, ctl, service, text, bun, processOf, actions } = await managed();
    const pulse = await Bun.file(pulseFile(data)).json();
    let elapsed = 1;
    let stopMs = 20000;
    let planned: PlannedSwap | undefined;
    let after: (() => Promise<void>) | undefined;
    const file: AppFile = {
      path: join(p.current, "rpe.js"), settings: async () => ({ ...SETTINGS, restart: false }),
      service: async () => true, sleep: async () => {}, buildOf: async () => ({ build: "old1" }), startsOn: async () => null,
      restart(run) { after = run; },
      async prepareSwap(facts) {
        await expect(acquire(data, "backup")).rejects.toThrow();
        planned = await planSwap(ctl, service, text, data, bun, facts, pulse, stopMs, processOf, elapsed);
      },
      copy: { ...copy, async swapIn(from, to, keep, hash) {
        await managedSwap(ctl, service, text, data, bun, async () => {
          await copy.swapIn(from, to, keep, hash);
          await writeFile(pulseFile(data), JSON.stringify({ ...pulse, boot: "c".repeat(32) }));
        }, { from, to, hash, keep }, processOf, elapsed, planned);
      } },
    };
    const builds = new Builds({ data, version: "old1", file, log: lineLog(() => {}) });
    builds.recoveryActivity(() => "unknown" as const);
    await builds.start();
    expect((await builds.arrived(hash)).taken).toBeTrue();
    await expect(builds.now()).rejects.toThrow("start window");
    elapsed = 60001;
    stopMs = 30000;
    await expect(builds.now()).rejects.toThrow();
    expect(after).toBeUndefined();
    expect(builds.maintenance).toBeFalse();
    expect(actions).toEqual([]);
    stopMs = 20000;
    expect((await builds.now()).restart).toBe("restarting");
    const lock = builds.takeReservation()!;
    try {
      await expect(after!()).rejects.toThrow();
      expect(transition(data)).toBeNull();
      expect(await current()).toContain("old1");
      expect(actions).toEqual([]);
    } finally {
      lock.release();
      builds.close();
    }
  });

  for (const mode of ["installer", "migration", "Update"] as const) test(mode + " verifies serve through its socket, gate and main-loop pulse", async () => {
    const m = await replacement();
    const c = await enrolled(m);
    const { fields, config, p, hash, swap, prestart, processOf } = m;
    const original = process.env.INVOCATION_ID;
    const invocation = "e".repeat(32);
    const io = cliIo();
    const calls: number[] = [];
    const local = spyOn(manager, "localManager").mockReturnValue(async args => {
      if (args[0] !== "show") throw new Error("Unexpected manager action");
      if (args[1] === "--property=MainPID") return { code: 0, err: "", out: String(process.pid) };
      if (transition(data)) {
        await expect(acquire(data, "backup")).rejects.toThrow();
        calls.push((await Bun.file(pulseFile(data)).json()).sequence);
      }
      return m.ctl(args);
    });
    const proc = spyOn(manager, "runningProcess").mockImplementation(processOf);
    try {
      const serve = async () => {
        fields.InvocationID = process.env.INVOCATION_ID = invocation;
        fields.MainPID = String(process.pid);
        return serveCommand(dataPaths(data), config, {
          ...io, env: { XDG_CONFIG_HOME: root, INVOCATION_ID: invocation },
          out(line) {
            io.out(line);
            if (mode !== "migration" && line.includes("listens on")) io.stop();
          },
        }, { appFile: join(p.current, "rpe.js"), version: "new2", areas: [{ name: "fixture", started(app) {
          expect(app.builds.barred).toBeTrue();
          if (mode !== "migration") app.builds.recoveryActivity(() => "idle" as const);
          app.builds.registered("new2");
          expect(app.builds.status().extension).toBe("new2");
        } }] });
      };
      if (mode === "Update") {
        await exclusive(data, "update", async () => {
          await expectReturn(data, await Bun.file(pulseFile(data)).json(), "new2", hash, c.statement);
          await swap();
        });
        await prestart();
        expect(await serve()).toBe(0);
        expect(calls[0]).toBeGreaterThanOrEqual(2);
        expect(calls.at(-1)).toBeGreaterThan(calls[0]!);
      } else {
        const { d, request } = m;
        const ctl = d.ctl;
        const sample = d.sample;
        let running: Promise<number> | undefined;
        let last = 0;
        let launching = false;
        d.ctl = async args => {
          if (args[3]?.includes("NRestarts")) {
            const pre = launching;
            launching = false;
            const state = { ...fields, NRestarts: 0, ...(pre ? { Job: "42", MainPID: "0", ActiveState: "activating", SubState: "start-pre" } : {}) };
            return { code: 0, err: "", out: Object.entries(state).map(([k, v]) => k + "=" + v).join("\n") };
          }
          if (args[0] === "--job-mode=fail") {
            expect(args).toEqual(["--job-mode=fail", "--show-transaction", "--no-block", "start", fields.Id]);
            await ctl(["start", fields.Id]);
            launching = true;
            running = serve();
            running.catch(() => {});
            return { code: 0, err: "", out: "Enqueued anchor job 42 " + fields.Id + "/start." };
          }
          const result = await ctl(args);
          if (args[0] === "start") {
            running = serve();
            running.catch(() => {});
          }
          return result;
        };
        d.sample = async (...args) => {
          if (!running) return sample(...args);
          const [ctl, unit, text, cfg, path, bun, uid, hold] = args;
          const observed = await manager.sampleRuntime(ctl, unit, text, cfg, path, bun, uid, hold, processOf);
          if (observed.ready) {
            if (mode === "migration" && !observed.ready.returning) {
              expect(transition(data)?.phase).toBe("confirmed");
              expect(observed.ready.updating).toBe(false);
              expect(observed.ready.work).toBe("unknown");
            } else expect(observed.ready).toMatchObject({ work: "unknown", returning: true, updating: true });
            last = observed.ready.sequence;
          }
          return observed;
        };
        try {
          if (mode === "migration") {
            const cutover = { owner: "fixture", marks: [] };
            await exclusive(data, "migration", () => install({ ...request, config, cutover }, d, async lifecycle => {
              await lifecycle.stop();
              await lifecycle.start(config);
              await lifecycle.commit(async () => {
                expect(transition(data)?.cutover?.candidate).toMatchObject({ invocation, pid: process.pid });
                await expect(acquire(data, "backup")).rejects.toThrow();
              });
              expect(transition(data)).toBeNull();
              return true;
            }));
          } else await exclusive(data, "update", () => install({ ...request, config }, d));
          if (mode === "migration") io.stop();
          expect(last).toBeGreaterThanOrEqual(2);
          expect(await running!).toBe(0);
        } finally {
          io.stop();
          await running?.catch(() => {});
        }
      }
      expect(transition(data)).toBeNull();
      expect(await Bun.file(returning(data)).exists()).toBeFalse();
      expect((await approvedRuntime(c)).hash).toBe(hash);
      (await acquire(data, "backup")).release();
    } finally {
      proc.mockRestore();
      local.mockRestore();
      if (original === undefined) delete process.env.INVOCATION_ID;
      else process.env.INVOCATION_ID = original;
    }
  });

  // Work backwards from the current script and check each version against its shipped hash.
  const camelliaStart = BEFORE_START.replace(
    /const priorHashes = .*;\n  check\(!t\.previous \|\| script === t\.pre \|\| priorHashes\.has\(sha\(t\.pre\)\)\);/,
    `check(!t.previous || script === t.pre || sha(t.pre) === "${statedHash(LEGACY_START)}" || sha(t.pre) === "${PREVIOUS_START_HASH}");`,
  );
  const balboStart = camelliaStart
    .replace(/\nfunction readSchemaVersion\(dbPath\) \{[^]*?\nfunction manager\(t\) \{/, "\nfunction manager(t) {")
    .replace(/const lock = join\(data, "\.service", "lock\.pid"\);[^]*?if \(t\?\.kind === "update"\) reserve\(\);/, [
      "const lock = join(data, \".service\", \"lock.db\");",
      "// A persisted intention is not a delegation after its writer has gone.",
      "function delegated(owner) {",
      "  const holder = join(data, \".service\", \"lock.holder\");",
      "  const same = () => {",
      "    const text = read(holder);",
      "    const current = JSON.parse(text);",
      "    const s = stat(holder);",
      "    const receipt = current && sha(JSON.stringify({ text, stamp: [s.dev, s.ino, s.ctimeNs].join(\"/\"), mode: Number(s.mode & 0o777n) }));",
      "    return current && receipt === t.cutover.launch.lease && current.pid === owner.pid && current.since === owner.since && current.what === owner.what;",
      "  };",
      "  safe(lock);",
      "  check([\"migration\", \"repair\"].includes(owner.what) && same());",
      "  const witness = new Database(lock, { readonly: true });",
      "  try {",
      "    witness.run(\"PRAGMA busy_timeout = 0\");",
      "    witness.query(\"SELECT count(*) FROM sqlite_master\").get();",
      "    return false;",
      "  } catch (error) {",
      "    return error.code === \"SQLITE_BUSY\" && same();",
      "  } finally { witness.close(); }",
      "}",
      "let db;",
      "function reserve() {",
      "  if (db) return;",
      "  if (!stat(lock)) {",
      "    check(!stat(join(data, \".service\", \"return\")));",
      "    return;",
      "  }",
      "  safe(lock);",
      "  db = new Database(lock, { readwrite: true });",
      "  db.run(\"PRAGMA busy_timeout = 0\");",
      "  db.run(\"BEGIN EXCLUSIVE\");",
      "  process.on(\"exit\", () => db.close());",
      "  check(JSON.stringify(t) === read(journal) && JSON.stringify(m) === JSON.stringify(JSON.parse(read(marker))));",
      "}",
      "if (t?.kind === \"update\") reserve();",
    ].join("\n"))
    .replace("    if (t?.candidate) assertNoSchemaDowngrade(current, t.candidate.build, t.candidate.schemaVersion);\n", "")
    .replace("  assertNoSchemaDowngrade(good, m?.from, m?.schemaVersion);\n", "")
    .replace("  if (t.original) assertNoSchemaDowngrade(stat(current) && stamp(current) === t.originalStamp ? current : good, t.original.build, t.original.schemaVersion);\n", "");
  const previousStart = balboStart.replace("const gid = process.getgid();\n", "")
    .replace(/    const okMode = [^]*?check\(okMode\);/, "    check((Number(s.uid) === owner || s.uid === 0n) && !(s.mode & 0o022n));")
    .replace(` || sha(t.pre) === "${PREVIOUS_START_HASH}"`, "");

  test("managed pre-start recognizes only the exact current and shipped scripts", () => {
    expect(statedHash(previousStart)).toBe(PREVIOUS_START_HASHES[0]);
    expect(statedHash(balboStart)).toBe(PREVIOUS_START_HASHES[1]);
    expect(statedHash(camelliaStart)).toBe(PREVIOUS_START_HASHES[2]);
    for (const script of [BEFORE_START, previousStart, balboStart, camelliaStart]) {
      expect(managedStart(script)).toBeTrue();
      expect(managedStart(script + " ")).toBeFalse();
    }
    expect(managedStart(LEGACY_START)).toBeFalse();
  });

  test("a service refresh replaces only the exact previous pre-start even on the same build", async () => {
    const { p, request, d, actions, text, service } = await replacement();
    await build("old1");
    request.version = "old1";
    await writeFile(service.file, text);
    const refresh = () => exclusive(data, "update", () => install(request, d));
    await writeFile(p.beforeStart, previousStart + " ");
    await expect(refresh()).rejects.toThrow("Cannot verify");
    expect(actions).toEqual([]);
    await writeFile(p.beforeStart, previousStart);
    await chmod(p.current, 0o775);
    await refresh();
    expect(await readFile(p.beforeStart, "utf8")).toBe(BEFORE_START);
    expect(await current()).toContain("old1");
  });

  test.each([
    ["previous", previousStart],
    ["balbo", balboStart],
  ] as const)("a failed managed Update restores the exact %s pre-start", async (_, script) => {
    const { p, swap, prestart } = await managed();
    await writeFile(p.beforeStart, script);
    await exclusive(data, "update", () => swap());
    expect(await readFile(p.beforeStart, "utf8")).toBe(BEFORE_START);
    await writeFile(join(p.current, "rpe.js"), "// damaged");
    await prestart();
    expect(await readFile(p.beforeStart, "utf8")).toBe(script);
    expect(await current()).toContain("old1");
    expect(transition(data)).toBeNull();
    expect(await Bun.file(p.swapped).exists()).toBeFalse();
  });

  test("a recognized pre-start cannot stand in for a different journaled candidate", async () => {
    const { p, swap } = await managed();
    await exclusive(data, "update", () => swap());
    const t = transition(data)!;
    await writeFile(p.beforeStart, balboStart);
    await expect(verifyCandidate(data, t)).rejects.toThrow("Cannot verify");
    await expect(verifyCandidate(data, { ...t, candidatePreHash: undefined })).rejects.toThrow("Cannot verify");
  });

  test("pre-start rejects a modified prior script before spending a start", async () => {
    const { p, swap, prestart } = await managed();
    await exclusive(data, "update", () => swap());
    await writeFile(journal(data), JSON.stringify({ ...transition(data), pre: balboStart + " " }));
    await prestart("Unsafe service transition.");
    expect(await Bun.file(p.swapped).json()).toMatchObject({ starts: 0 });
    expect(() => transition(data)).toThrow("Cannot verify");
  });

  test.each([
    ["current", BEFORE_START, statedHash(BEFORE_START)],
    ["previous", previousStart, undefined],
    ["balbo", balboStart, PREVIOUS_START_HASHES[1]],
    ["camellia", camelliaStart, PREVIOUS_START_HASHES[2]],
  ] as const)("one owner confirms an Update begun by the %s build under the return reservation", async (updater, script, candidatePreHash) => {
    const { hash, copy, swap, prestart, request, d, service, config, fields, p, starts, text, bun, processOf } = await replacement();
    const prior = await Bun.file(pulseFile(data)).json();
    await exclusive(data, "update", async () => {
      await expectReturn(data, prior, "new2", hash, await copy.installed());
      await swap();
    });
    // Reproduce the journal, script and lock file left by the outgoing updater.
    if (updater !== "current") {
      await writeFile(p.beforeStart, script);
      await writeFile(journal(data), JSON.stringify({ ...transition(data), pre: script, candidatePreHash }));
    }
    if (updater === "previous" || updater === "balbo") await writeFile(join(data, ".service", "lock.db"), "");
    const pending = transition(data)!;
    expect(pending.pre).toBe(script);
    expect(pending.candidatePreHash).toBe(candidatePreHash);

    async function confirm(build: string, hash: string, invocation: string) {
      await prestart();
      starts.push(await current());
      const pulse = { boot: String(starts.length).padStart(32, "d"), invocation, pid: process.pid, sequence: 2, target: target(config), build };
      fields.InvocationID = invocation;
      await writeFile(pulseFile(data), JSON.stringify(pulse));
      await finishReturn(data, pulse, hash, async handoff => {
        await expect(acquire(data, "recovery")).rejects.toThrow();
        await verifyRuntime(d.ctl, service, text, data, bun);
        await copy.cameUp({ handoff, d, service, config: request.config, pulse, hash, signal: new AbortController().signal });
      });
      expect(transition(data)).toBeNull();
      expect(await Bun.file(p.swapped).exists()).toBeFalse();
      expect(await Bun.file(returning(data)).exists()).toBeFalse();
      (await acquire(data, "recovery")).release();
      return pulse;
    }
    const pulse = await confirm("new2", hash, "e".repeat(32));
    expect(await readFile(p.beforeStart, "utf8")).toBe(script);
    if (updater !== "balbo" && updater !== "camellia") return;

    // The next Update runs on the new runtime with the outgoing script still installed.
    const facts = { from: "new2", to: "new3", keep: 1, hash: await build("new3") };
    await exclusive(data, "update", async () => {
      expect(await copy.fetch(facts.hash)).toEqual({ build: facts.to });
      const plan = await planSwap(d.ctl, service, text, data, bun, facts, pulse, 20000, processOf, 60001);
      await expectReturn(data, pulse, facts.to, facts.hash, hash);
      await managedSwap(d.ctl, service, text, data, bun, () => copy.swapIn(facts.from, facts.to, facts.keep, facts.hash), facts, processOf, 60001, plan);
    });
    expect(transition(data)).toMatchObject({ pre: script, candidatePreHash: statedHash(BEFORE_START) });
    expect(await readFile(p.beforeStart, "utf8")).toBe(BEFORE_START);
    await confirm(facts.to, facts.hash, "f".repeat(32));
    expect(await readFile(p.beforeStart, "utf8")).toBe(BEFORE_START);
  });

  test("an earlier installation needs an explicit local stop, then bootstrap verifies a fresh boot and retires the previous script", async () => {
    const m = await replacement();
    const { old, p, d, request, fields, actions, starts, service, copy, text, bun, processOf } = m;
    await writeFile(request.service.file, old.replace("TimeoutStopSec=30\n", "").replace("MemoryHigh=614M\n", ""));
    await writeFile(p.beforeStart, LEGACY_START);
    Object.assign(fields, { TimeoutStopUSec: "1min 30s", MemoryHigh: "infinity" });
    await expect(install(request, d)).rejects.toThrow("Stop the earlier service");
    expect(actions).toEqual([]);
    Object.assign(fields, { ActiveState: "inactive", SubState: "dead", MainPID: "0", InvocationID: "" });
    await exclusive(data, "update", () => install(request, d));
    expect(actions).toEqual(["daemon-reload", "start rpe-reader.service"]);
    expect(starts).toEqual(["// build new2\n"]);
    expect(await readFile(p.beforeStart, "utf8")).not.toBe(LEGACY_START);
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("old1");
    expect(transition(data)).toBeNull();

    // The first enrolled Update must use the newly installed script and
    // unit without inheriting the legacy timeout or borrowing its identity.
    const c = await enrolled(m);
    const hash = await build("new3");
    fields.MainPID = String(process.pid);
    const prior = { pid: process.pid, invocation: fields.InvocationID, boot: "1".padStart(32, "d"),
      sequence: 3, build: "new2", target: c.target };
    await writeFile(pulseFile(data), JSON.stringify(prior));
    await exclusive(data, "update", async () => {
      expect(await copy.fetch(hash)).toEqual({ build: "new3" });
      const facts = { from: "new2", to: "new3", keep: 1, hash };
      const plan = await planSwap(d.ctl, service, text, data, bun, facts, prior, 20000, processOf, 60001);
      await expectReturn(data, prior, facts.to, hash, c.statement);
      await managedSwap(d.ctl, service, text, data, bun, () => copy.swapIn(facts.from, facts.to, 1, hash), facts, processOf, 60001, plan);
    });
    await m.prestart();
    starts.push(await current());
    fields.InvocationID = "c".repeat(32);
    const pulse = { ...prior, boot: "2".padStart(32, "d"), invocation: fields.InvocationID, build: "new3", sequence: 2 };
    await finishReturn(data, pulse, hash, handoff =>
      copy.cameUp({ handoff, d, service, config: request.config, pulse, hash, signal: new AbortController().signal }));
    expect((await approvedRuntime(c)).hash).toBe(hash);
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("new2");
    expect(transition(data)).toBeNull();
  });

  test("an active same-version refresh negotiates the old deadline and preserves the earlier fallback", async () => {
    const { p, request, d, holds, actions, service, text } = await replacement();
    await build("old1");
    request.version = "old1";
    await install(request, d);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toBeLessThanOrEqual(30000);
    expect(await readFile(service.file, "utf8")).toBe(text);
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(actions).toEqual(["stop rpe-reader.service", "daemon-reload", "start rpe-reader.service"]);
    await install(request, d);
    expect(actions).toHaveLength(3);
    expect(transition(data)).toBeNull();
  });

  test("start dispatch with a frozen heartbeat restores and checks the previous running installation", async () => {
    const { p, request, d, starts, stall, old, service } = await replacement();
    stall();
    await expect(exclusive(data, "update", () => install(request, d))).rejects.toThrow("verified return");
    expect(starts).toEqual(["// build new2\n", "// build old1\n"]);
    expect(await readFile(service.file, "utf8")).toBe(old);
    expect(await current()).toContain("old1");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("earlier");
    expect(await readFile(p.fellBack, "utf8")).toBe("earlier record");
    expect(transition(data)).toBeNull();
  });

  test("a retry after the installer exits verifies a returned candidate without issuing another stop or start", async () => {
    const { request, swap, d, fields, actions, p, prestart } = await replacement();
    await swap();
    await prestart();
    fields.InvocationID = "f".repeat(32);
    fields.MainPID = "201";
    await expect(install(request, d)).rejects.toThrow("Reconciled");
    expect(actions).toEqual(["daemon-reload"]);
    expect(await current()).toContain("new2");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("old1");
    expect(transition(data)).toBeNull();
  });

  test("retention rotates only after a verified return and never discards the newest known-good copy", async () => {
    const { request, d, p } = await replacement();
    await install({ ...request, keep: 2 }, d);
    expect(await current()).toContain("new2");
    expect(await readFile(join(p.knownGood, "rpe.js"), "utf8")).toContain("old1");
    expect(await readFile(join(p.knownGood + "-2", "rpe.js"), "utf8")).toContain("earlier");
    expect(transition(data)).toBeNull();
  });

  test("migration failure after a healthy start unwinds the candidate before restoring the prior running state", async () => {
    const { request, d, actions, starts, service, old } = await replacement();
    const result = await install(request, d, async lifecycle => {
      await lifecycle.stop();
      await lifecycle.start(request.config);
      await lifecycle.stopNew();
      await lifecycle.undo();
      return null;
    });
    expect(result).toBeNull();
    expect(starts).toEqual(["// build new2\n", "// build old1\n"]);
    expect(actions.filter(action => action === "stop rpe-reader.service")).toHaveLength(2);
    expect(await readFile(service.file, "utf8")).toBe(old);
    expect(transition(data)).toBeNull();
  });

  test("tampered source and an in-flight job are both refused before stopping the old service", async () => {
    const { request, actions, source, d, overrides } = await replacement();
    overrides.Job = "17";
    await expect(install(request, d)).rejects.toThrow();
    delete overrides.Job;
    await writeFile(source, "// other");
    await expect(install(request, d)).rejects.toThrow();
    expect(actions).toEqual([]);
    expect(await current()).toContain("old1");
  });

  /** RPE running as its installed copy, with a start test that answers `starts`, and a restart that runs what the app does after it has closed. */
  function running(starts: { why: string | null }, over: { gate?: Promise<void>; checking?: () => void; restart?: boolean; log?: (line: string) => void; sleep?: (ms: number) => Promise<void> } = {}) {
    const state = { busy: 0, closed: false, restarted: Promise.withResolvers<void>(), restarts: 0 };
    const copy = copyUpdate(data, join(dist, "rpe.js"), async () => {
      over.checking?.();
      await over.gate;
      return starts.why;
    });
    const file: AppFile = {
      path: join(appCopyPlaces(data).current, "rpe.js"),
      buildOf: async () => ({ failed: "not asked" }),
      startsOn: async () => null,
      settings: async () => ({ ...SETTINGS, restart: over.restart ?? SETTINGS.restart }),
      service: async () => true,
      restart: (after) => {
        state.restarts++;
        void (after?.() ?? Promise.resolve()).then(() => state.restarted.resolve());
      },
      sleep: over.sleep ?? ((ms) => Bun.sleep(ms)),
      copy,
    };
    const builds = new Builds({ version: "old1", file, log: lineLog(over.log ?? (() => undefined)) });
    // A count read from parts the app has closed fails, as a closed database does.
    builds.counts(() => {
      if (state.closed) throw new RangeError("Cannot use a closed database");
      return state.busy;
    });
    return { builds, state, copy };
  }

  test("the running copy holds the documents of the build it runs, RPE's and RPH's, inside the web app's folder, and the build's statement counts them", async () => {
    const docs = join(appCopyPlaces(data).current, "ui", "_docs");
    const copied = async (): Promise<string[]> => [await readFile(join(docs, "rpe", "guide.md"), "utf8"), await readFile(join(docs, "rph", "files.md"), "utf8")];
    expect(await copied()).toEqual(["guide of old1", "harness files of old1"]);

    // The statement lists the documents, so a changed one is not the build that was stated; and it names nothing beside the app but what every earlier build's copier takes.
    const stated = await build("new2");
    const listed = Object.keys((await statementOf(dist, "new2")).files);
    expect(listed).toEqual(expect.arrayContaining(["ui/_docs/rpe/guide.md", "ui/_docs/rph/files.md"]));
    expect([...new Set(listed.map((path) => path.split("/")[0]))].sort()).toEqual(["guidance", "guidance-harness", "rpe.js", "ui"]);
    expect(await verifyBuild(dist, stated)).toMatchObject({ hash: stated });
    await writeFile(join(dist, "ui", "_docs", "rpe", "guide.md"), "changed after the statement");
    expect(await verifyBuild(dist, stated)).toMatchObject({ refused: expect.stringContaining("ui/_docs/rpe/guide.md is not the file the build stated") });
    await writeFile(join(dist, "ui", "_docs", "rpe", "guide.md"), "guide of new2");

    // A build taken in is copied whole: the documents of the build that runs are the new one's.
    const { builds, state } = running({ why: null });
    await builds.start();
    expect(await builds.arrived(stated)).toMatchObject({ taken: true });
    await state.restarted.promise;
    expect(await copied()).toEqual(["guide of new2", "harness files of new2"]);
  });

  test("a later build that ships a folder this build has never heard of is copied as its statement names it, checked, and taken", async () => {
    const stated = await build("new3", "shipped", "atlas");
    expect(await verifyBuild(dist, stated)).toMatchObject({ hash: stated });
    // A file of that folder the statement does not name is not taken.
    await writeFile(join(dist, "atlas", "stray.md"), "not stated");
    expect(await verifyBuild(dist, stated)).toMatchObject({ refused: expect.stringContaining("atlas/stray.md is in the build's folders and not in its statement") });
    await rm(join(dist, "atlas", "stray.md"));
    const { builds, state } = running({ why: null });
    await builds.start();
    expect(await builds.arrived(stated)).toMatchObject({ taken: true });
    await state.restarted.promise;
    expect(await readFile(join(appCopyPlaces(data).current, "atlas", "x.md"), "utf8")).toBe("atlas of new3");
  });

  test("a new app file whose files do not match the hash stated for it is not taken, a word with no stated hash is not taken, and RPE says why and runs on", async () => {
    const stated = await build("new2");
    const { builds, state } = running({ why: null });
    await builds.start();
    expect(await builds.arrived(null)).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("no hash");
    expect(await builds.arrived("0".repeat(64))).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("not the same build");
    // A file changed after the build stated it.
    await writeFile(join(dist, "guidance", "a.md"), "changed after the statement");
    expect(await builds.arrived(stated)).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("guidance/a.md is not the file the build stated");
    expect(builds.status().words).toContain("not taken");
    expect(state.restarts).toBe(0);
    expect(await current()).toContain("old1");
  });

  test("a new build that does not start is not taken; one that does is swapped in once no turn or job runs, the one it replaces kept as known-good, and Update now restarts at once", async () => {
    const stated = await build("new2");
    const starts: { why: string | null } = { why: "it does not start on this RPE's data (its check exited with 1)" };
    const { builds, state } = running(starts);
    await builds.start();
    expect(await builds.arrived(stated)).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("does not start");
    expect(await Bun.file(join(appCopyPlaces(data).next, "rpe.js")).exists()).toBe(false);

    starts.why = null;
    state.busy = 1;
    expect(await builds.arrived(stated)).toMatchObject({ taken: true });
    expect(builds.status()).toMatchObject({ disk: "new2", broken: null, restart: "waiting" });
    expect(state.restarts).toBe(0);
    state.busy = 0;
    await state.restarted.promise;
    expect(state.restarts).toBe(1);
    expect(await current()).toContain("new2");
    expect(await readFile(join(appCopyPlaces(data).knownGood, "rpe.js"), "utf8")).toContain("old1");
    expect(JSON.parse(await readFile(appCopyPlaces(data).swapped, "utf8"))).toMatchObject({ from: "old1", to: "new2", starts: 0 });

    // Update now restarts at once, though a turn runs.
    const again = running({ why: null });
    await again.builds.start();
    const next = await build("new3");
    again.state.busy = 3;
    expect(await again.builds.arrived(next, false)).toMatchObject({ taken: true });
    expect(again.state.restarts).toBe(0);
    await again.builds.now();
    await again.state.restarted.promise;
    expect(again.state.restarts).toBe(1);
  });

  test("a restart waiting for a turn lets its wait go once RPE closes under it, and says no restart failed as the parts it counts from close", async () => {
    const lines: string[] = [];
    const sleeping = Promise.withResolvers<void>();
    const woken = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { log: (line) => lines.push(line), sleep: () => (sleeping.resolve(), woken.promise) });
    await builds.start();
    state.busy = 1;
    expect(await builds.arrived(await build("new2"), false)).toMatchObject({ taken: true });
    await sleeping.promise;
    expect(builds.status().restart).toBe("waiting");
    // Update now restarts at once, though the turn runs: the app closes, and what the wait counted from closes with it.
    await builds.now();
    builds.close();
    state.closed = true;
    woken.resolve();
    await state.restarted.promise;
    const turned = Promise.withResolvers<void>();
    setImmediate(turned.resolve);
    await turned.promise;
    expect(state.restarts).toBe(1);
    expect(lines.filter((line) => / error /.test(line))).toEqual([]);
  });

  test("a same-file restart rechecks work admitted during a job count and close releases the wait", async () => {
    const counted = Promise.withResolvers<number>();
    const waiting = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { sleep: () => { waiting.resolve(); return new Promise<void>(() => undefined); } });
    builds.counts(() => counted.promise);
    await builds.restartHere();
    builds.admitted();
    counted.resolve(0);
    await waiting.promise;
    expect(state.restarts).toBe(0);
    builds.close();
    await builds.drained();
    expect(builds.status().restart).toBe("none");
    expect(await builds.busy()).toBeGreaterThan(0);
    expect(state.restarts).toBe(0);
  });

  test("an unreadable count fails the restart and is never mistaken for idle", async () => {
    const error = Promise.withResolvers<string>();
    const { builds, state } = running({ why: null }, { log: (line) => { if (line.includes(" error ")) error.resolve(line); } });
    builds.counts(async () => { throw new Error("broken ledger"); });
    await builds.restartHere();
    expect(await error.promise).toContain("broken ledger");
    expect(state.restarts).toBe(0);
    expect(builds.status().restart).toBe("none");
  });

  test("a genuine failure on a late count remains visible after the restart wait ends", async () => {
    const count = Promise.withResolvers<number>();
    const error = Promise.withResolvers<string>();
    const { builds, state } = running({ why: null }, { log: (line) => { if (line.includes(" error ")) error.resolve(line); } });
    builds.counts(() => count.promise);
    await builds.restartHere();
    builds.close();
    await builds.drained();
    count.reject(new Error("unrelated failure"));
    expect(await error.promise).toContain("unrelated failure");
    expect(state.restarts).toBe(0);
  });

  test("an automatic update cannot restart after close wins a pending count", async () => {
    const count = Promise.withResolvers<number>();
    const counting = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null });
    builds.counts(() => { counting.resolve(); return count.promise; });
    await builds.arrived(await build("new2"));
    await counting.promise;
    builds.close();
    await builds.drained();
    count.resolve(0);
    expect(state.restarts).toBe(0);
    expect(builds.status().restart).toBe("none");
  });

  test("Update now pressed while a new build is being checked is remembered and carried out when it is ready, though update.restart is off; the answer says so, and a press while it restarts changes nothing", async () => {
    const stated = await build("new2");
    const gate = Promise.withResolvers<void>();
    const checking = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { gate: gate.promise, checking: checking.resolve, restart: false });
    await builds.start();
    const arriving = builds.arrived(stated);
    await checking.promise;
    const pressed = await builds.now();
    expect(pressed).toMatchObject({ restart: "waiting" });
    expect(pressed.words).toContain("You pressed Update now: RPE will restart on build new2 as soon as it has checked that it starts.");
    expect(state.restarts).toBe(0);
    gate.resolve();
    await arriving;
    await state.restarted.promise;
    expect(state.restarts).toBe(1);
    expect(await current()).toContain("new2");
    await builds.now();
    expect(state.restarts).toBe(1);
  });

  test("the extension's word is answered at once, before the check that the build starts, which runs after it; a word with no hash is refused in the answer", async () => {
    const stated = await build("new2");
    const gate = Promise.withResolvers<void>();
    const checking = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { gate: gate.promise, checking: checking.resolve });
    await builds.start();
    expect(builds.told(null)).toMatchObject({ taken: false, words: expect.stringContaining("no hash") });
    expect(builds.told(stated)).toMatchObject({ taken: true });
    await checking.promise;
    expect(builds.status().update?.stages.at(-1)).toMatchObject({ stage: "started", state: "going" });
    gate.resolve();
    await state.restarted.promise;
    expect(await current()).toContain("new2");
  });

  test("a swapped-in build that never comes up is replaced by the known-good copy after update.startTries starts, and status says what happened", async () => {
    const stated = await build("new2");
    const { builds, state, copy } = running({ why: null });
    await builds.start();
    await builds.arrived(stated);
    await state.restarted.promise;
    const places = appCopyPlaces(data);
    // The unit's pre-start step, as the service runs it: each start counts while the new build has not come up.
    const preStart = async (): Promise<void> => {
      const run = Bun.spawn([process.execPath, places.beforeStart, data, String(SETTINGS.startTries)], { stdout: "ignore", stderr: "pipe" });
      expect(await run.exited).toBe(0);
    };
    await preStart();
    await preStart();
    expect(await current()).toContain("new2");
    await preStart();
    expect(await current()).toContain("old1");
    expect(await Bun.file(places.swapped).exists()).toBe(false);
    expect(await copy.fellBack()).toContain("did not come up");
    const told = running({ why: null });
    await told.builds.start();
    expect(told.builds.status().words).toContain("put back the known-good copy");
    // A build that comes up lets its mark go, and is never put back.
    await mkdir(places.knownGood, { recursive: true });
    await writeFile(places.swapped, JSON.stringify({ from: "old1", to: "new2", starts: 1 }));
    await copy.cameUp();
    await preStart();
    expect(await Bun.file(places.swapped).exists()).toBe(false);
    expect(await current()).toContain("old1");
  });
});

describe("the extension's word that an app file arrived", () => {
  test("the extension's key calls the route and a word with no stated hash is not taken; a page token cannot call it", async () => {
    const bed = await makeBed();
    try {
      const app = await bed.open({ areas: [{ name: "service", mount: (a) => a.routes.add("service", serviceRoutes(a)) }] });
      const server = await app.start();
      const url = `http://127.0.0.1:${server.port}${ARRIVED_PATH}`;
      const ask = (token: string): Promise<Response> => fetch(url, { method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: "{}" });
      const extension = await makeKey(app, "extension");
      const word = await ask(extension);
      expect(word.status).toBe(200);
      expect(await word.json()).toMatchObject({ taken: false });
      const page = await app.auth.mintPageToken(OWNER, "extension");
      expect((await ask(page.token)).status).toBeGreaterThanOrEqual(401);
      expect((await ask(page.token)).status).toBeLessThan(500);
    } finally {
      await bed.remove();
    }
  });
});
