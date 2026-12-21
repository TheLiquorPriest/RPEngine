// CORE §§4.4, 11.1. The overlay worker and prompt compiler share one public world projection.
import { compileMacro } from "../macros/parser/cache";
import type { Span, TemplateNode } from "../macros/parser/ast";

function secretSpans(nodes: readonly TemplateNode[], spans: Span[]) {
  for (const node of nodes) {
    if (node.kind === "secret") spans.push(node);
    if (node.kind === "if") {
      secretSpans(node.yes, spans);
      secretSpans(node.no, spans);
    }
  }
}

export function publicWorld(content: string): string {
  // Resolve both kinds of ranges against the original text. Removing one
  // language first could erase the opening delimiter of an overlapping span.
  const hidden: Span[] = [];
  if (content.includes("{{")) secretSpans(compileMacro(content).nodes, hidden);
  let depth = 0, start = 0;
  for (const mark of content.matchAll(/<!--\s*(\/?)gm-only\b(\s*-->)?/gi)) {
    if (!mark[1]) {
      if (depth++ === 0) start = mark.index;
    } else if (depth && mark[2] && --depth === 0) {
      hidden.push({ start, end: mark.index + mark[0].length });
    }
  }
  if (depth) hidden.push({ start, end: content.length });
  let offset = 0, result = "";
  for (const span of hidden.sort((a, b) => a.start - b.start)) {
    if (span.start > offset) result += content.slice(offset, span.start);
    offset = Math.max(offset, span.end);
  }
  result += content.slice(offset);
  // An invalid conditional can discard a subtree from the compiled AST.
  // Never publish text after an opener left without an authoritative range.
  const unresolved = result.search(/\{\{-?\s*#\s*secret/i);
  return unresolved < 0 ? result : result.slice(0, unresolved);
}
