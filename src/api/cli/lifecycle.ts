// CORE §§1.3, 13 and API §12.4. A private command socket belongs to the
// process holding the PG lease. The monitor never opens that database.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RpeV5Options } from "../server";
import { TrackedTimerRegistry } from "../../supervisor";
import { checkInstallation, privateWrite, startServer } from "./local";

export interface Lifecycle extends RpeV5Options {
  monitor: boolean;
  systemd: boolean;
}
const entry = import.meta.url.endsWith(".ts") ? join(import.meta.dir, "rpe-cli.ts") : process.argv[1];
const socket = (dir: string, monitor: boolean) => join(dir, monitor ? "monitor.sock" : "command.sock");
export async function hasSocket(dir: string, monitor = false) {
  const file = await lstat(socket(dir,monitor)).catch(e => { if (e.code !== "ENOENT") throw e; });
  return !!file?.isSocket();
}
export async function command(dir: string, monitor = false, stop = false) {
  const response = await fetch("http://localhost/" + (stop ? "stop" : "status"), {
    unix: socket(dir,monitor), method: stop ? "POST" : "GET", redirect: "error",
  });
  if (!response.ok) throw Error("The local controller did not accept the command.");
  return response.json();
}
function argv(q: Lifecycle, monitor = false) {
  return [entry, "serve", "--data", q.dataDir, ...monitor ? ["--monitor"] : [],
    ...q.port == null ? [] : ["--port",String(q.port)], ...q.host ? ["--host",q.host] : [],
    ...q.uiDir ? ["--ui-dir",q.uiDir] : []];
}
function failure(e: unknown) {
  console.error(e instanceof Error ? e.message : "Could not stop RPE.");
  process.exitCode = 1;
}

async function control(q: Lifecycle, status: () => Promise<unknown>, stop: () => Promise<void>) {
  const unix = socket(q.dataDir,q.monitor);
  let ending: Promise<void> | undefined;
  const close = () => ending ??= stop().finally(() => {
    process.off("SIGTERM",shutdown);
    process.off("SIGINT",shutdown);
    void listener.stop(false).catch(failure);
  });
  const shutdown = () => { void close().catch(failure); };
  const listener = Bun.serve({
    unix,
    async fetch(req, server) {
      server.timeout(req,0);
      const path = new URL(req.url).pathname;
      if (path === "/status" && req.method === "GET") return Response.json(await status());
      if (path !== "/stop" || req.method !== "POST") return new Response(null,{status:404});
      await close();
      return Response.json({ stopped: true });
    },
  });
  try { await chmod(unix,0o600); }
  catch (e) { await listener.stop(true); throw e; }
  process.once("SIGTERM",shutdown);
  process.once("SIGINT",shutdown);
}

async function monitor(q: Lifecycle) {
  const timers = new TrackedTimerRegistry();
  let stopping = false;
  let child: ReturnType<typeof spawn> | undefined;
  let exit: Promise<void> | undefined;
  let failures = 0;
  function start() {
    const began = Date.now();
    const processHandle = child = spawn(process.execPath,argv(q), { stdio: "inherit" });
    exit = new Promise<void>(done => {
      processHandle.once("error",failure);
      processHandle.once("close",() => {
        child = undefined;
        done();
        if (stopping) return;
        failures = Date.now() - began > 60000 ? 0 : failures + 1;
        timers.scheduleTimeout(start, Math.min(30000, 500 * 2 ** failures));
      });
    });
  }
  const managed = process.env.RPE_MANAGED_UNIT === "1";
  await control(q, async () => ({ monitor: true, failures, ...await command(q.dataDir) }), async () => {
    stopping = true;
    timers.clearAll();
    child?.kill("SIGTERM");
    await exit;
  });
  if (!managed) start();
  return { monitor: true, systemd: managed };
}

export async function serve(q: Lifecycle) {
  await mkdir(q.dataDir,{recursive:true,mode:0o700});
  if (await hasSocket(q.dataDir,q.monitor)) throw Error("A controller already owns this data folder.");
  if (q.monitor) return monitor(q);
  const server = await startServer(q);
  try {
    await control(q, async () => {
      const res = await fetch(server.url + "/api/v1/status");
      return { ...await res.json(), url: server.url, resources: server.supervisor.resources() };
    }, server.close);
    return { url:server.url };
  } catch (e) { await server.close(); throw e; }
}

async function systemctl(...args: string[]) {
  const child = Bun.spawn(["systemctl","--user",...args], { stdout:"ignore", stderr:"pipe" });
  const [code,error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (code) throw Error(error || "The service manager rejected the command.");
}
async function units(q: Lifecycle, up: boolean) {
  const id = createHash("sha256").update(q.dataDir).digest("hex").slice(0,16);
  const main = "rpe-" + id + ".service", monitor = "rpe-monitor-" + id + ".service";
  if (!up) {
    await systemctl("disable","--now",monitor,main);
    return;
  }
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(),".config"),"systemd/user");
  await mkdir(dir,{recursive:true});
  for (const name of [main,monitor]) {
    const exec = [process.execPath,...argv(q,name === monitor)].map(s =>
      JSON.stringify(s).replaceAll("%","%%").replaceAll("$","$$$$")).join(" ");
    const link = name === monitor ? "Requires=" + main + "\nAfter=" + main + "\n" : "";
    await privateWrite(join(dir,name),"[Unit]\nDescription=RPE " + id + "\n" + link +
      "[Service]\nEnvironment=RPE_MANAGED_UNIT=1\nExecStart=" + exec +
      "\nRestart=on-failure\nTimeoutStopSec=infinity\n[Install]\nWantedBy=default.target\n");
  }
  await systemctl("daemon-reload");
  await systemctl("enable","--now",main,monitor);
}

export async function up(q: Lifecycle) {
  if (await hasSocket(q.dataDir,true) || await hasSocket(q.dataDir)) throw Error("RPE is already running.");
  const check = await checkInstallation(q.dataDir,q.databaseUrl);
  if (!check.ok) throw Error("Readiness check failed. Run rpe check for details.");
  if (q.systemd) await units(q,true);
  else {
    const child = spawn(process.execPath,argv(q,true), { detached:true, stdio:"ignore" });
    await new Promise<void>((resolve,reject) => { child.once("error",reject); child.once("spawn",resolve); });
    child.unref();
  }
  using timers = new TrackedTimerRegistry();
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const status = await command(q.dataDir,true).catch(() => undefined);
    if (status?.ready) return status;
    await new Promise<void>(done => timers.scheduleTimeout(done,200));
  }
  throw Error("Startup has not completed. Check rpe status for readiness.");
}
export async function down(q: Lifecycle) {
  if (q.systemd) { await units(q,false); return { stopped: true }; }
  return command(q.dataDir,await hasSocket(q.dataDir,true),true);
}
