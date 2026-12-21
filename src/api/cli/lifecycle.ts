// CORE §§1.3, 13 and API §12.4. A private command socket belongs to the
// process holding the PG lease. The monitor never opens that database.
import { spawn } from "node:child_process";
import { systemdUnits } from "../../kernel/update";
import { localRequest, socketDirectory } from "../server/socket";
import { lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RpeV5Options } from "../server";
import { TrackedTimerRegistry } from "../../supervisor";
import { privateWrite } from "./local";

export interface Lifecycle extends RpeV5Options {
  monitor: boolean;
  recoveryPort?:number;
  systemd: boolean;
}
const entry = import.meta.url.endsWith(".ts") ? join(import.meta.dir,"../server/main.ts") : process.argv[1];
const socket = (dir: string, monitor: boolean) => join(socketDirectory(dir), monitor ? "monitor.sock" : "command.sock");
export async function hasSocket(dir: string, monitor = false) {
  const file = await lstat(socket(dir,monitor)).catch(e => { if (e.code !== "ENOENT") throw e; });
  return !!file?.isSocket();
}
export async function command(dir: string, monitor = false, stop = false) {
  if (!monitor) {
    const reply=await localRequest(dir);
    if (stop) {
      if (!Number.isSafeInteger(reply.pid) || reply.pid<2) throw Error("No local service to stop.");
      process.kill(reply.pid,"SIGTERM");
      return {stopped:true};
    }
    return reply;
  }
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
export async function serve(q:Lifecycle) {
  const {serveInstallation}=await import("../server/main");
  return serveInstallation(q);
}

async function systemctl(...args: string[]) {
  const child = Bun.spawn(["systemctl","--user",...args], { stdout:"ignore", stderr:"pipe" });
  const [code,error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (code) throw Error(error || "The service manager rejected the command.");
}
async function units(q: Lifecycle, up: boolean) {
  const specs=systemdUnits(q);
  const main=specs.service.name,monitor=specs.monitor.name;
  if (!up) {
    await systemctl("disable","--now",monitor,main);
    return;
  }
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(),".config"),"systemd/user");
  await mkdir(dir,{recursive:true});
  for (const {name,content} of Object.values(specs)) await privateWrite(join(dir,name),content);
  await systemctl("daemon-reload");
  await systemctl("enable","--now",main,monitor);
}

export async function up(q: Lifecycle) {
  if (await hasSocket(q.dataDir,true) || await hasSocket(q.dataDir)) throw Error("RPE is already running.");
  // The recovery listener must bind even when the installation check fails.
  // The managed unit or standalone child performs the actual prestart.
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
