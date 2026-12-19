// Core §4.1, §4.4. A single forward cursor owns block delimiters and recovery.
// Only the matching closer can return control to a secret's enclosing template.
import { diagnostic, Fuel, ParseLimit, type MacroAst, type MacroDiagnostic,
  type Predicate, type Span, type TemplateNode } from "./ast";
import { ExpressionFault, ExpressionReader } from "./expression";

interface Token extends Span {
  kind: "text" | "tag" | "wiki";
  value: string;
  trimLeft?: boolean;
  broken?: boolean;
}

class Lexer {
  offset = 0;
  constructor(readonly source: string) {}

  private trimNext() {
    while (this.offset < this.source.length && !this.source[this.offset].trim()) this.offset++;
  }

  next(): Token | undefined {
    const source = this.source, start = this.offset;
    if (start === source.length) return;
    const wiki = source.startsWith("[[", start);
    if (!wiki && !source.startsWith("{{", start)) {
      let chunk = start, value = "";
      while (this.offset < source.length) {
        if (source.startsWith("\\{{", this.offset)) {
          value += source.slice(chunk, this.offset) + "{{";
          chunk = this.offset += 3;
        } else if (source.startsWith("{{", this.offset) || source.startsWith("[[", this.offset)) break;
        else this.offset++;
      }
      return { kind: "text", value: value + source.slice(chunk, this.offset), start, end: this.offset };
    }

    this.offset += 2;
    const trim = !wiki && source[this.offset] === "-";
    if (trim) this.offset++;
    const inner = this.offset, close = wiki ? "]]" : "}}";
    this.trimNext();
    const comment = !wiki && source.startsWith("//", this.offset);
    while (this.offset < source.length && !source.startsWith(close, this.offset)) {
      // Never let a broken Wiki link or expression swallow a following secret opener.
      if (!comment && source.startsWith("{{", this.offset)) break;
      this.offset++;
    }
    const broken = !source.startsWith(close, this.offset);
    const trimRight = !wiki && !broken && source[this.offset - 1] === "-";
    const value = source.slice(inner, this.offset - Number(trimRight)).trim();
    if (!broken) this.offset += 2;
    const end = this.offset;
    if (trimRight || value === "trim" && !wiki) this.trimNext();
    return { kind: wiki ? "wiki" : "tag", value, start, end, broken, trimLeft: trim || !wiki && value === "trim" };
  }
}

export function parseTemplate(source: string, hash: string): MacroAst {
  const lexer = new Lexer(source);
  const fuel = new Fuel();
  const diagnostics: MacroDiagnostic[] = [];
  let hasSecrets = false;

  function block(depth: number, parent?: "if" | "else" | "secret"): { nodes: TemplateNode[]; stop?: Token } {
    fuel.depth(depth);
    const nodes: TemplateNode[] = [];
    function invalid(detail: MacroDiagnostic, span: Span) {
      diagnostics.push(detail);
      nodes.push({ kind: "invalid", diagnostic: detail, start: span.start, end: span.end });
    }

    for (let t = lexer.next(); t; t = lexer.next()) {
      const { start, end, value } = t;
      if (t.trimLeft) {
        const last = nodes.at(-1);
        if (last?.kind === "text") last.value = last.value.trimEnd();
      }
      if (t.kind === "tag" && !t.broken) {
        if (parent === "secret" && value === "/secret"
          || (parent === "if" || parent === "else") && value === "/if"
          || parent === "if" && (value === "else" || value === "#else")) return { nodes, stop: t };
        if (value === "trim") continue;
        if (value.startsWith("//")) {
          if (value.slice(2).trimStart().startsWith("Secret")) {
            fuel.take();
            invalid({ ...diagnostic("WARN_SECRET_COMMENT_MIGRATION", t), hint: "Use {{#secret}} for secret text." }, t);
          }
          continue;
        }
      }
      fuel.take();
      if (t.kind === "text") {
        nodes.push({ kind: "text", value, start, end });
        continue;
      }
      if (t.kind === "tag" && value.startsWith("#secret")) {
        hasSecrets = true;
        let attrs: { known: string[]; hiddenFrom: string[] } | undefined;
        const tail = value.slice(7);
        if (!t.broken && tail && !tail[0].trim()) {
          try {
            attrs = new ExpressionReader(tail, t, fuel).secretAttrs();
          } catch (e) {
            if (!(e instanceof ExpressionFault)) throw e;
          }
        }
        const body = block(depth + 1, "secret");
        const fault = t.broken || !body.stop ? "ERR_SECRET_MARK_UNCLOSED"
          : !attrs ? "ERR_SECRET_MARK_MALFORMED" : undefined;
        if (fault) diagnostics.push(diagnostic(fault, t));
        nodes.push({
          kind: "secret", start, end: body.stop?.end ?? source.length,
          known: attrs?.known ?? [], hiddenFrom: attrs?.hiddenFrom ?? [],
          body: body.nodes, bodyRange: { start: end, end: body.stop?.start ?? source.length }, invalid: fault,
        });
        continue;
      }
      if (t.broken) {
        invalid(diagnostic("ERR_MACRO_SYNTAX", t), t);
        continue;
      }
      if (t.kind === "wiki") {
        const bar = value.indexOf("|");
        const key = (bar < 0 ? value : value.slice(0, bar)).trim();
        const label = bar < 0 ? undefined : value.slice(bar + 1).trim();
        if (!key || key.startsWith("#") || key.endsWith("#") || label === "" || label?.includes("|")) {
          invalid(diagnostic("ERR_MACRO_SYNTAX", t), t);
        } else nodes.push({ kind: "expression", expr: { kind: "wiki", key, label }, pipes: [], start, end });
        continue;
      }
      if (value === "#if" || value.startsWith("#if") && !value[3].trim()) {
        let predicate: Predicate | undefined, error: MacroDiagnostic | undefined;
        try {
          predicate = new ExpressionReader(value.slice(3).trim(), t, fuel).predicate();
        } catch (e) {
          if (!(e instanceof ExpressionFault)) throw e;
          error = e.detail;
        }
        const yes = block(depth + 1, "if");
        const no = yes.stop && yes.stop.value !== "/if" ? block(depth + 1, "else") : undefined;
        const close = no ? no.stop : yes.stop;
        if (!predicate || !close) invalid(error ?? diagnostic("ERR_MACRO_SYNTAX", t), t);
        else nodes.push({ kind: "if", predicate, yes: yes.nodes, no: no?.nodes ?? [], start, end: close.end });
        continue;
      }
      try {
        const macro = new ExpressionReader(value, t, fuel).macro();
        nodes.push({ kind: "expression", ...macro, start, end });
      } catch (e) {
        if (!(e instanceof ExpressionFault)) throw e;
        invalid(e.detail, t);
      }
    }
    return { nodes };
  }

  try {
    const { nodes } = block(0);
    return { source, hash, nodes, nodeCount: fuel.used, diagnostics, hasSecrets };
  } catch (e) {
    if (!(e instanceof ParseLimit)) throw e;
    return { source, hash, nodes: [], nodeCount: fuel.used, hasSecrets: false,
      diagnostics: [diagnostic(e.code, { start: lexer.offset, end: lexer.offset })] };
  }
}
