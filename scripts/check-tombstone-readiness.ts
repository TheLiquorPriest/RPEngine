// CORE-LOGIC-SPEC §1.4. Prove that removing the entire quarantine leaves a
// compilable v5 tree and a working build. No checkout files are moved or deleted.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const ZONES = ["supervisor", "kernel", "macros", "minds", "pipeline", "wiki", "blueprints", "ingestion", "studio", "api"];

function run(cwd: string, ...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(cmd.join(" ") + " exited with " + result.exitCode);
}

function verify() {
  run(ROOT, process.execPath, "scripts/check-legacy-freeze.ts", "--check-config");
  const build = readFileSync(join(ROOT, "scripts/build.ts"), "utf8");
  if (!new Bun.Transpiler({ loader: "ts" }).scan(build).exports.includes("LEGACY_POISON_PLUGIN")) {
    throw new Error("scripts/build.ts must export LEGACY_POISON_PLUGIN");
  }

  const tree = mkdtempSync(join(tmpdir(), "rpe-tombstone-"));
  try {
    symlinkSync(join(ROOT, "node_modules"), join(tree, "node_modules"), "dir");
    const copy = (path: string) => cpSync(join(ROOT, path), join(tree, path), { recursive: true });
    for (const path of ["package.json", "tsconfig.json", "scripts", "guidance", "docs",
      "test/preload.ts", "test/guidance/texts.test.ts", "test/guidance/rpe-v5-tools.ts",
      "test/removal/imports.ts", "test/standalone-boundaries.test.ts"]) copy(path);
    for (const path of [...ZONES.flatMap(z => ["src/" + z, "test/" + z]), "test/helpers/pg-v5.ts"]) {
      if (existsSync(join(ROOT, path))) copy(path);
    }
    run(tree, join(tree, "node_modules/.bin/tsc"), "--noEmit", "-p", ".");
    // The build also probes every poisoned prefix through Bun's real onResolve
    // hook, even during the initial wave with no application entry.
    const app = existsSync(join(ROOT, "src/api/server/main.ts"));
    run(tree, process.execPath, "scripts/build.ts", ...(app ? ["--require-app"] : []));
    console.log("check-tombstone-readiness OK (tsconfig, poison plugin, tsc, " + (app ? "application" : "assets") + ")");
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    verify();
  } catch (error) {
    console.error("check-tombstone-readiness FAILED:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
