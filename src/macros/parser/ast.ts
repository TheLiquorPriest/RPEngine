// Core logic §4.1 and authoring §8. Offsets are UTF-16 ranges in the original source.
export const GRAMMAR_VERSION = 2;
export const MAX_AST_NODES = 512;
export const MAX_EXPANDED_BYTES = 131_072;
export const MAX_DEPTH = 8;
export const MAX_WIKI_DEPTH = 4;

export interface Span {
  readonly start: number;
  readonly end: number;
}

export const diagnosticCodes = [
  "ERR_MACRO_SYNTAX", "ERR_MACRO_UNKNOWN", "ERR_MACRO_MUTATION_FORBIDDEN",
  "ERR_MACRO_AST_LIMIT", "ERR_MACRO_RECURSION_LIMIT", "ERR_MACRO_BYTE_LIMIT",
  "ERR_SECRET_MARK_UNCLOSED", "ERR_SECRET_MARK_MALFORMED", "ERR_SECRET_MARK_AMBIGUOUS",
  "WARN_MACRO_CACHE_ZONE_BREACH", "WARN_MACRO_UNAVAILABLE", "WARN_MACRO_MISSING_FALLBACK",
  "WARN_SECRET_TWIN_UNMARKED", "WARN_SECRET_COMMENT_MIGRATION",
] as const;

export type DiagnosticCode = typeof diagnosticCodes[number];
const messages: Record<DiagnosticCode, string> = {
  ERR_MACRO_SYNTAX: "Check the spelling and closing marks.",
  ERR_MACRO_UNKNOWN: "This symbol is unknown.",
  ERR_MACRO_MUTATION_FORBIDDEN: "Use a Blueprint or Scene field to store this value.",
  ERR_MACRO_AST_LIMIT: "This template has too many steps. Split it into smaller parts.",
  ERR_MACRO_RECURSION_LIMIT: "Check for circular references or too many nested sections.",
  ERR_MACRO_BYTE_LIMIT: "The expanded text is too long. Shorten the template or its sources.",
  ERR_SECRET_MARK_UNCLOSED: "Unclosed secret block — stripped safely from output until fixed.",
  ERR_SECRET_MARK_MALFORMED: "Check the names and quotation marks on this secret block.",
  ERR_SECRET_MARK_AMBIGUOUS: "More than one character matches a name in this secret block.",
  WARN_MACRO_CACHE_ZONE_BREACH: "Move this value to a later section that updates as often as it does.",
  WARN_MACRO_UNAVAILABLE: "This value is unavailable in this view.",
  WARN_MACRO_MISSING_FALLBACK: "Add a fallback for this empty value.",
  WARN_SECRET_TWIN_UNMARKED: "This text also appears in a secret block. Its visibility rules still apply.",
  WARN_SECRET_COMMENT_MIGRATION: "A comment cannot hide the text that follows it.",
};

export interface MacroDiagnostic extends Span {
  readonly code: DiagnosticCode;
  readonly severity: "error" | "warning";
  readonly color: "red" | "amber";
  readonly message: string;
  readonly sourceRef?: string;
  readonly hint?: string;
  readonly promotion?: {
    readonly suggestedFieldName: string;
    readonly suggestedScope: "blueprint" | "scene";
    readonly originalExpr: string;
  };
}

export function diagnostic(code: DiagnosticCode, span: Span): MacroDiagnostic {
  const error = code.startsWith("ERR");
  return {
    code, severity: error ? "error" : "warning", color: error ? "red" : "amber",
    message: messages[code], start: span.start, end: span.end,
  };
}

export type Atom = string | number | boolean;
export type Predicate =
  | { kind: "literal"; value: Atom }
  | { kind: "path"; path: string }
  | { kind: "knows" | "in_scene"; args: string[] }
  | { kind: "exists" | "not"; operand: Predicate }
  | { kind: "binary"; op: string; left: Predicate; right: Predicate };

export type Pipe = "format" | "upper" | "lower" | "title" | "trim" | { fallback: string };
export type Expression =
  | { kind: "path"; path: string }
  | { kind: "call"; name: "name" | "known_name" | "pronoun" | "clock"; args: string[] }
  | { kind: "outlet" | "wiki"; key: string; label?: string }
  | { kind: "roll"; count: number; sides: number; keepHighest?: number; offset: number }
  | { kind: "random" | "pick"; choices: string[] };

export interface SecretNode extends Span {
  kind: "secret";
  known: string[];
  hiddenFrom: string[];
  body: TemplateNode[];
  bodyRange: Span;
  invalid?: "ERR_SECRET_MARK_UNCLOSED" | "ERR_SECRET_MARK_MALFORMED";
}
export type TemplateNode = Span & (
  | { kind: "text"; value: string }
  | { kind: "expression"; expr: Expression; pipes: Pipe[] }
  | { kind: "if"; predicate: Predicate; yes: TemplateNode[]; no: TemplateNode[] }
  | SecretNode
  | { kind: "invalid"; diagnostic: MacroDiagnostic }
);

export interface MacroAst {
  readonly source: string;
  readonly hash: string;
  readonly nodes: readonly TemplateNode[];
  readonly nodeCount: number;
  readonly diagnostics: readonly MacroDiagnostic[];
  readonly hasSecrets: boolean;
}

export class ParseLimit extends Error {
  constructor(readonly code: "ERR_MACRO_AST_LIMIT" | "ERR_MACRO_RECURSION_LIMIT") {
    super(code);
  }
}

export class Fuel {
  used = 0;
  take() {
    if (++this.used > MAX_AST_NODES) throw new ParseLimit("ERR_MACRO_AST_LIMIT");
  }
  depth(level: number) {
    if (level > MAX_DEPTH) throw new ParseLimit("ERR_MACRO_RECURSION_LIMIT");
  }
}
