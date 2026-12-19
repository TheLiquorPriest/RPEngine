// API §12.4. Foreground service, local bootstrap and deterministic build identity.
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ownerKey } from "../auth";
import { createRpeV5Server } from "./index";
export { apiActor, apiTerminal } from "./operations";

async function run() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "version" || cmd === "--version") {
    console.log(`rpe ${process.env.LRE_BUILD_ID ?? "dev"}`);
    return;
  }
  const usage = "rpe serve [--data <dir>] [--port <n>] [--host <h>] [--ui-dir <dir>] | key [--data <dir>] | version";
  if (cmd === "help" || cmd === "--help") return console.log(usage);
  let values;
  try {
    const string = { type: "string" } as const;
    values = parseArgs({ args, options: { data: string, host: string, port: string, "ui-dir": string } }).values;
    if (cmd !== "serve" && cmd !== "key" || cmd === "key" && Object.keys(values).some(k => k !== "data") ||
      values.port !== undefined && (!/^\d+$/.test(values.port) || Number(values.port) > 65535)) throw new Error(usage);
  } catch {
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  const dataDir = resolve(values.data ?? process.env.RPE_DATA ?? resolve(homedir(), ".local/share/rpe"));
  if (cmd === "key") return console.log(await ownerKey(dataDir));
  const server = await createRpeV5Server({ dataDir, host: values.host, uiDir: values["ui-dir"],
    port: values.port === undefined ? undefined : Number(values.port) });
  console.log("Listening at " + server.url);
  const stop = () => { void server.close().catch(fail); };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
function fail(error: unknown) {
  console.error(error instanceof Error ? error.message : "The service could not start or close.");
  process.exitCode = 1;
}
// Bundle each plane with the same operation registry as its exports. Bun workers do not expose self.name.
export async function startActor() { await import("../../supervisor/pools/actor-worker-entry"); }
export async function startTerminal() { await import("../../supervisor/pools/terminal-worker-entry"); }
if (Bun.isMainThread && import.meta.main) await run().catch(fail);
