// CORE §§1.3, 4.1, 8.3. Only the migration facet owns timer, lottery and outlet semantics.
import { compileLinearRegex, initLinearRegexWasm } from "rp-harness/helpers";
import { kernelValidators, type NativeCanonActivation, type LegacyTriggerFacetReadOnly,
  type CanonActivationRule } from "../../kernel/types";
import { compileMacro } from "../../macros/parser/cache";
import type { TemplateNode } from "../../macros/parser/ast";
import { BoundedLru } from "../../supervisor/lru";
import { invalid, stripInteriority } from "../search/scope";

type Legacy = LegacyTriggerFacetReadOnly;
type Keyword = NonNullable<NativeCanonActivation["customKeywordRule"]> &
  Partial<Pick<Legacy,"secondaryKeys"|"selectiveLogic">>;
export type ImportedRule = CanonActivationRule & {
  useRegex?:boolean; excludeGreeting?:boolean; groupOverride?:boolean;
  inclusionGroup?:NonNullable<CanonActivationRule["inclusionGroup"]> & {groupOverride?:boolean};
};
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
export function importedTriggers(r:ImportedRule) {
  // Only the migration facet accepts these fields. Validate the remaining
  // closed rule and the optional booleans without widening native authoring.
  const {useRegex=false,excludeGreeting=false,groupOverride=false,inclusionGroup,...rule}=r;
  const {groupOverride:override=groupOverride,...group}=inclusionGroup ?? {};
  if (![useRegex,excludeGreeting,groupOverride,override].every(v=>typeof v==="boolean") ||
      !kernelValidators.canonActivationRule.check(inclusionGroup===undefined ? rule : {...rule,inclusionGroup:group}))
    throw new TypeError("Invalid imported activation.");
  const outlet=r.promptSlot.startsWith("OUTLET:") ? r.promptSlot.slice(7) : undefined;
  const legacyTriggerFacet:Legacy={
    readOnlyMigrationFacet:true,retired:r.mode==="manual",fallbackOnlyWhenUnbound:false,
    primaryKeys:r.primaryKeys ?? [],secondaryKeys:r.secondaryKeys,selective:!!r.secondaryKeys?.length,
    selectiveLogic:r.secondaryLogic ?? "AND_ANY",useRegex,excludeGreeting,
    probability:r.probability,useProbability:r.probability!==1,
    stickyTurns:r.persistence.kind==="turns" ? r.persistence.value : undefined,
    cooldownTurns:r.persistence.cooldownTurns,delayTurns:r.persistence.minTurnDelay,
    inclusionGroup:inclusionGroup && {...inclusionGroup,groupOverride:override},outletName:outlet,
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

const wordChar = /[\p{L}\p{N}_]/u;
const regexTests = new BoundedLru<string, (text: string) => boolean>({
  maxEntries: 256,
  maxBytes: 1_048_576,
  sizeOf: (_, key) => key.length * 2,
});

function matcher(term: string, options: Pick<Keyword,"caseSensitive"|"wholeWord">, regex: boolean) {
  if (!regex) {
    const key = options.caseSensitive ? term : term.toLowerCase();
    if (!key) return () => false;
    if (!options.wholeWord) return (text: string) => (options.caseSensitive ? text : text.toLowerCase()).includes(key);
    return (text: string) => {
      const haystack = options.caseSensitive ? text : text.toLowerCase();
      let pos = 0;
      while (pos <= haystack.length - key.length) {
        const idx = haystack.indexOf(key, pos);
        if (idx < 0) return false;
        const end = idx + key.length;
        // Each adjacent Unicode code point can occupy two UTF-16 code units.
        const before = idx > 0 ? Array.from(haystack.slice(Math.max(0, idx - 2), idx)).at(-1)! : "";
        const after = end < haystack.length ? Array.from(haystack.slice(end, Math.min(haystack.length, end + 2)))[0]! : "";
        if ((!before || !wordChar.test(before)) && (!after || !wordChar.test(after))) return true;
        pos = idx + 1;
      }
      return false;
    };
  }
  const pattern = options.wholeWord ? "(?:^|[^\\p{L}\\p{N}_])(?:" + term + ")(?:$|[^\\p{L}\\p{N}_])" : term;
  const flags = options.caseSensitive ? "u" : "iu";
  const cacheKey = `${flags}\0${pattern}`;
  const cached = regexTests.get(cacheKey);
  if (cached) return cached;
  const result = compileLinearRegex(pattern, flags);
  if (!result.ok) throw new TypeError("Invalid linear regular expression. " + result.message);
  regexTests.set(cacheKey, result.compiled.test);
  return result.compiled.test;
}

export async function prepareRegex() { await initLinearRegexWasm(); }

// Native keyword JSON has a closed schema. Join its deterministic secondary
// conditions from the retained import facet even after retiring the timers.
export function conceptualKeyword(rule:Keyword,facet:Legacy):Keyword {
  if (!facet.selective || !facet.secondaryKeys?.length || rule.terms.length!==facet.primaryKeys.length ||
      !rule.terms.every((key,i)=>key===facet.primaryKeys[i])) return rule;
  return {...rule,secondaryKeys:facet.secondaryKeys,selectiveLogic:facet.selectiveLogic};
}

export function matchesNativeKeyword(rule: Keyword, text: string) {
  const match = (term: string) => matcher(term,rule,rule.matchMode==="re2")(text);
  const primary=rule.matchMode==="all" ? rule.terms.every(match) : rule.terms.some(match);
  return primary && matchesSecondary(rule.secondaryKeys,rule.selectiveLogic,match);
}

export function matchesLegacyTrigger(facet: Legacy, text: string, options?: {caseSensitive?:boolean; wholeWord?:boolean}) {
  const flags={caseSensitive:options?.caseSensitive ?? false,wholeWord:options?.wholeWord ?? false};
  const match = (term: string) => matcher(term,flags,facet.useRegex)(text);
  if (facet.retired || !facet.primaryKeys.some(match)) return false;
  return !facet.selective || matchesSecondary(facet.secondaryKeys,facet.selectiveLogic,match);
}

function matchesSecondary(secondary:Keyword["secondaryKeys"],logic:Keyword["selectiveLogic"],match:(term:string)=>boolean) {
  if (!logic || !secondary?.length) return true;
  switch (logic) {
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
  const visible=stripInteriority(raw)
    .replace(/\[\[\s*(?:whisper|ooc)\b[^\]]*\]\][\s\S]*?(?:\[\[\s*\/(?:whisper|ooc)\s*\]\]|$)/gi," ")
    .replace(/<(whisper|ooc)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi," ");
  const ast = compileMacro(visible);
  if (ast.diagnostics.some(d=>d.code.endsWith("_LIMIT"))) return "";
  return ast.nodes.map(n=>n.kind==="text" ? n.value : " ").join("")
    .replace(/<wi-exclude\b[^>]*>[\s\S]*?(?:<\/wi-exclude>|$)|\(\(\(\s*OOC\b[\s\S]*?(?:\)\)\)|$)|\*\*[\s\S]*?(?:\*\*|$)|\[[^\]]*(?:\]|$)/gi," ");
}
