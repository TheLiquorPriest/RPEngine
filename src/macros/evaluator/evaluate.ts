// Core §§4.1–4.4. A render owns one lens, draw stream, reference stack and fuel
// budget. Only compiled syntax is shared across callers or audience previews.
import {
  diagnostic, MAX_AST_NODES, MAX_DEPTH, MAX_EXPANDED_BYTES, MAX_WIKI_DEPTH,
  type MacroAst, type MacroDiagnostic, type Predicate, type Span, type TemplateNode,
} from "../parser/ast";
import { compileMacro } from "../parser/cache";
import { canReadSecret, type SecretTwin } from "../secrets/visibility";
import { SecretTwinIndex } from "../secrets/twins";
import { analyzeCacheZone, assertMacroSurfaceAllowed } from "../zones";
import {
  boundContext, omniscient, visible, type MacroEvalContext, type MacroLookup,
  type MacroResolver, type MacroResult, type MacroValue,
} from "./context";
import { Draws } from "./random";
import { applyPipes, encodeOutput, formatMacroValue } from "./render";

const scopes = ["local", "caller", "scene", "blueprint", "world"] as const;

interface Frame {
  ast: MacroAst;
  depth: number;
  wikiDepth: number;
  origin?: Span;
  secrets?: ReturnType<SecretTwinIndex["registerTemplate"]>;
  blocked?: Span[];
}

function removeRanges(text: string, ranges: Span[], base = 0) {
  let offset = 0, out = "";
  for (const range of ranges) {
    if (range.end <= base || range.start >= base + text.length) continue;
    if (range.start > offset + base) out += text.slice(offset, range.start - base);
    offset = Math.max(offset, range.end - base);
  }
  return out + text.slice(offset);
}

class Exhausted extends Error {
  constructor(readonly detail: MacroDiagnostic) {
    super(detail.code);
  }
}

function compare(left: MacroValue | undefined, op: string, right: MacroValue | undefined) {
  if (left === undefined || right === undefined) return false;
  if (op === "==") return left === right;
  if (op === "!=") return left !== right;
  if (typeof left !== typeof right || typeof left === "object" || typeof right === "object") return false;
  switch (op) {
    case ">": return left > right;
    case "<": return left < right;
    case ">=": return left >= right;
    case "<=": return left <= right;
    default: throw new TypeError("Invalid comparison");
  }
}

class Evaluation {
  readonly result: MacroResult = {
    resolvedText: "", diagnostics: [], sourceChips: [], redactedSpans: [], cacheZoneRank: 0,
  };
  private readonly stack = new Set<string>();
  private readonly drafts = new SecretTwinIndex();
  private readonly registered = new Map<MacroAst, Frame["secrets"]>();
  private readonly draws: Draws;
  private remainingNodes = MAX_AST_NODES;
  private readonly maxBytes: number;
  private readonly warned = new Set<string>();

  constructor(private ctx: MacroEvalContext, private resolver: MacroResolver) {
    this.draws = new Draws(ctx, resolver);
    this.maxBytes = Math.min(ctx.maxExpandedBytes, MAX_EXPANDED_BYTES);
  }

  run(template: string) {
    const root = { start: 0, end: template.length };
    try {
      const frame = { ast: compileMacro(template), depth: 0, wikiDepth: 0 };
      const text = this.expand(frame);
      // The last pass catches copies split across nodes. Individual unmarked
      // sources have already been linted. Do not flag a mark as its own twin.
      const resolved = encodeOutput(this.filterTwins(text, root, true), this.ctx.outputEncoding);
      this.checkBytes(resolved, root);
      this.result.resolvedText = resolved;
    } catch (e) {
      if (e instanceof Exhausted) this.result.diagnostics.push(e.detail);
      else if (e instanceof RangeError && e.message === "ERR_MACRO_AST_LIMIT")
        this.result.diagnostics.push(diagnostic("ERR_MACRO_AST_LIMIT", root));
      else throw e;
      this.result.sourceChips.length = 0;
      this.result.redactedSpans.length = 0;
    }
    return this.result;
  }

  private checkBytes(text: string, span: Span, used = 0) {
    const bytes = used + Buffer.byteLength(text);
    if (bytes > this.maxBytes) throw new Exhausted(diagnostic("ERR_MACRO_BYTE_LIMIT", span));
    return bytes;
  }

  private mark(span: Span, kind: "unavailable" | "secret" | "twin", redacted: boolean) {
    this.result.redactedSpans.push({ start: span.start, end: span.end, kind, redacted });
  }

  // Overlapping copies and multiple marks for one digest combine by intersection.
  // A reader outside the gate never receives the hidden source's identity.
  private checkTwin(record: SecretTwin, span: Span, marked: boolean, composite = false) {
    const allowed = canReadSecret(record, record.normSha256, this.ctx, this.resolver);
    const key = record.normSha256 + ":" + record.sourceRef;
    if ((!marked || composite && !allowed) && !this.warned.has(key)) {
      this.warned.add(key);
      this.result.diagnostics.push({
        ...diagnostic("WARN_SECRET_TWIN_UNMARKED", span),
        ...(omniscient(this.ctx) && record.sourceRef ? { sourceRef: record.sourceRef } : {}),
      });
      this.mark(span, "twin", !allowed);
    }
    return allowed;
  }

  private filterTwins(text: string, span: Span, marked = false) {
    if (!text || !this.drafts.size && !this.resolver.secretTwins?.size) return text;
    const denied: Span[] = [];
    for (const index of [this.drafts, this.resolver.secretTwins]) {
      if (!index) continue;
      for (const match of index.matches(text))
        if (!this.checkTwin(match.record, span, marked, true)) denied.push(match);
    }
    return denied.length ? removeRanges(text, denied.sort((a, b) => a.start - b.start)) : text;
  }

  // Unmarked copies can themselves contain macros. Fence those source spans
  // before resolving any embedded token, even if its expanded spelling differs.
  private protectTemplateCopies(frame: Frame) {
    const denied: Span[] = [];
    for (const index of [this.drafts, this.resolver.secretTwins]) {
      if (!index?.size) continue;
      for (const match of index.matches(frame.ast.source, true)) {
        let marked = false;
        if (frame.secrets) for (const node of frame.secrets.keys()) {
          if (match.start >= node.bodyRange.start && match.end <= node.bodyRange.end) {
            marked = true;
            break;
          }
        }
        if (!this.checkTwin(match.record, frame.origin ?? match, marked)) denied.push(match);
      }
    }
    if (denied.length) frame.blocked = denied.sort((a, b) => a.start - b.start);
  }

  private expand(frame: Frame) {
    const { ast, origin } = frame;
    this.remainingNodes -= ast.nodeCount;
    if (this.remainingNodes < 0) throw new Exhausted(diagnostic("ERR_MACRO_AST_LIMIT", origin ?? { start: 0, end: ast.source.length }));
    if (!ast.nodes.length && ast.diagnostics.length) {
      for (const item of ast.diagnostics) this.result.diagnostics.push(diagnostic(item.code, origin ?? item));
      return "";
    }
    if (ast.hasSecrets) {
      if (!this.registered.has(ast))
        this.registered.set(ast, this.drafts.registerTemplate(ast, "", this.ctx, this.resolver));
      frame.secrets = this.registered.get(ast);
    }
    this.protectTemplateCopies(frame);
    const zone = analyzeCacheZone(ast, this.ctx.cacheZone);
    if (zone.effectiveCacheZoneRank > this.result.cacheZoneRank) this.result.cacheZoneRank = zone.effectiveCacheZoneRank;
    for (const item of zone.diagnostics) this.result.diagnostics.push(diagnostic(item.code, origin ?? item));
    return this.nodes(ast.nodes, frame, false);
  }

  private nodes(nodes: readonly TemplateNode[], frame: Frame, marked: boolean): string {
    let output = "", bytes = 0;
    for (const node of nodes) {
      const span = frame.origin ?? node;
      let chunk = "";
      if (frame.blocked?.some(range => range.start < node.end && range.end > node.start)) {
        if (node.kind === "text") {
          if (node.end - node.start !== node.value.length) continue;
          chunk = removeRanges(node.value, frame.blocked, node.start);
          bytes = this.checkBytes(chunk, span, bytes);
          output += chunk;
          continue;
        }
        if (node.kind !== "secret" && node.kind !== "if") continue;
      }
      switch (node.kind) {
        case "invalid":
          // A transcluded error refers to its call site, never its private arguments.
          this.result.diagnostics.push(frame.origin ? diagnostic(node.diagnostic.code, span) : node.diagnostic);
          continue;
        case "text":
          this.checkBytes(node.value, span);
          chunk = this.filterTwins(node.value, span, marked);
          break;
        case "if": {
          const branch = this.predicate(node.predicate, span) ? node.yes : node.no;
          chunk = this.nodes(branch, frame, marked);
          break;
        }
        case "secret": {
          const { record, fault } = frame.secrets!.get(node)!;
          if (fault) this.result.diagnostics.push(diagnostic(fault, span));
          const allowed = canReadSecret(record, record.normSha256, this.ctx, this.resolver);
          this.mark(span, "secret", !allowed);
          if (allowed) chunk = this.nodes(node.body, frame, true);
          break;
        }
        case "expression": chunk = this.expression(node, frame, span, marked);
      }
      bytes = this.checkBytes(chunk, span, bytes);
      output += chunk;
    }
    return output;
  }

  private read(query: MacroLookup, span: Span) {
    const { ctx } = this;
    if (query.kind === "knows" && !omniscient(ctx) && !["self", "pov", ctx.viewerSeatId].includes(query.args[0]))
      return this.unavailable(span);
    for (const scope of scopes) {
      const binding = this.resolver.lookup(scope, query, ctx);
      if (!binding) continue;
      if (!visible(binding.visibility, ctx)) break;
      return binding;
    }
    // A miss and a refusal must produce the same diagnostics for a given query.
    // Only flag an unknown bare symbol, never an unknown member of a private projection.
    if (query.kind === "path" && !query.path.includes(".")
      && query.path !== "WORLD_LAW" && query.path !== "CRAFT_VOICE")
      this.result.diagnostics.push(diagnostic("ERR_MACRO_UNKNOWN", span));
    return this.unavailable(span);
  }

  private unavailable(span: Span) {
    this.result.diagnostics.push(diagnostic("WARN_MACRO_UNAVAILABLE", span));
    this.mark(span, "unavailable", true);
    return undefined;
  }

  private predicate(pred: Predicate, span: Span): MacroValue | undefined {
    switch (pred.kind) {
      case "literal": return pred.value;
      case "not": return !this.predicate(pred.operand, span);
      case "exists": return !!formatMacroValue(this.predicate(pred.operand, span));
      case "knows": case "in_scene": case "path": {
        const value = this.read(pred, span)?.value;
        if (value === undefined) return;
        const text = formatMacroValue(value);
        this.checkBytes(text, span);
        if (this.filterTwins(text, span) !== text) return;
        return typeof value === "object" ? text : value;
      }
      case "binary": {
        const left = this.predicate(pred.left, span);
        if (pred.op === "&&") return !!left && !!this.predicate(pred.right, span);
        if (pred.op === "||") return !!left || !!this.predicate(pred.right, span);
        return compare(left, pred.op, this.predicate(pred.right, span));
      }
    }
  }

  private expression(node: Extract<TemplateNode, { kind: "expression" }>, frame: Frame, span: Span, marked: boolean) {
    const { expr, pipes } = node;
    if (this.ctx.preserveWikiLinks && expr.kind === "wiki" && frame.ast.source.startsWith("[[", node.start)
      && (expr.label !== undefined || !expr.key.includes("#"))) {
      return this.filterTwins(frame.ast.source.slice(node.start, node.end), span, marked);
    }
    let value: MacroValue | undefined, sourceRef: string | undefined;
    if ("choices" in expr || expr.kind === "roll") {
      value = this.draws.draw(expr, frame.ast.hash, node.start);
      if (value === undefined) throw new Exhausted(diagnostic("ERR_MACRO_AST_LIMIT", span));
    } else {
      const binding = this.read(expr, span);
      value = binding?.value;
      sourceRef = binding?.sourceRef;
      if (binding && (expr.kind === "wiki" || expr.kind === "outlet")) {
        if (expr.label !== undefined) value = expr.label;
        else {
          const id = expr.kind + ":" + expr.key;
          const wikiDepth = frame.wikiDepth + Number(expr.kind === "wiki");
          if (this.stack.has(id) || frame.depth >= Math.min(MAX_DEPTH, this.ctx.maxDepth)
            || wikiDepth > Math.min(MAX_WIKI_DEPTH, this.ctx.maxWikiTransclusionDepth)) {
            this.result.diagnostics.push(diagnostic("ERR_MACRO_RECURSION_LIMIT", span));
            value = undefined;
          } else {
            this.stack.add(id);
            try {
              const text = formatMacroValue(value);
              this.checkBytes(text, span);
              value = this.expand({ ast: compileMacro(text), depth: frame.depth + 1, wikiDepth, origin: span });
            } finally {
              this.stack.delete(id);
            }
          }
        }
      }
    }
    const raw = formatMacroValue(value);
    this.checkBytes(raw, span);
    const transcluded = expr.kind === "wiki" || expr.kind === "outlet";
    // Only Wiki and outlet bindings carry templates. A scalar must never smuggle
    // an unresolved token or start another round of interpretation.
    const filtered = !transcluded && raw.includes("{{") ? "" : this.filterTwins(raw, span, marked || transcluded);
    if (!transcluded && raw.includes("{{")) this.unavailable(span);
    if (filtered !== raw) value = filtered;
    if (sourceRef && filtered && !frame.origin) this.result.sourceChips.push({ start: span.start, end: span.end, sourceRef });
    const output = applyPipes(value, pipes);
    if (!output && !pipes.some(pipe => typeof pipe === "object"))
      this.result.diagnostics.push(diagnostic("WARN_MACRO_MISSING_FALLBACK", span));
    return output;
  }
}

export function evaluateMacro(template: string, ctx: MacroEvalContext, resolver: MacroResolver): MacroResult {
  assertMacroSurfaceAllowed(ctx.surface);
  return new Evaluation(boundContext(ctx), resolver).run(template);
}
