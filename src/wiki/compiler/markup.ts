// CORE §§4.1–4.4, 8.2. Extract Wiki edges and secret ranges at edit time. Only the visible
// fragments go to the uniform macro evaluator, including for the activation simulator.
import type { MacroResult } from "../../macros";
import { compileMacro } from "../../macros/parser/cache";
import { evaluateMacro } from "../../macros/evaluator/evaluate";
import { secretDigest, SecretTwinIndex } from "../../macros/secrets/twins";
import { macroContext, projection } from "./projection";
import type { MacroEvalContext } from "../../kernel/types";
import { invalid, type Db, type MembraneAcl, type Viewer, type WikiScope } from "../search/scope";

export type MacroEvaluator = (template: string, context: MacroEvalContext) => string;
export interface WikiLink { target: string; section: string; label?: string }
export interface Fragment {
  text: string;
  acl: MembraneAcl;
  digests: string[];
  links: WikiLink[];
}
export const publicAcl: MembraneAcl = { visibility: "public" };

export const digest = secretDigest;
export function linksOf(text: string): WikiLink[] {
  const links: WikiLink[] = [];
  for (const match of text.matchAll(/\[\[([^\[\]#|\n]+)(?:#([^\[\]|\n]*))?(?:\|([^\[\]\n]*))?\]\]/gu)) {
    const target = match[1].trim();
    if (target) links.push({ target, section: match[2]?.trim() ?? "", ...(match[3] && { label: match[3] }) });
  }
  return links;
}

export async function parseMarkup(sql: Db, s: WikiScope, seq: number, markdown: string, root = publicAcl) {
  if (Buffer.byteLength(markdown) > 131072) invalid("Wiki article exceeds the macro byte budget.");
  const ast = compileMacro(markdown);
  if (ast.diagnostics.some(d => d.code.endsWith("_LIMIT"))) invalid("Too many Wiki nodes.");
  const parts: Fragment[] = [];
  const secrets: { hash: string; acl: MembraneAcl }[] = [];
  function append(text: string, acl: MembraneAcl) {
    if (text) parts.push({
      text, acl, digests: [...new Set([digest(text), ...text.split(/\n\s*\n/u).filter(Boolean).map(digest)])], links: linksOf(text)
    });
  }
  if (!ast.hasSecrets) append(markdown, root);
  else {
    const index = new SecretTwinIndex(), v = { seat: "", omniscient: true };
    const resolver = await projection(sql, s, v, seq, [markdown], [], true);
    const nodes = index.registerTemplate(ast, "article", macroContext(s, v, seq, ast.hash), resolver);
    const rules = new Map([...index.entries()].map(record => {
      const { knownSeatIds: known, hiddenFromSeatIds } = record;
      const publicGate = !known.length && hiddenFromSeatIds.length > 0;
      const acl: MembraneAcl = {
        visibility: publicGate && root.visibility === "public" ? "public" : "secret",
        knownSeatIds: root.visibility === "public" ? known :
          (root.knownSeatIds ?? []).filter(id => publicGate || known.includes(id)),
        hiddenFromSeatIds: [...hiddenFromSeatIds, ...root.hiddenFromSeatIds ?? []],
      };
      secrets.push({ hash: record.normSha256, acl });
      return [record.normSha256, acl] as const;
    }));
    // The parser gives original offsets even for nested and malformed blocks. Only
    // remove the delimiters. Dynamic expressions remain intact until a lens is bound.
    const stack: { end: number; bodyEnd: number; acl: MembraneAcl }[] = [];
    let cursor = 0;
    function flush(until: number) {
      while (stack.length && stack.at(-1)!.end <= until) {
        const parent = stack.pop()!;
        append(markdown.slice(cursor, parent.bodyEnd), parent.acl);
        cursor = parent.end;
      }
      append(markdown.slice(cursor, until), stack.at(-1)?.acl ?? root);
    }
    for (const [node, { record, fault }] of nodes) {
      if (fault && !node.invalid) invalid("Identify the secret audience unambiguously.");
      flush(node.start);
      stack.push({ end: node.end, bodyEnd: node.bodyRange.end, acl: rules.get(record.normSha256) ?? { visibility: "secret" } });
      cursor = node.bodyRange.start;
    }
    flush(markdown.length);
  }
  if (parts.length > 512 || parts.reduce((n, p) => n + p.links.length, 0) > 512) invalid("Too many Wiki nodes.");
  return { parts, secrets };
}

export async function renderer(sql: Db, s: WikiScope, v: Viewer, seq: number, texts: string[], evaluate?: MacroEvaluator) {
  const resolver = evaluate ? undefined : await projection(sql, s, v, seq, texts, [v.seat], true);
  return (slug: string, text: string): Pick<MacroResult, "resolvedText"> & Partial<MacroResult> => {
    const ctx = macroContext(s, v, seq, slug);
    if (evaluate) return { resolvedText: evaluate(text, {
      ...ctx, viewerRole: v.omniscient ? "Author" : "Principal Character", surface: "markdown_prose"
    }) };
    return evaluateMacro(text, { ...ctx, preserveWikiLinks: true }, resolver!);
  };
}

// Search indexes literal text and navigation edges only. It must not roll or resolve a template.
export function literal(text: string) {
  return compileMacro(text).nodes.map(node => {
    if (node.kind === "text") return node.value;
    if (node.kind === "expression" && node.expr.kind === "wiki" && text.startsWith("[[", node.start))
      return text.slice(node.start, node.end);
    return "";
  }).join("");
}
