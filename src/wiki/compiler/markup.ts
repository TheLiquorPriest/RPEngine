// CORE §§4.1–4.4, 8.2. Extract Wiki edges and secret ranges at edit time. Only the visible
// fragments go to the uniform macro evaluator, including for the activation simulator.
import { createHash } from "node:crypto";
import type { MacroEvalContext } from "../../kernel/types";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { invalid, type MembraneAcl, type Viewer, type WikiScope } from "../search/scope";

export type MacroEvaluator = (template: string, context: MacroEvalContext) => string;
export interface WikiLink { target: string; section: string; label?: string }
export interface Fragment {
  text: string;
  acl: MembraneAcl;
  digests: string[];
  links: WikiLink[];
}
export const publicAcl: MembraneAcl = { visibility: "public" };

export function digest(text: string) {
  return createHash("sha256").update(text.trim().replace(/\s+/gu, " ")).digest("hex");
}
export function linksOf(text: string): WikiLink[] {
  const links: WikiLink[] = [];
  for (const match of text.matchAll(/\[\[([^\[\]#|\n]+)(?:#([^\[\]|\n]*))?(?:\|([^\[\]\n]*))?\]\]/gu)) {
    const target = match[1].trim();
    if (target) links.push({ target, section: match[2]?.trim() ?? "", ...(match[3] && { label: match[3] }) });
  }
  return links;
}

function gate(parent: MembraneAcl, tag: string): MembraneAcl {
  const closed: MembraneAcl = { visibility: "secret", knownSeatIds: [] };
  const attrs = /^#secret\b(.*)$/s.exec(tag)?.[1] ?? "";
  const seen = new Set<string>();
  let known: string[] | undefined;
  const hidden = new Set(parent.hiddenFromSeatIds);
  let end = 0;
  const attr = /\s+(known|hidden_from)="([^"]+)"/gy;
  for (let match; (match = attr.exec(attrs));) {
    if (seen.has(match[1])) return closed;
    seen.add(match[1]);
    const ids = match[2].split(",").map(id => id.trim());
    if (ids.some(id => !id)) return closed;
    if (match[1] === "known") known = ids;
    else for (const id of ids) hidden.add(id);
    end = attr.lastIndex;
  }
  if (!seen.size || attrs.slice(end).trim()) return closed;
  if (parent.visibility !== "public") {
    known = (parent.knownSeatIds ?? []).filter(id => !known || known.includes(id));
  }
  return { visibility: known ? "secret" : "public", knownSeatIds: known, hiddenFromSeatIds: [...hidden] };
}

export function parseMarkup(markdown: string, root = publicAcl) {
  if (Buffer.byteLength(markdown) > 131072) invalid("Wiki article exceeds the macro byte budget.");
  const parts: Fragment[] = [];
  const secrets: { hash: string; acl: MembraneAcl }[] = [];
  const stack: { start: number; acl: MembraneAcl; first: number }[] = [];
  function append(text: string) {
    const acl = stack.at(-1)?.acl ?? root;
    if (text) parts.push({
      text, acl, digests: [digest(text), ...text.split(/\n\s*\n/u).filter(Boolean).map(digest)],
      links: linksOf(text)
    });
  }
  let start = 0, pos = 0;
  while ((pos = markdown.indexOf("{{", pos)) >= 0) {
    if (markdown[pos - 1] === "\\") { pos += 2; continue; }
    const end = markdown.indexOf("}}", pos + 2);
    const tag = markdown.slice(pos + 2, end < 0 ? undefined : end).trim();
    if (end < 0) { append(markdown.slice(start, pos)); start = markdown.length; break; }
    if (tag.startsWith("#secret")) {
      append(markdown.slice(start, pos));
      if (stack.length >= 8) invalid("Too many nested secret blocks.");
      stack.push({ start: end + 2, first: parts.length, acl: gate(stack.at(-1)?.acl ?? root, tag) });
      start = end + 2;
    } else if (tag === "/secret") {
      append(markdown.slice(start, pos));
      const parent = stack.pop();
      if (parent) secrets.push({ hash: digest(markdown.slice(parent.start, pos)), acl: parent.acl });
      start = end + 2;
    } else if (tag.startsWith("//")) {
      append(markdown.slice(start, pos));
      start = end + 2;
    }
    pos = end + 2;
  }
  append(markdown.slice(start));
  for (const unclosed of stack) {
    const acl: MembraneAcl = { visibility: "secret" };
    for (let i = unclosed.first; i < parts.length; i++) parts[i].acl = acl;
    secrets.push({ hash: digest(markdown.slice(unclosed.start)), acl });
  }
  if (parts.length > 512 || parts.reduce((n, p) => n + p.links.length, 0) > 512) invalid("Too many Wiki nodes.");
  return { parts, secrets };
}

export function render(s: WikiScope, v: Viewer, slug: string, seq: number, text: string, evaluate?: MacroEvaluator) {
  if (evaluate) return evaluate(text, {
    worldId: s.worldId, branchId: s.branchId, realityId: s.realityId, asOfTurnSeq: seq,
    viewerSeatId: v.seat, viewerRole: v.omniscient ? "Author" : "Principal Character",
    veilState: v.omniscient ? "open" : "down", surface: "markdown_prose", maxDepth: 8,
    prngSeed: deriveDeterministicSeed(s.branchId, seq, slug),
  });
  return literal(text);
}

// No macro service at this boundary means no dynamic expansions, including conditional bodies.
export function literal(text: string) {
  let cursor = 0, depth = 0, out = "";
  for (; ;) {
    const i = text.indexOf("{{", cursor);
    if (!depth) out += text.slice(cursor, i < 0 ? undefined : i);
    if (i < 0) break;
    const end = text.indexOf("}}", i + 2);
    if (end < 0) break;
    const tag = text.slice(i + 2, end).trim();
    if (tag.startsWith("#if") || tag.startsWith("#secret")) depth++;
    if ((tag === "/if" || tag === "/secret") && depth) depth--;
    cursor = end + 2;
  }
  return out;
}
