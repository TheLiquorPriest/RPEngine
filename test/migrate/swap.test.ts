// The swap and going back, through RPE's own command line: `rpe up` against the migration fixture, a
// stand-in for the address today's runtime listens on (its `GET /healthz` while today's service runs,
// RPE's status once RPE's service runs), an injected user manager that checks both services and
// records each action, and a stand-in Lumiverse for the sign-in, the
// connections and the extensions list. `up` stops today's service only once it is idle, then backs up
// and migrates; RPE takes today's loopback (its address, its model name, its key), so today's
// connection, never changed, reaches RPE; RPE's service starts in today's place, and today's is
// switched off only once RPE answers. A failure from the stop on puts back what was done. A second
// `up` waits for nothing and duplicates nothing; `down` stops and removes RPE's service and leaves its
// data; and today's storage keeps its checksums throughout.

import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type App, lineLog, openApp, openExistingRpePostgres, openRpePostgres, rawRoute } from "../../src/app";
import { type CliIO, runCli } from "../../src/app/cli";
import { dataPaths, loadConfig } from "../../src/app/config";
import { STATEMENT_FILE, statementOf, statementText } from "../../src/app/build-statement";
import type { Host } from "../../src/app/commands/up-service";
import { copyUpdate } from "../../src/app/app-copy";
import { takeFolderLock } from "../../src/app/data-folder";
import { activeOwner, finishReturn, operationRoot } from "../../src/app/recovery/operation";
import * as ports from "../../src/app/commands/ports";
import * as manager from "../../src/app/recovery/manager";
import { newId, pulseFile, RuntimeControl, target, type Health } from "../../src/app/recovery/runtime";
import { Builds } from "../../src/app/update";
import { SecretsFile } from "../../src/app/secrets";
import { journal, transition } from "../../src/app/recovery/unit-transition";
import type { Driver } from "../../src/app/recovery/unit-install";
import { approvedRuntime, consentFile, initializeInstallation, repository, type Consent } from "../../src/app/recovery/enrollment";
import { initializeJournal } from "../../src/app/recovery/enrollment-journal";
import * as unit from "../../src/app/recovery/unit";
import * as cutovers from "../../src/migrate/cutover";
import { CapturingFold } from "../../src/migrate/capture";
import { failureFile, failuresFolder, readFailure, unreadFile } from "../../src/migrate/failures";
import { sha256 } from "../../src/migrate/files";
import { PREVIOUS_PERMISSIONS } from "../../src/migrate/going-back";
import { isRecord } from "../../src/shared/json";
import { say } from "../../src/shared/lines";
import { buildFixture, CHARACTER, CHAT, IDENT, OTHER_USER, RUNTIME, STRAY, treeSums, USER, USERNAME, type Fixture } from "./fixture";

const PASSWORD = "invented swap password";
const TODAYS_CONNECTION = "conn-today";
/** The call that marks today's connection as RPE's, and (the same call) takes the mark off; what the put-back says of it. */
const MARKED = `PUT /api/v1/connections/${TODAYS_CONNECTION}`;
const MARK_OFF = `the mark on "LumiRPEngine" (${TODAYS_CONNECTION}) is taken off`;
/** The loopback key whose hash the fixture's registry holds, and the model name today's connection names. */
const LOOPBACK_KEY = "lah_key";
const TODAYS_MODEL = `lumiah-${IDENT}`;
const UNIT = `rpe-${USERNAME}.service`;
/** The light build's manifest asks for these (`spindle.json`). */
const LIGHT = ["interceptor", "generation_parameters", "generation", "cors_proxy", "ui_panels"];
/** The fixture's other Lumiverse user, by the name it signs in with: theirs is the same invented password. */
const OTHER_NAME = "someone-else";
const ACCOUNTS: Readonly<Record<string, string>> = { [USERNAME]: USER, [OTHER_NAME]: OTHER_USER };
/** The build this rpe is, as the tests run it. */
const BUILD = "test";
/** A backend file as the build stamps one, as far as its build goes: `scripts/build.ts` writes the id in where the code reads it. */
const backendOf = (build: string): string => `// @bun\nfunction pipeOptions(options) {\n  return { build: options.build ?? ${JSON.stringify(build)} ?? "dev" };\n}\n`;
/** Lumiverse's id for the installed extension, as its list gives it beside the identifier. */
const EXTENSION_ID = "ext-installed-1";

interface Profile {
  id: string;
  name: string;
  provider: string;
  api_url: string;
  model: string;
  has_api_key: boolean;
  /** What a connection holds of its own; Lumiverse replaces it whole when it is updated. */
  metadata?: Record<string, unknown>;
}

interface LumiverseStandIn {
  url: string;
  connections: Map<string, Profile>;
  /** What Lumiverse says the installed extension's manifest asks for, and the permissions it has granted it. */
  extension: { permissions: string[]; granted: string[] };
  /** Every call that changes something, as `METHOD path`. */
  changes: string[];
  stop(): Promise<void>;
}

/** Lumiverse as `rpe up` meets it: the username sign-in and `get-session`, the connections routes, and the extensions list. Today's build's own connection is there already, at `todaysUrl`. */
function lumiverseStandIn(todaysUrl: string): LumiverseStandIn {
  const connections = new Map<string, Profile>([[TODAYS_CONNECTION, { id: TODAYS_CONNECTION, name: "LumiRPEngine", provider: "custom", api_url: todaysUrl, model: TODAYS_MODEL, has_api_key: true }]]);
  const extension = { permissions: [...LIGHT], granted: [...LIGHT] };
  const changes: string[] = [];
  /** Live session tokens, by the user each signs in as. */
  const live = new Map<string, string>();
  let made = 0;
  const shown = (p: Profile) => ({ ...p, preset_id: null, is_default: false, metadata: p.metadata ?? {}, created_at: 1, updated_at: 1 });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const body: unknown = request.method === "POST" || request.method === "PUT" ? await request.json() : null;
      if (request.method === "POST" && pathname === "/api/auth/sign-in/username") {
        const id = isRecord(body) && typeof body.username === "string" ? ACCOUNTS[body.username] : undefined;
        if (!isRecord(body) || id === undefined || body.password !== PASSWORD) return Response.json({ message: "Invalid username or password" }, { status: 401 });
        const token = `invented-session-${live.size + 1}`;
        live.set(token, id);
        return Response.json({ token, user: { id, username: body.username } });
      }
      const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      if (pathname === "/api/auth/get-session") return Response.json(live.has(token) ? { session: { token }, user: { id: live.get(token) } } : null);
      if (!live.has(token)) return Response.json({ error: "Unauthorized" }, { status: 401 });
      if (request.method === "GET" && pathname === "/api/v1/spindle") return Response.json({ extensions: [{ id: EXTENSION_ID, identifier: IDENT, enabled: true, permissions: extension.permissions }] });
      if (request.method === "GET" && pathname === `/api/v1/spindle/${EXTENSION_ID}/permissions`) return Response.json({ granted: extension.granted });
      if (request.method !== "GET") changes.push(`${request.method} ${pathname}`);
      if (request.method === "GET" && pathname === "/api/v1/connections") return Response.json({ data: [...connections.values()].map(shown), total: connections.size, limit: 50, offset: 0 });
      if (request.method === "POST" && pathname === "/api/v1/connections" && isRecord(body)) {
        const p: Profile = { id: `connection-${++made}`, name: String(body.name), provider: String(body.provider), api_url: String(body.api_url ?? ""), model: String(body.model ?? ""), has_api_key: typeof body.api_key === "string" };
        connections.set(p.id, p);
        return Response.json(shown(p), { status: 201 });
      }
      const p = connections.get(/^\/api\/v1\/connections\/([^/]+)$/.exec(pathname)?.[1] ?? "");
      if (p === undefined) return Response.json({ error: "Not found" }, { status: 404 });
      if (request.method === "GET") return Response.json(shown(p));
      if (request.method === "PUT" && isRecord(body)) {
        Object.assign(p, body);
        return Response.json(shown(p));
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, connections, extension, changes, stop: () => server.stop(true) };
}

describe("the swap, and going back", () => {
  let fixture: Fixture;
  let lumiverse: LumiverseStandIn;
  let place: Server<undefined>;
  /** What today's runtime says it has under way, one answer per ask; the last stays. */
  let answers: { turns: number; requests: number }[] = [];
  let data: string;
  let log: string;
  /** The backups the real run made before the swap left in RPE's data folder: the swap goes ahead only after a real run of his data has passed (§15.3 step 10). */
  let backupsBefore = 0;
  let home: string;
  let unitFolder: string;
  let flags: { today: string; todayOn: string; rpe: string };
  /** The port RPE's config names before the swap. */
  let ownPort: number;

  // Keep the user manager's loaded state across CLI calls. Only a reload
  // picks up a new fragment. The process, user and command are checked
  // independently from the values printed by show.
  const bun = process.execPath;
  const priorUnit = "lumiah-home.service";
  let priorCommand: string[];
  let priorText: string;
  let loaded: string | null = null;
  let enabled = false;
  let starts = 0;
  let resumes = 0;
  let live: { app: App; builds: Builds; runtime: RuntimeControl; admit?: () => Promise<boolean>; returned?: Promise<boolean> } | undefined;
  const closeRuntime = async () => {
    live?.builds.close();
    await live?.runtime.drained();
    await live?.app.close();
    live = undefined;
  };
  async function startRuntime() {
    await closeRuntime();
    const paths = dataPaths(data);
    const config = await loadConfig(paths, {});
    const pending = transition(data);
    let returning = true;
    const copy = copyUpdate(data, join(fixture.root, "build", "rpe.js"), async () => null);
    const previous = process.env.INVOCATION_ID;
    try {
      process.env.INVOCATION_ID = invocation(false);
      const app = await openApp({ paths, config, version: BUILD, areas: [], ui: null, log: lineLog(() => {}), appFile: {
        path: program()[1]!, copy, returning: () => pending?.cutover ? returning : returning &&= existsSync(journal(data)),
        service: async () => true, buildOf: async () => { throw Error(); }, startsOn: async () => null,
        settings: async () => { throw Error(); }, restart: () => { throw Error(); }, sleep: Bun.sleep,
      } });
      app.builds.recoveryActivity(() => "idle" as const);
      live = { app, builds: app.builds, runtime: app.runtime! };
    } finally {
      if (previous === undefined) delete process.env.INVOCATION_ID;
      else process.env.INVOCATION_ID = previous;
    }
    await live.runtime.start();
    if (pending?.cutover) {
      const { runtime, builds } = live;
      live.admit = async () => {
        const pulse = runtime.identity();
        const hash = await copy.installed();
        expect(hash).toBe(pending.candidate.hash);
        await finishReturn(data, pulse, hash, handoff => builds.cameUp({
          d: userManager({}), service: pending.service, config, pulse, hash: hash!, signal: builds.stopping, handoff,
        }));
        returning = false;
        return true;
      };
    }
  }
  const observed: string[] = [];
  const program = () => [bun, join(data, "app", "current", "rpe.js"), "serve", "--data", data];
  const invocation = (prior: boolean) => String(prior ? resumes : starts).padStart(32, prior ? "a" : "b");
  const pid = (prior: boolean) => prior ? 401 + resumes : process.pid;
  const action = (args: string[]) => "{ path=" + bun + " ; argv[]=" + args.join(" ") + " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }";

  // Run the installed script in a separate process so it has to observe
  // the real lock. Every manager query is answered by this fixture.
  async function runPre() {
    const status = await userManager({}).ctl(["show", "--all", "--no-pager", "--property=ExecStart", UNIT]);
    const preload = join(fixture.root, "manager.mjs");
    await writeFile(preload, [
      'import fs from "node:fs";',
      'const exe = "/usr/bin/systemctl";',
      'const real = fs.realpathSync, stat = fs.lstatSync;',
      'fs.realpathSync = (file, ...args) => file === exe ? file : real(file, ...args);',
      'fs.lstatSync = (file, ...args) => file === exe ? { uid: 0n, mode: 0o755n, nlink: 1n, isFile: () => true } : stat(file, ...args);',
      'Bun.spawnSync = argv => {',
      '  if (argv[0] !== exe || argv[1] !== "--user" || argv[2] !== "show" || argv.at(-1) !== ' + JSON.stringify(UNIT) + ') throw Error("action");',
      '  return { exitCode: 0, stdout: ' + JSON.stringify(status.out) + ' };',
      '};',
    ].join("\n"));
    const limit = Number(transition(data)!.candidateLimits!.StartLimitBurst) - 1;
    const run = Bun.spawn([bun, "--preload", preload, join(data, "app", "before-start.mjs"), data, String(limit)],
      { stdout: "ignore", stderr: "pipe" });
    const error = await new Response(run.stderr).text();
    return { code: await run.exited, denied: error.includes("Unsafe service transition") };
  }

  function userManager(fault: Record<string, string>): Driver {
    let disabled = false;
    let starting = false;
    const transaction = ["--job-mode=fail", "--show-transaction", "--no-block", "start", UNIT];
    return {
      async ctl(args) {
        const submitted = args.join(" ") === transaction.join(" ");
        const call = submitted ? "start " + UNIT : args.join(" ");
        const name = args.at(-1);
        const prior = name === priorUnit;
        if (args[0] === "show" && name === "rpe-" + OTHER_NAME + ".service")
          return { code: 4, out: "Id=" + name + "\nLoadState=not-found\nActiveState=inactive\nFragmentPath=\nDropInPaths=\nJob=\n", err: "" };
        if (!prior && name !== UNIT && call !== "daemon-reload") throw Error("Unexpected service");
        const active = existsSync(prior ? flags.today : flags.rpe);
        const result = (code = 0, out = "") => ({ code, out, err: "" });
        if (args[0] === "show") {
          observed.push("show " + name);
          expect(args.slice(0, 3)).toEqual(["show", "--all", "--no-pager"]);
          if (args[3]?.includes("NRestarts")) {
            const pre = starting;
            starting = false;
            return result(0, ["Id=" + UNIT, "InvocationID=" + (active ? invocation(false) : ""), "NRestarts=0",
              "ActiveState=" + (pre ? "activating" : active ? "active" : "inactive"),
              "SubState=" + (pre ? "start-pre" : active ? "running" : "dead"), "Job=" + (pre ? "71" : ""),
              "MainPID=" + (active && !pre ? pid(false) : 0), "InactiveEnterTimestampMonotonic=" + (10000 + starts)].join("\n"));
          }
          expect(args[3]).toContain("ExecStart");
          if (!prior && loaded === null) return result(4, "Id=" + (fault.wrongRpe ? "rpe-stranger.service" : UNIT) + "\nLoadState=not-found\nActiveState=inactive\nFragmentPath=\nDropInPaths=\nJob=\n");
          const file = join(unitFolder, name!);
          const fragment = prior ? priorText : loaded!;
          const changed = !prior && fragment.includes("\nStartLimitBurst=4\n");
          const unlimited = fragment.includes("\nMemoryMax=infinity\n");
          const fields = {
            Id: prior && (fault.wrongUnit || disabled && fault.replaced) ? "lumiah-stranger.service" : name,
            FragmentPath: file, LoadState: "loaded", DropInPaths: "", Job: !prior && fault.job ? "72" : "", Result: "success",
            NeedDaemonReload: await readFile(file, "utf8").catch(() => null) === fragment ? "no" : "yes",
            UnitFileState: (prior ? existsSync(flags.todayOn) : enabled) ? "enabled" : "disabled",
            Type: "simple", ActiveState: active ? "active" : "inactive", SubState: active ? "running" : "dead",
            MainPID: active ? pid(prior) : 0, InvocationID: active ? invocation(prior) : "",
            ActiveEnterTimestampMonotonic: "15000", InactiveEnterTimestampMonotonic: String(10000 + (prior ? resumes : starts)),
            ExecStart: action(prior ? priorCommand : program()),
            ...(!prior ? { ExecStartPre: action([bun, join(data, "app", "before-start.mjs"), data, changed ? "3" : "5"]) } : {}),
            MemoryMax: prior ? "3221225472" : unlimited ? "infinity" : "1073741824", MemoryHigh: prior || unlimited ? "infinity" : "858783744",
            Restart: "always", RestartUSec: "2s", TimeoutStopUSec: "30s",
            StartLimitBurst: changed ? "4" : "6", StartLimitIntervalUSec: changed ? "30s" : "1min",
          };
          if (!prior && fault.failed && !active && enabled)
            Object.assign(fields, { ActiveState: "failed", SubState: "failed", Result: "exit-code", InvocationID: invocation(false) });
          if (!prior && fault.queued && active) Object.assign(fields, { ActiveState: "activating", SubState: "auto-restart", MainPID: 0 });
          return result(0, Object.entries(fields).map(([key, value]) => key + "=" + value).join("\n"));
        }
        appendFileSync(log, "systemctl --user " + call + "\n");
        observed.push(call);
        switch (call) {
          case "is-active --quiet " + UNIT: return result(active ? 0 : 3);
          case "stop " + priorUnit:
            await rm(flags.today);
            if (fault.RPE_SWAP_STRAY) await writeFile(fault.RPE_SWAP_STRAY, "written as it stopped\n");
            break;
          case "start " + priorUnit:
            expect(existsSync(flags.rpe)).toBe(false);
            if (fault.startFailure) return result(1);
            await writeFile(flags.today, "");
            resumes++;
            break;
          case "disable " + priorUnit:
            expect(existsSync(flags.rpe) || transition(data)?.cutover?.returning === "responder").toBe(true);
            expect(active).toBe(false);
            if (fault.beforeEffect) return result(1);
            await rm(flags.todayOn);
            disabled = true;
            if (fault.lateConfig) independentConfig();
            if (fault.afterEffect) throw Error("Lost disable reply");
            if (fault.lostEnable) process.emit("SIGTERM", "SIGTERM");
            if (fault.equalCap) await writeFile(dataPaths(data).globalConfig, "commandLine:\n  waitMs: 200\n  startMs: 2000\nservice:\n  heartbeatSeconds: 1\n  memory: infinity\n");
            if (fault.settings) await writeFile(dataPaths(data).globalConfig, "service:\n  memory: 768M\n");
            break;
          case "enable " + priorUnit:
            expect(existsSync(flags.rpe)).toBe(true);
            expect(existsSync(flags.todayOn)).toBe(false);
            if (fault.lostEnable) return result(1);
            await writeFile(flags.todayOn, "");
            if (fault.ambiguousEnable) throw Error("Lost enable reply");
            break;
          case "daemon-reload":
            loaded = await readFile(join(unitFolder, UNIT), "utf8").catch(() => null);
            break;
          case "enable " + UNIT:
            expect(loaded).not.toBeNull();
            expect(enabled).toBe(false);
            enabled = true;
            break;
          case "start " + UNIT:
            expect(enabled).toBe(true);
            expect(active || existsSync(flags.today)).toBe(false);
            expect(await readFile(join(data, "app", "current", "rpe.js"), "utf8")).toBe("// the app, as built\n");
            if (submitted) {
              const t = transition(data)!;
              const marker = join(data, "app", "swapped.json");
              const old = await Bun.file(marker).json();
              expect(t.cutover?.launch?.starts).toBe(old.starts);
              expect(t.cutover?.launch?.process).toBeUndefined();
              expect(await runPre()).toEqual({ code: 0, denied: false });
              expect((await Bun.file(marker).json()).starts).toBe(old.starts + 1);
              starting = true;
            }
            await writeFile(flags.rpe, "");
            starts++;
            await startRuntime();
            break;
          case "stop " + UNIT:
            await closeRuntime();
            await rm(flags.rpe);
            break;
          case "disable --now " + UNIT:
            await closeRuntime();
            await rm(flags.rpe);
            enabled = false;
            break;
          case "disable " + UNIT:
            expect(active).toBe(false);
            enabled = false;
            break;
          default: throw Error("Unexpected manager action " + call);
        }
        if (fault.RPE_SWAP_HANGUP === call) {
          process.emit("SIGHUP", "SIGHUP");
          if (!submitted) return result(1);
        }
        if (submitted) {
          if (fault.lostStart) throw Error("Lost start reply");
          return result(0, "Enqueued anchor job 71 " + UNIT + "/start.");
        }
        return result();
      },
      async process(get, uid, command) {
        const prior = get("Id") === priorUnit;
        observed.push("process " + get("Id"));
        expect(uid).toBe(process.getuid!());
        const actual = prior ? [...priorCommand] : program();
        if (prior && fault.wrongProcess) actual[actual.length - 1] = join(fixture.root, "other.json");
        if (command.join("\0") !== actual.join("\0")) throw Error("Prior process does not match");
        expect(command).toEqual(actual);
        expect(get("MainPID")).toBe(String(pid(prior)));
        expect(get("InvocationID")).toBe(invocation(prior));
        return { pid: pid(prior), invocation: invocation(prior) };
      },
      async sample(_ctl, service, text, cfg, root, executable, uid, hold) {
        if (fault.defer && transition(data)?.phase === "confirmed") throw Error("Installer gone");
        observed.push(hold ? "hold" : "ready");
        if (!existsSync(flags.rpe) || service.unit !== UNIT || text !== loaded || uid !== process.getuid!() ||
            root !== data || executable !== bun || cfg.port !== place.port) throw Error("Unexpected readiness probe");
        const request = new Request("http://rpe.local", { method: "POST", headers: {
          "x-id": hold?.id ?? newId(), "x-operation": hold ? "hold" : "ready", "x-until": String(hold?.until ?? 0),
        } });
        const ready: Health = await (await live!.runtime.answer(request)).json();
        const pulse = await Bun.file(pulseFile(data)).json();
        if (!fault.defer && live!.admit && pulse.sequence >= 2) live!.returned ??= live!.admit().catch(() => false);
        if (fault.stalled) ready.sequence = pulse.sequence = 1;
        if (ready.returning) {
          if (live!.admit && !transition(data)?.cutover?.launch?.process) throw Error("Missing launch proof");
          expect([ready.work, ready.updating]).toEqual(["unknown", true]);
          observed.push("gated " + ready.sequence);
        }
        return { ...pulse, state: "running", maintenance: "none", pulse, ready };
      },
      async clearWindow(ms) { observed.push("window " + ms); },
      async release() { observed.push("release"); },
    };
  }

  /** Today's storage and today's runtime's folders, by path and checksum: Lumiverse's data folder, and the runtime's config and data folders. */
  const todays = async (): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    for (const [at, root] of [["lumiverse", fixture.sources.lumiverse], ["config", fixture.sources.runtime?.configDir ?? ""], ["data", fixture.sources.runtime?.dataDir ?? ""]] as const) for (const [path, sum] of await treeSums(root)) if (!path.endsWith(".db-shm")) out.set(`${at}/${path}`, sum);
    return out;
  };
  /** What the stand-ins were asked, in order: `health busy|idle` and `systemctl --user …`. */
  const asked = async (): Promise<string[]> => (existsSync(log) ? (await readFile(log, "utf8")).trimEnd().split("\n") : []);
  const rpeConfig = async (): Promise<Record<string, unknown>> => JSON.parse(await readFile(join(data, "config.json"), "utf8"));
  /** The provider keys in force in RPE's database, by hash. */
  const providerKeys = async (): Promise<string[]> => {
    const pg = await openExistingRpePostgres({ dataDir: data });
    if (!pg) return [];
    try {
      return (await pg.db.all<{ hash: string }>("SELECT hash FROM provider_key")).map((r) => r.hash);
    } finally {
      await pg.close();
    }
  };

  /** The build the light extension said at its last registration, as RPE's builds route gives it; null before it registered. */
  let registered: string | null = BUILD;
  /** RPE's own command socket, while RPE's service runs: its status, its builds as `rpe up` waits on them, and the few things the swap's last lines ask. Nothing answers there while it does not run. */
  function onSocket(url: string): Response {
    if (!existsSync(flags.rpe) || existsSync(flags.today)) throw new TypeError(`Unable to connect to ${url}`);
    const path = new URL(url).pathname;
    if (path === "/api/v1/status") return Response.json({ name: "rpe", version: BUILD });
    if (path === "/api/v1/status/builds") return Response.json({ name: "rpe", version: BUILD, started: 1, builds: { running: BUILD, disk: BUILD, broken: null, extension: registered, agree: true, restart: "none", words: "" } });
    if (path === "/api/v1/command/busy") return Response.json({ busy: 0 });
    if (path === "/api/v1/command/status") return Response.json({ keys: [{ kind: "web", last4: null, made: 1, ends: null, taken: false }], switches: [], builds: null });
    if (path === "/api/v1/connections") return Response.json({ connections: [] });
    return Response.json({ error: `No ${path}.` }, { status: 404 });
  }

  async function rpe(line: string[], more: Record<string, string> = {}): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const io: CliIO = {
      out: (t) => lines.push(t),
      err: (t) => lines.push(t),
      env: { PATH: join(fixture.root, "bin"), XDG_RUNTIME_DIR: join(fixture.root, "run") },
      home,
      now: () => Date.UTC(2026, 10, 14, 12, 0, 0),
      secret: async () => PASSWORD,
      ask: async () => null,
      stopped: () => new Promise(() => {}),
      // Nothing listens at today's address while neither service runs there: a call to it can't connect.
      fetch: (url, init) => {
        if ((init as { unix?: string } | undefined)?.unix !== undefined) {
          try {
            return Promise.resolve(onSocket(url));
          } catch (error) {
            return Promise.reject(error);
          }
        }
        url = url.replace(`http://localhost:${place.port}/`, `http://127.0.0.1:${place.port}/`);
        if (more.unhealthy && url.endsWith("/healthz") && transition(data)?.cutover?.returning === "prior")
          return Promise.resolve(new Response(null, { status: 503 }));
        return url.startsWith(`http://127.0.0.1:${place.port}/`) && !existsSync(flags.today) && (!existsSync(flags.rpe) || more.RPE_SWAP_RPE_FAILS) ? Promise.reject(new TypeError(`Unable to connect to ${url}`)) : fetch(url, init);
      },
    };
    // RPE's command socket is a file the command line looks for before it asks (`onSocket` answers on it only while RPE's service runs).
    const socket = join(data, "command.sock");
    await writeFile(socket, "");
    let code: number;
    observed.length = 0;
    const driver = userManager(more);
    const listener = more.stopped || more.startFailure || transition(data)?.phase === "confirmed" ? spyOn(ports, "portFree").mockImplementation((address, port) => ["127.0.0.1", "localhost"].includes(address) && port === place.port &&
      !more.occupied && !existsSync(flags.today) && !existsSync(flags.rpe)) : null;
    const host: Host = { platform: "linux", uid: process.getuid!(), bun, driver };
    // down has no CLI host hook. Stub only its local manager and process
    // boundary, leaving verification, locking and deletion on the CLI path.
    const local = line[0] === "down" ? spyOn(manager, "localManager").mockReturnValue(driver.ctl) : null;
    const processOf = line[0] === "down" ? spyOn(manager, "runningProcess").mockImplementation(driver.process) : null;
    try {
      code = await runCli(line, io, { host, version: BUILD, appFile: join(fixture.root, "build", "rpe.js") });
      if (!existsSync(journal(data)) && live) expect(live.builds.returning).toBe(false);
    } finally {
      listener?.mockRestore();
      processOf?.mockRestore();
      local?.mockRestore();
      await rm(socket, { force: true });
    }
    return { code, out: lines.join("\n") };
  }
  const up = (more: Record<string, string> = {}, line: string[] = []): Promise<{ code: number; out: string }> => rpe(["up", "--url", lumiverse.url, "--user", USERNAME, "--lumiverse", fixture.sources.lumiverse, "--data", data, ...line], more);

  /** The address today's runtime listens on: its health while today's service runs, RPE's status while RPE's does. */
  const serve = (port: number): Server<undefined> =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/healthz" && existsSync(flags.today)) {
          const now = (answers.length > 1 ? answers.shift() : answers[0]) ?? { turns: 0, requests: 0 };
          appendFileSync(log, `health ${now.turns + now.requests > 0 ? "busy" : "idle"}\n`);
          return Response.json({ ok: true, link: "up", backend: "LumiRPEngine", turns: now.turns, requests: now.requests });
        }
        if (path === "/api/v1/status" && existsSync(flags.rpe) && !existsSync(flags.today)) return Response.json({ name: "rpe", version: "test", started: 1, belongsToUser: true });
        return Response.json({ error: `No ${request.method} ${path}.` }, { status: 404 });
      },
    });

  async function initialize() {
    loaded = null;
    enabled = false;
    starts = resumes = 0;
    registered = BUILD;
    answers = [];
    fixture = await buildFixture("operator");
    await rm(join(fixture.userFolder, STRAY));
    home = join(fixture.root, "home");
    new Database(join(fixture.root, "selected.db")).close();
    unitFolder = join(home, ".config", "systemd", "user");
    data = join(fixture.root, "rpe-data");
    log = join(fixture.root, "asked.log");
    flags = { today: join(fixture.root, "today-runs"), todayOn: join(fixture.root, "today-on"), rpe: join(fixture.root, "rpe-runs") };
    await writeFile(flags.today, "");
    await writeFile(flags.todayOn, "");
    place = serve(0);
    lumiverse = lumiverseStandIn(`http://127.0.0.1:${place.port}/v1`);
    // Today's runtime listens where the stand-in answers, and waits for replies as its own settings say: 1.5 seconds, asking every half second.
    const configFile = join(fixture.sources.runtime?.configDir ?? "", `${RUNTIME}.json`);
    const config = JSON.parse(await readFile(configFile, "utf8")) as { runtime: Record<string, unknown> };
    // Its config is one written before `lumiah up --systemd` recorded its unit there: the unit is found where that line put it, and holds the memory cap alone.
    Object.assign(config.runtime, { port: place.port, tuning: { drainMs: 1500, drainPollMs: 500 }, service: null });
    await writeFile(configFile, JSON.stringify(config, null, 2));
    priorCommand = [bun, join(fixture.sources.runtime!.dataDir, IDENT, "lumiah.js"), "serve", "--config", configFile];
    priorText = "[Service]\nExecStart=" + priorCommand.join(" ") + "\nMemoryMax=3G\n";
    await writeFile(join(unitFolder, priorUnit), priorText);
    await mkdir(join(fixture.root, "bin"), { recursive: true });
    // RPE's config names today's own connection, as a user might have set it by hand, and a port of its own; it gives RPE a second to come up.
    await mkdir(data, { recursive: true });
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
    ownPort = probe.port ?? 0;
    void probe.stop(true);
    await writeFile(join(data, "config.json"), JSON.stringify({ port: ownPort, commandLine: { waitMs: 200, startMs: 1000 }, lumiverse: { connection: TODAYS_CONNECTION, user: USER } }));
    // The extension's backend where Lumiverse loads it from, switched to this build.
    const repo = join(fixture.sources.lumiverse, "extensions", IDENT, "repo");
    await mkdir(join(repo, "dist"), { recursive: true });
    await writeFile(join(repo, "dist", "backend.js"), backendOf(BUILD));
    // The app file this rpe runs from, with the folders it reads beside it: the swap starts RPE's service on a copy of it (PlanOps-3).
    await mkdir(join(fixture.root, "build", "guidance"), { recursive: true });
    await mkdir(join(fixture.root, "build", "guidance-harness"), { recursive: true });
    await writeFile(join(fixture.root, "build", "rpe.js"), "// the app, as built\n");
    await writeFile(join(fixture.root, "build", "guidance", "a.md"), "shipped");
    const build = join(fixture.root, "build");
    await writeFile(join(build, STATEMENT_FILE), statementText(await statementOf(build, BUILD)));
    // A real run of his own data has passed here: `rpe migrate` makes it, and the swap's own run comes after it.
    const proven = await rpe(["migrate", "--lumiverse", fixture.sources.lumiverse, "--user", USER, "--data", data]);
    if (proven.code !== 0) throw new Error(`the real run before the switch stopped: ${proven.out}`);
    backupsBefore = (await treeSums(join(data, "backups"))).size;
  }

  async function dispose() {
    await closeRuntime();
    await place.stop(true);
    await lumiverse.stop();
    await fixture.remove();
  }
  beforeAll(initialize);
  afterAll(dispose);

  test("the original one-second budget cannot observe the default second heartbeat, even with a valid identity", async () => {
    const before = await treeSums(data);
    const { code, out } = await up();
    expect(code).toBe(1);
    expect(out).toContain("commandLine.startMs");
    expect(await treeSums(data)).toEqual(before);
    expect(await asked()).toEqual([]);
    expect(lumiverse.changes).toEqual([]);
    // Use whole-second settings the runtime accepts. Real pulses must
    // advance during the positive cases and the old 1.5s warm bound stays.
    const paths = dataPaths(data);
    await writeFile(paths.config, JSON.stringify({ port: ownPort, lumiverse: { connection: TODAYS_CONNECTION, user: USER } }));
    await writeFile(paths.globalConfig, "commandLine:\n  waitMs: 200\n  startMs: 2000\nservice:\n  heartbeatSeconds: 1\n");
  });

  test("an impossible next heartbeat or polling window cannot start migration or repair", async () => {
    const paths = dataPaths(data);
    const saved = await readFile(paths.globalConfig);
    const original = await readFile(paths.config);
    try {
      await writeFile(paths.config, JSON.stringify({ ...await rpeConfig(), commandLine: { startMs: 4000 } }));
      for (const bad of ["startMs: 1000", "askEveryMs: 4000"]) {
        await writeFile(paths.globalConfig, "commandLine:\n  " + bad + "\n");
        const before = await treeSums(data);
        expect((await up()).code).toBe(1);
        expect(await treeSums(data)).toEqual(before);
        expect(await asked()).toEqual([]);
      }
    } finally {
      await writeFile(paths.config, original);
      await writeFile(paths.globalConfig, saved);
    }
  });

  test("cold discovery keeps login, database selection and provider changes provisional on wrong prior process", async () => {
    // SQLite takes shared read locks in its transient WAL index.
    const persistent = async () => [...await treeSums(data)].filter(([file]) => !file.endsWith(".db-shm") && !file.startsWith("pg/"));
    const before = await persistent();
    const { code, out } = await up({ wrongProcess: "1" }, ["--database", join(fixture.root, "selected.db")]);
    expect(code).toBe(1);
    expect(out).toContain("Prior process does not match");
    expect(await persistent()).toEqual(before);
    expect(await asked()).toEqual([]);
    expect(lumiverse.changes).toEqual([]);
  });

  test("while Lumiverse still has today's build of the extension installed, `rpe up` refuses before it reads, stops or changes anything", async () => {
    lumiverse.extension.permissions = [...PREVIOUS_PERMISSIONS];
    try {
      const before = await todays();
      const { code, out } = await up();
      expect(code).toBe(1);
      expect(out).toContain(`Lumiverse still has the previous build of the extension (${IDENT}) installed: its manifest asks for the permissions the previous build asks for. Switch the installed extension to the new build's branch in Lumiverse and approve its permissions first, then run rpe up again. Nothing was stopped or changed.`);
      // Not even today's runtime was asked whether it is busy.
      expect(await asked()).toEqual([]);
      expect((await treeSums(join(data, "backups"))).size).toBe(backupsBefore);
      expect(await todays()).toEqual(before);
      expect(lumiverse.changes).toEqual([]);
    } finally {
      lumiverse.extension.permissions = [...LIGHT];
    }
  });

  test("while the extension's backend is another build than this rpe, under the light build's manifest, `rpe up` refuses before it reads, stops or changes anything", async () => {
    // The branch was switched to a commit whose dist/ was not built again: Lumiverse loads today's backend as it is.
    const backend = join(fixture.sources.lumiverse, "extensions", IDENT, "repo", "dist", "backend.js");
    await writeFile(backend, `// @bun\nvar BUILD = "9f8e7d6c";\n`);
    try {
      const before = await todays();
      const { code, out } = await up();
      expect(code).toBe(1);
      expect(out).toContain(`The extension Lumiverse has installed (${IDENT}) is another build than this rpe (${BUILD}): its backend, ${backend}, does not carry build ${BUILD}. Switch the installed extension to the new build's branch in Lumiverse, or put the new build's files in its folder (${join(fixture.sources.lumiverse, "extensions", IDENT, "repo")}) and switch the extension off and on in Lumiverse so that it runs them, then run rpe up again.`);
      // Lumiverse runs the light extension by now: what has changed and the way back are said.
      expect(out).toContain(`What has changed: Lumiverse runs the new build of the extension (${IDENT}) now`);
      expect(out).toContain(PREVIOUS_PERMISSIONS.join(", "));
      expect(await asked()).toEqual([]);
      expect((await treeSums(join(data, "backups"))).size).toBe(backupsBefore);
      expect(await todays()).toEqual(before);
      expect(lumiverse.changes).toEqual([]);
    } finally {
      await writeFile(backend, backendOf(BUILD));
    }
  });

  test("where no runtime of today's is taken and something other than RPE answers where RPE's config has it answer, `rpe up` refuses before it stops anything", async () => {
    const other = Bun.serve({ hostname: "127.0.0.1", port: ownPort, fetch: () => new Response("Not here.", { status: 404 }) });
    try {
      const before = await todays();
      const { code, out } = await up({}, ["--no-runtime"]);
      expect(code).toBe(1);
      expect(out).toContain(`Something other than RPE answers at http://127.0.0.1:${ownPort}, where RPE's config has it answer: give RPE a free port ("port" in its config, or RPE_PORT), and run rpe up again.`);
      expect(out).toContain(`What has changed: Lumiverse runs the new build of the extension (${IDENT}) now`);
      expect(await asked()).toEqual([]);
      expect((await treeSums(join(data, "backups"))).size).toBe(backupsBefore);
      expect(await todays()).toEqual(before);
      expect(lumiverse.changes).toEqual([]);
    } finally {
      await other.stop(true);
    }
  });

  test("a manager naming another RPE unit fails preflight before sign-in, staging or any service action", async () => {
    const before = await treeSums(data);
    const original = await todays();
    const result = await up({ wrongRpe: "1" });
    expect(result.code).toBe(1);
    expect(result.out).toContain("Cannot verify the managed service.");
    expect(observed).toEqual(["show " + UNIT]);
    expect(await asked()).toEqual([]);
    expect(await treeSums(data)).toEqual(before);
    expect(await todays()).toEqual(original);
    expect(lumiverse.changes).toEqual([]);
  });

  test("a wrong prior unit or process is refused before touching either service, the connection or migration data", async () => {
    const before = await todays();
    const config = await rpeConfig();
    const units = await treeSums(unitFolder);
    const database = async () => await held();
    const rows = await database();
    const next = join(data, "app", "next");
    expect(existsSync(next)).toBe(false);
    const staged: string[] = [];
    const backups = await treeSums(join(data, "backups"));
    const counts = await held();
    for (const fault of ["wrongUnit", "wrongProcess"]) {
      const result = await up({ [fault]: "1" });
      expect(result.code).toBe(1);
      expect(result.out).toContain(fault === "wrongUnit" ? "Cannot verify the managed service." : "Prior process does not match");
      expect(observed).toContain("show " + priorUnit);
      expect(observed.includes("process " + priorUnit)).toBe(fault === "wrongProcess");
      expect(await asked()).toEqual([]);
      expect(await treeSums(unitFolder)).toEqual(units);
      expect(existsSync(flags.today) && existsSync(flags.todayOn)).toBe(true);
      expect(enabled || existsSync(flags.rpe)).toBe(false);
      expect(await rpeConfig()).toEqual(config);
      expect(await database()).toEqual(rows);
      expect(await held()).toEqual(counts);
      expect(await treeSums(join(data, "backups"))).toEqual(backups);
      expect(lumiverse.changes).toEqual([]);
      expect(await todays()).toEqual(before);
      for (const path of ["current", "known-good", "before-start.mjs", "transition.json", "source.json", "swapped.json"])
        expect(existsSync(join(data, "app", path))).toBe(false);
      if (existsSync(next)) {
        staged.push(fault);
        // Start each probe with the same empty staging area.
        await rm(next, { recursive: true });
      }
    }
    expect(staged, "Wrong identity must not stage or replace app/next").toEqual([]);
  });

  test("while today's build stays busy, `rpe up` stops nothing and changes nothing of today's, nor anything in Lumiverse", async () => {
    answers = [{ turns: 1, requests: 1 }];
    const before = await todays();
    const { code, out } = await up();
    expect(code).toBe(1);
    expect(out).toContain(`The previous runtime ${RUNTIME} still has 1 turn(s) and 1 request(s) under way after 2 seconds, and the switch stops nothing while it is busy. Run rpe up again once it is idle.`);
    expect(out).toContain(`What has changed: Lumiverse runs the new build of the extension (${IDENT}) now`);
    expect((await asked()).filter((line) => line.startsWith("systemctl"))).toEqual([]);
    expect(existsSync(join(unitFolder, "lumiah-home.service"))).toBe(true);
    expect((await treeSums(join(data, "backups"))).size).toBe(backupsBefore);
    expect(await todays()).toEqual(before);
    // Today's connection is the one RPE will take over as it is: nothing is made beside it, and it is never changed.
    expect(lumiverse.changes).toEqual([]);
    expect(lumiverse.connections.get(TODAYS_CONNECTION)).toMatchObject({ api_url: `http://127.0.0.1:${place.port}/v1`, model: TODAYS_MODEL, has_api_key: true });
  });

  test("a run that doesn't go through once today's service is stopped starts that service again, and removes nothing", async () => {
    await rm(log, { force: true });
    answers = [{ turns: 0, requests: 0 }];
    const stray = join(fixture.userFolder, STRAY);
    const before = await todays();
    const { code, out } = await up({ RPE_SWAP_STRAY: stray });
    await rm(stray);
    expect(observed).toContain("process " + priorUnit);
    expect(code).toBe(1);
    expect(await asked()).toEqual(["health idle", "systemctl --user stop lumiah-home.service", "systemctl --user start lumiah-home.service", "health idle"]);
    expect(out).toContain(`found, not classified: user storage: ${STRAY}`);
    expect(out).toContain("The switch did not go through: the run was refused, as the report says.");
    expect(out).toContain("Put back as it was: lumiah-home.service runs again; RPE's prior installation is restored.");
    expect(out).toContain("Nothing of the previous build's was changed.");
    expect(existsSync(join(unitFolder, "lumiah-home.service"))).toBe(true);
    expect(existsSync(flags.today)).toBe(true);
    // Apart from the file written on stop, the previous storage is unchanged.
    expect(await todays()).toEqual(before);
  });

  test("when RPE doesn't answer once its service is started, today's service runs again and RPE's is removed, its config as it was", async () => {
    await rm(log, { force: true });
    answers = [{ turns: 0, requests: 0 }];
    const [configBefore, before] = [await readFile(join(data, "config.json"), "utf8"), await todays()];
    const { code, out } = await up({ RPE_SWAP_RPE_FAILS: "1" });
    expect(code).toBe(1);
    expect(await asked()).toEqual(["health idle", "systemctl --user stop lumiah-home.service", "systemctl --user daemon-reload", `systemctl --user enable ${UNIT}`, `systemctl --user start ${UNIT}`, `systemctl --user stop ${UNIT}`, "systemctl --user start lumiah-home.service", "health idle", `systemctl --user disable ${UNIT}`, "systemctl --user daemon-reload"]);
    expect(out).toContain(`The switch did not go through: RPE did not answer at http://127.0.0.1:${place.port} within 2 seconds of its service starting`);
    expect(out).toContain(`Put back as it was: ${UNIT} is stopped; ${MARK_OFF}; RPE's config is as it was; the switch's record is taken out; lumiah-home.service runs again; RPE's prior installation is restored.`);
    // Today's build answers again; RPE's service is gone; nothing of today's changed.
    expect(existsSync(flags.today)).toBe(true);
    expect(existsSync(join(unitFolder, UNIT))).toBe(false);
    expect(existsSync(join(unitFolder, "lumiah-home.service"))).toBe(true);
    expect(await readFile(join(data, "config.json"), "utf8")).toBe(configBefore);
    expect(await todays()).toEqual(before);
    // The connection was marked as RPE's before RPE's service started, and the mark is off again.
    expect(lumiverse.changes).toEqual([MARKED, MARKED]);
    expect(lumiverse.connections.get(TODAYS_CONNECTION)?.metadata ?? {}).toEqual({});
    lumiverse.changes.length = 0;
  });

  test("a dispatched start without an advancing private pulse rolls the whole switch back before disabling the prior service", async () => {
    await rm(log, { force: true });
    const before = await todays();
    const config = await rpeConfig();
    const { code, out } = await up({ stalled: "1" });
    expect(code).toBe(1);
    expect(out).toContain("The switch did not go through: No verified return from the managed service.");
    expect(observed.filter(op => op === "ready").length).toBeGreaterThan(1);
    expect(await asked()).toEqual(["health idle", "systemctl --user stop lumiah-home.service", "systemctl --user daemon-reload",
      "systemctl --user enable " + UNIT, "systemctl --user start " + UNIT, "systemctl --user stop " + UNIT,
      "systemctl --user disable " + UNIT, "systemctl --user start lumiah-home.service", "health idle", "systemctl --user daemon-reload"]);
    expect(existsSync(flags.today) && existsSync(flags.todayOn)).toBe(true);
    expect(enabled || existsSync(flags.rpe) || existsSync(join(unitFolder, UNIT))).toBe(false);
    expect(loaded).toBeNull();
    expect(await rpeConfig()).toEqual(config);
    expect(await todays()).toEqual(before);
    expect(lumiverse.changes).toEqual([MARKED, MARKED]);
    expect(lumiverse.connections.get(TODAYS_CONNECTION)?.metadata).toEqual({});
    lumiverse.changes.length = 0;
    for (const name of ["current", "source.json", "swapped.json", "transition.json", "before-start.mjs"])
      expect(existsSync(join(data, "app", name))).toBe(false);
  });

  test("told to stop as it stops today's service (a closed terminal), the swap ends there and starts today's service again, changing nothing", async () => {
    await rm(log, { force: true });
    answers = [{ turns: 0, requests: 0 }];
    const [configBefore, before] = [await readFile(join(data, "config.json"), "utf8"), await todays()];
    const { code, out } = await up({ RPE_SWAP_HANGUP: "stop lumiah-home.service" });
    expect(code).toBe(1);
    expect(out).toContain(`The previous runtime ${RUNTIME} stops now, and RPE answers in its place once the migration has run again: do not interrupt the switch. Interrupted all the same, it puts back what it did before it ends.`);
    expect(out).toContain("Told to stop (SIGHUP): the switch ends once the step under way is done, and puts back what it did.");
    expect(out).toContain("The switch did not go through: it was told to stop (SIGHUP).");
    expect(out).toContain("Put back as it was: lumiah-home.service runs again; RPE's prior installation is restored.");
    expect(await asked()).toEqual(["health idle", "systemctl --user stop lumiah-home.service", "systemctl --user start lumiah-home.service", "health idle"]);
    expect(existsSync(flags.today)).toBe(true);
    expect(existsSync(join(unitFolder, UNIT))).toBe(false);
    expect(await readFile(join(data, "config.json"), "utf8")).toBe(configBefore);
    expect(await todays()).toEqual(before);
    expect(lumiverse.changes).toEqual([]);
  });

  test("told to stop once RPE's service is started and before today's is switched off, the swap removes RPE's service, puts its config back and starts today's again", async () => {
    await rm(log, { force: true });
    answers = [{ turns: 0, requests: 0 }];
    const [configBefore, before] = [await readFile(join(data, "config.json"), "utf8"), await todays()];
    const { code, out } = await up({ RPE_SWAP_HANGUP: `start ${UNIT}` });
    expect(code).toBe(1);
    expect(out).toContain("The switch did not go through: it was told to stop (SIGHUP).");
    expect(out).toContain(`Put back as it was: ${UNIT} is stopped; ${MARK_OFF}; RPE's config is as it was; the switch's record is taken out; lumiah-home.service runs again; RPE's prior installation is restored.`);
    expect(await asked()).toEqual(["health idle", "systemctl --user stop lumiah-home.service", "systemctl --user daemon-reload", `systemctl --user enable ${UNIT}`, `systemctl --user start ${UNIT}`, `systemctl --user stop ${UNIT}`, "systemctl --user start lumiah-home.service", "health idle", `systemctl --user disable ${UNIT}`, "systemctl --user daemon-reload"]);
    // Never both on: today's unit runs, and is still started at boot; RPE's is gone.
    expect(existsSync(flags.today)).toBe(true);
    expect(existsSync(flags.todayOn)).toBe(true);
    expect(existsSync(join(unitFolder, UNIT))).toBe(false);
    expect(await readFile(join(data, "config.json"), "utf8")).toBe(configBefore);
    expect(await todays()).toEqual(before);
    expect(lumiverse.changes).toEqual([MARKED, MARKED]);
    expect(lumiverse.connections.get(TODAYS_CONNECTION)?.metadata ?? {}).toEqual({});
    lumiverse.changes.length = 0;
  });

  const localState = async () => {
    const p = dataPaths(data);
    const pg = await openExistingRpePostgres({ dataDir: data });
    try {
      const tables = pg ? await pg.db.all<{ name: string }>("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'cutover_%' ORDER BY table_name") : [];
      const triggers = pg ? await pg.db.all<{ name: string }>("SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'cutover_%' ORDER BY tgname") : [];
      return {
        config: await readFile(p.config, "utf8"),
        secrets: await readFile(p.secrets, "utf8").then(text => sha256(text)).catch(() => null),
        witnesses: [...tables, ...triggers],
        keys: pg ? await pg.db.all('SELECT * FROM provider_key WHERE "user" = $1 ORDER BY made ASC, hash ASC', [USER]) : [],
        swaps: pg ? await pg.db.all('SELECT * FROM migration_swap WHERE "user" = $1 ORDER BY at ASC', [USER]) : [],
        approval: await readFile(consentFile(data), "utf8").catch(() => null),
      };
    } finally { await pg?.close(); }
  };

  for (const failure of ["equalCap", "beforeEffect", "afterEffect", "hangup", "settings", "durable", "replaced", "lostEnable"] as const) {
    test("the final switch retains ownership and restores both services on " + failure, async () => {
      await rm(log, { force: true });
      const paths = dataPaths(data);
      if (failure === "durable") {
        const pg = await openRpePostgres({ dataDir: data });
        try { await pg.db.run('INSERT INTO provider_key("user", hash, last4, made, taken) VALUES ($1, $2, $3, $4, 0)', [USER, sha256("earlier provider"), "test", 123]); }
        finally { await pg.close(); }
      }
      const previous = await localState();
      const settings = await readFile(paths.globalConfig);
      const disable = "disable " + priorUnit;
      const fault: Record<string, string> = { [failure]: "1" };
      if (failure === "hangup") fault.RPE_SWAP_HANGUP = disable;
      if (failure === "afterEffect") fault.ambiguousEnable = "1";
      const publish = unit.publish;
      let failedWrite = false;
      const write = spyOn(unit, "publish").mockImplementation((file, previous, text, ...rest) => {
        if (failure === "durable" && file === journal(data) && JSON.parse(text).phase === "confirmed") {
          failedWrite = true;
          throw Error("Cannot publish confirmation");
        }
        return publish(file, previous, text, ...rest);
      });
      try {
        const selection = ["--database", join(fixture.root, "selected.db")];
        if (failure === "durable" || failure === "equalCap") selection.push("--memory", "infinity");
        const { code, out } = await up(fault, selection);
        expect(code).toBe(1);
        expect(observed).toContain(disable);
        expect(out).not.toContain("Started " + UNIT);
        expect(out).not.toContain("Stopped and switched off");
        expect(failedWrite).toBe(failure === "durable");
        if (failure === "durable") expect((await loadConfig(paths, {})).service.memory).toBe("1G");
        if (failure === "lostEnable") expect(out).toContain("it was told to stop (SIGTERM)");
        if (failure === "equalCap") expect((await loadConfig(paths, {})).service.memory).toBe("infinity");
        if (failure === "settings") expect(await readFile(paths.globalConfig, "utf8")).toBe("service:\n  memory: 768M\n");
        if (failure === "lostEnable" || failure === "replaced") {
          expect(out).toContain("Rollback is incomplete");
          expect(transition(data)?.cutover).toMatchObject({ stopping: true, disabling: true, prior: { active: true, enabled: true } });
          expect(existsSync(flags.rpe) && enabled).toBe(true);
          expect(observed).not.toContain("stop " + UNIT);
          if (failure === "replaced") expect(observed).not.toContain("enable " + priorUnit);
          expect(await activeOwner(data)).toBeNull();
          expect(await live!.returned).toBe(false);
          expect(live!.builds.returning).toBeTrue();
          await expect(live!.admit!()).rejects.toThrow();
          const parked = await localState();
          const pending = await readFile(journal(data));
          const refused = await up({ wrongUnit: "1" });
          expect(refused.code).toBe(1);
          expect(await readFile(journal(data))).toEqual(pending);
          expect(await localState()).toEqual(parked);
          expect(observed.every(op => op.startsWith("show "))).toBe(true);
          const retry = await up();
          expect(retry.code).toBe(1);
          expect(retry.out).toContain("Reconciled the interrupted switch");
          expect(observed).not.toContain(disable);
        }
        if (failure !== "beforeEffect") {
          expect(observed.indexOf("enable " + priorUnit)).toBeGreaterThanOrEqual(0);
          expect(observed.indexOf("enable " + priorUnit)).toBeLessThan(observed.indexOf("stop " + UNIT));
        } else expect(observed).not.toContain("enable " + priorUnit);
        expect(existsSync(flags.today) && existsSync(flags.todayOn)).toBe(true);
        expect(existsSync(flags.rpe) || enabled || existsSync(join(unitFolder, UNIT))).toBe(false);
        expect((await asked()).filter(s => s === "health idle")).toHaveLength(2);
        expect(lumiverse.changes).toEqual([MARKED, MARKED]);
        expect(lumiverse.connections.get(TODAYS_CONNECTION)?.metadata).toEqual({});
        expect(await localState()).toEqual(previous);
        expect(transition(data)).toBeNull();
        expect((await readdir(join(data, ".service"))).filter(n => n.startsWith("cutover-"))).toEqual([]);
      } finally {
        write.mockRestore();
        if (failure === "settings" || failure === "equalCap" || failure === "durable") await writeFile(paths.globalConfig, settings);
        lumiverse.changes.length = 0;
      }
    });
  }

  for (const overwrite of [false, true]) test("a lost cap receipt undoes only its own publication, replaced " + overwrite, async () => {
    const paths = dataPaths(data);
    const previous = await localState();
    const settings = await readFile(paths.globalConfig);
    const publish = unit.publish;
    let lost = false;
    const write = spyOn(unit, "publish").mockImplementation((file, old, text, ...rest) => {
      if (!lost && file === journal(data) && JSON.parse(text).memory?.effect?.stamp) {
        lost = true;
        if (overwrite) {
          const other = paths.globalConfig + ".edit";
          writeFileSync(other, readFileSync(paths.globalConfig));
          renameSync(other, paths.globalConfig);
        }
        throw Error("Lost cap receipt");
      }
      return publish(file, old, text, ...rest);
    });
    try {
      const result = await up({}, ["--memory", "infinity"]);
      expect(result.code).toBe(1);
      expect(lost).toBe(true);
      expect((await loadConfig(paths, {})).service.memory).toBe(overwrite ? "infinity" : "1G");
      if (overwrite) {
        expect(result.out).toContain("Rollback is incomplete");
        expect(transition(data)?.phase).toBe("restoring");
        await writeFile(paths.globalConfig, settings);
        expect((await up()).out).toContain("Reconciled the interrupted switch");
      }
      expect(transition(data)).toBeNull();
      expect(await localState()).toEqual(previous);
      expect(existsSync(flags.today) && existsSync(flags.todayOn)).toBe(true);
    } finally {
      write.mockRestore();
      await writeFile(paths.globalConfig, settings);
      lumiverse.changes.length = 0;
    }
  });

  function independentConfig() {
    const file = dataPaths(data).config;
    const raw = JSON.parse(readFileSync(file, "utf8"));
    raw.lumiverse.models.push("independent");
    writeFileSync(file, JSON.stringify(raw));
  }

  for (const point of ["publication", "disable", "identical", "login", "rows", "equalRows"] as const) {
    test("an independent edit at " + point + " is never adopted by rollback", async () => {
      const paths = dataPaths(data);
      const before = await localState();
      const verify = cutovers.written;
      const check = spyOn(cutovers, "written").mockImplementation(async (...args) => {
        if (point === "publication") independentConfig();
        if (point === "identical" || point === "login") {
          const file = point === "login" ? paths.secrets : paths.config;
          writeFileSync(file + ".independent", readFileSync(file), { mode: 0o600 });
          renameSync(file + ".independent", file);
        }
        if (point === "rows" || point === "equalRows") {
          const pg = await openRpePostgres({ dataDir: data });
          try { await pg.db.run('UPDATE provider_key SET last4 = $1 WHERE "user" = $2 AND taken = 1', [point === "rows" ? "edit" : "", USER]); }
          finally { await pg.close(); }
        }
        await verify(...args);
      });
      try {
        const result = await up(point === "disable" ? { lateConfig: "1", afterEffect: "1" } : {});
        expect(result.out).toContain("Rollback is incomplete");
        expect(transition(data)?.cutover?.snapshot).toBeDefined();
        if (point === "rows" || point === "equalRows") {
          const pg = await openRpePostgres({ dataDir: data });
          try {
            expect(await pg.db.get('SELECT last4 FROM provider_key WHERE "user" = $1 AND taken = 1', [USER])).toEqual({ last4: point === "rows" ? "edit" : "" });
            // Resolve the conflict by restoring the original rows explicitly.
            const saved = transition(data)!.cutover!.snapshot!;
            const before = JSON.parse(readFileSync(join(data, ".service", "cutover-" + saved.id), "utf8"));
            await pg.db.run('DELETE FROM provider_key WHERE "user" = $1', [USER]);
            for (const k of before.rows.keys) await pg.db.run('INSERT INTO provider_key("user", hash, last4, made, taken, models) VALUES ($1, $2, $3, $4, $5, $6)',
              [USER, k.hash, k.last4, k.made, k.taken, k.models]);
            await pg.db.run('DELETE FROM migration_swap WHERE "user" = $1 AND at = $2', [USER, saved.at]);
          } finally { await pg.close(); }
        } else if (point === "login") {
          const store = new SecretsFile(paths.secrets);
          expect(await store.read("lumiverse") !== null).toBe(true);
          await store.write("lumiverse", null);
        } else {
          if (point !== "identical") expect((await rpeConfig()).lumiverse).toMatchObject({ models: ["rpe", TODAYS_MODEL, "independent"] });
          await writeFile(paths.config, before.config);
        }
        expect((await up()).out).toContain("Reconciled the interrupted switch");
        expect(await localState()).toEqual(before);
        expect(transition(data)).toBeNull();
      } finally {
        check.mockRestore();
        lumiverse.changes.length = 0;
      }
    });
  }

  for (const withdraw of [false, true]) test("interrupted login stays in the secrets file and respects withdrawal " + withdraw, async () => {
    const paths = dataPaths(data);
    const store = new SecretsFile(paths.secrets);
    const previous = { token: "invented-previous", user: USER, username: USERNAME, savedAt: 1 };
    await store.write("lumiverse", previous);
    const result = await up({ lostEnable: "1" });
    expect(result.out).toContain("Rollback is incomplete");
    const key = "cutover-" + transition(data)!.cutover!.snapshot!.id;
    const copy = await readFile(join(data, ".service", key), "utf8");
    expect([copy, await readFile(journal(data), "utf8"), result.out].some(text => text.includes(previous.token))).toBe(false);
    expect(JSON.stringify(await store.read(key)) === JSON.stringify(previous)).toBe(true);
    if (withdraw) await store.write("lumiverse", null);
    expect((await up()).out).toContain("Reconciled the interrupted switch");
    expect((await store.read(key)) === null).toBe(true);
    expect(JSON.stringify(await store.read("lumiverse")) === JSON.stringify(withdraw ? null : previous)).toBe(true);
    expect(existsSync(join(data, ".service", key))).toBe(false);
    lumiverse.changes.length = 0;
  });

  test("once today's build is idle, `rpe up` stops today's service, migrates, has RPE take today's loopback and start in its place, and only then switches today's off", async () => {
    await rm(log, { force: true });
    answers = [{ turns: 1, requests: 0 }, { turns: 0, requests: 1 }, { turns: 0, requests: 0 }];
    const before = await todays();
    await new SecretsFile(dataPaths(data).secrets).write("lumiverse", { token: "invented-previous", user: USER, username: USERNAME, savedAt: 1 });
    const { code, out } = await up({ failed: "1" });
    expect(code).toBe(0);
    expect((await readFile(dataPaths(data).secrets, "utf8")).includes("invented-previous")).toBe(false);
    expect((await localState()).witnesses).toEqual([]);
    // Stopped only after it said it was idle; switched off only after RPE answered in its place.
    expect(await asked()).toEqual(["health busy", "health busy", "health idle", "systemctl --user stop lumiah-home.service", "systemctl --user daemon-reload", `systemctl --user enable ${UNIT}`, `systemctl --user start ${UNIT}`, "systemctl --user disable lumiah-home.service"]);
    expect(out).toContain("Migration real run");
    expect(out).toContain("The previous runtime: took home, registered with this Lumiverse for this user");
    // Today's unit, which the config doesn't name, is backed up whole, and left where today's install line finds it.
    const backup = /Backup taken: (\S+) \(/.exec(out)?.[1] ?? "";
    expect(backup).toContain(join(data, "backups"));
    const entries = await new Bun.Archive(await Bun.file(backup).bytes()).files();
    const kept = [...entries].filter(([name]) => name.endsWith("unit/lumiah-home.service"));
    expect(kept.length).toBe(1);
    expect(await kept[0]?.[1].text()).toBe(priorText);
    expect(await readFile(join(unitFolder, "lumiah-home.service"), "utf8")).toBe(priorText);
    expect(out).toContain(`RPE answers on "LumiRPEngine" (${TODAYS_CONNECTION}), a connection in Lumiverse that reached the previous runtime, under its model name (${TODAYS_MODEL}): it is left as it is`);
    expect(out).toContain(`Started ${UNIT}, RPE's service: RPE answers at http://127.0.0.1:${place.port}, where the previous runtime home did, under its model name (${TODAYS_MODEL}) and with its key.`);
    expect(out).toContain("Stopped and switched off lumiah-home.service, the previous build's service.");
    expect(observed.indexOf("process " + priorUnit)).toBeGreaterThanOrEqual(0);
    expect(observed.indexOf("process " + priorUnit)).toBeLessThan(observed.indexOf("stop " + priorUnit));
    expect(observed.filter(op => op === "ready").length).toBeGreaterThanOrEqual(2);
    expect(await live!.returned).toBe(true);
    expect(live!.builds.barred).toBe(false);
    expect(observed.indexOf("gated 1")).toBeGreaterThanOrEqual(0);
    expect(observed.indexOf("gated 2")).toBeGreaterThan(observed.indexOf("gated 1"));
    expect(observed.indexOf("gated 2")).toBeLessThan(observed.indexOf("disable " + priorUnit));
    expect(observed.lastIndexOf("ready")).toBeGreaterThan(observed.indexOf("disable " + priorUnit));
    expect(observed.lastIndexOf("process " + UNIT)).toBeGreaterThan(observed.lastIndexOf("ready"));
    expect(await readFile(join(data, "app", "current", STATEMENT_FILE), "utf8")).toBe(await readFile(join(fixture.root, "build", STATEMENT_FILE), "utf8"));
    expect(await Bun.file(join(data, "app", "source.json")).json()).toMatchObject({ file: join(fixture.root, "build", "rpe.js") });
    expect(existsSync(join(data, "app", "transition.json"))).toBe(false);
    expect(existsSync(join(data, "app", "swapped.json"))).toBe(false);
    // No new connection to choose chat by chat: the chats on today's connection are RPE's now.
    expect(out).not.toContain("choose the connection");
    const text = await readFile(join(unitFolder, UNIT), "utf8");
    expect(text).toContain(`# RPE's data folder: ${data}`);
    expect(text).toContain(`serve --data ${data}`);
    // RPE listens where today's runtime did, answers to its model name, and its connection in Lumiverse is today's.
    expect(live!.app.config.address).toBe("127.0.0.1");
    expect(await rpeConfig()).not.toHaveProperty("address");
    expect(await rpeConfig()).toMatchObject({ port: place.port, lumiverse: { connections: [TODAYS_CONNECTION], models: ["rpe", TODAYS_MODEL] } });
    expect(await providerKeys()).toContain(sha256(LOOPBACK_KEY));
    // Today's storage and today's runtime's folders as they were; in Lumiverse only the one key of the connection's metadata, RPE's mark, was written, and nothing else of it.
    expect(await todays()).toEqual(before);
    expect(lumiverse.changes).toEqual([MARKED]);
    expect(lumiverse.connections.get(TODAYS_CONNECTION)?.metadata).toEqual({ rpe: { v: 1 } });
    lumiverse.changes.length = 0;
    expect(lumiverse.connections.get(TODAYS_CONNECTION)).toMatchObject({ api_url: `http://127.0.0.1:${place.port}/v1`, model: TODAYS_MODEL, has_api_key: true });
  });

  test("a kept session and existing enrollment cannot be redirected on a wrong prior identity", async () => {
    const paths = dataPaths(data);
    const stat = await lstat(data, { bigint: true });
    const source = join(fixture.root, "build", "rpe.js");
    const runtime = { file: join(unitFolder, UNIT), name: USERNAME, unit: UNIT };
    const publicKey = "a".repeat(64);
    const consent: Consent = {
      uid: process.getuid!(), data, bun, runtime, text: await readFile(runtime.file, "utf8"), source,
      statement: sha256(await readFile(join(fixture.root, "build", STATEMENT_FILE), "utf8")), build: BUILD,
      repository: await repository(source), program: sha256(await readFile(source, "utf8")),
      device: stat.dev + "/" + stat.ino, target: target(await loadConfig(paths, {})),
      binding: { base: lumiverse.url, scope: "user", user: USER, publicKey, installation: "fixture" },
      journal: initializeJournal(data, publicKey), monitor: { ...runtime, name: "monitor", unit: "monitor.service", file: join(unitFolder, "monitor.service") },
      monitorText: "fixture", executable: "fixture", manager: "fixture", manifest: "fixture",
    };
    await initializeInstallation(consent);
    await writeFile(consentFile(data), JSON.stringify(consent));
    try {
      const previous = await localState();
      const approval = await approvedRuntime(consent);
      const result = await up({ wrongUnit: "1" }, ["--database", join(fixture.root, "selected.db")]);
      expect(result.code).toBe(1);
      expect(observed).toContain("show " + priorUnit);
      expect(observed.every(op => op.startsWith("show ") || op.startsWith("process ") || op.startsWith("is-active "))).toBe(true);
      expect(await localState()).toEqual(previous);
      expect(await approvedRuntime(consent)).toEqual(approval);
    } finally {
      await rm(consentFile(data));
    }
  });

  test("another Lumiverse user's swap into this RPE is refused once Lumiverse has taken the password, before anything is written", async () => {
    await rm(log, { force: true });
    const keep = async (root: string): Promise<Map<string, string>> => new Map([...(await treeSums(root))].filter(([path]) => !path.endsWith(".db-shm") && !path.startsWith("pg/")));
    const [dataBefore, before] = [await keep(data), await todays()];
    const other = (folder: string) => rpe(["up", "--url", lumiverse.url, "--user", OTHER_NAME, "--lumiverse", fixture.sources.lumiverse, "--data", folder]);
    const { code, out } = await other(data);
    expect(code).toBe(1);
    expect(out).toContain(`This RPE belongs to the Lumiverse user ${USER}, and this run is for ${OTHER_USER}: one RPE serves one Lumiverse user.`);
    expect(out).toContain(`An earlier run carried the data of the Lumiverse user ${USER} into this data folder, and this run is for ${OTHER_USER}: one RPE serves one Lumiverse user.`);
    expect(out).toContain("Nothing was stopped or changed.");
    // Preflight may read unit identity. It must never mutate either service or the account.
    expect(await keep(data)).toEqual(dataBefore);
    expect(await asked()).toEqual([]);
    expect(lumiverse.changes).toEqual([]);
    expect(await todays()).toEqual(before);
    // An RPE set up for this user and not yet migrated into is refused the same way.
    const setUp = join(fixture.root, "rpe-set-up");
    await mkdir(setUp, { recursive: true });
    await writeFile(join(setUp, "config.json"), JSON.stringify({ port: ownPort, lumiverse: { url: lumiverse.url, user: USER } }));
    const setUpBefore = await keep(setUp);
    const again = await other(setUp);
    expect(again.code).toBe(1);
    expect(again.out).toContain(`This RPE belongs to the Lumiverse user ${USER}, and this run is for ${OTHER_USER}: one RPE serves one Lumiverse user.`);
    expect(await keep(setUp)).toEqual(setUpBefore);
  });

  test("a later `rpe up` without the swap leaves today's connection, now RPE's, as it is, and its key in force", async () => {
    await rm(log, { force: true });
    const before = await todays();
    const { code, out } = await rpe(["up", "--url", lumiverse.url, "--user", USERNAME, "--data", data]);
    expect(code).toBe(0);
    expect(out).toContain(`RPE's connection in Lumiverse, "LumiRPEngine" (${TODAYS_CONNECTION}), is already as it should be.`);
    expect(lumiverse.changes).toEqual([]);
    expect(await providerKeys()).toContain(sha256(LOOPBACK_KEY));
    expect(await asked()).toEqual([]);
    expect(observed).toContain("process " + UNIT);
    expect(observed.filter(x => x === "ready").length).toBeGreaterThanOrEqual(3);
    expect(await todays()).toEqual(before);
  });

  test("the unit `rpe up` writes stops starting RPE after the starts its update settings allow, within the time they give", async () => {
    // The defaults, from the first swap's unit; then the user's own RPE-global.yml, which a later `rpe up` writes into the unit.
    expect((await readFile(join(unitFolder, UNIT), "utf8")).split("\n")).toEqual(expect.arrayContaining(["StartLimitIntervalSec=60", "StartLimitBurst=6", "Restart=always"]));
    const global = dataPaths(data).globalConfig;
    await writeFile(global, `${(await readFile(global, "utf8").catch(() => "")).trimEnd()}\nupdate:\n  startTries: 3\n  startWindowSeconds: 30\n`);
    await rm(log, { force: true });
    expect((await rpe(["up", "--url", lumiverse.url, "--user", USERNAME, "--data", data])).code).toBe(0);
    expect(observed).toContain("window 60000");
    expect(observed).toContain("hold");
    expect(await asked()).toEqual(["systemctl --user stop " + UNIT, "systemctl --user daemon-reload", "systemctl --user start " + UNIT]);
    expect((await readFile(join(unitFolder, UNIT), "utf8")).split("\n")).toEqual(expect.arrayContaining(["StartLimitIntervalSec=30", "StartLimitBurst=4"]));
  });

  /** RPE's chats and the migration's runs for the user, and the backups taken, as RPE's data folder holds them. */
  const held = async (): Promise<{ chats: number; runs: number; backups: number }> => {
    const pg = await openExistingRpePostgres({ dataDir: data });
    try {
      const count = async (table: string): Promise<number> => pg ? ((await pg.db.get<{ n: number }>(`SELECT count(*)::bigint AS n FROM ${table} WHERE "user" = $1`, [USER]))?.n ?? -1) : 0;
      return { chats: await count("chat"), runs: await count("migration_run"), backups: (await treeSums(join(data, "backups"))).size };
    } finally {
      await pg?.close();
    }
  };

  test("where the swap stands, a second `rpe up --lumiverse` says what stands and finishes: it stops nothing, makes no run and takes no backup", async () => {
    await rm(log, { force: true });
    const [before, had] = [await todays(), await held()];
    const started = performance.now();
    const { code, out } = await up();
    expect(code).toBe(0);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(await asked()).toEqual([`systemctl --user is-active --quiet ${UNIT}`]);
    expect(observed).toContain("show " + priorUnit);
    expect(observed).toContain("process " + UNIT);
    expect(out).toContain(`The switch stands: RPE's service ${UNIT} runs, and RPE answers at http://127.0.0.1:${place.port}, where the previous runtime ${RUNTIME} answered; the previous build's service lumiah-home.service is switched off; the extension Lumiverse has installed is this build (${BUILD}). The migration was not made again.`);
    expect(out).toContain("carries what changed on the previous build's side since the last run (read at ");
    expect(out).toContain(`): stop RPE's service (systemctl --user stop ${UNIT}), run rpe migrate --lumiverse ${fixture.sources.lumiverse} --user ${USER} --data ${data}, then start it again (systemctl --user start ${UNIT}).`);
    expect(await held()).toEqual(had);
    expect(existsSync(flags.rpe)).toBe(true);
    expect(await todays()).toEqual(before);
    expect(lumiverse.changes).toEqual([]);
  });

  for (const failed of ["", "failed"]) test(`a switched ${failed || "inactive"} RPE service upgrades without a second import`, async () => {
    // RPE's service stopped: nothing answers at today's address.
    await rm(flags.rpe);
    await rm(log, { force: true });
    const [before, had] = [await todays(), await held()];
    const { code, out } = await up({ stopped: "1", failed }, ["--systemd"]);
    expect(code).toBe(0);
    expect(out).toContain("The switch stands");
    expect(await asked()).toEqual([`systemctl --user start ${UNIT}`]);
    expect(observed).toContain("show " + priorUnit);
    expect(await held()).toEqual(had);
    expect(existsSync(flags.rpe)).toBe(true);
    expect(await todays()).toEqual(before);
    expect(lumiverse.changes).toEqual([]);
  });

  test("where today's unit is switched on again, `rpe up --lumiverse` makes the whole swap again and switches it off; a connection of RPE's own its config named is said to be played no longer", async () => {
    // Today's unit is started at boot again, as going back's own install line leaves it; and RPE's config names a connection a plain `rpe up` made for it, which the user moved chats to.
    await writeFile(flags.todayOn, "");
    const config = await rpeConfig();
    await writeFile(join(data, "config.json"), JSON.stringify({ ...config, lumiverse: { ...(config.lumiverse as object), connections: ["connection-own"] } }));
    await rm(log, { force: true });
    const [before, had] = [await todays(), await held()];
    const { code, out } = await up();
    expect(code).toBe(0);
    expect(out).not.toContain("The switch stands");
    expect(await asked()).toEqual([`systemctl --user is-active --quiet ${UNIT}`, `systemctl --user stop ${UNIT}`, `systemctl --user start ${UNIT}`, "systemctl --user disable lumiah-home.service"]);
    expect(observed).toContain("hold");
    expect(existsSync(flags.todayOn)).toBe(false);
    expect(out).toContain(`The connection connection-own in Lumiverse, RPE's own until now, is played no longer once RPE answers in the previous runtime's place: the chats on it belong on "LumiRPEngine".`);
    expect(await rpeConfig()).toMatchObject({ lumiverse: { connections: [TODAYS_CONNECTION] } });
    expect(await held()).toEqual({ chats: had.chats, runs: had.runs + 1, backups: had.backups + 1 });
    expect(await todays()).toEqual(before);
    expect(lumiverse.changes).toEqual([]);
  });

  test("a lost confirmation reply after durable publication keeps the committed service and only retries cleanup", async () => {
    await rm(log, { force: true });
    await writeFile(flags.todayOn, "");
    const publish = unit.publish;
    const write = spyOn(unit, "publish").mockImplementation((file, previous, text, ...rest) => {
      const saved = publish(file, previous, text, ...rest);
      if (file === journal(data) && JSON.parse(text).phase === "confirmed") throw Error("Lost confirmation reply");
      return saved;
    });
    try {
      const failed = await up({}, ["--memory", "infinity"]);
      expect((await loadConfig(dataPaths(data), {})).service.memory).toBe("infinity");
      expect(failed.code).toBe(1);
      expect(failed.out).not.toContain("Started " + UNIT);
      expect(transition(data)?.phase).toBe("confirmed");
      expect(existsSync(flags.rpe) && enabled).toBe(true);
      expect(existsSync(flags.todayOn) || existsSync(flags.today)).toBe(false);
    } finally { write.mockRestore(); }
    const committed = await localState();
    expect(committed.witnesses).toHaveLength(7);
    const global = dataPaths(data).globalConfig;
    const edited = (await readFile(global, "utf8")).replace("memory: infinity", "memory: 1G");
    await writeFile(global, edited);
    await rm(log, { force: true });
    const retry = await up();
    expect(retry.out).toContain("Reconciled the interrupted switch");
    expect(await asked()).toEqual([]);
    expect(transition(data)).toBeNull();
    expect(await localState()).toEqual({ ...committed, witnesses: [] });
    expect(await readFile(global, "utf8")).toBe(edited);
    expect((await loadConfig(dataPaths(data), {})).service.memory).toBe("1G");
    expect(existsSync(flags.rpe) && enabled).toBe(true);
    expect(lumiverse.changes).toEqual([]);
  });

  test("where Lumiverse holds no connection of today's, the swap gives RPE a connection of its own, and its last line does not say RPE answers under today's model name", async () => {
    // The old service was enabled again, and its connection is gone.
    await writeFile(flags.todayOn, "");
    const todaysConnection = lumiverse.connections.get(TODAYS_CONNECTION);
    lumiverse.connections.delete(TODAYS_CONNECTION);
    await rm(flags.rpe);
    try {
      const { code, out } = await up();
      expect(code).toBe(0);
      expect(out).toContain(`Started ${UNIT}, RPE's service: RPE answers at http://127.0.0.1:${place.port}, where the previous runtime home did, with its key.`);
      expect(out).not.toMatch(/^(Started|RPE answers on) .*under its model name/m);
    } finally {
      if (todaysConnection !== undefined) lumiverse.connections.set(TODAYS_CONNECTION, todaysConnection);
    }
  });

  test("a chat the previous build's fold fails on at the switch is named ahead of the report with why, what RPE holds of it and the way back; the switch goes through, says it again last and ends with 1", async () => {
    // The old unit is enabled again. The fold fails on the harness chat.
    await writeFile(flags.todayOn, "");
    await rm(flags.rpe);
    const turns = async (): Promise<number> => {
      const pg = await openExistingRpePostgres({ dataDir: data });
      if (!pg) return 0;
      try {
        return (await pg.db.get<{ n: number }>("SELECT count(*)::bigint AS n FROM turn WHERE chat = $1", [CHAT.harness]))?.n ?? 0;
      } finally {
        await pg.close();
      }
    };
    const before = await turns();
    expect(before).toBeGreaterThan(0);
    const real = CapturingFold.prototype.last;
    const spy = spyOn(CapturingFold.prototype, "last").mockImplementation(function (this: CapturingFold, input) {
      if (input.chain.some((m) => m.id.startsWith("m-h"))) throw new Error("an invented fault of the previous build's fold");
      return real.call(this, input);
    });
    let ran: { code: number; out: string };
    try {
      ran = await up();
    } finally {
      spy.mockRestore();
    }
    const head = say("migration_not_carried_head", { count: 1, folder: failuresFolder(data) });
    expect(head).not.toBe("");
    // The cause, kept whole in RPE's data folder: its sentence is made from it.
    const record = readFailure(data, CHAT.harness);
    expect(record?.stage).toBe("fold");
    expect(record?.error.message).toBe("an invented fault of the previous build's fold");
    const lines = ran.out.split("\n");
    const at = lines.indexOf(head);
    expect(at).toBeGreaterThanOrEqual(0);
    // Then what the run could not read, as many files as its report names, and the record that keeps them.
    const pg = await openExistingRpePostgres({ dataDir: data });
    const latestRun = pg ? await pg.db.get<{ report: string }>('SELECT report FROM migration_run WHERE "user" = $1 ORDER BY at DESC LIMIT 1', [USER]) : null;
    await pg?.close();
    const unreadable = (JSON.parse(latestRun?.report ?? "{}") as { unreadable: unknown[] }).unreadable.length;
    const expected = [
      head,
      // Named as Lumiverse's database names it: the chat's name, its character's, and its id after them.
      `  ${say("migration_not_carried_chat", { label: say("migration_not_carried_label", { name: "Fog (harness)", character: CHARACTER.name, chat: CHAT.harness }), why: say("migration_not_carried_fold"), number: record?.message === null || record === null ? null : String(record.message.number), swipe: record?.message === null || record === null ? null : String(record.message.swipe), error: "an invented fault of the previous build's fold", file: failureFile(data, CHAT.harness) })}`,
      `    ${say("migration_not_carried_stands")}`,
      `    ${say("migration_not_carried_kept")}`,
      `    ${say("migration_not_carried_again_switched", { line: `rpe migrate --lumiverse ${fixture.sources.lumiverse} --user ${USER} --data ${data}` })}`,
      `    ${say("migration_not_carried_one", { line: `rpe migrate --lumiverse ${fixture.sources.lumiverse} --user ${USER} --chat ${CHAT.harness} --data ${data}` })}`,
      `    ${say("migration_not_carried_back", { line: `rpe down --data ${data}` })}`,
      ...(unreadable === 0 ? [] : [say("migration_unread", { count: unreadable, file: unreadFile(data) })]),
      "",
    ];
    expect(lines.slice(at, at + expected.length)).toEqual(expected);
    expect(lines[at + 1]).toStartWith(`  Fog (harness), with ${CHARACTER.name} (${CHAT.harness}): `);
    expect(lines[at + 1]).toContain(`See ${failureFile(data, CHAT.harness)}.`);
    expect(at).toBeLessThan(lines.findIndex((l) => l.startsWith("Migration real run")));
    // The switch went through as the plan orders it: RPE's service runs in the previous runtime's place; what the earlier run carried of the chat stands.
    expect(ran.out).toContain(`Started ${UNIT}, RPE's service`);
    expect(existsSync(flags.rpe)).toBe(true);
    expect(await turns()).toBe(before);
    expect(lines.at(-1)).toBe(say("migration_not_carried_end_switch", { count: 1 }));
    expect(ran.code).toBe(1);
  });

  test("`rpe down` stops and removes RPE's service, leaves its data where it is, and gives the four steps of going back with the permissions by name", async () => {
    await rm(log, { force: true });
    const keep = async (): Promise<Map<string, string>> => new Map([...(await treeSums(data))].filter(([path]) => !path.startsWith("pg/") && !path.endsWith(".db-shm") && path !== ".service/pulse"));
    const [dataBefore, heldBefore, before] = [await keep(), await held(), await todays()];
    const { code, out } = await rpe(["down", "--data", data]);
    expect(code).toBe(0);
    expect(await asked()).toEqual([`systemctl --user disable --now ${UNIT}`, "systemctl --user daemon-reload"]);
    expect(existsSync(join(unitFolder, UNIT))).toBe(false);
    expect(await keep()).toEqual(dataBefore);
    expect(await held()).toEqual(heldBefore);
    expect(await todays()).toEqual(before);
    expect(out).toContain(`Stopped and removed ${UNIT}. RPE's data stays where it is, in ${data}.`);
    expect(out).toContain("To go back to the previous build: its data was never changed, and neither was its connection in Lumiverse.");
    expect(out).toContain(`switch the installed extension (${IDENT}) to the branch the previous build is kept on`);
    expect(out).toContain(`Then switch the extension off and on again, so that it starts with them in hand. The ${PREVIOUS_PERMISSIONS.length} permissions it asks for: ${PREVIOUS_PERMISSIONS.join(", ")}.`);
    expect(out).toContain(`bun <the extension's folder>/dist/lumiah.js up --name ${RUNTIME} --systemd. It reads its address from its own config, keeps its registration, and takes up its service's unit, which the switch only switched off, with the memory cap it holds: all as the switch left them.`);
    // Today's unit is where today's install line finds it, switched off, with the memory cap it held.
    expect(await readFile(join(unitFolder, "lumiah-home.service"), "utf8")).toBe(priorText);
    // RPE answered on today's connection: no chat was moved to one of RPE's own.
    expect(out).not.toContain("  5. ");
    // A second `rpe down` has nothing to stop, and says so.
    expect((await rpe(["down", "--data", data])).out).toContain(`RPE has no service for the data folder ${data}: nothing to stop.`);
  });

  test("Lumiverse's call on today's connection, with today's key and model, reaches RPE where today's runtime answered", async () => {
    // Today's runtime is stopped, and RPE runs from its data folder as its service would, on today's address.
    const port = place.port ?? 0;
    await place.stop(true);
    const paths = dataPaths(data);
    const asked = async (request: Request): Promise<Response> => {
      const body: unknown = await request.json();
      return Response.json({ asked: isRecord(body) ? (body.model ?? null) : null });
    };
    const echo = { name: "echo", mount: (app: App) => app.routes.add("echo", [rawRoute({ method: "POST", path: "/v1/chat/completions", access: "provider", group: "provider", does: "A test's provider endpoint.", answers: "JSON", raw: asked })]) };
    const app = await openApp({ paths, config: await loadConfig(paths, {}), version: "test", areas: [echo], ui: null, log: lineLog(() => {}) });
    try {
      const running = await app.start();
      expect(running.url).toBe(`http://127.0.0.1:${port}`);
      const call = (key: string) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model: TODAYS_MODEL, messages: [] }) });
      const answered = await call(LOOPBACK_KEY);
      expect(answered.status).toBe(200);
      expect(await answered.json()).toEqual({ asked: TODAYS_MODEL });
      expect((await call("lah_another_key")).status).toBe(401);
      expect(app.config.lumiverse.models).toContain(TODAYS_MODEL);
    } finally {
      await app.close();
      place = serve(port);
    }
  });

  // A failed refusal must not change which connection a
  // later canonical migration selects or which provider key it presents.
  test("with no matching connection a wrong prior identity must be refused before creating a connection or changing keys", async () => {
    const saved = new Map(lumiverse.connections);
    lumiverse.connections.clear();
    await rm(log, { force: true });
    try {
      const changes = lumiverse.changes.length;
      const config = await rpeConfig();
      const keys = (await providerKeys()).sort();
      const original = await todays();
      const had = await held();
      const { code, out } = await up({ wrongUnit: "1" });
      expect(code).toBe(1);
      expect(out).toContain("Cannot verify the managed service.");
      expect(observed).toContain("show " + priorUnit);
      expect(await asked()).toEqual([]);
      expect(await held()).toEqual(had);
      expect(await todays()).toEqual(original);
      expect({
        calls: lumiverse.changes.slice(changes),
        connections: lumiverse.connections.size,
        sameConfig: JSON.stringify(await rpeConfig()) === JSON.stringify(config),
        sameKeys: JSON.stringify((await providerKeys()).sort()) === JSON.stringify(keys),
      }).toEqual({ calls: [], connections: 0, sameConfig: true, sameKeys: true });
    } finally {
      lumiverse.connections.clear();
      for (const [id, profile] of saved) lumiverse.connections.set(id, profile);
    }
  });
  for (const outcome of ["normal", "undo", "rescue"] as const) {
    test("a nondefault listener and legacy limits survive actual app startup and " + outcome, async () => {
      await dispose();
      await initialize();
      const paths = dataPaths(data);
      const prior = priorCommand.at(-1)!;
      const runtime = await Bun.file(prior).json();
      runtime.runtime.listen = "localhost";
      await writeFile(prior, JSON.stringify(runtime));
      const original = JSON.stringify({ port: ownPort, address: "127.0.0.1", commandLine: { waitMs: 217, startMs: 2000 },
        server: { bodyBytes: 16384 }, lumiverse: { connection: TODAYS_CONNECTION, user: USER } });
      await writeFile(paths.config, original);
      await writeFile(paths.globalConfig, "commandLine:\n  startMs: 2000\nservice:\n  heartbeatSeconds: 1\n");
      const result = await up(outcome === "normal" ? {} : { afterEffect: "1", ...(outcome === "rescue" ? { startFailure: "1" } : {}) }, ["--memory", "infinity"]);
      expect(result.code).toBe(outcome === "normal" ? 0 : 1);
      expect(transition(data)).toBeNull();
      const actual = await loadConfig(paths, {});
      if (outcome === "undo") {
        expect(await readFile(paths.config, "utf8")).toBe(original);
        expect(actual.address).toBe("127.0.0.1");
        expect(actual.service.memory).toBe("1G");
        expect(existsSync(flags.today) && !existsSync(flags.rpe)).toBe(true);
      } else {
        expect(await live!.returned).toBe(true);
        expect(live!.app.config.address).toBe("localhost");
        expect(actual.address).toBe("localhost");
        expect(actual.commandLine.waitMs).toBe(217);
        expect(actual.server.bodyBytes).toBe(16384);
        expect(actual.service.memory).toBe("infinity");
        expect(Object.keys(await rpeConfig()).sort()).toEqual(["lumiverse", "port"]);
        expect(starts).toBe(outcome === "rescue" ? 2 : 1);
      }
    });
  }

  for (const failure of ["unhealthy", "occupied", "startFailure", "substitution", "queued", "lostStart"] as const) {
    test("a fresh switch verifies admission and launch ownership on " + failure, async () => {
      await dispose();
      await initialize();
      const paths = dataPaths(data);
      await writeFile(paths.config, JSON.stringify({ port: ownPort, lumiverse: { connection: TODAYS_CONNECTION, user: USER } }));
      await writeFile(paths.globalConfig, "commandLine:\n  waitMs: 200\n  startMs: 2000\nservice:\n  heartbeatSeconds: 1\n");
      const fault: Record<string, string> = { [failure]: "1" };
      if (failure === "substitution" || failure === "queued") {
        fault.lostEnable = "1";
        delete fault.queued;
      } else if (failure !== "lostStart") fault.afterEffect = "1";
      if (failure === "occupied") fault.startFailure = "1";
      const first = await up(fault);
      expect(first.code).toBe(1);
      expect(first.out).not.toContain("Started " + UNIT);
      if (failure === "startFailure") {
        expect(first.out).toContain("RPE resumed");
        expect(observed.filter(s => s === "start " + UNIT)).toHaveLength(2);
        expect(existsSync(flags.today) || existsSync(flags.todayOn)).toBe(false);
        expect(enabled && existsSync(flags.rpe)).toBe(true);
        expect(await live!.returned).toBe(true);
        expect(live!.builds.barred).toBe(false);
        expect(await live!.builds.recoveryWork()).toBe("idle");
        expect(await providerKeys()).toContain(sha256(LOOPBACK_KEY));
        expect(transition(data)).toBeNull();
        expect((await up()).out).toContain("The switch stands");
        expect(observed).not.toContain("stop " + UNIT);
        return;
      }
      const cut = transition(data)!.cutover!;
      expect(first.out).toContain("Rollback is incomplete");
      expect(cut.launch?.id).toBeDefined();
      expect(!!cut.launch?.process).toBe(failure !== "lostStart");
      if (failure === "unhealthy" || failure === "occupied") {
        expect(cut.returning).toBe("prior");
        expect(existsSync(flags.today)).toBe(failure === "unhealthy");
        expect(existsSync(flags.rpe)).toBe(false);
        expect(observed.filter(s => s === "start " + UNIT)).toHaveLength(1);
        if (failure === "unhealthy") expect(cut.resumed?.invocation).toBe(invocation(true));
        const retry = await up();
        expect(retry.out).toContain("Reconciled the interrupted switch");
        expect(observed).not.toContain("start " + UNIT);
        expect(existsSync(flags.today) && existsSync(flags.todayOn)).toBe(true);
        expect(transition(data)).toBeNull();
        return;
      }
      expect(existsSync(flags.rpe)).toBe(true);
      const previous = invocation(false);
      starts++;
      await startRuntime();
      expect(invocation(false)).not.toBe(previous);
      const retry = await up(failure === "queued" ? { queued: "1" } : {});
      expect(retry.out).not.toContain("Reconciled the interrupted switch");
      expect(observed).not.toContain("stop " + UNIT);
      expect(observed).not.toContain("disable " + UNIT);
      expect(observed).not.toContain("start " + priorUnit);
      expect(observed).not.toContain("enable " + priorUnit);
      expect(enabled && existsSync(join(unitFolder, UNIT)) && existsSync(flags.rpe)).toBe(true);
      expect(live!.builds.returning).toBe(true);
      expect(transition(data)?.cutover?.launch).toEqual(cut.launch);
    });
  }

  for (const point of ["before", "failed", "counter", "generation", "job", "disabled", "intent", "accepted", "proved", "confirmed", "exit",
    "changed", "drift", "marker", "consent", "retirement", "occupiedAfterCommit", "relaunchLost", "admitted"] as const) {
    test("a fresh CLI reconciles only proved migration state after interruption at " + point, async () => {
      await dispose();
      await initialize();
      const paths = dataPaths(data);
      await writeFile(paths.config, JSON.stringify({ port: ownPort, lumiverse: { connection: TODAYS_CONNECTION, user: USER } }));
      await writeFile(paths.globalConfig, "commandLine:\n  waitMs: 200\n  startMs: 2000\nservice:\n  heartbeatSeconds: 1\n");
      const beforeIntent = ["before", "failed", "counter", "generation", "job", "disabled"].includes(point);
      const confirmed = !beforeIntent && !["intent", "accepted", "proved"].includes(point);
      const publish = unit.publish;
      let stopped = false;
      const write = spyOn(unit, "publish").mockImplementation((file, previous, text, ...rest) => {
        if (file !== journal(data)) return publish(file, previous, text, ...rest);
        if (stopped) throw Error("Installer gone");
        const entry = JSON.parse(text);
        const launch = entry.cutover?.launch;
        if (point === "accepted" && launch?.process) {
          stopped = true;
          throw Error("Lost process receipt");
        }
        const result = publish(file, previous, text, ...rest);
        if (beforeIntent && entry.phase === "testing" && !launch || point === "intent" && launch && !launch.process ||
            point === "proved" && launch?.process && !entry.cutover.candidate || confirmed && entry.phase === "confirmed") {
          stopped = true;
          throw Error("Installer gone");
        }
        return result;
      });
      try {
        const first = await up(confirmed && point !== "admitted" ? { defer: "1" } : point === "failed" ? { failed: "1" } : {});
        expect(first.code).toBe(1);
        expect(first.out).not.toContain("Started " + UNIT);
        expect(stopped).toBe(true);
      } finally { write.mockRestore(); }

      const entry = transition(data)!;
      expect(await activeOwner(data)).toBeNull();
      const marker = join(data, "app", "swapped.json");
      const initial = await readFile(marker);
      expect(await runPre()).toEqual({ code: 1, denied: true });
      expect(await readFile(marker)).toEqual(initial);
      expect(!!entry.cutover!.launch).toBe(!beforeIntent);
      expect(!!entry.cutover!.launch?.process).toBe(confirmed || point === "proved");
      if (point === "intent") {
        const prior = entry.cutover!.launch!.owner;
        const reused = await takeFolderLock(operationRoot(data), prior.what, { waitMs: 0, now: () => prior.since });
        try {
          expect(await activeOwner(data)).toEqual(prior);
          expect(await runPre()).toEqual({ code: 1, denied: true });
          expect(await readFile(marker)).toEqual(initial);
        } finally { reused.release(); }
      }
      if (point === "counter" || point === "marker") await writeFile(marker, initial);
      if (point === "consent") await writeFile(consentFile(data), "{}");
      if (point === "generation") starts++;
      if (point === "disabled") enabled = false;
      if (point === "retirement") await writeFile(flags.todayOn, "");
      if (point === "drift") await writeFile(paths.globalConfig, await readFile(paths.globalConfig));
      if (point === "changed") {
        starts++;
        await startRuntime();
      }
      if (confirmed && point !== "admitted") {
        expect(entry.cutover!.admission?.open).toBe(false);
        await expect(live!.admit!()).rejects.toThrow();
        expect(live!.builds.returning).toBe(true);
      }
      if (["exit", "occupiedAfterCommit", "relaunchLost"].includes(point)) {
        await closeRuntime();
        await rm(flags.rpe);
      }
      const before = await localState();
      if (point === "failed") expect(entry.inactive?.state).toBe("failed");
      const retry = await up(point === "failed" ? { failed: "1" } : point === "job" ? { job: "1" } : point === "occupiedAfterCommit" ? { occupied: "1" } :
        point === "relaunchLost" ? { lostStart: "1" } : {});
      const actions = observed.filter(op => /^(enable|disable|start|stop|daemon-reload)/.test(op));
      const reconciled = ["before", "failed", "proved", "confirmed", "exit", "admitted"].includes(point);
      expect(retry.out.includes("Reconciled the interrupted switch")).toBe(reconciled);
      if (reconciled) {
        expect(transition(data)).toBeNull();
        expect(existsSync(flags.today) && existsSync(flags.todayOn)).toBe(!confirmed);
        expect(existsSync(flags.rpe) && enabled).toBe(confirmed);
        if (confirmed) {
          expect(actions).toEqual(point === "exit" ? ["start " + UNIT] : []);
          expect(await live!.returned).toBe(true);
          expect(live!.builds.returning).toBe(false);
          expect(live!.runtime.identity().boot === entry.cutover!.candidate!.boot).toBe(point !== "exit");
          expect(await providerKeys()).toContain(sha256(LOOPBACK_KEY));
        } else expect(actions.includes("stop " + UNIT)).toBe(point === "proved");
      } else if (point === "relaunchLost") {
        expect(actions).toEqual(["start " + UNIT]);
        expect(transition(data)?.phase).toBe("confirmed");
        expect(transition(data)?.cutover!.launch!.process).toBeUndefined();
        expect((await up()).out).not.toContain("Reconciled the interrupted switch");
        expect(observed.some(op => /^(enable|disable|start|stop)/.test(op))).toBe(false);
        expect(live!.builds.returning).toBe(true);
      } else {
        expect(actions).toEqual([]);
        expect(transition(data)).toEqual(entry);
        expect(await localState()).toEqual(before);
      }
    });
  }
});
