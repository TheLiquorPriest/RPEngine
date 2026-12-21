#!/usr/bin/env bun
// CORE §§1.1–1.4 and CONTRACT §1.3. Check the whole source tree, even files
// that do not participate in the current server, worker or browser bundles.
import { join, resolve } from "node:path";
import { API, type Checker } from "typescript/unstable/async";
import * as ts from "typescript/unstable/ast";
import { TOMBSTONED_LEGACY_PATHS } from "./build";
import { localTarget, moduleSpecifier } from "./check-kernel-execution";

const ROOT = resolve(import.meta.dir, "..");
const harnessEntries = new Set(["rp-harness", "rp-harness/contracts", "rp-harness/helpers", "rp-harness/mcp",
  "rp-harness/sdk", "rp-harness/client", "rp-harness/ui", "rp-harness/package.json"]);
const migrationOwner = /^src\/(?:kernel\/(?:migrate|update)\/|api\/(?:cli\/|server\/(?:main|index)\.ts$))/;
const compiler = /^src\/kernel\/migrate\/legacy-compiler(?:\/|$)/;
// An implementation may depend on its own layer and the layers below it.
// Studio consumes wire types and the shared, browser-safe ViewSpec contracts.
const layers: Record<string,number> = {
  supervisor: 0, kernel: 1, macros: 1,
  minds: 2, wiki: 2, guidance: 2, blueprints: 2,
  pipeline: 3, ingestion: 3, api: 4,
};
const backendOnly = /^(?:node:|bun:|bun$|(?:postgres|quickjs-wasi)(?:\/|$))/;
const extensions = /\.[cm]?[jt]sx?$/;
const tombstones = new Set(TOMBSTONED_LEGACY_PATHS.map(prefix => prefix.replace(extensions, "")));

export type Report = (node: ts.Node, reason: string) => void;
type Inspect = (file: string, source: ts.SourceFile, report: Report, checker: Checker) => void | Promise<void>;

export function sourceFiles(root: string) {
  const files = new Bun.Glob("src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,css}").scanSync({ cwd: root, dot: true, onlyFiles: true });
  return [...files].sort();
}

// Both structural gates use the TypeScript 7 parser without loading library
// declarations, package graphs or any file outside the selected roots.
export async function inspectSources(root: string, files: string[], violations: string[], inspect: Inspect) {
  const code = files.filter(file => extensions.test(file));
  if (!code.length) return;
  const project = join(root, "tsconfig.guard.json");
  const text = JSON.stringify({ files: code, compilerOptions: {
    noLib: true, noResolve: true, types: [], jsx: "preserve", allowJs: true, noEmit: true,
  } });
  const api = new API({ cwd: root, fs: {
    fileExists: path => path === project || undefined,
    readFile: path => path === project ? text : undefined,
  } });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [project] });
    try {
      const active = snapshot.getProject(project);
      if (!active) throw new Error("Could not load the source project");
      for (const file of code) {
        const source = await active.program.getSourceFile(join(root, file));
        if (!source) throw new Error(file + ":1: missing TypeScript AST");
        await inspect(file, source, (node, reason) => {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          violations.push(file + ":" + line + ": " + reason);
        }, active.checker);
      }
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
}

function erased(node: ts.Node): boolean {
  if (ts.isImportTypeNode(node)) return true;
  if (ts.isExternalModuleReference(node)) return ts.isImportEqualsDeclaration(node.parent) && node.parent.isTypeOnly;
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause, names = clause?.namedBindings;
    return clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
      !clause?.name && !!names && ts.isNamedImports(names) && !!names.elements.length && names.elements.every(item => item.isTypeOnly);
  }
  if (ts.isExportDeclaration(node)) {
    const names = node.exportClause;
    return node.isTypeOnly || !!names && ts.isNamedExports(names) && !!names.elements.length && names.elements.every(item => item.isTypeOnly);
  }
  return false;
}

// The wire validator, HUD transport and deterministic sandbox primitives
// straddle bundles. Keep those edges closed to wildcard and dynamic imports.
function sharedContract(file:string,target:string,node:ts.Node) {
  const names = ts.isImportDeclaration(node) && !node.importClause?.name ? node.importClause?.namedBindings
    : ts.isExportDeclaration(node) ? node.exportClause : undefined;
  if (!names || !(ts.isNamedImports(names) || ts.isNamedExports(names)) || !names.elements.length) return false;
  const only=(...allowed:string[])=>names.elements.every(item=>allowed.includes((item.propertyName ?? item.name).text));
  const module=target.replace(/\/index$/,"");
  if (file.startsWith("src/studio/")) {
    if (module==="src/blueprints/viewspec/human-copy") return only("auditHumanCopy");
    if (module==="src/blueprints/viewspec") return names.elements.every(item=>item.isTypeOnly ||
      ["validateViewSpec","isPlainViewText","HOST_SLOT_ALLOWED_AUDIENCES","VIEW_SPEC_HOST_SLOTS","ScalarAmountSchema"]
        .includes((item.propertyName ?? item.name).text));
  }
  if (file==="src/api/hud/index.ts" && module==="src/studio/hud/proxy" && ts.isExportDeclaration(node))
    return only("spindleBackendHelper");
  if (file==="src/supervisor/pools/sandbox.ts") {
    if (module==="src/kernel/sovereignty/prng") return only("Xoshiro128StarStar");
    if (module==="src/kernel/types" && erased(node)) return only("BlueprintBudgetFault");
  }
  return false;
}

function checkImport(root: string, file: string, node: ts.Node, spec: string, report: Report) {
  const path = spec.replaceAll("\\", "/").replace(/^lumi-rp-engine\/src\//, "src/");
  if (/(^|\/)rp-harness([/?#]|$)/.test(path) && !harnessEntries.has(path)) {
    report(node, "use a named rp-harness entrypoint: " + spec);
  }
  const local = /^(?:[./#]|src\/|file:)/.test(path) ? localTarget(root, file, path) : undefined;
  const target = local?.replace(extensions, "") ?? "";
  if (tombstones.has(target.split("/", 2).join("/"))) {
    report(node, "tombstoned legacy import: " + spec);
  }
  if (compiler.test(target) && !migrationOwner.test(file)) report(node, "legacy compiler import outside migration: " + spec);
  const from = file.split("/")[1], to = target.startsWith("src/") ? target.split("/")[1] : "";
  if (sharedContract(file,target,node)) return;
  if (from === "studio" && !erased(node) &&
    (Object.hasOwn(layers,to) || file !== "src/studio/hud/backend.ts" && backendOnly.test(path))) {
    report(node, "server import in Studio: " + spec);
  }
  if (Object.hasOwn(layers,from) && (to === "studio" || Object.hasOwn(layers,to) && layers[to] > layers[from])) {
    report(node, "upward import from " + from + " to " + to + ": " + spec);
  }
}

function globalObject(expr: ts.Node) {
  const node = ts.skipOuterExpressions(expr);
  return ts.isIdentifier(node) && ["globalThis", "window", "global", "self"].includes(node.text);
}

function checkSpindle(node: ts.Node, bare: ts.Identifier[], report: Report) {
  const reason = "global spindle is restricted to src/studio/hud";
  if (ts.isElementAccessExpression(node) && globalObject(node.expression)
    && ts.isStringLiteralLikeNode(node.argumentExpression) && node.argumentExpression.text === "spindle") report(node, reason);
  if (ts.isBindingElement(node) && nameOfBinding(node) === "spindle") {
    const decl = node.parent.parent;
    if (ts.isVariableDeclaration(decl) && decl.initializer && globalObject(decl.initializer)) report(node, reason);
  }
  if (!ts.isIdentifier(node) || node.text !== "spindle") return;
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    if (globalObject(parent.expression)) report(node, reason);
  } else if (!ts.isBindingElement(parent) && !(ts.isPropertyAssignment(parent) && parent.name === node) && !ts.isPropertySignatureDeclaration(parent)
    && !ts.isImportSpecifier(parent) && !ts.isMethodDeclaration(parent) && !ts.isJsxAttribute(parent)) bare.push(node);
}

function nameOfBinding(binding: ts.BindingElement) {
  const name = binding.propertyName ?? binding.name;
  if (name && (ts.isIdentifier(name) || ts.isStringLiteralLikeNode(name))) return name.text;
}

export async function checkBoundaries(root = ROOT) {
  const files = sourceFiles(root).filter(file => extensions.test(file));
  const violations: string[] = [];
  await inspectSources(root, files, violations, async (file, source, report, checker) => {
    const bare: ts.Identifier[] = [];
    const hud = file.startsWith("src/studio/hud/");
    function visit(node: ts.Node) {
      const specifier = moduleSpecifier(node);
      if (specifier) {
        const spec = ts.skipOuterExpressions(specifier);
        if (ts.isStringLiteralLikeNode(spec)) checkImport(root, file, node, spec.text, report);
        else if (file !== "src/supervisor/planes/index.ts") report(node, "cannot check nonliteral import");
      }
      if (!hud) checkSpindle(node, bare, report);
      node.forEachChild(visit);
    }
    visit(source);
    // A locally bound value named spindle is independent of the host global.
    if (bare.length) {
      const symbols = await checker.getSymbolAtLocation(bare);
      for (const [i, symbol] of symbols.entries()) {
        const decl = await symbol?.valueDeclaration?.resolve();
        if (!decl || ts.isVariableDeclaration(decl) && ts.isVariableStatement(decl.parent.parent)
          && decl.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword)) {
          report(bare[i], "global spindle is restricted to src/studio/hud");
        }
      }
    }
  });
  return { checked: files.length, violations };
}

export async function runGate(name: string, check: () => Promise<{ checked: number; violations: string[] }>) {
  try {
    const { checked, violations } = await check();
    if (!checked) throw new Error("src:1: no matching source files");
    if (violations.length) throw new Error(violations.join("\n"));
    console.log(name + " OK (" + checked + " files checked, 0 violations)");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (import.meta.main) await runGate("check-boundaries", checkBoundaries);
