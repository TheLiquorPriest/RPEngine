// CORE-LOGIC-SPEC §§1.1–1.4 and Overhaul §10.1. The v5 dependency graph,
// Studio sandbox, named package entries and the executable quarantine gates.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LEGACY_POISON_PLUGIN, SINGLETON_PLUGIN } from "../scripts/build";
import { checkExecution } from "../scripts/check-kernel-execution";
import { resolveSpec, scan } from "./removal/imports";

const ROOT = resolve(import.meta.dir, "..");
const hasFreeze = existsSync(join(ROOT, "scripts/legacy-freeze-manifest.json"));
const TOMBSTONED_LEGACY_PATHS = [
  "src/turn", "src/cast", "src/iface", "src/packs", "src/migrate", "src/adapter", "src/ext",
  "src/frontend", "src/ui", "src/store", "src/engine", "src/places", "src/quests", "src/lore",
  "src/secrecy", "src/story", "src/worlds", "src/build", "src/play", "src/company", "src/agents",
  "src/assistant", "src/tree", "src/search", "src/worker", "src/app", "src/cli", "src/shared",
  "src/spindle-augment.ts",
] as const;

type Zone = "supervisor" | "kernel" | "macros" | "minds" | "pipeline" | "wiki" | "guidance" | "blueprints" | "ingestion" | "studio" | "api";

interface Rule {
  zones: readonly Zone[];
  harness?: true;
  multiplex?: true;
  sandboxed?: true;
  uiHarness?: true;
  pi: readonly string[];
}

const RULES: Record<Zone, Rule> = {
  supervisor: { zones: [], harness: true, pi: ["pi-schema", "pi-telemetry", "pi-codemode", "chord"] },
  kernel: { zones: ["supervisor", "macros"], harness: true, pi: ["pi-schema", "pi-telemetry", "pi-images", "pi-durable"] },
  macros: { zones: ["supervisor", "kernel"], pi: ["pi-schema"] },
  minds: { zones: ["supervisor", "kernel", "macros"], harness: true, pi: ["pi-schema", "pi-ai", "pi-telemetry"] },
  guidance: { zones: ["supervisor", "kernel", "macros", "minds", "wiki", "blueprints"], harness: true, pi: ["pi-schema"] },
  pipeline: {
    zones: ["supervisor", "kernel", "macros", "minds", "wiki", "guidance", "blueprints"], harness: true, multiplex: true,
    pi: ["pi-schema", "pi-ai", "pi-durable", "pi-telemetry", "chord"],
  },
  wiki: { zones: ["supervisor", "kernel", "macros", "minds"], harness: true, pi: ["pi-schema", "pi-ai"] },
  blueprints: { zones: ["supervisor", "kernel", "macros"], harness: true, pi: ["pi-schema", "pi-codemode", "pi-durable"] },
  ingestion: {
    zones: ["supervisor", "kernel", "macros", "minds", "wiki", "guidance", "blueprints"], harness: true, multiplex: true,
    pi: ["pi-schema", "pi-ai", "pi-images"],
  },
  studio: { zones: ["blueprints", "kernel", "macros"], sandboxed: true, uiHarness: true, pi: ["pi-schema"] },
  api: {
    zones: ["supervisor", "kernel", "macros", "minds", "pipeline", "wiki", "guidance", "blueprints", "ingestion", "studio"],
    harness: true, multiplex: true, pi: ["pi-schema", "pi-telemetry", "pi-mcp", "chord", "pi-durable", "pi-ai", "pi-images"],
  },
};

const UI = ["rp-harness/client", "rp-harness/helpers", "rp-harness/sdk", "rp-harness/ui"];
const HARNESS = ["rp-harness", "rp-harness/contracts", "rp-harness/mcp", ...UI];
const MULTIPLEX = ["pi-multiplex", "pi-multiplex/schemas", "pi-multiplex/read-plane"];

function allowed(from: string, spec: string, typeOnly: boolean): boolean {
  const zone = from.split("/")[1] as Zone;
  const rule = RULES[zone];
  if (spec.startsWith(".")) {
    const target = resolveSpec(from, spec.split(/[?#]/)[0], p => statSync(join(ROOT, p), { throwIfNoEntry: false })?.isFile() === true, ROOT);
    if (!target.startsWith("src/") || TOMBSTONED_LEGACY_PATHS.some(p => target === p || target.startsWith(p + "/"))) return false;
    const to = target.split("/")[1] as Zone;
    if (to === zone) return true;
    if (!rule.zones.includes(to)) {
      if (zone === "supervisor" && ((typeOnly && target === "src/kernel/types.ts") || target === "src/kernel/sovereignty/prng.ts")) return true;
      return false;
    }
    if (!rule.sandboxed) return true;
    return to === "blueprints" ? (typeOnly || /^src\/blueprints\/viewspec(?:\/|\.tsx?$|$)/.test(target)) : typeOnly;
  }
  if (HARNESS.includes(spec)) return !!rule.harness || (!!rule.uiHarness && UI.includes(spec));
  if (MULTIPLEX.includes(spec)) return !!rule.multiplex;
  if (spec.startsWith("@earendil-works/")) {
    const [, pkg, entry] = spec.split("/");
    if (pkg === "pi-ai" && ["compat", "lazy-oauth", "lazy-bedrock-provider"].includes(entry)) return false;
    return rule.pi.includes(pkg) && !spec.includes("..");
  }
  if (isBuiltin(spec) || /^(?:node:|bun:|bun$|postgres(?:\/|$)|ws$)/.test(spec)) return !rule.sandboxed;
  if (spec === "quickjs-wasi") return zone === "supervisor" || zone === "blueprints";
  if (/^preact(?:\/|$)/.test(spec)) return zone === "studio" || from.startsWith("src/blueprints/viewspec/");
  if (/^@(?:codemirror|lezer)\//.test(spec)) return zone === "studio";
  return false;
}

function violations(from: string, text: string) {
  const { loads, unread } = scan(text);
  return [
    ...unread.filter(() => from !== "src/supervisor/planes/index.ts").map(u => from + ":" + u.line + ": " + u.what),
    ...loads.filter(l => !allowed(from, l.spec, l.typeOnly)).map(l => from + ":" + l.line + ": forbidden import " + l.spec),
  ];
}

test("every active import stays in the ten-zone graph", () => {
  const files = new Bun.Glob("src/{" + Object.keys(RULES).join(",") + "}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}");
  const errors: string[] = [];
  for (const from of files.scanSync({ cwd: ROOT, dot: true })) {
    errors.push(...violations(from, readFileSync(join(ROOT, from), "utf8")));
  }
  expect(errors.sort()).toEqual([]);
});

test("no zone imports frozen code and only authorized zones use named package entries", () => {
  if (hasFreeze) {
    const config = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
    expect(config.exclude.filter((p: string) => p.startsWith("src/"))).toEqual([...TOMBSTONED_LEGACY_PATHS]);
  } else {
    for (const path of TOMBSTONED_LEGACY_PATHS) expect(existsSync(join(ROOT, path))).toBe(false);
  }
  // Ask TypeScript to expand include/exclude, including broad globs and extended configs.
  const result = Bun.spawnSync([join(ROOT, "node_modules/.bin/tsc"), "-p", ".", "--showConfig"], { cwd: ROOT });
  expect(result.exitCode).toBe(0);
  const files = new Set<string>(JSON.parse(result.stdout.toString()).files.map((p: string) => resolve(ROOT, p)));
  for (const zone of Object.keys(RULES)) {
    const active = [...new Bun.Glob(`src/${zone}/**/*.{ts,tsx}`).scanSync({ cwd: ROOT })];
    expect(active.length).toBeGreaterThan(0);
    expect(active.filter(p => !files.has(join(ROOT, p)))).toEqual([]);
  }
  for (const zone of Object.keys(RULES) as Zone[]) {
    const from = "src/" + zone + "/check.ts";
    for (const prefix of TOMBSTONED_LEGACY_PATHS) expect(allowed(from, "../../" + prefix, true)).toBe(false);
    for (const entry of HARNESS) expect(allowed(from, entry, false)).toBe(!!RULES[zone].harness || (zone === "studio" && UI.includes(entry)));
    for (const entry of MULTIPLEX) expect(allowed(from, entry, false)).toBe(!!RULES[zone].multiplex);
  }
  for (const spec of ["rp-harness/src/index", "rp-harness/dist/index.js", "rp-harness/package.json",
    "pi-multiplex/src/api", "pi-multiplex/dist/index", "@earendil-works/pi-agent-core", "@earendil-works/pi-ai/compat"]) {
    expect(allowed("src/api/routes.ts", spec, true)).toBe(false);
  }
  expect(allowed("src/supervisor/a.ts", "../kernel/b", true)).toBe(false);
  expect(allowed("src/pipeline/a.ts", "../wiki/b", false)).toBe(true);
  expect(allowed("src/kernel/a.ts", "@earendil-works/pi-ai", false)).toBe(false);
});

test("Studio takes only erased kernel and macro edges, ViewSpec and browser-safe entries", () => {
  const from = "src/studio/demo.tsx";
  expect(violations(from, 'import type { A } from "../kernel/a"; export { type B } from "../macros/b"; import "../blueprints/viewspec";')).toEqual([]);
  for (const spec of ["../kernel/a", "../macros/b", "../blueprints/runtime", "../ui/styles/base.css",
    "node:path", "fs", "bun", "bun:sqlite", "postgres", "rp-harness", "pi-multiplex"]) {
    expect(violations(from, "import " + JSON.stringify(spec))).toHaveLength(1);
  }
  expect(violations(from, 'const a = require("../app/a"); export * from "../ui/x"; import(foo);')).toHaveLength(3);
});

test("Bun rejects frozen imports, re-exports and lazy loads while resolving singletons", async () => {
  const bundle = (source: string) => Bun.build({
    entrypoints: ["boundary.ts"], files: { "boundary.ts": source },
    plugins: [LEGACY_POISON_PLUGIN, SINGLETON_PLUGIN], target: "bun", throw: false,
  });
  for (const source of [
    'import "./src/kernel/../ui/styles/bad.css";', 'export * from "./src/app/bad";',
    'export const lazy = () => import("./src/turn/bad");', 'require("./src/spindle-augment.js");',
  ]) {
    const result = await bundle(source);
    expect(result.success).toBe(false);
    expect(result.logs.map(l => l.message).join("\n")).toContain("quarantined legacy import:");
  }
  for (const path of TOMBSTONED_LEGACY_PATHS) {
    const target = path.endsWith(".ts") ? path : path + "/probe.ts";
    const denied = await bundle(`import "./${target}";`);
    expect(denied.success).toBe(false);
    expect(denied.logs.map(log => log.message).join("\n")).toContain("quarantined legacy import: " + target + " ");
  }
  const ok = await bundle('export { h } from "preact"; export { useState } from "preact/hooks";');
  expect(ok.logs.filter(l => l.level === "error")).toEqual([]);
  expect(ok.success).toBe(true);
});

async function scratch(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "rpe-boundaries-"));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function put(root: string, path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

test("the manifest detects a partial tombstone and reports all active source violations", () => scratch(async root => {
  const check = () => Bun.spawnSync([process.execPath, join(ROOT, "scripts/check-plan-manifest.ts"), root]);
  for (const zone of Object.keys(RULES)) put(root, "src/" + zone + "/index.ts", "export const zone = " + JSON.stringify(zone));
  expect(check().exitCode).toBe(0);
  for (const path of TOMBSTONED_LEGACY_PATHS) put(root, path.endsWith(".ts") ? path : path + "/index.ts", "export {}");
  const partial = check();
  expect(partial.exitCode).toBe(1);
  for (const path of TOMBSTONED_LEGACY_PATHS) expect(partial.stderr.toString()).toContain("Tombstoned path present: " + path + "\n");
  put(root, "scripts/legacy-freeze-manifest.json", "{}");
  expect(check().exitCode).toBe(0);
  put(root, "src/studio/client-shim.tsx", 'fetch("/chord");\n' + "\n".repeat(800));
  put(root, "src/kernel/db-compat.ts", "export const start = process.env.RPH_START");
  put(root, "src/api/legacy-bridge.ts", "export const state = { pendingApprovals: [], pendingQuestions: [] }");
  rmSync(join(root, "src/minds/index.ts"));
  const problems = check();
  expect(problems.exitCode).toBe(1);
  for (const issue of ["client-shim.tsx", "db-compat.ts", "legacy-bridge.ts", "801 lines", "chord-ws", "RPH_START",
    "pendingApprovals", "pendingQuestions", "src/minds must contain"]) expect(problems.stderr.toString()).toContain(issue);
}));

test("the active zones pass the execution gate", async () => {
  const { checked, violations } = await checkExecution(ROOT);
  expect(checked).toBeGreaterThan(0);
  expect(violations).toEqual([]);
}, 15000);

if (hasFreeze) test("the frozen source tree matches the legacy manifest", () => {
  const run = Bun.spawnSync([process.execPath, "scripts/check-legacy-freeze.ts"], { cwd: ROOT });
  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toContain("check-legacy-freeze OK");
});

test("the execution AST reports every prohibited class with a source line", () => scratch(async root => {
  // The execution checker takes its freeze list from tsconfig. After removal,
  // the permanent import graph and poison plugin above enforce these edges.
  const cases = [
    ...(hasFreeze ? [
      ["kernel/bad.ts", 'import type { Item } from "../store/state";', "quarantined"],
      ["api/lazy.ts", 'void import("../cast/entry");', "quarantined"],
      ["minds/index.ts", 'export * from "../shared";', "quarantined"],
      ["wiki/type.ts", 'type A = import("../spindle-augment.js").A;', "quarantined"],
    ] : []),
    ["macros/op.ts", "export function op(ctx: ControlMainCtx) { return ctx.plane; }", "exported Tier-0"],
    ["minds/op.ts", "const op = (ctx: ActorWorkerCtx) => ctx.signal; export { op as run };", "exported Tier-0"],
    ["kernel/op.ts", "export default (ctx: TerminalWorkerCtx) => ctx.signal;", "exported Tier-0"],
    ["pipeline/op.ts", "export const op = async (ctx: BlueprintHostCtx) => ctx.plane;", "exported Tier-0"],
    ["wiki/op.ts", "export const op: (ctx: ActorWorkerCtx) => string = ctx => ctx.plane;", "exported Tier-0"],
    ["kernel/alias.ts", 'import type { ControlMainCtx as C } from "../supervisor"; export function run(c: C) { return c.plane; }', "exported Tier-0"],
    ["kernel/base.ts", 'export const execute = (ctx: ExecCtxBase<"worker-terminal">) => ctx.plane;', "exported Tier-0"],
    ["kernel/index.ts", "export function loadRows(sql: Database) { return sql.end(); }", "exported Tier-0"],
    ["wiki/index.ts", "export const read = { plane: 'worker-actor', fn() {} };", "exported Tier-0"],
    ["macros/index.ts", "export const evaluate = (s: string) => s.toUpperCase();", "exported Tier-0"],
    ["pipeline/index.ts", "export default async () => 1;", "exported Tier-0"],
    ["supervisor/abandoned.ts", "async function persist() {} persist();", "floating Promise"],
    ["api/deferred.ts", "declare const deferWork: () => PromiseLike<number> | undefined; deferWork();", "floating Promise"],
    ["studio/dropped.ts", "Promise.resolve(1).then(n => n + 1);", "floating Promise"],
    ["minds/batch.ts", "async function read(sql: Sql) { return sql`SELECT * FROM inbox WHERE actor_id = ${actor}`; }", "unpaged SELECT"],
    ["pipeline/page.ts", "await tx`WITH page AS (SELECT id FROM items LIMIT 1) SELECT * FROM other`;", "unpaged SELECT"],
    ["api/list.ts", "await sql`SELECT count(*) FROM items GROUP BY item_id /* LIMIT 1 */`;", "unpaged SELECT"],
    ["kernel/list.ts", "const results = db`SELECT * FROM t WHERE tag='limit 8'`; await results;", "unpaged SELECT"],
    ["studio/jobs.tsx", 'new Worker("foo");', "raw new Worker"],
    ["api/pool.ts", 'import { Worker as Thread } from "node:worker_threads"; new Thread(url);', "raw new Worker"],
    ["ingestion/timer.ts", "globalThis.setTimeout(f, 5);", "untracked timer"],
    ["supervisor/race.ts", 'import { setInterval as repeat } from "node:timers"; repeat(f, 1);', "untracked timer"],
    ["blueprints/disk.ts", 'import { existsSync as exists } from "node:fs";', "synchronous FS"],
    ["studio/file.ts", 'import * as disk from "node:fs"; disk.readFileSync("a");', "synchronous FS"],
    ["api/file.ts", 'const { statSync: stat } = await import("node:fs");', "synchronous FS"],
    ["api/cache.ts", "const cache = new Map(); function write() { cache.set(1, 2); }", "unbounded module cache"],
    ["wiki/cache.ts", "const seen = new Set([1]); seen.add(2);", "unbounded module cache"],
    ["macros/cache.ts", "class FooCache { #values = new Map() } const memo = new FooCache();", "unbounded module cache"],
    ["minds/cache.ts", "class Bag { keys; constructor() { this.keys = new Set() } } const keys = new Bag();", "unbounded module cache"],
    ["supervisor/pools/terminal-worker.ts", 'import "./actor-pool.js";', "Depth-2"],
    ["supervisor/pools/blueprint-pool.ts", 'export * from "../../api/routes";', "Depth-2"],
    ["ingestion/read-legacy-bridge.ts", "export const value = 1;", "shim"],
  ];
  for (const [file, code] of cases) put(root, "src/" + file, "\n" + code);
  const actual = await checkExecution(root);
  expect(actual.checked).toBe(cases.length);
  for (const [file, , rule] of cases) {
    expect(actual.violations.join("\n")).toContain("src/" + file + (rule === "shim" ? ":1: " : ":2: ") + rule);
  }
  expect(actual.violations).toHaveLength(cases.length);
}));

test("zone barrels follow value re-exports and ignore erased exports", () => scratch(async root => {
  put(root, "src/kernel/domain.ts", "export function transact() {} export class Conflict extends Error {}");
  put(root, "src/kernel/erased.ts", 'export type { transact } from "./domain";');
  put(root, "src/kernel/index.ts", [
    'export type * from "./domain";', 'export { type transact, Conflict } from "./domain";',
    'export { transact as invoke } from "./domain";', 'export * from "./erased";',
  ].join("\n"));
  put(root, "src/wiki/index.ts", 'export * from "../kernel/domain";');
  put(root, "src/pipeline/index.ts", 'export function listOperations() { return readRows(); }');
  const { violations } = await checkExecution(root);
  expect(violations).toHaveLength(3);
  expect(violations[0]).toMatch(/kernel\/index.ts:3: .*invoke/);
  expect(violations[1]).toMatch(/pipeline\/index.ts:1: .*listOperations/);
  expect(violations[2]).toMatch(/wiki\/index.ts:1: .*transact/);
}));

test("only a complete primary key or a bounded source proves a paged result through a join", () => scratch(async root => {
  put(root, "src/kernel/ddl/index.ts", "const ddl = `CREATE TABLE records (world text, id text, PRIMARY KEY (world, id));`;");
  put(root, "src/api/read.ts", [
    "await sql`SELECT * FROM records WHERE world=${world} AND id=${id} FOR UPDATE`;",
    "await sql`SELECT * FROM records WHERE world=${world}`;",
    "await sql`WITH p AS (SELECT id FROM records LIMIT 5) SELECT * FROM p JOIN records r ON r.id=p.id AND r.world=${world}`;",
    "await sql`WITH p AS (SELECT id FROM records LIMIT 5) SELECT * FROM p JOIN records r ON r.id=p.id`;",
    "const query = sql`SELECT * FROM records`; await sql`SELECT count(*) FROM (${query}) v`; await query;",
    "await sql`SELECT count(*) OVER () FROM records`;",
  ].join("\n"));
  const { violations } = await checkExecution(root);
  expect(violations.map(v => v.split(":")[1])).toEqual(["2", "4", "5", "6"]);
}));

test("registered ops, local helpers, immutable lookups, tracked timers and pool entries pass", () => scratch(async root => {
  put(root, "src/kernel/ops.ts", [
    "function work(ctx: ActorWorkerCtx) { return ctx.signal; }",
    "export const read = defineSyncOp({ fn: work });",
    "export const write = defineAsyncOp({ fn: async (ctx: ActorWorkerCtx) => work(ctx) });",
    "const names = new Set(['a']); function add(names: Set<string>) { names.add('b'); }",
    "const text = 'new Worker(); setTimeout(f, 1);'; // readFileSync()",
    "const timers = new TrackedTimerRegistry(); timers.setTimeout(work, 10);",
    "class Lookup { weak = new WeakMap(); set = new WeakSet(); bounded = new BoundedLru() } const pool = new Lookup();",
    "async function run() { await Promise.resolve(); void Promise.resolve(); }",
    "const partial = sql`SELECT id FROM items`; await sql`WITH page AS (${partial}) SELECT * FROM page LIMIT ${size}`;",
    "await sql`SELECT count(*)::int AS n, max(rev) FROM items`; await sql`SELECT 1`;",
    "await sql`SELECT EXISTS(SELECT * FROM items)`; await sql`INSERT INTO kept SELECT * FROM items`;",
    "await sql`WITH v AS (SELECT * FROM items) SELECT count(*) FROM v`;",
    "await sql`SELECT * FROM t WHERE id=${id} LIMIT 1 FOR UPDATE`;",
  ].join("\n"));
  put(root, "src/kernel/index.ts", [
    'export * from "./ops";', "export const itemSchema = (s: string) => s;",
    "export function readOperations() { return { read: defineAsyncOp({ fn: async () => 1 }) }; }",
  ].join("\n"));
  put(root, "src/supervisor/ipc/index.ts", "setInterval(f, 1);");
  put(root, "src/supervisor/pools/terminal-pool.ts", 'new Worker("worker.js");');
  put(root, "src/supervisor/pools/blueprint-pool.ts", 'new Worker("worker.js");');
  put(root, "src/studio/index.tsx", "setTimeout(render, 10);");
  expect(await checkExecution(root)).toEqual({ checked: 6, violations: [] });
}));

if (hasFreeze) test("freeze is deterministic and detects modified, deleted and added files", () => scratch(async root => {
  const script = "scripts/check-legacy-freeze.ts";
  const manifest = join(root, "scripts/legacy-freeze-manifest.json");
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(ROOT, script), join(root, script));
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, script, ...args], { cwd: root });
  put(root, "tsconfig.json", JSON.stringify({ exclude: TOMBSTONED_LEGACY_PATHS.slice(1), include: ["src/*/future.ts"] }));
  const config = run("--check-config");
  expect(config.exitCode).toBe(1);
  expect(config.stderr.toString()).toContain("missing exclude: src/turn");
  expect(config.stderr.toString()).toContain("include src/*/future.ts reaches src/turn");
  put(root, "src/turn/z.txt", "z");
  put(root, "src/spindle-augment.ts", "first");
  expect(run().stderr.toString()).toContain("--write-manifest");
  expect(run("--write-manifest").exitCode).toBe(0);
  const before = readFileSync(manifest, "utf8");
  const data = JSON.parse(before);
  expect(data.fileCount).toBe(2);
  expect(Object.keys(data.files)).toEqual(["src/spindle-augment.ts", "src/turn/z.txt"]);
  expect(data.files["src/turn/z.txt"]).toBe(createHash("sha256").update("z").digest("hex"));
  expect(run("--write-manifest").exitCode).toBe(0);
  expect(readFileSync(manifest, "utf8")).toBe(before);
  expect(run().stdout.toString().trim()).toBe("check-legacy-freeze OK (2 files verified)");
  put(root, "src/turn/z.txt", "Z");
  rmSync(join(root, "src/spindle-augment.ts"));
  put(root, "src/ui/.hidden", "added");
  const diff = run();
  expect(diff.exitCode).toBe(1);
  for (const change of ["added src/ui/.hidden", "deleted src/spindle-augment.ts", "modified src/turn/z.txt"]) {
    expect(diff.stderr.toString()).toContain(change);
  }
}));
