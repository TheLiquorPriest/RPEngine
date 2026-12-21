// CORE §§4.1, 8.3. Only the migration facet owns timer, lottery and outlet semantics.
import { compileLinearRegex, initLinearRegexWasm } from "rp-harness/helpers";
import { kernelValidators, type NativeCanonActivation, type LegacyTriggerFacetReadOnly,
  type CanonActivationRule } from "../../kernel/types";
import { compileMacro } from "../../macros/parser/cache";
import type { TemplateNode } from "../../macros/parser/ast";
import { invalid, stripInteriority } from "../search/scope";

type Keyword = NonNullable<NativeCanonActivation["customKeywordRule"]>;
type Legacy = LegacyTriggerFacetReadOnly;
const forbidden = ["stickyTurns","cooldownTurns","delayTurns","probability","inclusionGroup","outletName"];
export function rejectTimers(value: object) {
  if (forbidden.some(k => Object.hasOwn(value, k))) throw new TypeError("Invalid native activation field.");
}

export function validateNativeActivation(rule: NativeCanonActivation) {
  rejectTimers(rule);
  if (!kernelValidators.nativeCanonActivation.check(rule)) throw new TypeError("Invalid native activation.");
  const keyword = rule.customKeywordRule;
  if (keyword) for (const term of keyword.terms) {
    if (!term.trim()) throw new TypeError("Invalid empty keyword.");
    if (keyword.matchMode === "re2") matcher(term,keyword,true);
  }
  return rule;
}

// The ingestion tray commits approved World Book entries as create-only Layer 1
// records. Move the old trigger data into its read-only facet at that boundary.
export function importedTriggers(r:CanonActivationRule) {
  if (!kernelValidators.canonActivationRule.check(r)) throw new TypeError("Invalid imported activation.");
  const outlet=r.promptSlot.startsWith("OUTLET:") ? r.promptSlot.slice(7) : undefined;
  const legacyTriggerFacet:Legacy={
    readOnlyMigrationFacet:true,retired:r.mode==="manual",fallbackOnlyWhenUnbound:false,
    primaryKeys:r.primaryKeys ?? [],secondaryKeys:r.secondaryKeys,selective:!!r.secondaryKeys?.length,
    selectiveLogic:r.secondaryLogic ?? "AND_ANY",useRegex:false,excludeGreeting:false,
    probability:r.probability,useProbability:r.probability!==1,
    stickyTurns:r.persistence.kind==="turns" ? r.persistence.value : undefined,
    cooldownTurns:r.persistence.cooldownTurns,delayTurns:r.persistence.minTurnDelay,
    inclusionGroup:r.inclusionGroup && {...r.inclusionGroup,groupOverride:false},outletName:outlet,
  };
  const nativeActivation:NativeCanonActivation={
    presencePolicy:r.mode==="manual" ? "reference_only" : r.mode==="always_on" ? "always_active" : "when_connected_to_scene",
    boundEntityIds:r.boundEntityIds ?? [],vectorSemanticEnabled:r.vectorSemanticEnabled,audienceLayers:r.audienceLayers,
  };
  return {nativeActivation,legacyTriggerFacet};
}

// Existing world and rehearsal callers supply the kernel's manual rule.
export function nativeRule(a: { nativeActivation?: NativeCanonActivation; activationRule?: CanonActivationRule; entityId?: string }) {
  if (a.nativeActivation) return validateNativeActivation(a.nativeActivation);
  const r = a.activationRule;
  if (r && (!kernelValidators.canonActivationRule.check(r) || r.inclusionGroup || r.probability !== 1 ||
      r.persistence.kind !== "none" || r.persistence.cooldownTurns || r.persistence.minTurnDelay ||
      r.promptSlot.startsWith("OUTLET:"))) throw new TypeError("Invalid native activation rule.");
  return validateNativeActivation({
    presencePolicy: r?.mode === "manual" ? "reference_only" : r?.mode === "always_on" ? "always_active" : "when_connected_to_scene",
    boundEntityIds: r?.boundEntityIds ?? (a.entityId ? [a.entityId] : []),
    ...(r?.primaryKeys?.length && { customKeywordRule: { terms:r.primaryKeys, matchMode:"any",
      caseSensitive:r.caseSensitive, wholeWord:r.wholeWord } }),
    vectorSemanticEnabled:r?.vectorSemanticEnabled ?? true,
    audienceLayers:r?.audienceLayers ?? ["company","narrator","gm","public_cast"],
  });
}

function matcher(term: string, options: Pick<Keyword,"caseSensitive"|"wholeWord">, regex: boolean) {
  if (!regex && !options.wholeWord) {
    const key = options.caseSensitive ? term : term.toLowerCase();
    return (text: string) => !!key && (options.caseSensitive ? text : text.toLowerCase()).includes(key);
  }
  const source = regex ? term : term.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const pattern = options.wholeWord ? "(?:^|[^\\p{L}\\p{N}_])(?:" + source + ")(?:$|[^\\p{L}\\p{N}_])" : source;
  const result = compileLinearRegex(pattern, options.caseSensitive ? "u" : "iu");
  if (!result.ok) throw new TypeError("Invalid linear regular expression. " + result.message);
  return result.compiled.test;
}

export async function prepareRegex() { await initLinearRegexWasm(); }
export function matchesNativeKeyword(rule: Keyword, text: string) {
  const match = (term: string) => matcher(term,rule,rule.matchMode==="re2")(text);
  return rule.matchMode === "all" ? rule.terms.every(match) : rule.terms.some(match);
}

export function matchesLegacyTrigger(facet: Legacy, text: string) {
  const match = (term: string) => matcher(term,{caseSensitive:false,wholeWord:false},facet.useRegex)(text);
  if (facet.retired || !facet.primaryKeys.some(match)) return false;
  const secondary = facet.secondaryKeys;
  if (!facet.selective || !secondary?.length) return true;
  switch (facet.selectiveLogic) {
    case "AND_ALL": return secondary.every(match);
    case "NOT_ANY": return !secondary.some(match);
    case "AND_ANY": return secondary.some(match);
    case "NOT_ALL": return !secondary.every(match);
  }
}

function outletNodes(text: string) {
  const result: {start:number; end:number; key:string}[] = [];
  function visit(nodes: readonly TemplateNode[]) {
    for (const n of nodes) {
      if (n.kind === "if") { visit(n.yes); visit(n.no); }
      if (n.kind === "secret") visit(n.body);
      if (n.kind === "expression" && n.expr.kind === "outlet")
        result.push({start:n.start,end:n.end,key:n.expr.key});
    }
  }
  visit(compileMacro(text).nodes);
  return result;
}
export function outletKeys(text:string) { return outletNodes(text).map(n=>n.key); }
export function hasOutlets(text: string) { return outletNodes(text).length > 0; }

// Resolve only providers selected under this very same audience and group lottery.
// Expand a dependency after its children. Never parse a replacement as a new directive.
export function expandLegacyOutlets(text: string, providers: ReadonlyMap<string,string>, initialDepth=0) {
  const visiting = new Set<string>();
  function expand(source: string, depth: number): string {
    let start = 0, result = "";
    for (const node of outletNodes(source)) {
      if (depth >= 5 || visiting.has(node.key)) invalid("Legacy outlet cycle or depth limit.");
      visiting.add(node.key);
      result += source.slice(start,node.start) + expand(providers.get(node.key) ?? "",depth+1);
      visiting.delete(node.key);
      start = node.end;
      if (Buffer.byteLength(result)>131072) invalid("Legacy outlet expansion is too large.");
    }
    result += source.slice(start);
    if (Buffer.byteLength(result)>131072) invalid("Legacy outlet expansion is too large.");
    return result;
  }
  return expand(text,initialDepth);
}

// Prior speech and action may contain editor marks. Unclosed private ranges run to EOF.
export function scanText(raw: string) {
  const ast = compileMacro(stripInteriority(raw));
  if (ast.diagnostics.some(d=>d.code.endsWith("_LIMIT"))) return "";
  return ast.nodes.map(n=>n.kind==="text" ? n.value : " ").join("")
    .replace(/<wi-exclude\b[^>]*>[\s\S]*?(?:<\/wi-exclude>|$)|\(\(\(\s*OOC\b[\s\S]*?(?:\)\)\)|$)|\*\*[\s\S]*?(?:\*\*|$)|\[[^\]]*(?:\]|$)/gi," ");
}
