// §4.6, 5.resiliency. Inspect the local user manager and its actual process.
// No target, executable, switch, build or service name comes from a request.
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { appCopyPlaces, copiedFile } from "../app-copy";
import { readStatement, sha256, STATEMENT_FILE } from "../build-statement";
import type { AppConfig } from "../config";
import { memoryHighOf, type RpeService, type Systemctl, unitWord } from "../up";
import { memoryRefusal } from "../service-memory";
import { isRecord } from "../../shared/json";
import { matches, type Sample } from "./health";
import { control, newId, pulseFile, target, type Health, type Pulse } from "./runtime";
import { operationRoot } from "./operation";
import { field, requireFact, safePath, verifyRuntime, type Loaded } from "./unit";

export const managerPath = "/usr/bin/systemctl";

export function localManager(uid: number, wait: number): Systemctl {
  requireFact(process.platform === "linux" && uid > 0 && uid === process.getuid?.());
  safePath(managerPath, 0);
  return async args => {
    const proc = Bun.spawn([managerPath, "--user", ...args], {
      env: { XDG_RUNTIME_DIR: "/run/user/" + uid, LANG: "C", SYSTEMD_COLORS: "0", SYSTEMD_PAGER: "" },
      timeout: wait, killSignal: "SIGKILL", stdout: "pipe", stderr: "ignore",
    });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { out, code, err: "" };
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
  data: string, bun: string, uid: number, hold?: { id: string; until: number }, processOf = runningProcess): Promise<Sample> {
  const get = await verifyRuntime(ctl, service, text, data, bun);
  const { build, hash } = await runtimeBuild(data, uid);
  const sample: Sample = { build, statement: hash, unit: sha256(JSON.stringify([service, text])), target: target(config), state: "unknown", maintenance: "none", pid: 0, invocation: "" };
  const state = get("ActiveState");
  if (get("Job") && get("Job") !== "0") return { ...sample, maintenance: "unknown", issue: "job" };
  if (get("Result") === "start-limit-hit") return { ...sample, state: "failed", issue: "limit" };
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
    answer = await control(data, config.commandLine.waitMs, hold ? "hold" : "ready", id, hold?.until);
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

// systemctl waits for its own job by default. Never infer completion from a
// later boot if the client was killed, a job conflicted or the result was lost.
export async function submit(ctl: Systemctl, service: RpeService, command: "start" | "restart") {
  const reply = await ctl(["--job-mode=fail", command, service.unit]);
  if (reply.code !== 0) return "unknown" as const;
  const result = await ctl(["show", "--all", "--no-pager", "--property=Id,InvocationID,ActiveState,SubState,Job,NRestarts", service.unit]);
  if (result.code !== 0) return "unknown" as const;
  const get = (name: string) => field(result.out, name);
  const invocation = get("InvocationID");
  if (get("Id") !== service.unit || get("ActiveState") !== "active" || get("SubState") !== "running" ||
      get("NRestarts") !== "0" || !["", "0"].includes(get("Job")) || !/^[a-f0-9]{32}$/.test(invocation)) return "unknown" as const;
  return { invocation };
}
