// What keeps the `lumirpengine` CLI and the extension apart (the per-import rules are the `cli` zone in
// boundaries.test.ts): everything the CLI's core and its agent kit reach, import by import, stays
// clear of the frontend, the packs' UI and Preact, the backend, and the standalone server zones; the
// core reaches no tool code, so following the extension's kit changes everything but the transport
// (DESIGN §23); under Task 4.102 (`4.01-tasks.md`), the sole non-Node package edge in the CLI graph
// is `src/cli/mcp.ts` taking `pi-mcp`'s protocol layer from `rp-harness/pi` (zero packages in the
// agent kit, protocol-only `pi-mcp` code bundled into `dist/lumirpengine.js`, and zero external
// non-Node dependencies); and the built backend carries nothing the host's install scan refuses.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { NEW_ZONES } from "./removal/fates";
import { resolveSpec, scan } from "./removal/imports";

const ROOT = resolve(import.meta.dir, "..");
const SRC = join(ROOT, "src");

const FORBIDDEN_LEGACY = /^src\/(frontend|backend|worker)\/|^src\/packs\/[^/]+\/ui\/|^src\/(frontend|backend)\.tsx?$/;
const FORBIDDEN_ZONES = new RegExp(`^src/(?:${NEW_ZONES.join("|")})/`);
const CORE_FORBIDDEN_VALUES = /^(docs|schemas)\/|^src\/(engine|packs)\/|^src\/cli\/(tools|live|offline|texts|commands|agent-kit|local-engine)\.ts$/;

/** Sole non-Node package edge permitted in the CLI source graph (`rp-harness/mcp`). */
const SOLE_EDGE = { from: "src/cli/mcp.ts", spec: "rp-harness/mcp" } as const;

/** Explicit `pi-mcp` protocol surface `src/cli/mcp.ts` may import from `rp-harness/mcp`. */
const ALLOWED_MCP_PROTOCOL_EXPORTS = new Set([
  "isJsonRpcRequest", "JSON_RPC_ERROR_CODES", "McpError", "parseJsonRpcMessage", "SUPPORTED_PROTOCOL_VERSIONS",
  "CallToolResult", "InitializeParams", "InitializeResult", "JsonRpcErrorResponse", "JsonRpcId",
  "JsonRpcMessage", "JsonRpcNotification", "JsonRpcSuccessResponse", "ListToolsResult", "Tool", "ToolAnnotations",
]);

/** The two documented dynamic kit loaders in the CLI core (DESIGN §23, test/removal/unread.tsv). */
const ALLOWED_CORE_UNREAD: readonly { from: string; expr: string }[] = [
  { from: "src/cli/main.ts", expr: "new URL(KIT_FILE, import.meta.url).href" },
  { from: "src/cli/follow.ts", expr: "`data:text/javascript;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(\"base64\")}`" },
];

const ALLOWED_CORE_META_NODE_MODULES = new Set([
  "node_modules/rp-harness/src/protocols/mcp/index.ts",
  "node_modules/@earendil-works/pi-mcp/dist/index.js",
  "node_modules/@earendil-works/pi-mcp/dist/protocol/jsonrpc.js",
  "node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
]);

const EXPECTED_CORE_BUNDLE_NODE_MODULES = [
  "node_modules/@earendil-works/pi-mcp/dist/protocol/jsonrpc.js",
  "node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
] as const;

type BundleKind = "core" | "kit";
interface ReachResult {
  files: string[];
  packageEdges: { from: string; spec: string; names: readonly string[] }[];
  unread: { from: string; line: number; expr: string }[];
}

const normRel = (base: string, target: string): string => relative(ROOT, resolve(base, target)).split("\\").join("/");
const isExternalPath = (p: string): boolean => p.startsWith("node_modules/") || p.startsWith("../");

/** Every module `entry` reaches by value or by type (or by value only), with exact package and dynamic-load edges. */
function reach(entry: string, options: { valuesOnly?: boolean; planted?: ReadonlyMap<string, string> } = {}): ReachResult {
  const valuesOnly = options.valuesOnly ?? false;
  const planted = options.planted ?? new Map<string, string>();
  const there = (rel: string): boolean => planted.has(rel) || (existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isFile());
  const read = (rel: string): string => planted.get(rel) ?? readFileSync(join(ROOT, rel), "utf8");
  const seen = new Set<string>();
  const packageEdges: ReachResult["packageEdges"] = [];
  const unread: ReachResult["unread"] = [];
  const queue = [relative(ROOT, entry).split("\\").join("/")];
  for (let rel = queue.pop(); rel !== undefined; rel = queue.pop()) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (!/\.tsx?$/.test(rel)) continue;
    const scanned = scan(read(rel));
    for (const item of scanned.unread) unread.push({ from: rel, line: item.line, expr: item.expr });
    for (const load of scanned.loads) {
      if (valuesOnly && load.typeOnly) continue;
      if (!load.spec.startsWith(".")) {
        packageEdges.push({ from: rel, spec: load.spec, names: load.names });
        continue;
      }
      const target = resolveSpec(rel, load.spec, there, ROOT);
      if (there(target)) queue.push(target);
    }
  }
  return { files: [...seen].sort(), packageEdges, unread };
}

/** Boundary violations in the CLI `core` or `kit` source graph (fails on empty graphs and missing expected edges). */
function graphViolations(kind: BundleKind, graph: ReachResult): string[] {
  const out: string[] = [];
  if (graph.files.length === 0) out.push(`${kind}: empty source graph`);
  for (const file of graph.files) {
    if (FORBIDDEN_LEGACY.test(file)) out.push(`${kind}: forbidden legacy file ${file}`);
    if (FORBIDDEN_ZONES.test(file)) out.push(`${kind}: forbidden standalone zone file ${file}`);
  }
  if (kind === "kit") {
    for (const e of graph.packageEdges) out.push(`kit: disallowed package edge ${e.from} -> ${e.spec}`);
    for (const u of graph.unread) out.push(`kit: unread dynamic load ${u.from}:${u.line} (${u.expr})`);
    return out;
  }
  const nodeEdges = graph.packageEdges.filter((e) => e.spec.startsWith("node:"));
  if (nodeEdges.length === 0) out.push("core: expected node: imports in src/cli/main.ts");
  for (const e of nodeEdges) if (e.from !== "src/cli/main.ts") out.push(`core: unexpected node: import ${e.from} -> ${e.spec}`);
  const nonNode = graph.packageEdges.filter((e) => !e.spec.startsWith("node:"));
  const sole = nonNode.filter((e) => e.from === SOLE_EDGE.from && e.spec === SOLE_EDGE.spec);
  if (sole.length !== 1) out.push(`core: expected exactly one ${SOLE_EDGE.from} -> ${SOLE_EDGE.spec} edge, got ${sole.length}`);
  for (const e of nonNode) {
    if (e.from !== SOLE_EDGE.from || e.spec !== SOLE_EDGE.spec) {
      out.push(`core: disallowed package edge ${e.from} -> ${e.spec}`);
    } else if (e.names.length === 0 || e.names.includes("*")) {
      out.push(`core: wildcard or unnamed import on ${e.from} -> ${e.spec}`);
    } else {
      for (const name of e.names) if (!ALLOWED_MCP_PROTOCOL_EXPORTS.has(name)) out.push(`core: non-protocol symbol ${name} on ${e.from} -> ${e.spec}`);
    }
  }
  for (const u of graph.unread) {
    if (!ALLOWED_CORE_UNREAD.some((ok) => ok.from === u.from && ok.expr === u.expr)) out.push(`core: unread dynamic load ${u.from}:${u.line} (${u.expr})`);
  }
  return out;
}

/** Inspects a built `core` or `kit` bundle for module banners, bundled `node_modules/`, external loads, and dynamic loads. */
function bundleViolations(kind: BundleKind, js: string, baseDir: string): string[] {
  const out: string[] = [];
  const banners: string[] = [];
  for (const line of js.split("\n")) {
    const match = /^\/\/ (\S+\.(?:[cm]?[jt]sx?|json|md))$/.exec(line);
    if (match?.[1] !== undefined) banners.push(normRel(baseDir, match[1]));
  }
  const bundledDeps = [...new Set(banners.filter(isExternalPath))].sort();
  const scanned = scan(js);
  const loads = scanned.loads.map((l) => l.spec);

  if (banners.length === 0) out.push(`${kind}: no module banners found in bundle`);
  for (const banner of banners) {
    if (FORBIDDEN_LEGACY.test(banner)) out.push(`${kind}: forbidden legacy module bundled (${banner})`);
    if (FORBIDDEN_ZONES.test(banner)) out.push(`${kind}: forbidden standalone zone module bundled (${banner})`);
  }

  const required = kind === "core" ? ["src/cli/main.ts", "src/cli/mcp.ts", "src/cli/serve.ts"] : ["src/cli/agent-kit.ts", "src/cli/local-engine.ts", "schemas/lre-world-v1.schema.json"];
  for (const mod of required) if (!banners.includes(mod)) out.push(`${kind}: expected bundled module ${mod}`);

  if (kind === "core") {
    const expected = [...EXPECTED_CORE_BUNDLE_NODE_MODULES].sort();
    if (JSON.stringify(bundledDeps) !== JSON.stringify(expected)) out.push(`core: bundled node_modules mismatch: got [${bundledDeps.join(", ")}], expected [${expected.join(", ")}]`);
    if (!loads.some((spec) => spec.startsWith("node:"))) out.push("core: expected node: runtime imports in bundle");
    for (const spec of loads) if (!spec.startsWith("node:")) out.push(`core: external non-node package dependency in bundle (${spec})`);
    const allowedExprs = new Set(ALLOWED_CORE_UNREAD.map((u) => u.expr));
    for (const u of scanned.unread) if (!allowedExprs.has(u.expr)) out.push(`core: unexpected dynamic load in bundle at line ${u.line} (${u.expr})`);
  } else {
    for (const mod of bundledDeps) out.push(`kit: unexpected node_modules bundled (${mod})`);
    for (const spec of loads) out.push(`kit: external package dependency in bundle (${spec})`);
    for (const u of scanned.unread) out.push(`kit: unexpected dynamic load in bundle at line ${u.line} (${u.expr})`);
  }
  return out;
}

/** Shared assertion for both `core` and `kit` bundles (used for in-memory `Bun.build` and on-disk `dist/`). */
function assertBundles(coreJs: string, kitJs: string, baseDir: string): void {
  expect(bundleViolations("core", coreJs, baseDir)).toEqual([]);
  expect(bundleViolations("kit", kitJs, baseDir)).toEqual([]);
}

describe("the CLI bundles", () => {
  const core = reach(join(SRC, "cli/main.ts"));
  const kit = reach(join(SRC, "cli/agent-kit.ts"));

  test("reach no frontend, pack UI, backend or standalone zone code; core has only the sole mcp.ts -> rp-harness/mcp protocol edge beside node:, and kit has zero packages", () => {
    expect(graphViolations("core", core)).toEqual([]);
    expect(graphViolations("kit", kit)).toEqual([]);
  });

  test("the kit bundles the engine on this machine, and the docs and schemas it serves", () => {
    expect(kit.files).toContain("src/cli/local-engine.ts");
    for (const doc of ["AGENT-GUIDE", "REFERENCE", "EXPRESSIONS", "RECIPES", "DESIGN", "USER-GUIDE"]) expect(kit.files).toContain(`docs/${doc}.md`);
    expect(kit.files).toContain("schemas/lre-world-v1.schema.json");
  });

  test("the core bundles no tool, doc, schema or engine: the transport, the sign-in, the connection and the kit loader", () => {
    const coreValues = reach(join(SRC, "cli/main.ts"), { valuesOnly: true });
    expect(coreValues.files.filter((f) => CORE_FORBIDDEN_VALUES.test(f))).toEqual([]);
    expect(coreValues.files).toEqual(expect.arrayContaining(["src/cli/mcp.ts", "src/cli/connection.ts", "src/cli/credentials.ts", "src/cli/follow.ts", "src/cli/serve.ts"]));
    expect(graphViolations("core", coreValues)).toEqual([]);
  });

  test("graph checking catches planted package leaks, non-protocol Pi symbols, forbidden zones, and dynamic imports", () => {
    const read = (rel: string): string => readFileSync(join(SRC, rel), "utf8");
    const cases: { kind: BundleKind; entry: string; planted: Map<string, string>; expected: (string | ReturnType<typeof expect.stringContaining>)[] }[] = [
      {
        kind: "core",
        entry: join(SRC, "cli/main.ts"),
        planted: new Map([
          ["src/backend/planted.ts", "export const x = 1;"],
          ["src/cli/serve.ts", `import { parseJsonRpcMessage } from "rp-harness/mcp";\nimport { readFileSync } from "node:fs";\nimport { x } from "../backend/planted";\n${read("cli/serve.ts")}`],
          ["src/cli/connection.ts", `import type { Tool } from "rp-harness/mcp";\n${read("cli/connection.ts")}`],
          ["src/cli/mcp.ts", `import { rankDocuments } from "rp-harness/mcp";\nimport { McpClient } from "@earendil-works/pi-mcp";\nconst p = "rp-harness/mcp"; void import(p);\n${read("cli/mcp.ts")}`],
        ]),
        expected: [
          "core: disallowed package edge src/cli/serve.ts -> rp-harness/mcp",
          "core: disallowed package edge src/cli/connection.ts -> rp-harness/mcp",
          "core: unexpected node: import src/cli/serve.ts -> node:fs",
          "core: forbidden legacy file src/backend/planted.ts",
          "core: non-protocol symbol rankDocuments on src/cli/mcp.ts -> rp-harness/mcp",
          "core: disallowed package edge src/cli/mcp.ts -> @earendil-works/pi-mcp",
          expect.stringContaining("core: unread dynamic load src/cli/mcp.ts:"),
        ],
      },
      {
        kind: "kit",
        entry: join(SRC, "cli/agent-kit.ts"),
        planted: new Map([
          ["src/app/planted.ts", "export const x = 1;"],
          ["src/cli/local-engine.ts", `import { parseJsonRpcMessage } from "rp-harness/pi";\nimport { readFileSync } from "node:fs";\nimport { x } from "../app/planted";\nconst p = "x"; void import(p);\n${read("cli/local-engine.ts")}`],
        ]),
        expected: [
          "kit: disallowed package edge src/cli/local-engine.ts -> rp-harness/pi",
          "kit: disallowed package edge src/cli/local-engine.ts -> node:fs",
          "kit: forbidden standalone zone file src/app/planted.ts",
          expect.stringContaining("kit: unread dynamic load src/cli/local-engine.ts:"),
        ],
      },
    ];
    for (const c of cases) {
      const violations = graphViolations(c.kind, reach(c.entry, { planted: c.planted }));
      for (const hit of c.expected) expect(violations).toContainEqual(hit);
    }
  });

  test("real Bun.build bundles hold only protocol-only Pi in core, zero external package dependencies, and zero packages in kit", async () => {
    const [coreBuild, kitBuild] = await Promise.all([
      Bun.build({ entrypoints: [join(SRC, "cli/main.ts")], target: "node", metafile: true }),
      Bun.build({ entrypoints: [join(SRC, "cli/agent-kit.ts")], target: "node", metafile: true }),
    ]);
    expect(coreBuild.success).toBe(true);
    expect(kitBuild.success).toBe(true);

    const coreInputs = Object.keys(coreBuild.metafile?.inputs ?? {}).map((k) => normRel(process.cwd(), k)).sort();
    const kitInputs = Object.keys(kitBuild.metafile?.inputs ?? {}).map((k) => normRel(process.cwd(), k)).sort();
    expect(coreInputs).toEqual(expect.arrayContaining(["src/cli/main.ts", "src/cli/mcp.ts", ...ALLOWED_CORE_META_NODE_MODULES]));
    expect(coreInputs.filter(isExternalPath).filter((p) => !ALLOWED_CORE_META_NODE_MODULES.has(p))).toEqual([]);
    expect(kitInputs).toEqual(expect.arrayContaining(["src/cli/agent-kit.ts", "src/cli/local-engine.ts", "schemas/lre-world-v1.schema.json"]));
    expect(kitInputs.filter(isExternalPath)).toEqual([]);

    assertBundles(await coreBuild.outputs[0]!.text(), await kitBuild.outputs[0]!.text(), process.cwd());
  });

  test("bundle checking refuses empty banners, non-protocol Pi modules, external package imports, and any kit packages", () => {
    const cases: { kind: BundleKind; js: string; expected: (string | ReturnType<typeof expect.stringContaining>)[] }[] = [
      { kind: "core", js: "console.log(1);\n", expected: ["core: no module banners found in bundle"] },
      { kind: "kit", js: "console.log(1);\n", expected: ["kit: no module banners found in bundle"] },
      {
        kind: "core",
        js: [
          'import { readFileSync } from "node:fs";',
          'import { McpClient } from "@earendil-works/pi-mcp";',
          "// src/cli/main.ts", "// src/cli/mcp.ts", "// src/cli/serve.ts",
          "// node_modules/@earendil-works/pi-mcp/dist/protocol/jsonrpc.js",
          "// node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
          "// node_modules/@earendil-works/pi-mcp/dist/client.js",
        ].join("\n"),
        expected: [
          expect.stringContaining("core: bundled node_modules mismatch"),
          "core: external non-node package dependency in bundle (@earendil-works/pi-mcp)",
        ],
      },
      {
        kind: "kit",
        js: [
          'import "node:fs";',
          "// src/cli/agent-kit.ts", "// src/cli/local-engine.ts", "// schemas/lre-world-v1.schema.json",
          "// node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
        ].join("\n"),
        expected: [
          "kit: unexpected node_modules bundled (node_modules/@earendil-works/pi-mcp/dist/protocol/types.js)",
          "kit: external package dependency in bundle (node:fs)",
        ],
      },
    ];
    for (const c of cases) {
      const violations = bundleViolations(c.kind, c.js, ROOT);
      for (const hit of c.expected) expect(violations).toContainEqual(hit);
    }
  });
});

test.skipIf(!existsSync(join(ROOT, "dist/backend.js")))("the built backend has nothing the host's install scan refuses", () => {
  const js = readFileSync(join(ROOT, "dist/backend.js"), "utf8");
  // `process.env` is refused too: the build defines the build id and the kit's hash into the backend, and none may be left to read.
  for (const word of ["node:fs", "child_process", "node:net", "worker_threads", "lumirpengine login", "process.env"]) expect({ word, found: js.includes(word) }).toEqual({ word, found: false });
});

test.skipIf(!existsSync(join(ROOT, "dist/lumirpengine.js")))("the built CLI starts with its shebang, so `npx` and the bin link can run it", () => {
  const coreJs = readFileSync(join(ROOT, "dist/lumirpengine.js"), "utf8");
  expect(coreJs.startsWith("#!/usr/bin/env node\n")).toBe(true);
  assertBundles(coreJs, readFileSync(join(ROOT, "dist/agent-kit.js"), "utf8"), ROOT);
});
