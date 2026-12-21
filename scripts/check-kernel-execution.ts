// CORE-LOGIC-SPEC §§1.1, 1.3–1.4. Inspect all active zones, independently
// of which entries happen to be reachable from the current application bundle.
import * as fs from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { API, SignatureKind, SymbolFlags, type Checker, type Symbol as TsSymbol, type Type } from "typescript/unstable/async";
import * as ts from "typescript/unstable/ast";

const ROOT = resolve(import.meta.dir, "..");
const ZONES = ["supervisor", "kernel", "macros", "minds", "pipeline", "wiki", "blueprints", "ingestion", "guidance", "studio", "api"];
const OPERATIONS = new Set(["kernel", "macros", "minds", "pipeline", "wiki", "guidance"]);
const CONTEXTS = ["ExecCtxBase", "ControlMainCtx", "ActorWorkerCtx", "TerminalWorkerCtx", "BlueprintHostCtx"];
const POOL = /^src\/supervisor\/pools\/(?:actor|terminal|blueprint)-pool\.ts$/;
const DEPTH_TWO = /^src\/supervisor\/pools\/(?:terminal|blueprint)-/;
const SHIM = /(?:^|[-_/.])(compat|shim|legacy-bridge)(?:[-_.]|$)/i;
const config = JSON.parse(fs.readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
const frozen: string[] = config.exclude.filter((p: string) => p.startsWith("src/"));

export function localTarget(root: string, from: string, spec: string): string | undefined {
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

export function moduleSpecifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (!ts.isCallExpression(node)) return;
  const callee = ts.skipOuterExpressions(node.expression);
  if (ts.isImportExpression(callee) || ts.isIdentifier(callee) && callee.text === "require") return node.arguments[0];
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "resolve"
    && (ts.isMetaProperty(callee.expression) || ts.isIdentifier(callee.expression) && callee.expression.text === "require")) {
    return node.arguments[0];
  }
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
    const module = moduleSpecifier(node);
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


async function target(checker: Checker, symbol?: TsSymbol) {
  return symbol && symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

function definesOperations(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) {
    const callee = ts.skipOuterExpressions(node.expression);
    if (/^define(Sync|Async)Op$/.test(ts.isIdentifier(callee) ? callee.text : member(callee) ?? "")) return true;
  }
  return !!node.forEachChild(definesOperations);
}

// Follow named aliases and export-star edges to the original value, without
// treating type-only exports of transaction helpers as runtime entrypoints.
async function checkBarrel(source: ts.SourceFile, checker: Checker, report: Report) {
  async function check(node: ts.Node, symbols: readonly (TsSymbol | undefined)[]) {
    const raw: string[] = [];
    for (const entry of symbols) {
      if (!entry) continue;
      if (entry.declarations[0]?.kind === ts.SyntaxKind.ExportSpecifier) {
        const spec = await entry.declarations[0].resolve();
        if (spec && ts.isExportSpecifier(spec) && (spec.isTypeOnly ||
          ts.isExportDeclaration(spec.parent.parent) && spec.parent.parent.isTypeOnly)) continue;
      }
      const origin = await target(checker, entry);
      if (!origin?.valueDeclaration || origin.flags & SymbolFlags.Class) continue;
      const name = origin.name;
      const type = await checker.getTypeOfSymbol(origin);
      if (!type) continue;
      const signatures = await checker.getSignaturesOfType(type, SignatureKind.Call);
      if (signatures.length) {
        if (name.endsWith("Operations")) {
          const decl = await origin.valueDeclaration.resolve();
          if (decl && definesOperations(decl)) continue;
        }
        if (/^(?:deriveDeterministicSeed|makeApiError)$|(?:Schema|Validator)$|^validate[A-Z]/.test(name)
          && !await isPromise(checker, await checker.getReturnTypeOfSignature(signatures[0]))) continue;
      } else {
        if (!await checker.getPropertyOfType(type, "fn") || !await checker.getPropertyOfType(type, "plane")) continue;
        const decl = await origin.valueDeclaration.resolve();
        const value = decl && (ts.isVariableDeclaration(decl) ? decl.initializer : ts.isExportAssignment(decl) ? decl.expression : undefined);
        const init = value && ts.skipOuterExpressions(value);
        if (init && ts.isCallExpression(init)) {
          const define = await target(checker, await checker.getSymbolAtLocation(init.expression));
          if (define && /^define(Sync|Async)Op$/.test(define.name)) continue;
        }
      }
      raw.push(entry.name);
    }
    if (raw.length) report(node, "exported Tier-0 operation requires defineSyncOp or defineAsyncOp: " + raw.join(", "));
  }
  for (const stmt of source.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        const names = stmt.exportClause.elements.filter(e => !e.isTypeOnly).map(e => e.name);
        if (names.length) await check(stmt, await checker.getSymbolAtLocation(names));
      } else if (stmt.moduleSpecifier) {
        const module = await checker.getSymbolAtLocation(stmt.moduleSpecifier);
        if (module) await check(stmt, (await checker.getExportsOfModule(module)).filter(s => s.name !== "default" || stmt.exportClause));
      }
    } else if (ts.isVariableStatement(stmt) && stmt.modifiers?.some(ts.isExportKeyword)) {
      await check(stmt, await checker.getSymbolAtLocation(stmt.declarationList.declarations.map(d => d.name)));
    } else if (ts.isFunctionDeclaration(stmt) && stmt.modifiers?.some(ts.isExportKeyword) && stmt.name) {
      await check(stmt, [await checker.getSymbolAtLocation(stmt.name)]);
    } else if (ts.isExportAssignment(stmt) || ts.isFunctionDeclaration(stmt) && !stmt.name) {
      const module = await checker.getSymbolAtLocation(source);
      if (module) await check(stmt, [await checker.getMemberInModuleExports(module, "default")]);
    }
  }
}

async function hasRawCollection(type: Type | undefined): Promise<boolean> {
  if (!type) return false;
  if (type.isUnionType()) return (await Promise.all((await type.getTypes()).map(hasRawCollection))).some(Boolean);
  const name = (await type.getSymbol())?.name;
  return name === "Map" || name === "Set";
}

async function checkSingleton(checker: Checker, expr: ts.NewExpression, name: ts.Identifier, report: Report) {
  const instance = await checker.getTypeAtLocation(expr);
  if (!instance) return;
  const cls = (await instance.getSymbol())?.name;
  if (!cls || ["BoundedLru", "TrackedTimerRegistry", "WeakMap", "WeakSet"].includes(cls)) return;
  // The instance type includes inherited fields and ECMAScript private names,
  // including fields initialized in a constructor in another module.
  const fields = await checker.getPropertiesOfType(instance);
  if (!fields.length) return;
  const types = await checker.getTypeOfSymbol(fields);
  if ((await Promise.all(types.map(hasRawCollection))).some(Boolean)) {
    report(name, "unbounded module cache " + name.text + " (" + cls + "): use BoundedLru");
  }
}

async function isPromise(checker: Checker, type?: Type): Promise<boolean> {
  if (!type) return false;
  if (type.isUnionType()) {
    for (const part of await type.getTypes()) if (await isPromise(checker, part)) return true;
    return false;
  }
  if (!type.isObjectType() && !type.isIntersectionType()) return false;
  const then = await checker.getPropertyOfType(type, "then");
  const callable = then && await checker.getTypeOfSymbol(then);
  return !!callable && (await checker.getSignaturesOfType(callable, SignatureKind.Call)).length > 0;
}

// Get keys from the same DDL that PostgreSQL executes. A branch_id, for
// example, does not prove a single row without the rest of its composite key.
function primaryKeys(root: string) {
  const keys = new Map<string, string[]>();
  const files = new Bun.Glob("src/kernel/ddl/**/*.ts").scanSync({ cwd: root, onlyFiles: true });
  const ddl = [...files].sort().map(file => fs.readFileSync(join(root, file), "utf8")).join("\n").toLowerCase();
  for (const [, table, body] of ddl.matchAll(/create table (?:if not exists )?([\w.]+)\s*\(([\s\S]*?)\);/g)) {
    const columns = /\bprimary key\s*\(([^)]+)\)/.exec(body)?.[1] ?? /\b(\w+)\s+\w+\s+primary key\b/.exec(body)?.[1];
    if (columns) keys.set(table, columns.split(",").map(c => c.trim()));
  }
  return keys;
}

type Bound = "one" | "page" | undefined;
const aggregate = /\b(?:count|max|min|sum|avg|bool_and|bool_or|(?:jsonb?|array|string)_agg)\s*@/;

// Inspect just the outer statement. Keep subexpressions by index so limits
// on a scalar subquery, comment, or unrelated CTE never page the result.
function unpaged(query: string, keys: Map<string, string[]>) {
  let sql = query.toLowerCase().replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\//g,
    match => match.startsWith("'") ? " ? " : " ");
  if (!/^\s*(?:select|with)\b/.test(sql)) return false;
  const groups: string[] = [];
  while (/\([^()]*\)/.test(sql)) {
    sql = sql.replace(/\(([^()]*)\)/g, (_, group) => "@" + (groups.push(group.trim()) - 1));
  }
  const ctes = new Map<string, Bound>();
  for (const [, name, i] of sql.matchAll(/\b(\w+)\s+as\s+(?:materialized\s+)?@(\d+)/g)) {
    ctes.set(name, bound(groups[+i]));
  }

  function isAggregate(column: string): boolean {
    return aggregate.test(column) || [...column.matchAll(/@(\d+)/g)].some(([, i]) =>
      !/\bselect\b/.test(groups[+i]) && isAggregate(groups[+i]));
  }

  function bound(statement: string): Bound {
    const action = /\b(select|insert|delete|update|merge)\b/.exec(statement);
    if (action?.[1] !== "select") return;
    const body = statement.slice(action.index + action[0].length);
    if (/\blimit\s+(?:\?|\d+|[$]\d+|@)/.test(body)) return "page";
    if (/\b(?:union|intersect|except)\b|\bgroup\s+by\b/.test(body)) return;
    const from = /\bfrom\b/.exec(body);
    if (!from) return "one";
    const columns = body.slice(0, from.index).trim().split(",");
    if (columns.length === 1 && columns[0] === "1") return "one";
    if (!/\bover\b/.test(body) && columns.some(isAggregate)
      && columns.every(col => isAggregate(col) || /^\s*@\d+\s/.test(col))) return "one";

    // A join can multiply a page. Prove each joined relation is keyed by
    // parameters or already bounded rows before carrying forward that page.
    let tail = body.slice(from.index).split(/\border\s+by\b|\bfor\s+(?:update|share)\b/, 1)[0];
    if (/\bor\b|,/.test(tail)) return;
    tail = tail.replace(/@(\d+)\s*=\s*@(\d+)/g, (_, left, right) => {
      const rhs = groups[right].split(",");
      return groups[left].split(",").map((col, i) => col + "=" + rhs[i]).join(" and ");
    });
    const sources = [...tail.matchAll(/\b(?:from|join)\s+([\w.]+)(?:\s+(?:as\s+)?(?!(?:left|right|inner|full|outer|cross|join|on|using|where)\b)(\w+))?\s*(?:using\s*@(\d+))?/g)];
    if (!sources.length || sources.length !== 1 + (tail.match(/\bjoin\b/g)?.length ?? 0)) return;
    const fixed = new Set<string>();
    let pages = 0;
    const pending = new Map<string, string[]>();
    for (const [, table, alias] of sources) {
      const name = alias ?? table.split(".").at(-1)!;
      const cte = ctes.get(table);
      if (cte) {
        fixed.add(name);
        if (cte === "page" && ++pages > 1) return;
      } else {
        const key = keys.get(table);
        if (!key) return;
        pending.set(name, key);
      }
    }
    const equal = [...tail.matchAll(/\b(?:(\w+)\.)?(\w+)\s*=\s*(\?|\d+|\$\d+|\w+\.\w+|coalesce\s*@\d+)/g)];
    function known(name: string, key: string): boolean {
      if (equal.some(([, alias, column, value]) => {
        if (alias && alias !== name || column !== key) return false;
        if (/^coalesce/.test(value)) {
          const args = groups[+value.split("@")[1]].split(",");
          return args.every(arg => arg.trim() === "?" || fixed.has(arg.trim().split(".")[0]));
        }
        return !value.includes(".") || fixed.has(value.split(".")[0]);
      })) return true;
      return sources.some(([, , alias, i], n) => i && groups[+i].split(/,\s*/).includes(key)
        && (alias === name && sources.slice(0, n).some(s => fixed.has(s[2]))
          || n === 1 && sources[0][2] === name && fixed.has(alias)));
    }
    while (pending.size) {
      const before = pending.size;
      for (const [name, key] of pending) {
        if (!key.every(column => known(name, column))) continue;
        fixed.add(name);
        pending.delete(name);
      }
      if (before === pending.size) return;
    }
    return pages ? "page" : "one";
  }
  return /\b(select|insert|delete|update|merge)\b/.exec(sql)?.[1] === "select" && !bound(sql);
}

// postgres.js tags are lazy. Distinguish composed CTEs from reads by the
// identity of the binding interpolated in the consuming SQL template.
type Query = { node: ts.Node; binding?: ts.Node; report: Report };
type SqlUses = { keys: Map<string, string[]>; queries: Query[]; fragments: ts.Node[]; executed: ts.Node[] };

function noteSql(node: ts.Node, uses: SqlUses, report: Report) {
  if (ts.isTemplateSpan(node) && ts.isTaggedTemplateExpression(node.parent.parent) || ts.isAwaitExpression(node)) {
    const expr = ts.skipOuterExpressions(node.expression);
    const ref = ts.isCallExpression(expr) ? expr.expression : expr;
    if (ts.isIdentifier(ref) || ts.isPropertyAccessExpression(ref)) {
      (ts.isTemplateSpan(node) ? uses.fragments : uses.executed).push(ref);
    }
  }
  let template;
  if (ts.isTaggedTemplateExpression(node)) template = node.template;
  else if (ts.isCallExpression(node) && ["unsafe", "query"].includes(member(node.expression) ?? "")) template = node.arguments[0];
  if (!template) return;
  const text = ts.isStringLiteralLikeNode(template) ? template.text : ts.isTemplateExpression(template)
    ? template.head.text + template.templateSpans.map(span => " ? " + span.literal.text).join("") : "";
  if (!unpaged(text, uses.keys)) return;
  let binding: ts.Node | undefined;
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isAwaitExpression(p) || ts.isCallExpression(p) || ts.isExpressionStatement(p)) break;
    if (ts.isTemplateSpan(p)) return;
    if (ts.isVariableDeclaration(p)) {
      binding = p.name;
      break;
    }
    if (ts.isFunctionLikeDeclaration(p)) {
      if (!p.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) {
        binding = ts.isVariableDeclaration(p.parent) ? p.parent.name : "name" in p ? p.name : undefined;
      }
      break;
    }
  }
  uses.queries.push({ node, binding, report });
}

async function checkQueries(checker: Checker, uses: SqlUses) {
  if (!uses.queries.length) return;
  async function resolve(nodes: ts.Node[]) {
    if (!nodes.length) return [];
    return Promise.all((await checker.getSymbolAtLocation(nodes)).map(s => target(checker, s)));
  }
  const fragments = new Set(await resolve(uses.fragments));
  const executed = new Set(await resolve(uses.executed));
  const bindings = await resolve(uses.queries.map(q => q.binding ?? q.node));
  uses.queries.forEach(({ node, binding, report }, i) => {
    const key = bindings[i];
    if (binding && key && fragments.has(key) && !executed.has(key)) return;
    report(node, "unpaged SELECT: bound the outer query with LIMIT");
  });
}

async function checkFile(root: string, file: string, source: ts.SourceFile, checker: Checker, errors: string[], uses: SqlUses) {
  const zone = file.split("/")[1];
  const report: Report = (node, message) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    errors.push(file + ":" + line + ": " + message);
  };
  const { nameOf, contexts } = bindings(source, report);
  if (OPERATIONS.has(zone)) {
    if (file === "src/" + zone + "/index.ts") await checkBarrel(source, checker, report);
    else checkOperations(source, contexts, report);
  }
  const floating: ts.Node[] = [];
  const caches = new Map<string, ts.Identifier>();
  for (const stmt of source.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      const value = decl.initializer && ts.skipOuterExpressions(decl.initializer);
      if (!value || !ts.isNewExpression(value) || !ts.isIdentifier(decl.name)) continue;
      if (/^(?:globalThis\.)?(Map|Set)$/.test(nameOf(value.expression))) caches.set(decl.name.text, decl.name);
      else await checkSingleton(checker, value, decl.name, report);
    }
  }
  const mutations: ts.Identifier[] = [];
  function visit(node: ts.Node) {
    noteSql(node, uses, report);
    if (ts.isExpressionStatement(node)) {
      const expr = ts.skipOuterExpressions(node.expression);
      if (!ts.isAwaitExpression(expr) && !ts.isVoidExpression(expr)
        && !(ts.isBinaryExpression(expr) && ts.isAssignmentOperator(expr.operatorToken.kind))) floating.push(expr);
    }
    const module = moduleSpecifier(node);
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
  if (floating.length) {
    const types = await checker.getTypeAtLocation(floating);
    for (const [i, type] of types.entries()) {
      if (await isPromise(checker, type)) report(floating[i], "floating Promise: await it or explicitly use void");
    }
  }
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
  // Load the real libraries and resolve imports for Promise, cache and
  // re-export checks. Only the active source files are inspection roots.
  const project = join(root, "tsconfig.kernel.json");
  const text = JSON.stringify({ compilerOptions: { ...config.compilerOptions, types: root === ROOT ? config.compilerOptions.types : [] }, files });
  const api = new API({ cwd: root, fs: {
    fileExists: path => path === project || undefined,
    readFile: path => path === project ? text : undefined,
  } });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [project] });
    try {
      const active = snapshot.getProject(project);
      if (!active) throw new Error("could not load TypeScript project");
      const uses: SqlUses = { keys: primaryKeys(root), queries: [], fragments: [], executed: [] };
      for (const file of files) {
        const source = await active.program.getSourceFile(join(root, file));
        if (!source) throw new Error(file + ":1: missing TypeScript AST");
        await checkFile(root, file, source, active.checker, violations, uses);
      }
      await checkQueries(active.checker, uses);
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
