// API §§11–12.4. Parse the entire administration command before touching
// storage. The distribution can provide its monitor and signed-release services
// directly. Standalone invocations use the same local files and HTTP routes.
import { join, resolve } from "node:path";
import { apiClient, flags, segment, streams, Usage, writeDownload, type CliIo } from "./io";
import { changeKeys, checkInstallation, consent, databaseCheck, readOptional } from "./local";
import { command, down, hasSocket, serve, up, type Lifecycle } from "./lifecycle";
import { compile, type Static } from "@earendil-works/pi-schema";
import { backupId, channelSchema } from "../../kernel/update";
import { offlineBackup, offlineRestore } from "./archive";

type Service<Q> = (options: Q & { dataDir:string }) => Promise<unknown>;
export interface RpeCliDeps extends CliIo {
  onError?: (error:unknown) => void | Promise<void>;
  databaseUrl?: string;
  workerDigests?: Record<string,string>;
  serve?: Service<Lifecycle>;
  up?: Service<Lifecycle>;
  down?: Service<Lifecycle>;
  status?: Service<{}>;
  check?: Service<{into?:string;within?:number}>;
  backup?: Service<{out:string}>;
  restore?: Service<{file:string}>;
  update?: Service<{channel?:Static<typeof channelSchema>; check:boolean;rollback?:boolean;restoreBackupId?:string}>;
  connection?: Service<{action:"list"|"test"|"remove"; id?:string}>;
}
const help = [
  "Usage: rpe <command> [--data <folder>]",
  "  serve [--host <host>] [--port <n>] [--ui-dir <dir>] [--monitor [--recovery-port <n>]]",
  "  up [--systemd] [--port <n>] | down [--systemd]",
  "  status [--json] | check [--json] [--into <dir>] [--within <sec>]",
  "  key [create | list | revoke <id>]",
  "  allow [restart-command | <capability> [fingerprint] | --list | --recovery]",
  "  deny <capability> | switches",
  "  backup [--out <file>] | restore <file>",
  "  update [--channel alpha|beta|rc|stable] [--check] | update --rollback [--backup <id>]",
  "  connection [list | test <id> | remove <id>]",
  "  migrate (show automatic migration history)",
  "  version | help",
  "The data folder defaults to RPE_DATA or ~/.local/share/rpe.",
].join("\n");

function parse(argv: string[]) {
  const [cmd,...rest] = argv;
  const options: Record<string,[string[],string[]]> = {
    serve: [["port","host","ui-dir","recovery-port"],["monitor"]], up: [["port"],["systemd"]], down: [[],["systemd"]],
    status: [[],["json"]], check: [["into","within"],["json"]], key: [[],[]], allow: [[],["list","recovery"]],
    deny: [[],[]], switches: [[],[]], backup: [["out"],[]], restore: [[],[]],
    update: [["channel","backup"],["check","rollback"]], connection: [[],[]], migrate: [[],[]],
  };
  if (!Object.hasOwn(options,cmd)) throw new Usage(help);
  const [strings,booleans] = options[cmd];
  const {args,value,has} = flags(rest,["data",...strings],booleans);
  const [action] = args;
  const channel = value.channel;
  if ((cmd==="allow" || cmd==="deny") && action &&
    !["code-mode","mcp-command","acp-local-app","web-search","recovery","restart-command"].includes(action)) throw new Usage(help);
  if (value.port && (!/^\d+$/.test(value.port) || Number(value.port) > 65535)) throw new Usage(help);
  if (value.within && (!/^[1-9]\d*$/.test(value.within) || !Number.isSafeInteger(Number(value.within)*1000))) throw new Usage(help);
  if (channel && !compile(channelSchema).check(channel)) throw new Usage(help);
  const recovery=value["recovery-port"];
  if (recovery && (!has("monitor") || !/^\d+$/.test(recovery) || +recovery>65535)) throw new Usage(help);
  if (has("rollback") && (has("check") || channel) ||
    value.backup && (!has("rollback") || !compile(backupId).check(value.backup))) throw new Usage(help);
  if (args.some(s => !s.trim())) throw new Usage(help);
  function validArguments() {
    switch (cmd) {
      case "key": return !args.length || args.length === 1 && ["create","list"].includes(action) ||
        args.length === 2 && action === "revoke";
      case "connection": return !args.length || args.length === 1 && action === "list" ||
        args.length === 2 && ["remove","test"].includes(action);
      case "allow":
        if (has("list") || has("recovery")) return !args.length && has("list") !== has("recovery");
        return args.length <= (action==="restart-command" ? 1 : 2);
      case "deny": case "restore": return args.length === 1;
      default: return !args.length;
    }
  }
  if (!validArguments()) throw new Usage(help);
  return {cmd,args,has,value,channel:channel as Static<typeof channelSchema>|undefined};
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
  const databaseUrl = deps.databaseUrl ?? env.RPE_DATABASE_URL ?? env.RPH_DATABASE_URL ?? env.DATABASE_URL;
  const config: Lifecycle = {dataDir, databaseUrl, port:value.port ? Number(value.port) : undefined,
    recoveryPort:value["recovery-port"] ? Number(value["recovery-port"]) : undefined, host:value.host, uiDir:value["ui-dir"], monitor:has("monitor"),systemd:has("systemd")};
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
      case "check": {
        const options = {into:value.into,within:value.within ? Number(value.within) : undefined};
        return deps.check ? deps.check({dataDir,...options}) : checkInstallation(dataDir,databaseUrl,deps.workerDigests,options);
      }
      case "key": return changeKeys(dataDir,action,id);
      case "allow": case "deny": case "switches": return consent(dataDir,cmd,has("recovery") ? "recovery" : action,id);
      case "migrate": return { message:"RPE automatically migrates to rpe_v5 on boot.",
        ...await databaseCheck(dataDir,databaseUrl,true) };
      case "backup": {
        const out = resolve(value.out ?? "rpe-" + Date.now() + ".rpe-backup");
        if (deps.backup) return deps.backup({dataDir,out});
        if (!env.RPE_URL && !await hasSocket(dataDir)) {
          return offlineBackup({dataDir,out,databaseUrl});
        }
        const client=await http();
        const {id}=await client.json("/backups","POST",{});
        return writeDownload(await client.request("/backups/"+segment(id)+"/download"),out);
      }
      case "restore": {
        const file = resolve(action);
        if (deps.restore) return deps.restore({dataDir,file});
        if (env.RPE_URL || await hasSocket(dataDir)) {
          const client = await http();
          return client.json("/backups/restore","POST",Bun.file(file));
        }
        return offlineRestore({dataDir,file,databaseUrl});
      }
      case "update": {
        if (has("rollback")) {
          const restoreBackupId=value.backup;
          if (deps.update && !env.RPE_URL) return deps.update({dataDir,check:false,rollback:true,restoreBackupId});
          return (await http()).json("/runtime/update/rollback","POST",{restoreBackupId});
        }
        const check = has("check");
        if (deps.update && !env.RPE_URL) return deps.update({dataDir,channel,check});
        const client = await http();
        return check ? client.json("/runtime/update","POST",{channel,action:"check"}) :
          client.json("/runtime/update","POST",{channel,action:"apply"});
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
    if (!(e instanceof Usage)) await deps.onError?.(e);
    const { print,fail } = streams(deps);
    if (argv.includes("--json") && !(e instanceof Usage)) print({ok:false,error:(e as Error).message},true);
    else fail(e);
    return e instanceof Usage ? 2 : 1;
  }
}
// The bundled server owns its main guard. This one is for the source monitor.
if (Bun.isMainThread && import.meta.main && import.meta.path.endsWith("rpe-cli.ts"))
  process.exitCode = await runRpeCli(process.argv.slice(2));
