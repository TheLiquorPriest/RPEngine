#!/usr/bin/env bun
// Overhaul §10, CORE §1.1, §1.4 and API §1.2. Inspect all active source,
// require every deletion tombstone to carry an explicit replacement contract ID
// or CEO retirement ruling D#, and verify 1:1 parity with build.ts poison roots.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { TOMBSTONED_LEGACY_PATHS as BUILD_TOMBSTONED_PATHS } from "./build";

const positionalRoot = process.argv.slice(2).find(arg => !arg.startsWith("-"));
const ROOT = resolve(positionalRoot ?? process.cwd());
const hasFreeze = existsSync(join(ROOT, "scripts/legacy-freeze-manifest.json"));
const zones = ["api", "blueprints", "guidance", "ingestion", "kernel", "macros", "minds", "pipeline", "studio", "supervisor", "wiki"] as const;
type Zone = (typeof zones)[number];

interface TombstoneRecord {
  readonly path: string;
  readonly replacementPath?: string;
  readonly targetContracts?: readonly string[];
  readonly targetZone?: Zone;
  readonly retirementRuling?: `D${number}`;
  readonly scheduledWave?: string;
}

const CONTRACT_ID_RE = /^(?:C[1-6]|K[1-7]|U[1-6]|CORE-§\d+(?:\.\d+)?|API-§\d+(?:\.\d+)?|UX-§\d+(?:\.\d+)?)$/;
const RULING_ID_RE = /^D\d+$/;

const TOMBSTONED_LEGACY_RECORDS: readonly TombstoneRecord[] = [
  { path: "src/turn", targetContracts: ["C1", "C2", "C3", "C5", "K1", "K2"], targetZone: "pipeline", retirementRuling: "D184" },
  { path: "src/cast", targetContracts: ["K6", "K7", "CORE-§5.1"], targetZone: "minds", retirementRuling: "D184" },
  { path: "src/iface", targetContracts: ["CORE-§7.2"], targetZone: "pipeline", retirementRuling: "D184" },
  { path: "src/packs", targetContracts: ["C4", "CORE-§9.3"], targetZone: "blueprints", retirementRuling: "D184" },
  { path: "src/migrate", targetContracts: ["C6", "CORE-§13.1"], targetZone: "kernel", retirementRuling: "D184" },
  { path: "src/adapter", retirementRuling: "D182" },
  { path: "src/ext", targetContracts: ["API-§12.3"], targetZone: "studio", retirementRuling: "D184" },
  { path: "src/frontend", targetContracts: ["U1", "U5", "U6"], targetZone: "studio", retirementRuling: "D184" },
  { path: "src/ui", targetContracts: ["U1", "U2", "U3", "U4", "U5", "U6"], targetZone: "studio", retirementRuling: "D184" },
  { path: "src/store", targetContracts: ["C3", "C4", "CORE-§2.1"], targetZone: "kernel", retirementRuling: "D184" },
  { path: "src/engine", targetContracts: ["C4", "CORE-§3.3"], targetZone: "kernel", retirementRuling: "D184" },
  { path: "src/places", targetContracts: ["C4", "CORE-§3.3"], targetZone: "kernel", retirementRuling: "D184" },
  { path: "src/quests", targetContracts: ["K1", "CORE-§3.4"], targetZone: "kernel", retirementRuling: "D184" },
  { path: "src/lore", targetContracts: ["K5", "CORE-§8.2"], targetZone: "wiki", retirementRuling: "D184" },
  { path: "src/secrecy", targetContracts: ["K5", "K7", "CORE-§4.4"], targetZone: "macros", retirementRuling: "D184" },
  { path: "src/story", targetContracts: ["K1", "K2", "CORE-§3.4"], targetZone: "kernel", retirementRuling: "D184" },
  { path: "src/worlds", targetContracts: ["API-§2"], targetZone: "kernel", retirementRuling: "D184" },
  { path: "src/build", targetContracts: ["U6", "CORE-§10.1"], targetZone: "ingestion", retirementRuling: "D184" },
  { path: "src/play", targetContracts: ["U5"], targetZone: "studio", retirementRuling: "D184" },
  { path: "src/company", targetContracts: ["C1", "C2", "K1", "K2"], targetZone: "pipeline", retirementRuling: "D184" },
  { path: "src/agents", targetContracts: ["K2", "K3", "CORE-§7.1"], targetZone: "pipeline", retirementRuling: "D184" },
  { path: "src/assistant", targetContracts: ["CORE-§12"], targetZone: "api", retirementRuling: "D184" },
  { path: "src/tree", targetContracts: ["C6", "K3", "U6"], targetZone: "guidance", retirementRuling: "D184" },
  { path: "src/search", targetContracts: ["K5", "CORE-§8.1"], targetZone: "wiki", retirementRuling: "D184" },
  { path: "src/worker", targetContracts: ["CORE-§1.3"], targetZone: "supervisor", retirementRuling: "D184" },
  { path: "src/app", targetContracts: ["API-§1.2"], targetZone: "api", retirementRuling: "D184" },
  { path: "src/cli", targetContracts: ["API-§12.4"], targetZone: "api", retirementRuling: "D184" },
  { path: "src/shared", targetContracts: ["API-§1.3"], targetZone: "api", retirementRuling: "D184" },
  { path: "src/spindle-augment.ts", targetContracts: ["API-§12.3"], targetZone: "studio", retirementRuling: "D184" },
] as const;

// Scheduled 4.1.1.6 shortcut replacements tracked explicitly with target contracts
// so zero feature or control surface is ever deleted without a verified successor.
export const SCHEDULED_REPLACEMENT_TOMBSTONES: readonly TombstoneRecord[] = [
  { path: "src/pipeline/phase-a/agency.ts", replacementPath: "src/pipeline/company/workflows.ts", targetContracts: ["C1", "K1", "K3", "K7"], targetZone: "pipeline", scheduledWave: "gorbadoc-w2b" },
  { path: "src/pipeline/phase-a/coordinator.ts", replacementPath: "src/pipeline/company/orchestrator.ts", targetContracts: ["C1", "C2", "K1", "K2"], targetZone: "pipeline", scheduledWave: "gorbadoc-w2b" },
  { path: "src/pipeline/phase-b1/index.ts", replacementPath: "src/pipeline/promises/dag.ts", targetContracts: ["C3", "K6"], targetZone: "pipeline", scheduledWave: "gorbadoc-w2c" },
  { path: "src/pipeline/phase-b2/index.ts", replacementPath: "src/pipeline/promises/clerk.ts", targetContracts: ["C3", "K6"], targetZone: "pipeline", scheduledWave: "gorbadoc-w2c" },
  { path: "src/studio/stage/CampfireStage.tsx", replacementPath: "src/studio/stage/live/LiveBoardCanvas.tsx", targetContracts: ["U1", "U2", "U3", "U4"], targetZone: "studio", scheduledWave: "gorbadoc-w3a" },
] as const;

const failures: string[] = [];

function validateTombstoneMetadata(records: readonly TombstoneRecord[], label: string) {
  const seen = new Set<string>();
  for (const rec of records) {
    if (!rec.path.startsWith("src/") || rec.path.length <= 4) {
      failures.push(`${label}: invalid tombstone path "${rec.path}"`);
    }
    if (seen.has(rec.path)) failures.push(`${label}: duplicate tombstone "${rec.path}"`);
    seen.add(rec.path);
    const hasContracts = Array.isArray(rec.targetContracts) && rec.targetContracts.length > 0;
    const hasRuling = typeof rec.retirementRuling === "string" && RULING_ID_RE.test(rec.retirementRuling);
    if (!hasContracts && !hasRuling) {
      failures.push(`${label}: tombstone "${rec.path}" must declare targetContracts or explicit retirementRuling D#`);
    }
    if (hasContracts) {
      for (const cid of rec.targetContracts!) {
        if (!CONTRACT_ID_RE.test(cid)) {
          failures.push(`${label}: tombstone "${rec.path}" has invalid contract ID "${cid}"`);
        }
      }
      if (!rec.targetZone || !(zones as readonly string[]).includes(rec.targetZone)) {
        failures.push(`${label}: tombstone "${rec.path}" with targetContracts must name a live targetZone`);
      }
    }
    if (rec.retirementRuling !== undefined && !RULING_ID_RE.test(rec.retirementRuling)) {
      failures.push(`${label}: tombstone "${rec.path}" has invalid retirementRuling "${rec.retirementRuling}"`);
    }
  }
}

validateTombstoneMetadata(TOMBSTONED_LEGACY_RECORDS, "TOMBSTONED_LEGACY_RECORDS");
validateTombstoneMetadata(SCHEDULED_REPLACEMENT_TOMBSTONES, "SCHEDULED_REPLACEMENT_TOMBSTONES");

const deletionManifestPath = join(ROOT, "scripts/deletion-manifest.json");
if (existsSync(deletionManifestPath)) {
  try {
    const extra = JSON.parse(readFileSync(deletionManifestPath, "utf8")) as unknown;
    if (!Array.isArray(extra)) failures.push("scripts/deletion-manifest.json must be a JSON array of TombstoneRecord entries");
    else validateTombstoneMetadata(extra as TombstoneRecord[], "scripts/deletion-manifest.json");
  } catch (error) {
    failures.push("scripts/deletion-manifest.json: " + (error instanceof Error ? error.message : String(error)));
  }
}

const TOMBSTONED_LEGACY_PATHS = TOMBSTONED_LEGACY_RECORDS.map(r => r.path);
const buildPaths = new Set<string>(BUILD_TOMBSTONED_PATHS);
if (buildPaths.size !== TOMBSTONED_LEGACY_PATHS.length || TOMBSTONED_LEGACY_PATHS.some(p => !buildPaths.has(p))) {
  failures.push("TOMBSTONED_LEGACY_RECORDS drifted from scripts/build.ts TOMBSTONED_LEGACY_PATHS");
}

let checked = 0;
const changelogText = existsSync(join(ROOT, "CHANGELOG.md")) ? readFileSync(join(ROOT, "CHANGELOG.md"), "utf8") : "";
const activeVersion = existsSync(join(ROOT, "VERSION")) ? readFileSync(join(ROOT, "VERSION"), "utf8").trim() : "";
const releaseReady = process.argv.includes("--release") || Boolean(process.env.RPE_RELEASE_SEQ) ||
  (Boolean(activeVersion) && new RegExp(`^##\\s+${activeVersion.replace(/\./g, "\\.")}\\b`, "m").test(changelogText));
if (!hasFreeze) {
  for (const path of TOMBSTONED_LEGACY_PATHS) {
    if (lstatSync(join(ROOT, path), { throwIfNoEntry: false })) failures.push("Tombstoned path present: " + path);
  }
  for (const rec of SCHEDULED_REPLACEMENT_TOMBSTONES) {
    const legacyExists = Boolean(lstatSync(join(ROOT, rec.path), { throwIfNoEntry: false }));
    const replacementExists = rec.replacementPath ? Boolean(lstatSync(join(ROOT, rec.replacementPath), { throwIfNoEntry: false })) : false;
    if (legacyExists && replacementExists) {
      failures.push(`Superseded path ${rec.path} must be deleted once ${rec.replacementPath} exists (${rec.scheduledWave ?? "cutover"})`);
    } else if (releaseReady && legacyExists) {
      failures.push(`Scheduled replacement tombstone still present at release check: ${rec.path} -> ${rec.replacementPath ?? "retired"}`);
    } else if (releaseReady && rec.replacementPath && !replacementExists) {
      failures.push(`Scheduled replacement missing at release check: ${rec.replacementPath} (replaces ${rec.path})`);
    }
  }
  if (lstatSync(join(ROOT, "src"), { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(join(ROOT, "src")).sort()) {
      if (!(zones as readonly string[]).includes(name) && !TOMBSTONED_LEGACY_PATHS.some(path => path === "src/" + name)) {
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
const mode = hasFreeze
  ? "legacy freeze active"
  : `${TOMBSTONED_LEGACY_PATHS.length} justified tombstoned paths absent, ${SCHEDULED_REPLACEMENT_TOMBSTONES.length} scheduled replacements tracked`;
console.log(`check-plan-manifest OK (rpe_v5, ${zones.length} zones, ${checked} files, maximum 800 lines, ${mode})`);
