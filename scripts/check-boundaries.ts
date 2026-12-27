#!/usr/bin/env bun
// CORE §§1.1–1.4 and CONTRACT §1.3. Check the whole source tree, even files
// that do not participate in the current server, worker or browser bundles.
import { join, resolve } from "node:path";
import { stat } from "node:fs/promises";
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
    if (module==="src/blueprints/packs/artifacts-registry") return only("ARTIFACT_SKIN_MAP","HISTORICAL_ARTIFACT_TOKEN_SKIN_MAP");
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

function fieldName(node: ts.Node): string {
  if (ts.isIdentifier(node) || ts.isStringLiteralLikeNode(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return fieldName(node.argumentExpression);
  if (ts.isComputedPropertyName(node)) return fieldName(node.expression);
  return "";
}

// Resolve the declarative seat table from this checkout's AST. Importing the
// inspected module would execute runtime code and cache results across roots.
async function checkSeatTools(root: string, source: ts.SourceFile, report: Report) {
  const dir = join(root,"guidance/.agents");
  const folder = await stat(dir).catch((error: NodeJS.ErrnoException)=>{
    if (error.code !== "ENOENT") throw error;
  });
  if (!folder) return;
  const values = new Map<string,ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer) values.set(d.name.text,d.initializer);
    }
  }
  function resolveValue(expr?: ts.Expression): ts.Expression | undefined {
    const seen = new Set<ts.Expression>();
    while (expr && !seen.has(expr)) {
      seen.add(expr);
      const node = ts.skipOuterExpressions(expr);
      if (ts.isIdentifier(node)) expr = values.get(node.text);
      else if (ts.isCallExpression(node) && node.expression.getText(source) === "Object.freeze") expr = node.arguments[0];
      else return node;
    }
  }
  function tools(expr?: ts.Expression, ancestors = new Set<ts.Expression>()): string[] | undefined {
    const list = resolveValue(expr);
    if (!list || !ts.isArrayLiteralExpression(list) || ancestors.has(list)) return;
    const out: string[] = [];
    for (const item of list.elements) {
      if (ts.isSpreadElement(item)) {
        const names = tools(item.expression,new Set(ancestors).add(list));
        if (!names) return;
        out.push(...names);
      } else {
        const name = resolveValue(item);
        if (!name || !ts.isStringLiteralLikeNode(name)) return;
        out.push(name.text);
      }
    }
    return out;
  }
  const matrix = resolveValue(values.get("SEAT_EPISTEMIC_MATRIX"));
  if (!matrix || !ts.isObjectLiteralExpression(matrix) || !matrix.properties.length)
    return report(source,"cannot inspect SEAT_EPISTEMIC_MATRIX");
  for (const member of matrix.properties) {
    if (!ts.isPropertyAssignment(member)) {
      report(member,"cannot resolve role in SEAT_EPISTEMIC_MATRIX");
      continue;
    }
    const name = fieldName(member.name);
    const slug = name === "Principal Character" ? "character" : name.toLowerCase().replaceAll(" ","-");
    const seat = resolveValue(member.initializer);
    const field = seat && ts.isObjectLiteralExpression(seat) &&
      seat.properties.find(p=>ts.isPropertyAssignment(p) && fieldName(p.name)==="tools");
    const list = seat && ts.isCallExpression(seat) && fieldName(seat.expression)==="seat" ? seat.arguments[2] :
      field && ts.isPropertyAssignment(field) ? field.initializer : undefined;
    const expected = tools(list);
    if (!expected || !/^[a-z0-9_-]+$/.test(slug)) {
      report(member,"cannot resolve tools for seat "+name);
      continue;
    }
    const file = "guidance/.agents/"+slug+"/tools.yml";
    let saved: unknown;
    try {
      const doc = Bun.YAML.parse(await Bun.file(join(root,file)).text()) as {tools?: unknown};
      saved = doc?.tools;
    } catch {
      report(member,"missing or unreadable "+file);
      continue;
    }
    if (!Array.isArray(saved) || !saved.every(t=>typeof t==="string")) {
      report(member,file+" must contain a tools list of names");
      continue;
    }
    const matrixTools = new Set(expected), allowed = new Set<string>(saved);
    const missing = [...matrixTools].filter(t=>!allowed.has(t));
    const extra = [...allowed].filter(t=>!matrixTools.has(t));
    if (missing.length || extra.length) report(member,file+" differs from SEAT_EPISTEMIC_MATRIX for "+name+
      (missing.length ? " (missing "+missing.join(", ")+")" : "")+(extra.length ? " (extra "+extra.join(", ")+")" : ""));
  }
}

const promptZone = /^src\/(?:pipeline|guidance|minds|wiki|ingestion)\//;
const promptKey = /^(?:systemPrompt|prompt|instructions|roleGuidance|closingCraftReminder|directive)$/;
const modelCall = /^(?:submit|submitToModel|submitPrompt|prompt|speak|ensureActor|classify|complete|completeSimple|stream|streamSimple|generate|generateText|streamText|callModel|invokeModel|sendMessage)$/;
const instruction = /\b(?:you|your|must|should|never|always|do not|avoid|ensure|respond|reply|write|return|output|include|exclude|keep|preserve|describe|follow|generate|summarize|classify|use|read|consider|select|choose|provide|produce|maintain|continue|act as|imagine|answer|remember|ignore|check|explain|format|extract|treat|limit|create|only|stay)\b/i;

function promptLiteral(node: ts.Node): string {
  const expr = ts.skipOuterExpressions(node);
  if (ts.isStringLiteralLikeNode(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) return expr.head.text + expr.templateSpans.map(span=>span.literal.text).join(" ");
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return promptLiteral(expr.left) + promptLiteral(expr.right);
  return "";
}

function checkPrompt(node: ts.Node, report: Report) {
  if (!ts.isStringLiteralLikeNode(node) && !ts.isTemplateExpression(node)) return;
  let expr: ts.Node = node;
  for (let p=node.parent; p && !ts.isSourceFile(p); p=p.parent) {
    if (ts.isFunctionLikeDeclaration(p) || ts.isTypeNode(p) || ts.isStatement(p)) return;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind===ts.SyntaxKind.PlusToken) {
      if (p.right===expr && promptLiteral(p.left)) return;
      expr=p;
    }
    const key = ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isVariableDeclaration(p) ||
      ts.isParameterDeclaration(p) ? p.name : undefined;
    if (key===node) return;
    if (key && promptKey.test(fieldName(key)) ||
        ts.isBinaryExpression(p) && ts.isAssignmentOperator(p.operatorToken.kind) && promptKey.test(fieldName(p.left)) ||
        ts.isCallExpression(p) && modelCall.test(fieldName(p.expression))) {
      const text = promptLiteral(expr).replace(/\s+/g," ").trim();
      if (text.length >= 120 && text.split(/[.!?]+(?:\s+|$)/).filter(s=>/[a-z]/i.test(s)).length >= 2 &&
          instruction.test(text)) report(expr,"move model instructions into guidance/");
      return;
    }
  }
}

// CORE 16.4. Inspect literal nodes and embedded SQL independently of imports.
// Stage names describe claim ownership. A stage-named pack gets no exception.
const packIds=new Set(["economy-core","economy-modern-banking","collectives-governance","outfits-edc","vehicles",
  "travel-tactics","weather","calendar-culture","sheets","d20","combat","castlife","properties-strongholds",
  "health-vitality","endeavors-crafting","comms-media","social-reputation","investigations-mysteries","oaths-quests"]);
function enforceDeclaration(file:string,release:boolean) {
  if (file.startsWith("src/kernel/migrate/") || /^src\/kernel\/ddl\/v5[23]\.ts$/.test(file)) return false;
  return /^(?:src\/(?:kernel|pipeline|api\/(?:server|actions)|blueprints\/(?:sdk|artifacts))\/|src\/blueprints\/index\.ts$)/.test(file)
    || release && file.startsWith("src/studio/");
}
const stageField=/^(stage|holder_stage|holderStage|settlementStage)$/;
function claimStage(node:ts.Node,source:ts.SourceFile) {
  const p=node.parent;
  if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsToken,ts.SyntaxKind.EqualsToken].includes(p.operatorToken.kind))
    return stageField.test(fieldName(p.left===node ? p.right : p.left));
  if (ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p)) return p.initializer===node && stageField.test(fieldName(p.name));
  if (ts.isCallExpression(p)) return fieldName(p.expression)==="settlementClaims" && p.arguments[2]===node;
  if (ts.isLiteralTypeNode(p)) {
    for (let t:ts.Node=p;ts.isTypeNode(t);t=t.parent) {
      if (ts.isPropertySignatureDeclaration(t.parent)) return stageField.test(fieldName(t.parent.name));
      if (ts.isTypeAliasDeclaration(t.parent)) return t.parent.name.text==="ClaimStage" ||
        t.parent.name.text==="Stage" && /\bClaimStage\b/.test(t.getText(source));
    }
  }
  return false;
}
function checkPackId(node:ts.Node,source:ts.SourceFile,report:Report) {
  if (!ts.isStringLiteralLikeNode(node) && !ts.isTemplateExpression(node)) return;
  const value=promptLiteral(node);
  const fail=(id:string)=>report(node,"Blueprint pack ID "+JSON.stringify(id)+" must come from mounted declarations");
  if (packIds.has(value) && !(value==="castlife" && claimStage(node,source))) fail(value);
  for (const m of value.matchAll(/(['"])([\w-]+)\1/g)) {
    if (!packIds.has(m[2])) continue;
    const before=value.slice(0,m.index);
    if (m[2]==="castlife" && /(?:\bholder_stage\s*(?:=|in\s*\([^)]*)|'settlementStage'\s*,)\s*$/i.test(before)) continue;
    fail(m[2]);
  }
  // Table references, qualified verbs and workspace links also bind a pack.
  for (const m of value.matchAll(/(?:^|\/)(?:blueprints|systems)\/([\w-]+)(?=\/|$)|(?:^|[^\w])(?:bp\.|blueprint:|pack:)([\w-]+)(?=[.:/]|$)|^([\w-]+):[\w-]*/g)) {
    const id=m[1] ?? m[2] ?? m[3];
    if (packIds.has(id)) fail(id);
  }
  if (ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind===ts.SyntaxKind.PlusToken && node.parent.left===node) {
    const joined=promptLiteral(node.parent);
    if (packIds.has(joined) && joined!==value) fail(joined);
  }
}

export async function checkBoundaries(root = ROOT, release=process.argv.includes("--release")) {
  const files = sourceFiles(root).filter(file => extensions.test(file));
  const violations: string[] = [];
  await inspectSources(root, files, violations, async (file, source, report, checker) => {
    const bare: ts.Identifier[] = [];
    const hud = file.startsWith("src/studio/hud/");
    const prompts = promptZone.test(file);
    const declarations=enforceDeclaration(file,release);
    if (file==="src/pipeline/seats/index.ts") await checkSeatTools(root,source,report);
    function visit(node: ts.Node) {
      const specifier = moduleSpecifier(node);
      if (specifier) {
        const spec = ts.skipOuterExpressions(specifier);
        if (ts.isStringLiteralLikeNode(spec)) checkImport(root, file, node, spec.text, report);
        else if (file !== "src/supervisor/planes/index.ts") report(node, "cannot check nonliteral import");
      }
      if (!hud) checkSpindle(node, bare, report);
      if (declarations) checkPackId(node,source,report);
      if (prompts) checkPrompt(node,report);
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
