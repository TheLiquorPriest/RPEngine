// API §§11–12.4. Parse the entire administration command before touching
// storage. The distribution can provide its monitor and signed-release services
// directly. Standalone invocations use the same local files and HTTP routes.
import { join, resolve } from "node:path";
import { apiClient, flags, segment, streams, Usage, writeDownload, type CliIo } from "./io";
import { changeKeys, checkInstallation, consent, databaseCheck, readOptional } from "./local";
import { command, down, hasSocket, serve, up, type Lifecycle } from "./lifecycle";
import { offlineBackup, offlineRestore } from "./archive";

type Service<Q> = (options: Q & { dataDir:string }) => Promise<unknown>;
export interface RpeCliDeps extends CliIo {
  databaseUrl?: string;
  workerDigests?: Record<string,string>;
  serve?: Service<Lifecycle>;
  up?: Service<Lifecycle>;
  down?: Service<Lifecycle>;
  status?: Service<{}>;
  check?: Service<{}>;
  backup?: Service<{out:string}>;
  restore?: Service<{file:string}>;
  update?: Service<{channel?:"alpha"|"beta"|"release"; check:boolean}>;
  connection?: Service<{action:"list"|"test"|"remove"; id?:string}>;
}
const help = [
  "Usage: rpe <command> [--data <folder>]",
  "  serve [--host <host>] [--port <n>] [--ui-dir <dir>] [--monitor]",
  "  up [--systemd] [--port <n>] | down [--systemd]",
  "  status [--json] | check [--json]",
  "  key [create | list | revoke <id>]",
  "  allow [<capability> [fingerprint] | --list | --recovery]",
  "  deny <capability> | switches",
  "  backup [--out <file>] | restore <file>",
  "  update [--channel alpha|beta|release] [--check]",
  "  connection [list | test <id> | remove <id>]",
  "  migrate (show automatic migration history)",
  "  version | help",
  "The data folder defaults to RPE_DATA or ~/.local/share/rpe.",
].join("\n");

function parse(argv: string[]) {
  const [cmd,...rest] = argv;
  const options: Record<string,[string[],string[]]> = {
    serve: [["port","host","ui-dir"],["monitor"]], up: [["port"],["systemd"]], down: [[],["systemd"]],
    status: [[],["json"]], check: [[],["json"]], key: [[],[]], allow: [[],["list","recovery"]],
    deny: [[],[]], switches: [[],[]], backup: [["out"],[]], restore: [[],[]],
    update: [["channel"],["check"]], connection: [[],[]], migrate: [[],[]],
  };
  if (!Object.hasOwn(options,cmd)) throw new Usage(help);
  const [strings,booleans] = options[cmd];
  const {args,value,has} = flags(rest,["data",...strings],booleans);
  const [action] = args;
  const channel = value.channel;
  if (value.port && (!/^\d+$/.test(value.port) || Number(value.port) > 65535)) throw new Usage(help);
  if (channel && channel !== "alpha" && channel !== "beta" && channel !== "release") throw new Usage(help);
  if (args.some(s => !s.trim())) throw new Usage(help);
  function validArguments() {
    switch (cmd) {
      case "key": return !args.length || args.length === 1 && ["create","list"].includes(action) ||
        args.length === 2 && action === "revoke";
      case "connection": return !args.length || args.length === 1 && action === "list" ||
        args.length === 2 && ["remove","test"].includes(action);
      case "allow":
        if (has("list") || has("recovery")) return !args.length && has("list") !== has("recovery");
        return args.length <= 2;
      case "deny": case "restore": return args.length === 1;
      default: return !args.length;
    }
  }
  if (!validArguments()) throw new Usage(help);
  return {cmd,args,has,value,channel:channel as "alpha"|"beta"|"release"|undefined};
}

async function run(argv:string[], deps:RpeCliDeps) {
  const { env, data, print } = streams(deps);
  if (argv.length === 1 && ["version","--version","help","--help"].includes(argv[0])) {
    print(argv[0].endsWith("version") ? "rpe " + (process.env.LRE_BUILD_ID ?? "dev") : help);
    return 0;
  }
  const {cmd,args,has,value,channel} = parse(argv);
  const dataDir = data(value.data);
  const [action,id] = args;
  const databaseUrl = deps.databaseUrl ?? env.RPH_DATABASE_URL ?? env.DATABASE_URL;
  const config: Lifecycle = {dataDir, databaseUrl, port:value.port ? Number(value.port) : undefined,
    host:value.host, uiDir:value["ui-dir"], monitor:has("monitor"),systemd:has("systemd")};
  async function http() {
    const runtime = !env.RPE_URL && await hasSocket(dataDir) ? await command(dataDir) : undefined;
    const url = env.RPE_URL || runtime?.url || "http://127.0.0.1:7891";
    const token = env.RPE_TOKEN || (!env.RPE_URL ? (await readOptional(join(dataDir,"owner-key.txt")))?.trim() : undefined);
    return apiClient(deps,url,token);
  }
  async function status() {
    if (!env.RPE_URL && await hasSocket(dataDir)) return command(dataDir);
    const client = await http();
    const health = await client.json("/status");
    if (env.RPE_TOKEN || !env.RPE_URL && await Bun.file(join(dataDir,"owner-key.txt")).exists())
      return { ...health,resources:await client.json("/runtime/resources") };
    return health;
  }
  async function dispatch(): Promise<unknown> {
    switch (cmd) {
      case "serve": return (deps.serve ?? serve)(config);
      case "up": return (deps.up ?? up)(config);
      case "down": return (deps.down ?? down)(config);
      case "status": return deps.status ? deps.status({dataDir}) : status();
      case "check": return deps.check ? deps.check({dataDir}) : checkInstallation(dataDir,databaseUrl,deps.workerDigests);
      case "key": return changeKeys(dataDir,action,id);
      case "allow": case "deny": case "switches": return consent(dataDir,cmd,has("recovery") ? "recovery" : action,id);
      case "migrate": return { message:"RPE automatically migrates to rpe_v5 on boot.",
        ...await databaseCheck(dataDir,databaseUrl,true) };
      case "backup": {
        const out = resolve(value.out ?? "rpe-" + Date.now() + ".rpe-backup");
        if (deps.backup) return deps.backup({dataDir,out});
        if (!env.RPE_URL && !await hasSocket(dataDir)) {
          if (databaseUrl) throw Error("Use the running server for a backup of an external database.");
          return offlineBackup({dataDir,out});
        }
        const response = await (await http()).request("/backups","POST",{});
        if (response.headers.get("content-type")?.includes("application/json")) {
          const { id,backupId } = await response.json();
          return writeDownload(await (await http()).request("/backups/" + segment(backupId ?? id)),out);
        }
        return writeDownload(response,out);
      }
      case "restore": {
        const file = resolve(action);
        if (deps.restore) return deps.restore({dataDir,file});
        if (env.RPE_URL || await hasSocket(dataDir)) {
          const client = await http();
          const saved = await client.json("/backups","POST",Bun.file(file));
          return client.json("/backups/" + segment(saved.backupId ?? saved.id) + "/restore","POST",{});
        }
        if (databaseUrl) throw Error("Use the running server to restore an external database.");
        return offlineRestore({dataDir,file});
      }
      case "update": {
        const check = has("check");
        if (deps.update) return deps.update({dataDir,channel,check});
        const client = await http();
        return check ? client.json("/runtime/update" + (channel ? "?channel=" + channel : "")) :
          client.json("/runtime/update","POST",{channel});
      }
      case "connection": {
        if (deps.connection) return deps.connection({dataDir, action:(action ?? "list") as "list"|"remove"|"test",id});
        const client = await http();
        const route = "/connections" + (id ? "/" + segment(id) : "");
        return action === "test" ? client.json(route + "/test-format","POST",{}) :
          client.json(route,action === "remove" ? "DELETE" : "GET");
      }
      default: throw new Usage(help);
    }
  }
  const result = await dispatch();
  if (result !== undefined) print(result,has("json"));
  if (result && typeof result === "object" &&
    (("ok" in result && result.ok === false) || ("ready" in result && result.ready === false))) return 1;
  return 0;
}

export async function runRpeCli(argv: string[], deps: RpeCliDeps = {}): Promise<number> {
  try { return await run(argv,deps); }
  catch (e) {
    const { print,fail } = streams(deps);
    if (argv.includes("--json") && !(e instanceof Usage)) print({ok:false,error:(e as Error).message},true);
    else fail(e);
    return e instanceof Usage ? 2 : 1;
  }
}
// The bundled server owns its main guard. This one is for the source monitor.
if (Bun.isMainThread && import.meta.main && import.meta.path.endsWith("rpe-cli.ts"))
  process.exitCode = await runRpeCli(process.argv.slice(2));
