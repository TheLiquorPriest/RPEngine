// What keeps the `lumirpengine` CLI and the extension apart (the per-import rules are the `cli` zone in
// boundaries.test.ts): everything the CLI's core and its agent kit reach, import by import, stays
// clear of the frontend, the packs' UI and Preact, the backend, and the standalone server zones; the
// core reaches no tool code, so following the extension's kit changes everything but the transport
// (DESIGN §23); under Task 4.102 (`4.01-tasks.md`), the sole non-Node package edge in the CLI graph
// is `src/cli/mcp.ts` taking `pi-mcp`'s protocol layer from `rp-harness/pi` (zero packages in the
// agent kit, and only protocol-only `pi-mcp` code bundled into `dist/lumirpengine.js`, with zero
// external non-Node dependencies); and the built backend carries nothing the host's install scan
// refuses, so the CLI's Node imports never leak into it.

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

/** The sole non-Node package edge permitted in the CLI source graph (Task 4.102). */
const SOLE_CLI_PACKAGE_EDGE = { from: "src/cli/mcp.ts", spec: "rp-harness/pi" } as const;

/** The two documented dynamic kit loaders in the CLI core (DESIGN §23, test/removal/unread.tsv). */
const ALLOWED_CORE_UNREAD: readonly { from: string; expr: string }[] = [
  { from: "src/cli/main.ts", expr: "new URL(KIT_FILE, import.meta.url).href" },
  { from: "src/cli/follow.ts", expr: "`data:text/javascript;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(\"base64\")}`" },
];

/** The only `node_modules/` inputs `Bun.build` may read when bundling the CLI core (`src/cli/main.ts`). */
const ALLOWED_CORE_META_NODE_MODULES = new Set([
  "node_modules/rp-harness/src/pi.ts",
  "node_modules/@earendil-works/pi-mcp/dist/index.js",
  "node_modules/@earendil-works/pi-mcp/dist/protocol/jsonrpc.js",
  "node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
]);

/** The exact `node_modules/` modules that survive tree-shaking into `dist/lumirpengine.js` (protocol-only Pi). */
const EXPECTED_CORE_BUNDLE_NODE_MODULES = [
  "node_modules/@earendil-works/pi-mcp/dist/protocol/jsonrpc.js",
  "node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
] as const;

interface PackageEdge {
  from: string;
  spec: string;
  typeOnly: boolean;
  names: readonly string[];
}

interface UnreadEdge {
  from: string;
  line: number;
  expr: string;
}

interface ReachResult {
  files: string[];
  packageEdges: PackageEdge[];
  unread: UnreadEdge[];
}

/** The `pi-mcp` protocol export names re-exported by `rp-harness/src/pi.ts` (excludes `pi-durable/search` exports). */
function piMcpProtocolExports(): Set<string> {
  const piEntry = join(ROOT, "node_modules/rp-harness/src/pi.ts");
  const { loads } = scan(readFileSync(piEntry, "utf8"));
  const names = new Set<string>();
  for (const load of loads) {
    if (load.spec === "@earendil-works/pi-mcp") for (const name of load.names) if (name !== "*") names.add(name);
  }
  return names;
}

const PI_MCP_PROTOCOL_EXPORTS = piMcpProtocolExports();

/** Every module `entry` reaches by value or by type (or by value only), with exact package and dynamic-load edges. */
function reach(entry: string, options: { valuesOnly?: boolean; planted?: ReadonlyMap<string, string> } = {}): ReachResult {
  const valuesOnly = options.valuesOnly ?? false;
  const planted = options.planted ?? new Map<string, string>();
  const start = relative(ROOT, entry).split("\\").join("/");
  const there = (rel: string): boolean => planted.has(rel) || (existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isFile());
  const read = (rel: string): string => planted.get(rel) ?? readFileSync(join(ROOT, rel), "utf8");
  const seen = new Set<string>();
  const packageEdges: PackageEdge[] = [];
  const unread: UnreadEdge[] = [];
  const queue = [start];
  for (let rel = queue.pop(); rel !== undefined; rel = queue.pop()) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (!/\.tsx?$/.test(rel)) continue;
    const scanned = scan(read(rel));
    for (const item of scanned.unread) unread.push({ from: rel, line: item.line, expr: item.expr });
    for (const load of scanned.loads) {
      // A type import is erased: it bundles nothing.
      if (valuesOnly && load.typeOnly) continue;
      if (!load.spec.startsWith(".")) {
        packageEdges.push({ from: rel, spec: load.spec, typeOnly: load.typeOnly, names: load.names });
        continue;
      }
      const target = resolveSpec(rel, load.spec, there, ROOT);
      if (there(target)) queue.push(target);
    }
  }
  return { files: [...seen].sort(), packageEdges, unread };
}

/** Boundary violations in the CLI `core` or `kit` source graph. */
function graphViolations(kind: "core" | "kit", graph: ReachResult): string[] {
  const violations: string[] = [];
  if (graph.files.length === 0) violations.push(`${kind}: empty source graph`);
  for (const file of graph.files) {
    if (FORBIDDEN_LEGACY.test(file)) violations.push(`${kind}: forbidden legacy file ${file}`);
    if (FORBIDDEN_ZONES.test(file)) violations.push(`${kind}: forbidden standalone zone file ${file}`);
  }
  if (kind === "core") {
    const nodeEdges = graph.packageEdges.filter((e) => e.spec.startsWith("node:"));
    if (nodeEdges.length === 0) violations.push("core: expected node: imports in src/cli/main.ts");
    for (const edge of nodeEdges) {
      if (edge.from !== "src/cli/main.ts") violations.push(`core: unexpected node: import ${edge.from} -> ${edge.spec}`);
    }
    const nonNode = graph.packageEdges.filter((e) => !e.spec.startsWith("node:"));
    if (nonNode.length === 0) violations.push(`core: expected sole ${SOLE_CLI_PACKAGE_EDGE.from} -> ${SOLE_CLI_PACKAGE_EDGE.spec} edge`);
    for (const edge of nonNode) {
      if (edge.from !== SOLE_CLI_PACKAGE_EDGE.from || edge.spec !== SOLE_CLI_PACKAGE_EDGE.spec) {
        violations.push(`core: disallowed package edge ${edge.from} -> ${edge.spec}`);
        continue;
      }
      if (edge.names.length === 0 || edge.names.includes("*")) {
        violations.push(`core: wildcard or unnamed import on ${edge.from} -> ${edge.spec}`);
        continue;
      }
      for (const name of edge.names) {
        if (!PI_MCP_PROTOCOL_EXPORTS.has(name)) violations.push(`core: non-protocol symbol ${name} on ${edge.from} -> ${edge.spec}`);
      }
    }
    if (nonNode.filter((e) => e.from === SOLE_CLI_PACKAGE_EDGE.from && e.spec === SOLE_CLI_PACKAGE_EDGE.spec).length > 1) {
      violations.push(`core: expected exactly one ${SOLE_CLI_PACKAGE_EDGE.from} -> ${SOLE_CLI_PACKAGE_EDGE.spec} edge`);
    }
    for (const u of graph.unread) {
      if (!ALLOWED_CORE_UNREAD.some((ok) => ok.from === u.from && ok.expr === u.expr)) {
        violations.push(`core: unread dynamic load ${u.from}:${u.line} (${u.expr})`);
      }
    }
  } else {
    for (const edge of graph.packageEdges) violations.push(`kit: disallowed package edge ${edge.from} -> ${edge.spec}`);
    for (const u of graph.unread) violations.push(`kit: unread dynamic load ${u.from}:${u.line} (${u.expr})`);
  }
  return violations;
}

/** Module banners Bun emits in unminified bundles (`// <path>`), normalized relative to `ROOT`. */
function bundleBanners(js: string, baseDir: string): string[] {
  const out: string[] = [];
  for (const line of js.split("\n")) {
    const match = /^\/\/ (\S+\.(?:[cm]?[jt]sx?|json|md))$/.exec(line);
    if (match?.[1] === undefined) continue;
    out.push(relative(ROOT, resolve(baseDir, match[1])).split("\\").join("/"));
  }
  return out;
}

/** Inspects a built `core` (`dist/lumirpengine.js`) or `kit` (`dist/agent-kit.js`) bundle for actual contents and dependencies. */
function bundleViolations(kind: "core" | "kit", js: string, baseDir: string): { violations: string[]; banners: string[]; nodeModuleBanners: string[]; loads: string[] } {
  const violations: string[] = [];
  const banners = bundleBanners(js, baseDir);
  const nodeModuleBanners = [...new Set(banners.filter((b) => b.startsWith("node_modules/") || b.startsWith("../")))].sort();
  const scanned = scan(js);
  const loads = scanned.loads.map((l) => l.spec);

  if (banners.length === 0) violations.push(`${kind}: no module banners found in bundle`);
  for (const banner of banners) {
    if (FORBIDDEN_LEGACY.test(banner)) violations.push(`${kind}: forbidden legacy module bundled (${banner})`);
    if (FORBIDDEN_ZONES.test(banner)) violations.push(`${kind}: forbidden standalone zone module bundled (${banner})`);
  }

  if (kind === "core") {
    for (const required of ["src/cli/main.ts", "src/cli/mcp.ts", "src/cli/serve.ts"]) {
      if (!banners.includes(required)) violations.push(`core: expected bundled module ${required}`);
    }
    const expected = [...EXPECTED_CORE_BUNDLE_NODE_MODULES].sort();
    if (JSON.stringify(nodeModuleBanners) !== JSON.stringify(expected)) {
      violations.push(`core: bundled node_modules mismatch: got [${nodeModuleBanners.join(", ")}], expected [${expected.join(", ")}]`);
    }
    const nodeLoads = loads.filter((spec) => spec.startsWith("node:"));
    const externalLoads = loads.filter((spec) => !spec.startsWith("node:"));
    if (nodeLoads.length === 0) violations.push("core: expected node: runtime imports in bundle");
    for (const spec of externalLoads) violations.push(`core: external non-node package dependency in bundle (${spec})`);
    const allowedExprs = new Set(ALLOWED_CORE_UNREAD.map((u) => u.expr));
    for (const u of scanned.unread) {
      if (!allowedExprs.has(u.expr)) violations.push(`core: unexpected dynamic load in bundle at line ${u.line} (${u.expr})`);
    }
  } else {
    for (const required of ["src/cli/agent-kit.ts", "src/cli/local-engine.ts", "schemas/lre-world-v1.schema.json"]) {
      if (!banners.includes(required)) violations.push(`kit: expected bundled module ${required}`);
    }
    for (const mod of nodeModuleBanners) violations.push(`kit: unexpected node_modules bundled (${mod})`);
    for (const spec of loads) violations.push(`kit: external package dependency in bundle (${spec})`);
    for (const u of scanned.unread) violations.push(`kit: unexpected dynamic load in bundle at line ${u.line} (${u.expr})`);
  }

  return { violations, banners, nodeModuleBanners, loads };
}

describe("the CLI bundles", () => {
  const core = reach(join(SRC, "cli/main.ts"));
  const kit = reach(join(SRC, "cli/agent-kit.ts"));

  test("pi-mcp protocol allowlist is positively populated from rp-harness/src/pi.ts and excludes pi-durable search", () => {
    expect(PI_MCP_PROTOCOL_EXPORTS.size).toBeGreaterThan(0);
    expect(PI_MCP_PROTOCOL_EXPORTS.has("parseJsonRpcMessage")).toBe(true);
    expect(PI_MCP_PROTOCOL_EXPORTS.has("SUPPORTED_PROTOCOL_VERSIONS")).toBe(true);
    expect(PI_MCP_PROTOCOL_EXPORTS.has("rankDocuments")).toBe(false);
    expect(PI_MCP_PROTOCOL_EXPORTS.has("SearchDocument")).toBe(false);
  });

  test("reach no frontend, pack UI, backend or standalone zone code; core has only the sole mcp.ts -> rp-harness/pi protocol edge beside node:, and kit has zero packages", () => {
    expect(core.files.length).toBeGreaterThan(0);
    expect(kit.files.length).toBeGreaterThan(0);
    expect(graphViolations("core", core)).toEqual([]);
    expect(graphViolations("kit", kit)).toEqual([]);
    // Positive evidence of the exact sole non-Node edge on core, and zero package edges on kit.
    expect(core.packageEdges.filter((e) => !e.spec.startsWith("node:")).map(({ from, spec }) => ({ from, spec }))).toEqual([SOLE_CLI_PACKAGE_EDGE]);
    expect(core.packageEdges.filter((e) => e.spec.startsWith("node:")).length).toBeGreaterThan(0);
    expect(kit.packageEdges).toEqual([]);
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
    expect(coreValues.packageEdges.filter((e) => !e.spec.startsWith("node:")).map(({ from, spec }) => ({ from, spec }))).toEqual([SOLE_CLI_PACKAGE_EDGE]);
  });

  test("graph checking catches planted package leaks, non-protocol Pi symbols, forbidden zones, and dynamic imports", () => {
    // Another core file importing rp-harness/pi (by value or by type) is refused (no blanket allowance).
    const serveSrc = readFileSync(join(SRC, "cli/serve.ts"), "utf8");
    const leakInServe = reach(join(SRC, "cli/main.ts"), {
      valuesOnly: true,
      planted: new Map([["src/cli/serve.ts", `import { parseJsonRpcMessage } from "rp-harness/pi";\n${serveSrc}`]]),
    });
    expect(graphViolations("core", leakInServe)).toContain("core: disallowed package edge src/cli/serve.ts -> rp-harness/pi");
    const typeLeakInServe = reach(join(SRC, "cli/main.ts"), {
      planted: new Map([["src/cli/serve.ts", `import type { Tool } from "rp-harness/pi";\n${serveSrc}`]]),
    });
    expect(graphViolations("core", typeLeakInServe)).toContain("core: disallowed package edge src/cli/serve.ts -> rp-harness/pi");

    // Node built-ins outside src/cli/main.ts are refused.
    const nodeInServe = reach(join(SRC, "cli/main.ts"), {
      valuesOnly: true,
      planted: new Map([["src/cli/serve.ts", `import { readFileSync } from "node:fs";\n${serveSrc}`]]),
    });
    expect(graphViolations("core", nodeInServe)).toContain("core: unexpected node: import src/cli/serve.ts -> node:fs");

    // Importing a non-protocol symbol (pi-durable search) from rp-harness/pi in mcp.ts is refused.
    const mcpSrc = readFileSync(join(SRC, "cli/mcp.ts"), "utf8");
    const nonProtocol = reach(join(SRC, "cli/main.ts"), {
      valuesOnly: true,
      planted: new Map([["src/cli/mcp.ts", `import { rankDocuments } from "rp-harness/pi";\n${mcpSrc}`]]),
    });
    expect(graphViolations("core", nonProtocol)).toContain("core: non-protocol symbol rankDocuments on src/cli/mcp.ts -> rp-harness/pi");

    // Direct Pi or third-party imports in mcp.ts are refused.
    const directPi = reach(join(SRC, "cli/main.ts"), {
      valuesOnly: true,
      planted: new Map([["src/cli/mcp.ts", `import { McpClient } from "@earendil-works/pi-mcp";\n${mcpSrc}`]]),
    });
    expect(graphViolations("core", directPi)).toContain("core: disallowed package edge src/cli/mcp.ts -> @earendil-works/pi-mcp");

    // String-hidden dynamic imports are refused.
    const hidden = reach(join(SRC, "cli/main.ts"), {
      valuesOnly: true,
      planted: new Map([["src/cli/mcp.ts", `const p = "rp-harness/pi"; void import(p);\n${mcpSrc}`]]),
    });
    expect(graphViolations("core", hidden)).toContainEqual(expect.stringContaining("core: unread dynamic load src/cli/mcp.ts:"));

    // Forbidden legacy and standalone-zone imports are refused.
    const backendLeak = reach(join(SRC, "cli/main.ts"), {
      valuesOnly: true,
      planted: new Map([
        ["src/backend/planted.ts", "export const x = 1;"],
        ["src/cli/serve.ts", `import { x } from "../backend/planted";\n${serveSrc}`],
      ]),
    });
    expect(graphViolations("core", backendLeak)).toContain("core: forbidden legacy file src/backend/planted.ts");

    // Kit allows zero packages (not even rp-harness/pi or node:) and no standalone zone files.
    const localEngineSrc = readFileSync(join(SRC, "cli/local-engine.ts"), "utf8");
    const kitLeak = reach(join(SRC, "cli/agent-kit.ts"), {
      planted: new Map([
        ["src/app/planted.ts", "export const x = 1;"],
        ["src/cli/local-engine.ts", `import { parseJsonRpcMessage } from "rp-harness/pi";\nimport { readFileSync } from "node:fs";\nimport { x } from "../app/planted";\n${localEngineSrc}`],
      ]),
    });
    expect(graphViolations("kit", kitLeak)).toContain("kit: disallowed package edge src/cli/local-engine.ts -> rp-harness/pi");
    expect(graphViolations("kit", kitLeak)).toContain("kit: disallowed package edge src/cli/local-engine.ts -> node:fs");
    expect(graphViolations("kit", kitLeak)).toContain("kit: forbidden standalone zone file src/app/planted.ts");
  });

  test("actual Bun.build bundles hold only protocol-only Pi in core, zero external package dependencies, and zero packages in kit", async () => {
    const [coreBuild, kitBuild] = await Promise.all([
      Bun.build({ entrypoints: [join(SRC, "cli/main.ts")], target: "node", metafile: true }),
      Bun.build({ entrypoints: [join(SRC, "cli/agent-kit.ts")], target: "node", metafile: true }),
    ]);
    expect(coreBuild.success).toBe(true);
    expect(kitBuild.success).toBe(true);

    const norm = (inputs: Record<string, unknown>): string[] => Object.keys(inputs).map((k) => relative(ROOT, resolve(process.cwd(), k)).split("\\").join("/")).sort();
    const coreInputs = norm(coreBuild.metafile?.inputs ?? {});
    const kitInputs = norm(kitBuild.metafile?.inputs ?? {});

    expect(coreInputs).toEqual(expect.arrayContaining(["src/cli/main.ts", "src/cli/mcp.ts", ...ALLOWED_CORE_META_NODE_MODULES]));
    const coreNodeModules = coreInputs.filter((p) => p.startsWith("node_modules/") || p.startsWith("../"));
    expect(coreNodeModules.filter((p) => !ALLOWED_CORE_META_NODE_MODULES.has(p))).toEqual([]);

    expect(kitInputs).toEqual(expect.arrayContaining(["src/cli/agent-kit.ts", "src/cli/local-engine.ts", "schemas/lre-world-v1.schema.json"]));
    expect(kitInputs.filter((p) => p.startsWith("node_modules/") || p.startsWith("../"))).toEqual([]);

    const coreCheck = bundleViolations("core", await coreBuild.outputs[0]!.text(), process.cwd());
    expect(coreCheck.violations).toEqual([]);
    expect(coreCheck.nodeModuleBanners).toEqual([...EXPECTED_CORE_BUNDLE_NODE_MODULES]);
    expect(coreCheck.loads.length).toBeGreaterThan(0);

    const kitCheck = bundleViolations("kit", await kitBuild.outputs[0]!.text(), process.cwd());
    expect(kitCheck.violations).toEqual([]);
    expect(kitCheck.banners.length).toBeGreaterThan(0);
    expect(kitCheck.nodeModuleBanners).toEqual([]);
    expect(kitCheck.loads).toEqual([]);
  });

  test("bundle content checking refuses empty banners, non-protocol Pi modules, external package imports, and any kit packages", () => {
    expect(bundleViolations("core", "console.log(1);\n", ROOT).violations).toContain("core: no module banners found in bundle");
    expect(bundleViolations("kit", "console.log(1);\n", ROOT).violations).toContain("kit: no module banners found in bundle");

    const badCore = [
      'import { readFileSync } from "node:fs";',
      'import { McpClient } from "@earendil-works/pi-mcp";',
      "// src/cli/main.ts",
      "// src/cli/mcp.ts",
      "// src/cli/serve.ts",
      "// node_modules/@earendil-works/pi-mcp/dist/protocol/jsonrpc.js",
      "// node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
      "// node_modules/@earendil-works/pi-mcp/dist/client.js",
    ].join("\n");
    const coreRes = bundleViolations("core", badCore, ROOT);
    expect(coreRes.violations).toContainEqual(expect.stringContaining("core: bundled node_modules mismatch"));
    expect(coreRes.violations).toContain("core: external non-node package dependency in bundle (@earendil-works/pi-mcp)");

    const badKit = [
      'import "node:fs";',
      "// src/cli/agent-kit.ts",
      "// src/cli/local-engine.ts",
      "// schemas/lre-world-v1.schema.json",
      "// node_modules/@earendil-works/pi-mcp/dist/protocol/types.js",
    ].join("\n");
    const kitRes = bundleViolations("kit", badKit, ROOT);
    expect(kitRes.violations).toContain("kit: unexpected node_modules bundled (node_modules/@earendil-works/pi-mcp/dist/protocol/types.js)");
    expect(kitRes.violations).toContain("kit: external package dependency in bundle (node:fs)");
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
  const coreCheck = bundleViolations("core", coreJs, ROOT);
  expect(coreCheck.violations).toEqual([]);
  expect(coreCheck.nodeModuleBanners).toEqual([...EXPECTED_CORE_BUNDLE_NODE_MODULES]);
});

test.skipIf(!existsSync(join(ROOT, "dist/agent-kit.js")))("the built agent kit bundles zero packages and no external dependencies", () => {
  const kitJs = readFileSync(join(ROOT, "dist/agent-kit.js"), "utf8");
  const kitCheck = bundleViolations("kit", kitJs, ROOT);
  expect(kitCheck.violations).toEqual([]);
  expect(kitCheck.banners.length).toBeGreaterThan(0);
  expect(kitCheck.nodeModuleBanners).toEqual([]);
  expect(kitCheck.loads).toEqual([]);
});
