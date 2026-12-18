#!/usr/bin/env bun
// 4.1.1 Layer 4 mechanical circuit-breaker (2-postmortem.md §4.3, D164).
// Verifies plan deletion targets, modified-file LOC ceilings, FOLD_VERSION,
// anti-shim/anti-stub bans, /api/v1/* browser Chord parity, and live production callers.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(process.argv[2] ?? process.cwd());
const failures: string[] = [];

function fail(msg: string) {
  failures.push(msg);
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile() && /\.(?:ts|tsx|js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

// 1. Deleted legacy files must stay absent.
const MUST_NOT_EXIST = [
  "src/turn/rooms/board-compat.ts",
  "src/turn/board-routes.ts",
  "src/ui/board/command-client.ts",
  "src/ui/board/read.ts",
];
for (const rel of MUST_NOT_EXIST) {
  if (existsSync(join(ROOT, rel))) fail(`Deleted legacy file reappeared: ${rel}`);
}

// 2. Modified-file LOC ceilings.
const MAX_LOC: Record<string, number> = {
  "src/turn/ledger.ts": 600,
};
for (const [rel, cap] of Object.entries(MAX_LOC)) {
  const full = join(ROOT, rel);
  if (!existsSync(full)) {
    fail(`Missing tracked file for LOC check: ${rel}`);
    continue;
  }
  const lines = readFileSync(full, "utf8").split("\n").length - 1;
  if (lines > cap) fail(`${rel} has ${lines} LOC (ceiling ${cap} LOC)`);
}

// 3. FOLD_VERSION = 8 preserved.
const storeText = readFileSync(join(ROOT, "src/store/store.ts"), "utf8");
if (!/const\s+FOLD_VERSION\s*=\s*8\b/.test(storeText)) {
  fail("src/store/store.ts does not preserve `const FOLD_VERSION = 8`");
}

// 4. Scan src/ for shim filenames, banned stubs, root /chord UI references, and required callers.
const srcFiles = walkFiles(join(ROOT, "src"));
const QUERIES = [
  "queryEntities", "getEntity", "searchEntities", "listRelations",
  "listCast", "getCastMember", "storyDesk", "listStory", "listDue",
  "turnDue", "boardSummary",
];
const queryCounts = new Map<string, number>(QUERIES.map((q) => [q, 0]));
let projectionCallerCount = 0;
let answerApprovalCount = 0;

for (const full of srcFiles) {
  const rel = relative(ROOT, full).replace(/\\/g, "/");
  const text = readFileSync(full, "utf8");

  if (/(?:^|\/)(?:.*-(?:compat|shim)|legacy-bridge)\.(?:ts|tsx)$/.test(rel)) {
    fail(`Banned compatibility shim filename in src/: ${rel}`);
  }
  if (rel.startsWith("src/turn/") && /\bclass\s+Offscreen\b/.test(text)) {
    fail(`Banned bespoke Offscreen queue class in ${rel}`);
  }
  if (rel.startsWith("src/turn/") && /text:\s*["']approval_required["']/.test(text)) {
    fail(`Banned stubbed approval_required refusal in ${rel}`);
  }
  if (rel.startsWith("src/turn/") && /\bdefault:\s*reply\.done\s*=\s*false\b/.test(text)) {
    fail(`Banned stubbed steer fallthrough refusal in ${rel}`);
  }
  if (/\bRPH_START\b/.test(text)) {
    fail(`Banned env.RPH_START hazard referenced in ${rel}`);
  }
  if (rel.startsWith("src/ui/")) {
    if (/\bpendingApprovals:\s*\[\s*\]/.test(text) || /\bpendingQuestions:\s*\[\s*\]/.test(text)) {
      fail(`Hardcoded empty pendingApprovals/pendingQuestions facade in ${rel}`);
    }
    if (/["']\/chord["']/.test(text)) {
      fail(`Browser UI references root "/chord" instead of "/api/v1/rph/chord-ws" in ${rel}`);
    }
    if (/\bBoardRead\b|\bboardLine\b|board\/command-client|board\/read/.test(text)) {
      fail(`Retired BoardRead / ui/board reference survived in ${rel}`);
    }
  }

  for (const q of QUERIES) {
    const matches = text.match(new RegExp(`\\.${q}\\(`, "g"));
    if (matches) queryCounts.set(q, (queryCounts.get(q) ?? 0) + matches.length);
  }
  const projMatches = text.match(/\.projections\./g);
  if (projMatches) projectionCallerCount += projMatches.length;
  const apMatches = text.match(/\banswerApproval\(/g);
  if (apMatches) answerApprovalCount += apMatches.length;
}

if (projectionCallerCount < 10) {
  fail(`Expected >= 10 production .projections. call sites in src/, found ${projectionCallerCount}`);
}
if (answerApprovalCount < 1) {
  fail(`Expected >= 1 production answerApproval() call site in src/, found ${answerApprovalCount}`);
}
for (const [q, count] of queryCounts) {
  if (count < 1) fail(`Exported Queries method .${q}() has 0 callers in src/`);
}

if (failures.length > 0) {
  console.error(`check-plan-manifest FAILED (${ROOT}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `check-plan-manifest OK (${ROOT}: deleted=${MUST_NOT_EXIST.length} absent, ledger<=600, FOLD_VERSION=8, projections=${projectionCallerCount}, answerApproval=${answerApprovalCount}, queries=${QUERIES.length}/${QUERIES.length})`,
);
