// `rpe check`: whether this build starts cleanly on PostgreSQL (plan §4.6, 4.1.1.3 W2).

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preflightLegacySqlite } from "../../migrate/postgres";
import { isRecord } from "../../shared/json";
import type { CliIO, CliOptions } from "../cli";
import type { AppConfig, DataPaths } from "../config";
import { CHECK_ENV, FILES_FOLDER, SHIPPED_FOLDER } from "../config";
import { migrate, Migrations } from "../migrations";
import { openRpePostgres } from "../postgres";
import { APP_MIGRATIONS } from "../schema";
import { guardSwitches } from "../switches";
import { STATUS_PATH } from "../app";
import { portFree } from "./ports";

export { CHECK_ENV };

/** A free port on loopback. */
function freeLoopbackPort(): number {
  for (;;) {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
    const port = probe.port;
    void probe.stop(true);
    if (port !== undefined && portFree("127.0.0.1", port)) return port;
  }
}

/** The environment a scratch RPE is started with: listens where told, reaches no Lumiverse, and knows it is a check. */
function scratchEnv(env: CliIO["env"], port: number, user: string): Record<string, string> {
  const own = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !e[0].startsWith("RPE_")));
  return { ...own, RPE_PORT: String(port), RPE_LUMIVERSE_URL: "", RPE_LUMIVERSE_USER: user, [CHECK_ENV]: "1" };
}

async function startsForReal(work: string, paths: DataPaths, config: AppConfig, appFile: string, version: string, withinMs: number, io: CliIO): Promise<string> {
  const user = config.lumiverse.user;
  if (user === null) throw new Error("RPE's config names no Lumiverse user, so there is nothing to start on.");
  const scratch = join(work, "data");
  await mkdir(scratch, { recursive: true });
  const port = freeLoopbackPort();
  await writeFile(join(scratch, "config.json"), JSON.stringify({ v: 1, port, lumiverse: { url: null, user, database: null, connections: [], models: config.lumiverse.models } }));
  const child = Bun.spawn([process.execPath, appFile, "serve", "--data", scratch], { env: scratchEnv(io.env, port, user), stdout: "ignore", stderr: "pipe", stdin: "ignore" });
  const said = new Response(child.stderr).text();
  const exited = child.exited.then((code) => ({ code }));
  const began = performance.now();
  try {
    for (;;) {
      const gone = await Promise.race([exited, Bun.sleep(50).then(() => null)]);
      if (gone !== null) {
        const lines = (await said).trim().split("\n").filter((line) => line.trim() !== "");
        throw new Error(`the build does not start: serving on a scratch data folder it exited with ${gone.code}${lines.length === 0 ? "" : `: ${lines.at(-1)}`}`);
      }
      const answered = await fetch(`http://127.0.0.1:${port}${STATUS_PATH}`, { signal: AbortSignal.timeout(1000) }).then((res) => res.json(), () => null);
      if (isRecord(answered) && answered.name === "rpe") {
        if (answered.version !== version) throw new Error(`the build answered its status as build ${String(answered.version)}, not as ${version}`);
        if (!existsSync(join(scratch, FILES_FOLDER, SHIPPED_FOLDER))) throw new Error("the build answered, but laid none of its shipped files");
        return `RPE ${version} starts on a scratch copy of ${paths.root}: its areas mounted, its PostgreSQL database took this build's tables, its shipped files laid, and its status answered with its build (the scratch copy is gone again).`;
      }
      if (performance.now() - began > withinMs) throw new Error(`the build did not answer its status within ${Math.round(withinMs / 1000)} s`);
    }
  } finally {
    child.kill("SIGTERM");
    const stopped = await Promise.race([exited, Bun.sleep(5000).then(() => null)]);
    if (stopped === null) child.kill("SIGKILL");
    await exited;
  }
}

export async function checkCommand(paths: DataPaths, config: AppConfig, into: string | undefined, within: number | undefined, io: CliIO, options: CliOptions): Promise<number> {
  preflightLegacySqlite(paths);
  const work = await mkdtemp(join(into ?? tmpdir(), "rpe-check-"));
  try {
    if (options.appFile !== undefined) {
      io.out(await startsForReal(work, paths, config, options.appFile, options.version, within === undefined ? config.commandLine.startMs : within * 1000, io));
      return 0;
    }
    const migrations = new Migrations();
    migrations.add("app", APP_MIGRATIONS);
    for (const area of options.areas ?? []) for (const tables of area.tables ?? []) migrations.add(tables.area, tables.migrations);
    const pg = await openRpePostgres({ dataDir: work });
    try {
      const done = await migrate(pg.db, migrations, { user: config.lumiverse.user, version: options.version, backups: null, now: io.now });
      await guardSwitches(pg.db);
      io.out(`RPE ${options.version} starts on the data folder ${paths.root}: its config reads, and its PostgreSQL database takes this build's tables (${done.applied.length} migration(s), applied to a scratch cluster that is gone again).`);
    } finally {
      await pg.close();
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return 0;
}
