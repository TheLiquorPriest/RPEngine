// PM §3, CORE §§1.3, 9 and 10. Each Bun file may itself start a browser,
// a complete server and several actor isolates. Keep the timing probes
// alongside source checks instead of racing browser and server startup.
const deadlines = new Set([
  "test/blueprints/sdk-cascade.test.ts", // inline QuickJS guard
  "test/pipeline/creative-rehearsal-2.test.ts", // first chapter release and HTTP fork
  "test/supervisor/supervisor.test.ts", // inline QuickJS guard and worker-bundle timing
  "test/api/connections-mcp-acp.test.ts", // real ACP subprocess SIGKILL timing
]);
const heavyServer = new Set([
  "test/api/v5-api.test.ts",
  "test/pipeline/creative-rehearsal-1.test.ts",
  "test/api/blueprints-upgrade-api.test.ts",
  "test/api/e2e-v5.test.ts",
]);
const sourceCheck = (file: string) => /^test\/(guidance\/|macros\/|standalone-boundaries\.)/.test(file);
const browser = (file: string) => file.startsWith("test/studio/") || file === "test/api/hud-cli.test.ts";

// Preserve longest-first order within each class. A worker with no eligible
// file waits for a slot to free up. The whole queue gets exactly one pass.
export async function schedule(files: string[], workers: number, run: (file: string) => Promise<void>) {
  const active = new Map<string, Promise<void>>();
  try {
    while (files.length || active.size) {
      while (files.length && active.size < workers) {
        const measuring = [...active.keys()].some(file => deadlines.has(file));
        const busyHeavy = [...active.keys()].some(file => !sourceCheck(file));
        const chrome = [...active.keys()].some(browser);
        const servers = [...active.keys()].filter(file => heavyServer.has(file)).length;
        let i = !measuring && !busyHeavy ? files.findIndex(file => deadlines.has(file)) : -1;
        if (i < 0) i = files.findIndex(file => measuring
          ? sourceCheck(file)
          : (!deadlines.has(file) && (!chrome || !browser(file)) && (servers < 2 || !heavyServer.has(file))));
        if (i < 0) break;
        const [file] = files.splice(i, 1);
        active.set(file, run(file).finally(() => active.delete(file)));
      }
      if (active.size) await Promise.race(active.values());
    }
  } finally {
    // Keep the database and scratch directory alive until every child exits.
    await Promise.allSettled(active.values());
  }
}
