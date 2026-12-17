// §4.6, 5.resiliency. Inspect the local user manager and its actual process.
// No target, executable, switch, build or service name comes from a request.
import { readFileSync } from "node:fs";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { appCopyPlaces, copiedFile } from "../app-copy";
import { readStatement, sha256, STATEMENT_FILE } from "../build-statement";
import type { AppConfig } from "../config";
import { memoryHighOf, type RpeService, type Systemctl, unitWord } from "../up";
import { memoryRefusal } from "../service-memory";
import { isRecord } from "../../shared/json";
import { matches, type Sample } from "./health";
import type { Dispatch, Guard } from "./service";
import { pinProcess } from "./pidfd";
import { control, exitId, newId, pulseFile, target, type Health, type Pulse } from "./runtime";
import { operationRoot } from "./operation";
import { field, fragment, requireFact, safePath, stoppedState, verifyRuntime, type Loaded } from "./unit";

export const managerPath = "/usr/bin/systemctl";

export function localManager(uid: number, wait: number): Systemctl {
  requireFact(process.platform === "linux" && uid > 0 && uid === process.getuid?.());
  safePath(managerPath, 0);
  return async args => {
    const proc = Bun.spawn([managerPath, "--user", ...args], {
      env: { XDG_RUNTIME_DIR: "/run/user/" + uid, LANG: "C", SYSTEMD_COLORS: "0", SYSTEMD_PAGER: "" },
      timeout: wait, killSignal: "SIGKILL", stdout: "pipe", stderr: args.includes("--show-transaction") ? "pipe" : "ignore",
    });
    const [out, code, err] = await Promise.all([new Response(proc.stdout).text(), proc.exited,
      proc.stderr ? new Response(proc.stderr).text() : ""]);
    return { out, code, err };
  };
}

export const monitorFile = (data: string) => join(operationRoot(data), "monitor", "rpe.js");

export function monitorUnit(data: string, bun: string, config: AppConfig, burst: number, window: number) {
  const { monitorMemory, restartWait, managerStopMs } = config.service;
  requireFact(!memoryRefusal(monitorMemory) && monitorMemory !== "infinity");
  const command = [bun, monitorFile(data), "serve", "--monitor", "--data", data];
  const text = [
    "[Unit]", "Description=RPE recovery monitor",
    "StartLimitIntervalSec=" + Math.round(window / 1000), "StartLimitBurst=" + burst,
    "", "[Service]", "Type=simple", "ExecStart=" + command.map(unitWord).join(" "),
    "Restart=always", "RestartSec=" + restartWait, "TimeoutStopSec=" + managerStopMs / 1000,
    "MemoryHigh=" + memoryHighOf(monitorMemory), "MemoryMax=" + monitorMemory,
    "NoNewPrivileges=yes", "UMask=0077", "LimitCORE=0",
    "", "[Install]", "WantedBy=default.target", "",
  ].join("\n");
  return { text, command };
}

// Cache only while the underlying file identity and change time still match.
const hashes = new Map<string, { stamp: string; hash: string }>();
export async function digest(path: string, uid: number) {
  safePath(path, uid);
  const stamp = async () => {
    const s = await lstat(path, { bigint: true });
    return [s.dev, s.ino, s.ctimeNs, s.size].join("/");
  };
  const before = await stamp();
  const kept = hashes.get(path);
  if (kept?.stamp === before) return kept.hash;
  const hash = sha256(await readFile(path));
  requireFact(await stamp() === before);
  hashes.set(path, { stamp: before, hash });
  return hash;
}

export async function runtimeBuild(data: string, uid: number) {
  const file = join(appCopyPlaces(data).current, STATEMENT_FILE);
  safePath(file, uid);
  const text = await readFile(file, "utf8");
  const statement = readStatement(text);
  requireFact(statement && statement.files["rpe.js"] === await digest(copiedFile(data), uid));
  return { build: statement.build, hash: sha256(text) };
}

export async function runningProcess(get: Loaded, uid: number, command: string[]) {
  const pid = Number(get("MainPID"));
  const invocation = get("InvocationID");
  requireFact(Number.isSafeInteger(pid) && pid > 1 && /^[a-f0-9]{32}$/.test(invocation));
  const root = "/proc/" + pid;
  requireFact((await lstat(root)).uid === uid && await readlink(join(root, "exe")) === command[0]);
  requireFact(await readFile(join(root, "cmdline"), "utf8") === command.join("\0") + "\0");
  return { pid, invocation };
}

export async function sampleRuntime(ctl: Systemctl, service: RpeService, text: string, config: AppConfig,
  data: string, bun: string, uid: number, hold?: { id: string; until: number; recheck?: boolean }, processOf = runningProcess): Promise<Sample> {
  const get = await verifyRuntime(ctl, service, text, data, bun);
  const { build, hash } = await runtimeBuild(data, uid);
  const sample: Sample = { build, statement: hash, unit: sha256(JSON.stringify([service, text])), target: target(config), state: "unknown", maintenance: "none", pid: 0, invocation: "" };
  const state = get("ActiveState");
  if (get("Job") && get("Job") !== "0") return { ...sample, maintenance: "unknown", issue: "job" };
  if (get("Result") === "start-limit-hit") {
    const stopped = stoppedState(get);
    const generation = get("InactiveEnterTimestampMonotonic");
    if (!stopped || !/^\d+$/.test(generation)) return { ...sample, issue: "limit" };
    return { ...sample, state: stopped === "failed" ? "failed" : "stopped", generation, issue: "limit" };
  }
  if (state === "inactive" && get("SubState") === "dead" && get("MainPID") === "0") return { ...sample, state: "stopped",
    generation: get("InactiveEnterTimestampMonotonic") };
  if (state === "failed") return { ...sample, state: "failed" };
  if (state === "activating") return { ...sample, state: "starting", issue: "startup" };
  if (state !== "active" || get("SubState") !== "running") return sample;
  const proc = await processOf(get, uid, [bun, copiedFile(data), "serve", "--data", data]);
  Object.assign(sample, proc, { state: "running" });
  const id = hold?.id ?? newId();
  let answer: unknown;
  try {
    answer = await control(data, config.commandLine.waitMs, hold?.recheck ? "recheck" : hold ? "hold" : "ready", id, hold?.until);
  } catch (error) {
    sample.issue = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "control";
  }
  let pulse: Pulse;
  try {
    pulse = JSON.parse(await readFile(pulseFile(data), "utf8"));
  } catch {
    return { ...sample, issue: "pulse", state: "starting" };
  }
  if (!matches(sample, pulse)) return { ...sample, state: "starting", issue: "startup" };
  sample.pulse = pulse;
  if (answer !== undefined) {
    if (!isRecord(answer) || answer.id !== id || typeof answer.updating !== "boolean") return { ...sample, issue: "control" };
    const ready = answer as unknown as Health;
    if (!matches(sample, ready) || ready.boot !== pulse.boot) return { ...sample, issue: "control" };
    sample.ready = ready;
  }
  return sample;
}

// Keep the exact manager transition separate from application readiness.
// A successful no-op StartUnit and a later show of an active unit are not
// evidence of a launch. Never send RestartUnit, which targets by name alone.
async function progress(ctl: Systemctl, service: RpeService) {
  const properties = "Id,InvocationID,MainPID,ActiveState,SubState,Job,NRestarts,InactiveEnterTimestampMonotonic";
  const result = await ctl(["show", "--all", "--no-pager", "--property=" + properties, service.unit]);
  const get = (name: string) => field(result.out, name);
  requireFact(result.code === 0 && get("Id") === service.unit && /^\d+$/.test(get("NRestarts")));
  return { invocation: get("InvocationID"), pid: get("MainPID"), active: get("ActiveState"), sub: get("SubState"),
    job: get("Job"), restarts: Number(get("NRestarts")), generation: get("InactiveEnterTimestampMonotonic") };
}

export async function arm(ctl: Systemctl, service: RpeService, action: Dispatch["action"], sample: Sample): Promise<Guard> {
  const before = await progress(ctl, service);
  requireFact(["", "0"].includes(before.job) && Number.isSafeInteger(before.restarts));
  if (action === "start") {
    const stopped = sample.state === "stopped" && before.active === "inactive" && before.sub === "dead";
    const limited = sample.state === "failed" && sample.issue === "limit" && before.active === "failed" && before.sub === "failed";
    requireFact((stopped || limited) && before.pid === "0" &&
      /^\d+$/.test(before.generation) && before.generation === sample.generation);
  } else {
    requireFact(before.active === "active" && before.sub === "running" && before.pid === String(sample.pid) &&
      before.invocation === sample.invocation);
  }
  const handle = action === "interrupt" ? await pinProcess(sample.pid) : { close() {} };
  return { restarts: before.restarts, ...handle };
}

function unchangedCopy(service: RpeService, data: string, sample: Sample) {
  const unit = fragment(service.file);
  const statement = fragment(join(appCopyPlaces(data).current, STATEMENT_FILE));
  return unit && statement && sha256(JSON.stringify([service, unit.text])) === sample.unit && sha256(statement.text) === sample.statement;
}

export async function submit(ctl: Systemctl, service: RpeService, config: AppConfig, data: string, request: Dispatch) {
  const { id, sample, guard, action, until, valid } = request;
  if (!guard || Date.now() >= until || !unchangedCopy(service, data, sample)) return "refused" as const;
  const end = performance.now() + config.service.managerStopMs + config.commandLine.startMs;
  let anchor: string | undefined;
  if (action === "start") {
    if ((sample.state !== "stopped" && !(sample.state === "failed" && sample.issue === "limit")) || sample.pid !== 0 || !sample.generation || !valid() || Date.now() >= until) return "refused" as const;
    const result = await ctl(["--job-mode=fail", "--show-transaction", "--no-block", "start", service.unit]);
    if (result.code) return "unknown" as const;
    const anchors = (result.out + "\n" + result.err).split("\n").filter(line => line.startsWith("Enqueued anchor job "));
    const match = /^Enqueued anchor job ([1-9]\d*) (\S+)\/start\.$/.exec(anchors[0] ?? "");
    if (anchors.length !== 1 || !match || match[2] !== service.unit) return "unknown" as const;
    anchor = match[1];
  } else {
    const { pulse } = sample;
    if (!matches(sample, pulse) || sample.state !== "running") return "refused" as const;
    if (action === "restart") {
      const proof = exitId(data, id, until, pulse, sample);
      if (!valid() || Date.now() >= until) return "refused" as const;
      const result = await control(data, config.commandLine.waitMs, "exit", proof, until);
      if (!isRecord(result) || result.id !== proof || result.invocation !== pulse.invocation || result.boot !== pulse.boot) return "unknown" as const;
    } else {
      const latest = JSON.parse(readFileSync(pulseFile(data), "utf8")) as Pulse;
      if (sample.issue !== "timeout" || sample.ready || !matches(sample, latest) || latest.boot !== pulse.boot ||
          latest.sequence !== pulse.sequence || !valid() || Date.now() >= until || !guard.interrupt?.()) return "refused" as const;
    }
  }

  // A Start job must be seen attached to the new invocation during its
  // pre-start. For Restart=always require the original invocation's restart
  // delay and exactly one increment. A missed transition stays ambiguous.
  let delay = false;
  let launched: string | undefined;
  while (performance.now() < end) {
    const now = await progress(ctl, service);
    const running = now.active === "active" && now.sub === "running";
    const quiet = ["", "0"].includes(now.job);
    if (action === "start") {
      if (now.restarts !== 0 || (!quiet && now.job !== anchor)) break;
      if (!quiet && now.active === "activating" && now.sub === "start-pre") launched ??= now.invocation;
    } else if (!delay) {
      if (now.invocation !== sample.invocation || now.restarts !== guard.restarts || !quiet) break;
      delay = now.active === "activating" && now.sub === "auto-restart" && now.pid === "0";
    } else if (now.sub === "auto-restart") {
      if (!quiet || now.invocation !== sample.invocation || now.restarts !== guard.restarts || now.pid !== "0") break;
    } else if (now.sub === "auto-restart-queued") {
      if (now.invocation !== sample.invocation || now.restarts !== guard.restarts + 1 || now.pid !== "0") break;
    } else {
      if (now.restarts !== guard.restarts + 1 || now.invocation === sample.invocation ||
          (!running && now.active !== "activating")) break;
      launched ??= now.invocation;
    }
    if (launched && launched !== now.invocation) break;
    if (running && now.invocation !== sample.invocation) {
      const pid = Number(now.pid);
      if (quiet && launched === now.invocation && /^[a-f0-9]{32}$/.test(launched) && Number.isSafeInteger(pid) && pid > 1) {
        return { invocation: launched, pid };
      }
      break;
    }
    if (now.active === "failed" || now.active === "inactive") break;
    await Bun.sleep(Math.min(config.commandLine.askEveryMs, Math.max(1, end - performance.now())));
  }
  return "unknown" as const;
}
