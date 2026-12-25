#!/usr/bin/env bun
// CORE §1.4, API §1.3 and UX §§1.1, 4, 12.1. Inspect source rather than
// bundles so an unused screen or Blueprint is subject to the same rules.
import { existsSync, readFileSync } from "node:fs";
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
const opaque = /\b(?:(?:entity|record|actor|place|character|collective|item|vehicle)[\s_-]*id|uuid)\b/i;
const approvedDebugUuidFiles = new Set(["src/studio/system/StorageRuntimeSection.tsx", "src/studio/stage/ForensicsAndActors.tsx"]);
const copyKey = /(?:labels?|titles?|headings?|text|placeholder|caption|description|message|summary|tooltip|hint|alt|body|children|notice|prompt|copy)$/i;
const collection = /^(?:items|rows|entries)$/;
const swallowedCollection = /^(?:items|rows|entries|sessions|actors|rooms|turns|articles|decisions|promises|windows|files|results|records|options|threads|backups|logs|rules|jobs|cast|places|entities|blueprints|collections|takes|beats)$/;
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

// Resolve local declarations at the use site. Do not follow an unrelated
// helper with the same name in a sibling scope or recurse around alias cycles.
function binding(id:ts.Node):ts.Node | undefined {
  if (!ts.isIdentifier(id)) return;
  for (let p=id.parent; p; p=p.parent) {
    if (ts.isFunctionLikeDeclaration(p) && p.parameters.some(arg=>name(arg.name)===id.text)) return;
    if (!ts.isBlock(p) && !ts.isSourceFile(p)) continue;
    for (const stmt of p.statements) {
      if (ts.isFunctionDeclaration(stmt) && name(stmt.name)===id.text && stmt.body) return stmt;
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        if (name(decl.name)===id.text) return decl.initializer;
      }
    }
  }
}

function handlerFunction(expr:ts.Node,seen=new Set<ts.Node>()):ts.FunctionLikeDeclaration | undefined {
  const node=ts.skipOuterExpressions(expr);
  if (ts.isFunctionLikeDeclaration(node)) return node;
  if (seen.has(node)) return;
  seen.add(node);
  const decl=binding(node);
  return decl && handlerFunction(decl,seen);
}

function results(body:ts.Node):ts.Node[] {
  if (!ts.isBlock(body)) return [body];
  const out:ts.Node[]=[];
  function visit(n:ts.Node) {
    if (ts.isFunctionLikeDeclaration(n)) return;
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
    else n.forEachChild(visit);
  }
  visit(body);
  return out;
}

function values(expr:ts.Node,seen=new Set<ts.Node>()):ts.Node[] {
  const v=ts.skipOuterExpressions(expr);
  if (seen.has(v)) return [];
  const more=(n:ts.Node)=>values(n,new Set(seen).add(v));
  if (ts.isAwaitExpression(v)) return more(v.expression);
  if (ts.isConditionalExpression(v)) return [...more(v.whenTrue),...more(v.whenFalse)];
  if (ts.isIdentifier(v)) {
    const decl=binding(v);
    if (decl) return more(decl);
  }
  if (ts.isCallExpression(v)) {
    if (ts.isPropertyAccessExpression(v.expression) && v.arguments[0] &&
      (name(v.expression.expression)==="Promise" && name(v.expression)==="resolve" ||
       name(v.expression.expression)==="Response" && name(v.expression)==="json")) return more(v.arguments[0]);
    const fn=handlerFunction(v.expression);
    if (fn?.body) return results(fn.body).flatMap(more);
  }
  return [v];
}

function fields(obj:ts.ObjectLiteralExpression,seen=new Set<ts.Node>()):Map<string,ts.Node> {
  const out=new Map<string,ts.Node>();
  if (seen.has(obj)) return out;
  for (const p of obj.properties) {
    if (ts.isSpreadAssignment(p)) {
      for (const value of values(p.expression)) if (ts.isObjectLiteralExpression(value)) {
        for (const [key,expr] of fields(value,new Set(seen).add(obj))) out.set(key,expr);
      }
    } else if (ts.isPropertyAssignment(p)) out.set(name(p.name),p.initializer);
    else if (ts.isShorthandPropertyAssignment(p)) out.set(name(p.name),p.name);
  }
  return out;
}

// A name containing "lock" proves nothing about a mutation. Require an
// awaited, lock-specific write and a checked result in the same control path.
function realLockCommit(node:ts.Node) {
  const fn=enclosingFunction(node);
  if (!fn?.body || !ts.isBlock(fn.body)) return false;
  let current=node;
  while (current.parent && !ts.isBlock(current.parent)) current=current.parent;
  if (!ts.isReturnStatement(current) || current.parent!==fn.body) return false;
  const pending=new Set<string>();
  for (const stmt of fn.body.statements) {
    if (stmt===current) break;
    if (ts.isVariableStatement(stmt)) for (const decl of stmt.declarationList.declarations) {
      if (!decl.initializer || !ts.isAwaitExpression(decl.initializer)) continue;
      const write=ts.skipOuterExpressions(decl.initializer.expression);
      if (!ts.isTaggedTemplateExpression(write) || !/^(?:sql|tx|db)$/.test(name(write.tag))) continue;
      const t=write.template;
      const sql=(ts.isTemplateExpression(t) ? t.head.text+t.templateSpans.map(span=>"?"+span.literal.text).join("") : t.text)
        .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g," ").trim();
      if (!/^(?:update\s+[\w."]+\s+set\s+(?:locked\s*=\s*(?:true|\?)|status\s*=\s*'locked')|insert\s+into\s+[\w."]*lock[\w"]*\s*\()/i.test(sql)
        || !/\breturning\b/i.test(sql)) continue;
      const first=ts.isArrayBindingPattern(decl.name) && decl.name.elements[0];
      if (first && ts.isBindingElement(first) && first.name && ts.isIdentifier(first.name)) pending.add(first.name.text);
    }
    if (ts.isIfStatement(stmt) && ts.isPrefixUnaryExpression(stmt.expression) &&
      stmt.expression.operator===ts.SyntaxKind.ExclamationToken && ts.isIdentifier(stmt.expression.operand) &&
      pending.has(stmt.expression.operand.text)) {
      const reject=ts.isBlock(stmt.thenStatement) ? stmt.thenStatement.statements[0] : stmt.thenStatement;
      if (reject && ts.isThrowStatement(reject)) return true;
    }
  }
  return false;
}

function emptyList(expr:ts.Node,seen=new Set<ts.Node>(),keys:RegExp=collection):boolean {
  if (seen.has(expr)) return false;
  const nested=(n:ts.Node)=>emptyList(n,new Set(seen).add(expr),keys);
  return values(expr).some(value=>{
    if (ts.isArrayLiteralExpression(value)) return value.elements.every(e=>ts.isSpreadElement(e) && nested(e.expression));
    if (ts.isNewExpression(value) && name(value.expression)==="Array") return !value.arguments?.length;
    if (!ts.isObjectLiteralExpression(value)) return false;
    return [...fields(value)].some(([key,items])=>keys.test(key) && nested(items));
  });
}

function reads(node:ts.Node) {
  return some(node,n=>ts.isTaggedTemplateExpression(n) && /\bselect\b/i.test(n.template.getText()) ||
    ts.isCallExpression(n) && some(n.expression,part=>ts.isIdentifier(part) &&
      /(?:client|fetch|^read|^load|^list|^get|database|^sql$|^db$|^http$|^api$|^store$|^query$)/i.test(part.text)) &&
      !some(n.expression,part=>ts.isIdentifier(part) && /^(?:session|local)Storage$/.test(part.text)),false);
}

function checkFallback(body:ts.Node,read:boolean,report:Report,studio=false) {
  if (read && ts.isBlock(body) && body.statements.every(n=>ts.isEmptyStatement(n))) {
    report(body,"empty catch hides a failed read");
  }
  const keys = studio ? swallowedCollection : collection;
  // Missing optional input is a valid result when other failures propagate.
  if (results(body).some(expr=>emptyList(expr,new Set(),keys)) && !some(body,n=>ts.isThrowStatement(n) || ts.isCallExpression(n)
    && /^(?:fail|setError|setFailure|setProblem|setFault|setStatus|reportError)$/i.test(name(n.expression)),false)) {
    report(body,"silent empty-list fallback hides a failed read");
  }
}

// A failed submit may fall through to the shared failure display directly
// after the try statement, with the success path returning early.
function reportsFailureAfter(node:ts.TryStatement) {
  if (!ts.isBlock(node.parent)) return false;
  const statements=node.parent.statements;
  const next=statements[statements.indexOf(node)+1];
  return !!next && (ts.isThrowStatement(next) || ts.isExpressionStatement(next) && ts.isCallExpression(next.expression) &&
    /^(?:set|fail|setError|setFailure|setProblem|setFault|reportError|warn)$/.test(name(next.expression.expression)) &&
    !!next.expression.arguments.length);
}

function checkCatch(node:ts.Node,report:Report,studio=false) {
  if (ts.isCallExpression(node) && name(node.expression)==="catch" && node.arguments[0]) {
    const fn=handlerFunction(node.arguments[0]);
    if (fn?.body) checkFallback(fn.body,studio || reads(node.expression),report,studio);
  }
  if (ts.isTryStatement(node) && node.catchClause) {
    const read=reads(node.tryBlock);
    if (read || some(node.tryBlock,ts.isAwaitExpression,false)) checkFallback(node.catchClause.block,!reportsFailureAfter(node),report,studio);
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

function checkInput(file: string, node: ts.Node, report: Report) {
  if (ts.isJsxOpeningLikeElement(node) && /^(?:input|textarea)$/i.test(name(node.tagName)) && !approvedDebugUuidFiles.has(file)) {
    for (const attr of node.attributes.properties) {
      if (ts.isJsxAttribute(attr) && /^(?:placeholder|aria-label|label)$/i.test(name(attr.name)) && attr.initializer
        && some(attr.initializer, n => (ts.isStringLiteralLikeNode(n) || ts.isTemplateLiteralLikeNode(n)) && opaque.test(n.text))) {
        report(attr, "raw ID/UUID input needs an EntityQueryPicker");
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

// Catch hardcoded "narrator"-only live steer/control targets and collapsed
// { paused: boolean } turn/actor holds lacking seat|lane|run vs standing scopes.
function checkLiveControlAndHolds(file: string, node: ts.Node, report: Report) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "find" &&
    some(node.expression.expression, n => ts.isIdentifier(n) && n.text === "actors", false) &&
    node.arguments[0] && some(node.arguments[0], n => ts.isBinaryExpression(n) &&
      ts.isStringLiteralLikeNode(n.right) && n.right.text === "narrator")) {
    report(node, "hardcoded \"narrator\"-only live control target; resolve addressed @seat/#window or explicit run_default");
  }
  if (file.startsWith("src/studio/") && ts.isCallExpression(node) && /^(?:save|write|post)$/.test(name(node.expression)) && node.arguments[0]) {
    const endpoint = node.arguments[0];
    const isSteerOrHold = (ts.isStringLiteralLikeNode(endpoint) && /(?:^|\/)(?:steer|pause|resume)$/.test(endpoint.text)) ||
      (ts.isBinaryExpression(endpoint) && ts.isStringLiteralLikeNode(endpoint.right) && /^(?:steer|pause|resume)$/.test(endpoint.right.text));
    const payload = node.arguments[1] && ts.skipOuterExpressions(node.arguments[1]);
    if (isSteerOrHold && payload && ts.isObjectLiteralExpression(payload)) {
      const keys = fields(payload);
      const actionName = ts.isStringLiteralLikeNode(endpoint) ? endpoint.text : (endpoint as ts.BinaryExpression).right.getText();
      if (/steer/.test(actionName) && !keys.has("target") && !keys.has("seatId") && !keys.has("windowId")) {
        report(node, "unaddressed steer submission defaults implicitly to narrator; pass explicit target");
      }
      if (/(?:pause|resume)/.test(actionName) && !keys.has("scope")) {
        report(node, "collapsed pause/resume submission lacks seat|lane|run or standing_seat scope");
      }
    }
  }
  if (file.startsWith("src/api/") && ts.isReturnStatement(node) && node.expression) {
    const val = ts.skipOuterExpressions(node.expression);
    if (ts.isObjectLiteralExpression(val)) {
      const keys = fields(val);
      if (keys.size === 1 && keys.has("paused")) {
        report(val, "collapsed { paused } boolean response; return orthogonal run-scoped seat|lane|run holds vs standing pauses");
      }
    }
  }
}

function checkCollapsedPauseTypes(file: string, source: ts.SourceFile, report: Report) {
  if (!file.startsWith("src/studio/")) return;
  for (const stmt of source.statements) {
    if (!ts.isTypeAliasDeclaration(stmt) && !ts.isInterfaceDeclaration(stmt)) continue;
    if (!/^(?:Actor|LiveSeat|SeatStatus|StandingActor)$/.test(stmt.name.text)) continue;
    const members = ts.isInterfaceDeclaration(stmt) ? stmt.members
      : ts.isTypeLiteralNode(stmt.type) ? stmt.type.members
      : ts.isIntersectionTypeNode(stmt.type) ? stmt.type.types.flatMap(t => ts.isTypeLiteralNode(t) ? [...t.members] : [])
      : [];
    const propNames = new Set(members.map(m => ts.isPropertySignatureDeclaration(m) ? name(m.name) : "").filter(Boolean));
    if (propNames.has("paused") && !propNames.has("standingPaused") && !propNames.has("holdScope") && !propNames.has("runHeld")) {
      report(stmt, "collapsed Actor.paused boolean; separate run-scoped holds (seat|lane|run) from standingPaused");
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

function checkRoute(node:ts.Node, report:Report) {
  if (!ts.isCallExpression(node)) return;
  const route=name(node.expression);
  if (route!=="route" && route!=="opsRoute") return;
  const index=route==="opsRoute" ? 2 : 3;
  const schema=node.arguments[index],handler=node.arguments[index+1];
  if (!schema || !handler) return;
  const fn=handlerFunction(handler);
  if (!fn?.body) return;
  const accepts=values(schema).concat(schema,fn.body).some(part=>some(part,n=>ts.isIdentifier(n) &&
    /^(?:cursor|page|list)$/i.test(n.text),false));
  for (const expr of results(fn.body)) {
    if (emptyList(expr)) report(expr,"route returns a hardcoded empty collection");
    if (name(node.arguments[0])!=="GET") continue;
    for (const value of values(expr)) {
      if (ts.isObjectLiteralExpression(value)) {
        const output=fields(value);
        if (![...output.keys()].some(key=>collection.test(key))) continue;
        if (!output.has("nextCursor")) report(value,"collection route must return nextCursor");
        if (!accepts) report(schema,"collection route must accept cursor");
      } else if (truncates(value) || ts.isPropertyAccessExpression(value) && collection.test(value.name.text)) {
        report(value,"collection route discards the page cursor");
      }
    }
  }
}

function inspect(root: string, file: string, source: ts.SourceFile, report: Report, wave2LiveReady: boolean, wave3LiveReady: boolean) {
  const studio = file.startsWith("src/studio/");
  const api = file.startsWith("src/api/");
  const blueprints = file.startsWith("src/blueprints/");
  const copy = studio || file.startsWith("src/blueprints/packs/");
  const skipPendingWave2Api = !wave2LiveReady && (file === "src/api/server/history.ts" || file === "src/api/server/studio.ts");
  const skipPendingWave3Stage = !wave3LiveReady && (file === "src/studio/stage/CampfireStage.tsx" || file === "src/studio/stage/client.ts");
  if (studio && !skipPendingWave3Stage) checkCollapsedPauseTypes(file, source, report);
  function visit(node: ts.Node) {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isObjectLiteralExpression(node) && prop(node, "locked")?.kind === ts.SyntaxKind.TrueKeyword && !realLockCommit(node)) {
      report(node, "hardcoded lock success outside a lock commit");
    }
    if (studio || api) {
      checkCatch(node, report, studio);
      if (!skipPendingWave2Api && !skipPendingWave3Stage) checkLiveControlAndHolds(file, node, report);
    }
    if (studio || blueprints) checkInput(file, node, report);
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
  const prefixes = scopes(root, args.filter(a => a !== "--release"));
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
  const changelog = existsSync(join(root, "CHANGELOG.md")) ? readFileSync(join(root, "CHANGELOG.md"), "utf8") : "";
  const activeVersion = existsSync(join(root, "VERSION")) ? readFileSync(join(root, "VERSION"), "utf8").trim() : "";
  const releaseReady = args.includes("--release") || Boolean(process.env.RPE_RELEASE_SEQ) ||
    (Boolean(activeVersion) && new RegExp(`^##\\s+${activeVersion.replace(/\./g, "\\.")}\\b`, "m").test(changelog));
  const wave2LiveReady = releaseReady || existsSync(join(root, "src/api/routes/live-control.ts"));
  const wave3LiveReady = releaseReady || existsSync(join(root, "src/studio/stage/live/LiveBoardCanvas.tsx"));
  await inspectSources(root, files, violations, (file, source, report) =>
    inspect(root, file, source, report, wave2LiveReady, wave3LiveReady));
  return { checked: files.length, violations };
}

if (import.meta.main) await runGate("check-no-stubs-or-mini-widgets", () => checkNoStubs(ROOT, process.argv.slice(2)));
