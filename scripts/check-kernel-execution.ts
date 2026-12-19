// CORE-LOGIC-SPEC §§1.1, 1.3–1.4. Inspect the ten active zones, independently
// of which entries happen to be reachable from the current application bundle.
import * as fs from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { API, type Checker } from "typescript/unstable/async";
import * as ts from "typescript/unstable/ast";

const ROOT = resolve(import.meta.dir, "..");
const ZONES = ["supervisor", "kernel", "macros", "minds", "pipeline", "wiki", "blueprints", "ingestion", "studio", "api"];
const OPERATIONS = new Set(["kernel", "macros", "minds", "pipeline", "wiki"]);
const CONTEXTS = ["ControlMainCtx", "ActorWorkerCtx", "TerminalWorkerCtx", "BlueprintHostCtx"];
const POOL = /^src\/supervisor\/pools\/(?:actor|terminal|blueprint)-pool\.ts$/;
const DEPTH_TWO = /^src\/supervisor\/pools\/(?:terminal|blueprint)-/;
const SHIM = /(?:^|[-_/.])(compat|shim|legacy-bridge)(?:[-_.]|$)/i;
const config = JSON.parse(fs.readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
const frozen: string[] = config.exclude.filter((p: string) => p.startsWith("src/"));

function localTarget(root: string, from: string, spec: string): string | undefined {
  const path = spec.startsWith("file:") ? fileURLToPath(spec) : spec.split(/[?#]/, 1)[0] || spec;
  const base = path.startsWith("src/") ? root : dirname(join(root, from));
  let target: string;
  try {
    target = Bun.resolveSync(path, base);
  } catch {
    if (!/^(?:\.|\/|src\/)/.test(path)) return;
    target = resolve(base, path);
  }
  return relative(root, target).split(sep).join("/").replace(/^src\/spindle-augment(?:\.js)?$/, "src/spindle-augment.ts");
}

function load(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node) && (ts.isImportExpression(node.expression)
    || ts.isIdentifier(node.expression) && node.expression.text === "require")) return node.arguments[0];
}

function member(node: ts.Node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLikeNode(node.argumentExpression)) return node.argumentExpression.text;
}

type Report = (node: ts.Node, message: string) => void;

// Resolve named, default and namespace bindings, including aliases and destructuring
// from require or await import. A method on an unrelated registry is not a raw timer.
function bindings(source: ts.SourceFile, report: Report) {
  const names = new Map<string, string>();
  const contexts = new Set(CONTEXTS);
  function nameOf(node: ts.Node): string {
    node = ts.skipOuterExpressions(node);
    if (ts.isIdentifier(node)) return names.get(node.text) ?? node.text;
    if (ts.isAwaitExpression(node)) return nameOf(node.expression);
    const module = load(node);
    if (module && ts.isStringLiteralLikeNode(module)) return moduleName(module.text);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const key = member(node);
      const obj = nameOf(node.expression);
      return key === "default" ? obj : obj + "." + key;
    }
    return "";
  }
  function moduleName(spec: string) {
    // Distinguish the timer module from e.g. a TrackedTimerRegistry named timers.
    const key = spec.replace(/^node:/, "");
    return /^timers(?:\/promises)?$/.test(key) ? "node:" + key : key;
  }
  function bind(module: string, key: string, local: string, node: ts.Node) {
    if (module === "fs" && key.endsWith("Sync")) report(node, "synchronous FS import: " + key);
    if (CONTEXTS.includes(key)) contexts.add(local);
    if (["fs", "node:timers", "node:timers/promises", "worker_threads", "globalThis", "global", "window", "bun"].includes(module)) {
      names.set(local, key === "default" ? module : module + "." + key);
    }
  }
  for (const stmt of source.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const module = moduleName(stmt.moduleSpecifier.text);
      const clause = stmt.importClause;
      if (clause?.name) bind(module, "default", clause.name.text, clause);
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) bind(module, "default", named.name.text, named);
      if (named && ts.isNamedImports(named)) {
        for (const item of named.elements) bind(module, (item.propertyName ?? item.name).text, item.name.text, item);
      }
    }
    if (ts.isImportEqualsDeclaration(stmt) && ts.isExternalModuleReference(stmt.moduleReference)) {
      const spec = stmt.moduleReference.expression;
      if (ts.isStringLiteral(spec)) names.set(stmt.name.text, moduleName(spec.text));
    }
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
      && /^(node:)?fs$/.test(stmt.moduleSpecifier.text) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const item of stmt.exportClause.elements) {
        const key = (item.propertyName ?? item.name).text;
        if (key.endsWith("Sync")) report(item, "synchronous FS re-export: " + key);
      }
    }
  }
  function collect(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const value = nameOf(node.initializer);
      if (ts.isIdentifier(node.name) && /^(?:fs|node:timers(?:\/promises)?|worker_threads|Worker|setInterval|setTimeout|globalThis|global|window|bun)(?:\.|$)/.test(value)) {
        names.set(node.name.text, value);
      }
      if (ts.isObjectBindingPattern(node.name)) {
        for (const part of node.name.elements) {
          if (!part.name || !ts.isIdentifier(part.name)) continue;
          const prop = part.propertyName ?? part.name;
          if (ts.isIdentifier(prop) || ts.isStringLiteral(prop)) bind(value, prop.text, part.name.text, part);
        }
      }
    }
    node.forEachChild(collect);
  }
  collect(source);
  return { nameOf, contexts };
}

function checkOperations(source: ts.SourceFile, contexts: Set<string>, report: Report) {
  const exported = new Set<string>();
  const aliases = new Map<string, ts.TypeNode>();
  const values = new Map<string, ts.Expression>();
  for (const stmt of source.statements) {
    if (ts.isTypeAliasDeclaration(stmt)) aliases.set(stmt.name.text, stmt.type);
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && !stmt.isTypeOnly
      && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const spec of stmt.exportClause.elements) if (!spec.isTypeOnly) exported.add((spec.propertyName ?? spec.name).text);
    }
    if (ts.isExportAssignment(stmt)) {
      const expr = ts.skipOuterExpressions(stmt.expression);
      if (ts.isIdentifier(expr)) exported.add(expr.text);
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        if (stmt.modifiers?.some(ts.isExportKeyword)) exported.add(decl.name.text);
        if (decl.initializer) values.set(decl.name.text, ts.skipOuterExpressions(decl.initializer));
      }
    }
  }
  for (const id of exported) {
    const value = values.get(id);
    if (value && ts.isIdentifier(value)) exported.add(value.text);
  }
  function isContext(type: ts.TypeNode | undefined, seen = new Set<string>()): boolean {
    if (!type) return false;
    if (ts.isParenthesizedTypeNode(type)) return isContext(type.type, seen);
    if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) return type.types.some(t => isContext(t, seen));
    if (ts.isImportTypeNode(type)) return !!type.qualifier && contexts.has(type.qualifier.getText(source).split(".").at(-1)!);
    if (!ts.isTypeReferenceNode(type)) return false;
    const key = ts.isQualifiedName(type.typeName) ? type.typeName.right.text : type.typeName.text;
    if (contexts.has(key)) return true;
    if (seen.has(key)) return false;
    return isContext(aliases.get(key), seen.add(key));
  }
  function raw(node: ts.Node) {
    if (!ts.isFunctionDeclaration(node) && !ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return;
    let annotation = ts.isVariableDeclaration(node.parent) ? node.parent.type : undefined;
    if (annotation && ts.isTypeReferenceNode(annotation)) annotation = aliases.get(annotation.typeName.getText(source));
    if (isContext(node.parameters[0]?.type) ||
        (annotation && ts.isFunctionTypeNode(annotation) && isContext(annotation.parameters[0]?.type))) {
      report(node, "exported Tier-0 operation requires defineSyncOp or defineAsyncOp");
    }
  }
  for (const stmt of source.statements) {
    if (ts.isFunctionDeclaration(stmt) && (stmt.modifiers?.some(ts.isExportKeyword) || stmt.name && exported.has(stmt.name.text))) raw(stmt);
    if (ts.isExportAssignment(stmt)) raw(ts.skipOuterExpressions(stmt.expression));
  }
  for (const [id, value] of values) if (exported.has(id)) raw(value);
}

async function checkFile(root: string, file: string, source: ts.SourceFile, checker: Checker, errors: string[]) {
  const zone = file.split("/")[1];
  const report: Report = (node, message) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    errors.push(file + ":" + line + ": " + message);
  };
  const { nameOf, contexts } = bindings(source, report);
  if (OPERATIONS.has(zone)) checkOperations(source, contexts, report);
  const caches = new Map<string, ts.Identifier>();
  if (OPERATIONS.has(zone) || zone === "api") {
    for (const stmt of source.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        const value = decl.initializer && ts.skipOuterExpressions(decl.initializer);
        if (value && ts.isNewExpression(value) && ts.isIdentifier(decl.name)
          && /^(?:globalThis\.)?(Map|Set)$/.test(nameOf(value.expression))) caches.set(decl.name.text, decl.name);
      }
    }
  }
  const mutations: ts.Identifier[] = [];
  function visit(node: ts.Node) {
    const module = load(node);
    if (module) {
      if (!ts.isStringLiteralLikeNode(module)) {
        if (file !== "src/supervisor/planes/index.ts") {
          report(node, "nonliteral import cannot be checked for quarantine or plane violations");
        }
      } else {
        const target = localTarget(root, file, module.text);
        if (target && frozen.some(prefix => target === prefix || target.startsWith(prefix + "/"))) {
          report(node, "quarantined legacy import: " + module.text);
        }
        if (target && DEPTH_TWO.test(file) && /^src\/(?:api(?:\/|$)|supervisor\/pools\/actor-pool(?:[./]|$))/.test(target)) {
          report(node, "Depth-2 import must be downward-only: " + module.text);
        }
      }
    }
    if (ts.isNewExpression(node) && !POOL.test(file) && /^(?:(?:globalThis|window|global|worker_threads|bun|Bun)\.)?Worker$/.test(nameOf(node.expression))) {
      report(node, "raw new Worker outside terminal or blueprint pool");
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (nameOf(node.expression) === "fs" && member(node)?.endsWith("Sync")) report(node, "synchronous FS: " + member(node));
    }
    if (ts.isCallExpression(node)) {
      const fn = ts.skipOuterExpressions(node.expression);
      const name = nameOf(fn);
      if (zone !== "studio" && file !== "src/supervisor/ipc/index.ts"
        && /^(?:(?:globalThis|window|global|node:timers(?:\/promises)?)\.)?set(?:Timeout|Interval)$/.test(name)) {
        report(node, "untracked timer: use TrackedTimerRegistry");
      }
      if (ts.isIdentifier(fn) && name.endsWith("Sync") && name in fs) report(node, "synchronous FS: " + name);
      if (ts.isPropertyAccessExpression(fn) || ts.isElementAccessExpression(fn)) {
        const obj = ts.skipOuterExpressions(fn.expression);
        if (ts.isIdentifier(obj) && caches.has(obj.text) && ["set", "add"].includes(member(fn) ?? "")) mutations.push(obj);
      }
    }
    node.forEachChild(visit);
  }
  visit(source);
  // Ask the compiler once per affected file so local variables shadowing an
  // immutable module lookup do not turn that table into a cache.
  if (mutations.length) {
    const symbols = await checker.getSymbolAtLocation(mutations.flatMap(node => [caches.get(node.text)!, node]));
    mutations.forEach((node, i) => {
      if (symbols[2 * i] === symbols[2 * i + 1]) report(node, "unbounded module cache " + node.text + ": use BoundedLru");
    });
  }
}

export async function checkExecution(root = ROOT) {
  const glob = new Bun.Glob("src/{" + ZONES.join(",") + "}/**/*.{ts,tsx}");
  const files = [...glob.scanSync({ cwd: root, dot: true, onlyFiles: true })].sort();
  const violations: string[] = [];
  for (const file of files) if (SHIM.test(file)) violations.push(file + ":1: shim or compatibility filename");
  if (!files.length) return { checked: 0, violations };

  // TypeScript 7 exposes the parser through its compiler service. Its
  // createSourceFile factory only assembles already parsed statements. Give
  // the parser exactly the files above, without loading tests or dependencies.
  const project = join(root, "tsconfig.kernel.json");
  const text = JSON.stringify({ compilerOptions: { noLib: true, noResolve: true, types: [] }, files });
  const api = new API({ cwd: root, fs: {
    fileExists: path => path === project || undefined,
    readFile: path => path === project ? text : undefined,
  } });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [project] });
    try {
      const active = snapshot.getProject(project);
      if (!active) throw new Error("could not load TypeScript project");
      for (const file of files) {
        const source = await active.program.getSourceFile(join(root, file));
        if (!source) throw new Error(file + ":1: missing TypeScript AST");
        await checkFile(root, file, source, active.checker, violations);
      }
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
  return { checked: files.length, violations };
}

if (import.meta.main) {
  try {
    const { checked, violations } = await checkExecution();
    if (violations.length) throw new Error(violations.join("\n"));
    console.log("check-kernel-execution OK (" + checked + " files checked, 0 violations)");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
