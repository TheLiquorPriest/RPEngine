// CORE-LOGIC-SPEC §1.4 and Overhaul §10.1. Pin the actual bytes of every frozen file,
// including ignored and untracked additions. Only an explicit write creates the baseline.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";

export const QUARANTINED_LEGACY_PATHS = [
  "src/turn", "src/cast", "src/iface", "src/packs", "src/migrate", "src/adapter", "src/ext",
  "src/frontend", "src/ui", "src/store", "src/engine", "src/places", "src/quests", "src/lore",
  "src/secrecy", "src/story", "src/worlds", "src/build", "src/play", "src/company", "src/agents",
  "src/assistant", "src/tree", "src/search", "src/worker", "src/app", "src/cli", "src/shared",
  "src/spindle-augment.ts",
] as const;

const ROOT = resolve(import.meta.dir, "..");
const MANIFEST = join(ROOT, "scripts/legacy-freeze-manifest.json");

function frozenFiles(): string[] {
  const paths: string[] = [];
  function visit(path: string) {
    const here = join(ROOT, path);
    const stat = lstatSync(here, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isFile()) paths.push(path);
    else if (stat.isDirectory()) for (const child of readdirSync(here)) visit(path + "/" + child);
    else throw new Error("unexpected link or special file in quarantine: " + path);
  }
  for (const prefix of QUARANTINED_LEGACY_PATHS) visit(prefix);
  return paths.sort();
}

// Check include independently of exclude. A wide include must not silently become
// eligible for legacy code if an exclusion is later lost.
function checkConfig() {
  const config = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
  const normalize = (p: string) => posix.normalize(p.replaceAll("\\", "/")).replace(/\/$/, "");
  const excluded = new Set<string>((config.exclude ?? []).map(normalize));
  const errors: string[] = [];
  for (const path of QUARANTINED_LEGACY_PATHS) {
    if (!excluded.has(path)) errors.push("missing exclude: " + path);
  }
  for (const item of [...(config.include ?? ["**/*"]), ...(config.files ?? [])]) {
    const path = normalize(item);
    // Match the first two components rather than a sample of files. Even
    // src/*/new.ts can reach a frozen zone before that file exists.
    const [area, zone] = path.split("/");
    const hit = QUARANTINED_LEGACY_PATHS.find(p =>
      path === "." || (new Bun.Glob(area).match("src") &&
        (!zone || area === "**" || new Bun.Glob(zone).match(p.slice(4)))));
    if (hit) errors.push("include " + item + " reaches " + hit);
  }
  if (errors.length) throw new Error("tsconfig.json\n" + errors.join("\n"));
}

function snapshot() {
  const paths = frozenFiles();
  const files = Object.fromEntries(paths.map(path => [
    path, createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex"),
  ]));
  return { version: 1, quarantinedPrefixes: QUARANTINED_LEGACY_PATHS, fileCount: paths.length, files };
}

function main(args: string[]) {
  if (args.length === 1 && args[0] === "--check-config") {
    checkConfig();
    return;
  }
  if (args.length === 1 && args[0] === "--write-manifest") {
    const manifest = snapshot();
    writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
    console.log("Wrote scripts/legacy-freeze-manifest.json (" + manifest.fileCount + " files)");
    return;
  }
  if (args.length) throw new Error("expected --write-manifest, --check-config or no arguments");
  if (!existsSync(MANIFEST)) {
    throw new Error("scripts/legacy-freeze-manifest.json missing. Generate with bun scripts/check-legacy-freeze.ts --write-manifest");
  }
  const saved: ReturnType<typeof snapshot> = JSON.parse(readFileSync(MANIFEST, "utf8"));
  if (saved.version !== 1 || JSON.stringify(saved.quarantinedPrefixes) !== JSON.stringify(QUARANTINED_LEGACY_PATHS)
    || !saved.files || typeof saved.files !== "object" || Array.isArray(saved.files)
    || saved.fileCount !== Object.keys(saved.files).length) {
    throw new Error("invalid manifest version, quarantinedPrefixes or fileCount");
  }
  const current = snapshot();
  const paths = new Set([...Object.keys(saved.files), ...Object.keys(current.files)]);
  const diffs: string[] = [];
  for (const path of [...paths].sort()) {
    const before = saved.files[path];
    const after = current.files[path];
    if (before === undefined) diffs.push("added " + path + " " + after);
    else if (after === undefined) diffs.push("deleted " + path + " " + before);
    else if (before !== after) diffs.push("modified " + path + " " + before + " -> " + after);
  }
  if (diffs.length) throw new Error(diffs.join("\n"));
  console.log("check-legacy-freeze OK (" + current.fileCount + " files verified)");
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error("check-legacy-freeze FAILED:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
