// The swap by `rpe up`, once the extension runs the new build: with today's build there for this user,
// plain `rpe up` is the swap (§15.3 step 10; R-83).

import { join, resolve } from "node:path";
import { verifySettings, type ServiceInstall } from "./up-service";
import { driver, install, repairMigration, rescueMigration, type Driver } from "../recovery/unit-install";
import { insertKey, takeKeyHash } from "../auth";
import { installationFacts, loadConfig, settingsLimits } from "../config";
import { type Cutover, type PriorState, connectionState, putBack, serialized, snapshot, verifyMark, written } from "../../migrate/cutover";
import { keepSwap } from "../../migrate/going-back";
import { hashJson } from "../../shared/hash";
import { commandLineDatabase } from "./database";
import { exclusive, pendingOperation } from "../recovery/operation";
import { checkpoint, transition } from "../recovery/unit-transition";
import { target } from "../recovery/runtime";
import { consentFile } from "../recovery/enrollment";
import { connectionsWhere, installedExtension, type LumiverseCall } from "../../adapter/lumiverse/install-calls";
import { EXTENSION_IDENTIFIER } from "../../adapter/lumiverse/pipe-wire";
import { grantedPermissions } from "../../adapter/lumiverse/swap-reads";
import { stopAfterSwitch, swapSteps } from "../../migrate/going-back";
import { notCarriedEnd, notCarriedOf } from "../../migrate/not-carried";
import { runtimeConfig, runtimeFoldersOf, type SavedRuntime } from "../../migrate/runtime-folders";
import { otherBuildInstalled, verifyPriorHealth, swapCheck, swapRun, swapStands, todaysBuildInstalled } from "../../migrate/swap";
import { carryJob, HARNESS_MIGRATIONS, keepCarriedRun } from "../../turn";
import { isRecord, type JsonValue } from "../../shared/json";
import { BUILDS_PATH } from "../app";
import type { CliIO } from "../cli";
import type { AppConfig, DataPaths } from "../config";
import { CONNECTIONS_PATH } from "../connections";
import { configPathOf, installedPath } from "../../migrate/today/lumiah/runtime/config";
import { commandMatches, field, fragment, inspectPriorRuntime, quiet, requireFact, safePath, stoppedState, unchanged, verifyRuntime } from "../recovery/unit";
import { accountSystemctl, localUrl, mustRun, type RpeService, unitFolder, unitWord } from "../up";
import type { Flags } from "./args";
import { extensionLeft, sayLeft } from "./left";
import { readyToMigrate } from "./migrate";
import { ownConnection } from "./own-connection";
import { portFree } from "./ports";
import { runLine } from "./run-line";
import { serverAnswer, serverUrl } from "./running";
import { treeLayout } from "./tree-layout";
import { webToken } from "./web-token";
import { runningServer, takeLock } from "./writer";

/** Where `rpe up` finds today's build, and RPE's service, as `upCommand` read them. */
export interface SwapLine {
  before: AppConfig;
  publish(): Promise<void>;
  login?: () => Promise<JsonValue>;
  flags: Flags;
  switches: ReadonlySet<string>;
  paths: DataPaths;
  current: AppConfig;
  call: LumiverseCall;
  service: RpeService;
  existing: RpeService | null;
  unitText: string;
  bun: string;
  keep: number;
  driver?: Driver;
  memory?: ServiceInstall["memory"];
  appFile: string;
  /** Lumiverse's data folder: the one the extension sits in, or the one `--lumiverse` names. */
  lumiverse: string;
}

/** The signals that end the process (Ctrl-C, a closed terminal, a kill): while the swap runs, each is told to it instead, so that it puts back what it did before it ends. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Tells `stop` each stop signal the process gets, in place of ending it; returns what lets go of them.
 * After a hang-up the terminal is gone and a write to it fails: that failure must not end the process
 * before the swap has put back what it did, nor after it.
 */
function stopSignals(stop: (signal: string) => void): () => void {
  const handlers = STOP_SIGNALS.map((signal) => {
    const handler = (): void => {
      if (signal === "SIGHUP") for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
      stop(signal);
    };
    process.on(signal, handler);
    return [signal, handler] as const;
  });
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

/** The build the light extension said at its last registration with the RPE that runs now, from that RPE's builds route; null where RPE does not answer or the extension has not registered. */
async function registeredBuild(paths: DataPaths, config: AppConfig, io: CliIO): Promise<string | null> {
  const server = await runningServer(paths, config, io);
  if (server === null) return null;
  try {
    const body: unknown = await (await server.api("GET", BUILDS_PATH)).json();
    return isRecord(body) && isRecord(body.builds) && typeof body.builds.extension === "string" ? body.builds.extension : null;
  } catch {
    return null;
  }
}

/** The model connections RPE holds that have no limits (neither a context window nor a longest reply known), asked of the running RPE, each as a line saying where to set them. */
async function connectionsWithoutLimits(paths: DataPaths, config: AppConfig, io: CliIO): Promise<string[]> {
  const server = await runningServer(paths, config, io);
  if (server === null) return [];
  try {
    const body: unknown = await (await server.api("GET", CONNECTIONS_PATH)).json();
    if (!isRecord(body) || !Array.isArray(body.connections)) return [];
    return body.connections.flatMap((c: unknown) => {
      if (!isRecord(c) || typeof c.name !== "string") return [];
      const limits = isRecord(c.limitsInForce) ? c.limitsInForce : null;
      const none = limits === null || (limits.contextWindow === null && limits.maxTokens === null);
      return none ? [`The model connection "${c.name}", carried from the previous build, has no limits: RPE does not know its model's context window or longest reply. Set them on the Connections page (${serverUrl(config)}/ui/#/connections), or with the connection's limits there.`] : [];
    });
  } catch {
    return [];
  }
}

// Migration can retire only the account's selected runtime. The older
// config names a unit and a script, neither of which is an instruction.
export async function priorRuntime(d: Driver, runtime: Pick<SavedRuntime, "service" | "extension" | "name">, bun: string,
  folder: string, configs: string, data: string, identifier: string, expected?: PriorState) {
  const { name, service } = runtime;
  const uid = process.getuid?.();
  requireFact(uid && uid > 0 && runtime.extension === identifier && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(name));
  const unit = "lumiah-" + name + ".service";
  const file = join(folder, unit);
  const script = installedPath(data, identifier);
  const config = configPathOf(configs, name);
  requireFact(service?.unit === unit && service.file === file && service.script === script);
  const command = [bun, script, "serve", "--config", config].map(unitWord);
  const before = fragment(file);
  requireFact(before && field(before.text, "ExecStart") === command.join(" "));
  for (const line of before.text.split("\n")) {
    if (!line || line.startsWith("#") || /^\[(Unit|Service|Install)\]$/.test(line)) continue;
    requireFact(/^(Description|After|StartLimitIntervalSec|StartLimitBurst|Type|ExecStart|Restart|RestartSec|TimeoutStopSec|MemoryMax|MemoryHigh|WantedBy)=/.test(line) && !line.endsWith("\\"));
  }
  const program = fragment(script);
  const settings = fragment(config);
  requireFact(program && settings);
  const identity = hashJson([before, program, settings, command]);
  const check = async () => {
    for (const path of [bun, script, config]) safePath(path, uid);
    const get = await inspectPriorRuntime(d.ctl, name);
    quiet(get);
    requireFact(get("LoadState") === "loaded" && get("FragmentPath") === file && !get("DropInPaths") &&
      get("NeedDaemonReload") === "no" && get("Type") === "simple" && ["enabled", "disabled"].includes(get("UnitFileState")));
    for (const hook of ["ExecCondition", "ExecStartPre", "ExecStartPost", "ExecReload", "ExecStop", "ExecStopPost"]) requireFact(!get(hook));
    commandMatches(get("ExecStart"), command);
    const active = get("ActiveState") === "active";
    if (active) {
      requireFact(get("SubState") === "running");
      const proc = await d.process(get, uid, command);
      requireFact(proc.pid === Number(get("MainPID")) && proc.invocation === get("InvocationID"));
    } else requireFact(get("MainPID") === "0" && (get("ActiveState") === "inactive" && get("SubState") === "dead" ||
      get("ActiveState") === "failed" && get("SubState") === "failed"));
    unchanged(file, before);
    unchanged(script, program);
    unchanged(config, settings);
    return { name, identity, active, enabled: get("UnitFileState") === "enabled", invocation: get("InvocationID"), pid: Number(get("MainPID")) };
  };
  const observed = await check();
  const initial = expected ?? observed;
  requireFact(initial.identity === identity && initial.name === name && typeof initial.enabled === "boolean" && typeof initial.active === "boolean");
  const verify = async () => requireFact(hashJson(await check()) === hashJson(initial));
  const retired = async () => {
    const state = await check();
    requireFact(!state.active && !state.enabled);
  };
  return {
    ...initial, initial, verify, retired,
    async stop() {
      requireFact(initial.active);
      await verify();
      await mustRun(d.ctl, ["stop", unit]);
      const after = await check();
      requireFact(!after.active && after.enabled === initial.enabled);
    },
    async prepare(disabling: boolean) {
      const state = await check();
      if (state.enabled !== initial.enabled) {
        requireFact(disabling && !state.active && initial.enabled);
        await d.ctl(["enable", unit]).catch(() => {});
        const after = await check();
        requireFact(after.enabled && !after.active);
      }
      if (state.active) requireFact(initial.active);
    },
    async resume(resumed?: PriorState) {
      const state = await check();
      requireFact(initial.active && state.enabled === initial.enabled);
      if (resumed || state.active) requireFact(hashJson(state) === hashJson(resumed ?? initial));
      if (!state.active) await d.ctl(["start", unit]).catch(() => {});
      const after = await check();
      if (!state.active && !after.active && after.enabled === initial.enabled) return null;
      requireFact(after.active && after.enabled === initial.enabled &&
        (state.active ? after.invocation === state.invocation && after.pid === state.pid : after.invocation !== initial.invocation));
      return { after, verify: async () => requireFact(hashJson(await check()) === hashJson(after)) };
    },
    async disable(dispatch?: () => void) {
      const state = await check();
      requireFact(!state.active && initial.enabled && state.enabled);
      dispatch?.();
      await mustRun(d.ctl, ["disable", unit]);
      await retired();
    },
  };
}

/**
 * The swap (src/migrate/swap.ts), from the command line: it checks before stopping anything, takes every
 * connection in Lumiverse that reached today's runtime as RPE's own (R-109), kept as it is, or makes RPE's
 * own where Lumiverse holds none, then swaps, RPE taking today's runtime's place.
 */
export async function swapUp(line: SwapLine, io: CliIO, version: string): Promise<number> {
  const { flags, switches, paths, current, call, service, existing, lumiverse } = line;
  const user = current.lumiverse.user;
  if (user === null) throw new Error("RPE's config names no Lumiverse user after the sign-in.");
  const identifier = flags.identifier ?? EXTENSION_IDENTIFIER;
  // The extension is switched to the new build first (§15.3 step 10): today's, left running in Lumiverse, would go on writing today's storage after the run had read it.
  const installed = await installedExtension(call, identifier);
  const other = await otherBuildInstalled({ lumiverse, identifier, version, installed, granted: await grantedPermissions(call, identifier) });
  if (other !== null) {
    io.err(other);
    // Not yet switched: the steps, in one place (R-83).
    if (todaysBuildInstalled(installed?.permissions ?? null)) for (const step of swapSteps({ identifier, up: runLine(io, paths, "up") })) io.err(step);
    return 1;
  }
  const stop = (why: string): number => {
    io.err(stopAfterSwitch({ identifier }, why).join("\n"));
    return 1;
  };
  if (existing !== null && existing.unit !== service.unit) return stop(`RPE's service for this data folder is ${existing.unit}, and --name asks for ${service.unit}: the switch starts RPE's own service again, so run it without --name. Nothing was stopped or changed.`);
  // The migration is the data folder's one writer: a running RPE outside a service is stopped by the user, one in its service by the swap.
  const answer = await serverAnswer(current, io);
  if (answer !== null && "rpe" in answer && existing === null) return stop(`RPE is running at ${serverUrl(current)}, outside a service: stop it (${runLine(io, paths, "serve")}), then run ${runLine(io, paths, "up")} again. Nothing was stopped or changed.`);
  const found = runtimeFoldersOf(io.env, io.home);
  const folderPair = { configDir: flags["runtime-config"] ?? found.configDir, dataDir: flags["runtime-data"] ?? found.dataDir };
  const none = switches.has("no-runtime");
  const runtime = none ? null : folderPair;
  const d = line.driver ?? driver(accountSystemctl(io.env, process.getuid?.() ?? null, current.service.managerStopMs + current.commandLine.waitMs));
  const installation = {
    service, data: resolve(paths.root), bun: line.bun, text: line.unitText, config: current,
    appFile: line.appFile, version, existing, memory: line.memory, keep: line.keep, now: io.now(),
    verifySettings: verifySettings(paths, io, line.bun, service, line.unitText, line.keep, line.memory),
  };
  const prior = (runtime: SavedRuntime, expected?: PriorState) => priorRuntime(d, runtime, line.bun,
    unitFolder(io.env, io.home), resolve(folderPair.configDir), resolve(folderPair.dataDir), identifier, expected);
  let standingUnit: Awaited<ReturnType<typeof prior>> | undefined;
  // A stopped service no longer answers status. Prove the same installed
  // unit and data folder here, then let install check them under its lock.
  const verifyStopped = async () => {
    const file = existing && fragment(existing.file);
    requireFact(existing && file && existing.unit === service.unit && user === line.before.lumiverse.user);
    const get = await verifyRuntime(d.ctl, existing, file.text, installation.data, line.bun);
    quiet(get);
    requireFact(stoppedState(get) && portFree(current.address, current.port));
    unchanged(existing.file, file);
  };
  const swapIo = { verifyStopped, prior: async (config: SavedRuntime) => standingUnit = await prior(config), out: io.out, fetch: io.fetch, now: io.now, sleep: (ms: number) => Bun.sleep(ms), systemctl: d.ctl, onStop: stopSignals };
  // Told there is none, the switch reads none; where this user's is found all the same, what it leaves out is said (src/migrate/no-runtime.ts).
  const sources = { lumiverse, identifier, userId: user, runtime, ...(none ? { ignored: folderPair } : {}), ...(flags.runtime !== undefined ? { runtimeName: flags.runtime } : {}) };
  const data = installation.data;
  const ctx = { paths, config: current, io, version, what: "rpe up" };
  const owner = hashJson([data, user, current.lumiverse.url, identifier, lumiverse, runtime, flags.runtime ?? null, service, line.bun]);
  type Bound = Awaited<ReturnType<typeof prior>>;
  const restore = async (cut: Cutover, selected: Bound | undefined, config: SavedRuntime | undefined,
    stop: () => Promise<void>, record: () => void) => {
    requireFact(cut.owner === owner && Boolean(selected) === Boolean(cut.prior));
    if (cut.launch && !cut.launch.process) throw new Error("The launch outcome is unknown. Neither service was changed by repair.");
    const phase = (next: Cutover["returning"]) => {
      cut.returning = next;
      record();
    };
    phase("preparing");
    if (selected) await selected.prepare(cut.disabling === true);
    await stop();
    if (cut.stopping && selected?.active && config) {
      phase("prior");
      const resumed = await selected.resume(cut.resumed);
      if (!resumed) {
        // No response is never evidence of death. Only a quiet stopped unit
        // and a free listener permit this last attributed start.
        const free = () => portFree(config.listen, config.port);
        requireFact(cut.qualified && cut.candidate && cut.launch?.stopped && cut.snapshot && free());
        phase("responder");
        await rescueMigration(d, data, cut, free, async (next, running) => {
          requireFact(next.address === config.listen && next.port === config.port && cut.snapshot);
          await written(data, user, cut.snapshot);
          for (const mark of cut.marks) {
            const state = await connectionState(call, mark.id);
            requireFact(state.identity === mark.identity && state.marked);
          }
          if (!running) {
            if (selected.enabled) {
              cut.disabling = true;
              record();
              await selected.disable().catch(() => {});
            }
          } else {
            requireFact(await registeredBuild(paths, next, io) === version);
            const answer = await serverAnswer(next, io);
            requireFact(answer && "rpe" in answer);
          }
          await selected.retired();
        });
        io.err("The previous runtime could not start. RPE resumed with the migrated data and is accepting work.");
        return true;
      }
      cut.resumed = resumed.after;
      record();
      await verifyPriorHealth(config, swapIo);
      await resumed.verify();
      phase("verified");
    }
    for (const mark of [...cut.marks].reverse()) await verifyMark(call, mark.id, mark.identity, false);
    if (cut.snapshot) {
      const lock = await takeLock(ctx);
      try { await serialized(paths, current.commandLine.waitMs, async () => putBack(data, user, cut.snapshot!)); }
      finally { lock.release(); }
    }
    return false;
  };
  if (pendingOperation(data)) {
    // A new invocation may compensate, never replay, a previous switch.
    // Require the same explicit selection and verify it before taking a lock.
    const t = transition(data);
    requireFact(flags.lumiverse && t?.kind === "migration" && t.service.file === service.file &&
      t.service.unit === service.unit && t.bun === line.bun && t.cutover?.owner === owner);
    if (flags.database) requireFact(current.lumiverse.database === line.before.lumiverse.database);
    const cut = t.cutover;
    const config = cut.prior && runtime ? await runtimeConfig(runtime, identifier, cut.prior.name) : null;
    requireFact(!cut.prior || config);
    const selected = config ? await prior(config, cut.prior) : undefined;
    await exclusive(data, "repair", () => repairMigration(d, data, t, async stop => {
      if (await restore(cut, selected, config ?? undefined, stop, () => checkpoint(data, t, cut))) return null;
      return loadConfig(paths, io.env);
    }, {
      free: next => portFree(next.address, next.port),
      async check(pending) {
        if (pending) {
          requireFact(cut.snapshot);
          await written(data, user, cut.snapshot);
          for (const mark of cut.marks) {
            const state = await connectionState(call, mark.id);
            requireFact(state.identity === mark.identity && state.marked);
          }
        }
        await selected?.retired();
      },
    }));
    io.err("Reconciled the interrupted switch. Check service status before trying again.");
    return 1;
  }
  // The line that makes the migration's run again, with the folders this switch was given.
  const runtimeFlags = [...(switches.has("no-runtime") ? ["--no-runtime"] : []), ...(["runtime", "runtime-config", "runtime-data", "identifier"] as const).flatMap((flag) => (flags[flag] === undefined ? [] : [`--${flag}`, flags[flag]]))];
  const migrateLine = runLine(io, paths, "migrate", "--lumiverse", lumiverse, "--user", user, ...runtimeFlags);
  // A swap that stands already is left as it is: making the migration's run again is `rpe migrate`'s, with RPE's service stopped meanwhile.
  const standing = existing === null ? null : await swapStands({ sources, data: paths.root, rpe: { address: current.address, port: current.port, unit: existing.unit }, waitMs: current.commandLine.waitMs }, swapIo);
  if (standing !== null) {
    await exclusive(data, "migration", async () => {
      await standingUnit?.verify();
      requireFact(target(line.before) === target(current));
      await line.publish();
      await install(installation, d);
    });
    io.out(`The switch stands: RPE's service ${standing.unit} runs, and RPE answers at ${standing.at}, where the previous runtime ${standing.runtime} answered${standing.todays === null ? "" : `; the previous build's service ${standing.todays} is switched off`}; the extension Lumiverse has installed is this build (${version}). The migration was not made again.`);
    io.out(`${runLine(io, paths, "migrate")} carries what changed on the previous build's side since the last run (read at ${standing.since}): stop RPE's service (systemctl --user stop ${standing.unit}), run ${migrateLine}, then start it again (systemctl --user start ${standing.unit}).`);
    const left = await extensionLeft(call);
    if (left.length > 0) sayLeft(left, io);
    return 0;
  }
  // The switch runs the migration again, as rpe migrate runs it: with the shipped lines on this thread and every carried setting checked as its reader takes it.
  const settings = await readyToMigrate();
  const plan = await swapCheck({ sources, options: { data: paths.root, version, env: io.env, tree: treeLayout(), settings, runs: { tables: { area: "harness", migrations: HARNESS_MIGRATIONS }, keep: keepCarriedRun, keepJob: carryJob } }, rpe: { address: current.address, port: current.port }, waitMs: current.commandLine.waitMs, reach: (is) => connectionsWhere(call, is) }, swapIo);
  if (plan === null) return 1;
  // Verify before creating a connection or staging any files. The later
  // checks at each service action still have to observe the current process.
  const selected = plan.took?.unit ? await prior(plan.took.config) : undefined;
  const cutover: Cutover = { owner, prior: selected?.initial, marks: [] };
  const destination = { ...current, address: plan.at.address, port: plan.at.port };
  if (fragment(consentFile(data))) requireFact(target(line.before) === target(destination));

  // Every connection in Lumiverse that reaches today's runtime is kept as it is and becomes RPE's own (R-109); RPE makes its own only where Lumiverse holds none.
  const taken = plan.connections;
  const own: { name?: string } = {};
  const ids = taken.map(c => c.id);
  for (const c of taken) io.out(`RPE answers on "${c.name}" (${c.id}), a connection in Lumiverse that reached the previous runtime, under its model name (${c.model}): it is left as it is, and the chats that use it go on working once RPE answers in the previous runtime's place.`);
  // The connection of RPE's own that an earlier plain `rpe up` made is RPE's no longer once today's are: its key stops with RPE's own earlier key.
  const earlier = current.lumiverse.connections.filter((id) => taken.length > 0 && !ids.includes(id));
  for (const id of earlier) io.out(`The connection ${id} in Lumiverse, RPE's own until now, is played no longer once RPE answers in the previous runtime's place: the chats on it belong on ${taken.length === 1 ? `"${taken[0]?.name}"` : "one of the connections above"}.`);

  const ran = await exclusive(data, "migration", async () => {
    await selected?.verify();
    const initial = { ...line.before, service: current.service };
    return install({ ...installation, config: initial, cutover }, d, async steps => swapRun(
      plan,
      {
        service,
        lifecycle: { ...steps, start: async () => steps.start(await loadConfig(paths, io.env)) },
        startMs: current.commandLine.startMs,
        waitMs: current.commandLine.waitMs,
        askEveryMs: current.commandLine.askEveryMs,
        cutover,
        async write(work) {
          const lock = await takeLock(ctx);
          try { return await work(); }
          finally { lock.release(); }
        },
        async verify() {
          const saved = cutover.snapshot;
          requireFact(saved);
          await written(data, user, saved);
          const published = await loadConfig(paths, io.env);
          requireFact(target(published) === target(destination) && hashJson(published.lumiverse.connections) === hashJson(ids));
          for (const mark of cutover.marks) {
            const current = await connectionState(call, mark.id);
            requireFact(current.identity === mark.identity && current.marked);
          }
        },
        restore: stop => restore(cutover, selected, plan.took?.config, stop, () => steps.checkpoint(cutover)),
        async takeOver(record) {
          const lock = await takeLock(ctx);
          try {
            await serialized(paths, current.commandLine.waitMs, async () => {
              const pg = await commandLineDatabase(paths, current, version, io.now);
              const db = pg.db;
              try {
                const settings = fragment(paths.globalConfig);
                const source = fragment(paths.config);
                const before = await loadConfig(paths, io.env);
                requireFact(target(before) === target(line.before) && hashJson(before.lumiverse) === hashJson(line.before.lumiverse));
                const input = JSON.parse(source?.text ?? "{}");
                requireFact(isRecord(input));
                const saved = await settingsLimits(paths);
                const { facts: raw, settings: convert } = installationFacts(paths, input, { selected: destination.address, saved: saved.address });
                unchanged(paths.globalConfig, settings);
                unchanged(paths.config, source);
                const apply = await snapshot(paths, db, user, record.at, cutover, () => steps.checkpoint(cutover), convert);
                const staged = { hadKey: !!(await db.get('SELECT 1 FROM provider_key WHERE "user" = $1', [user])), key: null };
                if (!taken.length) {
                  const made = await ownConnection(call, `${localUrl(plan.at.address, plan.at.port)}/v1`, ctx, current, staged);
                  own.name = made.name;
                  ids.push(made.id);
                }
                const loop = plan.took?.loopback;
                const paired = [...new Set([...taken.map(c => c.model), ...(loop ? [loop.model] : [])])];
                const models = [...new Set([...current.lumiverse.models, ...(taken.length ? paired : [])])];
                const block: Record<string, unknown> = { ...(isRecord(raw.lumiverse) ? raw.lumiverse : {}), connections: ids };
                delete block.connection;
                if (line.login) Object.assign(block, { user, url: current.lumiverse.url });
                if (current.lumiverse.database !== before.lumiverse.database) block.database = current.lumiverse.database;
                if (models.length !== current.lumiverse.models.length) block.models = models;
                raw.lumiverse = block;
                if (loop) raw.port = loop.at.port;
                await apply(JSON.stringify(raw, null, 2) + "\n", await line.login?.(), async (tx) => {
                  if (staged.key) await insertKey(tx, user, "provider", io.now(), staged.key);
                  if (loop?.keyHash) {
                    requireFact(!(await tx.get('SELECT 1 FROM provider_key WHERE hash = $1 AND "user" <> $2', [loop.keyHash, user])));
                    await takeKeyHash(tx, user, loop.keyHash, paired, io.now());
                  }
                  await keepSwap(tx, user, record);
                });
                await written(data, user, cutover.snapshot!, db);
                requireFact(target(await loadConfig(paths, io.env)) === target(destination));
              } finally { await pg.close(); }
            });
          } finally { lock.release(); }
        },
        todays: taken.length > 0,
        async mark(id) {
          const state = await connectionState(call, id);
          if (state.marked) return false;
          cutover.marks.push({ id, identity: state.identity });
          steps.checkpoint(cutover);
          await verifyMark(call, id, state.identity, true);
          return true;
        },
        extension: { build: version, registered: () => registeredBuild(paths, current, io) },
        earlier,
        notCarried: { again: migrateLine, one: (chat) => runLine(io, paths, "migrate", "--lumiverse", lumiverse, "--user", user, ...runtimeFlags, "--chat", chat), back: runLine(io, paths, "down") },
      },
      { ...swapIo, prior: async () => { requireFact(selected); return selected; } },
    ));
  });
  if (ran === null) return 1;
  // RPE answers where the previous runtime did from here on, so what is said next names that address, not the one the config held before the switch.
  const after = { ...current, address: plan.at.address, port: plan.at.port, lumiverse: { ...current.lumiverse, connections: ids } };
  await webToken(ctx, after);
  const left = await extensionLeft(call);
  left.push(...(await connectionsWithoutLimits(paths, after, io)));
  left.push(`RPE's service's own log, should you need it: journalctl --user -u ${service.unit}.`);
  if (taken.length === 0 && own.name !== undefined) left.push(`In Lumiverse, choose the connection "${own.name}" for the chats RPE should play.`);
  sayLeft(left, io);
  // A chat holding records of the previous build that the switch's run did not carry, named ahead of the report, is said once more last: the switch stands, and the command ends with 1.
  const missing = notCarriedOf(ran);
  if (missing.length === 0) return 0;
  io.out(notCarriedEnd(missing, true));
  return 1;
}
