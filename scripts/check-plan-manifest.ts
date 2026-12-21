#!/usr/bin/env bun
// Overhaul §10, CORE §1.1 and API §1.2. Inspect all active source, including
// files outside the current bundle. release.sh supplies the checkout as argv[2].
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(process.argv[2] ?? process.cwd());
const hasFreeze = existsSync(join(ROOT, "scripts/legacy-freeze-manifest.json"));
const zones = ["api", "blueprints", "guidance", "ingestion", "kernel", "macros", "minds", "pipeline", "studio", "supervisor", "wiki"];
const TOMBSTONED_LEGACY_PATHS = [
  "src/turn", "src/cast", "src/iface", "src/packs", "src/migrate", "src/adapter", "src/ext",
  "src/frontend", "src/ui", "src/store", "src/engine", "src/places", "src/quests", "src/lore",
  "src/secrecy", "src/story", "src/worlds", "src/build", "src/play", "src/company", "src/agents",
  "src/assistant", "src/tree", "src/search", "src/worker", "src/app", "src/cli", "src/shared",
  "src/spindle-augment.ts",
] as const;

const failures: string[] = [];
let checked = 0;
if (!hasFreeze) {
  for (const path of TOMBSTONED_LEGACY_PATHS) {
    if (lstatSync(join(ROOT, path), { throwIfNoEntry: false })) failures.push("Tombstoned path present: " + path);
  }
  if (lstatSync(join(ROOT, "src"), { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(join(ROOT, "src")).sort()) {
      if (!zones.includes(name) && !TOMBSTONED_LEGACY_PATHS.some(path => path === "src/" + name)) {
        failures.push("Unexpected entry in src/: " + name);
      }
    }
  }
}

function inspect(file: string, name: string) {
  const text = readFileSync(join(ROOT, file), "utf8");
  const lines = text.split(/\r\n?|\n/).length - Number(/[\r\n]$/.test(text));
  if (lines > 800) failures.push(`${file} has ${lines} lines (maximum 800)`);
  if (/-compat|-shim|^legacy-bridge/i.test(name)) failures.push(`${file}: banned compatibility filename`);
  function reject(pattern: RegExp, why: string) {
    for (const match of text.matchAll(pattern)) {
      const line = text.slice(0, match.index).split("\n").length;
      failures.push(`${file}:${line}: ${why}`);
    }
  }
  reject(/\bRPH_START\b/g, "env.RPH_START is forbidden");
  reject(/\bpendingApprovals\b["']?\s*:\s*\[\s*\]/g, "hardcoded empty pendingApprovals");
  reject(/\bpendingQuestions\b["']?\s*:\s*\[\s*\]/g, "hardcoded empty pendingQuestions");
  if (file.startsWith("src/studio/")) {
    reject(/["'`]\/chord(?=["'`/?#])/g, "use /api/v1/rph/chord-ws or /api/v1/rph/chord in browsers");
  }
  checked++;
  return text.trim().length > 0 && !name.endsWith(".d.ts");
}

function visit(folder: string): number {
  let live = 0;
  const dir = join(ROOT, folder);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = folder + "/" + entry.name;
    if (entry.isDirectory()) live += visit(file);
    else if (entry.isSymbolicLink()) failures.push("Cannot audit linked source: " + file);
    else if (entry.isFile() && /\.tsx?$/.test(entry.name) && inspect(file, entry.name)) live++;
  }
  return live;
}

for (const zone of zones) {
  if (!visit("src/" + zone)) failures.push(`src/${zone} must contain live TypeScript files`);
}
if (failures.length) {
  console.error(`check-plan-manifest FAILED (${failures.length}):`);
  for (const failure of failures.sort()) console.error("  - " + failure);
  process.exit(1);
}
const mode = hasFreeze ? "legacy freeze active" : `${TOMBSTONED_LEGACY_PATHS.length} tombstoned paths absent`;
console.log(`check-plan-manifest OK (rpe_v5, ${zones.length} zones, ${checked} files, maximum 800 lines, ${mode})`);
