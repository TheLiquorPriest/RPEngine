// Core §§4.1–4.2. Surface eligibility precedes parsing. Lint both arms without resolving data.
import { diagnostic, type MacroAst, type MacroDiagnostic, type Predicate, type TemplateNode } from "../parser/ast";

export const ALLOWED_MACRO_SURFACES = Object.freeze([
  "guidance", "blueprint_fragment", "wiki", "persona_opening", "receipt", "composer_snippet",
] as const);
export const FORBIDDEN_MACRO_SURFACES = Object.freeze([
  "committed_prose", "committed_memory", "tool_json", "sql", "quickjs_source",
] as const);
export type MacroSurface = typeof ALLOWED_MACRO_SURFACES[number];
export type CacheZoneRank = 0 | 1 | 2 | 3;

export class MacroSurfaceForbiddenError extends Error {
  readonly code = "ERR_MACRO_SURFACE_FORBIDDEN";
  constructor(readonly surface: string) {
    super("Macros cannot be expanded on this surface.");
    this.name = "MacroSurfaceForbiddenError";
  }
}

export function assertMacroSurfaceAllowed(surface: string): asserts surface is MacroSurface {
  if (!ALLOWED_MACRO_SURFACES.some(s => s === surface)) throw new MacroSurfaceForbiddenError(surface);
}

function pathRank(path: string): CacheZoneRank {
  if (path === "WORLD_LAW" || path === "CRAFT_VOICE") return 0;
  if (path === "world.title" || path === "self.name" || path === "self.gender" ||
    path === "self.pronouns" || path.startsWith("self.pronouns.")) return 1;
  if (path === "world.clock" || path.startsWith("world.clock.") || path.startsWith("bp.")) return 3;
  return 2;
}

const highest = (a: CacheZoneRank, b: CacheZoneRank): CacheZoneRank => a > b ? a : b;
function predicateRank(predicate: Predicate): CacheZoneRank {
  switch (predicate.kind) {
    case "path": return pathRank(predicate.path);
    case "knows": case "in_scene": return 2;
    case "not": case "exists": return predicateRank(predicate.operand);
    case "binary": return highest(predicateRank(predicate.left), predicateRank(predicate.right));
    case "literal": return 0;
  }
}

function nodeRank(node: TemplateNode): CacheZoneRank {
  if (node.kind === "if") return predicateRank(node.predicate);
  if (node.kind === "secret") return 2;
  if (node.kind !== "expression") return 0;
  const expr = node.expr;
  switch (expr.kind) {
    case "path": return pathRank(expr.path);
    case "call": return expr.name === "clock" ? 3 : expr.name === "known_name" ? 2 : 1;
    case "outlet": return expr.key.startsWith("static/") ? 0 : 2;
    case "wiki": return 2;
    case "roll": case "pick": case "random": return 3;
  }
}

export function analyzeCacheZone(ast: MacroAst, declaredZone?: CacheZoneRank) {
  let effectiveCacheZoneRank: CacheZoneRank = 0;
  const diagnostics: MacroDiagnostic[] = [];
  function visit(nodes: readonly TemplateNode[]) {
    for (const node of nodes) {
      const rank = nodeRank(node);
      effectiveCacheZoneRank = highest(effectiveCacheZoneRank, rank);
      if (declaredZone !== undefined && rank > declaredZone)
        diagnostics.push(diagnostic("WARN_MACRO_CACHE_ZONE_BREACH", node));
      if (node.kind === "if") {
        visit(node.yes);
        visit(node.no);
      } else if (node.kind === "secret") visit(node.body);
    }
  }
  visit(ast.nodes);
  return { effectiveCacheZoneRank: effectiveCacheZoneRank as CacheZoneRank, diagnostics };
}
