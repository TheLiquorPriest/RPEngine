#!/usr/bin/env bun
// CORE §1.4, API §1.3 and UX §§1.1, 4, 12.1. Inspect source rather than
// bundles so an unused screen or Blueprint is subject to the same rules.
import { readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import * as ts from "typescript/unstable/ast";
import { TimelineListSchema } from "../src/blueprints/viewspec/schema";
import { inspectSources, runGate, sourceFiles, type Report } from "./check-boundaries";

const ROOT = resolve(import.meta.dir, "..");
const banned = [
  "Conservation", "abstract_concept", "World Info", "ACP Harness", "agy acp", "at_hand",
  "ProtectedUnknownLock", "POST_HISTORY_CRAFT", "Carried in Seat Window", "Dry-Run",
  "Provisional Entity Triage", "POV Folio", "QuickJS", "ViewSpec JSON", "Record now", "Settle now",
  "Read again", "Read them again", "Spawn someone or something", "rpe_review Consent Inbox",
  "the six facts", "Now, at the chat's head",
];
const jargon = new RegExp("\\b(?:" + banned.join("|") + ")\\b", "i");
const opaque = /(?:entity|record)[\s_-]*id\b|uuid/i;
const copyKey = /(?:labels?|titles?|headings?|text|placeholder|caption|description|message|summary|tooltip|hint|alt|body|children|notice|prompt|copy)$/i;
const collection = /^(?:items|rows|entries)$/;
const pagination = /^(?:pagination|cursor|nextCursor|previousCursor|prevCursor)$/;
const renderer = /^(?:render)?(LedgerTable|TimelineList)(?:Renderer)?$/;
const timelinePaged = Object.keys(TimelineListSchema.properties ?? {}).some(key => pagination.test(key));

function name(node: ts.Node | undefined): string {
  if (!node) return "";
  if (ts.isIdentifier(node) || ts.isStringLiteralLikeNode(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLikeNode(node.argumentExpression)) return node.argumentExpression.text;
  if (ts.isComputedPropertyName(node)) return name(node.expression);
  return "";
}

function prop(obj: ts.ObjectLiteralExpression, key: string) {
  for (const field of obj.properties) {
    if (ts.isPropertyAssignment(field) && name(field.name) === key) return ts.skipOuterExpressions(field.initializer);
    if (ts.isShorthandPropertyAssignment(field) && name(field.name) === key) return field.name;
  }
}

function some(node: ts.Node, match: (n: ts.Node) => boolean, nested = true): boolean {
  return match(node) || !!node.forEachChild(child => (nested || !ts.isFunctionLikeDeclaration(child)) && some(child, match, nested));
}

function enclosingFunction(node: ts.Node) {
  for (let p = node.parent; p && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isFunctionLikeDeclaration(p)) return p;
  }
}

function functionName(fn: ts.FunctionLikeDeclaration) {
  if (ts.isVariableDeclaration(fn.parent) || ts.isPropertyAssignment(fn.parent)) return name(fn.parent.name);
  return "name" in fn ? name(fn.name) : "";
}

function realLockCommit(node: ts.Node) {
  const fn = enclosingFunction(node);
  if (!fn || !/lock/i.test(functionName(fn)) || !fn.body) return false;
  return some(fn.body, n => ts.isTaggedTemplateExpression(n) && /\b(?:update|insert)\b/i.test(n.template.getText())
    || ts.isCallExpression(n) && /(?:commit|write|persist|acquire|lock|update)/i.test(name(n.expression)), false);
}

function emptyList(expr: ts.Node) {
  const value = ts.skipOuterExpressions(expr);
  if (ts.isArrayLiteralExpression(value)) return !value.elements.length;
  if (!ts.isObjectLiteralExpression(value)) return false;
  return value.properties.some(p => {
    if (!ts.isPropertyAssignment(p) || !collection.test(name(p.name))) return false;
    const items = ts.skipOuterExpressions(p.initializer);
    return ts.isArrayLiteralExpression(items) && !items.elements.length;
  });
}

function checkFallback(body: ts.Node, report: Report) {
  const swallowed = ts.isBlock(body)
    ? some(body, n => ts.isReturnStatement(n) && !!n.expression && emptyList(n.expression), false)
    : emptyList(body);
  // Missing optional input is a valid result when other failures propagate.
  if (swallowed && !some(body, n => ts.isThrowStatement(n) || ts.isCallExpression(n)
    && /^(?:fail|setError|setFailure|setProblem|setFault|setStatus|reportError)$/i.test(name(n.expression)), false)) {
    report(body, "silent empty-list fallback hides a failed read");
  }
}

function checkCatch(node: ts.Node, report: Report) {
  if (ts.isCallExpression(node) && name(node.expression) === "catch" && node.arguments[0]) {
    const fn = ts.skipOuterExpressions(node.arguments[0]);
    if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) checkFallback(fn.body, report);
  }
  if (ts.isTryStatement(node) && node.catchClause && some(node.tryBlock, n => ts.isAwaitExpression(n) ||
    ts.isCallExpression(n) && some(n.expression, part => ts.isIdentifier(part) &&
      /(?:client|fetch|storage|database|^sql$|^db$|^http$|^api$|^store$|^query$)/i.test(part.text)), false)) {
    checkFallback(node.catchClause.block, report);
  }
}

function visible(node: ts.Node): boolean {
  if (ts.isJsxText(node)) return true;
  let tuple = false;
  for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
    if (ts.isJsxAttribute(parent)) return copyKey.test(name(parent.name));
    if (ts.isJsxExpression(parent) && !ts.isJsxAttribute(parent.parent)) return true;
    if (ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) {
      const key = name(parent.name);
      if (parent.name === node || /^(?:class|className|style|id|href|url|path|key)$/i.test(key)) return false;
      if (copyKey.test(key) || tuple && /^(?:slots|routes|tabs|options|choices|buttons|actions|sections|menu|navigation)$/i.test(key)) return true;
      if (!tuple || ts.isVariableDeclaration(parent)) return false;
    }
    if (ts.isBinaryExpression(parent) && ts.isAssignmentOperator(parent.operatorToken.kind)) return copyKey.test(name(parent.left));
    if (ts.isArrayLiteralExpression(parent)) tuple = true;
    if (ts.isCallExpression(parent)) return /^(?:words|human|title|label|alert|confirm|prompt|announce|notify|toast|empty|setMessage|setTitle)$/i.test(name(parent.expression));
    if (ts.isFunctionLikeDeclaration(parent)) return copyKey.test(functionName(parent));
    if (ts.isTypeNode(parent) || ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return false;
  }
  return false;
}

function checkCopy(node: ts.Node, report: Report) {
  if (!ts.isJsxText(node) && !ts.isStringLiteralLikeNode(node) && !ts.isTemplateLiteralLikeNode(node)) return;
  const text = node.text.replace(/(?:https?:\/\/|(?:^|\s)(?:#?\/|\.\.?\/))\S+/g, " ")
    .replace(/(?:’|&apos;|&#39;)/g, "'").replace(/\s+/g, " ").trim();
  const term = jargon.exec(text)?.[0];
  if (term && visible(node)) report(node, "replace user-facing jargon: " + term);
}

function checkInput(node: ts.Node, report: Report) {
  if (ts.isJsxOpeningLikeElement(node) && name(node.tagName) === "input") {
    for (const attr of node.attributes.properties) {
      if (ts.isJsxAttribute(attr) && name(attr.name) === "placeholder" && attr.initializer
        && some(attr.initializer, n => (ts.isStringLiteralLikeNode(n) || ts.isTemplateLiteralLikeNode(n)) && opaque.test(n.text))) {
        report(attr, "raw ID input needs an EntityQueryPicker");
      }
    }
  }
  if (ts.isObjectLiteralExpression(node) && name(prop(node, "kind")) === "text" &&
    ["label", "placeholder"].some(key => opaque.test(name(prop(node, key))))) {
    report(node, "use an entity field instead of a raw ID prompt");
  }
  if (ts.isPropertyAssignment(node) && opaque.test(name(node.name)) && ts.isCallExpression(node.initializer)
    && name(node.initializer.expression) === "str") {
    for (let p = node.parent; p && !ts.isSourceFile(p) && !ts.isFunctionLikeDeclaration(p); p = p.parent) {
      if (ts.isObjectLiteralExpression(p) && name(prop(p, "type")) === "VerbForm") {
        report(node, "VerbForm entity references need an entity field");
        break;
      }
    }
  }
}

// Only a renderer or a route returning a collection owns its continuation.
// Internal list computations and the virtualized viewport remain independent.
function truncates(node: ts.Node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const method = node.expression.name.text;
  if (!/^(?:slice|splice|take)$/.test(method) || !node.arguments.length) return false;
  const target = node.expression.expression;
  if (!some(target, n => ts.isIdentifier(n) && collection.test(n.text))) return false;
  const [start, end] = node.arguments;
  return !(method === "slice" && (end ? name(start) === "start" && name(end) === "end" : ts.isNumericLiteral(start) && start.text === "0"));
}

function checkRenderer(kind: string, body: ts.Node, report: Report, declaresPage = false) {
  let forward = false, backward = false, paged = kind === "LedgerTable" || timelinePaged || declaresPage;
  function visit(node: ts.Node) {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && pagination.test(node.text)) paged = true;
    if (truncates(node)) report(node, kind + " truncates its collection");
    // A cursor must reach a navigation action or be handed to a pager.
    if (ts.isJsxOpeningLikeElement(node) && name(node.tagName) === kind &&
      node.attributes.properties.some(p => ts.isJsxSpreadAttribute(p) || name(p.name) === "node")) forward = backward = true;
    if (ts.isCallExpression(node) && /(?:page|cursor|more|move|next|prev)/i.test(name(node.expression))
      || ts.isJsxAttribute(node) && /(?:pag(?:e|ination)|cursor|next|prev)/i.test(name(node.name))) {
      const args = ts.isCallExpression(node) ? node.arguments : node.initializer ? [node.initializer] : [];
      for (const arg of args) {
        const value = ts.isJsxExpression(arg) ? arg.expression : arg;
        const next = some(arg, n => ts.isIdentifier(n) && /^(?:next|nextCursor)$/.test(n.text));
        const prev = some(arg, n => ts.isIdentifier(n) && /^(?:prev|previous|previousCursor|prevCursor)$/.test(n.text));
        const both = !!value && name(ts.skipOuterExpressions(value)) === "pagination";
        forward ||= both || next;
        backward ||= both || prev;
      }
    }
    node.forEachChild(visit);
  }
  visit(body);
  if (paged && (!forward || !backward)) report(body, kind + " must forward next and previous pagination cursors");
}

function checkCollection(node: ts.Node, report: Report) {
  if (ts.isFunctionLikeDeclaration(node) && node.body) {
    const match = renderer.exec(functionName(node));
    if (match) checkRenderer(match[1], node.body, report,
      node.parameters.some(p => some(p, n => ts.isIdentifier(n) && pagination.test(n.text))));
  }
  if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression) && renderer.test(node.expression.text)) {
    checkRenderer(node.expression.text, node, report);
  }
  if (ts.isJsxOpeningLikeElement(node) && renderer.test(name(node.tagName))) {
    const props = node.attributes.properties;
    const paged = name(node.tagName) === "LedgerTable" || timelinePaged;
    const passed = props.some(p => ts.isJsxSpreadAttribute(p) || name(p.name) === "node" || pagination.test(name(p.name)));
    if (some(node.attributes, truncates) || paged && !passed && props.some(p => ts.isJsxAttribute(p) && collection.test(name(p.name)))) {
      report(node, name(node.tagName) + " drops pagination or truncates the supplied page");
    }
  }
}

function checkRoute(node: ts.Node, report: Report) {
  if (!ts.isCallExpression(node) || name(node.expression) !== "route" || name(node.arguments[0]) !== "GET") return;
  const schema = node.arguments[3], handler = node.arguments[4];
  if (!handler || !(ts.isFunctionExpression(handler) || ts.isArrowFunction(handler))) return;
  function result(expr: ts.Node) {
    const value = ts.skipOuterExpressions(expr);
    if (ts.isObjectLiteralExpression(value)) {
      const list = value.properties.some(p => !ts.isSpreadAssignment(p) && collection.test(name(p.name)));
      if (list && !value.properties.some(ts.isSpreadAssignment)) {
        if (!prop(value, "nextCursor")) report(value, "collection route must return nextCursor");
        if (!some(schema, n => ts.isIdentifier(n) && /^(?:cursor|page|list)$/i.test(n.text)) &&
          !some(handler, n => ts.isIdentifier(n) && n.text === "cursor")) report(schema, "collection route must accept cursor");
      }
    } else if (truncates(value) || ts.isPropertyAccessExpression(value) && collection.test(value.name.text)) {
      report(value, "collection route discards the page cursor");
    }
  }
  function visit(n: ts.Node) {
    if (ts.isFunctionLikeDeclaration(n)) return;
    if (ts.isReturnStatement(n) && n.expression) result(n.expression);
    n.forEachChild(visit);
  }
  if (ts.isBlock(handler.body)) visit(handler.body);
  else result(handler.body);
}

function inspect(file: string, source: ts.SourceFile, report: Report) {
  const studio = file.startsWith("src/studio/");
  const api = file.startsWith("src/api/");
  const blueprints = file.startsWith("src/blueprints/");
  const copy = studio || file.startsWith("src/blueprints/packs/");
  function visit(node: ts.Node) {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isObjectLiteralExpression(node) && prop(node, "locked")?.kind === ts.SyntaxKind.TrueKeyword && !realLockCommit(node)) {
      report(node, "hardcoded lock success outside a lock commit");
    }
    if (studio || api) checkCatch(node, report);
    if (studio || blueprints) checkInput(node, report);
    if (copy) checkCopy(node, report);
    if (studio) checkCollection(node, report);
    if (api) checkRoute(node, report);
    node.forEachChild(visit);
  }
  visit(source);
}

function scopes(root: string, args: string[]) {
  const prefixes: string[] = [];
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] !== "--scope" || !args[i + 1]) throw new Error("Expected --scope <source prefix>");
    const prefix = relative(root, resolve(root, args[i + 1]));
    if (prefix !== "src" && !prefix.startsWith("src/")) throw new Error("Scope must be inside src/");
    prefixes.push(prefix);
  }
  return prefixes;
}

export async function checkNoStubs(root = ROOT, args: string[] = []) {
  const prefixes = scopes(root, args);
  const all = sourceFiles(root);
  for (const prefix of prefixes) if (!all.some(file => file.startsWith(prefix))) throw new Error(prefix + ":1: empty scope");
  const files = all.filter(file => !prefixes.length || prefixes.some(prefix => file.startsWith(prefix)));
  const violations: string[] = [];
  for (const file of files) {
    if (/-compat|-shim|^legacy-bridge/i.test(basename(file))) violations.push(file + ":1: compatibility or shim filename");
    if (!file.startsWith("src/studio/") || !file.endsWith(".css")) continue;
    const css = readFileSync(join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, " "));
    for (const match of css.matchAll(/#(?:ffdf97|573300)\b/gi)) {
      const line = css.slice(0, match.index).split("\n").length;
      violations.push(file + ":" + line + ": use a palette token for " + match[0]);
    }
  }
  await inspectSources(root, files, violations, inspect);
  return { checked: files.length, violations };
}

if (import.meta.main) await runGate("check-no-stubs-or-mini-widgets", () => checkNoStubs(ROOT, process.argv.slice(2)));
