// Tier-0 public surface for Core §4, Macro API §8 and the authoring inspector.
export {
  GRAMMAR_VERSION, MAX_AST_NODES, MAX_DEPTH, MAX_EXPANDED_BYTES, MAX_WIKI_DEPTH,
  type MacroAst, type MacroDiagnostic, type DiagnosticCode, type Span, type SecretNode,
  type TemplateNode, type Expression, type Predicate, type Pipe,
} from "./parser/ast";
export { AST_CACHE_LIMITS, MacroAstCache, compileMacro } from "./parser/cache";
export { secretDigest, SecretTwinIndex, type TwinMatch } from "./secrets/twins";
export type { SecretGate, SecretTwin } from "./secrets/visibility";
export {
  ALLOWED_MACRO_SURFACES, FORBIDDEN_MACRO_SURFACES, MacroSurfaceForbiddenError, type CacheZoneRank, type MacroSurface,
} from "./zones";
export {
  AUTOCOMPLETE_GROUPS, type MacroAudience, type MacroBinding, type MacroEvalContext,
  type MacroLookup, type MacroResolver, type MacroResult, type MacroScope, type MacroSymbol,
  type MacroValue, type OutputEncoding, type RedactedSpan, type ScalarAmount, type SourceChip, type Visibility,
} from "./evaluator/context";
export * from "./evaluator/preview";
export * from "./evaluator/schemas";
