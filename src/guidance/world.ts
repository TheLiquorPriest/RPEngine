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

// CORE §15.3. Use the same vocabulary at compilation and at the standing
// workspace boundary. Never expose a private section by deleting its label.
const fourthWall=/\b(?:D165|D98|D49|ODCF|bids?|whisper_bid|scene turn|beats?|understudy|narrator|author|showrunner|co[- ]writer|gm|keeper|clerk|prompts?|LLMs?|roleplay|protagonist|turnSeq|beatIndex|retcon[ _-]?fences?|protected[ _-]?unknown[ _-]?locks?|your director['’]s note|(?:BOUNDARIES|WORLD|SHOWRUNNER_NOTES|WRITING|SIMULATION|TURN)\.md)\b/gi;
const foreign=/\b(?:player_persona|privateBackstory)\b/gi;
const macros=/\{\{[\s\S]*?\}\}|\{\{[^\n]*/g;
export function auditCharacterMembrane(text:string,foreignPersonas:readonly string[]=[]) {
  const hits=(pattern:RegExp)=>[...new Set(text.match(pattern) ?? [])];
  return {fourthWallHits:hits(fourthWall),unexpandedMacros:hits(macros),
    foreignPersonaHits:[...hits(foreign),...foreignPersonas.filter(t=>t.trim() && text.includes(t))]};
}
export function castText(value:string) {
  const text=publicWorld(value).replace(macros,"").replace(/\[\[thought:[^\]]*\]\][\s\S]*?(?:\[\[\/thought\]\]|$)/gi,"");
  return text.split(/\r?\n/).flatMap(line=>{
    if (line.match(foreign) || line.match(/(?:director['’]s note|retcon[ _-]?fence|protected[ _-]?unknown|\.md\b)/i)) return [];
    return line.split(/(?<=[.!?])\s+/).filter(sentence=>!sentence.match(fourthWall)).join(" ");
  }).join("\n").trim();
}
