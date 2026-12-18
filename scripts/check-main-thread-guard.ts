#!/usr/bin/env bun
// Mechanical main-thread & PostgreSQL-cutover static guard (plan 4.1.1.3 W3, D168/D170).
// Enforces:
//   1. Zero unauthorized `bun:sqlite` imports in `src/` (only Lumiverse readonly adapter,
//      crash-independent monitor journal, and readonly legacy SQLite migration readers).
//   2. Zero retired `WriteWaited` / `FoldAway` exception-replay symbols in `src/`.
//   3. Zero `openSessionClient` worker spawns in passive read route modules.
//   4. Zero synchronous `node:fs` blocking I/O calls in HTTP route handler files.
//   5. Zero main-thread `.headState(` folds in hot read route files.
//   6. Zero unbounded `SELECT *` queries without `WHERE` or `LIMIT` in route files.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(process.argv[2] ?? join(import.meta.dir, ".."));
const SRC = join(ROOT, "src");

function walkTs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkTs(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

function isAllowedSqlite(rel: string): boolean {
  if (rel.startsWith("src/adapter/lumiverse/")) return true;
  if (rel === "src/app/recovery/enrollment-journal.ts") return true;
  if (rel === "src/app/recovery/unit-prestart.ts") return true;
  if (rel.startsWith("src/migrate/")) return true;
  return false;
}

const ROUTE_FILE_RE = /(?:^|\/)(?:.*-routes|routes)\.ts$/;
const HOT_READ_FILES = new Set([
  "src/play/routes.ts",
  "src/turn/state-routes.ts",
  "src/turn/session-routes.ts",
  "src/cast/routes.ts",
  "src/story/routes.ts",
  "src/places/routes.ts",
  "src/quests/routes.ts",
]);
const SYNC_FS_CALL_RE = /\b(readFileSync|writeFileSync|readdirSync|statSync|lstatSync|copyFileSync|rmSync|mkdirSync|unlinkSync|openSync)\s*\(/g;
const PASSIVE_READ_ROUTE_FILES = new Set([
  "src/turn/rph/routes.ts",
  "src/turn/session-routes.ts",
  "src/turn/window-routes.ts",
  "src/agents/routes.ts",
]);

interface Violation {
  rule: string;
  file: string;
  line: number;
  detail: string;
}

const violations: Violation[] = [];
const files = walkTs(SRC);

function lineOf(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

for (const full of files) {
  const rel = relative(ROOT, full).replace(/\\/g, "/");
  const raw = readFileSync(full, "utf8");
  const code = stripComments(raw);

  // Rule 1: Unauthorized bun:sqlite imports
  const sqliteMatch = /["']bun:sqlite["']/.exec(code);
  if (sqliteMatch && !isAllowedSqlite(rel)) {
    violations.push({
      rule: "no-unauthorized-sqlite",
      file: rel,
      line: lineOf(raw, sqliteMatch.index),
      detail: `Unauthorized bun:sqlite import outside Lumiverse adapter, monitor journal, and legacy readonly migrator.`,
    });
  }

  // Rule 2: Zero retired WriteWaited / FoldAway symbols
  const retiredMatch = /\b(WriteWaited|FoldAway|FoldAwayFailed)\b/.exec(code);
  if (retiredMatch) {
    violations.push({
      rule: "no-retired-sqlite-replay",
      file: rel,
      line: lineOf(raw, retiredMatch.index),
      detail: `Retired SQLite exception-replay symbol "${retiredMatch[1]}" must not remain in src/.`,
    });
  }

  // Rule 3: No openSessionClient spawns in passive read route files
  if (PASSIVE_READ_ROUTE_FILES.has(rel)) {
    const clientMatch = /\bopenSessionClient\s*\(/.exec(code);
    if (clientMatch) {
      violations.push({
        rule: "no-get-worker-spawn",
        file: rel,
        line: lineOf(raw, clientMatch.index),
        detail: `Passive route file calls openSessionClient() directly; route passive reads through RPH Read Plane.`,
      });
    }
  }

  // Rule 4: No sync node:fs I/O in route files
  if (ROUTE_FILE_RE.test(rel)) {
    SYNC_FS_CALL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SYNC_FS_CALL_RE.exec(code)) !== null) {
      violations.push({
        rule: "no-sync-fs-in-routes",
        file: rel,
        line: lineOf(raw, m.index),
        detail: `Blocking synchronous fs call "${m[1]}()" inside route module.`,
      });
    }
  }

  // Rule 5: No direct main-thread .headState( folds in hot read route files
  if (HOT_READ_FILES.has(rel)) {
    const foldMatch = /\.headState\s*\(/.exec(code);
    if (foldMatch) {
      violations.push({
        rule: "no-main-thread-headstate",
        file: rel,
        line: lineOf(raw, foldMatch.index),
        detail: `Hot read route calls .headState() directly instead of projections / offloaded fold.`,
      });
    }
  }

  // Rule 6: No unbounded SELECT * without WHERE or LIMIT in route files
  if (ROUTE_FILE_RE.test(rel)) {
    const selectAllRe = /SELECT\s+\*\s+FROM\s+[A-Za-z0-9_"]+([^`'"\n;]*)/gi;
    let m: RegExpExecArray | null;
    while ((m = selectAllRe.exec(code)) !== null) {
      const tail = m[1] ?? "";
      if (!/\b(WHERE|LIMIT)\b/i.test(tail)) {
        violations.push({
          rule: "no-unbounded-select-star",
          file: rel,
          line: lineOf(raw, m.index),
          detail: `Unbounded SELECT * without WHERE or LIMIT in route module.`,
        });
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`check-main-thread-guard FAILED (${violations.length} violation(s)):`);
  for (const v of violations) {
    console.error(`  [${v.rule}] ${v.file}:${v.line} — ${v.detail}`);
  }
  process.exit(1);
}

console.log(`check-main-thread-guard OK (${files.length} source files checked, 0 violations)`);
