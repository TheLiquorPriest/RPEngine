// CORE §§4.1–4.4, 8.2. Extract Wiki edges and secret ranges at edit time. Only the visible
// fragments go to the uniform macro evaluator, including for the activation simulator.
import type { MacroResult } from "../../macros";
import { compileMacro } from "../../macros/parser/cache";
import { evaluateMacro } from "../../macros/evaluator/evaluate";
import { secretDigest } from "../../macros/secrets/twins";
import type { TemplateNode } from "../../macros/parser/ast";
import { bindSecret } from "../../macros/secrets/visibility";
import { lineage } from "../search/scope";
import { names, revisions, visibleDoc } from "./articles";
import { macroContext, projection } from "./projection";
import type { MacroEvalContext } from "../../kernel/types";
import { invalid, type Db, type MembraneAcl, type Viewer, type WikiScope } from "../search/scope";

export type MacroEvaluator = (template: string, context: MacroEvalContext) => string;
export interface WikiLink { target: string; section: string; label?: string }
export interface Fragment {
  text: string;
  acl: MembraneAcl;
  digests: string[];
  twinHash?: string;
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
    const v={seat:"",omniscient:true};
    const resolver=await projection(sql,s,v,seq,[markdown],[],true);
    const ctx=macroContext(s,v,seq,ast.hash);
    const rules=new Map<string,MembraneAcl>();
    function textOf(nodes:readonly TemplateNode[]):string {
      return nodes.map(n=>n.kind==="if" ? textOf(n.yes)+textOf(n.no) : n.kind==="secret" ? textOf(n.body)
        : n.kind==="text" ? n.value : markdown.slice(n.start,n.end)).join("");
    }
    function visit(nodes:readonly TemplateNode[],start:number,end:number,acl:MembraneAcl) {
      let cursor=start;
      for (const n of nodes) {
        if (n.kind==="if") {
          append(markdown.slice(cursor,n.start),acl);
          visit([...n.yes,...n.no],n.start,n.end,acl);
          cursor=n.end;
        } else if (n.kind==="secret") {
          append(markdown.slice(cursor,n.start),acl);
          const {gate,fault}=bindSecret(n,ctx,resolver);
          if (fault && !n.invalid) invalid("Identify the secret audience unambiguously.");
          const known=gate.knownSeatIds,negative=!known.length && gate.hiddenFromSeatIds.length>0;
          const hidden=[...gate.hiddenFromSeatIds,...acl.hiddenFromSeatIds ?? []];
          const nested:MembraneAcl={visibility:negative && acl.visibility==="public" ? "public" : "secret",
            knownSeatIds:(acl.visibility==="public" ? known : (acl.knownSeatIds ?? []).filter(id=>negative || known.includes(id)))
              .filter(id=>!hidden.includes(id)),hiddenFromSeatIds:hidden};
          const hash=digest(textOf(n.body)), prior=rules.get(hash);
          if (!prior) rules.set(hash,nested);
          else {
            prior.knownSeatIds=[...new Set([...prior.knownSeatIds ?? [],...nested.knownSeatIds ?? []])];
            prior.hiddenFromSeatIds=[...new Set([...prior.hiddenFromSeatIds ?? [],...hidden])].filter(id=>!prior.knownSeatIds!.includes(id));
          }
          visit(n.body,n.bodyRange.start,n.bodyRange.end,nested);
          cursor=n.end;
        }
      }
      append(markdown.slice(cursor,end),acl);
    }
    visit(ast.nodes,0,markdown.length,root);
    for (const [hash,acl] of rules) secrets.push({hash,acl});
    for (const p of parts) if (p.acl!==root) {
      const hash=digest(p.text),gate=rules.get(hash);
      if (!gate) continue;
      p.acl=gate;
      if (gate.knownSeatIds?.length && root.visibility==="public" && !root.hiddenFromSeatIds?.length)
        p.twinHash=hash;
    }
  }
  if (parts.length > 512 || parts.reduce((n, p) => n + p.links.length, 0) > 512) invalid("Too many Wiki nodes.");
  return { parts, secrets };
}

export async function visibleLinks(sql:Db,s:WikiScope,v:Viewer,seq:number,texts:string[]) {
  const targets=[...new Set(texts.flatMap(t=>linksOf(t).map(l=>l.target)))];
  const permitted=new Set<string>();
  if (!v.omniscient && targets.length) {
    const rows=await sql`with ${lineage(sql,s,v,seq)}, latest as (${revisions(sql,s,sql`a.slug in (
      select slug from rpe_v5.rpe_wiki_article where world_id=${s.worldId} and
        array[slug,title,public_title,public_slug,human_handle] && ${targets}::text[])`)})
      select ${names(sql,v)} from latest where ${visibleDoc(sql,v)} limit ${targets.length*3}`;
    for (const r of rows) for (const id of [r.slug,r.title,r.handle]) if (id) permitted.add(id);
  }
  return (text:string)=>v.omniscient ? text : text.replace(/\[\[([^\[\]#|\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/gu,
    (link,target:string)=>permitted.has(target.trim()) ? link : "");
}

export async function renderer(sql: Db, s: WikiScope, v: Viewer, seq: number, texts: string[], evaluate?: MacroEvaluator, turnSeq?: number) {
  const sanitize=await visibleLinks(sql,s,v,seq,texts);
  const resolver = evaluate ? undefined : await projection(sql, s, v, seq, texts, [v.seat], true);
  return (slug: string, text: string): Pick<MacroResult, "resolvedText"> & Partial<MacroResult> => {
    text=sanitize(text);
    const ctx = { ...macroContext(s, v, turnSeq ?? seq, slug), asOfStateSeq:seq };
    if (evaluate) return { resolvedText: evaluate(text, {
      ...ctx, viewerRole: v.omniscient ? "Author" : "Principal Character", surface: "markdown_prose"
    }) };
    return evaluateMacro(text, { ...ctx, preserveWikiLinks: true }, resolver!);
  };
}

// Search indexes literal text and navigation edges only. It must not roll or resolve a template.
export function literal(text: string, links=true) {
  return compileMacro(text).nodes.map(node => {
    if (node.kind === "text") return node.value;
    if (links && node.kind === "expression" && node.expr.kind === "wiki" && text.startsWith("[[", node.start))
      return text.slice(node.start, node.end);
    return "";
  }).join("");
}
